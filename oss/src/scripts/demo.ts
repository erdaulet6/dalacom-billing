/**
 * Демонстрация через настоящий MCP-клиент (stdio). Без API-ключа ИИ, без оборудования.
 *   npm run demo                 — основной сценарий (2 минуты)
 *   npm run demo:step            — по шагам, Enter между шагами (для выступления)
 *   npm run demo:failure         — ошибка активации от симулятора
 *   npm run demo:year            — «Simulate a year»: авария, блокировка из биллинга, замена ONT
 * Флаги: --fast (без пауз), --no-reset (не сбрасывать данные), --pause=2500 (мс между шагами)
 */
import { createInterface } from 'node:readline/promises';
import { openDb } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { connectMcp } from './mcp-client.ts';

const args = process.argv.slice(2);
const scenario = (args.find((a) => a.startsWith('--scenario'))?.split('=')[1] ?? args[args.indexOf('--scenario') + 1] ?? 'main') as 'main' | 'failure' | 'year' | 'developer';
const STEP = args.includes('--step');
const FAST = args.includes('--fast');
const PAUSE = FAST ? 0 : Number(args.find((a) => a.startsWith('--pause='))?.split('=')[1] ?? 2200);

const c = {
  b: (s: string) => `\x1b[1m${s}\x1b[0m`, dim: (s: string) => `\x1b[2m${s}\x1b[0m`, blue: (s: string) => `\x1b[38;5;33m${s}\x1b[0m`,
  green: (s: string) => `\x1b[38;5;35m${s}\x1b[0m`, red: (s: string) => `\x1b[38;5;203m${s}\x1b[0m`, amber: (s: string) => `\x1b[38;5;214m${s}\x1b[0m`,
  teal: (s: string) => `\x1b[38;5;44m${s}\x1b[0m`,
};
const rl = STEP ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function step(title: string) {
  n++;
  if (STEP && n > 1) await rl!.question(c.dim('  ⏎ Enter — следующий шаг '));
  else if (n > 1) await sleep(PAUSE);
  console.log(`\n${c.blue('━━')} ${c.b(`Шаг ${n}.`)} ${c.b(title)}`);
}

const mcp = await (async () => {
  if (!args.includes('--no-reset')) { const db = openDb(); resetDemo(db, { prune: true }); db.close(); }
  return connectMcp({ name: 'dalacom-demo-agent' });
})();

async function call(tool: string, a: Record<string, unknown>, expectOk = true) {
  console.log(c.dim(`   MCP → tools/call ${c.teal(tool)} ${JSON.stringify(a)}`));
  const r = await mcp.call(tool, a);
  if (r.ok !== expectOk) {
    console.log(c.red(`   ✖ Неожиданный результат: ${JSON.stringify(r.data)}`));
    process.exitCode = 1;
  }
  if (!r.ok) console.log(`   ${c.amber('⛔ отказ')} ${c.b(r.data.error.code)} — ${r.data.error.message}`);
  return r.data;
}
const ok = (s: string) => console.log(`   ${c.green('✔')} ${s}`);
const info = (s: string) => console.log(`     ${s}`);

console.log(c.b('\nDALACOM · Техучёт GPON и УТО — демонстрация через MCP'));
const tools = await mcp.client.listTools();
console.log(c.dim(`MCP-сервер dalacom-tech-accounting (stdio) · инструментов: ${tools.tools.length} · источник активации: Симулятор · дашборд: http://localhost:4000`));

