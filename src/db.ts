/**
 * SQLite (node:sqlite) with:
 *  - versioned SQL migrations from /migrations (table schema_migrations)
 *  - WAL + synchronous=FULL: a committed operation survives a crash or restart
 *  - tx(): serialized write transactions (BEGIN IMMEDIATE) — concurrent HTTP requests are applied one after another,
 *    so balances and debts stay consistent; other processes wait on the SQLite write lock (busy_timeout).
 *  - afterCommit(): side effects (event delivery, SSE, OSS simulator) run only after a successful COMMIT.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { DB_FILE, ROOT } from "./config.ts";

mkdirSync(dirname(DB_FILE), { recursive: true });
/** db.prepare parses the SQL text every time, and one screen is thousands of the same queries: a parsed statement is kept and used again;
 *  a change of the schema (exec) drops what is kept. */
export function cacheStatements<T extends DatabaseSync>(db: T, max = 2000): T {
  const kept = new Map<string, StatementSync>(), prepare = db.prepare.bind(db), exec = db.exec.bind(db);
  db.prepare = ((sql: string) => {
    let s = kept.get(sql);
    if (!s) { s = prepare(sql); if (kept.size >= max) kept.clear(); kept.set(sql, s); }
    return s;
  }) as typeof db.prepare;
  db.exec = ((sql: string) => { if (/\b(CREATE|DROP|ALTER|ATTACH|DETACH)\b/i.test(sql)) kept.clear(); return exec(sql); }) as typeof db.exec;
  return db;
}
export const db = cacheStatements(new DatabaseSync(DB_FILE));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000;");

export function migrate(): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied TEXT NOT NULL)");
  const done = new Set((db.prepare("SELECT version FROM schema_migrations").all() as any[]).map((r) => r.version));
  const dir = join(ROOT, "migrations");
  const applied: string[] = [];
  // table rebuilds (SQLite cannot ALTER a CHECK) need foreign keys off; checked again after each migration
  db.exec("PRAGMA foreign_keys = OFF");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(readFileSync(join(dir, f), "utf8"));
      db.prepare("INSERT INTO schema_migrations(version, applied) VALUES (?, ?)").run(f, new Date().toISOString());
      const bad = db.prepare("PRAGMA foreign_key_check").all();
      if (bad.length) throw new Error(`foreign key check failed: ${JSON.stringify(bad.slice(0, 3))}`);
      db.exec("COMMIT");
      applied.push(f);
    } catch (e) {
      db.exec("ROLLBACK");
      db.exec("PRAGMA foreign_keys = ON");
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
    }
  }
  db.exec("PRAGMA foreign_keys = ON");
  return applied;
}
migrate();

const als = new AsyncLocalStorage<{ after: (() => void)[]; undo: (() => void)[] }>();
let queue: Promise<unknown> = Promise.resolve();

/** Run fn inside one serialized write transaction. Nested calls join the outer transaction. */
export function tx<T>(fn: () => T | Promise<T>): Promise<T> {
  if (als.getStore()) return Promise.resolve().then(fn);
  const run = async () => {
    const ctx = { after: [] as (() => void)[], undo: [] as (() => void)[] };
    return als.run(ctx, async () => {
      db.exec("BEGIN IMMEDIATE");
      let result: T;
      try {
        result = await fn();
        db.exec("COMMIT");
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        // records that must survive the refusal (e.g. a duplicate payment goes to reconciliation): own transaction
        for (const cb of ctx.undo) {
          try { db.exec("BEGIN IMMEDIATE"); cb(); db.exec("COMMIT"); } catch (e2) { try { db.exec("ROLLBACK"); } catch { /* none */ } console.error("afterRollback:", e2); }
        }
        throw e;
      }
      for (const cb of ctx.after) setImmediate(() => { try { cb(); } catch (e) { console.error("afterCommit:", e); } });
      return result;
    });
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

export function inTx(): boolean { return !!als.getStore(); }

/** Record something even though the current transaction is refused and rolled back (runs in its own transaction). */
export function afterRollback(cb: () => void) {
  const s = als.getStore();
  if (s) s.undo.push(cb);
}

/** Schedule a side effect after the current transaction commits (immediately when not in a transaction). */
export function afterCommit(cb: () => void) {
  const s = als.getStore();
  if (s) s.after.push(cb);
  else setImmediate(cb);
}

export function nextCounter(name: string): number {
  db.prepare("INSERT INTO counters(name,value) VALUES(?,1) ON CONFLICT(name) DO UPDATE SET value=value+1").run(name);
  return Number((db.prepare("SELECT value FROM counters WHERE name=?").get(name) as any).value);
}
export const seqId = (prefix: string, width = 6) => `${prefix}-${String(nextCounter(prefix)).padStart(width, "0")}`;

export function getSetting(key: string): string | undefined {
  return (db.prepare("SELECT value FROM settings WHERE key=?").get(key) as any)?.value;
}
export function setSetting(key: string, value: string) {
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
}

export const one = <T = any>(sql: string, ...p: any[]) => db.prepare(sql).get(...p) as T | undefined;
export const all = <T = any>(sql: string, ...p: any[]) => db.prepare(sql).all(...p) as T[];
export const run = (sql: string, ...p: any[]) => db.prepare(sql).run(...p);

/** Wipe all business data (keeps schema). */
export function wipe() {
  // invariant-6 triggers let the demo reset through (settings.wiping); DELETE FROM settings at the end clears the flag
  db.exec(`INSERT OR REPLACE INTO settings(key,value) VALUES('wiping','1'); DELETE FROM notification;
    DELETE FROM bank_line; DELETE FROM bank_statement; DELETE FROM adjustment_request; DELETE FROM period_close;
    DELETE FROM allocation; DELETE FROM refund; DELETE FROM reservation; DELETE FROM payment; DELETE FROM wallet_op; DELETE FROM charge; DELETE FROM bill;
    DELETE FROM attention_item; DELETE FROM payment_key; DELETE FROM payment_duplicate; DELETE FROM service_problem_log; DELETE FROM balance_refund; DELETE FROM access_mode_change;
    DELETE FROM journal; DELETE FROM oss_event; DELETE FROM billing_run; DELETE FROM prepaid_cycle; DELETE FROM unidentified_payment;
    DELETE FROM takeover; DELETE FROM disconnect_request; DELETE FROM service_hold; DELETE FROM account; DELETE FROM customer;
    DELETE FROM di_device; DELETE FROM di_credential; DELETE FROM di_history; DELETE FROM di_review; DELETE FROM otp_code;
    DELETE FROM app_session WHERE identity_id IS NOT NULL; DELETE FROM digital_identity;
    DELETE FROM res; DELETE FROM event_log; DELETE FROM delivery_log; DELETE FROM counters; DELETE FROM idempotency; DELETE FROM settings;`);
}
