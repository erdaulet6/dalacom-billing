/**
 * Приёмочные проверки (раздел 10 ТЗ) — через настоящий MCP-клиент на отдельной базе data/check.db.
 * Демо-база дашборда не затрагивается.   npm run check
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, ROOT } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { connectMcp } from './mcp-client.ts';
import { createService } from '../core/service.ts';
import { ensureOpsSchema } from '../core/techacc.ts';
import { migrateDown, migrateUp, MIGRATIONS } from '../core/migrations.ts';
import { DatabaseSync } from 'node:sqlite';
import { readXlsx, writeXlsx } from '../core/xlsx.ts';

const DB = resolve(ROOT, process.env.DALACOM_CHECK_DB ?? 'data/check.db');   // своя база проверки: параллельные прогоны не мешают друг другу
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) rmSync(f, { force: true });
{ const db = openDb(DB); resetDemo(db); db.close(); }

const results: Array<{ name: string; ok: boolean; note?: string }> = [];
async function test(name: string, fn: () => Promise<string | void>) {
  try { const note = await fn(); results.push({ name, ok: true, note: note ?? undefined }); process.stdout.write(`  \x1b[32m✔\x1b[0m ${name}${note ? `  \x1b[2m${note}\x1b[0m` : ''}\n`); }
  catch (e) { results.push({ name, ok: false, note: (e as Error).message }); process.stdout.write(`  \x1b[31m✖ ${name}\x1b[0m\n    ${(e as Error).message}\n`); }
}
function expect(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

// Пауза между попытками автотеста по пакету — 2 мин; в проверке сжата (повторы ведёт таймер OSS в MCP-сервере)
process.env.DALACOM_TEST_STEP_MS ??= '20';
process.env.DALACOM_SIM_FIRST_FAIL ??= '1';   // диагностика на месте проверяется учебным сбоем первой проверки
const A = await connectMcp({ dbFile: DB, name: 'check-agent-A' });
const call = A.call;
const okCall = async (tool: string, args: Record<string, unknown>) => {
  const r = await call(tool, args); expect(r.ok, `${tool} → ожидался успех, получено ${JSON.stringify(r.data.error ?? r.data)}`); return r.data;
};
const errCall = async (tool: string, args: Record<string, unknown>, code: string) => {
  const r = await call(tool, args); expect(!r.ok && r.isError, `${tool} → ожидался отказ ${code}, получен успех`);
  expect(r.data.error.code === code, `${tool} → ожидался ${code}, получен ${r.data.error.code}: ${r.data.error.message}`); return r.data.error;
};
const events = () => { const db = openDb(DB); const rows = db.prepare('SELECT action, order_id, ont_serial FROM events ORDER BY id').all() as any[]; db.close(); return rows; };
const historyOf = async (sn: string) => (await okCall('get_terminal', { ont_serial: sn })).history as any[];

console.log('\nDALACOM · приёмочные проверки через MCP (stdio)\n');

/* ── Начальное состояние ── */
await test('ADDR-MNS-029 (ОРКСПн 50/001(1)/3): 8 физических портов, 8 в линии, 6 доступны, 2 заняты', async () => {
  const a = await okCall('check_address', { address_id: 'ADDR-MNS-029' });
  const c = a.counts;
  expect(c.physical === 8 && c.lit === 8 && a.available_ports === 6 && c.occupied === 2 && c.not_lit === 0, JSON.stringify(c));
  expect(a.feasibility === 'available', a.feasibility);
  return `${c.physical}/${c.lit}/${a.available_ports}/${c.occupied}/${c.not_lit}`;
});
await test('ADDR-MNS-001 (не обследован) возвращает «Требуется проверка»', async () => {
  const a = await okCall('check_address', { address_id: 'ADDR-MNS-001' });
  expect(a.feasibility === 'requires_check' && a.label === 'Требуется проверка' && a.available_ports === 0, JSON.stringify(a));
  await errCall('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-001' }, 'ORDER_ADDRESS_MISMATCH');
  return a.reason;
});
await test('Занятые порты не попадают в число доступных', async () => {
  const a = await okCall('check_address', { address_id: 'ADDR-MNS-029' });
  expect(JSON.stringify(a.available_port_numbers) === '[3,4,5,6,7,8]', `доступные: ${a.available_port_numbers}`);
  return `доступны только ${a.available_port_numbers.join(', ')}`;
});
await test('Неизвестные ID → понятные отказы', async () => {
  await errCall('check_address', { address_id: 'ADDR-99' }, 'ADDRESS_NOT_FOUND');
  await errCall('reserve_port', { order_id: 'ORD-404', address_id: 'ADDR-MNS-029' }, 'ORDER_NOT_FOUND');
  await errCall('get_terminal', { ont_serial: 'DAL-ONT-999' }, 'TERMINAL_NOT_FOUND');
});

/* ── Основной сценарий + идемпотентность ── */
await test('reserve_port: ORD-1001 получает порт 3 (наименьший свободный), доступно 6 → 5', async () => {
  const r = await okCall('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-029' });
  expect(r.port_number === 3 && r.port_id === 'ORKSPN-MNS-1-3-P03' && r.available_ports === 5 && r.idempotent === false, JSON.stringify(r));
});
await test('Повтор reserve_port не создаёт второй резерв', async () => {
  const r = await okCall('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-029' });
  expect(r.idempotent === true && r.port_number === 3 && r.available_ports === 5, JSON.stringify(r));
  expect(events().filter((e) => e.action === 'port_reserved' && e.order_id === 'ORD-1001').length === 1, 'в журнале >1 записи о резерве');
});

await test('Только один из двух заказов получает последний свободный порт (два процесса MCP параллельно)', async () => {
  // Соседний дом того же шкафа: обследование подтверждает шкаф из схемы; порты 4–7 занимают другие заказы.
  const sv = await okCall('confirm_survey', { address_id: 'ADDR-MNS-030' });
  expect(sv.from_scheme === true && sv.box_id === 'ORKSPN-MNS-1-3', JSON.stringify(sv));
  for (const n of [4, 5, 6, 7]) {
    await okCall('register_order', { order_id: `ORD-FILL-${n}`, address_id: 'ADDR-MNS-030' });
    expect((await okCall('reserve_port', { order_id: `ORD-FILL-${n}`, address_id: 'ADDR-MNS-030' })).port_number === n, `заполнение порта ${n}`);
  }
  await okCall('register_order', { order_id: 'ORD-2001', address_id: 'ADDR-MNS-030' });
  await okCall('register_order', { order_id: 'ORD-2002', address_id: 'ADDR-MNS-030' });
  const [B, C] = await Promise.all([connectMcp({ dbFile: DB, name: 'agent-B' }), connectMcp({ dbFile: DB, name: 'agent-C' })]);
  try {
    const [rb, rc] = await Promise.all([
      B.call('reserve_port', { order_id: 'ORD-2001', address_id: 'ADDR-MNS-030' }),
      C.call('reserve_port', { order_id: 'ORD-2002', address_id: 'ADDR-MNS-030' }),
    ]);
    const winners = [rb, rc].filter((r) => r.ok);
    const losers = [rb, rc].filter((r) => !r.ok);
    expect(winners.length === 1 && losers.length === 1, `успешных: ${winners.length}`);
    expect(winners[0].data.port_number === 8, `победитель получил порт ${winners[0].data.port_number}`);
    expect(losers[0].data.error.code === 'NO_FREE_PORTS', losers[0].data.error.code);
    const a = await okCall('check_address', { address_id: 'ADDR-MNS-030' });
    expect(a.feasibility === 'no_free_ports' && a.label === 'Нет свободных портов', a.label);
    return `${winners[0].data.order_id} → порт 8; второй: NO_FREE_PORTS; адрес: «${a.label}»`;
  } finally { await B.close(); await C.close(); }
});
// Освобождаем порт 8 обратно для последующих проверок
const winner = (await okCall('get_order_status', { order_id: 'ORD-2001' })).network.port_id ? 'ORD-2001' : 'ORD-2002';
const loser = winner === 'ORD-2001' ? 'ORD-2002' : 'ORD-2001';

await test('issue_terminal: DAL-ONT-003 выдан инсталлятору под ORD-1001, запись в истории', async () => {
  const r = await okCall('issue_terminal', { ont_serial: 'DAL-ONT-003', order_id: 'ORD-1001', installer_id: 'INST-01' });
  expect(r.status === 'issued', r.status);
  const h = await historyOf('DAL-ONT-003');
  expect(h.at(-1).action === 'issued' && h.at(-1).order_id === 'ORD-1001', JSON.stringify(h.at(-1)));
});
await test('Повтор issue_terminal не создаёт вторую выдачу; другой инсталлятор → конфликт', async () => {
  const r = await okCall('issue_terminal', { ont_serial: 'DAL-ONT-003', order_id: 'ORD-1001', installer_id: 'INST-01' });
  expect(r.idempotent === true, 'нет idempotent');
  expect((await historyOf('DAL-ONT-003')).filter((h) => h.action === 'issued').length === 1, 'две записи выдачи');
  await errCall('issue_terminal', { ont_serial: 'DAL-ONT-003', order_id: 'ORD-1001', installer_id: 'INST-02' }, 'TERMINAL_UNAVAILABLE');
});
await test('Тот же ONT нельзя выдать второму заказу', async () => {
  const e = await errCall('issue_terminal', { ont_serial: 'DAL-ONT-003', order_id: winner, installer_id: 'INST-02' }, 'TERMINAL_UNAVAILABLE');
  return e.message;
});
await test('Установленный ONT (DAL-ONT-001) тоже нельзя выдать', async () => {
  await errCall('issue_terminal', { ont_serial: 'DAL-ONT-001', order_id: winner, installer_id: 'INST-02' }, 'TERMINAL_UNAVAILABLE');
});
await test('ONT, выданный под другой заказ, нельзя привязать к порту текущего заказа', async () => {
  await okCall('issue_terminal', { ont_serial: 'DAL-ONT-004', order_id: winner, installer_id: 'INST-02' });
  const e = await errCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P03', ont_serial: 'DAL-ONT-004' }, 'TERMINAL_ORDER_MISMATCH');
  await errCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P08', ont_serial: 'DAL-ONT-003' }, 'PORT_NOT_RESERVED_FOR_ORDER');
  await errCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P03', ont_serial: 'FAKE-ONT-1' }, 'TERMINAL_NOT_FOUND');
  await errCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P04', ont_serial: 'DAL-ONT-003' }, 'PORT_NOT_RESERVED_FOR_ORDER');
  return e.message;
});
await test('Активация до монтажа не принимается', async () => {
  await errCall('simulate_activation', { order_id: 'ORD-1001', outcome: 'success' }, 'NOT_INSTALLED');
});
await test('confirm_installation: порт «Занят», ONT «Установлен», услуга «Ожидает активации» — одной транзакцией', async () => {
  const r = await okCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'orkspn-mns-1-3:3', ont_serial: 'dal-ont-003' });
  expect(r.port_state === 'occupied' && r.terminal_status === 'installed' && r.service_status === 'pending_activation', JSON.stringify(r));
  const o = await okCall('get_order_status', { order_id: 'ORD-1001' });
  expect(o.installation.network_inventory_confirmed && o.installation.terminal_registry_confirmed, 'монтаж не подтверждён обоими блоками');
  return 'port_id «orkspn-mns-1-3:3» и серийник в нижнем регистре нормализованы';
});
await test('Повторный confirm_installation не создаёт вторую запись; несовпадающие данные → конфликт', async () => {
  const r = await okCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P03', ont_serial: 'DAL-ONT-003' });
  expect(r.idempotent === true, 'нет idempotent');
  expect((await historyOf('DAL-ONT-003')).filter((h) => h.action === 'installed').length === 1, 'две записи монтажа');
  expect(events().filter((e) => e.action === 'installation_confirmed' && e.order_id === 'ORD-1001').length === 1, 'два события монтажа');
  await errCall('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P03', ont_serial: 'DAL-ONT-005' }, 'INSTALLATION_CONFLICT');
});
await test('После монтажа release_reservation возвращает понятную ошибку', async () => {
  const e = await errCall('release_reservation', { order_id: 'ORD-1001' }, 'INSTALLATION_CONFIRMED');
  return e.message.slice(0, 70) + '…';
});

/* ── Активация ── */
let simEvent: any;
await test('Успешная активация от симулятора: «Активна», источник «Симулятор»', async () => {
  const r = await okCall('simulate_activation', { order_id: 'ORD-1001', outcome: 'success' });
  simEvent = r.simulator_event;
  expect(r.service_status === 'active' && r.source === 'simulator' && r.source_label === 'Симулятор', JSON.stringify(r));
});
await test('Повтор события с тем же event_id не меняет состояние; тот же ID с другими данными → конфликт', async () => {
  const before = events().length;
  const r = await okCall('submit_activation_result', simEvent);
  expect(r.duplicate === true && r.applied === false, JSON.stringify(r));
  expect(events().length === before, 'дубль попал в журнал');
  await errCall('submit_activation_result', { ...simEvent, status: 'failed', reason: 'x' }, 'EVENT_CONFLICT');
});
await test('Событие раньше монтажа отклоняется (EVENT_BEFORE_INSTALLATION); чужой ONT — ONT_MISMATCH; без ONT — VALIDATION_ERROR', async () => {
  await errCall('submit_activation_result', { event_id: 'STAND-EV-OLD', order_id: 'ORD-1001', ont_serial: 'DAL-ONT-003', status: 'active', source: 'stand', occurred_at: '2020-01-01T00:00:00Z' }, 'EVENT_BEFORE_INSTALLATION');
  await errCall('submit_activation_result', { event_id: 'STAND-EV-FOREIGN', order_id: 'ORD-1001', ont_serial: 'DAL-ONT-005', status: 'active', source: 'stand', occurred_at: new Date().toISOString() }, 'ONT_MISMATCH');
  // Без ONT событие отсекается уже схемой MCP-инструмента (ont_serial обязателен).
  const noOnt = await call('submit_activation_result', { event_id: 'STAND-EV-NOONT', order_id: 'ORD-1001', status: 'active', source: 'stand', occurred_at: new Date().toISOString() });
  expect(!noOnt.ok && /ont_serial/.test(JSON.stringify(noOnt.data)), JSON.stringify(noOnt.data));
  const o = await okCall('get_order_status', { order_id: 'ORD-1001' });
  expect(o.service.status === 'active', o.service.status);
  return 'закрыты дыры аудита: событие из прошлого и событие по чужому ONT';
});
await test('Событие после монтажа, но старее применённого — сохраняется, не применяется (stale)', async () => {
  const o = await okCall('get_order_status', { order_id: 'ORD-1001' });
  const between = new Date(Date.parse(o.installed_at) + 1).toISOString();
  const r = await okCall('submit_activation_result', { event_id: 'STAND-EV-STALE', order_id: 'ORD-1001', ont_serial: 'DAL-ONT-003', status: 'failed', source: 'stand', occurred_at: between, reason: 'old' });
  expect(r.applied === false && r.stale === true, JSON.stringify(r));
  expect((await okCall('get_order_status', { order_id: 'ORD-1001' })).service.status === 'active', 'статус перезаписан');
});

/* ── Отмена до монтажа и возврат ── */
await test('Отмена до монтажа освобождает порт; ONT ждёт фактического возврата', async () => {
  const r = await okCall('release_reservation', { order_id: winner, reason: 'Абонент отказался' });
  expect(r.released && r.port_number === 8 && r.available_ports === 1, JSON.stringify(r));
  expect(r.terminal.status === 'return_pending', r.terminal?.status);
  await errCall('issue_terminal', { ont_serial: 'DAL-ONT-004', order_id: loser, installer_id: 'INST-01' }, 'TERMINAL_UNAVAILABLE');
  const again = await okCall('release_reservation', { order_id: winner });
  expect(again.idempotent === true, 'повтор отмены не идемпотентен');
  return 'DAL-ONT-004 недоступен до подтверждения возврата';
});
await test('Подтверждённый возврат снова делает ONT доступным; повтор идемпотентен', async () => {
  const r = await okCall('confirm_terminal_return', { ont_serial: 'DAL-ONT-004', order_id: winner });
  expect(r.status === 'in_stock' && r.available_for_issue, JSON.stringify(r));
  const again = await okCall('confirm_terminal_return', { ont_serial: 'DAL-ONT-004', order_id: winner });
  expect(again.idempotent === true, 'повтор возврата');
  const h = await historyOf('DAL-ONT-004');
  expect(h.map((x) => x.action).join('>') === 'received>issued>return_pending>returned', h.map((x) => x.action).join('>'));
  await errCall('confirm_terminal_return', { ont_serial: 'DAL-ONT-003', order_id: 'ORD-1001' }, 'TERMINAL_INSTALLED');
  return h.map((x) => x.to_status_label).join(' → ');
});

/* ── Ошибка активации ── */
await test('При ошибке активации порт занят, ONT установлен, услуга «Ошибка активации»', async () => {
  const r = await okCall('reserve_port', { order_id: loser, address_id: 'ADDR-MNS-030' });
  await okCall('issue_terminal', { ont_serial: 'DAL-ONT-004', order_id: loser, installer_id: 'INST-01' });
  await okCall('confirm_installation', { order_id: loser, port_id: r.port_id, ont_serial: 'DAL-ONT-004' });
  const f = await okCall('simulate_activation', { order_id: loser, outcome: 'failure' });
  expect(f.service_status === 'pending_activation' && f.attempt === 1, `попытка 1: ${f.service_status}`);
  let o = await okCall('get_order_status', { order_id: loser });
  for (let i = 0; i < 100 && o.service.status !== 'activation_failed'; i++) { await new Promise((r) => setTimeout(r, 50)); o = await okCall('get_order_status', { order_id: loser }); }
  expect(o.network.port_state === 'occupied' && o.terminal.status === 'installed' && o.service.status === 'activation_failed' && !!o.service.reason, JSON.stringify(o));
  return `${o.network.port_state_label} / ${o.terminal.status_label} / ${o.service.status_label}`;
});

/* ── Simulate a year (P1) ── */
await test('Авария: физическая привязка сохраняется, наложение видно в статусе заказа', async () => {
  const s = await okCall('simulate_network_incident', { element_id: 'PON-1', action: 'start' });
  expect(s.element_id === 'OLT-MNS/PON-1' && s.affected.some((x: any) => x.order_id === 'ORD-1001') && !s.affected.some((x: any) => x.order_id === 'ORD-0701'), `затронуто ${s.affected.length}`);
  const o = await okCall('get_order_status', { order_id: 'ORD-1001' });
  expect(o.network.port_state === 'occupied' && o.terminal.status === 'installed' && o.service.overlays.some((x: any) => x.type === 'network_incident'), JSON.stringify(o.service));
  await okCall('simulate_network_incident', { element_id: 'PON-1', action: 'clear' });
  return `затронуто ${s.affected.length} подключений`;
});
await test('Коммерческая блокировка из биллинга: порт и ONT остаются закреплены, повтор идемпотентен', async () => {
  const ev = { event_id: 'BILL-1', order_id: 'ORD-1001', type: 'commercial_block' };
  const r = await okCall('submit_service_event', ev);
  expect(r.applied && r.port_state_label === 'Занят', JSON.stringify(r));
  expect((await okCall('submit_service_event', ev)).duplicate === true, 'повтор');
  await okCall('submit_service_event', { event_id: 'BILL-2', order_id: 'ORD-1001', type: 'commercial_unblock' });
});
await test('P1: замена ONT сохраняет порт, история у старого и нового устройства', async () => {
  const before = new Date(Date.now() - 1000).toISOString();
  const r = await okCall('replace_terminal', { order_id: 'ORD-0902', old_serial: 'DAL-ONT-002', new_serial: 'DAL-ONT-005', installer_id: 'INST-02' });
  // Аудит, сценарий 7: событие, отправленное до замены, не включает новый ONT.
  await errCall('submit_activation_result', { event_id: 'STAND-BEFORE-REPLACE', order_id: 'ORD-0902', ont_serial: 'DAL-ONT-002', status: 'active', source: 'stand', occurred_at: before }, 'ONT_MISMATCH');
  await errCall('submit_activation_result', { event_id: 'STAND-BEFORE-REPLACE-2', order_id: 'ORD-0902', ont_serial: 'DAL-ONT-005', status: 'active', source: 'stand', occurred_at: before }, 'EVENT_BEFORE_INSTALLATION');
  expect(r.port_number === 2, `порт ${r.port_number}`);
  const o = await okCall('get_order_status', { order_id: 'ORD-0902' });
  expect(o.network.port_number === 2 && o.terminal.serial === 'DAL-ONT-005', JSON.stringify(o.terminal));
  const old = await okCall('get_terminal', { ont_serial: 'DAL-ONT-002' });
  expect(old.status === 'removed' && old.history.at(-1).action === 'removed', old.status);
  await okCall('confirm_terminal_return', { ont_serial: 'DAL-ONT-002', order_id: 'ORD-0902', condition: 'faulty' });
  expect((await okCall('get_terminal', { ont_serial: 'DAL-ONT-002' })).status === 'faulty', 'не принят как неисправный');
});
await test('Модель УТО расширяема: Wi-Fi-роутер и Mesh в реестре, но не выдаются под ONT-подключение', async () => {
  const l = await okCall('list_terminals', { kind: 'MESH' });
  expect(l.terminals.length === 1, 'нет Mesh');
  await errCall('issue_terminal', { ont_serial: 'DAL-WR-001', order_id: 'ORD-1001', installer_id: 'INST-01' }, 'TERMINAL_KIND_NOT_SUPPORTED');
});
await test('Журнал событий: только успешные изменения, без дублей', async () => {
  const ev = events();
  const keys = ev.filter((e) => ['port_reserved', 'terminal_issued', 'installation_confirmed'].includes(e.action)).map((e) => `${e.action}|${e.order_id}|${e.ont_serial}`);
  expect(new Set(keys).size === keys.length, 'есть дубли');
  return `${ev.length} записей`;
});

/* ── v2: исполнитель в истории ── */
await test('История ONT и журнал знают исполнителя (actor) и основание (document_ref)', async () => {
  const h = await historyOf('DAL-ONT-003');
  const inst = h.find((x) => x.action === 'installed');
  expect(inst.actor === 'mcp:check-agent-A' && !!inst.document_ref, JSON.stringify(inst));
  return `${inst.actor} · ${inst.document_ref}`;
});