async function mainScenario() {
  await step('Проверяем адрес ADDR-MNS-029 (с. Маншук, ул. Атамекен, 12)');
  const a = await call('check_address', { address_id: 'ADDR-MNS-029' });
  ok(`${a.label}: ${a.address.name}`);
  info(`Трасса: ${a.path}`);
  info(`Физически ${c.b(a.counts.physical)} портов · в линии ${c.b(a.counts.lit)} · доступно ${c.green(c.b(a.available_ports))} (порты ${a.available_port_numbers.join(', ')}) · занято ${a.counts.occupied} · не заведено ${a.counts.not_lit}`);
  const a2 = await call('check_address', { address_id: 'ADDR-MNS-001' });
  ok(`ADDR-MNS-001 → ${c.amber(a2.label)}: ${a2.reason}`);

  await step('Резервируем порт шкафа под ORD-1001');
  const r = await call('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-029' });
  ok(`${r.box_name}, порт ${c.b(r.port_number)} (${r.port_id}) — «${r.port_state_label}». Доступно портов: ${r.available_ports + 1} → ${c.b(r.available_ports)}`);
  info(`Резерв действует до ${new Date(r.reserved_until).toLocaleString('ru-RU')} (72 ч) — потом порт освободится сам, если ONT не выдан`);
  const rr = await call('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-029' });
  ok(`Повтор запроса: idempotent=${rr.idempotent}, тот же порт ${rr.port_number} — второй резерв не создан`);

  await step('Выдаём ONT DAL-ONT-003 инсталлятору под ORD-1001');
  const i = await call('issue_terminal', { ont_serial: 'DAL-ONT-003', order_id: 'ORD-1001', installer_id: 'INST-01' });
  ok(`${i.ont_serial} → «${i.status_label}»: ${i.installer_name}`);

  await step('Подтверждаем монтаж');
  const m = await call('confirm_installation', { order_id: 'ORD-1001', port_id: r.port_id, ont_serial: 'DAL-ONT-003' });
  ok(`Порт ${m.port_number} — «${c.blue(m.port_state_label)}», ONT — «${c.blue(m.terminal_status_label)}», услуга — «${c.amber(m.service_status_label)}»`);
  info(`Подтверждения: техучёт ${m.confirmations.network_inventory ? '✓' : '✗'} · УТО ${m.confirmations.terminal_registry ? '✓' : '✗'}`);

  await step('Получаем результат активации от симулятора');
  const s = await call('simulate_activation', { order_id: 'ORD-1001', outcome: 'success' });
  ok(`Статус услуги: ${c.green(c.b(s.service_status_label))} · источник: ${c.b(s.source_label)} · событие ${s.event_id}`);
  info(c.dim(s.note));

  await step('Ищем DAL-ONT-003 по серийному номеру — история от склада до порта');
  const t = await call('get_terminal', { ont_serial: 'DAL-ONT-003' });
  ok(`${t.serial} · ${t.model} · «${t.status_label}» · ${t.location.text}`);
  for (const h of t.history) info(`${c.dim(new Date(h.at).toLocaleString('ru-RU'))}  ${c.b(h.to_status_label.padEnd(18))} ${h.order_id ?? ''} ${h.note ?? ''}`);

  await step('Итог по заказу: три раздельных статуса');
  const o = await call('get_order_status', { order_id: 'ORD-1001' });
  ok(`Порт:   ${o.network.box_name}, порт ${o.network.port_number} — «${o.network.port_state_label}»`);
  ok(`ONT:    ${o.terminal.serial} — «${o.terminal.status_label}»`);
  ok(`Услуга: «${o.service.status_label}» (источник: ${o.service.source_label})`);
}

async function failureScenario() {
  await step('Модуль заказов передаёт заказ ORD-1002 на ADDR-MNS-112 (ул. Атамекен, 20)');
  const reg = await call('register_order', { order_id: 'ORD-1002', address_id: 'ADDR-MNS-112', customer: 'Абонент Г. (тест)', tariff: 'GPON 100' });
  ok(reg.message);
  await step('Резерв, выдача ONT и монтаж по ORD-1002');
  const r = await call('reserve_port', { order_id: 'ORD-1002', address_id: 'ADDR-MNS-112' });
  ok(`Порт ${r.port_number} зарезервирован. Доступно: ${r.available_ports}`);
  await call('issue_terminal', { ont_serial: 'DAL-ONT-004', order_id: 'ORD-1002', installer_id: 'INST-02' });
  ok('DAL-ONT-004 выдан инсталлятору INST-02');
  const m = await call('confirm_installation', { order_id: 'ORD-1002', port_id: r.port_id, ont_serial: 'DAL-ONT-004' });
  ok(m.message);
  await step('Симулятор возвращает ошибку активации');
  const f = await call('simulate_activation', { order_id: 'ORD-1002', outcome: 'failure', reason: 'ONT не зарегистрировался на OLT: таймаут авторизации (симуляция)' });
  ok(`Услуга: ${c.red(c.b(f.service_status_label))} · причина: ${f.reason} · источник: ${f.source_label}`);
  ok(`Порт остаётся «${c.blue(f.port_state)}», ONT — «${c.blue(f.terminal_status)}»`);
  await step('Сетевой блок повторно присылает то же событие — состояние не меняется');
  const d = await call('submit_activation_result', { ...f.simulator_event });
  ok(`duplicate=${d.duplicate}, applied=${d.applied}: ${d.message}`);
}

