/**
 * Техучёт OSS по пакету (бриф 03 разд. 4–6, 12; процессы 05, 07, 12; BPMN 07, 12; лист «Тех. учёт» таблицы правил):
 *
 *   Каталог ресурсов (TMF634 ResourceSpecification) — единственное ручное действие инженера сети с данными сети (правило 1).
 *     Типы узла 1-го каскада (ОРШ, ОМСп, ОПСп, ОМр) — записи каталога; новый тип = новая запись, модель и экраны не меняются.
 *   Слой ресурса (TMF639 v4.0.0) поверх существующих таблиц сети: связи resourceRelationship («подключён к» = connectedTo,
 *     «находится в» = isContainedIn) и состояния administrativeState / resourceStatus / operationalState, startOperatingDate,
 *     endOperatingDate, resourceVersion. Таблицы olts / splitters / boxes / structures не меняются: связи из них выводятся,
 *     новые звенья (из проекта и исполнительной) живут в слое. Цепочка строится по связям — число каскадов не ограничено.
 *   Ввод (правила 24–25, BPMN 12): принято по документам → locked + standby; приёмочные измерения (TMF653, оптический уровень
 *     −27…−8 дБм — норма из брифа, «подтвердить инженерам») → unlocked + enable + available. Не прошло — остаётся locked, заказ failed.
 *   Вывод (правило 26): shutdown, затем endOperatingDate; причина (неисправен / заменён модернизацией / списан) — характеристика;
 *     запись не удаляется. Вывод с влиянием на услуги — только с согласованными плановыми работами (правило 62).
 *   Заказ на ресурс (TMF652 v4.0.0): ввод, замена, модернизация, вывод, обновление прошивки; action add / modify / no_change / delete;
 *     state — набор TMF641; priority 0 (высший) … 4.
 *   Плановые работы (TMF655 v4.0.0 ChangeRequest): работы с перерывом связи — только 02:00–06:00, уведомление абонентов за 24 часа
 *     (событие в CRM, TMF681 — на стороне CRM); без перерыва — в любое время, без уведомления (правила 59–62).
 *   Ложный аларм: аларм на ресурсе под плановыми работами (inProgress) → plannedOutageIndicator = OutOfService (правило 54).
 */
import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { nowIso } from './db.ts';
import { fail } from './errors.ts';
import type { Ctx } from './service.ts';

/* ═══════════════ Таблицы слоя (создаются здесь, в schema.sql — ссылка) ═══════════════ */
export const OPS_SCHEMA = `
CREATE TABLE IF NOT EXISTS ops_catalog (              -- TMF634 ResourceSpecification, заводит инженер сети
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, category TEXT NOT NULL, version TEXT NOT NULL DEFAULT '1',
  lifecycle_status TEXT NOT NULL, vendor TEXT, model TEXT, part TEXT, sku TEXT, port_count INTEGER,
  node_role TEXT, badge TEXT, characteristics TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at TEXT NOT NULL, last_update TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ops_resources (            -- TMF639: ресурсы из документов и состояния любых ресурсов
  id TEXT PRIMARY KEY, name TEXT NOT NULL, spec_id TEXT, legacy INTEGER NOT NULL DEFAULT 0,
  lifecycle TEXT NOT NULL DEFAULT 'built',             -- planned (проект) | built (исполнительная)
  resource_status TEXT, administrative_state TEXT, operational_state TEXT, usage_state TEXT, resource_version TEXT,
  start_operating_date TEXT, end_operating_date TEXT, exit_reason TEXT, site TEXT, coverage TEXT NOT NULL DEFAULT '[]',
  source TEXT, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ops_relationships (        -- TMF639 resourceRelationship
  resource_id TEXT NOT NULL, related_id TEXT NOT NULL, relationship_type TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (resource_id, relationship_type, related_id));
CREATE INDEX IF NOT EXISTS ix_ops_rel_related ON ops_relationships(related_id, relationship_type);
CREATE TABLE IF NOT EXISTS ops_acceptance (           -- приёмочные измерения (TMF653 testMeasure + thresholdRule)
  id TEXT PRIMARY KEY, resource_id TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, unit TEXT NOT NULL, lower REAL, upper REAL,
  result TEXT NOT NULL, violation TEXT, actor TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ops_resource_orders (      -- TMF652 ResourceOrder v4.0.0
  id TEXT PRIMARY KEY, order_type TEXT NOT NULL, name TEXT, description TEXT, state TEXT NOT NULL, state_reason TEXT, priority INTEGER,
  order_date TEXT NOT NULL, start_date TEXT, requested_start_date TEXT, requested_completion_date TEXT, completion_date TEXT,
  cancellation_date TEXT, cancellation_reason TEXT, external_reference TEXT NOT NULL DEFAULT '[]', items TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '[]', created_by TEXT, last_update TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ops_change_requests (      -- TMF655 ChangeRequest v4.0.0 (плановые работы)
  id TEXT PRIMARY KEY, description TEXT NOT NULL, request_type TEXT NOT NULL, status TEXT NOT NULL, status_change_date TEXT NOT NULL,
  status_change_reason TEXT, priority TEXT, impact TEXT NOT NULL, risk TEXT, planned_start TEXT NOT NULL, planned_end TEXT NOT NULL,
  actual_start TEXT, actual_end TEXT, completion_date TEXT, request_date TEXT NOT NULL, target_entity TEXT NOT NULL, impact_entity TEXT NOT NULL DEFAULT '[]',
  notice_at TEXT, resource_order_id TEXT, work_log TEXT NOT NULL DEFAULT '[]', created_by TEXT);
CREATE TABLE IF NOT EXISTS ops_trouble_tickets (      -- TMF621 TroubleTicket из CRM (события), связь с ServiceProblem
  ticket_id TEXT PRIMARY KEY, problem_id TEXT, status TEXT, description TEXT, related TEXT NOT NULL DEFAULT '[]', duplicate INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ops_alarm_outage (         -- TMF642 plannedOutageIndicator (в таблице alarms поля нет)
  alarm_id TEXT PRIMARY KEY, planned_outage_indicator TEXT NOT NULL, change_request_id TEXT);
`;
export const OPS_TABLES = ['ops_alarm_outage', 'ops_trouble_tickets', 'ops_change_requests', 'ops_resource_orders', 'ops_acceptance', 'ops_relationships', 'ops_resources', 'ops_catalog'];
export const ensureOpsSchema = (db: Db) => db.exec(OPS_SCHEMA);

/** События слоя в шину — дополняют EVENT_MAP сервиса (outbox пишется в той же транзакции, что и журнал). */
export const OPS_EVENTS: Record<string, { type: string; topic: string; api: string; entity: string }> = {
  document_uploaded: { type: 'ResourceAttributeValueChangeEvent', topic: 'dalacom.resource.inventory', api: 'TMF639', entity: 'resource' },
  discrepancy_resolved: { type: 'ResourceAttributeValueChangeEvent', topic: 'dalacom.resource.inventory', api: 'TMF639', entity: 'resource' },
  catalog_changed: { type: 'ResourceSpecificationCreateEvent', topic: 'dalacom.resource.inventory', api: 'TMF634', entity: 'resourceSpecification' },
  resource_state_changed: { type: 'ResourceStateChangeEvent', topic: 'dalacom.resource.inventory', api: 'TMF639', entity: 'resource' },
  acceptance_measured: { type: 'ResourceAttributeValueChangeEvent', topic: 'dalacom.resource.inventory', api: 'TMF639', entity: 'resource' },
  resource_order_created: { type: 'ResourceOrderCreateEvent', topic: 'dalacom.resource.inventory', api: 'TMF652', entity: 'resourceOrder' },
  resource_order_state_changed: { type: 'ResourceOrderStateChangeEvent', topic: 'dalacom.resource.inventory', api: 'TMF652', entity: 'resourceOrder' },
  change_request_created: { type: 'ChangeRequestCreateEvent', topic: 'dalacom.resource.inventory', api: 'TMF655', entity: 'changeRequest' },
  change_request_state_changed: { type: 'ChangeRequestStateChangeEvent', topic: 'dalacom.resource.inventory', api: 'TMF655', entity: 'changeRequest' },
  // CRM подписан на проблемы услуг: по этим событиям CRM сам отправляет абонентам CommunicationMessage (TMF681)
  change_customer_notice: { type: 'ChangeRequestAttributeValueChangeEvent', topic: 'dalacom.service.problem', api: 'TMF655', entity: 'changeRequest' },
  problem_customer_notice: { type: 'ServiceProblemAttributeValueChangeEvent', topic: 'dalacom.service.problem', api: 'TMF656', entity: 'serviceProblem' },
  trouble_ticket_linked: { type: 'ServiceProblemAttributeValueChangeEvent', topic: 'dalacom.service.problem', api: 'TMF656', entity: 'serviceProblem' },
};

type LogEvent = (ctx: Ctx, e: { action: string; order_id?: string | null; ont_serial?: string | null; port_id?: string | null; summary: string; data?: Record<string, unknown>;
  entity?: Record<string, unknown>; at?: string; source?: string | null }) => void;
