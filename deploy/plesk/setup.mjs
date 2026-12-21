/**
 * Базы на новом сервере — один раз, одной командой (настройки из deploy/plesk/crm.env):
 *   npm run plesk:setup          — биллинг для стенда (каталог, адреса Маншука, инсталляторы, без абонентов) + сеть Маншука в техучёте
 *   npm run plesk:setup -- demo  — то же, но биллинг с демо-абонентами и историей
 * Уже существующие базы не трогает.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSettings } from "./settings.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.chdir(ROOT);
loadSettings("crm.env");
const billing = resolve(ROOT, process.env.DB_FILE ?? "data/dalacom.db");
const oss = resolve(ROOT, process.env.OSS_DB ?? "oss/data/dalacom.db");
const has = (f) => existsSync(f) && statSync(f).size > 0;
const run = (cwd, args, env) => {
  const r = spawnSync(process.execPath, ["--import", "tsx", ...args], { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

for (const f of [billing, oss]) mkdirSync(dirname(f), { recursive: true });
if (has(billing)) console.log(`Биллинг: база ${billing} уже есть — не трогаю`);
else run(ROOT, ["deploy/plesk/init-db.ts", ...process.argv.slice(2).filter((a) => a === "demo")], { DB_FILE: billing });
if (has(oss)) console.log(`Техучёт: база ${oss} уже есть — не трогаю`);
else { run(join(ROOT, "oss"), ["src/scripts/reset.ts"], { DALACOM_DB: oss }); console.log(`Техучёт: база ${oss} создана (сеть Маншука)`); }
console.log("Готово. Теперь в Plesk: Node.js → Restart App у crm и stand.");
