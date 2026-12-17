/**
 * Миграции базы с откатом (требование ТЗ: «миграции БД с откатом»).
 *
 * Каждая миграция — { id, title, up, down }. Применённые записываются в schema_migrations.
 * openDb() применяет недостающие up после schema.sql; откат — `npm run migrate -- down <id>` (только последней применённой).
 * up идемпотентна: если структура уже новая (свежая база из schema.sql), миграция только отмечается применённой.
 *
 * Старые «тихие» ALTER в wfm.ts (date_to, firm, type, wfm_shifts) остаются как есть — новые изменения схемы идут только сюда.
 */
import type { Db } from './db.ts';

export type Migration = { id: string; title: string; up: (db: Db) => void; down: (db: Db) => void };

const ddlOf = (db: Db, table: string) =>
  (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as { sql: string } | undefined)?.sql ?? '';

/** Пересборка таблицы с новым DDL (SQLite не меняет CHECK через ALTER): копия данных, замена, без внешних ключей на время. */
function rebuild(db: Db, table: string, ddl: string, columns: string, where = '') {
  db.exec('PRAGMA foreign_keys = OFF');
  // 14.12: без legacy_alter_table SQLite при RENAME переписывает внешние ключи ДРУГИХ таблиц на «${table}__old»,
  // а после DROP они висят («no such table: terminals__old»). С legacy — ссылки остаются на имя таблицы.
  db.exec('PRAGMA legacy_alter_table = ON');
  const indexes = (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL`).all(table) as Array<{ sql: string }>).map((x) => x.sql);
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`ALTER TABLE ${table} RENAME TO ${table}__old`);
      db.exec(ddl);
      db.exec(`INSERT INTO ${table}(${columns}) SELECT ${columns} FROM ${table}__old ${where}`);
      db.exec(`DROP TABLE ${table}__old`);
      for (const ix of indexes) db.exec(ix.replace(/^CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/, 'CREATE $1INDEX IF NOT EXISTS '));
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  } finally { db.exec('PRAGMA legacy_alter_table = OFF'); db.exec('PRAGMA foreign_keys = ON'); }
}
/** таблицы, у которых внешний ключ указывает на временное имя пересобранной таблицы (последствие миграций 08–09 до исправления) */
const danglingFk = (db: Db) => (db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%"terminals\_\_old"%' ESCAPE '\\'`).all() as Array<{ name: string; sql: string }>);
const colsOf = (db: Db, t: string) => (db.prepare(`PRAGMA table_info("${t}")`).all() as Array<{ name: string }>).map((c) => c.name).join(', ');

const HUBS_COLS = 'id, api, callback, query, created_at';
const hubsDdl = (apis: string[]) => `CREATE TABLE tmf_hubs (
  id          TEXT PRIMARY KEY,
  api         TEXT NOT NULL CHECK (api IN (${apis.map((a) => `'${a}'`).join(',')})),
  callback    TEXT NOT NULL,
  query       TEXT,
  created_at  TEXT NOT NULL
)`;

