-- DALACOM · Технический учёт сети GPON и УТО · схема v2 (SQLite)
-- Одна база для MCP-сервера, API дашборда и демо. Разделы по TM Forum ODA:
--   Location (TMF673/674/675) : locations — свой адресный справочник: неизменяемый ID, РКА как атрибут, геоданные с источником
--   Resource Catalog (TMF634) : resource_specs, service_profiles
--   Resource Inventory (TMF639): olts, olt_ports, odfs, splitters, boxes, box_ports, terminals (+история),
--                                линейная часть: structures (опоры, колодцы, муфты, узлы), cable_segments (кабели)
--   Resource Pool (TMF685)    : box_ports.state = reserved + reserved_until (TTL)
--   Service Inventory (TMF638): services — услуга отдельно от заказа и от ресурса
--   Event Management (TMF688) : events (журнал), outbox (транзакционный), bus_messages (топики с offset, как в Kafka)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ───────────── Location: эталонный адресный справочник ─────────────
-- Внутренний id неизменяем. rka_id — внешний идентификатор государственного адресного регистра (может отсутствовать: подъезд, свой объект).
CREATE TABLE IF NOT EXISTS locations (
  id               TEXT PRIMARY KEY,                 -- LOC-B-MNS-FLAT16, LOC-U-MNS-FLAT16-012
  parent_id        TEXT REFERENCES locations(id),
  level            TEXT NOT NULL CHECK (level IN ('region','locality','street','building','entrance','unit')),
  name             TEXT NOT NULL,                    -- «ул. Абая», «25», «Подъезд 2», «кв. 34»
  full_name        TEXT NOT NULL,                    -- полный адрес для отображения
  rka_id           TEXT UNIQUE,                      -- код РКА (демо-значения)
  origin           TEXT NOT NULL CHECK (origin IN ('rka','survey','manual')),  -- откуда запись: импорт РКА / обследование / вручную (исключение)
  floor            INTEGER,                          -- для квартиры
  number           TEXT,                             -- номер дома / подъезда / квартиры
  lat              REAL,
  lon              REAL,
  geo_source       TEXT,                             -- 2GIS | OSM | Яндекс | обследование
  geo_accuracy_m   REAL,
  geo_measured_at  TEXT,
  geo_status       TEXT CHECK (geo_status IN ('confirmed','unconfirmed')),
  developer        TEXT,                             -- застройщик (для дома)
  build_model      TEXT CHECK (build_model IN ('classic','preinstalled')), -- classic: ONT ставит инсталлятор при подключении; preinstalled: ONT уже в каждой квартире
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_locations_parent ON locations(parent_id);

-- ───────────── Resource Catalog ─────────────
CREATE TABLE IF NOT EXISTS resource_specs (
  id           TEXT PRIMARY KEY,                     -- ORK-FTTH-18
  category     TEXT NOT NULL CHECK (category IN ('olt','splitter','box','ont','cpe','closure','structure','cable')),
  name         TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  port_count   INTEGER,
  attrs        TEXT NOT NULL DEFAULT '{}'            -- типизированные характеристики (JSON): connector, technology, max_speed …
);

CREATE TABLE IF NOT EXISTS service_profiles (       -- технические профили скорости для BNG / OLT
  id         TEXT PRIMARY KEY,                       -- WELCOME-1M, BB-300
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('welcome','tariff')),
  down_mbps  INTEGER NOT NULL,
  up_mbps    INTEGER NOT NULL
);

-- ───────────── Resource Inventory: сеть ─────────────
CREATE TABLE IF NOT EXISTS olts (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  site  TEXT,
  pon_capacity INTEGER NOT NULL DEFAULT 16      -- ёмкость: сколько PON-портов на OLT всего (в работе — olt_ports)
);

-- Геоточки оборудования (TMF675 GeographicLocation): ОРК, OLT, коммутаторы. Для домов — locations.lat/lon.
-- Одна строка на объект; история изменений — geo_history.
CREATE TABLE IF NOT EXISTS geo_points (
  object_type   TEXT NOT NULL CHECK (object_type IN ('box','olt','switch')),
  object_id     TEXT NOT NULL,
  lat           REAL NOT NULL,
  lon           REAL NOT NULL,
  source        TEXT NOT NULL,                     -- map | gps | 2GIS | OSM | survey | seed
  accuracy_m    REAL,
  measured_at   TEXT NOT NULL,
  actor         TEXT,
  PRIMARY KEY (object_type, object_id)
);
CREATE TABLE IF NOT EXISTS geo_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  object_type   TEXT NOT NULL,                     -- building | box | olt | switch
  object_id     TEXT NOT NULL,
  lat           REAL NOT NULL,
  lon           REAL NOT NULL,
  prev_lat      REAL,
  prev_lon      REAL,
  source        TEXT NOT NULL,
  accuracy_m    REAL,
  at            TEXT NOT NULL,
  actor         TEXT
);
CREATE INDEX IF NOT EXISTS ix_geo_history_obj ON geo_history(object_type, object_id, id);

-- Коммутаторы (агрегация на узле связи): модель, порты, шкаф, замки
CREATE TABLE IF NOT EXISTS switches (
  id          TEXT PRIMARY KEY,                    -- SW-01
  name        TEXT NOT NULL,
  spec_id     TEXT REFERENCES resource_specs(id),
  model       TEXT NOT NULL,
  serial      TEXT NOT NULL UNIQUE,
  port_count  INTEGER NOT NULL,
  site        TEXT,                                -- узел / адрес
  cabinet     TEXT,                                -- шкаф (корпус), в котором стоит
  locks       INTEGER NOT NULL DEFAULT 0,          -- количество замков на шкафу
  status      TEXT NOT NULL DEFAULT 'installed' CHECK (status IN ('installed','faulty','in_stock'))
);
CREATE TABLE IF NOT EXISTS switch_ports (
  switch_id     TEXT NOT NULL REFERENCES switches(id),
  number        INTEGER NOT NULL,
  state         TEXT NOT NULL DEFAULT 'free' CHECK (state IN ('free','occupied','faulty')),
  connected_to  TEXT,                              -- что подключено: OLT, аплинк …
  PRIMARY KEY (switch_id, number)
);

