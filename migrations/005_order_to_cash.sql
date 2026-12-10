-- 005: Order-to-Activate (TMF622 order → billing account + pending subscription), installer rewards (BP-13),
-- subscriber notifications (TMF681), payment methods (TMF670 autopay).

-- CRM is the owner of the party (TMF632/TMF629): billing keeps the CRM party id, never a second copy of the customer
ALTER TABLE customer ADD COLUMN crm_party_id TEXT;
CREATE UNIQUE INDEX customer_crm ON customer(crm_party_id) WHERE crm_party_id IS NOT NULL;

-- installers: same ids as the DALACOM tech-accounting module (INST-01, INST-02) + external certified partners
CREATE TABLE installer (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('staff','partner')),
  rating REAL,
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO installer VALUES
  ('INST-01','Т. Сапаров','+7 700 000 00 01','staff',4.9,1),
  ('INST-02','Д. Ахметов','+7 700 000 00 02','staff',4.8,1),
  ('INST-P01','ИП «Жылдам Монтаж» (партнёр)','+7 700 000 00 11','partner',4.7,1);

-- reward rates per work type (KZT, minor units)
CREATE TABLE reward_rate (code TEXT PRIMARY KEY, name TEXT NOT NULL, amount_minor INTEGER NOT NULL);
INSERT INTO reward_rate VALUES
  ('gpon_install','Подключение GPON: монтаж ONT и активация',500000),
  ('sla_bonus','Бонус: активация в день, выбранный абонентом',100000),
  ('partner_fee','Надбавка внешнему партнёру (выезд на своём транспорте)',50000);

CREATE TABLE installer_reward (
  id TEXT PRIMARY KEY,
  installer_id TEXT NOT NULL REFERENCES installer(id),
  product_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES account(id),
  tech_order_id TEXT,
  order_id TEXT,
  base_minor INTEGER NOT NULL,
  bonus_minor INTEGER NOT NULL DEFAULT 0,
  amount_minor INTEGER NOT NULL,
  formula TEXT NOT NULL,
  activation_date TEXT NOT NULL,
  requested_date TEXT,
  period TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('accrued','in_payout','paid','cancelled')),
  payout_id TEXT,
  source TEXT NOT NULL,
  created TEXT NOT NULL,
  actor TEXT
);
-- one reward per connected subscription (a replayed activation event never pays twice)
CREATE UNIQUE INDEX reward_once ON installer_reward(product_id) WHERE status <> 'cancelled';

CREATE TABLE installer_payout (
  id TEXT PRIMARY KEY,
  period TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','approved','paid')),
  total_minor INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  created TEXT NOT NULL,
  created_by TEXT,
  approved TEXT,
  approved_by TEXT,
  paid TEXT,
  paid_by TEXT
);

-- TMF681 messages sent by billing: one per business fact (dedup key)
CREATE TABLE notification (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL UNIQUE,
  account_id TEXT,
  kind TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE INDEX notification_account ON notification(account_id);
