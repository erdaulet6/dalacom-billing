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

const firstInStock = (db: Db) => (db.prepare(`SELECT serial FROM terminals WHERE kind = 'ONT' AND status = 'in_stock' ORDER BY serial LIMIT 1`).get() as { serial: string } | undefined)?.serial ?? 'DAL-ONT-003';

export const SCENARIOS: DemoScenario[] = [
  {
    id: 'classic', title: 'Обычное подключение', pickable: true,
    place: (c) => `${c.house} · подъезд ${c.entrance} · кв. ${c.apt}`,
    goal: (c) => `Новый абонент кв. ${c.apt} хочет интернет. Роутера в квартире нет — подключаем с выездом инсталлятора. Заказ ${c.order}.`,
    steps: [
      { title: 'Принять заявку и проверить адрес', hint: 'Заказ из модуля заказов попадает в техучёт; проверяем, есть ли свободный порт в ОРК подъезда.',
        see: 'Атлас: ОРК подъезда, свободные порты — зелёные.', view: (c) => `#/port/${c.box}-P01`,
        calls: (c) => [{ tool: 'register_order', args: { order_id: c.order, unit_id: c.unit, customer: `Абонент кв. ${c.apt} (тест)`, tariff: 'GPON 300' } },
          { tool: 'check_address', args: { address_id: c.address } }] },
      { title: 'Зарезервировать порт', hint: 'Свободный порт с наименьшим номером закрепляется за заказом на 72 часа.',
        see: 'Порт стал жёлтым «Зарезервирован», свободных портов стало на один меньше.', view: (c) => `#/port/${c.port}`,
        calls: (c) => [{ tool: 'reserve_port', args: { order_id: c.order, address_id: c.address } }],
        after: (c, r) => { if (r[0]?.ok) c.port = r[0].data.port_id; } },
      { title: 'Выдать роутер инсталлятору', hint: 'Склад выдаёт первый свободный роутер инсталлятору Т. Сапарову под заказ.',
        see: 'Паспорт роутера: «Выдан инсталлятору», в истории новая запись с нарядом.', view: (c) => `#/ont/${c.ont}`,
        calls: (c, db) => { c.ont = firstInStock(db); return [{ tool: 'issue_terminal', args: { ont_serial: c.ont, order_id: c.order, installer_id: 'INST-01' } }]; } },
      { title: 'Подтвердить монтаж', hint: 'Инсталлятор провёл кабель от порта в квартиру и поставил роутер.',
        see: 'Порт — «Занят», роутер — «Установлен», услуга — «Ожидает активации».', view: (c) => `#/port/${c.port}`,
        calls: (c) => [{ tool: 'confirm_installation', args: { order_id: c.order, port_id: c.port, ont_serial: c.ont } }] },
      { title: 'Включить интернет', hint: 'Сеть сообщает, что услуга включена (в демо отвечает симулятор).',
        see: 'Заказ: «Услуга активна», все шаги зелёные. В атласе квартира стала зелёной.', view: (c) => `#/order/${c.order}`,
        calls: (c) => [{ tool: 'simulate_activation', args: { order_id: c.order, outcome: 'success' } }] },
      { title: 'Итог', hint: 'Три статуса заказа и история роутера: склад → инсталлятор → квартира.',
        see: 'Паспорт роутера с полной историей движения.', view: (c) => `#/ont/${c.ont}`,
        calls: (c) => [{ tool: 'get_order_status', args: { order_id: c.order } }, { tool: 'get_terminal', args: { ont_serial: c.ont } }] },
    ],
  },
  {
    id: 'developer', title: 'Модель застройщика', pickable: true,
    place: (c) => `${c.house} · подъезд ${c.entrance} · кв. ${c.apt}`,
    goal: (c) => `Дом сдан, роутер уже стоит в квартире ${c.apt}. Новый жилец подключается сам по QR — без инсталлятора. Заказ ${c.order}.`,
    steps: [
      { title: 'Дом сдан с роутерами', hint: 'В каждой квартире уже стоит роутер. Без договора работает бесплатный 1 Мбит/с.',
        see: 'Атлас: ЖК «Береке», бирюзовые квартиры — «Free 1 Мбит».', view: (c) => `#/port/${c.port}`,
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
    id: 'survey', title: 'Новый адрес', pickable: false,
    place: () => 'Демо-ауыл, ул. Новая, 7 · кв. 5 · заказ ORD-1004',
    goal: () => 'Заявка пришла на адрес, которого нет в РКА и который никто не обследовал. Сначала техник выезжает и подтверждает, что оптику можно дотянуть, — только потом подключение.',
    steps: [
      { title: 'Заявка на непроверенный адрес', hint: 'Система честно отвечает «Требуется проверка»: схемы подключения нет, резерв порта невозможен. Заказ в «Требуют внимания».',
        see: 'Заказ ORD-1004: «Обследовать адрес», отвечает Техучёт сети.', view: () => '#/order/ORD-1004',
        calls: () => [{ tool: 'check_address', args: { address_id: 'ADDR-02' } }, { tool: 'get_order_status', args: { order_id: 'ORD-1004' } }] },
      { title: 'Выезд: точка GPS на месте', hint: 'Техник приехал к дому и ставит точку по GPS телефона. Теперь дом есть на карте.',
        see: 'Карта: у ул. Новая, 7 появилась метка, источник — GPS телефона.', view: () => '#/map',
        calls: () => [{ tool: 'set_geo_location', args: { object_type: 'building', object_id: 'LOC-B-NOVAYA7', lat: 51.17012, lon: 71.44021, source: 'gps', accuracy_m: 6 } }] },
      { title: 'Подтвердить обследование', hint: 'Оптику дотянуть можно: ставим ОРК на 8 квартир, сплиттер 1×8 на свободном PON-порту OLT.',
        see: 'Атлас: у дома появились подъезд, квартиры и новая ОРК с 8 портами в линии.', view: (c) => `#/port/${c.box}-P01`,
        calls: () => [{ tool: 'confirm_survey', args: { address_id: 'ADDR-02', apartments: 8, floors: 2, splitter_ratio: '1x8', lit_ports: 8, lat: 51.17012, lon: 71.44021, accuracy_m: 6 } }],
        after: (c, r) => { if (r[0]?.ok) c.box = r[0].data.box_id; } },
      { title: 'Зарезервировать порт', hint: 'Теперь как обычно: порт новой ОРК закрепляется за заказом ORD-1004.',
        see: 'Порт 1 новой ОРК — жёлтый «Зарезервирован».', view: (c) => `#/port/${c.port}`,
        calls: () => [{ tool: 'reserve_port', args: { order_id: 'ORD-1004', address_id: 'ADDR-02' } }],
        after: (c, r) => { if (r[0]?.ok) c.port = r[0].data.port_id; } },
      { title: 'Выдать роутер и смонтировать', hint: 'Склад выдаёт роутер, инсталлятор подключает квартиру 5.',
        see: 'Порт — «Занят», роутер — «Установлен».', view: (c) => `#/port/${c.port}`,
        calls: (c, db) => { c.ont = firstInStock(db); return [
          { tool: 'issue_terminal', args: { ont_serial: c.ont, order_id: 'ORD-1004', installer_id: 'INST-02' } },
          { tool: 'confirm_installation', args: { order_id: 'ORD-1004', port_id: c.port, ont_serial: c.ont } }]; } },
      { title: 'Включить интернет', hint: 'Сеть активирует услугу — заказ уходит из «Требуют внимания» в «Завершены».',
        see: 'Заказ ORD-1004: «Услуга активна».', view: () => '#/order/ORD-1004',
        calls: () => [{ tool: 'simulate_activation', args: { order_id: 'ORD-1004', outcome: 'success' } }] },
    ],
  },
  {
    id: 'year', title: 'Год жизни сети', pickable: false,
    place: () => 'ЖК «Алтын Дала», ул. Абая, 25 · подъезд 2 · кв. 24 (ORD-0901) и соседи',
    goal: () => 'Что происходит после подключения: авария на линии, долг и оплата, поломка роутера.',
    steps: [
      { title: 'Авария на линии', hint: 'Обрыв на PON-01 — без интернета все подключения подъезда 2.',
        see: 'Атлас: трасса подъезда 2 красная; в Диспетчерской — «Требуют внимания».', view: () => '#/port/ORK-01-P01',
        calls: () => [{ tool: 'simulate_network_incident', args: { element_id: 'OLT-01/PON-01', action: 'start', note: 'Обрыв магистрали (симуляция)' } }] },
      { title: 'Авария устранена', hint: 'Линию починили, подключения восстановлены.', see: 'Трасса снова обычная, красных меток нет.', view: () => '#/port/ORK-01-P01',
        calls: () => [{ tool: 'simulate_network_incident', args: { element_id: 'OLT-01/PON-01', action: 'clear' } }] },
      { title: 'Долг → блокировка', hint: 'Абонент кв. 24 не оплатил — биллинг блокирует. Порт и роутер остаются за ним.',
        see: 'Заказ ORD-0901: пометка «Коммерческая блокировка».', view: () => '#/order/ORD-0901',
        calls: (c) => [{ tool: 'submit_service_event', args: { event_id: `PULT-BLOCK-0901-${c.stamp}`, order_id: 'ORD-0901', type: 'commercial_block', source: 'billing-simulator' } }] },
      { title: 'Оплата → разблокировка', hint: 'Деньги пришли — блокировка снята.', see: 'Пометка блокировки исчезла.', view: () => '#/order/ORD-0901',
        calls: (c) => [{ tool: 'submit_service_event', args: { event_id: `PULT-UNBLOCK-0901-${c.stamp}`, order_id: 'ORD-0901', type: 'commercial_unblock', source: 'billing-simulator' } }] },
      { title: 'Замена сломанного роутера', hint: 'Роутер кв. 24 сломался — ставим новый со склада. Порт тот же, старый — на склад как неисправный.',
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
    place: () => 'ЖК «Береке», ул. Жастар, 12 · подъезд 2 · кв. 20 · роутер DAL-ONT-B020',
    goal: () => 'В атласе кв. 20 красная: интернета нет. Вместо выезда инсталлятора — удалённая проверка через ACS по TR‑069: выходит ли роутер на связь, отвечает ли пинг.',
    steps: [
      { title: 'Что видит ACS', hint: 'Смотрим последний Inform роутера. Был на связи 5 дней назад и пропал — значит, роутер жив, но обесточен. Если бы не выходил на связь ни разу — проблема в регистрации на OLT.',
        see: 'Паспорт роутера: «Не на связи», последний Inform 5 дн назад.', view: () => '#/ont/DAL-ONT-B020',
        calls: () => [{ tool: 'get_device_status', args: { ont_serial: 'DAL-ONT-B020' } }] },
      { title: 'Пинг с роутера', hint: 'ACS просит роутер самому пингануть 1.1.1.1 (Device.IP.Diagnostics.IPPing). Роутер молчит — команда не доставлена.',
        see: 'Паспорт роутера: в диагностике «Пинг 1.1.1.1 — ACS не достучался до роутера».', view: () => '#/ont/DAL-ONT-B020',
        calls: () => [{ tool: 'run_ping', args: { ont_serial: 'DAL-ONT-B020', host: '1.1.1.1' } }] },
      { title: 'Жилец включил питание', hint: 'Оператор позвонил жильцу: роутер был выключен из розетки. После включения роутер сам присылает в ACS Inform «1 BOOT».',
        see: 'Паспорт роутера: «На связи», последний Inform — только что.', view: () => '#/ont/DAL-ONT-B020',
        calls: () => [{ tool: 'simulate_device_inform', args: { ont_serial: 'DAL-ONT-B020', note: 'жилец включил питание' } }] },
      { title: 'Пинг ещё раз', hint: 'Теперь пинг проходит: 4 из 4, задержка в норме. Интернет у роутера есть — выезд не нужен.',
        see: 'Паспорт роутера: «Пинг 1.1.1.1 — получено 4 из 4».', view: () => '#/ont/DAL-ONT-B020',
        calls: () => [{ tool: 'run_ping', args: { ont_serial: 'DAL-ONT-B020', host: '1.1.1.1' } }] },
      { title: 'Квартира снова в сети', hint: 'Сеть подтверждает: линия кв. 20 снова работает на бесплатном 1 Мбит/с. Квартира уходит из «Требуют внимания».',
        see: 'Атлас: кв. 20 из красной стала фиолетовой «Free 1 Мбит»; в Диспетчерской её больше нет.', view: () => '#/port/ORK-05-P04',
        calls: () => [{ tool: 'simulate_activation', args: { ont_serial: 'DAL-ONT-B020', outcome: 'success' } }] },
    ],
  },
];

/* ───────── Квартиры: выбор, контекст сценария ───────── */

type UnitRow = { id: string; number: string; parent_id: string };
const HOUSE: Record<string, string> = { classic: 'LOC-B-ALTYN', developer: 'LOC-B-BEREKE' };
export const DEFAULT_APT: Record<string, string> = { classic: '34', developer: '12' };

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
  if (scenario === 'survey') {
    const a = db.prepare(`SELECT serving_box_id FROM addresses WHERE id = 'ADDR-02'`).get() as { serving_box_id: string | null } | undefined;
    return { unit: '', apt: '5', entrance: '1', house: 'Демо-ауыл, ул. Новая, 7', address: 'ADDR-02', box: a?.serving_box_id ?? '', order: 'ORD-1004', stamp };
  }
  if (scenario === 'year') {
    return { unit: '', apt: '24', entrance: '2', house: 'ЖК «Алтын Дала», ул. Абая, 25', address: 'ADDR-01', box: 'ORK-01', order: 'ORD-0901', stamp };
  }
  if (scenario === 'tr069') {
    return { unit: 'LOC-U-BEREKE-020', apt: '20', entrance: '2', house: 'ЖК «Береке», ул. Жастар, 12', address: 'ADDR-06', box: 'ORK-05',
      order: '', port: 'ORK-05-P04', ont: 'DAL-ONT-B020', serial: 'DAL-ONT-B020', stamp };
  }
  const opts = unitOptions(db, scenario);
  const def = opts.find((o) => o.apt === DEFAULT_APT[scenario]);
  const pick = (unitId && opts.find((o) => o.unit === unitId)) || def || opts.find((o) => o.ok) || opts[0];
  const u = db.prepare('SELECT * FROM locations WHERE id = ?').get(pick.unit) as { id: string; number: string; parent_id: string };
  const addr = db.prepare('SELECT id, serving_box_id FROM addresses WHERE location_id = ?').get(u.parent_id) as { id: string; serving_box_id: string };
  const house = (db.prepare(`SELECT full_name FROM locations WHERE id = (SELECT parent_id FROM locations WHERE id = ?)`).get(u.parent_id) as { full_name: string }).full_name;
  const ctx: RunCtx = { unit: u.id, apt: u.number, entrance: pick.entrance, house, address: addr.id, box: addr.serving_box_id, order: '', stamp };
  if (scenario === 'classic') {
    // ТЗ: кв. 34 — заказ ORD-1001. Если у квартиры уже есть новый заказ — работаем с ним, иначе новый номер.
    const existing = db.prepare(`SELECT id FROM orders WHERE unit_id = ? AND status = 'new' ORDER BY created_at LIMIT 1`).get(u.id) as { id: string } | undefined;
    ctx.order = existing?.id ?? `ORD-3${u.number.padStart(3, '0')}`;
  } else {
    const line = db.prepare('SELECT id, ont_serial FROM box_ports WHERE unit_id = ?').get(u.id) as { id: string; ont_serial: string } | undefined;
    ctx.port = line?.id; ctx.serial = line?.ont_serial;
    ctx.order = u.number === '12' ? 'ORD-1101' : `ORD-4${u.number.padStart(3, '0')}`;
    if (db.prepare('SELECT 1 FROM orders WHERE id = ?').get(ctx.order)) ctx.order = `ORD-4${u.number.padStart(3, '0')}-${stamp.slice(-3)}`;
  }
  return ctx;
}