const SE_COLS = 'event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint, reason';
const seDdl = (types: string[]) => `CREATE TABLE service_events (
  event_id     TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN (${types.map((t) => `'${t}'`).join(',')})),
  profile_id   TEXT,
  source       TEXT NOT NULL,
  occurred_at  TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  reason       TEXT
)`;
const SE_BASE = ['commercial_block', 'commercial_unblock', 'profile_change', 'service_terminate'];
const T_BASE = ['in_stock', 'issued', 'installed', 'return_pending', 'removed', 'faulty'];
const T_LIFE = [...T_BASE, 'awaiting_dismantle', 'awaiting_diagnosis', 'ready_for_reuse', 'in_repair', 'written_off'];
const T_COLS = 'serial, kind, model, spec_id, status, warehouse_id, installer_id, order_id, port_id, address_id, unit_id, qr_payload, ownership, updated_at';
const tDdl = (st: string[]) => `CREATE TABLE terminals (
  serial        TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('ONT','WIFI_ROUTER','MESH')),
  model         TEXT NOT NULL,
  spec_id       TEXT REFERENCES resource_specs(id),
  status        TEXT NOT NULL CHECK (status IN (${st.map((x) => `'${x}'`).join(',')})),
  warehouse_id  TEXT REFERENCES warehouses(id),
  installer_id  TEXT REFERENCES installers(id),
  order_id      TEXT REFERENCES orders(id),
  port_id       TEXT REFERENCES box_ports(id),
  address_id    TEXT REFERENCES addresses(id),
  unit_id       TEXT REFERENCES locations(id),
  qr_payload    TEXT UNIQUE,
  ownership     TEXT NOT NULL DEFAULT 'operator' CHECK (ownership IN ('operator','installment','subscriber')),
  updated_at    TEXT NOT NULL
)`;
const T_COLS2 = `${T_COLS}, vendor, mac, inventory_no, batch_id, received_on, pending_to, reserved_wo`;
const t2Ddl = (st: string[]) => tDdl(st).replace(/\n\)$/, `,
  vendor TEXT, mac TEXT, inventory_no TEXT, batch_id TEXT, received_on TEXT, pending_to TEXT, reserved_wo TEXT
)`);
const T_IDX2 = `CREATE UNIQUE INDEX IF NOT EXISTS ux_terminals_mac ON terminals(mac) WHERE mac IS NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS ux_terminals_inv ON terminals(inventory_no) WHERE inventory_no IS NOT NULL`;
const UTO_TABLES = `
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
  accepted_by   TEXT
);
CREATE TABLE IF NOT EXISTS uto_move_items (
  move_id  TEXT NOT NULL REFERENCES uto_moves(id),
  serial   TEXT NOT NULL REFERENCES terminals(serial),
  PRIMARY KEY (move_id, serial)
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
`;
/* 14.12 (2026-12-14-11): склад УТО — расширения DALACOM поверх TMF639 (в TMF639 v4 нет количества и документа передачи) */
const UTO_T_COLS: Array<[string, string]> = [['condition', 'TEXT'], ['responsible', 'TEXT'], ['invoice_no', 'TEXT']];
const UTO_MI_COLS: Array<[string, string]> = [['result', 'TEXT'], ['reason', 'TEXT'], ['from_status', 'TEXT']];
const UTO_MV_COLS: Array<[string, string]> = [['reason', 'TEXT'], ['exception_id', 'TEXT'], ['partial', 'INTEGER NOT NULL DEFAULT 0']];
const UTO_WH_TABLES = `
CREATE TABLE IF NOT EXISTS uto_move_lines (
  move_id       TEXT NOT NULL REFERENCES uto_moves(id),
  material_id   TEXT NOT NULL REFERENCES wfm_materials(id),
  qty_sent      REAL NOT NULL,
  qty_accepted  REAL,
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
  delta         REAL NOT NULL,
  document      TEXT,
  actor         TEXT,
  note          TEXT
);`;
const T_IDX = `CREATE UNIQUE INDEX IF NOT EXISTS ux_terminals_active_order ON terminals(order_id) WHERE order_id IS NOT NULL AND kind = 'ONT' AND status IN ('issued','installed')`;
const DISMANTLE_SPEC = ['WS-DISMANTLE', 'Демонтаж и возврат оборудования', 'Снять ONT DALACOM после отключения, сверить серийный номер, комплект и состояние, подписать электронный акт', 1, 30, 'ftth_install', 4, null,
  JSON.stringify(['geo', 'scan_ont', 'dismantle', 'signature']), '{}'] as const;

