/**
 * WFM: наряды инсталляторов. Права — TMF672 сотрудника:
 *   Инсталлятор (wfm_execute)                    видит и выполняет только свои наряды: этапы, сканы, фото, подпись, материалы, закрытие.
 *   Руководитель полевой службы (wfm_dispatch)  доска: назначить, переназначить, отложить, вернуть в автоназначение.
 *   Инсталлятор сам сканирует материалы при получении на складе и при сдаче (правила 37, 41).
 *   Руководитель, ЦУС, инженер — доску видят, ничего не меняют.
 * Для соседних систем (CRM / биллинг, токен системы billing):
 *   TMF646 v4: POST searchTimeSlot, POST appointment (бронь точного времени), PATCH appointment/{id} (confirmed / cancelled), GET appointment;
 *   TMF697 v4: POST workOrder (наряд + автоназначение по баллам), POST cancelWorkOrder, GET workOrder;
 *   мобильное рабочее место инсталлятора в приложении биллинга: /api/integration/wfm/… (этапы, «Монтаж готов», результат проверки услуги,
 *   «Не могу исправить», «Не выйду», «Не могу продолжить»).
 */
import type { Express, Request, Response, NextFunction } from 'express';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { createService, Ctx } from '../core/service.ts';
import { fail } from '../core/errors.ts';
import { ROOT } from '../core/db.ts';
import { ROLES } from '../core/roles.ts';
import * as acc from '../core/access.ts';