CREATE TABLE IF NOT EXISTS olt_ports (
  id      TEXT PRIMARY KEY,                          -- OLT-MNS/PON-1
  olt_id  TEXT NOT NULL REFERENCES olts(id),
  name    TEXT NOT NULL,                             -- PON-01
  slot    INTEGER NOT NULL DEFAULT 1,                -- для line-id: frame/slot/port
  number  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS odfs (                    -- ОРШ — оптический распределительный шкаф
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 16          -- ёмкость шкафа в портах
);

CREATE TABLE IF NOT EXISTS splitters (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  ratio        TEXT NOT NULL,
  outputs      INTEGER NOT NULL,
  olt_port_id  TEXT NOT NULL REFERENCES olt_ports(id),
  odf_id       TEXT REFERENCES odfs(id),
  spec_id      TEXT REFERENCES resource_specs(id),
  odf_port     INTEGER,                        -- порт ОРШ, через который идёт ветка
  parent_splitter_id TEXT REFERENCES splitters(id),  -- каскад: сплиттер 2-го каскада питается выходом сплиттера 1-го каскада
  parent_output      INTEGER,                        -- номер выхода родительского сплиттера
  location           TEXT,                           -- где стоит: муфта в колодце, шкаф на опоре
  closure_id         TEXT                            -- муфта (structures.id), в которой стоит сплиттер
);

-- ───────────── Линейная часть (TMF639 PhysicalResource): опоры, колодцы ККС, муфты, узлы связи ─────────────
CREATE TABLE IF NOT EXISTS structures (
  id               TEXT PRIMARY KEY,                 -- MNS-POLE-50-001, MNS-MH-301, MNS-OMSP-50-001, MNS-SITE-ATS50
  kind             TEXT NOT NULL CHECK (kind IN ('pole','manhole','closure','site')),
  name             TEXT NOT NULL,
  spec_id          TEXT REFERENCES resource_specs(id),
  locality_id      TEXT REFERENCES locations(id),
  parent_id        TEXT REFERENCES structures(id),   -- муфта → колодец, в котором она лежит
  lat              REAL,
  lon              REAL,
  geo_source       TEXT,
  geo_accuracy_m   REAL,
  geo_measured_at  TEXT,
  note             TEXT
);

-- Участок кабеля между двумя точками трассы. Один участок — одна марка кабеля на одном пролёте.
CREATE TABLE IF NOT EXISTS cable_segments (
  id           TEXT PRIMARY KEY,                     -- MNS-CBL-12A
  cable_name   TEXT NOT NULL,                        -- марка по схеме: PON50/05/2 ОК12
  spec_id      TEXT REFERENCES resource_specs(id),   -- CABLE-OK12
  fibers       INTEGER NOT NULL,
  from_id      TEXT NOT NULL,                        -- structures.id или boxes.id
  to_id        TEXT NOT NULL,
  length_m     REAL,                                 -- NULL: длина на схеме не подписана
  geometry     TEXT NOT NULL,                        -- GeoJSON LineString: [[lon, lat], …]
  locality_id  TEXT REFERENCES locations(id),
  note         TEXT
);
CREATE INDEX IF NOT EXISTS ix_cable_segments_from ON cable_segments(from_id);
CREATE INDEX IF NOT EXISTS ix_cable_segments_to ON cable_segments(to_id);

CREATE TABLE IF NOT EXISTS boxes (                   -- ОРК — оптическая распределительная коробка
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  spec_id      TEXT NOT NULL REFERENCES resource_specs(id),
  capacity     INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 18),  -- условие ТЗ: не более 18 портов; = port_count спецификации
  splitter_id  TEXT REFERENCES splitters(id),
  location_id  TEXT REFERENCES locations(id),       -- подъезд, в котором стоит коробка
  location     TEXT
);

