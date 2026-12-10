# Инструменты MCP — контракт

Сервер: `dalacom-tech-accounting`, транспорт **stdio**. Запуск: `npm run mcp` (или `node --import tsx src/mcp/server.ts`).

Каждый ответ — JSON в `structuredContent` и в текстовом блоке.

- Успех: `{ "ok": true, ... }`.
- Отказ: `isError: true` и `{ "ok": false, "error": { "code", "message", "details" } }`. `message` — понятное объяснение на русском, `code` — стабильный код для автоматической обработки.

**Идемпотентность.** Повтор с теми же данными возвращает `idempotent: true` (или `duplicate: true` для событий) и не создаёт второй резерв, выдачу, монтаж или запись в журнале. Тот же заказ с несовпадающими данными возвращает конфликт с кодом.

**Нормализация.** Регистр ID и серийных номеров не важен. `port_id` принимается в виде `ORK-01-P03`, `ОРК-01-P03`, `ОРК-01:3` или `ORK-01/3`.

---

## Основные (P0)

### `check_address(address_id)`
Проверяет техническую возможность подключения. Только чтение.

| Поле ответа | Описание |
|---|---|
| `feasibility` | `available` · `requires_check` · `no_free_ports` |
| `label` | «Техническая возможность есть» · «Требуется проверка» · «Нет свободных портов» |
| `available_ports` | число портов, доступных для подключения |
| `reason` | причина результата |
| `box`, `path` | обслуживающая ОРК и трасса `OLT-01 PON-01 → ОРШ-01 → SPL-01 (1×4) → ОРК-01` |
| `counts` | `physical`, `lit`, `available`, `reserved`, `occupied`, `not_lit`, `faulty` |
| `available_port_numbers` | номера доступных портов, например `[3, 4]` |
| `warning` | есть, если на трассе активная авария |

Порт доступен для подключения, если он **свободен**, **исправен** и **заведён в линию** (подключён к выходу сплиттера).
Отказы: `ADDRESS_NOT_FOUND`.

### `reserve_port(order_id, address_id)`
Атомарно закрепляет за заказом свободный порт с наименьшим номером. Используется `BEGIN IMMEDIATE`, поэтому при гонке за последний порт резерв получает только один заказ, даже если запросы приходят из разных процессов.

Ответ: `port_id`, `port_number`, `box_id`, `box_name`, `splitter_output`, `port_state`, `available_ports` (после резерва), `idempotent`.
Отказы: `ORDER_NOT_FOUND`, `ADDRESS_NOT_FOUND`, `ORDER_ADDRESS_MISMATCH`, `ORDER_CANCELLED`, `REQUIRES_CHECK`, `NO_FREE_PORTS`.

### `get_terminal(ont_serial)`
Карточка устройства из УТО: `serial`, `kind`, `model`, `status`, `status_label`, `location { kind: warehouse|installer|port, text }`, `order_id`, `installer`, `address`, `box`, `port`. В `history[]` — все перемещения: `at`, `action`, `to_status_label`, `order_id`, `installer_name`, `box_name`, `port_number`, `note`.
Отказы: `TERMINAL_NOT_FOUND`.

### `issue_terminal(ont_serial, order_id, installer_id)`
Переводит ONT из статуса «На складе» в «Выдан инсталлятору» и закрепляет его за заказом и инсталлятором.

Отказы:
- `TERMINAL_NOT_FOUND` — устройства нет в реестре;
- `TERMINAL_UNAVAILABLE` — устройство не на складе, закреплено за другим заказом или повтор пришёл с другим инсталлятором;
- `ORDER_HAS_OTHER_TERMINAL` — под заказ уже выдан другой ONT;
- `ORDER_CANCELLED`, `INSTALLATION_CONFIRMED`;
- `TERMINAL_KIND_NOT_SUPPORTED` — в первом релизе под подключение выдаётся только ONT;
- `ORDER_NOT_FOUND`, `INSTALLER_NOT_FOUND`.

### `confirm_installation(order_id, port_id, ont_serial)`
Одной транзакцией:
1. порт переходит в «Занят»;
2. ONT переходит в «Установлен» и привязывается к адресу и порту;
3. в историю ONT пишется запись о монтаже;
4. услуга получает статус «Ожидает активации»;
5. событие записывается в журнал.

Проверки:
- порт зарезервирован за этим заказом;
- ONT выдан под этот же заказ;
- серийный номер есть в реестре.

