/**
 * Очистка тестовых абонентов биллинга (решение 14.12.2026): `npx tsx scripts/clean-demo.ts` — пробный прогон (откат),
 * `... --apply` — применить. Перед применением — резервная копия базы (VACUUM INTO, см. отчёт).
 * Удаляются все тестовые лицевые счета и всё, что к ним относится: клиенты (TMF629), персоны абонентов (TMF632), подписки (TMF637),
 * заказы (TMF622), визиты (TMF646), наряды-зеркала (TMF697), договоры (TMF651), кошельки (TMF654), способы оплаты (TMF670),
 * платежи (TMF676), начисления (TMF678), уведомления (TMF681), обращения (TMF621), кабинеты (TMF720), события по ним.
 * Остаются: сотрудники и их права (TMF632/669/672), инсталляторы, каталог и цены (TMF620), акции (TMF671), адреса (TMF673),
 * модель вознаграждения (TMF736/738), счета выплат (TMF666 settlementAccount), настройки, учётные записи входа.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const apply = process.argv.includes("--apply");
const file = process.env.DB_FILE ?? join(process.cwd(), "data", "dalacom.db");
const db = new DatabaseSync(file);
db.exec("PRAGMA busy_timeout = 10000");
const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>).map((t) => t.name);
const count = () => Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT count(*) n FROM "${t}"`).get() as { n: number }).n]));
const resCount = () => Object.fromEntries((db.prepare(`SELECT api || coll k, count(*) n FROM res GROUP BY api, coll`).all() as Array<{ k: string; n: number }>).map((r) => [r.k, r.n]));
const before = count(), resBefore = resCount();

const accounts = (db.prepare("SELECT id FROM account ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
const customers = (db.prepare("SELECT id, party_id FROM customer").all() as Array<{ id: string; party_id: string }>);
// персоны абонентов: клиенты и регистрации в приложении без подключения; у сотрудников и инсталляторов есть роль TMF669 — их не трогаем
const staffParties = new Set((db.prepare(`SELECT json_extract(body, '$.engagedParty.id') p FROM res WHERE api = 'TMF669' AND coll = '/partyRole'`).all() as Array<{ p: string }>).map((r) => r.p));
const identityParties = (db.prepare("SELECT party_id FROM digital_identity").all() as Array<{ party_id: string }>).map((r) => r.party_id);
const parties = [...new Set([...customers.map((c) => c.party_id), ...identityParties])].filter((p) => p && !staffParties.has(p) && !p.startsWith("ORG-"));
const CUSTOMER_DOCS = ["TMF629/customer", "TMF666/billingAccount", "TMF637/product", "TMF622/productOrder", "TMF622/cancelProductOrder", "TMF646/appointment", "TMF646/searchTimeSlot",
  "TMF645/checkServiceQualification", "TMF673/geographicAddressValidation", "TMF651/agreement", "TMF654/accumulatedBalance", "TMF654/bucket", "TMF654/adjustBalance", "TMF654/topupBalance",
  "TMF670/paymentMethod", "TMF676/payment", "TMF676/refund", "TMF678/appliedCustomerBillingRate", "TMF678/customerBill", "TMF681/communicationMessage", "TMF697/workOrder", "TMF621/troubleTicket"];

const report: Record<string, number> = {};
const run = (k: string, sql: string, ...a: any[]) => { report[k] = (report[k] ?? 0) + Number(db.prepare(sql).run(...a).changes); };
db.exec("PRAGMA foreign_keys = ON");
db.exec("BEGIN IMMEDIATE");
try {
  db.exec("PRAGMA defer_foreign_keys = ON");   // связанные записи удаляются в одной транзакции — ключи проверяются при фиксации
  // финансовые записи защищены триггерами «никогда не удаляются» (инвариант 6); штатный флаг очистки демо — только на время этой транзакции
  db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES('wiping', '1')").run();
  db.exec("CREATE TEMP TABLE del_ids(id TEXT PRIMARY KEY)");
  const ins = db.prepare("INSERT OR IGNORE INTO del_ids(id) VALUES(?)");
  for (const id of [...accounts, ...customers.map((c) => c.id), ...parties]) ins.run(id);
  for (const k of CUSTOMER_DOCS) for (const r of db.prepare("SELECT id FROM res WHERE api || coll = ?").all(k) as Array<{ id: string }>) ins.run(r.id);
  for (const t of ["charge", "payment", "wallet_op", "oss_event", "access_mode_change", "refund", "disconnect_request"]) for (const r of db.prepare(`SELECT id FROM ${t}`).all() as Array<{ id: string }>) ins.run(String(r.id));
  run("event_log", "DELETE FROM event_log WHERE resource_id IN (SELECT id FROM del_ids)");
  for (const k of CUSTOMER_DOCS) run(`res ${k}`, "DELETE FROM res WHERE api || coll = ?", k);
  for (const p of parties) run("res TMF632/individual (абоненты)", "DELETE FROM res WHERE api = 'TMF632' AND coll = '/individual' AND id = ?", p);
  for (const t of ["charge", "payment_key", "payment", "wallet_op", "prepaid_cycle", "notification", "oss_event", "access_mode_change", "balance_refund", "refund", "disconnect_request", "otp_code"]) run(t, `DELETE FROM ${t}`);
  const ids = (db.prepare(`SELECT id FROM digital_identity WHERE party_id IN (${parties.map(() => "?").join(",") || "''"})`).all(...parties) as Array<{ id: string }>).map((r) => r.id);
  for (const i of ids) { run("di_credential", "DELETE FROM di_credential WHERE identity_id = ?", i); run("di_history", "DELETE FROM di_history WHERE identity_id = ?", i); }
  run("app_session", `DELETE FROM app_session WHERE kind = 'phone' OR identity_id IN (${ids.map(() => "?").join(",") || "''"})`, ...ids);
  run("digital_identity", `DELETE FROM digital_identity WHERE id IN (${ids.map(() => "?").join(",") || "''"})`, ...ids);
  run("journal", "DELETE FROM journal WHERE account_id IS NOT NULL OR entry = 'NOTIFICATION'");
  run("settings", "DELETE FROM settings WHERE key LIKE 'tech.installer.ORD-SO-%'");
  run("account", "DELETE FROM account");
  run("customer", "DELETE FROM customer");
  db.prepare("DELETE FROM settings WHERE key = 'wiping'").run();
  if (apply) db.exec("COMMIT"); else db.exec("ROLLBACK");
} catch (e) { db.exec("ROLLBACK"); throw e; }
const after = apply ? count() : null, resAfter = apply ? resCount() : null;
console.log(`${apply ? "ПРИМЕНЕНО" : "ПРОБНЫЙ ПРОГОН (ничего не изменено)"} · ${file}`);
console.log(`лицевых счетов: ${accounts.length} (${accounts.join(", ")}); клиентов: ${customers.length}; персон абонентов: ${parties.length}`);
console.log("удалено:", JSON.stringify(report));
if (after && resAfter) {
  console.log("таблица|до|после\n" + tables.filter((t) => before[t] !== after[t]).map((t) => `${t}|${before[t]}|${after[t]}`).join("\n"));
  console.log("TMF-ресурс|до|после\n" + Object.keys(resBefore).filter((k) => resBefore[k] !== (resAfter[k] ?? 0)).map((k) => `${k}|${resBefore[k]}|${resAfter[k] ?? 0}`).join("\n"));
}
db.close();