CREATE TABLE IF NOT EXISTS box_ports (
  id               TEXT PRIMARY KEY,                 -- ORKSPN-MNS-1-3-P03
  box_id           TEXT NOT NULL REFERENCES boxes(id),
  number           INTEGER NOT NULL,
  splitter_output  INTEGER,                          -- NULL → порт не заведён в линию
  condition        TEXT NOT NULL DEFAULT 'ok' CHECK (condition IN ('ok','faulty')),    -- operationalState, отдельно от занятости
  state            TEXT NOT NULL DEFAULT 'free' CHECK (state IN ('free','reserved','occupied')), -- usageState
  order_id         TEXT REFERENCES orders(id),
  ont_serial       TEXT REFERENCES terminals(serial),
  unit_id          TEXT REFERENCES locations(id),    -- квартира, к которой проложена линия
  reserved_until   TEXT,                             -- TTL резерва; NULL — без срока (ONT уже у инсталлятора)
  updated_at       TEXT NOT NULL,
  UNIQUE (box_id, number)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_box_ports_order ON box_ports(order_id) WHERE order_id IS NOT NULL;   -- один заказ ⇒ один порт
CREATE UNIQUE INDEX IF NOT EXISTS ux_box_ports_ont   ON box_ports(ont_serial) WHERE ont_serial IS NOT NULL; -- один ONT ⇒ один порт
CREATE UNIQUE INDEX IF NOT EXISTS ux_box_ports_unit  ON box_ports(unit_id) WHERE unit_id IS NOT NULL;      -- одна квартира ⇒ одна линия

-- Точка обслуживания (подъезд/дом), к которой оформляются заказы. Ссылается на эталонный справочник.
CREATE TABLE IF NOT EXISTS addresses (
  id                TEXT PRIMARY KEY,                -- ADDR-MNS-027
  location_id       TEXT REFERENCES locations(id),
  name              TEXT NOT NULL,
  house             TEXT,
  entrance          TEXT,
  lat               REAL,
  lon               REAL,
  serving_box_id    TEXT REFERENCES boxes(id),
  feasibility       TEXT NOT NULL CHECK (feasibility IN ('confirmed','unverified')),
  note              TEXT
);

-- ───────────── Справочники смежных команд (локальная копия для автономного демо) ─────────────
CREATE TABLE IF NOT EXISTS installers (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  phone  TEXT
);

CREATE TABLE IF NOT EXISTS warehouses (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL
);

-- Заказ — ссылка на коммерческий/технический заказ модуля заказов (TMF622/641). Статус услуги здесь НЕ хранится.
CREATE TABLE IF NOT EXISTS orders (
  id                  TEXT PRIMARY KEY,
  address_id          TEXT NOT NULL REFERENCES addresses(id),
  unit_id             TEXT REFERENCES locations(id),
  customer            TEXT,
  apartment           TEXT,
  tariff              TEXT,
  status              TEXT NOT NULL CHECK (status IN ('new','port_reserved','installed','cancelled','terminated')),
  created_at          TEXT NOT NULL,
  installed_at        TEXT,
  cancelled_at        TEXT,
  no_truck_roll       INTEGER NOT NULL DEFAULT 0,    -- подключение на готовую линию застройщика, без выезда инсталлятора
  terminated_at       TEXT,                          -- договор закрыт (TMF622 delete из биллинга): ONT вернулся в Welcome для следующего жильца
  termination_reason  TEXT CHECK (termination_reason IN ('CUSTOMER_REQUEST','NON_PAYMENT','TENANT_CHANGE','HOLD_EXPIRED','RELOCATION'))
);

-- ───────────── УТО ─────────────
CREATE TABLE IF NOT EXISTS terminals (
  serial        TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('ONT','WIFI_ROUTER','MESH')),
  model         TEXT NOT NULL,
  spec_id       TEXT REFERENCES resource_specs(id),
  status        TEXT NOT NULL CHECK (status IN ('in_stock','issued','installed','return_pending','removed','faulty','awaiting_dismantle','awaiting_diagnosis','ready_for_reuse','in_repair','written_off','in_transit')),   -- после faulty — расширения DALACOM жизненного цикла (13.12–14.12)
  warehouse_id  TEXT REFERENCES warehouses(id),
  installer_id  TEXT REFERENCES installers(id),
  order_id      TEXT REFERENCES orders(id),
  port_id       TEXT REFERENCES box_ports(id),
  address_id    TEXT REFERENCES addresses(id),
  unit_id       TEXT REFERENCES locations(id),
  qr_payload    TEXT UNIQUE,                         -- содержимое QR-наклейки на ONT
  ownership     TEXT NOT NULL DEFAULT 'operator' CHECK (ownership IN ('operator','installment','subscriber')), -- рассрочка 12 мес. → выкуплен
  updated_at    TEXT NOT NULL,
  vendor        TEXT,                                -- 14.12: производитель (из накладной)
  mac           TEXT,                                -- MAC-адрес
  inventory_no  TEXT,                                -- инвентарный номер DALACOM
  batch_id      TEXT,                                -- партия поступления (uto_batches)
  received_on   TEXT,                                -- дата поступления
  pending_to    TEXT,                                -- передан, ждёт подтверждения приёма: инсталлятор / склад (in_transit)
  reserved_wo   TEXT,                                -- целевая выдача: зарезервирован под наряд
  condition     TEXT,                                -- 14.12: состояние при поступлении: new | used | refurbished (миграция 2026-12-14-11)
  responsible   TEXT,                                -- материально ответственный при поступлении (ФИО / логин)
  invoice_no    TEXT                                 -- номер накладной поставщика
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_terminals_active_order
  ON terminals(order_id) WHERE order_id IS NOT NULL AND kind = 'ONT' AND status IN ('issued','installed');
-- индексы по mac и inventory_no создаёт миграция 2026-12-14-09 (schema.sql выполняется раньше миграций и на старой таблице колонок ещё нет)

CREATE TABLE IF NOT EXISTS terminal_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  serial        TEXT NOT NULL REFERENCES terminals(serial),
  at            TEXT NOT NULL,
  action        TEXT NOT NULL,                       -- received | issued | installed | preinstalled | return_pending | returned | removed | replaced_in | assigned
  from_status   TEXT,
  to_status     TEXT NOT NULL,
  order_id      TEXT,
  installer_id  TEXT,
  warehouse_id  TEXT,
  address_id    TEXT,
  box_id        TEXT,
  port_id       TEXT,
  actor         TEXT,                                -- кто выполнил: mcp:<клиент> | integration:<система> | system:<процесс>
  document_ref  TEXT,                                -- основание: накладная, акт, наряд
  note          TEXT
);
CREATE INDEX IF NOT EXISTS ix_terminal_history_serial ON terminal_history(serial, id);

-- ───────────── Service Inventory ─────────────
CREATE TABLE IF NOT EXISTS services (
  id                  TEXT PRIMARY KEY,              -- SVC-ORD-1001, SVC-LINE-MNS-FLAT16-007
  order_id            TEXT UNIQUE REFERENCES orders(id),  -- NULL: линия застройщика без абонента (Free 1 Мбит)
  unit_id             TEXT REFERENCES locations(id),
  port_id             TEXT REFERENCES box_ports(id),
  ont_serial          TEXT REFERENCES terminals(serial),
  profile_id          TEXT REFERENCES service_profiles(id),
  status              TEXT NOT NULL CHECK (status IN ('pending_activation','active','activation_failed','terminated')),
  source              TEXT CHECK (source IN ('simulator','stand')),
  reason              TEXT,
  event_id            TEXT,
  updated_at          TEXT NOT NULL,
  activated_at        TEXT,
  baseline_at         TEXT NOT NULL,                 -- нижняя граница времени: монтаж или замена ONT; более ранние события отклоняются
  commercial_block    INTEGER NOT NULL DEFAULT 0,
  commercial_block_at TEXT,
  -- Wi-Fi абонента на ONT (TR-069/ACS): после отключения — сброс на наклейку; пока ONT не на связи — RESET_PENDING, новый онбординг ждёт
  wifi_config_state   TEXT NOT NULL DEFAULT 'DEFAULT' CHECK (wifi_config_state IN ('DEFAULT','CUSTOMER','RESET_PENDING'))
);

CREATE TABLE IF NOT EXISTS activation_events (
  event_id     TEXT PRIMARY KEY,
  order_id     TEXT,                              -- NULL: линия застройщика без абонента
  service_id   TEXT NOT NULL,
  ont_serial   TEXT,
  status       TEXT NOT NULL CHECK (status IN ('active','failed')),
  source       TEXT NOT NULL CHECK (source IN ('simulator','stand')),
  occurred_at  TEXT NOT NULL,
  reason       TEXT,
  received_at  TEXT NOT NULL,
  applied      INTEGER NOT NULL,
  fingerprint  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_events (          -- события биллинга: блокировка, разблокировка, смена профиля скорости, отключение, Wi-Fi абонента
  event_id     TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('commercial_block','commercial_unblock','profile_change','service_terminate','wifi_config')),
  profile_id   TEXT,
  source       TEXT NOT NULL,
  occurred_at  TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  reason       TEXT                                   -- service_terminate: CUSTOMER_REQUEST | NON_PAYMENT | TENANT_CHANGE | HOLD_EXPIRED | RELOCATION
);

