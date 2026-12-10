-- 001: TMF resource store, event log, settings, counters, idempotency
-- TMF resources (TMF666/678/676/654/620/637) are stored as JSON documents exactly as the API returns them.
-- For financial resources these documents are projections of the ledger tables (002), written in the same transaction.
CREATE TABLE res (
  api TEXT NOT NULL, coll TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', id TEXT NOT NULL,
  body TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, seq INTEGER NOT NULL,
  PRIMARY KEY (api, coll, scope, id)
);
CREATE INDEX res_coll ON res(api, coll, scope, seq);

-- TMF630 event notifications (persisted: survive restart)
CREATE TABLE event_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  api TEXT NOT NULL, event_type TEXT NOT NULL, resource_id TEXT, time TEXT NOT NULL, sim_time TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE delivery_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, sub_id TEXT, url TEXT, event_id TEXT, status INTEGER, time TEXT, error TEXT
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

-- Idempotency: the same key + same request returns the stored result; the same key + other data is a 409 conflict.
CREATE TABLE idempotency (
  scope TEXT NOT NULL,            -- e.g. TMF676:/payment, dalacom:adjustment
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,     -- sha256 of the canonical request body
  resource_id TEXT,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);
