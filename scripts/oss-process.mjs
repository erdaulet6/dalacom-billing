/**
 * Техучёт на сервере без SSH (Plesk → Node.js → «Запустить скрипт»):
 *   run oss-process          — только посмотреть: новые ли файлы техучёта и когда запущен его процесс
 *   run oss-process apply    — остановить процесс техучёта ЭТОГО приложения; биллинг сам поднимет его заново
 *                              за несколько секунд (deploy/plesk/oss-watch.mjs) уже с новым кодом.
 * Трогает только процессы своего пользователя, у которых рабочая папка — oss/ этого приложения: сервер общий.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OSS = join(ROOT, "oss");
const apply = process.argv.slice(2).some((a) => a === "apply" || a === "--apply");
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const at = (d) => d.toLocaleString("ru-RU", { timeZone: "Asia/Almaty" });

console.log("1. Файлы техучёта (должно быть больше 0):");
let newest = 0;
for (const [file, word] of [["oss/src/core/wfm.ts", "extendShifts"], ["oss/src/api/wfm-routes.ts", "extendShifts"], ["oss/src/core/settings.ts", "shiftHorizonDays"]]) {
  try {
    const text = readFileSync(join(ROOT, file), "utf8");
    const m = statSync(join(ROOT, file)).mtimeMs;
    newest = Math.max(newest, m);
    console.log(`   ${file}: ${word} × ${text.split(word).length - 1}   (файл изменён ${at(new Date(m))})`);
  } catch { console.log(`   ${file}: НЕТ ФАЙЛА`); }
}

if (process.platform !== "linux") { console.log("2. Процессы смотрю только на сервере (Linux)."); process.exit(0); }

const uid = process.getuid();
const ps = execFileSync("ps", ["-u", String(uid), "-o", "pid=,ppid=,lstart=,args="], { encoding: "utf8" });
const ossDir = real(OSS);
const mine = [];
for (const line of ps.split("\n")) {
  const t = line.trim().split(/\s+/);
  if (t.length < 8) continue;
  const pid = Number(t[0]), ppid = Number(t[1]);
  const started = new Date(t.slice(2, 7).join(" "));   // lstart: «Thu Dec 24 13:40:01 2026»
  const args = t.slice(7).join(" ");
  if (pid === process.pid || !args.includes("src/api/server.ts")) continue;
  let cwd = "";
  try { cwd = real(readlinkSync(`/proc/${pid}/cwd`)); } catch { /* ушёл или чужой */ }
  if (cwd !== ossDir) continue;   // техучёт другого приложения или чужая программа — не наше
  mine.push({ pid, ppid, started, args });
}

console.log(`2. Процесс техучёта этого приложения (${ossDir}):`);
if (!mine.length) console.log("   не найден — биллинг поднимет его сам через несколько секунд; если нет — Restart App у app");
for (const p of mine) {
  const old = newest && !Number.isNaN(p.started.getTime()) && p.started.getTime() < newest;
  console.log(`   PID ${p.pid} (родитель ${p.ppid}${p.ppid === 1 ? " — сирота, пережил перезапуск" : ""}), запущен ${Number.isNaN(p.started.getTime()) ? "?" : at(p.started)}${old ? " — РАНЬШЕ файлов, работает старый код" : ""}`);
}

if (!apply) {
  if (mine.length) console.log("\nПробный просмотр, ничего не остановлено. Перезапустить техучёт: run oss-process apply");
  process.exit(0);
}
for (const p of mine) {
  try { process.kill(p.pid, "SIGTERM"); console.log(`   остановлен PID ${p.pid}`); } catch (e) { console.log(`   PID ${p.pid} не остановлен: ${e.message}`); }
}
if (mine.length) console.log("\nБиллинг поднимет техучёт с новым кодом через 5–10 секунд. Проверка: run oss-process — время запуска должно быть новым.");