CREATE TABLE IF NOT EXISTS incidents (
  id           TEXT PRIMARY KEY,
  element_id   TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('active','cleared')),
  source       TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  cleared_at   TEXT,
  note         TEXT
);

-- ───────────── Журнал (только успешные изменения) ─────────────
CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  action      TEXT NOT NULL,
  order_id    TEXT,
  ont_serial  TEXT,
  port_id     TEXT,
  channel     TEXT NOT NULL,                         -- mcp | integration | seed | system | staff (сотрудник в дашборде)
  tool        TEXT,
  source      TEXT,
  actor       TEXT,
  summary     TEXT NOT NULL,
  data        TEXT
);
CREATE INDEX IF NOT EXISTS ix_events_order ON events(order_id);

-- ───────────── Шина событий ─────────────
-- Transactional outbox: событие пишется в одной транзакции с изменением состояния; ретранслятор публикует его в шину.
CREATE TABLE IF NOT EXISTS outbox (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id      TEXT NOT NULL UNIQUE,
  event_type    TEXT NOT NULL,                       -- TMF: ResourceReservationCreateEvent, ServiceStateChangeEvent …
  topic         TEXT NOT NULL,                       -- dalacom.resource.reservation …
  msg_key       TEXT,                                -- ключ партиции: order_id / resource id
  payload       TEXT NOT NULL,                       -- конверт TMF-события (JSON)
  created_at    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','failed')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  published_at  TEXT,
  last_error    TEXT
);
CREATE INDEX IF NOT EXISTS ix_outbox_pending ON outbox(status, id);

-- Локальный брокер для автономного демо: топик + offset, как в Kafka. Подписчики читают сами, начиная со своего offset.
CREATE TABLE IF NOT EXISTS bus_messages (
  topic         TEXT NOT NULL,
  offset        INTEGER NOT NULL,
  event_id      TEXT NOT NULL UNIQUE,
  event_type    TEXT NOT NULL,
  msg_key       TEXT,
  payload       TEXT NOT NULL,
  published_at  TEXT NOT NULL,
  PRIMARY KEY (topic, offset)
);

-- Подписчики соседних команд (consumer groups) и их подтверждённые offset — для наглядности отставания.
CREATE TABLE IF NOT EXISTS bus_consumers (
  group_id      TEXT NOT NULL,
  topic         TEXT NOT NULL,
  committed     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (group_id, topic)
);

-- ───────────── Удалённое управление устройствами (TR-069 / CWMP, модель TR-181), демо: симулятор ACS ─────────────
-- Состояние, которое ACS знает о роутере. Нет строки — состояние выводится из учёта (установлен и работает → на связи).
CREATE TABLE IF NOT EXISTS device_mgmt (
  serial          TEXT PRIMARY KEY REFERENCES terminals(serial),
  online          INTEGER NOT NULL,                  -- 1 — шлёт Inform; 0 — молчит
  last_inform_at  TEXT,                              -- NULL — ни разу не выходил на связь
  boot_at         TEXT,                              -- последняя загрузка (Inform «1 BOOT»)
  note            TEXT,
  updated_at      TEXT NOT NULL
);
-- Диагностика с самого роутера: IP Ping Diagnostics (Device.IP.Diagnostics.IPPing), перезагрузка (RPC Reboot).
CREATE TABLE IF NOT EXISTS device_diag (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  serial      TEXT NOT NULL REFERENCES terminals(serial),
  kind        TEXT NOT NULL CHECK (kind IN ('ping','reboot','inform')),
  target      TEXT,
  sent        INTEGER,
  received    INTEGER,
  avg_ms      REAL,
  ok          INTEGER NOT NULL,
  result      TEXT NOT NULL,
  at          TEXT NOT NULL,
  actor       TEXT
);
CREATE INDEX IF NOT EXISTS ix_device_diag ON device_diag(serial, id);

-- ───────────── Стык с Биллингом по TM Forum ─────────────
-- TMF641 Service Ordering v4.2.0: заказы на изменение услуги (ограничение за неуплату, снятие, смена профиля скорости).
CREATE TABLE IF NOT EXISTS service_orders (
  id                TEXT PRIMARY KEY,                -- SO-000001
  external_id       TEXT UNIQUE,                     -- externalId от биллинга: ключ идемпотентности
  category          TEXT,
  description       TEXT,
  state             TEXT NOT NULL CHECK (state IN ('acknowledged','rejected','pending','held','inProgress','cancelled','completed','failed','partial','assessingCancellation','pendingCancellation')),
  requester         TEXT NOT NULL,                   -- система по токену: billing
  body              TEXT NOT NULL,                   -- принятый ServiceOrder_Create (JSON)
  items             TEXT NOT NULL,                   -- serviceOrderItem с состояниями (JSON)
  error_message     TEXT,                            -- errorMessage (JSON)
  order_date        TEXT NOT NULL,
  start_date        TEXT,
  completion_date   TEXT
);
-- Подписки на уведомления (hub): TMF641 и TMF638. Не стираются при сбросе демо — это настройка интеграции.
CREATE TABLE IF NOT EXISTS tmf_hubs (
  id          TEXT PRIMARY KEY,
  api         TEXT NOT NULL CHECK (api IN ('serviceOrdering','serviceInventory','serviceProblemManagement')),   -- TMF641, TMF638, TMF656 (миграция 2026-12-13-01)
  callback    TEXT NOT NULL,
  query       TEXT,
  created_at  TEXT NOT NULL
);
-- Исходящие уведомления (transactional outbox для HTTP-слушателей): пишутся в одной транзакции с изменением.
CREATE TABLE IF NOT EXISTS tmf_deliveries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  hub_id       TEXT NOT NULL,
  url          TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  payload      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  next_try_at  TEXT NOT NULL,
  last_error   TEXT,
  created_at   TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_tmf_deliveries_pending ON tmf_deliveries(status, next_try_at);

