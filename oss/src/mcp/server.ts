#!/usr/bin/env node
/**
 * DALACOM · MCP-сервер «Технический учёт сети и терминального оборудования».
 * Транспорт: stdio. Все изменения состояния — только через эти инструменты (MCP-first).
 * Работает с той же базой SQLite и той же реализацией бизнес-правил, что и дашборд.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openDb, isEmpty } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { createService, type Ctx } from '../core/service.ts';
import { DomainError } from '../core/errors.ts';
import { ROLES, isRole, canUse, ownersOf, type RoleId } from '../core/roles.ts';

/** Роль этого подключения (в проде — по токену; в демо — DALACOM_MCP_ROLE). По умолчанию — администратор. */
const ROLE: RoleId = (() => { const r = process.env.DALACOM_MCP_ROLE ?? 'admin'; return isRole(r) ? r : 'admin'; })();

const db = openDb();
if (isEmpty(db)) resetDemo(db, { prune: true });
const svc = createService(db);
// Фоновые задачи: истечение резервов (TTL) и публикация outbox в шину. Безопасно при нескольких процессах (BEGIN IMMEDIATE).
const bg = setInterval(() => { try { svc.expireDue(); svc.publishOutbox(); } catch { /* повторим на следующем тике */ } }, 2000);
bg.unref();

const server = new McpServer(
  { name: 'dalacom-tech-accounting', title: 'DALACOM · Техучёт GPON и УТО', version: '2.0.0' },
  {
    instructions: [
      'Модуль технического учёта сети GPON и терминального оборудования (УТО) оператора DALACOM.',
      'Сценарий подключения: check_address → reserve_port → issue_terminal → confirm_installation → (результат активации от сетевого блока / simulate_activation) → get_order_status / get_terminal.',
      'Отмена до монтажа: release_reservation, затем confirm_terminal_return после фактического возврата ONT.',
      'Все операции идемпотентны: повтор не создаёт дублей; несовпадающие данные по тому же заказу возвращают конфликт с кодом и объяснением.',
      'Модель застройщика (ONT в каждой квартире): resolve_qr → register_order(unit_id) — линия закрепляется без выезда, Free 1 Мбит/с до оплаты; скорость меняет биллинг через submit_service_event(type=profile_change); отключение — submit_service_event(type=service_terminate): линия возвращается в Welcome 1 Мбит/с для следующего жильца.',
      'Адреса: find_location ищет по тексту, ID справочника или коду РКА; check_address принимает ADDR-…, LOC-… или РКА.',
      'Бронь порта (TMF716) действует ttl_minutes (по умолчанию 7 дней — настройка DALACOM_RESERVATION_DAYS) и снимается автоматически, если ONT не выдан.',
      'Каждое изменение публикуется событием TMF в шину (transactional outbox): get_event_feed читает топики по offset, как Kafka consumer.',
      'Демо-режим: активация выполняется симулятором, команды на оборудование не отправляются.',
    ].join('\n'),
  },
);

type Json = Record<string, unknown>;

/** Единая обёртка: успешный ответ — {ok:true,...}; отказ — isError + {ok:false,error:{code,message,details}}. */
function run(tool: string, fn: (ctx: Ctx) => Json) {
  // Исполнитель — имя MCP-клиента из рукопожатия initialize (агент, приложение инсталлятора и т.п.).
  const client = server.server.getClientVersion()?.name ?? 'unknown';
  const ctx: Ctx = { channel: 'mcp', tool, actor: ROLE === 'admin' ? `mcp:${client}` : `${ROLES[ROLE].name} (mcp:${client})` };
  try {
    if (!canUse(ROLE, tool)) {
      const owners = ownersOf(tool).map((r) => ROLES[r].name);
      throw new DomainError('FORBIDDEN', `Роль «${ROLES[ROLE].name}» не может вызывать ${tool}. Это делает: ${owners.join(', ') || 'администратор'}.`, { role: ROLE, tool, allowed_roles: ownersOf(tool) });
    }
    const result = { ok: true, ...fn(ctx) };
    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }], structuredContent: result };
  } catch (e) {
    const body = e instanceof DomainError ? e.toJSON() : { ok: false, error: { code: 'INTERNAL_ERROR', message: String((e as Error)?.message ?? e) } };
    return { content: [{ type: 'text' as const, text: JSON.stringify(body, null, 2) }], structuredContent: body as Json, isError: true };
  }
}