/* ── v2: резерв со сроком (TMF685) ── */
await test('Резерв со сроком: истёкший резерв освобождает порт, заказ возвращается в очередь; выдача ONT снимает срок', async () => {
  await okCall('register_order', { order_id: 'ORD-TTL-1', address_id: 'ADDR-MNS-112' });
  const r = await okCall('reserve_port', { order_id: 'ORD-TTL-1', address_id: 'ADDR-MNS-112', ttl_minutes: 30 });
  expect(!!r.reserved_until && r.ttl_minutes === 30, JSON.stringify(r));
  // «Перематываем время»: срок резерва уже прошёл.
  { const db = openDb(DB); db.prepare(`UPDATE box_ports SET reserved_until = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(r.port_id); db.close(); }
  const a = await okCall('check_address', { address_id: 'ADDR-MNS-112' });
  const o = await okCall('get_order_status', { order_id: 'ORD-TTL-1' });
  expect(o.order_status === 'new' && !o.network.port_id, JSON.stringify(o.network));
  expect(events().some((e) => e.action === 'reservation_expired' && e.order_id === 'ORD-TTL-1'), 'нет события reservation_expired');
  const r2 = await okCall('reserve_port', { order_id: 'ORD-TTL-1', address_id: 'ADDR-MNS-112' });
  expect(r2.ttl_minutes === 7 * 24 * 60, `срок по умолчанию (TMF716, 7 дней): ${r2.ttl_minutes}`);
  // У заказа, по которому ONT уже выдан инсталлятору, резерв без срока.
  const issued = await okCall('get_order_status', { order_id: 'ORD-0804' });
  expect(issued.terminal.status === 'issued' && issued.network.reserved_until === null, JSON.stringify(issued.network));
  return `порт ${r.port_id} освобождён по сроку; повторный резерв ${r2.port_id} на 72 ч; доступно было ${a.available_ports}`;
});

/* ── v2: адресный справочник (TMF673) ── */
await test('Адресный справочник: поиск по тексту, иерархия до квартиры, check_address по ID квартиры', async () => {
  const f = await okCall('find_location', { query: 'Целинная 2 кв 7' });
  expect(f.total === 1 && f.results[0].id === 'LOC-U-MNS146-007', JSON.stringify(f.results.map((x: any) => x.id)));
  const u = f.results[0];
  expect(u.path.map((p: any) => p.level).join('>') === 'region>locality>street>building>entrance>unit', u.path.map((p: any) => p.level).join('>'));
  expect(u.path.find((p: any) => p.level === 'entrance').id === 'LOC-E-MNS146-2', `кв. 7 — подъезд 2: ${JSON.stringify(u.path)}`);
  const c = await okCall('check_address', { address_id: u.id });
  expect(c.address.id === 'ADDR-MNS-146-2' && c.connection_mode === 'preinstalled_line' && c.unit.id === u.id, JSON.stringify(c).slice(0, 200));
  const manual = await okCall('check_address', { address_id: 'ADDR-MNS-001' });
  expect(manual.address.origin === 'manual' && manual.feasibility === 'requires_check', JSON.stringify(manual.address));
  return `${u.id} → ${c.address.id}, ${c.label}`;
});

/* ── v2: модель застройщика ── */
await test('Модель застройщика: QR → регистрация без выезда, Free 1 Мбит/с → тариф после оплаты', async () => {
  const qr = await okCall('resolve_qr', { qr: 'DALACOM:ONT:DLCM0212' });
  // ЖК ул. Целинная, 2: кв. 12 — подъезд 2, ОРКСПн ЖК2-2 порт 6 (выход 6 сплиттера 2-го каскада), PON-3 OLT50
  expect(qr.can_register && qr.line.profile.id === 'WELCOME-1M' && qr.unit.id === 'LOC-U-MNS146-012' && qr.line.port_id === 'ORKSPN-MNS-ZHK2-2-P06' && qr.line.line_id === 'OLT50 xpon 0/1/3:6', JSON.stringify(qr).slice(0, 300));
  const r = await okCall('register_order', { order_id: 'ORD-1101', unit_id: qr.unit.id, customer: 'Абонент Ш. (тест)', tariff: 'Prepaid 300' });
  expect(r.status === 'installed' && r.no_truck_roll === true && r.line.ont_serial === 'DLCM0212', JSON.stringify(r).slice(0, 300));
  const o = await okCall('get_order_status', { order_id: 'ORD-1101' });
  expect(o.work.next_step === 'await_payment' && o.service.profile.id === 'WELCOME-1M' && o.service.status === 'active', JSON.stringify(o.work));
  await errCall('register_order', { order_id: 'ORD-1102', unit_id: qr.unit.id }, 'UNIT_OCCUPIED');
  const p = await okCall('submit_service_event', { event_id: 'BILL-PAY-1101', order_id: 'ORD-1101', type: 'profile_change', profile_id: 'BB-300' });
  expect(p.applied && p.profile.id === 'BB-300', JSON.stringify(p));
  const o2 = await okCall('get_order_status', { order_id: 'ORD-1101' });
  expect(o2.work.queue === 'done' && o2.service.profile.down_mbps === 300, JSON.stringify(o2.work));
  return `${r.line.box_name}, порт ${r.line.port_number}: 1 → 300 Мбит/с без визита`;
});
await test('Каталог: профиль скорости не может превышать возможности ONT (PROFILE_EXCEEDS_ONT)', async () => {
  const e = await errCall('submit_service_event', { event_id: 'BILL-UP-0801', order_id: 'ORD-0801', type: 'profile_change', profile_id: 'BB-500' }, 'PROFILE_EXCEEDS_ONT');
  const cat = await okCall('get_catalog', {});
  expect(cat.resource_specifications.some((s: any) => s.id === 'ORKSPN-1x8' && s.instances === 18), 'ОРКСПн 1×8: 18 экземпляров (14 шкафов на опорах + 4 в ЖК)');
  return e.message.slice(0, 80) + '…';
});
await test('Помещение с действующей линией: второй заказ отклоняется (UNIT_OCCUPIED), в т.ч. в частном доме', async () => {
  const e = await errCall('register_order', { order_id: 'ORD-1104', address_id: 'ADDR-MNS-027' }, 'UNIT_OCCUPIED');
  await okCall('register_order', { order_id: 'ORD-1103', address_id: 'ADDR-MNS-146-1' });
  // Квартиры подъезда — на портах 1–6 ОРКСПн ЖК2-1; резерв без квартиры получает только резервный порт 7
  const rs = await okCall('reserve_port', { order_id: 'ORD-1103', address_id: 'ADDR-MNS-146-1' });
  expect(rs.port_id === 'ORKSPN-MNS-ZHK2-1-P07', `резерв в ЖК: ${JSON.stringify(rs)}`);
  await okCall('release_reservation', { order_id: 'ORD-1103' });
  return e.message;
});

/* ── Hold и Отключение (документ «Hold и Отключение», S1/S4, FR-T-01…FR-T-10) ── */
await test('Hold — Welcome 1 Мбит/с без разрыва; отключение: линия в Welcome для следующего жильца, порт не освобождается, Wi-Fi на наклейку', async () => {
  const h = await okCall('submit_service_event', { event_id: 'BILL-HOLD-1101', order_id: 'ORD-1101', type: 'profile_change', profile_id: 'WELCOME-1M' });
  expect(h.applied && h.profile.id === 'WELCOME-1M', `Hold: ${JSON.stringify(h)}`);
  const oh = await okCall('get_order_status', { order_id: 'ORD-1101' });
  expect(oh.service.status === 'active' && oh.service.profile.down_mbps === 1, `на Hold линия должна работать на 1 Мбит/с: ${JSON.stringify(oh.service)}`);
  await okCall('submit_service_event', { event_id: 'BILL-UNHOLD-1101', order_id: 'ORD-1101', type: 'profile_change', profile_id: 'BB-300' });
  const before = await okCall('get_order_status', { order_id: 'ORD-1101' });
  const portId = before.network.port_id;
  const t = await okCall('submit_service_event', { event_id: 'BILL-TERM-1101', order_id: 'ORD-1101', type: 'service_terminate', reason: 'CUSTOMER_REQUEST' });
  expect(t.applied && t.service_state === 'terminated' && t.port_released === false && t.port_id === portId && t.profile.id === 'WELCOME-1M'
    && t.wifi_config_state === 'DEFAULT' && t.ready_for_new_onboarding === true, `отключение: ${JSON.stringify(t)}`);
  expect((await okCall('submit_service_event', { event_id: 'BILL-TERM-1101', order_id: 'ORD-1101', type: 'service_terminate', reason: 'CUSTOMER_REQUEST' })).duplicate === true, 'повтор события');
  await errCall('submit_service_event', { event_id: 'BILL-TERM-1101', order_id: 'ORD-1101', type: 'service_terminate', reason: 'NON_PAYMENT' }, 'EVENT_CONFLICT');
  const again = await okCall('submit_service_event', { event_id: 'BILL-TERM-1101-B', order_id: 'ORD-1101', type: 'service_terminate' });
  expect(again.applied === false, 'повторное отключение закрытого договора не должно ничего менять');
  await errCall('submit_service_event', { event_id: 'BILL-AFTER-1101', order_id: 'ORD-1101', type: 'profile_change', profile_id: 'BB-300' }, 'NOT_INSTALLED');
  const o = await okCall('get_order_status', { order_id: 'ORD-1101' });
  expect(o.order_status === 'terminated' && o.termination_reason === 'CUSTOMER_REQUEST' && o.work.queue === 'done' && o.service.status === 'terminated', `заказ: ${o.order_status}/${o.service.status}/${o.work.queue}`);
  const qr = await okCall('resolve_qr', { qr: 'DALACOM:ONT:DLCM0212' });
  expect(qr.can_register && !qr.line.order_id && qr.line.profile.id === 'WELCOME-1M' && qr.line.port_id === portId && qr.line.wifi_config_state === 'DEFAULT', `QR после отключения: ${JSON.stringify(qr.line)}`);
  const r = await okCall('register_order', { order_id: 'ORD-1105', unit_id: qr.unit.id, customer: 'Новый жилец (тест)', tariff: 'Prepaid 100' });
  expect(r.status === 'installed' && r.no_truck_roll && r.line.ont_serial === 'DLCM0212' && r.line.port_id === portId, `новый жилец: ${JSON.stringify(r).slice(0, 300)}`);
  const hist = await historyOf('DLCM0212');
  expect(hist.some((x: any) => x.action === 'unassigned' && x.order_id === 'ORD-1101') && hist.filter((x: any) => x.action === 'assigned').length >= 2, 'история ONT: отвязка и новая привязка');
  const ev = events().filter((e) => ['service_terminated', 'wifi_reset'].includes(e.action));
  expect(ev.some((e) => e.action === 'service_terminated' && e.order_id === 'ORD-1101') && ev.some((e) => e.action === 'wifi_reset'), 'события отключения и сброса Wi-Fi в журнале');

  // ONT не на связи: сброс Wi-Fi откладывается, новый онбординг ждёт Inform (FR-T-07)
  const free = (() => { const db = openDb(DB); const row = db.prepare(`SELECT s.ont_serial, s.unit_id FROM services s WHERE s.order_id IS NULL AND s.status = 'active' AND s.unit_id IS NOT NULL
    AND s.ont_serial NOT IN ('DLCM0212','DLCM0210','DAL-ONT-007') AND NOT EXISTS (SELECT 1 FROM device_mgmt d WHERE d.serial = s.ont_serial) ORDER BY s.ont_serial LIMIT 1`).get() as any; db.close(); return row; })();
  expect(free, 'нет свободной линии застройщика для проверки');
  await okCall('register_order', { order_id: 'ORD-1106', unit_id: free.unit_id, customer: 'Жилец (тест)' });
  { const db = openDb(DB); const later = new Date(Date.now() + 2000).toISOString();
    db.prepare('INSERT INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at) VALUES(?,0,?,?,?,?)').run(free.ont_serial, later, later, 'Жилец выключил питание (проверка)', later); db.close(); }
  const t2 = await okCall('submit_service_event', { event_id: 'BILL-TERM-1106', order_id: 'ORD-1106', type: 'service_terminate', reason: 'TENANT_CHANGE' });
  expect(t2.applied && t2.wifi_config_state === 'RESET_PENDING' && t2.ready_for_new_onboarding === false, `ONT не на связи: ${JSON.stringify(t2)}`);
  expect((await okCall('resolve_qr', { qr: `DALACOM:ONT:${free.ont_serial}` })).can_register === false, 'QR: до сброса Wi-Fi подключать нельзя');
  await errCall('register_order', { order_id: 'ORD-1107', unit_id: free.unit_id }, 'WIFI_RESET_PENDING');
  const inf = await okCall('simulate_device_inform', { ont_serial: free.ont_serial, note: 'питание включили' });
  expect(inf.wifi_reset === true, `Inform должен выполнить отложенный сброс: ${JSON.stringify(inf)}`);
  const r2 = await okCall('register_order', { order_id: 'ORD-1107', unit_id: free.unit_id });
  expect(r2.status === 'installed', `после сброса: ${r2.status}`);
  return `DLCM0212: 300 → Hold 1 Мбит/с → 300 → отключено (порт ${portId} остался) → ORD-1105 без выезда; ${free.ont_serial}: офлайн → RESET_PENDING → Inform → ORD-1107`;
});

/* ── Wi-Fi абонента через ACS (13.12): применяется только с подтверждением, пароль не хранится, офлайн — честная ошибка ── */
await test('Wi-Fi из приложения: ACS применяет имя и пароль (пароль не хранится); ONT не на связи — ONT_OFFLINE, ничего не применено', async () => {
  const PW = 'Check-Wifi-2026';
  const w = await okCall('submit_service_event', { event_id: 'BILL-WIFI-1105', order_id: 'ORD-1105', type: 'wifi_config', ssid: 'Дом 1105', password: PW });
  expect(w.applied && w.wifi_config_state === 'CUSTOMER' && w.confirmed_at && w.ssid === 'Дом 1105', `Wi-Fi: ${JSON.stringify(w)}`);
  expect((await okCall('submit_service_event', { event_id: 'BILL-WIFI-1105', order_id: 'ORD-1105', type: 'wifi_config', ssid: 'Дом 1105', password: PW })).duplicate === true, 'повтор события');
  await errCall('submit_service_event', { event_id: 'BILL-WIFI-1105', order_id: 'ORD-1105', type: 'wifi_config', ssid: 'Дом 1105', password: 'Other-Pass-1' }, 'EVENT_CONFLICT');
  await errCall('submit_service_event', { event_id: 'BILL-WIFI-1105-S', order_id: 'ORD-1105', type: 'wifi_config', ssid: 'Дом', password: '1234567' }, 'VALIDATION_ERROR');
  { const db = openDb(DB); const dump = JSON.stringify([db.prepare('SELECT * FROM service_events').all(), db.prepare('SELECT * FROM events').all(), db.prepare('SELECT * FROM outbox').all(), db.prepare('SELECT * FROM bus_messages').all()]); db.close();
    expect(!dump.includes(PW), 'пароль Wi-Fi попал в базу техучёта'); }
  { const db = openDb(DB); const t0 = new Date().toISOString();
    db.prepare('INSERT OR REPLACE INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at) VALUES(?,0,?,?,?,?)').run('DLCM0212', t0, t0, 'нет питания (проверка)', t0); db.close(); }
  const e = await errCall('submit_service_event', { event_id: 'BILL-WIFI-1105-OFF', order_id: 'ORD-1105', type: 'wifi_config', ssid: 'Дом 1105', password: PW }, 'ONT_OFFLINE');
  { const db = openDb(DB); db.prepare('UPDATE device_mgmt SET online = 1 WHERE serial = ?').run('DLCM0212'); db.close(); }
  return `ORD-1105 / DLCM0212: применено → повтор → конфликт; офлайн — ${e.message.slice(0, 60)}…`;
});

/* ── v2: шина событий (transactional outbox) ── */
await test('Каждое изменение публикуется событием TMF в шину; подписчик читает по offset и фиксирует его', async () => {
  const feed = await okCall('get_event_feed', { topic: 'dalacom.resource.reservation', limit: 50 });
  expect(feed.count > 0 && feed.messages.every((m: any) => m.event.eventType?.startsWith('ResourceReservation')), JSON.stringify(feed.messages[0]?.event).slice(0, 200));
  const offsets = feed.messages.map((m: any) => m.offset);
  expect(offsets.every((x: number, i: number) => i === 0 || x === offsets[i - 1] + 1), `offset не подряд: ${offsets}`);
  const svcFeed = await okCall('get_event_feed', { topic: 'dalacom.service.inventory', group_id: 'billing', commit: true, limit: 200 });
  const again = await okCall('get_event_feed', { topic: 'dalacom.service.inventory', group_id: 'billing' });
  expect(svcFeed.count > 0 && again.count === 0 && again.from_offset === svcFeed.committed, `commit: ${svcFeed.committed}, повтор: ${again.count}`);
  const db = openDb(DB);
  const ob = db.prepare(`SELECT count(*) n FROM outbox`).get() as { n: number };
  const ev = db.prepare(`SELECT count(*) n FROM events WHERE channel <> 'seed' AND action NOT IN ('order_registered')`).get() as { n: number };
  db.close();
  expect(ob.n === ev.n, `outbox ${ob.n} ≠ журнал ${ev.n}`);
  return `событий в outbox: ${ob.n}; billing прочитал service.inventory до offset ${svcFeed.committed}`;
});

/* ── Карта: координаты через MCP (TMF675) ── */
await test('Карта: точка ставится через MCP set_geo_location, вне Казахстана — отказ, история и событие в шине', async () => {
  // ЖК ул. Целинная, 2: точка с карты уточняется по GPS техника
  const r = await okCall('set_geo_location', { object_type: 'building', object_id: 'LOC-B-MNS-146', lat: 50.7401, lon: 70.8521, source: 'gps', accuracy_m: 6 });
  expect(typeof r.moved_m === 'number' && r.moved_m > 0 && r.source === 'gps' && r.accuracy_m === 6, JSON.stringify(r));
  const c = await okCall('check_address', { address_id: 'ADDR-MNS-146-1' });
  expect(c.address.lat === 50.7401, `точка обслуживания не обновилась: ${c.address.lat}`);
  const r2 = await okCall('set_geo_location', { object_type: 'switch', object_id: 'SW-MNS', lat: 50.74320, lon: 70.84525, source: 'map' });
  expect(typeof r2.moved_m === 'number' && r2.moved_m > 0, `сдвиг: ${r2.moved_m}`);
  await errCall('set_geo_location', { object_type: 'box', object_id: 'ORKSPN-MNS-1-3', lat: 70.84, lon: 50.74 }, 'VALIDATION_ERROR');
  await errCall('set_geo_location', { object_type: 'box', object_id: 'ORK-99', lat: 50.74, lon: 70.84 }, 'ELEMENT_NOT_FOUND');
  const db = openDb(DB);
  const h = db.prepare(`SELECT count(*) n FROM geo_history WHERE object_type = 'switch' AND object_id = 'SW-MNS'`).get() as { n: number };
  const ob = db.prepare(`SELECT count(*) n FROM outbox WHERE event_type = 'GeographicLocationAttributeValueChangeEvent'`).get() as { n: number };
  db.close();
  expect(h.n === 2 && ob.n === 2, `история ${h.n}, событий ${ob.n}`);
  return `ЖК ул. Целинная, 2 получил точку по GPS ±6 м; SW-MNS сдвинут на ${r2.moved_m} м; перепутанные широта/долгота отклонены`;
});

/* ── Дашборд обновляется после вызова MCP (SSE); HTTP-интеграция и TMF REST — на том же поднятом API ── */
let authNote = '', sseNote = '', httpNote = '', tmfNote = '', billNote = '', accNote = '', utoNote = '';
await test('Дашборд получает обновление по SSE после вызова MCP-инструмента', async () => {
  const PORT = Number(process.env.CHECK_API_PORT ?? 4099);
  const env = { ...process.env, DALACOM_DB: DB, PORT: String(PORT), NODE_NO_WARNINGS: '1' };
  const api = spawn(process.execPath, ['--import', 'tsx', resolve(ROOT, 'src/api/server.ts')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((res, rej) => { const t = setTimeout(() => rej(new Error('API не стартовал')), 15000); api.stdout!.on('data', (d) => { if (String(d).includes('http://localhost')) { clearTimeout(t); res(); } }); });
    const ac = new AbortController();
    // Дашборд закрыт входом: получаем сессию admin
    const lr = await fetch(`http://localhost:${PORT}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password: 'admin' }) });
    const cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0];
    const noAuth = await fetch(`http://localhost:${PORT}/api/snapshot`);
    if (noAuth.status !== 401) throw new Error(`снимок без входа: ${noAuth.status}`);
    const res = await fetch(`http://localhost:${PORT}/api/stream`, { signal: ac.signal, headers: { cookie } });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    await reader.read(); // начальная версия
    const t0 = Date.now();
    await okCall('register_order', { order_id: 'ORD-SSE-1', address_id: 'ADDR-MNS-112' });
    let got = '';
    while (!got.includes('order_registered')) {
      const { value, done } = await Promise.race([reader.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('нет SSE-события за 3 с')), 3000))]);
      if (done) break; got += dec.decode(value);
    }
    const dt = Date.now() - t0;
    ac.abort();
    const snap = await (await fetch(`http://localhost:${PORT}/api/snapshot`, { headers: { cookie } })).json();
    expect(snap.orders.some((o: any) => o.order_id === 'ORD-SSE-1'), 'снимок без нового заказа');
    sseNote = `событие пришло за ${dt} мс`;

    // Аудит, сценарий 11: интеграционный вход без токена и с чужим токеном.
    const base = `http://localhost:${PORT}`;
    const TA_H = { headers: { Authorization: 'Bearer demo-billing-token' } };   // TMF REST — только с токеном системы (аудит 13.12)
    const post = (path: string, body: object, token?: string) => fetch(`${base}${path}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const forged = { event_id: 'FORGED-1', order_id: 'ORD-1001', ont_serial: 'DAL-ONT-003', status: 'failed', source: 'stand', occurred_at: new Date().toISOString(), reason: 'подделка' };
    const r401 = await post('/api/integration/activation-events', forged);
    const r403 = await post('/api/integration/activation-events', forged, 'demo-billing-token');
    const r200 = await post('/api/integration/activation-events', { ...forged, event_id: 'NET-OK-1', status: 'active', source: 'simulator', reason: null }, 'demo-network-token');
    const body200 = await r200.json();
    httpNote = `без токена ${r401.status}, токен биллинга ${r403.status}, токен сети ${r200.status} → источник «${body200.source_label}»`;
    if (r401.status !== 401 || r403.status !== 403 || r200.status !== 200 || body200.source !== 'stand') throw new Error(httpNote);

    const ga = await (await fetch(`${base}/tmf-api/geographicAddressManagement/v4/geographicAddress?q=${encodeURIComponent('Целинная 2 кв 7')}`, TA_H)).json();
    const rsc = await (await fetch(`${base}/tmf-api/resourceInventoryManagement/v5/resource/ORKSPN-MNS-1-3-P03`, TA_H)).json();
    const sqBody = { '@type': 'CheckServiceQualification', serviceQualificationItem: [{ '@type': 'CheckServiceQualificationItem', id: '1',
      service: { '@type': 'Service', place: [{ '@type': 'RelatedPlaceRefOrValue', role: 'installationAddress', place: { '@type': 'PlaceRef', id: 'ADDR-MNS-001', '@referredType': 'GeographicAddress' } }] } }] };
    const sqPost = await fetch(`${base}/tmf-api/serviceQualificationManagement/v5/checkServiceQualification`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...TA_H.headers }, body: JSON.stringify(sqBody) });
    const sq = await sqPost.json();
    const sqGet = await (await fetch(`${base}${sq.href}`, TA_H)).json();
    const spec = await (await fetch(`${base}/tmf-api/resourceCatalog/v5/resourceSpecification/ORK-FTTH-18`, TA_H)).json();
    if (sqPost.status !== 201 || sq.state !== 'done' || sqGet.id !== sq.id || sq.serviceQualificationItem?.[0]?.eligibilityResultReason?.[0]?.code !== 'surveyRequired' || sq.serviceQualificationItem?.[0]?.appointmentRequired !== null
      || spec['@type'] !== 'PhysicalResourceSpecification' || spec.resourceSpecCharacteristic?.[0]?.['@type'] !== 'CharacteristicSpecification') throw new Error('TMF645/TMF634: ' + JSON.stringify(sq).slice(0, 300));
    tmfNote = `TMF673 ${ga[0]?.id}, TMF639 ${rsc['@type']} usage=${rsc.usageState}, TMF645 ADDR-MNS-001 → ${sq.qualificationResult} (${sq.serviceQualificationItem?.[0]?.eligibilityResultReason?.[0]?.code}), TMF634 ${spec['@type']}`;
    const gl = ga[0]?.geographicLocation?.href ? await (await fetch(`${base}${ga[0].geographicLocation.href}`, TA_H)).json() : null;
    const rel = await (await fetch(`${base}/tmf-api/resourceInventoryManagement/v5/resource/DAL-ONT-003`, TA_H)).json();
    tmfNote += `, TMF675 ${gl?.['@type']} [${gl?.geoJson?.coordinates}]`;
    // Строго по схемам: только поля TMF673 v4.0.1 / TMF639 v5.0.0, PhysicalResource, enabled/idle/active, без relatedParty без Party-id
    if (ga[0]?.id !== 'LOC-U-MNS146-007' || 'externalIdentifier' in ga[0] || ga[0]?.geographicSubAddress?.[1]?.subUnitType !== 'FLAT'
      || rsc['@type'] !== 'PhysicalResource' || rsc.usageState !== 'active' || rsc.operationalState !== 'enabled' || 'resourceStatus' in rsc || 'category' in rsc
      || 'relatedParty' in rel || rsc.resourceRelationship?.some((r: any) => r.resource?.['@type'] !== 'ResourceRef')
      || gl?.['@type'] !== 'GeoJsonPoint' || gl?.geoJson?.coordinates?.length !== 2 || sq.qualificationResult !== 'unqualified') throw new Error(tmfNote);
    // Стык с Биллингом: TMF641 ServiceOrder (modify, accessMode) → TMF638 v5 operatingStatus + уведомления слушателю
    const { createServer } = await import('node:http');
    const heard: Array<{ path: string; body: any }> = [];
    const lis = createServer((rq, rs) => { let b = ''; rq.on('data', (c) => (b += c)); rq.on('end', () => { heard.push({ path: rq.url ?? '', body: JSON.parse(b || '{}') }); rs.writeHead(201).end(); }); });
    await new Promise<void>((ok) => lis.listen(0, ok));
    const cb = `http://localhost:${(lis.address() as any).port}/tmf-api/ossListener/v4`;
    const bh = { 'Content-Type': 'application/json', Authorization: 'Bearer demo-billing-token' };
    // TMF656 v5: подписка на проблемы обслуживания (аудит 13.12: хаб отвечал 500 — ограничение tmf_hubs.api)
    for (const api of ['serviceOrdering/v4', 'serviceInventory/v5', 'serviceProblemManagement/v5']) {
      const h = await fetch(`${base}/tmf-api/${api}/hub`, { method: 'POST', headers: bh, body: JSON.stringify({ callback: cb }) });
      if (h.status !== 201) throw new Error(`hub ${api}: ${h.status}`);
    }
    const so = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder`, { method: 'POST', headers: bh, body: JSON.stringify({ externalId: 'CHK-LIMIT-1', category: 'restriction',
      serviceOrderItem: [{ id: '1', action: 'modify', service: { id: 'SVC-ORD-0901', serviceCharacteristic: [{ name: 'accessMode', value: 'limited' }] } }] }) })).json();
    for (let i = 0; i < 40 && !heard.some((x) => x.path.endsWith('serviceOperatingStatusChangeEvent')); i++) await new Promise((r) => setTimeout(r, 150));
    const svc638 = await (await fetch(`${base}/tmf-api/serviceInventory/v5/service/SVC-ORD-0901`, TA_H)).json();
    const so2 = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder/${so.id}`, TA_H)).json();
    // TMF641 delete — отключение: услуга абонента terminated, линия остаётся на Welcome
    const sid1105 = (await okCall('get_order_status', { order_id: 'ORD-1105' })).service.id;
    const del = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder`, { method: 'POST', headers: bh, body: JSON.stringify({ externalId: 'CHK-TERM-1105', category: 'termination',
      serviceOrderItem: [{ id: '1', action: 'delete', service: { id: sid1105, serviceCharacteristic: [{ name: 'terminationReason', value: 'CUSTOMER_REQUEST' }] } }] }) })).json();
    for (let i = 0; i < 40 && !heard.some((x) => x.path.endsWith('serviceStateChangeEvent') && x.body.event?.service?.id === sid1105); i++) await new Promise((r) => setTimeout(r, 150));
    const del2 = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder/${del.id}`, TA_H)).json();
    const svcDel = await (await fetch(`${base}/tmf-api/serviceInventory/v5/service/${sid1105}`, TA_H)).json();
    if (del2.state !== 'completed' || svcDel.state !== 'terminated') throw new Error(`TMF641 delete: ${del2.state}, ${sid1105} ${svcDel.state} ${JSON.stringify(del2.errorMessage ?? '')}`);
    if (!heard.some((x) => x.path.endsWith('serviceStateChangeEvent') && x.body.event?.service?.state === 'terminated')) throw new Error('нет ServiceStateChangeEvent terminated');
    if ((await okCall('get_order_status', { order_id: 'ORD-1105' })).order_status !== 'terminated') throw new Error('ORD-1105 не закрыт');
    // массовая авария → ServiceProblemAttributeValueChangeEvent (customerNotification = outage) слушателю TMF656
    await okCall('simulate_network_incident', { element_id: 'OLT-MNS/PON-1', action: 'start', note: 'проверка подписки TMF656' });
    const spmHeard = () => heard.find((x) => x.path.endsWith('/listener/serviceProblemAttributeValueChangeEvent'));
    for (let i = 0; i < 60 && !spmHeard(); i++) await new Promise((r) => setTimeout(r, 150));
    await okCall('simulate_network_incident', { element_id: 'OLT-MNS/PON-1', action: 'clear' });
    const spm = spmHeard();
    if (!spm || spm.body['@type'] !== 'ServiceProblemAttributeValueChangeEvent' || !spm.body.event?.serviceProblem?.id
      || spm.body.event.serviceProblem.characteristic?.[0]?.value !== 'outage') throw new Error('TMF656: нет ServiceProblemAttributeValueChangeEvent у подписчика ' + JSON.stringify(spm?.body ?? null).slice(0, 200));
    lis.close();
    billNote = `TMF656 hub 201 → ${spm.body.event.serviceProblem.id} outage; ${so.id}: ${so.state} → ${so2.state}; TMF638 ${svc638.state}/${svc638.operatingStatus}; delete ${del.id} → ${del2.state}; слушатель: ${[...new Set(heard.map((x) => x.path.split('/').pop()))].join(', ')}`;
    if (so.state !== 'acknowledged' || so2.state !== 'completed' || svc638.state !== 'active' || svc638.operatingStatus !== 'limited'
      || !heard.some((x) => x.path.endsWith('serviceOperatingStatusChangeEvent') && x.body.event?.service?.operatingStatus === 'limited')) throw new Error(billNote);

    // Сотрудники и права: TMF632 Individual, TMF669 PartyRole, TMF672 PermissionSet / CheckPermission
    const loginAs = async (login: string, password = 'demo') => {
      const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password }) });
      return { status: r.status, user: (await r.json()).user, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
    };
    const asUser = (ck: string, path: string, body: object) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ck }, body: JSON.stringify(body) });
    const boss = await loginAs('boss'), inst = await loginAs('montazh'), noc = await loginAs('noc');
    // Доступ и персональные данные (аудит 13.12, приёмочный тест 19): TMF REST без токена закрыт, инсталлятору — только своё
    {
      const lead = await loginAs('brigadir');
      const get = (path: string, init?: RequestInit) => fetch(`${base}${path}`, init);
      const anonWo = (await get('/tmf-api/workOrderManagement/v4/workOrder')).status;
      const anonApt = (await get('/tmf-api/appointment/v4/appointment')).status;
      const instWo = (await get('/tmf-api/workOrderManagement/v4/workOrder', { headers: { cookie: inst.cookie } })).status;
      const sysWo = (await get('/tmf-api/workOrderManagement/v4/workOrder', TA_H)).status;
      const instBoard = (await get('/api/wfm/board', { headers: { cookie: inst.cookie } })).status;
      const leadBoardR = await get('/api/wfm/board', { headers: { cookie: lead.cookie } });
      const board = await leadBoardR.json();
      const instMatOwn = (await get('/api/wfm/materials/INST-01', { headers: { cookie: inst.cookie } })).status;
      const instMatOther = (await get('/api/wfm/materials/INST-02', { headers: { cookie: inst.cookie } })).status;
      const otherWo = (board.all ?? []).find((v: any) => v.assignment && v.assignment.installer_id !== 'INST-01')?.id;
      const instFile = otherWo ? (await get(`/api/wfm/file/${otherWo}/photo_before-1.jpg`, { headers: { cookie: inst.cookie } })).status : -1;
      const instWoOther = otherWo ? (await get(`/api/wfm/wo/${otherWo}`, { headers: { cookie: inst.cookie } })).status : -1;
      authNote = `TMF697/646 без токена ${anonWo}/${anonApt}, инсталлятор ${instWo}, система ${sysWo}; доска: инсталлятор ${instBoard}, руководитель ${leadBoardR.status}; материалы своё ${instMatOwn}, чужое ${instMatOther}; чужой наряд ${otherWo}: файл ${instFile}, карточка ${instWoOther}`;
      if (anonWo !== 401 || anonApt !== 401 || instWo !== 403 || sysWo !== 200 || instBoard !== 403 || leadBoardR.status !== 200 || instMatOwn !== 200 || instMatOther !== 403
        || !otherWo || instFile !== 403 || instWoOther !== 403) throw new Error(authNote);
    }
    if ((await loginAs('boss', 'wrong')).status !== 401) throw new Error('неверный пароль принят');
    if (boss.user?.role_id !== 'viewer' || boss.user.can.length !== 0) throw new Error(`boss: ${JSON.stringify(boss.user)}`);
    const bossGeo = await asUser(boss.cookie, '/api/geo', { element_id: 'ADDR-MNS-027', lat: 50.74, lon: 70.85 });
    const bossPult = await fetch(`${base}/api/demo`, { headers: { cookie: boss.cookie } });
    const bossSnap = await fetch(`${base}/api/snapshot`, { headers: { cookie: boss.cookie } });
    const instPing = await asUser(inst.cookie, '/api/device/ping', { ont_serial: 'DAL-ONT-013' });
    const nocPing = await asUser(noc.cookie, '/api/device/ping', { ont_serial: 'DAL-ONT-013' });
    if (bossGeo.status !== 403 || bossPult.status !== 403 || bossSnap.status !== 200 || instPing.status !== 403 || nocPing.status !== 200)
      throw new Error(`boss geo ${bossGeo.status}, boss пульт ${bossPult.status}, boss снимок ${bossSnap.status}, инсталлятор пинг ${instPing.status}, ЦУС пинг ${nocPing.status}`);
    const PERM = `${base}/tmf-api/rolesAndPermissionsManagement/v5`;
    if ((await fetch(`${PERM}/permissionSet`)).status !== 401) throw new Error('справочник прав открыт без входа');
    const ps = await (await fetch(`${PERM}/permissionSet/PS-montazh`, { headers: { cookie: boss.cookie } })).json();
    const pr = await (await fetch(`${base}/tmf-api/partyRoleManagement/v5/partyRole/PR-montazh`, { headers: { Authorization: 'Bearer demo-billing-token' } })).json();
    const ind = await (await fetch(`${base}/tmf-api/partyManagement/v5/individual/${pr.engagedParty.id}`, { headers: { cookie: boss.cookie } })).json();
    const chk = async (principal: string, spec: string) => (await (await fetch(`${PERM}/checkPermission`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: boss.cookie },
      body: JSON.stringify({ user: { role: 'x', securityPrincipal: { id: principal, '@type': 'PartyRoleRef' } }, permissionSpecification: { id: spec, '@type': 'PermissionSpecificationRef' } }) })).json());
    const c1 = await chk('PR-montazh', 'PSP-confirm_installation-write'), c2 = await chk('PR-montazh', 'PSP-issue_terminal-write'), c3 = await chk('SYS-billing', 'PSP-submit_service_event-write');
    const granted = (c: any) => c.characteristic?.[0]?.value;
    if (ps['@type'] !== 'PermissionSet' || ps.user.securityPrincipal['@type'] !== 'PartyRoleRef' || !ps.permission.some((p: any) => p.permissionSpecification.id === 'PSP-confirm_installation-write')
      || pr.partyRoleSpecification?.id !== 'PRS-installer' || ind['@type'] !== 'Individual' || !ind.givenName || !ind.familyName
      || c1.state !== 'done' || granted(c1) !== true || granted(c2) !== false || granted(c3) !== true)
      throw new Error(`PS ${ps['@type']}, PR ${pr.partyRoleSpecification?.id}, IND ${ind['@type']}, check ${granted(c1)}/${granted(c2)}/${granted(c3)}`);
    // УТО: приход → выдача → установка; каждое действие подписано сотрудником, чужой роутер не установить
    const sk = await loginAs('sklad');
    const bossRecv = await asUser(boss.cookie, '/api/uto/receive', { warehouse_id: 'WH-TEST', spec_id: 'ONT-AX3000', count: 1, document_ref: 'ТН-CHK-0' });
    const recv = await (await asUser(sk.cookie, '/api/uto/receive', { warehouse_id: 'WH-TEST', spec_id: 'ONT-AX3000', count: 2, document_ref: 'ТН-CHK-1' })).json();
    const snapU = await (await fetch(`${base}/api/snapshot`, { headers: { cookie: sk.cookie } })).json();
    const freeOrder = snapU.orders.find((o: any) => o.order_status === 'port_reserved' && o.network?.port_id && !o.terminal?.serial)
      ?? (() => { throw new Error('нет заказа с резервом порта для проверки УТО'); })();
    const sn = recv.serials?.[0];
    const instIssue = await asUser(inst.cookie, '/api/uto/issue', { ont_serial: sn, order_id: freeOrder.order_id, installer_id: 'INST-01' });
    const issue2 = await asUser(sk.cookie, '/api/uto/issue', { ont_serial: sn, order_id: freeOrder.order_id, installer_id: 'INST-02' });
    const foreign = await asUser(inst.cookie, '/api/uto/install', { ont_serial: sn });                       // выдан Ахметову — Сапаров не ставит
    const back = await asUser(sk.cookie, '/api/uto/return', { ont_serial: sn, condition: 'ok' });          // монтаж не состоялся: вернули на склад
    const issue1 = await asUser(sk.cookie, '/api/uto/issue', { ont_serial: sn, order_id: freeOrder.order_id, installer_id: 'INST-01' });
    const install = await (await asUser(inst.cookie, '/api/uto/install', { ont_serial: sn })).json();     // свой — ставит
    const hist = (await (await fetch(`${base}/api/terminals/${sn}`, { headers: { cookie: sk.cookie } })).json()).history as any[];
    const who = (a: string) => hist.filter((h) => h.action === a).at(-1)?.actor ?? '';
    if (bossRecv.status !== 403 || recv.received !== 2 || instIssue.status !== 403 || issue2.status !== 200 || foreign.status !== 403
      || back.status !== 200 || issue1.status !== 200 || install.ok !== true
      || !who('received').endsWith('(sklad)') || !who('returned').endsWith('(sklad)') || !who('issued').endsWith('(sklad)') || !who('installed').endsWith('(montazh)'))
      throw new Error(`boss ${bossRecv.status}, приход ${recv.received}, инсталлятор выдаёт ${instIssue.status}, выдача ${issue2.status}/${issue1.status}, чужой монтаж ${foreign.status}, возврат ${back.status}, монтаж ${install.ok}, кто: ${who('received')} / ${who('issued')} / ${who('installed')}`);
    utoNote = `${sn}: приход (sklad) → выдан Ахметову → Сапаров не ставит чужой (403) → возврат → выдан Сапарову → монтаж (montazh); boss и инсталлятор не выдают (403)`;
    accNote = `boss: смотреть да, менять 403; инсталлятор: пинг 403; ЦУС: пинг 200; TMF672 монтаж ${granted(c1)}, выдача ONT ${granted(c2)}, биллинг ${granted(c3)}`;
    return sseNote;
  } finally { api.kill(); }
});
await test('Стык с Биллингом по TM Forum: TMF641 ServiceOrder (accessMode = limited) → TMF638 v5 active/limited, уведомления на hub', async () => { if (!billNote) throw new Error('не выполнено'); return billNote; });
await test('Сотрудники и права по TM Forum: TMF632 Individual, TMF669 PartyRole, TMF672 PermissionSet и CheckPermission; дашборд режет запрещённое', async () => { if (!accNote) throw new Error('не выполнено'); return accNote; });
await test('УТО по рукам: кладовщик принимает и выдаёт, инсталлятор ставит только своё; в истории — кто именно', async () => { if (!utoNote) throw new Error('не выполнено'); return utoNote; });
await test('Доступ и персональные данные: TMF697/TMF646 без токена — 401, инсталлятору — 403; доска WFM только руководителям; материалы, фото и карточка чужого наряда инсталлятору закрыты', async () => { if (!authNote) throw new Error('не выполнено'); return authNote; });
await test('HTTP-интеграция: без токена 401, чужая система 403, источник определяется токеном', async () => { if (!httpNote) throw new Error('не выполнено'); return httpNote; });
await test('REST в формате TM Forum: адрес по РКА (TMF673), порт (TMF639), квалификация (TMF645)', async () => { if (!tmfNote) throw new Error('не выполнено'); return tmfNote; });

