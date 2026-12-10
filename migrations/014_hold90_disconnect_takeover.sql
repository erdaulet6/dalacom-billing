-- Hold до 90 дней, отключение (сброс в Welcome 1 Мбит/с) и смена жильца по QR —
-- документ «Dalacom_GPON_Hold_Otklyuchenie_TMF» (10.12.2026): F-07, D-05, FR-H-*, FR-T-*, FR-Q-*.

-- Hold: 7–90 дней (F-07), тип (F-06: RETENTION / SELF_SERVICE), причина (FR-H-06), старт с будущей даты, заказ TMF622
CREATE TABLE service_hold_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  start_date TEXT NOT NULL,             -- день 1 паузы (может быть в будущем — FR-H-06)
  end_date TEXT NOT NULL,               -- день, когда интернет возвращается (exclusive): start + days
  days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 90),
  status TEXT NOT NULL CHECK (status IN ('active','ended','cancelled')),
  block_event TEXT, unblock_event TEXT,
  shifted_days INTEGER NOT NULL DEFAULT 0,
  ended_on TEXT, ended_by TEXT,
  created TEXT NOT NULL,
  hold_type TEXT NOT NULL DEFAULT 'SELF_SERVICE' CHECK (hold_type IN ('SELF_SERVICE','RETENTION')),
  reason TEXT,                          -- VACATION / REPAIR / RELOCATION / OTHER
  order_id TEXT
);
INSERT INTO service_hold_new (id, account_id, start_date, end_date, days, status, block_event, unblock_event, shifted_days, ended_on, ended_by, created)
  SELECT id, account_id, start_date, end_date, days, status, block_event, unblock_event, shifted_days, ended_on, ended_by, created FROM service_hold;
DROP TABLE service_hold;
ALTER TABLE service_hold_new RENAME TO service_hold;
CREATE INDEX hold_account ON service_hold(account_id, status);

-- Отключение по заявке (S4): сейчас или в конце оплаченного периода; причина ухода и отказ от Retention Hold (FR-H-05)
CREATE TABLE disconnect_request (
  id TEXT PRIMARY KEY,                  -- DSC-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  effective_date TEXT NOT NULL,
  termination_reason TEXT NOT NULL,     -- CUSTOMER_REQUEST / TENANT_CHANGE / NON_PAYMENT / RELOCATION / HOLD_EXPIRED
  churn_reason TEXT,
  retention_offered INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('scheduled','done','cancelled')),
  order_id TEXT,
  created TEXT NOT NULL, done_on TEXT
);
CREATE INDEX disconnect_account ON disconnect_request(account_id, status);

-- Смена жильца по QR (S5): запрос нового жильца, ответ прежнего или таймаут
CREATE TABLE takeover (
  id TEXT PRIMARY KEY,                  -- TKO-000001
  ont_serial TEXT NOT NULL,
  address_id TEXT, flat TEXT,
  old_account TEXT NOT NULL,
  new_phone TEXT NOT NULL, new_name TEXT,
  order_id TEXT,                        -- TMF622 ProductOrder category TenantChange (held)
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','cancelled','completed')),
  answer TEXT,                          -- LEFT / RELOCATE / LIVE_HERE / TIMEOUT
  deadline TEXT NOT NULL,               -- ISO
  created TEXT NOT NULL, decided TEXT
);
CREATE INDEX takeover_ont ON takeover(ont_serial, status);
CREATE INDEX takeover_old ON takeover(old_account, status);

-- «Требует внимания»: спор при смене жильца (S5, отказ прежнего жильца) и перенос договора на новый адрес (T10)
CREATE TABLE attention_item_new (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('MODE_ORDER_FAILED','UNIDENTIFIED_PAYMENT','DUPLICATE_PAYMENT','TENANT_DISPUTE','RELOCATION')),
  ref TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
INSERT INTO attention_item_new SELECT id, account_id, type, ref, note, created_at, resolved_at, resolved_by FROM attention_item;
DROP TABLE attention_item;
ALTER TABLE attention_item_new RENAME TO attention_item;
CREATE INDEX attention_open ON attention_item(type, resolved_at);
