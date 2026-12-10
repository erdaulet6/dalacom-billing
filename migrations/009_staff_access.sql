-- 009: billing staff and system users (TM Forum: TMF632 Individual + TMF669 PartyRole + TMF672 PermissionSet).
-- Who may do what lives in the TMF672 documents; these tables hold only what TM Forum leaves to the implementation:
-- how a principal proves who it is (password or token, stored as a salted hash) and the open console sessions.
CREATE TABLE credential (
  login TEXT PRIMARY KEY,                -- staff login (kassir) or the system id (SYS-oss)
  principal_id TEXT NOT NULL,            -- TMF669 PartyRole.id for staff, the ResourceRef id for a system
  kind TEXT NOT NULL CHECK (kind IN ('staff','system')),
  secret_hash TEXT NOT NULL,             -- scrypt(password or token, salt), hex
  salt TEXT NOT NULL,
  token_lookup TEXT UNIQUE               -- sha256(token) for systems: finds the credential of a bearer token
);
CREATE TABLE session (
  token_hash TEXT PRIMARY KEY,           -- sha256 of the session token (the token itself is never stored)
  login TEXT NOT NULL REFERENCES credential(login),
  created TEXT NOT NULL,
  expires TEXT NOT NULL
);