/* ── WFM: наряд создаётся из заказа, инсталлятор закрывает его только с полным чек-листом (TMF697 / TMF646) ── */
await test('WFM: резерв порта → наряд и визит с автоназначением; закрытие только с полным чек-листом подтверждает монтаж; отмена заказа отменяет наряд', async () => {
  process.env.DALACOM_TEST_STEP_MS = '5';
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'check' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // 1. Резерв порта → наряд, визит TMF646, назначение с навыком
  s.reservePort(C, 'ORD-1001', 'ADDR-MNS-029');
  const wo = w.listWorkOrders().find((v) => v.order_id === 'ORD-1001')!;
  expect(wo && wo.state === 'acknowledged' && wo.assignment && wo.appointment?.status === 'confirmed', `наряд по ORD-1001: ${JSON.stringify(wo?.state)}`);
  // 2. Отмена заказа → cancelWorkOrder
  s.releaseReservation(C, 'ORD-1001', 'проверка');
  expect(w.view(wo.id).state === 'cancelled' && w.view(wo.id).appointment?.status === 'cancelled', 'наряд/визит не отменены');
  // 3. WO-0405 (ORD-0805, Сапаров): чужой инсталлятор — 403; без ONT выезд запрещён
  expect(code(() => w.act(C, 'WO-0405', 'INST-02', { action: 'accept' })) === 'FORBIDDEN', 'чужой наряд принят');
  expect(code(() => w.act(C, 'WO-0405', 'INST-01', { action: 'enroute' })) === 'VALIDATION_ERROR', 'выезд без ONT разрешён');
  s.issueTerminal(C, 'DAL-ONT-003', 'ORD-0805', 'INST-01');
  const h111 = mem.prepare(`SELECT lat, lon FROM addresses WHERE id = 'ADDR-MNS-111'`).get() as { lat: number; lon: number };
  // «Принять» и «На месте» не нужны: «Выехал» переводит наряд в работу, «Начать работу» ставит геоотметку у адреса
  for (const a of [{ action: 'enroute' }, { action: 'start', lat: h111.lat + 0.0001, lon: h111.lon + 0.0001 }]) w.act(C, 'WO-0405', 'INST-01', a);
  expect(w.view('WO-0405').state === 'inProgress' && !!w.view('WO-0405').characteristic.stages?.onsite?.in_zone, 'без «Принять»/«На месте»: наряд не в работе или нет геоотметки');
  expect(code(() => w.act(C, 'WO-0405', 'INST-01', { action: 'scan_port', value: 'ORKSPN-MNS-1-4-P06' })) === 'VALIDATION_ERROR', 'чужой порт принят');
  expect(code(() => w.complete(C, 'WO-0405', 'INST-01')) === 'VALIDATION_ERROR', 'закрыт без чек-листа');
  // 14.12: скан порта ОРК не нужен (порт — из брони заказа), подпись заменена SMS-кодом абонента (факт приходит только из биллинга)
  const CI = { ...C, channel: 'integration' } as any;
  const req405 = (w.view('WO-0405').required as Array<{ key: string }>).map((r) => r.key);
  expect(!req405.includes('scan_port') && !req405.includes('signature') && req405.at(-2) === 'customer_sms' && req405.at(-1) === 'service_ok', `чек-лист монтажа: ${req405.join(',')}`);
  expect(code(() => w.act(C, 'WO-0405', 'INST-01', { action: 'signature', url: 's' })) === 'VALIDATION_ERROR', 'подпись ещё принимается');
  expect(code(() => w.act(CI, 'WO-0405', 'INST-01', { action: 'customer_confirmed' })) === 'VALIDATION_ERROR', 'SMS принято до сканов и фото');
  for (const a of [{ action: 'scan_ont', value: 'DALACOM:ONT:DAL-ONT-003' }, { action: 'photo_before', url: 'x' },
    { action: 'photo_after', url: 'y' }, { action: 'materials', items: { 'MAT-DROP': 80, 'MAT-CONN': 2 } }]) w.act(C, 'WO-0405', 'INST-01', a as any);
  const pm = w.act(C, 'WO-0405', 'INST-01', { action: 'port_mismatch', reason: 'на ОРК порт 5 занят чужим кабелем' }) as any;
  expect(pm.ok && (w.view('WO-0405').characteristic as any).exceptions?.some((x: any) => x.code === 'PORT_MISMATCH'), 'несоответствие порта не записано');
  expect(code(() => w.act(C, 'WO-0405', 'INST-01', { action: 'customer_confirmed' })) === 'FORBIDDEN', 'подтверждение абонента принято не из биллинга');
  w.act(CI, 'WO-0405', 'INST-01', { action: 'customer_confirmed', value: 'IC-CHK' });
  // «Монтаж готов»: сканы в OSS, проверка до 3 попыток; «Выполнено» — только после подтверждения системы
  expect(code(() => w.complete(C, 'WO-0405', 'INST-01')) === 'VALIDATION_ERROR', 'закрыт без подтверждения услуги');
  w.installReady(C, 'WO-0405', 'INST-01');
  await sleep(120);
  const f1 = w.view('WO-0405').characteristic.service_check;
  expect(f1?.state === 'fail' && f1.attempt === 3 && /−27/.test(f1.diagnosis?.metric ?? ''), `после 3 попыток нет диагностики: ${JSON.stringify(f1)}`);
  const tests = mem.prepare(`SELECT count(*) n FROM service_tests WHERE order_id = 'ORD-0805' AND result = 'failed'`).get() as { n: number };
  expect(tests.n === 3, `попыток ServiceTest: ${tests.n}`);
  expect((s.getOrderStatus('ORD-0805') as any).status !== 'failed', 'заказ failed без решения оператора');
  w.installReady(C, 'WO-0405', 'INST-01', true);   // «Исправил — повторить тест»
  await sleep(60);
  expect(!!w.view('WO-0405').characteristic.service_ok, 'после «Исправил» услуга не подтверждена');
  w.complete(C, 'WO-0405', 'INST-01');
  const done = w.view('WO-0405');
  const ord = s.getOrderStatus('ORD-0805') as any;
  expect(done.state === 'completed' && done.appointment?.status === 'completed', `наряд ${done.state}`);
  expect(ord.network?.port_state === 'occupied' || /installed/.test(JSON.stringify(ord)), 'монтаж в OSS не подтверждён');
  expect(done.overuse.includes('MAT-DROP'), 'перерасход дропа (80 м при норме 60) не отмечен');
  const drop = w.materialsOf('INST-01').items.find((i) => i.id === 'MAT-DROP')!;
  expect(drop.qty === 70, `остаток дропа ${drop.qty}, ожидалось 150 − 80 = 70`);
  // 25.12: под заказ выдан один ONT, отсканирован другой — свободный из запаса инсталлятора: монтаж проходит, выданный снова свободен
  {
    process.env.DALACOM_SIM_FIRST_FAIL = '0';
    try {
      const m2 = openDb(':memory:'); resetDemo(m2); const s2 = createService(m2), w2 = s2.wfm;
      s2.issueTerminal(C, 'DAL-ONT-003', 'ORD-0805', 'INST-01');
      const other = (m2.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' AND spec_id = (SELECT spec_id FROM terminals WHERE serial = 'DAL-ONT-003') LIMIT 1`).get() as { serial: string }).serial;
      m2.prepare(`UPDATE terminals SET status = 'issued', installer_id = 'INST-01', warehouse_id = NULL WHERE serial = ?`).run(other);
      for (const a of [{ action: 'enroute' }, { action: 'start', lat: h111.lat, lon: h111.lon }, { action: 'scan_ont', value: other }, { action: 'photo_before', url: 'x' }, { action: 'photo_after', url: 'y' }, { action: 'materials', items: { 'MAT-DROP': 50, 'MAT-CONN': 2 } }]) w2.act(C, 'WO-0405', 'INST-01', a as any);
      w2.act(CI, 'WO-0405', 'INST-01', { action: 'customer_confirmed', value: 'IC-CHK2' });
      w2.installReady(C, 'WO-0405', 'INST-01'); await sleep(120);
      const row = (sn: string) => m2.prepare('SELECT status, order_id, installer_id FROM terminals WHERE serial = ?').get(sn) as { status: string; order_id: string | null; installer_id: string | null };
      expect(row(other).status === 'installed' && row(other).order_id === 'ORD-0805', `установлен не тот ONT: ${JSON.stringify(row(other))}`);
      expect(row('DAL-ONT-003').status === 'issued' && row('DAL-ONT-003').order_id === null && row('DAL-ONT-003').installer_id === 'INST-01', `выданный ONT не освободился: ${JSON.stringify(row('DAL-ONT-003'))}`);
      const c2 = w2.view('WO-0405').characteristic;
      expect(!!c2.service_ok, `проверка интернета не прошла с первого раза: ${JSON.stringify(c2.service_check)}`);
    } finally { process.env.DALACOM_SIM_FIRST_FAIL = '1'; }
  }
  // 4. Доска: угроза срыва с предложением; TMF697 / TMF646 представления
  const b = w.board();
  const risk = b.exceptions.find((e) => e.kind === 'risk');
  expect(risk?.proposal, 'нет предложения замены при угрозе срыва');
  const t = w.tmfWorkOrder('WO-0404') as any;
  expect(t['@type'] === 'WorkOrder' && t.workOrderItem[0].work.workforceEmployeeAssignment[0].skillType, 'TMF697 без назначения');
  // 5. Заказ без брони порта (наряд пришёл сразу, дом не обследован): скан QR порта ОРК этого дома подтверждает обследование и бронирует порт
  const ua = mem.prepare(`SELECT id, lat, lon, serving_box_id FROM addresses WHERE feasibility = 'unverified' AND serving_box_id IS NOT NULL AND lat IS NOT NULL
    AND id NOT IN (SELECT address_id FROM orders) ORDER BY id LIMIT 1`).get() as { id: string; lat: number; lon: number; serving_box_id: string };
  s.registerOrder(C, { order_id: 'ORD-CHK-SCAN', address_id: ua.id, customer: 'Проверка скана' });
  const sw = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', order_id: 'ORD-CHK-SCAN', address_id: ua.id, customer: 'Проверка скана' });
  // «Передать заявку» (заболел): до начала работы наряд уходит другому инсталлятору, прежнее назначение — rejected
  const si0 = w.view(sw.id).assignment?.installer_id;
  expect(code(() => w.act(C, sw.id, si0!, { action: 'transfer', reason: '' })) === 'VALIDATION_ERROR', 'передача без причины принята');
  w.act(C, sw.id, si0!, { action: 'transfer', reason: 'заболел' });
  const si = w.view(sw.id).assignment?.installer_id;
  expect(!!si && si !== si0 && w.view(sw.id).state === 'acknowledged', `заявка не передана: ${si0} → ${si}`);
  const ont = (mem.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' ORDER BY serial DESC LIMIT 1`).get() as { serial: string }).serial;
  s.issueTerminal(C, ont, 'ORD-CHK-SCAN', si!);
  for (const a of [{ action: 'enroute' }, { action: 'start', lat: ua.lat, lon: ua.lon }]) w.act(C, sw.id, si!, a as any);
  const hint = w.view(sw.id).port_hint;
  const alien = (mem.prepare(`SELECT id FROM box_ports WHERE box_id <> ? AND state = 'free' LIMIT 1`).get(ua.serving_box_id) as { id: string }).id;
  expect(!w.view(sw.id).port && hint && code(() => w.act(C, sw.id, si!, { action: 'scan_port', value: `DALACOM:PORT:${alien}` })) === 'VALIDATION_ERROR', 'принят порт чужого ОРК');
  w.act(C, sw.id, si!, { action: 'scan_port', value: `DALACOM:PORT:${hint!.id}` });
  const rp = mem.prepare(`SELECT state, order_id, reserved_until FROM box_ports WHERE id = ?`).get(hint!.id) as { state: string; order_id: string; reserved_until: string | null };
  const fa = (mem.prepare(`SELECT feasibility FROM addresses WHERE id = ?`).get(ua.id) as { feasibility: string }).feasibility;
  expect(rp.state === 'reserved' && rp.order_id === 'ORD-CHK-SCAN' && !rp.reserved_until && fa === 'confirmed', `скан порта без брони: ${JSON.stringify(rp)} ${fa}`);
  // 6. Статус «В командировке» из биллинга: инсталлятор выходит из автоназначения, его будущие работы переходят другим; «На смене» — возвращает
  const fut = w.listWorkOrders({}).find((v) => v.state === 'acknowledged' && v.assignment?.installer_id && v.assignment.installer_id !== si && Date.parse(v.assignment.start ?? '0') > Date.now());
  if (fut) {
    const ti = fut.assignment!.installer_id!;
    expect(code(() => w.setAvailability(C, ti, { availability: 'onVacationX' })) === 'VALIDATION_ERROR', 'принят неизвестный статус');
    const ra = w.setAvailability(C, ti, { availability: 'businessTrip' }) as any;
    expect(w.view(fut.id).assignment?.installer_id !== ti && ra.reassignment.items.some((x: any) => x.wo === fut.id), `работа ${fut.id} осталась за ${ti} в командировке`);
    const st = w.board().crew?.find?.((c: any) => c.id === ti)?.status;
    expect(!st || (st.code === 'business_trip' && st.until === null), `статус на доске: ${JSON.stringify(st)}`);
    w.setAvailability(C, ti, { availability: 'onShift' });
    const open = mem.prepare(`SELECT count(*) n FROM wfm_shifts WHERE installer_id = ? AND source = 'billing' AND end_at > ?`).get(ti, new Date().toISOString()) as { n: number };
    expect(open.n === 0, 'после «На смене» отсутствие не закрыто');
  }
  mem.close();
  return `ORD-1001 → ${wo.id} (${wo.assignment!.installer_name}) → отменён; WO-0405: чек-лист → «Монтаж готов» → 3 попытки, диагностика → «Исправил» → подтверждено → закрыт; угроза срыва → ${risk!.proposal!.installer_name} (балл ${risk!.proposal!.score})`;
});

/* ── WFM 08.12: баллы выбора, невыход и отсутствия с переназначением, выезд после автотеста без выезда ── */
await test('WFM: баллы выбора сохраняются в назначении; «Не вышел на смену» → подтверждение → работы переназначены; «Не могу продолжить»; подключение без выезда, 3 неудачи → наряд с диагностикой', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'Руководитель полевой службы Бауыржан Тлеуов (brigadir)' };
  // 1. Баллы: новое автоназначение пишет «баллы выбора» (близость, загрузка, навык) и всех кандидатов
  s.reservePort(C, 'ORD-1001', 'ADDR-MNS-029');
  const wo = w.listWorkOrders().find((v) => v.order_id === 'ORD-1001')!;
  const sc = JSON.parse((mem.prepare(`SELECT score FROM wfm_assignments WHERE work_id = ? AND state <> 'cancelled'`).get(`WRK-${wo.id.slice(3)}-1`) as { score: string }).score);
  expect(sc.total >= 0 && sc.total <= 100 && 'proximity' in sc && 'load' in sc && sc.candidates.length >= 1, `баллы: ${JSON.stringify(sc)}`);
  // 2. Невыход: у Санжара Касенова нет «Начать смену» → исключение; подтверждение → его работы переданы.
  // Не зависит от часа запуска: демо-наряды стоят от «сейчас» (+3 ч, +5 ч) и вечером уходят за полночь — сверяем с его нарядами до конца смены, а не с числом.
  const b = w.board();
  const ns = b.people.find((p: any) => p.kind === 'no_show' && p.installer_id === 'INST-06') as any;
  const shiftEnd = Date.parse((mem.prepare(`SELECT end_at FROM wfm_shifts WHERE installer_id = 'INST-06' AND type = 'shift' AND start_at <= ? AND end_at > ? ORDER BY start_at LIMIT 1`)
    .get(new Date().toISOString(), new Date().toISOString()) as { end_at: string }).end_at);
  const own6 = w.listWorkOrders({ installer_id: 'INST-06' }).filter((v) => ['acknowledged', 'inProgress'].includes(v.state) && Date.parse(v.assignment!.start!) < shiftEnd);
  expect(ns && own6.length >= 1 && ns.works.every((x: any) => own6.some((v) => v.id === x.id)), `нет исключения «Не вышел на смену»: ${JSON.stringify(b.people)}`);
  const r = w.crewAct(C, 'INST-06', { action: 'confirm_no_show' }) as any;
  expect(r.reassignment.items.length === own6.length && own6.every((v) => w.view(v.id).assignment?.installer_id !== 'INST-06'), `работы невышедшего не переназначены: ${JSON.stringify(r.reassignment.items)}`);
  expect(!w.board().people.some((p: any) => p.installer_id === 'INST-06'), 'исключение не снято');
  // 3. «Не могу продолжить»: Данияр Ахметов на месте (WO-0404 в работе) → наряд переназначен, сам — снят с линии
  const m = w.shiftAct({ ...C, actor: 'montazh2' }, 'INST-02', { action: 'cant_continue', reason: 'сломалась машина' }) as any;
  const v4 = w.view('WO-0404');
  expect(v4.assignment?.installer_id !== 'INST-02', `WO-0404 остался за выбывшим: ${v4.state}`);
  // Текущая работа отложена (held), новое назначение — acknowledged; «Принять» нового инсталлятора → inProgress (правила 20, 24)
  if (v4.assignment) {
    expect(v4.state === 'held' && v4.work.state === 'held' && v4.assignment.state === 'acknowledged', `WO-0404 после «Не могу продолжить»: наряд ${v4.state}, работа ${v4.work.state}, назначение ${v4.assignment.state}`);
    w.act(C, 'WO-0404', v4.assignment.installer_id, { action: 'accept' });
    const a4 = w.view('WO-0404');
    expect(a4.state === 'inProgress' && a4.work.state === 'inProgress' && a4.assignment?.state === 'inProgress', `после «Принять»: ${a4.state}/${a4.work.state}/${a4.assignment?.state}`);
  }
  // 4. Без выезда: сеть сообщила о сбое → 3 попытки → событие в CRM и наряд «Устранение неисправности при подключении»
  const unitOrder = (mem.prepare(`SELECT o.id FROM orders o JOIN services sv ON sv.order_id = o.id WHERE o.no_truck_roll = 1 AND sv.status <> 'active' LIMIT 1`).get() as { id: string } | undefined)?.id
    ?? (mem.prepare(`SELECT order_id id FROM services WHERE status = 'pending_activation' AND order_id IS NOT NULL LIMIT 1`).get() as { id: string } | undefined)?.id;
  let fix = 'нет заказа без выезда в демо-данных';
  if (unitOrder) {
    process.env.DALACOM_TEST_STEP_MS = '5';   // пауза между попытками сжата для проверки (по пакету — 2 мин)
    s.simulateActivation(C, { order_id: unitOrder }, 'failure', 'ONT не зарегистрировался на OLT: таймаут авторизации');
    // Повторы ведёт сама OSS по таймеру
    for (let i = 0; i < 60 && (mem.prepare(`SELECT count(*) n FROM service_tests WHERE order_id = ? AND result = 'failed'`).get(unitOrder) as { n: number }).n < 3; i++) await new Promise((r) => setTimeout(r, 10));
    const n = (mem.prepare(`SELECT count(*) n FROM service_tests WHERE order_id = ? AND result = 'failed'`).get(unitOrder) as { n: number }).n;
    // Наряд сразу не создаётся: событие в CRM «нужен визит», строка «Требует внимания» у инсталлятора
    const early = w.listWorkOrders().find((v) => v.order_id === unitOrder && v.spec.id === 'WS-CONNECT-FIX');
    const st = s.getOrderStatus(unitOrder) as any;
    const vr = (s.visitRequests({ order_id: unitOrder }).visit_requests[0]) as any;
    expect(n === 3 && !early && vr?.state === 'requested' && st.work.reason === 'test_failed_visit' && st.work.owner === 'installer',
      `попыток ${n}, наряд до визита ${early?.id}, запрос ${vr?.state}, строка ${st.work.reason}/${st.work.owner}`);
    // CRM согласовала визит (TMF646) → наряд с диагностикой
    const start = new Date(Date.now() + 3 * 3600_000).toISOString();
    const r = s.receiveVisitAppointment({ channel: 'integration', actor: 'integration:billing' }, { id: 'APT-CRM-1', validFor: { startDateTime: start }, relatedEntity: [{ id: unitOrder, '@referredType': 'ServiceOrder' }] }) as any;
    const fw = w.listWorkOrders().find((v) => v.order_id === unitOrder && v.spec.id === 'WS-CONNECT-FIX');
    expect(fw && fw.id === r.work_order_id && fw.characteristic.service_check?.diagnosis?.metric === 'ONT не зарегистрирован на OLT', `наряд ${fw?.id}`);
    fix = `${unitOrder}: 3 попытки (таймер OSS) → «нужен визит» → визит CRM → ${fw!.id} «${fw!.category}»`;
  }
  mem.close();
  return `балл ${sc.total} (кандидатов ${sc.candidates.length}); невыход Касенова → ${r.reassignment.items.map((i: any) => `${i.wo}→${i.to_name ?? 'не назначено'}`).join(', ')}; Ахметов снят с линии (${m.message}); ${fix}`;
});