Ответ: `confirmations { network_inventory, terminal_registry }`, статусы порта, ONT и услуги.
Отказы: `PORT_NOT_FOUND`, `PORT_NOT_RESERVED_FOR_ORDER`, `TERMINAL_NOT_FOUND`, `TERMINAL_ORDER_MISMATCH`, `INSTALLATION_CONFLICT` (повтор с другим портом или ONT), `ORDER_CANCELLED`.

### `release_reservation(order_id, reason?)`
Отмена заказа до монтажа:
- резерв порта снимается, порт снова «Свободен»;
- заказ переходит в `cancelled`;
- если ONT уже выдан, он переходит в «Ожидает возврата на склад» и **не** становится доступным, пока возврат не подтверждён.

После подтверждённого монтажа возвращает `INSTALLATION_CONFIRMED` с объяснением. Повторная отмена возвращает `idempotent: true`.
Отказы: `ORDER_NOT_FOUND`, `INSTALLATION_CONFIRMED`, `NO_RESERVATION`.

### `confirm_terminal_return(ont_serial, order_id, condition?)`
Фиксирует фактическую приёмку на склад выданного, но не установленного ONT, а также ONT, снятого при замене.
- `condition = ok` (по умолчанию): статус «На складе», устройство доступно для выдачи.
- `condition = faulty`: статус «Неисправен».

Отказы: `TERMINAL_INSTALLED`, `RETURN_CONFLICT` (устройство числится за другим заказом), `TERMINAL_NOT_FOUND`.

### `get_order_status(order_id)`
Три раздельных блока:
- `network` — ОРК, порт, выход сплиттера, состояние порта;
- `terminal` — ONT, его статус и местонахождение;
- `service` — статус услуги, `source` (`simulator`/`stand`), `reason`, `event_id`, `overlays[]` (авария, коммерческая блокировка).

Дополнительно:
- `installation.network_inventory_confirmed` и `installation.terminal_registry_confirmed`;
- `journey` — этапы подключения.
- `work` — рабочая очередь диспетчера:
  - `queue`: `attention` | `in_progress` | `done`;
  - `reason`: например `address_unverified`, `activation_failed`, `return_pending`;
  - `owner`: `tech_accounting` | `warehouse` | `installer` | `network` | `billing`;
  - `next_step`;
  - подписи на русском `*_label`;
- `last_change_at` — время последнего события по заказу.

---

## Активация

### `submit_activation_result(event_id, ont_serial, order_id?, status, source, occurred_at, reason?)`
Формат события от сетевого блока. Тот же контракт доступен по HTTP: `POST /api/integration/activation-events`, только с токеном сетевого блока.

```json
{ "event_id": "NET-7781", "ont_serial": "DAL-ONT-003", "order_id": "ORD-1001", "status": "active",
  "source": "stand", "occurred_at": "2026-12-02T09:15:00Z", "reason": null }
```

Правила:
- `ont_serial` **обязателен**: результат относится к конкретному устройству. `order_id` можно не передавать, например для линии застройщика без абонента;
- ONT в событии должен совпадать с установленным на линии, иначе `ONT_MISMATCH` (так отсекается событие, отправленное до замены ONT);
- событие раньше монтажа или замены ONT отклоняется: `EVENT_BEFORE_INSTALLATION`;
- результат принимается только после подтверждённого монтажа (`NOT_INSTALLED`);
- повтор того же `event_id` возвращает `duplicate: true`, состояние не меняется;
- тот же `event_id` с другими данными возвращает `EVENT_CONFLICT`;
- событие после монтажа, но старше уже применённого, сохраняется и не применяется (`stale: true`);
- ошибка активации **не** освобождает порт и **не** снимает ONT;
- по HTTP источник всегда `stand`: он определяется токеном, а не телом запроса.

### `simulate_activation(order_id? | ont_serial?, outcome, reason?)`
Только для демо. Формирует событие с `source = simulator` и передаёт его в тот же обработчик, что и `submit_activation_result`. На оборудование ничего не отправляется.

---

## Адреса, QR, каталог (v2)

### `find_location(query? | rka_id? | location_id?, limit?)`
Поиск в эталонном адресном справочнике (TMF673). Текст ищется по словам, номера дома и квартиры сравниваются целиком: «Жастар 12 кв 7» находит только кв. 7.
Ответ: `id`, `level` (`region` · `locality` · `street` · `building` · `entrance` · `unit`), `full_name`, `rka_id`, `origin` (`rka` · `survey` · `manual`), `geo` (`lat`, `lon`, `source`, `accuracy_m`, `measured_at`, `status`), `path` до региона, `service_point` (`ADDR-…`), для квартиры — `line` (порт, ONT, профиль скорости, `line_id`).

