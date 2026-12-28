/**
 * API DALACOM.
 *  - GET  /api/*        — чтение для дашборда (dashboard-only: никаких CRUD из интерфейса).
 *  - GET  /tmf-api/*    — представления в формате TM Forum Open API (TMF673, TMF639, TMF634, TMF645) для соседних систем.
 *  - GET  /api/bus/*    — шина событий: топики и чтение по offset (как Kafka consumer).
 *  - SSE  /api/stream   — пуш при любом изменении базы (в т.ч. из процесса MCP-сервера).
 *  - POST /api/integration/* — приём событий командных сервисов. Только с токеном системы (Authorization: Bearer …).
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { openDb, isEmpty, stateVersion, ROOT, dbPath } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { createService, type Ctx } from '../core/service.ts';
import { DomainError, fail } from '../core/errors.ts';
import { SCENARIOS, unitOptions, buildCtx, CLASSIC, SURVEY, TR, type RunCtx } from '../core/demo-steps.ts';
import { connectMcp } from '../scripts/mcp-client.ts';
import { ROLES, READ_TOOLS, stepRoles, roleForCall, type RoleId } from '../core/roles.ts';
import * as acc from '../core/access.ts';
import { registerUto } from './uto-routes.ts';
import { registerWfm } from './wfm-routes.ts';
import { registerOss } from './oss-routes.ts';
import { registerOps } from './ops-routes.ts';

const db = openDb();
if (isEmpty(db)) resetDemo(db, { prune: true });
const svc = createService(db);
/** Дома схемы ВПТС — обследованы (решение PO 23.12.2026). Дом сценария «обследование» пульта демо не трогаем, пока его заказ в базе. */
const confirmScheme = () => {
  const demo = !!db.prepare('SELECT 1 FROM orders WHERE id = ?').get(SURVEY.order);
  const r = svc.confirmScheme({ channel: 'system', tool: 'survey-scheme', actor: 'system:survey-scheme' }, demo ? [SURVEY.address] : []);
  if (r.confirmed) console.log(`Адреса схемы подтверждены: ${r.confirmed}; порт забронирован заказам: ${r.reserved.join(', ') || '—'}`);
  for (const f of r.failed) console.error(`Порт для ${f.order_id} не забронирован: ${f.error}`);
};
confirmScheme();
const app = express();
const jsonSmall = express.json({ limit: '100kb' }), jsonPhoto = express.json({ limit: '9mb' });   // фото наряда — data URL до 6 МБ
app.use((req, res, next) => (req.path === '/api/wfm/upload' || req.path === '/api/oss/uploads' || req.path.startsWith('/api/uto/') ? jsonPhoto : jsonSmall)(req, res, next));   // УТО: файл партии до 5 000+ строк и массовые операции

/* ── Аутентификация интеграций: токен определяет систему, а не тело запроса ── */
type System = 'network' | 'orders' | 'billing';
const DEMO_TOKENS: Record<string, System> = { 'demo-network-token': 'network', 'demo-orders-token': 'orders', 'demo-billing-token': 'billing' };
const TOKENS: Record<string, System> = (() => {
  try { return process.env.DALACOM_INTEGRATION_TOKENS ? JSON.parse(process.env.DALACOM_INTEGRATION_TOKENS) : DEMO_TOKENS; } catch { return DEMO_TOKENS; }
})();
function systemOf(req: Request, allowed: System): System {
  const h = String(req.headers.authorization ?? '');
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) fail('UNAUTHORIZED', 'Нужен заголовок Authorization: Bearer <токен системы>.');
  const sys = TOKENS[token] ?? fail('UNAUTHORIZED', 'Токен не распознан.');
  if (sys !== allowed) fail('FORBIDDEN', `Система «${sys}» не может отправлять это событие (нужна «${allowed}»).`, { system: sys, required: allowed });
  return sys;
}

const STATUS: Record<string, number> = {
  VALIDATION_ERROR: 422, NOT_ENOUGH_STOCK: 409, BATCH_ALREADY_POSTED: 409, TERMINAL_NOT_OWNED: 403, ADDRESS_NOT_FOUND: 404, ORDER_NOT_FOUND: 404, INSTALLER_NOT_FOUND: 404, TERMINAL_NOT_FOUND: 404,
  PORT_NOT_FOUND: 404, ELEMENT_NOT_FOUND: 404, UNAUTHORIZED: 401, FORBIDDEN: 403, PROFILE_EXCEEDS_ONT: 409, EVENT_CONFLICT: 409,
};
const wrap = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ ok: true, ...(fn(req) as object) }); } catch (e) { next(e); }
};
const raw = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => {
  try { res.json(fn(req)); } catch (e) { next(e); }
};
const integ = (tool: string, sys: System): Ctx => ({ channel: 'integration', tool, actor: `integration:${sys}` });
const qs = (v: unknown) => (v == null ? undefined : String(v));

/* ── Вход в систему: демо-сотрудники с ролями (src/core/access.ts — TMF632/TMF669/TMF672); admin — полный доступ ──
 * Сессия — HttpOnly-cookie (работает и для SSE), хранится в базе: перезапуск сервера во время показа не разлогинивает.
 * Без входа закрыты данные дашборда. Открыты: интеграции (свои токены), TMF REST и шина событий для соседних систем. */