/* ── WFM: «Не выйду» с типом, визит не сохранить → CRM, угроза срыва → реакция системы, материалы: скан, заявка, сверка; API для биллинга ── */
await test('WFM: «Не выйду» сохраняет тип; время визита не сохранить → визит отменён, событие в CRM, наряд ждёт брони; угроза срыва → переназначение, CRM, исключение; материалы: скан при получении, заявка ниже минимума, сверка при сдаче; бронь визита и наряд через TMF646/TMF697', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'Руководитель полевой службы Бауыржан Тлеуов (brigadir)' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  const outbox = (t: string) => (mem.prepare(`SELECT count(*) n FROM outbox WHERE event_type = ? AND payload LIKE ?`).get(t, '%') as { n: number }).n;
  // 1. «Не выйду»: тип обязателен и сохраняется при подтверждении (не подменяется больничным)
  expect(code(() => w.shiftAct(C, 'INST-05', { action: 'wont_come', reason: 'курсы' })) === 'VALIDATION_ERROR', '«Не выйду» без типа принят');
  w.shiftAct(C, 'INST-05', { action: 'wont_come', reason: 'курсы', type: 'training' });
  w.crewAct(C, 'INST-05', { action: 'request_confirm' });
  const abs = mem.prepare(`SELECT type FROM wfm_shifts WHERE installer_id = 'INST-05' AND source = 'installer'`).get() as { type: string };
  expect(abs?.type === 'training', `тип отсутствия ${abs?.type}, ожидалось training`);
  // 1б. «Сообщить об отсутствии» на период: даты проверяются (не в прошлом, «по» не раньше «с»); подтверждение снимает с линии на все дни периода
  const dk = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  expect(code(() => w.shiftAct(C, 'INST-06', { action: 'wont_come', reason: 'отпуск', type: 'vacation', from: dk(-1), to: dk(1) })) === 'VALIDATION_ERROR', 'период из прошлого принят');
  expect(code(() => w.shiftAct(C, 'INST-06', { action: 'wont_come', reason: 'отпуск', type: 'vacation', from: dk(3), to: dk(2) })) === 'VALIDATION_ERROR', '«по» раньше «с» принято');
  w.shiftAct(C, 'INST-06', { action: 'wont_come', reason: 'отпуск', type: 'vacation', from: dk(1), to: dk(3) });
  const lead = (w.board().people as any[]).find((p) => p.installer_id === 'INST-06' && p.kind === 'wont_come');
  expect(lead?.from === dk(1) && lead?.to === dk(3), `руководитель не видит период заявки: ${JSON.stringify(lead && { from: lead.from, to: lead.to })}`);
  w.crewAct(C, 'INST-06', { action: 'request_confirm' });
  const per = mem.prepare(`SELECT start_at, end_at, type FROM wfm_shifts WHERE installer_id = 'INST-06' AND source = 'installer'`).get() as { start_at: string; end_at: string; type: string };
  expect(per?.type === 'vacation' && new Date(per.start_at).getTime() === new Date(`${dk(1)}T00:00:00`).getTime() && new Date(per.end_at).getTime() === new Date(`${dk(4)}T00:00:00`).getTime(),
    `отсутствие на период: ${JSON.stringify(per)}`);
  // 2. Визит нельзя сохранить: все с навыком заняты → старый визит cancelled, событие в CRM, нового времени система не бронирует, наряд pending
  const apt0 = outbox('AppointmentStateChangeEvent');
  for (const i of ['INST-02', 'INST-03', 'INST-05', 'INST-06']) mem.prepare(`INSERT INTO wfm_shifts(installer_id, start_at, end_at, type, source, reason) VALUES(?,?,?, 'training', 'lead', 'проверка')`)
    .run(i, new Date(Date.now() - 3_600_000).toISOString(), new Date(Date.now() + 3 * 86_400_000).toISOString());
  const before5 = w.view('WO-0405').appointment!;
  w.crewAct(C, 'INST-01', { action: 'off_line', reason: 'проверка' });
  const v5 = w.view('WO-0405');
  const apts5 = mem.prepare(`SELECT status FROM wfm_appointments WHERE work_order_id = 'WO-0405'`).all() as Array<{ status: string }>;
  expect(v5.state === 'pending' && !v5.assignment && apts5.length === 1 && apts5[0].status === 'cancelled', `WO-0405: ${v5.state}, визиты ${JSON.stringify(apts5)}`);
  expect(outbox('AppointmentStateChangeEvent') > apt0, 'нет события TMF646 для CRM об отмене визита');
  // 3. Бронь нового времени через TMF646 (как CRM): searchTimeSlot → appointment → назначение на это время
  mem.prepare(`DELETE FROM wfm_shifts WHERE reason = 'проверка' AND type = 'training'`).run();
  const sts = w.tmfSearchTimeSlot({ relatedPlace: { id: 'ADDR-MNS-111' }, relatedEntity: [{ id: 'WS-INSTALL-ONT', '@referredType': 'WorkSpecification' }] }) as any;
  const slot = sts.availableTimeSlot[0];
  expect(slot && Date.parse(slot.validFor.endDateTime) - Date.parse(slot.validFor.startDateTime) === 120 * 60_000 && slot.relatedParty[0].role === 'performer', `слот: ${JSON.stringify(slot)}`);
  const ap = w.tmfAppointment(w.apiBookAppointment({ channel: 'integration', actor: 'integration:billing' }, { validFor: { startDateTime: slot.validFor.startDateTime },
    relatedEntity: [{ id: 'WO-0405', '@referredType': 'WorkOrder' }], relatedParty: [{ id: slot.relatedParty[0].id, role: 'performer' }] }).id) as any;
  const b5 = w.view('WO-0405');
  expect(ap.status === 'initialized' && b5.state === 'acknowledged' && b5.assignment?.installer_id === slot.relatedParty[0].id && b5.assignment?.start === slot.validFor.startDateTime,
    `бронь: визит ${ap.status}, наряд ${b5.state}, ${b5.assignment?.installer_id} ${b5.assignment?.start}`);
  w.apiPatchAppointment({ channel: 'integration', actor: 'integration:billing' }, ap.id, { status: 'confirmed' });
  expect(w.view('WO-0405').appointment?.status === 'confirmed' && before5.id !== ap.id, 'визит не подтверждён');
  // 4. Наряд через TMF697 POST с точным временем; повтор с тем же externalId — тот же наряд
  const wo1 = w.apiCreateWorkOrder({ channel: 'integration', actor: 'integration:billing' }, { externalId: 'CRM-T-1', place: [{ id: 'ADDR-MNS-117' }],
    workOrderItem: [{ id: '1', action: 'add', work: { workSpecification: { id: 'WS-REPAIR' } } }], relatedParty: [{ role: 'customer', name: 'Абонент (проверка)' }], notificationContact: '+7 700 000 99 99' });
  const wo2 = w.apiCreateWorkOrder({ channel: 'integration', actor: 'integration:billing' }, { externalId: 'CRM-T-1', place: [{ id: 'ADDR-MNS-117' }] });
  const t1 = w.tmfWorkOrder(wo1.id) as any;
  expect(wo1.created && !wo2.created && wo2.id === wo1.id && t1.state === 'acknowledged' && t1.workOrderItem[0].work.workforceEmployeeAssignment.length === 1, `TMF697 POST: ${JSON.stringify(t1.state)}`);
  // 5. Угроза срыва: система сама переназначает → событие в CRM → исключение (один раз на причину)
  const j0 = (mem.prepare(`SELECT count(*) n FROM events WHERE action = 'wo_jeopardy'`).get() as { n: number }).n;
  const sw = w.sweepJeopardy();
  const again = w.sweepJeopardy();
  const risk = w.board().exceptions.find((e: any) => e.kind === 'risk' && e.auto) as any;
  const j1 = (mem.prepare(`SELECT count(*) n FROM events WHERE action = 'wo_jeopardy'`).get() as { n: number }).n;
  expect(sw.length >= 1 && again.length === 0 && j1 - j0 === sw.length && risk, `угроза срыва: ${JSON.stringify(sw)}, повтор ${again.length}`);
  // 6. Материалы: скан при получении → остаток растёт, заявка закрывается; ниже минимума — заявка; сверка при сдаче → исключение
  const open3 = mem.prepare(`SELECT id FROM wfm_replenishments WHERE installer_id = 'INST-03' AND material_id = 'MAT-ROSETTE' AND state = 'open'`).get() as { id: string } | undefined;
  expect(open3, 'нет заявки на пополнение при остатке ниже минимума (розетки 2 < 3)');
  // решение 14.12: «Получил на складе» без документа отключено — получение только приёмкой документа выдачи склада (ДП)
  expect(code(() => w.receiveMaterials(C, 'INST-03', [{ code: 'DALACOM:MAT:MAT-ROSETTE', qty: 4 }])) === 'FORBIDDEN', 'самостоятельное «Получил на складе» принято');
  const whM = (mem.prepare('SELECT id FROM warehouses ORDER BY id LIMIT 1').get() as { id: string }).id;
  s.receiveStockMaterials(C, { warehouse_id: whM, items: [{ material_id: 'MAT-ROSETTE', qty: 4 }], invoice_no: 'НК-CHECK-6' });
  const dpM = s.issueBulk(C, { installer_id: 'INST-03', warehouse_id: whM, materials: [{ material_id: 'MAT-ROSETTE', qty: 4 }] }) as any;
  expect(w.materialsOf('INST-03').items.find((i) => i.id === 'MAT-ROSETTE')!.qty === 2, 'остаток вырос до приёма документа');
  s.acceptMove(C, { document: dpM.document, accept: true, by_installer: 'INST-03' });
  const ros = w.materialsOf('INST-03').items.find((i) => i.id === 'MAT-ROSETTE')!;
  const st3 = (mem.prepare(`SELECT state FROM wfm_replenishments WHERE id = ?`).get(open3!.id) as { state: string }).state;
  expect(ros.qty === 6 && !ros.low && st3 === 'fulfilled', `после приёма ${dpM.document}: ${ros.qty}, заявка ${st3}`);
  const rt = w.returnMaterials(C, 'INST-02', { 'MAT-CONN': 10 }) as any;
  const rec = w.board().records as any[];
  const repl2 = mem.prepare(`SELECT id FROM wfm_replenishments WHERE installer_id = 'INST-02' AND material_id = 'MAT-CONN' AND state = 'open'`).get();
  expect(rt.exception && rec.some((x) => x.id === rt.exception && x.kind === 'reconcile') && repl2, `сверка: ${JSON.stringify(rt)}`);
  w.resolveException(C, rt.exception);
  expect(!w.board().records.some((x: any) => x.id === rt.exception), 'исключение не снято после разбора');
  // 7. Близость без координат: не подставляется, итог — по остальным критериям
  mem.prepare(`UPDATE addresses SET lat = NULL, lon = NULL WHERE id = 'ADDR-MNS-117'`).run();
  const sl = w.searchTimeSlot({ spec_id: 'WS-REPAIR', address_id: 'ADDR-MNS-117' }).slots[0];
  expect(sl && sl.parts.proximity === null && sl.km === null && sl.score === Math.round(sl.parts.load), `близость без координат: ${JSON.stringify(sl?.parts)} → ${sl?.score}`);
  mem.close();
  return `тип «обучение» сохранён; WO-0405: визит отменён → CRM → бронь ${ap.id} на ${slot.relatedParty[0].name}; TMF697 ${wo1.id}; угроза срыва: ${sw.map((x) => `${x.wo}→${x.to ?? 'некого'}`).join(', ')}; сверка → ${rt.exception}`;
});

await test('Авария и те, кто ещё подключается: TMF656 affectedLocation называет все дома за узлом сети, и без услуги; соседняя ветка не названа; решённая — не в списке открытых', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const a = s.assurance;
  const C = { channel: 'staff' as const, actor: 'check' };
  const houses = (box: string) => (mem.prepare('SELECT id FROM addresses WHERE serving_box_id = ? ORDER BY id').all(box) as Array<{ id: string }>).map((x) => x.id);
  const mine = houses('ORKSPN-MNS-1-3');
  const p = (s.simulateNetworkIncident(C, 'ORKSPN-MNS-1-3', 'start') as any).problem_id as string;
  const got = a.tmfProblem(p).affectedLocation.map((x: any) => x.id);
  expect(mine.length > 0 && JSON.stringify(got) === JSON.stringify(mine), `дома шкафа: ${mine.length}, названо: ${got.length}`);
  const olt = (s.simulateNetworkIncident(C, 'OLT-MNS', 'start') as any).problem_id as string;
  const all = (mem.prepare('SELECT count(*) n FROM addresses a JOIN boxes b ON b.id = a.serving_box_id WHERE b.splitter_id IS NOT NULL').get() as { n: number }).n;
  expect(a.tmfProblem(olt).affectedLocation.length === all, `OLT: ${a.tmfProblem(olt).affectedLocation.length} из ${all}`);
  const OPEN = ['acknowledged', 'inProgress', 'held', 'pending'];
  expect(a.listProblemIds(OPEN).includes(p), 'открытая авария не в списке');
  s.simulateNetworkIncident(C, 'ORKSPN-MNS-1-3', 'clear'); a.problemAct(C, p, { action: 'accept' }); a.problemAct(C, p, { action: 'resolve' });
  expect(!a.listProblemIds(OPEN).includes(p), 'решённая авария осталась среди открытых');
  return `${mine.length} домов за шкафом, ${all} за OLT`;
});

/* ── Экраны 5, 6, 7 пакета: аварии (TMF656/642), ограничения и белый список, загрузки и расхождения ── */
await test('Аварии, ограничения, загрузки: авария сети → массовая проблема P1; «Решена» только после снятия алармов; выезд — наряд WFM; белый список версионируется; CSV → расхождение → три решения', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const a = s.assurance;
  const C = { channel: 'staff' as const, actor: 'check' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  // 7. Авария на ОРК → массовая проблема с корневым алармом
  const inc = s.simulateNetworkIncident(C, 'ORKSPN-MNS-1-3', 'start') as any;
  const p = a.problemView(inc.problem_id);
  expect(p.mass && p.priority === 1 && p.total_min === 60 && p.alarms.some((x) => x.root && x.severity === 'critical'), `массовая: ${JSON.stringify({ mass: p.mass, pr: p.priority })}`);
  expect(code(() => a.problemAct(C, p.id, { action: 'resolve' })) === 'VALIDATION_ERROR', '«Решена» при поднятых алармах');
  expect(code(() => a.problemAct(C, p.id, { action: 'hold' })) === 'VALIDATION_ERROR', '«Отложена» без причины');
  a.problemAct(C, p.id, { action: 'accept' });
  const co = a.problemAct(C, p.id, { action: 'call_out' }) as any;
  const wo = a.problemView(p.id).work_order!;
  expect(wo && s.wfm.view(wo.id).spec.id === 'WS-OUTAGE', `выезд: ${co.message}`);
  s.simulateNetworkIncident(C, 'ORKSPN-MNS-1-3', 'clear');
  a.problemAct(C, p.id, { action: 'resolve' }); a.problemAct(C, p.id, { action: 'close' });
  const tmf = a.tmfProblem(p.id) as any;
  expect(tmf.status === 'closed' && tmf.affectedNumberOfServices === p.affected_number && tmf.underlyingAlarm.length >= 1, `TMF656: ${tmf.status}`);
  // Единичная: срок 72 ч
  expect(a.problemView('SP-0001').total_min === 72 * 60 && !a.problemView('SP-0001').mass, 'единичная SP-0001');
  // 5. Ограничения: две услуги limited, белый список — новая версия, пустой — нельзя
  const l = a.limits();
  expect(l.limited.length === 2 && l.whitelist.version === 3, `ограничено ${l.limited.length}, версия ${l.whitelist.version}`);
  expect(code(() => a.setWhitelist(C, [])) === 'VALIDATION_ERROR', 'пустой белый список принят');
  expect(code(() => a.setWhitelist(C, [{ address: 'не домен' }])) === 'VALIDATION_ERROR', 'мусор в белом списке принят');
  const v = a.setWhitelist(C, [...l.whitelist.entries, { address: 'egov.kz', purpose: 'госуслуги' }]) as any;
  expect(v.version === 4 && (a.tmfPolicy() as any).resourceVersion === '4', 'resourceVersion не 4');
  // 6. Загрузка исполнительной: порт не в линии → расхождение → «Исправить учёт»
  expect(code(() => a.upload(C, { doc_type: 'asbuilt', file_name: 'a.csv', content: 'box;port\nORKSPN-MNS-1-3;1' })) === 'VALIDATION_ERROR', 'чужой шаблон принят');
  const u = a.upload(C, { doc_type: 'asbuilt', file_name: 'a.csv', content: 'box_id;port;in_line\nORKSPN-MNS-1-3;1;1\nORK-MNS-0-01;6;1' }) as any;
  expect(u.state === 'done_with_discrepancies' && u.discrepancies.length === 1, `загрузка: ${u.message}`);
  a.resolveDiscrepancy(C, u.discrepancies[0], 'fix_account');
  const port = mem.prepare(`SELECT splitter_output FROM box_ports WHERE id = 'ORK-MNS-0-01-P06'`).get() as { splitter_output: number | null };
  expect(port.splitter_output === 6, 'учёт не исправлен');
  const ont = a.uploads().discrepancies.find((d: any) => d.kind === 'ont_port' && d.state === 'open') as any;
  expect(code(() => a.resolveDiscrepancy(C, ont.id, 'fix_account')) === 'VALIDATION_ERROR', 'перенос ONT между портами «исправлением учёта»');
  const net = a.resolveDiscrepancy(C, ont.id, 'fix_network') as any;
  expect(/WO-\d+/.test(net.message), 'наряд на сеть не создан');
  mem.close();
  return `${p.id} P1 (${p.affected_number} усл.) → ${wo.id} → закрыта; белый список v4; ${u.upload_id} → ${u.discrepancies[0]} исправлен, ${ont.id} → ${net.message}`;
});

/* ── Техучёт по пакету: каталог и цепочка, загрузки всех шаблонов, ввод TMF652, плановые работы TMF655, ложный аларм, тикеты CRM, метрики ── */
await test('Техучёт: тип узла из каталога и цепочка по связям; проект → исполнительная → расхождение; ввод locked → измерение → available; окно 02:00–06:00; ложный аларм OutOfService; дубль тикета; метрики файла 08', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const a = s.assurance; const ta = a.ta;
  const C = { channel: 'staff' as const, actor: 'check' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  // 26. Цепочка: ОМСп №1 (каталог), ОПСп №2, «без узла»; число каскадов — по связям
  const c1 = ta.chain('ORKSPN-MNS-1-3-P03');
  expect(c1.complete && c1.node.label === 'ОМСп' && c1.cascades === 2 && c1.items[0].kind === 'olt', `цепочка: ${JSON.stringify(c1.node)} ${c1.cascades}`);
  expect(ta.chain('ORKSPN-MNS-2-1').node.label === 'ОПСп' && ta.chain('ORK-MNS-0-01').node.kind === 'none', 'ОПСп / без узла');
  // 23. Каталог: новый тип узла — запись каталога
  const sp = ta.createSpec(C, { name: 'Проверочный шкаф', category: 'EquipmentHolder', node_role: true, badge: 'ПШ' }) as any;
  expect(code(() => ta.createSpec(C, { name: 'Проверочный шкаф', category: 'EquipmentHolder' })) === 'VALIDATION_ERROR', 'дубль типа принят');
  // 21–22. Проект → исполнительная: совпало → построен (locked/standby), расхождение → запись
  const pr = a.upload(C, { doc_type: 'project', file_name: 'p.csv', content: `resource_id;name;spec_id;connected_to\nCHK-N1;Узел;${sp.id};OLT-MNS/PON-2\nCHK-B1;ОРК;ORK-1x8;CHK-N1` }) as any;
  expect(pr.created === 2 && ta.stateOf('CHK-N1').lifecycle === 'planned', `проект: ${pr.message}`);
  const ab = a.upload(C, { doc_type: 'asbuilt', file_name: 'a.csv', content: 'resource_id;spec_id;connected_to\nCHK-N1;;OLT-MNS/PON-2\nCHK-B1;ORK-1x8;OLT-MNS/PON-1' }) as any;
  expect(ab.updated === 1 && ab.discrepancies.length === 1 && ta.stateOf('CHK-N1').administrativeState === 'locked', `исполнительная: ${ab.message}`);
  expect(ta.chain('CHK-B1').node.label === 'ПШ', 'тип нового узла из каталога');
  const ol = a.upload(C, { doc_type: 'olt_export', file_name: 'o.csv', content: 'ont_serial;box_id;port\n' + Array.from({ length: 9 }, (_, i) => `CHK-X${i};ORKSPN-MNS-1-5;${i + 1}`).join('\n') }) as any;
  expect(a.uploads().discrepancies.some((d: any) => d.kind === 'box_capacity' && d.state === 'open'), `ёмкость ОРК: ${ol.message}`);
  expect(a.attention().some((x) => x.what === 'Расхождение учёта'), '«Требует внимания» без расхождений');
  // 24–25. Ввод: без измерения не завершить; измерение в норме → unlocked / enable / available
  ta.createResourceOrder(C, { order_type: 'commissioning', items: [{ action: 'add', resource_id: 'CHK-N1' }] });
  const ro = ta.resourceOrders()[0];
  ta.roAct(C, ro.id, { action: 'start' });
  expect(code(() => ta.roAct(C, ro.id, { action: 'complete' })) === 'VALIDATION_ERROR', 'ввод без приёмочных измерений');
  ta.measure(C, 'CHK-N1', '-18.5'); ta.roAct(C, ro.id, { action: 'complete' });
  const st = ta.stateOf('CHK-N1');
  expect(st.administrativeState === 'unlocked' && st.resourceStatus === 'available' && !!st.startOperatingDate, JSON.stringify(st));
  // 25. Плановые работы: перерыв связи вне окна — отказ; в окне → … → inProgress; авария на ветке → ложный аларм
  const d0 = new Date(Date.now() + 3 * 86_400_000); d0.setUTCHours(21, 0, 0, 0);   // 02:00 по Казахстану (UTC+5)
  const iso = (h: number) => new Date(d0.getTime() + h * 3_600_000).toISOString();
  expect(code(() => ta.createChangeRequest(C, { description: 'x', impact: 'outage', planned_start: iso(5), planned_end: iso(6), targets: ['SPL-MNS-1'] })) === 'VALIDATION_ERROR', 'перерыв вне окна принят');
  const cr = ta.createChangeRequest(C, { description: 'Сварка', impact: 'outage', planned_start: iso(0), planned_end: iso(3), targets: ['SPL-MNS-1'] }) as any;
  for (const act of ['request_authorization', 'await_approval', 'approve', 'schedule', 'start']) ta.crAct(C, cr.id, { action: act });
  const inc = s.simulateNetworkIncident(C, 'ORKSPN-MNS-1-3', 'start') as any;
  const pv = a.problemView(inc.problem_id);
  expect(pv.status === 'cancelled' && (a.tmfAlarm(pv.alarms[0].id) as any).plannedOutageIndicator === 'OutOfService', `ложный аларм: ${pv.status}`);
  // 28. Тикет из CRM: по ресурсу с открытой проблемой — привязка (дубль), иначе — новая единичная
  const t1 = a.troubleTicketEvent(C, { event: { troubleTicket: { id: 'CHK-TT-1', status: 'acknowledged', relatedEntity: [{ id: 'ORD-0703' }] } } }) as any;
  expect(t1.duplicate === true && t1.problem_id === 'SP-0001', JSON.stringify(t1));
  // 31. Закрытие абонентом в CRM: решённая проблема по тикету → closed
  const t2 = a.troubleTicketEvent(C, { event: { troubleTicket: { id: 'CHK-TT-2', status: 'acknowledged', relatedEntity: [{ id: 'ORD-0701' }] } } }) as any;
  mem.prepare(`UPDATE service_problems SET status = 'resolved' WHERE id = ?`).run(t2.problem_id);
  a.troubleTicketEvent(C, { event: { troubleTicket: { id: 'CHK-TT-2', status: 'closed' } } });
  expect(a.problemView(t2.problem_id).status === 'closed', 'тикет закрыт абонентом — проблема не закрыта');
  // 36. Метрики файла 08
  const f = (a.overview() as any).fulfilment;
  expect(['in_progress', 'failed_held', 'by_kind', 'jeopardy', 'degraded', 'test_violations'].every((k) => k in f), JSON.stringify(f));
  const ob = (mem.prepare('SELECT count(*) n FROM outbox').get() as { n: number }).n, ev = (mem.prepare(`SELECT count(*) n FROM events WHERE channel <> 'seed' AND action NOT IN ('order_registered')`).get() as { n: number }).n;
  expect(ob === ev, `outbox ${ob} ≠ журнал ${ev}`);
  mem.close();
  return `${c1.node.label}, ${c1.cascades} каскада; ${cr.id} → ложный аларм ${pv.id}; ${t1.ticket_id} → ${t1.problem_id}; в работе ${f.in_progress}`;
});

/* ── Обследование нового адреса ── */
await test('Распределитель (ТЗ 13.12): баллы первыми, соседний дом — при равных баллах; загружен — другому с объяснением; рекомендуемое время; вечерний расчёт — только рекомендации (Shadow Mode), применить нельзя; вручную без Shadow Mode — подтверждённые визиты не трогаются, время не меняется; закрепление в начале смены', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'Руководитель полевой службы (проверка)' };
  const day = (() => { const d = new Date(Date.now() + 6 * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const at = (hm: string) => new Date(`${day}T${hm}:00`).toISOString();
  const homes = mem.prepare(`SELECT id, name FROM addresses WHERE entrance IS NULL AND lat IS NOT NULL ORDER BY id LIMIT 2`).all() as Array<{ id: string; name: string }>;
  const asg = (wo: string) => w.view(wo).assignment!;
  // 1. первая заявка дня — как обычно; вторая рядом (частный сектор, 700 м) — тому же инсталлятору
  const wo1 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: homes[0].id, start: at('10:00') }).id;
  const x = asg(wo1).installer_id;
  const wo2 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: homes[1].id, start: at('13:00') }).id;
  expect(/Лучший по баллам/.test(asg(wo2).zone_reason ?? '') && (asg(wo2).installer_id !== x || /м по прямой от его наряда|тот же дом/.test(asg(wo2).zone_reason ?? '')), `соседний дом: ${asg(wo2).installer_name} — ${asg(wo2).zone_reason}`);
  // 2. в то же время, когда он занят, — другому, и в объяснении сказано, что приоритетный загружен
  const wo3 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: homes[0].id, start: at('10:00') }).id;
  expect(asg(wo3).installer_id !== x && /загружен/.test(asg(wo3).zone_reason ?? ''), `приоритетный занят: ${asg(wo3).installer_name} — ${asg(wo3).zone_reason}`);
  // 3. назначение предварительное; время, где рядом уже работает инсталлятор, приложение помечает «Рекомендуем»
  expect(asg(wo1).firm === false, 'назначение при оформлении должно быть предварительным');
  const sts = w.tmfSearchTimeSlot({ relatedPlace: { id: homes[1].id }, relatedEntity: [{ id: 'WS-INSTALL-ONT', '@referredType': 'WorkSpecification' }],
    requestedTimeSlot: [{ validFor: { startDateTime: at('00:00'), endDateTime: at('23:59') } }] }) as any;
  expect(sts.availableTimeSlot.some((t: any) => t.recommended), `нет рекомендуемого времени рядом с работами дня (${sts.availableTimeSlot.length} окон)`);
  // 4. вечерний расчёт (Shadow Mode): только рекомендации — назначения и время не меняются, расстояние «по прямой», событие в журнале
  const times = [wo1, wo2, wo3].map((id) => asg(id).start);
  const who = [wo1, wo2, wo3].map((id) => asg(id).installer_id);
  const opt = w.optimizeDay(C, day) as any;
  expect(opt.shadow === true && opt.basis === 'straight_line' && opt.after_km <= opt.before_km, `теневой расчёт: ${JSON.stringify({ s: opt.shadow, b: opt.basis, k: [opt.before_km, opt.after_km] })}`);
  expect([wo1, wo2, wo3].every((id, i) => asg(id).start === times[i] && asg(id).installer_id === who[i]), 'теневой расчёт не должен менять назначения и время');
  expect(!!mem.prepare(`SELECT 1 FROM events WHERE action = 'routes_recommended'`).get() && !mem.prepare(`SELECT 1 FROM events WHERE action = 'routes_optimized'`).get(), 'нужна запись «рекомендации», без «маршруты применены»');
  let applyCode = '';
  try { w.optimizeDay(C, day, { apply: true }); applyCode = 'ok'; } catch (e: any) { applyCode = e.code; }
  expect(applyCode === 'VALIDATION_ERROR', `применение в Shadow Mode: ${applyCode}`);
  // вручную без Shadow Mode: подтверждённый визит не передаётся, время визитов не меняется
  const aptConf = w.view(wo1).appointment!;
  mem.prepare(`UPDATE wfm_appointments SET status = 'confirmed' WHERE id = ?`).run(aptConf.id);
  process.env.DALACOM_DISPATCH_SHADOW = '0';
  let man: any;
  try { man = w.optimizeDay(C, day, { apply: true }); } finally { delete process.env.DALACOM_DISPATCH_SHADOW; }
  expect(man.shadow === false && !man.moved.some((m: any) => m.wo === wo1) && [wo1, wo2, wo3].every((id, i) => asg(id).start === times[i]) && asg(wo1).installer_id === who[0],
    `ручное применение: передано ${JSON.stringify(man.moved)}`);
  // 5. закрепление: всё закреплено, повторная оптимизация закреплённое не трогает
  const firm = w.firmDay(C, day) as any;
  expect(firm.firmed >= 3 && [wo1, wo2, wo3].every((id) => asg(id).firm), `закреплено: ${firm.firmed}`);
  const again = w.optimizeDay(C, day) as any;
  expect(again.moved.length === 0, `закреплённые наряды передавать нельзя: передано ${again.moved.length}`);
  return `${homes[0].name} → ${asg(wo1).installer_name}; рядом → ${asg(wo2).installer_name} (${asg(wo2).zone_reason}); занят → ${asg(wo3).installer_name}; тень: по прямой ${opt.before_km} → ${opt.after_km} км, рекомендовано ${opt.proposals.length}, применить — ${applyCode}; вручную передано ${man.moved.length}; закреплено ${firm.firmed}`;
});

