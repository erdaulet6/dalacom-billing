/**
 * One command for the whole DALACOM: the OSS tech module (oss/, port 4000), the BSS portal (port 8787) and the demo stand (8790).
 *   npm run start:all
 * The OSS starts only if port 4000 is free (another copy may already run there — it is never stopped from here).
 * The portal proxies /oss/* and /api/* to it; without it billing uses its own OSS simulator.
 * Ctrl+C stops both children.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const OSS = join(ROOT, "oss");
const busy = (port: number) => new Promise<boolean>((res) => {
  const s = createConnection({ port, host: "127.0.0.1" }, () => { s.end(); res(true); });
  s.on("error", () => res(false));
});
const kids: ChildProcess[] = [];
function run(name: string, cwd: string, args: string[], env: Record<string, string>) {
  const p = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const out = (b: Buffer) => process.stdout.write(b.toString().split(/\r?\n/).filter(Boolean).map((l) => `[${name}] ${l}\n`).join(""));
  p.stdout!.on("data", out); p.stderr!.on("data", out);
  p.on("exit", (c) => console.log(`[${name}] остановлен (${c})`));
  kids.push(p);
}

if (!existsSync(join(OSS, "node_modules"))) {
  console.log("Техучёт (oss/) ещё не установлен: npm run oss:setup — пока портал работает на симуляторе OSS.");
} else if (await busy(4000)) {
  console.log("[oss] порт 4000 уже занят — используется уже запущенный техучёт.");
} else {
  if (!existsSync(join(OSS, "dist"))) console.log("[oss] нет сборки дашборда: npm run oss:setup");
  run("oss", OSS, ["--import", "tsx", "src/api/server.ts"], { PORT: "4000" });
}
run("bss", ROOT, ["--import", "tsx", "src/server.ts"], { PORT: process.env.PORT ?? "8787" });
if (await busy(8790)) console.log("[stand] порт 8790 уже занят — демо-стенд уже запущен.");
else run("stand", ROOT, ["--import", "tsx", "scripts/stand.ts"], { PORT: process.env.PORT ?? "8787" });
// 24.12: the app alone on its own address — as the mobile subdomain on the server (deploy/plesk/mobile.mjs)
if (await busy(8791)) console.log("[mobile] порт 8791 уже занят — приложение уже запущено.");
else run("mobile", ROOT, ["--import", "tsx", "scripts/stand.ts"], { PORT: process.env.PORT ?? "8787", STAND_PORT: "8791", STAND_HOME: "/app/" });
console.log("Портал: http://localhost:8787 (консоль admin — пароль из ADMIN_PASSWORD или data/admin-password.txt, приложение /app/) · демо-стенд, три экрана: http://localhost:8790 · приложение одним телефоном: http://localhost:8791 · техучёт: http://localhost:4000");
const stop = () => { for (const k of kids) k.kill(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
