/**
 * «С чистого листа» (28.12.2026): приложение переходит на новые файлы баз с настоящей датой и без абонентов.
 * Старые файлы не переименовываются, не меняются и не удаляются — они остаются копией рядом.
 * Имя новой базы — deploy/plesk/base.json; PLESK_BASE=old возвращает на старые файлы.
 * Создаёт новые базы отдельный процесс (этот же файл), в файлы *.new, и только готовые получают своё имя.
 * Не получилось или не успело — приложение работает на старых базах.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, "..", "..");
const has = (f) => existsSync(f) && statSync(f).size > 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const named = (old, base) => old.replace(/(\.\w+)?$/, (ext) => `-${base}${ext}`);
const drop = (f) => { for (const x of [f, `${f}-wal`, `${f}-shm`, `${f}-journal`]) rmSync(x, { force: true }); };

export function paths(env = process.env) {
  const file = join(HERE, "base.json");
  if (env.PLESK_BASE === "old" || !env.DB_FILE || !env.OSS_DB || !existsSync(file)) return null;
  const { base } = JSON.parse(readFileSync(file, "utf8"));
  if (!/^[\w-]+$/.test(base ?? "")) return null;
  const oldBilling = resolve(ROOT, env.DB_FILE), oldOss = resolve(ROOT, env.OSS_DB);
  if (!has(oldBilling) || !has(oldOss)) return null;          // новый сервер: базы создаёт plesk:setup
  return { oldBilling, oldOss, billing: named(oldBilling, base), oss: named(oldOss, base), lock: join(dirname(oldBilling), `.new-base-${base}`) };
}

/** Переключить DB_FILE и OSS_DB этого процесса на новые базы (первый запуск создаёт их). */
export async function useNewBase({ waitMs = 60_000, log = console.log } = {}) {
  const p = paths();
  if (!p) return false;
  const ready = () => has(p.billing) && has(p.oss);
  if (!ready()) {
    log("[база] создаю новую базу на настоящей дате, старая остаётся как есть");
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "create"], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"], env: process.env });
    child.on("error", (e) => log(`[база] ${e.message}`));
    let over = false; child.once("exit", () => { over = true; });
    for (const t0 = Date.now(); !ready() && Date.now() - t0 < waitMs && !(over && !existsSync(p.lock));) await sleep(200);
  }
  if (!ready()) { log("[база] новая база не готова — работаю на старой, следующая попытка при перезапуске"); return false; }
  process.env.DB_FILE = p.billing;
  process.env.OSS_DB = p.oss;
  log(`[база] ${basename(p.billing)}, ${basename(p.oss)}`);
  return true;
}

/** Техучёт прежнего запуска мог остаться на порту со старой базой: дождаться, пока он уйдёт; осиротевший — остановить (только свой, Linux). */
export async function releaseOldOss({ port, ossDir, db, waitMs = 40_000, log = console.log }) {
  for (const t0 = Date.now(); Date.now() - t0 < waitMs; await sleep(1000)) {
    let seen;
    try { seen = (await (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) })).json()).db; } catch { return true; }
    if (seen && basename(seen) === basename(db)) return true;
    if (Date.now() - t0 < 5000 || process.platform !== "linux") continue;
    for (const pid of readdirSync("/proc").filter((x) => /^\d+$/.test(x) && Number(x) !== process.pid)) try {
      if (readlinkSync(`/proc/${pid}/cwd`) !== ossDir || !readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("src/api/server.ts")) continue;
      log(`[oss] техучёт прежнего запуска (${pid}) работает на старой базе — останавливаю`);
      process.kill(Number(pid), "SIGTERM");
    } catch { /* чужой или уже завершился */ }
  }
  log("[oss] на порту всё ещё техучёт со старой базой");
  return false;
}

/* ── отдельный процесс: создать ── */
if (process.argv[2] === "create" && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const p = paths();
  if (!p) process.exit(1);
  // замок: приложение могут запустить сразу двумя процессами; замок старше трёх минут — от прерванной попытки
  if (existsSync(p.lock) && Date.now() - statSync(p.lock).mtimeMs > 180_000) rmSync(p.lock, { recursive: true, force: true });
  try { mkdirSync(p.lock); } catch { process.exit(0); }
  const step = (cwd, args, env) => {
    const r = spawnSync(process.execPath, ["--import", "tsx", ...args], { cwd, stdio: "inherit", env: { ...process.env, ...env } });
    if (r.status !== 0) throw new Error(`${args[0]}: код ${r.status}`);
  };
  try {
    if (!has(p.oss)) {
      drop(`${p.oss}.new`);
      step(join(ROOT, "oss"), ["src/scripts/reset.ts"], { DALACOM_DB: `${p.oss}.new` });
      renameSync(`${p.oss}.new`, p.oss);
    }
    if (!has(p.billing)) {
      drop(`${p.billing}.new`);
      step(ROOT, ["deploy/plesk/new-billing.ts", p.oldBilling], { DB_FILE: `${p.billing}.new` });
      renameSync(`${p.billing}.new`, p.billing);
    }
    console.log("[база] новая база готова");
  } catch (e) {
    console.error("[база] не создана:", e.message);
    process.exitCode = 1;
  } finally { rmSync(p.lock, { recursive: true, force: true }); }
}