await test('Умный распределитель — теневой режим (ТЗ 13.12, ч. 2): у инсталлятора дома №12 и №16 по ул. Атамекен — заявку на №14 между ними тень отдаёт ему (соседний дом, наименьший крюк по прямой); без материалов — исключён; действующее назначение не меняется, решение в журнале', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'Руководитель полевой службы (проверка)' };
  const day = (() => { const d = new Date(Date.now() + 5 * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const at = (hm: string) => new Date(`${day}T${hm}:00`).toISOString();
  const id = (name: string) => (mem.prepare(`SELECT id FROM addresses WHERE name = ?`).get(name) as { id: string }).id;
  const h12 = id('с. Маншук, ул. Атамекен, д. 12'), h14 = id('с. Маншук, ул. Атамекен, д. 14'), h16 = id('с. Маншук, ул. Атамекен, д. 16');
  // 14.12: распределитель считает только свободные ONT (без заказа и резерва) — у каждого инсталлятора личный запас по 3 шт.
  for (const i of ['INST-01', 'INST-02', 'INST-03', 'INST-04', 'INST-05', 'INST-06']) for (let k = 1; k <= 3; k++)
    mem.prepare(`INSERT INTO terminals(serial, kind, model, spec_id, status, installer_id, updated_at) VALUES(?, 'ONT', 'GPON ONT HG-8145', 'ONT-HG8145', 'issued', ?, ?)`).run(`CHK-FREE-${i}-${k}`, i, new Date().toISOString());
  const wo12 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: h12, start: at('10:00') }).id;
  const X = w.view(wo12).assignment!.installer_id;
  const wo16 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: h16, start: at('15:00') }).id;
  // подготовка: №16 тоже у X (как в примере ТЗ)
  mem.prepare(`UPDATE wfm_assignments SET installer_id = ? WHERE work_id = (SELECT id FROM wfm_works WHERE work_order_id = ?) AND state NOT IN ('cancelled','rejected')`).run(X, wo16);
  const rank = w.smartRank('WS-INSTALL-ONT', h14, at('12:30')) as any[];
  expect(rank.length > 1, `кандидатов: ${rank.length}`);
  expect(rank[0].installer_id === X && rank[0].rel === 'neighbour' && rank[0].detour_m != null, `тень выбрала ${rank[0]?.name} (${rank[0]?.rel}, крюк ${rank[0]?.detour_m} м)`);
  // настоящее назначение — по действующему правилу; тень пишет решение и ничего не меняет
  const wo14 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: h14, start: at('12:30') }).id;
  const actual = w.view(wo14).assignment!.installer_id;
  const log = mem.prepare(`SELECT actual, shadow, agree FROM wfm_shadow_decisions WHERE ref = ?`).get(wo14) as { actual: string; shadow: string; agree: number };
  expect(!!log && log.actual === actual && log.shadow === X && log.agree === (actual === X ? 1 : 0), `журнал: ${JSON.stringify(log)}`);
  expect(w.view(wo12).assignment!.installer_id === X, 'тень не должна трогать назначения');
  // обязательная проверка: у X нет материалов → он не рекомендуется, виден с причиной
  mem.prepare(`UPDATE wfm_material_stock SET quantity = 0 WHERE installer_id = ?`).run(X);
  const r2 = w.smartRank('WS-INSTALL-ONT', h14, at('12:30')) as any[];
  const x2 = r2.find((c) => c.installer_id === X);
  expect(!x2 || (x2.ready === false && !!x2.excluded && (!r2.some((c) => c.ready) || r2[0].installer_id !== X)), `без материалов: ${JSON.stringify(x2)}`);
  const st = w.shadowStats() as any;
  expect(st.total >= 3, `статистика: ${JSON.stringify(st)}`);
  return `№12 и №16 у ${rank[0].name} → №14: тень — ${rank[0].name} (соседний дом, крюк ${rank[0].detour_m} м по прямой); действующее — ${w.view(wo14).assignment!.installer_name}; совпадений ${st.agree} из ${st.total}`;
});

await test('Соседство в теневом распределителе (решение 13.12): при достоверных координатах — география (300 м / 1 км, свои для населённого пункта), нумерация ±2 — только без координат; дальний дом с соседним номером соседом не считается; радиусы меняет только руководитель; сравнение с базовым WFM №16', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'Руководитель полевой службы (проверка)' };
  const day = (() => { const d = new Date(Date.now() + 6 * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const at = (hm: string) => new Date(`${day}T${hm}:00`).toISOString();
  const id = (name: string) => (mem.prepare(`SELECT id FROM addresses WHERE name = ?`).get(name) as { id: string }).id;
  const h12 = id('с. Маншук, ул. Атамекен, д. 12'), h14 = id('с. Маншук, ул. Атамекен, д. 14'), h16 = id('с. Маншук, ул. Атамекен, д. 16');
  const wo12 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: h12, start: at('10:00') }).id;
  const X = w.view(wo12).assignment!.installer_id;
  const relX = () => (w.smartRank('WS-INSTALL-ONT', h14, at('12:30')) as any[]).find((c) => c.installer_id === X);
  // 1) координаты со схемы — достоверные: сосед по географии
  const r1 = relX();
  expect(r1?.rel === 'neighbour' && r1.rel_basis === 'geo' && r1.rel_dist_m <= 300 && r1.radii.neighbour_m === 300 && r1.radii.near_m === 1000, `по координатам: ${JSON.stringify({ rel: r1?.rel, b: r1?.rel_basis, d: r1?.rel_dist_m, r: r1?.radii })}`);
  expect(r1.checks && r1.checks.skill && r1.checks.shift && r1.checks.no_absence && r1.checks.visit_time && r1.duration_min > 0, `обязательные проверки видны: ${JSON.stringify(r1.checks)}`);
  // 2) радиус свой для населённого пункта: «соседний дом» 1 м → тот же дом №12 уже не сосед, а «до 1 км»
  let code = '';
  try { w.setZoneRadius(C, 'installer', { settlement: 'с. Маншук', neighbour_m: 1, near_m: 5000, reason: 'проверка' }); } catch (e: any) { code = e.code; }
  expect(code === 'FORBIDDEN', `инсталлятор меняет радиусы: ${code}`);
  code = '';
  try { w.setZoneRadius(C, 'field_lead', { settlement: 'с. Маншук', neighbour_m: 2000, near_m: 1000, reason: 'проверка' }); } catch (e: any) { code = e.code; }
  expect(code === 'VALIDATION_ERROR', `соседний радиус больше дальнего: ${code}`);
  w.setZoneRadius(C, 'field_lead', { settlement: 'с. Маншук', neighbour_m: 1, near_m: 5000, reason: 'проверка радиуса' });
  const r2 = relX();
  expect(r2?.rel === 'within_near' && r2.rel_basis === 'geo' && r2.radii.neighbour_m === 1, `свой радиус посёлка: ${JSON.stringify({ rel: r2?.rel, r: r2?.radii })}`);
  expect((w.zoneRadii() as any).settlements.some((x: any) => x.settlement === 'с. Маншук' && x.neighbour_m === 1 && x.reason), 'радиусы посёлка в справочнике');
  w.setZoneRadius(C, 'field_lead', { settlement: 'с. Маншук', neighbour_m: 300, near_m: 1000, reason: 'вернуть по решению 13.12' });
  // 3) без достоверных координат — запасной признак: та же улица, номер ±2
  mem.prepare(`UPDATE locations SET geo_source = NULL, geo_status = 'unconfirmed' WHERE level = 'building'`).run();
  const r3 = relX();
  expect(r3?.rel === 'neighbour' && r3.rel_basis === 'house_numbers', `без координат: ${JSON.stringify({ rel: r3?.rel, b: r3?.rel_basis })}`);
  // 4) достоверные координаты, соседний номер (№16), но дом за 2 км: соседом НЕ считается — только «та же улица»
  mem.prepare(`UPDATE locations SET geo_source = 'scheme' WHERE level = 'building'`).run();
  mem.prepare(`UPDATE wfm_assignments SET state = 'cancelled' WHERE work_id = (SELECT id FROM wfm_works WHERE work_order_id = ?)`).run(wo12);
  const far = mem.prepare(`SELECT lat, lon FROM addresses WHERE id = ?`).get(h16) as { lat: number; lon: number };
  mem.prepare(`UPDATE addresses SET lat = ? WHERE id = ?`).run(far.lat + 0.018, h16);   // ≈ 2 км к северу
  const wo16 = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: h16, start: at('15:00') }).id;
  mem.prepare(`UPDATE wfm_assignments SET installer_id = ? WHERE work_id = (SELECT id FROM wfm_works WHERE work_order_id = ?) AND state NOT IN ('cancelled','rejected')`).run(X, wo16);
  const r4 = relX();
  expect(r4?.rel === 'same_street', `дальний дом с номером ±2: ${JSON.stringify({ rel: r4?.rel, b: r4?.rel_basis, d: r4?.rel_dist_m })}`);
  // 5) сравнение с базовым WFM №16: решение пишет показатели назначенного и рекомендованного
  w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', address_id: h14, start: at('12:30') });
  const st = w.shadowStats() as any;
  expect(st.compare?.baseline === 'WFM №16' && st.compare.basis === 'straight_line', `сравнение: ${JSON.stringify(st.compare)}`);
  return `по координатам — ${r1.rel_dist_m} м (сосед); радиус посёлка 1 м → «до 1 км»; без координат — ±2; дальний №16 — «та же улица»; сравнение с WFM №16: решений ${st.compare.decisions}`;
});

await test('Профили скорости OSS по утверждённой матрице тарифов (решение 13.12): есть профиль для каждой скорости линейки Dalacom 100/200/500 на всех сроках', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  // Dalacom 100: 100/100/200/300; Dalacom 200: 200/300/400/500 (12 мес — 300, Excel); Dalacom 500: 500/500/600/700
  const speeds = [...new Set([100, 100, 200, 300, 200, 300, 400, 500, 500, 500, 600, 700])];
  const have = new Set((mem.prepare(`SELECT id FROM service_profiles`).all() as Array<{ id: string }>).map((r) => r.id));
  const miss = speeds.filter((v) => !have.has(`BB-${v}`));
  expect(miss.length === 0, `нет профилей: ${miss.map((v) => `BB-${v}`).join(', ')}`);
  return `профили: ${speeds.map((v) => `BB-${v}`).join(', ')}`;
});

await test('Отмена заказа из CRM — каскад по модели оборудования: до монтажа бронь снята, ONT инсталлятора ждёт возврата, наряд отменён; ONT застройщика остаётся в квартире, линия в Welcome; повтор идемпотентен; заказ без брони тоже отменяется', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'integration' as const, actor: 'integration:orders' };
  // А. ONT со склада: бронь порта, наряд, ONT выдан инсталлятору → отмена
  const a = mem.prepare(`SELECT ad.id FROM addresses ad JOIN box_ports bp ON bp.box_id = ad.serving_box_id AND bp.state = 'free' AND bp.splitter_output IS NOT NULL AND bp.condition = 'ok'
    WHERE ad.feasibility = 'confirmed' AND ad.id NOT IN (SELECT address_id FROM orders) ORDER BY ad.id LIMIT 1`).get() as { id: string };
  s.registerOrder(C, { order_id: 'ORD-CNL-A', address_id: a.id, customer: 'Отмена А' });
  const port = (s.reservePort(C, 'ORD-CNL-A', a.id) as any).port_id as string;
  const wo = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', order_id: 'ORD-CNL-A', address_id: a.id, customer: 'Отмена А' });
  const inst = w.view(wo.id).assignment!.installer_id;
  const ont = (mem.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' ORDER BY serial LIMIT 1`).get() as { serial: string }).serial;
  s.issueTerminal(C, ont, 'ORD-CNL-A', inst);
  const r = s.cancelOrder(C, 'ORD-CNL-A', 'Абонент передумал') as any;
  const pA = mem.prepare(`SELECT state, order_id FROM box_ports WHERE id = ?`).get(port) as { state: string; order_id: string | null };
  const tA = mem.prepare(`SELECT status FROM terminals WHERE serial = ?`).get(ont) as { status: string };
  expect(r.order_status === 'cancelled' && pA.state === 'free' && !pA.order_id && tA.status === 'return_pending' && w.view(wo.id).state === 'cancelled' && r.ont_stays === false,
    `А: заказ ${r.order_status}, порт ${pA.state}/${pA.order_id}, ONT ${tA.status}, наряд ${w.view(wo.id).state}`);
  const again = s.cancelOrder(C, 'ORD-CNL-A') as any;
  expect(again.idempotent === true, 'повторная отмена не идемпотентна');
  // Б. ЖК: ONT застройщика уже в квартире → линия на Welcome, ONT остаётся по адресу, на склад не возвращается
  const u = mem.prepare(`SELECT s.unit_id, s.ont_serial, s.port_id FROM services s JOIN box_ports bp ON bp.id = s.port_id WHERE s.order_id IS NULL AND s.status = 'active'
    AND s.unit_id IS NOT NULL AND bp.ont_serial IS NOT NULL AND coalesce(s.wifi_config_state, '') <> 'RESET_PENDING' ORDER BY s.unit_id LIMIT 1`).get() as { unit_id: string; ont_serial: string; port_id: string };
  const reg = s.registerOrder(C, { order_id: 'ORD-CNL-B', unit_id: u.unit_id, customer: 'Отмена Б' }) as any;
  expect(reg.status === 'installed' || (mem.prepare(`SELECT status FROM orders WHERE id = 'ORD-CNL-B'`).get() as any).status === 'installed', 'ЖК: заказ не закреплён за готовой линией');
  const rb = s.cancelOrder(C, 'ORD-CNL-B') as any;
  const tB = mem.prepare(`SELECT status, address_id, order_id FROM terminals WHERE serial = ?`).get(u.ont_serial) as { status: string; address_id: string | null; order_id: string | null };
  const vac = mem.prepare(`SELECT profile_id, status FROM services WHERE port_id = ? AND order_id IS NULL AND status = 'active' ORDER BY rowid DESC LIMIT 1`).get(u.port_id) as { profile_id: string; status: string } | undefined;
  expect(rb.ont_stays === true && tB.status === 'installed' && !!tB.address_id && !tB.order_id && vac?.profile_id === 'WELCOME-1M',
    `Б: ONT ${tB.status} по адресу ${tB.address_id}, заказ на ONT ${tB.order_id}, линия ${vac?.profile_id}`);
  // В. заказ без брони порта (дом не обследован) — тоже отменяется
  const ua = mem.prepare(`SELECT id FROM addresses WHERE feasibility = 'unverified' AND id NOT IN (SELECT address_id FROM orders) ORDER BY id LIMIT 1`).get() as { id: string };
  s.registerOrder(C, { order_id: 'ORD-CNL-C', address_id: ua.id, customer: 'Отмена В' });
  // у необследованного дома два наряда: обследование (создаёт OSS) и монтаж (создаёт CRM) — отменяются оба
  const woC = w.createWorkOrder(C, { spec_id: 'WS-INSTALL-ONT', order_id: 'ORD-CNL-C', address_id: ua.id, customer: 'Отмена В' });
  const before = (mem.prepare(`SELECT count(*) n FROM wfm_work_orders WHERE order_id = 'ORD-CNL-C'`).get() as { n: number }).n;
  const rc = s.cancelOrder(C, 'ORD-CNL-C') as any;
  const left = mem.prepare(`SELECT id, state FROM wfm_work_orders WHERE order_id = 'ORD-CNL-C' AND state NOT IN ('cancelled')`).all() as { id: string; state: string }[];
  expect(rc.order_status === 'cancelled', `В: ${JSON.stringify(rc)}`);
  expect(before >= 2 && left.length === 0, `В: нарядов ${before}, не отменены: ${left.map((x) => `${x.id} ${x.state}`).join(', ')} (${woC?.id})`);
  return `А: порт ${port} свободен, ${ont} ждёт возврата, наряд ${wo.id} отменён; Б: ${u.ont_serial} остался в квартире, линия WELCOME-1M; В: отменён без брони, ${before} наряда отменены`;
});

await test('Бронь порта проверяет состояние оборудования по всей цепочке (TMF639): заблокированный сплиттер, выводимая ОРК, отключённый порт OLT — RESOURCE_NOT_AVAILABLE и 0 доступных; после ввода в эксплуатацию бронь проходит', async () => {
  const mem = openDb(':memory:'); resetDemo(mem); ensureOpsSchema(mem);
  const s = createService(mem);
  const C = { channel: 'integration' as const, actor: 'integration:orders' };
  const a = mem.prepare(`SELECT ad.id, ad.serving_box_id box FROM addresses ad WHERE ad.feasibility = 'confirmed' AND ad.id NOT IN (SELECT address_id FROM orders)
    AND EXISTS (SELECT 1 FROM box_ports bp WHERE bp.box_id = ad.serving_box_id AND bp.state = 'free' AND bp.condition = 'ok' AND bp.splitter_output IS NOT NULL) ORDER BY ad.id LIMIT 1`).get() as { id: string; box: string };
  const path = mem.prepare(`SELECT b.splitter_id spl, s.olt_port_id op FROM boxes b JOIN splitters s ON s.id = b.splitter_id WHERE b.id = ?`).get(a.box) as { spl: string; op: string | null };
  const setState = (id: string, adm: string | null, op: string | null, st: string | null) => mem.prepare(`INSERT INTO ops_resources(id, name, administrative_state, operational_state, resource_status, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET administrative_state = excluded.administrative_state, operational_state = excluded.operational_state, resource_status = excluded.resource_status`).run(id, id, adm, op, st, new Date().toISOString());
  const avail = () => (s.checkAddress(a.id) as any).available_ports as number;
  const before = avail();
  const tryReserve = (ord: string) => { try { s.reservePort(C, ord, a.id); return 'ok'; } catch (e: any) { return e.code as string; } };
  s.registerOrder(C, { order_id: 'ORD-RS-1', address_id: a.id, customer: 'Проверка состояния' });
  const cases: Array<[string, string | null, string | null, string | null]> = [[path.spl, 'locked', null, 'standby'], [a.box, 'shutdown', null, null]];
  if (path.op) cases.push([path.op, 'unlocked', 'disable', null]);
  const got: string[] = [];
  for (const [id, adm, op, st] of cases) {
    setState(id, adm, op, st);
    const r = tryReserve('ORD-RS-1');
    got.push(`${id}: ${r}, доступно ${avail()}`);
    expect(r === 'RESOURCE_NOT_AVAILABLE', got.at(-1)!);
    expect(avail() === 0 && !!(s.checkAddress(a.id) as any).blocked_by, `ожидалось 0 доступных портов: ${got.at(-1)}`);
    setState(id, 'unlocked', 'enable', 'available');
  }
  // линия застройщика через заблокированный сплиттер: договор на квартиру не регистрируется
  const devUnit = mem.prepare(`SELECT unit_id FROM box_ports WHERE box_id = ? AND unit_id IS NOT NULL AND order_id IS NULL ORDER BY number LIMIT 1`).get(a.box) as { unit_id: string } | undefined;
  let dev = 'нет линии застройщика';
  if (devUnit) {
    setState(path.spl, 'locked', null, 'standby');
    try { s.registerOrder(C, { order_id: 'ORD-RS-2', unit_id: devUnit.unit_id, customer: 'Жилец' }); dev = 'ok'; } catch (e: any) { dev = e.code; }
    expect(dev === 'RESOURCE_NOT_AVAILABLE', `квартира ${devUnit.unit_id}: ${dev}`);
    setState(path.spl, 'unlocked', 'enable', 'available');
  }
  const ok = tryReserve('ORD-RS-1');
  expect(ok === 'ok', `после ввода в эксплуатацию: ${ok}`);
  return `${a.id}: ${got.join('; ')}; линия застройщика: ${dev}; введено → бронь ${ok} (до проверки доступно ${before})`;
});

await test('Бронь визита (TMF646): исполнитель закрепляется при выборе времени; второй абонент на то же время у того же инсталлятора — 409 SLOT_TAKEN с актуальными интервалами; наряд по заказу берёт исполнителя брони без перевыбора; снятая и истёкшая бронь освобождают время', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'integration' as const, actor: 'integration:billing' };
  const [A, B] = mem.prepare(`SELECT id FROM addresses WHERE feasibility = 'confirmed' AND lat IS NOT NULL ORDER BY id LIMIT 2`).all() as Array<{ id: string }>;
  const slots = (w.tmfSearchTimeSlot({ relatedPlace: { id: A.id }, relatedEntity: [{ id: 'WS-INSTALL-ONT', '@referredType': 'WorkSpecification' }] }) as any).availableTimeSlot as any[];
  expect(slots.length >= 2, `свободных интервалов: ${slots.length}`);
  const S = slots[0], P = S.relatedParty[0].id as string, T = S.validFor.startDateTime as string;
  const book = (addr: string, start: string, performer?: string) => w.apiBookAppointment(C, { relatedPlace: { id: addr }, validFor: { startDateTime: start },
    relatedEntity: [{ id: 'WS-INSTALL-ONT', '@referredType': 'WorkSpecification' }], ...(performer ? { relatedParty: [{ id: performer, role: 'performer' }] } : {}) }).id as string;
  const h1 = book(A.id, T, P);
  const v1 = w.tmfAppointment(h1) as any;
  expect(v1.status === 'initialized' && v1.relatedParty[0].id === P, `бронь 1: ${JSON.stringify(v1).slice(0, 200)}`);
  // второй абонент — то же время у того же инсталлятора
  let code = '', alt: any[] = [];
  try { book(B.id, T, P); code = 'ok'; } catch (e: any) { code = e.code; alt = e.details?.availableTimeSlot ?? []; }
  expect(code === 'SLOT_TAKEN', `двойная бронь: ${code}`);
  expect(alt.length > 0 && !alt.some((x) => x.validFor.startDateTime === T && x.relatedParty?.[0]?.id === P), `актуальные интервалы: ${alt.length}, содержат занятый: ${alt.some((x) => x.validFor.startDateTime === T && x.relatedParty?.[0]?.id === P)}`);
  // без выбора исполнителя на то же время — другой свободный инсталлятор или 409, но не P
  let other = '';
  try { const h = book(B.id, T); other = (w.tmfAppointment(h) as any).relatedParty[0].id; w.apiPatchAppointment(C, h, { status: 'cancelled' }); } catch (e: any) { other = e.code; }
  expect(other !== P, `без исполнителя на занятое время выдан тот же ${P}`);
  // заказ: наряд берёт исполнителя и время брони (даже если requestedStartDate другое — время брони главнее)
  const wo = w.apiCreateWorkOrder(C, { place: [{ id: A.id }], relatedEntity: [{ id: h1, '@referredType': 'Appointment' }], requestedStartDate: slots[1].validFor.startDateTime,
    relatedParty: [{ id: 'CUST-H', name: 'Бронь', role: 'customer' }] }).id as string;
  const v = w.view(wo) as any;
  const hold = mem.prepare('SELECT status, work_order_id FROM wfm_slot_holds WHERE id = ?').get(h1) as { status: string; work_order_id: string };
  expect(v.assignment?.installer_id === P && v.assignment?.start === T && hold.status === 'used' && hold.work_order_id === wo,
    `наряд ${wo}: ${v.assignment?.installer_id} ${v.assignment?.start}; бронь ${hold.status}`);
  // CRM подтверждает визит по наряду — без переназначения
  w.apiBookAppointment(C, { relatedEntity: [{ id: wo, '@referredType': 'WorkOrder' }], validFor: { startDateTime: T }, relatedParty: [{ id: P, role: 'performer' }], status: 'confirmed' });
  const asg = mem.prepare(`SELECT count(*) n FROM wfm_assignments a JOIN wfm_works k ON k.id = a.work_id WHERE k.work_order_id = ?`).get(wo) as { n: number };
  const apt = (w.view(wo) as any).appointment;
  expect(asg.n === 1 && apt?.status === 'confirmed', `назначений ${asg.n}, визит ${apt?.status}`);
  // снятая бронь и истёкшая бронь освобождают время
  // интервал берём из нового поиска: вечером на дежурстве один инсталлятор, и прежний slots[1] уже занят нарядом выше
  const fresh = ((w.tmfSearchTimeSlot({ relatedPlace: { id: B.id }, relatedEntity: [{ id: 'WS-INSTALL-ONT', '@referredType': 'WorkSpecification' }] }) as any).availableTimeSlot as any[])[0];
  const T2 = fresh.validFor.startDateTime as string, P2 = fresh.relatedParty[0].id as string;
  const freeAt2 = () => ((w.searchTimeSlot({ spec_id: 'WS-INSTALL-ONT', address_id: B.id, exact: T2 }) as any).slots as any[]).some((x) => x.installer_id === P2);
  const h3 = book(B.id, T2, P2);
  const busy3 = !freeAt2();
  w.apiPatchAppointment(C, h3, { status: 'cancelled' });
  const freed3 = freeAt2();
  const h4 = book(B.id, T2, P2);
  mem.prepare(`UPDATE wfm_slot_holds SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?`).run(h4);
  const freed4 = freeAt2();
  // фоновый тик сервера сам переводит истёкшую бронь в expired и пишет событие (решение 13.12)
  s.expireDue();
  const st4 = (mem.prepare('SELECT status FROM wfm_slot_holds WHERE id = ?').get(h4) as { status: string }).status;
  const ev4 = mem.prepare("SELECT 1 FROM events WHERE action = 'visit_hold_expired' AND data LIKE ?").get(`%${h4}%`);
  expect(st4 === 'expired' && !!ev4, `истёкшая бронь: ${st4}, событие ${!!ev4}`);
  expect(busy3 && freed3 && freed4, `занято бронью: ${busy3}, после снятия свободно: ${freed3}, после истечения свободно: ${freed4}`);
  return `${h1}: ${P} ${T.slice(11, 16)}; второй — SLOT_TAKEN, предложено ${alt.length} интервалов; без исполнителя → ${other}; наряд ${wo} → ${P}, визит confirmed, назначений 1; снятие и истечение освобождают время`;
});