const orderId = z.string().min(1).describe('ID заказа из модуля заказов, например ORD-1001');
const addressId = z.string().min(1).describe('ID точки обслуживания (ADDR-MNS-027), ID из адресного справочника (LOC-…) или код РКА');
const ontSerial = z.string().min(1).describe('Серийный номер ONT, например DAL-ONT-003');
const installerId = z.string().min(1).describe('ID инсталлятора, например INST-01');

const RO = { readOnlyHint: true, openWorldHint: false } as const;
const RW = { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false } as const;

/* ───────── Основные инструменты (P0) ───────── */

server.registerTool('check_address', {
  title: 'Проверить техническую возможность',
  description: 'Проверяет техническую возможность подключения адреса: обслуживающая ОРК, число доступных портов и причина результата. '
    + 'feasibility: available | requires_check («Требуется проверка») | no_free_ports («Нет свободных портов»). '
    + 'Доступный порт = свободен + исправен + заведён в линию. Принимает ADDR-…, LOC-… (подъезд/квартира) или код РКА. '
    + 'connection_mode: new_port (классика) | preinstalled_line (дом застройщика: ONT уже в квартире). tmf.qualificationResult — как в TMF645. Отказы: ADDRESS_NOT_FOUND.',
  inputSchema: { address_id: addressId },
  annotations: RO,
}, ({ address_id }) => run('check_address', () => svc.checkAddress(address_id)));

server.registerTool('reserve_port', {
  title: 'Зарезервировать порт ОРК',
  description: 'Атомарно закрепляет за заказом один свободный порт обслуживающей ОРК — с наименьшим номером. Возвращает port_id и номер. '
    + 'Повтор по тому же заказу возвращает тот же порт (idempotent=true). При гонке за последний порт резерв получает только один заказ. '
    + 'Резерв со сроком (reserved_until); выдача ONT снимает срок. '
    + 'Отказы: ORDER_NOT_FOUND, ADDRESS_NOT_FOUND, ORDER_ADDRESS_MISMATCH, ORDER_CANCELLED, REQUIRES_CHECK, NO_FREE_PORTS, RESOURCE_NOT_AVAILABLE (оборудование заблокировано, выводится или отключено — TMF639), LINE_ALREADY_INSTALLED.',
  inputSchema: { order_id: orderId, address_id: z.string().min(1).describe('ID точки обслуживания, например ADDR-MNS-029'),
    ttl_minutes: z.number().int().min(1).max(43200).optional().describe('Срок брони в минутах, по умолчанию 10080 (7 дней, TMF716 reservationPeriod). По истечении порт освобождается, если ONT не выдан.') },
  annotations: RW,
}, ({ order_id, address_id, ttl_minutes }) => run('reserve_port', (ctx) => svc.reservePort(ctx, order_id, address_id, ttl_minutes)));

server.registerTool('get_terminal', {
  title: 'Карточка ONT по серийному номеру',
  description: 'Возвращает карточку терминала из реестра УТО: модель, статус, местонахождение, заказ, инсталлятор, адрес, ОРК и порт, '
    + 'а также историю перемещений (дата, действие, заказ). Отказы: TERMINAL_NOT_FOUND.',
  inputSchema: { ont_serial: ontSerial },
  annotations: RO,
}, ({ ont_serial }) => run('get_terminal', () => svc.getTerminal(ont_serial)));

