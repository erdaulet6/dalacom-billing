/**
 * WFM — управление полевым персоналом (бриф 14_WFM_brief_dlya_fabriki.md, процесс 13_WFM_po_TMForum.md).
 *
 * Сущности и статусы — строго по TM Forum:
 *   WorkSpecification, Work, WorkforceEmployeeAssignment — TMF713 v4.0.0 (модель данных TM Forum);
 *   WorkOrder (+ workOrderItem) — TMF697 v4.0.0: acknowledged, rejected, pending, held, inProgress, cancelled, completed, failed, partial;
 *   Appointment, SearchTimeSlot — TMF646 v4.0.0: initialized, confirmed, cancelled, completed, failed.
 * Чего нет в стандарте (этапы «в пути / на месте», геоотметки, фото и подпись, количество материала, смены) — характеристики
 * и отдельные записи, как решено в разделе «Расширения сверх стандарта».
 *
 * Связь с OSS: наряд «Подключение с монтажом ONT» создаётся сам, когда под заказ зарезервирован порт (ветка «ONT нет»);
 * отмена заказа отменяет наряд и визит (cancelWorkOrder); подтверждение монтажа закрывает наряд. Назначение — автоматическое.
 */
import type { Db } from './db.ts';
import { nowIso } from './db.ts';
import { fail } from './errors.ts';
import type { Ctx } from './service.ts';

export const WO_STATES = ['acknowledged', 'rejected', 'pending', 'held', 'inProgress', 'cancelled', 'completed', 'failed', 'partial'] as const;
export type WoState = typeof WO_STATES[number];
export type AptStatus = 'initialized' | 'confirmed' | 'cancelled' | 'completed' | 'failed';

export const WO_STATE_RU: Record<WoState, string> = {
  acknowledged: 'Принят', rejected: 'Отклонён', pending: 'Ожидает', held: 'Отложен', inProgress: 'В работе',
  cancelled: 'Отменён', completed: 'Выполнен', failed: 'Не выполнен', partial: 'Выполнен частично',
};
export const APT_STATUS_RU: Record<AptStatus, string> = { initialized: 'Создан', confirmed: 'Подтверждён', cancelled: 'Отменён', completed: 'Состоялся', failed: 'Не состоялся' };

/** Требования к закрытию: что монтажник обязан собрать. */
export const CLOSE_ITEMS = ['scan_port', 'scan_ont', 'photo_before', 'photo_after', 'signature', 'materials', 'geo', 'note'] as const;
export type CloseItem = typeof CLOSE_ITEMS[number];
export const CLOSE_RU: Record<CloseItem, string> = {
  scan_port: 'Скан QR порта ОРК', scan_ont: 'Скан серийного номера ONT', photo_before: 'Фото до работ', photo_after: 'Фото после работ',
  signature: 'Подпись абонента', materials: 'Списать материалы', geo: 'Отметка «на месте» у адреса', note: 'Что найдено (ОРК и свободный порт)',
};

/** Пороги — бизнес-правила брифа (предложенные значения). */
export const RULES = { travelMin: 30, enrouteBeforeMin: 30, geoZoneM: 200, overusePct: 20, slotStepMin: 30, leadMin: 60 } as const;

type Spec = { id: string; name: string; description: string | null; is_appointment_required: number; standard_duration_min: number; skill: string; priority: number;
  sla_hours: number | null; required_close: string; material_norm: string; lifecycle_status: string };
type WoRow = { id: string; category: string; description: string | null; state: WoState; priority: number; order_date: string; requested_start_date: string | null;
  requested_completion_date: string | null; expected_completion_date: string | null; start_date: string | null; completion_date: string | null; state_change_date: string;
  cancellation_date: string | null; cancellation_reason: string | null; address_id: string | null; unit_id: string | null; order_id: string | null; related_entity: string | null;
  customer: string | null; contact: string | null; note: string | null; state_reason: string | null };
type WorkRow = { id: string; work_order_id: string; spec_id: string; item_action: string; state: WoState; planned_duration: number; actual_duration: number | null;
  percentage_complete: number; characteristic: string };
type AsgRow = { id: string; work_id: string; installer_id: string; skill_type: string; description: string; start_at: string | null; end_at: string | null; state: WoState;
  method: 'auto' | 'manual'; reason: string | null; score: string | null; created_at: string };
type AptRow = { id: string; work_order_id: string; category: string | null; start_at: string; end_at: string; status: AptStatus; contact: string | null; note: string | null;
  creation_date: string; last_update: string };

/** Характеристики работы (workCharacteristic): результаты с мобильного рабочего места. */
export type WorkChar = {
  stages?: { accepted?: Mark; enroute?: Mark; onsite?: Mark; started?: Mark; finished?: Mark };
  scan_port?: { value: string; at: string };
  scan_ont?: { value: string; at: string };
  photo_before?: Array<{ url: string; at: string }>;
  photo_after?: Array<{ url: string; at: string }>;
  signature?: { url: string; at: string; signer?: string };
  materials?: { items: Record<string, number>; at: string; overuse?: string[] };
  note?: { text: string; at: string };
  fail_reason?: string; info_request?: string; needs_pickup?: boolean;
};
type Mark = { at: string; lat?: number | null; lon?: number | null; distance_m?: number | null; in_zone?: boolean | null };

export interface WfmDeps {
  logEvent: (ctx: Ctx, e: { action: string; order_id?: string | null; ont_serial?: string | null; port_id?: string | null; summary: string; data?: Record<string, unknown>; entity?: Record<string, unknown> }) => void;
  tx: <T>(fn: () => T) => T;
  normalizePortId: (raw: string) => string;
  serialFromQr: (raw: string) => string;
  confirmInstallation: (ctx: Ctx, orderId: string, portId: string, serial: string, documentRef?: string) => unknown;
  confirmSurvey: (ctx: Ctx, input: { address_id: string; note?: string | null; lat?: number; lon?: number; accuracy_m?: number }) => unknown;
  /** Наряд выполнен: связанная проблема услуги (TMF656) получает результат теста. */
  onCompleted?: (ctx: Ctx, woId: string) => void;
}

const J = <T>(s: string | null | undefined, d: T): T => { try { return s ? JSON.parse(s) as T : d; } catch { return d; } };
const addMin = (iso: string, m: number) => new Date(Date.parse(iso) + m * 60_000).toISOString();
const overlap = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
/** Расстояние между точками, метры (гаверсинус). */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}
const ACTIVE: WoState[] = ['acknowledged', 'pending', 'held', 'inProgress'];