const COOKIE = 'dl_session';
const SESSION_HOURS = 12;
type Session = { login: string; since: string; until: string };
const sessionKey = (t: string) => `session:${t}`;
const readCookie = (req: Request, name: string) => {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
};
const tokenOf = (req: Request) => {
  const h = String(req.headers.authorization ?? '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : readCookie(req, COOKIE);
};
const sessionOf = (req: Request): Session | undefined => {
  const t = tokenOf(req);
  if (!t) return undefined;
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(sessionKey(t)) as { value: string } | undefined;
  if (!row) return undefined;
  const s = JSON.parse(row.value) as Session;
  if (s.until < new Date().toISOString()) { db.prepare('DELETE FROM meta WHERE key = ?').run(sessionKey(t)); return undefined; }
  return s;
};
const employeeOf = (s: Session) => acc.employeeByLogin(s.login);
const userOf = (s: Session) => { const e = employeeOf(s)!; return { ...acc.userView(e), since: s.since }; };
/** Роль вошедшего сотрудника (иначе 401). */
const roleOf = (req: Request): RoleId => {
  const s = sessionOf(req);
  const e = s && employeeOf(s);
  return (e ?? fail('UNAUTHORIZED', 'Нужно войти в систему.')).role;
};

app.post('/api/auth/login', (req, res) => {
  const { login, password } = (req.body ?? {}) as { login?: string; password?: string };
  const emp = acc.authenticate(String(login ?? ''), String(password ?? ''));
  if (!emp) {
    res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Неверный логин или пароль.' } }); return;
  }
  const token = randomUUID();
  const now = new Date();
  const s: Session = { login: emp.login, since: now.toISOString(), until: new Date(now.getTime() + SESSION_HOURS * 3_600_000).toISOString() };
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?)').run(sessionKey(token), JSON.stringify(s));
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
  res.json({ ok: true, user: userOf(s) });
});
/** Единый вход портала DALACOM (биллинг :8787 проксирует /api и /oss сюда).
 * Биллинг уже проверил пароль у себя; он предъявляет свой системный токен (тот же реестр TOKENS, что и у интеграций)
 * и логин сотрудника техучёта. Пароли между системами не передаются; права — обычные TMF672 этого сотрудника. */