-- ═══════════════════ WFM: управление полевым персоналом (TMF697 v4.0.0, TMF713 v4.0.0, TMF646 v4.0.0) ═══════════════════
-- Вид работы — WorkSpecification (TMF713). Норматив, навык, норма материалов, обязательные данные закрытия — характеристики.
CREATE TABLE IF NOT EXISTS wfm_work_specs (
  id                        TEXT PRIMARY KEY,          -- WS-INSTALL-ONT
  name                      TEXT NOT NULL,
  description               TEXT,
  is_appointment_required   INTEGER NOT NULL,          -- isAppointmentRequired
  standard_duration_min     INTEGER NOT NULL,          -- характеристика standardDuration
  skill                     TEXT NOT NULL,             -- SkillSpecification: skillCode
  priority                  INTEGER NOT NULL DEFAULT 4,
  sla_hours                 REAL,
  required_close            TEXT NOT NULL,             -- JSON: ['scan_port','scan_ont','photo_before','photo_after','signature','materials','geo']
  material_norm             TEXT NOT NULL,             -- JSON: { 'MAT-DROP': 60, 'MAT-CONN': 2, 'MAT-ROSETTE': 1 }
  lifecycle_status          TEXT NOT NULL DEFAULT 'active',
  complex                   INTEGER NOT NULL DEFAULT 0   -- признак «сложная работа»: при выборе учитывается уровень навыка (бриф 14, разд. 1 и 8)
);
-- Навыки инсталлятора — Individual.skill (TMF632): skillCode, skillName, evaluatedLevel
CREATE TABLE IF NOT EXISTS wfm_skills (
  installer_id     TEXT NOT NULL REFERENCES installers(id),
  skill_code       TEXT NOT NULL,
  skill_name       TEXT NOT NULL,
  evaluated_level  TEXT NOT NULL,
  PRIMARY KEY (installer_id, skill_code)
);
-- Смены и отсутствия (расширение; в SID — WorkSchedule и Calendar)
CREATE TABLE IF NOT EXISTS wfm_shifts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  start_at      TEXT NOT NULL,
  end_at        TEXT NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('shift','duty','vacation','sick','training','no_show','off_line','business_trip','day_off')),
  source        TEXT,                        -- кто внёс: руководитель, инсталлятор («Не выйду», «Не могу продолжить»), система, биллинг (статус TMF669)
  reason        TEXT
);
-- Профиль инсталлятора (PartyRole.characteristic): точка выезда в начале смены — для расчёта близости
CREATE TABLE IF NOT EXISTS wfm_profiles (
  installer_id  TEXT PRIMARY KEY REFERENCES installers(id),
  base_name     TEXT NOT NULL,               -- «Склад DALACOM» / «Дом»
  base_lat      REAL,
  base_lon      REAL
);
-- Отметки смены: «Начать смену» (с геоотметкой) и «Опаздывает» (руководитель)
CREATE TABLE IF NOT EXISTS wfm_shift_marks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  day           TEXT NOT NULL,               -- YYYY-MM-DD (местная дата)
  kind          TEXT NOT NULL CHECK (kind IN ('started','late')),
  at            TEXT NOT NULL,
  lat           REAL,
  lon           REAL,
  actor         TEXT
);
-- «Не выйду» — заявка инсталлятора, подтверждает руководитель полевой службы
CREATE TABLE IF NOT EXISTS wfm_absence_requests (
  id            TEXT PRIMARY KEY,            -- ABR-0001
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  day           TEXT NOT NULL,
  reason        TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('pending','confirmed','rejected')),
  created_at    TEXT NOT NULL,
  decided_by    TEXT,
  decided_at    TEXT,
  type          TEXT,                        -- тип отсутствия, выбранный инсталлятором: sick | vacation | training (сохраняется при подтверждении)
  date_to       TEXT                         -- последний день периода (YYYY-MM-DD); первый — day; NULL = один день
);
-- Переназначения из-за отсутствия: кто выбыл, причина, что с каждой работой
CREATE TABLE IF NOT EXISTS wfm_reassignments (
  id            TEXT PRIMARY KEY,            -- RSG-0001
  at            TEXT NOT NULL,
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  reason_code   TEXT NOT NULL,               -- absence | no_show | off_line
  reason_text   TEXT NOT NULL,
  actor         TEXT,
  items         TEXT NOT NULL DEFAULT '[]'   -- JSON [{wo, what, start, to, to_name, score, kept_time, result}]
);
-- Наряд — WorkOrder (TMF697 v4.0.0)
CREATE TABLE IF NOT EXISTS wfm_work_orders (
  id                          TEXT PRIMARY KEY,        -- WO-0391
  category                    TEXT NOT NULL,           -- вид наряда (по WorkSpecification)
  description                 TEXT,
  state                       TEXT NOT NULL CHECK (state IN ('acknowledged','rejected','pending','held','inProgress','cancelled','completed','failed','partial')),
  priority                    INTEGER NOT NULL,
  order_date                  TEXT NOT NULL,
  requested_start_date        TEXT,
  requested_completion_date   TEXT,
  expected_completion_date    TEXT,
  start_date                  TEXT,
  completion_date             TEXT,
  state_change_date           TEXT NOT NULL,
  cancellation_date           TEXT,
  cancellation_reason         TEXT,
  address_id                  TEXT REFERENCES addresses(id),   -- place
  unit_id                     TEXT REFERENCES locations(id),
  order_id                    TEXT REFERENCES orders(id),      -- relatedEntity: ServiceOrder (TMF641)
  related_entity              TEXT,                            -- JSON: прочие relatedEntity (проблема услуги, порт, ONT)
  customer                    TEXT,                            -- relatedParty: абонент
  contact                     TEXT,                            -- notificationContact
  note                        TEXT,                            -- JSON-массив note
  state_reason                TEXT
);
CREATE INDEX IF NOT EXISTS ix_wfm_wo_order ON wfm_work_orders(order_id);
-- Работа — Work (TMF713): позиция наряда (workOrderItem.work)
CREATE TABLE IF NOT EXISTS wfm_works (
  id                  TEXT PRIMARY KEY,                -- WRK-0391-1
  work_order_id       TEXT NOT NULL REFERENCES wfm_work_orders(id),
  spec_id             TEXT NOT NULL REFERENCES wfm_work_specs(id),
  item_action         TEXT NOT NULL DEFAULT 'add' CHECK (item_action IN ('add','modify','delete','noChange')),
  state               TEXT NOT NULL CHECK (state IN ('acknowledged','rejected','pending','held','inProgress','cancelled','completed','failed','partial')),
  planned_duration    INTEGER NOT NULL,                -- минуты
  actual_duration     INTEGER,
  percentage_complete INTEGER NOT NULL DEFAULT 0,
  characteristic      TEXT NOT NULL DEFAULT '{}'       -- workCharacteristic: этапы, сканы, фото, подпись, материалы, причины (JSON)
);
-- Назначение — WorkforceEmployeeAssignment (часть TMF713)
CREATE TABLE IF NOT EXISTS wfm_assignments (
  id             TEXT PRIMARY KEY,
  work_id        TEXT NOT NULL REFERENCES wfm_works(id),
  installer_id   TEXT NOT NULL REFERENCES installers(id),   -- workforceEmployee
  skill_type     TEXT NOT NULL,
  description    TEXT NOT NULL,
  start_at       TEXT,                                      -- timeSlot
  end_at         TEXT,
  state          TEXT NOT NULL CHECK (state IN ('acknowledged','rejected','pending','held','inProgress','cancelled','completed','failed','partial')),
  method         TEXT NOT NULL CHECK (method IN ('auto','manual')),   -- характеристика: способ назначения
  reason         TEXT,                                      -- причина переназначения
  score          TEXT,                                      -- баллы выбора (JSON)
  created_at     TEXT NOT NULL,
  firm           INTEGER NOT NULL DEFAULT 0,   -- распределитель: 0 — предварительно (можно передать при оптимизации), 1 — закреплено в начале смены
  firmed_at      TEXT
);
CREATE INDEX IF NOT EXISTS ix_wfm_asg_work ON wfm_assignments(work_id);
-- Визит — Appointment (TMF646 v4.0.0)
CREATE TABLE IF NOT EXISTS wfm_appointments (
  id               TEXT PRIMARY KEY,                -- APT-0391
  work_order_id    TEXT NOT NULL REFERENCES wfm_work_orders(id),
  category         TEXT,
  start_at         TEXT NOT NULL,                   -- validFor.startDateTime
  end_at           TEXT NOT NULL,                   -- validFor.endDateTime
  status           TEXT NOT NULL CHECK (status IN ('initialized','confirmed','cancelled','completed','failed')),
  contact          TEXT,                            -- contactMedium
  note             TEXT,
  creation_date    TEXT NOT NULL,
  last_update      TEXT NOT NULL
);
-- Материалы-расходники на руках (расширение: в TMF639 v4 нет количества). ONT учитывается поштучно в terminals.
CREATE TABLE IF NOT EXISTS wfm_materials (
  id     TEXT PRIMARY KEY,                          -- MAT-DROP
  name   TEXT NOT NULL,
  unit   TEXT NOT NULL,                             -- м, шт
  min_on_hand REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS wfm_material_stock (
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  material_id   TEXT NOT NULL REFERENCES wfm_materials(id),
  quantity      REAL NOT NULL,
  PRIMARY KEY (installer_id, material_id)
);
CREATE TABLE IF NOT EXISTS wfm_material_moves (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  installer_id  TEXT NOT NULL,
  material_id   TEXT NOT NULL,
  delta         REAL NOT NULL,                      -- + выдача со склада, − расход по работе
  work_id       TEXT,
  actor         TEXT
);
-- Отметки местоположения (расширение; ближайший стандарт TMF675 GeoJsonPoint)
CREATE TABLE IF NOT EXISTS wfm_geo_marks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  installer_id  TEXT NOT NULL,
  at            TEXT NOT NULL,
  lat           REAL,
  lon           REAL,
  accuracy_m    REAL,
  event         TEXT NOT NULL,                      -- enroute | onsite | finished
  work_id       TEXT,
  distance_m    REAL,                               -- до адреса работ
  in_zone       INTEGER                             -- 1 — в пределах 200 м
);
-- Заявка на пополнение материалов на руках (правило 40: остаток меньше чем на 3 подключения → заявка на склад, TMF639)
CREATE TABLE IF NOT EXISTS wfm_replenishments (
  id            TEXT PRIMARY KEY,                   -- RPL-0001
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  material_id   TEXT NOT NULL REFERENCES wfm_materials(id),
  on_hand       REAL NOT NULL,                      -- остаток по учёту в момент заявки
  minimum       REAL NOT NULL,                      -- минимум = норма вида «Подключение с монтажом ONT» × число подключений из настроек
  state         TEXT NOT NULL CHECK (state IN ('open','fulfilled')),
  created_at    TEXT NOT NULL,
  fulfilled_at  TEXT
);
-- Исключения руководителя полевой службы, которые хранятся записью: расхождение при сдаче на склад (правило 41)
CREATE TABLE IF NOT EXISTS wfm_exceptions (
  id            TEXT PRIMARY KEY,                   -- EXC-0001
  kind          TEXT NOT NULL,                      -- reconcile
  at            TEXT NOT NULL,
  installer_id  TEXT REFERENCES installers(id),
  work_order_id TEXT,
  text          TEXT NOT NULL,
  data          TEXT NOT NULL DEFAULT '{}',
  state         TEXT NOT NULL CHECK (state IN ('open','resolved')),
  resolved_by   TEXT,
  resolved_at   TEXT
);