export function createWfm(db: Db, deps: WfmDeps) {
  const q = {
    spec: (id: string) => db.prepare('SELECT * FROM wfm_work_specs WHERE id = ?').get(id) as Spec | undefined,
    wo: (id: string) => db.prepare('SELECT * FROM wfm_work_orders WHERE id = ?').get(String(id).trim().toUpperCase()) as WoRow | undefined,
    woOfOrder: (orderId: string) => db.prepare(`SELECT * FROM wfm_work_orders WHERE order_id = ? ORDER BY order_date DESC LIMIT 1`).get(orderId) as WoRow | undefined,
    works: (woId: string) => db.prepare('SELECT * FROM wfm_works WHERE work_order_id = ? ORDER BY id').all(woId) as unknown as WorkRow[],
    work: (id: string) => db.prepare('SELECT * FROM wfm_works WHERE id = ?').get(id) as WorkRow | undefined,
    asg: (workId: string) => db.prepare(`SELECT * FROM wfm_assignments WHERE work_id = ? AND state NOT IN ('cancelled','rejected') ORDER BY created_at DESC LIMIT 1`).get(workId) as AsgRow | undefined,
    asgAll: (workId: string) => db.prepare('SELECT * FROM wfm_assignments WHERE work_id = ? ORDER BY created_at').all(workId) as unknown as AsgRow[],
    apt: (woId: string) => db.prepare(`SELECT * FROM wfm_appointments WHERE work_order_id = ? ORDER BY creation_date DESC LIMIT 1`).get(woId) as AptRow | undefined,
    aptById: (id: string) => db.prepare('SELECT * FROM wfm_appointments WHERE id = ?').get(String(id).trim().toUpperCase()) as AptRow | undefined,
    installer: (id: string) => db.prepare('SELECT * FROM installers WHERE id = ?').get(id) as { id: string; name: string; phone: string | null } | undefined,
    installers: () => db.prepare('SELECT * FROM installers ORDER BY id').all() as Array<{ id: string; name: string; phone: string | null }>,
    skills: (inst: string) => db.prepare('SELECT * FROM wfm_skills WHERE installer_id = ?').all(inst) as Array<{ skill_code: string; skill_name: string; evaluated_level: string }>,
    order: (id: string) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as { id: string; address_id: string; unit_id: string | null; customer: string | null; apartment: string | null; status: string; no_truck_roll: number } | undefined,
    address: (id: string) => db.prepare('SELECT * FROM addresses WHERE id = ?').get(id) as { id: string; name: string; lat: number | null; lon: number | null; serving_box_id: string | null; feasibility: string } | undefined,
    portOfOrder: (orderId: string) => db.prepare('SELECT * FROM box_ports WHERE order_id = ?').get(orderId) as { id: string; box_id: string; number: number; state: string } | undefined,
  };
  const short = (name?: string | null) => String(name ?? '').replace(/^Монтажник\s+/, '').replace(/\s*\(тест\)$/, '');
  const LOCAL_DAY = (iso: string) => { const d = new Date(iso); d.setHours(0, 0, 0, 0); return d; };

  /* ───────────── Номера ───────────── */
  function nextWoId() {
    const max = (db.prepare(`SELECT id FROM wfm_work_orders`).all() as Array<{ id: string }>).map((r) => Number(/(\d+)$/.exec(r.id)?.[1] ?? 0)).reduce((a, b) => Math.max(a, b), 400);
    return `WO-${String(max + 1).padStart(4, '0')}`;
  }

  /* ───────────── Поиск времени: TMF646 SearchTimeSlot ─────────────
   * Время свободно, если есть монтажник с навыком, в смене на всё время работы, без пересечения с другими работами
   * с запасом на дорогу 30 мин (RULES.travelMin). Выбор лучшего: раньше по времени → меньше загрузка за день → есть ONT на руках → выше уровень. */
  function busyOf(inst: string, excludeWorkId?: string) {
    return (db.prepare(`SELECT a.start_at, a.end_at, a.work_id FROM wfm_assignments a JOIN wfm_works w ON w.id = a.work_id
      WHERE a.installer_id = ? AND a.state NOT IN ('cancelled','rejected') AND w.state NOT IN ('cancelled','rejected','failed') AND a.start_at IS NOT NULL`).all(inst) as Array<{ start_at: string; end_at: string; work_id: string }>)
      .filter((b) => b.work_id !== excludeWorkId).map((b) => [Date.parse(b.start_at), Date.parse(b.end_at)] as const);
  }
  function shiftsOf(inst: string) {
    return db.prepare(`SELECT * FROM wfm_shifts WHERE installer_id = ?`).all(inst) as Array<{ start_at: string; end_at: string; type: string }>;
  }
  function onHandsOnt(inst: string) {
    return (db.prepare(`SELECT count(*) n FROM terminals WHERE installer_id = ? AND status = 'issued'`).get(inst) as { n: number }).n;
  }
  function dayLoadMin(inst: string, dayIso: string) {
    const d0 = LOCAL_DAY(dayIso).getTime(), d1 = d0 + 86_400_000;
    return busyOf(inst).filter(([s]) => s >= d0 && s < d1).reduce((a, [s, e]) => a + (e - s) / 60_000, 0);
  }
  function freeAt(inst: string, start: number, end: number, excludeWorkId?: string) {
    const sh = shiftsOf(inst);
    const working = sh.some((s) => (s.type === 'shift' || s.type === 'duty') && Date.parse(s.start_at) <= start && Date.parse(s.end_at) >= end);
    const absent = sh.some((s) => !['shift', 'duty'].includes(s.type) && overlap(Date.parse(s.start_at), Date.parse(s.end_at), start, end));
    if (!working || absent) return false;
    const pad = RULES.travelMin * 60_000;
    return !busyOf(inst, excludeWorkId).some(([s, e]) => overlap(s - pad, e + pad, start, end));
  }
  /** Где монтажник перед работой в момент t: адрес предыдущей работы, иначе последняя геоотметка (бриф 14, «Выбор лучшего»). */
  function placeOf(inst: string, t: number, excludeWorkId?: string): { lat: number; lon: number } | null {
    const prev = db.prepare(`SELECT ad.lat, ad.lon FROM wfm_assignments a JOIN wfm_works w ON w.id = a.work_id JOIN wfm_work_orders o ON o.id = w.work_order_id
      JOIN addresses ad ON ad.id = o.address_id WHERE a.installer_id = ? AND a.state NOT IN ('cancelled','rejected') AND a.end_at <= ? AND w.id <> ?
      AND ad.lat IS NOT NULL ORDER BY a.end_at DESC LIMIT 1`).get(inst, new Date(t).toISOString(), excludeWorkId ?? '') as { lat: number; lon: number } | undefined;
    if (prev) return prev;
    const g = db.prepare(`SELECT lat, lon FROM wfm_geo_marks WHERE installer_id = ? AND lat IS NOT NULL ORDER BY id DESC LIMIT 1`).get(inst) as { lat: number; lon: number } | undefined;
    return g ?? null;
  }
  function candidates(skill: string) {
    return q.installers().filter((i) => q.skills(i.id).some((s) => s.skill_code === skill));
  }
  const LEVEL: Record<string, number> = { trainee: 1, regular: 2, senior: 3 };
  const SKILL_RU: Record<string, string> = { ftth_install: 'Подключение FTTH', ftth_repair: 'Ремонт FTTH', fiber_splice: 'Сварка волокна', survey: 'Обследование' };

  function searchTimeSlot(input: { spec_id: string; address_id?: string | null; from?: string; days?: number; exact?: string | null; excludeWorkId?: string; limit?: number }) {
    const spec = q.spec(input.spec_id) ?? fail('VALIDATION_ERROR', `Вид работы ${input.spec_id} не найден в каталоге.`, { spec_id: input.spec_id });
    const dur = spec.standard_duration_min;
    const from = input.from ? Date.parse(input.from) : Date.now() + RULES.leadMin * 60_000;
    const step = RULES.slotStepMin * 60_000;
    const people = candidates(spec.skill);
    const target = input.address_id ? q.address(input.address_id) : undefined;
    const slots: Array<{ start: string; end: string; installer_id: string; installer_name: string; load_min: number; ont_on_hands: number; level: number; km: number | null }> = [];
    const tryAt = (t: number) => {
      for (const p of people) {
        if (!freeAt(p.id, t, t + dur * 60_000, input.excludeWorkId)) continue;
        const startIso = new Date(t).toISOString();
        slots.push({ start: startIso, end: new Date(t + dur * 60_000).toISOString(), installer_id: p.id, installer_name: short(p.name),
          load_min: dayLoadMin(p.id, startIso), ont_on_hands: onHandsOnt(p.id), level: Math.max(0, ...q.skills(p.id).filter((s) => s.skill_code === spec.skill).map((s) => LEVEL[s.evaluated_level] ?? 1)),
          km: (() => { const at = placeOf(p.id, t, input.excludeWorkId); return at && target?.lat != null ? Math.round(distanceM(at.lat, at.lon, target.lat, target.lon!) / 100) / 10 : null; })() });
      }
    };
    if (input.exact) tryAt(Date.parse(input.exact));
    else {
      const first = Math.ceil(from / step) * step;
      const until = from + (input.days ?? 3) * 86_400_000;
      for (let t = first; t < until && slots.length < (input.limit ?? 60); t += step) tryAt(t);
    }
    // Лучший (бриф 14, п. 8.2): раньше → ближе к месту → меньше загрузка за день → выше уровень навыка → ONT на руках
    slots.sort((a, b) => a.start.localeCompare(b.start) || (a.km ?? 1e9) - (b.km ?? 1e9) || a.load_min - b.load_min || b.level - a.level || b.ont_on_hands - a.ont_on_hands);
    return { spec, slots };
  }

  /** Ответ TMF646 SearchTimeSlot (POST /searchTimeSlot). */
  function tmfSearchTimeSlot(body: any) {
    const specId = String(body?.relatedEntity?.find?.((e: any) => e?.['@referredType'] === 'WorkSpecification')?.id ?? body?.relatedEntity?.[0]?.id ?? 'WS-INSTALL-ONT');
    const addr = body?.relatedPlace?.id ?? null;
    const from = body?.requestedTimeSlot?.[0]?.validFor?.startDateTime;
    const { slots } = searchTimeSlot({ spec_id: specId, address_id: addr, from, days: 3, limit: 12 });
    const seen = new Set<string>();
    const avail = slots.filter((s) => (seen.has(s.start) ? false : (seen.add(s.start), true))).slice(0, 8);
    return {
      id: `STS-${Date.now()}`, '@type': 'SearchTimeSlot', status: 'done', searchDate: nowIso(),
      relatedPlace: addr ? { id: addr, '@referredType': 'GeographicAddress', role: 'installationAddress' } : undefined,
      relatedEntity: [{ id: specId, '@referredType': 'WorkSpecification', role: 'work' }],
      requestedTimeSlot: body?.requestedTimeSlot ?? [],
      availableTimeSlot: avail.map((s) => ({ '@type': 'TimeSlot', validFor: { startDateTime: s.start, endDateTime: s.end },
        relatedParty: [{ id: s.installer_id, name: s.installer_name, role: 'performer', '@referredType': 'Individual' }] })),
      searchResult: avail.length ? 'success' : 'noSlotAvailable',
    };
  }

  /* ───────────── Создание наряда ───────────── */
  function createWorkOrder(ctx: Ctx, input: { spec_id: string; order_id?: string | null; address_id: string; unit_id?: string | null; customer?: string | null; contact?: string | null;
    description?: string; related?: Array<{ id: string; '@referredType': string; role: string }>; at?: string; start?: string | null; autoAssign?: boolean; priority?: number }) {
    const spec = q.spec(input.spec_id) ?? fail('VALIDATION_ERROR', `Вид работы ${input.spec_id} не найден.`);
    const at = input.at ?? nowIso();
    const id = nextWoId();
    const addr = q.address(input.address_id);
    const sla = spec.sla_hours ? addMin(at, spec.sla_hours * 60) : null;
    db.prepare(`INSERT INTO wfm_work_orders(id, category, description, state, priority, order_date, requested_completion_date, state_change_date, address_id, unit_id, order_id,
      related_entity, customer, contact, note) VALUES(?,?,?, 'acknowledged', ?,?,?,?,?,?,?,?,?,?, '[]')`)
      .run(id, spec.name, input.description ?? spec.name, input.priority ?? spec.priority, at, sla, at, input.address_id, input.unit_id ?? null, input.order_id ?? null,
        JSON.stringify(input.related ?? []), input.customer ?? null, input.contact ?? null);
    const workId = `WRK-${id.slice(3)}-1`;
    db.prepare(`INSERT INTO wfm_works(id, work_order_id, spec_id, state, planned_duration, characteristic) VALUES(?,?,?, 'acknowledged', ?, '{}')`).run(workId, id, spec.id, spec.standard_duration_min);
    deps.logEvent(ctx, { action: 'wo_created', order_id: input.order_id ?? null, summary: `Наряд ${id} «${spec.name}» создан${input.order_id ? ` по заказу ${input.order_id}` : ''}: ${addr?.name ?? input.address_id}.`,
      data: { work_order: id, category: spec.name }, entity: { id, state: 'acknowledged', category: spec.name } });
    if (input.autoAssign !== false) autoAssign(ctx, id, { start: input.start ?? null });
    return q.wo(id)!;
  }

  /** Автоназначение (eTOM 1.5.5.5.3 Assign Task): для визита — точное время у конкретного монтажника; некого — «Ожидает» и исключение у руководителя. */
  function autoAssign(ctx: Ctx, woId: string, opt: { start?: string | null; from?: string; reason?: string; exclude?: string[] } = {}) {
    const wo = q.wo(woId)!;
    const work = q.works(woId)[0];
    const spec = q.spec(work.spec_id)!;
    const apt = q.apt(woId);
    const exact = opt.start ?? (opt.from ? null : apt && apt.status !== 'cancelled' ? apt.start_at : null);
    let { slots } = searchTimeSlot({ spec_id: spec.id, address_id: wo.address_id, exact, from: opt.from, excludeWorkId: work.id });
    slots = slots.filter((s) => !(opt.exclude ?? []).includes(s.installer_id));
    const at = nowIso();
    const best = slots[0];
    for (const a of q.asgAll(work.id).filter((x) => !['cancelled', 'rejected', 'completed'].includes(x.state))) {
      db.prepare(`UPDATE wfm_assignments SET state = 'cancelled', reason = ? WHERE id = ?`).run(opt.reason ?? 'переназначение', a.id);
    }
    if (!best) {
      setState(ctx, wo, 'pending', `Назначить некого: нет свободного монтажника с навыком «${spec.skill}»${exact ? ' на время визита' : ''}.`);
      db.prepare(`UPDATE wfm_works SET state = 'pending' WHERE id = ?`).run(work.id);
      return null;
    }
    const asgId = `ASG-${woId.slice(3)}-${q.asgAll(work.id).length + 1}`;
    db.prepare(`INSERT INTO wfm_assignments(id, work_id, installer_id, skill_type, description, start_at, end_at, state, method, reason, score, created_at)
      VALUES(?,?,?,?,?,?,?, 'acknowledged', 'auto', ?, ?, ?)`)
      .run(asgId, work.id, best.installer_id, spec.skill, `${spec.name}: ${best.installer_name}`, best.start, best.end, opt.reason ?? null,
        JSON.stringify({ load_min: best.load_min, ont_on_hands: best.ont_on_hands, level: best.level, km: best.km }), at);
    upsertAppointment(ctx, wo, spec, best.start, best.end);
    const ch = J<WorkChar>(work.characteristic, {});
    ch.needs_pickup = spec.id === 'WS-INSTALL-ONT' && !hasOntForOrder(best.installer_id, wo.order_id);
    db.prepare(`UPDATE wfm_works SET state = 'acknowledged', characteristic = ? WHERE id = ?`).run(JSON.stringify(ch), work.id);
    db.prepare(`UPDATE wfm_work_orders SET requested_start_date = ?, expected_completion_date = ? WHERE id = ?`).run(best.start, best.end, woId);
    setState(ctx, q.wo(woId)!, 'acknowledged', `Назначен автоматически: ${best.installer_name}, ${best.start}.`);
    deps.logEvent(ctx, { action: 'wo_assigned', order_id: wo.order_id, summary: `${woId}: назначен ${best.installer_name} на ${fmtLocal(best.start)} (автоматически${opt.reason ? `, ${opt.reason}` : ''}).`,
      data: { work_order: woId, installer: best.installer_id, start: best.start, method: 'auto' } });
    return best;
  }
  function hasOntForOrder(inst: string, orderId: string | null) {
    if (!orderId) return true;
    return !!db.prepare(`SELECT 1 FROM terminals WHERE installer_id = ? AND order_id = ? AND status = 'issued'`).get(inst, orderId);
  }
  function upsertAppointment(ctx: Ctx, wo: WoRow, spec: Spec, start: string, end: string) {
    if (!spec.is_appointment_required) return;
    const at = nowIso();
    const cur = q.apt(wo.id);
    if (cur && cur.status !== 'cancelled' && cur.start_at === start) { db.prepare(`UPDATE wfm_appointments SET end_at = ?, last_update = ? WHERE id = ?`).run(end, at, cur.id); return; }
    if (cur && cur.status !== 'cancelled') db.prepare(`UPDATE wfm_appointments SET status = 'cancelled', note = 'перенос: новый визит', last_update = ? WHERE id = ?`).run(at, cur.id);
    const n = (db.prepare('SELECT count(*) n FROM wfm_appointments WHERE work_order_id = ?').get(wo.id) as { n: number }).n;
    const id = `APT-${wo.id.slice(3)}${n ? `-${n + 1}` : ''}`;
    // Визит бронирует CRM (TMF646); в демо — подтверждён сразу при брони.
    db.prepare(`INSERT INTO wfm_appointments(id, work_order_id, category, start_at, end_at, status, contact, note, creation_date, last_update) VALUES(?,?,?,?,?, 'confirmed', ?, ?, ?, ?)`)
      .run(id, wo.id, spec.name, start, end, wo.contact, 'Подтверждён абонентом через CRM (демо)', at, at);
    deps.logEvent(ctx, { action: 'appointment_created', order_id: wo.order_id, summary: `Визит ${id}: ${fmtLocal(start)}, точное время.`, data: { appointment: id, start, end, work_order: wo.id } });
  }
  function setState(ctx: Ctx, wo: WoRow, state: WoState, reason?: string) {
    const at = nowIso();
    if (wo.state === state && !reason) return;
    db.prepare(`UPDATE wfm_work_orders SET state = ?, state_change_date = ?, state_reason = ?,
      start_date = CASE WHEN ? = 'inProgress' AND start_date IS NULL THEN ? ELSE start_date END,
      completion_date = CASE WHEN ? IN ('completed','failed','partial') THEN ? ELSE completion_date END WHERE id = ?`)
      .run(state, at, reason ?? null, state, at, state, at, wo.id);
    if (wo.state !== state) {
      deps.logEvent(ctx, { action: 'wo_state_changed', order_id: wo.order_id, summary: `${wo.id}: ${WO_STATE_RU[wo.state]} → ${WO_STATE_RU[state]}${reason ? `. ${reason}` : ''}`,
        data: { work_order: wo.id, from: wo.state, to: state, reason: reason ?? null }, entity: { id: wo.id, state } });
    }
  }
  const fmtLocal = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  /* ───────────── Хуки OSS (вызываются внутри транзакции сервиса) ───────────── */
  const hooks = {
    /** Порт под заказ зарезервирован, ONT по адресу нет → наряд «Подключение с монтажом ONT». */
    portReserved(ctx: Ctx, orderId: string) {
      const o = q.order(orderId);
      if (!o || o.no_truck_roll) return;
      const cur = q.woOfOrder(orderId);
      if (cur && ACTIVE.includes(cur.state)) return;
      createWorkOrder(ctx, { spec_id: 'WS-INSTALL-ONT', order_id: o.id, address_id: o.address_id, unit_id: o.unit_id, customer: o.customer,
        description: `Подключение с монтажом ONT${o.apartment ? `, кв. ${o.apartment}` : ''}`, related: [{ id: o.id, '@referredType': 'ServiceOrder', role: 'origin' }] });
    },
    /** Заказ отменён → cancelWorkOrder: наряд, работа, назначение и визит отменяются. */
    orderCancelled(ctx: Ctx, orderId: string, reason?: string | null) {
      const wo = q.woOfOrder(orderId);
      if (!wo || !ACTIVE.includes(wo.state)) return;
      const at = nowIso();
      db.prepare(`UPDATE wfm_work_orders SET cancellation_date = ?, cancellation_reason = ? WHERE id = ?`).run(at, reason ?? 'Заказ отменён в OSS', wo.id);
      for (const w of q.works(wo.id)) {
        db.prepare(`UPDATE wfm_works SET state = 'cancelled' WHERE id = ?`).run(w.id);
        db.prepare(`UPDATE wfm_assignments SET state = 'cancelled', reason = 'наряд отменён' WHERE work_id = ? AND state NOT IN ('cancelled','rejected','completed')`).run(w.id);
      }
      db.prepare(`UPDATE wfm_appointments SET status = 'cancelled', note = 'Заказ отменён', last_update = ? WHERE work_order_id = ? AND status IN ('initialized','confirmed')`).run(at, wo.id);
      setState(ctx, wo, 'cancelled', reason ?? 'Заказ отменён в OSS');
    },
    /** Монтаж подтверждён (из наряда или командой OSS) → наряд выполнен, материалы списаны. */
    installed(ctx: Ctx, orderId: string) {
      const wo = q.woOfOrder(orderId);
      if (!wo || !ACTIVE.includes(wo.state)) return;
      completeInternal(ctx, wo, ctx.tool === 'wfm_complete' ? undefined : 'Монтаж подтверждён в OSS напрямую');
    },
    /** Адрес обследован → наряд обследования выполнен. */
    surveyed(ctx: Ctx, addressId: string) {
      const wo = db.prepare(`SELECT o.* FROM wfm_work_orders o JOIN wfm_works w ON w.work_order_id = o.id WHERE o.address_id = ? AND w.spec_id = 'WS-SURVEY' AND o.state IN ('acknowledged','pending','held','inProgress') LIMIT 1`).get(addressId) as WoRow | undefined;
      if (wo) completeInternal(ctx, wo, ctx.tool === 'wfm_complete' ? undefined : 'Обследование подтверждено в OSS');
    },
  };

  function completeInternal(ctx: Ctx, wo: WoRow, note?: string) {
    const at = nowIso();
    for (const w of q.works(wo.id)) {
      const ch = J<WorkChar>(w.characteristic, {});
      const started = ch.stages?.started?.at ?? ch.stages?.onsite?.at;
      const actual = started ? Math.max(1, Math.round((Date.parse(at) - Date.parse(started)) / 60_000)) : null;
      ch.stages = { ...(ch.stages ?? {}), finished: { at } };
      const asg = q.asg(w.id);
      // Расход материалов: остаток у монтажника уменьшается, перерасход > 20% к норме отмечается.
      if (asg && ch.materials) {
        const norm = J<Record<string, number>>(q.spec(w.spec_id)!.material_norm, {});
        const over: string[] = [];
        for (const [mat, qty] of Object.entries(ch.materials.items)) {
          if (!(qty > 0)) continue;
          db.prepare(`INSERT INTO wfm_material_stock(installer_id, material_id, quantity) VALUES(?,?,0) ON CONFLICT DO NOTHING`).run(asg.installer_id, mat);
          db.prepare(`UPDATE wfm_material_stock SET quantity = quantity - ? WHERE installer_id = ? AND material_id = ?`).run(qty, asg.installer_id, mat);
          db.prepare(`INSERT INTO wfm_material_moves(at, installer_id, material_id, delta, work_id, actor) VALUES(?,?,?,?,?,?)`).run(at, asg.installer_id, mat, -qty, w.id, ctx.actor ?? null);
          if (norm[mat] && qty > norm[mat] * (1 + RULES.overusePct / 100)) over.push(mat);
        }
        ch.materials.overuse = over;
      }
      db.prepare(`UPDATE wfm_works SET state = 'completed', percentage_complete = 100, actual_duration = ?, characteristic = ? WHERE id = ?`).run(actual, JSON.stringify(ch), w.id);
      db.prepare(`UPDATE wfm_assignments SET state = 'completed' WHERE work_id = ? AND state NOT IN ('cancelled','rejected')`).run(w.id);
    }
    db.prepare(`UPDATE wfm_appointments SET status = 'completed', last_update = ? WHERE work_order_id = ? AND status IN ('initialized','confirmed')`).run(at, wo.id);
    setState(ctx, wo, 'completed', note);
    deps.onCompleted?.(ctx, wo.id);
  }

  /* ───────────── Мобильное рабочее место монтажника ───────────── */
  function ownWork(woId: string, installerId: string | null) {
    const wo = q.wo(woId) ?? fail('ELEMENT_NOT_FOUND', `Наряд ${woId} не найден.`, { work_order: woId });
    const work = q.works(wo.id)[0];
    const asg = q.asg(work.id);
    if (installerId && asg?.installer_id !== installerId) fail('FORBIDDEN', `Наряд ${wo.id} назначен не вам. Монтажник видит и выполняет только свои наряды.`, { work_order: wo.id });
    return { wo, work, asg, spec: q.spec(work.spec_id)!, ch: J<WorkChar>(work.characteristic, {}) };
  }
  const saveChar = (workId: string, ch: WorkChar, pct?: number) =>
    db.prepare(`UPDATE wfm_works SET characteristic = ?${pct != null ? ', percentage_complete = ?' : ''} WHERE id = ?`).run(...(pct != null ? [JSON.stringify(ch), pct, workId] : [JSON.stringify(ch), workId]));
  function requiredOf(spec: Spec) { return J<CloseItem[]>(spec.required_close, []); }
  function missingOf(spec: Spec, ch: WorkChar) {
    return requiredOf(spec).filter((k) => {
      if (k === 'geo') return !ch.stages?.onsite;
      if (k === 'photo_before' || k === 'photo_after') return !(ch[k]?.length);
      return !ch[k];
    });
  }
  const pctOf = (spec: Spec, ch: WorkChar) => { const r = requiredOf(spec); return r.length ? Math.round(((r.length - missingOf(spec, ch).length) / r.length) * 90) : 0; };

  type Act = { action: string; lat?: number | null; lon?: number | null; accuracy_m?: number | null; value?: string; url?: string; urls?: string[]; items?: Record<string, number>; reason?: string; signer?: string };
  function act(ctx: Ctx, woId: string, installerId: string | null, a: Act) {
    return deps.tx(() => {
      const { wo, work, asg, spec, ch } = ownWork(woId, installerId);
      if (!asg) fail('VALIDATION_ERROR', `Наряд ${wo.id} ещё не назначен.`, { work_order: wo.id });
      if (!ACTIVE.includes(wo.state)) fail('VALIDATION_ERROR', `Наряд ${wo.id} в статусе «${WO_STATE_RU[wo.state]}» — действия недоступны.`, { work_order: wo.id, state: wo.state });
      const at = nowIso();
      const addr = wo.address_id ? q.address(wo.address_id) : undefined;
      const mark = (): Mark => {
        const m: Mark = { at, lat: a.lat ?? null, lon: a.lon ?? null };
        if (a.lat != null && a.lon != null && addr?.lat != null && addr?.lon != null) { m.distance_m = distanceM(a.lat, a.lon, addr.lat, addr.lon); m.in_zone = m.distance_m <= RULES.geoZoneM; }
        return m;
      };
      const geoLog = (event: string, m: Mark) => db.prepare(`INSERT INTO wfm_geo_marks(installer_id, at, lat, lon, accuracy_m, event, work_id, distance_m, in_zone) VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(asg!.installer_id, at, m.lat ?? null, m.lon ?? null, a.accuracy_m ?? null, event, work.id, m.distance_m ?? null, m.in_zone == null ? null : m.in_zone ? 1 : 0);
      const st = ch.stages ?? (ch.stages = {});
      let msg = '';
      switch (a.action) {
        case 'accept':
          st.accepted = { at };
          db.prepare(`UPDATE wfm_assignments SET state = 'inProgress' WHERE id = ?`).run(asg!.id);
          db.prepare(`UPDATE wfm_works SET state = 'inProgress' WHERE id = ?`).run(work.id);
          setState(ctx, wo, 'inProgress', `Монтажник принял наряд`);
          msg = 'Наряд принят.'; break;
        case 'enroute': {
          if (!st.accepted) fail('VALIDATION_ERROR', 'Сначала примите наряд.');
          if (ch.needs_pickup && !hasOntForOrder(asg!.installer_id, wo.order_id)) fail('VALIDATION_ERROR', 'Сначала получите ONT на складе под этот заказ: без него выезд бесполезен.', { work_order: wo.id });
          st.enroute = mark(); geoLog('enroute', st.enroute); msg = 'Отмечено: в пути.';
          deps.logEvent(ctx, { action: 'wo_stage', order_id: wo.order_id, summary: `${wo.id}: монтажник в пути.`, data: { work_order: wo.id, stage: 'enroute' } });
          break;
        }
        case 'onsite': {
          if (!st.enroute) fail('VALIDATION_ERROR', 'Сначала отметьте «В пути».');
          st.onsite = mark(); geoLog('onsite', st.onsite);
          msg = st.onsite.in_zone === false ? `Отмечено «на месте», но вы в ${st.onsite.distance_m} м от адреса (больше ${RULES.geoZoneM} м): руководитель увидит пометку «вне адреса».`
            : st.onsite.in_zone ? `На месте: ${st.onsite.distance_m} м до адреса.` : 'На месте (без геолокации — пометка для руководителя).';
          deps.logEvent(ctx, { action: 'wo_stage', order_id: wo.order_id, summary: `${wo.id}: монтажник на месте${st.onsite.distance_m != null ? ` (${st.onsite.distance_m} м до адреса)` : ''}.`, data: { work_order: wo.id, stage: 'onsite', distance_m: st.onsite.distance_m ?? null } });
          break;
        }
        case 'start':
          if (!st.onsite) fail('VALIDATION_ERROR', 'Сначала отметьте «На месте».');
          st.started = { at }; msg = 'Работа начата.'; break;
        case 'scan_port': {
          if (!st.started) fail('VALIDATION_ERROR', 'Сначала нажмите «Начать».');
          const raw = String(a.value ?? '').trim().replace(/^DALACOM:PORT:/i, '');
          const pid = deps.normalizePortId(raw);
          const own = wo.order_id ? q.portOfOrder(wo.order_id) : undefined;
          if (!own) fail('VALIDATION_ERROR', 'За заказом нет зарезервированного порта.');
          if (own!.id !== pid) fail('VALIDATION_ERROR', `Это порт ${pid}, а под заказ зарезервирован ${own!.id}. Подключите абонента в зарезервированный порт или сообщите оператору.`, { scanned: pid, reserved: own!.id });
          ch.scan_port = { value: pid, at }; msg = `Порт ${pid} совпал с резервом.`; break;
        }
        case 'scan_ont': {
          if (!st.started) fail('VALIDATION_ERROR', 'Сначала нажмите «Начать».');
          const sn = deps.serialFromQr(String(a.value ?? ''));
          const t = db.prepare('SELECT * FROM terminals WHERE serial = ?').get(sn) as { serial: string; status: string; installer_id: string | null; order_id: string | null } | undefined;
          if (!t) fail('TERMINAL_NOT_FOUND', `Серийный номер ${sn} не найден в реестре УТО.`, { ont_serial: sn });
          if (t!.status !== 'issued' || t!.installer_id !== asg!.installer_id || t!.order_id !== wo.order_id) {
            fail('TERMINAL_ORDER_MISMATCH', `${sn} не выдан вам под заказ ${wo.order_id}. Возьмите ONT, выданный под этот заказ.`, { ont_serial: sn });
          }
          ch.scan_ont = { value: sn, at }; msg = `ONT ${sn} подходит.`; break;
        }
        case 'photo_before': case 'photo_after': {
          const urls = a.urls ?? (a.url ? [a.url] : []);
          if (!urls.length) fail('VALIDATION_ERROR', 'Нет фото.');
          ch[a.action] = [...(ch[a.action] ?? []), ...urls.map((url) => ({ url, at }))]; msg = 'Фото сохранено.'; break;
        }
        case 'signature':
          if (!a.url) fail('VALIDATION_ERROR', 'Нет подписи.');
          ch.signature = { url: a.url!, at, signer: a.signer ?? wo.customer ?? undefined }; msg = 'Подпись абонента сохранена.'; break;
        case 'materials': {
          const items = Object.fromEntries(Object.entries(a.items ?? {}).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v as number) && (v as number) >= 0)) as Record<string, number>;
          if (!Object.keys(items).length) fail('VALIDATION_ERROR', 'Укажите списанные материалы.');
          for (const [mat, qty] of Object.entries(items)) {
            const have = (db.prepare('SELECT quantity FROM wfm_material_stock WHERE installer_id = ? AND material_id = ?').get(asg!.installer_id, mat) as { quantity: number } | undefined)?.quantity ?? 0;
            if (qty > have) fail('VALIDATION_ERROR', `Списываете ${qty}, а на руках по учёту ${have} (${mat}). Получите материал на складе.`, { material: mat, on_hands: have, requested: qty });
          }
          ch.materials = { items, at }; msg = 'Материалы указаны; спишутся при закрытии наряда.'; break;
        }
        case 'note':
          if (!String(a.value ?? '').trim()) fail('VALIDATION_ERROR', 'Опишите, что найдено.');
          ch.note = { text: String(a.value).trim(), at }; msg = 'Записано.'; break;
        case 'need_info':
          ch.info_request = String(a.reason ?? '').trim() || 'Не хватает данных';
          deps.logEvent(ctx, { action: 'wo_info_required', order_id: wo.order_id, summary: `${wo.id}: монтажник запросил информацию — ${ch.info_request}.`, data: { work_order: wo.id, request: ch.info_request } });
          msg = 'Запрос отправлен оператору.'; break;
        case 'no_client': {
          const ap = q.apt(wo.id);
          if (ap) db.prepare(`UPDATE wfm_appointments SET status = 'failed', note = ?, last_update = ? WHERE id = ?`).run(a.reason || 'Абонента нет на месте', at, ap.id);
          db.prepare(`UPDATE wfm_works SET state = 'held' WHERE id = ?`).run(work.id);
          saveChar(work.id, ch);
          setState(ctx, wo, 'held', a.reason || 'Абонента нет на месте');
          return { ok: true, message: 'Визит не состоялся, наряд отложен. Руководитель полевой службы увидит его на доске.' };
        }
        case 'fail': {
          if (!String(a.reason ?? '').trim()) fail('VALIDATION_ERROR', 'Укажите причину невыполнения.');
          ch.fail_reason = String(a.reason).trim();
          const ap = q.apt(wo.id);
          if (ap) db.prepare(`UPDATE wfm_appointments SET status = 'failed', note = ?, last_update = ? WHERE id = ?`).run(ch.fail_reason, at, ap.id);
          db.prepare(`UPDATE wfm_works SET state = 'failed', characteristic = ? WHERE id = ?`).run(JSON.stringify(ch), work.id);
          db.prepare(`UPDATE wfm_assignments SET state = 'failed' WHERE id = ?`).run(asg!.id);
          setState(ctx, wo, 'failed', ch.fail_reason);
          return { ok: true, message: 'Наряд закрыт как невыполненный. Причина ушла в OSS.' };
        }
        default: fail('VALIDATION_ERROR', `Неизвестное действие: ${a.action}.`);
      }
      saveChar(work.id, ch, pctOf(spec, ch));
      return { ok: true, message: msg, missing: missingOf(spec, ch) };
    });
  }

  /** «Выполнено»: только когда собраны все обязательные данные. Монтаж подтверждается в OSS тем же действием (порт и ONT — по сканам). */
  function complete(ctx: Ctx, woId: string, installerId: string | null) {
    const { wo, spec, ch } = ownWork(woId, installerId);
    if (!ACTIVE.includes(wo.state)) fail('VALIDATION_ERROR', `Наряд ${wo.id} уже «${WO_STATE_RU[wo.state]}».`);
    const miss = missingOf(spec, ch);
    if (miss.length) fail('VALIDATION_ERROR', `Нельзя закрыть: не хватает — ${miss.map((m) => CLOSE_RU[m].toLowerCase()).join(', ')}.`, { missing: miss });
    const c: Ctx = { ...ctx, tool: 'wfm_complete' };
    if (spec.id === 'WS-INSTALL-ONT' && wo.order_id) {
      // Тот же код OSS, что у confirm_installation: порт и ONT берутся из сканов монтажника.
      deps.confirmInstallation(c, wo.order_id, ch.scan_port!.value, ch.scan_ont!.value, `Акт монтажа ${wo.id}`);
    } else if (spec.id === 'WS-SURVEY' && wo.address_id) {
      const on = ch.stages?.onsite;
      deps.confirmSurvey(c, { address_id: wo.address_id, note: ch.note?.text ?? null, ...(on?.lat != null && on?.lon != null ? { lat: on.lat, lon: on.lon, accuracy_m: 10 } : {}) });
    } else {
      deps.tx(() => completeInternal(c, q.wo(wo.id)!));
    }
    return { ok: true, message: spec.id === 'WS-INSTALL-ONT' ? 'Наряд выполнен. Монтаж подтверждён в OSS: порт занят, ONT установлен, услуга ждёт активации.' : 'Наряд выполнен.', work_order: view(wo.id) };
  }

  /* ───────────── Руководитель полевой службы ───────────── */
  function lead(ctx: Ctx, woId: string, a: { action: 'assign' | 'reassign' | 'hold' | 'auto' | 'resume' | 'tomorrow'; installer_id?: string; start?: string; reason?: string }) {
    return deps.tx(() => {
      const wo = q.wo(woId) ?? fail('ELEMENT_NOT_FOUND', `Наряд ${woId} не найден.`);
      if (!ACTIVE.includes(wo.state)) fail('VALIDATION_ERROR', `Наряд ${wo.id} уже «${WO_STATE_RU[wo.state]}».`);
      const work = q.works(wo.id)[0];
      const spec = q.spec(work.spec_id)!;
      if (a.action === 'hold') {
        if (!String(a.reason ?? '').trim()) fail('VALIDATION_ERROR', 'Укажите причину: абонент перенёс, нет материалов, нет доступа…');
        db.prepare(`UPDATE wfm_works SET state = 'held' WHERE id = ?`).run(work.id);
        setState(ctx, wo, 'held', a.reason);
        return { ok: true, message: `${wo.id} отложен.` };
      }
      if (a.action === 'tomorrow') {
        // «Перенести на завтра»: автоназначение с завтрашнего утра (09:00); визиты абонентов на точное время так не переносятся — их время меняет CRM.
        const apt = q.apt(wo.id);
        if (apt && apt.status === 'confirmed') fail('VALIDATION_ERROR', `У ${wo.id} визит на точное время — новое время согласует CRM с абонентом.`);
        const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0);
        const r = autoAssign(ctx, wo.id, { from: t.toISOString(), reason: 'перенесено на завтра' });
        return { ok: true, message: r ? `${wo.id}: назначен ${r.installer_name}, ${fmtLocal(r.start)}.` : `${wo.id}: свободного монтажника нет и в ближайшие дни — наряд ждёт.` };
      }
      if (a.action === 'auto' || a.action === 'resume') {
        const r = autoAssign(ctx, wo.id, { reason: 'возврат в автоназначение', start: a.start ?? null });
        return { ok: true, message: r ? `Назначен автоматически: ${r.installer_name}, ${fmtLocal(r.start)}.` : 'Свободного монтажника нет — наряд ждёт.' };
      }
      // Вручную: конкретный монтажник; время — то же время визита (визиты абонентов не сдвигаются) или указанное.
      const inst = q.installer(String(a.installer_id ?? '')) ?? fail('INSTALLER_NOT_FOUND', 'Выберите монтажника.');
      if (!q.skills(inst.id).some((s) => s.skill_code === spec.skill)) fail('VALIDATION_ERROR', `У ${short(inst.name)} нет навыка «${spec.skill}».`);
      const apt = q.apt(wo.id);
      const start = a.start ?? (apt && apt.status !== 'cancelled' ? apt.start_at : null)
        ?? searchTimeSlot({ spec_id: spec.id, address_id: wo.address_id, excludeWorkId: work.id }).slots.find((s) => s.installer_id === inst.id)?.start
        ?? fail('VALIDATION_ERROR', `У ${short(inst.name)} нет свободного времени в ближайшие 3 дня.`);
      const end = addMin(start, spec.standard_duration_min);
      if (!freeAt(inst.id, Date.parse(start), Date.parse(end), work.id)) fail('VALIDATION_ERROR', `${short(inst.name)} занят в ${fmtLocal(start)} (или вне смены).`);
      for (const x of q.asgAll(work.id).filter((x) => !['cancelled', 'rejected', 'completed'].includes(x.state))) {
        db.prepare(`UPDATE wfm_assignments SET state = 'cancelled', reason = ? WHERE id = ?`).run(a.reason ?? 'переназначено вручную', x.id);
      }
      const asgId = `ASG-${wo.id.slice(3)}-${q.asgAll(work.id).length + 1}`;
      db.prepare(`INSERT INTO wfm_assignments(id, work_id, installer_id, skill_type, description, start_at, end_at, state, method, reason, created_at) VALUES(?,?,?,?,?,?,?, 'acknowledged', 'manual', ?, ?)`)
        .run(asgId, work.id, inst.id, spec.skill, `${spec.name}: ${short(inst.name)}`, start, end, a.reason ?? 'назначено вручную', nowIso());
      upsertAppointment(ctx, wo, spec, start, end);
      const ch = J<WorkChar>(work.characteristic, {});
      ch.needs_pickup = spec.id === 'WS-INSTALL-ONT' && !hasOntForOrder(inst.id, wo.order_id);
      ch.stages = {};
      db.prepare(`UPDATE wfm_works SET state = 'acknowledged', characteristic = ? WHERE id = ?`).run(JSON.stringify(ch), work.id);
      db.prepare(`UPDATE wfm_work_orders SET requested_start_date = ?, expected_completion_date = ? WHERE id = ?`).run(start, end, wo.id);
      setState(ctx, q.wo(wo.id)!, 'acknowledged', `Назначен вручную: ${short(inst.name)}`);
      deps.logEvent(ctx, { action: 'wo_assigned', order_id: wo.order_id, summary: `${wo.id}: назначен ${short(inst.name)} на ${fmtLocal(start)} (вручную).`, data: { work_order: wo.id, installer: inst.id, start, method: 'manual' } });
      return { ok: true, message: `${wo.id}: назначен ${short(inst.name)}, ${fmtLocal(start)}.` };
    });
  }

  /* ───────────── Угроза срыва (eTOM 1.5.5.5.5) — считается на лету ───────────── */
  function jeopardyOf(wo: WoRow, ch: WorkChar, apt: AptRow | undefined, now = Date.now()) {
    if (!['acknowledged', 'inProgress'].includes(wo.state)) return null;
    if (apt && apt.status === 'confirmed') {
      const s = Date.parse(apt.start_at);
      if (now >= s && !ch.stages?.onsite) return { code: 'late', text: `Визит ${fmtLocal(apt.start_at)}, монтажник не на месте` };
      if (now >= s - RULES.enrouteBeforeMin * 60_000 && !ch.stages?.enroute) return { code: 'not_enroute', text: `Визит ${fmtLocal(apt.start_at)}, монтажник не выехал за ${RULES.enrouteBeforeMin} мин` };
    }
    if (wo.requested_completion_date && now > Date.parse(wo.requested_completion_date)) return { code: 'overdue', text: 'Просрочен срок по SLA' };
    return null;
  }

  /* ───────────── Представления ───────────── */
  function view(woId: string) {
    const wo = q.wo(woId) ?? fail('ELEMENT_NOT_FOUND', `Наряд ${woId} не найден.`);
    const work = q.works(wo.id)[0];
    const spec = q.spec(work.spec_id)!;
    const ch = J<WorkChar>(work.characteristic, {});
    const asg = q.asg(work.id);
    const inst = asg ? q.installer(asg.installer_id) : undefined;
    const apt = q.apt(wo.id);
    const addr = wo.address_id ? q.address(wo.address_id) : undefined;
    const order = wo.order_id ? q.order(wo.order_id) : undefined;
    const port = wo.order_id ? q.portOfOrder(wo.order_id) : undefined;
    const box = port ? db.prepare('SELECT id, name FROM boxes WHERE id = ?').get(port.box_id) as { id: string; name: string } : undefined;
    const ont = wo.order_id ? db.prepare(`SELECT serial, status, installer_id FROM terminals WHERE order_id = ? AND kind = 'ONT' ORDER BY updated_at DESC LIMIT 1`).get(wo.order_id) as { serial: string; status: string; installer_id: string | null } | undefined : undefined;
    const norm = J<Record<string, number>>(spec.material_norm, {});
    const jeo = jeopardyOf(wo, ch, apt);
    return {
      id: wo.id, category: wo.category, description: wo.description, state: wo.state, state_label: WO_STATE_RU[wo.state], state_reason: wo.state_reason, priority: wo.priority,
      order_date: wo.order_date, requested_start_date: wo.requested_start_date, requested_completion_date: wo.requested_completion_date, completion_date: wo.completion_date,
      cancellation_reason: wo.cancellation_reason,
      order_id: wo.order_id, customer: wo.customer, contact: wo.contact, apartment: order?.apartment ?? null,
      address: addr ? { id: addr.id, name: addr.name, lat: addr.lat, lon: addr.lon } : null,
      port: port ? { id: port.id, number: port.number, box: box?.name ?? port.box_id, state: port.state } : null,
      ont: ont ?? null,
      spec: { id: spec.id, name: spec.name, skill: spec.skill, duration_min: spec.standard_duration_min, appointment: !!spec.is_appointment_required, norm },
      work: { id: work.id, state: work.state, percentage_complete: work.percentage_complete, planned_duration: work.planned_duration, actual_duration: work.actual_duration },
      assignment: asg ? { id: asg.id, installer_id: asg.installer_id, installer_name: short(inst?.name), state: asg.state, method: asg.method, reason: asg.reason, start: asg.start_at, end: asg.end_at } : null,
      appointment: apt ? { id: apt.id, start: apt.start_at, end: apt.end_at, status: apt.status, status_label: APT_STATUS_RU[apt.status], note: apt.note } : null,
      characteristic: ch,
      required: requiredOf(spec).map((k) => ({ key: k, label: CLOSE_RU[k], done: !missingOf(spec, ch).includes(k) })),
      jeopardy: jeo,
      off_zone: ch.stages?.onsite?.in_zone === false,
      overuse: ch.materials?.overuse ?? [],
    };
  }
  function materialsOf(installerId: string) {
    const rows = db.prepare(`SELECT m.id, m.name, m.unit, m.min_on_hand, coalesce(s.quantity, 0) qty FROM wfm_materials m
      LEFT JOIN wfm_material_stock s ON s.material_id = m.id AND s.installer_id = ? ORDER BY m.id`).all(installerId) as Array<{ id: string; name: string; unit: string; min_on_hand: number; qty: number }>;
    const onts = db.prepare(`SELECT serial, order_id FROM terminals WHERE installer_id = ? AND status = 'issued' ORDER BY serial`).all(installerId) as Array<{ serial: string; order_id: string | null }>;
    const ret = db.prepare(`SELECT serial, order_id, status FROM terminals WHERE installer_id = ? AND status IN ('return_pending','removed') ORDER BY serial`).all(installerId) as Array<{ serial: string; order_id: string | null; status: string }>;
    return { installer_id: installerId, onts, to_return: ret, items: rows.map((r) => ({ ...r, low: r.qty < r.min_on_hand })) };
  }
  function listWorkOrders(filter: { installer_id?: string; day?: string } = {}) {
    const rows = db.prepare(`SELECT * FROM wfm_work_orders ORDER BY coalesce(requested_start_date, order_date)`).all() as unknown as WoRow[];
    return rows.map((r) => view(r.id)).filter((v) => !filter.installer_id || v.assignment?.installer_id === filter.installer_id);
  }
  function myDay(installerId: string) {
    const all = listWorkOrders({ installer_id: installerId });
    const d0 = LOCAL_DAY(nowIso()).getTime(), d1 = d0 + 86_400_000;
    const inDay = (v: ReturnType<typeof view>) => { const s = Date.parse(v.assignment?.start ?? v.requested_start_date ?? v.order_date); return s >= d0 && s < d1; };
    const today = all.filter((v) => inDay(v) && !['cancelled', 'rejected'].includes(v.state));
    const upcoming = all.filter((v) => !inDay(v) && Date.parse(v.assignment?.start ?? '0') >= d1 && ACTIVE.includes(v.state));
    const inst = q.installer(installerId);
    return { installer: { id: installerId, name: short(inst?.name), phone: inst?.phone ?? null, skills: q.skills(installerId) }, today, upcoming, materials: materialsOf(installerId) };
  }
  function board() {
    const all = listWorkOrders();
    const d0 = LOCAL_DAY(nowIso()).getTime(), d1 = d0 + 86_400_000;
    const todays = all.filter((v) => { const s = Date.parse(v.assignment?.start ?? v.requested_start_date ?? v.order_date); return s >= d0 && s < d1; });
    const exceptions = all.filter((v) => ACTIVE.includes(v.state) && (v.state === 'pending' || v.state === 'held' || v.jeopardy || v.off_zone))
      .concat(all.filter((v) => (v.state === 'failed' && Date.parse(v.completion_date ?? '0') >= d0) || (v.overuse.length && Date.parse(v.completion_date ?? '0') >= d0)))
      .map((v) => {
        const kind = v.state === 'pending' ? 'not_assigned' : v.state === 'held' ? 'held' : v.state === 'failed' ? 'failed' : v.jeopardy ? 'risk' : v.off_zone ? 'off_zone' : 'overuse';
        let proposal: { installer_id: string; installer_name: string; start: string; end: string; skill: string; level: string; load_min: number; ont_on_hands: number; km: number | null;
          same_time: boolean; replaces: string | null; others: number } | null = null;
        let blocked: Array<{ name: string; why: string; until: string | null }> = [];
        if (kind === 'risk' || kind === 'not_assigned') {
          const work = q.works(v.id)[0];
          const exact = kind === 'risk' ? v.appointment?.start ?? null : null;
          const { slots } = searchTimeSlot({ spec_id: v.spec.id, address_id: v.address?.id, exact, excludeWorkId: work.id });
          const pool = slots.filter((x) => x.installer_id !== v.assignment?.installer_id);
          const s = pool[0];
          if (s) {
            const sk = q.skills(s.installer_id).find((k) => k.skill_code === v.spec.skill);
            proposal = { installer_id: s.installer_id, installer_name: s.installer_name, start: s.start, end: s.end, skill: sk?.skill_name ?? v.spec.skill,
              level: sk?.evaluated_level ?? 'regular', load_min: s.load_min, ont_on_hands: s.ont_on_hands, km: s.km, same_time: !!exact,
              replaces: v.assignment?.installer_name ?? null, others: new Set(pool.filter((x) => x.start === s.start).map((x) => x.installer_id)).size - 1 };
          } else {
            // Почему некого: у кого есть навык и что мешает
            blocked = candidates(v.spec.skill).filter((p) => p.id !== v.assignment?.installer_id).map((p) => {
              const off = shiftsOf(p.id).find((x) => !['shift', 'duty'].includes(x.type) && Date.parse(x.end_at) > Date.now());
              return { name: short(p.name), why: off ? off.type : 'busy', until: off?.end_at ?? null };
            });
          }
        }
        return { kind, wo: v, proposal, blocked, skill_name: SKILL_RU[v.spec.skill] ?? v.spec.skill };
      });
    const crew = q.installers().map((i) => {
      const own = all.filter((v) => v.assignment?.installer_id === i.id);
      const day = own.filter((v) => { const s = Date.parse(v.assignment?.start ?? '0'); return s >= d0 && s < d1 && !['cancelled', 'rejected'].includes(v.state); });
      const sh = shiftsOf(i.id).filter((s) => Date.parse(s.start_at) < d1 && Date.parse(s.end_at) > d0);
      const last = db.prepare(`SELECT * FROM wfm_geo_marks WHERE installer_id = ? ORDER BY id DESC LIMIT 1`).get(i.id) as { at: string; event: string; work_id: string; distance_m: number | null } | undefined;
      const now = own.find((v) => v.state === 'inProgress');
      const shiftMin = sh.filter((s) => s.type === 'shift' || s.type === 'duty').reduce((a, s) => a + (Math.min(Date.parse(s.end_at), d1) - Math.max(Date.parse(s.start_at), d0)) / 60_000, 0);
      const busy = day.reduce((a, v) => a + (Date.parse(v.assignment!.end!) - Date.parse(v.assignment!.start!)) / 60_000, 0);
      // Где сейчас (макет «Монтажники сегодня»): на месте · адрес / в пути · наряд / работа / свободен до … / отсутствует до …
      const tNow = Date.now();
      const off = sh.find((s) => !['shift', 'duty'].includes(s.type) && Date.parse(s.start_at) <= tNow && Date.parse(s.end_at) > tNow);
      const inShift = sh.find((s) => (s.type === 'shift' || s.type === 'duty') && Date.parse(s.start_at) <= tNow && Date.parse(s.end_at) > tNow);
      const active = own.find((v) => v.state === 'inProgress') ?? own.find((v) => v.state === 'acknowledged' && v.characteristic.stages?.enroute && !v.characteristic.stages?.finished);
      const nextBlk = day.filter((v) => ACTIVE.includes(v.state) && Date.parse(v.assignment!.start!) > tNow).sort((a, b) => a.assignment!.start!.localeCompare(b.assignment!.start!))[0];
      const status = off ? { code: off.type, until: off.end_at, wo: null as string | null, address: null as string | null }
        : active ? { code: active.characteristic.stages?.onsite ? 'onsite' : 'enroute', until: null, wo: active.id, address: active.address?.name ?? null }
        : inShift ? { code: 'free', until: nextBlk?.assignment?.start ?? inShift.end_at, wo: null, address: null }
        : { code: 'off_shift', until: null, wo: null, address: null };
      return { id: i.id, name: short(i.name), phone: i.phone, skills: q.skills(i.id), shifts: sh, absent: sh.find((s) => !['shift', 'duty'].includes(s.type))?.type ?? null,
        load_pct: shiftMin ? Math.round((busy / shiftMin) * 100) : 0, now: now ? { id: now.id, category: now.category, address: now.address?.name ?? null } : null,
        last_mark: last ?? null, status, blocks: day.map((v) => ({ id: v.id, spec: v.spec.id, name: v.spec.name, start: v.assignment!.start, end: v.assignment!.end, state: v.state })),
        materials: materialsOf(i.id) };
    });
    const stats = {
      today: todays.filter((v) => !['cancelled', 'rejected'].includes(v.state)).length,
      in_work: all.filter((v) => v.state === 'inProgress').length,
      not_assigned: all.filter((v) => v.state === 'pending').length,
      risk: exceptions.filter((e) => e.kind === 'risk').length,
      done_today: todays.filter((v) => v.state === 'completed').length,
    };
    return { generated_at: nowIso(), stats, exceptions, crew, all, specs: specs() };
  }
  function specs() {
    return (db.prepare('SELECT * FROM wfm_work_specs ORDER BY priority, id').all() as unknown as Spec[]).map((s) => ({ id: s.id, name: s.name, description: s.description,
      appointment: !!s.is_appointment_required, duration_min: s.standard_duration_min, skill: s.skill, sla_hours: s.sla_hours,
      required: J<CloseItem[]>(s.required_close, []).map((k) => CLOSE_RU[k]), norm: J<Record<string, number>>(s.material_norm, {}) }));
  }

  /* ───────────── TMF697 / TMF646 представления ───────────── */
  const BASE697 = '/tmf-api/workOrderManagement/v4';
  const BASE646 = '/tmf-api/appointment/v4';
  function tmfWorkOrder(id: string) {
    const v = view(id);
    const notes = J<Array<{ text: string; date: string }>>(q.wo(id)!.note, []);
    return {
      id: v.id, href: `${BASE697}/workOrder/${v.id}`, '@type': 'WorkOrder', category: v.category, description: v.description, state: v.state, priority: v.priority,
      orderDate: v.order_date, requestedStartDate: v.requested_start_date ?? undefined, requestedCompletionDate: v.requested_completion_date ?? undefined,
      expectedCompletionDate: q.wo(id)!.expected_completion_date ?? undefined, startDate: q.wo(id)!.start_date ?? undefined, completionDate: v.completion_date ?? undefined,
      stateChangeDate: q.wo(id)!.state_change_date, cancellationReason: v.cancellation_reason ?? undefined,
      place: v.address ? [{ id: v.address.id, '@referredType': 'GeographicAddress', role: 'workPlace' }] : [],
      appointment: v.appointment ? [{ id: v.appointment.id, href: `${BASE646}/appointment/${v.appointment.id}`, '@referredType': 'Appointment' }] : [],
      relatedEntity: [
        ...(v.order_id ? [{ id: v.order_id, '@referredType': 'ServiceOrder', role: 'origin' }] : []),
        ...(v.port ? [{ id: v.port.id, '@referredType': 'PhysicalPort', role: 'resource' }] : []),
        ...(v.ont ? [{ id: v.ont.serial, '@referredType': 'PhysicalResource', role: 'resource' }] : []),
      ],
      relatedParty: [
        ...(v.customer ? [{ id: v.order_id ?? v.id, name: v.customer, role: 'customer', '@referredType': 'Individual' }] : []),
        ...(v.assignment ? [{ id: v.assignment.installer_id, name: v.assignment.installer_name, role: 'performer', '@referredType': 'Individual' }] : []),
      ],
      note: notes,
      workOrderItem: [{ id: '1', action: 'add', state: v.work.state,
        work: { id: v.work.id, '@type': 'Work', state: v.work.state, workSpecification: { id: v.spec.id, name: v.spec.name, '@referredType': 'WorkSpecification' },
          plannedDuration: { amount: v.work.planned_duration, units: 'minutes' }, actualDuration: v.work.actual_duration != null ? { amount: v.work.actual_duration, units: 'minutes' } : undefined,
          percentageComplete: v.work.percentage_complete,
          workforceEmployeeAssignment: v.assignment ? [{ id: v.assignment.id, description: `${v.spec.name}: ${v.assignment.installer_name}`, state: v.assignment.state,
            workforceEmployee: { id: v.assignment.installer_id, name: v.assignment.installer_name, '@referredType': 'Individual' }, skillType: v.spec.skill,
            timeSlot: { validFor: { startDateTime: v.assignment.start, endDateTime: v.assignment.end } } }] : [],
          workCharacteristic: Object.entries(v.characteristic).filter(([k]) => k !== 'needs_pickup').map(([name, value]) => ({ name, value, valueType: 'object' })) },
      }],
    };
  }
  function tmfAppointment(id: string) {
    const a = q.aptById(id) ?? fail('ELEMENT_NOT_FOUND', `Визит ${id} не найден.`);
    const wo = q.wo(a.work_order_id)!;
    const v = view(wo.id);
    return {
      id: a.id, href: `${BASE646}/appointment/${a.id}`, '@type': 'Appointment', category: a.category, description: wo.description, externalId: wo.order_id ?? undefined,
      status: a.status, validFor: { startDateTime: a.start_at, endDateTime: a.end_at }, creationDate: a.creation_date, lastUpdate: a.last_update,
      relatedPlace: v.address ? { id: v.address.id, '@referredType': 'GeographicAddress', role: 'interventionAddress' } : undefined,
      relatedParty: [
        ...(wo.customer ? [{ id: wo.order_id ?? wo.id, name: wo.customer, role: 'customer', '@referredType': 'Individual' }] : []),
        ...(v.assignment ? [{ id: v.assignment.installer_id, name: v.assignment.installer_name, role: 'performer', '@referredType': 'Individual' }] : []),
      ],
      relatedEntity: [{ id: wo.id, href: `${BASE697}/workOrder/${wo.id}`, '@referredType': 'WorkOrder', role: 'workOrder' }],
      contactMedium: wo.contact ? [{ mediumType: 'phone', characteristic: { phoneNumber: wo.contact } }] : [],
      note: a.note ? [{ text: a.note }] : [],
    };
  }

  /* ───────────── Склад: выдача расходников монтажнику ───────────── */
  function issueMaterials(ctx: Ctx, installerId: string, items: Record<string, number>) {
    return deps.tx(() => {
      const inst = q.installer(installerId) ?? fail('INSTALLER_NOT_FOUND', `Монтажник ${installerId} не найден.`);
      const at = nowIso();
      const done: string[] = [];
      for (const [mat, qty0] of Object.entries(items)) {
        const qty = Number(qty0);
        if (!(qty > 0)) continue;
        const m = db.prepare('SELECT * FROM wfm_materials WHERE id = ?').get(mat) as { id: string; name: string; unit: string } | undefined;
        if (!m) fail('VALIDATION_ERROR', `Материал ${mat} не найден в каталоге.`);
        db.prepare(`INSERT INTO wfm_material_stock(installer_id, material_id, quantity) VALUES(?,?,0) ON CONFLICT DO NOTHING`).run(inst.id, mat);
        db.prepare(`UPDATE wfm_material_stock SET quantity = quantity + ? WHERE installer_id = ? AND material_id = ?`).run(qty, inst.id, mat);
        db.prepare(`INSERT INTO wfm_material_moves(at, installer_id, material_id, delta, actor) VALUES(?,?,?,?,?)`).run(at, inst.id, mat, qty, ctx.actor ?? null);
        done.push(`${m!.name} ${qty} ${m!.unit}`);
      }
      if (!done.length) fail('VALIDATION_ERROR', 'Укажите количество.');
      deps.logEvent(ctx, { action: 'materials_issued', summary: `Выдано монтажнику ${short(inst.name)}: ${done.join(', ')}.`, data: { installer: inst.id, items } });
      return { ok: true, message: `Выдано: ${done.join(', ')}.` };
    });
  }

  return { hooks, createWorkOrder, autoAssign, searchTimeSlot, tmfSearchTimeSlot, act, complete, lead, view, myDay, board, listWorkOrders, materialsOf, specs,
    tmfWorkOrder, tmfAppointment, issueMaterials, q };
}
export type Wfm = ReturnType<typeof createWfm>;
