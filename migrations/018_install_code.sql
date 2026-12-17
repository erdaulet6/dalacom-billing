-- 14.12: подтверждение монтажа абонентом одноразовым SMS-кодом (вместо рукописной подписи). В базе только хеш кода;
-- код привязан к наряду, заказу, лицевому счёту и телефону абонента; используется один раз.
CREATE TABLE IF NOT EXISTS install_code (
  id TEXT PRIMARY KEY,
  work_order TEXT NOT NULL,
  order_id TEXT,
  account_id TEXT,
  installer_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created TEXT NOT NULL,
  expires TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  used TEXT,
  confirmed_by TEXT
);
CREATE INDEX IF NOT EXISTS install_code_wo ON install_code(work_order, created);
