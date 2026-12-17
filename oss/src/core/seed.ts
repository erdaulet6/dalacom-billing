import { DEMO_DUPLICATES, purgeOrders } from './demo-clean.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Db, ROOT, tx } from './db.ts';
import { seedWfm } from './wfm-seed.ts';
import { seedAssurance } from './assurance.ts';

type SeedOrder = {
  id: string; address_id: string; apartment?: string; customer: string; tariff: string;
  status: 'new' | 'port_reserved' | 'issued' | 'installed' | 'cancelled';
  box?: string; port?: number; ont?: string; installer_id?: string; at?: string;
  service_status?: 'active' | 'activation_failed' | 'pending_activation'; reason?: string;
  line?: boolean; profile?: string; downgraded?: boolean; ownership?: 'operator' | 'installment' | 'subscriber';
};
type Named = { id: string; name: string; rka_id: string | null; parent?: string };
type Building = {
  lat: number | null; lon: number | null; geo_source: string | null; geo_accuracy_m: number | null; geo_measured_at: string | null;
  geo_status: 'confirmed' | 'unconfirmed'; developer: string | null; build_model: 'classic' | 'preinstalled';
};

/**
 * Демо-слой поверх реальной сети с. Маншук: тестовые заказы, склад ONT, состояния для сценариев.
 * Сеть, дома, шкафы и ЖК (многоквартирные дома) — из db/seed-manshuk.json (loadManshuk).
 */
interface Seed {
  locations: { regions: Named[] };
  resource_specs: Array<{ id: string; category: string; name: string; port_count?: number; attrs: object }>;
  service_profiles: Array<{ id: string; name: string; kind: string; down_mbps: number; up_mbps: number }>;
  installers: Array<{ id: string; name: string; phone: string }>;
  warehouses: Array<{ id: string; name: string }>;
  surveyed: { addresses: string[]; note: string };
  orders: SeedOrder[];
  terminals: Array<{ serial: string; kind: string; model: string; spec: string }>;
  preinstalled: { building: string; exceptions: Record<string, { service: 'activation_failed'; reason: string }> };
  bus_consumers: Array<{ group: string; topics: string[] }>;
}

export const TABLES_IN_DELETE_ORDER = [
  'uto_move_items', 'uto_moves', 'uto_replenishments', 'uto_import_previews', 'uto_batches',
  'oss_visit_requests', 'oss_demand',
  'alarms', 'service_problems', 'whitelist_versions', 'discrepancies', 'doc_uploads',
  'service_tests', 'wfm_exceptions', 'wfm_replenishments', 'wfm_reassignments', 'wfm_absence_requests', 'wfm_shift_marks', 'wfm_profiles', 'wfm_geo_marks', 'wfm_material_moves', 'wfm_material_stock', 'wfm_materials', 'wfm_appointments', 'wfm_assignments', 'wfm_works', 'wfm_work_orders', 'wfm_shifts', 'wfm_skills', 'wfm_work_specs',
  'tmf_deliveries', 'service_orders', 'cable_segments', 'structures', 'device_diag', 'device_mgmt', 'bus_consumers', 'bus_messages', 'outbox', 'events', 'incidents', 'service_events', 'activation_events', 'services', 'terminal_history',
  'box_ports', 'terminals', 'orders', 'addresses', 'boxes', 'splitters', 'odfs', 'olt_ports', 'olts', 'installers', 'warehouses',
  'geo_history', 'geo_points', 'switch_ports', 'switches', 'service_profiles', 'resource_specs', 'locations',
];

const shift = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
const pad = (n: number | string, w = 2) => String(n).padStart(w, '0');
export const unitIdOf = (buildingCode: string, apt: number | string) => `LOC-U-${buildingCode}-${pad(apt, 3)}`;
export const entranceIdOf = (buildingCode: string, n: number | string) => `LOC-E-${buildingCode}-${n}`;
export const qrPayloadOf = (serial: string) => `DALACOM:ONT:${serial}`;
/** Профиль скорости по названию тарифа (в общей сборке его задаёт продуктовый каталог). */
import { profileForTariff, targetProfileOf } from './profiles.ts';
export { profileForTariff, targetProfileOf };

type Ins = (sql: string, ...args: Array<string | number | null>) => unknown;
type Loc = (l: { id: string; parent: string | null; level: string; name: string; full_name: string; rka_id: string | null; origin: string; floor?: number | null;
  number?: string | null; b?: Building | null }) => unknown;

/** Полный сброс к начальному состоянию демо. Выполняется одной транзакцией — дашборд обновится сам. */
/** Сброс демо. prune: true — для живого стенда (сервер, npm run reset, пульт, MCP): сидовые дубли сценариев удаляются (14.12),
 *  без него — полный набор сида для автотестов (check.ts опирается на ORD-0801, ORD-0902, DAL-ONT-002). */
