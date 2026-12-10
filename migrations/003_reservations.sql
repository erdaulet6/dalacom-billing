-- 003: TMF654 ReserveBalance — funds held on the prepaid balance. Available = balance − active reservations.
CREATE TABLE reservation (
  id TEXT PRIMARY KEY,                 -- RSV-000001
  account_id TEXT NOT NULL REFERENCES account(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL CHECK (status IN ('completed','failed','cancelled')),  -- completed = active hold
  reason TEXT,
  created TEXT NOT NULL, sim_created TEXT NOT NULL, released TEXT
);
CREATE INDEX reservation_account ON reservation(account_id, status);
