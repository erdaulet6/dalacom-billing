/**
 * Сценарии «Пульта демо». Каждый шаг — вызовы настоящих MCP-инструментов (как ИИ-агент).
 * Шаги строятся под выбранную квартиру: заказ, порт и роутер определяются по ходу сценария (ctx).
 */
import type { Db } from './db.ts';
import { qrPayloadOf } from './seed.ts';

export type DemoCall = { tool: string; args: Record<string, unknown> };
export type ToolResult = { ok: boolean; data: Record<string, any> };
export type RunCtx = {
  unit: string; apt: string; entrance: string; house: string; address: string; box: string;
  order: string; port?: string; ont?: string; serial?: string; stamp: string;
};
export type DemoStep = {
  title: string; hint: string; see: string; view: (c: RunCtx) => string;
  calls: (c: RunCtx, db: Db) => DemoCall[];
  after?: (c: RunCtx, results: ToolResult[]) => void;
};
export type DemoScenario = { id: string; title: string; pickable: boolean; place: (c: RunCtx) => string; goal: (c: RunCtx) => string; steps: DemoStep[] };
export type UnitOption = { unit: string; apt: string; entrance: string; ok: boolean; why?: string };

/** Объекты сценариев — в сети с. Маншук: частные дома с тестовыми заказами и 18-квартирный дом ул. Восточная, 11. */
export const CLASSIC = { order: 'ORD-1001' };
export const SURVEY = { order: 'ORD-1004', address: 'ADDR-MNS-001' };
export const TR = { unit: 'LOC-U-MNS-FLAT16-010', address: 'ADDR-MNS-FLAT16-2', box: 'MNS-FLAT16-LINES', port: 'MNS-FLAT16-LINES-P10', ont: 'DLCM1110' };

