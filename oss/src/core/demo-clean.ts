/**
 * Очистка демонстрационных данных (решение 14.12.2026): на стенде остаётся по одному показательному примеру каждого сценария,
 * тестовые заявки абонентов удаляются вместе с их нарядами, событиями и резервами; ресурсы возвращаются в исходное состояние.
 *
 * Правила возврата ресурсов:
 *   - порт заявки в частном доме — свободен; ONT, выданный или установленный по заявке, — на склад, откуда он пришёл (по истории);
 *   - квартира ЖК (ONT застройщика) — ONT остаётся по адресу, линия возвращается в Welcome 1 Мбит/с без абонента;
 *   - наряды, визиты, назначения, отметки на месте, удержания времени — удаляются, расписание инсталлятора свободно;
 *   - израсходованные по удалённым нарядам материалы возвращаются в остаток инсталлятора.
 * Используется: живой стенд (src/scripts/clean-demo.ts) и сброс демо для стенда (resetDemo(db, { prune: true })).
 * Автотесты (check.ts) работают на полном наборе сида — им нужны и дубли.
 */
import type { Db } from './db.ts';

/** Сидовые дубли (тот же тип, причина, этап и действие, что у оставленного примера) — удаляются со стенда. */
export const DEMO_DUPLICATES = {
  orders: ['ORD-0704', 'ORD-0806', 'ORD-0801', 'ORD-0902', 'ORD-0803', 'ORD-2101'],
  workOrders: ['WO-0410', 'WO-0403'],
};
/** Сидовые демонстрационные сценарии, которые остаются (для фильтра «Демонстрационные» и отчёта). */
export const DEMO_KEPT = {
  orders: ['ORD-0701', 'ORD-0702', 'ORD-0703', 'ORD-0802', 'ORD-0804', 'ORD-0805', 'ORD-0807', 'ORD-0901', 'ORD-1001', 'ORD-1004', 'ORD-2102', 'ORD-2103'],
  workOrders: ['WO-0401', 'WO-0402', 'WO-0404', 'WO-0405', 'WO-0406', 'WO-0407', 'WO-0408', 'WO-0409'],
};
export const isDemoOrder = (id: string | null | undefined) => !!id && (DEMO_KEPT.orders.includes(id) || DEMO_DUPLICATES.orders.includes(id));
export const isDemoWorkOrder = (id: string | null | undefined) => !!id && (DEMO_KEPT.workOrders.includes(id) || DEMO_DUPLICATES.workOrders.includes(id));

type Row = Record<string, any>;
export type CleanReport = Record<string, number>;

export function purgeOrders(db: Db, orderIds: string[], extraWorkOrders: string[] = [], why = 'Очистка демонстрационных данных'): CleanReport {
  const r: CleanReport = {};
  const add = (k: string, n: number | bigint) => { r[k] = (r[k] ?? 0) + Number(n); };
  const run = (k: string, sql: string, ...a: any[]) => add(k, db.prepare(sql).run(...a).changes);
  const at = new Date().toISOString();
  db.exec('PRAGMA defer_foreign_keys = ON');   // заказ и его наряды удаляются в одной транзакции — ключи проверяются при фиксации
  const homeOf = (serial: string) => (db.prepare(`SELECT warehouse_id FROM terminal_history WHERE serial = ? AND action = 'received' AND warehouse_id IS NOT NULL ORDER BY id LIMIT 1`).get(serial) as Row | undefined)?.warehouse_id
    ?? (db.prepare(`SELECT id FROM warehouses ORDER BY id LIMIT 1`).get() as Row | undefined)?.id ?? null;
  const woIds = new Set<string>(extraWorkOrders);
  for (const oid of orderIds) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(oid) as Row | undefined;
    if (!o) continue;
    for (const w of db.prepare('SELECT id FROM wfm_work_orders WHERE order_id = ?').all(oid) as Row[]) woIds.add(w.id);
    const svcs = db.prepare('SELECT * FROM services WHERE order_id = ?').all(oid) as Row[];
    const ports = new Set<string>([...(db.prepare('SELECT id FROM box_ports WHERE order_id = ?').all(oid) as Row[]).map((p) => p.id), ...svcs.map((s) => s.port_id).filter(Boolean)]);
    const onts = new Set<string>([...(db.prepare('SELECT serial FROM terminals WHERE order_id = ?').all(oid) as Row[]).map((t) => t.serial), ...svcs.map((s) => s.ont_serial).filter(Boolean)]);
    const apartment = String(o.unit_id ?? '').startsWith('LOC-U-');
    run('services', 'DELETE FROM services WHERE order_id = ?', oid);
    for (const pid of ports) {
      const p = db.prepare('SELECT * FROM box_ports WHERE id = ?').get(pid) as Row | undefined;
      if (!p) continue;
      if (apartment && p.ont_serial) {
        // ONT застройщика остаётся: линия без абонента на Welcome 1 Мбит/с (как у остальных свободных квартир)
        db.prepare(`UPDATE box_ports SET order_id = NULL, reserved_until = NULL, updated_at = ? WHERE id = ?`).run(at, pid);
        const vac = db.prepare(`SELECT id FROM services WHERE port_id = ? AND order_id IS NULL AND status = 'active'`).get(pid) as Row | undefined;
        if (!vac) { db.prepare(`INSERT INTO services(id, order_id, unit_id, port_id, ont_serial, profile_id, status, source, updated_at, activated_at, baseline_at, wifi_config_state)
          VALUES(?, NULL, ?, ?, ?, 'WELCOME-1M', 'active', 'simulator', ?, ?, ?, 'DEFAULT')`).run(`SVC-VAC-${pid}-0`, p.unit_id, pid, p.ont_serial, at, at, at); add('vacant_lines_welcome', 1); }
        add('ports_kept_apartment', 1);
      } else {
        run('services', `DELETE FROM services WHERE port_id = ? AND order_id IS NULL`, pid);
        db.prepare(`UPDATE box_ports SET state = 'free', order_id = NULL, ont_serial = NULL, unit_id = NULL, reserved_until = NULL, updated_at = ? WHERE id = ?`).run(at, pid);
        add('ports_freed', 1);
      }
    }
    for (const sn of onts) {
      const t = db.prepare('SELECT * FROM terminals WHERE serial = ?').get(sn) as Row | undefined;
      if (!t) continue;
      const pre = apartment || !!db.prepare(`SELECT 1 FROM terminal_history WHERE serial = ? AND action = 'preinstalled' LIMIT 1`).get(sn);
      run('terminal_history', 'DELETE FROM terminal_history WHERE serial = ? AND order_id = ?', sn, oid);
      if (pre) {
        db.prepare(`UPDATE terminals SET order_id = NULL, ownership = 'operator', updated_at = ? WHERE serial = ?`).run(at, sn);
        add('onts_left_at_address', 1);
      } else {
        const wh = homeOf(sn);
        db.prepare(`UPDATE terminals SET status = 'in_stock', warehouse_id = ?, installer_id = NULL, order_id = NULL, port_id = NULL, address_id = NULL, unit_id = NULL, reserved_wo = NULL, pending_to = NULL, updated_at = ? WHERE serial = ?`).run(wh, at, sn);
        db.prepare(`INSERT INTO terminal_history(serial, at, action, from_status, to_status, warehouse_id, actor, note) VALUES(?,?, 'returned', ?, 'in_stock', ?, 'Очистка демо', ?)`).run(sn, at, t.status, wh, `${why}: заявка ${oid} удалена — возвращён на склад по истории движения`);
        run('device_mgmt', 'DELETE FROM device_mgmt WHERE serial = ?', sn);
        run('device_diag', 'DELETE FROM device_diag WHERE serial = ?', sn);
        add('onts_returned_to_stock', 1);
      }
    }
    for (const t of ['service_events', 'activation_events', 'service_tests', 'oss_visit_requests']) run(t, `DELETE FROM ${t} WHERE order_id = ?`, oid);
    run('oss_demand', 'UPDATE oss_demand SET order_id = NULL WHERE order_id = ?', oid);
    run('events', 'DELETE FROM events WHERE order_id = ?', oid);
    run('outbox', `DELETE FROM outbox WHERE msg_key = ? OR payload LIKE ?`, oid, `%"${oid}"%`);
    // шина (bus_messages) — только дописывается: удаление сдвигает номера сообщений, и подписчики пропускают новые события (14.12)
    run('orders', 'DELETE FROM orders WHERE id = ?', oid);
  }
  purgeWorkOrders(db, [...woIds], r);
  return r;
}

