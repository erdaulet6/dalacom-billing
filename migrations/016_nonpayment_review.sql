-- «Требует внимания»: долг не оплачен после 45 дней ограниченного доступа, автоматическое расторжение выключено
-- (решение руководства 13.12.2026). Ответственный сотрудник подтверждает отключение или оставляет договор.
-- Пересборка таблицы (SQLite не меняет CHECK): все строки переносятся без изменений.
CREATE TABLE attention_item_new (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('MODE_ORDER_FAILED','UNIDENTIFIED_PAYMENT','DUPLICATE_PAYMENT','TENANT_DISPUTE','RELOCATION','INSTALL_CANNOT_FIX','NONPAYMENT_REVIEW')),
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