### `resolve_qr(qr)`
QR-наклейка ONT: `DALACOM:ONT:<серийный номер>` или просто серийный номер. Возвращает устройство и спецификацию, квартиру с РКА, линию (ОРК, порт, `line_id` для BNG, профиль), собственность (`operator` · `installment` · `subscriber`), `can_register` и подсказку следующего шага.

### `get_catalog()`
Каталог ресурсов (TMF634): спецификации с характеристиками и числом экземпляров; профили скорости `WELCOME-1M` · `BB-100` · `BB-300` · `BB-500`.

### Изменения в существующих инструментах
| Инструмент | Что добавлено |
|---|---|
| `check_address(address_id)` | Принимает `ADDR-…`, `LOC-…` (подъезд или квартира) или код РКА. Новые поля: `unit`, `connection_mode` (`new_port` · `preinstalled_line`), `lines`, `coverage` (квартиры / порты в линии), `tmf.qualificationResult` |
| `reserve_port(order_id, address_id, ttl_minutes?)` | Срок резерва, по умолчанию 4320 мин (72 ч). В ответе `reserved_until`. Выдача ONT снимает срок. Отказ `LINE_ALREADY_INSTALLED`, если в квартиру уже проложена линия |
| `register_order(order_id, address_id? \| unit_id? \| rka_id?, apartment?, customer?, tariff?)` | Квартира из справочника. Если в квартире стоит ONT застройщика, заказ сразу закрепляется за линией: `status: installed`, `no_truck_roll: true`, профиль Free 1 Мбит/с до оплаты. Отказ `UNIT_OCCUPIED`, если линия уже за другим заказом |
| `issue_terminal(…, document_ref?)`, `confirm_installation(…, document_ref?)` | Основание (наряд, акт) записывается в историю ONT вместе с исполнителем (`actor` = имя MCP-клиента) |
| `confirm_terminal_return(…, warehouse_id?)` | Склад приёмки; по умолчанию склад, с которого выдавалось устройство |
| `get_order_status(order_id)` | `unit` (РКА, этаж), `network.reserved_until`, `network.line_id`, `service.profile`, `terminal.ownership`, `no_truck_roll`, следующий шаг `await_payment` |

### `set_geo_location(object_type, object_id, lat, lon, source?, accuracy_m?)`
Координаты объекта на карте (TMF675). `object_type`: `building` (ID дома из справочника, `LOC-B-…`) · `box` (ОРК) · `olt` · `switch` (коммутатор).
`source`: `map` — точка поставлена на карте · `gps` — с телефона на месте (`accuracy_m` — точность GPS) · `survey` — по обследованию.
Точка вне Казахстана отклоняется (`VALIDATION_ERROR`, защита от перепутанных широты и долготы). Прежняя точка остаётся в истории, в ответе `moved_m` — сдвиг в метрах. У дома точка переносится на его подъезды, квартиры и точки обслуживания. Событие `GeographicLocationAttributeValueChangeEvent` уходит в шину.
Раздел дашборда «Карта» сохраняет точки через этот же инструмент (`POST /api/geo` → MCP).

### `confirm_survey(address_id, apartments?, floors?, splitter_ratio?, lit_ports?, lat?, lon?, accuracy_m?, rka_id?, note?)`
Обследование адреса со статусом «Требуется проверка». Техник подтверждает координаты, число квартир, сплиттер (`1x4` · `1x8` · `1x16`) и сколько портов ОРК заводится в линию. Система создаёт цепочку учёта: свободный PON-порт OLT → сплиттер → ОРК на 18 портов; подъезд и квартиры в справочнике (источник «обследование»); привязывает заказы адреса к квартирам. Дальше `check_address` → «Техническая возможность есть», заказ подключается обычным путём. Повтор для обследованного адреса — `idempotent: true`. В пульте — сценарий «Новый адрес».

## Шина событий (v2)

### `get_event_feed(topic?, from_offset?, limit?, group_id?, commit?)`
Чтение событий TMF, опубликованных через transactional outbox. Работает как Kafka consumer: с `group_id` чтение начинается с подтверждённого offset группы, `commit: true` фиксирует прочитанное.