export function purgeWorkOrders(db: Db, ids: string[], r: CleanReport = {}): CleanReport {
  const add = (k: string, n: number | bigint) => { r[k] = (r[k] ?? 0) + Number(n); };
  const run = (k: string, sql: string, ...a: any[]) => add(k, db.prepare(sql).run(...a).changes);
  for (const wo of ids) {
    if (!db.prepare('SELECT 1 FROM wfm_work_orders WHERE id = ?').get(wo)) continue;
    const works = (db.prepare('SELECT id FROM wfm_works WHERE work_order_id = ?').all(wo) as Row[]).map((w) => w.id);
    for (const wk of works) {
      // материалы, списанные по удалённому наряду, возвращаются в остаток инсталлятора
      for (const m of db.prepare('SELECT * FROM wfm_material_moves WHERE work_id = ?').all(wk) as Row[]) {
        db.prepare('UPDATE wfm_material_stock SET quantity = quantity - ? WHERE installer_id = ? AND material_id = ?').run(m.delta, m.installer_id, m.material_id);
        add('materials_restored', 1);
      }
      run('wfm_material_moves', 'DELETE FROM wfm_material_moves WHERE work_id = ?', wk);
      run('wfm_geo_marks', 'DELETE FROM wfm_geo_marks WHERE work_id = ?', wk);
      run('wfm_assignments', 'DELETE FROM wfm_assignments WHERE work_id = ?', wk);
    }
    run('wfm_works', 'DELETE FROM wfm_works WHERE work_order_id = ?', wo);
    run('wfm_appointments', 'DELETE FROM wfm_appointments WHERE work_order_id = ?', wo);
    run('wfm_slot_holds', 'DELETE FROM wfm_slot_holds WHERE work_order_id = ?', wo);
    run('wfm_shadow_decisions', 'DELETE FROM wfm_shadow_decisions WHERE ref = ?', wo);
    for (const g of db.prepare(`SELECT id, items FROM wfm_reassignments WHERE items LIKE ?`).all(`%${wo}%`) as Row[]) {
      const items = (() => { try { return JSON.parse(g.items) as Array<Row>; } catch { return []; } })();
      const left = items.filter((x) => !JSON.stringify(x).includes(wo));
      if (!left.length) run('wfm_reassignments', 'DELETE FROM wfm_reassignments WHERE id = ?', g.id);
      else db.prepare('UPDATE wfm_reassignments SET items = ? WHERE id = ?').run(JSON.stringify(left), g.id);
    }
    run('events', `DELETE FROM events WHERE data LIKE ?`, `%"${wo}"%`);
    run('outbox', `DELETE FROM outbox WHERE msg_key = ? OR payload LIKE ?`, wo, `%"${wo}"%`);
    run('wfm_work_orders', 'DELETE FROM wfm_work_orders WHERE id = ?', wo);
  }
  return r;
}
