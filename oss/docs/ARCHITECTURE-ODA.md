# Техучёт GPON и УТО в архитектуре TM Forum ODA

Документ сопоставляет модуль с материалами брейншторма 01.12: «TM Forum ODA — практический навигатор», «ODA: навигатор по GitHub», «Карта взаимодействия OSS/BSS» и «От адреса до активного порта (Location & Resource)», а также с доской «CJM: Dalacom + BI Group».

Всё ниже реализовано и проверено: `npm run check` (38 приёмочных проверок через MCP и HTTP) и `npm run check:ui` (13 проверок в браузере).

## 1. Место модуля в ODA

| Компонент ODA | TMFC / Open API | Что делает модуль | Где в коде |
|---|---|---|---|
| Location Management | TMFC014 · TMF673 / 674 / 675 | Свой адресный справочник: регион → нас. пункт → улица → дом → подъезд → квартира. Неизменяемый внутренний ID, код РКА как атрибут, геоданные с источником | `locations`, `find_location`, `GET /tmf-api/geographicAddressManagement/v4/...` |
| Resource Catalog | TMFC010 · TMF634 | Спецификации ОРК, сплиттеров, ONT и CPE с типизированными характеристиками; профили скорости для BNG | `resource_specs`, `service_profiles`, `get_catalog` |
| Resource Inventory | TMFC012 · TMF639 | OLT → PON → ОРШ → сплиттер → ОРК → порт → ONT. Порт — самостоятельный ресурс с ID и состоянием | `box_ports`, `terminals`, `GET /tmf-api/resourceInventoryManagement/v5/resource/{id}` |
| Resource Pool / Reservation | TMF685 | Атомарный резерв порта со сроком (TTL) | `reserve_port`, `reserved_until` |
| Service Qualification | TMFC009 · TMF645 | Техническая возможность по адресу, квартире или коду РКА | `check_address`, `GET /tmf-api/serviceQualificationManagement/v5/...` |
| Service Inventory | TMFC008 · TMF638 | Услуга отдельно от заказа и от ресурса: статус, источник, профиль скорости | `services` |
| Service Activation | TMF640 | Приём результата активации от сетевого блока | `submit_activation_result` |
| Alarm / Fault | TMFC043 · TMF642 | Авария на элементе и затронутые подключения | `simulate_network_incident` |
| Event Management | TMF688 | Журнал + transactional outbox + топики | `events`, `outbox`, `bus_messages`, `get_event_feed` |

Модуль **не** владеет Party, Customer, Agreement, Product Catalog, Product Ordering, Billing и Payment. С ними он связан идентификаторами (`order_id`, `profile_id`) и событиями.

## 2. Product → Service → Resource

Разделение со страницы 4 «Карты взаимодействия» реализовано так:

```
PRODUCT (BSS, не наш)     «Prepaid 300»                         orders.tariff — только ссылка
SERVICE (наш, TMF638)     SVC-ORD-1101 · active · BB-300        services
RESOURCE (наш, TMF639)    ORK-04-P12 → DAL-ONT-B012              box_ports, terminals
                          line-id OLT-01 xpon 0/1/4:12           вычисляется из топологии
```

Статус услуги больше не хранится в заказе. У линии застройщика услуга есть **до** заказа: Free 1 Мбит/с на квартиру без абонента.

## 3. «От адреса до активного порта»: сверка по страницам

| Стр. | Требование | Как сделано |
|---|---|---|
| 2 | Свой справочник, внутренний ID неизменяем, РКА → внутренний ID, подъезд может не иметь РКА | `locations.id` неизменяем, `rka_id` уникален и необязателен. У подъездов РКА нет (`origin = survey`). Ручной адрес (`ул. Новая, 7`) помечен `origin = manual` и требует обследования |
| 3 | Адрес, площадка и геолокация — разные сущности; у геометрии есть источник, точность, дата и статус | `lat/lon` + `geo_source`, `geo_accuracy_m`, `geo_measured_at`, `geo_status` |
| 4 | Каждый порт — ресурс с ID, состоянием и связями; ёмкость спецификации не равна доступной ёмкости | `ORK-01-P03`; счётчики `physical / lit / available / reserved / occupied / not_lit / faulty` |
| 5 | Каталог задаёт схему атрибутов, Inventory хранит значения; связи contains / connectsTo / allocatedTo | `resource_specs` → `boxes.spec_id`, `terminals.spec_id`. TMF639-представление порта отдаёт `resourceRelationship` с этими тремя типами |
| 6 | FREE → RESERVED (заказ + срок) → ALLOCATED; отмена или TTL возвращает в FREE; operationalState отдельно | `state` (usage) и `condition` (operational) независимы. Резерв живёт `ttl_minutes` (по умолчанию 72 ч) и освобождается автоматически, если ONT не выдан. Неисправный порт не резервируется |
| 7 | Оркестратор (Raxon) управляет шагами, но не хранит авторитетное состояние портов | Эталон состояния портов только в модуле. Оркестратор вызывает MCP-инструменты или REST |
| 8 | Критерий пилота: один эксклюзивный порт не может быть выделен двум заказам | Уникальные индексы + `BEGIN IMMEDIATE`. Проверка «два процесса MCP параллельно» проходит |

**Наше отличие от стр. 6, проговорить на встрече.** Порт становится «Занят» при подтверждённом **монтаже**, а не при активации. Волокно физически занято сразу после монтажа, и при ошибке активации порт не должен вернуться в пул. В TMF639 v5 это `usageState = active` при `lifecycleState = installed` (поля `resourceStatus` в v5 нет).

## 4. Асинхронная интеграция: Kafka-ready

