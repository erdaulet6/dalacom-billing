-- 008: OSS over TM Forum (OSS_MODE=tmf): commands go out as TMF641 ServiceOrders, facts come back as TMF641/TMF638 events.
-- A third channel value 'tmf'; SQLite cannot ALTER a CHECK, so the table is rebuilt with every column kept.
CREATE TABLE oss_event_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  action TEXT NOT NULL CHECK (action IN ('restrict','restore','activate')),
  command TEXT NOT NULL,                -- commercial_block | commercial_unblock | profile_change | activate
  profile TEXT,                         -- bandwidth profile for profile_change (WELCOME-1M, BB-300 …)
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
