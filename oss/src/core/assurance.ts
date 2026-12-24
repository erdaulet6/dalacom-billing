/**
 * Экраны 5, 6, 7 и 10 пакета OSS/WFM (бриф 03_OSS_brief_dlya_fabriki.md):
 *   7  Аварии — ServiceProblem (TMF656 v5.0.0) и Alarm (TMF642 v5). Массовая (OLT, PON, сплиттер, ОРК) — priority 1,
 *      единичная (один ONT) — priority 5. Сроки: принять 15 мин; решить 1 ч (массовая) / 72 ч (единичная).
 *      Статусы: acknowledged → inProgress → resolved → closed; held, pending, rejected, cancelled.
 *      «Отметить решённой» — только после успешного теста (все алармы сняты), «Закрыть» — только решённую.
 *   5  Ограничения и белый список — услуги с operatingStatus = limited (TMF638 v5): state остаётся active,
 *      1 Мбит/с + белый список; белый список — LogicalResource TMF639 «Политика ограниченного доступа», версия — resourceVersion.
 *   6  Загрузки и расхождения учёта (расширение; аналог importJob TMF634, сверка TAM 7.2): новое — создать,
 *      совпало — обновить, расхождение — запись «расхождение учёта» с тремя решениями: исправить учёт / наряд на сеть (TMF697) / принять как есть.
 *   10 Обзор для руководителя — показатели из файла 08 (только чтение).
 */
import type { Db } from './db.ts';
import { nowIso } from './db.ts';
import { fail } from './errors.ts';
import type { Ctx } from './service.ts';
import type { Wfm } from './wfm.ts';
import { SETTINGS } from './settings.ts';
import { createTechAcc } from './techacc.ts';
import { readXlsx } from './xlsx.ts';

export const SLA = { acceptMin: 15, massMin: 60, singleMin: 72 * 60 } as const;
export const PST_RU: Record<string, string> = { acknowledged: 'Принята', inProgress: 'В работе', resolved: 'Решена, ждёт подтверждения', closed: 'Закрыта',
  rejected: 'Отклонена', held: 'Отложена', pending: 'Ожидает информации', cancelled: 'Отменена' };
const OPEN = ['acknowledged', 'inProgress', 'held', 'pending'];

type Problem = { id: string; name: string; description: string; category: 'optics' | 'equipment'; priority: number; reason: string; status: string; status_change_date: string;
  status_change_reason: string | null; creation_date: string; last_update: string; resolution_date: string | null; mass: number; affected_service: string; affected_resource: string;
  affected_location: string | null; root_cause_resource: string | null; root_cause_text: string | null; originator_party: string; responsible_party: string | null;
  trouble_tickets: number; incident_id: string | null; work_order_id: string | null; accepted_at: string | null; note: string;
  stage?: string | null; stage_before?: string | null; eta?: string | null; diagnosis?: string | null; verification?: string | null; executor?: string | null;
  territory?: string | null; suspected?: number; sim?: string | null; escalated?: number; problem_type?: string | null };
type Alarm = { id: string; external_alarm_id: string | null; state: string; alarm_type: string; perceived_severity: string; probable_cause: string; specific_problem: string | null;
  alarmed_object: string; alarmed_object_type: string; source_system_id: string; raised_time: string; reporting_time: string; changed_time: string | null; cleared_time: string | null;
  ack_state: string; ack_user_id: string | null; service_affecting: number; is_root_cause: number; problem_id: string | null; crossed_threshold: string | null };

export interface AssuranceDeps {
  logEvent: (ctx: Ctx, e: { action: string; order_id?: string | null; ont_serial?: string | null; port_id?: string | null; summary: string; data?: Record<string, unknown>; entity?: Record<string, unknown>;
    at?: string; source?: string | null }) => void;
  tx: <T>(fn: () => T) => T;
  wfm: () => Wfm;
  affectedByElement: (id: string) => Array<{ order_id: string | null; port_id: string; ont_serial: string | null; unit_id: string | null; box: string }>;
  receiveTerminals: (ctx: Ctx, input: { warehouse_id: string; spec_id: string; serials?: string[]; document_ref: string }) => { message?: string; serials?: string[] } & Record<string, unknown>;
  normalizePortId: (raw: string) => string;
  /** 15.12: роутер абонента (симулятор ACS / TR-069), авария на элементе сети, топология линии — для диагностики, устранения и проверки */
  device: { status: (serial: string) => any; markOnline: (serial: string, note: string) => void; markOffline: (serial: string, note: string) => void; setRx: (serial: string, rx: number | null) => void };
  incident: (ctx: Ctx, elementId: string, action: 'start' | 'clear', note?: string) => any;
  activeIncident: (elementId: string) => { id: string; element_id: string; started_at: string } | undefined;
  pathOfOnt: (serial: string) => any;
}

const J = <T>(s: string | null | undefined, d: T): T => { try { return s ? JSON.parse(s) as T : d; } catch { return d; } };
const addMin = (iso: string, m: number) => new Date(Date.parse(iso) + m * 60_000).toISOString();