server.registerTool('issue_terminal', {
  title: 'Выдать ONT инсталлятору',
  description: 'Выдаёт ONT со склада инсталлятору под заказ (статус «Выдан инсталлятору»). ONT должен быть в реестре и на складе; '
    + 'один ONT — только один действующий заказ. Повтор с теми же данными не создаёт вторую выдачу. '
    + 'Отказы: TERMINAL_NOT_FOUND, ORDER_NOT_FOUND, INSTALLER_NOT_FOUND, TERMINAL_UNAVAILABLE, ORDER_HAS_OTHER_TERMINAL, ORDER_CANCELLED, INSTALLATION_CONFIRMED, TERMINAL_KIND_NOT_SUPPORTED.',
  inputSchema: { ont_serial: ontSerial, order_id: orderId, installer_id: installerId, document_ref: z.string().optional().describe('Не нужно: основание — наряд WFM (TMF697) по заказу, подставляется само') },
  annotations: RW,
}, ({ ont_serial, order_id, installer_id, document_ref }) => run('issue_terminal', (ctx) => svc.issueTerminal(ctx, ont_serial, order_id, installer_id, document_ref)));

server.registerTool('confirm_installation', {
  title: 'Подтвердить монтаж',
  description: 'Подтверждает монтаж одной транзакцией: порт → «Занят», ONT → «Установлен», запись в историю, услуга → «Ожидает активации». '
    + 'Проверяет: порт зарезервирован за этим заказом, ONT выдан под этот же заказ, серийный номер есть в реестре. '
    + 'port_id: ORKSPN-MNS-1-3-P03 (также принимается «ORKSPN-MNS-1-3:3»). Повтор не создаёт вторую запись монтажа. '
    + 'Отказы: PORT_NOT_FOUND, PORT_NOT_RESERVED_FOR_ORDER, TERMINAL_NOT_FOUND, TERMINAL_ORDER_MISMATCH, INSTALLATION_CONFLICT, ORDER_CANCELLED.',
  inputSchema: { order_id: orderId, port_id: z.string().min(1).describe('ID порта шкафа, например ORKSPN-MNS-1-3-P03'), ont_serial: ontSerial,
    document_ref: z.string().optional().describe('Не нужно: основание — наряд WFM (TMF697) по заказу, подставляется само') },
  annotations: RW,
}, ({ order_id, port_id, ont_serial, document_ref }) => run('confirm_installation', (ctx) => svc.confirmInstallation(ctx, order_id, port_id, ont_serial, document_ref)));

server.registerTool('release_reservation', {
  title: 'Снять резерв (отмена до монтажа)',
  description: 'Снимает резерв порта при отмене заказа до монтажа; заказ → cancelled. Если ONT уже выдан, он переходит в «Ожидает возврата» '
    + 'и становится доступным только после confirm_terminal_return. После подтверждённого монтажа возвращает INSTALLATION_CONFIRMED. '
    + 'Отказы: ORDER_NOT_FOUND, INSTALLATION_CONFIRMED, NO_RESERVATION.',
  inputSchema: { order_id: orderId, reason: z.string().optional().describe('Причина отмены (необязательно)') },
  annotations: { ...RW, destructiveHint: true },
}, ({ order_id, reason }) => run('release_reservation', (ctx) => svc.releaseReservation(ctx, order_id, reason)));

server.registerTool('cancel_order', {
  title: 'Отменить заказ (каскад по модели оборудования)',
  description: 'Отмена заказа клиентом из CRM одним каскадом. До монтажа: бронь порта снимается, выданный инсталлятору ONT — «Ожидает возврата на склад», '
    + 'наряд и визит WFM отменяются. Линия уже закреплена (ONT застройщика в квартире или монтаж подтверждён): ONT остаётся по адресу, линия — в WELCOME-1M. '
    + 'Повтор по отменённому заказу идемпотентен. Отказ: ORDER_NOT_FOUND.',
  inputSchema: { order_id: orderId, reason: z.string().optional().describe('Причина отмены (необязательно)') },
  annotations: { ...RW, destructiveHint: true },
}, ({ order_id, reason }) => run('cancel_order', (ctx) => svc.cancelOrder(ctx, order_id, reason)));

