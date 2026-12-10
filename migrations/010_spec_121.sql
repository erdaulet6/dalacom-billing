-- 010: billing specification v1.2.1 (Dalacom_billing_package_v1.2.1, 07.12.2026)
--   D-03  prepaid: 00:00 debit attempt, recheck at 23:59; a payment during the day debits at once (anchor unchanged)
--   D-01  access mode changes only on confirmation (TMF637 ProductAttributeValueChangeEvent); one order per account at a time;
--         up to MODE_ORDER_MAX_RETRIES attempts per series, then alert + "Требует внимания"; a new series every night at 00:00
--   D-07  payment idempotency: channel + correlatorId (TMF676); a duplicate goes to reconciliation
--   D-10  unidentified payment: accounting date = date in the channel; access mode and billing day — from linked_at
--   D-06  payment-model change; D-04 tariff change; D-11 no zero invoice

-- prepaid billing-day state (spec §6.2)
ALTER TABLE prepaid_cycle ADD COLUMN pending_2359 INTEGER NOT NULL DEFAULT 0;   -- 00:00 debit failed, wait until 23:59
ALTER TABLE prepaid_cycle ADD COLUMN unpaid_period INTEGER NOT NULL DEFAULT 0;  -- billing day passed without a paid period
ALTER TABLE prepaid_cycle ADD COLUMN min_planned TEXT;                          -- minimal access starts the day after the billing day
ALTER TABLE prepaid_cycle ADD COLUMN pending_offering TEXT;                     -- D-04: the new tariff from the next billing day

-- BillingAccount (TMF666) fields of the spec §3
ALTER TABLE account ADD COLUMN status TEXT NOT NULL DEFAULT 'OPEN';            -- OPEN | CLOSED
ALTER TABLE account ADD COLUMN closed_at TEXT;
ALTER TABLE account ADD COLUMN min_start TEXT;                                 -- first day of the current minimal access
ALTER TABLE account ADD COLUMN retry_target TEXT;                              -- FULL | MIN: last series failed, recheck at 00:00
ALTER TABLE account ADD COLUMN mode_series INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account ADD COLUMN post_start TEXT;                                -- postpaid charges start (activation or after a model change)
ALTER TABLE account ADD COLUMN switch_request TEXT;                            -- D-06: postpaid → prepaid requested at (waits for the payment)

-- AccessModeChange (spec §3): history of access-mode orders (TMF622 modify accessMode)
CREATE TABLE access_mode_change (
  id TEXT PRIMARY KEY,                -- AMC-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  from_mode TEXT NOT NULL CHECK (from_mode IN ('FULL','MIN')),
  to_mode TEXT NOT NULL CHECK (to_mode IN ('FULL','MIN')),
  reason TEXT NOT NULL CHECK (reason IN ('INSUFFICIENT_FUNDS','OVERDUE','PAID','RETRY','SYNC')),
  note TEXT,
  product_order_id TEXT,              -- TMF622 ProductOrder.id
  oss_event_id TEXT,                  -- the service command that realises it
  series INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('QUEUED','REQUESTED','CONFIRMED','FAILED')),
  requested_at TEXT NOT NULL,
  confirmed_at TEXT,
  min_days INTEGER                    -- on a confirmed FULL after MIN: days on minimal access
);
CREATE INDEX amc_account ON access_mode_change(account_id, requested_at);

-- AttentionItem (spec §3): the operator's "Требует внимания" queue
CREATE TABLE attention_item (
  id TEXT PRIMARY KEY,                -- ATT-000001
  account_id TEXT,                    -- null for an unidentified payment (the number given by the payer is in ref)
  type TEXT NOT NULL CHECK (type IN ('MODE_ORDER_FAILED','UNIDENTIFIED_PAYMENT','DUPLICATE_PAYMENT')),
  ref TEXT,                           -- payment / order / correlatorId
  note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX attention_open ON attention_item(type, resolved_at);

-- Payment (TMF676): channel + correlatorId unique; paid_at from the channel; linked_at for a payment matched later
ALTER TABLE payment ADD COLUMN channel TEXT;
ALTER TABLE payment ADD COLUMN paid_at TEXT;
ALTER TABLE payment ADD COLUMN linked_at TEXT;
ALTER TABLE wallet_op ADD COLUMN channel TEXT;
ALTER TABLE wallet_op ADD COLUMN correlator_id TEXT;
ALTER TABLE wallet_op ADD COLUMN paid_at TEXT;
ALTER TABLE unidentified_payment ADD COLUMN paid_at TEXT;

-- every accepted channel payment (postpaid payment or prepaid top-up) registers its key once (invariant 8)
CREATE TABLE payment_key (
  channel TEXT NOT NULL,
  correlator_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  created TEXT NOT NULL,
  PRIMARY KEY (channel, correlator_id)
);

-- daily reconciliation: duplicates sent by a channel (D-07)
CREATE TABLE payment_duplicate (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  correlator_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  account_ref TEXT,
  original_payment TEXT,
  received TEXT NOT NULL
);

-- TMF656 ServiceProblem received from OSS: logged only (outage compensation threshold N is OPEN, question №19)
CREATE TABLE service_problem_log (
  id TEXT PRIMARY KEY,
  received TEXT NOT NULL,
  body TEXT NOT NULL,
  affected TEXT
);

-- refunds of the prepaid balance on termination (TMF676 Refund without a payment)
CREATE TABLE balance_refund (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL,
  created TEXT NOT NULL
);

-- invariant 6: charges, invoices and payments are never changed or deleted — only new records (reset of the demo excepted)
CREATE TRIGGER charge_immutable BEFORE UPDATE OF account_id, amount_minor, tax_minor, cover_start, cover_end, days, period_days ON charge
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: a charge is never changed'); END;
CREATE TRIGGER charge_no_delete BEFORE DELETE ON charge
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: a charge is never deleted'); END;
CREATE TRIGGER bill_immutable BEFORE UPDATE OF account_id, amount_minor, tax_minor, period_start, period_end ON bill
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: an invoice is never changed'); END;
CREATE TRIGGER bill_no_delete BEFORE DELETE ON bill
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: an invoice is never deleted'); END;
CREATE TRIGGER payment_immutable BEFORE UPDATE OF account_id, amount_minor, correlator_id, channel ON payment
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: a payment is never changed'); END;
CREATE TRIGGER payment_no_delete BEFORE DELETE ON payment
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: a payment is never deleted'); END;
CREATE TRIGGER wallet_op_no_delete BEFORE DELETE ON wallet_op
  WHEN NOT EXISTS (SELECT 1 FROM settings WHERE key='wiping') BEGIN SELECT RAISE(ABORT, 'invariant 6: a balance operation is never deleted'); END;
