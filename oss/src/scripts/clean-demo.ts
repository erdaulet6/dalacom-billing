/**
 * Очистка демо-данных живого стенда (14.12.2026): `npm run clean-demo` — пробный прогон (транзакция откатывается),
 * `npm run clean-demo -- --apply` — применить. Перед применением — резервная копия базы (делается вручную, см. отчёт).
 * Удаляются: тестовые заявки, пришедшие из биллинга (ORD-SO-…), сидовые дубли сценариев, повторная тестовая массовая авария,
 * удержания времени от визитов удалённых заявок. Остаются: сотрудники, инсталляторы, склад и оборудование, сеть, адреса,
 * каталог, настройки, по одному примеру каждого демонстрационного сценария.
 */
import { openDb, dbPath } from '../core/db.ts';
import { DEMO_DUPLICATES, purgeOrders } from '../core/demo-clean.ts';

const apply = process.argv.includes('--apply');
const db = openDb();
const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>).map((t) => t.name);
const count = () => Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT count(*) n FROM "${t}"`).get() as { n: number }).n]));
const before = count();
const test = (db.prepare(`SELECT id FROM orders WHERE id LIKE 'ORD-SO-%' ORDER BY id`).all() as Array<{ id: string }>).map((o) => o.id);
db.exec('BEGIN IMMEDIATE');
let report: Record<string, number> = {};
try {
  report = purgeOrders(db, [...test, ...DEMO_DUPLICATES.orders], DEMO_DUPLICATES.workOrders, 'Очистка демо-данных 14.12');
  // повторная тестовая массовая авария на той же ОРК (12.12, «проверка казахского текста») — дубль SP-0003
  const del = (t: string, ids: string[]) => { for (const id of ids) report[t] = (report[t] ?? 0) + Number(db.prepare(`DELETE FROM ${t} WHERE id = ?`).run(id).changes); };
  del('service_problems', ['SP-0004']); del('incidents', ['INC-MXKKU0KK']); del('alarms', ['ALM-0005', 'ALM-0006']);
  // единственная массовая авария остаётся примером; её линия была тестовой заявкой — ссылка снята с примечанием
  const sp = db.prepare(`SELECT note, affected_service FROM service_problems WHERE id = 'SP-0003'`).get() as { note: string | null; affected_service: string | null } | undefined;
  if (sp && /ORD-SO-/.test(sp.affected_service ?? '')) {
    const notes = (() => { try { return JSON.parse(sp.note ?? '[]'); } catch { return []; } })();
    notes.push({ text: 'Затронутая абонентская линия была тестовой заявкой и удалена при очистке демо-данных 14.12; ветка ОРК и порт — в учёте.', at: new Date().toISOString(), author: 'Очистка демо' });
    db.prepare(`UPDATE service_problems SET affected_service = '[]', note = ? WHERE id = 'SP-0003'`).run(JSON.stringify(notes));
    report.sp_relinked = 1;
  }
  // пустые повторы журнала переназначений «отсутствие» (RSG-0001 — пример из сида, RSG-0003 связан с оставленным WO-0404)
  report.wfm_reassignments = (report.wfm_reassignments ?? 0) + Number(db.prepare(`DELETE FROM wfm_reassignments WHERE reason_code = 'absence' AND items = '[]' AND id NOT IN ('RSG-0001','RSG-0003')`).run().changes);
  // удержания времени визитов из приложения (бронь до оформления заявки) — у удалённых заявок
  report.wfm_slot_holds = (report.wfm_slot_holds ?? 0) + Number(db.prepare(`DELETE FROM wfm_slot_holds WHERE work_order_id IS NULL OR work_order_id NOT IN (SELECT id FROM wfm_work_orders)`).run().changes);
  if (apply) db.exec('COMMIT'); else db.exec('ROLLBACK');
} catch (e) { db.exec('ROLLBACK'); throw e; }
const after = apply ? count() : null;
console.log(`${apply ? 'ПРИМЕНЕНО' : 'ПРОБНЫЙ ПРОГОН (ничего не изменено)'} · ${dbPath()}`);
console.log(`заявок к удалению: ${test.length} тестовых (${test.join(', ')}) + ${DEMO_DUPLICATES.orders.length} сидовых дублей (${DEMO_DUPLICATES.orders.join(', ')})`);
console.log('действия:', JSON.stringify(report));
if (after) console.log('таблица|до|после\n' + tables.filter((t) => before[t] !== after[t]).map((t) => `${t}|${before[t]}|${after[t]}`).join('\n'));
db.close();