type Svc = ReturnType<typeof createService>;
const FILES = resolve(ROOT, 'data', 'wfm');
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export function registerWfm(app: Express, svc: Svc, whoOf: (req: Request) => acc.Employee, billingOf?: (req: Request) => unknown) {
  const w = svc.wfm;
  /** Запись от соседней системы — только с токеном биллинга (CRM в составе BSS). */
  const billing = (req: Request) => (billingOf ? billingOf(req) : fail('UNAUTHORIZED', 'Интеграция не настроена.'));
  const integ = (tool: string): Ctx => ({ channel: 'integration', tool, actor: 'integration:billing' });
  // Угроза срыва (правило 30): система сама проверяет наряды и реагирует — переназначение → событие в CRM → исключение руководителю.
  const sweepMs = Number(process.env.DALACOM_WFM_SWEEP_MS ?? 60_000);
  if (sweepMs > 0) setInterval(() => { try { w.sweepJeopardy(); } catch (e) { console.error('WFM угроза срыва:', (e as Error).message); } }, sweepMs).unref();
  // Распределитель: накануне — оптимизация маршрутов на завтра, в начале смены — окончательное закрепление нарядов
  if (sweepMs > 0) setInterval(() => { try { w.planSweep(); } catch (e) { console.error('WFM распределитель:', (e as Error).message); } }, sweepMs).unref();
  // График смен: при запуске и дальше сам продлевается вперёд — иначе свободные времена визита однажды кончаются
  const shifts = () => { try { const r = w.extendShifts(); if (r.added) console.log(`График смен продлён: инсталляторов ${r.installers.length}, смен ${r.added}`); } catch (e) { console.error('WFM график смен:', (e as Error).message); } };
  shifts();
  if (sweepMs > 0) setInterval(shifts, sweepMs).unref();
  const ctxOf = (e: acc.Employee, tool: string): Ctx => ({ channel: 'staff', tool, actor: `${ROLES[e.role].name} ${e.givenName} ${e.familyName} (${e.login})` });
  const ok = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    try { res.json({ ok: true, ...(fn(req) as object) }); } catch (err) { next(err); }
  };
  /** Инсталлятор ограничен своими нарядами; администратор может действовать за любого (installer_id не проверяется). */
  const installerScope = (e: acc.Employee) => (e.role === 'installer' ? (e.installerId ?? fail('FORBIDDEN', 'У учётной записи нет карточки инсталлятора.')) : null);

  app.get('/api/wfm/my', ok((req) => {
    const e = whoOf(req);
    const inst = e.installerId ?? (e.role === 'admin' ? String(req.query.installer ?? 'INST-01') : fail('FORBIDDEN', 'Экран «Мой день» — для инсталлятора.'));
    return w.myDay(inst);
  }));
  /** Доска полевой службы — с данными абонентов всех нарядов: руководителю полевой службы, оператору центра управления, руководству (чтение), администратору. */
  const BOARD_ROLES = ['admin', 'field_lead', 'noc', 'viewer'];
  app.get('/api/wfm/board', ok((req) => { const e = whoOf(req); if (!BOARD_ROLES.includes(e.role)) fail('FORBIDDEN', 'Доска нарядов — для руководителя полевой службы.'); return w.board(); }));
  app.get('/api/wfm/wo/:id', ok((req) => {
    const e = whoOf(req);
    const v = w.view(String(req.params.id));
    if (e.role === 'installer' && v.assignment?.installer_id !== e.installerId) fail('FORBIDDEN', `Наряд ${v.id} назначен не вам.`);
    return { work_order: v };
  }));
  app.post('/api/wfm/wo/:id/act', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    const b = req.body ?? {};
    if (b.action === 'complete') return w.complete(ctxOf(e, 'wfm_complete'), String(req.params.id), installerScope(e));
    if (b.action === 'install_ready' || b.action === 'retest') return w.installReady(ctxOf(e, `wfm_${b.action}`), String(req.params.id), installerScope(e), b.action === 'retest');
    return w.act(ctxOf(e, `wfm_${String(b.action)}`), String(req.params.id), installerScope(e), b);
  }));
  app.post('/api/wfm/wo/:id/lead', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_dispatch');
    return w.lead(ctxOf(e, 'wfm_dispatch'), String(req.params.id), req.body ?? {});
  }));
  /** Смена инсталлятора: «Начать смену», «Не выйду», «Не могу продолжить». */
  app.post('/api/wfm/my/shift', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    const inst = e.installerId ?? (e.role === 'admin' ? String(req.body?.installer_id ?? 'INST-01') : fail('FORBIDDEN', 'Смена — у инсталлятора.'));
    return w.shiftAct(ctxOf(e, `wfm_shift_${String(req.body?.action)}`), inst, req.body ?? {});
  }));
  /** Руководитель полевой службы: оптимизировать маршруты на день (по умолчанию — завтра) и закрепить наряды дня (по умолчанию — сегодня) — вручную, раньше планировщика. */
  // радиусы соседства теневого распределителя по населённым пунктам (решение 13.12)
  app.get('/api/wfm/zone-radius', ok((req) => { const e = whoOf(req); acc.requireFunction(e.role, 'wfm_dispatch'); return w.zoneRadii(); }));
  app.put('/api/wfm/zone-radius', ok((req) => { const e = whoOf(req); acc.requireFunction(e.role, 'wfm_dispatch'); return w.setZoneRadius(ctxOf(e, 'wfm_zone_radius'), String(e.role), req.body ?? {}); }));
  app.post('/api/wfm/dispatch-mode', ok((req) => { const e = whoOf(req); acc.requireFunction(e.role, 'wfm_dispatch'); return w.setDispatchMode(ctxOf(e, 'wfm_dispatch_mode'), String(e.role), req.body ?? {}); }));
  app.post('/api/wfm/routes/optimize', ok((req) => { const e = whoOf(req); acc.requireFunction(e.role, 'wfm_dispatch'); return w.optimizeDay(ctxOf(e, 'wfm_routes_optimize'), req.body?.day ? String(req.body.day) : undefined, { apply: req.body?.apply === true }); }));
  app.post('/api/wfm/routes/firm', ok((req) => { const e = whoOf(req); acc.requireFunction(e.role, 'wfm_dispatch'); return w.firmDay(ctxOf(e, 'wfm_routes_firm'), req.body?.day ? String(req.body.day) : undefined); }));
  /** Руководитель полевой службы: «Внести отсутствие», «Подтвердить невыход» / «Опаздывает», «Снять с линии», решение по «Не выйду». */
  app.post('/api/wfm/crew/:id', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_dispatch');
    return w.crewAct(ctxOf(e, `wfm_crew_${String(req.body?.action)}`), String(req.params.id), req.body ?? {});
  }));
  /** Материалы на руках: инсталлятор сканирует при получении на складе (правило 37) и при сдаче — сверка с учётом (правило 41). */
  const matInst = (e: acc.Employee, b: any) => e.installerId ?? (e.role === 'admin' ? String(b.installer_id ?? 'INST-01') : fail('FORBIDDEN', 'Материалы на руках — у инсталлятора.'));
  app.post('/api/wfm/materials/receive', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    return w.receiveMaterials(ctxOf(e, 'wfm_materials_receive'), matInst(e, req.body ?? {}), req.body?.items);
  }));
  app.post('/api/wfm/materials/return', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    return w.returnMaterials(ctxOf(e, 'wfm_materials_return'), matInst(e, req.body ?? {}), req.body?.items);
  }));
  app.post('/api/wfm/exceptions/:id/resolve', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_dispatch');
    return w.resolveException(ctxOf(e, 'wfm_dispatch'), String(req.params.id), req.body?.note);
  }));
  app.get('/api/wfm/materials/:inst', ok((req) => {
    const e = whoOf(req); const inst = String(req.params.inst);
    if (e.role === 'installer' && inst !== e.installerId) fail('FORBIDDEN', 'Это материалы другого инсталлятора.');
    return w.materialsOf(inst);
  }));

  /** Фото и подпись: data URL (JPEG/PNG/WebP, до 6 МБ) → файл data/wfm/<наряд>/…; в наряде хранится ссылка. */
  app.post('/api/wfm/upload', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    const b = req.body ?? {};
    const v = w.view(String(b.work_order ?? ''));
    if (e.role === 'installer' && v.assignment?.installer_id !== e.installerId) fail('FORBIDDEN', `Наряд ${v.id} назначен не вам.`);
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data ?? ''));
    if (!m) fail('VALIDATION_ERROR', 'Нужна картинка JPEG, PNG или WebP.');
    const ext = m![1] === 'jpeg' ? 'jpg' : m![1];
    const buf = Buffer.from(m![2], 'base64');
    if (buf.length > 6 * 1024 * 1024) fail('VALIDATION_ERROR', 'Файл больше 6 МБ.');
    const dir = resolve(FILES, v.id);
    mkdirSync(dir, { recursive: true });
    const name = `${String(b.kind ?? 'photo').replace(/[^a-z_]/g, '')}-${Date.now()}.${ext}`;
    writeFileSync(resolve(dir, name), buf);
    return { url: `/api/wfm/file/${v.id}/${name}` };
  }));
  app.get('/api/wfm/file/:wo/:name', (req, res, next) => {
    try {
      const e = whoOf(req);
      const wo = String(req.params.wo).replace(/[^A-Z0-9-]/gi, '');
      // фото и подпись абонента — инсталлятору только по своему наряду
      if (e.role === 'installer' && w.view(wo).assignment?.installer_id !== e.installerId) fail('FORBIDDEN', 'Файл чужого наряда.');
      const name = String(req.params.name);
      if (!/^[a-z_]+-\d+\.(jpg|png|webp)$/.test(name)) fail('ELEMENT_NOT_FOUND', 'Файл не найден.');
      const p = resolve(FILES, wo, name);
      if (!existsSync(p)) fail('ELEMENT_NOT_FOUND', 'Файл не найден.');
      res.setHeader('Content-Type', MIME[name.split('.').pop()!] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.end(readFileSync(p));
    } catch (err) { next(err); }
  });

  /* ── TM Forum: TMF697 v4 Work Order, TMF646 v4 Appointment ── */
  const raw = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { res.json(fn(req)); } catch (err) { next(err); } };
  const pick = (o: Record<string, unknown>, fields?: unknown) => {
    if (!fields) return o;
    const keep = new Set(['id', 'href', '@type', ...String(fields).split(',').map((s) => s.trim())]);
    return Object.fromEntries(Object.entries(o).filter(([k]) => keep.has(k)));
  };
  app.get('/tmf-api/workOrderManagement/v4/workOrder', raw((req) => {
    let list = w.listWorkOrders().map((v) => w.tmfWorkOrder(v.id));
    if (req.query.state) list = list.filter((x) => x.state === String(req.query.state));
    if (req.query.category) list = list.filter((x) => x.category === String(req.query.category));
    return list.map((x) => pick(x as Record<string, unknown>, req.query.fields));
  }));
  app.get('/tmf-api/workOrderManagement/v4/workOrder/:id', raw((req) => pick(w.tmfWorkOrder(String(req.params.id)) as Record<string, unknown>, req.query.fields)));
  app.get('/tmf-api/appointment/v4/appointment', raw((req) => {
    let list = w.listWorkOrders().filter((v) => v.appointment).map((v) => w.tmfAppointment(v.appointment!.id));
    if (req.query.status) list = list.filter((x) => x.status === String(req.query.status));
    return list.map((x) => pick(x as Record<string, unknown>, req.query.fields));
  }));
  app.get('/tmf-api/appointment/v4/appointment/:id', raw((req) => pick(w.tmfAppointment(String(req.params.id)) as Record<string, unknown>, req.query.fields)));
  app.post('/tmf-api/appointment/v4/searchTimeSlot', (req, res, next) => { try { res.status(201).json(w.tmfSearchTimeSlot(req.body ?? {})); } catch (err) { next(err); } });
  const created = (fn: (req: Request) => unknown, code = 201) => (req: Request, res: Response, next: NextFunction) => { try { res.status(code).json(fn(req)); } catch (err) { next(err); } };
  app.post('/tmf-api/appointment/v4/appointment', created((req) => { billing(req); return w.tmfAppointment(w.apiBookAppointment(integ('TMF646 POST /appointment'), req.body ?? {}).id); }));
  app.patch('/tmf-api/appointment/v4/appointment/:id', created((req) => { billing(req); return w.tmfAppointment(w.apiPatchAppointment(integ('TMF646 PATCH /appointment'), String(req.params.id), req.body ?? {}).id); }, 200));
  app.post('/tmf-api/workOrderManagement/v4/workOrder', (req, res, next) => {
    try { billing(req); const r = w.apiCreateWorkOrder(integ('TMF697 POST /workOrder'), req.body ?? {}); res.status(r.created ? 201 : 200).json(w.tmfWorkOrder(r.id)); } catch (err) { next(err); }
  });
  app.post('/tmf-api/workOrderManagement/v4/cancelWorkOrder', created((req) => { billing(req); return w.apiCancelWorkOrder(integ('TMF697 POST /cancelWorkOrder'), req.body ?? {}); }));

  /* ── Мобильное рабочее место инсталлятора в приложении биллинга: те же действия и правила, что в «Мой день»; installer_id — исполнитель ── */
  const I = '/api/integration/wfm';
  const instOf = (b: any) => { const id = String(b?.installer_id ?? '').trim(); return id || fail('VALIDATION_ERROR', 'Нужен installer_id — инсталлятор, от имени которого действие.'); };
  const ictx = (tool: string, inst: string): Ctx => ({ channel: 'integration', tool, actor: `integration:billing (${inst})` });
  app.get(`${I}/installer/:id/day`, ok((req) => { billing(req); return w.myDay(String(req.params.id)); }));
  app.get(`${I}/workOrder/:id`, ok((req) => { billing(req); return { work_order: w.view(String(req.params.id)) }; }));
  app.post(`${I}/workOrder/:id/act`, ok((req) => {
    billing(req);
    const b = req.body ?? {};
    const inst = instOf(b);
    const id = String(req.params.id);
    if (b.action === 'complete') return w.complete(ictx('wfm_complete', inst), id, inst);
    if (b.action === 'install_ready' || b.action === 'retest') return w.installReady(ictx(`wfm_${b.action}`, inst), id, inst, b.action === 'retest');
    return w.act(ictx(`wfm_${String(b.action)}`, inst), id, inst, b);
  }));
  // Демо: кладовщик выдаёт ONT со склада под заказ наряда (в жизни — экран «Склад УТО» техучёта, issue_terminal)
  app.post(`${I}/workOrder/:id/demo-issue`, ok((req) => {
    billing(req);
    const v = w.view(String(req.params.id));
    const inst = v.assignment?.installer_id ?? fail('VALIDATION_ERROR', 'Наряд ещё не назначен.');
    if (!v.order_id) fail('VALIDATION_ERROR', 'У наряда нет заказа.');
    if (v.ont && v.ont.status === 'issued' && v.ont.installer_id === inst) return { ok: true, message: `ONT ${v.ont.serial} уже у вас.` };
    // 14.12: модель должна тянуть скорость тарифа заказа (целевой профиль), иначе OSS откажет в профиле после оплаты
    const serial = svc.compatibleStockOnt(v.order_id!) ?? fail('TERMINAL_UNAVAILABLE', 'На складе нет ONT, подходящего к скорости тарифа, — сообщите кладовщику.');
    const r = svc.issueTerminal({ channel: 'integration', tool: 'issue_terminal', actor: 'Кладовщик склада УТО (демо)' }, serial, v.order_id!, inst, `Выдача под наряд ${v.id}`) as any;
    return { ok: true, message: r.message, ont_serial: serial };
  }));
  app.post(`${I}/installer/:id/shift`, ok((req) => { billing(req); const inst = String(req.params.id); return w.shiftAct(ictx(`wfm_shift_${String(req.body?.action)}`, inst), inst, req.body ?? {}); }));
  /** Статус инсталлятора из биллинга (TMF669 PartyRole «availability»): не на смене — отсутствие в WFM, работы переназначаются. */
  app.post(`${I}/installer/:id/availability`, ok((req) => { billing(req); const inst = String(req.params.id); return w.setAvailability({ ...ictx('wfm_availability', inst), actor: req.body?.by ? String(req.body.by) : `integration:billing (${inst})` }, inst, req.body ?? {}); }));
  app.post(`${I}/installer/:id/materials/receive`, ok((req) => { billing(req); const inst = String(req.params.id); return w.receiveMaterials(ictx('wfm_materials_receive', inst), inst, req.body?.items); }));
  app.post(`${I}/installer/:id/materials/return`, ok((req) => { billing(req); const inst = String(req.params.id); return w.returnMaterials(ictx('wfm_materials_return', inst), inst, req.body?.items); }));
  app.get('/tmf-api/workManagement/v4/workSpecification', raw(() => w.specs().map((s) => ({
    id: s.id, href: `/tmf-api/workManagement/v4/workSpecification/${s.id}`, '@type': 'WorkSpecification', name: s.name, description: s.description,
    isAppointmentRequired: s.appointment, lifecycleStatus: 'active',
    specCharacteristic: [
      { name: 'standardDuration', valueType: 'integer', value: s.duration_min, unitOfMeasure: 'minutes' },
      { name: 'skillCode', valueType: 'string', value: s.skill },
      ...(s.sla_hours ? [{ name: 'slaHours', valueType: 'number', value: s.sla_hours }] : []),
      { name: 'requiredToClose', valueType: 'array', value: s.required },
      { name: 'materialNorm', valueType: 'object', value: s.norm },
    ],
  }))));
}
