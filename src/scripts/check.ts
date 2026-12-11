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
    db.prepare('INSERT INTO device_mgmt VALUES(?,0,?,?,?,?)').run(free.ont_serial, later, later, 'Жилец выключил питание (проверка)', later); db.close(); }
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
let sseNote = '', httpNote = '', tmfNote = '', billNote = '', accNote = '', utoNote = '';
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
    const post = (path: string, body: object, token?: string) => fetch(`${base}${path}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const forged = { event_id: 'FORGED-1', order_id: 'ORD-1001', ont_serial: 'DAL-ONT-003', status: 'failed', source: 'stand', occurred_at: new Date().toISOString(), reason: 'подделка' };
    const r401 = await post('/api/integration/activation-events', forged);
    const r403 = await post('/api/integration/activation-events', forged, 'demo-billing-token');
    const r200 = await post('/api/integration/activation-events', { ...forged, event_id: 'NET-OK-1', status: 'active', source: 'simulator', reason: null }, 'demo-network-token');
    const body200 = await r200.json();
    httpNote = `без токена ${r401.status}, токен биллинга ${r403.status}, токен сети ${r200.status} → источник «${body200.source_label}»`;
    if (r401.status !== 401 || r403.status !== 403 || r200.status !== 200 || body200.source !== 'stand') throw new Error(httpNote);

    const ga = await (await fetch(`${base}/tmf-api/geographicAddressManagement/v4/geographicAddress?q=${encodeURIComponent('Целинная 2 кв 7')}`)).json();
    const rsc = await (await fetch(`${base}/tmf-api/resourceInventoryManagement/v5/resource/ORKSPN-MNS-1-3-P03`)).json();
    const sqBody = { '@type': 'CheckServiceQualification', serviceQualificationItem: [{ '@type': 'CheckServiceQualificationItem', id: '1',
      service: { '@type': 'Service', place: [{ '@type': 'RelatedPlaceRefOrValue', role: 'installationAddress', place: { '@type': 'PlaceRef', id: 'ADDR-MNS-001', '@referredType': 'GeographicAddress' } }] } }] };
    const sqPost = await fetch(`${base}/tmf-api/serviceQualificationManagement/v5/checkServiceQualification`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sqBody) });
    const sq = await sqPost.json();
    const sqGet = await (await fetch(`${base}${sq.href}`)).json();
    const spec = await (await fetch(`${base}/tmf-api/resourceCatalog/v5/resourceSpecification/ORK-FTTH-18`)).json();
    if (sqPost.status !== 201 || sq.state !== 'done' || sqGet.id !== sq.id || sq.serviceQualificationItem?.[0]?.eligibilityResultReason?.[0]?.code !== 'surveyRequired' || sq.serviceQualificationItem?.[0]?.appointmentRequired !== null
      || spec['@type'] !== 'PhysicalResourceSpecification' || spec.resourceSpecCharacteristic?.[0]?.['@type'] !== 'CharacteristicSpecification') throw new Error('TMF645/TMF634: ' + JSON.stringify(sq).slice(0, 300));
    tmfNote = `TMF673 ${ga[0]?.id}, TMF639 ${rsc['@type']} usage=${rsc.usageState}, TMF645 ADDR-MNS-001 → ${sq.qualificationResult} (${sq.serviceQualificationItem?.[0]?.eligibilityResultReason?.[0]?.code}), TMF634 ${spec['@type']}`;
    const gl = ga[0]?.geographicLocation?.href ? await (await fetch(`${base}${ga[0].geographicLocation.href}`)).json() : null;
    const rel = await (await fetch(`${base}/tmf-api/resourceInventoryManagement/v5/resource/DAL-ONT-003`)).json();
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
    for (const api of ['serviceOrdering/v4', 'serviceInventory/v5']) {
      const h = await fetch(`${base}/tmf-api/${api}/hub`, { method: 'POST', headers: bh, body: JSON.stringify({ callback: cb }) });
      if (h.status !== 201) throw new Error(`hub ${api}: ${h.status}`);
    }
    const so = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder`, { method: 'POST', headers: bh, body: JSON.stringify({ externalId: 'CHK-LIMIT-1', category: 'restriction',
      serviceOrderItem: [{ id: '1', action: 'modify', service: { id: 'SVC-ORD-0901', serviceCharacteristic: [{ name: 'accessMode', value: 'limited' }] } }] }) })).json();
    for (let i = 0; i < 40 && !heard.some((x) => x.path.endsWith('serviceOperatingStatusChangeEvent')); i++) await new Promise((r) => setTimeout(r, 150));
    const svc638 = await (await fetch(`${base}/tmf-api/serviceInventory/v5/service/SVC-ORD-0901`)).json();
    const so2 = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder/${so.id}`)).json();
    // TMF641 delete — отключение: услуга абонента terminated, линия остаётся на Welcome
    const sid1105 = (await okCall('get_order_status', { order_id: 'ORD-1105' })).service.id;
    const del = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder`, { method: 'POST', headers: bh, body: JSON.stringify({ externalId: 'CHK-TERM-1105', category: 'termination',
      serviceOrderItem: [{ id: '1', action: 'delete', service: { id: sid1105, serviceCharacteristic: [{ name: 'terminationReason', value: 'CUSTOMER_REQUEST' }] } }] }) })).json();
    for (let i = 0; i < 40 && !heard.some((x) => x.path.endsWith('serviceStateChangeEvent') && x.body.event?.service?.id === sid1105); i++) await new Promise((r) => setTimeout(r, 150));
    const del2 = await (await fetch(`${base}/tmf-api/serviceOrdering/v4/serviceOrder/${del.id}`)).json();
    const svcDel = await (await fetch(`${base}/tmf-api/serviceInventory/v5/service/${sid1105}`)).json();
    if (del2.state !== 'completed' || svcDel.state !== 'terminated') throw new Error(`TMF641 delete: ${del2.state}, ${sid1105} ${svcDel.state} ${JSON.stringify(del2.errorMessage ?? '')}`);
    if (!heard.some((x) => x.path.endsWith('serviceStateChangeEvent') && x.body.event?.service?.state === 'terminated')) throw new Error('нет ServiceStateChangeEvent terminated');
    if ((await okCall('get_order_status', { order_id: 'ORD-1105' })).order_status !== 'terminated') throw new Error('ORD-1105 не закрыт');
    lis.close();
    billNote = `${so.id}: ${so.state} → ${so2.state}; TMF638 ${svc638.state}/${svc638.operatingStatus}; delete ${del.id} → ${del2.state}; слушатель: ${[...new Set(heard.map((x) => x.path.split('/').pop()))].join(', ')}`;
    if (so.state !== 'acknowledged' || so2.state !== 'completed' || svc638.state !== 'active' || svc638.operatingStatus !== 'limited'
      || !heard.some((x) => x.path.endsWith('serviceOperatingStatusChangeEvent') && x.body.event?.service?.operatingStatus === 'limited')) throw new Error(billNote);

    // Сотрудники и права: TMF632 Individual, TMF669 PartyRole, TMF672 PermissionSet / CheckPermission
    const loginAs = async (login: string, password = 'demo') => {
      const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password }) });
      return { status: r.status, user: (await r.json()).user, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
    };
    const asUser = (ck: string, path: string, body: object) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ck }, body: JSON.stringify(body) });
    const boss = await loginAs('boss'), inst = await loginAs('montazh'), noc = await loginAs('noc');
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
  w.act(C, 'WO-0405', 'INST-01', { action: 'accept' });
  expect(code(() => w.act(C, 'WO-0405', 'INST-01', { action: 'enroute' })) === 'VALIDATION_ERROR', 'выезд без ONT разрешён');
  s.issueTerminal(C, 'DAL-ONT-003', 'ORD-0805', 'INST-01');
  const h111 = mem.prepare(`SELECT lat, lon FROM addresses WHERE id = 'ADDR-MNS-111'`).get() as { lat: number; lon: number };
  for (const a of [{ action: 'enroute' }, { action: 'onsite', lat: h111.lat + 0.0001, lon: h111.lon + 0.0001 }, { action: 'start' }]) w.act(C, 'WO-0405', 'INST-01', a);
  expect(code(() => w.act(C, 'WO-0405', 'INST-01', { action: 'scan_port', value: 'ORKSPN-MNS-1-4-P06' })) === 'VALIDATION_ERROR', 'чужой порт принят');
  expect(code(() => w.complete(C, 'WO-0405', 'INST-01')) === 'VALIDATION_ERROR', 'закрыт без чек-листа');
  for (const a of [{ action: 'scan_port', value: 'DALACOM:PORT:ORKSPN-MNS-1-4-P05' }, { action: 'scan_ont', value: 'DALACOM:ONT:DAL-ONT-003' }, { action: 'photo_before', url: 'x' },
    { action: 'photo_after', url: 'y' }, { action: 'materials', items: { 'MAT-DROP': 80, 'MAT-CONN': 2 } }, { action: 'signature', url: 's' }]) w.act(C, 'WO-0405', 'INST-01', a as any);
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
  // 4. Доска: угроза срыва с предложением; TMF697 / TMF646 представления
  const b = w.board();
  const risk = b.exceptions.find((e) => e.kind === 'risk');
  expect(risk?.proposal, 'нет предложения замены при угрозе срыва');
  const t = w.tmfWorkOrder('WO-0404') as any;
  expect(t['@type'] === 'WorkOrder' && t.workOrderItem[0].work.workforceEmployeeAssignment[0].skillType, 'TMF697 без назначения');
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
  w.receiveMaterials(C, 'INST-03', [{ code: 'DALACOM:MAT:MAT-ROSETTE', qty: 4 }]);
  const ros = w.materialsOf('INST-03').items.find((i) => i.id === 'MAT-ROSETTE')!;
  const st3 = (mem.prepare(`SELECT state FROM wfm_replenishments WHERE id = ?`).get(open3!.id) as { state: string }).state;
  expect(ros.qty === 6 && !ros.low && st3 === 'fulfilled', `после получения: ${ros.qty}, заявка ${st3}`);
  expect(code(() => w.receiveMaterials(C, 'INST-03', [{ code: 'MAT-NOPE', qty: 1 }])) === 'VALIDATION_ERROR', 'неизвестный код принят');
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

await A.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? '\x1b[31m' : '\x1b[32m'}Итого: ${results.length - failed.length} из ${results.length} проверок пройдено\x1b[0m\n`);
process.exit(failed.length ? 1 : 0);
