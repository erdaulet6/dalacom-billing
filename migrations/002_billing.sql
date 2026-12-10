-- 002: billing ledger. All money is INTEGER in minor units (tiyn, 1 KZT = 100 tiyn). No REAL columns for money.

CREATE TABLE customer (
  id TEXT PRIMARY KEY,                 -- CUST-0001
  kind TEXT NOT NULL CHECK (kind IN ('individual','organization')),
  name TEXT NOT NULL,
  iin TEXT,                            -- ИИН / БИН (fictional in demo data)
  phone TEXT, email TEXT,
  created TEXT NOT NULL
);

CREATE TABLE account (
  id TEXT PRIMARY KEY,                 -- LS-100001 (= TMF666 BillingAccount.id)
  customer_id TEXT NOT NULL REFERENCES customer(id),
  payment_type TEXT NOT NULL CHECK (payment_type IN ('postpaid','prepaid')),
  state TEXT NOT NULL DEFAULT 'active',
  access_state TEXT NOT NULL DEFAULT 'active' CHECK (access_state IN ('active','restricted')),
  access_reason TEXT,                  -- overdue | insufficient_funds
  access_since TEXT,
  created TEXT NOT NULL
);
CREATE INDEX account_customer ON account(customer_id);

-- Charge lines (= TMF678 AppliedCustomerBillingRate). The price version is frozen in the line.
CREATE TABLE charge (
  id TEXT PRIMARY KEY,                 -- CHG-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  product_id TEXT,                     -- TMF637 Product
  offering_id TEXT, offering_name TEXT,
  pop_id TEXT, price_version TEXT,     -- TMF620 ProductOfferingPrice id + version used
  unit_price_minor INTEGER,            -- monthly price of that version (VAT incl.)
  kind TEXT NOT NULL CHECK (kind IN ('recurring','adjustment')),
  period TEXT,                         -- YYYY-MM billing period
  cover_start TEXT, cover_end TEXT,    -- YYYY-MM-DD inclusive (local billing time zone)
  days INTEGER, period_days INTEGER,
  amount_minor INTEGER NOT NULL,       -- VAT incl.; negative for credits
  tax_minor INTEGER NOT NULL,
  tax_rate_bp INTEGER NOT NULL,        -- basis points, 1600 = 16 %
  formula TEXT,
  bill_id TEXT,                        -- set when billed (postpaid)
  settlement TEXT NOT NULL DEFAULT 'bill' CHECK (settlement IN ('bill','wallet','credit_note')),
  adjusts_charge_id TEXT REFERENCES charge(id),
  reason TEXT,
  created TEXT NOT NULL, sim_created TEXT NOT NULL
);
-- one recurring line per product, period and price segment: a repeated run cannot charge twice
CREATE UNIQUE INDEX charge_once ON charge(product_id, period, cover_start, pop_id) WHERE kind = 'recurring';
CREATE INDEX charge_account ON charge(account_id, bill_id);

-- Bills (= TMF678 CustomerBill). Amounts are frozen at issue; payments are recorded as allocations.
CREATE TABLE bill (
  id TEXT PRIMARY KEY,                 -- INV-202611-000001 (= billNo)
  account_id TEXT NOT NULL REFERENCES account(id),
  period TEXT NOT NULL,                -- YYYY-MM, or OD-... for on-demand bills of adjustments
  period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  bill_date TEXT NOT NULL,             -- YYYY-MM-DD local
  due_date TEXT NOT NULL,              -- YYYY-MM-DD local, payable until 23:59:59
  amount_minor INTEGER NOT NULL, tax_minor INTEGER NOT NULL,
  run_type TEXT NOT NULL DEFAULT 'onCycle',
  state TEXT NOT NULL,                 -- new | onHold | validated | sent | partiallyPaid | settled
  created TEXT NOT NULL
);
CREATE UNIQUE INDEX bill_once ON bill(account_id, period);