async function yearScenario() {
  await step('Simulate a year · авария на PON дерева (1) (имитация)');
  const inc = await call('simulate_network_incident', { element_id: 'OLT-MNS/PON-1', action: 'start', note: 'Обрыв магистрали (симуляция)' });
  ok(inc.message);
  for (const a of inc.affected) info(`${a.order_id}: ${a.box}, порт ${a.port_number} — «${a.port_state_label}», ONT ${a.ont_serial}`);
  await step('Авария устранена');
  const cl = await call('simulate_network_incident', { element_id: 'OLT-MNS/PON-1', action: 'clear' });
  ok(`Авария ${cl.incident_id} закрыта, подключений восстановлено: ${cl.affected.length}`);
  await step('Биллинг: временная коммерческая блокировка ORD-1001 (правила долга — в модуле биллинга)');
  const b = await call('submit_service_event', { event_id: 'BILL-ORD-1001-BLOCK-01', order_id: 'ORD-1001', type: 'commercial_block', source: 'billing-simulator' });
  ok(`Блокировка применена. Порт ${b.port_id} — «${b.port_state_label}», ONT ${b.ont_serial} — «${b.terminal_status_label}»: физическая привязка сохранена`);
  await sleep(PAUSE);
  const u = await call('submit_service_event', { event_id: 'BILL-ORD-1001-UNBLOCK-01', order_id: 'ORD-1001', type: 'commercial_unblock', source: 'billing-simulator' });
  ok(`Оплата поступила — блокировка снята (${u.applied ? 'применено' : 'повтор'})`);
  await step('P1 · Замена ONT у ORD-0901 с сохранением линии');
  const rp = await call('replace_terminal', { order_id: 'ORD-0901', old_serial: 'DAL-ONT-001', new_serial: 'DAL-ONT-005', installer_id: 'INST-02' });
  ok(`${rp.old_serial} → ${rp.new_serial}, порт ${rp.port_number} сохранён. Старый: «${rp.old_status_label}»`);
  const ret = await call('confirm_terminal_return', { ont_serial: 'DAL-ONT-001', order_id: 'ORD-0901', condition: 'faulty' });
  ok(`Фактическая приёмка ${ret.ont_serial}: «${ret.status_label}»`);
  const act = await call('simulate_activation', { order_id: 'ORD-0901', outcome: 'success' });
  ok(`Повторная активация ORD-0901: ${c.green(act.service_status_label)} (${act.source_label})`);
}

async function developerScenario() {
  await step('ЖК ул. Целинная, 2 (18 квартир): ONT стоит в каждой квартире');
  const a = await call('check_address', { address_id: 'ADDR-MNS-146-2' });
  ok(`${a.label}: ${a.reason}`);
  if (a.coverage) info(`Квартир в подъезде ${a.coverage.apartments}, линий в ОРК ${a.coverage.lit_ports}`);

  await step('Житель кв. 12 сканирует QR на роутере');
  const qr = await call('resolve_qr', { qr: 'DALACOM:ONT:DLCM0212' });
  ok(`${qr.ont_serial} · ${qr.spec?.name} · ${qr.unit.full_name}`);
  info(`${qr.line.box_name}, порт ${qr.line.port_number} · line-id для BNG: ${c.teal(qr.line.line_id ?? 'не указан (выход сплиттера не известен)')}`);
  info(`Сейчас: ${c.amber(qr.line.profile.name)} — интернет работает до оплаты`);

  await step('Модуль заказов оформляет договор на квартиру — без выезда инсталлятора');
  const reg = await call('register_order', { order_id: 'ORD-1101', unit_id: qr.unit.id, customer: 'Абонент Ш. (тест)', tariff: 'Prepaid 300' });
  ok(reg.message);
  const o = await call('get_order_status', { order_id: 'ORD-1101' });
  info(`Следующий шаг: ${c.b(o.work.next_step_label)} · ответственный: ${o.work.owner_label}`);

  await step('Биллинг: оплата поступила — скорость тарифа');
  const p = await call('submit_service_event', { event_id: 'BILL-ORD-1101-PAY-01', order_id: 'ORD-1101', type: 'profile_change', profile_id: 'BB-300', source: 'billing-simulator' });
  ok(`${p.profile_from.name} → ${c.green(c.b(p.profile.name))} · ${p.message}`);

  await step('Шина событий: подписчики забирают изменения сами (как Kafka)');
  const f = await call('get_event_feed', { topic: 'dalacom.service.inventory', group_id: 'self-care-app', commit: true, limit: 50 });
  for (const m of f.messages.slice(-3)) info(`offset ${c.b(m.offset)} · ${c.teal(m.event_type)} · ${m.event.description}`);
  ok(`Мобильное приложение прочитало ${f.count} событий и зафиксировало offset ${f.committed}. Синхронных запросов к техучёту нет.`);
}

try {
  if (scenario === 'developer') await developerScenario();
  if (scenario === 'main') await mainScenario();
  if (scenario === 'failure') { await mainScenario(); await failureScenario(); }
  if (scenario === 'year') {
    if (!args.includes('--no-reset')) { const was = PAUSE; await mainScenario(); void was; }
    await yearScenario();
  }
  console.log(`\n${c.green(c.b('✔ Демонстрация завершена.'))} ${c.dim('Все операции выполнены через MCP. Активация — Симулятор, команды на оборудование не отправлялись.')}\n`);
} finally {
  rl?.close();
  await mcp.close();
}