| Топик | Open API | Типы событий |
|---|---|---|
| `dalacom.resource.reservation` | TMF685 | `ResourceReservationCreateEvent`, `ResourceReservationStateChangeEvent` |
| `dalacom.resource.inventory` | TMF639 | `ResourceStateChangeEvent`, `ResourceAttributeValueChangeEvent` |
| `dalacom.service.inventory` | TMF638 | `ServiceStateChangeEvent`, `ServiceAttributeValueChangeEvent` |
| `dalacom.resource.alarm` | TMF642 | `AlarmCreateEvent`, `AlarmStateChangeEvent` |

---

## Интеграция и справочные

| Инструмент | Назначение |
|---|---|
| `register_order(…)` | Адаптер для модуля заказов (см. выше). Идемпотентен; тот же ID на другой адрес возвращает `ORDER_ALREADY_EXISTS` |
| `list_terminals(status?, kind?)` | Реестр УТО. `kind`: `ONT` · `WIFI_ROUTER` · `MESH` |

## P1 · «Simulate a year» и биллинг

| Инструмент | Назначение |
|---|---|
| `replace_terminal(order_id, old_serial, new_serial, installer_id)` | Замена ONT на том же порту. Старый ONT получает статус «Снят, ожидает приёмки», дальше `confirm_terminal_return`. Услуга переходит в «Ожидает активации»; события, отправленные до замены, к новому ONT не применяются |
| `simulate_network_incident(element_id, start\|clear)` | Имитация аварии на `OLT-01`, `OLT-01/PON-01` (или `PON-01`), `ORSH-01`, `SPL-01`, `ORK-01`. Возвращает затронутые подключения; физическая привязка не меняется |
| `submit_service_event(event_id, order_id, type, profile_id?, reason?)` | Событие от биллинга. `commercial_block` / `commercial_unblock` — наложение на статус услуги. `profile_change` + `profile_id` — смена скорости после оплаты, возврат на Free 1 Мбит/с при окончании предоплаты или Hold. Профиль выше возможностей ONT отклоняется: `PROFILE_EXCEEDS_ONT`. `service_terminate` + `reason` — отключение: линия в Welcome 1 Мбит/с для следующего жильца, Wi-Fi на наклейку; ONT не на связи → `WIFI_RESET_PENDING` для нового онбординга до Inform |

## HTTP (дашборд, соседние системы, команды)