server.registerTool('confirm_terminal_return', {
  title: 'Подтвердить возврат ONT на склад',
  description: 'Фиксирует фактическую приёмку выданного, но не установленного (или снятого при замене) ONT на склад. '
    + 'condition=ok → «На складе», доступен для выдачи; condition=faulty → «Неисправен». Запись в историю. '
    + 'Отказы: TERMINAL_NOT_FOUND, TERMINAL_INSTALLED, RETURN_CONFLICT.',
  inputSchema: { ont_serial: ontSerial, order_id: orderId, condition: z.enum(['ok', 'faulty']).optional().describe('Состояние при приёмке, по умолчанию ok'),
    warehouse_id: z.string().optional().describe('Склад приёмки; по умолчанию — склад, с которого устройство выдавалось') },
  annotations: RW,
}, ({ ont_serial, order_id, condition, warehouse_id }) => run('confirm_terminal_return', (ctx) => svc.confirmTerminalReturn(ctx, ont_serial, order_id, condition ?? 'ok', warehouse_id)));

server.registerTool('get_order_status', {
  title: 'Статус заказа',
  description: 'Возвращает три раздельных блока: network (ОРК, порт, состояние порта), terminal (ONT и его статус), service (статус услуги, источник: Симулятор/Стенд, причина ошибки), '
    + 'а также подтверждение монтажа обоими блоками и наложения «Simulate a year» (авария, коммерческая блокировка). Отказы: ORDER_NOT_FOUND.',
  inputSchema: { order_id: orderId },
  annotations: RO,
}, ({ order_id }) => run('get_order_status', () => svc.getOrderStatus(order_id)));

/* ───────── Активация: события сетевого блока и симулятор ───────── */

server.registerTool('submit_activation_result', {
  title: 'Принять результат активации (сетевой блок)',
  description: 'Приём события сетевой активации: event_id, ont_serial (обязателен), order_id (если есть), status (active|failed), source (simulator|stand), occurred_at (ISO-8601), reason. '
    + 'ONT должен совпадать с установленным на линии (ONT_MISMATCH), событие не может быть раньше монтажа или замены ONT (EVENT_BEFORE_INSTALLATION). '
    + 'Повтор с тем же event_id не меняет состояние (duplicate=true); тот же event_id с другими данными → EVENT_CONFLICT. '
    + 'Ошибка активации не освобождает порт и не снимает ONT. Отказы: ORDER_NOT_FOUND, NOT_INSTALLED, ONT_MISMATCH, EVENT_BEFORE_INSTALLATION, EVENT_CONFLICT, VALIDATION_ERROR.',
  inputSchema: {
    event_id: z.string().min(1), ont_serial: ontSerial, order_id: orderId.optional(), status: z.enum(['active', 'failed']), source: z.enum(['simulator', 'stand']),
    occurred_at: z.string().describe('Время события, ISO-8601'), reason: z.string().nullish().describe('Причина ошибки (для failed), null для active'),
  },
  annotations: RW,
}, (ev) => run('submit_activation_result', (ctx) => svc.submitActivationResult(ctx, ev)));

server.registerTool('simulate_activation', {
  title: 'Симулятор сетевой активации',
  description: 'ДЕМО: формирует событие активации от источника «Симулятор» и передаёт его в тот же обработчик, что и submit_activation_result. '
    + 'outcome=success → «Активна», failure → «Ошибка активации» (порт остаётся занятым, ONT — установленным). Команды на оборудование не отправляются.',
  inputSchema: { order_id: orderId.optional(), ont_serial: ontSerial.optional().describe('Для линии застройщика без заказа'), outcome: z.enum(['success', 'failure']), reason: z.string().optional() },
  annotations: { ...RW, idempotentHint: false },
}, ({ order_id, ont_serial, outcome, reason }) => run('simulate_activation', (ctx) => svc.simulateActivation(ctx, { order_id, ont_serial }, outcome, reason)));