export interface TechAccDeps {
  logEvent: LogEvent;
  tx: <T>(fn: () => T) => T;
  normalizePortId: (raw: string) => string;
}

const J = <T>(s: string | null | undefined, d: T): T => { try { return s ? JSON.parse(s) as T : d; } catch { return d; } };
const KZ_OFFSET_MIN = 5 * 60;   // Казахстан: единое время UTC+5 (окно 02:00–06:00 — местное)
const localMin = (iso: string) => { const d = new Date(Date.parse(iso) + KZ_OFFSET_MIN * 60_000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const localDay = (iso: string) => new Date(Date.parse(iso) + KZ_OFFSET_MIN * 60_000).toISOString().slice(0, 10);

/** SID-классы для поля category каталога (файл 12, табл. «Модель данных»). */
export const SPEC_CATEGORIES = ['Equipment', 'EquipmentHolder', 'Card', 'PhysicalPort', 'PhysicalLink', 'Cable', 'LogicalResource'];
/** Норма приёмочного измерения оптического уровня (бриф 03 разд. 10: conformanceTargetLower −27, Upper −8 дБм). */
export const ACCEPTANCE_RULE = { metric: 'opticalLevel', unit: 'dBm', lower: -27, upper: -8 } as const;
/** Причины вывода (бриф 03 «Расширения»; правило 26). */
export const EXIT_REASONS = ['неисправен', 'заменён модернизацией', 'списан'];
/** Виды заказа на ресурс (бриф 03 разд. 6: orderType) и допустимые действия позиций (TMF652 v4.0.0). */
export const RO_TYPES: Record<string, { name: string; actions: string[] }> = {
  commissioning: { name: 'Ввод в эксплуатацию', actions: ['add'] },
  replacement: { name: 'Замена неисправного', actions: ['add', 'delete'] },
  modernization: { name: 'Модернизация', actions: ['add', 'delete'] },
  decommissioning: { name: 'Вывод', actions: ['delete'] },
  firmware: { name: 'Обновление прошивки', actions: ['modify'] },
};
export const RO_STATE_RU: Record<string, string> = { acknowledged: 'Принят', inProgress: 'В работе', completed: 'Выполнен', rejected: 'Отклонён', pending: 'Ожидает начала',
  held: 'Приостановлен', failed: 'Сбой', partial: 'Частично выполнен', cancelled: 'Отменён' };
export const CR_STATUS_RU: Record<string, string> = { acknowledged: 'Принят', requestForAuthorization: 'Запрошено разрешение', waitForApproval: 'Ожидает согласования',
  approved: 'Согласовано', scheduled: 'Запланировано', inProgress: 'Выполняется', completed: 'Завершено', failed: 'Сбой', fallbackExecution: 'Откат',
  postImplementationReview: 'Разбор после работ', cancelled: 'Отменено', rejected: 'Отклонено' };
const CR_ACTIVE = ['acknowledged', 'requestForAuthorization', 'waitForApproval', 'approved', 'scheduled', 'inProgress', 'fallbackExecution'];

type Spec = { id: string; name: string; description: string | null; category: string; version: string; lifecycle_status: string; vendor: string | null; model: string | null;
  part: string | null; sku: string | null; port_count: number | null; node_role: string | null; badge: string | null; characteristics: string; created_by: string | null; created_at: string; last_update: string };
type Res = { id: string; name: string; spec_id: string | null; legacy: number; lifecycle: string; resource_status: string | null; administrative_state: string | null;
  operational_state: string | null; usage_state: string | null; resource_version: string | null; start_operating_date: string | null; end_operating_date: string | null;
  exit_reason: string | null; site: string | null; coverage: string; source: string | null; updated_at: string };
type Ro = { id: string; order_type: string; name: string | null; description: string | null; state: string; state_reason: string | null; priority: number | null; order_date: string;
  start_date: string | null; requested_start_date: string | null; requested_completion_date: string | null; completion_date: string | null; cancellation_date: string | null;
  cancellation_reason: string | null; external_reference: string; items: string; note: string; created_by: string | null; last_update: string };
type RoItem = { id: string; action: string; state: string; resource: { id: string; name?: string }; resourceSpecification?: { id: string }; version?: string; reason?: string };
type Cr = { id: string; description: string; request_type: string; status: string; status_change_date: string; status_change_reason: string | null; priority: string | null;
  impact: string; risk: string | null; planned_start: string; planned_end: string; actual_start: string | null; actual_end: string | null; completion_date: string | null;
  request_date: string; target_entity: string; impact_entity: string; notice_at: string | null; resource_order_id: string | null; work_log: string; created_by: string | null };
export type Element = { id: string; name: string; kind: string; spec_id: string | null };

export function createTechAcc(db: Db, deps: TechAccDeps) {
  ensureOpsSchema(db);
  const nextId = (table: string, prefix: string, col = 'id') => {
    const max = (db.prepare(`SELECT ${col} id FROM ${table}`).all() as Array<{ id: string }>).map((r) => Number(/(\d+)$/.exec(r.id)?.[1] ?? 0)).reduce((a, b) => Math.max(a, b), 0);
    return `${prefix}-${String(max + 1).padStart(4, '0')}`;
  };

  /** Журнал + событие в шину. Действия слоя публикуются здесь (их нет в EVENT_MAP сервиса), остальные — сервисом. */
  function publish(ctx: Ctx, e: Parameters<LogEvent>[1]) {
    const at = e.at ?? nowIso();
    deps.logEvent(ctx, { ...e, at });
    const m = OPS_EVENTS[e.action];
    if (!m) return;
    const eventId = `EVT-${randomUUID()}`;
    const payload = {
      eventId, eventTime: at, eventType: m.type, '@type': m.type, correlationId: e.order_id ?? e.ont_serial ?? e.port_id ?? null,
      domain: 'DALACOM.TechnicalInventory', title: e.action, description: e.summary, priority: 'normal',
      reportingSystem: { id: 'dalacom-tech-accounting', name: 'DALACOM · Техучёт GPON и УТО' },
      source: { channel: ctx.channel, tool: ctx.tool ?? null, actor: ctx.actor ?? null, origin: e.source ?? null },
      api: m.api, event: { [m.entity]: { ...(e.entity ?? {}), ...(e.data ?? {}) } },
    };
    db.prepare(`INSERT INTO outbox(event_id, event_type, topic, msg_key, payload, created_at) VALUES(?,?,?,?,?,?)`)
      .run(eventId, m.type, m.topic, e.order_id ?? e.ont_serial ?? e.port_id ?? null, JSON.stringify(payload), at);
  }

  /* ═══════════════ Каталог (TMF634) ═══════════════ */
  const spec = (id: string) => db.prepare('SELECT * FROM ops_catalog WHERE id = ?').get(id) as Spec | undefined;
  const legacySpec = (id: string) => db.prepare('SELECT * FROM resource_specs WHERE id = ?').get(id) as { id: string; category: string; name: string; version: number; port_count: number | null; attrs: string } | undefined;
  const specExists = (id: string) => !!spec(id) || !!legacySpec(id);
  function catalog() {
    const own = (db.prepare('SELECT * FROM ops_catalog ORDER BY (node_role IS NULL), created_at, id').all() as unknown as Spec[]).map((s) => ({
      id: s.id, name: s.name, description: s.description, category: s.category, version: s.version, lifecycle_status: s.lifecycle_status, vendor: s.vendor, model: s.model,
      part: s.part, sku: s.sku, port_count: s.port_count, node_role: s.node_role, badge: s.badge, characteristics: J<Array<{ name: string; value: unknown }>>(s.characteristics, []),
      created_by: s.created_by, last_update: s.last_update, source: 'catalog' as const,
      instances: (db.prepare('SELECT count(*) n FROM ops_resources WHERE spec_id = ?').get(s.id) as { n: number }).n,
    }));
    const legacy = (db.prepare('SELECT * FROM resource_specs ORDER BY category, id').all() as Array<{ id: string; category: string; name: string; version: number; port_count: number | null; attrs: string }>)
      .map((s) => ({ id: s.id, name: s.name, description: null, category: s.category, version: String(s.version), lifecycle_status: 'active', vendor: null, model: null, part: null, sku: null,
        port_count: s.port_count, node_role: null, badge: null, characteristics: Object.entries(J<Record<string, unknown>>(s.attrs, {})).map(([name, value]) => ({ name, value })),
        created_by: null, last_update: null, source: 'seed' as const, instances: null }));
    return { node_types: own.filter((s) => s.node_role === 'firstCascadeNode'), specs: [...own, ...legacy], categories: SPEC_CATEGORIES };
  }
  function createSpec(ctx: Ctx, input: { name?: string; description?: string; category?: string; vendor?: string; model?: string; part?: string; sku?: string; port_count?: number | string | null;
    node_role?: boolean | string; badge?: string }) {
    return deps.tx(() => {
      const name = String(input.name ?? '').trim();
      if (!name) fail('VALIDATION_ERROR', 'Название типа обязательно (TMF634: name).');
      const category = String(input.category ?? '').trim();
      if (!SPEC_CATEGORIES.includes(category)) fail('VALIDATION_ERROR', `Класс: ${SPEC_CATEGORIES.join(', ')}.`);
      const dup = db.prepare(`SELECT id FROM ops_catalog WHERE lower(name) = lower(?) AND lifecycle_status = 'active'`).get(name) as { id: string } | undefined
        ?? db.prepare('SELECT id FROM resource_specs WHERE lower(name) = lower(?)').get(name) as { id: string } | undefined;
      if (dup) fail('VALIDATION_ERROR', `Тип «${name}» уже есть в каталоге: ${dup.id}.`, { id: dup.id });
      const isNode = input.node_role === true || input.node_role === 'firstCascadeNode' || input.node_role === 'true';
      const badge = String(input.badge ?? '').trim();
      if (isNode && !badge) fail('VALIDATION_ERROR', 'Для типа узла 1-го каскада укажите короткую метку (например, ОРШ) — она видна в атласе.');
      const pc = input.port_count == null || input.port_count === '' ? null : Number(input.port_count);
      if (pc != null && (!Number.isInteger(pc) || pc < 0 || pc > 1024)) fail('VALIDATION_ERROR', 'Число портов — целое от 0.');
      const id = nextId('ops_catalog', 'SPEC');
      const at = nowIso();
      const t = (v?: string) => (String(v ?? '').trim() || null);
      db.prepare(`INSERT INTO ops_catalog(id, name, description, category, version, lifecycle_status, vendor, model, part, sku, port_count, node_role, badge, characteristics, created_by, created_at, last_update)
        VALUES(?,?,?,?, '1', 'active', ?,?,?,?,?,?,?, '[]', ?,?,?)`)
        .run(id, name, t(input.description), category, t(input.vendor), t(input.model), t(input.part), t(input.sku), pc, isNode ? 'firstCascadeNode' : null, isNode ? badge : null, ctx.actor ?? null, at, at);
      publish(ctx, { action: 'catalog_changed', summary: `Каталог: новый тип ${id} «${name}»${isNode ? ` (узел 1-го каскада, метка ${badge})` : ''}.`,
        data: { spec: id }, entity: { resourceSpecification: { id, name, category, lifecycleStatus: 'active' } } });
      return { ok: true, id, message: `Тип ${id} «${name}» заведён в каталоге.` };
    });
  }
  function setSpecLifecycle(ctx: Ctx, id: string, status: string) {
    return deps.tx(() => {
      const s = spec(id) ?? fail('ELEMENT_NOT_FOUND', `Тип ${id} не найден в каталоге (типы из начальной загрузки не меняются).`);
      if (!['active', 'retired'].includes(status)) fail('VALIDATION_ERROR', 'lifecycleStatus: active | retired.');
      if (s.lifecycle_status === status) return { ok: true, idempotent: true, message: 'Без изменений.' };
      db.prepare('UPDATE ops_catalog SET lifecycle_status = ?, last_update = ? WHERE id = ?').run(status, nowIso(), id);
      publish(ctx, { action: 'catalog_changed', summary: `Каталог: ${id} «${s.name}» — ${status === 'retired' ? 'выведен из употребления' : 'снова активен'}.`,
        data: { spec: id, lifecycleStatus: status }, entity: { resourceSpecification: { id, lifecycleStatus: status } } });
      return { ok: true, message: `${id}: ${status === 'retired' ? 'выведен из употребления' : 'активен'}.` };
    });
  }
  const tmfHref = (id: string) => `/tmf-api/resourceCatalog/v5/resourceSpecification/${encodeURIComponent(id)}`;
  /** TMF634 v5 ResourceSpecification: свои типы и типы начальной загрузки (в том же виде, что и прежний REST). */
  function tmfSpec(id: string) {
    const ch = (name: string, value: unknown) => {
      const valueType = typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value === 'boolean' ? 'boolean' : 'string';
      const vt = valueType[0].toUpperCase() + valueType.slice(1);
      return { '@type': 'CharacteristicSpecification', name, valueType, configurable: false, minCardinality: 1, maxCardinality: 1,
        characteristicValueSpecification: [{ '@type': `${vt}CharacteristicValueSpecification`, valueType, isDefault: true, value }] };
    };
    const s = spec(id);
    if (s) {
      const chars: Record<string, unknown> = { ...(s.port_count != null ? { portCount: s.port_count } : {}), ...(s.node_role ? { nodeRole: s.node_role, badge: s.badge } : {}) };
      return { id: s.id, href: tmfHref(s.id), '@type': 'PhysicalResourceSpecification', name: s.name, description: s.description ?? undefined, version: s.version, category: s.category,
        lifecycleStatus: s.lifecycle_status, lastUpdate: s.last_update, isBundle: false, vendor: s.vendor ?? undefined, model: s.model ?? undefined, part: s.part ?? undefined, sku: s.sku ?? undefined,
        resourceSpecCharacteristic: Object.entries(chars).map(([n, v]) => ch(n, v)) };
    }
    const l = legacySpec(id) ?? fail('ELEMENT_NOT_FOUND', `Спецификация ${id} не найдена.`, { id });
    const chars: Record<string, unknown> = { ...(l.port_count != null ? { portCount: l.port_count } : {}), ...J<Record<string, unknown>>(l.attrs, {}) };
    return { id: l.id, href: tmfHref(l.id), '@type': 'PhysicalResourceSpecification', name: l.name, version: String(l.version), category: l.category,
      resourceSpecCharacteristic: Object.entries(chars).map(([n, v]) => ch(n, v)) };
  }
  const tmfSpecs = () => [...(db.prepare('SELECT id FROM ops_catalog ORDER BY id').all() as Array<{ id: string }>), ...(db.prepare('SELECT id FROM resource_specs ORDER BY category, id').all() as Array<{ id: string }>)].map((r) => tmfSpec(r.id));

  /* ═══════════════ Ресурсы, связи, цепочка ═══════════════ */
  const res = (id: string) => db.prepare('SELECT * FROM ops_resources WHERE id = ?').get(id) as Res | undefined;
  /** Любой ресурс учёта: таблицы сети (как были) или слой (ресурсы из документов). */
  function element(idRaw: string): Element | undefined {
    const id = String(idRaw ?? '').trim();
    if (!id) return undefined;
    const g = (sql: string, ...a: string[]) => db.prepare(sql).get(...a) as Element | undefined;
    return g(`SELECT id, name, 'olt' kind, NULL spec_id FROM olts WHERE id = ?`, id)
      ?? g(`SELECT id, name, 'olt_port' kind, NULL spec_id FROM olt_ports WHERE id = ?`, id)
      ?? g(`SELECT id, name, 'splitter' kind, spec_id FROM splitters WHERE id = ?`, id)
      ?? g(`SELECT id, name, 'box' kind, spec_id FROM boxes WHERE id = ?`, id)
      ?? g(`SELECT bp.id, b.name || ', порт ' || bp.number name, 'port' kind, NULL spec_id FROM box_ports bp JOIN boxes b ON b.id = bp.box_id WHERE bp.id = ?`, id)
      ?? g(`SELECT id, name, kind, spec_id FROM structures WHERE id = ?`, id)
      ?? g(`SELECT id, name, 'odf' kind, NULL spec_id FROM odfs WHERE id = ?`, id)
      ?? g(`SELECT serial id, serial name, 'ont' kind, spec_id FROM terminals WHERE serial = ?`, id.toUpperCase())
      ?? g(`SELECT id, name, 'resource' kind, spec_id FROM ops_resources WHERE id = ? AND legacy = 0`, id);
  }
  /** Тип ресурса по каталогу: запись слоя → спецификация таблицы; ОРШ (odfs) и муфта ОМСп начальной загрузки (spec OMSP) — типы узла каталога. */
  function specOf(id: string): string | null {
    const r = res(id);
    if (r?.spec_id) return r.spec_id;
    const e = element(id);
    if (!e) return null;
    if (e.kind === 'odf') return 'NODE-ORSH';
    if (e.kind === 'closure' && e.spec_id === 'OMSP') return 'NODE-OMSP';
    return e.spec_id;
  }
  function nodeTypeOf(id: string) {
    const sid = specOf(id);
    const s = sid ? spec(sid) : undefined;
    return s?.node_role === 'firstCascadeNode' ? { id: s.id, name: s.name, badge: s.badge ?? s.name } : null;
  }
  const relOf = (id: string, type: string) => (db.prepare('SELECT related_id FROM ops_relationships WHERE resource_id = ? AND relationship_type = ? ORDER BY created_at LIMIT 1').get(id, type) as { related_id: string } | undefined)?.related_id ?? null;
  function addRel(id: string, related: string, type: 'connectedTo' | 'isContainedIn', source: string) {
    db.prepare(`INSERT OR IGNORE INTO ops_relationships(resource_id, related_id, relationship_type, source, created_at) VALUES(?,?,?,?,?)`).run(id, related, type, source, nowIso());
  }
  function setRel(id: string, related: string | null, type: 'connectedTo' | 'isContainedIn', source: string) {
    db.prepare('DELETE FROM ops_relationships WHERE resource_id = ? AND relationship_type = ?').run(id, type);
    if (related) addRel(id, related, type, source);
  }

  /** Связи из таблиц сети (как построены начальной загрузкой). Повторный вызов ничего не дублирует. */
  const LEGACY_SRC = 'Учёт сети (таблицы OLT, сплиттеров, ОРК)';
  function deriveLegacyRelations() {
    for (const p of db.prepare('SELECT id, olt_id FROM olt_ports').all() as Array<{ id: string; olt_id: string }>) addRel(p.id, p.olt_id, 'isContainedIn', LEGACY_SRC);
    for (const s of db.prepare('SELECT id, olt_port_id, parent_splitter_id, odf_id, closure_id FROM splitters').all() as Array<{ id: string; olt_port_id: string; parent_splitter_id: string | null; odf_id: string | null; closure_id: string | null }>) {
      addRel(s.id, s.parent_splitter_id ?? s.olt_port_id, 'connectedTo', LEGACY_SRC);
      if (s.closure_id) addRel(s.id, s.closure_id, 'isContainedIn', LEGACY_SRC);
      if (s.odf_id) addRel(s.id, s.odf_id, 'isContainedIn', LEGACY_SRC);
    }
    for (const b of db.prepare('SELECT id, splitter_id FROM boxes WHERE splitter_id IS NOT NULL').all() as Array<{ id: string; splitter_id: string }>) addRel(b.id, b.splitter_id, 'connectedTo', LEGACY_SRC);
    for (const s of db.prepare(`SELECT id, parent_id FROM structures WHERE parent_id IS NOT NULL`).all() as Array<{ id: string; parent_id: string }>) addRel(s.id, s.parent_id, 'isContainedIn', LEGACY_SRC);
  }

  /** Цепочка «подключён к» от ресурса вверх до OLT: сколько звеньев и какого типа — решают связи, не жёсткий список уровней. */
  function chain(startRaw: string) {
    let start = String(startRaw ?? '').trim();
    const t = db.prepare('SELECT serial, port_id FROM terminals WHERE serial = ?').get(start.toUpperCase()) as { serial: string; port_id: string | null } | undefined;
    if (!element(start)) {
      const p = deps.normalizePortId(start);
      if (db.prepare('SELECT 1 FROM box_ports WHERE id = ?').get(p)) start = p;
    }
    const first = element(start) ?? fail('ELEMENT_NOT_FOUND', `Ресурс ${startRaw} не найден в учёте.`, { id: startRaw });
    const items: Array<Element & { holder: (Element & { node_type: ReturnType<typeof nodeTypeOf> }) | null; spec_id: string | null; via: string | null }> = [];
    const seen = new Set<string>();
    let cur: string | null = first.id;
    if (t && t.port_id) { items.push({ ...element(t.serial)!, holder: null, via: 'connectedTo' }); cur = t.port_id; }
    while (cur && !seen.has(cur) && items.length < 64) {
      seen.add(cur);
      const e = element(cur);
      if (!e) break;
      const holderId: string | null = relOf(cur, 'isContainedIn') ?? (e.kind === 'port' ? (db.prepare('SELECT box_id FROM box_ports WHERE id = ?').get(cur) as { box_id: string }).box_id : null);
      const holderEl = holderId && e.kind !== 'port' ? element(holderId) : undefined;
      items.push({ ...e, spec_id: specOf(e.id), holder: holderEl ? { ...holderEl, node_type: nodeTypeOf(holderEl.id) } : null, via: null });
      let next: string | null = relOf(cur, 'connectedTo');
      if (!next && e.kind === 'port') next = holderId;
      if (!next && e.kind === 'olt_port') next = holderId;
      if (items.length) items[items.length - 1].via = next ? (e.kind === 'olt_port' || e.kind === 'port' ? 'isContainedIn' : 'connectedTo') : null;
      cur = next;
    }
    const top = items.slice().reverse();
    const reachesOlt = top[0]?.kind === 'olt';
    const splitters = top.filter((x) => x.kind === 'splitter' || /^SPL/.test(x.spec_id ?? ''));
    // Узел 1-го каскада — где стоит сплиттер, подключённый прямо к порту OLT; ОРК без сплиттера перед ней — «без узла».
    const afterOlt = top.findIndex((x) => x.kind === 'olt_port' || x.kind === 'olt');
    const firstLink = afterOlt >= 0 ? top.slice(afterOlt + 1).find((x) => x.kind !== 'olt_port') : undefined;
    const nodeHolder = firstLink?.holder ?? (firstLink && nodeTypeOf(firstLink.id) ? { ...firstLink, node_type: nodeTypeOf(firstLink.id) } : null);
    const node = !reachesOlt ? { kind: 'unknown' as const, label: 'связь с OLT в учёте не заведена' }
      : nodeHolder?.node_type ? { kind: 'node' as const, label: nodeHolder.node_type.badge, id: nodeHolder.id, name: nodeHolder.name, type: nodeHolder.node_type }
        : firstLink && (firstLink.kind === 'box' || firstLink.kind === 'port') ? { kind: 'none' as const, label: 'без узла' }
          : { kind: 'unknown' as const, label: 'тип узла не указан' };
    return { id: first.id, complete: reachesOlt, cascades: splitters.length, node, items: top };
  }
  /** Всё, что ниже ресурса по связям (для влияния вывода и плановых работ). */
  function descendants(id: string) {
    const out = new Set<string>([id]);
    const queue = [id];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const r of db.prepare('SELECT resource_id FROM ops_relationships WHERE related_id = ?').all(cur) as Array<{ resource_id: string }>) {
        if (!out.has(r.resource_id)) { out.add(r.resource_id); queue.push(r.resource_id); }
      }
      if (out.size > 5000) break;
    }
    return out;
  }
  /** Затронутые услуги: активные услуги на портах ОРК под ресурсом. */
  function impactOf(ids: string[]) {
    const all = new Set<string>();
    for (const id of ids) for (const d of descendants(id)) all.add(d);
    const boxes = [...all].filter((x) => db.prepare('SELECT 1 FROM boxes WHERE id = ?').get(x));
    const ports = [...all].filter((x) => db.prepare('SELECT 1 FROM box_ports WHERE id = ?').get(x));
    const svc = new Set<string>();
    for (const b of boxes) for (const s of db.prepare(`SELECT s.id FROM services s JOIN box_ports bp ON bp.id = s.port_id WHERE bp.box_id = ? AND s.status = 'active'`).all(b) as Array<{ id: string }>) svc.add(s.id);
    for (const p of ports) for (const s of db.prepare(`SELECT id FROM services WHERE port_id = ? AND status = 'active'`).all(p) as Array<{ id: string }>) svc.add(s.id);
    return { boxes, services: [...svc] };
  }

  /** Состояния ресурса (TMF639 v4.0.0): запись слоя, иначе — ресурс в эксплуатации. */
  function stateOf(id: string) {
    const r = res(id);
    return {
      resourceStatus: r?.resource_status ?? 'available', administrativeState: r?.administrative_state ?? 'unlocked', operationalState: r?.operational_state ?? 'enable',
      usageState: r?.usage_state ?? null, resourceVersion: r?.resource_version ?? null, startOperatingDate: r?.start_operating_date ?? null,
      endOperatingDate: r?.end_operating_date ?? null, exitReason: r?.exit_reason ?? null, lifecycle: r?.lifecycle ?? 'built',
    };
  }
  function upsertRes(id: string, patch: Partial<Res>) {
    const e = element(id);
    const cur = res(id);
    const at = nowIso();
    if (!cur) {
      db.prepare(`INSERT INTO ops_resources(id, name, spec_id, legacy, lifecycle, updated_at) VALUES(?,?,?,?, 'built', ?)`)
        .run(id, patch.name ?? e?.name ?? id, patch.spec_id ?? null, e && e.kind !== 'resource' ? 1 : 0, at);
    }
    const cols = Object.keys(patch).filter((k) => k !== 'id');
    if (cols.length) db.prepare(`UPDATE ops_resources SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...cols.map((c) => (patch as Record<string, string | number | null>)[c] ?? null), at, id);
  }
  function resourceView(id: string) {
    const e = element(id) ?? fail('ELEMENT_NOT_FOUND', `Ресурс ${id} не найден.`, { id });
    const r = res(e.id);
    const last = db.prepare('SELECT * FROM ops_acceptance WHERE resource_id = ? ORDER BY at DESC LIMIT 1').get(e.id) as { id: string; value: number; result: string; at: string } | undefined;
    return { ...e, spec_id: specOf(e.id), node_type: nodeTypeOf(e.id), state: stateOf(e.id), site: r?.site ?? null, coverage: J<string[]>(r?.coverage, []), source: r?.source ?? null,
      acceptance: last ? { id: last.id, value: last.value, result: last.result, at: last.at } : null,
      relationships: (db.prepare('SELECT related_id, relationship_type, source FROM ops_relationships WHERE resource_id = ?').all(e.id) as Array<{ related_id: string; relationship_type: string; source: string }>) };
  }
  /** TMF639 v4.0.0 Resource для слоя. */
  function tmfResource(id: string) {
    const v = resourceView(id);
    return {
      id: v.id, href: `/tmf-api/resourceInventoryManagement/v4/resource/${encodeURIComponent(v.id)}`, '@type': v.kind === 'ont' || v.kind === 'resource' || v.kind === 'box' || v.kind === 'splitter' || v.kind === 'olt' ? 'PhysicalResource' : 'Resource',
      name: v.name, resourceSpecification: v.spec_id ? { id: v.spec_id, href: tmfHref(v.spec_id), '@referredType': 'ResourceSpecification' } : undefined,
      resourceStatus: v.state.resourceStatus, administrativeState: v.state.administrativeState, operationalState: v.state.operationalState, usageState: v.state.usageState ?? undefined,
      resourceVersion: v.state.resourceVersion ?? undefined, startOperatingDate: v.state.startOperatingDate ?? undefined, endOperatingDate: v.state.endOperatingDate ?? undefined,
      resourceCharacteristic: [
        ...(v.state.exitReason ? [{ name: 'exitReason', valueType: 'string', value: v.state.exitReason }] : []),
        ...(v.state.lifecycle === 'planned' ? [{ name: 'siteStatus', valueType: 'string', value: 'planned' }] : []),
        ...(v.coverage.length ? [{ name: 'coverageArea', valueType: 'array', value: v.coverage }] : []),
        ...(v.node_type ? [{ name: 'nodeType', valueType: 'string', value: v.node_type.badge }] : []),
      ],
      resourceRelationship: v.relationships.map((r) => ({ relationshipType: r.relationship_type, id: r.related_id, href: `/tmf-api/resourceInventoryManagement/v4/resource/${encodeURIComponent(r.related_id)}` })),
      place: v.site ? [{ id: v.site, '@referredType': 'GeographicSite' }] : undefined,
    };
  }
  function resources() {
    return (db.prepare(`SELECT id FROM ops_resources ORDER BY legacy, updated_at DESC`).all() as Array<{ id: string }>).map((r) => resourceView(r.id));
  }

  /* ═══════════════ Ввод: приёмка → измерения → эксплуатация; вывод ═══════════════ */
  function accept(id: string, source: string) {
    upsertRes(id, { administrative_state: 'locked', resource_status: 'standby', operational_state: null, lifecycle: 'built', source });
  }
  function measure(ctx: Ctx, idRaw: string, valueRaw: number | string) {
    return deps.tx(() => {
      const e = element(idRaw) ?? fail('ELEMENT_NOT_FOUND', `Ресурс ${idRaw} не найден.`);
      const st = stateOf(e.id);
      if (st.administrativeState !== 'locked' || st.resourceStatus !== 'standby') fail('VALIDATION_ERROR', `${e.id}: приёмочные измерения — для принятого, но не введённого оборудования (locked, standby). Сейчас: ${st.administrativeState}, ${st.resourceStatus}.`);
      const value = Number(String(valueRaw ?? '').replace(',', '.').replace('−', '-'));
      if (!Number.isFinite(value)) fail('VALIDATION_ERROR', 'Укажите измеренный оптический уровень, дБм (например, −18,5).');
      const R = ACCEPTANCE_RULE;
      const pass = value >= R.lower && value <= R.upper;
      const id = nextId('ops_acceptance', 'AT');
      const violation = pass ? null : { metricName: R.metric, value, unitOfMeasure: R.unit, conformanceTargetLower: R.lower, conformanceTargetUpper: R.upper, direction: value < R.lower ? 'below' : 'above' };
      db.prepare(`INSERT INTO ops_acceptance(id, resource_id, metric, value, unit, lower, upper, result, violation, actor, at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, e.id, R.metric, value, R.unit, R.lower, R.upper, pass ? 'passed' : 'failed', violation ? JSON.stringify(violation) : null, ctx.actor ?? null, nowIso());
      publish(ctx, { action: 'acceptance_measured', summary: `${e.name}: приёмочное измерение ${String(value).replace('.', ',')} дБм — ${pass ? 'пройдено' : `не пройдено (норма от ${R.lower} до ${R.upper} дБм)`}.`,
        data: { resource: e.id, test: id, value, passed: pass }, entity: { resource: { id: e.id, testMeasure: { metricName: R.metric, value, unitOfMeasure: R.unit, ruleViolation: violation ?? undefined } } } });
      return { ok: true, id, passed: pass, message: pass ? `${e.id}: измерение в норме — можно вводить в эксплуатацию.` : `${e.id}: ниже/выше нормы — ресурс остаётся locked.` };
    });
  }
  const lastAcceptance = (id: string) => db.prepare('SELECT result FROM ops_acceptance WHERE resource_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(id) as { result: string } | undefined;
  function commission(ctx: Ctx, id: string, roId: string) {
    const at = nowIso();
    upsertRes(id, { administrative_state: 'unlocked', operational_state: 'enable', resource_status: 'available', usage_state: 'idle', start_operating_date: at, end_operating_date: null, exit_reason: null });
    publish(ctx, { action: 'resource_state_changed', summary: `${element(id)?.name ?? id}: введён в эксплуатацию (unlocked, enable, available) по ${roId}.`,
      data: { resource: id, resource_order: roId }, entity: { resource: { id, administrativeState: 'unlocked', operationalState: 'enable', resourceStatus: 'available', startOperatingDate: at } } });
  }
  function shutdown(ctx: Ctx, id: string, reason: string, roId: string, end: boolean) {
    const at = nowIso();
    upsertRes(id, { administrative_state: 'shutdown', exit_reason: reason, ...(end ? { end_operating_date: at, usage_state: 'idle' } : {}) });
    publish(ctx, { action: 'resource_state_changed', summary: `${element(id)?.name ?? id}: ${end ? `выведен (shutdown, endOperatingDate), причина «${reason}»` : `выводится (shutdown), причина «${reason}»`} — ${roId}. Запись сохраняется.`,
      data: { resource: id, resource_order: roId, reason }, entity: { resource: { id, administrativeState: 'shutdown', ...(end ? { endOperatingDate: at } : {}) } } });
  }

  /* ═══════════════ Плановые работы (TMF655) ═══════════════ */
  const cr = (id: string) => db.prepare('SELECT * FROM ops_change_requests WHERE id = ?').get(String(id).trim().toUpperCase()) as Cr | undefined;
  function crView(c: Cr) {
    const targets = J<string[]>(c.target_entity, []);
    return { id: c.id, description: c.description, request_type: c.request_type, status: c.status, status_label: CR_STATUS_RU[c.status], status_change_date: c.status_change_date,
      status_change_reason: c.status_change_reason, priority: c.priority, impact: c.impact, risk: c.risk, planned_start: c.planned_start, planned_end: c.planned_end,
      actual_start: c.actual_start, actual_end: c.actual_end, completion_date: c.completion_date, request_date: c.request_date, notice_at: c.notice_at,
      targets: targets.map((t) => ({ id: t, name: element(t)?.name ?? t })), impact_entity: J<string[]>(c.impact_entity, []), resource_order_id: c.resource_order_id,
      work_log: J<Array<{ at: string; text: string; by: string | null }>>(c.work_log, []), created_by: c.created_by };
  }
  function createChangeRequest(ctx: Ctx, input: { description?: string; impact?: string; planned_start?: string; planned_end?: string; targets?: string[] | string; risk?: string; priority?: string; resource_order_id?: string }) {
    return deps.tx(() => {
      const description = String(input.description ?? '').trim() || fail('VALIDATION_ERROR', 'Опишите работы.');
      const impact = String(input.impact ?? '');
      if (!['outage', 'noOutage'].includes(impact)) fail('VALIDATION_ERROR', 'Влияние (impact): «перерыв связи» (outage) или «без перерыва» (noOutage).');
      const targets = (Array.isArray(input.targets) ? input.targets : String(input.targets ?? '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
      if (!targets.length) fail('VALIDATION_ERROR', 'Укажите ресурсы под работами (targetEntity — обязательное поле TMF655).');
      const resolved = targets.map((t) => element(t) ?? (db.prepare('SELECT 1 FROM box_ports WHERE id = ?').get(deps.normalizePortId(t)) ? element(deps.normalizePortId(t)) : undefined) ?? fail('ELEMENT_NOT_FOUND', `Ресурс ${t} не найден в учёте.`, { id: t }));
      const ps = Date.parse(String(input.planned_start ?? '')), pe = Date.parse(String(input.planned_end ?? ''));
      if (!Number.isFinite(ps) || !Number.isFinite(pe)) fail('VALIDATION_ERROR', 'Укажите плановое начало и окончание работ.');
      if (pe <= ps) fail('VALIDATION_ERROR', 'Окончание работ должно быть позже начала.');
      const start = new Date(ps).toISOString(), end = new Date(pe).toISOString();
      let noticeAt: string | null = null;
      if (impact === 'outage') {
        // Правило 59: работы с перерывом связи — только в окне 02:00–06:00 (местное время).
        if (localDay(start) !== localDay(end) || localMin(start) < 120 || localMin(end) > 360) fail('VALIDATION_ERROR', 'Работы с перерывом связи — только в окне 02:00–06:00. Выберите время в окне.', { window: '02:00–06:00' });
        // Правило 60: уведомление абонентов за 24 часа (scheduledSendTime).
        noticeAt = new Date(ps - 24 * 3_600_000).toISOString();
        if (Date.parse(noticeAt) < Date.now()) fail('VALIDATION_ERROR', 'Абонентов уведомляют за 24 часа до работ с перерывом связи — до этого начала уже меньше суток. Выберите окно позже.', { notice_at: noticeAt });
      }
      const imp = impactOf(resolved.map((r) => r!.id));
      const id = nextId('ops_change_requests', 'CR');
      const at = nowIso();
      db.prepare(`INSERT INTO ops_change_requests(id, description, request_type, status, status_change_date, priority, impact, risk, planned_start, planned_end, request_date, target_entity, impact_entity, notice_at, resource_order_id, created_by)
        VALUES(?,?, 'Плановые работы', 'acknowledged', ?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, description, at, input.priority ? String(input.priority) : null, impact, input.risk ? String(input.risk) : null, start, end, at, JSON.stringify(resolved.map((r) => r!.id)),
          JSON.stringify(imp.services), noticeAt, input.resource_order_id ? String(input.resource_order_id).toUpperCase() : null, ctx.actor ?? null);
      publish(ctx, { action: 'change_request_created', summary: `${id}: плановые работы «${description}» ${impact === 'outage' ? 'с перерывом связи' : 'без перерыва'}, затронуто услуг ${imp.services.length}.`,
        data: { change_request: id, impact, affected: imp.services.length }, entity: { changeRequest: { id, status: 'acknowledged', impact, plannedStartTime: start, plannedEndTime: end, targetEntity: resolved.map((r) => ({ id: r!.id })) } } });
      return { ok: true, id, affected: imp.services.length, message: `${id} принят. ${impact === 'outage' ? `Уведомление абонентов (${imp.services.length}) уйдёт в CRM при планировании, отправка за 24 ч.` : 'Без перерыва — уведомление не требуется.'}` };
    });
  }
  const CR_FLOW: Record<string, { from: string[]; to: string; reason?: boolean }> = {
    request_authorization: { from: ['acknowledged'], to: 'requestForAuthorization' },
    await_approval: { from: ['requestForAuthorization'], to: 'waitForApproval' },
    approve: { from: ['waitForApproval'], to: 'approved' },
    schedule: { from: ['approved'], to: 'scheduled' },
    start: { from: ['scheduled'], to: 'inProgress' },
    complete: { from: ['inProgress'], to: 'completed' },
    fallback: { from: ['inProgress'], to: 'fallbackExecution', reason: true },
    fail: { from: ['inProgress', 'fallbackExecution'], to: 'failed', reason: true },
    review: { from: ['completed', 'failed', 'fallbackExecution'], to: 'postImplementationReview' },
    cancel: { from: ['acknowledged', 'requestForAuthorization', 'waitForApproval', 'approved', 'scheduled'], to: 'cancelled', reason: true },
    reject: { from: ['requestForAuthorization', 'waitForApproval'], to: 'rejected', reason: true },
  };
  function crAct(ctx: Ctx, id: string, a: { action?: string; reason?: string }) {
    return deps.tx(() => {
      const c = cr(id) ?? fail('ELEMENT_NOT_FOUND', `Плановые работы ${id} не найдены.`);
      const f = CR_FLOW[String(a.action)] ?? fail('VALIDATION_ERROR', `Действие: ${Object.keys(CR_FLOW).join(', ')}.`);
      if (!f.from.includes(c.status)) fail('VALIDATION_ERROR', `${c.id} сейчас «${CR_STATUS_RU[c.status]}» — действие недоступно.`);
      const reason = String(a.reason ?? '').trim();
      if (f.reason && !reason) fail('VALIDATION_ERROR', 'Укажите причину.');
      const at = nowIso();
      const log = [...J<Array<{ at: string; text: string; by: string | null }>>(c.work_log, []), { at, text: `${CR_STATUS_RU[c.status]} → ${CR_STATUS_RU[f.to]}${reason ? `: ${reason}` : ''}`, by: ctx.actor ?? null }];
      db.prepare(`UPDATE ops_change_requests SET status = ?, status_change_date = ?, status_change_reason = ?, work_log = ?,
        actual_start = CASE WHEN ? = 'inProgress' THEN ? ELSE actual_start END, actual_end = CASE WHEN ? IN ('completed','failed') THEN ? ELSE actual_end END,
        completion_date = CASE WHEN ? = 'completed' THEN ? ELSE completion_date END WHERE id = ?`)
        .run(f.to, at, reason || null, JSON.stringify(log), f.to, at, f.to, at, f.to, at, c.id);
      publish(ctx, { action: 'change_request_state_changed', summary: `${c.id}: ${CR_STATUS_RU[c.status]} → ${CR_STATUS_RU[f.to]}${reason ? `. ${reason}` : ''}.`,
        data: { change_request: c.id, from: c.status, to: f.to }, entity: { changeRequest: { id: c.id, status: f.to, statusChangeReason: reason || undefined } } });
      if (f.to === 'scheduled' && c.impact === 'outage') {
        const svc = J<string[]>(c.impact_entity, []);
        publish(ctx, { action: 'change_customer_notice', summary: `${c.id}: CRM уведомит абонентов (${svc.length}) о перерыве связи ${new Date(c.planned_start).toLocaleString('ru-RU')} — отправка за 24 ч (${new Date(c.notice_at!).toLocaleString('ru-RU')}).`,
          data: { change_request: c.id, affected: svc.length },
          entity: { changeRequest: { id: c.id, impact: 'outage', plannedStartTime: c.planned_start, plannedEndTime: c.planned_end, impactEntity: svc.map((s) => ({ id: s, '@referredType': 'Service' })),
            characteristic: [{ name: 'customerNotification', value: 'TMF681 CommunicationMessage — отправляет CRM' }, { name: 'scheduledSendTime', value: c.notice_at }] } } });
      }
      return { ok: true, message: `${c.id}: ${CR_STATUS_RU[f.to]}.` };
    });
  }
  /** Ресурс под плановыми работами (inProgress): сам ресурс или звено выше него по связям. */
  function plannedWorkFor(elementId: string): string | null {
    const live = db.prepare(`SELECT id, target_entity FROM ops_change_requests WHERE status = 'inProgress'`).all() as Array<{ id: string; target_entity: string }>;
    if (!live.length) return null;
    let ids = new Set<string>([elementId]);
    try { ids = new Set([elementId, ...chain(elementId).items.map((x) => x.id)]); } catch { /* неизвестный элемент — только он сам */ }
    for (const c of live) if (J<string[]>(c.target_entity, []).some((t) => ids.has(t))) return c.id;
    return null;
  }
  function tmfChangeRequest(id: string) {
    const v = crView(cr(id) ?? fail('ELEMENT_NOT_FOUND', `ChangeRequest ${id} не найден.`));
    // href по схеме TMF655 — полный адрес (format: uri): через портал биллинга, без него — сам техучёт
    const root = process.env.BILLING_URL ? `${process.env.BILLING_URL.replace(/\/+$/, '')}/oss` : `http://localhost:${process.env.PORT ?? 4000}`;
    return { id: v.id, href: `${root}/tmf-api/changeManagement/v4/changeRequest/${v.id}`, '@type': 'ChangeRequest', description: v.description, requestType: v.request_type,
      status: v.status, statusChangeDate: v.status_change_date, statusChangeReason: v.status_change_reason ?? undefined, priority: v.priority ?? undefined,
      impact: v.impact === 'outage' ? 'Перерыв связи' : 'Без перерыва', risk: v.risk ?? undefined, requestDate: v.request_date,
      plannedStartTime: v.planned_start, plannedEndTime: v.planned_end, actualStartTime: v.actual_start ?? undefined, actualEndTime: v.actual_end ?? undefined, completionDate: v.completion_date ?? undefined,
      targetEntity: v.targets.map((t) => ({ id: t.id, name: t.name, role: 'target', '@referredType': 'Resource' })), impactEntity: v.impact_entity.map((s) => ({ id: s, role: 'impacted', '@referredType': 'Service' })),
      workLog: v.work_log.map((w) => ({ description: w.text, recordTime: w.at, user: w.by ?? undefined })),
      changeRequestCharacteristic: v.notice_at ? [{ name: 'scheduledSendTime', value: v.notice_at }] : [] };
  }

  /* ═══════════════ Заказы на ресурс (TMF652) ═══════════════ */
  const ro = (id: string) => db.prepare('SELECT * FROM ops_resource_orders WHERE id = ?').get(String(id).trim().toUpperCase()) as Ro | undefined;
  function roView(o: Ro) {
    const items = J<RoItem[]>(o.items, []).map((i) => {
      const last = db.prepare('SELECT value, result, at FROM ops_acceptance WHERE resource_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(i.resource.id) as { value: number; result: string; at: string } | undefined;
      return { ...i, resource: { id: i.resource.id, name: element(i.resource.id)?.name ?? i.resource.id }, resource_state: stateOf(i.resource.id), acceptance: last ?? null };
    });
    const refs = J<Array<{ id: string; type: string }>>(o.external_reference, []);
    return { id: o.id, order_type: o.order_type, type_label: RO_TYPES[o.order_type]?.name ?? o.order_type, name: o.name, description: o.description, state: o.state, state_label: RO_STATE_RU[o.state],
      state_reason: o.state_reason, priority: o.priority, order_date: o.order_date, start_date: o.start_date, requested_start_date: o.requested_start_date,
      requested_completion_date: o.requested_completion_date, completion_date: o.completion_date, cancellation_reason: o.cancellation_reason, external_reference: refs, items,
      created_by: o.created_by, impact: impactOf(items.filter((i) => i.action === 'delete').map((i) => i.resource.id)).services.length };
  }
  function createResourceOrder(ctx: Ctx, input: { order_type?: string; description?: string; priority?: number | string | null; requested_start_date?: string; requested_completion_date?: string;
    items?: Array<{ action?: string; resource_id?: string; version?: string; reason?: string }>; external_reference?: Array<{ id: string; type?: string }> | string }) {
    return deps.tx(() => {
      const type = String(input.order_type ?? '');
      const T = RO_TYPES[type] ?? fail('VALIDATION_ERROR', `Вид заказа: ${Object.entries(RO_TYPES).map(([k, v]) => `${k} (${v.name})`).join(', ')}.`);
      const raw = Array.isArray(input.items) ? input.items : [];
      if (!raw.length) fail('VALIDATION_ERROR', 'Добавьте позиции: какие ресурсы вводятся, выводятся или меняются.');
      const items: RoItem[] = raw.map((i, n) => {
        const action = String(i.action ?? '');
        if (!T.actions.includes(action)) fail('VALIDATION_ERROR', `«${T.name}»: действие позиции — ${T.actions.join(' / ')} (TMF652: add, modify, no_change, delete).`);
        const e = element(String(i.resource_id ?? '')) ?? fail('ELEMENT_NOT_FOUND', `Ресурс ${i.resource_id} не найден в учёте.`, { id: i.resource_id });
        const st = stateOf(e.id);
        if (action === 'add' && !(st.administrativeState === 'locked' && st.resourceStatus === 'standby'))
          fail('VALIDATION_ERROR', `${e.id}: вводится только принятое оборудование (locked, standby — по исполнительной документации). Сейчас: ${st.administrativeState}.`);
        if (action === 'delete' && st.administrativeState === 'shutdown') fail('VALIDATION_ERROR', `${e.id} уже выводится или выведен.`);
        if (action === 'modify' && type === 'firmware' && !String(i.version ?? '').trim()) fail('VALIDATION_ERROR', `${e.id}: укажите новую версию ПО (resourceVersion).`);
        if (i.reason && !EXIT_REASONS.includes(String(i.reason))) fail('VALIDATION_ERROR', `Причина вывода: ${EXIT_REASONS.join(', ')}.`);
        return { id: String(n + 1), action, state: 'acknowledged', resource: { id: e.id }, ...(e.spec_id ? { resourceSpecification: { id: specOf(e.id) ?? e.spec_id } } : {}),
          ...(i.version ? { version: String(i.version).trim() } : {}), ...(i.reason ? { reason: String(i.reason) } : {}) };
      });
      const has = (a: string) => items.some((i) => i.action === a);
      if ((type === 'replacement' || type === 'modernization') && !(has('add') && has('delete'))) fail('VALIDATION_ERROR', `«${T.name}» — пара позиций: add (новое) и delete (старое). Отдельного действия «замена» в TMF652 нет.`);
      const refs = (Array.isArray(input.external_reference) ? input.external_reference : String(input.external_reference ?? '').split(/[\s,;]+/).filter(Boolean).map((id) => ({ id })))
        .map((r) => { const id = String(r.id).trim().toUpperCase(); return { id, type: /^CR-/.test(id) ? 'ChangeRequest' : /^SP-/.test(id) ? 'ServiceProblem' : (r as { type?: string }).type ?? 'TroubleTicket' }; });
      for (const r of refs) {
        if (r.type === 'ChangeRequest' && !cr(r.id)) fail('ELEMENT_NOT_FOUND', `Плановые работы ${r.id} не найдены.`);
        if (r.type === 'ServiceProblem' && !db.prepare('SELECT 1 FROM service_problems WHERE id = ?').get(r.id)) fail('ELEMENT_NOT_FOUND', `Проблема услуги ${r.id} не найдена.`);
      }
      const pr = input.priority == null || input.priority === '' ? null : Number(input.priority);
      if (pr != null && (!Number.isInteger(pr) || pr < 0 || pr > 4)) fail('VALIDATION_ERROR', 'Приоритет TMF652: целое от 0 (высший) до 4 (низший).');
      const id = nextId('ops_resource_orders', 'RO');
      const at = nowIso();
      const description = String(input.description ?? '').trim() || `${T.name}: ${items.map((i) => `${i.action} ${i.resource.id}`).join(', ')}`;
      db.prepare(`INSERT INTO ops_resource_orders(id, order_type, name, description, state, priority, order_date, requested_start_date, requested_completion_date, external_reference, items, created_by, last_update)
        VALUES(?,?,?,?, 'acknowledged', ?,?,?,?,?,?,?,?)`)
        .run(id, type, T.name, description, pr, at, input.requested_start_date || null, input.requested_completion_date || null, JSON.stringify(refs), JSON.stringify(items), ctx.actor ?? null, at);
      for (const r of refs) if (r.type === 'ChangeRequest') db.prepare('UPDATE ops_change_requests SET resource_order_id = COALESCE(resource_order_id, ?) WHERE id = ?').run(id, r.id);
      publish(ctx, { action: 'resource_order_created', summary: `${id}: заказ на ресурс «${T.name}» — ${items.map((i) => `${i.action} ${i.resource.id}`).join(', ')}.`,
        data: { resource_order: id, order_type: type }, entity: { resourceOrder: { id, orderType: type, state: 'acknowledged', orderItem: items.map((i) => ({ id: i.id, action: i.action, resource: i.resource })) } } });
      return { ok: true, id, message: `${id} принят: ${T.name}.` };
    });
  }
  /** Согласованные плановые работы по заказу (для модернизации, прошивки и вывода с влиянием). */
  function approvedCrOf(o: Ro) {
    const ids = J<Array<{ id: string; type: string }>>(o.external_reference, []).filter((r) => r.type === 'ChangeRequest').map((r) => r.id);
    const linked = db.prepare('SELECT id FROM ops_change_requests WHERE resource_order_id = ?').all(o.id) as Array<{ id: string }>;
    return [...ids, ...linked.map((x) => x.id)].map((x) => cr(x)).find((c) => c && ['approved', 'scheduled', 'inProgress'].includes(c.status)) ?? null;
  }
  function roAct(ctx: Ctx, id: string, a: { action?: string; reason?: string }) {
    return deps.tx(() => {
      const o = ro(id) ?? fail('ELEMENT_NOT_FOUND', `Заказ на ресурс ${id} не найден.`);
      const reason = String(a.reason ?? '').trim();
      const items = J<RoItem[]>(o.items, []);
      const at = nowIso();
      const set = (state: string, extra: Record<string, string | null> = {}, msg?: string) => {
        const nextItems = items.map((i) => ({ ...i, state: ['completed', 'failed', 'cancelled', 'partial'].includes(state) ? (state === 'partial' ? i.state : state) : state === 'inProgress' ? 'inProgress' : i.state }));
        const cols = Object.keys(extra);
        db.prepare(`UPDATE ops_resource_orders SET state = ?, state_reason = ?, items = ?, last_update = ?${cols.map((c) => `, ${c} = ?`).join('')} WHERE id = ?`)
          .run(state, reason || null, JSON.stringify(nextItems), at, ...cols.map((c) => extra[c]), o.id);
        publish(ctx, { action: 'resource_order_state_changed', summary: `${o.id}: ${RO_STATE_RU[o.state]} → ${RO_STATE_RU[state]}${reason ? `. ${reason}` : ''}${msg ? `. ${msg}` : ''}.`,
          data: { resource_order: o.id, from: o.state, to: state }, entity: { resourceOrder: { id: o.id, state, orderType: o.order_type } } });
        return { ok: true, state, message: `${o.id}: ${RO_STATE_RU[state]}${msg ? ` — ${msg}` : ''}.` };
      };
      const need = (states: string[]) => { if (!states.includes(o.state)) fail('VALIDATION_ERROR', `${o.id} сейчас «${RO_STATE_RU[o.state]}» — действие недоступно.`); };
      const needReason = () => { if (!reason) fail('VALIDATION_ERROR', 'Укажите причину.'); };
      switch (a.action) {
        case 'start': {
          need(['acknowledged', 'pending']);
          const deletes = items.filter((i) => i.action === 'delete').map((i) => i.resource.id);
          const impacted = impactOf(deletes).services.length;
          if (['modernization', 'firmware'].includes(o.order_type) && !approvedCrOf(o))
            fail('VALIDATION_ERROR', `${RO_TYPES[o.order_type].name} идёт в рамках плановых работ (TMF655): привяжите согласованные работы (approved / scheduled).`);
          if (o.order_type === 'decommissioning' && impacted && !approvedCrOf(o))
            fail('VALIDATION_ERROR', `Вывод затрагивает ${impacted} активных услуг: нужны согласованные плановые работы (TMF655) до начала.`, { affected: impacted });
          if (o.order_type === 'decommissioning') for (const i of items) shutdown(ctx, i.resource.id, i.reason ?? 'списан', o.id, false);
          return set('inProgress', { start_date: at });
        }
        case 'hold': need(['acknowledged', 'inProgress', 'pending']); needReason(); return set('held');
        case 'resume': need(['held']); return set('inProgress', { start_date: o.start_date ?? at });
        case 'fail': need(['inProgress', 'held']); needReason(); return set('failed', {}, o.order_type === 'firmware' ? 'версия ПО не изменена (откат)' : undefined);
        case 'partial': need(['inProgress']); needReason();
          if (o.order_type !== 'modernization') fail('VALIDATION_ERROR', '«Частично выполнен» — для модернизации: не прошедшие тест остаются на старом оборудовании.');
          return set('partial', { completion_date: at });
        case 'cancel': {
          need(['acknowledged', 'pending', 'held', 'inProgress']); needReason();
          if (o.order_type === 'decommissioning' && o.state !== 'acknowledged') for (const i of items) upsertRes(i.resource.id, { administrative_state: 'unlocked', exit_reason: null });
          return set('cancelled', { cancellation_date: at, cancellation_reason: reason });
        }
        case 'complete': {
          need(['inProgress']);
          const adds = items.filter((i) => i.action === 'add').map((i) => i.resource.id);
          const noMeasure = adds.filter((r) => !lastAcceptance(r));
          if (noMeasure.length) fail('VALIDATION_ERROR', `Нужны приёмочные измерения (TMF653): ${noMeasure.join(', ')}.`, { resources: noMeasure });
          const bad = adds.filter((r) => lastAcceptance(r)!.result !== 'passed');
          if (bad.length) return set('failed', {}, `приёмка не пройдена: ${bad.join(', ')} — остаются locked`);
          for (const r of adds) commission(ctx, r, o.id);
          const exitReason = o.order_type === 'replacement' ? 'неисправен' : o.order_type === 'modernization' ? 'заменён модернизацией' : 'списан';
          const newOne = adds[0];
          for (const i of items.filter((x) => x.action === 'delete')) {
            // Услуги переживают замену: связи нижних звеньев переключаются на новый ресурс, старый получает статус вывода.
            if (newOne && (o.order_type === 'replacement' || o.order_type === 'modernization')) {
              db.prepare(`UPDATE OR IGNORE ops_relationships SET related_id = ?, source = ? WHERE related_id = ? AND relationship_type = 'connectedTo'`).run(newOne, `${o.id}: перепривязка`, i.resource.id);
              const up = relOf(i.resource.id, 'connectedTo');
              if (up && !relOf(newOne, 'connectedTo')) addRel(newOne, up, 'connectedTo', `${o.id}: перепривязка`);
            }
            shutdown(ctx, i.resource.id, i.reason ?? exitReason, o.id, true);
          }
          for (const i of items.filter((x) => x.action === 'modify' && x.version)) {
            upsertRes(i.resource.id, { resource_version: i.version! });
            publish(ctx, { action: 'resource_state_changed', summary: `${element(i.resource.id)?.name ?? i.resource.id}: версия ПО ${i.version} записана в учёт (resourceVersion) — ${o.id}.`,
              data: { resource: i.resource.id, version: i.version }, entity: { resource: { id: i.resource.id, resourceVersion: i.version } } });
          }
          return set('completed', { completion_date: at });
        }
      }
      return fail('VALIDATION_ERROR', 'Действие: start, hold, resume, complete, partial, fail, cancel.');
    });
  }
  function tmfResourceOrder(id: string) {
    const v = roView(ro(id) ?? fail('ELEMENT_NOT_FOUND', `ResourceOrder ${id} не найден.`));
    return { id: v.id, href: `/tmf-api/resourceOrdering/v4/resourceOrder/${v.id}`, '@type': 'ResourceOrder', name: v.name ?? undefined, description: v.description ?? undefined,
      category: 'GPON', orderType: v.order_type, state: v.state, priority: v.priority ?? undefined, orderDate: v.order_date, startDate: v.start_date ?? undefined,
      requestedStartDate: v.requested_start_date ?? undefined, requestedCompletionDate: v.requested_completion_date ?? undefined, completionDate: v.completion_date ?? undefined,
      cancellationReason: v.cancellation_reason ?? undefined,
      externalReference: v.external_reference.map((r) => ({ id: r.id, externalReferenceType: r.type })),
      orderItem: v.items.map((i) => ({ id: i.id, action: i.action, state: i.state, resource: { id: i.resource.id, href: `/tmf-api/resourceInventoryManagement/v4/resource/${encodeURIComponent(i.resource.id)}`, name: i.resource.name, '@referredType': 'Resource',
        ...(i.version ? { resourceVersion: i.version } : {}) }, resourceSpecification: i.resourceSpecification })),
      note: v.state_reason ? [{ text: v.state_reason }] : [] };
  }

  /* ═══════════════ Списки для экранов ═══════════════ */
  const resourceOrders = () => (db.prepare(`SELECT * FROM ops_resource_orders ORDER BY (state IN ('completed','cancelled','failed')), order_date DESC`).all() as unknown as Ro[]).map(roView);
  const changeRequests = () => (db.prepare(`SELECT * FROM ops_change_requests ORDER BY (status NOT IN (${CR_ACTIVE.map(() => '?').join(',')})), planned_start`).all(...CR_ACTIVE) as unknown as Cr[]).map(crView);

  /* ═══════════════ Начальная загрузка слоя ═══════════════ */
  function seedCatalog(actor: string) {
    const at = nowIso();
    // Типы узла 1-го каскада — из брифа 03 («Термины», разд. 4) и макета (NODE_TYPES). Производитель и модель на схеме не указаны — не заполняются.
    const NODE = [
      ['NODE-ORSH', 'Шкаф ОРШ', 'Оптический распределительный шкаф на улице — узел 1-го каскада', 'ОРШ'],
      ['NODE-OMSP', 'Муфта ОМСп в ККС', 'Оптическая муфта со сплиттером в колодце ККС — узел 1-го каскада', 'ОМСп'],
      ['NODE-OPSP', 'Муфта ОПСп в ККС', 'Оптическая муфта со сплиттером в колодце ККС — узел 1-го каскада', 'ОПСп'],
      ['NODE-OMR', 'Муфта ОМр в ККС', 'Распределительная муфта в колодце ККС — узел 1-го каскада', 'ОМр'],
    ];
    for (const [id, name, desc, badge] of NODE) db.prepare(`INSERT OR IGNORE INTO ops_catalog(id, name, description, category, version, lifecycle_status, node_role, badge, characteristics, created_by, created_at, last_update)
      VALUES(?,?,?, 'EquipmentHolder', '1', 'active', 'firstCascadeNode', ?, '[]', ?,?,?)`).run(id, name, desc, badge, actor, at, at);
  }
  /** Связи и типы узлов по исполнительной схеме ВПТС «Маншук» (пакет: ОМСп №1 в ККС у акимата, ОПСп №2 в ККС у ФАП; ОРК 50/0/01–04 — «без узла», прямо от OLT). */
  function seedManshuk() {
    deriveLegacyRelations();
    const SRC = 'Исполнительная схема ВПТС «Маншук»';
    const fap = db.prepare(`SELECT id FROM structures WHERE kind = 'closure' AND parent_id = 'MNS-MH-307'`).get() as { id: string } | undefined;
    if (fap) upsertRes(fap.id, { spec_id: 'NODE-OPSP', source: SRC });
    const olt = db.prepare('SELECT id FROM olts ORDER BY id LIMIT 1').get() as { id: string } | undefined;
    if (olt) for (const b of db.prepare(`SELECT id FROM boxes WHERE splitter_id IS NULL AND name LIKE 'ОРК 50/0/%'`).all() as Array<{ id: string }>) addRel(b.id, olt.id, 'connectedTo', `${SRC}: «без узла», порт PON на схеме не указан`);
  }
  function ensureSeeded(actor = 'system') {
    if (!(db.prepare('SELECT 1 FROM ops_catalog LIMIT 1').get())) seedCatalog(actor);
    if (!(db.prepare('SELECT 1 FROM ops_relationships LIMIT 1').get()) && db.prepare('SELECT 1 FROM boxes LIMIT 1').get()) seedManshuk();
  }
  function seed(actor: string) {
    for (const t of OPS_TABLES) db.exec(`DELETE FROM ${t}`);
    seedCatalog(actor);
    seedManshuk();
  }

  return { publish, catalog, createSpec, setSpecLifecycle, tmfSpec, tmfSpecs, specExists, spec, element, specOf, nodeTypeOf, chain, descendants, impactOf, stateOf, upsertRes,
    addRel, setRel, relOf, resourceView, tmfResource, resources, accept, measure, createChangeRequest, crAct, crView, cr, plannedWorkFor, tmfChangeRequest, changeRequests,
    createResourceOrder, roAct, roView, ro, tmfResourceOrder, resourceOrders, ensureSeeded, seed, res };
}
export type TechAcc = ReturnType<typeof createTechAcc>;