await test('Режим распределителя (решение 13.12): теневой по умолчанию; инсталлятор переключить не может; рабочий — только руководитель или администратор с основанием и номером согласования; применение рекомендаций — только в рабочем режиме; переключения в журнале', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const w = createService(mem).wfm;
  const L = { channel: 'staff' as const, actor: 'Руководитель полевой службы (проверка)' };
  const prev = process.env.DALACOM_DISPATCH_SHADOW; delete process.env.DALACOM_DISPATCH_SHADOW;
  try {
    expect(w.dispatchMode().mode === 'shadow', 'по умолчанию — теневой');
    const day = (() => { const d = new Date(Date.now() + 3 * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
    const code = (f: () => unknown) => { try { f(); return 'ok'; } catch (e: any) { return e.code; } };
    expect(code(() => w.optimizeDay(L, day, { apply: true })) === 'VALIDATION_ERROR', 'в теневом режиме применять нельзя');
    expect(code(() => w.setDispatchMode(L, 'installer', { mode: 'live', reason: 'x', approval_ref: 'y' })) === 'FORBIDDEN', 'инсталлятор не переключает');
    expect(code(() => w.setDispatchMode(L, 'field_lead', { mode: 'live' })) === 'VALIDATION_ERROR', 'без согласования нельзя');
    const r = w.setDispatchMode(L, 'field_lead', { mode: 'live', reason: 'Совпадение 92 % за 2 недели', approval_ref: 'СЗ-17' }) as any;
    expect(r.mode === 'live' && w.dispatchMode().changed?.approval_ref === 'СЗ-17', `рабочий: ${JSON.stringify(r)}`);
    expect(code(() => w.optimizeDay(L, day, { apply: true })) === 'ok', 'в рабочем режиме руководитель применяет вручную');
    w.setDispatchMode(L, 'admin', { mode: 'shadow' });
    const n = (mem.prepare('SELECT count(*) n FROM wfm_dispatch_mode_log').get() as { n: number }).n;
    expect(w.dispatchMode().mode === 'shadow' && n === 2, `журнал: ${n}`);
    return 'теневой → рабочий (СЗ-17, руководитель) → теневой (администратор); инсталлятор — 403, без согласования — 422';
  } finally { if (prev === undefined) delete process.env.DALACOM_DISPATCH_SHADOW; else process.env.DALACOM_DISPATCH_SHADOW = prev; }
});

/* ── 13.12: отключение → демонтаж ONT инсталлятором → склад → диагностика → повторная установка в другой дом; вся история по серийному номеру ── */
await test('Жизненный цикл ONT: отключение → наряд «Демонтаж» с автоназначением → чужой серийный — исключение → снят у инсталлятора, порт свободен → приёмка → диагностика → установка в другой дом', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'check' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  // склад → инсталлятор → дом: ONT DALACOM ставит инсталлятор (не застройщик, не собственность абонента)
  // два свободных частных дома у шкафа: первый — подключение и отключение, второй — повторная установка того же ONT
  const freeHouses = (mem.prepare(`SELECT a.id FROM addresses a WHERE a.id LIKE 'ADDR-MNS-%' AND a.id NOT LIKE '%-%-%-%'
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.address_id = a.id AND o.status NOT IN ('cancelled','terminated')) ORDER BY a.id`).all() as Array<{ id: string }>)
    .map((x) => x.id).filter((id) => { try { return (s.checkAddress(id) as any).feasibility === 'available'; } catch { return false; } });
  expect(freeHouses.length >= 2, `свободных домов у шкафа: ${freeHouses.length}`);
  s.registerOrder(C, { order_id: 'ORD-DISM-15', address_id: freeHouses[0], customer: 'Абонент (проверка)' } as any);
  s.reservePort(C, 'ORD-DISM-15', freeHouses[0]);
  const stock = (mem.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' AND ownership = 'operator' ORDER BY serial LIMIT 1`).get() as { serial: string }).serial;
  s.issueTerminal(C, stock, 'ORD-DISM-15', 'INST-01');
  const p15 = (s.getOrderStatus('ORD-DISM-15') as any).network.port_id as string;
  s.confirmInstallation(C, 'ORD-DISM-15', p15, stock);
  s.simulateActivation(C, { order_id: 'ORD-DISM-15' }, 'success');
  const row = { order_id: 'ORD-DISM-15', serial: stock, port_id: p15 };
  expect(s.getTerminal(stock).status === 'installed', `монтаж не подтверждён: ${s.getTerminal(stock).status}`);
  // 15.12: монтаж через WFM записывает в unit_id локацию самого дома (уровень building) — это не ONT застройщика, демонтаж всё равно нужен
  const bld = mem.prepare(`SELECT id FROM locations WHERE level = 'building' LIMIT 1`).get() as { id: string };
  mem.prepare(`UPDATE terminals SET unit_id = ? WHERE serial = ?`).run(bld.id, stock);
  const r = s.submitServiceEvent(C, { event_id: 'BILL-TERM-DISM-1', order_id: row.order_id, type: 'service_terminate', reason: 'CUSTOMER_REQUEST', customer: 'Абонент (проверка)', contact: '+7 700 000 00 15', account: 'LS-TEST-15' }) as any;
  expect(r.applied && r.ont_action === 'dismantle' && r.terminal_status === 'awaiting_dismantle' && r.dismantle_work_order, `отключение: ${JSON.stringify(r).slice(0, 300)}`);
  expect(!s.getTerminal(row.serial).order_id || s.getTerminal(row.serial).status === 'awaiting_dismantle', 'ONT не ждёт демонтажа');
  const wo = w.view(r.dismantle_work_order);
  expect(wo.category === 'Демонтаж и возврат оборудования' && /LS-TEST-15/.test(wo.description ?? '') && /s\/n/.test(wo.description ?? ''), `наряд: ${wo.category} / ${wo.description}`);
  const inst = wo.assignment?.installer_id;
  expect(inst, `инсталлятор не назначен автоматически: ${JSON.stringify(wo.assignment)}`);
  // 14.12 (решение 6): срок демонтажа — 3 календарных дня (предварительно) в requestedCompletionDate наряда; просрочка видна в УТО
  const dueMs = Date.parse(wo.requested_completion_date ?? '') - Date.parse(wo.order_date);
  const dl = s.utoList({ q: row.serial }).items[0] as any;
  expect(Math.abs(dueMs - 3 * 86_400_000) < 60_000 && r.dismantle_due && dl?.dismantle?.work_order === wo.id && dl.dismantle.overdue === false, `срок демонтажа: ${wo.requested_completion_date} (${dueMs} мс), УТО ${JSON.stringify(dl?.dismantle)}`);
  mem.prepare('UPDATE wfm_work_orders SET requested_completion_date = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', wo.id);
  expect((s.utoList({ q: row.serial }).items[0] as any).dismantle.overdue === true, 'просрочка демонтажа не видна');
  mem.prepare('UPDATE wfm_work_orders SET requested_completion_date = ? WHERE id = ?').run(r.dismantle_due, wo.id);
  const addr = mem.prepare(`SELECT a.lat, a.lon FROM wfm_work_orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?`).get(wo.id) as { lat: number; lon: number };
  for (const a of [{ action: 'enroute' }, { action: 'start', lat: addr.lat + 0.0001, lon: addr.lon + 0.0001 }]) w.act(C, wo.id, inst!, a as any);
  const other = (mem.prepare(`SELECT serial FROM terminals WHERE serial <> ? AND kind = 'ONT' LIMIT 1`).get(row.serial) as { serial: string }).serial;
  const mm = w.act(C, wo.id, inst!, { action: 'scan_ont', value: other }) as any;
  expect(mm.ok === false && mm.code === 'SERIAL_MISMATCH', `чужой серийный принят: ${JSON.stringify(mm)}`);
  expect((w.view(wo.id).characteristic as any).exceptions?.some((x: any) => x.code === 'SERIAL_MISMATCH'), 'исключение «серийный номер не совпал» не записано в наряд');
  expect(code(() => w.complete(C, wo.id, inst!)) === 'VALIDATION_ERROR', 'демонтаж закрыт без чек-листа');
  for (const a of [{ action: 'scan_ont', value: `DALACOM:ONT:${row.serial}` }, { action: 'dismantle_check', kit: 'full', condition: 'ok' }]) w.act(C, wo.id, inst!, a as any);
  w.act({ ...C, channel: 'integration' } as any, wo.id, inst!, { action: 'customer_confirmed' });
  w.complete(C, wo.id, inst!);
  const t1 = s.getTerminal(row.serial);
  const port = mem.prepare(`SELECT state, order_id, ont_serial FROM box_ports WHERE id = ?`).get(row.port_id) as any;
  expect(t1.status === 'removed' && t1.installer?.id === inst, `после демонтажа: ${t1.status}, у ${t1.installer?.id}`);
  expect(port.state === 'free' && !port.order_id && !port.ont_serial, `порт не освобождён: ${JSON.stringify(port)}`);
  expect(s.installerStock(inst!).installers[0].items.some((x: any) => x.serial === row.serial && x.status === 'removed'), 'снятого ONT нет в «Материалах» инсталлятора');
  { const prevR = process.env.DALACOM_ONT_DIRECT_REUSE; process.env.DALACOM_ONT_DIRECT_REUSE = '0';   // 14.12: настройка выключена — только через склад
    try { expect(code(() => s.diagnoseTerminal(C, { ont_serial: row.serial, result: 'ok' })) === 'TERMINAL_UNAVAILABLE', 'без склада диагностика разрешена при выключенной настройке'); }
    finally { if (prevR == null) delete process.env.DALACOM_ONT_DIRECT_REUSE; else process.env.DALACOM_ONT_DIRECT_REUSE = prevR; } }
  expect(s.receiveDismantled(C, { ont_serial: row.serial }).status === 'awaiting_diagnosis', 'склад не принял снятый ONT');
  expect(code(() => s.diagnoseTerminal(C, { ont_serial: row.serial, result: 'ok', checks: { factory_reset: true } })) === 'VALIDATION_ERROR', 'готов к установке без полной проверки');
  const dg = s.diagnoseTerminal(C, { ont_serial: row.serial, result: 'ok', checks: { factory_reset: true, wifi_reset: true, unbound: true, test_ok: true, kit_complete: true } });
  expect(dg.status === 'ready_for_reuse', `диагностика: ${dg.status}`);
  // повторная установка: новый заказ в другом доме
  s.registerOrder(C, { order_id: 'ORD-REUSE-27', address_id: freeHouses[1], customer: 'Новый абонент (проверка)' } as any);
  const iss = s.issueTerminal(C, row.serial, 'ORD-REUSE-27', inst!) as any;
  expect(iss.status === 'issued', `повторная выдача: ${JSON.stringify(iss).slice(0, 200)}`);
  const hist = (s.getTerminal(row.serial).history as any[]).map((h) => h.action);
  for (const a of ['dismantle_requested', 'dismantled', 'received_back', 'diagnosed', 'issued']) expect(hist.includes(a), `в истории ${row.serial} нет «${a}»: ${hist.join(', ')}`);
  return `${row.serial}: ${row.order_id} → отключён → ${wo.id} (${inst}) → чужой s/n — исключение → снят, порт свободен → склад → диагностика → ORD-REUSE-27; история: ${hist.length} записей`;
});

/* ── 14.12: УТО — обязательный сценарий: Excel 5 000 ONT → 50 одному без адреса → 10 установок → 5 другому → 15 на склад → остатки ── */
await test('УТО: Excel 5 000 ONT (проверки, предпросмотр, порции, повтор запрещён) → 50 одному без адреса → приём → 10 установок → 5 другому → 15 на склад → остатки 4965/20/5/10', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem);
  const C = { channel: 'staff' as const, actor: 'check' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  const HEAD = ['Тип оборудования', 'Производитель', 'Модель', 'Серийный номер', 'MAC-адрес', 'Инвентарный номер', 'Номер накладной', 'Поставщик', 'Склад', 'Дата поступления'];
  const hex = (n: number) => [0, 0x11, 0x22, (n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
  const row = (i: number) => ['ONT', 'Huawei', 'ONT-HG8245', `HWTC${String(i).padStart(6, '0')}`, hex(i), `INV-${String(i).padStart(6, '0')}`, 'НК-2026-001', 'Поставщик №1', 'Центральный склад', '14.12.2026'];
  // шаблон скачивается и читается тем же разбором
  const tpl = readXlsx(s.importTemplate());
  expect(tpl[0].join('|') === HEAD.join('|') && tpl[1][0] === 'ONT', `шаблон: ${tpl[0].join('|')}`);
  // ошибки по строкам: дубль в файле, пустое обязательное поле, модели нет в каталоге, MAC, дата
  const bad = writeXlsx([HEAD, row(1), row(1), ['ONT', 'Huawei', '', 'HWTC900001', '', '', 'НК-1', '', 'Центральный склад', '14.12.2026'],
    ['ONT', 'Huawei', 'HG8245H', 'HWTC900002', '', '', 'НК-1', '', 'Центральный склад', '14.12.2026'], ['ONT', 'Huawei', 'ONT-HG8245', 'HWTC900003', 'ZZ', '', 'НК-1', '', 'Склад №9', '31.02.2026']]);
  const pb = s.importPreview(C, { file_name: 'bad.xlsx', content_base64: bad.toString('base64') });
  const msg = (r: number) => pb.errors.filter((e: any) => e.row === r).map((e: any) => `${e.field}: ${e.message}`).join('; ');
  expect(pb.rows_with_errors === 4 && pb.rows_ok === 1 && !pb.can_post, `предпросмотр с ошибками: ${JSON.stringify(pb).slice(0, 300)}`);
  expect(/повторяется в файле \(строка 2\)/.test(msg(3)) && /Модель: обязательное/.test(msg(4)) && /HG8245H» нет в каталоге/.test(msg(5)) && /MAC/.test(msg(6)) && /Склад/.test(msg(6)) && /Дата/.test(msg(6)), `ошибки по строкам: 3) ${msg(3)} | 4) ${msg(4)} | 5) ${msg(5)} | 6) ${msg(6)}`);
  expect(code(() => s.importConfirm(C, { preview_id: pb.preview_id })) === 'VALIDATION_ERROR', 'файл с ошибками проведён без подтверждения «только готовые»');
  // 5 000 ONT: предпросмотр без ошибок → подтверждение порциями по 1 000 (прогресс)
  const book = writeXlsx([HEAD, ...Array.from({ length: 5000 }, (_, i) => row(i + 1))]);
  const t0 = Date.now();
  const pv = s.importPreview(C, { file_name: 'Поступление 5000 ONT.xlsx', content_base64: book.toString('base64') });
  expect(pv.rows_ok === 5000 && pv.rows_with_errors === 0 && pv.can_post, `предпросмотр 5 000: ${pv.message}`);
  const progress: number[] = [];
  let r: any;
  for (let off = 0; off < 5000; off += 1000) { r = s.importConfirm(C, { preview_id: pv.preview_id, offset: off, limit: 1000 }); progress.push(r.progress); }
  expect(r.done && r.posted === 5000 && progress.join(',') === '20,40,60,80,100', `порции: ${progress.join(',')} / ${JSON.stringify(r)}`);
  expect(s.importConfirm(C, { preview_id: pv.preview_id, offset: 0, limit: 1000 }).added === 0, 'повтор порции добавил устройства');
  expect(code(() => s.importPreview(C, { file_name: 'Поступление 5000 ONT.xlsx', content_base64: book.toString('base64') })) === 'BATCH_ALREADY_POSTED', 'тот же файл можно оприходовать второй раз');
  const again = s.importPreview(C, { file_name: 'other.csv', content: [HEAD.join(';'), row(7).join(';')].join('\n') });
  expect(again.errors.some((e: any) => /уже есть в учёте/.test(e.message)) && again.errors.some((e: any) => /уже оприходована партией/.test(e.message)), 'повторное оприходование серийного номера / накладной не отловлено');
  const ms = Date.now() - t0;
  const batch = s.batches()[0] as any;
  expect(batch.state === 'posted' && batch.rows_posted === 5000, `партия: ${JSON.stringify(batch).slice(0, 200)}`);
  // 50 ONT одному инсталлятору без адреса: один документ, ждёт приёма; чужой не примет
  const iss = s.issueBulk(C, { installer_id: 'INST-01', warehouse_id: 'WH-CENTRAL', spec_id: 'ONT-HG8245', count: 50 });
  expect(iss.count === 50 && iss.state === 'pending', `выдача: ${iss.message}`);
  expect(code(() => s.acceptMove(C, { document: iss.document, accept: true, by_installer: 'INST-02' })) === 'FORBIDDEN', 'чужой инсталлятор принял документ');
  s.acceptMove(C, { document: iss.document, accept: true, by_installer: 'INST-01' });
  const st1 = s.personalStock('INST-01');
  expect(st1.on_hand.by_model.some((g: any) => g.model === 'GPON ONT HG-8245' && g.count >= 50 && g.items.length === g.count), `личный склад: ${JSON.stringify(st1.on_hand).slice(0, 200)}`);
  const mine = iss.serials as string[];
  // 10 установок по разным адресам — привязка к адресу, порту и заказу только сейчас
  const houses = (mem.prepare(`SELECT a.id FROM addresses a WHERE a.id LIKE 'ADDR-MNS-%' AND a.id NOT LIKE '%-%-%-%'
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.address_id = a.id AND o.status NOT IN ('cancelled','terminated')) ORDER BY a.id`).all() as Array<{ id: string }>)
    .map((x) => x.id);
  // 10 разных домов: где техвозможность «требует проверки» — сначала обследование (confirm_survey), затем бронь порта
  let k = 0;
  for (const h of houses) {
    if (k >= 10) break;
    const oid = `ORD-UTO-${k + 1}`;
    try {
      if ((s.checkAddress(h) as any).feasibility === 'requires_check') s.confirmSurvey(C, { address_id: h } as any);
      if ((s.checkAddress(h) as any).feasibility !== 'available') continue;
      s.registerOrder(C, { order_id: oid, address_id: h, customer: `Абонент ${k + 1} (проверка)` } as any);
      s.reservePort(C, oid, h);
    } catch { continue; }
    s.confirmInstallation(C, oid, (s.getOrderStatus(oid) as any).network.port_id, mine[k]);
    k++;
  }
  expect(k === 10, `установлено по разным адресам: ${k}`);
  const t10 = s.getTerminal(mine[0]);
  expect(t10.status === 'installed' && t10.order_id === 'ORD-UTO-1', `установка из запаса: ${t10.status} / ${t10.order_id}`);
  // один ONT по двум адресам — нельзя
  expect(['TERMINAL_ORDER_MISMATCH', 'PORT_NOT_RESERVED_FOR_ORDER', 'VALIDATION_ERROR', 'INSTALLATION_CONFLICT', 'UNIT_OCCUPIED'].includes(code(() => s.confirmInstallation(C, 'ORD-UTO-2', 'X', mine[0]))), 'один ONT установлен второй раз');
  // 5 — другому инсталлятору (приём подтверждает получатель), 15 — на склад
  const tr = s.transferToInstaller(C, { from_installer: 'INST-01', to_installer: 'INST-02', serials: mine.slice(10, 15) });
  s.acceptMove(C, { document: tr.document, accept: true, by_installer: 'INST-02' });
  const ret = s.returnToWarehouse(C, { installer_id: 'INST-01', warehouse_id: 'WH-CENTRAL', serials: mine.slice(15, 30) });
  expect(ret.returned === 15, `возврат: ${ret.message}`);
  // остатки по этой партии
  const n = (sql: string) => (mem.prepare(sql).get(batch.id) as { n: number }).n;
  const wh = n(`SELECT count(*) n FROM terminals WHERE batch_id = ? AND warehouse_id = 'WH-CENTRAL' AND status = 'in_stock'`);
  const i1 = n(`SELECT count(*) n FROM terminals WHERE batch_id = ? AND installer_id = 'INST-01' AND status = 'issued'`);
  const i2 = n(`SELECT count(*) n FROM terminals WHERE batch_id = ? AND installer_id = 'INST-02' AND status = 'issued'`);
  const ins = n(`SELECT count(*) n FROM terminals WHERE batch_id = ? AND status = 'installed'`);
  const all = n(`SELECT count(*) n FROM terminals WHERE batch_id = ?`);
  expect(wh === 4965 && i1 === 20 && i2 === 5 && ins === 10 && all === 5000, `остатки: склад ${wh}, первый ${i1}, второй ${i2}, установлено ${ins}, всего ${all}`);
  // панель без двойного счёта; журнал перемещений с документами; распределитель видит свободные ONT; пополнение при нуле
  const d = s.utoDashboard();
  expect(d.check_sum && d.total === d.buckets.reduce((a: number, b: any) => a + b.count, 0), 'сумма корзин ≠ всего');
  const lst = s.utoList({ bucket: 'installed', limit: 500 });
  expect(lst.items.every((x: any) => x.status === 'installed') && lst.total === d.buckets.find((b: any) => b.key === 'installed')?.count, 'список показателя не совпал с панелью');
  const kinds = new Set(s.movesList({ limit: 200 }).map((m: any) => m.kind));
  for (const k of ['warehouse_installer', 'installer_subscriber', 'installer_installer', 'installer_warehouse']) expect(kinds.has(k), `нет документа «${k}»`);
  s.checkOntReplenish(C, 'INST-03');
  const by = Object.fromEntries(s.utoDashboard().by_installer.map((x: any) => [x.id, x]));
  expect(by['INST-01'].free_ont >= 20 && by['INST-01'].can_install && !by['INST-03'].can_install && /пополнение/.test(by['INST-03'].note), `распределитель: ${JSON.stringify([by['INST-01'], by['INST-03']]).slice(0, 300)}`);
  expect(s.utoDashboard().replenishments.some((x: any) => x.installer_id === 'INST-03'), 'нет заявки на пополнение при нуле ONT');
  return `5 000 из Excel за ${ms} мс (порции 20→100 %), ${iss.document} 50 → INST-01, 10 установок, ${tr.document} 5 → INST-02, возврат 15: склад ${wh} · первый ${i1} · второй ${i2} · установлено ${ins} · всего ${all}`;
});

/* ── 14.12: склад УТО (пункты 5–6 ТЗ) — поступление со всеми полями, выдача 20 ONT + расходники, частичный приём / недостача / отказ → сверка,
 *    приём через интеграционный маршрут приложения инсталлятора, установка 1 из 20, возврат → диагностика → повторная установка, двойные операции ── */
await test('Склад УТО: поступление (все поля) → 20 ONT + расходники одному → частичный приём / недостача / отказ → сверка → приём из приложения (HTTP) → установка 1 из 20 → возврат → диагностика → повторная установка; двойная выдача / установка / списание запрещены', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem);
  const C = { channel: 'staff' as const, actor: 'Склад УТО Проверка Склада (sklad-check)' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
  const WH = 'WH-CENTRAL';
  // 1) поступление вручную со всеми полями формы
  const r1 = s.receiveTerminals(C, { warehouse_id: WH, spec_id: 'ONT-HG8245', serials: ['UTOCHK-0001'], kind: 'ONT', vendor: 'Huawei', mac: '00:AA:BB:CC:DD:01', invoice_no: 'НК-2026-777',
    received_on: today, condition: 'new', responsible: 'Кладовщик Проверка' }) as any;
  const t0 = mem.prepare('SELECT * FROM terminals WHERE serial = ?').get('UTOCHK-0001') as any;
  expect(r1.received === 1 && t0.status === 'in_stock' && t0.vendor === 'Huawei' && t0.mac === '00:AA:BB:CC:DD:01' && t0.invoice_no === 'НК-2026-777' && t0.received_on === today && t0.condition === 'new' && t0.responsible === 'Кладовщик Проверка' && t0.warehouse_id === WH,
    `поступление: ${JSON.stringify(t0)}`);
  const h0 = mem.prepare(`SELECT * FROM terminal_history WHERE serial = 'UTOCHK-0001'`).all() as any[];
  expect(h0.length === 1 && h0[0].action === 'received' && h0[0].document_ref === 'НК-2026-777' && /Кладовщик Проверка/.test(h0[0].note) && h0[0].actor === C.actor, `история поступления: ${JSON.stringify(h0)}`);
  expect(code(() => s.receiveTerminals(C, { warehouse_id: WH, spec_id: 'ONT-HG8245', serials: ['UTOCHK-0002'], mac: '00:AA:BB:CC:DD:01' })) === 'TERMINAL_EXISTS', 'дубль MAC принят');
  expect(code(() => s.receiveTerminals(C, { warehouse_id: WH, spec_id: 'HG8245H', serials: ['UTOCHK-0003'] })) === 'VALIDATION_ERROR', 'модель вне каталога TMF634 принята');
  expect(code(() => s.receiveTerminals(C, { warehouse_id: WH, spec_id: 'ONT-HG8245', serials: ['UTOCHK-0004'], received_on: '2099-01-01' })) === 'VALIDATION_ERROR', 'дата поступления в будущем принята');
  expect(code(() => s.receiveTerminals(C, { warehouse_id: WH, spec_id: 'ONT-HG8245', serials: ['UTOCHK-0005'], kind: 'MESH' })) === 'VALIDATION_ERROR', 'тип не совпал с моделью — принят');
  const cs = s.checkSerial('dalacom:ont:utochk-0001');
  expect(cs.exists && cs.status === 'in_stock' && !s.checkSerial('UTOCHK-9999').exists, `живая проверка: ${JSON.stringify(cs)}`);
  const batch = Array.from({ length: 30 }, (_, i) => `UTOCHK-${String(i + 101).padStart(4, '0')}`);
  s.receiveTerminals(C, { warehouse_id: WH, spec_id: 'ONT-HG8245', serials: batch, invoice_no: 'НК-2026-778', condition: 'new', responsible: 'Кладовщик Проверка' });
  // расходники на склад: только реальный остаток
  const mr = s.receiveStockMaterials(C, { warehouse_id: WH, items: [{ material_id: 'MAT-CONN', qty: 100 }, { material_id: 'MAT-DROP', qty: 1000 }, { material_id: 'MAT-PATCH', qty: 50 }, { material_id: 'MAT-ROSETTE', qty: 50 }], invoice_no: 'НК-2026-779' });
  const whq = (m: string) => (mem.prepare('SELECT quantity q FROM uto_material_stock WHERE warehouse_id = ? AND material_id = ?').get(WH, m) as { q: number } | undefined)?.q ?? 0;
  const instq = (i: string, m: string) => (mem.prepare('SELECT quantity q FROM wfm_material_stock WHERE installer_id = ? AND material_id = ?').get(i, m) as { q: number } | undefined)?.q ?? 0;
  expect(mr.document === 'НК-2026-779' && whq('MAT-CONN') === 100 && whq('MAT-DROP') === 1000, `расходники на склад: ${mr.message}`);
  // 2) выдача 20 ONT + расходники одному инсталлятору — один документ, «Ожидает получения», не в доступном остатке
  const ont20 = batch.slice(0, 20);
  const conn0 = instq('INST-01', 'MAT-CONN'), drop0 = instq('INST-01', 'MAT-DROP');
  const dash0 = s.utoDashboard();
  const iss = s.issueBulk(C, { installer_id: 'INST-01', warehouse_id: WH, serials: ont20, materials: [{ material_id: 'MAT-CONN', qty: 10 }, { material_id: 'MAT-DROP', qty: 300 }, { material_id: 'MAT-PATCH', qty: 5 }, { material_id: 'MAT-ROSETTE', qty: 5 }] }) as any;
  expect(iss.state === 'pending' && iss.count === 20 && /^ДП-\d{5}$/.test(iss.document), `выдача: ${iss.message}`);
  const dash1 = s.utoDashboard();
  expect(dash1.ont.pending === dash0.ont.pending + 20 && dash1.ont.available === dash0.ont.available - 20 && dash1.ont_check_sum && dash1.check_sum, `показатели после выдачи: было ${JSON.stringify(dash0.ont)}, стало ${JSON.stringify(dash1.ont)}`);
  expect(whq('MAT-CONN') === 90 && whq('MAT-DROP') === 700, `остаток склада после выдачи: коннекторы ${whq('MAT-CONN')}, дроп ${whq('MAT-DROP')}`);
  const pend = s.personalStock('INST-01').pending.find((d: any) => d.id === iss.document) as any;
  expect(pend && pend.ont_count === 20 && pend.lines.length === 4 && pend.lines.some((l: any) => l.material_id === 'MAT-DROP' && l.qty_sent === 300 && l.unit === 'м') && !pend.work_order_id, `карточка документа: ${JSON.stringify(pend).slice(0, 300)}`);
  expect(code(() => s.issueBulk(C, { installer_id: 'INST-02', warehouse_id: WH, serials: [ont20[0]] })) === 'TERMINAL_UNAVAILABLE', 'двойная выдача одного ONT');
  expect(code(() => s.issueBulk(C, { installer_id: 'INST-02', warehouse_id: WH, materials: [{ material_id: 'MAT-CONN', qty: 1000 }] })) === 'NOT_ENOUGH_STOCK', 'выдано больше остатка расходников');
  // 3) частичный приём + недостача (причина обязательна) → сверка; полный отказ с причиной → сверка, всё на склад
  const d2 = s.issueBulk(C, { installer_id: 'INST-02', warehouse_id: WH, serials: batch.slice(20, 23), materials: [{ material_id: 'MAT-CONN', qty: 10 }] }) as any;
  expect(code(() => s.acceptMove(C, { document: d2.document, accept: true, by_installer: 'INST-02', accept_serials: batch.slice(20, 22), materials: [{ material_id: 'MAT-CONN', qty: 8 }] })) === 'VALIDATION_ERROR', 'частичный приём без причины');
  expect(code(() => s.acceptMove(C, { document: d2.document, accept: true, by_installer: 'INST-02', materials: [{ material_id: 'MAT-CONN', qty: 12 }], reason: 'x' })) === 'VALIDATION_ERROR', 'принято больше отправленного');
  const conn2 = instq('INST-02', 'MAT-CONN');
  const pa = s.acceptMove(C, { document: d2.document, accept: true, by_installer: 'INST-02', accept_serials: batch.slice(20, 22), materials: [{ material_id: 'MAT-CONN', qty: 8 }], reason: 'Одна коробка повреждена, коннекторов 8' }) as any;
  const back = s.getTerminal(batch[22]);
  expect(pa.state === 'accepted' && pa.partial && pa.count === 2 && pa.rejected[0] === batch[22] && pa.exception, `частичный приём: ${JSON.stringify(pa).slice(0, 300)}`);
  expect(back.status === 'in_stock' && (back as any).location?.id === WH && s.getTerminal(batch[20]).status === 'issued', `отклонённый вернулся: ${back.status}`);
  expect(instq('INST-02', 'MAT-CONN') === conn2 + 8 && whq('MAT-CONN') === 82, `недостача: у инсталлятора +${instq('INST-02', 'MAT-CONN') - conn2}, склад ${whq('MAT-CONN')}`);
  const disc = s.discrepancies().find((x: any) => x.data.document === d2.document) as any;
  expect(disc && disc.state === 'open' && disc.kind === 'reconcile' && disc.data.rejected[0] === batch[22] && disc.data.shortages[0].accepted === 8 && /повреждена/.test(disc.text), `сверка: ${JSON.stringify(disc).slice(0, 300)}`);
  const d3 = s.issueBulk(C, { installer_id: 'INST-02', warehouse_id: WH, serials: [batch[23]], materials: [{ material_id: 'MAT-PATCH', qty: 2 }] }) as any;
  expect(code(() => s.acceptMove(C, { document: d3.document, accept: false, by_installer: 'INST-02' })) === 'VALIDATION_ERROR', 'отказ без причины');
  const rj = s.acceptMove(C, { document: d3.document, accept: false, by_installer: 'INST-02', reason: 'Не мой заказ материалов' }) as any;
  expect(rj.state === 'rejected' && rj.exception && s.getTerminal(batch[23]).status === 'in_stock' && whq('MAT-PATCH') === 45, `отказ: ${rj.message}, патч-корды на складе ${whq('MAT-PATCH')}`);
  expect((s.acceptMove(C, { document: d3.document, accept: true, by_installer: 'INST-02' }) as any).idempotent, 'повторное решение по документу не идемпотентно');
  // 4) приём из приложения инсталлятора — настоящий HTTP-маршрут интеграции (токен системы billing)
  const { default: express } = await import('express');
  const { registerUto } = await import('../api/uto-routes.ts');
  const app = express(); app.use(express.json());
  registerUto(app, s, () => { throw Object.assign(new Error('no session'), { code: 'UNAUTHORIZED' }); }, (req) => { if (req.headers.authorization !== 'Bearer demo-billing-token') throw Object.assign(new Error('token'), { code: 'UNAUTHORIZED' }); return 'billing'; });
  app.use((err: any, _req: any, res: any, _next: any) => res.status(err?.code === 'UNAUTHORIZED' ? 401 : err?.code === 'FORBIDDEN' ? 403 : 422).json({ ok: false, error: { code: err?.code, message: err?.message } }));
  const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}/api/integration/wfm/installer`;
  const H = { 'content-type': 'application/json', Authorization: 'Bearer demo-billing-token' };
  try {
    const noTok = await fetch(`${base}/INST-01/uto/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ document: iss.document }) });
    expect(noTok.status === 401, `без токена: ${noTok.status}`);
    const foreign = await fetch(`${base}/INST-02/uto/accept`, { method: 'POST', headers: H, body: JSON.stringify({ document: iss.document }) });
    expect(foreign.status === 403, `чужой документ из приложения: ${foreign.status}`);
    const g = await (await fetch(`${base}/INST-01/uto`, { headers: H })).json() as any;
    expect(g.ok && g.stock.pending.some((d: any) => d.id === iss.document) && g.materials.pending_issues >= 1, `GET приложения: ${JSON.stringify(g).slice(0, 200)}`);
    const ac = await (await fetch(`${base}/INST-01/uto/accept`, { method: 'POST', headers: H, body: JSON.stringify({ document: iss.document }) })).json() as any;
    expect(ac.ok && ac.state === 'accepted' && !ac.partial && ac.count === 20, `приём из приложения: ${JSON.stringify(ac).slice(0, 200)}`);
  } finally { srv.close(); }
  expect(ont20.every((x) => s.getTerminal(x).status === 'issued' && s.getTerminal(x).installer?.id === 'INST-01'), 'после приёма не все 20 ONT у инсталлятора');
  expect(instq('INST-01', 'MAT-CONN') === conn0 + 10 && instq('INST-01', 'MAT-DROP') === drop0 + 300, `расходники у инсталлятора: коннекторы +${instq('INST-01', 'MAT-CONN') - conn0}, дроп +${instq('INST-01', 'MAT-DROP') - drop0}`);
  const ev = mem.prepare(`SELECT action, data FROM events WHERE action IN ('stock_moved','stock_discrepancy','materials_received','stock_materials_received')`).all() as any[];
  const bus = (mem.prepare(`SELECT count(*) n FROM outbox WHERE payload LIKE ?`).get(`%${iss.document}%`) as { n: number }).n;
  expect(ev.some((e) => e.action === 'stock_discrepancy') && ev.some((e) => e.action === 'materials_received' && e.data.includes(iss.document)) && bus >= 2, `события: ${ev.map((e) => e.action).join(',')}, в шине по ${iss.document}: ${bus}`);
  // 5) установка 1 из 20 из личного запаса → 19 свободных; двойная установка и чужой ONT — отказ
  const houses = (mem.prepare(`SELECT a.id FROM addresses a WHERE a.id LIKE 'ADDR-MNS-%' AND a.id NOT LIKE '%-%-%-%'
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.address_id = a.id AND o.status NOT IN ('cancelled','terminated')) ORDER BY a.id`).all() as Array<{ id: string }>).map((x) => x.id);
  const orders: string[] = [];
  for (const h of houses) {
    if (orders.length >= 3) break;
    const oid = `ORD-WH-${orders.length + 1}`;
    try {
      if ((s.checkAddress(h) as any).feasibility === 'requires_check') s.confirmSurvey(C, { address_id: h } as any);
      if ((s.checkAddress(h) as any).feasibility !== 'available') continue;
      s.registerOrder(C, { order_id: oid, address_id: h, customer: `Абонент склада ${orders.length + 1} (проверка)` } as any);
      s.reservePort(C, oid, h);
    } catch { continue; }
    orders.push(oid);
  }
  expect(orders.length === 3, `заказы под установку: ${orders.length}`);
  const port = (o: string) => (s.getOrderStatus(o) as any).network.port_id as string;
  expect(code(() => s.confirmInstallation(C, orders[0], port(orders[0]), ont20[0], undefined, { installer_id: 'INST-02' })) === 'TERMINAL_NOT_OWNED', 'чужой ONT установлен');
  s.confirmInstallation(C, orders[0], port(orders[0]), ont20[0], undefined, { installer_id: 'INST-01' });
  const free = ont20.filter((x) => { const t = mem.prepare('SELECT status, order_id, reserved_wo FROM terminals WHERE serial = ?').get(x) as any; return t.status === 'issued' && !t.order_id && !t.reserved_wo; }).length;
  expect(s.getTerminal(ont20[0]).status === 'installed' && free === 19, `установка 1 из 20: свободных ${free}`);
  expect(code(() => s.confirmInstallation(C, orders[1], port(orders[1]), ont20[0], undefined, { installer_id: 'INST-01' })) !== 'OK', 'один ONT установлен второй раз');
  // 6) возврат → диагностика → повторная установка: (а) через склад; (б) напрямую у инсталлятора — правило DALACOM включено только в проверке
  s.replaceTerminal(C, orders[0], ont20[0], batch[24], 'INST-01');          // ont20[0] снят инсталлятором
  s.replaceTerminal(C, orders[0], batch[24], batch[25], 'INST-01');         // batch[24] снят
  s.replaceTerminal(C, orders[0], batch[25], batch[26], 'INST-01');         // batch[25] снят
  expect([ont20[0], batch[24], batch[25]].every((x) => s.getTerminal(x).status === 'removed'), 'замена не дала снятых ONT');
  const rr = s.requestReturn(C, { installer_id: 'INST-01', warehouse_id: WH, serials: [ont20[0], batch[25], ont20[1]] }) as any;
  expect(rr.state === 'pending' && s.getTerminal(ont20[0]).status === 'in_transit', `возврат из приложения: ${rr.message}`);
  expect(code(() => s.acceptMove(C, { document: rr.document, accept: true, by_installer: 'INST-01' })) === 'FORBIDDEN', 'инсталлятор сам принял свой возврат');
  s.acceptMove(C, { document: rr.document, accept: true });
  expect(s.getTerminal(ont20[0]).status === 'awaiting_diagnosis' && s.getTerminal(ont20[1]).status === 'in_stock', `приём возврата: ${s.getTerminal(ont20[0]).status} / ${s.getTerminal(ont20[1]).status}`);
  const full = { factory_reset: true, wifi_reset: true, unbound: true, test_ok: true, kit_complete: true };
  expect(s.diagnoseTerminal(C, { ont_serial: ont20[0], result: 'ok', checks: full }).status === 'ready_for_reuse', 'диагностика на складе');
  const re = s.issueBulk(C, { installer_id: 'INST-03', warehouse_id: WH, serials: [ont20[0]] }) as any;
  s.acceptMove(C, { document: re.document, accept: true, by_installer: 'INST-03' });
  s.confirmInstallation(C, orders[1], port(orders[1]), ont20[0], undefined, { installer_id: 'INST-03' });
  expect(s.getTerminal(ont20[0]).status === 'installed' && s.getTerminal(ont20[0]).order_id === orders[1], 'повторная установка через склад');
  // решение 14.12: повторная выдача через мобильный склад — по умолчанию включена, но только документом ДП, который инсталлятор принимает
  const prev = process.env.DALACOM_ONT_DIRECT_REUSE;
  process.env.DALACOM_ONT_DIRECT_REUSE = '0';
  try { expect(code(() => s.diagnoseTerminal(C, { ont_serial: batch[24], result: 'ok', checks: full })) === 'TERMINAL_UNAVAILABLE', 'диагностика без склада при выключенной настройке'); }
  finally { if (prev == null) delete process.env.DALACOM_ONT_DIRECT_REUSE; else process.env.DALACOM_ONT_DIRECT_REUSE = prev; }
  const dg = s.diagnoseTerminal(C, { ont_serial: batch[24], result: 'ok', checks: full }) as any;
  const tb = mem.prepare('SELECT status, installer_id, pending_to, order_id FROM terminals WHERE serial = ?').get(batch[24]) as any;
  expect(dg.status === 'in_transit' && /^ДП-/.test(dg.document) && tb.pending_to === 'INST-01' && !tb.order_id, `после диагностики — документ ДП, ждёт приёма: ${JSON.stringify(tb)} ${dg.document}`);
  expect(code(() => s.confirmInstallation(C, orders[2], port(orders[2]), batch[24], undefined, { installer_id: 'INST-01' })) !== 'OK', 'установлен ONT, документ которого не принят');
  s.acceptMove(C, { document: dg.document, accept: true, by_installer: 'INST-01' });
  expect(s.getTerminal(batch[24]).status === 'issued', 'после приёма документа ONT — в личном запасе');
  s.confirmInstallation(C, orders[2], port(orders[2]), batch[24], undefined, { installer_id: 'INST-01' });
  expect(s.getTerminal(batch[24]).status === 'installed', 'повторная установка с рук инсталлятора');
  // 7) списание: только после диагностики, с причиной; повторное — отказ
  expect(code(() => s.writeOffTerminal(C, { ont_serial: batch[29], reason: 'x' })) === 'TERMINAL_UNAVAILABLE', 'списан ONT со склада без диагностики');
  expect(code(() => s.writeOffTerminal(C, { ont_serial: batch[25], reason: ' ' })) === 'VALIDATION_ERROR', 'списание без причины');
  const wo = s.writeOffTerminal(C, { ont_serial: batch[25], reason: 'Не включается после грозы' }) as any;
  expect(wo.status === 'written_off' && /^АСП-/.test(wo.document), `списание: ${wo.message}`);
  expect(code(() => s.writeOffTerminal(C, { ont_serial: batch[25], reason: 'ещё раз' })) === 'TERMINAL_UNAVAILABLE', 'двойное списание');
  // каждое ONT: источник поступления, текущее место, ответственный, история
  for (const x of [ont20[0], batch[24], batch[25]]) {
    const hist = (s.getTerminal(x).history as any[]).map((h) => h.action);
    expect(hist[0] === 'received' && hist.length >= 4, `история ${x}: ${hist.join(', ')}`);
  }
  // решение 14.12 (п. 5): четыре независимых измерения + стандартные состояния TMF639 v5; характеристики — только из каталога
  const dims = (sn: string) => (s.utoList({ q: sn }).items[0] as any);
  const dI = dims(ont20[0]), dW = dims(batch[25]);
  expect(dI.dimensions.usage.code === 'installed' && dI.dimensions.location.kind === 'address' && dI.dimensions.health.code === 'ok' && dI.dimensions.condition.code === 'new'
    && dI.tmf.usageState === 'active' && dI.tmf.operationalState === 'enabled' && dI.tmf.lifecycleState === 'installed' && !('resourceStatus' in dI.tmf), `измерения установленного: ${JSON.stringify(dI.dimensions)} ${JSON.stringify(dI.tmf)}`);
  expect(dW.dimensions.usage.code === 'written_off' && dW.dimensions.health.code === 'faulty' && dW.tmf.administrativeState === 'locked' && dW.tmf.operationalState === 'disabled', `измерения списанного: ${JSON.stringify(dW)}`);
  const sc = s.specCharacteristics();
  const cat = mem.prepare(`SELECT id, attrs FROM resource_specs WHERE category IN ('ont','cpe')`).all() as Array<{ id: string; attrs: string }>;
  expect(sc.specs.every((x: any) => x.characteristics.every((c: any) => JSON.parse(cat.find((k) => k.id === x.spec_id)!.attrs)[c.name] === c.value)) && sc.definitions.some((d: any) => d.name === 'vendor' && d.source === 'receipt')
    && !sc.specs.some((x: any) => x.characteristics.some((c: any) => c.name === 'vendor')), 'характеристика не из каталога');
  const moves = s.movesList({ serial: ont20[0] }).map((m: any) => m.kind);
  expect(['warehouse_installer', 'installer_subscriber', 'installer_warehouse', 'diagnosis_reissue'].every((k) => moves.includes(k)), `журнал по серийному номеру: ${moves.join(', ')}`);
  const d = s.utoDashboard();
  expect(d.check_sum && d.ont_check_sum, 'сумма показателей не сошлась');
  return `${iss.document}: 20 ONT + 4 строки расходников → INST-01 (принято из приложения); ${d2.document} частично (2/3, коннекторы 8/10) → ${pa.exception}; ${d3.document} отказ → ${rj.exception}; 1 из 20 установлен → 19 свободных; возврат ${rr.document} → диагностика → ${orders[1]}; без склада (правило вкл. в проверке) → ${orders[2]}; ${wo.document}`;
});

