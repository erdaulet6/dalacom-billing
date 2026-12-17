-- Digital Identity (TMF720) личного кабинета абонента — решение руководства 13.12.2026:
-- «один подтверждённый номер — один личный кабинет — несколько лицевых счетов».
-- Модель Party (TMF632) → Customer (TMF629) → BillingAccount (TMF666) → Product (TMF637) не меняется:
-- цифровая идентичность ссылается на Party (relatedParty), лицевые счета остаются у Customer.
-- Ничего не удаляется: существующие Party, Customer, счета, договоры, платежи и подписки сохраняются.

-- учётная запись входа (TMF720 DigitalIdentity). Постоянный id не меняется при смене номера.
CREATE TABLE digital_identity (
  id            TEXT PRIMARY KEY,                       -- DI-000001
  party_id      TEXT,                                   -- TMF632 Individual/Organization (relatedParty); NULL — номер подтверждён, клиент ещё не зарегистрирован
  party_type    TEXT CHECK (party_type IN ('Individual','Organization')),
  login_phone   TEXT NOT NULL CHECK (login_phone GLOB '+77[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
  status        TEXT NOT NULL CHECK (status IN ('active','suspended','locked','released')),
  status_reason TEXT,
  created       TEXT NOT NULL,
  updated       TEXT NOT NULL,
  last_login    TEXT
);
-- номер входа уникален среди действующих кабинетов; освобождённый (released) номер можно выдать новому владельцу
CREATE UNIQUE INDEX di_login_phone_live ON digital_identity(login_phone) WHERE status <> 'released';
-- у одной Party — одна действующая учётная запись входа
CREATE UNIQUE INDEX di_party_live ON digital_identity(party_id) WHERE party_id IS NOT NULL AND status <> 'released';

-- способы аутентификации (TMF720 credential): SMS-код и ключи доступа Passkey/WebAuthn.
-- Для passkey хранится только открытый ключ; биометрия (Face ID, Touch ID) остаётся на устройстве и на сервер не передаётся.
CREATE TABLE di_credential (
  id            TEXT PRIMARY KEY,                       -- CRD-000001
  identity_id   TEXT NOT NULL REFERENCES digital_identity(id),
  type          TEXT NOT NULL CHECK (type IN ('sms_otp','passkey')),
  credential_id TEXT UNIQUE,                            -- WebAuthn credential id (base64url)
  public_key    TEXT,                                   -- SPKI DER, base64url
  algorithm     INTEGER,                                -- COSE: -7 ES256, -257 RS256
  sign_count    INTEGER NOT NULL DEFAULT 0,
  device_name   TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created       TEXT NOT NULL,
  last_used     TEXT
);
CREATE INDEX di_credential_identity ON di_credential(identity_id);

-- доверенные устройства: после второго фактора вход по SMS с этого устройства не требует повторной проверки
CREATE TABLE di_device (
  token_hash    TEXT PRIMARY KEY,                       -- sha256 токена устройства (сам токен не хранится)
  identity_id   TEXT NOT NULL REFERENCES digital_identity(id),
  name          TEXT,
  created       TEXT NOT NULL,
  last_used     TEXT,
  revoked       TEXT
);
CREATE INDEX di_device_identity ON di_device(identity_id);

-- история изменения контактных данных и состояния учётной записи
CREATE TABLE di_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id   TEXT NOT NULL,
  at            TEXT NOT NULL,
  action        TEXT NOT NULL,                          -- created / linked / phone_changed / status / passkey_added / passkey_revoked / sessions_ended / recovered / released
  old_value     TEXT,
  new_value     TEXT,
  actor         TEXT NOT NULL,
  reason        TEXT
);
CREATE INDEX di_history_identity ON di_history(identity_id, id);

-- ручная проверка: спорные совпадения, восстановление доступа, перевыпуск номера, смена номера без старой SIM
CREATE TABLE di_review (
  id            TEXT PRIMARY KEY,                       -- IDR-000001
  kind          TEXT NOT NULL CHECK (kind IN ('iin_mismatch','possible_duplicate','migration','recovery','recycled_number')),
  status        TEXT NOT NULL CHECK (status IN ('open','approved','rejected','cancelled')),
  identity_id   TEXT,
  phone         TEXT,
  party_ids     TEXT,                                   -- JSON: Party, которых касается проверка
  details       TEXT NOT NULL,                          -- JSON
  created       TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  decided       TEXT,
  decided_by    TEXT,
  decision_note TEXT,
  evidence      TEXT                                    -- чем подтверждена личность: office_id_document / egov (после интеграции)
);
CREATE INDEX di_review_open ON di_review(status, kind);

-- SMS-коды: только хеш кода, срок, однократность, попытки; переживают перезапуск сервера
CREATE TABLE otp_code (
  id            TEXT PRIMARY KEY,
  phone         TEXT NOT NULL,                          -- +7XXXXXXXXXX
  purpose       TEXT NOT NULL,                          -- login / phone_change_old / phone_change_new / recovery
  code_hash     TEXT NOT NULL,                          -- scrypt(code, salt)
  salt          TEXT NOT NULL,
  expires       TEXT NOT NULL,
  tries         INTEGER NOT NULL DEFAULT 0,
  verified      TEXT,
  used          TEXT,
  client        TEXT,                                   -- откуда запрос (IP) — для защиты от массовых запросов
  created       TEXT NOT NULL,
  context       TEXT                                    -- JSON: шаг второго фактора, смена номера
);
CREATE INDEX otp_phone_created ON otp_code(phone, created);
CREATE INDEX otp_client_created ON otp_code(client, created);

-- сеанс абонента привязан к постоянному id учётной записи (а не к номеру)
ALTER TABLE app_session ADD COLUMN identity_id TEXT;
CREATE INDEX app_session_identity ON app_session(identity_id);
-- для списка активных сеансов в кабинете: какое устройство и когда последний раз обращалось
ALTER TABLE app_session ADD COLUMN device TEXT;
ALTER TABLE app_session ADD COLUMN last_seen TEXT;
