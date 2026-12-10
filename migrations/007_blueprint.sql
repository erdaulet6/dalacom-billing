-- 007: billing blueprint v2 (pilot rules)
--   prepaid: billing day = activation day (anchor), full month without proration; a new anchor when full access returns
--   unpaid: minimal access (1 Mbit/s + whitelist) for BOTH models through a TMF622 modify order; no charges for those days
--   no manual corrections; unidentified payments wait in a queue

-- prepaid billing cycle of a subscription: anchor day of month (as originally set: 31 stays 31) and the next debit date
CREATE TABLE prepaid_cycle (
  product_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  anchor_day INTEGER NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
  next_date TEXT NOT NULL,
  updated TEXT NOT NULL
);
CREATE INDEX prepaid_cycle_account ON prepaid_cycle(account_id);

-- the access-mode change is a TMF622 product order (modify); OSS executes it
ALTER TABLE oss_event ADD COLUMN product_order_id TEXT;

-- a payment from a channel that does not match any billing account (TMF676 Payment status "unidentified")
CREATE TABLE unidentified_payment (
  id TEXT PRIMARY KEY,                -- TMF676 Payment.id
  amount_minor INTEGER NOT NULL,
  account_ref TEXT,                   -- the account number given by the payer
  correlator_id TEXT,
  channel TEXT,
  received TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','assigned')),
  assigned_account TEXT,
  assigned_payment TEXT,
  assigned_by TEXT,
  assigned_at TEXT
);