/* ───────── Интеграция и справочные ───────── */

server.registerTool('register_order', {
  title: 'Принять заказ из модуля заказов',
  description: 'Адаптер интеграции: регистрирует в техучёте заказ модуля заказов. Адрес: address_id (+ apartment) или помещение из справочника unit_id / rka_id; частный дом — одно помещение. '
    + 'Если в помещении уже стоит ONT, заказ сразу закрепляется за готовой линией (status=installed, no_truck_roll=true, профиль Free 1 Мбит/с до оплаты). '
    + 'Идемпотентно; тот же order_id на другой адрес → ORDER_ALREADY_EXISTS; линия уже за другим заказом → UNIT_OCCUPIED.',
  inputSchema: { order_id: orderId, address_id: z.string().optional().describe('ID точки обслуживания, например ADDR-MNS-029'),
    unit_id: z.string().optional().describe('ID помещения из справочника: квартира LOC-U-MNS146-012 или частный дом LOC-B-MNS-…'), rka_id: z.string().optional().describe('Код РКА квартиры'),
    apartment: z.string().optional().describe('Номер квартиры'), customer: z.string().optional(), tariff: z.string().optional() },
  annotations: RW,
}, (a) => run('register_order', (ctx) => svc.registerOrder(ctx, a)));

server.registerTool('list_terminals', {
  title: 'Реестр терминального оборудования',
  description: 'Список устройств УТО с фильтрами. kind: ONT | WIFI_ROUTER | MESH. status: in_stock | issued | installed | return_pending | removed | faulty.',
  inputSchema: {
    status: z.enum(['in_stock', 'issued', 'installed', 'return_pending', 'removed', 'faulty']).optional(),
    kind: z.enum(['ONT', 'WIFI_ROUTER', 'MESH']).optional(),
  },
  annotations: RO,
}, (f) => run('list_terminals', () => ({ terminals: svc.listTerminals(f) })));

/* ───────── P1: замена ONT и «Simulate a year» ───────── */

server.registerTool('replace_terminal', {
  title: 'Заменить ONT (линия сохраняется)',
  description: 'P1. Замена установленного ONT на новый со склада на том же порту. Старый → «Снят, ожидает приёмки» (затем confirm_terminal_return), '
    + 'новый → «Установлен». История пишется обоим устройствам. Услуга → «Ожидает активации».',
  inputSchema: { order_id: orderId, old_serial: ontSerial, new_serial: ontSerial, installer_id: installerId },
  annotations: RW,
}, ({ order_id, old_serial, new_serial, installer_id }) => run('replace_terminal', (ctx) => svc.replaceTerminal(ctx, order_id, old_serial, new_serial, installer_id)));

server.registerTool('simulate_network_incident', {
  title: 'Имитация сетевой аварии',
  description: 'P1 / Simulate a year. Начинает (start) или устраняет (clear) имитацию аварии на элементе: OLT-MNS, OLT-MNS/PON-1 (или PON-1), SPL-MNS-1-3, ORKSPN-MNS-1-3. '
    + 'Возвращает затронутые подключения. Физическая привязка портов и ONT НЕ меняется.',
  inputSchema: { element_id: z.string().min(1), action: z.enum(['start', 'clear']), note: z.string().optional() },
  annotations: RW,
}, ({ element_id, action, note }) => run('simulate_network_incident', (ctx) => svc.simulateNetworkIncident(ctx, element_id, action, note)));

