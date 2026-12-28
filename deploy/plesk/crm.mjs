/**
 * Plesk (Node.js, Phusion Passenger) — файл запуска для crm.<домен>: консоль, приложение, сайт и API биллинга
 * работают в этом процессе (Passenger перехватывает его listen), техучёт OSS — дочерним процессом внутри сервера
 * на 127.0.0.1:OSS_PORT (по умолчанию 4000). Наружу виден только crm.<домен>; /oss и /api биллинг пересылает в техучёт.
 * Настройки — переменные окружения приложения в Plesk (см. crm.env.example).
 */
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { watchOss } from "./oss-watch.mjs";
import { releaseOldOss, useNewBase } from "./new-base.mjs";
import { loadSettings } from "./settings.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OSS = join(ROOT, "oss");
process.chdir(ROOT);
loadSettings("crm.env");   // deploy/plesk/crm.env, if present; variables set in Plesk win
const fresh = await useNewBase();   // base.json: новые файлы баз на настоящей дате, старые остаются
const OSS_PORT = String(process.env.OSS_PORT ?? "4000");
process.env.TECH_URL ??= `http://127.0.0.1:${OSS_PORT}`;
process.env.OSS_MODE ??= "tech";
process.env.WFM_MODE ??= "tech";

const startOss = () => spawn(process.execPath, ["--import", "tsx", "src/api/server.ts"], {
  cwd: OSS, stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, PORT: OSS_PORT, DALACOM_DB: process.env.OSS_DB ? resolve(ROOT, process.env.OSS_DB) : join(OSS, "data", "dalacom.db"), BILLING_URL: process.env.PUBLIC_URL ?? process.env.BILLING_URL ?? "" },
});
let oss = null;
const stop = () => oss?.stop();
process.on("exit", stop);
process.on("SIGTERM", () => { stop(); process.exit(0); });
process.on("SIGINT", () => { stop(); process.exit(0); });

if (fresh) await releaseOldOss({ port: OSS_PORT, ossDir: OSS, db: process.env.OSS_DB });
oss = await watchOss({ port: OSS_PORT, start: startOss });
const { register } = await import("tsx/esm/api");
register();
await import(pathToFileURL(join(ROOT, "src", "server.ts")).href);