const firstInStock = (db: Db) => (db.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' ORDER BY serial LIMIT 1`).get() as { serial: string } | undefined)?.serial ?? 'DAL-ONT-003';

export const SCENARIOS: DemoScenario[] = [
  {
    id: 'classic', title: 'Подключение частного дома', pickable: false,
    place: (c) => `${c.house} · заказ ${c.order}`,
    goal: (c) => `Новый абонент хочет интернет. В доме ещё нет ONT — инсталлятор ставит его в доме и подключает к шкафу улицы. Заказ ${c.order}.`,
    steps: [
      { title: 'Принять заявку и проверить адрес', hint: 'Заказ из модуля заказов уже в техучёте; проверяем, есть ли свободный порт в шкафу, который обслуживает дом.',
        see: 'Атлас: шкаф улицы, свободные порты — зелёные.', view: (c) => `#/port/${c.box}-P01`,
        calls: (c) => [{ tool: 'get_order_status', args: { order_id: c.order } }, { tool: 'check_address', args: { address_id: c.address } }] },
      { title: 'Зарезервировать порт', hint: 'Свободный порт с наименьшим номером закрепляется за заказом на 72 часа.',
        see: 'Порт стал жёлтым «Зарезервирован», свободных портов стало на один меньше.', view: (c) => `#/port/${c.port}`,
        calls: (c) => [{ tool: 'reserve_port', args: { order_id: c.order, address_id: c.address } }],
        after: (c, r) => { if (r[0]?.ok) c.port = r[0].data.port_id; } },
      { title: 'Выдать роутер инсталлятору', hint: 'Склад выдаёт первый свободный роутер инсталлятору Т. Сапарову под заказ.',
        see: 'Паспорт роутера: «Выдан инсталлятору», в истории новая запись с нарядом.', view: (c) => `#/ont/${c.ont}`,
        calls: (c, db) => { c.ont = firstInStock(db); return [{ tool: 'issue_terminal', args: { ont_serial: c.ont, order_id: c.order, installer_id: 'INST-01' } }]; } },
      { title: 'Подтвердить монтаж', hint: 'Инсталлятор провёл кабель от порта шкафа в дом и поставил роутер.',
        see: 'Порт — «Занят», роутер — «Установлен», услуга — «Ожидает активации».', view: (c) => `#/port/${c.port}`,
        calls: (c) => [{ tool: 'confirm_installation', args: { order_id: c.order, port_id: c.port, ont_serial: c.ont } }] },
      { title: 'Включить интернет', hint: 'Сеть сообщает, что услуга включена (в демо отвечает симулятор).',
        see: 'Заказ: «Услуга активна», все шаги зелёные.', view: (c) => `#/order/${c.order}`,
        calls: (c) => [{ tool: 'simulate_activation', args: { order_id: c.order, outcome: 'success' } }] },
      { title: 'Итог', hint: 'Три статуса заказа и история роутера: склад → инсталлятор → дом.',
        see: 'Паспорт роутера с полной историей движения.', view: (c) => `#/ont/${c.ont}`,
        calls: (c) => [{ tool: 'get_order_status', args: { order_id: c.order } }, { tool: 'get_terminal', args: { ont_serial: c.ont } }] },
    ],
  },
  {
    id: 'developer', title: 'Модель застройщика', pickable: true,
    place: (c) => `${c.house} · подъезд ${c.entrance} · кв. ${c.apt}`,
    goal: (c) => `В 18-квартирном доме роутер уже стоит в каждой квартире. Новый жилец кв. ${c.apt} подключается сам по QR — без инсталлятора. Заказ ${c.order}.`,
    steps: [
      { title: 'Роутер уже в квартире', hint: 'В каждой квартире уже стоит роутер. Без договора работает бесплатный 1 Мбит/с.',
        see: 'Атлас: ул. Восточная, 11, бирюзовые квартиры — «Free 1 Мбит».', view: (c) => `#/port/${c.port}`,
        calls: (c) => [{ tool: 'check_address', args: { address_id: c.address } }] },
      { title: 'Жилец сканирует QR', hint: 'По наклейке на роутере система находит квартиру, линию и порт.',
        see: 'Карточка порта: роутер квартиры, линия для BNG.', view: (c) => `#/port/${c.port}`,
        calls: (c) => [{ tool: 'resolve_qr', args: { qr: qrPayloadOf(c.serial!) } }] },
      { title: 'Договор без инсталлятора', hint: 'Заказ сразу закрепляется за готовой линией квартиры.',
        see: 'Заказ с меткой «Без выезда», скорость пока 1 Мбит/с.', view: (c) => `#/order/${c.order}`,
        calls: (c) => [{ tool: 'register_order', args: { order_id: c.order, unit_id: c.unit, customer: `Жилец кв. ${c.apt} (тест)`, tariff: 'Prepaid 300' } }] },
      { title: 'Оплата → 300 Мбит/с', hint: 'Жилец оплатил, биллинг переключает скорость. Никто никуда не едет.',
        see: 'В заказе скорость «Интернет 300 Мбит/с».', view: (c) => `#/order/${c.order}`,
        calls: (c) => [{ tool: 'submit_service_event', args: { event_id: `PULT-BILL-${c.order}-${c.stamp}`, order_id: c.order, type: 'profile_change', profile_id: 'BB-300', source: 'billing-simulator' } }] },
      { title: 'Приложение узнаёт само', hint: 'Мобильное приложение жильца забирает событие из шины — без запроса к техучёту.',
        see: 'Интеграция → шина событий: новое событие о смене скорости.', view: () => '#/integration',
        calls: () => [{ tool: 'get_event_feed', args: { topic: 'dalacom.service.inventory', group_id: 'self-care-app', commit: true, limit: 50 } }] },
    ],
  },
  {
    id: 'survey', title: 'Обследование адреса', pickable: false,
    place: (c) => `${c.house} · заказ ${c.order}`,
    goal: () => 'Заявка пришла на дом, который по исполнительной схеме в зоне шкафа, но никто не проверял на месте. Сначала техник выезжает и подтверждает подключение, — только потом монтаж.',
    steps: [
      { title: 'Заявка на непроверенный адрес', hint: 'Система честно отвечает «Требуется проверка»: обследования не было, резерв порта невозможен. Заказ в «Требуют внимания».',
        see: `Заказ ${SURVEY.order}: «Обследовать адрес», отвечает Техучёт сети.`, view: () => `#/order/${SURVEY.order}`,
        calls: () => [{ tool: 'check_address', args: { address_id: SURVEY.address } }, { tool: 'get_order_status', args: { order_id: SURVEY.order } }] },
      { title: 'Подтвердить обследование', hint: 'Техник на месте: дом подключается от шкафа, указанного в исполнительной схеме. Новая сеть не создаётся.',
        see: 'Адрес: «Техническая возможность есть», шкаф — из схемы.', view: (c) => `#/port/${c.box}-P01`,
        calls: () => [{ tool: 'confirm_survey', args: { address_id: SURVEY.address } }],
        after: (c, r) => { if (r[0]?.ok) c.box = r[0].data.box_id; } },
      { title: 'Зарезервировать порт', hint: `Теперь как обычно: свободный порт шкафа закрепляется за заказом ${SURVEY.order}.`,
        see: 'Порт шкафа — жёлтый «Зарезервирован».', view: (c) => `#/port/${c.port}`,
        calls: () => [{ tool: 'reserve_port', args: { order_id: SURVEY.order, address_id: SURVEY.address } }],
        after: (c, r) => { if (r[0]?.ok) c.port = r[0].data.port_id; } },
      { title: 'Выдать роутер и смонтировать', hint: 'Склад выдаёт роутер, инсталлятор ставит его в доме.',
        see: 'Порт — «Занят», роутер — «Установлен».', view: (c) => `#/port/${c.port}`,
        calls: (c, db) => { c.ont = firstInStock(db); return [
          { tool: 'issue_terminal', args: { ont_serial: c.ont, order_id: SURVEY.order, installer_id: 'INST-02' } },
          { tool: 'confirm_installation', args: { order_id: SURVEY.order, port_id: c.port, ont_serial: c.ont } }]; } },
      { title: 'Включить интернет', hint: 'Сеть активирует услугу — заказ уходит из «Требуют внимания» в «Завершены».',
        see: `Заказ ${SURVEY.order}: «Услуга активна».`, view: () => `#/order/${SURVEY.order}`,
        calls: () => [{ tool: 'simulate_activation', args: { order_id: SURVEY.order, outcome: 'success' } }] },
    ],
  },
  {
    id: 'year', title: 'Год жизни сети', pickable: false,
    place: (c) => `${c.house} (ORD-0901) и соседи по шкафу`,
    goal: () => 'Что происходит после подключения: авария на линии, долг и оплата, поломка роутера.',
    steps: [
      { title: 'Авария на линии', hint: 'Обрыв на шкафу улицы — без интернета все подключения от него.',
        see: 'Атлас: шкаф красный; в Диспетчерской — «Требуют внимания».', view: (c) => `#/port/${c.box}-P01`,
        calls: (c) => [{ tool: 'simulate_network_incident', args: { element_id: c.box, action: 'start', note: 'Обрыв кабеля (симуляция)' } }] },
      { title: 'Авария устранена', hint: 'Линию починили, подключения восстановлены.', see: 'Шкаф снова обычный, красных меток нет.', view: (c) => `#/port/${c.box}-P01`,
        calls: (c) => [{ tool: 'simulate_network_incident', args: { element_id: c.box, action: 'clear' } }] },
      { title: 'Долг → блокировка', hint: 'Абонент ORD-0901 не оплатил — биллинг блокирует. Порт и роутер остаются за ним.',
        see: 'Заказ ORD-0901: пометка «Коммерческая блокировка».', view: () => '#/order/ORD-0901',
        calls: (c) => [{ tool: 'submit_service_event', args: { event_id: `PULT-BLOCK-0901-${c.stamp}`, order_id: 'ORD-0901', type: 'commercial_block', source: 'billing-simulator' } }] },
      { title: 'Оплата → разблокировка', hint: 'Деньги пришли — блокировка снята.', see: 'Пометка блокировки исчезла.', view: () => '#/order/ORD-0901',
        calls: (c) => [{ tool: 'submit_service_event', args: { event_id: `PULT-UNBLOCK-0901-${c.stamp}`, order_id: 'ORD-0901', type: 'commercial_unblock', source: 'billing-simulator' } }] },
      { title: 'Замена сломанного роутера', hint: 'Роутер ORD-0901 сломался — ставим новый со склада. Порт тот же, старый — на склад как неисправный.',
        see: 'Паспорт нового роутера: «Установлен при замене».', view: (c) => `#/ont/${c.ont}`,
        calls: (c, db) => {
          const old = (db.prepare(`SELECT ont_serial FROM box_ports WHERE order_id = 'ORD-0901'`).get() as { ont_serial: string }).ont_serial;
          c.serial = old; c.ont = firstInStock(db);
          return [{ tool: 'replace_terminal', args: { order_id: 'ORD-0901', old_serial: old, new_serial: c.ont, installer_id: 'INST-02' } },
            { tool: 'confirm_terminal_return', args: { ont_serial: old, order_id: 'ORD-0901', condition: 'faulty' } }];
        } },
      { title: 'Новый роутер включён', hint: 'Сеть активирует новый роутер.', see: 'Заказ ORD-0901: «Услуга активна» с новым роутером.', view: () => '#/order/ORD-0901',
        calls: () => [{ tool: 'simulate_activation', args: { order_id: 'ORD-0901', outcome: 'success' } }] },
    ],
  },
  {
    id: 'tr069', title: 'Нет интернета (TR‑069)', pickable: false,
    place: () => `ул. Восточная, 11 · подъезд 2 · кв. 10 · роутер ${TR.ont}`,
    goal: () => 'В атласе кв. 10 красная: интернета нет. Вместо выезда инсталлятора — удалённая проверка через ACS по TR‑069: выходит ли роутер на связь, отвечает ли пинг.',
    steps: [
      { title: 'Что видит ACS', hint: 'Смотрим последний Inform роутера. Был на связи 5 дней назад и пропал — значит, роутер жив, но обесточен. Если бы не выходил на связь ни разу — проблема в регистрации на OLT.',
        see: 'Паспорт роутера: «Не на связи», последний Inform 5 дн назад.', view: () => `#/ont/${TR.ont}`,
        calls: () => [{ tool: 'get_device_status', args: { ont_serial: TR.ont } }] },
      { title: 'Пинг с роутера', hint: 'ACS просит роутер самому пингануть 1.1.1.1 (Device.IP.Diagnostics.IPPing). Роутер молчит — команда не доставлена.',
        see: 'Паспорт роутера: в диагностике «Пинг 1.1.1.1 — ACS не достучался до роутера».', view: () => `#/ont/${TR.ont}`,
        calls: () => [{ tool: 'run_ping', args: { ont_serial: TR.ont, host: '1.1.1.1' } }] },
      { title: 'Жилец включил питание', hint: 'Оператор позвонил жильцу: роутер был выключен из розетки. После включения роутер сам присылает в ACS Inform «1 BOOT».',
        see: 'Паспорт роутера: «На связи», последний Inform — только что.', view: () => `#/ont/${TR.ont}`,
        calls: () => [{ tool: 'simulate_device_inform', args: { ont_serial: TR.ont, note: 'жилец включил питание' } }] },
      { title: 'Пинг ещё раз', hint: 'Теперь пинг проходит: 4 из 4, задержка в норме. Интернет у роутера есть — выезд не нужен.',
        see: 'Паспорт роутера: «Пинг 1.1.1.1 — получено 4 из 4».', view: () => `#/ont/${TR.ont}`,
        calls: () => [{ tool: 'run_ping', args: { ont_serial: TR.ont, host: '1.1.1.1' } }] },
      { title: 'Квартира снова в сети', hint: 'Сеть подтверждает: линия кв. 10 снова работает на бесплатном 1 Мбит/с. Квартира уходит из «Требуют внимания».',
        see: 'Атлас: кв. 10 из красной стала фиолетовой «Free 1 Мбит»; в Диспетчерской её больше нет.', view: () => `#/port/${TR.port}`,
        calls: () => [{ tool: 'simulate_activation', args: { ont_serial: TR.ont, outcome: 'success' } }] },
    ],
  },
];

/* ───────── Квартиры: выбор, контекст сценария ───────── */

type UnitRow = { id: string; number: string; parent_id: string };
const HOUSE: Record<string, string> = { developer: 'LOC-B-MNS-FLAT16' };
export const DEFAULT_APT: Record<string, string> = { developer: '12' };

/** Квартиры дома с признаком «можно провести сценарий». */
export function unitOptions(db: Db, scenario: string): UnitOption[] {
  const house = HOUSE[scenario];
  if (!house) return [];
  const units = db.prepare(`SELECT u.id, u.number, u.parent_id FROM locations u JOIN locations e ON e.id = u.parent_id
                            WHERE u.level = 'unit' AND e.parent_id = ? ORDER BY CAST(u.number AS INTEGER)`).all(house) as UnitRow[];
  return units.map((u) => {
    const entrance = (db.prepare('SELECT number FROM locations WHERE id = ?').get(u.parent_id) as { number: string }).number;
    const line = db.prepare('SELECT * FROM box_ports WHERE unit_id = ?').get(u.id) as { order_id: string | null; ont_serial: string | null } | undefined;
    const order = db.prepare(`SELECT id, status FROM orders WHERE unit_id = ? AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`).get(u.id) as { id: string; status: string } | undefined;
    if (scenario === 'classic') {
      if (line) return { unit: u.id, apt: u.number, entrance, ok: false, why: 'уже подключена' };
      if (order && order.status !== 'new') return { unit: u.id, apt: u.number, entrance, ok: false, why: `в работе (${order.id})` };
      const addr = db.prepare('SELECT serving_box_id FROM addresses WHERE location_id = ?').get(u.parent_id) as { serving_box_id: string } | undefined;
      const free = addr ? db.prepare(`SELECT 1 FROM box_ports WHERE box_id = ? AND state = 'free' AND condition = 'ok' AND splitter_output IS NOT NULL LIMIT 1`).get(addr.serving_box_id) : undefined;
      return free ? { unit: u.id, apt: u.number, entrance, ok: true } : { unit: u.id, apt: u.number, entrance, ok: false, why: 'нет свободных портов в ОРК подъезда' };
    }
    const svc = db.prepare(`SELECT status, order_id FROM services WHERE unit_id = ? AND status <> 'terminated'`).get(u.id) as { status: string; order_id: string | null } | undefined;
    if (!line?.ont_serial || !svc) return { unit: u.id, apt: u.number, entrance, ok: false, why: 'нет линии' };
    if (svc.order_id || line.order_id) return { unit: u.id, apt: u.number, entrance, ok: false, why: 'уже есть договор' };
    if (svc.status !== 'active') return { unit: u.id, apt: u.number, entrance, ok: false, why: 'роутер не в сети' };
    return { unit: u.id, apt: u.number, entrance, ok: true };
  });
}

/** Контекст сценария для квартиры: адрес, ОРК, номер заказа (существующий новый заказ или новый номер). */
export function buildCtx(db: Db, scenario: string, unitId?: string): RunCtx {
  const stamp = Date.now().toString(36).toUpperCase();
  const addrOf = (address: string) => db.prepare('SELECT id, name, serving_box_id FROM addresses WHERE id = ?').get(address) as { id: string; name: string; serving_box_id: string | null } | undefined;
  if (scenario === 'survey' || scenario === 'classic' || scenario === 'year') {
    const order = scenario === 'survey' ? SURVEY.order : scenario === 'classic' ? CLASSIC.order : 'ORD-0901';
    const o = db.prepare('SELECT address_id FROM orders WHERE id = ?').get(order) as { address_id: string } | undefined;
    const a = o ? addrOf(o.address_id) : undefined;
    return { unit: '', apt: '', entrance: '', house: a?.name ?? '', address: a?.id ?? '', box: a?.serving_box_id ?? '', order, stamp };
  }
  if (scenario === 'tr069') {
    return { unit: TR.unit, apt: '10', entrance: '2', house: 'с. Маншук, ул. Восточная, 11', address: TR.address, box: TR.box,
      order: '', port: TR.port, ont: TR.ont, serial: TR.ont, stamp };
  }
  const opts = unitOptions(db, scenario);
  const def = opts.find((o) => o.apt === DEFAULT_APT[scenario]);
  const pick = (unitId && opts.find((o) => o.unit === unitId)) || def || opts.find((o) => o.ok) || opts[0];
  const u = db.prepare('SELECT * FROM locations WHERE id = ?').get(pick.unit) as { id: string; number: string; parent_id: string };
  const addr = db.prepare('SELECT id, serving_box_id FROM addresses WHERE location_id = ?').get(u.parent_id) as { id: string; serving_box_id: string };
  const house = (db.prepare(`SELECT full_name FROM locations WHERE id = (SELECT parent_id FROM locations WHERE id = ?)`).get(u.parent_id) as { full_name: string }).full_name;
  const ctx: RunCtx = { unit: u.id, apt: u.number, entrance: pick.entrance, house, address: addr.id, box: addr.serving_box_id, order: '', stamp };
  const line = db.prepare('SELECT id, ont_serial FROM box_ports WHERE unit_id = ?').get(u.id) as { id: string; ont_serial: string } | undefined;
  ctx.port = line?.id; ctx.serial = line?.ont_serial;
  ctx.order = u.number === '12' ? 'ORD-1101' : `ORD-4${u.number.padStart(3, '0')}`;
  if (db.prepare('SELECT 1 FROM orders WHERE id = ?').get(ctx.order)) ctx.order = `ORD-4${u.number.padStart(3, '0')}-${stamp.slice(-3)}`;
  return ctx;
}
