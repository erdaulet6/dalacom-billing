/**
 * Удаление выбранных демо-абонентов (решение PO 22.12.2026). Удаляются только перечисленные лицевые счета; все остальные остаются:
 *   npx tsx scripts/remove-accounts.ts LS-100001 LS-100002 …          — пробный прогон (откат)
 *   npx tsx scripts/remove-accounts.ts LS-100001 LS-100002 … --apply  — применить; копия базы создаётся рядом автоматически
 *   Plesk → Node.js → «Запустить скрипт»: remove-accounts LS-100001 LS-100002 …  (пробный), то же с apply в конце — применить
 * Запускать при остановленном биллинге. Очистка всех абонентов сразу — scripts/clean-demo.ts.
 * Со счётом уходит всё, что на него ссылается: клиент, персона, кабинет, подписки, заказы, наряды, счета, платежи, уведомления.
 * Каталог, акции, адреса, сотрудники, инсталляторы и настройки не меняются. Отмена, если запись относится и к остающемуся абоненту.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { DatabaseSync } from "node:sqlite";

// Plesk: «Node.js → Запустить скрипт» → `remove-accounts LS-… [apply]` (npm забирает себе флаги вида --apply, поэтому есть слово apply);
// путь к базе — как у работающего биллинга: переменная панели Plesk, иначе DB_FILE из deploy/plesk/crm.env (относительно папки приложения)
const plesk = join(process.cwd(), "deploy", "plesk", "crm.env");
if (!process.env.DB_FILE && existsSync(plesk)) { const v = parseEnv(readFileSync(plesk, "utf8")).DB_FILE; if (v) process.env.DB_FILE = v; }
const args = process.argv.slice(2), apply = args.includes("--apply") || args.includes("apply");
const targets = [...new Set(args.filter((a) => !a.startsWith("--") && a !== "apply"))];
const file = resolve(process.env.DB_FILE ?? join(process.cwd(), "data", "dalacom.db"));
const stop = (m: string): never => { console.error(m); process.exit(1); };
if (!targets.length) stop("Укажите лицевые счета, например: npx tsx scripts/remove-accounts.ts LS-100001 LS-100002");
if (!existsSync(file)) stop(`База ${file} не найдена`);

/** документы абонента; остальные ресурсы (каталог, адреса, сотрудники, роли) не удаляются никогда */
const DOCS = new Set(["TMF629/customer", "TMF666/billingAccount", "TMF637/product", "TMF622/productOrder", "TMF622/cancelProductOrder", "TMF646/appointment",
  "TMF646/searchTimeSlot", "TMF645/checkServiceQualification", "TMF673/geographicAddressValidation", "TMF651/agreement", "TMF654/accumulatedBalance",
  "TMF654/bucket", "TMF654/adjustBalance", "TMF654/topupBalance", "TMF654/reserveBalance", "TMF670/paymentMethod", "TMF676/payment", "TMF676/refund",
  "TMF678/appliedCustomerBillingRate", "TMF678/customerBill", "TMF681/communicationMessage", "TMF697/workOrder", "TMF621/troubleTicket", "TMF737/partyRevSharingReport"]);

const db = new DatabaseSync(file);
db.exec("PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON");
const all = (sql: string, ...p: any[]) => db.prepare(sql).all(...p) as any[];
const strings = (v: any, out = new Set<string>()): Set<string> => {
  if (typeof v === "string") out.add(v); else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
};

const accounts = all("SELECT id, customer_id FROM account");
const missing = targets.filter((t) => !accounts.some((a) => a.id === t));
if (missing.length) stop(`Нет таких лицевых счетов: ${missing.join(", ")}. Ничего не изменено.`);
const kept = accounts.filter((a) => !targets.includes(a.id));
const res = all("SELECT api || coll k, id, body FROM res").map((r) => ({ k: r.k as string, id: String(r.id), refs: strings(JSON.parse(r.body)) }));
const roleParties = new Set(res.filter((r) => r.k === "TMF669/partyRole").flatMap((r) => [...r.refs]));   // инсталляторы, сотрудники

// клиент уходит, только если у него не остаётся других счетов; персона — если она больше никому не нужна
const customers = all("SELECT id, party_id FROM customer");
const goneCustomers = customers.filter((c) => accounts.some((a) => a.customer_id === c.id && targets.includes(a.id)) && !kept.some((a) => a.customer_id === c.id));
const keptCustomers = customers.filter((c) => !goneCustomers.includes(c));
const parties = goneCustomers.map((c) => c.party_id as string).filter((p) => p !== "ORG-DALACOM" && !roleParties.has(p) && !keptCustomers.some((c) => c.party_id === p));
const identities = all("SELECT id, party_id FROM digital_identity").filter((i) => parties.includes(i.party_id)).map((i) => i.id as string);

