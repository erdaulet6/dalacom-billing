-- 004: activation-driven charging, OSS command lifecycle (decision vs fact, retries), one-time fees and discounts,
-- payment reversal, bank reconciliation, operators/approvals, period close, billing run progress.

-- operators (who did what; approvals need a supervisor different from the requester)
CREATE TABLE operator (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('operator','supervisor','system')));
INSERT INTO operator VALUES ('op-aliya','Алия Нурова','operator'), ('op-ruslan','Руслан Ахметов','supervisor'), ('system','Система','system'), ('mcp-agent','ИИ-агент (MCP)','operator');
ALTER TABLE journal ADD COLUMN actor TEXT;

-- charge: new kinds (one-time fee, discount) → table rebuild (SQLite cannot alter a CHECK)
CREATE TABLE charge_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  product_id TEXT, offering_id TEXT, offering_name TEXT,
  pop_id TEXT, price_version TEXT, unit_price_minor INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('recurring','onetime','discount','adjustment')),
  period TEXT, cover_start TEXT, cover_end TEXT, days INTEGER, period_days INTEGER,
  amount_minor INTEGER NOT NULL, tax_minor INTEGER NOT NULL, tax_rate_bp INTEGER NOT NULL,
  formula TEXT, bill_id TEXT,
  settlement TEXT NOT NULL DEFAULT 'bill' CHECK (settlement IN ('bill','wallet','credit_note')),
  adjusts_charge_id TEXT, reason TEXT,
  created TEXT NOT NULL, sim_created TEXT NOT NULL
);
INSERT INTO charge_new SELECT id, account_id, product_id, offering_id, offering_name, pop_id, price_version, unit_price_minor, kind, period, cover_start, cover_end,
  days, period_days, amount_minor, tax_minor, tax_rate_bp, formula, bill_id, settlement, adjusts_charge_id, reason, created, sim_created FROM charge;
DROP TABLE charge;
ALTER TABLE charge_new RENAME TO charge;
CREATE UNIQUE INDEX charge_once ON charge(product_id, period, cover_start, pop_id) WHERE kind = 'recurring';
CREATE UNIQUE INDEX charge_discount_once ON charge(product_id, period, cover_start, pop_id) WHERE kind = 'discount';
CREATE UNIQUE INDEX charge_onetime_once ON charge(product_id, pop_id) WHERE kind = 'onetime';
CREATE INDEX charge_account ON charge(account_id, bill_id);
CREATE INDEX charge_product ON charge(product_id, period);

-- OSS commands: activation, explicit command/profile, channel (simulator | tech), retries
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
  channel TEXT NOT NULL DEFAULT 'simulator' CHECK (channel IN ('simulator','tech')),
  status TEXT NOT NULL CHECK (status IN ('sent','confirmed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt TEXT,
  oss_response TEXT,
  created TEXT NOT NULL, confirmed TEXT
);
INSERT INTO oss_event_new (id, account_id, action, command, profile, reason_code, reason, effective_at, bill_id, payment_id, wallet_op_id, products, channel, status, attempts, oss_response, created, confirmed)
  SELECT id, account_id, action, CASE action WHEN 'restrict' THEN 'commercial_block' ELSE 'commercial_unblock' END, NULL, reason_code, reason, effective_at, bill_id, payment_id, wallet_op_id, products,
         'simulator', status, CASE status WHEN 'sent' THEN 0 ELSE 1 END, oss_response, created, confirmed FROM oss_event;
DROP TABLE oss_event;
ALTER TABLE oss_event_new RENAME TO oss_event;
CREATE INDEX oss_account ON oss_event(account_id, created);
CREATE INDEX oss_pending ON oss_event(status, next_attempt);

-- payment reversal (bank cancels a payment): allocations are kept and marked, debt reopens
ALTER TABLE payment ADD COLUMN reversed_at TEXT;
ALTER TABLE payment ADD COLUMN reversal_reason TEXT;
ALTER TABLE allocation ADD COLUMN reversed_at TEXT;

-- bank statements and reconciliation
CREATE TABLE bank_statement (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, period_from TEXT, period_to TEXT,
  lines INTEGER NOT NULL, amount_minor INTEGER NOT NULL, created TEXT NOT NULL, created_by TEXT
);
CREATE TABLE bank_line (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  statement_id TEXT NOT NULL REFERENCES bank_statement(id),
  bank_ref TEXT NOT NULL, bank_date TEXT NOT NULL, account_id TEXT, payer TEXT,
  amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('matched','amount_mismatch','missing_in_billing','posted_now')),
  payment_id TEXT, note TEXT
);
CREATE INDEX bank_line_stmt ON bank_line(statement_id);

-- adjustments above the threshold wait for a supervisor
CREATE TABLE adjustment_request (
  id TEXT PRIMARY KEY, charge_id TEXT NOT NULL, account_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL, reason TEXT NOT NULL,
  requested_by TEXT NOT NULL, requested_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  decided_by TEXT, decided_at TEXT, decision_note TEXT, result_charge_id TEXT
);

-- closed billing periods: no new bills and no changes dated inside them
CREATE TABLE period_close (period TEXT PRIMARY KEY, closed_by TEXT NOT NULL, closed_at TEXT NOT NULL, note TEXT);

-- billing run progress (one transaction per account)
ALTER TABLE billing_run ADD COLUMN status TEXT NOT NULL DEFAULT 'done';
ALTER TABLE billing_run ADD COLUMN total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE billing_run ADD COLUMN processed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE billing_run ADD COLUMN finished TEXT;
ALTER TABLE billing_run ADD COLUMN actor TEXT;
