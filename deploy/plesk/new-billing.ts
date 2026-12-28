/**
 * Новая база биллинга на настоящей дате без абонентов (запускает new-base.mjs): DB_FILE — новый файл, аргумент — прежняя база.
 * Из прежней базы (она только читается) переносятся сотрудники с должностями, правами и паролями, каталог тарифов и акций, настройки.
 */
import { DatabaseSync } from "node:sqlite";
import { all, db, run, tx } from "../../src/db.ts";
import { seedStaff } from "../../src/domain/staff.ts";
import { seedStand } from "../../src/domain/seed.ts";

const old = new DatabaseSync(process.argv[2], { readOnly: true, timeout: 10_000 });
const cols = (t: string) => { const was = new Set((old.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name)); return all<any>(`PRAGMA table_info(${t})`).map((c) => c.name as string).filter((c) => was.has(c)); };
/** rows of a table as they were */
const copy = (t: string, where = "1=1", change: (row: any) => any = (r) => r) => {
  const c = cols(t), rows = old.prepare(`SELECT ${c.join(",")} FROM ${t} WHERE ${where} ORDER BY rowid`).all() as any[];
  for (const r of rows) { const x = change(r); run(`INSERT OR REPLACE INTO ${t} (${c.join(",")}) VALUES (${c.map(() => "?").join(",")})`, ...c.map((k) => x[k])); }
  return rows.length;
};

// employees first: seedStand builds their TMF632/669/672 documents from these rows and keeps the passwords
const staff = await tx(() => { copy("credential", "kind='staff'"); return copy("staff_member"); });
await seedStand();

// the old billing lived on a date moved forward: what «happened» there after today happened by now
const now = Date.now(), nowIso = new Date(now).toISOString();
const oldNow = now + Number((old.prepare("SELECT value FROM settings WHERE key='clock_offset_ms'").get() as any)?.value ?? 0);
const settle = (v: any, key = ""): any => {
  if (Array.isArray(v)) return v.map((x) => settle(x, key));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, settle(x, k)]));
  if (typeof v === "string" && key !== "endDateTime" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) { const t = Date.parse(v); if (t > now && t <= oldNow) return nowIso; }
  return v;
};
const CATALOG = "(api='TMF620' OR api='TMF671' OR (api='TMF651' AND coll='/agreementSpecification'))";
const out = await tx(() => {
  run(`DELETE FROM res WHERE ${CATALOG}`);
  const catalog = copy("res", CATALOG, (r) => ({ ...r, body: JSON.stringify(settle(JSON.parse(r.body))), created: settle(r.created), updated: settle(r.updated) }));
  const settings = copy("settings", "key IN ('activation-profiles','postpaid_auto_close','price_notice_days','demo_test_fails') OR key LIKE 'promo-edited:%' OR key LIKE 'option-tariffs:%'");
  // numbers go on from the old ones: an account or an order of the copy is never mixed up with a new one
  copy("counters");
  seedStaff();
  return { catalog, settings };
});
const n = (sql: string) => Number(all<any>(sql)[0].n);
if (!out.catalog || n("SELECT count(*) n FROM account") || n("SELECT count(*) n FROM credential WHERE kind='staff'") < 1) throw new Error("новая база собрана не полностью");
console.log(`[база] биллинг: сотрудников ${staff}, документов каталога ${out.catalog}, настроек ${out.settings}, абонентов 0`);
await new Promise((r) => setTimeout(r, 300));       // the side effects after the commits
old.close();
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
process.exit(0);