-- ═══════════════════ Аварии: ServiceProblem (TMF656 v5.0.0) и Alarm (TMF642 v5) ═══════════════════
CREATE TABLE IF NOT EXISTS service_problems (
  id                        TEXT PRIMARY KEY,        -- SP-0001
  name                      TEXT NOT NULL,
  description               TEXT NOT NULL,           -- обяз.
  category                  TEXT NOT NULL CHECK (category IN ('optics','equipment')),  -- обяз. (v5.0.0)
  priority                  INTEGER NOT NULL,        -- обяз.: 1 массовая, 5 единичная
  reason                    TEXT NOT NULL,           -- обяз.
  status                    TEXT NOT NULL CHECK (status IN ('acknowledged','inProgress','resolved','closed','rejected','held','pending','cancelled')),
  status_change_date        TEXT NOT NULL,
  status_change_reason      TEXT,
  creation_date             TEXT NOT NULL,
  last_update               TEXT NOT NULL,
  resolution_date           TEXT,
  mass                      INTEGER NOT NULL,        -- характеристика: массовая (OLT, PON, сплиттер) / единичная (один ONT)
  affected_service          TEXT NOT NULL DEFAULT '[]',   -- JSON [{id, order_id}]
  affected_resource         TEXT NOT NULL DEFAULT '[]',   -- JSON [id]
  affected_location         TEXT,
  root_cause_resource       TEXT,
  root_cause_text           TEXT,                    -- характеристика: результат изоляции (локализация)
  originator_party          TEXT NOT NULL,           -- обяз.: мониторинг сети / оператор / CRM
  responsible_party         TEXT,
  trouble_tickets           INTEGER NOT NULL DEFAULT 0,   -- troubleTicket (TMF621 в CRM): число обращений
  incident_id               TEXT,
  work_order_id             TEXT,
  accepted_at               TEXT,
  note                      TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS alarms (
  id                   TEXT PRIMARY KEY,
  external_alarm_id    TEXT,
  state                TEXT NOT NULL CHECK (state IN ('raised','updated','cleared')),
  alarm_type           TEXT NOT NULL,                -- communicationsAlarm, qualityOfServiceAlarm, equipmentAlarm …
  perceived_severity   TEXT NOT NULL CHECK (perceived_severity IN ('critical','major','minor','warning','indeterminate','cleared')),
  probable_cause       TEXT NOT NULL,
  specific_problem     TEXT,
  alarmed_object       TEXT NOT NULL,
  alarmed_object_type  TEXT NOT NULL,
  source_system_id     TEXT NOT NULL,
  raised_time          TEXT NOT NULL,
  reporting_time       TEXT NOT NULL,
  changed_time         TEXT,
  cleared_time         TEXT,
  ack_state            TEXT NOT NULL CHECK (ack_state IN ('unacknowledged','acknowledged')),
  ack_user_id          TEXT,
  service_affecting    INTEGER NOT NULL,
  is_root_cause        INTEGER NOT NULL DEFAULT 0,
  problem_id           TEXT REFERENCES service_problems(id),
  crossed_threshold    TEXT                           -- crossedThresholdInformation (JSON)
);

-- ═══════════════════ Ограничение за неуплату: белый список (LogicalResource TMF639, версии — resourceVersion) ═══════════════════
CREATE TABLE IF NOT EXISTS whitelist_versions (
  version     INTEGER PRIMARY KEY,
  entries     TEXT NOT NULL,                  -- JSON [{address, purpose}]
  created_at  TEXT NOT NULL,
  author      TEXT NOT NULL,
  note        TEXT
);

-- ═══════════════════ Загрузка документов (расширение, аналог importJob TMF634) и расхождения учёта (TAM 7.2) ═══════════════════
CREATE TABLE IF NOT EXISTS doc_uploads (
  id          TEXT PRIMARY KEY,               -- UPL-021
  title       TEXT NOT NULL,
  doc_type    TEXT NOT NULL CHECK (doc_type IN ('project','asbuilt','invoice','olt_export','house_handover','rka')),
  file_name   TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('uploaded','parsing','done','done_with_discrepancies','error')),
  result      TEXT NOT NULL DEFAULT '{}',     -- JSON {created, updated, discrepancies, errors[], summary}
  author      TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS discrepancies (
  id           TEXT PRIMARY KEY,              -- DSC-017
  kind         TEXT NOT NULL,                 -- port_line | ont_port | unknown_ont
  resource_id  TEXT NOT NULL,
  source       TEXT NOT NULL,                 -- документ / опрос OLT / наряд
  upload_id    TEXT REFERENCES doc_uploads(id),
  in_account   TEXT NOT NULL,
  in_source    TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',    -- что именно пришло из источника (для «Исправить учёт»)
  state        TEXT NOT NULL CHECK (state IN ('open','resolved','rejected')),
  decision     TEXT CHECK (decision IN ('fix_account','fix_network','accept')),
  decided_by   TEXT,
  decided_at   TEXT,
  work_order_id TEXT,
  created_at   TEXT NOT NULL
);

-- ═══════════════════ Проверка услуги при подключении: ServiceTest (TMF653), до 3 попыток в цикле ═══════════════════
CREATE TABLE IF NOT EXISTS service_tests (
  id            TEXT PRIMARY KEY,            -- ST-ORD-0805-1-2 (цикл 1, попытка 2)
  order_id      TEXT,
  service_id    TEXT NOT NULL,
  cycle         INTEGER NOT NULL,            -- 1, 2… («Исправил — повторить тест» начинает новый цикл)
  attempt       INTEGER NOT NULL,            -- 1..3
  state         TEXT NOT NULL CHECK (state IN ('acknowledged','inProgress','completed','failed','cancelled')),
  reason        TEXT NOT NULL,               -- characteristic «причина запуска»: приёмка при подключении
  result        TEXT,                        -- passed | failed
  violation     TEXT,                        -- JSON ruleViolation + диагностика {metric, value, norm, cause, check, network}
  event_id      TEXT,
  started_at    TEXT NOT NULL,
  completed_at  TEXT
);
CREATE INDEX IF NOT EXISTS ix_service_tests_order ON service_tests(order_id);

-- ═══════════════════ OSS: запрос визита после автотеста без выезда и спрос без покрытия (бриф OSS, разд. 2 и 10) ═══════════════════
-- «Нужен визит»: событие в CRM → CRM согласует визит (TMF646) и уведомляет абонента (TMF681) → OSS создаёт наряд (TMF697).
CREATE TABLE IF NOT EXISTS oss_visit_requests (
  id              TEXT PRIMARY KEY,            -- VR-ORD-1105
  order_id        TEXT NOT NULL,
  test_id         TEXT,                        -- ServiceTest (TMF653) с диагностикой
  diagnosis       TEXT NOT NULL,               -- JSON {metric, value, norm, cause, check, network}
  state           TEXT NOT NULL CHECK (state IN ('requested','scheduled','completed','cancelled')),
  requested_at    TEXT NOT NULL,
  appointment_id  TEXT,                        -- визит CRM (TMF646 Appointment.id)
  start_at        TEXT,
  end_at          TEXT,
  work_order_id   TEXT,                        -- наряд «Устранение неисправности при подключении»
  scheduled_at    TEXT,
  closed_at       TEXT
);
CREATE INDEX IF NOT EXISTS ix_oss_visit_order ON oss_visit_requests(order_id);
-- «Спрос без покрытия»: адреса, по которым проверка техвозможности (TMF645) дала unqualified (eTOM 1.5.4.1.1).
CREATE TABLE IF NOT EXISTS oss_demand (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  place_id     TEXT NOT NULL UNIQUE,           -- квартира (LOC-U-…) или точка обслуживания (ADDR-…)
  address_id   TEXT,
  location_id  TEXT,
  rka_id       TEXT,
  name         TEXT NOT NULL,
  reason_code  TEXT NOT NULL,                  -- surveyRequired | noCapacity
  reason       TEXT NOT NULL,
  requests     INTEGER NOT NULL DEFAULT 1,
  first_at     TEXT NOT NULL,
  last_at      TEXT NOT NULL,
  order_id     TEXT,
  channel      TEXT
);

-- Техучёт OSS (каталог TMF634, связи и состояния TMF639, TMF652, TMF655, тикеты TMF621, plannedOutageIndicator): таблицы ops_* создаёт src/core/techacc.ts (OPS_SCHEMA)

-- 14.12: УТО — партии поступления, предпросмотр импорта, документы перемещений, заявки на пополнение ONT у инсталлятора (расширения DALACOM)
CREATE TABLE IF NOT EXISTS uto_batches (
  id            TEXT PRIMARY KEY,                    -- ПРТ-0001: партия поступления
  file_name     TEXT NOT NULL,
  file_hash     TEXT NOT NULL,                       -- sha256 файла: защита от повторного оприходования
  invoice_no    TEXT,                                -- номер накладной поставщика
  supplier      TEXT,
  warehouse_id  TEXT REFERENCES warehouses(id),
  rows_total    INTEGER NOT NULL,
  rows_posted   INTEGER NOT NULL DEFAULT 0,
  state         TEXT NOT NULL CHECK (state IN ('posting','posted')),
  created_at    TEXT NOT NULL,
  posted_at     TEXT,
  actor         TEXT
);
CREATE TABLE IF NOT EXISTS uto_import_previews (
  id            TEXT PRIMARY KEY,                    -- PRV-…: проверенный файл до подтверждения
  file_name     TEXT NOT NULL,
  file_hash     TEXT NOT NULL,
  rows_json     TEXT NOT NULL,                       -- строки, прошедшие проверку
  errors        INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  batch_id      TEXT,
  actor         TEXT
);
CREATE TABLE IF NOT EXISTS uto_moves (
  id            TEXT PRIMARY KEY,                    -- ДП-0001: документ передачи
  kind          TEXT NOT NULL,                       -- warehouse_installer | installer_warehouse | installer_installer | warehouse_warehouse | installer_subscriber | subscriber_installer | installer_diagnosis | diagnosis_reissue
  from_kind     TEXT NOT NULL, from_id TEXT,
  to_kind       TEXT NOT NULL, to_id TEXT,
  basis         TEXT NOT NULL,                       -- основание: свободная выдача, наряд WO-…, возврат, …
  work_order_id TEXT,                                -- целевая выдача под наряд
  state         TEXT NOT NULL CHECK (state IN ('pending','accepted','rejected','done')),
  items         INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  accepted_at   TEXT,
  actor         TEXT,
  accepted_by   TEXT,
  reason        TEXT,                                -- 14.12: причина отказа / расхождения при приёме
  exception_id  TEXT,                                -- запись сверки (wfm_exceptions, kind = reconcile)
  partial       INTEGER NOT NULL DEFAULT 0           -- принят частично (часть серийных номеров / недостача расходников)
);
CREATE TABLE IF NOT EXISTS uto_move_items (
  move_id  TEXT NOT NULL REFERENCES uto_moves(id),
  serial   TEXT NOT NULL REFERENCES terminals(serial),
  result      TEXT,                                -- 14.12: accepted | rejected (по каждому серийному номеру)
  reason      TEXT,
  from_status TEXT,                                -- статус до передачи (возврат инсталлятор → склад: снятый идёт на диагностику)
  PRIMARY KEY (move_id, serial)
);
-- 14.12 (миграция 2026-12-14-11): расходники в документе выдачи, остаток расходников на складе и журнал его движения (расширения DALACOM; в TMF639 v4 количества нет)
CREATE TABLE IF NOT EXISTS uto_move_lines (
  move_id       TEXT NOT NULL REFERENCES uto_moves(id),
  material_id   TEXT NOT NULL REFERENCES wfm_materials(id),
  qty_sent      REAL NOT NULL,
  qty_accepted  REAL,                                -- принято инсталлятором; меньше отправленного — недостача → сверка
  PRIMARY KEY (move_id, material_id)
);
CREATE TABLE IF NOT EXISTS uto_material_stock (
  warehouse_id  TEXT NOT NULL REFERENCES warehouses(id),
  material_id   TEXT NOT NULL REFERENCES wfm_materials(id),
  quantity      REAL NOT NULL,
  PRIMARY KEY (warehouse_id, material_id)
);
CREATE TABLE IF NOT EXISTS uto_material_moves (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  warehouse_id  TEXT NOT NULL,
  material_id   TEXT NOT NULL,
  delta         REAL NOT NULL,                       -- + поступление / возврат от инсталлятора, − выдача инсталлятору
  document      TEXT,                                -- ПРМ-… поступление, ДП-… выдача
  actor         TEXT,
  note          TEXT
);
-- 14.12: справочник характеристик оборудования (TMF634 resourceSpecCharacteristic); значения моделей — в resource_specs.attrs
CREATE TABLE IF NOT EXISTS resource_spec_char_defs (
  name        TEXT PRIMARY KEY,                      -- wifi, lan_ports, max_speed_mbps, qr_label, vendor
  label       TEXT NOT NULL,
  label_kk    TEXT NOT NULL,
  value_type  TEXT NOT NULL CHECK (value_type IN ('string','integer','boolean')),
  unit        TEXT,
  source      TEXT NOT NULL,                         -- catalog (resource_specs.attrs) | receipt (terminals.vendor)
  sort        INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS uto_replenishments (
  id            TEXT PRIMARY KEY,                    -- ЗПН-0001: заявка на пополнение ONT у инсталлятора
  installer_id  TEXT NOT NULL REFERENCES installers(id),
  kind          TEXT NOT NULL,                       -- ONT
  on_hand       INTEGER NOT NULL,
  minimum       INTEGER NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('open','fulfilled')),
  created_at    TEXT NOT NULL,
  fulfilled_at  TEXT
);