export function createAssurance(db: Db, deps: AssuranceDeps) {
  const nextId = (table: string, prefix: string, start = 0) => {
    const max = (db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>).map((r) => Number(/(\d+)$/.exec(r.id)?.[1] ?? 0)).reduce((a, b) => Math.max(a, b), start);
    return `${prefix}-${String(max + 1).padStart(4, '0')}`;
  };
  const problem = (id: string) => db.prepare('SELECT * FROM service_problems WHERE id = ?').get(String(id).trim().toUpperCase()) as Problem | undefined;
  const alarmsOf = (pid: string) => db.prepare('SELECT * FROM alarms WHERE problem_id = ? ORDER BY is_root_cause DESC, raised_time').all(pid) as unknown as Alarm[];
  const elementName = (id: string) => (db.prepare(`SELECT name FROM boxes WHERE id = ? UNION ALL SELECT name FROM splitters WHERE id = ? UNION ALL SELECT name FROM olts WHERE id = ?
    UNION ALL SELECT name FROM odfs WHERE id = ?`).get(id, id, id, id) as { name: string } | undefined)?.name ?? id;
  const objType = (id: string) => (id.startsWith('ORK') || /^\d+\/\d+/.test(id) ? 'Equipment:ORK' : id.includes('/PON') ? 'PhysicalPort:PON' : id.startsWith('SPL') ? 'Equipment:Splitter' : id.startsWith('OLT') ? 'Equipment:OLT' : 'Equipment');
  /** Техучёт: каталог, связи, ввод/вывод, заказы на ресурс, плановые работы (src/core/techacc.ts). */
  const ta = createTechAcc(db, { logEvent: (c, e) => deps.logEvent(c, e), tx: <T>(fn: () => T) => deps.tx(fn), normalizePortId: (r) => deps.normalizePortId(r) });
  if ((deps as Partial<AssuranceDeps>).logEvent) ta.ensureSeeded();   // существующая база: слой появляется без сброса
  /** priority ServiceProblem (1–10): массовая / единичная — «предложение» пакета, значения в settings.ts. */
  const PRIO = () => ({ mass: SETTINGS.problemPriorityMass, single: SETTINGS.problemPrioritySingle });
  const addrOfOrder = (oid: string | null) => (oid ? (db.prepare('SELECT a.id, a.name FROM orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?').get(oid) as { id: string; name: string } | undefined) : undefined);

  /* ═══════════════ 7. Аварии ═══════════════ */
  function setStatus(ctx: Ctx, p: Problem, status: string, reason?: string | null) {
    const at = nowIso();
    db.prepare(`UPDATE service_problems SET status = ?, status_change_date = ?, status_change_reason = ?, last_update = ?,
      resolution_date = CASE WHEN ? IN ('resolved','closed') AND resolution_date IS NULL THEN ? ELSE resolution_date END,
      accepted_at = CASE WHEN ? = 'inProgress' AND accepted_at IS NULL THEN ? ELSE accepted_at END WHERE id = ?`)
      .run(status, at, reason ?? null, at, status, at, status, at, p.id);
    // 15.12: старые действия меняют статус TMF656 — бизнес-этап следует за ним (setStage потом уточняет этап сам)
    const cur = p.stage as Stage | null | undefined;
    if (!cur || STAGE_STATUS[cur] !== status) db.prepare('UPDATE service_problems SET stage = ? WHERE id = ?').run(({ acknowledged: 'new', inProgress: 'accepted', resolved: 'awaiting', closed: 'closed',
      rejected: 'cancelled', cancelled: 'cancelled', held: 'held', pending: 'held' } as Record<string, Stage>)[status] ?? 'accepted', p.id);
    deps.logEvent(ctx, { action: 'problem_state_changed', summary: `${p.id}: ${PST_RU[p.status]} → ${PST_RU[status]}${reason ? `. ${reason}` : ''}`,
      data: { problem: p.id, from: p.status, to: status, reason: reason ?? null }, entity: { serviceProblem: { id: p.id, status, statusChangeReason: reason ?? undefined } } });
  }
  function raiseAlarm(a: Omit<Alarm, 'id' | 'state' | 'reporting_time' | 'changed_time' | 'cleared_time' | 'ack_state' | 'ack_user_id' | 'external_alarm_id'> & { external_alarm_id?: string | null }) {
    const id = nextId('alarms', 'ALM');
    db.prepare(`INSERT INTO alarms(id, external_alarm_id, state, alarm_type, perceived_severity, probable_cause, specific_problem, alarmed_object, alarmed_object_type, source_system_id,
      raised_time, reporting_time, ack_state, service_affecting, is_root_cause, problem_id, crossed_threshold) VALUES(?,?, 'raised', ?,?,?,?,?,?,?,?,?, 'unacknowledged', ?,?,?,?)`)
      .run(id, a.external_alarm_id ?? null, a.alarm_type, a.perceived_severity, a.probable_cause, a.specific_problem, a.alarmed_object, a.alarmed_object_type, a.source_system_id,
        a.raised_time, a.raised_time, a.service_affecting, a.is_root_cause, a.problem_id, a.crossed_threshold);
    return id;
  }
  function clearAlarms(ctx: Ctx, pid: string, why: string) {
    const at = nowIso();
    const n = db.prepare(`UPDATE alarms SET state = 'cleared', perceived_severity = 'cleared', cleared_time = ?, changed_time = ? WHERE problem_id = ? AND state <> 'cleared'`).run(at, at, pid).changes;
    if (n) deps.logEvent(ctx, { action: 'alarm_cleared', summary: `${pid}: сняты алармы (${n}) — ${why}.`, data: { problem: pid, cleared: n } });
  }

  /** OLT узла (в демо он один — OLT АТС50 с. Маншук): источник алармов. */
  const olt = () => db.prepare('SELECT id, name FROM olts ORDER BY id LIMIT 1').get() as { id: string; name: string } | undefined;
  const oltId = () => olt()?.id ?? 'OLT';
  const oltName = () => olt()?.name ?? 'OLT';

  /** Сеть сообщила об аварии на элементе → алармы (TMF642) и одна массовая проблема услуги (TMF656), корреляция по элементу. */
  function incidentStarted(ctx: Ctx, incidentId: string, elementId: string) {
    const affected = deps.affectedByElement(elementId);
    const at = nowIso();
    const id = nextId('service_problems', 'SP');
    const name = elementName(elementId);
    const mass = 1; // элемент сети (OLT, PON, ОРШ, сплиттер, ОРК) — всегда массовая
    const addr = addrOfOrder(affected.find((x) => x.order_id)?.order_id ?? null);
    db.prepare(`INSERT INTO service_problems(id, name, description, category, priority, reason, status, status_change_date, creation_date, last_update, mass,
      affected_service, affected_resource, affected_location, root_cause_resource, root_cause_text, originator_party, trouble_tickets, incident_id)
      VALUES(?,?,?, 'optics', ?, ?, 'acknowledged', ?,?,?, ?, ?,?,?,?,?, 'Мониторинг сети', 0, ?)`)
      .run(id, `Нет связи у абонентов: ${name}`, `Потеря сигнала на ${name}. Затронуто услуг: ${affected.length}.`, PRIO().mass, 'Потеря оптического сигнала (LOS)', at, at, at, mass,
        // the real service on each occupied port of the branch (TMF638 id — CRM looks it up to find whose line it is)
        JSON.stringify(affected.map((x) => ({ id: (db.prepare(`SELECT id FROM services WHERE port_id = ? AND status <> 'terminated' ORDER BY rowid DESC LIMIT 1`).get(x.port_id) as { id: string } | undefined)?.id
          ?? (x.order_id ? `SVC-${x.order_id}` : x.unit_id), order_id: x.order_id, ont: x.ont_serial }))),
        JSON.stringify([elementId, ...affected.map((x) => x.port_id)]), addr?.name ?? null, elementId, `${name} (${elementId}): потеря сигнала на ветке, ONT пропали одновременно`, incidentId);
    raiseAlarm({ alarm_type: 'communicationsAlarm', perceived_severity: 'critical', probable_cause: 'lossOfSignal', specific_problem: 'LOS', alarmed_object: elementId,
      alarmed_object_type: objType(elementId), source_system_id: oltId(), raised_time: at, service_affecting: 1, is_root_cause: 1, problem_id: id, crossed_threshold: null, external_alarm_id: incidentId });
    if (affected.length) {
      raiseAlarm({ alarm_type: 'equipmentAlarm', perceived_severity: 'major', probable_cause: 'powerProblem', specific_problem: `Dying gasp ×${affected.length}`, alarmed_object: name,
        alarmed_object_type: 'Equipment:ONT', source_system_id: oltId(), raised_time: at, service_affecting: 1, is_root_cause: 0, problem_id: id, crossed_threshold: null });
    }
    deps.logEvent(ctx, { action: 'problem_created', summary: `${id}: массовая авария на ${name} — затронуто услуг ${affected.length}. Принять до ${hm(addMin(at, SLA.acceptMin))}, решить до ${hm(addMin(at, SLA.massMin))}.`,
      data: { problem: id, element: elementId, affected: affected.length }, entity: { serviceProblem: { id, status: 'acknowledged', priority: PRIO().mass, affectedNumberOfServices: affected.length } } });
    // Ложный аларм (правило 54): ресурс под плановыми работами → plannedOutageIndicator = OutOfService, проблема cancelled «ложный аларм».
    const crId = ta.plannedWorkFor(elementId);
    if (crId) {
      for (const al of alarmsOf(id)) db.prepare('INSERT OR REPLACE INTO ops_alarm_outage(alarm_id, planned_outage_indicator, change_request_id) VALUES(?, ?, ?)').run(al.id, 'OutOfService', crId);
      setStatus(ctx, problem(id)!, 'cancelled', `Ложный аларм: плановые работы ${crId} (plannedOutageIndicator = OutOfService)`);
      return id;
    }
    // Массовая авария (правило 50): событие в CRM — CRM уведомляет затронутых абонентов (TMF681 на стороне CRM).
    notifyCustomers(ctx, id, 'outage');
    return id;
  }
  /** Сеть сняла аварию → алармы cleared. Проблема остаётся у оператора: «Отметить решённой» после проверки. */
  function incidentCleared(ctx: Ctx, incidentId: string) {
    const p = db.prepare('SELECT * FROM service_problems WHERE incident_id = ?').get(incidentId) as Problem | undefined;
    if (p) clearAlarms(ctx, p.id, 'сеть восстановлена');
  }
  /** Событие в CRM для оповещения абонентов массовой аварии (авария / услуга восстановлена). Сообщение (TMF681) отправляет CRM. */
  function notifyCustomers(ctx: Ctx, pid: string, kind: 'outage' | 'restored') {
    const p = problem(pid);
    if (!p) return;   // 15.12: и массовая, и единичная — абонент затронутой услуги узнаёт об аварии в приложении
    const svc = J<Array<{ id: string }>>(p.affected_service, []).map((s) => s.id).filter(Boolean);
    if (!svc.length) return;
    ta.publish(ctx, { action: 'problem_customer_notice', summary: `${p.id}: событие в CRM — ${kind === 'outage' ? 'оповестить абонентов об аварии' : 'сообщить абонентам о восстановлении'} (${svc.length}).`,
      data: { problem: p.id, purpose: kind, affected: svc.length },
      entity: { serviceProblem: { '@type': 'ServiceProblem', id: p.id, status: p.status, affectedService: svc.map((id) => ({ '@type': 'ServiceRef', id, '@referredType': 'Service' })), affectedNumberOfServices: svc.length,
        // расчётное время восстановления — только подтверждённое диспетчером (не придумывается)
        characteristic: [{ '@type': 'StringCharacteristic', name: 'customerNotification', value: kind === 'outage' ? 'outage' : 'restored' }, ...(kind === 'outage' && p.eta ? [{ '@type': 'StringCharacteristic', name: 'estimatedRestoration', value: p.eta }] : [])] } } });
  }

  /**
   * Обращение абонента из CRM (TMF621 TroubleTicket, вход Б). CRM уже провёл изоляцию: причина в сети.
   * По ресурсу с открытой проблемой — тикет привязывается к ней (дубль, troubleTicket), иначе — единичная проблема.
   * Закрытие тикета абонентом в CRM (status closed) подтверждает решённую проблему → closed.
   */
  function troubleTicketEvent(ctx: Ctx, body: Record<string, any>) {
    return deps.tx(() => {
      const tt = body?.event?.troubleTicket ?? body?.troubleTicket ?? body;
      const tid = String(tt?.id ?? '').trim();
      if (!tid) fail('VALIDATION_ERROR', 'Нужен troubleTicket.id (TMF621).');
      const status = String(tt?.status ?? 'acknowledged');
      const at = nowIso();
      const known = db.prepare('SELECT * FROM ops_trouble_tickets WHERE ticket_id = ?').get(tid) as { ticket_id: string; problem_id: string | null; status: string } | undefined;
      if (known) {
        db.prepare('UPDATE ops_trouble_tickets SET status = ?, updated_at = ? WHERE ticket_id = ?').run(status, at, tid);
        const p = known.problem_id ? problem(known.problem_id) : undefined;
        if (status === 'closed' && p && p.status === 'resolved') {
          setStatus(ctx, p, 'closed', `Подтверждено абонентом в CRM (тикет ${tid})`);
          return { ok: true, ticket_id: tid, problem_id: p.id, message: `${p.id} закрыта: абонент подтвердил в CRM.` };
        }
        return { ok: true, idempotent: status === known.status, ticket_id: tid, problem_id: known.problem_id, message: `Тикет ${tid}: ${status}.` };
      }
      // Что затронуто: услуга (SVC-…/заказ) или ресурс (ONT)
      const rel = (Array.isArray(tt?.relatedEntity) ? tt.relatedEntity : []) as Array<{ id: string; '@referredType'?: string }>;
      let svcRow: { id: string; order_id: string | null; port_id: string | null; ont_serial: string | null } | undefined;
      for (const r of rel) {
        const rid = String(r.id ?? '').trim();
        svcRow = db.prepare(`SELECT id, order_id, port_id, ont_serial FROM services WHERE (id = ? OR order_id = ? OR ont_serial = ?) AND status <> 'terminated'`).get(rid, rid.toUpperCase(), rid.toUpperCase()) as typeof svcRow;
        if (svcRow) break;
      }
      if (!svcRow) fail('VALIDATION_ERROR', 'В relatedEntity тикета нет услуги или ONT из учёта OSS.', { relatedEntity: rel });
      const s = svcRow!;
      const candidates = new Set<string>([s.id, ...(s.order_id ? [s.order_id] : []), ...(s.ont_serial ? [s.ont_serial] : []), ...(s.port_id ? [s.port_id] : [])]);
      try { for (const x of ta.chain(s.port_id ?? s.ont_serial ?? '').items) candidates.add(x.id); } catch { /* цепочка не заведена */ }
      const open = (db.prepare(`SELECT * FROM service_problems WHERE status IN ('acknowledged','inProgress','held','pending')`).all() as unknown as Problem[]).find((p) =>
        (p.root_cause_resource && candidates.has(p.root_cause_resource)) || J<string[]>(p.affected_resource, []).some((r) => candidates.has(r))
        || J<Array<{ id: string; order_id: string | null }>>(p.affected_service, []).some((x) => candidates.has(x.id) || (!!x.order_id && candidates.has(x.order_id))));
      if (open) {
        db.prepare('INSERT INTO ops_trouble_tickets(ticket_id, problem_id, status, description, related, duplicate, received_at, updated_at) VALUES(?,?,?,?,?,1,?,?)')
          .run(tid, open.id, status, tt?.description ?? null, JSON.stringify(rel), at, at);
        db.prepare('UPDATE service_problems SET trouble_tickets = trouble_tickets + 1, last_update = ? WHERE id = ?').run(at, open.id);
        ta.publish(ctx, { action: 'trouble_ticket_linked', summary: `Обращение ${tid} привязано к открытой проблеме ${open.id} (дубль, новая не создаётся).`,
          data: { problem: open.id, ticket: tid }, entity: { serviceProblem: { id: open.id, troubleTicket: [{ id: tid, '@referredType': 'TroubleTicket' }] } } });
        return { ok: true, ticket_id: tid, problem_id: open.id, duplicate: true, message: `Тикет ${tid} привязан к ${open.id}.` };
      }
      const id = nextId('service_problems', 'SP');
      const cat = tt?.characteristic?.find?.((c: any) => c?.name === 'problemCategory')?.value === 'optics' ? 'optics' : 'equipment';
      const addr = addrOfOrder(s.order_id);
      db.prepare(`INSERT INTO service_problems(id, name, description, category, priority, reason, status, status_change_date, creation_date, last_update, mass, affected_service, affected_resource,
        affected_location, root_cause_resource, root_cause_text, originator_party, trouble_tickets) VALUES(?,?,?,?,?, 'Unknown', 'acknowledged', ?,?,?, 0, ?,?,?, NULL, NULL, 'CRM (обращение абонента)', 1)`)
        .run(id, String(tt?.name ?? 'Обращение абонента'), String(tt?.description ?? 'Обращение абонента из CRM: причина в сети'), cat, PRIO().single, at, at, at,
          JSON.stringify([{ id: s.id, order_id: s.order_id, ont: s.ont_serial }]), JSON.stringify([s.ont_serial, s.port_id].filter(Boolean)), addr?.name ?? null);
      db.prepare('INSERT INTO ops_trouble_tickets(ticket_id, problem_id, status, description, related, duplicate, received_at, updated_at) VALUES(?,?,?,?,?,0,?,?)')
        .run(tid, id, status, tt?.description ?? null, JSON.stringify(rel), at, at);
      deps.logEvent(ctx, { action: 'problem_created', summary: `${id}: единичная проблема по обращению ${tid} из CRM. Принять до ${hm(addMin(at, SLA.acceptMin))}.`,
        data: { problem: id, ticket: tid }, entity: { serviceProblem: { id, status: 'acknowledged', priority: PRIO().single, troubleTicket: [{ id: tid }] } } });
      return { ok: true, ticket_id: tid, problem_id: id, duplicate: false, message: `Создана проблема ${id} по тикету ${tid}.` };
    });
  }
  const ticketsOf = (pid: string) => db.prepare('SELECT ticket_id, status, duplicate, received_at FROM ops_trouble_tickets WHERE problem_id = ? ORDER BY received_at').all(pid) as Array<{ ticket_id: string; status: string; duplicate: number; received_at: string }>;
  const outageOf = (aid: string) => db.prepare('SELECT planned_outage_indicator, change_request_id FROM ops_alarm_outage WHERE alarm_id = ?').get(aid) as { planned_outage_indicator: string; change_request_id: string } | undefined;

  /** Наряд по проблеме выполнен → тест пройден: алармы сняты (для единичной — замена/ремонт ONT). */
  function workOrderCompleted(ctx: Ctx, woId: string) {
    const p = db.prepare('SELECT * FROM service_problems WHERE work_order_id = ?').get(woId) as Problem | undefined;
    if (!p || !OPEN.includes(p.status)) return;
    // 15.12: выполненный наряд не закрывает аварию — участок и роутеры восстановлены по факту работ, затем OSS проверяет восстановление
    if (['dispatched', 'fixing'].includes(stageOf(p))) {
      applyFieldRepair(ctx, p, `наряд ${woId} выполнен`);
      setStage(ctx, problem(p.id)!, 'verifying', `Наряд ${woId} выполнен — OSS проверяет восстановление`);
      verify(ctx, problem(p.id)!);
      return;
    }
    if (!p.incident_id) clearAlarms(ctx, p.id, `наряд ${woId} выполнен`);
  }

  function problemAct(ctx: Ctx, id: string, a: { action: 'accept' | 'call_out' | 'hold' | 'resolve' | 'close' | 'reject' | 'false_alarm' | 'ack_alarm'; reason?: string; alarm_id?: string }) {
    return deps.tx(() => {
      const p = problem(id) ?? fail('ELEMENT_NOT_FOUND', `Проблема услуги ${id} не найдена.`);
      const reason = String(a.reason ?? '').trim();
      switch (a.action) {
        case 'accept':
          if (!['acknowledged', 'held', 'pending'].includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          setStatus(ctx, p, 'inProgress', null);
          return { ok: true, message: `${p.id} принята в работу.` };
        case 'call_out': {
          if (!OPEN.includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          if (p.work_order_id) {
            const cur = deps.wfm().q.wo(p.work_order_id);
            if (cur && ['acknowledged', 'pending', 'held', 'inProgress'].includes(cur.state)) fail('VALIDATION_ERROR', `Выезд уже заказан: ${p.work_order_id}.`);
          }
          const aff = J<Array<{ order_id: string | null }>>(p.affected_service, []);
          const order = aff.find((x) => x.order_id)?.order_id ?? null;
          const addr = addrOfOrder(order);
          if (!addr) fail('VALIDATION_ERROR', 'Не удалось определить адрес выезда: нет затронутой услуги с адресом.');
          const wo = deps.wfm().createWorkOrder(ctx, { spec_id: p.mass ? 'WS-OUTAGE' : 'WS-REPAIR', address_id: addr!.id, order_id: p.mass ? null : order,
            description: `${p.mass ? 'Авария' : 'Неисправность'} ${p.id}: ${p.root_cause_text ?? p.description}`, related: [{ id: p.id, '@referredType': 'ServiceProblem', role: 'origin' }],
            priority: p.priority });
          const asg = deps.wfm().view(wo.id).assignment;
          db.prepare(`UPDATE service_problems SET work_order_id = ?, responsible_party = ?, executor = ?, last_update = ? WHERE id = ?`).run(wo.id, asg?.installer_name ?? null, p.mass ? 'crew' : 'installer', nowIso(), p.id);
          if (p.status !== 'inProgress') setStatus(ctx, p, 'inProgress', 'Заказан выезд');
          db.prepare(`UPDATE service_problems SET stage = 'dispatched' WHERE id = ?`).run(p.id);
          return { ok: true, message: `Заказан выезд: наряд ${wo.id}${asg ? `, ${asg.installer_name}` : ' — свободного инсталлятора нет, наряд ждёт назначения'}.` };
        }
        case 'hold':
          if (!reason) fail('VALIDATION_ERROR', 'Укажите причину: «Отложена» требует причины.');
          if (!OPEN.includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          setStatus(ctx, p, 'held', reason);
          return { ok: true, message: `${p.id} отложена.` };
        case 'resolve': {
          if (!OPEN.includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          const raised = alarmsOf(p.id).filter((x) => x.state !== 'cleared');
          if (raised.length) fail('VALIDATION_ERROR', `«Решена» — только после успешного теста: алармы ещё не сняты (${raised.map((x) => x.specific_problem ?? x.probable_cause).join(', ')}).`, { raised: raised.map((x) => x.id) });
          setStatus(ctx, p, 'resolved', reason || 'Тест пройден: алармы сняты');
          notifyCustomers(ctx, p.id, 'restored');
          return { ok: true, message: `${p.id} решена — ждёт подтверждения.` };
        }
        case 'close': {
          // Правило 53: закрытие только после подтверждения — абонент в CRM (событие тикета) либо оператор по результату теста.
          if (p.status !== 'resolved') fail('VALIDATION_ERROR', '«Закрыть» можно только решённую проблему — после подтверждения абонента или теста.');
          const raised = alarmsOf(p.id).filter((x) => x.state !== 'cleared');
          if (raised.length) fail('VALIDATION_ERROR', 'Оператор закрывает по результату теста: алармы ещё не сняты — тест не подтверждает решение.');
          setStatus(ctx, p, 'closed', 'Подтверждено оператором по результату теста');
          return { ok: true, message: `${p.id} закрыта.` };
        }
        case 'reject':
          if (!reason) fail('VALIDATION_ERROR', 'Укажите причину отклонения (например, «ложный аларм»).');
          if (!OPEN.includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          setStatus(ctx, p, 'rejected', reason);
          return { ok: true, message: `${p.id}: отклонена.` };
        case 'false_alarm': {
          // Правило 54: «ложный аларм» — по признаку plannedOutageIndicator = OutOfService (аларм во время плановых работ), не по слову в причине.
          if (!OPEN.includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          const out = alarmsOf(p.id).map((x) => outageOf(x.id)).find((x) => x?.planned_outage_indicator === 'OutOfService');
          if (!out) fail('VALIDATION_ERROR', 'Ложный аларм — только для аларма во время плановых работ (plannedOutageIndicator = OutOfService). Иначе — «Отклонить» с причиной.');
          setStatus(ctx, p, 'cancelled', `Ложный аларм: плановые работы ${out!.change_request_id} (plannedOutageIndicator = OutOfService)`);
          return { ok: true, message: `${p.id}: отменена (ложный аларм).` };
        }
        case 'ack_alarm': {
          const al = db.prepare('SELECT * FROM alarms WHERE id = ? AND problem_id = ?').get(String(a.alarm_id ?? ''), p.id) as Alarm | undefined ?? fail('ELEMENT_NOT_FOUND', 'Аларм не найден.');
          db.prepare(`UPDATE alarms SET ack_state = 'acknowledged', ack_user_id = ?, changed_time = ? WHERE id = ?`).run(ctx.actor ?? null, nowIso(), al.id);
          return { ok: true, message: `Аларм ${al.id} квитирован.` };
        }
      }
      return fail('VALIDATION_ERROR', `Неизвестное действие: ${a.action}.`);
    });
  }

  /* ═══════════════ 15.12: рабочее место диспетчера аварий ═══════════════
   * Одна сущность — ServiceProblem (TMF656). Поверх статуса TMF656 — бизнес-этап DALACOM (stage): Новая → Принята → Диагностика →
   * [Назначен выезд] → Устранение → Проверка восстановления → Ожидает подтверждения → Закрыта; плюс Повторно открыта, Отменена,
   * Приостановлена. Каждый шаг — реальная операция: диагностика опрашивает роутеры (ACS / TR-069) и сеть, выезд — наряд WFM,
   * удалённое устранение — команда на роутер / OLT, проверка восстановления — проверка OSS (сигналы, связь ONT, оптика, услуги).
   * Нормативы SLA и пороги корреляции — настройки (meta «problem_settings»): утверждённые 15 мин / 1 ч / 72 ч из брифа OSS,
   * остальное — предложение (отмечено). Правила остановки таймера не утверждены: таймер не останавливается ни на одном этапе. */
  type Stage = 'new' | 'accepted' | 'diagnosis' | 'dispatched' | 'fixing' | 'verifying' | 'awaiting' | 'closed' | 'reopened' | 'cancelled' | 'held';
  const STAGE_RU: Record<Stage, string> = { new: 'Новая', accepted: 'Принята в работу', diagnosis: 'Диагностика', dispatched: 'Назначен выезд', fixing: 'Устранение',
    verifying: 'Проверка восстановления', awaiting: 'Ожидает подтверждения', closed: 'Закрыта', reopened: 'Повторно открыта', cancelled: 'Отменена', held: 'Приостановлена' };
  const STAGE_STATUS: Record<Stage, string> = { new: 'acknowledged', accepted: 'inProgress', diagnosis: 'inProgress', dispatched: 'inProgress', fixing: 'inProgress',
    verifying: 'inProgress', awaiting: 'resolved', closed: 'closed', reopened: 'inProgress', cancelled: 'cancelled', held: 'held' };
  const ACTIVE: Stage[] = ['new', 'accepted', 'diagnosis', 'dispatched', 'fixing', 'verifying', 'awaiting', 'reopened', 'held'];
  const EXEC_RU: Record<string, string> = { installer: 'Абонентский инсталлятор', crew: 'Аварийная бригада', engineer: 'Сетевой инженер', remote: 'Удалённо' };
  /** этап старой аварии (до 15.12) — из статуса TMF656 */
  const stageOf = (p: Problem): Stage => (p.stage as Stage) || ({ acknowledged: 'new', inProgress: p.work_order_id ? 'dispatched' : 'accepted', resolved: 'awaiting', closed: 'closed',
    rejected: 'cancelled', cancelled: 'cancelled', held: 'held', pending: 'held' } as Record<string, Stage>)[p.status] || 'new';

  const PS_DEFAULT = { acceptMin: 15, massMin: 60, singleMin: 72 * 60, warnPct: 20, massThreshold: 3, corrWindowMin: 10, verifyAvailable: true };
  /** утверждено (бриф OSS, разд. 11): 15 мин / 1 ч / 72 ч; остальное — предложение, решение за DALACOM */
  const PS_PROPOSAL = ['warnPct', 'massThreshold', 'corrWindowMin'];
  function problemSettings(): typeof PS_DEFAULT {
    const raw = (db.prepare(`SELECT value FROM meta WHERE key = 'problem_settings'`).get() as { value: string } | undefined)?.value;
    return { ...PS_DEFAULT, ...J<Partial<typeof PS_DEFAULT>>(raw, {}) };
  }
  function saveProblemSettings(ctx: Ctx, input: Record<string, unknown>) {
    return deps.tx(() => {
      const cur = problemSettings();
      const int = (k: keyof typeof PS_DEFAULT, min: number, max: number) => {
        if (input[k] == null) return cur[k] as number;
        const v = Number(input[k]);
        if (!Number.isInteger(v) || v < min || v > max) fail('VALIDATION_ERROR', `${k}: целое от ${min} до ${max}.`, { [k]: input[k] });
        return v;
      };
      const next = { acceptMin: int('acceptMin', 1, 1440), massMin: int('massMin', 5, 10080), singleMin: int('singleMin', 30, 43200), warnPct: int('warnPct', 1, 90),
        massThreshold: int('massThreshold', 2, 500), corrWindowMin: int('corrWindowMin', 1, 240), verifyAvailable: input.verifyAvailable == null ? cur.verifyAvailable : !!input.verifyAvailable };
      db.prepare(`INSERT INTO meta(key, value) VALUES('problem_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(next));
      deps.logEvent(ctx, { action: 'problem_settings_changed', summary: `Нормативы аварий: принять ${next.acceptMin} мин, массовая ${next.massMin} мин, единичная ${next.singleMin / 60} ч; `
        + `порог массовости ${next.massThreshold} ONT за ${next.corrWindowMin} мин; оранжевый — когда осталось ${next.warnPct}% срока${next.verifyAvailable ? '' : '; проверка OSS отключена (демо «OSS недоступна»)'}.`, data: next });
      return { settings: next, proposal: PS_PROPOSAL };
    });
  }

  const ontsOf = (p: Problem) => [...new Set(J<Array<{ ont?: string | null }>>(p.affected_service, []).map((x) => x.ont).filter(Boolean) as string[])];
  const simOf = (p: Problem) => J<{ scenario?: string; cause?: string; failVerify?: boolean; failedOnce?: boolean; demo?: boolean }>(p.sim, {});
  const isTrunk = (p: Problem) => !!p.mass && !!p.root_cause_resource && !/^DAL-ONT|^DLCM/i.test(p.root_cause_resource);
  const territoryOf = (addr: string | null | undefined) => (addr ? (/^(с\.|г\.|пос\.)\s*[^,]+/.exec(addr)?.[0] ?? addr.split(',')[0]) : null);

  function setStage(ctx: Ctx, p: Problem, stage: Stage, reason?: string | null) {
    const from = stageOf(p);
    const st = STAGE_STATUS[stage];
    if (st !== p.status) setStatus(ctx, p, st, reason ?? null);
    db.prepare(`UPDATE service_problems SET stage = ?, last_update = ?${stage === 'reopened' ? ', resolution_date = NULL' : ''} WHERE id = ?`).run(stage, nowIso(), p.id);
    deps.logEvent(ctx, { action: 'problem_stage', summary: `${p.id}: ${STAGE_RU[from]} → ${STAGE_RU[stage]}${reason ? `. ${reason}` : ''}`, data: { problem: p.id, from, to: stage, reason: reason ?? null },
      entity: { serviceProblem: { id: p.id, status: st, statusChangeReason: reason ?? undefined, characteristic: [{ name: 'businessStage', value: stage }] } } });
  }
  const need = (p: Problem, allowed: Stage[], what: string) => { const st = stageOf(p); if (!allowed.includes(st)) fail('VALIDATION_ERROR', `«${what}» недоступно: авария ${p.id} — «${STAGE_RU[st]}».`, { stage: st }); return st; };

  /** диагностика OSS: сеть (активная авария на участке), каждый затронутый роутер (ACS: на связи, оптика), сигналы; вывод — выезд или удалённо */
  function diagnose(ctx: Ctx, p: Problem) {
    const items: Array<{ check: string; ok: boolean | null; value: string }> = [];
    let field = false, remote = false;
    const inc = p.root_cause_resource ? deps.activeIncident(p.root_cause_resource) : undefined;
    if (inc) { items.push({ check: elementName(p.root_cause_resource!), ok: false, value: 'Потеря сигнала на участке сети — нужен выезд на линию' }); field = true; }
    const sim = simOf(p);
    for (const ont of ontsOf(p).slice(0, 40)) {
      let st: any;
      try { st = deps.device.status(ont); } catch { items.push({ check: `ONT ${ont}`, ok: null, value: 'нет в учёте УТО' }); continue; }
      if (!st.managed) { items.push({ check: `ONT ${ont}`, ok: null, value: st.state_label }); continue; }
      if (!st.online) {
        items.push({ check: `ONT ${ont}`, ok: false, value: `${st.state_label}. ${st.explain}` });
        if (!inc) { if (sim.cause === 'ont_config') remote = true; else field = true; }
      } else if (st.optics?.signal === 'weak') { items.push({ check: `ONT ${ont}`, ok: false, value: `Сигнал ${st.optics.rx_dbm} дБм — ниже порога ${st.optics.rx_warn_dbm} дБм` }); field = true; }
      else items.push({ check: `ONT ${ont}`, ok: true, value: `На связи${st.optics ? `, ${st.optics.rx_dbm} дБм` : ''}` });
    }
    const raised = alarmsOf(p.id).filter((a) => a.state !== 'cleared').length;
    items.push({ check: 'Сигналы сети', ok: raised === 0, value: raised ? `активных: ${raised}` : 'активных нет' });
    const suggestion = field ? 'field' : remote ? 'remote' : items.every((x) => x.ok !== false) ? 'verify' : 'field';
    const summary = suggestion === 'field' ? 'Физическая неисправность: нужен выезд' : suggestion === 'remote' ? 'Можно устранить удалённо: ONT потерял регистрацию на OLT' : 'Неисправность не обнаружена — проверьте восстановление';
    const d = { at: nowIso(), items, suggestion, summary };
    db.prepare('UPDATE service_problems SET diagnosis = ?, last_update = ? WHERE id = ?').run(JSON.stringify(d), nowIso(), p.id);
    deps.logEvent(ctx, { action: 'problem_diagnosed', summary: `${p.id}: диагностика OSS — ${summary}. ${items.filter((x) => x.ok === false).map((x) => `${x.check}: ${x.value}`).join('; ')}`.trim(), data: { problem: p.id, suggestion } });
    if (stageOf(problem(p.id)!) !== 'diagnosis') setStage(ctx, problem(p.id)!, 'diagnosis', summary);
    return d;
  }

  /** наряд WFM из аварии: исполнитель по типу (абонентский инсталлятор — ремонт FTTH; аварийная бригада — сварка волокна); сетевой инженер — без выезда */
  function dispatch(ctx: Ctx, p: Problem, executor: string) {
    if (!EXEC_RU[executor] || executor === 'remote') fail('VALIDATION_ERROR', 'Исполнитель: абонентский инсталлятор, аварийная бригада или сетевой инженер.');
    if (executor === 'installer' && isTrunk(p)) fail('VALIDATION_ERROR', 'Массовую аварию на участке сети нельзя назначить абонентскому инсталлятору: нужна аварийная бригада или сетевой инженер.');
    if (executor === 'engineer') {
      db.prepare('UPDATE service_problems SET executor = ?, responsible_party = ?, last_update = ? WHERE id = ?').run('engineer', 'Сетевой инженер', nowIso(), p.id);
      setStage(ctx, p, 'fixing', 'Передано сетевому инженеру (работы на узле связи, без наряда WFM)');
      return { ok: true, message: `${p.id}: передано сетевому инженеру.` };
    }
    if (p.work_order_id) {
      const cur = deps.wfm().q.wo(p.work_order_id);
      if (cur && ['acknowledged', 'pending', 'held', 'inProgress'].includes(cur.state)) fail('VALIDATION_ERROR', `Выезд уже назначен: наряд ${p.work_order_id}.`, { work_order: p.work_order_id });
    }
    const aff = J<Array<{ order_id: string | null }>>(p.affected_service, []);
    const order = aff.find((x) => x.order_id)?.order_id ?? null;
    const addr = addrOfOrder(order);
    if (!addr) fail('VALIDATION_ERROR', 'Не удалось определить адрес выезда: у аварии нет затронутой услуги с адресом.');
    const left = Math.max(30, Math.round((Date.parse(addMin(p.creation_date, p.mass ? problemSettings().massMin : problemSettings().singleMin)) - Date.now()) / 60_000));
    const wo = deps.wfm().createWorkOrder(ctx, { spec_id: executor === 'crew' ? 'WS-OUTAGE' : 'WS-REPAIR', address_id: addr!.id, order_id: executor === 'crew' ? null : order,
      description: `Авария ${p.id}: ${p.name}. ${p.root_cause_text ?? p.description}${p.root_cause_resource ? ` Объект сети: ${elementName(p.root_cause_resource)}.` : ''} Срок по SLA — ${left} мин.`,
      related: [{ id: p.id, '@referredType': 'ServiceProblem', role: 'origin' }], priority: p.priority });
    const asg = deps.wfm().view(wo.id).assignment;
    db.prepare('UPDATE service_problems SET work_order_id = ?, executor = ?, responsible_party = ?, last_update = ? WHERE id = ?').run(wo.id, executor, asg?.installer_name ?? EXEC_RU[executor], nowIso(), p.id);
    setStage(ctx, problem(p.id)!, 'dispatched', `Наряд ${wo.id}: ${EXEC_RU[executor].toLowerCase()}${asg ? ` — ${asg.installer_name}` : ', ждёт назначения'}`);
    return { ok: true, work_order: wo.id, message: `Назначен выезд: наряд ${wo.id}${asg ? `, ${asg.installer_name}` : ' — исполнитель с нужным навыком не найден, наряд ждёт назначения'}.` };
  }

  /** физическое устранение по факту работ (наряд выполнен): участок сети и роутеры восстановлены — потом проверка OSS */
  function applyFieldRepair(ctx: Ctx, p: Problem, by: string) {
    if (p.root_cause_resource && deps.activeIncident(p.root_cause_resource)) deps.incident(ctx, p.root_cause_resource, 'clear', `Устранено: ${by}`);
    for (const ont of ontsOf(p)) { try { if (deps.device.status(ont).managed) deps.device.markOnline(ont, `Восстановлено: ${by}`); } catch { /* not in УТО */ } }
  }
  /** удалённое устранение: перерегистрация ONT на OLT / перезагрузка через ACS; физическую причину удалённо не устранить */
  function remoteFix(ctx: Ctx, p: Problem) {
    const res: string[] = [];
    if (p.root_cause_resource && deps.activeIncident(p.root_cause_resource)) res.push(`${elementName(p.root_cause_resource)}: потеря сигнала на участке — удалённо не устраняется`);
    const sim = simOf(p);
    for (const ont of ontsOf(p)) {
      let st: any; try { st = deps.device.status(ont); } catch { continue; }
      if (!st.managed) continue;
      if (!st.online) {
        if (sim.cause === 'ont_config') { deps.device.markOnline(ont, 'Перерегистрация ONT на OLT'); res.push(`${ont}: перерегистрация на OLT выполнена`); }
        else res.push(`${ont}: команда не доставлена — роутер не в сети (физическая причина)`);
      } else if (st.optics?.signal === 'weak') res.push(`${ont}: низкий оптический сигнал удалённо не устраняется`);
      else { deps.device.markOnline(ont, 'Перезагружен через ACS'); res.push(`${ont}: перезагрузка через ACS`); }
    }
    db.prepare('UPDATE service_problems SET executor = ?, last_update = ? WHERE id = ?').run('remote', nowIso(), p.id);
    deps.logEvent(ctx, { action: 'problem_remote_fix', summary: `${p.id}: удалённое устранение — ${res.join('; ') || 'затронутых роутеров нет'}.`, data: { problem: p.id, results: res } });
    setStage(ctx, problem(p.id)!, 'fixing', 'Устранение удалённо');
    return { ok: true, results: res, message: `${p.id}: удалённое устранение выполнено — передайте на проверку.` };
  }

  /** проверка восстановления (OSS): сигналы, авария участка, связь и оптика каждого ONT, услуги; не прошла — назад на диагностику */
  function verify(ctx: Ctx, p: Problem) {
    const set = problemSettings();
    const at = nowIso();
    if (!set.verifyAvailable) {
      const v = { at, result: 'unavailable', items: [], summary: 'Проверка недоступна: OSS не отвечает. Восстановление не отмечено.' };
      db.prepare('UPDATE service_problems SET verification = ?, last_update = ? WHERE id = ?').run(JSON.stringify(v), at, p.id);
      deps.logEvent(ctx, { action: 'problem_verify_unavailable', summary: `${p.id}: ${v.summary}`, data: { problem: p.id } });
      return { ok: false, verification: v, message: v.summary };
    }
    const items: Array<{ check: string; ok: boolean; value: string }> = [];
    if (p.root_cause_resource && deps.activeIncident(p.root_cause_resource)) items.push({ check: elementName(p.root_cause_resource), ok: false, value: 'на участке ещё нет сигнала' });
    const sim = simOf(p);
    const onts = ontsOf(p);
    if (sim.failVerify && !sim.failedOnce && onts[0]) {
      deps.device.markOffline(onts[0], 'ONT не зарегистрировался на OLT после работ');
      db.prepare('UPDATE service_problems SET sim = ? WHERE id = ?').run(JSON.stringify({ ...sim, failedOnce: true }), p.id);
    }
    for (const ont of onts.slice(0, 60)) {
      let st: any; try { st = deps.device.status(ont); } catch { continue; }
      if (!st.managed) continue;
      items.push(!st.online ? { check: `ONT ${ont}`, ok: false, value: 'не зарегистрирован, нет связи' }
        : st.optics?.signal === 'weak' ? { check: `ONT ${ont}`, ok: false, value: `сигнал ${st.optics.rx_dbm} дБм ниже нормы` }
        : { check: `ONT ${ont}`, ok: true, value: `на связи${st.optics ? `, ${st.optics.rx_dbm} дБм` : ''}` });
    }
    const svcIds = J<Array<{ id: string }>>(p.affected_service, []).map((x) => x.id);
    // услуги, которые перестали работать во время аварии (не включившиеся до неё к аварии не относятся)
    const term = svcIds.length ? (db.prepare(`SELECT count(*) n FROM services WHERE id IN (${svcIds.map(() => '?').join(',')}) AND status = 'activation_failed' AND updated_at >= ?`).get(...svcIds, p.creation_date) as { n: number }).n : 0;
    items.push({ check: 'Услуги', ok: term === 0, value: term ? `не работают: ${term}` : `работают (${svcIds.length})` });
    const pass = items.every((x) => x.ok);
    const v = { at, result: pass ? 'passed' : 'failed', items, summary: pass ? 'OSS подтвердила восстановление' : `Восстановление не подтверждено: ${items.filter((x) => !x.ok).map((x) => `${x.check} — ${x.value}`).join('; ')}` };
    db.prepare('UPDATE service_problems SET verification = ?, last_update = ? WHERE id = ?').run(JSON.stringify(v), at, p.id);
    deps.logEvent(ctx, { action: pass ? 'problem_verified' : 'problem_verify_failed', summary: `${p.id}: ${v.summary}.`, data: { problem: p.id, result: v.result } });
    if (pass) {
      clearAlarms(ctx, p.id, 'проверка OSS пройдена');
      setStage(ctx, problem(p.id)!, 'awaiting', 'OSS подтвердила восстановление');
      notifyCustomers(ctx, p.id, 'restored');
    } else setStage(ctx, problem(p.id)!, 'diagnosis', 'Проверка восстановления не пройдена');
    return { ok: pass, verification: v, message: v.summary };
  }

  /** действия рабочего места (одна точка входа; старые действия problemAct сохранены) */
  function deskAct(ctx: Ctx, id: string, a: { action: string; reason?: string; executor?: string; responsible?: string; eta?: string | null }) {
    return deps.tx(() => {
      const p = problem(id) ?? fail('ELEMENT_NOT_FOUND', `Авария ${id} не найдена.`);
      const reason = String(a.reason ?? '').trim();
      switch (a.action) {
        case 'accept': need(p, ['new', 'reopened'], 'Принять в работу'); setStage(ctx, p, 'accepted', null);
          if (!p.responsible_party) db.prepare('UPDATE service_problems SET responsible_party = ? WHERE id = ?').run(String(ctx.actor ?? 'Диспетчер').replace(/\s*\(.*\)$/, ''), p.id);
          return { ok: true, message: `${p.id} принята в работу.` };
        case 'diagnose': need(p, ['accepted', 'reopened', 'diagnosis', 'fixing'], 'Запустить диагностику'); return { ok: true, diagnosis: diagnose(ctx, p), message: `${p.id}: диагностика выполнена.` };
        case 'dispatch': {
          const ex = String(a.executor ?? (isTrunk(p) ? 'crew' : 'installer'));
          if (ex === 'installer' && isTrunk(p)) fail('VALIDATION_ERROR', 'Массовую аварию на участке сети нельзя назначить абонентскому инсталлятору: нужна аварийная бригада или сетевой инженер.');
          need(p, ['accepted', 'diagnosis', 'reopened', 'fixing'], 'Назначить выезд'); return dispatch(ctx, p, ex);
        }
        case 'remote_fix': need(p, ['diagnosis', 'fixing', 'accepted', 'reopened'], 'Устранить удалённо'); return remoteFix(ctx, p);
        case 'to_verify': need(p, ['fixing', 'dispatched'], 'Передать на проверку'); setStage(ctx, p, 'verifying', 'Работы выполнены — проверка OSS'); return { ok: true, message: `${p.id}: передано на проверку восстановления.` };
        case 'verify': need(p, ['verifying', 'fixing'], 'Проверить восстановление'); if (stageOf(p) === 'fixing') setStage(ctx, p, 'verifying', null); return verify(ctx, problem(p.id)!);
        case 'confirm_close': need(p, ['awaiting'], 'Подтвердить и закрыть'); setStage(ctx, p, 'closed', reason || 'Восстановление подтверждено диспетчером'); return { ok: true, message: `${p.id} закрыта.` };
        case 'reopen': need(p, ['closed', 'awaiting'], 'Открыть повторно'); if (!reason) fail('VALIDATION_ERROR', 'Укажите основание повторного открытия.');
          setStage(ctx, p, 'reopened', reason); notifyCustomers(ctx, p.id, 'outage'); return { ok: true, message: `${p.id} открыта повторно.` };
        case 'cancel': need(p, ACTIVE.filter((x) => x !== 'awaiting'), 'Отменить'); if (!reason) fail('VALIDATION_ERROR', 'Укажите основание отмены.');
          setStage(ctx, p, 'cancelled', reason); clearAlarms(ctx, p.id, `авария отменена: ${reason}`); return { ok: true, message: `${p.id} отменена.` };
        case 'hold': { const st = need(p, ['new', 'accepted', 'diagnosis', 'dispatched', 'fixing', 'verifying', 'reopened'], 'Приостановить'); if (!reason) fail('VALIDATION_ERROR', 'Укажите причину приостановки.');
          db.prepare('UPDATE service_problems SET stage_before = ? WHERE id = ?').run(st, p.id); setStage(ctx, p, 'held', reason); return { ok: true, message: `${p.id} приостановлена.` }; }
        case 'resume': need(p, ['held'], 'Возобновить'); setStage(ctx, p, (p.stage_before as Stage) || 'accepted', 'Возобновлена'); return { ok: true, message: `${p.id} возобновлена.` };
        case 'assign': { const who = String(a.responsible ?? '').trim(); if (!who) fail('VALIDATION_ERROR', 'Укажите ответственного.');
          db.prepare('UPDATE service_problems SET responsible_party = ?, last_update = ? WHERE id = ?').run(who.slice(0, 80), nowIso(), p.id);
          deps.logEvent(ctx, { action: 'problem_assigned', summary: `${p.id}: ответственный — ${who}.`, data: { problem: p.id, responsible: who } }); return { ok: true, message: `Ответственный: ${who}.` }; }
        case 'set_eta': {
          const eta = a.eta ? String(a.eta) : null;
          if (eta && (!Number.isFinite(Date.parse(eta)) || Date.parse(eta) < Date.now() - 60_000)) fail('VALIDATION_ERROR', 'Расчётное время восстановления — в будущем.');
          db.prepare('UPDATE service_problems SET eta = ?, last_update = ? WHERE id = ?').run(eta, nowIso(), p.id);
          deps.logEvent(ctx, { action: 'problem_eta', summary: `${p.id}: ${eta ? `расчётное время восстановления — ${hm(eta)}` : 'расчётное время снято'}.`, data: { problem: p.id, eta } });
          if (eta && ACTIVE.includes(stageOf(p))) notifyCustomers(ctx, p.id, 'outage');
          return { ok: true, message: eta ? `Расчётное время: ${hm(eta)}. Абоненты уведомлены.` : 'Расчётное время снято.' };
        }
        case 'confirm_cause': {
          if (!p.suspected) fail('VALIDATION_ERROR', 'Причина уже подтверждена.');
          const text = (p.root_cause_text ?? '').replace(/^Предположительно:\s*/i, '').replace(/\s*Подтвердите причину\.?$/, '');
          db.prepare('UPDATE service_problems SET suspected = 0, root_cause_text = ?, last_update = ? WHERE id = ?').run(`${text} (подтверждено диспетчером)`, nowIso(), p.id);
          deps.logEvent(ctx, { action: 'problem_cause_confirmed', summary: `${p.id}: диспетчер подтвердил причину — ${text}.`, data: { problem: p.id } }); return { ok: true, message: 'Причина подтверждена.' };
        }
      }
      return fail('VALIDATION_ERROR', `Неизвестное действие: ${a.action}.`);
    });
  }

  /** обслуживаемые услуги адреса / объекта сети / ONT — для ручной аварии */
  function affectedFor(input: { address_id?: string | null; element_id?: string | null; ont_serial?: string | null }) {
    const svcOf = (where: string, ...args: string[]) => db.prepare(`SELECT id, order_id, ont_serial ont FROM services WHERE status <> 'terminated' AND ${where}`).all(...args) as Array<{ id: string; order_id: string | null; ont: string | null }>;
    if (input.element_id) {
      return deps.affectedByElement(input.element_id).map((x) => ({ id: (db.prepare(`SELECT id FROM services WHERE port_id = ? AND status <> 'terminated' ORDER BY rowid DESC LIMIT 1`).get(x.port_id) as { id: string } | undefined)?.id
        ?? (x.order_id ? `SVC-${x.order_id}` : String(x.unit_id)), order_id: x.order_id, ont: x.ont_serial }));
    }
    if (input.ont_serial) return svcOf('ont_serial = ?', String(input.ont_serial).toUpperCase());
    if (input.address_id) return svcOf('order_id IN (SELECT id FROM orders WHERE address_id = ?)', String(input.address_id));
    return [];
  }
  /** открытая авария по тем же объектам (защита от дублей); massOnly — для объекта сети ищем только массовые аварии */
  const openCovering = (keys: string[], massOnly = false) => (db.prepare(`SELECT * FROM service_problems WHERE status IN ('acknowledged','inProgress','held','pending','resolved')`).all() as unknown as Problem[])
    .find((p) => ACTIVE.includes(stageOf(p)) && (!massOnly || !!p.mass) && keys.some((k) => p.root_cause_resource === k || J<string[]>(p.affected_resource, []).includes(k)));
  const PTYPES: Record<string, [string, 'optics' | 'equipment']> = { no_link: ['Нет связи', 'optics'], low_signal: ['Низкий сигнал ONT', 'optics'], cable: ['Обрыв кабеля', 'optics'],
    equipment: ['Отказ оборудования', 'equipment'], other: ['Другая неисправность', 'equipment'] };
  function insertProblem(ctx: Ctx, x: { name: string; description: string; category: 'optics' | 'equipment'; mass: boolean; affected: Array<{ id: string; order_id: string | null; ont: string | null }>;
    resources: string[]; root: string | null; rootText: string | null; originator: string; priority?: number; suspected?: boolean; sim?: Record<string, unknown> | null; type?: string; unit?: string | null; reason?: string }) {
    const id = nextId('service_problems', 'SP');
    const at = nowIso();
    const addr = addrOfOrder(x.affected.find((a) => a.order_id)?.order_id ?? null);
    db.prepare(`INSERT INTO service_problems(id, name, description, category, priority, reason, status, status_change_date, creation_date, last_update, mass, affected_service, affected_resource,
      affected_location, root_cause_resource, root_cause_text, originator_party, responsible_party, trouble_tickets, stage, territory, suspected, sim, problem_type)
      VALUES(?,?,?,?,?,?, 'acknowledged', ?,?,?, ?,?,?, ?,?,?, ?, ?, 0, 'new', ?, ?, ?, ?)`)
      .run(id, x.name, x.description, x.category, x.priority ?? (x.mass ? PRIO().mass : PRIO().single), x.reason ?? x.name, at, at, at, x.mass ? 1 : 0, JSON.stringify(x.affected), JSON.stringify(x.resources),
        addr?.name ?? null, x.root, x.rootText, x.originator, x.unit ?? null, territoryOf(addr?.name), x.suspected ? 1 : 0, x.sim ? JSON.stringify(x.sim) : null, x.type ?? null);
    const set = problemSettings();
    deps.logEvent(ctx, { action: 'problem_created', summary: `${id}: ${x.mass ? 'массовая' : 'единичная'} авария — ${x.name}${addr ? `, ${addr.name}` : ''}. Затронуто услуг: ${x.affected.length}. `
      + `Принять до ${hm(addMin(at, set.acceptMin))}, устранить до ${hm(addMin(at, x.mass ? set.massMin : set.singleMin))}.`, data: { problem: id, affected: x.affected.length, originator: x.originator },
      entity: { serviceProblem: { id, status: 'acknowledged', priority: x.mass ? PRIO().mass : PRIO().single, affectedNumberOfServices: x.affected.length } } });
    return id;
  }
  /** авария вручную (диспетчер): объект сети / адрес / ONT; дубль по тому же объекту не создаётся */
  function createProblem(ctx: Ctx, input: { address_id?: string | null; element_id?: string | null; ont_serial?: string | null; type?: string; description?: string; source?: string; priority?: number; unit?: string | null }) {
    return deps.tx(() => {
      const t = PTYPES[String(input.type ?? 'no_link')] ?? fail('VALIDATION_ERROR', 'Тип проблемы: нет связи, низкий сигнал, обрыв кабеля, отказ оборудования или другое.');
      const description = String(input.description ?? '').trim();
      if (description.length < 5) fail('VALIDATION_ERROR', 'Опишите проблему (от 5 символов).');
      const element = input.element_id ? String(input.element_id).trim() : null;
      if (element && !elementName(element)) fail('ELEMENT_NOT_FOUND', `Объект сети ${element} не найден.`);
      const affected = affectedFor({ address_id: input.address_id, element_id: element, ont_serial: input.ont_serial });
      if (!element && !affected.length) fail('VALIDATION_ERROR', 'Укажите объект сети, адрес с действующей услугой или ONT.');
      const keys = [element, input.ont_serial ? String(input.ont_serial).toUpperCase() : null, ...affected.map((a) => a.ont)].filter(Boolean) as string[];
      const dup = element ? openCovering([element], true) ?? openCovering(keys.filter((k) => k !== element)) : openCovering(keys);
      if (dup) fail('EVENT_CONFLICT', `Авария по этому объекту уже есть: ${dup.id} (${STAGE_RU[stageOf(dup)]}). Новая не создана.`, { problem_id: dup.id });
      const prio = input.priority == null ? undefined : Number(input.priority);
      if (prio != null && (!Number.isInteger(prio) || prio < 1 || prio > 10)) fail('VALIDATION_ERROR', 'Приоритет: от 1 до 10.');
      const SRC: Record<string, string> = { staff: 'Сотрудник', call_center: 'Контакт-центр', monitoring: 'Мониторинг сети', field: 'Сообщение бригады' };
      const id = insertProblem(ctx, { name: element ? `${t[0]}: ${elementName(element)}` : t[0], description, category: t[1], mass: !!element, affected,
        resources: [element, ...affected.map((a) => a.ont)].filter(Boolean) as string[], root: element ?? (input.ont_serial ? String(input.ont_serial).toUpperCase() : null), rootText: null,
        originator: `${SRC[String(input.source ?? 'staff')] ?? 'Сотрудник'}: ${String(ctx.actor ?? '').replace(/\s*\(.*\)$/, '')}`, priority: prio, type: String(input.type ?? 'no_link'), unit: input.unit ?? null });
      notifyCustomers(ctx, id, 'outage');
      return { ok: true, problem_id: id, message: `Создана авария ${id}.` };
    });
  }

  /** сигнал от сети по ONT (ещё не авария) */
  function raiseOntSignal(serial: string, kind: 'los' | 'low') {
    return raiseAlarm({ alarm_type: kind === 'los' ? 'communicationsAlarm' : 'qualityOfServiceAlarm', perceived_severity: kind === 'los' ? 'major' : 'minor',
      probable_cause: kind === 'los' ? 'lossOfSignal' : 'degradedSignal', specific_problem: kind === 'los' ? 'LOS: ONT не отвечает' : 'Низкий оптический сигнал', alarmed_object: serial,
      alarmed_object_type: 'Equipment:ONT', source_system_id: oltId(), raised_time: nowIso(), service_affecting: 1, is_root_cause: 0, problem_id: null, crossed_threshold: kind === 'low' ? JSON.stringify({ thresholdDbm: -27 }) : null });
  }
  /**
   * Корреляция: свободные сигналы ONT за окно (настройка) группируются по общему объекту топологии (ОРК, сплиттер, PON-порт, OLT).
   * Общий объект у порога (настройка) и больше — одна массовая авария с предполагаемой причиной (диспетчер подтверждает), все сигналы и услуги к ней;
   * плановые работы на объекте — ложный сигнал; остальные сигналы — единичные аварии; открытая авария по тому же ONT — привязка (без дубля).
   */
  function correlate(ctx: Ctx, sim?: Record<string, unknown> | null) {
    const set = problemSettings();
    const since = new Date(Date.now() - set.corrWindowMin * 60_000).toISOString();
    const free = db.prepare(`SELECT * FROM alarms WHERE problem_id IS NULL AND state <> 'cleared' AND alarmed_object_type = 'Equipment:ONT' AND raised_time >= ? ORDER BY raised_time`).all(since) as unknown as Alarm[];
    const created: string[] = [];
    if (!free.length) return created;
    const LV = ['box', 'splitter', 'parent_splitter', 'olt_port', 'olt'];
    const groups = new Map<string, { id: string; level: number; alarms: Alarm[] }>();
    for (const a of free.filter((x) => x.probable_cause === 'lossOfSignal')) {
      const path = deps.pathOfOnt(a.alarmed_object);
      if (!path) continue;
      LV.forEach((lv, i) => { const el = path[lv]; if (!el?.id) return; const g = groups.get(el.id) ?? { id: String(el.id), level: i, alarms: [] }; g.alarms.push(a); groups.set(el.id, g); });
    }
    const best = [...groups.values()].sort((x, y) => y.alarms.length - x.alarms.length || x.level - y.level)[0];
    const used = new Set<string>();
    if (best && best.alarms.length >= set.massThreshold) {
      const el = best.id, name = elementName(el);
      const link = (pid: string) => { for (const a of best.alarms) { db.prepare('UPDATE alarms SET problem_id = ? WHERE id = ?').run(pid, a.id); used.add(a.id); } };
      const open = openCovering([el], true);
      if (open) {
        link(open.id);
        deps.logEvent(ctx, { action: 'alarm_correlated', summary: `Сигналы ${best.alarms.length} ONT за ${set.corrWindowMin} мин привязаны к открытой аварии ${open.id} (${name}) — новая не создана.`, data: { problem: open.id, alarms: best.alarms.length } });
      } else {
        const affected = affectedFor({ element_id: el });
        const id = insertProblem(ctx, { name: `Нет связи у абонентов: ${name}`, description: `${best.alarms.length} ONT перестали отвечать за ${set.corrWindowMin} мин; общий объект сети — ${name}.`, category: 'optics', mass: true,
          affected, resources: [el, ...best.alarms.map((a) => a.alarmed_object)], root: el, rootText: `Предположительно: ${name} — ${best.alarms.length} ONT пропали одновременно. Подтвердите причину.`,
          originator: 'Мониторинг сети (корреляция сигналов)', suspected: true, sim: sim ?? null, type: 'no_link', reason: 'Массовая потеря связи' });
        link(id);
        raiseAlarm({ alarm_type: 'communicationsAlarm', perceived_severity: 'critical', probable_cause: 'lossOfSignal', specific_problem: `Корреляция: ${best.alarms.length} ONT`, alarmed_object: el,
          alarmed_object_type: objType(el), source_system_id: oltId(), raised_time: nowIso(), service_affecting: 1, is_root_cause: 1, problem_id: id, crossed_threshold: null });
        const crId = ta.plannedWorkFor(el);
        if (crId) { setStage(ctx, problem(id)!, 'cancelled', `Ложный сигнал: плановые работы ${crId}`); clearAlarms(ctx, id, 'плановые работы'); }
        else notifyCustomers(ctx, id, 'outage');
        created.push(id);
      }
    }
    for (const a of free.filter((x) => !used.has(x.id))) {
      const open = openCovering([a.alarmed_object]);
      if (open) { db.prepare('UPDATE alarms SET problem_id = ? WHERE id = ?').run(open.id, a.id); continue; }
      const affected = affectedFor({ ont_serial: a.alarmed_object });
      const low = a.probable_cause !== 'lossOfSignal';
      const path = deps.pathOfOnt(a.alarmed_object);
      const id = insertProblem(ctx, { name: low ? 'Низкий сигнал ONT' : 'ONT не в сети', description: `${low ? 'Оптический сигнал ниже порога' : 'ONT перестал отвечать'}: ${a.alarmed_object}${path ? ` (${path.box?.name ?? ''})` : ''}.`,
        category: 'optics', mass: false, affected, resources: [a.alarmed_object], root: a.alarmed_object, rootText: null,
        originator: 'Мониторинг сети', sim: sim ?? null, type: low ? 'low_signal' : 'no_link', reason: low ? 'Низкий уровень оптического сигнала' : 'ONT недоступен' });
      db.prepare('UPDATE alarms SET problem_id = ? WHERE id = ?').run(id, a.id);
      notifyCustomers(ctx, id, 'outage');
      created.push(id);
    }
    return created;
  }

  /** демо-стенд: сценарии через ту же логику (роутеры симулятора ACS, аварии участков, корреляция); на реальное оборудование ничего не уходит */
  const SCENARIOS: Record<string, { label: string; target: 'ont' | 'element' }> = {
    low_signal: { label: 'Низкий оптический сигнал', target: 'ont' }, ont_offline: { label: 'ONT не в сети', target: 'ont' }, drop_cable: { label: 'Обрыв абонентского кабеля', target: 'ont' },
    distribution: { label: 'Обрыв распределительной линии', target: 'element' }, pon: { label: 'Отказ PON-порта', target: 'element' }, olt: { label: 'Недоступность OLT', target: 'element' },
    mass: { label: 'Массовая авария (корреляция сигналов ONT)', target: 'element' }, fail_restore: { label: 'Неуспешное восстановление', target: 'ont' },
  };
  function simulate(ctx: Ctx, scenario: string, target: string) {
    return deps.tx(() => {
      const sc = SCENARIOS[scenario] ?? fail('VALIDATION_ERROR', `Сценарий: ${Object.keys(SCENARIOS).join(', ')}.`);
      const t = String(target ?? '').trim().toUpperCase();
      if (!t) fail('VALIDATION_ERROR', sc.target === 'ont' ? 'Выберите ONT (адрес абонента).' : 'Выберите объект сети.');
      const sim = { scenario, demo: true };
      if (sc.target === 'ont') {
        const st = deps.device.status(t);
        if (!st.managed) fail('VALIDATION_ERROR', `${t}: ${st.explain}`);
        const cause = scenario === 'ont_offline' ? 'ont_config' : scenario === 'low_signal' ? 'fiber' : 'drop_cable';
        if (scenario === 'low_signal') deps.device.setRx(t, -29.4);
        else deps.device.markOffline(t, scenario === 'ont_offline' ? 'Нет связи: ONT потерял регистрацию на OLT' : 'Нет света: обрыв абонентского кабеля');
        raiseOntSignal(t, scenario === 'low_signal' ? 'low' : 'los');
        const ids = correlate(ctx, { ...sim, cause, failVerify: scenario === 'fail_restore' });
        const pid = ids[0] ?? openCovering([t])?.id ?? null;
        deps.logEvent(ctx, { action: 'problem_simulated', source: 'simulator', summary: `Демо-сценарий «${sc.label}» на ${t}${pid ? ` → авария ${pid}` : ''}. Оборудование не затронуто.`, data: { problem: pid, scenario, target: t } });
        return { ok: true, problem_id: pid, message: `Сценарий «${sc.label}»: ${pid ? `авария ${pid}` : 'сигнал привязан к открытой аварии'}.` };
      }
      if (!elementName(t)) fail('ELEMENT_NOT_FOUND', `Объект сети ${t} не найден.`);
      if (scenario === 'mass') {
        const onts = deps.affectedByElement(t).map((x) => x.ont_serial).filter(Boolean) as string[];
        if (!onts.length) fail('VALIDATION_ERROR', `За объектом ${elementName(t)} нет подключённых ONT.`);
        for (const o of onts) { try { if (deps.device.status(o).managed) { deps.device.markOffline(o, `Нет связи: потеря сигнала на участке ${elementName(t)}`); raiseOntSignal(o, 'los'); } } catch { /* not in УТО */ } }
        const ids = correlate(ctx, { ...sim, cause: 'fiber' });
        deps.logEvent(ctx, { action: 'problem_simulated', source: 'simulator', summary: `Демо-сценарий «${sc.label}»: ${onts.length} ONT за ${elementName(t)} перестали отвечать → ${ids.join(', ') || 'привязано к открытой аварии'}.`, data: { problem: ids[0] ?? null, scenario, target: t } });
        return { ok: true, problem_id: ids[0] ?? null, message: `Сигналов: ${onts.length}. ${ids.length ? `Создано аварий: ${ids.join(', ')}` : 'Привязано к открытой аварии'}.` };
      }
      const r = deps.incident(ctx, t, 'start', `Демо-сценарий «${sc.label}»`);
      const pid = r?.problem_id ?? (db.prepare('SELECT id FROM service_problems WHERE incident_id = ?').get(r?.incident_id ?? '') as { id: string } | undefined)?.id ?? null;
      if (pid) { const pp = problem(pid)!; db.prepare('UPDATE service_problems SET sim = ?, stage = COALESCE(stage, ?), territory = COALESCE(territory, ?), problem_type = COALESCE(problem_type, ?) WHERE id = ?')
        .run(JSON.stringify({ ...sim, cause: 'fiber' }), stageOf(pp), territoryOf(pp.affected_location), 'cable', pid); }
      return { ok: true, problem_id: pid, message: r?.idempotent ? `На ${elementName(t)} авария уже активна${pid ? ` (${pid})` : ''}.` : `Сценарий «${sc.label}»: авария ${pid ?? '—'}.` };
    });
  }

  /** хронология аварии: журнал событий по аварии и её наряду */
  function problemHistory(id: string) {
    const p = problem(id) ?? fail('ELEMENT_NOT_FOUND', `Авария ${id} не найдена.`);
    // только с момента создания: номер мог принадлежать удалённой при чистке демо-данных аварии — её записи не подмешиваются
    const rows = db.prepare(`SELECT at, action, actor, channel, summary FROM events WHERE at >= ? AND (data LIKE ? ${p.work_order_id ? 'OR data LIKE ?' : ''}) ORDER BY id`)
      .all(new Date(Date.parse(p.creation_date) - 2000).toISOString(), `%"problem":"${p.id}"%`, ...(p.work_order_id ? [`%"work_order":"${p.work_order_id}"%`] : [])) as Array<{ at: string; action: string; actor: string | null; channel: string; summary: string }>;
    const hasStage = rows.some((r) => r.action === 'problem_stage');
    return rows.filter((r) => !(hasStage && r.action === 'problem_state_changed')).map((r) => ({ at: r.at, action: r.action, actor: r.actor ? r.actor.replace(/^system:.*/, 'Система').replace(/\s*\(.*\)$/, '') : r.channel === 'system' ? 'Система' : 'OSS', text: r.summary.replace(new RegExp(`^${p.id}:\\s*`), '') }));
  }

  /** справочники формы: объекты сети, установленные ONT с адресом, адреса с услугами; сценарии демо */
  function problemTargets() {
    const els = [
      ...(db.prepare('SELECT id, name FROM olts ORDER BY id').all() as Array<{ id: string; name: string }>).map((x) => ({ ...x, kind: 'OLT' })),
      ...(db.prepare('SELECT id, name FROM olt_ports ORDER BY id').all() as Array<{ id: string; name: string }>).map((x) => ({ ...x, kind: 'PON-порт' })),
      ...(db.prepare('SELECT id, name FROM splitters ORDER BY id').all() as Array<{ id: string; name: string }>).map((x) => ({ ...x, kind: 'Сплиттер' })),
      ...(db.prepare('SELECT id, name FROM boxes ORDER BY name').all() as Array<{ id: string; name: string }>).map((x) => ({ ...x, kind: 'ОРК' })),
    ].map((e) => ({ ...e, onts: deps.affectedByElement(e.id).filter((x) => x.ont_serial).length }));
    const onts = db.prepare(`SELECT s.ont_serial serial, a.name address FROM services s JOIN orders o ON o.id = s.order_id JOIN addresses a ON a.id = o.address_id
      WHERE s.status = 'active' AND s.ont_serial IS NOT NULL ORDER BY a.name`).all() as Array<{ serial: string; address: string }>;
    const addresses = db.prepare(`SELECT DISTINCT a.id, a.name FROM addresses a JOIN orders o ON o.address_id = a.id JOIN services s ON s.order_id = o.id WHERE s.status <> 'terminated' ORDER BY a.name`).all() as Array<{ id: string; name: string }>;
    return { elements: els, onts, addresses, scenarios: Object.entries(SCENARIOS).map(([id, v]) => ({ id, ...v })), types: Object.entries(PTYPES).map(([id, v]) => ({ id, label: v[0] })) };
  }

  /** SLA и эскалация: уровень растёт с просрочкой; каждый новый уровень — уведомление ответственного и руководителя (одна запись в журнал) */
  function escalate(ctx: Ctx) {
    const set = problemSettings();
    for (const p of db.prepare(`SELECT * FROM service_problems WHERE status IN ('acknowledged','inProgress','held','pending')`).all() as unknown as Problem[]) {
      const total = p.mass ? set.massMin : set.singleMin, now = Date.now();
      const left = Math.round((Date.parse(addMin(p.creation_date, total)) - now) / 60_000);
      const lvl = (left < 0 ? 1 + Math.floor(-left / total) : 0) + (!p.accepted_at && now > Date.parse(addMin(p.creation_date, set.acceptMin)) ? 1 : 0);
      if (lvl > (p.escalated ?? 0)) {
        db.prepare('UPDATE service_problems SET escalated = ? WHERE id = ?').run(lvl, p.id);
        deps.logEvent(ctx, { action: 'problem_escalated', summary: `${p.id}: эскалация ${lvl} — ${!p.accepted_at && now > Date.parse(addMin(p.creation_date, set.acceptMin)) ? 'не принята в срок' : `срок устранения превышен на ${fmtMin(-left)}`}. `
          + `Уведомлены: ответственный (${p.responsible_party ?? 'не назначен'}) и руководитель полевой службы.`, data: { problem: p.id, level: lvl } });
      }
    }
  }
  const fmtMin = (m: number) => (m >= 1440 ? `${Math.floor(m / 1440)} д ${Math.floor((m % 1440) / 60)} ч` : m >= 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${m} мин`);

  const hm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  function problemView(p: Problem, now = Date.now()) {
    const set = problemSettings();
    const resolveMin = p.mass ? set.massMin : set.singleMin;
    const deadline = addMin(p.creation_date, resolveMin);
    const acceptBy = addMin(p.creation_date, set.acceptMin);
    const open = OPEN.includes(p.status);
    const leftMin = open ? Math.round((Date.parse(deadline) - now) / 60_000) : null;
    const escalation = open ? (leftMin! < 0 ? 1 + Math.floor(-leftMin! / resolveMin) : 0) + (!p.accepted_at && now > Date.parse(acceptBy) ? 1 : 0) : 0;
    const alarms = alarmsOf(p.id);
    const wo = p.work_order_id ? deps.wfm().q.wo(p.work_order_id) : undefined;
    return {
      id: p.id, name: p.name, description: p.description, category: p.category, priority: p.priority, reason: p.reason, status: p.status, status_label: PST_RU[p.status],
      status_change_reason: p.status_change_reason, mass: !!p.mass, creation_date: p.creation_date, resolution_date: p.resolution_date, accepted_at: p.accepted_at,
      accept_by: acceptBy, deadline, left_min: leftMin, total_min: resolveMin, overdue: leftMin != null && leftMin < 0, accept_overdue: open && !p.accepted_at && now > Date.parse(acceptBy),
      escalation: Math.min(10, escalation),
      affected: J<Array<{ id: string; order_id: string | null; ont: string | null }>>(p.affected_service, []), affected_number: J<unknown[]>(p.affected_service, []).length,
      affected_location: p.affected_location, root_cause_resource: p.root_cause_resource, root_cause: p.root_cause_text, originator: p.originator_party,
      responsible: p.responsible_party, tickets: p.trouble_tickets,
      work_order: wo ? { id: wo.id, state: wo.state } : null,
      alarms: alarms.map((a) => ({ id: a.id, state: a.state, severity: a.perceived_severity, type: a.alarm_type, cause: a.probable_cause, problem: a.specific_problem, object: a.alarmed_object,
        raised: a.raised_time, cleared: a.cleared_time, ack: a.ack_state === 'acknowledged', root: !!a.is_root_cause,
        planned_outage: outageOf(a.id)?.planned_outage_indicator ?? 'InService', change_request: outageOf(a.id)?.change_request_id ?? null })),
      ticket_list: ticketsOf(p.id), can_false_alarm: open && alarms.some((a) => outageOf(a.id)?.planned_outage_indicator === 'OutOfService'),
      can_resolve: open && alarms.every((a) => a.state === 'cleared'),
      ...deskView(p, now, { deadline, acceptBy, resolveMin, open, leftMin, wo }),
    };
  }
  /** 15.12: поля рабочего места — этап и шкала, следующий шаг, SLA (реакция и устранение), диагностика и проверка, исполнитель, наряд, адрес */
  function deskView(p: Problem, now: number, x: { deadline: string; acceptBy: string; resolveMin: number; open: boolean; leftMin: number | null; wo: any }) {
    const set = problemSettings();
    const stage = stageOf(p);
    const ver = J<{ result?: string; at?: string; summary?: string; items?: unknown[] }>(p.verification, {});
    const failedVerify = ver.result === 'failed' && ['diagnosis', 'fixing'].includes(stage);
    const STEPS = [['detect', 'Обнаружение'], ['diagnose', 'Диагностика'], ['fix', 'Устранение'], ['verify', 'Проверка'], ['close', 'Закрытие']] as const;
    const at = ({ new: 0, accepted: 1, reopened: 1, diagnosis: 1, dispatched: 2, fixing: 2, verifying: 3, awaiting: 3, closed: 5, cancelled: -1, held: -2 } as Record<Stage, number>)[stage];
    const held = stage === 'held' ? (({ new: 0, accepted: 1, reopened: 1, diagnosis: 1, dispatched: 2, fixing: 2, verifying: 3 } as Record<string, number>)[p.stage_before ?? 'accepted'] ?? 1) : at;
    const steps = STEPS.map(([key, label], i) => ({ key, label, state: stage === 'cancelled' ? (i === 0 ? 'done' : 'todo') : i < held ? 'done' : i === held ? (failedVerify && i === 1 ? 'error' : stage === 'held' ? 'held' : 'current') : 'todo' }));
    const diag = J<{ suggestion?: string; summary?: string; items?: unknown[]; at?: string }>(p.diagnosis, {});
    const NEXT: Partial<Record<Stage, { action: string; label: string }>> = { new: { action: 'accept', label: 'Принять в работу' }, accepted: { action: 'diagnose', label: 'Запустить диагностику' },
      reopened: { action: 'diagnose', label: 'Запустить диагностику' },
      diagnosis: diag.suggestion === 'remote' ? { action: 'remote_fix', label: 'Устранить удалённо' } : diag.suggestion === 'verify' ? { action: 'to_verify_direct', label: 'Проверить восстановление' } : { action: 'dispatch', label: 'Назначить выезд' },
      dispatched: { action: 'open_work_order', label: 'Открыть наряд' }, fixing: { action: 'to_verify', label: 'Передать на проверку' }, verifying: { action: 'verify', label: 'Проверить восстановление' },
      awaiting: { action: 'confirm_close', label: 'Подтвердить и закрыть' }, closed: { action: 'history', label: 'Посмотреть историю' }, held: { action: 'resume', label: 'Возобновить' }, cancelled: { action: 'history', label: 'Посмотреть историю' } };
    const NEXT_TEXT: Partial<Record<Stage, string>> = { new: 'Принять аварию — время реакции идёт.', accepted: 'Опросить сеть и роутеры: что именно не работает.', reopened: 'Авария открыта повторно — повторить диагностику.',
      diagnosis: diag.summary ?? 'Решить: устранить удалённо или назначить выезд.', dispatched: 'Исполнитель на выезде. Когда наряд будет выполнен, OSS сама проверит восстановление.',
      fixing: 'Когда работы завершены — передать на проверку OSS.', verifying: 'OSS проверит сигналы, связь роутеров и услуги.', awaiting: 'OSS подтвердила восстановление — подтвердите и закройте аварию.',
      closed: 'Авария закрыта.', held: `Приостановлена: ${p.status_change_reason ?? ''}`, cancelled: `Отменена: ${p.status_change_reason ?? ''}` };
    const warn = x.open && x.leftMin != null && x.leftMin >= 0 && x.leftMin <= Math.round(x.resolveMin * set.warnPct / 100);
    const resolvedAt = p.resolution_date;
    const addr = p.affected_location ? db.prepare('SELECT id, lat, lon FROM addresses WHERE name = ?').get(p.affected_location) as { id: string; lat: number | null; lon: number | null } | undefined : undefined;
    const wv = x.wo ? (() => { try { const v = deps.wfm().view(x.wo.id); return { id: x.wo.id, state: x.wo.state, state_label: v.state_label, installer: v.assignment?.installer_name ?? null, spec: v.spec?.name ?? null }; } catch { return { id: x.wo.id, state: x.wo.state, state_label: x.wo.state, installer: null, spec: null }; } })() : null;
    return {
      stage, stage_label: STAGE_RU[stage], steps, next: NEXT[stage] ?? null, next_text: NEXT_TEXT[stage] ?? '', active: ACTIVE.includes(stage),
      sla: { detected: p.creation_date, accepted_at: p.accepted_at, accept_by: x.acceptBy, deadline: x.deadline, left_min: x.leftMin, warn, overdue: x.leftMin != null && x.leftMin < 0, overdue_min: x.leftMin != null && x.leftMin < 0 ? -x.leftMin : 0,
        reaction_min: p.accepted_at ? Math.round((Date.parse(p.accepted_at) - Date.parse(p.creation_date)) / 60_000) : null,
        resolution_min: resolvedAt ? Math.round((Date.parse(resolvedAt) - Date.parse(p.creation_date)) / 60_000) : null,
        accept_overdue: x.open && !p.accepted_at && now > Date.parse(x.acceptBy), total_min: x.resolveMin, timer_stops: false },
      duration_min: Math.round(((resolvedAt ? Date.parse(resolvedAt) : now) - Date.parse(p.creation_date)) / 60_000),
      diagnosis: p.diagnosis ? diag : null, verification: p.verification ? ver : null, executor: p.executor ?? null, executor_label: p.executor ? EXEC_RU[p.executor] ?? p.executor : null,
      eta: p.eta ?? null, suspected: !!p.suspected, territory: p.territory ?? territoryOf(p.affected_location), problem_type: p.problem_type ?? null, demo: !!simOf(p).demo,
      root_name: p.root_cause_resource ? elementName(p.root_cause_resource) : null, trunk: isTrunk(p), work: wv,
      address_id: addr?.id ?? null, coords: addr?.lat != null ? { lat: addr.lat, lon: addr.lon } : null,
      affected_onts: ontsOf(p), escalated: p.escalated ?? 0,
    };
  }
  function faults() {
    try { deps.tx(() => escalate({ channel: 'system', tool: 'problem-sla', actor: 'system:problem-sla' })); } catch { /* read view stays available */ }
    const ps = (db.prepare('SELECT * FROM service_problems ORDER BY (status IN (\'closed\',\'cancelled\',\'rejected\')), priority, creation_date DESC').all() as unknown as Problem[]).map((p) => problemView(p));
    const alarms = (db.prepare('SELECT * FROM alarms ORDER BY (state = \'cleared\'), raised_time DESC').all() as unknown as Alarm[]);
    const open = ps.filter((p) => OPEN.includes(p.status));
    return {
      sla: SLA,
      stats: { mass: open.filter((p) => p.mass).length, single: open.filter((p) => !p.mass).length, resolved: ps.filter((p) => p.status === 'resolved').length, overdue: open.filter((p) => p.overdue).length },
      // 15.12: панель показателей — активные (без закрытых и отменённых), массовые, уникальные затронутые услуги, просрочка SLA, ожидают подтверждения
      kpi: (() => { const act = ps.filter((p) => p.active); const svc = new Set(act.flatMap((p) => p.affected.map((x) => x.id)));
        return { active: act.length, mass: act.filter((p) => p.mass).length, affected: svc.size, overdue: act.filter((p) => p.sla.overdue || p.sla.accept_overdue).length, awaiting: act.filter((p) => p.stage === 'awaiting').length }; })(),
      settings: problemSettings(), proposal: PS_PROPOSAL,
      territories: [...new Set(ps.map((p) => p.territory).filter(Boolean))],
      responsibles: [...new Set(ps.map((p) => p.responsible).filter(Boolean))],
      problems: ps,
      alarms: alarms.map((a) => ({ id: a.id, state: a.state, severity: a.perceived_severity, type: a.alarm_type, cause: a.probable_cause, problem: a.specific_problem,
        object: a.alarmed_object, raised: a.raised_time, cleared: a.cleared_time, ack: a.ack_state === 'acknowledged', problem_id: a.problem_id,
        object_name: a.alarmed_object_type === 'Equipment:ONT' ? `ONT ${a.alarmed_object}` : elementName(a.alarmed_object), source: a.source_system_id === oltId() ? oltName() : a.source_system_id,
        planned: outageOf(a.id)?.planned_outage_indicator === 'OutOfService' })),
    };
  }
  function tmfProblem(id: string) {
    const v = problemView(problem(id) ?? fail('ELEMENT_NOT_FOUND', `ServiceProblem ${id} не найдена.`));
    const B = '/tmf-api/serviceProblemManagement/v5';
    const performer = v.work_order ? deps.wfm().view(v.work_order.id).assignment : null;
    return {
      id: v.id, href: `${B}/serviceProblem/${v.id}`, '@type': 'ServiceProblem', name: v.name, description: v.description, category: v.category === 'optics' ? 'Оптика' : 'Оборудование',
      priority: v.priority, reason: v.reason, status: v.status, statusChangeReason: v.status_change_reason ?? undefined, creationDate: v.creation_date, resolutionDate: v.resolution_date ?? undefined,
      affectedNumberOfServices: v.affected_number, affectedService: v.affected.map((s) => ({ '@type': 'ServiceRef', id: s.id, '@referredType': 'Service' })),
      affectedLocation: v.affected_location ? [{ '@type': 'RelatedPlaceRefOrValue', role: 'affectedLocation', place: { '@type': 'GeographicAddress', name: v.affected_location } }] : [],
      rootCauseResource: v.root_cause_resource ? [{ '@type': 'ResourceRef', id: v.root_cause_resource, '@referredType': 'Resource' }] : [],
      // originatorParty и responsibleParty по схеме — ссылки с обязательным id: источник без id — originatingSystem, ответственный — исполнитель наряда
      originatingSystem: v.originator, responsibleParty: performer ? { '@type': 'RelatedPartyRefOrPartyRoleRef', role: 'performer',
        partyOrPartyRole: { '@type': 'PartyRef', id: performer.installer_id, name: performer.installer_name, '@referredType': 'Individual' } } : undefined,
      underlyingAlarm: v.alarms.map((a) => ({ '@type': 'ResourceAlarmRef', id: a.id, href: `/tmf-api/alarmManagement/v5/alarm/${a.id}`, '@referredType': 'Alarm' })),
      problemEscalation: String(v.escalation),
      relatedEntity: v.work_order ? [{ '@type': 'RelatedEntity', role: 'callOut', entity: { '@type': 'EntityRef', id: v.work_order.id, '@referredType': 'WorkOrder' } }] : [],
      troubleTicket: v.ticket_list.map((t) => ({ '@type': 'TroubleTicketRef', id: t.ticket_id, '@referredType': 'TroubleTicket' })),
      characteristic: [
        { '@type': 'StringCharacteristic', name: 'scale', valueType: 'string', value: v.mass ? 'mass' : 'single' },
        { '@type': 'StringCharacteristic', name: 'acceptDeadline', valueType: 'string', value: v.accept_by },
        { '@type': 'StringCharacteristic', name: 'resolutionDeadline', valueType: 'string', value: v.deadline },
        { '@type': 'StringCharacteristic', name: 'isolationResult', valueType: 'string', value: v.root_cause ?? '' },
        { '@type': 'IntegerCharacteristic', name: 'troubleTicketCount', valueType: 'integer', value: v.tickets },
        ...(v.responsible ? [{ '@type': 'StringCharacteristic', name: 'responsible', valueType: 'string', value: v.responsible }] : []),
      ],
    };
  }
  /** TMF642 v5 CrossedThresholdInformation: порог — ссылка ThresholdRef, его значение — в описании (отдельного поля в схеме нет) */
  function tmfThreshold(raw: string | null) {
    if (!raw) return undefined;
    const c = J<{ thresholdId?: string; thresholdValue?: string; thresholdDbm?: number; observedValue?: string; direction?: string }>(raw, {});
    const limit = c.thresholdValue ?? (c.thresholdDbm != null ? `${c.thresholdDbm} dBm` : null);
    return { threshold: { '@type': 'ThresholdRef', id: c.thresholdId ?? 'RX-MIN', '@referredType': 'Threshold' }, indicatorName: 'rxPower', indicatorUnit: 'dBm',
      observedValue: c.observedValue, direction: c.direction, thresholdCrossingDescription: limit ? `Порог ${limit}` : undefined };
  }
  function tmfAlarm(id: string) {
    const a = db.prepare('SELECT * FROM alarms WHERE id = ?').get(id) as Alarm | undefined ?? fail('ELEMENT_NOT_FOUND', `Alarm ${id} не найден.`);
    return { id: a.id, href: `/tmf-api/alarmManagement/v5/alarm/${a.id}`, '@type': 'Alarm', externalAlarmId: a.external_alarm_id ?? undefined, state: a.state, alarmType: a.alarm_type,
      perceivedSeverity: a.perceived_severity, probableCause: a.probable_cause, specificProblem: a.specific_problem ?? undefined,
      alarmedObject: { '@type': 'AlarmedObjectRef', id: a.alarmed_object, '@referredType': a.alarmed_object_type }, alarmedObjectType: a.alarmed_object_type, sourceSystemId: a.source_system_id,
      reportingSystemId: 'dalacom-tech-accounting', alarmRaisedTime: a.raised_time, alarmReportingTime: a.reporting_time, alarmChangedTime: a.changed_time ?? undefined,
      alarmClearedTime: a.cleared_time ?? undefined, ackState: a.ack_state, ackUserId: a.ack_user_id ?? undefined, serviceAffecting: !!a.service_affecting, isRootCause: !!a.is_root_cause,
      crossedThresholdInformation: tmfThreshold(a.crossed_threshold), plannedOutageIndicator: outageOf(a.id)?.planned_outage_indicator ?? 'InService' };
  }

  /* ═══════════════ 5. Ограничения и белый список ═══════════════ */
  function whitelist() {
    const cur = db.prepare('SELECT * FROM whitelist_versions ORDER BY version DESC LIMIT 1').get() as { version: number; entries: string; created_at: string; author: string; note: string | null } | undefined;
    const history = (db.prepare('SELECT * FROM whitelist_versions ORDER BY version DESC').all() as Array<{ version: number; entries: string; created_at: string; author: string; note: string | null }>)
      .map((h) => ({ version: h.version, created_at: h.created_at, author: h.author, note: h.note, count: J<unknown[]>(h.entries, []).length }));
    return { version: cur?.version ?? 0, entries: J<Array<{ address: string; purpose: string }>>(cur?.entries, []), applied_at: cur?.created_at ?? null, author: cur?.author ?? null, history };
  }
  function limits() {
    const rows = db.prepare(`SELECT s.id, s.order_id, s.commercial_block_at since, o.customer, o.apartment, a.name addr, s.port_id, s.ont_serial, s.profile_id FROM services s
      JOIN orders o ON o.id = s.order_id JOIN addresses a ON a.id = o.address_id WHERE s.commercial_block = 1 AND s.status = 'active' ORDER BY s.commercial_block_at`).all() as
      Array<{ id: string; order_id: string; since: string | null; customer: string | null; apartment: string | null; addr: string; port_id: string; ont_serial: string; profile_id: string | null }>;
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const lifted = (db.prepare(`SELECT count(*) n FROM events WHERE action = 'commercial_unblock' AND at >= ?`).get(weekAgo) as { n: number }).n;
    return {
      limited: rows.map((r) => ({ ...r, days: r.since ? Math.floor((Date.now() - Date.parse(r.since)) / 86_400_000) : null })),
      lifted_week: lifted, whitelist: whitelist(),
    };
  }
  function setWhitelist(ctx: Ctx, entries: Array<{ address: string; purpose?: string }>, note?: string) {
    return deps.tx(() => {
      const clean = entries.map((e) => ({ address: String(e.address ?? '').trim().toLowerCase(), purpose: String(e.purpose ?? '').trim() })).filter((e) => e.address);
      if (!clean.length) fail('VALIDATION_ERROR', 'Белый список не может быть пустым: при ограничении должны открываться сайт оператора и оплата.');
      for (const e of clean) if (!/^([a-z0-9-]+\.)+[a-z]{2,}$|^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(e.address)) fail('VALIDATION_ERROR', `«${e.address}» — не домен и не IP-адрес.`);
      if (new Set(clean.map((e) => e.address)).size !== clean.length) fail('VALIDATION_ERROR', 'В списке есть повторы.');
      const cur = whitelist();
      if (JSON.stringify(cur.entries) === JSON.stringify(clean)) return { ok: true, idempotent: true, message: 'Список не изменился.' };
      const v = cur.version + 1;
      const at = nowIso();
      db.prepare('INSERT INTO whitelist_versions VALUES(?,?,?,?,?)').run(v, JSON.stringify(clean), at, ctx.actor ?? 'system', note ?? null);
      const n = limits().limited.length;
      deps.logEvent(ctx, { action: 'whitelist_changed', summary: `Белый список: версия ${v} (${clean.length} адресов) применена на BNG ко всем ограниченным услугам (${n}) — симуляция.`,
        data: { version: v, entries: clean.length, limited_services: n },
        entity: { resource: { id: 'LR-LIMITED-ACCESS-POLICY', '@type': 'LogicalResource', resourceVersion: String(v) } } });
      return { ok: true, version: v, message: `Версия ${v} применена ко всем ограниченным услугам (${n}).` };
    });
  }
  function tmfPolicy() {
    const w = whitelist();
    return { id: 'LR-LIMITED-ACCESS-POLICY', href: '/tmf-api/resourceInventoryManagement/v4/resource/LR-LIMITED-ACCESS-POLICY', '@type': 'LogicalResource',
      name: 'Политика ограниченного доступа', description: 'Белый список сайтов, доступных при ограничении за неуплату (1 Мбит/с)', resourceVersion: String(w.version),
      resourceStatus: 'available', operationalState: 'enable',
      resourceCharacteristic: [{ name: 'bandwidthDownMbps', valueType: 'number', value: 1 }, { name: 'whitelist', valueType: 'array', value: w.entries.map((e) => e.address) }] };
  }

  /* ═══════════════ 6. Загрузки и расхождения ═══════════════ */
  const TYPE_RU: Record<string, string> = { project: 'Проект', asbuilt: 'Исполнительная', house_handover: 'Сдача дома', rka: 'РКА', invoice: 'Накладная', olt_export: 'Выгрузка OLT' };
  /**
   * Табличные шаблоны первой версии (бриф 03 «Вне первой версии»: Excel или CSV; первая строка — заголовки, разделитель CSV «;»).
   * Примеры — образец заполнения, а не данные сети.
   */
  const TEMPLATES: Record<string, { columns: string[]; alt?: string[]; example: string[]; about: string }> = {
    project: { columns: ['resource_id', 'name', 'spec_id', 'connected_to', 'container', 'site', 'coverage'],
      example: ['ПРИМЕР-УЗЕЛ-1;Узел 1-го каскада (проект);NODE-OMSP;OLT-MNS;;;', 'ПРИМЕР-ОРК-1;ОРК (проект);ORK-1x8;ПРИМЕР-УЗЕЛ-1;;;LOC-…'],
      about: 'Проект: ресурсы, связи «подключён к» / «находится в», зоны покрытия — в учёт со статусом площадки planned' },
    asbuilt: { columns: ['resource_id', 'name', 'spec_id', 'connected_to', 'container', 'site', 'coverage'], alt: ['box_id', 'port', 'in_line'],
      example: ['ПРИМЕР-ОРК-1;ОРК;ORK-1x8;ПРИМЕР-УЗЕЛ-1;;;LOC-…'],
      about: 'Исполнительная: ресурсы переводятся в построенные (приняты: locked, standby), сверка с проектом; либо порты ОРК: box_id;port;in_line' },
    house_handover: { columns: ['building', 'unit', 'ont_serial', 'box_id', 'port'], example: ['LOC-B-…;1;DLCM…;ORKSPN-…;1'],
      about: 'Сдача дома: ONT в квартирах (серийный номер, квартира, порт ОРК), дом — «ONT в квартирах установлены»' },
    rka: { columns: ['rka_id', 'parent_rka_id', 'level', 'name', 'number', 'floor', 'lat', 'lon'], example: ['…;…;unit;кв. 1;1;1;;'],
      about: 'Импорт из РКА: адреса до квартиры с кодом РКА и координатами' },
    invoice: { columns: ['serial', 'spec_id'], example: ['DAL-ONT-301;ONT-HG8145', 'DAL-ONT-302;ONT-HG8145'], about: 'Накладная на ONT: серийные номера приходуются на склад' },
    olt_export: { columns: ['ont_serial', 'box_id', 'port'], example: ['DAL-ONT-001;ORKSPN-MNS-1-3;1'], about: 'Выгрузка с OLT: на каком порту ОРК виден каждый ONT' },
  };
  function parseTable(input: { file_name: string; content?: string; content_base64?: string }) {
    let grid: string[][];
    if (/\.xlsx$/i.test(input.file_name)) {
      const b64 = String(input.content_base64 ?? '').replace(/^data:[^,]*,/, '');
      if (!b64) fail('VALIDATION_ERROR', 'Файл Excel не получен (content_base64).');
      grid = readXlsx(Buffer.from(b64, 'base64'));
    } else {
      const text = input.content ?? (input.content_base64 ? Buffer.from(String(input.content_base64).replace(/^data:[^,]*,/, ''), 'base64').toString('utf8') : '');
      const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const sep = (lines[0] ?? '').includes(';') ? ';' : ',';
      grid = lines.map((l) => l.split(sep).map((c) => c.trim()));
    }
    if (!grid.length) fail('VALIDATION_ERROR', 'Файл пустой.');
    const head = grid[0].map((h) => String(h).trim().toLowerCase());
    return { head, rows: grid.slice(1).map((cells, i) => ({ n: i + 2, cells: Object.fromEntries(head.map((h, j) => [h, String(cells[j] ?? '').trim()])) as Record<string, string> })) };
  }
  function addDiscrepancy(d: { kind: string; resource_id: string; source: string; upload_id: string | null; in_account: string; in_source: string; payload: object; at?: string }) {
    const open = db.prepare(`SELECT id FROM discrepancies WHERE kind = ? AND resource_id = ? AND state = 'open'`).get(d.kind, d.resource_id) as { id: string } | undefined;
    if (open) return open.id;
    const id = nextId('discrepancies', 'DSC');
    db.prepare(`INSERT INTO discrepancies(id, kind, resource_id, source, upload_id, in_account, in_source, payload, state, created_at) VALUES(?,?,?,?,?,?,?,?, 'open', ?)`)
      .run(id, d.kind, d.resource_id, d.source, d.upload_id, d.in_account, d.in_source, JSON.stringify(d.payload), d.at ?? nowIso());
    return id;
  }
  type UpRes = { created: number; updated: number; discrepancies: string[]; errors: string[]; summary: string };
  type Row = { n: number; cells: Record<string, string> };
  const splitList = (s: string) => String(s ?? '').split(/[\s,|]+/).map((x) => x.trim()).filter(Boolean);

  /** Проект и исполнительная (ресурсы): новое — добавить, совпало — обновить, расхождение — запись (TAM 7.2). */
  function reconcileResources(mode: 'project' | 'asbuilt', id: string, src: string, rows: Row[], res: UpRes) {
    const inFile = new Set(rows.map((r) => r.cells.resource_id).filter(Boolean));
    const fmt = (spec: string | null, up: string | null, cont: string | null) => `тип ${spec ?? '—'}, подключён к ${up ?? '—'}${cont ? `, находится в ${cont}` : ''}`;
    for (const r of rows) {
      const c = r.cells;
      const rid = String(c.resource_id ?? '').trim();
      if (!rid) { res.errors.push(`строка ${r.n}: нет resource_id`); continue; }
      const specId = c.spec_id || null, up = c.connected_to || null, cont = c.container || null;
      if (specId && !ta.specExists(specId)) { res.errors.push(`строка ${r.n}: тип ${specId} не заведён в каталоге (TMF634) — заведите тип`); continue; }
      if (specId && ta.spec(specId)?.lifecycle_status === 'retired') { res.errors.push(`строка ${r.n}: тип ${specId} выведен из употребления`); continue; }
      const bad = [up, cont].filter((x): x is string => !!x && !ta.element(x) && !inFile.has(x));
      if (bad.length) { res.errors.push(`строка ${r.n}: нет в учёте и в файле: ${bad.join(', ')}`); continue; }
      const cov = splitList(c.coverage);
      const badCov = cov.filter((l) => !db.prepare('SELECT 1 FROM locations WHERE id = ?').get(l));
      if (badCov.length) { res.errors.push(`строка ${r.n}: адресов нет в справочнике: ${badCov.join(', ')}`); continue; }
      const e = ta.element(rid);
      const own = ta.res(rid);
      const payload = { spec_id: specId, connected_to: up, container: cont, coverage: cov, site: c.site || null, name: c.name || null, mode };
      if (!e) {
        db.prepare(`INSERT INTO ops_resources(id, name, spec_id, legacy, lifecycle, resource_status, administrative_state, site, coverage, source, updated_at) VALUES(?,?,?,0,?,?,?,?,?,?,?)`)
          .run(rid, c.name || rid, specId, mode === 'project' ? 'planned' : 'built', mode === 'project' ? null : 'standby', mode === 'project' ? null : 'locked', c.site || null, JSON.stringify(cov), src, nowIso());
        if (up) ta.addRel(rid, up, 'connectedTo', src);
        if (cont) ta.addRel(rid, cont, 'isContainedIn', src);
        res.created++;
        continue;
      }
      const curUp = ta.relOf(e.id, 'connectedTo'), curCont = ta.relOf(e.id, 'isContainedIn'), curSpec = ta.specOf(e.id);
      const same = (!specId || specId === curSpec) && (!up || up === curUp) && (!cont || cont === curCont);
      if (same) {
        if (e.kind === 'resource') {
          if (mode === 'asbuilt' && own?.lifecycle === 'planned') ta.accept(e.id, src);
          if (cov.length) db.prepare('UPDATE ops_resources SET coverage = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(cov), nowIso(), e.id);
        } else if (cov.length && e.kind === 'box') {
          // Зона покрытия ОРК из таблиц сети: адрес без ОРК получает её; другая ОРК — расхождение
          for (const l of cov) {
            const a = db.prepare('SELECT id, serving_box_id FROM addresses WHERE location_id = ?').get(l) as { id: string; serving_box_id: string | null } | undefined;
            if (!a) continue;
            if (!a.serving_box_id) db.prepare(`UPDATE addresses SET serving_box_id = ?, feasibility = 'confirmed' WHERE id = ?`).run(e.id, a.id);
            else if (a.serving_box_id !== e.id) res.discrepancies.push(addDiscrepancy({ kind: 'coverage', resource_id: a.id, source: src, upload_id: id,
              in_account: `адрес обслуживает ${a.serving_box_id}`, in_source: `по документу — ${e.id}`, payload: { box_id: e.id } }));
          }
        }
        res.updated++;
        continue;
      }
      const kind = e.kind !== 'resource' ? 'asbuilt_vs_account' : mode === 'asbuilt' && own?.lifecycle === 'planned' ? 'asbuilt_vs_project' : 'project_mismatch';
      res.discrepancies.push(addDiscrepancy({ kind, resource_id: e.id, source: src, upload_id: id,
        in_account: `${kind === 'asbuilt_vs_project' ? 'по проекту' : 'в учёте'}: ${fmt(curSpec, curUp, curCont)}`, in_source: fmt(specId ?? curSpec, up ?? curUp, cont ?? curCont), payload }));
    }
    res.summary = mode === 'project' ? `Проект: создано ${res.created} (planned), совпало ${res.updated}` : `Исполнительная: создано ${res.created}, построено/сверено ${res.updated}`;
  }
  /** Сдача дома: ONT в квартирах, признак дома «ONT в квартирах установлены». */
  function reconcileHandover(id: string, src: string, file: string, rows: Row[], res: UpRes) {
    const at = nowIso();
    const buildings = new Set<string>();
    for (const r of rows) {
      const c = r.cells;
      const b = (db.prepare(`SELECT * FROM locations WHERE (id = ? OR rka_id = ?) AND level = 'building'`).get(c.building, c.building) as { id: string } | undefined);
      if (!b) { res.errors.push(`строка ${r.n}: дома ${c.building} нет в адресном справочнике`); continue; }
      const unit = (db.prepare(`SELECT u.* FROM locations u WHERE u.id = ? AND u.level = 'unit'`).get(c.unit) ?? db.prepare(`SELECT u.* FROM locations u JOIN locations e ON e.id = u.parent_id
        WHERE u.level = 'unit' AND u.number = ? AND (e.parent_id = ? OR u.parent_id = ?)`).get(c.unit, b.id, b.id)) as { id: string; parent_id: string; number: string } | undefined;
      if (!unit) { res.errors.push(`строка ${r.n}: квартиры ${c.unit} в доме ${b.id} нет в справочнике (загрузите РКА)`); continue; }
      const sn = String(c.ont_serial ?? '').toUpperCase();
      if (!sn) { res.errors.push(`строка ${r.n}: нет серийного номера ONT`); continue; }
      const portId = deps.normalizePortId(`${c.box_id}-P${c.port}`);
      const p = db.prepare('SELECT * FROM box_ports WHERE id = ?').get(portId) as { id: string; box_id: string; state: string; splitter_output: number | null; ont_serial: string | null; unit_id: string | null } | undefined;
      if (!p) { res.errors.push(`строка ${r.n}: порта ${portId} нет в учёте`); continue; }
      buildings.add(b.id);
      const t = db.prepare('SELECT serial, status, port_id, unit_id FROM terminals WHERE serial = ?').get(sn) as { serial: string; status: string; port_id: string | null; unit_id: string | null } | undefined;
      if (t) {
        if (t.port_id === portId && t.unit_id === unit.id) { res.updated++; continue; }
        res.discrepancies.push(addDiscrepancy({ kind: 'handover_ont', resource_id: sn, source: src, upload_id: id,
          in_account: t.port_id ? `ONT на порту ${t.port_id}${t.unit_id ? `, ${t.unit_id}` : ''}` : `ONT ${t.status}, не на порту`, in_source: `ONT в ${unit.id} на порту ${portId}`, payload: { port_id: portId, unit_id: unit.id } }));
        continue;
      }
      if (p.state !== 'free' || p.splitter_output == null || p.unit_id) {
        res.discrepancies.push(addDiscrepancy({ kind: 'handover_port', resource_id: portId, source: src, upload_id: id,
          in_account: p.splitter_output == null ? 'порт не заведён в линию' : p.ont_serial ? `на порту ONT ${p.ont_serial}` : `порт ${p.state}`, in_source: `ONT ${sn} в ${unit.id}`, payload: { ont_serial: sn, unit_id: unit.id } }));
        continue;
      }
      const addr = (db.prepare('SELECT id FROM addresses WHERE location_id IN (?, ?) LIMIT 1').get(unit.parent_id, b.id) as { id: string } | undefined)?.id ?? null;
      const spec = c.spec_id ? db.prepare(`SELECT id, name FROM resource_specs WHERE id = ? AND category = 'ont'`).get(c.spec_id) as { id: string; name: string } | undefined : undefined;
      db.prepare(`INSERT INTO terminals(serial, kind, model, spec_id, status, port_id, address_id, unit_id, qr_payload, updated_at) VALUES(?, 'ONT', ?, ?, 'installed', ?, ?, ?, ?, ?)`)
        .run(sn, spec ? spec.name : 'ONT', spec ? spec.id : null, portId, addr, unit.id, `DALACOM:ONT:${sn}`, at);
      db.prepare(`INSERT INTO terminal_history(serial, at, action, from_status, to_status, address_id, box_id, port_id, actor, document_ref, note) VALUES(?,?, 'preinstalled', NULL, 'installed', ?,?,?,?,?,?)`)
        .run(sn, at, addr, p.box_id, portId, null, `${id} · ${file}`, `Сдача дома: ONT в квартире ${unit.number}`);
      db.prepare(`UPDATE box_ports SET state = 'occupied', ont_serial = ?, unit_id = ?, updated_at = ? WHERE id = ?`).run(sn, unit.id, at, portId);
      // ONT регистрируется на OLT при вводе дома, линия на WELCOME-1M (правила «Тех. учёт» 15–16, OSS 14)
      db.prepare(`INSERT OR IGNORE INTO services(id, order_id, unit_id, port_id, ont_serial, profile_id, status, source, updated_at, activated_at, baseline_at) VALUES(?, NULL, ?,?,?, 'WELCOME-1M', 'active', 'simulator', ?,?,?)`)
        .run(`SVC-LINE-${unit.id.replace(/^LOC-U-/, '')}`, unit.id, portId, sn, at, at, at);
      res.created++;
    }
    for (const bid of buildings) db.prepare(`UPDATE locations SET build_model = 'preinstalled', updated_at = ? WHERE id = ?`).run(at, bid);
    res.summary = `ONT в квартирах: создано ${res.created}, совпало ${res.updated}${buildings.size ? ' · дом: «ONT в квартирах установлены»' : ''}`;
  }
  /** Импорт из РКА: адреса до квартиры с кодом РКА. */
  function reconcileRka(id: string, src: string, rows: Row[], res: UpRes) {
    const at = nowIso();
    for (const r of rows) {
      const c = r.cells;
      const rka = String(c.rka_id ?? '').trim();
      if (!rka) { res.errors.push(`строка ${r.n}: нет кода РКА`); continue; }
      if (!['street', 'building', 'entrance', 'unit'].includes(c.level)) { res.errors.push(`строка ${r.n}: level — street, building, entrance, unit`); continue; }
      const lat = c.lat ? Number(c.lat.replace(',', '.')) : null, lon = c.lon ? Number(c.lon.replace(',', '.')) : null;
      const cur = db.prepare('SELECT * FROM locations WHERE rka_id = ?').get(rka) as { id: string; level: string; name: string; number: string | null; parent_id: string | null; lat: number | null } | undefined;
      const parent = c.parent_rka_id ? db.prepare('SELECT * FROM locations WHERE rka_id = ? OR id = ?').get(c.parent_rka_id, c.parent_rka_id) as { id: string; full_name: string } | undefined : undefined;
      if (cur) {
        const differs = cur.level !== c.level || (!!c.name && cur.name !== c.name) || (!!c.number && (cur.number ?? '') !== c.number) || (!!parent && cur.parent_id !== parent.id);
        if (differs) {
          res.discrepancies.push(addDiscrepancy({ kind: 'rka_address', resource_id: cur.id, source: src, upload_id: id, in_account: `${cur.level} «${cur.name}»${cur.number ? `, № ${cur.number}` : ''}`,
            in_source: `${c.level} «${c.name}»${c.number ? `, № ${c.number}` : ''}`, payload: { name: c.name, number: c.number || null, parent_id: parent?.id ?? null } }));
          continue;
        }
        if (lat != null && lon != null && Number.isFinite(lat) && Number.isFinite(lon) && cur.lat == null)
          db.prepare(`UPDATE locations SET lat = ?, lon = ?, geo_source = 'РКА', updated_at = ? WHERE id = ?`).run(lat, lon, at, cur.id);
        res.updated++;
        continue;
      }
      if (!parent) { res.errors.push(`строка ${r.n}: родительского адреса ${c.parent_rka_id || '—'} нет в справочнике`); continue; }
      db.prepare(`INSERT INTO locations(id, parent_id, level, name, full_name, rka_id, origin, floor, number, lat, lon, geo_source, updated_at) VALUES(?,?,?,?,?,?, 'rka', ?,?,?,?,?,?)`)
        .run(`LOC-RKA-${rka}`, parent.id, c.level, c.name || c.number, `${parent.full_name}, ${c.name || c.number}`, rka, c.floor ? Number(c.floor) : null, c.number || null,
          lat, lon, lat != null ? 'РКА' : null, at);
      res.created++;
    }
    res.summary = `Адреса РКА: создано ${res.created}, совпало ${res.updated}`;
  }

  function upload(ctx: Ctx, input: { doc_type: string; file_name: string; content?: string; content_base64?: string; title?: string }) {
    const type = String(input.doc_type ?? '');
    if (!TYPE_RU[type]) fail('VALIDATION_ERROR', `Тип документа: ${Object.keys(TYPE_RU).join(', ')}.`);
    const file = String(input.file_name ?? '').trim() || `${type}.csv`;
    if (!/\.(csv|txt|xlsx)$/i.test(file)) fail('VALIDATION_ERROR', 'Шаблон загружается файлом Excel (.xlsx) или CSV (разделитель — точка с запятой).');
    const { head, rows } = parseTable({ file_name: file, content: input.content, content_base64: input.content_base64 });
    const T = TEMPLATES[type];
    const has = (cols: string[]) => cols.every((c) => head.includes(c));
    const portMode = type === 'asbuilt' && !head.includes('resource_id') && has(T.alt!);
    const need = portMode ? T.alt! : type === 'project' || type === 'asbuilt' ? ['resource_id'] : T.columns.filter((c) => !['floor', 'lat', 'lon', 'parent_rka_id', 'name', 'number'].includes(c));
    const miss = need.filter((c) => !head.includes(c));
    if (miss.length) fail('VALIDATION_ERROR', `Не тот шаблон: нет столбцов ${miss.join(', ')}. Нужны: ${T.columns.join(';')}${T.alt ? ` или ${T.alt.join(';')}` : ''}.`, { missing: miss });
    const id = nextId('doc_uploads', 'UPL', 16);
    const src = `${TYPE_RU[type]} ${id}`;
    const res: UpRes = { created: 0, updated: 0, discrepancies: [], errors: [], summary: '' };
    // Накладная: приход идёт транзакцией склада (receiveTerminals); модель, не совпавшая с учётом, — расхождение
    const specMismatch: Array<{ serial: string; account: string; source: string }> = [];
    if (type === 'invoice') {
      const bySpec = new Map<string, string[]>();
      for (const r of rows) {
        const sn = String(r.cells.serial ?? '').toUpperCase();
        if (!sn) { res.errors.push(`строка ${r.n}: нет серийного номера`); continue; }
        const spec = String(r.cells.spec_id ?? '');
        const t = db.prepare('SELECT serial, status, spec_id FROM terminals WHERE serial = ?').get(sn) as { serial: string; status: string; spec_id: string | null } | undefined;
        if (t) {
          if (!spec || t.spec_id === spec) res.updated++;
          else specMismatch.push({ serial: sn, account: t.spec_id ?? '—', source: spec });
          continue;
        }
        bySpec.set(spec, [...(bySpec.get(spec) ?? []), sn]);
      }
      for (const [spec, serials] of bySpec) {
        try { deps.receiveTerminals(ctx, { warehouse_id: 'WH-TEST', spec_id: spec, serials, document_ref: `${id} · ${file}` }); res.created += serials.length; }
        catch (e: any) { res.errors.push(`${spec}: ${e.message}`); }
      }
    }
    return deps.tx(() => {
      const at = nowIso();
      db.prepare(`INSERT INTO doc_uploads(id, title, doc_type, file_name, state, author, created_at) VALUES(?,?,?,?, 'parsing', ?, ?)`)
        .run(id, input.title?.trim() || `${TYPE_RU[type]}: ${file}`, type, file, ctx.actor ?? 'system', at);
      if (type === 'invoice') {
        for (const x of specMismatch) res.discrepancies.push(addDiscrepancy({ kind: 'invoice_spec', resource_id: x.serial, source: src, upload_id: id,
          in_account: `модель ${x.account}`, in_source: `по накладной — ${x.source}`, payload: { spec_id: x.source } }));
        res.summary = `Оприходовано ${res.created} ONT${res.updated ? `, уже в учёте ${res.updated}` : ''}`;
      } else if (type === 'olt_export') {
        const perBox = new Map<string, Set<string>>();
        for (const r of rows) {
          const sn = String(r.cells.ont_serial ?? '').toUpperCase();
          const boxId = String(r.cells.box_id ?? '');
          if (!db.prepare('SELECT 1 FROM boxes WHERE id = ?').get(boxId)) { res.errors.push(`строка ${r.n}: ОРК ${boxId} нет в учёте`); continue; }
          perBox.set(boxId, new Set([...(perBox.get(boxId) ?? []), sn]));
          const portId = deps.normalizePortId(`${r.cells.box_id}-P${r.cells.port}`);
          if (!db.prepare('SELECT 1 FROM box_ports WHERE id = ?').get(portId)) continue;   // порта нет — учтётся в сверке ёмкости ОРК
          const t = db.prepare('SELECT serial, status, port_id FROM terminals WHERE serial = ?').get(sn) as { serial: string; status: string; port_id: string | null } | undefined;
          if (!t) res.discrepancies.push(addDiscrepancy({ kind: 'unknown_ont', resource_id: sn, source: src, upload_id: id, in_account: 'ONT нет в реестре УТО', in_source: `ONT ${sn} виден на ${portId}`, payload: { port_id: portId } }));
          else if (t.port_id === portId) res.updated++;
          else res.discrepancies.push(addDiscrepancy({ kind: 'ont_port', resource_id: sn, source: src, upload_id: id,
            in_account: t.port_id ? `ONT на порту ${t.port_id}` : `ONT не установлен (${t.status})`, in_source: `ONT виден на порту ${portId}`, payload: { port_id: portId, account_port: t.port_id } }));
        }
        // Ёмкость ОРК (пример пакета DSC-017: «в учёте сплиттер 1×8 — по опросу OLT 9 ONT»)
        for (const [boxId, set] of perBox) {
          const box = db.prepare('SELECT b.id, b.name, b.capacity, s.ratio FROM boxes b LEFT JOIN splitters s ON s.id = b.splitter_id WHERE b.id = ?').get(boxId) as { id: string; name: string; capacity: number; ratio: string | null };
          if (set.size > box.capacity) res.discrepancies.push(addDiscrepancy({ kind: 'box_capacity', resource_id: box.id, source: src, upload_id: id,
            in_account: `${box.ratio ? `сплиттер ${box.ratio.replace('x', '×')}, ` : ''}${box.capacity} выходов`, in_source: `по выгрузке OLT на этой ОРК ${set.size} ONT`, payload: { seen: set.size } }));
        }
        res.summary = `Сверено ${res.updated} ONT`;
      } else if (type === 'asbuilt' && portMode) {
        for (const r of rows) {
          const portId = deps.normalizePortId(`${r.cells.box_id}-P${r.cells.port}`);
          const p = db.prepare('SELECT id, number, splitter_output, state FROM box_ports WHERE id = ?').get(portId) as { id: string; number: number; splitter_output: number | null; state: string } | undefined;
          if (!p) { res.errors.push(`строка ${r.n}: порта ${portId} нет в учёте`); continue; }
          const inLine = r.cells.in_line === '1';
          if ((p.splitter_output != null) === inLine) { res.updated++; continue; }
          res.discrepancies.push(addDiscrepancy({ kind: 'port_line', resource_id: portId, source: src, upload_id: id,
            in_account: p.splitter_output != null ? 'Порт заведён в линию' : 'Порт не заведён в линию', in_source: inLine ? 'Порт заведён в линию' : 'Порт не заведён в линию', payload: { in_line: inLine } }));
        }
        res.summary = `Сверено ${res.updated} портов`;
      } else if (type === 'project' || type === 'asbuilt') reconcileResources(type, id, src, rows, res);
      else if (type === 'house_handover') reconcileHandover(id, src, file, rows, res);
      else if (type === 'rka') reconcileRka(id, src, rows, res);
      const state = res.discrepancies.length ? 'done_with_discrepancies' : res.errors.length && !res.created && !res.updated ? 'error' : 'done';
      db.prepare('UPDATE doc_uploads SET state = ?, result = ? WHERE id = ?').run(state, JSON.stringify(res), id);
      ta.publish(ctx, { action: 'document_uploaded', summary: `${id} «${TYPE_RU[type]}» (${file}): ${res.summary}${res.discrepancies.length ? `, расхождений ${res.discrepancies.length}` : ''}${res.errors.length ? `, ошибок ${res.errors.length}` : ''}.`,
        data: { upload: id, ...res } });
      return { ok: true, upload_id: id, state, ...res, message: `${res.summary}${res.discrepancies.length ? ` · расхождений: ${res.discrepancies.length}` : ''}${res.errors.length ? ` · ошибок: ${res.errors.length}` : ''}.` };
    });
  }
  /** Где «Исправить учёт» возможно: учёт меняется под источник без влияния на услуги. */
  const FIX_ACCOUNT = ['port_line', 'project_mismatch', 'asbuilt_vs_project', 'rka_address', 'invoice_spec'];
  /** Разбор расхождения: три решения. «Исправить учёт» меняет запись учёта под источник; «Наряд на сеть» — наряд TMF697 в WFM; «Принять как есть» — учёт верен. */
  function resolveDiscrepancy(ctx: Ctx, id: string, decision: 'fix_account' | 'fix_network' | 'accept') {
    return deps.tx(() => {
      const d = db.prepare('SELECT * FROM discrepancies WHERE id = ?').get(String(id).toUpperCase()) as { id: string; kind: string; resource_id: string; state: string; payload: string; in_source: string } | undefined
        ?? fail('ELEMENT_NOT_FOUND', `Расхождение ${id} не найдено.`);
      if (d.state !== 'open') fail('VALIDATION_ERROR', `${d.id} уже разобрано.`);
      const pl = J<Record<string, any>>(d.payload, {});
      const at = nowIso();
      let wo: string | null = null;
      let msg = '';
      if (decision === 'fix_account') {
        if (d.kind === 'port_line') {
          const p = db.prepare('SELECT * FROM box_ports WHERE id = ?').get(d.resource_id) as { state: string; number: number };
          if (!pl.in_line && p.state !== 'free') fail('VALIDATION_ERROR', `Порт ${d.resource_id} занят или зарезервирован — вывести его из линии в учёте нельзя. Нужен наряд на сеть.`);
          db.prepare('UPDATE box_ports SET splitter_output = ?, updated_at = ? WHERE id = ?').run(pl.in_line ? p.number : null, at, d.resource_id);
          msg = `Учёт исправлен: ${d.resource_id} — ${pl.in_line ? 'заведён в линию' : 'не заведён в линию'}.`;
        } else if (d.kind === 'project_mismatch' || d.kind === 'asbuilt_vs_project') {
          if (pl.spec_id) db.prepare('UPDATE ops_resources SET spec_id = ?, updated_at = ? WHERE id = ?').run(pl.spec_id, at, d.resource_id);
          if (pl.connected_to) ta.setRel(d.resource_id, pl.connected_to, 'connectedTo', `${d.id}: исправлен учёт`);
          if (pl.container) ta.setRel(d.resource_id, pl.container, 'isContainedIn', `${d.id}: исправлен учёт`);
          if (pl.mode === 'asbuilt') ta.accept(d.resource_id, `${d.id}: исправлен учёт по исполнительной`);
          msg = `Учёт исправлен по документу: ${d.resource_id}.`;
        } else if (d.kind === 'rka_address') {
          db.prepare('UPDATE locations SET name = COALESCE(?, name), number = COALESCE(?, number), parent_id = COALESCE(?, parent_id), updated_at = ? WHERE id = ?').run(pl.name || null, pl.number ?? null, pl.parent_id ?? null, at, d.resource_id);
          msg = `Адрес ${d.resource_id} исправлен по РКА.`;
        } else if (d.kind === 'invoice_spec') {
          db.prepare('UPDATE terminals SET spec_id = ?, updated_at = ? WHERE serial = ?').run(pl.spec_id, at, d.resource_id);
          msg = `Модель ${d.resource_id} исправлена по накладной: ${pl.spec_id}.`;
        } else fail('VALIDATION_ERROR', d.kind === 'unknown_ont' ? 'ONT без накладной в учёт не вносится: загрузите накладную или закажите проверку на сети.'
          : d.kind === 'ont_port' ? 'Перенос установленного ONT между портами меняет услугу абонента — исправьте на сети нарядом или примите учёт как есть.'
            : 'Здесь учёт отражает сеть, а не документ: исправьте сеть нарядом или примите как есть.');
      } else if (decision === 'fix_network') {
        const el = ta.element(d.resource_id);
        const portId: string | null = d.kind === 'port_line' || d.kind === 'handover_port' ? d.resource_id : (pl.account_port ?? pl.port_id ?? null);
        const boxId = portId ? (db.prepare('SELECT box_id FROM box_ports WHERE id = ?').get(portId) as { box_id: string } | undefined)?.box_id : el?.kind === 'box' ? el.id : null;
        const addr = (boxId ? db.prepare(`SELECT id FROM addresses WHERE serving_box_id = ? LIMIT 1`).get(boxId) : d.kind === 'coverage' ? db.prepare('SELECT id FROM addresses WHERE id = ?').get(d.resource_id) : undefined) as { id: string } | undefined;
        if (!addr) fail('VALIDATION_ERROR', `Не найден адрес выезда для ${d.resource_id}: наряд на сеть — для расхождений на ОРК и портах.`);
        const w = deps.wfm().createWorkOrder(ctx, { spec_id: 'WS-PLANNED', address_id: addr!.id, description: `Привести сеть к учёту по ${d.id}: ${d.resource_id} — ${d.in_source}`,
          related: [{ id: d.id, '@referredType': 'Discrepancy', role: 'origin' }] });
        wo = w.id; msg = `Наряд на сеть: ${w.id}.`;
      } else msg = 'Принято как есть: учёт верен.';
      db.prepare(`UPDATE discrepancies SET state = 'resolved', decision = ?, decided_by = ?, decided_at = ?, work_order_id = ? WHERE id = ?`).run(decision, ctx.actor ?? null, at, wo, d.id);
      ta.publish(ctx, { action: 'discrepancy_resolved', summary: `${d.id} (${d.resource_id}): ${msg}`, data: { discrepancy: d.id, decision, work_order: wo } });
      return { ok: true, message: msg };
    });
  }
  function uploads() {
    const DEC: Record<string, string> = { fix_account: 'Исправлен учёт', fix_network: 'Наряд на сеть', accept: 'Принято как есть' };
    return {
      templates: Object.entries(TEMPLATES).map(([k, v]) => ({ type: k, name: TYPE_RU[k], ...v })),
      types: Object.entries(TYPE_RU).map(([k, v]) => ({ type: k, name: v, supported: true })),
      uploads: (db.prepare('SELECT * FROM doc_uploads ORDER BY created_at DESC').all() as Array<Record<string, any>>).map((u) => ({ ...u, type_name: TYPE_RU[u.doc_type], result: J(u.result, {}) })),
      discrepancies: (db.prepare(`SELECT * FROM discrepancies ORDER BY (state <> 'open'), created_at DESC`).all() as Array<Record<string, any>>)
        .map((d) => ({ ...d, payload: J(d.payload, {}), decision_label: d.decision ? DEC[d.decision] : null, can_fix_account: FIX_ACCOUNT.includes(d.kind) })),
    };
  }
  /** «Требует внимания» (бриф 03, правило OSS 35; макет DSC-017): открытые расхождения учёта — где, что, что сделать, кто. */
  function attention() {
    const rows = db.prepare(`SELECT * FROM discrepancies WHERE state = 'open' ORDER BY created_at DESC`).all() as Array<{ id: string; resource_id: string; source: string; in_account: string; in_source: string; created_at: string }>;
    return rows.map((d) => {
      let node: string | null = null;
      try { const c = ta.chain(d.resource_id); node = c.node.kind === 'node' ? (c.node as { name: string }).name : null; } catch { /* не ресурс сети */ }
      const el = ta.element(d.resource_id);
      return { id: d.id, where: `${el?.name ?? d.resource_id}${node ? ` · ${node}` : ''}`, resource_id: d.resource_id, what: 'Расхождение учёта',
        why: `В учёте: ${d.in_account}. ${d.source}: ${d.in_source}`, todo: 'Разобрать расхождение: исправить учёт или сеть', owner: 'network', created_at: d.created_at };
    });
  }

  /* ═══════════════ 10. Обзор для руководителя ═══════════════ */
  /**
   * Метрики файла 08 (первая версия, по записям OSS):
   *   1 «Заказы в работе» — заказы подключения в работе + TMF641 serviceOrder inProgress;
   *   2 «Сбой / приостановлен» — подключение с ошибкой активации (failed), наряд held/failed (held), TMF641 failed/held;
   *   3 «Заказы по видам» — action и основание: подключение без выезда / с монтажом, ограничение, снятие, смена тарифа, отключение;
   *   5 «Угроза срыва» — наряды WFM заказов с jeopardy;
   *   13 «Деградация» — активные услуги в открытой проблеме услуги (operatingStatus degraded/failed при аварии, файл 06);
   *   14 «Тесты с нарушениями порогов» — ServiceTest с ruleViolation.
   */
  function fulfilment() {
    const n = (sql: string, ...a: Array<string | number>) => (db.prepare(sql).get(...a) as { n: number }).n;
    const conn = db.prepare(`SELECT o.id, o.no_truck_roll, s.status svc FROM orders o LEFT JOIN services s ON s.order_id = o.id WHERE o.status IN ('new','port_reserved','installed')
      AND NOT (o.status = 'installed' AND s.status = 'active')`).all() as Array<{ id: string; no_truck_roll: number; svc: string | null }>;
    const wos = deps.wfm ? deps.wfm().listWorkOrders() : [];
    const woOf = new Map<string, Array<{ state: string; jeopardy: unknown }>>();
    for (const w of wos) if (w.order_id) woOf.set(w.order_id, [...(woOf.get(w.order_id) ?? []), { state: w.state, jeopardy: w.jeopardy }]);
    const failed = conn.filter((o) => o.svc === 'activation_failed').map((o) => o.id);
    const held = conn.filter((o) => !failed.includes(o.id) && (woOf.get(o.id) ?? []).some((w) => ['held', 'failed'].includes(w.state))).map((o) => o.id);
    const inProg = conn.filter((o) => !failed.includes(o.id) && !held.includes(o.id));
    const so = db.prepare(`SELECT state, items FROM service_orders`).all() as Array<{ state: string; items: string }>;
    const soKind = (items: string) => {
      const ch = J<Array<{ service?: { serviceCharacteristic?: Array<{ name: string; value: unknown }> } }>>(items, []).flatMap((i) => i.service?.serviceCharacteristic ?? []);
      const am = ch.find((c) => c.name === 'accessMode')?.value;
      return am === 'limited' ? 'limit' : am === 'full' ? 'unlimit' : ch.some((c) => c.name === 'speedProfile') ? 'tariff' : 'other';
    };
    const soLive = so.filter((x) => ['acknowledged', 'inProgress'].includes(x.state));
    const byKind = { connect_no_visit: inProg.filter((o) => o.no_truck_roll).length, connect_visit: inProg.filter((o) => !o.no_truck_roll).length,
      limit: soLive.filter((x) => soKind(x.items) === 'limit').length, unlimit: soLive.filter((x) => soKind(x.items) === 'unlimit').length,
      tariff: soLive.filter((x) => soKind(x.items) === 'tariff').length, suspend: 0, disconnect: 0, move: 0 };
    const jeopardy = [...new Set(wos.filter((w) => w.order_id && w.jeopardy && ['acknowledged', 'pending', 'inProgress', 'held'].includes(w.state)).map((w) => w.order_id))];
    const open = (db.prepare(`SELECT affected_service FROM service_problems WHERE status IN ('acknowledged','inProgress','held','pending')`).all() as Array<{ affected_service: string }>);
    const degradedIds = new Set<string>();
    for (const p of open) for (const s of J<Array<{ id: string }>>(p.affected_service, [])) if (s.id && db.prepare(`SELECT 1 FROM services WHERE id = ? AND status = 'active'`).get(s.id)) degradedIds.add(s.id);
    return {
      in_progress: inProg.length + soLive.filter((x) => x.state === 'inProgress').length,
      failed_held: failed.length + held.length + so.filter((x) => ['failed', 'held'].includes(x.state)).length,
      failed: failed.length + so.filter((x) => x.state === 'failed').length, held: held.length + so.filter((x) => x.state === 'held').length,
      by_kind: byKind, jeopardy: jeopardy.length, jeopardy_orders: jeopardy,
      degraded: degradedIds.size, test_violations: n(`SELECT count(*) n FROM service_tests WHERE violation IS NOT NULL OR result = 'failed'`),
    };
  }

  function overview() {
    const n = (sql: string, ...a: Array<string | number>) => (db.prepare(sql).get(...a) as { n: number }).n;
    const month0 = new Date(); month0.setDate(1); month0.setHours(0, 0, 0, 0);
    const active = n(`SELECT count(*) n FROM services WHERE status = 'active' AND order_id IS NOT NULL`);
    const connMonth = n(`SELECT count(*) n FROM orders WHERE status = 'installed' AND installed_at >= ?`, month0.toISOString());
    const connMonthNoVisit = n(`SELECT count(*) n FROM orders WHERE status = 'installed' AND installed_at >= ? AND no_truck_roll = 1`, month0.toISOString());
    const ontIdle = n(`SELECT count(*) n FROM terminals t WHERE t.status = 'installed' AND NOT EXISTS (SELECT 1 FROM services s WHERE s.ont_serial = t.serial AND s.status = 'active' AND s.order_id IS NOT NULL)`);
    const limited = n(`SELECT count(*) n FROM services WHERE commercial_block = 1 AND status = 'active'`);
    const f = faults();
    const openP = f.problems.filter((p) => OPEN.includes(p.status));
    const done = f.problems.filter((p) => ['resolved', 'closed'].includes(p.status) && p.resolution_date);
    const inTime = done.length ? Math.round((done.filter((p) => Date.parse(p.resolution_date!) <= Date.parse(p.deadline)).length / done.length) * 100) : null;
    const addrTotal = n(`SELECT count(*) n FROM addresses`), addrCovered = n(`SELECT count(*) n FROM addresses WHERE feasibility = 'confirmed'`);
    const portsLit = n(`SELECT count(*) n FROM box_ports WHERE splitter_output IS NOT NULL`), portsBusy = n(`SELECT count(*) n FROM box_ports WHERE splitter_output IS NOT NULL AND state = 'occupied'`);
    // Подключения по неделям (последние 5): без выезда / с монтажом
    const weeks: Array<{ week: string; no_visit: number; visit: number }> = [];
    const monday = new Date(); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    for (let i = 4; i >= 0; i--) {
      const s = new Date(monday.getTime() - i * 7 * 86_400_000), e = new Date(s.getTime() + 7 * 86_400_000);
      const isoWeek = (() => { const d = new Date(Date.UTC(s.getFullYear(), s.getMonth(), s.getDate() + 3)); const y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((d.getTime() - y0.getTime()) / 86_400_000 - 3 + ((y0.getUTCDay() + 6) % 7)) / 7); })();
      weeks.push({ week: String(isoWeek), no_visit: n(`SELECT count(*) n FROM orders WHERE status = 'installed' AND no_truck_roll = 1 AND installed_at >= ? AND installed_at < ?`, s.toISOString(), e.toISOString()),
        visit: n(`SELECT count(*) n FROM orders WHERE status = 'installed' AND no_truck_roll = 0 AND installed_at >= ? AND installed_at < ?`, s.toISOString(), e.toISOString()) });
    }
    const avg = (noVisit: number) => (db.prepare(`SELECT avg((julianday(installed_at) - julianday(created_at)) * 1440) m FROM orders WHERE status = 'installed' AND no_truck_roll = ? AND installed_at IS NOT NULL`).get(noVisit) as { m: number | null }).m;
    const ont = {
      busy: n(`SELECT count(*) n FROM terminals t JOIN services s ON s.ont_serial = t.serial AND s.status = 'active' AND s.order_id IS NOT NULL WHERE t.status = 'installed'`),
      idle: ontIdle, stock: n(`SELECT count(*) n FROM terminals WHERE status = 'in_stock' AND kind = 'ONT'`), holders: n(`SELECT count(*) n FROM terminals WHERE status = 'issued'`),
      broken: n(`SELECT count(*) n FROM terminals WHERE status = 'faulty'`),
    };
    const inMonth = f.problems.filter((p) => Date.parse(p.creation_date) >= month0.getTime());
    const cats = { optics: inMonth.filter((p) => p.category === 'optics').length, equipment: inMonth.filter((p) => p.category === 'equipment').length };
    return {
      generated_at: nowIso(),
      kpi: { active, conn_month: connMonth, no_visit_share: connMonth ? Math.round((connMonthNoVisit / connMonth) * 100) : 0, ont_idle: ontIdle, limited,
        open_faults: openP.length, open_mass: openP.filter((p) => p.mass).length, open_mass_services: openP.filter((p) => p.mass).reduce((a, p) => a + p.affected_number, 0), in_time_pct: inTime },
      weeks, avg_min: { no_visit: avg(1), visit: avg(0) },
      coverage: { addresses: addrTotal, covered: addrCovered, ports: portsLit, busy: portsBusy,
        olts: n('SELECT count(*) n FROM olts'), boxes: n('SELECT count(*) n FROM boxes'), poles: n(`SELECT count(*) n FROM structures WHERE kind = 'pole'`) },
      ont, problem_types: cats, fulfilment: fulfilment(),
    };
  }

  /* ═══════════════ Демо-данные: единичные проблемы, белый список, загрузки и расхождения ═══════════════ */
  function seed(actor: string) {
    const now = Date.now(), H = 3_600_000;
    const iso = (t: number) => new Date(t).toISOString();
    ta.seed(actor);   // каталог (типы узлов), связи и типы узлов Маншука
    // Белый список (состав — пример из пакета, не утверждён)
    db.prepare('INSERT INTO whitelist_versions VALUES(?,?,?,?,?)').run(1, JSON.stringify([{ address: 'dalacom.kz', purpose: 'сайт оператора' }]), iso(now - 40 * 24 * H), actor, 'Первая версия');
    db.prepare('INSERT INTO whitelist_versions VALUES(?,?,?,?,?)').run(2, JSON.stringify([{ address: 'dalacom.kz', purpose: 'сайт оператора' }, { address: 'my.dalacom.kz', purpose: 'личный кабинет и приложение' }]), iso(now - 20 * 24 * H), actor, 'Добавлен личный кабинет');
    db.prepare('INSERT INTO whitelist_versions VALUES(?,?,?,?,?)').run(3, JSON.stringify([{ address: 'dalacom.kz', purpose: 'сайт оператора' }, { address: 'my.dalacom.kz', purpose: 'личный кабинет и приложение' },
      { address: 'pay.dalacom.kz', purpose: 'оплата услуг' }]), iso(now - 6 * 24 * H), actor, 'Добавлена оплата');
    // Ограничения за неуплату (решение биллинга, TMF638 operatingStatus = limited) и снятые за неделю
    const blockSvc = (order: string, daysAgo: number) => db.prepare(`UPDATE services SET commercial_block = 1, commercial_block_at = ? WHERE order_id = ? AND status = 'active'`).run(iso(now - daysAgo * 24 * H), order);
    blockSvc('ORD-0902', 9); blockSvc('ORD-2103', 3);
    for (const [order, daysAgo] of [['ORD-0901', 2], ['ORD-2101', 5]] as const) {
      db.prepare(`INSERT INTO events(at, action, order_id, channel, source, actor, summary) VALUES(?, 'commercial_unblock', ?, 'seed', 'billing', 'integration:billing', ?)`)
        .run(iso(now - daysAgo * 24 * H), order, `Ограничение снято после оплаты: ${order} — полная скорость (демо-история).`);
    }
    // Единичная проблема: низкий сигнал ONT DAL-ONT-013 (Rx −27,6 дБм при норме выше −27), обращение из CRM
    const t1 = now - 3 * H;
    db.prepare(`INSERT INTO service_problems(id, name, description, category, priority, reason, status, status_change_date, creation_date, last_update, mass, affected_service, affected_resource,
      affected_location, root_cause_resource, root_cause_text, originator_party, trouble_tickets) VALUES(?,?,?, 'optics', 5, ?, 'acknowledged', ?,?,?, 0, ?,?,?,?,?, 'CRM (обращение абонента)', 1)`)
      .run('SP-0001', 'Низкий сигнал ONT', 'Абонент жалуется на обрывы. Оптический уровень ниже нормы.', 'Затухание в абонентской линии', iso(t1), iso(t1), iso(t1),
        JSON.stringify([{ id: 'SVC-ORD-0703', order_id: 'ORD-0703', ont: 'DAL-ONT-013' }]), JSON.stringify(['DAL-ONT-013']),
        (db.prepare('SELECT a.name FROM orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?').get('ORD-0703') as { name: string } | undefined)?.name ?? null,
        'DAL-ONT-013', 'ONT DAL-ONT-013: Rx −27,6 дБм (норма выше −27)');
    raiseAlarm({ alarm_type: 'qualityOfServiceAlarm', perceived_severity: 'minor', probable_cause: 'thresholdCrossed', specific_problem: 'Low Rx', alarmed_object: 'DAL-ONT-013',
      alarmed_object_type: 'PhysicalResource:ONT', source_system_id: 'ACS', raised_time: iso(t1 - 2 * 60_000), service_affecting: 1, is_root_cause: 1, problem_id: 'SP-0001',
      crossed_threshold: JSON.stringify({ thresholdId: 'RX-MIN', observedValue: '-27.6 dBm', thresholdValue: '-27 dBm', direction: 'down' }) });
    // Решённая единичная: ONT не в сети — заменён блок питания
    const t2 = now - 4 * 24 * H;
    db.prepare(`INSERT INTO service_problems(id, name, description, category, priority, reason, status, status_change_date, creation_date, last_update, resolution_date, accepted_at, mass,
      affected_service, affected_resource, affected_location, root_cause_resource, root_cause_text, originator_party, responsible_party, trouble_tickets)
      VALUES(?,?,?, 'equipment', 5, ?, 'resolved', ?,?,?,?,?, 0, ?,?,?,?,?, 'CRM (обращение абонента)', ?, 1)`)
      .run('SP-0002', 'ONT не в сети', 'ONT пропал со связи.', 'Неисправен блок питания ONT', iso(t2 + 20 * H), iso(t2), iso(t2 + 20 * H), iso(t2 + 20 * H), iso(t2 + 10 * 60_000),
        JSON.stringify([{ id: 'SVC-ORD-0701', order_id: 'ORD-0701', ont: null }]), JSON.stringify([]),
        (db.prepare('SELECT a.name FROM orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?').get('ORD-0701') as { name: string } | undefined)?.name ?? null,
        null, 'Неисправен блок питания ONT — заменён', 'Т. Сапаров');
    const a2 = raiseAlarm({ alarm_type: 'equipmentAlarm', perceived_severity: 'major', probable_cause: 'powerProblem', specific_problem: 'Dying gasp', alarmed_object: 'ORD-0701',
      alarmed_object_type: 'PhysicalResource:ONT', source_system_id: oltId(), raised_time: iso(t2 - 5 * 60_000), service_affecting: 1, is_root_cause: 1, problem_id: 'SP-0002', crossed_threshold: null });
    db.prepare(`UPDATE alarms SET state = 'cleared', perceived_severity = 'cleared', cleared_time = ?, ack_state = 'acknowledged', ack_user_id = ? WHERE id = ?`).run(iso(t2 + 19 * H), actor, a2);

    // Загрузки (история) и расхождения из них — по реальным объектам учёта
    const up = (id: string, title: string, type: string, file: string, state: string, res: object, author: string, at: number) =>
      db.prepare('INSERT INTO doc_uploads VALUES(?,?,?,?,?,?,?,?)').run(id, title, type, file, state, JSON.stringify(res), author, iso(at));
    up('UPL-0017', 'Импорт адресов из РКА', 'rka', 'rka_demo.csv', 'done', { created: 0, updated: 0, errors: [], discrepancies: [], summary: 'Адреса до квартиры с координатами (импорт при запуске)' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 30 * 24 * H);
    up('UPL-0018', 'Накладная на ONT № НК-118', 'invoice', 'nk118.csv', 'done', { created: 20, updated: 0, errors: [], discrepancies: [], summary: 'Оприходовано 20 ONT' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 12 * 24 * H);
    // Исполнительная схема с. Маншук загружена при запуске (db/seed-manshuk.json): учёт построен по ней, расхождений нет.
    const lit = (db.prepare('SELECT count(*) n FROM box_ports WHERE splitter_output IS NOT NULL').get() as { n: number }).n;
    up('UPL-0019', 'Исполнительная схема: с. Маншук («ВПТС итог.»)', 'asbuilt', 'manshuk_asbuilt.csv', 'done',
      { created: 0, updated: lit, errors: [], discrepancies: [], summary: `Сверено ${lit} портов в линии` }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 2 * 24 * H);
    // Выгрузка OLT: установленный ONT виден на соседнем порту
    const inst = db.prepare(`SELECT t.serial, t.port_id, bp.box_id, bp.number FROM terminals t JOIN box_ports bp ON bp.id = t.port_id WHERE t.status = 'installed' ORDER BY t.serial LIMIT 1`).get() as { serial: string; port_id: string; box_id: string; number: number } | undefined;
    const other = inst ? db.prepare(`SELECT id FROM box_ports WHERE box_id = ? AND id <> ? AND state = 'free' ORDER BY number LIMIT 1`).get(inst.box_id, inst.port_id) as { id: string } | undefined : undefined;
    up('UPL-0020', `Выгрузка с ${oltName()} (симуляция)`, 'olt_export', 'olt_ont_list.csv', inst && other ? 'done_with_discrepancies' : 'done',
      { created: 0, updated: 11, errors: [], discrepancies: inst && other ? ['DSC-0002'] : [], summary: 'Сверено 11 ONT' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 26 * H);
    if (inst && other) addDiscrepancy({ kind: 'ont_port', resource_id: inst.serial, source: 'Выгрузка OLT UPL-0020', upload_id: 'UPL-0020', in_account: `ONT на порту ${inst.port_id}`,
      in_source: `ONT виден на порту ${other.id}`, payload: { port_id: other.id, account_port: inst.port_id }, at: iso(now - 26 * H) });
  }

  return { ta, troubleTicketEvent, attention, notifyCustomers, incidentStarted, incidentCleared, workOrderCompleted, problemAct, faults,
    deskAct, createProblem, correlate, simulate, problemHistory, problemTargets, problemSettings, saveProblemSettings, raiseOntSignal, problemView: (id: string) => problemView(problem(id) ?? fail('ELEMENT_NOT_FOUND', `Проблема ${id} не найдена.`)),
    tmfProblem, tmfAlarm, limits, whitelist, setWhitelist, tmfPolicy, upload, resolveDiscrepancy, uploads, overview, seed, TEMPLATES, listProblemIds: () => (db.prepare('SELECT id FROM service_problems').all() as Array<{ id: string }>).map((r) => r.id),
    listAlarmIds: () => (db.prepare('SELECT id FROM alarms').all() as Array<{ id: string }>).map((r) => r.id) };
}
export type Assurance = ReturnType<typeof createAssurance>;
/** Демо-данные при сбросе: использует только базу. */
export function seedAssurance(db: Db, actor: string) { createAssurance(db, {} as AssuranceDeps).seed(actor); }