app.post('/api/auth/sso', (req, res, next) => {
  try {
    systemOf(req, 'billing');
    const login = String((req.body ?? {}).login ?? '');
    const emp = acc.employeeByLogin(login) ?? fail('UNAUTHORIZED', `Сотрудник «${login}» не найден в техучёте.`);
    const token = randomUUID();
    const now = new Date();
    const s: Session = { login: emp.login, since: now.toISOString(), until: new Date(now.getTime() + SESSION_HOURS * 3_600_000).toISOString() };
    db.prepare('INSERT INTO meta(key, value) VALUES(?, ?)').run(sessionKey(token), JSON.stringify(s));
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
    res.json({ ok: true, user: userOf(s) });
  } catch (e) { next(e); }
});
app.get('/api/auth/me', (req, res) => {
  const s = sessionOf(req);
  if (!s || !employeeOf(s)) { res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Нужно войти.' } }); return; }
  res.json({ ok: true, user: userOf(s) });
});
/** Демо-учётки для экрана входа (без паролей): кто есть и что делает. */
app.get('/api/auth/accounts', (_req, res) => { res.json({ ok: true, accounts: acc.demoAccounts() }); });
app.post('/api/auth/logout', (req, res) => {
  const t = tokenOf(req);
  if (t) db.prepare('DELETE FROM meta WHERE key = ?').run(sessionKey(t));
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

/* Данные дашборда — только после входа */
const OPEN_API = [/^\/api\/auth\//, /^\/api\/health$/, /^\/api\/integration\//, /^\/api\/bus(\/|$)/];
app.use('/api', (req, res, next) => {
  const path = `/api${req.path}`;
  if (OPEN_API.some((r) => r.test(path)) || sessionOf(req)) { next(); return; }
  res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Нужно войти в систему.' } });
});

/* TM Forum REST — только для аутентифицированного потребителя (TMF630 REST Design Guidelines: API защищены, анонимного доступа нет).
 * Пускаем: токен соседней системы (биллинг, сеть, заказы) или вход сотрудника. Инсталлятор работает через /api/wfm со своими нарядами —
 * общий реестр нарядов и визитов TMF697/TMF646 с данными абонентов ему не отдаётся (аудит 13.12, приёмочный тест 19). */
app.use('/tmf-api', (req, res, next) => {
  const t = tokenOf(req);
  if (t && TOKENS[t]) { next(); return; }
  const s = sessionOf(req); const e = s && employeeOf(s);
  if (e && e.role !== 'installer') { next(); return; }
  const status = e ? 403 : 401;
  res.status(status).json({ code: e ? 'FORBIDDEN' : 'UNAUTHORIZED', reason: e ? 'Forbidden' : 'Unauthorized', status: String(status), '@type': 'Error',
    message: e ? 'Инсталлятору реестр TM Forum недоступен: свои наряды — в приложении инсталлятора.' : 'Нужен токен системы (Authorization: Bearer …) или вход сотрудника.' });
});

/* ── Пульт демо (только admin): шаги сценария выполняются настоящим MCP-клиентом, как ИИ-агент ── */
type Mcp = Awaited<ReturnType<typeof connectMcp>>;
/** Один MCP-клиент на роль: как в жизни, у кладовщика, инсталлятора, биллинга — свои подключения и свои права. */
const demoMcp = new Map<RoleId, Promise<Mcp>>();
const getMcp = (role: RoleId = 'admin') => {
  let p = demoMcp.get(role);
  if (!p) {
    p = connectMcp({ dbFile: dbPath(), name: role === 'admin' ? 'dalacom-dashboard' : `pult-${role}`, role }).catch((e) => { demoMcp.delete(role); throw e; });
    demoMcp.set(role, p);
  }
  return p;
};
/** Прогон сценария: выбранная квартира, номер шага и контекст (заказ, порт, роутер — определяются по ходу). */
type Run = { step: number; ctx: RunCtx };
const demoRuns: Record<string, Run> = {};
const runOf = (id: string) => (demoRuns[id] ??= { step: 0, ctx: buildCtx(db, id) });
const demoLog: Array<{ at: string; scenario: string; step: string; view: string; lines: Array<{ tool: string; ok: boolean; text: string; role: string }> }> = [];
let demoBusy = false;
/** Результат шага простыми словами: какой дом, что изменилось. */
const summarize = (tool: string, r: { ok: boolean; data: Record<string, any> }) => {
  const d = r.data;
  if (!r.ok) return `Не получилось: ${d.error?.message ?? 'отказ'}`;
  switch (tool) {
    case 'check_address': {
      const where = String(d.address?.name ?? '').replace(/^Демо-ауыл,\s*/, '');
      if (d.connection_mode === 'preinstalled_line') return `${where}: роутеры уже стоят, без абонента — ${d.lines?.without_subscriber ?? 0} квартир на бесплатном 1 Мбит/с.`;
      return d.feasibility === 'available'
        ? `${where}: подключить можно. В ${d.box?.name} свободны порты ${(d.available_port_numbers ?? []).join(', ')}.`
        : `${where}: ${d.label.toLowerCase()}. ${d.reason}`;
    }
    case 'reserve_port': return d.idempotent
      ? `Порт ${d.port_number} в ${d.box_name} уже закреплён за ${d.order_id} — повтор ничего не изменил.`
      : `Порт ${d.port_number} в ${d.box_name} закреплён за ${d.order_id} до ${new Date(d.reserved_until).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}. Свободных портов осталось: ${d.available_ports}.`;
    case 'issue_terminal': return `Роутер ${d.ont_serial} выдан: ${String(d.installer_name ?? d.installer_id).replace(/^Инсталлятор\s+/, '')}.`;
    case 'confirm_installation': return `Монтаж подтверждён: ${d.box_name}, порт ${d.port_number} — занят, роутер ${d.ont_serial} — установлен. Ждём включения интернета.`;
    case 'simulate_activation': case 'submit_activation_result': return d.service_status === 'active' ? `Интернет включён (${d.source_label ?? 'симулятор'}).` : `Ошибка включения: ${d.reason ?? d.message}`;
    case 'get_order_status': return `${d.order_id}: порт — ${String(d.network?.port_state_label ?? '—').toLowerCase()}, роутер — ${String(d.terminal?.status_label ?? '—').toLowerCase()}, услуга — ${String(d.service?.status_label ?? '—').toLowerCase()}${d.service?.profile ? ` (${d.service.profile.name})` : ''}.`;
    case 'get_terminal': return `История роутера ${d.serial}: ${(d.history ?? []).map((h: any) => String(h.to_status_label ?? '').toLowerCase()).join(' → ')}.`;
    case 'resolve_qr': return `QR → ${d.unit?.full_name ?? '—'}. Роутер ${d.ont_serial}, сейчас ${d.line?.profile?.name ?? '—'}.`;
    case 'register_order': return d.no_truck_roll ? `Заказ ${d.order_id} закреплён за готовой линией (${d.line?.box_name}, порт ${d.line?.port_number}). Инсталлятор не нужен.` : d.message;
    case 'submit_service_event':
      if (d.profile) return `Скорость: ${d.profile_from?.name ?? '—'} → ${d.profile.name}.`;
      return d.commercial_block ? `${d.order_id}: заблокирован за долг. Порт и роутер остаются за абонентом.` : `${d.order_id}: блокировка снята.`;
    case 'get_event_feed': return `Приложение забрало ${d.count} событий из шины и отметило, где остановилось (offset ${d.committed ?? '—'}).`;
    case 'simulate_network_incident': return d.status === 'active' ? `Авария на ${d.element_id}: без связи ${d.affected?.length ?? 0} подключений. Порты и роутеры остаются привязаны.` : `Авария на ${d.element_id} устранена.`;
    case 'replace_terminal': return `Роутер ${d.old_serial} снят, на тот же порт ${d.port_number} поставлен ${d.new_serial}.`;
    case 'confirm_terminal_return': return `${d.ont_serial} принят на склад: ${String(d.status_label).toLowerCase()}.`;
    case 'set_geo_location': return `Точка поставлена: ${d.name} — ${Number(d.lat).toFixed(5)}, ${Number(d.lon).toFixed(5)} (${d.source_label}${d.accuracy_m != null ? `, ±${d.accuracy_m} м` : ''}).`;
    case 'confirm_survey': return d.idempotent ? d.message : `Обследование подтверждено: ${d.olt_port} → ${d.splitter_id} → ${d.box_name}, в линии ${d.lit_ports} портов, квартир ${d.apartments}. Заказы ${(d.orders_linked ?? []).join(', ') || '—'} можно подключать.`;
    case 'get_device_status': return `${d.serial}: ${String(d.state_label).toLowerCase()}. ${d.last_inform_ago_min != null ? `Последний Inform ${d.last_inform_ago_min < 60 ? `${d.last_inform_ago_min} мин` : d.last_inform_ago_min < 2880 ? `${Math.round(d.last_inform_ago_min / 60)} ч` : `${Math.round(d.last_inform_ago_min / 1440)} дн`} назад. ` : ''}${d.explain}`;
    case 'run_ping': return `Пинг с ${d.ont_serial} до ${d.host}: ${d.result}`;
    case 'reboot_device': case 'simulate_device_inform': return d.message;
    default: return d.message ?? 'Выполнено';
  }
};
/** Данные готовы для сценария? Для квартиры — она ещё не подключена; год жизни сети повторяется всегда. */
const demoFresh = (): Record<string, boolean> => Object.fromEntries(SCENARIOS.map((sc) => {
  if (sc.id === 'survey') return [sc.id, !!db.prepare(`SELECT 1 FROM addresses WHERE id = ? AND feasibility = 'unverified'`).get(SURVEY.address)];
  if (sc.id === 'tr069') return [sc.id, !!db.prepare(`SELECT 1 FROM device_mgmt WHERE serial = ? AND online = 0`).get(TR.ont)];
  if (sc.id === 'classic') return [sc.id, !!db.prepare(`SELECT 1 FROM orders WHERE id = ? AND status = 'new'`).get(CLASSIC.order)];
  if (!sc.pickable) return [sc.id, true];
  const r = runOf(sc.id);
  return [sc.id, unitOptions(db, sc.id).find((o) => o.unit === r.ctx.unit)?.ok ?? false];
}));
const demoState = () => ({
  scenarios: SCENARIOS.map((sc) => {
    const r = runOf(sc.id);
    return {
      id: sc.id, title: sc.title, pickable: sc.pickable, place: sc.place(r.ctx), goal: sc.goal(r.ctx), unit: r.ctx.unit, apt: r.ctx.apt,
      steps: sc.steps.map((x, i) => ({ title: x.title, hint: x.hint, see: x.see, view: i < r.step ? safeView(x, r.ctx) : '', tools: x.calls.length ? toolNames(sc.id, i) : [],
        who: stepRoles(toolNames(sc.id, i)).map((id) => ({ id, name: ROLES[id].name, kind: ROLES[id].kind })) })),
      options: sc.pickable ? unitOptions(db, sc.id) : [],
    };
  }),
  progress: Object.fromEntries(SCENARIOS.map((sc) => [sc.id, runOf(sc.id).step])),
  fresh: demoFresh(), busy: demoBusy, log: demoLog.slice(-12).reverse(),
  roles: (Object.keys(ROLES) as RoleId[]).map((id) => ({ id, name: ROLES[id].name, kind: ROLES[id].kind, does: ROLES[id].does, tools: ROLES[id].tools })),
  read_tools: READ_TOOLS,
});
const TOOLS: Record<string, string[][]> = {
  classic: [['get_order_status', 'check_address'], ['reserve_port'], ['issue_terminal'], ['confirm_installation'], ['simulate_activation'], ['get_order_status', 'get_terminal']],
  developer: [['check_address'], ['resolve_qr'], ['register_order'], ['submit_service_event'], ['get_event_feed']],
  survey: [['check_address', 'get_order_status'], ['confirm_survey'], ['reserve_port'], ['issue_terminal', 'confirm_installation'], ['simulate_activation']],
  year: [['simulate_network_incident'], ['simulate_network_incident'], ['submit_service_event'], ['submit_service_event'], ['replace_terminal', 'confirm_terminal_return'], ['simulate_activation']],
  tr069: [['get_device_status'], ['run_ping'], ['simulate_device_inform'], ['run_ping'], ['simulate_activation']],
};
const toolNames = (id: string, i: number) => TOOLS[id]?.[i] ?? [];
const safeView = (x: { view: (c: RunCtx) => string }, c: RunCtx) => { try { return x.view(c); } catch { return ''; } };
const requireAdmin = (req: Request) => acc.requireFunction(roleOf(req), 'demoConsole');
app.get('/api/demo', wrap((req) => { requireAdmin(req); return demoState(); }));
app.post('/api/demo/select', wrap((req) => {
  requireAdmin(req);
  const sc = SCENARIOS.find((x) => x.id === req.body?.scenario && x.pickable) ?? fail('VALIDATION_ERROR', 'Для этого сценария квартиру выбрать нельзя.');
  if (demoBusy) fail('VALIDATION_ERROR', 'Дождитесь окончания шага.');
  const opt = unitOptions(db, sc.id).find((o) => o.unit === req.body?.unit) ?? fail('VALIDATION_ERROR', 'Квартира не найдена.');
  if (!opt.ok) fail('VALIDATION_ERROR', `Кв. ${opt.apt}: ${opt.why}.`);
  demoRuns[sc.id] = { step: 0, ctx: buildCtx(db, sc.id, opt.unit) };
  return demoState();
}));
app.post('/api/demo/next', async (req, res, next) => {
  try {
    requireAdmin(req);
    const sc = SCENARIOS.find((x) => x.id === req.body?.scenario) ?? fail('VALIDATION_ERROR', 'Неизвестный сценарий.');
    const run = runOf(sc.id);
    if (run.step >= sc.steps.length) fail('VALIDATION_ERROR', 'Сценарий пройден. Выберите другую квартиру или нажмите «Сбросить данные».');
    if (demoBusy) fail('VALIDATION_ERROR', 'Предыдущий шаг ещё выполняется.');
    demoBusy = true;
    let view = '';
    try {
      const step = sc.steps[run.step];
      const stepTools = toolNames(sc.id, run.step);
      const results: Array<{ ok: boolean; data: Record<string, any> }> = [];
      const lines = [];
      for (const c of step.calls(run.ctx, db)) {
        const role = roleForCall(c.tool, stepTools);
        const r = await (await getMcp(role)).call(c.tool, c.args);
        results.push(r); lines.push({ tool: c.tool, ok: r.ok, text: summarize(c.tool, r), role: ROLES[role].name });
      }
      step.after?.(run.ctx, results);
      if (results.some((r) => !r.ok)) {
        demoLog.push({ at: new Date().toISOString(), scenario: sc.id, step: `${run.step + 1}. ${step.title} — не выполнен`, view: '', lines });
      } else {
        run.step += 1;
        view = safeView(step, run.ctx);
        demoLog.push({ at: new Date().toISOString(), scenario: sc.id, step: `${run.step}. ${step.title}`, view, lines });
      }
    } finally { demoBusy = false; }
    res.json({ ok: true, view, ...demoState() });
  } catch (e) { next(e); }
});
app.post('/api/demo/reset', wrap((req) => {
  requireAdmin(req);
  if (demoBusy) fail('VALIDATION_ERROR', 'Дождитесь окончания шага.');
  resetDemo(db, { prune: true });
  confirmScheme();
  for (const k of Object.keys(demoRuns)) delete demoRuns[k];
  demoLog.length = 0;
  return demoState();
}));

/* ── Точка на карте: дашборд не пишет в базу сам — координаты сохраняет MCP-инструмент set_geo_location ── */
app.post('/api/geo', async (req, res, next) => {
  try {
    const role = roleOf(req);
    acc.requireFunction(role, 'set_geo_location');
    const mcp = await getMcp(role);
    const r = await mcp.call('set_geo_location', req.body ?? {});
    if (!r.ok) { res.status(r.data?.error?.code === 'VALIDATION_ERROR' ? 422 : 409).json(r.data); return; }
    res.json(r.data);
  } catch (e) { next(e); }
});

/* ── УТО: приход, перемещение, выдача, установка, возврат — от имени вошедшего сотрудника (src/api/uto-routes.ts) ── */
registerUto(app, svc, (req) => { const s = sessionOf(req); return (s && employeeOf(s)) || fail('UNAUTHORIZED', 'Нужно войти в систему.'); }, (req) => systemOf(req, 'billing'));
registerWfm(app, svc, (req) => { const s = sessionOf(req); return (s && employeeOf(s)) || fail('UNAUTHORIZED', 'Нужно войти в систему.'); }, (req) => systemOf(req, 'billing'));
registerOss(app, svc, (req) => { const s = sessionOf(req); return (s && employeeOf(s)) || fail('UNAUTHORIZED', 'Нужно войти в систему.'); });
registerOps(app, svc, (req) => { const s = sessionOf(req); return (s && employeeOf(s)) || fail('UNAUTHORIZED', 'Нужно войти в систему.'); }, systemOf);   // техучёт: каталог, TMF652/655, тикеты CRM

/* ── 15.12: «Требуется проверка», а шкаф адреса известен по исполнительной схеме — сотрудник подтверждает обследование из консоли
   (тот же MCP confirm_survey: новая сеть не создаётся) и, если роль может, бронирует порт ожидающим заказам (reserve_port, наименьший свободный) ── */
app.post('/api/survey/confirm', async (req, res, next) => {
  try {
    const role = roleOf(req);
    acc.requireFunction(role, 'confirm_survey');
    const address_id = String(req.body?.address_id ?? '');
    if (!address_id) fail('VALIDATION_ERROR', 'Укажите address_id.');
    const a = db.prepare('SELECT id, serving_box_id FROM addresses WHERE id = ?').get(address_id) as { id: string; serving_box_id: string | null } | undefined;
    if (!a) fail('ADDRESS_NOT_FOUND', `Адрес ${address_id} не найден.`, { address_id });
    if (!a!.serving_box_id) fail('VALIDATION_ERROR', 'Шкафа этого адреса нет на исполнительной схеме — обследование проводит инсталлятор на месте (число квартир, ОРК, порты).', { address_id });
    const mcp = await getMcp(role);
    const s = await mcp.call('confirm_survey', { address_id, note: 'Подтверждено в консоли: шкаф по исполнительной схеме' });
    if (!s.ok) { res.status(409).json(s.data); return; }
    const reserved: any[] = [];
    if (acc.can(role, 'reserve_port')) {
      const waiting = db.prepare(`SELECT o.id FROM orders o WHERE o.address_id = ? AND o.status = 'new'
        AND NOT EXISTS (SELECT 1 FROM box_ports p WHERE p.order_id = o.id) ORDER BY o.created_at`).all(address_id) as { id: string }[];
      for (const o of waiting) {
        const r = await mcp.call('reserve_port', { order_id: o.id, address_id });
        reserved.push({ order_id: o.id, ok: r.ok, ...(r.ok ? { port: r.data?.port_number ?? r.data?.number ?? null, port_id: r.data?.port_id ?? null } : { error: r.data?.error }) });
      }
    }
    res.json({ survey: s.data, reserved });
  } catch (e) { next(e); }
});

/* ── «Проверить ещё раз» для красной квартиры: повторная активация через MCP (в демо — симулятор) ── */
app.post('/api/recheck', async (req, res, next) => {
  try {
    const role = roleOf(req);
    acc.requireFunction(role, 'simulate_activation');
    const { order_id, ont_serial } = (req.body ?? {}) as { order_id?: string; ont_serial?: string };
    if (!order_id && !ont_serial) fail('VALIDATION_ERROR', 'Укажите order_id или ont_serial.');
    const mcp = await getMcp(role);
    const r = await mcp.call('simulate_activation', { ...(order_id ? { order_id } : { ont_serial }), outcome: 'success' });
    res.status(r.ok ? 200 : 409).json(r.data);
  } catch (e) { next(e); }
});

/* ── TR-069 из паспорта роутера: пинг и перезагрузка через MCP от имени инженера техучёта ── */
app.post('/api/device/:action', async (req, res, next) => {
  try {
    const role = roleOf(req);
    const tool = ({ ping: 'run_ping', reboot: 'reboot_device' } as Record<string, string>)[String(req.params.action)] ?? fail('VALIDATION_ERROR', 'Действие: ping или reboot.');
    const { ont_serial, host } = (req.body ?? {}) as { ont_serial?: string; host?: string };
    if (!ont_serial) fail('VALIDATION_ERROR', 'Укажите ont_serial.');
    acc.requireFunction(role, tool);
    const r = await (await getMcp(role)).call(tool, tool === 'run_ping' ? { ont_serial, ...(host ? { host } : {}) } : { ont_serial });
    res.status(r.ok ? 200 : r.data?.error?.code === 'VALIDATION_ERROR' ? 422 : 409).json(r.data);
  } catch (e) { next(e); }
});

/** when this process started: after an update it tells whether the new code is already running */
const STARTED = new Date().toISOString();
app.get('/api/health', (_req, res) => { res.json({ ok: true, version: stateVersion(db), db: dbPath(), mode: 'simulator', started: STARTED, bus: svc.busStats().outbox }); });
// 28.12: несколько открытых экранов спрашивают один и тот же снимок (500 КБ) каждые секунды — готовый ответ, пока база не менялась (не старше 3 с)
let shot: { key: string; at: number; body: string } | null = null;
const dbState = () => `${(db.prepare('SELECT total_changes() AS n').get() as { n: number }).n}/${(db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version}`;
app.get('/api/snapshot', (_req, res, next) => {
  try {
    if (!shot || shot.key !== dbState() || Date.now() - shot.at > 3000) { const body = JSON.stringify({ ok: true, ...svc.snapshot() }); shot = { key: dbState(), at: Date.now(), body }; }
    res.type('application/json').send(shot.body);
  } catch (e) { next(e); }
});
app.get('/api/addresses/:id/check', wrap((req) => svc.checkAddress(String(req.params.id))));
app.get('/api/orders/:id', wrap((req) => svc.getOrderStatus(String(req.params.id))));
app.get('/api/terminals/:serial', wrap((req) => svc.getTerminal(String(req.params.serial))));
app.get('/api/locations', wrap((req) => svc.findLocation({ query: qs(req.query.q), rka_id: qs(req.query.rka), location_id: qs(req.query.id), limit: req.query.limit ? Number(req.query.limit) : undefined })));
app.get('/api/qr/:payload', wrap((req) => svc.resolveQr(String(req.params.payload))));
app.get('/api/catalog', wrap(() => svc.getCatalog()));

/* ── Шина событий ── */
app.get('/api/bus', wrap(() => svc.busStats()));
app.get('/api/bus/:topic', wrap((req) => svc.getEventFeed({
  topic: String(req.params.topic), from_offset: req.query.from != null ? Number(req.query.from) : undefined,
  limit: req.query.limit ? Number(req.query.limit) : undefined, group_id: qs(req.query.group), commit: req.query.commit === 'true',
})));

/* ── TM Forum Open API (чтение) ── */
const TMF = '/tmf-api';
app.get(`${TMF}/geographicAddressManagement/v4/geographicAddress/:id`, raw((req) => svc.tmfGeographicAddress(String(req.params.id))));
app.get(`${TMF}/geographicAddressManagement/v4/geographicAddress`, raw((req) => {
  const r = svc.findLocation({ query: qs(req.query.q), rka_id: qs(req.query.rkaId), limit: 50 });
  return r.results.map((x) => svc.tmfGeographicAddress(x.id));
}));
app.get(`${TMF}/geographicLocation/v4/geographicLocation/:id`, raw((req) => svc.tmfGeographicLocation(String(req.params.id))));
app.get(`${TMF}/resourceInventoryManagement/v5/resource/:id`, raw((req) => svc.tmfResource(String(req.params.id))));
/* TMF634 Resource Catalog v5.0.0: ResourceSpecification. Все типы каталога — физическое оборудование и сооружения → PhysicalResourceSpecification. */
const tmfSpec = (s: { id: string; category: string; name: string; version: number; port_count: number | null; attrs: Record<string, unknown> }) => {
  const chars: Record<string, unknown> = { ...(s.port_count != null ? { portCount: s.port_count } : {}), ...s.attrs };
  return {
    id: s.id, href: `${TMF}/resourceCatalog/v5/resourceSpecification/${encodeURIComponent(s.id)}`, '@type': 'PhysicalResourceSpecification',
    name: s.name, version: String(s.version), category: s.category,
    resourceSpecCharacteristic: Object.entries(chars).map(([name, value]) => {
      const valueType = typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value === 'boolean' ? 'boolean' : 'string';
      const vt = valueType[0].toUpperCase() + valueType.slice(1);
      // Тип значения — как в примерах официальной схемы TMF634 v5 (IntegerCharacteristicValueSpecification / StringCharacteristicValueSpecification)
      return { '@type': 'CharacteristicSpecification', name, valueType, configurable: false, minCardinality: 1, maxCardinality: 1,
        characteristicValueSpecification: [{ '@type': `${vt}CharacteristicValueSpecification`, valueType, isDefault: true, value }] };
    }),
  };
};
app.get(`${TMF}/resourceCatalog/v5/resourceSpecification`, raw(() => svc.getCatalog().resource_specifications.map(tmfSpec)));
app.get(`${TMF}/resourceCatalog/v5/resourceSpecification/:id`, raw((req) => {
  const s = svc.getCatalog().resource_specifications.find((x) => x.id === String(req.params.id));
  return s ? tmfSpec(s) : fail('ELEMENT_NOT_FOUND', `Спецификация ${req.params.id} не найдена.`, { id: req.params.id });
}));

/* TMF645 Service Qualification v5.0.0: CheckServiceQualification.
 * POST создаёт проверку; адрес — serviceQualificationItem[].service.place[].place.id (ADDR-…, LOC-… или код РКА).
 * Проверка синхронная (state = done). id кодирует адреса, поэтому GET /{id} пересчитывает результат по текущему состоянию. */
const SQ = `${TMF}/serviceQualificationManagement/v5/checkServiceQualification`;
const sqId = (places: string[]) => `CSQ-${Buffer.from(JSON.stringify(places)).toString('base64url')}`;
const sqPlaces = (id: string): string[] => {
  try {
    const v = JSON.parse(Buffer.from(id.replace(/^CSQ-/, ''), 'base64url').toString());
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v;
  } catch { /* не наш id */ }
  return fail('ELEMENT_NOT_FOUND', `Проверка ${id} не найдена.`, { id });
};
const tmfCheck = (places: string[], record?: Ctx) => {
  const now = new Date().toISOString();
  const items = places.map((place, i) => {
    const r = (record ? svc.qualify(record, place) : svc.checkAddress(place)) as any;
    const addrId = r.address.location_id ?? r.address.id;
    return {
      '@type': 'CheckServiceQualificationItem', id: String(i + 1), state: 'done', qualificationResult: r.tmf.qualificationResult, expirationDate: r.tmf.expirationDate,
      service: { '@type': 'Service', place: [{ '@type': 'RelatedPlaceRefOrValue', role: 'installationAddress',
        place: { '@type': 'PlaceRef', id: addrId, href: `${TMF}/geographicAddressManagement/v4/geographicAddress/${encodeURIComponent(addrId)}`, '@referredType': 'GeographicAddress' } }] },
      eligibilityResultReason: r.tmf.eligibilityResultReason ?? (r.feasibility === 'available' ? [] : [{ '@type': 'EligibilityResultReason', code: r.feasibility, label: r.reason ?? r.label }]),
      appointmentRequired: r.tmf.appointmentRequired, alternateServiceProposal: r.tmf.alternateServiceProposal,
    };
  });
  const id = sqId(places);
  return {
    id, href: `${SQ}/${id}`, '@type': 'CheckServiceQualification', state: 'done', provideResultReason: true,
    checkServiceQualificationDate: now, effectiveQualificationDate: now,
    qualificationResult: items.every((x) => x.qualificationResult === 'qualified') ? 'qualified' : 'unqualified',
    serviceQualificationItem: items,
  };
};
app.post(SQ, (req, res, next) => {
  try {
    const items: any[] = Array.isArray(req.body?.serviceQualificationItem) && req.body.serviceQualificationItem.length
      ? req.body.serviceQualificationItem : fail('VALIDATION_ERROR', 'serviceQualificationItem обязателен (TMF645).');
    const places = items.map((it) => {
      const p = (it?.service?.place ?? []).map((x: any) => x?.place?.id).find(Boolean);
      return p ? String(p) : fail('VALIDATION_ERROR', 'Нужен serviceQualificationItem[].service.place[].place.id — адрес проверки.');
    });
    res.status(201).json(tmfCheck(places, { channel: 'integration', tool: 'TMF645 POST /checkServiceQualification', actor: 'integration:tmf645' }));
  } catch (e) { next(e); }
});
app.get(`${SQ}/:id`, raw((req) => tmfCheck(sqPlaces(String(req.params.id)))));


/* ── TM Forum: стык с Биллингом (TMF641 v4.2.0 Service Ordering, TMF638 v5.0.0 Service Inventory) ── */
const SO = `${TMF}/serviceOrdering/v4`;
const SI = `${TMF}/serviceInventory/v5`;
app.post(`${SO}/serviceOrder`, (req, res, next) => {
  try {
    const sys = systemOf(req, 'billing');
    const r = svc.createServiceOrder(integ('TMF641 POST /serviceOrder', sys), req.body);
    res.status(r.created ? 201 : 200).json(r.order);
  } catch (e) { next(e); }
});
app.get(`${SO}/serviceOrder`, raw((req) => svc.listServiceOrders({ externalId: qs(req.query.externalId), state: qs(req.query.state) })));
app.get(`${SO}/serviceOrder/:id`, raw((req) => svc.getServiceOrder(String(req.params.id))));
for (const [base, api] of [[SO, 'serviceOrdering'], [SI, 'serviceInventory'], [`${TMF}/serviceProblemManagement/v5`, 'serviceProblemManagement']] as const) {
  app.post(`${base}/hub`, (req, res, next) => { try { systemOf(req, 'billing'); res.status(201).json(svc.registerHub(api, req.body ?? {})); } catch (e) { next(e); } });
  app.delete(`${base}/hub/:id`, (req, res, next) => { try { systemOf(req, 'billing'); svc.deleteHub(api, String(req.params.id)); res.status(204).end(); } catch (e) { next(e); } });
}
app.get(`${SI}/service`, raw((req) => svc.listTmfServices({ state: qs(req.query.state), operatingStatus: qs(req.query.operatingStatus) })));
app.get(`${SI}/service/:id`, raw((req) => svc.tmfService(String(req.params.id))));
/* ── TM Forum: сотрудники, роли, права (TMF632 / TMF669 / TMF672). Чтение — вошедший сотрудник или система с токеном ── */
const requireDirectory = (req: Request) => {
  const t = tokenOf(req);
  if (!sessionOf(req) && !(t && TOKENS[t])) fail('UNAUTHORIZED', 'Нужен вход сотрудника или токен системы.');
};
const directory = (fn: (req: Request) => unknown) => raw((req) => { requireDirectory(req); return fn(req); });
app.get(`${acc.TMF_PARTY}/individual`, directory(() => acc.listIndividuals()));
app.get(`${acc.TMF_PARTY}/individual/:id`, directory((req) => acc.getIndividual(String(req.params.id))));
app.get(`${acc.TMF_PARTY_ROLE}/partyRole`, directory(() => acc.listPartyRoles()));
app.get(`${acc.TMF_PARTY_ROLE}/partyRole/:id`, directory((req) => acc.getPartyRole(String(req.params.id))));
app.get(`${acc.TMF_PARTY_ROLE}/partyRoleSpecification`, directory(() => acc.listPartyRoleSpecifications()));
app.get(`${acc.TMF_PARTY_ROLE}/partyRoleSpecification/:id`, directory((req) => acc.getPartyRoleSpecification(String(req.params.id))));
app.get(`${acc.TMF_PERM}/permissionSpecification`, directory(() => acc.listPermissionSpecifications()));
app.get(`${acc.TMF_PERM}/permissionSpecification/:id`, directory((req) => acc.getPermissionSpecification(String(req.params.id))));
app.get(`${acc.TMF_PERM}/permissionSpecificationSet`, directory(() => acc.listPermissionSpecificationSets()));
app.get(`${acc.TMF_PERM}/permissionSpecificationSet/:id`, directory((req) => acc.getPermissionSpecificationSet(String(req.params.id))));
app.get(`${acc.TMF_PERM}/permissionSet`, directory((req) => acc.listPermissionSets({ principal: qs(req.query['user.securityPrincipal.id']) })));
app.get(`${acc.TMF_PERM}/permissionSet/:id`, directory((req) => acc.getPermissionSet(String(req.params.id))));
app.post(`${acc.TMF_PERM}/checkPermission`, (req, res, next) => { try { requireDirectory(req); res.status(201).json(acc.checkPermission(req.body)); } catch (e) { next(e); } });
app.get(`${acc.TMF_PERM}/checkPermission/:id`, directory((req) => acc.getCheckPermission(String(req.params.id))));

/** 14.12: адреса, где помещение уже на линии с заказом, — биллинг держит у себя этот список, чтобы карта сразу говорила «уже подключён» */
app.get('/api/integration/connected-addresses', wrap((req) => { systemOf(req, 'billing'); return svc.connectedAddresses(); }));
app.get('/api/integration/tmf-deliveries', wrap(() => svc.tmfDeliveryStats()));

/* Обработчик заказов и доставка уведомлений слушателям. Токен слушателя — по адресу (DALACOM_LISTENER_TOKENS, JSON {origin: token}). */
const LISTENER_TOKENS: Record<string, string> = (() => {
  try { return process.env.DALACOM_LISTENER_TOKENS ? JSON.parse(process.env.DALACOM_LISTENER_TOKENS) : { 'http://localhost:8787': 'demo-oss-token' }; } catch { return {}; }
})();
let tmfBusy = false;
setInterval(async () => {
  if (tmfBusy) return; tmfBusy = true;
  try { svc.processServiceOrders(); await svc.deliverTmf(20, (url) => { try { return LISTENER_TOKENS[new URL(url).origin]; } catch { return undefined; } }); }
  catch (e) { console.error('TMF relay:', (e as Error).message); } finally { tmfBusy = false; }
}, 500).unref();

/* ── Интеграционные события командных сервисов (только с токеном) ── */
app.post('/api/integration/activation-events', wrap((req) => {
  const sys = systemOf(req, 'network');
  // Источник определяется учётной записью: от сетевого блока — всегда «Стенд».
  return svc.submitActivationResult(integ('POST /activation-events', sys), { ...req.body, source: 'stand' });
}));
app.post('/api/integration/orders', wrap((req) => svc.registerOrder(integ('POST /orders', systemOf(req, 'orders')), req.body)));
/** Отмена заказа клиентом (CRM → модуль заказов): каскад по модели оборудования — снять бронь и вернуть ONT на склад либо оставить ONT по адресу.
 *  Канал DALACOM, тот же, что и регистрация заказа (POST /orders); в TMF641 аналог — задача CancelServiceOrder (целевой контракт). */
app.post('/api/integration/orders/:id/cancel', wrap((req) => svc.cancelOrder(integ('POST /orders/{id}/cancel', systemOf(req, 'orders')), String(req.params.id), (req.body ?? {}).reason)));
/* CRM согласовала визит после автотеста без выезда (TMF646 Appointment) → OSS заказывает наряд в WFM (бриф OSS, разд. 10) */
app.post('/api/integration/visit-appointments', wrap((req) => svc.receiveVisitAppointment(integ('POST /visit-appointments', systemOf(req, 'billing')), req.body ?? {})));
app.post('/api/integration/service-events', wrap((req) => {
  const sys = systemOf(req, 'billing');
  return svc.submitServiceEvent(integ('POST /service-events', sys), { ...req.body, source: 'billing' });
}));

/* ── SSE: живые обновления. Опрос версии базы раз в 250 мс ловит изменения из любого процесса. ── */
const clients = new Set<Response>();
app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`retry: 1500\nevent: version\ndata: ${JSON.stringify({ version: stateVersion(db) })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
let lastVersion = stateVersion(db);
setInterval(() => {
  const v = stateVersion(db);
  if (v === lastVersion) return;
  lastVersion = v;
  const last = db.prepare('SELECT id, action, order_id, channel, tool, source, actor, summary FROM events ORDER BY id DESC LIMIT 1').get();
  const msg = `event: version\ndata: ${JSON.stringify({ version: v, last_event: last })}\n\n`;
  for (const c of clients) c.write(msg);
}, 250).unref();
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 15000).unref();

/* ── Фоновые задачи: истечение резервов и ретрансляция outbox → шина ── */
setInterval(() => { try { svc.expireDue(); svc.publishOutbox(); } catch (e) { console.error('[bg]', (e as Error).message); } }, 1000).unref();

/* ── Статика собранного дашборда ── */
const dist = resolve(ROOT, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.get(/^(?!\/(api|tmf-api)\/).*/, (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(resolve(dist, 'index.html')); });
}

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  // Ошибки TM Forum API — в формате Error (code, reason, message, status)
  if (req.path.startsWith('/tmf-api/')) {
    const st = err instanceof DomainError ? (STATUS[err.code] ?? 409) : 500;
    res.status(st).json({ '@type': 'Error', code: err instanceof DomainError ? err.code : 'INTERNAL_ERROR', reason: err instanceof DomainError ? err.code : 'Internal error',
      message: String((err as Error)?.message ?? err), status: String(st) });
    return;
  }
  if (err instanceof DomainError) { res.status(STATUS[err.code] ?? 409).json(err.toJSON()); return; }
  res.status(500).json({ ok: false, error: { code: 'INTERNAL_ERROR', message: String((err as Error)?.message ?? err) } });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`DALACOM · дашборд и API: http://localhost:${port}`);
  console.log(`  база: ${dbPath()}${existsSync(dist) ? '' : '\n  (дашборд не собран — выполните npm run build или используйте npm run dev)'}`);
});