server.registerTool('submit_service_event', {
  title: 'Событие биллинга (блокировка, скорость, отключение)',
  description: 'P1 / Simulate a year. Приём события соседнего модуля биллинга: commercial_block | commercial_unblock. '
    + 'profile_change + profile_id (WELCOME-1M | BB-100 | BB-300 | BB-500) — смена скорости после оплаты, возврат на Free 1 Мбит/с при окончании предоплаты или Hold '
    + '(на Hold линия остаётся на 1 Мбит/с, ONT за абонентом); профиль не может превышать возможности ONT по каталогу (PROFILE_EXCEEDS_ONT). '
    + 'service_terminate + reason (CUSTOMER_REQUEST | NON_PAYMENT | TENANT_CHANGE | HOLD_EXPIRED | RELOCATION) — отключение без выезда: услуга абонента terminated, '
    + 'линия возвращается в Welcome 1 Мбит/с для следующего жильца (порт не освобождается, ONT остаётся в помещении), Wi-Fi сбрасывается на наклейку через ACS; '
    + 'ONT не на связи → сброс при следующем Inform, до этого новый онбординг на нём отклоняется (WIFI_RESET_PENDING). '
    + 'wifi_config + ssid + password — имя и пароль Wi-Fi абонента на ONT через ACS (TR-069 SetParameterValues): пароль не хранится (только отпечаток для идемпотентности); '
    + 'ONT не на связи или авария на ветке → ONT_OFFLINE, ничего не применено. '
    + 'Правила задолженности принадлежат биллингу; техучёт применяет профиль и показывает наложение. Идемпотентно по event_id.',
  inputSchema: { event_id: z.string().min(1), order_id: orderId, type: z.enum(['commercial_block', 'commercial_unblock', 'profile_change', 'service_terminate', 'wifi_config']),
    ssid: z.string().max(32).optional().describe('Для wifi_config: имя сети, 1–32 символа'),
    password: z.string().max(63).optional().describe('Для wifi_config: пароль 8–63 символа; не сохраняется'),
    profile_id: z.string().optional().describe('Для profile_change: ID профиля из каталога'),
    reason: z.enum(['CUSTOMER_REQUEST', 'NON_PAYMENT', 'TENANT_CHANGE', 'HOLD_EXPIRED', 'RELOCATION']).optional().describe('Для service_terminate: причина отключения (по умолчанию CUSTOMER_REQUEST)'),
    source: z.string().nullish(), occurred_at: z.string().nullish() },
  annotations: RW,
}, (ev) => run('submit_service_event', (ctx) => svc.submitServiceEvent(ctx, ev)));

/* ───────── Адреса, QR, каталог, шина событий ───────── */

server.registerTool('find_location', {
  title: 'Найти адрес в эталонном справочнике',
  description: 'Поиск в адресном справочнике (TMF673): по тексту («Жастар 12 кв 7»), по ID (LOC-…) или по коду РКА. '
    + 'Возвращает иерархию регион → нас. пункт → улица → дом → подъезд → квартира, код РКА, геоданные с источником и точностью, '
    + 'точку обслуживания (ADDR-…) и, для квартиры, состояние линии (порт, ONT, профиль скорости).',
  inputSchema: { query: z.string().optional(), rka_id: z.string().optional(), location_id: z.string().optional(), limit: z.number().int().min(1).max(50).optional() },
  annotations: RO,
}, (a) => run('find_location', () => svc.findLocation(a)));

server.registerTool('resolve_qr', {
  title: 'Распознать QR на ONT',
  description: 'Житель или инсталлятор сканирует QR-наклейку на ONT («DALACOM:ONT:<серийный номер>» или просто серийный номер). '
    + 'Возвращает устройство, квартиру с кодом РКА, линию (ОРК, порт, line-id для BNG), текущий профиль скорости и можно ли оформить абонента (can_register). Отказы: TERMINAL_NOT_FOUND.',
  inputSchema: { qr: z.string().min(1).describe('Содержимое QR или серийный номер ONT') },
  annotations: RO,
}, ({ qr }) => run('resolve_qr', () => svc.resolveQr(qr)));

server.registerTool('get_catalog', {
  title: 'Каталог ресурсов и профилей',
  description: 'Каталог (TMF634): спецификации ОРК, сплиттеров, ONT и CPE с характеристиками и числом экземпляров; профили скорости для BNG (Free 1 Мбит/с и тарифные).',
  inputSchema: {},
  annotations: RO,
}, () => run('get_catalog', () => svc.getCatalog()));

