/**
 * Plesk (Node.js, Phusion Passenger) — файл запуска для crm.<домен>: консоль, приложение, сайт и API биллинга
 * работают в этом процессе (Passenger перехватывает его listen), техучёт OSS — дочерним процессом внутри сервера
 * на 127.0.0.1:OSS_PORT (по умолчанию 4000). Наружу виден только crm.<домен>; /oss и /api биллинг пересылает в техучёт.
 * Настройки — переменные окружения приложения в Plesk (см. crm.env.example).
 */
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadSettings } from "./settings.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OSS = join(ROOT, "oss");
process.chdir(ROOT);
loadSettings("crm.env");   // deploy/plesk/crm.env, if present; variables set in Plesk win
const OSS_PORT = String(process.env.OSS_PORT ?? "4000");
process.env.TECH_URL ??= `http://127.0.0.1:${OSS_PORT}`;
process.env.OSS_MODE ??= "tech";
process.env.WFM_MODE ??= "tech";

const busy = (port) => new Promise((res) => { const s = createConnection({ port: Number(port), host: "127.0.0.1" }, () => { s.end(); res(true); }); s.on("error", () => res(false)); });
let child = null, stopping = false, restarts = 0;
async function startOss() {
  if (await busy(OSS_PORT)) { console.log(`[oss] 127.0.0.1:${OSS_PORT} уже отвечает — используется запущенный техучёт`); return; }
  child = spawn(process.execPath, ["--import", "tsx", "src/api/server.ts"], {
    cwd: OSS, stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, PORT: OSS_PORT, DALACOM_DB: process.env.OSS_DB ? resolve(ROOT, process.env.OSS_DB) : join(OSS, "data", "dalacom.db"), BILLING_URL: process.env.PUBLIC_URL ?? process.env.BILLING_URL ?? "" },
  });
  child.on("exit", (code) => {
    child = null;
    if (stopping) return;
    const wait = Math.min(30_000, 1000 * 2 ** Math.min(restarts++, 5));
    console.log(`[oss] остановился (${code}) — перезапуск через ${Math.round(wait / 1000)} с`);
    setTimeout(() => { void startOss(); }, wait);
  });
}
const stop = () => { stopping = true; child?.kill(); };
process.on("exit", stop);
process.on("SIGTERM", () => { stop(); process.exit(0); });
process.on("SIGINT", () => { stop(); process.exit(0); });

await startOss();
const { register } = await import("tsx/esm/api");
register();
await import(pathToFileURL(join(ROOT, "src", "server.ts")).href);