await test('Миграции с откатом: старая tmf_hubs (без TMF656) → up — подписка serviceProblemManagement записывается, прежние подписки сохранены → down — схема и данные как были', async () => {
  const id = MIGRATIONS[0].id;
  const m = new DatabaseSync(':memory:');
  m.exec(`CREATE TABLE tmf_hubs (id TEXT PRIMARY KEY, api TEXT NOT NULL CHECK (api IN ('serviceOrdering','serviceInventory')), callback TEXT NOT NULL, query TEXT, created_at TEXT NOT NULL);
    INSERT INTO tmf_hubs VALUES ('HUB-OLD', 'serviceOrdering', 'http://billing/listener', NULL, '2026-12-01T00:00:00Z');`);
  const ins = (hid: string) => { try { m.prepare(`INSERT INTO tmf_hubs VALUES (?, 'serviceProblemManagement', 'http://crm/listener', NULL, '2026-12-13T00:00:00Z')`).run(hid); return 'ok'; } catch { return 'CHECK'; } };
  const before = ins('HUB-X');
  const up = migrateUp(m);
  const after = ins('HUB-656');
  const again = migrateUp(m);
  for (const x of [...MIGRATIONS].reverse()) migrateDown(m, x.id);   // откат — строго в обратном порядке
  const rows = (m.prepare('SELECT id FROM tmf_hubs ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
  const down = ins('HUB-Y');
  expect(before === 'CHECK' && up.includes(id) && after === 'ok' && again.length === 0 && rows.join() === 'HUB-OLD' && down === 'CHECK',
    `до: ${before}, up: ${up}, после: ${after}, повтор: ${again}, после отката: ${rows}, вставка: ${down}`);
  return `${id}: до — CHECK, up → TMF656 ok (повтор — без изменений), down → HUB-OLD сохранён, TMF656 снова запрещён`;
});

await test('Дома схемы ВПТС обследованы (решение 23.12): confirmScheme подтверждает дома со шкафом, ждущий заказ получает порт, повтор — без изменений', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem);
  const n = (sql: string) => (mem.prepare(sql).get() as { n: number }).n;
  const open = `FROM addresses a WHERE feasibility = 'unverified' AND serving_box_id IS NOT NULL AND EXISTS (SELECT 1 FROM box_ports p WHERE p.box_id = a.serving_box_id AND p.splitter_output IS NOT NULL)`;
  const was = n(`SELECT count(*) n ${open}`), out = n(`SELECT count(*) n FROM addresses WHERE feasibility = 'unverified'`) - was;
  const free = mem.prepare(`SELECT id ${open} AND id <> 'ADDR-MNS-001' ORDER BY id LIMIT 1`).get() as { id: string };
  const C = { channel: 'system', tool: 'survey-scheme', actor: 'check' } as const;
  s.registerOrder(C, { order_id: 'ORD-CHK-SCHEME', address_id: free.id, customer: 'Проверка схемы' } as any);
  const r = s.confirmScheme(C, ['ADDR-MNS-001']);
  expect(was > 50 && r.confirmed === was - 1 && r.failed.length === 0, `домов ${was}, подтверждено ${r.confirmed}, ошибок ${JSON.stringify(r.failed)}`);
  expect(r.reserved.includes('ORD-CHK-SCHEME') && (s.getOrderStatus('ORD-CHK-SCHEME') as any), 'ждущий заказ без порта');
  expect(n(`SELECT count(*) n FROM box_ports WHERE order_id = 'ORD-CHK-SCHEME' AND state = 'reserved'`) === 1, 'порт не забронирован');
  expect(n(`SELECT count(*) n FROM wfm_work_orders o JOIN wfm_works w ON w.work_order_id = o.id WHERE o.address_id = '${free.id}' AND w.spec_id = 'WS-SURVEY' AND o.state <> 'completed'`) === 0, 'наряд обследования остался');
  expect(n(`SELECT count(*) n FROM addresses WHERE feasibility = 'unverified'`) === out + 1, 'дома вне зоны шкафа не должны подтверждаться');
  expect(s.confirmScheme(C, ['ADDR-MNS-001']).confirmed === 0, 'повтор что-то изменил');
  mem.close();
  return `подтверждено ${r.confirmed} домов, без шкафа или линии осталось ${out}`;
});

await test('График смен продлевается сам: свободное время визита есть и после конца заведённого графика; снятая смена не возвращается, отпуск действует, повтор — без изменений', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const w = createService(mem).wfm, DAY = 86_400_000, now = Date.now();
  const n = (sql: string, ...a: string[]) => (mem.prepare(sql).get(...a) as { n: number }).n;
  const find = (d: number) => w.tmfSearchTimeSlot({ relatedPlace: { id: 'ADDR-MNS-029' }, requestedTimeSlot: [{ validFor: { startDateTime: new Date(now + d * DAY).toISOString(), endDateTime: new Date(now + (d + 30) * DAY).toISOString() } }] }).availableTimeSlot;
  expect(find(1).length >= 28 && find(70).length === 0, 'до продления: время должно быть только внутри заведённого графика');
  // смена INST-01 через 10 дней снята, у INST-02 отпуск на 100–110 день — уже за концом графика
  const cut = mem.prepare(`SELECT id, start_at FROM wfm_shifts WHERE installer_id = 'INST-01' AND type = 'shift' AND start_at > ? ORDER BY start_at LIMIT 1`).get(new Date(now + 10 * DAY).toISOString()) as { id: number; start_at: string };
  mem.prepare('DELETE FROM wfm_shifts WHERE id = ?').run(cut.id);
  const last = mem.prepare(`SELECT start_at, end_at FROM wfm_shifts WHERE installer_id = 'INST-02' AND type = 'shift' ORDER BY start_at DESC LIMIT 1`).get() as { start_at: string; end_at: string };
  const C = { channel: 'staff' as const, actor: 'проверка' };
  w.crewAct(C, 'INST-02', { action: 'absence', type: 'vacation', from: new Date(now + 100 * DAY).toISOString(), to: new Date(now + 110 * DAY).toISOString() });
  const r = w.extendShifts();
  expect(r.installers.join() === 'INST-01,INST-02,INST-03,INST-05,INST-06' && r.added > 500, `продлено: ${JSON.stringify(r)}`);
  expect(find(1).length >= 28 && find(70).length >= 30 && find(145).length >= 28, `после продления дней со временем: ${find(70).length}, ${find(145).length}`);
  expect(n(`SELECT count(*) n FROM wfm_shifts WHERE installer_id = 'INST-01' AND start_at = ?`, cut.start_at) === 0, 'снятая смена вернулась');
  expect(n(`SELECT count(*) n FROM (SELECT 1 FROM wfm_shifts WHERE type = 'shift' GROUP BY installer_id, start_at HAVING count(*) > 1)`) === 0, 'смены задвоились');
  expect(n(`SELECT count(*) n FROM wfm_shifts WHERE installer_id = 'INST-02' AND type = 'shift' AND start_at > ? AND substr(start_at, 12) <> ?`, last.start_at, last.start_at.slice(11)) === 0, 'часы новых смен другие');
  expect(!w.searchTimeSlot({ spec_id: 'WS-INSTALL-ONT', from: new Date(now + 102 * DAY).toISOString(), days: 5, limit: 400 }).slots.some((s) => s.installer_id === 'INST-02'), 'в отпуске предлагается время');
  expect(n(`SELECT count(*) n FROM wfm_shifts WHERE installer_id = 'INST-04' AND type = 'shift'`) === 0, 'график заведён инсталлятору без смен');
  expect(w.extendShifts().added === 0, 'повтор что-то добавил');
  // через неделю — следующая порция; график, кончившийся год назад, продлевается с сегодняшнего дня, а не с прошлого года
  expect(w.extendShifts(undefined, now + 8 * DAY).added > 0, 'через неделю график не продлён');
  const year = now + 600 * DAY; w.extendShifts(undefined, year);
  expect(n(`SELECT count(*) n FROM wfm_shifts WHERE type = 'shift' AND start_at > ? AND end_at < ?`, new Date(now + 210 * DAY).toISOString(), new Date(year - DAY).toISOString()) === 0
    && n(`SELECT count(*) n FROM wfm_shifts WHERE installer_id = 'INST-01' AND type = 'shift' AND end_at > ?`, new Date(year).toISOString()) >= 180, 'прошедшие дни заведены или график не начат с сегодняшнего');
  mem.close();
  return `добавлено смен ${r.added}, время визита есть на полгода вперёд`;
});

await test('Обследование: «Требуется проверка» → confirm_survey подтверждает шкаф из схемы (новая сеть не создаётся) → ORD-1004 резервирует порт', async () => {
  const before = await okCall('check_address', { address_id: 'ADDR-MNS-001' });
  expect(before.feasibility === 'requires_check', before.feasibility);
  await errCall('confirm_survey', { address_id: 'ADDR-MNS-003', splitter_ratio: '1x8', lit_ports: 9 }, 'VALIDATION_ERROR');   // дом вне зоны шкафа
  const boxesBefore = (await okCall('get_catalog', {})).resource_specifications.reduce((n: number, x: any) => n + (x.instances ?? 0), 0);
  const s = await okCall('confirm_survey', { address_id: 'ADDR-MNS-001', lat: 50.74372, lon: 70.84760, accuracy_m: 6 });
  expect(!s.idempotent && s.from_scheme === true && s.box_id === 'ORKSPN-MNS-1-2' && s.orders_linked.includes('ORD-1004'), JSON.stringify(s));
  const boxesAfter = (await okCall('get_catalog', {})).resource_specifications.reduce((n: number, x: any) => n + (x.instances ?? 0), 0);
  expect(boxesAfter === boxesBefore, `обследование создало оборудование: ${boxesBefore} → ${boxesAfter}`);
  const again = await okCall('confirm_survey', { address_id: 'ADDR-MNS-001' });
  expect(again.idempotent === true && again.box_id === s.box_id, 'повтор не идемпотентен');
  const after = await okCall('check_address', { address_id: 'ADDR-MNS-001' });
  expect(after.feasibility === 'available' && after.available_ports === 8, `${after.feasibility}, портов ${after.available_ports}`);
  const r = await okCall('reserve_port', { order_id: 'ORD-1004', address_id: 'ADDR-MNS-001' });
  expect(r.port_id === 'ORKSPN-MNS-1-2-P01', r.port_id);
  const o = await okCall('get_order_status', { order_id: 'ORD-1004' });
  expect(o.unit?.id === 'LOC-B-MNS-001' && o.work.queue === 'in_progress', JSON.stringify({ unit: o.unit, work: o.work }));
  return `ADDR-MNS-001 → ${s.box_name} (по схеме); ORD-1004 → ${r.port_id}`;
});

/* ── Роли и права: чужую команду MCP-сервер отклоняет ── */
await test('Права ролей: инсталлятор не выдаёт со склада, сеть не создаёт заказ; чтение доступно всем', async () => {
  const [inst, net] = await Promise.all([connectMcp({ dbFile: DB, name: 'role-installer', role: 'installer' }), connectMcp({ dbFile: DB, name: 'role-network', role: 'network' })]);
  try {
    const a = await inst.call('issue_terminal', { ont_serial: 'DAL-ONT-014', order_id: 'ORD-1001', installer_id: 'INST-01' });
    expect(!a.ok && a.data.error?.code === 'FORBIDDEN', `installer → issue_terminal: ожидался FORBIDDEN, получено ${JSON.stringify(a.data.error ?? a.data)}`);
    expect(/Склад УТО/.test(a.data.error.message), `в отказе нет подсказки, кто может: ${a.data.error.message}`);
    const b = await net.call('register_order', { order_id: 'ORD-9999', address_id: 'ADDR-MNS-029', customer: 'x', tariff: 'GPON 300' });
    expect(!b.ok && b.data.error?.code === 'FORBIDDEN', `network → register_order: ожидался FORBIDDEN`);
    const c = await inst.call('check_address', { address_id: 'ADDR-MNS-029' });
    expect(c.ok, 'чтение check_address должно быть доступно инсталлятору');
    const t = await inst.call('get_terminal', { ont_serial: 'DAL-ONT-014' });
    expect(t.ok && t.data.status === 'in_stock', 'отказ не должен был изменить роутер');
  } finally { await Promise.all([inst.close(), net.close()]); }
  return 'FORBIDDEN + подсказка «это делает: Склад УТО»';
});

/* ── TR-069: симулятор ACS — состояние, пинг с роутера, перезагрузка, права ── */
await test('TR-069: «пропал 5 дней назад» ≠ «ни разу не выходил»; пинг до офлайн-роутера не доставлен; Inform → пинг 4/4 → перезагрузка; авария гасит роутеры ветки', async () => {
  const off = await okCall('get_device_status', { ont_serial: 'DLCM0210' });
  expect(off.state === 'offline' && off.last_inform_ago_min >= 5 * 1440, `DLCM0210: ${off.state}, ${off.last_inform_ago_min} мин`);
  const never = await okCall('get_device_status', { ont_serial: 'DAL-ONT-007' });
  expect(never.state === 'never' && never.last_inform_at === null, `007: ${never.state}`);
  const weak = await okCall('get_device_status', { ont_serial: 'DAL-ONT-013' });
  expect(weak.state === 'weak_signal' && weak.optics.rx_dbm <= -27, `013: ${weak.state} ${weak.optics?.rx_dbm}`);
  const stock = await okCall('get_device_status', { ont_serial: 'DAL-ONT-014' });
  expect(stock.state === 'not_managed', `014 на складе: ${stock.state}`);
  await errCall('run_ping', { ont_serial: 'DAL-ONT-014' }, 'DEVICE_NOT_MANAGED');
  await errCall('run_ping', { ont_serial: 'DLCM0201', host: 'rm -rf /' }, 'VALIDATION_ERROR');
  // Пинг до офлайн-роутера: команда выполнена, но до роутера не дошла
  const p1 = await okCall('run_ping', { ont_serial: 'DLCM0210' });
  expect(p1.delivered === false && p1.passed === false && p1.received === 0, `пинг офлайн: ${JSON.stringify(p1)}`);
  await errCall('reboot_device', { ont_serial: 'DLCM0210' }, 'DEVICE_OFFLINE');
  // Права: инсталлятор не пингует и не перезагружает чужой роутер; сеть — может
  const [inst, net] = await Promise.all([connectMcp({ dbFile: DB, name: 'tr-installer', role: 'installer' }), connectMcp({ dbFile: DB, name: 'tr-network', role: 'network' })]);
  try {
    const f = await inst.call('reboot_device', { ont_serial: 'DLCM0201' });
    expect(!f.ok && f.data.error?.code === 'FORBIDDEN', 'инсталлятор смог перезагрузить роутер');
    const st = await inst.call('get_device_status', { ont_serial: 'DLCM0201' });
    expect(st.ok, 'смотреть состояние должен любой');
    // Жилец включил питание → Inform «1 BOOT» (симулятор сети)
    const inf = await net.call('simulate_device_inform', { ont_serial: 'DLCM0210', note: 'жилец включил питание' });
    expect(inf.ok && inf.data.online === true, `inform: ${JSON.stringify(inf.data)}`);
    const p2 = await net.call('run_ping', { ont_serial: 'DLCM0210', host: '1.1.1.1' });
    expect(p2.ok && p2.data.passed === true && p2.data.received === 4, `пинг после Inform: ${JSON.stringify(p2.data)}`);
    const rb = await net.call('reboot_device', { ont_serial: 'DLCM0210' });
    expect(rb.ok && rb.data.rebooted, 'перезагрузка не прошла');
  } finally { await Promise.all([inst.close(), net.close()]); }
  const on = await okCall('get_device_status', { ont_serial: 'DLCM0210' });
  expect(on.state === 'online' && on.uptime_s < 120 && on.diagnostics.length >= 4, `после перезагрузки: ${on.state}, uptime ${on.uptime_s}, диагностик ${on.diagnostics.length}`);
  expect(on.diagnostics[0].kind === 'reboot' && /Tech|Сетевой блок/.test(String(on.diagnostics[0].actor)), `кто перезагрузил: ${on.diagnostics[0].actor}`);
  // Слабый сигнал: пинг с потерями
  const p3 = await okCall('run_ping', { ont_serial: 'DAL-ONT-013' });
  expect(p3.delivered && p3.received < p3.sent, `слабый сигнал без потерь: ${p3.result}`);
  // Авария на PON-01: роутеры ветки не на связи с ACS, после устранения — снова на связи
  const sn = (await okCall('get_order_status', { order_id: 'ORD-0901' })).terminal.serial;
  await okCall('simulate_network_incident', { element_id: 'OLT-MNS/PON-1', action: 'start', note: 'проверка TR-069' });
  const dIn = await okCall('get_device_status', { ont_serial: sn });
  expect(dIn.state === 'offline' && /Авария/.test(dIn.explain), `при аварии ${sn}: ${dIn.state}`);
  await errCall('simulate_device_inform', { ont_serial: sn }, 'DEVICE_OFFLINE');
  await okCall('simulate_network_incident', { element_id: 'OLT-MNS/PON-1', action: 'clear' });
  expect((await okCall('get_device_status', { ont_serial: sn })).online === true, 'после устранения аварии роутер не вернулся');
  const ev = events().filter((e) => ['device_ping', 'device_inform', 'device_rebooted'].includes(e.action));
  expect(ev.length >= 5, `событий TR-069 в журнале: ${ev.length}`);
  return `DLCM0210: пропал ${Math.round(off.last_inform_ago_min / 1440)} дн → не доставлено → Inform → 4/4 → перезагрузка; 007 «ни разу»; 013 ${weak.optics.rx_dbm} дБм; авария гасит ${sn}`;
});

