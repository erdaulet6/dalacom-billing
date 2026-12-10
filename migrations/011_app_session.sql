-- 011: sessions of the DALACOM app (subscribers and installers).
-- A person proves the phone by an SMS code (TMF681 message, src/domain/otp.ts); the app then gets its own bearer token,
-- instead of one shared app token in the public bundle. The token is never stored, only its sha256.
--   kind 'phone'     — the subscriber who confirmed this phone: may act only on the billing accounts of customers with this phone
--   kind 'installer' — an installer (TMF669 PartyRole Installer) who confirmed his work phone: only his own TMF697 work orders
CREATE TABLE app_session (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('phone','installer')),
  subject TEXT NOT NULL,                 -- 10 phone digits, or the PartyRole id (INST-01)
  created TEXT NOT NULL,
  expires TEXT NOT NULL
);
CREATE INDEX app_session_expires ON app_session(expires);