Мысль из переписки: «каждая система подписывается на события и держит локальную копию — падение биллинга не парализует приложения».

```
изменение состояния ─┐  одна транзакция SQLite
журнал events        ├─ BEGIN IMMEDIATE … COMMIT
outbox (TMF-событие) ┘
        │  ретранслятор (раз в 1–2 с, в API и MCP-сервере)
        ▼
bus_messages: топик + offset   ← локальный брокер для автономного демо
        │
        ▼  pull по offset (get_event_feed / GET /api/bus/{topic}?group=…&commit=true)
billing · crm · self-care-app · noc   — consumer groups со своим подтверждённым offset
```

| Топик | Open API | События |
|---|---|---|
| `dalacom.resource.reservation` | TMF685 | `ResourceReservationCreateEvent`, `ResourceReservationStateChangeEvent` (снят / истёк) |
| `dalacom.resource.inventory` | TMF639 | `ResourceStateChangeEvent`, `ResourceAttributeValueChangeEvent` |
| `dalacom.service.inventory` | TMF638 | `ServiceStateChangeEvent`, `ServiceAttributeValueChangeEvent` (смена профиля) |
| `dalacom.resource.alarm` | TMF642 | `AlarmCreateEvent`, `AlarmStateChangeEvent` |

Конверт события: `eventId, eventTime, eventType, correlationId, domain, description, reportingSystem, source{channel, tool, actor}, event{…}`.

**Переход на Kafka.** Меняется только ретранслятор: вместо записи в `bus_messages` он публикует в Kafka (топик = `topic`, ключ партиции = `msg_key`, то есть `order_id`). Outbox, порядок и идемпотентность по `eventId` остаются как есть. Клиент Kafka в демо не подключён: брокера на стенде нет.

## 5. Модель застройщика (доска «CJM: Dalacom + BI Group»)

| Пункт доски | Реализация |
|---|---|
| ONT/ONU в квартире «как счётчики», QR с серийным номером | ЖК «Береке»: ONT установлен в каждой из 32 квартир при сдаче дома (`build_model = preinstalled`, акт приёма-передачи в истории ONT). QR `DALACOM:ONT:<серийный номер>` → `resolve_qr` |
| Free Internet 1 Мбит | Профиль `WELCOME-1M` включён на всех линиях без абонента |
| Prepaid / postpaid, автоплатёж | Правила оплаты — в биллинге. Модуль принимает `profile_change`: после оплаты тарифная скорость, при окончании предоплаты возврат на Free 1 Мбит/с (ORD-2102), связь не обрывается |
| Рассрочка 12 мес. | `terminals.ownership`: оператор / рассрочка / выкуплен (ORD-2103) |
| «Нужная скорость» | Профиль проверяется по каталогу: не выше возможностей ONT (`PROFILE_EXCEEDS_ONT`) |
| BNG / Beeline (idport) | `line_id` для каждой линии: `OLT-01 xpon 0/1/4:12` (OLT, frame/slot/port, номер ONU). Шаблон согласовать с владельцем BNG |
| Техподдержка | `get_order_status` / `resolve_qr` дают квартиру → порт → ONT → профиль → аварию одним вызовом |

Подключение жителя без выезда: `resolve_qr` → `register_order(unit_id)` → `submit_service_event(profile_change)`. Демо: `npm run demo:developer`.

**Ёмкость.** В ЖК «Алтын Дала» 20 квартир на подъезд при ОРК на 18 портов. Для классической модели это охват 90 %, и экран показывает «квартир / портов в линии». Для модели застройщика нужна линия в каждую квартиру, поэтому в ЖК «Береке» 16 квартир на подъезд при ОРК на 18 портов (16 в линии + 2 резерва).

## 6. Исправления по итогам аудита

| Было | Стало | Проверка |
|---|---|---|
| Статус услуги подделывался HTTP-запросом без авторизации | `POST /api/integration/*` только с токеном системы. Источник определяется токеном, а не телом запроса | без токена 401, чужая система 403 |
| Событие из прошлого включало услугу | Событие раньше монтажа или замены ONT отклоняется: `EVENT_BEFORE_INSTALLATION` | ✔ |
| Старое событие после замены ONT включало новый ONT | `ont_serial` в событии обязателен и сверяется: `ONT_MISMATCH` | ✔ |
| Резерв висел бесконечно | TTL 72 ч, автоосвобождение, событие `reservation_expired` | ✔ |
| В истории не было исполнителя | `actor` (MCP-клиент / система / процесс) и `document_ref` (накладная, акт, наряд) | ✔ |
| Склад зашит как `WH-TEST` | Склад приёмки — указанный или тот, с которого выдавалось устройство | ✔ |
| Только MCP | REST в формате TMF673 / 639 / 634 / 645 и чтение шины по HTTP | ✔ |

## 7. Вопросы на встречу

1. **BNG (Beeline).** Формат идентификатора линии (Option 82 circuit-id, PPPoE IA, «idport»)? Как приходит смена профиля: RADIUS CoA от нас или от биллинга?
2. **Шина.** Есть ли общий Kafka-кластер и правила именования топиков? Нужен ли Schema Registry (JSON Schema / Avro)?
3. **РКА.** Кто владеет маппингом РКА ↔ внутренний ID? По словам КазТел, маппинг уже сделан. Можно ли получать изменения событием?
4. **Застройщик.** Кто подписывает акт приёма-передачи сетей и в какой момент линии переходят на баланс оператора?
5. **Рассрочка за ONT.** Где учитываются платежи по рассрочке: в биллинге или в УТО? Нам нужен только итоговый статус собственности.
6. Расшифровка «ОСМ → КТ» на доске (п. 3).