server.registerTool('get_event_feed', {
  title: 'Читать шину событий (как Kafka consumer)',
  description: 'Чтение событий TMF, опубликованных модулем через transactional outbox. Топики: dalacom.resource.reservation (TMF685), dalacom.resource.inventory (TMF639), '
    + 'dalacom.service.inventory (TMF638), dalacom.resource.alarm (TMF642). С group_id чтение начинается с подтверждённого offset группы; commit=true фиксирует прочитанное. '
    + 'Так соседние системы держат локальную копию данных и не делают синхронных запросов.',
  inputSchema: { topic: z.string().optional(), from_offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional(),
    group_id: z.string().optional().describe('Consumer group: billing, crm, self-care-app, noc …'), commit: z.boolean().optional() },
  annotations: RO,
}, (a) => run('get_event_feed', () => { svc.publishOutbox(); return svc.getEventFeed(a); }));

server.registerTool('set_geo_location', {
  title: 'Поставить точку на карте (координаты объекта)',
  description: 'TMF675: сохраняет координаты дома (building, ID из справочника LOC-B-…), ОРК (box), OLT (olt) или коммутатора (switch). '
    + 'source: map — точка поставлена на карте вручную; gps — с телефона на месте (accuracy_m — точность GPS); survey — по обследованию. '
    + 'Координаты проверяются на попадание в Казахстан (защита от перепутанных широты и долготы). Предыдущая точка сохраняется в истории, '
    + 'в ответе — на сколько метров сдвинули. Отказы: VALIDATION_ERROR, ADDRESS_NOT_FOUND, ELEMENT_NOT_FOUND.',
  inputSchema: { object_type: z.enum(['building', 'box', 'olt', 'switch']), object_id: z.string().min(1), lat: z.number(), lon: z.number(),
    source: z.enum(['map', 'gps', 'survey']).optional(), accuracy_m: z.number().nonnegative().optional() },
  annotations: RW,
}, (a) => run('set_geo_location', (ctx) => svc.setGeoLocation(ctx, a)));

server.registerTool('confirm_survey', {
  title: 'Подтвердить обследование адреса',
  description: 'Для адреса со статусом «Требуется проверка»: техник был на месте и подтверждает подключение. Если шкаф адреса известен по исполнительной схеме, '
    + 'обследование подтверждает его (новая сеть не создаётся; можно передать координаты lat/lon, accuracy_m с GPS). '
    + 'Если шкафа нет и на схеме — указываются число квартир (apartments), этажность (floors), сплиттер ОРК (splitter_ratio — только 1x8: ОРК 1×8) и сколько портов ОРК заводится в линию (lit_ports, до 8); '
    + 'система создаёт цепочку учёта: свободный PON-порт OLT → сплиттер → ОРК 1×8 дома → 8 портов; подъезд и квартиры в адресном справочнике (источник: обследование); '
    + 'привязывает заказы адреса к квартирам. После этого check_address возвращает «Техническая возможность есть», и заказ подключается обычным путём (reserve_port …). '
    + 'Повтор для уже обследованного адреса ничего не создаёт (idempotent). Отказы: ADDRESS_NOT_FOUND, VALIDATION_ERROR.',
  inputSchema: { address_id: z.string().min(1).describe('Точка обслуживания, например ADDR-MNS-001'), apartments: z.number().int().min(1).max(200).optional(),
    floors: z.number().int().min(1).max(40).optional(), splitter_ratio: z.enum(['1x4', '1x8', '1x16']).optional(), lit_ports: z.number().int().min(1).max(18).optional(),
    lat: z.number().optional(), lon: z.number().optional(), accuracy_m: z.number().nonnegative().optional(), rka_id: z.string().optional(), note: z.string().optional() },
  annotations: RW,
}, (a) => run('confirm_survey', (ctx) => svc.confirmSurvey(ctx, a)));

/* ───────── TR-069 (CWMP): удалённое управление роутером через ACS. Демо — симулятор ACS ───────── */

