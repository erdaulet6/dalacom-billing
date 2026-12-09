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

export const SLA = { acceptMin: 15, massMin: 60, singleMin: 72 * 60 } as const;
export const PST_RU: Record<string, string> = { acknowledged: 'Принята', inProgress: 'В работе', resolved: 'Решена, ждёт подтверждения', closed: 'Закрыта',
  rejected: 'Отклонена', held: 'Отложена', pending: 'Ожидает информации', cancelled: 'Отменена' };
const OPEN = ['acknowledged', 'inProgress', 'held', 'pending'];

type Problem = { id: string; name: string; description: string; category: 'optics' | 'equipment'; priority: number; reason: string; status: string; status_change_date: string;
  status_change_reason: string | null; creation_date: string; last_update: string; resolution_date: string | null; mass: number; affected_service: string; affected_resource: string;
  affected_location: string | null; root_cause_resource: string | null; root_cause_text: string | null; originator_party: string; responsible_party: string | null;
  trouble_tickets: number; incident_id: string | null; work_order_id: string | null; accepted_at: string | null; note: string };
type Alarm = { id: string; external_alarm_id: string | null; state: string; alarm_type: string; perceived_severity: string; probable_cause: string; specific_problem: string | null;
  alarmed_object: string; alarmed_object_type: string; source_system_id: string; raised_time: string; reporting_time: string; changed_time: string | null; cleared_time: string | null;
  ack_state: string; ack_user_id: string | null; service_affecting: number; is_root_cause: number; problem_id: string | null; crossed_threshold: string | null };

export interface AssuranceDeps {
  logEvent: (ctx: Ctx, e: { action: string; order_id?: string | null; ont_serial?: string | null; port_id?: string | null; summary: string; data?: Record<string, unknown>; entity?: Record<string, unknown> }) => void;
  tx: <T>(fn: () => T) => T;
  wfm: () => Wfm;
  affectedByElement: (id: string) => Array<{ order_id: string | null; port_id: string; ont_serial: string | null; unit_id: string | null; box: string }>;
  receiveTerminals: (ctx: Ctx, input: { warehouse_id: string; spec_id: string; serials?: string[]; document_ref: string }) => { message?: string; serials?: string[] } & Record<string, unknown>;
  normalizePortId: (raw: string) => string;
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
  const addrOfOrder = (oid: string | null) => (oid ? (db.prepare('SELECT a.id, a.name FROM orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?').get(oid) as { id: string; name: string } | undefined) : undefined);

