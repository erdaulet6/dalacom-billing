/**
 * Plesk (Node.js, Phusion Passenger) — файл запуска для отдельного поддомена приложения DALACOM: один телефон, без трёх
 * экранов стенда (просьба пользователя 24.12.2026 — открыть в Chrome на телефоне и добавить на экран «Домой»).
 * Свои данные не хранит: приложение и все запросы берёт у CRM (MOBILE_TARGET), «/» ведёт на /app/.
 * Настройки — переменная MOBILE_TARGET в Plesk или deploy/plesk/mobile.env (см. mobile.env.example).
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadSettings } from "./settings.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.chdir(ROOT);
loadSettings("mobile.env");   // deploy/plesk/mobile.env, if present; variables set in Plesk win
const target = process.env.MOBILE_TARGET ?? process.env.STAND_TARGET;
if (!target) throw new Error("Не задан MOBILE_TARGET — адрес CRM, например https://crm.example.kz");
process.env.STAND_TARGET = target;
process.env.STAND_HOME = "/app/";
const { register } = await import("tsx/esm/api");
register();
await import(pathToFileURL(join(ROOT, "scripts", "stand.ts")).href);