server.registerTool('get_device_status', {
  title: 'Состояние роутера в ACS (TR-069)',
  description: 'Что ACS знает о роутере: на связи ли он (по последнему Inform), когда выходил на связь, модель, прошивка, время работы, '
    + 'оптический сигнал Rx/Tx (дБм; порог −27), WAN IP, последние диагностики. state: online | weak_signal | offline (был на связи, пропал — обычно питание) | '
    + 'never (ни разу не выходил — регистрация на OLT) | not_managed (не установлен). Только чтение.',
  inputSchema: { ont_serial: ontSerial },
  annotations: RO,
}, ({ ont_serial }) => run('get_device_status', () => svc.deviceStatus(ont_serial)));

server.registerTool('run_ping', {
  title: 'Пинг с роутера абонента (IP Ping Diagnostics)',
  description: 'ACS просит роутер абонента самому отправить пинг (TR-181 Device.IP.Diagnostics.IPPing) и возвращает результат: отправлено/получено, задержка. '
    + 'Если роутер не на связи — команда не доставляется (delivered=false) и объясняется почему. Права: инженер техучёта, сетевой блок. '
    + 'Отказы: DEVICE_NOT_MANAGED (роутер не установлен), VALIDATION_ERROR (host — IP или домен; count 1–20).',
  inputSchema: { ont_serial: ontSerial, host: z.string().optional().describe('Куда пинговать: IP или домен, по умолчанию 1.1.1.1'), count: z.number().int().min(1).max(20).optional() },
  annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
}, (a) => run('run_ping', (ctx) => svc.runPing(ctx, a)));

server.registerTool('reboot_device', {
  title: 'Перезагрузить роутер через ACS',
  description: 'RPC Reboot по TR-069. Роутер перезагружается и присылает Inform «1 BOOT, M Reboot». Только для роутера на связи (иначе DEVICE_OFFLINE). '
    + 'Права: инженер техучёта, сетевой блок.',
  inputSchema: { ont_serial: ontSerial },
  annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false },
}, ({ ont_serial }) => run('reboot_device', (ctx) => svc.rebootDevice(ctx, { ont_serial })));

server.registerTool('simulate_device_inform', {
  title: 'Симулятор: роутер вышел на связь',
  description: 'Демо. Имитирует Inform «1 BOOT»: в квартире включили питание, и роутер снова на связи с ACS. Для роутера, пропавшего из-за аварии сети, '
    + 'сначала устраните аварию (simulate_network_incident clear). Права: сетевой блок.',
  inputSchema: { ont_serial: ontSerial, note: z.string().optional().describe('Что произошло, например «жилец включил питание»') },
  annotations: RW,
}, (a) => run('simulate_device_inform', (ctx) => svc.simulateDeviceInform(ctx, a)));

/* ───────── Промпт для ИИ-агента ───────── */

server.registerPrompt('connect_subscriber', {
  title: 'Подключить абонента GPON',
  description: 'Пошаговый сценарий подключения абонента через инструменты техучёта и УТО',
  argsSchema: { order_id: z.string(), address_id: z.string(), ont_serial: z.string(), installer_id: z.string() },
}, ({ order_id, address_id, ont_serial, installer_id }) => ({
  messages: [{
    role: 'user',
    content: {
      type: 'text',
      text: `Подключи заказ ${order_id} по адресу ${address_id}: 1) check_address; 2) если есть доступные порты — reserve_port; `
        + `3) issue_terminal ${ont_serial} инсталлятору ${installer_id}; 4) confirm_installation с полученным port_id; `
        + `5) дождись результата активации (в демо — simulate_activation outcome=success); 6) покажи get_order_status и историю get_terminal. `
        + 'На каждом шаге сообщай результат кратко, при отказе объясни код ошибки.',
    },
  }],
}));

const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write('[dalacom-mcp] сервер запущен (stdio)\n');

const shutdown = () => { clearInterval(bg); try { db.close(); } catch { /* noop */ } process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);