export const MIGRATIONS: Migration[] = [
  {
    id: '2026-12-13-01-tmf656-hub',
    title: 'Подписки TMF656: tmf_hubs.api допускает serviceProblemManagement (POST /tmf-api/serviceProblemManagement/v5/hub отвечал 500)',
    up(db) {
      if (ddlOf(db, 'tmf_hubs').includes('serviceProblemManagement')) return;
      rebuild(db, 'tmf_hubs', hubsDdl(['serviceOrdering', 'serviceInventory', 'serviceProblemManagement']), HUBS_COLS);
    },
    down(db) {
      if (!ddlOf(db, 'tmf_hubs').includes('serviceProblemManagement')) return;
      // подписки TMF656 при откате удаляются: старая схема их не допускает (отчёт — в выводе migrate)
      rebuild(db, 'tmf_hubs', hubsDdl(['serviceOrdering', 'serviceInventory']), HUBS_COLS, `WHERE api IN ('serviceOrdering','serviceInventory')`);
    },
  },
  {
    id: '2026-12-13-02-visit-hold',
    title: 'Бронь времени визита (TMF646 Appointment initialized до наряда): wfm_slot_holds — исполнитель закрепляется при выборе времени, двойная бронь исключена',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS wfm_slot_holds (
        id            TEXT PRIMARY KEY,                 -- APT-H0001: id визита TMF646, пока наряда нет
        installer_id  TEXT NOT NULL,                    -- relatedParty role=performer
        spec_id       TEXT NOT NULL,                    -- вид работы (TMF713 WorkSpecification)
        address_id    TEXT NOT NULL,                    -- relatedPlace
        start_at      TEXT NOT NULL,
        end_at        TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('held','used','released','expired')),
        expires_at    TEXT NOT NULL,
        work_order_id TEXT,                             -- наряд, который занял бронь (status = used)
        contact       TEXT,
        created_at    TEXT NOT NULL,
        last_update   TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS ix_wfm_slot_holds_inst ON wfm_slot_holds(installer_id, status, start_at);`);
    },
    down(db) { db.exec('DROP TABLE IF EXISTS wfm_slot_holds'); },
  },
  {
    id: '2026-12-13-03-smart-shadow',
    title: 'Умный распределитель в теневом режиме: журнал решений wfm_shadow_decisions (что выбрал бы он и почему, рядом с действующим назначением)',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS wfm_shadow_decisions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        at            TEXT NOT NULL,
        ref           TEXT NOT NULL,                    -- наряд WO-… или бронь визита APT-H…
        start_at      TEXT NOT NULL,
        actual        TEXT,                             -- кого назначило действующее автоназначение
        shadow        TEXT,                             -- кого выбрал бы умный распределитель
        agree         INTEGER NOT NULL,
        factors       TEXT NOT NULL);                   -- JSON: кандидаты и факторы
      CREATE INDEX IF NOT EXISTS ix_wfm_shadow_at ON wfm_shadow_decisions(at);`);
    },
    down(db) { db.exec('DROP TABLE IF EXISTS wfm_shadow_decisions'); },
  },
  {
    id: '2026-12-13-04-dispatch-mode',
    title: 'Режим распределителя (решение руководства 13.12): журнал переключений теневой/рабочий — кто, когда, основание и номер согласования',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS wfm_dispatch_mode_log (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        at            TEXT NOT NULL,
        mode          TEXT NOT NULL CHECK (mode IN ('shadow','live')),
        actor         TEXT NOT NULL,
        role          TEXT NOT NULL,
        reason        TEXT NOT NULL,
        approval_ref  TEXT NOT NULL);`);
    },
    down(db) { db.exec('DROP TABLE IF EXISTS wfm_dispatch_mode_log'); },
  },
  {
    id: '2026-12-13-05-speed-profiles',
    title: 'Профили скорости по утверждённой матрице тарифов (решение 13.12): BB-400, BB-600, BB-700 — без них заказ Dalacom 200/24, 500/24, 500/36 не активировался',
    up(db) {
      // симметричные, как все профили каталога; существующие строки не меняются
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'service_profiles'").get()) return;
      const ins = db.prepare("INSERT OR IGNORE INTO service_profiles(id, name, kind, down_mbps, up_mbps) VALUES(?, ?, 'tariff', ?, ?)");
      for (const v of [400, 600, 700]) ins.run(`BB-${v}`, `Интернет ${v} Мбит/с`, v, v);
    },
    down(db) {
      // откат только неиспользуемых профилей: услугу с профилем не трогаем
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'service_profiles'").get()) return;
      for (const v of [400, 600, 700]) {
        const id = `BB-${v}`;
        const used = db.prepare('SELECT 1 FROM services WHERE profile_id = ? LIMIT 1').get(id);
        if (!used) db.prepare('DELETE FROM service_profiles WHERE id = ?').run(id);
      }
    },
  },
  {
    id: '2026-12-13-06-zone-radius',
    title: 'Радиусы соседства для каждого населённого пункта (решение 13.12): «соседний дом» и «до 1 км» — настраиваются, журнал изменений',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS wfm_zone_radius (
        settlement    TEXT PRIMARY KEY,                 -- населённый пункт как в адресе: «с. Маншук»
        neighbour_m   INTEGER NOT NULL CHECK (neighbour_m > 0),
        near_m        INTEGER NOT NULL CHECK (near_m > 0),
        updated_at    TEXT NOT NULL,
        actor         TEXT NOT NULL,
        reason        TEXT NOT NULL);`);
    },
    down(db) { db.exec('DROP TABLE IF EXISTS wfm_zone_radius'); },
  },
  {
    id: '2026-12-13-07-wifi-config-event',
    title: 'Wi-Fi абонента из приложения (13.12): service_events.type допускает wifi_config — имя и пароль на ONT через ACS, пароль не хранится',
    up(db) {
      const ddl = ddlOf(db, 'service_events');
      if (!ddl || ddl.includes('wifi_config')) return;
      rebuild(db, 'service_events', seDdl([...SE_BASE, 'wifi_config']), SE_COLS);
    },
    down(db) {
      const ddl = ddlOf(db, 'service_events');
      if (!ddl || !ddl.includes('wifi_config')) return;
      // при откате записи wifi_config удаляются: старая схема их не допускает (факт применения остаётся в журнале events)
      rebuild(db, 'service_events', seDdl(SE_BASE), SE_COLS, `WHERE type <> 'wifi_config'`);
    },
  },
  {
    id: '2026-12-13-08-ont-lifecycle',
    title: 'Жизненный цикл ONT (13.12): демонтаж после отключения, приёмка, диагностика, повторная установка — статусы DALACOM и вид работы «Демонтаж и возврат оборудования»',
    up(db) {
      const ddl = ddlOf(db, 'terminals');
      if (ddl && !ddl.includes('awaiting_dismantle')) { rebuild(db, 'terminals', tDdl(T_LIFE), T_COLS); db.exec(T_IDX); }
      if (ddlOf(db, 'wfm_work_specs')) db.prepare(`INSERT OR IGNORE INTO wfm_work_specs(id, name, description, is_appointment_required, standard_duration_min, skill, priority, sla_hours, required_close, material_norm)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(...DISMANTLE_SPEC);
    },
    down(db) {
      const ddl = ddlOf(db, 'terminals');
      // устройства в новых статусах при откате возвращаются в ближайший прежний: снятые — removed, готовые — in_stock, остальное — faulty
      if (ddl && ddl.includes('awaiting_dismantle')) {
        db.exec(`UPDATE terminals SET status = CASE status WHEN 'awaiting_dismantle' THEN 'installed' WHEN 'awaiting_diagnosis' THEN 'removed' WHEN 'ready_for_reuse' THEN 'in_stock' WHEN 'in_repair' THEN 'faulty' WHEN 'written_off' THEN 'faulty' ELSE status END`);
        rebuild(db, 'terminals', tDdl(T_BASE), T_COLS); db.exec(T_IDX);
      }
      if (ddlOf(db, 'wfm_work_specs') && !db.prepare("SELECT 1 FROM wfm_works WHERE spec_id = 'WS-DISMANTLE' LIMIT 1").get()) db.prepare("DELETE FROM wfm_work_specs WHERE id = 'WS-DISMANTLE'").run();
    },
  },
  {
    id: '2026-12-14-09-uto-bulk',
    title: 'УТО (14.12): импорт партий из Excel/CSV, выдача без адреса в личный запас инсталлятора с подтверждением приёма, документы перемещений, заявки на пополнение ONT, «Центральный склад»',
    up(db) {
      const ddl = ddlOf(db, 'terminals');
      if (ddl && !ddl.includes('reserved_wo')) {
        rebuild(db, 'terminals', t2Ddl([...T_LIFE, 'in_transit']), T_COLS);
        db.exec(T_IDX);
      }
      if (ddlOf(db, 'terminals').includes('reserved_wo')) db.exec(T_IDX2);   // и для свежей базы из schema.sql
      if (ddlOf(db, 'warehouses')) { db.exec(UTO_TABLES); db.prepare("INSERT OR IGNORE INTO warehouses(id, name) VALUES('WH-CENTRAL', 'Центральный склад')").run(); }
    },
    down(db) {
      for (const t of ['uto_move_items', 'uto_moves', 'uto_replenishments', 'uto_import_previews', 'uto_batches']) db.exec(`DROP TABLE IF EXISTS ${t}`);
      const ddl = ddlOf(db, 'terminals');
      if (ddl && ddl.includes('reserved_wo')) {
        db.exec(`UPDATE terminals SET status = 'in_stock' WHERE status = 'in_transit'`);
        rebuild(db, 'terminals', tDdl(T_LIFE), T_COLS); db.exec(T_IDX);
      }
      if (ddlOf(db, 'warehouses') && !db.prepare("SELECT 1 FROM terminals WHERE warehouse_id = 'WH-CENTRAL' LIMIT 1").get()) db.prepare("DELETE FROM warehouses WHERE id = 'WH-CENTRAL'").run();
    },
  },
  {
    id: '2026-12-14-10-fk-repair',
    title: 'Ремонт внешних ключей (14.12): после пересборки terminals ссылки box_ports, services, terminal_history, device_mgmt, device_diag, uto_move_items указывали на «terminals__old» — пересобраны со ссылкой на terminals',
    up(db) {
      for (const t of danglingFk(db)) rebuild(db, t.name, t.sql.replace(/"terminals__old"/g, 'terminals').replace(/^CREATE TABLE "?[a-z_]+"?/, `CREATE TABLE ${t.name}`), colsOf(db, t.name));
    },
    down() { /* ремонт не откатывается: прежнее состояние было повреждённым */ },
  },
  {
    id: '2026-12-14-11-uto-warehouse',
    title: 'УТО: склад (14.12, пункты 5–6 ТЗ) — у ONT состояние при поступлении, ответственный и накладная; строки расходников в документе выдачи, частичный приём и причина по каждому серийному номеру; остаток расходников на складе с журналом движения',
    up(db) {
      const has = (t: string) => !!ddlOf(db, t);
      const cols = (t: string) => colsOf(db, t).split(', ');
      const add = (t: string, defs: Array<[string, string]>) => { if (!has(t)) return; const c = cols(t); for (const [n, d] of defs) if (!c.includes(n)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${n} ${d}`); };
      add('terminals', UTO_T_COLS);
      add('uto_move_items', UTO_MI_COLS);
      add('uto_moves', UTO_MV_COLS);
      if (has('warehouses')) db.exec(UTO_WH_TABLES);
    },
    down(db) {
      for (const t of ['uto_material_moves', 'uto_material_stock', 'uto_move_lines']) db.exec(`DROP TABLE IF EXISTS ${t}`);
      const drop = (t: string, defs: Array<[string, string]>) => { if (!ddlOf(db, t)) return; const c = colsOf(db, t).split(', '); for (const [n] of defs) if (c.includes(n)) db.exec(`ALTER TABLE ${t} DROP COLUMN ${n}`); };
      drop('terminals', UTO_T_COLS); drop('uto_move_items', UTO_MI_COLS); drop('uto_moves', UTO_MV_COLS);
    },
  },
  {
    id: '2026-12-14-12-uto-characteristics',
    title: 'УТО: справочник характеристик оборудования (решение 14.12, п. 5) — определения TMF634 resourceSpecCharacteristic; значения берутся только из каталога resource_specs.attrs',
    up(db) { db.exec(SPEC_CHAR_TABLE); seedSpecCharDefs(db); },
    down(db) { db.exec('DROP TABLE IF EXISTS resource_spec_char_defs'); },
  },
  {
    id: '2026-12-15-13-problem-workplace',
    title: 'Аварии (15.12): рабочее место диспетчера — бизнес-этап аварии поверх статуса TMF656, диагностика и проверка восстановления, ответственный, '
      + 'тип исполнителя, территория, расчётное время, флаг «причина предполагаемая», уровень эскалации, параметры демо-сценария; у роутера — переопределение '
      + 'оптического уровня для симуляции. Ничего не удаляется; у старых аварий этап выводится из статуса.',
    up(db) {
      const cols = (t: string) => colsOf(db, t).split(', ');
      const add = (t: string, defs: Array<[string, string]>) => { if (!ddlOf(db, t)) return; const c = cols(t); for (const [n, d] of defs) if (!c.includes(n)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${n} ${d}`); };
      add('service_problems', PROBLEM_COLS);
      add('device_mgmt', [['rx_override', 'REAL']]);
    },
    down(db) {
      const drop = (t: string, defs: Array<[string, string]>) => { if (!ddlOf(db, t)) return; const c = colsOf(db, t).split(', '); for (const [n] of defs) if (c.includes(n)) db.exec(`ALTER TABLE ${t} DROP COLUMN ${n}`); };
      drop('service_problems', PROBLEM_COLS); drop('device_mgmt', [['rx_override', 'REAL']]);
    },
  },
  {
    id: '2026-12-15-14-network-constructor',
    title: 'Конструктор сети и атлас (15.12): модель / производитель / серийный номер OLT; волокна кабеля и их состояние; абонентские линии (по монтажу, '
      + 'длина и маршрут); зоны покрытия; отдельная таблица смоделированных участков демо-стенда (признак SIMULATED, исполнительная схема не меняется).',
    up(db) {
      if (ddlOf(db, 'olts')) { const c = colsOf(db, 'olts').split(', '); for (const n of ['model', 'vendor', 'serial_no']) if (!c.includes(n)) db.exec(`ALTER TABLE olts ADD COLUMN ${n} TEXT`); }
      db.exec(NETWORK_CONSTRUCTOR_SCHEMA);
    },
    down(db) {
      db.exec('DROP TABLE IF EXISTS sim_cable_segments; DROP TABLE IF EXISTS coverage_zones; DROP TABLE IF EXISTS subscriber_lines; DROP TABLE IF EXISTS cable_fibers;');
      if (ddlOf(db, 'olts')) { const c = colsOf(db, 'olts').split(', '); for (const n of ['model', 'vendor', 'serial_no']) if (c.includes(n)) db.exec(`ALTER TABLE olts DROP COLUMN ${n}`); }
    },
  },
];
/** 15.12: расширения DALACOM слоя ресурсов (TMF639): волокна, абонентские линии, зоны покрытия, смоделированные участки демо-стенда. */
export const NETWORK_CONSTRUCTOR_SCHEMA = `
CREATE TABLE IF NOT EXISTS cable_fibers (
  cable TEXT NOT NULL, fiber INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('free','used','reserved','damaged')),
  purpose TEXT, note TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (cable, fiber));
CREATE TABLE IF NOT EXISTS subscriber_lines (
  id TEXT PRIMARY KEY, port_id TEXT NOT NULL, order_id TEXT, unit_id TEXT, address_id TEXT,
  length_m REAL, geometry TEXT, source TEXT NOT NULL CHECK (source IN ('install','manual')), work_order_id TEXT, note TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_subscriber_lines_port ON subscriber_lines(port_id);
CREATE TABLE IF NOT EXISTS coverage_zones (
  id TEXT PRIMARY KEY, locality_id TEXT, name TEXT NOT NULL, geometry TEXT NOT NULL, source TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sim_cable_segments (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('link','drop')), from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  geometry TEXT NOT NULL, length_m REAL, reason TEXT NOT NULL, created_at TEXT NOT NULL);
`;
/** 15.12: поля рабочего места диспетчера в аварии (service_problems). Этап — бизнес-статус DALACOM; status остаётся статусом TMF656. */
export const PROBLEM_COLS: Array<[string, string]> = [
  ['stage', 'TEXT'], ['stage_before', 'TEXT'], ['eta', 'TEXT'], ['diagnosis', 'TEXT'], ['verification', 'TEXT'], ['executor', 'TEXT'],
  ['territory', 'TEXT'], ['suspected', 'INTEGER NOT NULL DEFAULT 0'], ['sim', 'TEXT'], ['escalated', 'INTEGER NOT NULL DEFAULT 0'], ['problem_type', 'TEXT'],
];

/** 14.12: справочник характеристик (TMF634 ResourceSpecificationCharacteristic: name, valueType, unitOfMeasure). Значения у моделей —
 *  в каталоге (resource_specs.attrs), здесь только определения; ничего не придумывается: ключи взяты из того, что уже есть в каталоге ONT/CPE,
 *  «Производитель» — поле поступления (terminals.vendor), в каталоге значения нет. */
export const SPEC_CHAR_TABLE = `CREATE TABLE IF NOT EXISTS resource_spec_char_defs (
  name        TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  label_kk    TEXT NOT NULL,
  value_type  TEXT NOT NULL CHECK (value_type IN ('string','integer','boolean')),
  unit        TEXT,
  source      TEXT NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0
)`;
export const SPEC_CHAR_DEFS: Array<[string, string, string, 'string' | 'integer' | 'boolean', string | null, string, number]> = [
  ['wifi', 'Wi-Fi', 'Wi-Fi', 'string', null, 'catalog', 1],
  ['lan_ports', 'LAN-порты', 'LAN порттары', 'integer', 'шт', 'catalog', 2],
  ['max_speed_mbps', 'Макс. скорость', 'Макс. жылдамдық', 'integer', 'Мбит/с', 'catalog', 3],
  ['qr_label', 'QR-наклейка', 'QR-жапсырма', 'boolean', null, 'catalog', 4],
  ['vendor', 'Производитель', 'Өндіруші', 'string', null, 'receipt', 5],
];
export function seedSpecCharDefs(db: Db) {
  if (!ddlOf(db, 'resource_spec_char_defs')) return;
  const ins = db.prepare('INSERT OR IGNORE INTO resource_spec_char_defs(name, label, label_kk, value_type, unit, source, sort) VALUES(?,?,?,?,?,?,?)');
  for (const r of SPEC_CHAR_DEFS) ins.run(...r);
}

function ensureTable(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, title TEXT NOT NULL, applied_at TEXT NOT NULL)`);
}
export function applied(db: Db): string[] {
  ensureTable(db);
  return (db.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
}
/** Применить все недостающие миграции по порядку. */
export function migrateUp(db: Db): string[] {
  const done = new Set(applied(db));
  const out: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    m.up(db);
    db.prepare('INSERT INTO schema_migrations(id, title, applied_at) VALUES(?,?,?)').run(m.id, m.title, new Date().toISOString());
    out.push(m.id);
  }
  return out;
}
/** Откатить последнюю применённую миграцию (id обязателен — защита от случайного отката не той). */
export function migrateDown(db: Db, id: string): string {
  const list = applied(db);
  const last = list.at(-1);
  if (!last) throw new Error('Нет применённых миграций.');
  if (last !== id) throw new Error(`Откатывается только последняя применённая миграция: ${last} (запрошена ${id}).`);
  const m = MIGRATIONS.find((x) => x.id === id);
  if (!m) throw new Error(`Миграция ${id} не найдена в коде.`);
  m.down(db);
  db.prepare('DELETE FROM schema_migrations WHERE id = ?').run(id);
  return id;
}