export function resetDemo(db: Db, opts: { prune?: boolean } = {}) {
  const seed = JSON.parse(readFileSync(resolve(ROOT, 'db/seed.json'), 'utf8')) as Seed;
  const RECEIVED_AT = '2026-11-01T06:00:00.000Z';
  const STOCK_AT = '2026-11-25T06:00:00.000Z';
  const NOW = new Date().toISOString();
  const SEED_ACTOR = 'system:seed';
  tx(db, () => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const t of TABLES_IN_DELETE_ORDER) db.exec(`DELETE FROM ${t}`);
    db.exec(`DELETE FROM sqlite_sequence WHERE name IN ('events','terminal_history','outbox')`);
    const ins: Ins = (sql, ...args) => db.prepare(sql).run(...args);
    const boxName = (id: string) => (db.prepare('SELECT name FROM boxes WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? id;
    const ev = (at: string, action: string, orderId: string | null, summary: string, data: object, extra: { ont?: string | null; port?: string | null; source?: string | null } = {}) =>
      ins(`INSERT INTO events(at, action, order_id, ont_serial, port_id, channel, source, actor, summary, data) VALUES(?,?,?,?,?, 'seed', ?, ?, ?, ?)`,
        at, action, orderId, extra.ont ?? null, extra.port ?? null, extra.source ?? null, SEED_ACTOR, summary, JSON.stringify(data));
    const hist = (h: { serial: string; at: string; action: string; from: string | null; to: string; order?: string | null; installer?: string | null;
      warehouse?: string | null; address?: string | null; box?: string | null; port?: string | null; doc?: string | null; note: string }) =>
      ins(`INSERT INTO terminal_history(serial, at, action, from_status, to_status, order_id, installer_id, warehouse_id, address_id, box_id, port_id, actor, document_ref, note)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, h.serial, h.at, h.action, h.from, h.to, h.order ?? null, h.installer ?? null, h.warehouse ?? null,
      h.address ?? null, h.box ?? null, h.port ?? null, SEED_ACTOR, h.doc ?? null, h.note);
    const loc: Loc = (l) =>
      ins(`INSERT INTO locations(id, parent_id, level, name, full_name, rka_id, origin, floor, number, lat, lon, geo_source, geo_accuracy_m, geo_measured_at, geo_status, developer, build_model, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      l.id, l.parent, l.level, l.name, l.full_name, l.rka_id, l.origin, l.floor ?? null, l.number ?? null,
      l.b?.lat ?? null, l.b?.lon ?? null, l.b?.geo_source ?? null, l.b?.geo_accuracy_m ?? null, l.b?.geo_measured_at ?? null, l.b?.geo_status ?? null,
      l.level === 'building' ? (l.b?.developer ?? null) : null, l.level === 'building' ? (l.b?.build_model ?? null) : null, RECEIVED_AT);

    /* ── Регион, каталог, склад, инсталляторы ── */
    for (const r of seed.locations.regions) loc({ id: r.id, parent: null, level: 'region', name: r.name, full_name: r.name, rka_id: r.rka_id, origin: 'rka' });
    for (const s of seed.resource_specs) ins('INSERT INTO resource_specs(id, category, name, version, port_count, attrs) VALUES(?,?,?,1,?,?)', s.id, s.category, s.name, s.port_count ?? null, JSON.stringify(s.attrs));
    for (const p of seed.service_profiles) ins('INSERT INTO service_profiles VALUES(?,?,?,?,?)', p.id, p.name, p.kind, p.down_mbps, p.up_mbps);
    for (const w of seed.warehouses) ins('INSERT INTO warehouses VALUES(?,?)', w.id, w.name);
    for (const i of seed.installers) ins('INSERT INTO installers VALUES(?,?,?)', i.id, i.name, i.phone);

    /* ── Реальная сеть с. Маншук (исполнительная схема) и ЖК ── */
    const mdus = loadManshuk(db, ins, loc, RECEIVED_AT, SEED_ACTOR);

    // Демо: дома с тестовыми заказами считаются обследованными — шкаф из схемы подтверждён.
    for (const id of seed.surveyed.addresses) {
      ins(`UPDATE addresses SET feasibility = 'confirmed', note = ? WHERE id = ? AND serving_box_id IS NOT NULL`, seed.surveyed.note, id);
    }
    /** Помещение заказа: квартира МКД или частный дом целиком (дом = одно помещение). */
    const dwellingOf = (o: SeedOrder) => {
      const a = db.prepare('SELECT location_id FROM addresses WHERE id = ?').get(o.address_id) as { location_id: string };
      if (o.apartment) {
        const u = db.prepare(`SELECT u.id FROM locations u JOIN locations e ON e.id = u.parent_id WHERE u.level = 'unit' AND u.number = ? AND (e.id = ? OR e.parent_id = ?)`)
          .get(o.apartment, a.location_id, a.location_id) as { id: string } | undefined;
        return u?.id ?? null;
      }
      const l = db.prepare(`SELECT level FROM locations WHERE id = ?`).get(a.location_id) as { level: string } | undefined;
      return l?.level === 'building' ? a.location_id : null;
    };

    /* ── УТО: склад ── */
    const early = new Set(seed.orders.filter((o) => o.status === 'installed' && o.at && o.at < STOCK_AT).map((o) => o.ont));
    for (const t of seed.terminals) {
      ins(`INSERT INTO terminals(serial, kind, model, spec_id, status, warehouse_id, qr_payload, updated_at) VALUES(?,?,?,?, 'in_stock', 'WH-TEST', ?, ?)`,
        t.serial, t.kind, t.model, t.spec, t.kind === 'ONT' ? qrPayloadOf(t.serial) : null, STOCK_AT);
      hist({ serial: t.serial, at: early.has(t.serial) ? RECEIVED_AT : STOCK_AT, action: 'received', from: null, to: 'in_stock', warehouse: 'WH-TEST',
        doc: 'Приходная накладная № ПН-2026/0417 (демо)', note: 'Оприходован на тестовый склад' });
    }

    /* ── ЖК: ONT в каждой квартире (модель застройщика), Free 1 Мбит/с до оплаты ── */
    const PI = seed.preinstalled;
    const piMdu = mdus.find((m) => m.building === PI.building);
    if (!piMdu) throw new Error(`seed.json preinstalled.building ${PI.building}: такого ЖК нет в seed-manshuk.json`);
    const lineOfUnit = new Map<string, { serial: string; port: string; box: string; unit: string; service: string; address: string }>();
    for (const mdu of mdus) {
    for (const e of mdu.entrances) for (let apt = e.from; apt <= e.to; apt++) {
      const address = e.address_id;
      const serial = `${mdu.ont_prefix}${pad(apt)}`;
      const portId = `${e.box_id}-P${pad(apt - e.from + 1)}`;
      const unit = unitIdOf(mdu.code, apt);
      const svcId = `SVC-LINE-${mdu.code}-${pad(apt, 3)}`;
      ins(`INSERT INTO terminals(serial, kind, model, spec_id, status, port_id, address_id, unit_id, qr_payload, updated_at) VALUES(?, 'ONT', ?, NULL, 'installed', ?, ?, ?, ?, ?)`,
        serial, mdu.ont_model, portId, address, unit, qrPayloadOf(serial), RECEIVED_AT);
      hist({ serial, at: RECEIVED_AT, action: 'preinstalled', from: null, to: 'installed', address, box: e.box_id, port: portId,
        note: `Установлен в квартире застройщиком${mdu.developer ? ` (${mdu.developer})` : ''}: кв. ${apt}` });
      ins(`UPDATE box_ports SET state = 'occupied', ont_serial = ?, unit_id = ?, updated_at = ? WHERE id = ?`, serial, unit, RECEIVED_AT, portId);
      const exc = mdu === piMdu ? PI.exceptions[String(apt)] : undefined;
      const actAt = shift(RECEIVED_AT, 20);
      ins(`INSERT INTO services(id, order_id, unit_id, port_id, ont_serial, profile_id, status, source, reason, event_id, updated_at, activated_at, baseline_at)
           VALUES(?, NULL, ?, ?, ?, 'WELCOME-1M', ?, 'simulator', ?, ?, ?, ?, ?)`,
        svcId, unit, portId, serial, exc ? 'activation_failed' : 'active', exc?.reason ?? null, `SEED-ACT-${svcId}`, actAt, exc ? null : actAt, RECEIVED_AT);
      ins(`INSERT INTO activation_events(event_id, order_id, service_id, ont_serial, status, source, occurred_at, reason, received_at, applied, fingerprint)
           VALUES(?, NULL, ?, ?, ?, 'simulator', ?, ?, ?, 1, 'seed')`, `SEED-ACT-${svcId}`, svcId, serial, exc ? 'failed' : 'active', actAt, exc?.reason ?? null, actAt);
      lineOfUnit.set(unit, { serial, port: portId, box: e.box_id, unit, service: svcId, address });
    }
    ins(`INSERT INTO events(at, action, channel, actor, summary, data) VALUES(?, 'developer_handover', 'seed', ?, ?, ?)`, RECEIVED_AT, SEED_ACTOR,
      `ЖК ${mdu.street}, д. ${mdu.number} (${mdu.title}): ONT в каждой из ${mdu.flats} квартир (подъездов ${mdu.entrances.length}). Линии включены на профиле Free 1 Мбит/с.`,
      JSON.stringify({ building: mdu.building, lines: mdu.flats }));
    }

    /* ── Заказы ── */
    for (const o of seed.orders) {
      const at = o.at ?? '2026-11-29T08:00:00.000Z';
      const created = shift(at, -60 * 24 * 2);
      const unit = dwellingOf(o);
      ins(`INSERT INTO orders(id, address_id, unit_id, customer, apartment, tariff, status, created_at) VALUES(?,?,?,?,?,?, 'new', ?)`,
        o.id, o.address_id, unit, o.customer, o.apartment ?? null, o.tariff, created);

      if (o.line) {
        // Жилец оформил договор на готовую линию квартиры — без выезда инсталлятора.
        const line = lineOfUnit.get(unit ?? '');
        if (!line) throw new Error(`seed.json ${o.id}: у квартиры ${o.apartment} (${o.address_id}) нет линии ЖК`);
        ins(`UPDATE orders SET status = 'installed', installed_at = ?, no_truck_roll = 1 WHERE id = ?`, at, o.id);
        ins(`UPDATE box_ports SET order_id = ?, updated_at = ? WHERE id = ?`, o.id, at, line.port);
        ins(`UPDATE terminals SET order_id = ?, ownership = ?, updated_at = ? WHERE serial = ?`, o.id, o.ownership ?? 'operator', at, line.serial);
        hist({ serial: line.serial, at, action: 'assigned', from: 'installed', to: 'installed', order: o.id, address: line.address, box: line.box, port: line.port,
          note: `Закреплён за абонентом по заказу ${o.id} (без выезда инсталлятора)${o.ownership === 'installment' ? '; рассрочка 12 мес.' : ''}` });
        const paidAt = shift(at, 30);
        const profile = o.downgraded ? 'BB-100' : (o.profile ?? 'WELCOME-1M');
        ins(`UPDATE services SET order_id = ?, profile_id = ?, updated_at = ? WHERE id = ?`, o.id, profile, paidAt, line.service);
        ev(at, 'line_assigned', o.id, `${o.id}: абонент оформлен на готовую линию кв. ${o.apartment}. Выезд инсталлятора не нужен.`,
          { apartment: o.apartment, port: line.port }, { ont: line.serial, port: line.port });
        ev(paidAt, 'service_profile_changed', o.id, `Профиль ${o.id}: Free 1 Мбит/с → ${profile} (оплата из биллинга).`, { from: 'WELCOME-1M', to: profile }, { source: 'billing' });
        ins(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint) VALUES(?,?, 'profile_change', ?, 'billing', ?, ?, 'seed')`, `SEED-BILL-${o.id}-1`, o.id, profile, paidAt, paidAt);
        if (o.downgraded) {
          const downAt = shift(at, 60 * 24 * 14);
          ins(`UPDATE services SET profile_id = 'WELCOME-1M', updated_at = ? WHERE id = ?`, downAt, line.service);
          ins(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint) VALUES(?,?, 'profile_change', 'WELCOME-1M', 'billing', ?, ?, 'seed')`, `SEED-BILL-${o.id}-2`, o.id, downAt, downAt);
          ev(downAt, 'service_profile_changed', o.id, `Предоплата ${o.id} закончилась: профиль ${profile} → Free 1 Мбит/с. Связь у абонента сохраняется.`,
            { from: profile, to: 'WELCOME-1M' }, { source: 'billing' });
        }
        continue;
      }
      if (o.status === 'new' || !o.box || !o.port) continue;

      const box = boxName(o.box);
      const portId = `${o.box}-P${pad(o.port)}`;
      const reservedAt = shift(at, -180);
      const issuedAt = shift(at, -120);
      ev(reservedAt, 'port_reserved', o.id, `${box}, порт ${o.port} зарезервирован под ${o.id}.`, { box, port: o.port, available: null }, { port: portId });

      if (o.ont && o.installer_id) {
        hist({ serial: o.ont, at: issuedAt, action: 'issued', from: 'in_stock', to: 'issued', order: o.id, installer: o.installer_id, warehouse: 'WH-TEST',
          doc: `Наряд НР-${o.id} (демо)`, note: 'Выдан со склада' });
        ev(issuedAt, 'terminal_issued', o.id, `ONT ${o.ont} выдан инсталлятору ${o.installer_id} под ${o.id}.`, { installer: o.installer_id }, { ont: o.ont });
      }

      if (o.status === 'port_reserved' || o.status === 'issued') {
        // Срок резерва считаем от текущего момента, чтобы демо-резервы не истекали при запуске в другой день.
        const until = o.status === 'issued' ? null : shift(NOW, 60 * 48);
        ins(`UPDATE box_ports SET state = 'reserved', order_id = ?, reserved_until = ?, updated_at = ? WHERE id = ?`, o.id, until, reservedAt, portId);
        ins(`UPDATE orders SET status = 'port_reserved' WHERE id = ?`, o.id);
        if (o.status === 'issued' && o.ont) {
          ins(`UPDATE terminals SET status = 'issued', warehouse_id = NULL, installer_id = ?, order_id = ?, updated_at = ? WHERE serial = ?`, o.installer_id ?? null, o.id, issuedAt, o.ont);
        }
      }

      if (o.status === 'cancelled') {
        ins(`UPDATE orders SET status = 'cancelled', cancelled_at = ? WHERE id = ?`, at, o.id);
        if (o.ont) {
          ins(`UPDATE terminals SET status = 'return_pending', warehouse_id = NULL, installer_id = ?, order_id = ?, updated_at = ? WHERE serial = ?`, o.installer_id ?? null, o.id, at, o.ont);
          hist({ serial: o.ont, at, action: 'return_pending', from: 'issued', to: 'return_pending', order: o.id, installer: o.installer_id ?? null,
            note: 'Заказ отменён до монтажа. Ожидается фактический возврат на склад.' });
        }
        ev(at, 'reservation_released', o.id, `Резерв ${box}, порт ${o.port} снят: заказ ${o.id} отменён до монтажа.`, { box, port: o.port, ont: o.ont ?? null }, { port: portId, ont: o.ont });
      }

      if (o.status === 'installed' && o.ont) {
        ins(`UPDATE box_ports SET state = 'occupied', order_id = ?, ont_serial = ?, unit_id = ?, updated_at = ? WHERE id = ?`, o.id, o.ont, unit, at, portId);
        ins(`UPDATE terminals SET status = 'installed', warehouse_id = NULL, installer_id = ?, order_id = ?, port_id = ?, address_id = ?, unit_id = ?, updated_at = ? WHERE serial = ?`,
          o.installer_id ?? null, o.id, portId, o.address_id, unit, at, o.ont);
        hist({ serial: o.ont, at, action: 'installed', from: 'issued', to: 'installed', order: o.id, installer: o.installer_id ?? null, address: o.address_id,
          box: o.box, port: portId, doc: `Акт монтажа АМ-${o.id} (демо)`, note: `Установлен: ${box}, порт ${o.port}` });
        ins(`UPDATE orders SET status = 'installed', installed_at = ? WHERE id = ?`, at, o.id);
        ev(at, 'installation_confirmed', o.id, `Монтаж подтверждён: ONT ${o.ont} → ${box}, порт ${o.port}.`, { box, port: o.port }, { ont: o.ont, port: portId });

        const svcId = `SVC-${o.id}`;
        const st = o.service_status ?? 'pending_activation';
        const evAt = shift(at, 15);
        const done = st === 'active' || st === 'activation_failed';
        const reason = st === 'activation_failed' ? (o.reason ?? 'Причина не указана') : null;
        ins(`INSERT INTO services(id, order_id, unit_id, port_id, ont_serial, profile_id, status, source, reason, event_id, updated_at, activated_at, baseline_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, svcId, o.id, unit, portId, o.ont, profileForTariff(o.tariff), st, done ? 'simulator' : null, reason,
          done ? `SEED-ACT-${o.id}` : null, done ? evAt : at, st === 'active' ? evAt : null, at);
        if (done) {
          const ok = st === 'active';
          ins(`INSERT INTO activation_events(event_id, order_id, service_id, ont_serial, status, source, occurred_at, reason, received_at, applied, fingerprint)
               VALUES(?,?,?,?,?, 'simulator', ?, ?, ?, 1, 'seed')`, `SEED-ACT-${o.id}`, o.id, svcId, o.ont, ok ? 'active' : 'failed', evAt, reason, evAt);
          ev(evAt, ok ? 'activation_succeeded' : 'activation_failed', o.id,
            ok ? `Услуга по ${o.id} активна. Подтверждение получено: Симулятор.` : `Ошибка активации по ${o.id}: ${reason}.`,
            { event_id: `SEED-ACT-${o.id}`, reason }, { ont: o.ont, port: portId, source: 'simulator' });
        }
      }
    }

    /* ── TR-069 (симулятор ACS): исключения. Остальные установленные роутеры на связи — это выводится из учёта ── */
    const DAY = 86_400_000;
    const offlineAt = new Date(Date.now() - 5 * DAY - 3 * 3_600_000).toISOString();
    // ORD-0802: ONT не зарегистрирован на OLT — до ACS не доходит ни одного Inform
    ins('INSERT INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at) VALUES(?,?,?,?,?,?)', 'DAL-ONT-007', 0, null, null, 'Ни разу не выходил на связь: ONT не зарегистрирован на OLT', NOW);
    // кв. 10 ЖК ул. Целинная, 2: был на связи, потом пропал — в квартире отключили питание (симуляция)
    ins('INSERT INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at) VALUES(?,?,?,?,?,?)', `${piMdu.ont_prefix}10`, 0, offlineAt, shift(offlineAt, -12 * 24 * 60), 'Был на связи и пропал — чаще всего в квартире отключили питание.', NOW);

    /* ── Подписчики шины (consumer groups соседних команд) ── */
    for (const c of seed.bus_consumers) for (const t of c.topics) ins('INSERT INTO bus_consumers VALUES(?,?,0,?)', c.group, t, NOW);

    /* ── WFM: виды работ, бригада, смены, материалы и наряды на сегодня ── */
    seedWfm(db, ins, SEED_ACTOR);
    /* ── Аварии, белый список, загрузки и расхождения ── */
    seedAssurance(db, SEED_ACTOR);

    ins(`INSERT INTO events(at, action, channel, actor, summary) VALUES(?, 'demo_reset', 'seed', ?, ?)`, NOW, SEED_ACTOR,
      `Демо-данные загружены: сеть с. Маншук по исполнительной схеме, ЖК ${mdus.map((m) => `${m.street}, д. ${m.number}`).join(' и ')} с ONT в каждой квартире, тестовые заказы на частных домах. ORD-1001 ждёт резерва, ORD-1004 — обследования, DAL-ONT-003 на складе.`);
  });
  if (opts.prune) tx(db, () => { purgeOrders(db, DEMO_DUPLICATES.orders, DEMO_DUPLICATES.workOrders, 'Демо-стенд без дублей сценариев'); });
}

/* ───────────── Сеть с. Маншук: db/seed-manshuk.json ───────────── */

type ManshukSeed = {
  geo: { source: string; accuracy_m: number; measured_at: string };
  locality: { id: string; parent: string; name: string; rka_id: string | null; kato: string };
  streets: Array<{ id: string; name: string }>;
  buildings: Array<{ id: string; code: string; parent: string; number: string | null; title: string | null; kind: string; lat: number; lon: number }>;
  addresses: Array<{ id: string; location_id: string; name: string; house: string | null; lat: number; lon: number; serving_box_id: string | null; note: string }>;
  resource_specs: Array<{ id: string; category: string; name: string; port_count?: number; attrs: object }>;
  olt: { id: string; name: string; site: string; pon_capacity: number };
  olt_ports: Array<{ id: string; olt_id: string; name: string; slot: number; number: number }>;
  switch: { id: string; name: string; spec: string; model: string; serial: string; site: string; cabinet: string; locks: number; ports: Record<string, string> };
  site: { id: string; lat: number; lon: number };
  splitters: Array<{ id: string; name: string; ratio: string | null; outputs: number | null; olt_port_id: string; spec: string; parent: string | null; parent_output: number | null; location: string; closure: string | null }>;
  boxes: Array<{ id: string; name: string; capacity: number; splitter_id: string | null; spec: string; location: string; location_id: string | null; lit_ports: Record<string, number>; lat: number; lon: number }>;
  structures: Array<{ id: string; kind: string; name: string; lat: number | null; lon: number | null; note: string | null; parent?: string; spec?: string }>;
  cable_segments: Array<{ id: string; cable_name: string; fibers: number; from_id: string; to_id: string; length_m: number | null; geometry: number[][]; note: string | null }>;
  /** ЖК посёлка (решение заказчика): здание — из buildings, сеть (PON, сплиттеры, ОРКСПн подъездов, кабель) — в общих списках выше. */
  mdu: Array<{
    building: { id: string; code: string; title: string; developer: string | null };
    entrances: Array<{ n: number; from: number; to: number; floors: number; per_floor: number; address_id: string; box_id: string }>;
    ont_serial_prefix: string; ont_model: string;
  }>;
};

/**
 * Загружает сеть Маншука в те же таблицы, что и демо (адреса TMF673, каталог TMF634, ресурсы TMF639, геоточки TMF675).
 * Чего нет на схеме, не выдумываем: адреса «требуют проверки» (unverified), модель и серийный номер коммутатора — «не указаны».
 */
function loadManshuk(db: Db, ins: Ins, loc: Loc, at: string, actor: string) {
  const M = JSON.parse(readFileSync(resolve(ROOT, 'db/seed-manshuk.json'), 'utf8')) as ManshukSeed;
  const g = M.geo;
  const geoB = (lat: number, lon: number) => ({ lat, lon, geo_source: g.source, geo_accuracy_m: g.accuracy_m, geo_measured_at: g.measured_at, geo_status: 'unconfirmed' as const,
    developer: null, build_model: 'classic' as const }) as unknown as Building;
  const L = M.locality;
  loc({ id: L.id, parent: L.parent, level: 'locality', name: L.name, full_name: L.name, rka_id: L.rka_id, origin: 'manual' });
  const street = new Map(M.streets.map((s) => [s.id, s.name]));
  for (const s of M.streets) loc({ id: s.id, parent: L.id, level: 'street', name: s.name, full_name: `${L.name}, ${s.name}`, rka_id: null, origin: 'manual' });
  for (const b of M.buildings) {
    const name = b.title ?? (b.number ? `д. ${b.number}` : 'б/н');
    const full = `${L.name}, ${street.get(b.parent) ? `${street.get(b.parent)}, ${b.title ?? (b.number ?? 'б/н')}` : (b.title ?? (b.number ? `д. ${b.number}` : 'дом б/н'))}`;
    loc({ id: b.id, parent: b.parent, level: 'building', name, full_name: full, rka_id: null, origin: 'manual', number: b.number, b: geoB(b.lat, b.lon) });
    ins('INSERT INTO geo_history(object_type, object_id, lat, lon, source, accuracy_m, at, actor) VALUES(?,?,?,?,?,?,?,?)', 'building', b.id, b.lat, b.lon, g.source, g.accuracy_m, g.measured_at, actor);
  }
  for (const s of M.resource_specs) ins('INSERT INTO resource_specs(id, category, name, version, port_count, attrs) VALUES(?,?,?,1,?,?)', s.id, s.category, s.name, s.port_count ?? null, JSON.stringify(s.attrs));

  ins('INSERT INTO olts(id, name, site, pon_capacity) VALUES(?,?,?,?)', M.olt.id, M.olt.name, M.olt.site, M.olt.pon_capacity);
  for (const p of M.olt_ports) ins('INSERT INTO olt_ports VALUES(?,?,?,?,?)', p.id, p.olt_id, p.name, p.slot, p.number);
  const sw = M.switch;
  ins(`INSERT INTO switches(id, name, spec_id, model, serial, port_count, site, cabinet, locks, status) VALUES(?,?,?,?,?,?,?,?,?, 'installed')`,
    sw.id, sw.name, sw.spec, sw.model, sw.serial, 24, sw.site, sw.cabinet, sw.locks);
  for (let k = 1; k <= 24; k++) ins('INSERT INTO switch_ports VALUES(?,?,?,?)', sw.id, k, sw.ports[String(k)] ? 'occupied' : 'free', sw.ports[String(k)] ?? null);
  for (const [type, id] of [['olt', M.olt.id], ['switch', sw.id]] as const) {
    ins('INSERT INTO geo_points VALUES(?,?,?,?,?,?,?,?)', type, id, M.site.lat, M.site.lon, g.source, g.accuracy_m, g.measured_at, actor);
    ins('INSERT INTO geo_history(object_type, object_id, lat, lon, source, accuracy_m, at, actor) VALUES(?,?,?,?,?,?,?,?)', type, id, M.site.lat, M.site.lon, g.source, g.accuracy_m, g.measured_at, actor);
  }

  const specOf = (k: string) => ({ pole: 'POLE', manhole: 'MANHOLE-KKS', closure: 'OMSP', site: null } as Record<string, string | null>)[k];
  // Тип узла из схемы (ОМСп / ОПСп), иначе — по виду; коэффициент деления, которого нет на схеме, — пустой (не заполняем)
  for (const s of M.structures) {
    ins(`INSERT INTO structures(id, kind, name, spec_id, locality_id, parent_id, lat, lon, geo_source, geo_accuracy_m, geo_measured_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      s.id, s.kind, s.name, s.spec ?? specOf(s.kind), L.id, s.parent ?? null, s.lat, s.lon, s.lat == null ? null : g.source, s.lat == null ? null : g.accuracy_m, s.lat == null ? null : g.measured_at, s.note);
  }
  for (const s of M.splitters) {
    ins(`INSERT INTO splitters(id, name, ratio, outputs, olt_port_id, odf_id, spec_id, odf_port, parent_splitter_id, parent_output, location, closure_id) VALUES(?,?,?,?,?, NULL, ?, NULL, ?,?,?,?)`,
      s.id, s.name, s.ratio ?? '', s.outputs ?? 0, s.olt_port_id, s.spec, s.parent, s.parent_output, s.location, s.closure);
  }
  for (const b of M.boxes) {
    ins('INSERT INTO boxes(id, name, spec_id, capacity, splitter_id, location_id, location) VALUES(?,?,?,?,?,?,?)', b.id, b.name, b.spec, b.capacity, b.splitter_id, b.location_id, b.location);
    for (let n = 1; n <= b.capacity; n++) {
      ins(`INSERT INTO box_ports(id, box_id, number, splitter_output, condition, state, updated_at) VALUES(?,?,?,?, 'ok', 'free', ?)`,
        `${b.id}-P${String(n).padStart(2, '0')}`, b.id, n, b.lit_ports[String(n)] ?? null, at);
    }
    ins('INSERT INTO geo_points VALUES(?,?,?,?,?,?,?,?)', 'box', b.id, b.lat, b.lon, g.source, g.accuracy_m, g.measured_at, actor);
    ins('INSERT INTO geo_history(object_type, object_id, lat, lon, source, accuracy_m, at, actor) VALUES(?,?,?,?,?,?,?,?)', 'box', b.id, b.lat, b.lon, g.source, g.accuracy_m, g.measured_at, actor);
  }
  for (const a of M.addresses) {
    // Точка обслуживания по схеме: шкаф известен, но порт и линия не подтверждены обследованием → «требуется проверка».
    ins('INSERT INTO addresses(id, location_id, name, house, entrance, lat, lon, serving_box_id, feasibility, note) VALUES(?,?,?,?, NULL, ?,?,?, ?, ?)',
      a.id, a.location_id, a.name, a.house, a.lat, a.lon, a.serving_box_id, 'unverified', a.note);
  }
  for (const c of M.cable_segments) {
    ins(`INSERT INTO cable_segments(id, cable_name, spec_id, fibers, from_id, to_id, length_m, geometry, locality_id, note) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      c.id, c.cable_name, `CABLE-OK${c.fibers}`, c.fibers, c.from_id, c.to_id, c.length_m, JSON.stringify(c.geometry), L.id, c.note);
  }
  const mdus = M.mdu.map((D) => loadMdu(M, D, ins, loc, at));
  ins(`INSERT INTO events(at, action, channel, actor, summary, data) VALUES(?, 'network_imported', 'seed', ?, ?, ?)`, at, actor,
    `Сеть с. Маншук загружена по исполнительной схеме: ${M.boxes.length} шкафов, ${M.structures.filter((s) => s.kind === 'pole').length} опор, ${M.cable_segments.length} участков кабеля, ${M.buildings.length} домов. Координаты — привязка к OSM, ±${g.accuracy_m} м.`,
    JSON.stringify({ locality: L.id, kato: L.kato }));
  return mdus;
}

/**
 * ЖК: здание уже загружено из buildings — здесь оно становится многоквартирным (подъезды, квартиры, модель застройщика).
 * Квартиры подъезда N — на портах 1…k его ОРКСПн (box_id), точка обслуживания — адрес подъезда (address_id):
 * если адрес есть в схеме (ADDR-MNS-028), он переносится на подъезд, иначе создаётся.
 */
function loadMdu(M: ManshukSeed, D: ManshukSeed['mdu'][number], ins: Ins, loc: Loc, at: string) {
  const B = D.building, L = M.locality;
  const bs = M.buildings.find((b) => b.id === B.id);
  if (!bs) throw new Error(`${B.id}: здания ЖК нет в buildings`);
  const street = M.streets.find((s) => s.id === bs.parent);
  if (!street || !bs.number) throw new Error(`${B.id}: у ЖК должны быть улица и номер дома`);
  const flats = D.entrances.reduce((n, e) => n + (e.to - e.from + 1), 0);
  const base = `${L.name}, ${street.name}, ${bs.number}`;
  ins(`UPDATE locations SET name = ?, full_name = ?, developer = ?, build_model = 'preinstalled' WHERE id = ?`, B.title, `${base} (${B.title})`, B.developer, B.id);
  const geo = { lat: bs.lat, lon: bs.lon, geo_source: null, geo_accuracy_m: null, geo_measured_at: null, geo_status: 'unconfirmed' as const, developer: B.developer, build_model: 'preinstalled' as const };
  for (const e of D.entrances) {
    const box = M.boxes.find((b) => b.id === e.box_id);
    if (!box || box.capacity < e.to - e.from + 1) throw new Error(`${B.id}, подъезд ${e.n}: ОРКСПн ${e.box_id} нет или в ней меньше портов, чем квартир`);
    const eid = entranceIdOf(B.code, e.n);
    loc({ id: eid, parent: B.id, level: 'entrance', name: `Подъезд ${e.n}`, full_name: `${base}, подъезд ${e.n}`, rka_id: null, origin: 'manual', number: String(e.n), b: geo });
    for (let apt = e.from; apt <= e.to; apt++) {
      loc({ id: unitIdOf(B.code, apt), parent: eid, level: 'unit', name: `кв. ${apt}`, full_name: `${base}, кв. ${apt}`, rka_id: null, origin: 'manual',
        floor: Math.floor((apt - e.from) / e.per_floor) + 1, number: String(apt), b: geo });
    }
    const note = `${B.title}: ONT в каждой квартире (кв. ${e.from}–${e.to} — порты 1–${e.to - e.from + 1} ${box.name}).`;
    if (M.addresses.some((a) => a.id === e.address_id)) {
      ins(`UPDATE addresses SET location_id = ?, name = ?, entrance = ?, serving_box_id = ?, feasibility = 'confirmed', note = ? WHERE id = ?`,
        eid, D.entrances.length > 1 ? `${base}, подъезд ${e.n}` : base, String(e.n), e.box_id, note, e.address_id);
    } else {
      ins(`INSERT INTO addresses(id, location_id, name, house, entrance, lat, lon, serving_box_id, feasibility, note) VALUES(?,?,?,?,?,?,?,?, 'confirmed', ?)`,
        e.address_id, eid, D.entrances.length > 1 ? `${base}, подъезд ${e.n}` : base, bs.number, String(e.n), bs.lat, bs.lon, e.box_id, note);
    }
  }
  return { building: B.id, code: B.code, title: B.title, developer: B.developer, street: street.name, number: bs.number, flats, entrances: D.entrances,
    ont_prefix: D.ont_serial_prefix, ont_model: D.ont_model };
}