Все `GET` только читают данные. Изменения через HTTP принимаются только как события командных сервисов и только с токеном системы: `Authorization: Bearer <токен>`.

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/snapshot` | Полный снимок для дашборда |
| GET | `/api/stream` | SSE: `event: version` при любом изменении базы, включая изменения из процесса MCP |
| GET | `/api/orders/:id`, `/api/terminals/:serial`, `/api/addresses/:id/check` | Чтение |
| GET | `/api/locations?q=…&rka=…&id=…`, `/api/qr/:payload`, `/api/catalog` | Справочник адресов, QR, каталог |
| GET | `/api/bus`, `/api/bus/:topic?from=&group=&commit=true` | Шина событий: статистика и чтение топика |
| GET | `/tmf-api/geographicAddressManagement/v4/geographicAddress[/:id]?rkaId=&q=` | TMF673 |
| GET | `/tmf-api/resourceInventoryManagement/v5/resource/:id` | TMF639 v5.0.0: порт (`ORK-01-P03`), ONT, OLT, PON-порт, коммутатор, сплиттер, ОРК, опора, колодец, муфта, участок кабеля |
| GET | `/tmf-api/geographicLocation/v4/geographicLocation/:id` | TMF675 v4.0.0: `GEO-<id объекта>` → GeoJsonPoint / GeoJsonLineString |
| GET | `/tmf-api/resourceCatalog/v5/resourceSpecification[/:id]` | TMF634 v5.0.0: `PhysicalResourceSpecification`, характеристики — `CharacteristicSpecification` |
| POST | `/tmf-api/serviceQualificationManagement/v5/checkServiceQualification` | TMF645 v5.0.0: адрес в `serviceQualificationItem[].service.place[].place.id` (ADDR-…, LOC-… или РКА); ответ `state: done`, `qualificationResult: qualified / unqualified`, причина — `eligibilityResultReason` |
| GET | `/tmf-api/serviceQualificationManagement/v5/checkServiceQualification/:id` | TMF645: повторное чтение проверки (пересчёт по текущему состоянию) |
| POST | `/api/integration/activation-events` | Событие сетевой активации (формат выше). Токен системы `network` |
| POST | `/api/integration/orders` | `{ order_id, address_id? \| unit_id? \| rka_id?, apartment?, customer?, tariff? }`. Токен `orders` |
| POST | `/api/integration/service-events` | `{ event_id, order_id, type, profile_id?, reason? }`. Токен `billing` |

HTTP-коды отказов: `401` — нет токена или он не распознан, `403` — система не может отправлять это событие, `404` — объект не найден, `422` — ошибка валидации, `409` — конфликт бизнес-правил.

Демо-токены: `demo-network-token`, `demo-orders-token`, `demo-billing-token`. На стенде их задают переменной `DALACOM_INTEGRATION_TOKENS`.

## Роли и права

Каждая система и каждый сотрудник подключаются к MCP своим клиентом со своей ролью. В проде роль задаёт токен. В демо её задаёт переменная `DALACOM_MCP_ROLE` у процесса MCP-сервера; без неё работает `admin`, у которого полный доступ (ИИ-агент в Claude Code, вход admin в дашборд). Команды на чтение (`check_address`, `get_order_status`, `get_terminal`, `list_terminals`, `find_location`, `resolve_qr`, `get_catalog`, `get_event_feed`, `installer_stock`, `get_device_status`) доступны всем ролям. Если роль вызывает чужую команду на изменение, сервер отвечает `FORBIDDEN` и называет, кто эту команду выполняет.

| Роль | Кто это | Команды на изменение |
|---|---|---|
| `orders` | Модуль заказов (CRM) | register_order, reserve_port, release_reservation |
| `storekeeper` | Кладовщик | issue_terminal, confirm_terminal_return, receive_terminals, transfer_terminals, inventory_count |
| `installer` | Инсталлятор (приложение) | confirm_installation, replace_terminal, set_geo_location |
| `engineer` | Инженер техучёта (ТБ) | confirm_survey, add_olt, set_geo_location, reserve_port, release_reservation, run_ping, reboot_device |
| `network` | Сетевой блок (OLT/BNG, ACS) | submit_activation_result, simulate_activation, simulate_network_incident, run_ping, reboot_device, simulate_device_inform |
| `billing` | Биллинг | submit_service_event |
| `resident` | Жилец (приложение) | только чтение |

Пульт демо выполняет каждый шаг через клиента нужной роли, поэтому в журнале и истории роутера видно, кто сделал шаг, например «Кладовщик (mcp:pult-storekeeper)».

## TR-069: удалённое управление роутером (демо: симулятор ACS)

TR-069 (он же CWMP) — протокол, по которому ACS оператора управляет роутерами и ONT. Роутер сам присылает в ACS сообщение Inform: при включении («1 BOOT») и регулярно (в демо раз в 15 минут). По времени последнего Inform видно, выходит ли роутер на связь.

| Команда | Что делает | Кто может |
|---|---|---|
| `get_device_status` | Что ACS знает о роутере: состояние, последний Inform, прошивка, время без перезагрузки, оптический сигнал Rx/Tx (порог −27 дБм), WAN IP, последние диагностики | все роли (только чтение) |
| `run_ping` | IP Ping Diagnostics (TR-181 `Device.IP.Diagnostics.IPPing`): пинг отправляет сам роутер, результат возвращается в ACS. Если роутер не на связи — `delivered: false`, `passed: false` и объяснение | инженер техучёта, сетевой блок |
| `reboot_device` | RPC Reboot. Если роутер не на связи — `DEVICE_OFFLINE` | инженер техучёта, сетевой блок |
| `simulate_device_inform` | Демо: роутер вышел на связь (включили питание) и прислал Inform «1 BOOT». Во время аварии на ветке отвечает `DEVICE_OFFLINE` | сетевой блок |

Состояния (`state`):
- `online` — Inform приходит регулярно;
- `weak_signal` — на связи, но сигнал Rx ниже −27 дБм;
- `offline` — был на связи и пропал (обычно питание) или авария на ветке;
- `never` — ни разу не выходил на связь (ONT не зарегистрирован на OLT);
- `not_managed` — роутер не установлен.

Если после пропажи роутера услуга снова включилась (например, «Проверить ещё раз»), ACS тоже считает его на связи.

Данные демо: кв. 20 ЖК «Береке» (DAL-ONT-B020) пропала со связи 5 дней назад; кв. 7 ЖК «Алтын Дала» (DAL-ONT-007) ни разу не выходила на связь; у DAL-ONT-013 слабый сигнал −27,6 дБм. В пульте сценарий «Нет интернета (TR‑069)» проходит путь: не на связи → пинг не доставлен → Inform → пинг 4/4 → квартира снова в сети. В паспорте роутера есть блок «Удалённое управление» с кнопками «Пинг с роутера» и «Перезагрузить»; кнопки вызывают MCP-команды от имени инженера техучёта.
