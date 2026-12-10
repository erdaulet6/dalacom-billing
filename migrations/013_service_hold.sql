-- 013: Hold (добровольная приостановка, 7–30 дней) и отключение по заявке абонента.
-- oss_event получает действия hold / unhold (commercial_block / commercial_unblock на линии: порт и ONT остаются за абонентом)
-- и release (отключение: порт освобождается). SQLite cannot ALTER a CHECK, so the table is rebuilt with every column kept.
CREATE TABLE oss_event_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  action TEXT NOT NULL CHECK (action IN ('restrict','restore','activate','hold','unhold','release')),
  command TEXT NOT NULL,
  profile TEXT,
  reason_code TEXT NOT NULL, reason TEXT NOT NULL,
  effective_at TEXT NOT NULL,
  bill_id TEXT, payment_id TEXT, wallet_op_id TEXT, product_id TEXT, tech_order_id TEXT,
  products TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'simulator' CHECK (channel IN ('simulator','tech','tmf')),
  status TEXT NOT NULL CHECK (status IN ('sent','confirmed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt TEXT,
  oss_response TEXT,
  created TEXT NOT NULL, confirmed TEXT,
  product_order_id TEXT
);
INSERT INTO oss_event_new (id, account_id, action, command, profile, reason_code, reason, effective_at, bill_id, payment_id, wallet_op_id, product_id, tech_order_id,
                           products, channel, status, attempts, last_error, next_attempt, oss_response, created, confirmed, product_order_id)
  SELECT id, account_id, action, command, profile, reason_code, reason, effective_at, bill_id, payment_id, wallet_op_id, product_id, tech_order_id,
         products, channel, status, attempts, last_error, next_attempt, oss_response, created, confirmed, product_order_id FROM oss_event;
DROP TABLE oss_event;
ALTER TABLE oss_event_new RENAME TO oss_event;
CREATE INDEX oss_account ON oss_event(account_id, created);
CREATE INDEX oss_pending ON oss_event(status, next_attempt);

CREATE TABLE service_hold (
  id TEXT PRIMARY KEY,                  -- HLD-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  start_date TEXT NOT NULL,             -- the first day on hold
  end_date TEXT NOT NULL,               -- the planned day the internet returns (exclusive)
  days INTEGER NOT NULL CHECK (days BETWEEN 7 AND 30),
  status TEXT NOT NULL CHECK (status IN ('active','ended','cancelled')),
  block_event TEXT, unblock_event TEXT,
  shifted_days INTEGER NOT NULL DEFAULT 0,   -- prepaid: how far the next debit moved (the paid month is used after the hold)
  ended_on TEXT, ended_by TEXT,
  created TEXT NOT NULL
);
CREATE INDEX hold_account ON service_hold(account_id, status);