const gone = new Set<string>([...targets, ...goneCustomers.map((c) => c.id), ...parties]);
const docs = new Map<string, { k: string; id: string; refs: Set<string> }>();
for (let grew = true; grew;) {
  grew = false;
  for (const r of res) {
    const key = `${r.k} ${r.id}`;
    if (!DOCS.has(r.k) || docs.has(key) || !(gone.has(r.id) || [...r.refs].some((x) => gone.has(x)))) continue;
    docs.set(key, r); gone.add(r.id); grew = true;
  }
}
const stay = new Set<string>([...kept.map((a) => a.id), ...keptCustomers.flatMap((c) => [c.id, c.party_id])]);
const shared = [...docs.values()].filter((d) => stay.has(d.id) || [...d.refs].some((x) => stay.has(x)));
if (shared.length) stop(`Записи относятся и к остающимся абонентам: ${shared.map((d) => `${d.k} ${d.id}`).join(", ")}. Ничего не изменено.`);

const list = (ids: Iterable<string>) => JSON.stringify([...ids]);
const IN = "IN (SELECT value FROM json_each(?))";
const columns = (t: string) => all(`SELECT name FROM pragma_table_info('${t}')`).map((c) => c.name as string);
const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => t.name as string);
const report: Record<string, number> = {};
const del = (t: string, where: string, ...p: any[]) => { const n = Number(db.prepare(`DELETE FROM ${t} WHERE ${where}`).run(...p).changes); if (n) report[t] = (report[t] ?? 0) + n; };

let backup = "";
if (apply) { backup = `${file}.before-remove-${new Date().toISOString().replace(/[:.]/g, "-")}`; db.prepare("VACUUM INTO ?").run(backup); }
db.exec("BEGIN IMMEDIATE");
try {
  db.exec("PRAGMA defer_foreign_keys = ON");
  // инвариант 6: финансовые записи не удаляются; штатный флаг очистки демо действует только внутри этой транзакции
  db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES('wiping', '1')").run();
  const T = list(targets);
  for (const t of ["charge", "payment", "wallet_op", "bill", "oss_event", "refund", "access_mode_change", "disconnect_request", "service_hold"]) for (const r of all(`SELECT id FROM ${t} WHERE account_id ${IN}`, T)) gone.add(String(r.id));
  const G = list(gone);
  del("allocation", `bill_id ${IN} OR source_id ${IN}`, G, G);
  del("payment_key", `payment_id ${IN}`, G);
  del("payment_duplicate", `original_payment ${IN}`, G);
  del("takeover", `old_account ${IN}`, T);
  for (const t of tables) if (t !== "account" && columns(t).includes("account_id")) del(t, `account_id ${IN}`, T);
  const I = list(identities);
  for (const t of ["app_session", "di_device", "di_credential", "di_history", "di_review"]) del(t, `identity_id ${IN}`, I);
  del("digital_identity", `id ${IN}`, I);
  del("event_log", `resource_id ${IN}`, G);
  for (const d of docs.values()) del("res", "api || coll = ? AND id = ?", d.k, d.id);
  for (const p of parties) del("res", "api = 'TMF632' AND id = ?", p);
  del("account", `id ${IN}`, T);
  del("customer", `id ${IN}`, list(goneCustomers.map((c) => c.id)));
  db.prepare("DELETE FROM settings WHERE key = 'wiping'").run();

  // проверка до фиксации: остающиеся счета на месте, ни один документ не ссылается на удалённое
  const left = all("SELECT id FROM account ORDER BY id").map((a) => a.id);
  if (left.length !== kept.length || kept.some((a) => !left.includes(a.id))) throw new Error("Остающиеся лицевые счета изменились");
  const broken = all("SELECT api || coll k, id, body FROM res").filter((r) => [...strings(JSON.parse(r.body))].some((x) => gone.has(x)));
  if (broken.length) throw new Error(`Остались ссылки на удалённое: ${broken.slice(0, 10).map((r) => `${r.k} ${r.id}`).join(", ")}`);
  db.exec(apply ? "COMMIT" : "ROLLBACK");
} catch (e: any) { db.exec("ROLLBACK"); stop(`Ничего не изменено: ${e.message}`); }
console.log(`${apply ? "ПРИМЕНЕНО" : "ПРОБНЫЙ ПРОГОН (ничего не изменено)"} · ${file}`);
if (backup) console.log(`копия базы: ${backup}`);
console.log(`удаляются счета: ${targets.join(", ")}\nостаются счета: ${kept.map((a) => a.id).join(", ") || "нет"}`);
console.log("записей:", JSON.stringify(report));
db.close();
