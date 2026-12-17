/**
 * End-to-end check with the REAL DALACOM tech-accounting module (TELCO IN A DAY), no stubs:
 *   tech module (its own API + MCP, fresh DB)  ⇄  billing (OSS_MODE=tech, fresh DB)
 *  1. demo data → billing syncs current access to the tech module (minimal access = WELCOME-1M on ORD-2103 and ORD-2102)
 *  2. overdue paid in billing → tariff profile back on ORD-2103 in the tech module
 *  3. prepaid top-up → profile_change WELCOME-1M → BB-100 on the line
 *  4. new subscriber linked to ORD-1001: the tech module installs and activates it (its MCP tools, like an agent)
 *     → billing reads activation_succeeded from the tech bus → charging starts on that date (TMFS005)
 * Screenshots of both UIs: data/screens/integration-*.png. Summary: data/integration-check.json
 *   TECH_DIR=<path to dalacom-tech-accounting> npm run check:integration
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { TestServer } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const TECH_DIR = process.env.TECH_DIR ?? join(process.env.USERPROFILE ?? process.env.HOME ?? "", "OneDrive - AUYLTELECOM LLP", "Рабочий стол", "DALACOM", "dalacom-tech-accounting");
if (!existsSync(join(TECH_DIR, "src", "api", "server.ts"))) { console.log(`Модуль техучёта не найден (${TECH_DIR}). Укажите TECH_DIR.`); process.exit(2); }
const OUT = join(ROOT, "data", "screens");
mkdirSync(OUT, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), "dalacom-integration-"));
const TECH_DB = join(dir, "tech.db");
const TECH_PORT = 4100;
const TECH = `http://127.0.0.1:${TECH_PORT}`;

const results: { step: string; ok: boolean; detail: string }[] = [];
const ok = (step: string, cond: any, detail = "") => { results.push({ step, ok: !!cond, detail }); console.log(`${cond ? "✓" : "✗"} ${step}${detail ? `  — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => Promise<any>, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn().catch(() => undefined); if (v) return v; await sleep(250); } return undefined; }

/* ── tech module ── */
const techEnv: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) techEnv[k] = v;
Object.assign(techEnv, { DALACOM_DB: TECH_DB, PORT: String(TECH_PORT), NODE_NO_WARNINGS: "1" });
const tech: ChildProcess = spawn(process.execPath, ["--import", "tsx", join(TECH_DIR, "src", "api", "server.ts")], { cwd: TECH_DIR, env: techEnv, stdio: ["ignore", "pipe", "pipe"] });
let techLog = ""; tech.stdout!.on("data", (d) => (techLog += d)); tech.stderr!.on("data", (d) => (techLog += d));
const up = await waitFor(async () => (await fetch(`${TECH}/api/health`)).ok, 30000);
if (!up) { console.log("Техучёт не стартовал:\n" + techLog.slice(-1500)); tech.kill(); process.exit(1); }
console.log(`Техучёт DALACOM: ${TECH} (временная база ${TECH_DB})`);
const techFeed = async () => ((await (await fetch(`${TECH}/api/bus/dalacom.service.inventory?from=0&limit=200`)).json()) as any).messages ?? [];
const techEvents = async (order: string, title: string) => (await techFeed()).filter((m: any) => m.event?.event?.service?.order_id === order && m.event?.title === title);

