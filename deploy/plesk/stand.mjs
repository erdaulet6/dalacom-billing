/**
 * Plesk (Node.js, Phusion Passenger) — файл запуска для stand.<домен>: демо-стенд «три экрана».
 * Свои данные не хранит: страницу стенда и все запросы берёт у CRM (STAND_TARGET), второй телефон открывается с адреса
 * CRM (STAND_PHONE2) — другой адрес, свой вход. Настройки — stand.env.example.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadSettings } from "./settings.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.chdir(ROOT);
loadSettings("stand.env");   // deploy/plesk/stand.env, if present; variables set in Plesk win
if (!process.env.STAND_TARGET) throw new Error("Не задан STAND_TARGET — адрес CRM, например https://crm.example.kz");
process.env.STAND_PHONE2 ??= process.env.STAND_TARGET;
const { register } = await import("tsx/esm/api");
register();
await import(pathToFileURL(join(ROOT, "scripts", "stand.ts")).href);