CREATE TABLE payment (
  id TEXT PRIMARY KEY,                 -- PAY-000001 (= TMF676 Payment.id)
  account_id TEXT NOT NULL REFERENCES account(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  method TEXT NOT NULL,
  correlator_id TEXT,
  description TEXT,
  status TEXT NOT NULL,
  payment_date TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE UNIQUE INDEX payment_correlator ON payment(account_id, correlator_id) WHERE correlator_id IS NOT NULL;

CREATE TABLE refund (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES account(id), payment_id TEXT REFERENCES payment(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0), status TEXT NOT NULL, created TEXT NOT NULL
);

-- Money applied to bills: from a payment or from a credit note (negative adjustment of an already billed line)
CREATE TABLE allocation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL CHECK (source_type IN ('payment','credit_note')),
  source_id TEXT NOT NULL,
  bill_id TEXT NOT NULL REFERENCES bill(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  created TEXT NOT NULL, sim_created TEXT NOT NULL
);
CREATE INDEX allocation_bill ON allocation(bill_id);
CREATE INDEX allocation_source ON allocation(source_type, source_id);

-- Prepaid wallet operations (= TMF654 TopupBalance / AdjustBalance)
CREATE TABLE wallet_op (
  id TEXT PRIMARY KEY,                 -- TOP-000001 / ADJ-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  kind TEXT NOT NULL CHECK (kind IN ('topup','period_debit','adjust_credit','adjust_debit')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),  -- always positive; kind gives the direction
  status TEXT NOT NULL CHECK (status IN ('completed','failed','cancelled')),
  period TEXT, product_id TEXT, charge_id TEXT,
  reason TEXT,
  balance_after_minor INTEGER,
  created TEXT NOT NULL, sim_created TEXT NOT NULL
);
-- only one successful debit per product and period: a repeated cycle run cannot debit twice
CREATE UNIQUE INDEX wallet_debit_once ON wallet_op(account_id, product_id, period) WHERE kind = 'period_debit' AND status = 'completed';
CREATE INDEX wallet_account ON wallet_op(account_id);

-- Financial journal (append-only audit of every money movement and decision)
CREATE TABLE journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL, sim_time TEXT NOT NULL,
  account_id TEXT,
  entry TEXT NOT NULL,                 -- BILL_ISSUED, PAYMENT, ALLOCATION, CREDIT_NOTE, ADJUSTMENT, TOPUP, PERIOD_DEBIT, DEBIT_REJECTED, REFUND, ACCESS_RESTRICT, ACCESS_RESTORE, TARIFF_CHANGE, PRICE_VERSION
  book TEXT,                           -- AR (receivables) | WALLET (prepaid) | NONE
  amount_minor INTEGER NOT NULL DEFAULT 0,
  ref_type TEXT, ref_id TEXT,
  text TEXT NOT NULL
);
CREATE INDEX journal_account ON journal(account_id, id);

-- OSS access commands sent to the (simulated) OSS
CREATE TABLE oss_event (
  id TEXT PRIMARY KEY,                 -- OSS-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  action TEXT NOT NULL CHECK (action IN ('restrict','restore')),
  reason_code TEXT NOT NULL,
  reason TEXT NOT NULL,
  effective_at TEXT NOT NULL,          -- simulated business time
  bill_id TEXT, payment_id TEXT, wallet_op_id TEXT,
  products TEXT NOT NULL,              -- JSON array of product ids
  status TEXT NOT NULL CHECK (status IN ('sent','confirmed','failed')),
  oss_response TEXT,
  created TEXT NOT NULL, confirmed TEXT
);
CREATE INDEX oss_account ON oss_event(account_id, created);

CREATE TABLE billing_run (
  id TEXT PRIMARY KEY, started TEXT NOT NULL, sim_date TEXT NOT NULL,
  postpaid_period TEXT, prepaid_period TEXT, account_id TEXT,
  result TEXT NOT NULL
);