/* ── billing in tech mode ── */
const bill = new TestServer({ OSS_MODE: "tech", TECH_URL: TECH, TECH_POLL_MS: "400" });
try {
  await bill.start();
  await bill.reset();
  console.log(`Биллинг: ${bill.base} (OSS_MODE=tech)`);

  // 1. sync after demo data
  const blk = await waitFor(async () => (await techEvents("ORD-2103", "service_profile_changed")).find((m: any) => m.event?.event?.service?.to === "WELCOME-1M"));
  ok("1. Синхронизация: просрочка LS-100002 → минимальный доступ WELCOME-1M на ORD-2103 в техучёте", blk, blk?.event?.description);
  const sync = await waitFor(async () => { const a = await bill.acc360("LS-100002"); const c = a.ossEvents.find((e: any) => e.channel === "tech" && e.status === "confirmed"); return c; });
  ok("   биллинг получил подтверждение от техучёта", sync, sync?.ossResponse);

  // 2. pay overdue → unblock
  await bill.pay("LS-100002", 19900, undefined, { correlatorId: "KASPI-INTEG-0001" });
  const unb = await waitFor(async () => (await techEvents("ORD-2103", "service_profile_changed")).find((m: any) => m.event?.event?.service?.to && m.event.event.service.to !== "WELCOME-1M"));
  ok("2. Оплата 19 900 ₸ в биллинге → тарифный профиль вернулся на ORD-2103 в техучёте", unb, unb?.event?.description);
  const why = await waitFor(async () => { const w = (await bill.get("/dalacom/v1/accounts/LS-100002/access")).body; return w.steps.every((s: any) => s.state === "ok") && w; });
  ok("   «Почему нет доступа»: три шага зелёные, факт из техучёта", why, why?.steps?.[2]?.text);

  // 3. prepaid top-up → speed back
  await bill.topup("LS-100004", 7500);
  const prof = await waitFor(async () => (await techEvents("ORD-2102", "service_profile_changed")).find((m: any) => m.event?.event?.service?.to === "BB-100"));
  ok("3. Пополнение 7 500 ₸ → профиль ORD-2102: WELCOME-1M → BB-100 в техучёте", prof, prof?.event?.description);

  // 4. new subscriber activated by the tech module
  const created = await bill.post("/dalacom/v1/accounts", { customer: { name: "Абонент кв. 34 (интеграция)" }, paymentType: "postpaid", offeringId: "PO-DAL200-12M", techOrderId: "ORD-1001" });
  const acc = created.body.id;
  let a = await bill.acc360(acc);
  ok("4. Новый абонент LS привязан к ORD-1001: подписка ждёт активации, начисления нет", a.products[0].status === "pendingActive" && !a.products[0].startDate, acc);
  const { connectMcp } = await import(pathToFileURL(join(TECH_DIR, "src", "scripts", "mcp-client.ts")).href);
  const mcp = await connectMcp({ dbFile: TECH_DB, name: "integration-check" });
  const r1 = await mcp.call("reserve_port", { order_id: "ORD-1001", address_id: "ADDR-01" });
  const port = r1.data.port_id;
  const tdb = new DatabaseSync(TECH_DB);
  const ont = (tdb.prepare("SELECT serial FROM terminals WHERE kind='ONT' AND status='in_stock' ORDER BY serial LIMIT 1").get() as any)?.serial;
  tdb.close();
  const r2 = await mcp.call("issue_terminal", { ont_serial: ont, order_id: "ORD-1001", installer_id: "INST-01" });
  const r3 = await mcp.call("confirm_installation", { order_id: "ORD-1001", port_id: port, ont_serial: ont });
  const r4 = await mcp.call("simulate_activation", { order_id: "ORD-1001", outcome: "success" });
  await mcp.close();
  ok("   техучёт (через свой MCP): порт → ONT → монтаж → активация", r1.ok && r2.ok && r3.ok && r4.ok, `${port}, ${ont}`);
  const act = await waitFor(async () => { const x = await bill.acc360(acc); return x.products[0].startDate && x; }, 20000);
  ok("   биллинг прочитал activation_succeeded из шины техучёта → начисление с даты активации", act, act?.products?.[0]?.startDate);
  a = act ?? a;
  const j = a.journal.find((x: any) => x.entry === "ACTIVATION");
  ok("   запись в журнале биллинга", j, j?.text);
  const rw = (await bill.get(`/dalacom/v1/installer-rewards?installer=INST-01`)).body.find((x: any) => x.account === acc);
  ok("5. Инсталлятор из техучёта (terminal_issued: ONT выдан INST-01) → наряд TMF697 → вознаграждение по TMF736", rw && rw.installer.id === "INST-01", rw ? `${rw.workOrder}: ${rw.amount} ₸ — ${rw.algorithms.map((a: any) => `${a.name} ${a.amount}`).join(" + ")}` : "нет начисления");
  const msg = (await bill.get(`/dalacom/v1/messages?accountId=${acc}`)).body.find((m: any) => m.characteristic?.some((c: any) => c.value === "activated"));
  ok("   абоненту отправлено уведомление «Интернет подключён» (TMF681)", msg, msg?.content);

  // screenshots of both systems
  try {
    const { chromium } = await import("playwright-core");
    const exe = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
    const br = await chromium.launch({ executablePath: exe, headless: true });
    const ctx = await br.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => { sessionStorage.setItem("dalacom-billing-intro-v1", "1"); sessionStorage.setItem("dalacom-intro-v1", "1"); });
    const p = await ctx.newPage();
    await p.goto(`${bill.base}/#/accounts/LS-100002`, { waitUntil: "networkidle" }); await p.waitForTimeout(800);
    await p.screenshot({ path: join(OUT, "integration-1-billing-why.png") });
    await p.goto(`${bill.base}/#/oss`, { waitUntil: "networkidle" }); await p.waitForTimeout(800);
    await p.screenshot({ path: join(OUT, "integration-2-billing-oss.png") });
    await p.request.post(`${TECH}/api/auth/login`, { data: { login: "admin", password: "admin" } });
    for (const [o, f] of [["ORD-2103", "integration-3-tech-ORD-2103.png"], ["ORD-1001", "integration-4-tech-ORD-1001.png"]]) {
      await p.goto(`${TECH}/#/order/${o}`, { waitUntil: "networkidle" }); await p.waitForTimeout(1200);
      await p.screenshot({ path: join(OUT, f) });
    }
    await br.close();
  } catch (e: any) { console.log("скриншоты не сняты:", e.message); }
} finally {
  await bill.dispose();
  tech.kill();
}
writeFileSync(join(ROOT, "data", "integration-check.json"), JSON.stringify({ executed: new Date().toISOString(), techDir: TECH_DIR, results }, null, 2));
const bad = results.filter((r) => !r.ok).length;
console.log(bad ? `${bad} шагов не пройдено` : "Интеграция с техучётом DALACOM: все шаги пройдены");
process.exit(bad ? 1 : 0);