  /* ═══════════════ 7. Аварии ═══════════════ */
  function setStatus(ctx: Ctx, p: Problem, status: string, reason?: string | null) {
    const at = nowIso();
    db.prepare(`UPDATE service_problems SET status = ?, status_change_date = ?, status_change_reason = ?, last_update = ?,
      resolution_date = CASE WHEN ? IN ('resolved','closed') AND resolution_date IS NULL THEN ? ELSE resolution_date END,
      accepted_at = CASE WHEN ? = 'inProgress' AND accepted_at IS NULL THEN ? ELSE accepted_at END WHERE id = ?`)
      .run(status, at, reason ?? null, at, status, at, status, at, p.id);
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
      VALUES(?,?,?, 'optics', 1, ?, 'acknowledged', ?,?,?, ?, ?,?,?,?,?, 'Мониторинг сети', 0, ?)`)
      .run(id, `Нет связи у абонентов: ${name}`, `Потеря сигнала на ${name}. Затронуто услуг: ${affected.length}.`, 'Потеря оптического сигнала (LOS)', at, at, at, mass,
        JSON.stringify(affected.map((x) => ({ id: x.order_id ? `SVC-${x.order_id}` : x.unit_id, order_id: x.order_id, ont: x.ont_serial }))),
        JSON.stringify([elementId, ...affected.map((x) => x.port_id)]), addr?.name ?? null, elementId, `${name} (${elementId}): потеря сигнала на ветке, ONT пропали одновременно`, incidentId);
    raiseAlarm({ alarm_type: 'communicationsAlarm', perceived_severity: 'critical', probable_cause: 'lossOfSignal', specific_problem: 'LOS', alarmed_object: elementId,
      alarmed_object_type: objType(elementId), source_system_id: 'OLT-01', raised_time: at, service_affecting: 1, is_root_cause: 1, problem_id: id, crossed_threshold: null, external_alarm_id: incidentId });
    if (affected.length) {
      raiseAlarm({ alarm_type: 'equipmentAlarm', perceived_severity: 'major', probable_cause: 'powerProblem', specific_problem: `Dying gasp ×${affected.length}`, alarmed_object: name,
        alarmed_object_type: 'Equipment:ONT', source_system_id: 'OLT-01', raised_time: at, service_affecting: 1, is_root_cause: 0, problem_id: id, crossed_threshold: null });
    }
    deps.logEvent(ctx, { action: 'problem_created', summary: `${id}: массовая авария на ${name} — затронуто услуг ${affected.length}. Принять до ${hm(addMin(at, SLA.acceptMin))}, решить до ${hm(addMin(at, SLA.massMin))}.`,
      data: { problem: id, element: elementId, affected: affected.length }, entity: { serviceProblem: { id, status: 'acknowledged', priority: 1, affectedNumberOfServices: affected.length } } });
    return id;
  }
  /** Сеть сняла аварию → алармы cleared. Проблема остаётся у оператора: «Отметить решённой» после проверки. */
  function incidentCleared(ctx: Ctx, incidentId: string) {
    const p = db.prepare('SELECT * FROM service_problems WHERE incident_id = ?').get(incidentId) as Problem | undefined;
    if (p) clearAlarms(ctx, p.id, 'сеть восстановлена');
  }
  /** Наряд по проблеме выполнен → тест пройден: алармы сняты (для единичной — замена/ремонт ONT). */
  function workOrderCompleted(ctx: Ctx, woId: string) {
    const p = db.prepare('SELECT * FROM service_problems WHERE work_order_id = ?').get(woId) as Problem | undefined;
    if (p && OPEN.includes(p.status) && !p.incident_id) clearAlarms(ctx, p.id, `наряд ${woId} выполнен`);
  }

  function problemAct(ctx: Ctx, id: string, a: { action: 'accept' | 'call_out' | 'hold' | 'resolve' | 'close' | 'reject' | 'ack_alarm'; reason?: string; alarm_id?: string }) {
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
          db.prepare(`UPDATE service_problems SET work_order_id = ?, responsible_party = ?, last_update = ? WHERE id = ?`).run(wo.id, asg?.installer_name ?? null, nowIso(), p.id);
          if (p.status !== 'inProgress') setStatus(ctx, p, 'inProgress', 'Заказан выезд');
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
          return { ok: true, message: `${p.id} решена — ждёт подтверждения.` };
        }
        case 'close':
          if (p.status !== 'resolved') fail('VALIDATION_ERROR', '«Закрыть» можно только решённую проблему — после подтверждения абонента или теста.');
          setStatus(ctx, p, 'closed', reason || 'Подтверждено оператором по результату теста');
          return { ok: true, message: `${p.id} закрыта.` };
        case 'reject':
          if (!reason) fail('VALIDATION_ERROR', 'Укажите причину отклонения (например, «ложный аларм»).');
          if (!OPEN.includes(p.status)) fail('VALIDATION_ERROR', `${p.id} уже «${PST_RU[p.status]}».`);
          setStatus(ctx, p, /ложн/i.test(reason) ? 'cancelled' : 'rejected', reason);
          return { ok: true, message: `${p.id}: ${/ложн/i.test(reason) ? 'отменена (ложный аларм)' : 'отклонена'}.` };
        case 'ack_alarm': {
          const al = db.prepare('SELECT * FROM alarms WHERE id = ? AND problem_id = ?').get(String(a.alarm_id ?? ''), p.id) as Alarm | undefined ?? fail('ELEMENT_NOT_FOUND', 'Аларм не найден.');
          db.prepare(`UPDATE alarms SET ack_state = 'acknowledged', ack_user_id = ?, changed_time = ? WHERE id = ?`).run(ctx.actor ?? null, nowIso(), al.id);
          return { ok: true, message: `Аларм ${al.id} квитирован.` };
        }
      }
      return fail('VALIDATION_ERROR', `Неизвестное действие: ${a.action}.`);
    });
  }

  const hm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  function problemView(p: Problem, now = Date.now()) {
    const resolveMin = p.mass ? SLA.massMin : SLA.singleMin;
    const deadline = addMin(p.creation_date, resolveMin);
    const acceptBy = addMin(p.creation_date, SLA.acceptMin);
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
        raised: a.raised_time, cleared: a.cleared_time, ack: a.ack_state === 'acknowledged', root: !!a.is_root_cause })),
      can_resolve: open && alarms.every((a) => a.state === 'cleared'),
    };
  }
  function faults() {
    const ps = (db.prepare('SELECT * FROM service_problems ORDER BY (status IN (\'closed\',\'cancelled\',\'rejected\')), priority, creation_date DESC').all() as unknown as Problem[]).map((p) => problemView(p));
    const alarms = (db.prepare('SELECT * FROM alarms ORDER BY (state = \'cleared\'), raised_time DESC').all() as unknown as Alarm[]);
    const open = ps.filter((p) => OPEN.includes(p.status));
    return {
      sla: SLA,
      stats: { mass: open.filter((p) => p.mass).length, single: open.filter((p) => !p.mass).length, resolved: ps.filter((p) => p.status === 'resolved').length, overdue: open.filter((p) => p.overdue).length },
      problems: ps,
      alarms: alarms.map((a) => ({ id: a.id, state: a.state, severity: a.perceived_severity, type: a.alarm_type, cause: a.probable_cause, problem: a.specific_problem,
        object: a.alarmed_object, raised: a.raised_time, cleared: a.cleared_time, ack: a.ack_state === 'acknowledged', problem_id: a.problem_id })),
    };
  }
  function tmfProblem(id: string) {
    const v = problemView(problem(id) ?? fail('ELEMENT_NOT_FOUND', `ServiceProblem ${id} не найдена.`));
    const B = '/tmf-api/serviceProblemManagement/v5';
    return {
      id: v.id, href: `${B}/serviceProblem/${v.id}`, '@type': 'ServiceProblem', name: v.name, description: v.description, category: v.category === 'optics' ? 'Оптика' : 'Оборудование',
      priority: v.priority, reason: v.reason, status: v.status, statusChangeReason: v.status_change_reason ?? undefined, creationDate: v.creation_date, resolutionDate: v.resolution_date ?? undefined,
      affectedNumberOfServices: v.affected_number, affectedService: v.affected.map((s) => ({ id: s.id, '@referredType': 'Service' })),
      affectedLocation: v.affected_location ? [{ name: v.affected_location, '@referredType': 'GeographicAddress' }] : [],
      rootCauseResource: v.root_cause_resource ? [{ id: v.root_cause_resource, '@referredType': 'Resource' }] : [],
      originatorParty: { name: v.originator, '@referredType': 'PartyRole' }, responsibleParty: v.responsible ? { name: v.responsible, '@referredType': 'PartyRole' } : undefined,
      underlyingAlarm: v.alarms.map((a) => ({ id: a.id, href: `/tmf-api/alarmManagement/v5/alarm/${a.id}`, '@referredType': 'Alarm' })),
      problemEscalation: String(v.escalation),
      relatedEntity: v.work_order ? [{ id: v.work_order.id, '@referredType': 'WorkOrder', role: 'callOut' }] : [],
      characteristic: [
        { name: 'scale', valueType: 'string', value: v.mass ? 'mass' : 'single' },
        { name: 'acceptDeadline', valueType: 'string', value: v.accept_by },
        { name: 'resolutionDeadline', valueType: 'string', value: v.deadline },
        { name: 'isolationResult', valueType: 'string', value: v.root_cause ?? '' },
        { name: 'troubleTicketCount', valueType: 'integer', value: v.tickets },
      ],
    };
  }
  function tmfAlarm(id: string) {
    const a = db.prepare('SELECT * FROM alarms WHERE id = ?').get(id) as Alarm | undefined ?? fail('ELEMENT_NOT_FOUND', `Alarm ${id} не найден.`);
    return { id: a.id, href: `/tmf-api/alarmManagement/v5/alarm/${a.id}`, '@type': 'Alarm', externalAlarmId: a.external_alarm_id ?? undefined, state: a.state, alarmType: a.alarm_type,
      perceivedSeverity: a.perceived_severity, probableCause: a.probable_cause, specificProblem: a.specific_problem ?? undefined,
      alarmedObject: { id: a.alarmed_object, '@referredType': a.alarmed_object_type }, alarmedObjectType: a.alarmed_object_type, sourceSystemId: a.source_system_id,
      reportingSystemId: 'dalacom-tech-accounting', alarmRaisedTime: a.raised_time, alarmReportingTime: a.reporting_time, alarmChangedTime: a.changed_time ?? undefined,
      alarmClearedTime: a.cleared_time ?? undefined, ackState: a.ack_state, ackUserId: a.ack_user_id ?? undefined, serviceAffecting: !!a.service_affecting, isRootCause: !!a.is_root_cause,
      crossedThresholdInformation: a.crossed_threshold ? J(a.crossed_threshold, {}) : undefined, plannedOutageIndicator: 'InService' };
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
  const TYPE_RU: Record<string, string> = { project: 'Проект', asbuilt: 'Исполнительная', invoice: 'Накладная', olt_export: 'Выгрузка OLT', house_handover: 'Сдача дома', rka: 'РКА' };
  /** Шаблоны CSV первой версии (разделитель «;», первая строка — заголовки). */
  const TEMPLATES: Record<string, { columns: string[]; example: string[]; about: string }> = {
    invoice: { columns: ['serial', 'spec_id'], example: ['DAL-ONT-301;ONT-HG8145', 'DAL-ONT-302;ONT-HG8145'], about: 'Накладная на ONT: серийные номера приходуются на склад' },
    olt_export: { columns: ['ont_serial', 'box_id', 'port'], example: ['DAL-ONT-001;ORK-01;1'], about: 'Выгрузка с OLT: на каком порту ОРК виден каждый ONT' },
    asbuilt: { columns: ['box_id', 'port', 'in_line'], example: ['ORK-01;17;1', 'ORK-01;18;0'], about: 'Исполнительная схема: какие порты ОРК заведены в линию (1/0)' },
  };
  function parseCsv(text: string) {
    const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) fail('VALIDATION_ERROR', 'Файл пустой.');
    const sep = lines[0].includes(';') ? ';' : ',';
    const head = lines[0].split(sep).map((h) => h.trim().toLowerCase());
    return { head, rows: lines.slice(1).map((l, i) => ({ n: i + 2, cells: Object.fromEntries(l.split(sep).map((c, j) => [head[j], c.trim()])) as Record<string, string> })) };
  }
  function addDiscrepancy(d: { kind: string; resource_id: string; source: string; upload_id: string | null; in_account: string; in_source: string; payload: object; at?: string }) {
    const open = db.prepare(`SELECT id FROM discrepancies WHERE kind = ? AND resource_id = ? AND state = 'open'`).get(d.kind, d.resource_id) as { id: string } | undefined;
    if (open) return open.id;
    const id = nextId('discrepancies', 'DSC');
    db.prepare(`INSERT INTO discrepancies(id, kind, resource_id, source, upload_id, in_account, in_source, payload, state, created_at) VALUES(?,?,?,?,?,?,?,?, 'open', ?)`)
      .run(id, d.kind, d.resource_id, d.source, d.upload_id, d.in_account, d.in_source, JSON.stringify(d.payload), d.at ?? nowIso());
    return id;
  }
  function upload(ctx: Ctx, input: { doc_type: string; file_name: string; content: string; title?: string }) {
    const type = String(input.doc_type ?? '');
    if (!TYPE_RU[type]) fail('VALIDATION_ERROR', `Тип документа: ${Object.keys(TYPE_RU).join(', ')}.`);
    if (!TEMPLATES[type]) fail('VALIDATION_ERROR', `Шаблон «${TYPE_RU[type]}» в первой версии ещё не разбирается. Поддерживаются: ${Object.keys(TEMPLATES).map((k) => TYPE_RU[k]).join(', ')}.`);
    const file = String(input.file_name ?? '').trim() || `${type}.csv`;
    if (!/\.(csv|txt)$/i.test(file)) fail('VALIDATION_ERROR', 'Первая версия читает таблицу в CSV (сохраните Excel как «CSV, разделитель — точка с запятой»).');
    const { head, rows } = parseCsv(input.content);
    const need = TEMPLATES[type].columns;
    const miss = need.filter((c) => !head.includes(c));
    if (miss.length) fail('VALIDATION_ERROR', `Не тот шаблон: нет столбцов ${miss.join(', ')}. Нужны: ${need.join(';')}.`, { missing: miss });
    const at = nowIso();
    const id = nextId('doc_uploads', 'UPL', 16);
    db.prepare(`INSERT INTO doc_uploads(id, title, doc_type, file_name, state, author, created_at) VALUES(?,?,?,?, 'parsing', ?, ?)`)
      .run(id, input.title?.trim() || `${TYPE_RU[type]}: ${file}`, type, file, ctx.actor ?? 'system', at);
    const res = { created: 0, updated: 0, discrepancies: [] as string[], errors: [] as string[], summary: '' };
    const src = `${TYPE_RU[type]} ${id}`;
    if (type === 'invoice') {
      const bySpec = new Map<string, string[]>();
      for (const r of rows) {
        const sn = String(r.cells.serial ?? '').toUpperCase();
        if (!sn) { res.errors.push(`строка ${r.n}: нет серийного номера`); continue; }
        const t = db.prepare('SELECT serial, status FROM terminals WHERE serial = ?').get(sn) as { serial: string; status: string } | undefined;
        if (t) { res.errors.push(`строка ${r.n}: ${sn} уже в учёте`); continue; }
        const spec = String(r.cells.spec_id ?? '');
        bySpec.set(spec, [...(bySpec.get(spec) ?? []), sn]);
      }
      for (const [spec, serials] of bySpec) {
        try { deps.receiveTerminals(ctx, { warehouse_id: 'WH-TEST', spec_id: spec, serials, document_ref: `${id} · ${file}` }); res.created += serials.length; }
        catch (e: any) { res.errors.push(`${spec}: ${e.message}`); }
      }
      res.summary = `Оприходовано ${res.created} ONT`;
    } else if (type === 'olt_export') {
      for (const r of rows) {
        const sn = String(r.cells.ont_serial ?? '').toUpperCase();
        const portId = deps.normalizePortId(`${r.cells.box_id}-P${r.cells.port}`);
        const t = db.prepare('SELECT serial, status, port_id FROM terminals WHERE serial = ?').get(sn) as { serial: string; status: string; port_id: string | null } | undefined;
        const p = db.prepare('SELECT id FROM box_ports WHERE id = ?').get(portId) as { id: string } | undefined;
        if (!p) { res.errors.push(`строка ${r.n}: порта ${portId} нет в учёте`); continue; }
        if (!t) {
          res.discrepancies.push(addDiscrepancy({ kind: 'unknown_ont', resource_id: sn, source: src, upload_id: id, in_account: 'ONT нет в реестре УТО', in_source: `ONT ${sn} виден на ${portId}`, payload: { port_id: portId } }));
        } else if (t.port_id === portId) res.updated++;
        else {
          res.discrepancies.push(addDiscrepancy({ kind: 'ont_port', resource_id: sn, source: src, upload_id: id,
            in_account: t.port_id ? `ONT на порту ${t.port_id}` : `ONT не установлен (${t.status})`, in_source: `ONT виден на порту ${portId}`, payload: { port_id: portId, account_port: t.port_id } }));
        }
      }
      res.summary = `Сверено ${res.updated} ONT`;
    } else if (type === 'asbuilt') {
      for (const r of rows) {
        const portId = deps.normalizePortId(`${r.cells.box_id}-P${r.cells.port}`);
        const p = db.prepare('SELECT id, number, splitter_output, state FROM box_ports WHERE id = ?').get(portId) as { id: string; number: number; splitter_output: number | null; state: string } | undefined;
        if (!p) { res.errors.push(`строка ${r.n}: порта ${portId} нет в учёте`); continue; }
        const inLine = r.cells.in_line === '1';
        if ((p.splitter_output != null) === inLine) { res.updated++; continue; }
        res.discrepancies.push(addDiscrepancy({ kind: 'port_line', resource_id: portId, source: src, upload_id: id,
          in_account: p.splitter_output != null ? 'Порт заведён в линию' : 'Порт не заведён в линию', in_source: inLine ? 'Порт заведён в линию' : 'Порт не заведён в линию',
          payload: { in_line: inLine } }));
      }
      res.summary = `Сверено ${res.updated} портов`;
    }
    const state = res.discrepancies.length ? 'done_with_discrepancies' : res.errors.length && !res.created && !res.updated ? 'error' : 'done';
    db.prepare('UPDATE doc_uploads SET state = ?, result = ? WHERE id = ?').run(state, JSON.stringify(res), id);
    deps.logEvent(ctx, { action: 'document_uploaded', summary: `${id} «${TYPE_RU[type]}» (${file}): ${res.summary}${res.discrepancies.length ? `, расхождений ${res.discrepancies.length}` : ''}${res.errors.length ? `, ошибок ${res.errors.length}` : ''}.`,
      data: { upload: id, ...res } });
    return { ok: true, upload_id: id, state, ...res, message: `${res.summary}${res.discrepancies.length ? ` · расхождений: ${res.discrepancies.length}` : ''}${res.errors.length ? ` · ошибок: ${res.errors.length}` : ''}.` };
  }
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
        } else fail('VALIDATION_ERROR', d.kind === 'unknown_ont' ? 'ONT без накладной в учёт не вносится: загрузите накладную или закажите проверку на сети.'
          : 'Перенос установленного ONT между портами меняет услугу абонента — исправьте на сети нарядом или примите учёт как есть.');
      } else if (decision === 'fix_network') {
        const portId = d.kind === 'port_line' ? d.resource_id : (pl.account_port ?? pl.port_id);
        const addr = db.prepare(`SELECT a.id FROM box_ports bp JOIN addresses a ON a.serving_box_id = bp.box_id WHERE bp.id = ? LIMIT 1`).get(portId) as { id: string } | undefined;
        if (!addr) fail('VALIDATION_ERROR', `Не найден адрес обслуживания для ${portId}.`);
        const w = deps.wfm().createWorkOrder(ctx, { spec_id: 'WS-PLANNED', address_id: addr!.id, description: `Привести сеть к учёту по ${d.id}: ${d.resource_id} — ${d.in_source}`,
          related: [{ id: d.id, '@referredType': 'Discrepancy', role: 'origin' }] });
        wo = w.id; msg = `Наряд на сеть: ${w.id}.`;
      } else msg = 'Принято как есть: учёт верен.';
      db.prepare(`UPDATE discrepancies SET state = 'resolved', decision = ?, decided_by = ?, decided_at = ?, work_order_id = ? WHERE id = ?`).run(decision, ctx.actor ?? null, at, wo, d.id);
      deps.logEvent(ctx, { action: 'discrepancy_resolved', summary: `${d.id} (${d.resource_id}): ${msg}`, data: { discrepancy: d.id, decision, work_order: wo } });
      return { ok: true, message: msg };
    });
  }
  function uploads() {
    const DEC: Record<string, string> = { fix_account: 'Исправлен учёт', fix_network: 'Наряд на сеть', accept: 'Принято как есть' };
    return {
      templates: Object.entries(TEMPLATES).map(([k, v]) => ({ type: k, name: TYPE_RU[k], ...v })),
      types: Object.entries(TYPE_RU).map(([k, v]) => ({ type: k, name: v, supported: !!TEMPLATES[k] })),
      uploads: (db.prepare('SELECT * FROM doc_uploads ORDER BY created_at DESC').all() as Array<Record<string, any>>).map((u) => ({ ...u, type_name: TYPE_RU[u.doc_type], result: J(u.result, {}) })),
      discrepancies: (db.prepare(`SELECT * FROM discrepancies ORDER BY (state <> 'open'), created_at DESC`).all() as Array<Record<string, any>>)
        .map((d) => ({ ...d, payload: J(d.payload, {}), decision_label: d.decision ? DEC[d.decision] : null,
          can_fix_account: d.kind === 'port_line' })),
    };
  }

  /* ═══════════════ 10. Обзор для руководителя ═══════════════ */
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
      ont, problem_types: cats,
    };
  }

  /* ═══════════════ Демо-данные: единичные проблемы, белый список, загрузки и расхождения ═══════════════ */
  function seed(actor: string) {
    const now = Date.now(), H = 3_600_000;
    const iso = (t: number) => new Date(t).toISOString();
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
      alarmed_object_type: 'PhysicalResource:ONT', source_system_id: 'OLT-01', raised_time: iso(t2 - 5 * 60_000), service_affecting: 1, is_root_cause: 1, problem_id: 'SP-0002', crossed_threshold: null });
    db.prepare(`UPDATE alarms SET state = 'cleared', perceived_severity = 'cleared', cleared_time = ?, ack_state = 'acknowledged', ack_user_id = ? WHERE id = ?`).run(iso(t2 + 19 * H), actor, a2);

    // Загрузки (история) и расхождения из них — по реальным объектам учёта
    const up = (id: string, title: string, type: string, file: string, state: string, res: object, author: string, at: number) =>
      db.prepare('INSERT INTO doc_uploads VALUES(?,?,?,?,?,?,?,?)').run(id, title, type, file, state, JSON.stringify(res), author, iso(at));
    up('UPL-0017', 'Импорт адресов из РКА', 'rka', 'rka_demo.csv', 'done', { created: 0, updated: 0, errors: [], discrepancies: [], summary: 'Адреса до квартиры с координатами (импорт при запуске)' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 30 * 24 * H);
    up('UPL-0018', 'Накладная на ONT № НК-118', 'invoice', 'nk118.csv', 'done', { created: 20, updated: 0, errors: [], discrepancies: [], summary: 'Оприходовано 20 ONT' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 12 * 24 * H);
    // Исполнительная: на ORK-01 последний порт, по схеме, заведён в линию, а в учёте — нет (если такой порт есть)
    const unlit = db.prepare(`SELECT id FROM box_ports WHERE splitter_output IS NULL AND state = 'free' ORDER BY id LIMIT 1`).get() as { id: string } | undefined;
    const dsc1 = unlit ? { kind: 'port_line', resource_id: unlit.id, in_account: 'Порт не заведён в линию', in_source: 'Порт заведён в линию', payload: { in_line: true } } : null;
    up('UPL-0019', 'Исполнительная схема: ЖК «Алтын Дала»', 'asbuilt', 'altyn_dala_asbuilt.csv', dsc1 ? 'done_with_discrepancies' : 'done',
      { created: 0, updated: 17, errors: [], discrepancies: dsc1 ? ['DSC-0001'] : [], summary: 'Сверено 17 портов' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 2 * 24 * H);
    if (dsc1) addDiscrepancy({ ...dsc1, source: 'Исполнительная UPL-0019', upload_id: 'UPL-0019', at: iso(now - 2 * 24 * H) });
    // Выгрузка OLT: установленный ONT виден на соседнем порту
    const inst = db.prepare(`SELECT t.serial, t.port_id, bp.box_id, bp.number FROM terminals t JOIN box_ports bp ON bp.id = t.port_id WHERE t.status = 'installed' ORDER BY t.serial LIMIT 1`).get() as { serial: string; port_id: string; box_id: string; number: number } | undefined;
    const other = inst ? db.prepare(`SELECT id FROM box_ports WHERE box_id = ? AND id <> ? AND state = 'free' ORDER BY number LIMIT 1`).get(inst.box_id, inst.port_id) as { id: string } | undefined : undefined;
    up('UPL-0020', 'Выгрузка с OLT-01', 'olt_export', 'olt01_ont_list.csv', inst && other ? 'done_with_discrepancies' : 'done',
      { created: 0, updated: 11, errors: [], discrepancies: inst && other ? ['DSC-0002'] : [], summary: 'Сверено 11 ONT' }, 'Инженер сети Нұрлан Ахметов (engineer)', now - 26 * H);
    if (inst && other) addDiscrepancy({ kind: 'ont_port', resource_id: inst.serial, source: 'Выгрузка OLT UPL-0020', upload_id: 'UPL-0020', in_account: `ONT на порту ${inst.port_id}`,
      in_source: `ONT виден на порту ${other.id}`, payload: { port_id: other.id, account_port: inst.port_id }, at: iso(now - 26 * H) });
  }

  return { incidentStarted, incidentCleared, workOrderCompleted, problemAct, faults, problemView: (id: string) => problemView(problem(id) ?? fail('ELEMENT_NOT_FOUND', `Проблема ${id} не найдена.`)),
    tmfProblem, tmfAlarm, limits, whitelist, setWhitelist, tmfPolicy, upload, resolveDiscrepancy, uploads, overview, seed, TEMPLATES, listProblemIds: () => (db.prepare('SELECT id FROM service_problems').all() as Array<{ id: string }>).map((r) => r.id),
    listAlarmIds: () => (db.prepare('SELECT id FROM alarms').all() as Array<{ id: string }>).map((r) => r.id) };
}
export type Assurance = ReturnType<typeof createAssurance>;
/** Демо-данные при сбросе: использует только базу. */
export function seedAssurance(db: Db, actor: string) { createAssurance(db, {} as AssuranceDeps).seed(actor); }