await test('Обзор сети: свободные порты по фактическому состоянию (бронь, неисправен, не введён, ONT без брони — не свободны), без двойного подсчёта; подключение и отключение меняют показатели, порт не освобождается без демонтажа; территория фильтрует', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const N = { compute: (t: string) => s.netOverview.fresh(t) };   // правки базы в обход журнала — без кэша
  const C = { channel: 'integration' as const, actor: 'integration:orders' };
  const sum = (p: any) => p.available + p.occupied + p.reserved + p.faulty + p.blocked + p.not_commissioned + p.not_wired + p.physically_busy + p.unconfirmed;
  const b0 = N.compute('KZ').ports;
  expect(sum(b0) === b0.physical, `состояния не делят ёмкость: ${sum(b0)} ≠ ${b0.physical}`);
  const free = () => mem.prepare(`SELECT bp.id, bp.box_id FROM box_ports bp WHERE bp.state = 'free' AND bp.condition = 'ok' AND bp.splitter_output IS NOT NULL AND bp.ont_serial IS NULL ORDER BY bp.id`).all() as Array<{ id: string; box_id: string }>;
  const now = new Date().toISOString(), later = new Date(Date.now() + 864e5).toISOString(), past = new Date(Date.now() - 6e4).toISOString();
  const [f1, f2, f3, f4] = free();
  mem.prepare(`UPDATE box_ports SET state = 'reserved', reserved_until = ?, updated_at = ? WHERE id = ?`).run(later, now, f1.id);
  mem.prepare(`UPDATE box_ports SET condition = 'faulty', updated_at = ? WHERE id = ?`).run(now, f2.id);
  const stockOnt = (mem.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' ORDER BY serial LIMIT 1`).get() as { serial: string }).serial;
  mem.prepare(`UPDATE box_ports SET ont_serial = ?, updated_at = ? WHERE id = ?`).run(stockOnt, now, f3.id);
  mem.prepare(`UPDATE box_ports SET state = 'reserved', reserved_until = ?, updated_at = ? WHERE id = ?`).run(past, now, f4.id);   // истёкшая бронь — освобождается той же логикой TTL
  const b1 = N.compute('KZ');
  expect(b1.ports.available === b0.available - 3 && b1.ports.reserved === b0.reserved + 1 && b1.ports.faulty === b0.faulty + 1 && b1.ports.physically_busy === b0.physically_busy + 1 && sum(b1.ports) === b1.ports.physical,
    `бронь/неисправен/ONT без брони: свободно ${b0.available}→${b1.ports.available}, резерв ${b1.ports.reserved}, неиспр. ${b1.ports.faulty}, физ. занят ${b1.ports.physically_busy}`);
  expect(b1.checks.some((c: any) => /фактически занят/.test(c.type)), 'порт с ONT без брони не попал в «Требует проверки»');
  // ОРК принята, но не введена (TMF639 locked + standby) — её свободные порты не свободны
  const empty = mem.prepare(`SELECT b.id FROM boxes b WHERE NOT EXISTS (SELECT 1 FROM box_ports p WHERE p.box_id = b.id AND p.state <> 'free') AND EXISTS (SELECT 1 FROM box_ports p WHERE p.box_id = b.id AND p.splitter_output IS NOT NULL) ORDER BY b.id LIMIT 1`).get() as { id: string } | undefined;
  if (empty) {
    const lit = (mem.prepare(`SELECT count(*) n FROM box_ports WHERE box_id = ? AND splitter_output IS NOT NULL AND condition = 'ok' AND ont_serial IS NULL`).get(empty.id) as { n: number }).n;
    mem.prepare(`INSERT INTO ops_resources(id, name, legacy, lifecycle, administrative_state, resource_status, updated_at) VALUES(?, ?, 1, 'built', 'locked', 'standby', ?)`).run(empty.id, empty.id, now);
    const b2 = N.compute('KZ');
    const row = b2.boxes.find((x: any) => x.id === empty.id)!;
    expect(b2.ports.not_commissioned >= lit && b2.ports.available === b1.ports.available - lit && row.state === 'not_commissioned', `не введена ${empty.id}: не введено ${b2.ports.not_commissioned}, свободно ${b2.ports.available}, ${row.state}`);
    mem.prepare(`DELETE FROM ops_resources WHERE id = ?`).run(empty.id);
  }
  // подключение абонента: бронь → монтаж → активация
  const a = mem.prepare(`SELECT ad.id FROM addresses ad JOIN box_ports bp ON bp.box_id = ad.serving_box_id AND bp.state = 'free' AND bp.splitter_output IS NOT NULL AND bp.condition = 'ok' AND bp.ont_serial IS NULL
    WHERE ad.feasibility = 'confirmed' AND ad.id NOT IN (SELECT address_id FROM orders) ORDER BY ad.id LIMIT 1`).get() as { id: string };
  const before = N.compute('KZ');
  s.registerOrder(C, { order_id: 'ORD-NET-1', address_id: a.id, customer: 'Обзор сети (проверка)' } as any);
  const port = (s.reservePort(C, 'ORD-NET-1', a.id) as any).port_id as string;
  const afterRes = N.compute('KZ');
  expect(afterRes.ports.available === before.ports.available - 1 && afterRes.ports.reserved === before.ports.reserved + 1, `бронь: свободно ${before.ports.available}→${afterRes.ports.available}`);
  const ont = (mem.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' AND serial <> ? ORDER BY serial LIMIT 1`).get(stockOnt) as { serial: string }).serial;
  s.issueTerminal(C, ont, 'ORD-NET-1', 'INST-01');
  s.confirmInstallation(C, 'ORD-NET-1', port, ont, undefined, { installer_id: 'INST-01' });
  s.simulateActivation(C, { order_id: 'ORD-NET-1' }, 'success');
  const conn = N.compute('KZ');
  expect(conn.ports.occupied === before.ports.occupied + 1 && conn.ports.available === before.ports.available - 1 && conn.ont.total === before.ont.total + 1 && conn.ont.with_service === before.ont.with_service + 1,
    `подключение: занято ${before.ports.occupied}→${conn.ports.occupied}, ONT ${before.ont.total}→${conn.ont.total}, с услугой ${before.ont.with_service}→${conn.ont.with_service}`);
  // отключение: ONT DALACOM ждёт демонтажа, порт НЕ освобождается (только фактический демонтаж)
  s.submitServiceEvent(C, { event_id: 'BILL-NET-TERM-1', order_id: 'ORD-NET-1', type: 'service_terminate' } as any);
  const term = N.compute('KZ');
  expect(term.ports.available === conn.ports.available && term.ont.with_service === conn.ont.with_service - 1 && term.ont.awaiting_dismantle === conn.ont.awaiting_dismantle + 1,
    `отключение: свободно ${conn.ports.available}→${term.ports.available}, с услугой ${conn.ont.with_service}→${term.ont.with_service}, ждут демонтажа ${term.ont.awaiting_dismantle}`);
  // территория: Маншук = вся сеть демо; несуществующая — пусто, без падения
  const t = N.compute('LOC-L-MANSHUK'), none = N.compute('LOC-NOPE');
  expect(t.ports.physical === term.ports.physical && t.coverage.addresses > 0, `Маншук: портов ${t.ports.physical} из ${term.ports.physical}`);
  expect(none.territory.id === 'KZ', 'неизвестная территория должна вернуть всю сеть');
  // ONT «готов к самостоятельному подключению» — не каждый ONT без услуги
  expect(term.ont.ready_self < term.ont.without_service, `готовых ${term.ont.ready_self} из ${term.ont.without_service} без услуги`);
  // заказы: только подключение
  expect(['in_progress', 'failed_held', 'jeopardy'].every((k) => typeof (term.orders as any)[k] === 'number'), 'строка заказов');
  // кэш: без новых событий — тот же расчёт; событие журнала — пересчёт
  const c1 = s.netOverview.compute('KZ'); expect(s.netOverview.compute('KZ') === c1, 'кэш не сработал');
  s.registerOrder(C, { order_id: 'ORD-NET-2', address_id: a.id === 'x' ? a.id : (mem.prepare(`SELECT id FROM addresses WHERE id NOT IN (SELECT address_id FROM orders) ORDER BY id LIMIT 1`).get() as { id: string }).id, customer: 'Обзор сети 2 (проверка)' } as any);
  expect(s.netOverview.compute('KZ') !== c1, 'после события обзор не пересчитан');
  return `свободно ${b0.available} из ${b0.commissioned} (физически ${b0.physical}); бронь/неисправен/ONT без брони/истёкшая бронь → ${b1.ports.available}; подключение ${port} → занято ${conn.ports.occupied}; отключение — порт не освобождён; готовы к самоподключению ${term.ont.ready_self} из ${term.ont.without_service}`;
});

await test('Атлас сети: те же ОРК и свободные порты, что в обзоре; сетка портов по фактической ёмкости; трасса до OLT только по участкам кабеля учёта, разрывы показаны; обратная трасса; поиск квартиры, опоры и ONT; ФИО абонента по роли; бронь меняет порт на карте', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const A = s.atlas;
  const v = A.view('KZ') as any; const nv = s.netOverview.compute('KZ') as any;
  expect(v.boxes.length === nv.infra.boxes && v.stats.ports_free === nv.ports.available && v.boxes.reduce((a: number, b: any) => a + b.free, 0) === nv.ports.available,
    `атлас и обзор расходятся: ОРК ${v.boxes.length}/${nv.infra.boxes}, свободно ${v.stats.ports_free}/${nv.ports.available}`);
  expect(v.nodes.reduce((a: number, n: any) => a + n.boxes.length, 0) === v.boxes.length, 'ОРК потерялись при группировке по узлам');
  for (const b of v.boxes.slice(0, 6)) { const o = A.object('box', b.id, 'admin') as any; const cap = (mem.prepare('SELECT count(*) n FROM box_ports WHERE box_id = ?').get(b.id) as { n: number }).n;
    expect(o.ports.length === cap, `${b.id}: портов в сетке ${o.ports.length}, в учёте ${cap}`); }
  const segIds = new Set((mem.prepare('SELECT id FROM cable_segments').all() as Array<{ id: string }>).map((r) => r.id));
  const pole = v.boxes.find((b: any) => /^ORKSPN-MNS-1-/.test(b.id));
  const tr = A.trace(pole.id) as any;
  expect(tr.ok && tr.items[0].kind === 'olt' && tr.items.at(-1).id === pole.id && tr.segments.length > 0 && tr.segments.every((x: string) => segIds.has(x)), `трасса ${pole.id}: ${JSON.stringify(tr).slice(0, 200)}`);
  expect(tr.gaps.every((g: any) => typeof g.text === 'string' && g.text.length > 0), 'разрыв без пояснения');
  const pon = tr.items.find((x: any) => x.kind === 'olt_port');
  const dep = A.dependents(pon.id) as any;
  expect(dep.boxes.includes(pole.id) && dep.segments.every((x: string) => segIds.has(x)), `обратная трасса ${pon.id}: ОРК ${dep.boxes.length}`);
  const unitHits = A.search('Целинная 2 кв 5', 'KZ', 'admin') as any[];
  expect(unitHits[0]?.kind === 'unit', `поиск квартиры: ${JSON.stringify(unitHits.slice(0, 2))}`);
  expect((A.search('50/004', 'KZ') as any[]).some((r) => r.kind === 'pole'), 'поиск опоры');
  const ont = (mem.prepare(`SELECT serial FROM terminals WHERE status = 'installed' AND port_id IS NOT NULL ORDER BY serial LIMIT 1`).get() as { serial: string }).serial;
  expect((A.search(ont.slice(0, 7), 'KZ') as any[]).some((r) => r.kind === 'ont'), `поиск ONT ${ont}`);
  const withOrder = mem.prepare(`SELECT id FROM box_ports WHERE order_id IS NOT NULL ORDER BY id LIMIT 1`).get() as { id: string };
  const pa = A.object('port', withOrder.id, 'admin') as any, pe = A.object('port', withOrder.id, 'engineer') as any;
  expect(pe.customer == null && pa.order_id, `ФИО абонента инженеру: ${pe.customer}`);
  const mdu = v.buildings.find((b: any) => b.mdu); const bo = A.object('building', mdu.id, 'admin') as any;
  expect(bo.mdu && bo.entrances.length >= 1 && bo.entrances[0].floors.length >= 1 && bo.counts.units === mdu.units, `МКД ${mdu.id}: ${JSON.stringify(bo.counts)}`);
  const u = bo.entrances[0].floors[0].units[0]; const uo = A.object('unit', u.id, 'admin') as any;
  expect(uo.port && uo.port.box_id, `квартира → порт ОРК: ${JSON.stringify(uo).slice(0, 160)}`);
  // бронь порта видна на карте как «зарезервирован»
  const C = { channel: 'integration' as const, actor: 'integration:orders' };
  const a = mem.prepare(`SELECT ad.id, ad.serving_box_id box FROM addresses ad JOIN box_ports bp ON bp.box_id = ad.serving_box_id AND bp.state = 'free' AND bp.splitter_output IS NOT NULL AND bp.condition = 'ok' AND bp.ont_serial IS NULL
    WHERE ad.feasibility = 'confirmed' AND ad.id NOT IN (SELECT address_id FROM orders) ORDER BY ad.id LIMIT 1`).get() as { id: string; box: string };
  s.registerOrder(C, { order_id: 'ORD-ATL-1', address_id: a.id, customer: 'Атлас (проверка)' } as any);
  const port = (s.reservePort(C, 'ORD-ATL-1', a.id) as any).port_id as string;
  const after = A.object('box', a.box, 'admin') as any;
  expect(after.ports.find((p: any) => p.id === port)?.sub === 'reserved' && (A.view('KZ') as any).stats.ports_free === v.stats.ports_free - 1, `бронь ${port}: ${after.ports.find((p: any) => p.id === port)?.sub}`);
  return `ОРК ${v.boxes.length}, свободно ${v.stats.ports_free} — как в обзоре; узлов ${v.nodes.length}; трасса ${pole.id}: ${tr.items.length} звена, ${tr.segments.length} участков, разрывов ${tr.gaps.length}; ${pon.id} → ОРК ${dep.boxes.length}; бронь ${port} видна`;
});

await test('Конструктор сети: новый населённый пункт с нуля (адреса, OLT с моделью, PON, муфта, каскад сплиттеров, ОРК, кабели) — трасса дом → OLT замкнута; линия ОРК → дом по монтажу, длина из наряда; волокна; симуляция демо-стенда замыкает трассы Маншука (SIMULATED), исполнительная схема не меняется', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const N = s.netEdit, A = s.atlas;
  const C = { channel: 'staff' as const, actor: 'Инженер сети (проверка)' };
  const code = (f: () => unknown) => { try { f(); return 'OK'; } catch (e: any) { return e.code as string; } };
  const snap = () => JSON.stringify(mem.prepare(`SELECT * FROM cable_segments WHERE id LIKE 'MNS-%' ORDER BY id`).all());
  const asBuilt = snap();
  const L = N.createLocality(C, { region_name: 'Акмолинская обл.', name: 'Жаңажол', kind: 'село', lat: 50.80, lon: 70.90 });
  expect(code(() => N.createLocality(C, { region_name: 'Акмолинская обл.', name: 'Жаңажол' })) === 'VALIDATION_ERROR', 'дубль населённого пункта принят');
  const st = N.createStreet(C, { locality_id: L.id, name: 'Бейбітшілік' });
  const h = N.createBuilding(C, { street_id: st.id, number: '1', lat: 50.8012, lon: 70.9012 });
  const mdu = N.createBuilding(C, { street_id: st.id, number: '3', lat: 50.8013, lon: 70.9016, entrances: 2, floors: 3, per_floor: 2 });
  expect(mdu.units === 12 && mdu.addresses.length === 2, `МКД: ${mdu.units} кв., ${mdu.addresses.length} точек обслуживания`);
  const olt = N.saveOlt(C, { name: 'OLT Жаңажол', vendor: 'Huawei', model: 'MA5800-X2', pon_capacity: 16, pon_ports: 2, site: 'АТС Жаңажол', lat: 50.8001, lon: 70.9001 });
  const pon = (mem.prepare('SELECT id FROM olt_ports WHERE olt_id = ? ORDER BY number LIMIT 1').get(olt.id) as { id: string }).id;
  const site = N.saveStructure(C, { kind: 'site', name: 'АТС Жаңажол', lat: 50.8001, lon: 70.9001, locality_id: L.id });
  const mh = N.saveStructure(C, { kind: 'manhole', name: 'Колодец 1', lat: 50.8005, lon: 70.9005, locality_id: L.id });
  const cl = N.saveStructure(C, { kind: 'closure', name: 'ОМСп Ж1', lat: 50.8005, lon: 70.9005, locality_id: L.id, parent_id: mh.id, spec_id: 'OMSP' });
  const pole = N.saveStructure(C, { kind: 'pole', name: 'Опора 1/001', lat: 50.8010, lon: 70.9010, locality_id: L.id });
  const s1 = N.saveSplitter(C, { name: 'Сплиттер 1-го каскада Ж1', ratio: '1x4', olt_port_id: pon, closure_id: cl.id });
  const s2 = N.saveSplitter(C, { name: 'Сплиттер ОРК Ж-1', ratio: '1x8', olt_port_id: pon, parent_splitter_id: s1.id, parent_output: 1 });
  const box = N.saveBox(C, { name: 'ОРК Ж-1', capacity: 8, splitter_id: s2.id, location: 'опора 1/001', lat: 50.8010, lon: 70.9010 });
  N.saveCable(C, { cable_name: 'ОК8 АТС → К1', fibers: 8, from_id: site.id, to_id: mh.id, length_m: 60 });
  N.saveCable(C, { cable_name: 'ОК4 К1 → оп. 1/001', fibers: 4, from_id: mh.id, to_id: pole.id, path: [[50.8007, 70.9008]] });
  N.setServingBox(C, { address_id: h.addresses[0], box_id: box.id });
  expect((s.checkAddress(h.addresses[0]) as any).feasibility === 'available', 'техвозможность нового дома не подтверждена');
  const v = A.view(L.id) as any;
  expect(v.stats.olt === 1 && v.boxes.length === 1 && v.stats.ports_free === 8 && v.buildings.length === 2, `атлас пункта: ${JSON.stringify(v.stats)}`);
  const tr = A.trace(box.id) as any;
  expect(tr.complete && tr.segments.length === 2 && tr.gaps.length === 0 && tr.items[0].id === olt.id, `трасса ОРК → OLT: ${JSON.stringify({ c: tr.complete, s: tr.segments, g: tr.gaps.map((g: any) => g.text) })}`);
  const fb = N.setFibers(C, { cable: 'ОК8 АТС → К1', items: [{ fiber: 1, state: 'used', purpose: 'PON 1' }, { fiber: 2, state: 'reserved' }] });
  expect(fb.used === 1 && fb.reserved === 1 && fb.fibers === 8 && (A.object('cable', (mem.prepare(`SELECT id FROM cable_segments WHERE cable_name = 'ОК8 АТС → К1'`).get() as { id: string }).id) as any).fibers_info.used === 1, 'волокна не учтены');
  expect(code(() => N.setFibers(C, { cable: 'ОК8 АТС → К1', items: [{ fiber: 9, state: 'used' }] })) === 'VALIDATION_ERROR', 'волокно 9 в 8-волоконном кабеле принято');
  N.saveZone(C, { locality_id: L.id, name: 'Центр', polygon: [[50.800, 70.900], [50.802, 70.900], [50.802, 70.903]] });
  expect((A.view(L.id) as any).zones.length === 1, 'зона покрытия не видна в атласе');
  // монтаж → абонентская линия (логическая), наряд с расходом дропа → длина
  const I = { channel: 'integration' as const, actor: 'integration:orders' };
  s.registerOrder(I, { order_id: 'ORD-JZ-1', address_id: h.addresses[0], customer: 'Конструктор (проверка)' } as any);
  const port = (s.reservePort(I, 'ORD-JZ-1', h.addresses[0]) as any).port_id as string;
  // наряд монтажа (создан WFM по брони): инсталлятор записал расход дроп-кабеля 37 м
  const wo = mem.prepare(`SELECT id FROM wfm_work_orders WHERE order_id = 'ORD-JZ-1' ORDER BY rowid DESC LIMIT 1`).get() as { id: string } | undefined;
  expect(!!wo, 'по брони не создан наряд монтажа');
  mem.prepare(`UPDATE wfm_works SET characteristic = json_set(characteristic, '$.materials', json('{"items":{"MAT-DROP":37}}')) WHERE work_order_id = ?`).run(wo!.id);
  const ont = (mem.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' ORDER BY serial LIMIT 1`).get() as { serial: string }).serial;
  s.issueTerminal(I, ont, 'ORD-JZ-1', 'INST-01');
  s.confirmInstallation(I, 'ORD-JZ-1', port, ont, undefined, { installer_id: 'INST-01' });
  const line = N.lineOf(port);
  expect(line && line.source === 'install' && line.geometry == null && line.length_m === 37 && line.work_order_id === wo!.id, `линия по монтажу (длина из наряда): ${JSON.stringify(line)}`);
  const th = A.trace(h.id) as any;
  expect(th.complete && th.gaps.some((g: any) => g.kind === 'drop' && g.logical), 'дом → OLT: логическая связь линии не показана');
  N.recordLine(C, { port_id: port, length_m: 42, path: [[50.8010, 70.9010], [50.8011, 70.9011], [50.8012, 70.9012]], source: 'manual' });
  const th2 = A.trace(h.id) as any;
  expect(N.lineOf(port).length_m === 42 && th2.segments.some((x: string) => x.startsWith('LINE:')) && !th2.gaps.some((g: any) => g.kind === 'drop'), 'маршрут линии не попал в трассу');
  // демо-стенд: симуляция недостающих участков
  const before = A.trace('ORKSPN-MNS-1-3') as any;
  const sim = A.simulate(C) as any;
  const after = A.trace('ORKSPN-MNS-1-3', true) as any, real = A.trace('ORKSPN-MNS-1-3') as any;
  const asBuilt2 = snap();
  expect(sim.links > 0 && sim.drops > 0 && before.gaps.length > 0 && after.gaps.length === 0 && after.simulated > 0 && real.gaps.length === before.gaps.length, `симуляция: ${JSON.stringify(sim)}, разрывов было ${before.gaps.length}, в симуляции ${after.gaps.length}`);
  expect(asBuilt2 === asBuilt && asBuilt.length > 1000, 'исполнительная схема Маншука изменилась при симуляции');
  for (const id of ['ORK-MNS-0-01', 'ORKSPN-MNS-ZHK2-2', 'DAL-ONT-013']) expect((A.trace(id, true) as any).gaps.length === 0, `${id}: в симуляции остался разрыв`);
  A.clearSim(C);
  expect((A.trace('ORKSPN-MNS-1-3', true) as any).gaps.length === before.gaps.length, 'после очистки симуляции разрывы не вернулись');
  return `${L.id}: адреса, OLT ${olt.id}, PON, ОМСп, 2 сплиттера, ОРК, 2 участка — трасса замкнута; линия ${line.id} 42 м с маршрутом; симуляция: участков ${sim.links}, линий ${sim.drops}, схема не тронута`;
});

/* ── 23.12: репетиция подключения — ONT из личного запаса (выдан складом без заказа): скан бронирует порт ОРК дома, проверка услуги запускается ── */
await test('ONT из личного запаса: скан в наряде бронирует порт дома; без брони монтаж не застревает', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'check' }, CI = { ...C, channel: 'integration' } as any;
  const house = (mem.prepare(`SELECT a.id FROM addresses a WHERE a.id LIKE 'ADDR-MNS-%' AND a.id NOT LIKE '%-%-%-%'
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.address_id = a.id AND o.status NOT IN ('cancelled','terminated')) ORDER BY a.id`).all() as Array<{ id: string }>)
    .map((x) => x.id).find((id) => { try { return (s.checkAddress(id) as any).feasibility === 'available'; } catch { return false; } })!;
  s.registerOrder(C, { order_id: 'ORD-STOCK-1', address_id: house, customer: 'Абонент (проверка)' } as any);
  s.reservePort(C, 'ORD-STOCK-1', house);   // бронь создаёт наряд с автоназначением; затем убираем её — как заказ, пришедший из биллинга сразу с нарядом
  const wo = w.listWorkOrders().find((v) => v.order_id === 'ORD-STOCK-1')!, inst = wo.assignment!.installer_id;
  mem.prepare(`UPDATE box_ports SET state = 'free', order_id = NULL, reserved_until = NULL WHERE order_id = 'ORD-STOCK-1'`).run();
  mem.prepare(`UPDATE orders SET status = 'new' WHERE id = 'ORD-STOCK-1'`).run();
  expect(!w.view(wo.id).port, 'бронь не снята');
  const sn = mem.prepare(`SELECT serial, warehouse_id FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' AND warehouse_id IS NOT NULL ORDER BY serial LIMIT 1`).get() as { serial: string; warehouse_id: string };
  const doc = s.issueBulk(C, { installer_id: inst, warehouse_id: sn.warehouse_id, serials: [sn.serial] }) as any;
  s.acceptMove(C, { document: doc.document, accept: true, by_installer: inst } as any);
  const a = mem.prepare('SELECT lat, lon FROM addresses WHERE id = ?').get(house) as { lat: number; lon: number };
  for (const x of [{ action: 'enroute' }, { action: 'start', lat: a.lat, lon: a.lon }]) w.act(C, wo.id, inst, x as any);
  const r = w.act(C, wo.id, inst, { action: 'scan_ont', value: sn.serial }) as any;
  const port = w.view(wo.id).port;
  expect(r.ok && /забронирован/.test(r.message) && port?.state === 'reserved', `порт после скана: ${JSON.stringify(port)} · ${r.message}`);
  expect((mem.prepare('SELECT reserved_until u FROM box_ports WHERE id = ?').get(port!.id) as { u: string | null }).u === null, 'бронь у инсталлятора на месте не должна истекать');
  for (const x of [{ action: 'photo_before', url: 'x' }, { action: 'photo_after', url: 'y' }, { action: 'materials', items: { 'MAT-DROP': 30 } }]) w.act(C, wo.id, inst, x as any);
  w.act(CI, wo.id, inst, { action: 'customer_confirmed', value: 'IC-CHK' });
  w.installReady(C, wo.id, inst);
  expect(s.getTerminal(sn.serial).status === 'installed' && !!w.view(wo.id).characteristic.service_check?.state && w.view(wo.id).characteristic.service_check!.attempt !== 0, 'проверка услуги не запустилась');
  expect(!w.view(wo.id).pickup, 'ONT уже установлен, а наряд снова просит забрать роутер на складе');
  return `${sn.serial} из запаса ${inst} → порт ${port!.box} · ${port!.number}`;
});

/* ── 25.12: «Проверка интернета не запустилась: адрес ещё не обследован» на рабочем сайте — роутер уже отсканирован, а брони порта нет ── */
await test('Роутер отсканирован, а брони порта нет: «Повторить проверку» сама подтверждает дом и бронирует порт; нет места в шкафу — названа настоящая причина', async () => {
  const mem = openDb(':memory:'); resetDemo(mem);
  const s = createService(mem); const w = s.wfm;
  const C = { channel: 'staff' as const, actor: 'check' }, CI = { ...C, channel: 'integration' } as any;
  const house = (mem.prepare(`SELECT a.id FROM addresses a WHERE a.id LIKE 'ADDR-MNS-%' AND a.id NOT LIKE '%-%-%-%'
    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.address_id = a.id) ORDER BY a.id`).all() as Array<{ id: string }>)
    .map((x) => x.id).find((id) => { try { return (s.checkAddress(id) as any).feasibility === 'available'; } catch { return false; } })!;
  s.registerOrder(C, { order_id: 'ORD-NOPORT', address_id: house, customer: 'Абонент (проверка)' } as any);
  s.reservePort(C, 'ORD-NOPORT', house);
  const wo = w.listWorkOrders().find((v) => v.order_id === 'ORD-NOPORT')!, inst = wo.assignment!.installer_id;
  const sn = mem.prepare(`SELECT serial, warehouse_id FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' AND warehouse_id IS NOT NULL ORDER BY serial LIMIT 1`).get() as { serial: string; warehouse_id: string };
  const doc = s.issueBulk(C, { installer_id: inst, warehouse_id: sn.warehouse_id, serials: [sn.serial] }) as any;
  s.acceptMove(C, { document: doc.document, accept: true, by_installer: inst } as any);
  const a = mem.prepare('SELECT lat, lon, serving_box_id box FROM addresses WHERE id = ?').get(house) as { lat: number; lon: number; box: string };
  for (const x of [{ action: 'enroute' }, { action: 'start', lat: a.lat, lon: a.lon }, { action: 'scan_ont', value: sn.serial }, { action: 'photo_before', url: 'x' }, { action: 'photo_after', url: 'y' },
    { action: 'materials', items: { 'MAT-DROP': 30 } }]) w.act(C, wo.id, inst, x as any);
  w.act(CI, wo.id, inst, { action: 'customer_confirmed', value: 'IC-CHK' });
  // как на рабочем сайте: брони нет, дом не подтверждён, а в шкафу занято всё
  mem.prepare(`UPDATE box_ports SET state = 'free', order_id = NULL, reserved_until = NULL WHERE order_id = 'ORD-NOPORT'`).run();
  mem.prepare(`UPDATE orders SET status = 'new' WHERE id = 'ORD-NOPORT'`).run();
  mem.prepare(`UPDATE addresses SET feasibility = 'unverified' WHERE id = ?`).run(house);
  const free = (mem.prepare(`SELECT id FROM box_ports WHERE box_id = ? AND state = 'free' AND condition = 'ok'`).all(a.box) as Array<{ id: string }>).map((x) => x.id);
  for (const id of free) mem.prepare(`UPDATE box_ports SET condition = 'faulty' WHERE id = ?`).run(id);
  let why = ''; try { w.installReady(C, wo.id, inst); } catch (e: any) { why = e.message; }
  expect(/нет свободных портов/.test(why) && !/обследован/.test(why), `причина: ${why}`);
  expect(/нет свободных портов/.test(w.view(wo.id).characteristic.service_check!.diagnosis!.cause), 'в наряде не та причина');
  for (const id of free) mem.prepare(`UPDATE box_ports SET condition = 'ok' WHERE id = ?`).run(id);
  w.installReady(C, wo.id, inst, true);
  const port = w.view(wo.id).port;
  expect(port?.state === 'occupied' && s.getTerminal(sn.serial).status === 'installed' && w.view(wo.id).characteristic.service_check!.attempt !== 0, `проверка не запустилась: ${JSON.stringify(port)}`);
  return `${house}: ${why} → порт ${port!.number}, проверка идёт`;
});

await A.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? '\x1b[31m' : '\x1b[32m'}Итого: ${results.length - failed.length} из ${results.length} проверок пройдено\x1b[0m\n`);
process.exit(failed.length ? 1 : 0);
