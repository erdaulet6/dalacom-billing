-- «Требует внимания»: инсталлятор нажал «Не могу исправить» после 3 неудачных проверок услуги (причина на стороне сети).
-- Пакет OSS/WFM handoff2: бриф WFM §1 п.5 — работа held «ждёт сети», разбирает оператор центра управления; бриф OSS §10.
CREATE TABLE attention_item_new (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('MODE_ORDER_FAILED','UNIDENTIFIED_PAYMENT','DUPLICATE_PAYMENT','TENANT_DISPUTE','RELOCATION','INSTALL_CANNOT_FIX')),
  ref TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
INSERT INTO attention_item_new SELECT id, account_id, type, ref, note, created_at, resolved_at, resolved_by FROM attention_item;
DROP TABLE attention_item;
ALTER TABLE attention_item_new RENAME TO attention_item;
CREATE INDEX attention_open ON attention_item(type, resolved_at);
