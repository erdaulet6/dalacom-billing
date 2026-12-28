/**
 * Step 3 of the demo stand against the REAL WFM of the DALACOM tech module (WFM_MODE=tech), no stubs:
 *   tech module (own API + MCP, fresh temp DB, test pause 2,5 s)  ⇄  billing (OSS_MODE=tech, WFM_MODE=tech, fresh DB)
 *  1. CRM asks WFM for the visit time (TMF646 searchTimeSlot through billing): exact start, end = start + norm, the installer
 *  2. the order: ORD in the tech module → TMF697 work order auto-assigned by score → TMF646 appointment → billing mirrors (same ids)
 *  3. OSS side (its MCP, as the network/warehouse would): port reserved, ONT issued to the assigned installer
 *  4. the installer through billing's app API: shift, materials, accept / enroute / onsite (geo) / start / scans / photos / signature / materials
 *  5. «Монтаж готов» → 3 failed attempts (the tech simulator's first cycle) → diagnosis → «Выполнено» refused
 *  6. «Исправил — повторить тест» → «услуга работает» → «Выполнено» → product active in billing (activation from the tech bus)
 *  7. no visit: 3 failed autotests → visit_required → subscriber notified → cabinet offers WFM times → visit-appointments → WFM job
 *   TECH_DIR=<path to dalacom-tech-accounting> npm run check:wfm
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
const dir = mkdtempSync(join(tmpdir(), "dalacom-wfm-"));
const TECH_DB = join(dir, "tech.db");
const TECH_PORT = Number(process.env.WFM_TECH_PORT ?? 4170);
const TECH = `http://127.0.0.1:${TECH_PORT}`;
const PLACE = process.env.WFM_PLACE ?? "ADDR-MNS-029";            // Маншук, Атамекен, 12 — in the tech module LOC-B-MNS-029 (ADDR-MNS-029, feasibility confirmed)

const results: { step: string; ok: boolean; detail: string }[] = [];
const ok = (step: string, cond: any, detail = "") => { results.push({ step, ok: !!cond, detail }); console.log(`${cond ? "✓" : "✗"} ${step}${detail ? `  — ${detail}` : ""}`); return !!cond; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => Promise<T>, ms = 20000): Promise<T | undefined> { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn().catch(() => undefined); if (v) return v; await sleep(300); } return undefined; }
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/* ── tech module ── */
const techEnv: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) techEnv[k] = v;
Object.assign(techEnv, { DALACOM_DB: TECH_DB, PORT: String(TECH_PORT), NODE_NO_WARNINGS: "1", DALACOM_TEST_STEP_MS: "2500", DALACOM_WFM_SWEEP_MS: "0", DALACOM_SIM_FIRST_FAIL: "1" });
const tech: ChildProcess = spawn(process.execPath, ["--import", "tsx", join(TECH_DIR, "src", "api", "server.ts")], { cwd: TECH_DIR, env: techEnv, stdio: ["ignore", "pipe", "pipe"] });
let techLog = ""; tech.stdout!.on("data", (d) => (techLog += d)); tech.stderr!.on("data", (d) => (techLog += d));
const up = await waitFor(async () => (await fetch(`${TECH}/api/health`)).ok, 40000);
if (!up) { console.log("Техучёт не стартовал:\n" + techLog.slice(-1500)); tech.kill(); process.exit(1); }
console.log(`Техучёт DALACOM: ${TECH} (временная база ${TECH_DB})`);

/** screenshots of the installer app (real browser): data/screens/wfm-*.png — and console errors of the page */
const OUT = join(ROOT, "data", "screens");
mkdirSync(OUT, { recursive: true });
const pageErrors: string[] = [];
async function shot(name: string, url: string, steps: (p: any) => Promise<void> = async () => {}) {
  try {
    const { chromium } = await import("playwright-core");
    const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium"].find((x) => x && existsSync(x));
    const br = await chromium.launch({ executablePath: exe, headless: true });
    const p = await br.newPage({ viewport: { width: 420, height: 900 } });
    await p.addInitScript(() => { try { localStorage.setItem("dalacom-lang", "ru"); } catch { /* */ } });
    p.on("pageerror", (e: any) => pageErrors.push(`${name}: ${e.message}`));
    p.on("console", (m: any) => { if (m.type() === "error" && !/401|favicon/.test(m.text())) pageErrors.push(`${name}: ${m.text()}`); });
    await p.goto(url, { waitUntil: "load" }); await p.waitForTimeout(2500);
    await steps(p);
    await p.screenshot({ path: join(OUT, `wfm-${name}.png`), fullPage: true });
    await br.close();
    return true;
  } catch (e: any) { pageErrors.push(`${name}: ${e.message}`); return false; }
}
const bill = new TestServer({ OSS_MODE: "tech", WFM_MODE: "tech", TECH_URL: TECH, TECH_POLL_MS: "400", WFM_POLL_MS: "400" });
const must = (r: any, what: string) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
try {
  await bill.start();
  await bill.reset();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Almaty", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  await bill.setDate(today);
  console.log(`Биллинг: ${bill.base} (OSS_MODE=tech, WFM_MODE=tech), дата ${today}`);
  const wfmOn = (await bill.get("/dalacom/v1/wfm")).body;
  ok("0. Биллинг в режиме WFM техучёта", wfmOn?.mode === "tech", JSON.stringify(wfmOn));

  // 1. visit times from WFM
  const place = { id: PLACE, role: "installationAddress", "@referredType": "GeographicAddress" };
  const sts = must(await bill.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: place }), "searchTimeSlot");
  const s0 = sts.availableTimeSlot?.[0];
  const durMin = s0 ? (Date.parse(s0.validFor.endDateTime) - Date.parse(s0.validFor.startDateTime)) / 60000 : 0;
  // имя инсталлятора в публичном поиске не показывается (персональные данные) — исполнителя закрепляет бронь времени
  ok("1. TMF646 searchTimeSlot → WFM техучёта: точное время, конец = начало + норматив, без имени инсталлятора", s0 && durMin === 120 && !s0.relatedParty,
    s0 ? `${sts.availableTimeSlot.length} вариантов; первый ${s0.validFor.startDateTime} – ${s0.validFor.endDateTime.slice(11, 16)} (${durMin} мин)` : JSON.stringify(sts).slice(0, 300));
  const day = s0.validFor.startDateTime.slice(0, 10);
  const daySlots = must(await bill.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: place, requestedTimeSlot: [{ validFor: { startDateTime: `${day}T00:00:00Z`, endDateTime: `${day}T23:59:59Z` } }] }), "day").availableTimeSlot;
  ok("   день целиком (календарь приложения): все точные времена дня", daySlots.length >= 1 && daySlots.every((s: any) => s.validFor.startDateTime.startsWith(day)), `${day}: ${daySlots.map((s: any) => s.validFor.startDateTime.slice(11, 16)).join(", ")}`);

  // 2. the order as the app does it
  const name = "Абонент WFM-проверки", phone = "+7 701 555 33 21";
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const ind = must(await bill.post("/tmf-api/party/v4/individual", { givenName: "Абонент", familyName: "WFM-проверки", contactMedium }), "individual");
  const cust = must(await bill.post("/tmf-api/customerManagement/v4/customer", { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }), "customer");
  const slot = daySlots.find((s: any) => s.validFor.startDateTime === s0.validFor.startDateTime) ?? s0;
  const apt = must(await bill.post("/tmf-api/appointment/v4/appointment", { validFor: slot.validFor, relatedPlace: place, relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }, ...(slot.relatedParty ?? [])] }), "appointment");
  const order = must(await bill.post("/tmf-api/productOrderingManagement/v4/productOrder", { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100" }, appointment: { id: apt.id }, product: { place: [place], productCharacteristic: [{ name: "paymentType", value: "postpaid" }] } }] }), "productOrder");
  const acc = order.billingAccount.id;
  let a = await bill.acc360(acc);
  const prod = a.products[0];
  const ord = (prod.productCharacteristic ?? []).find((c: any) => c.name === "techOrderId")?.value;
  const wos = must(await bill.get(`/tmf-api/workOrderManagement/v4/workOrder?externalId=${ord}`), "wo list");
  const wo = (Array.isArray(wos) ? wos : []).find((w: any) => w.externalId === ord);
  const tdb = new DatabaseSync(TECH_DB);
  const asg = wo ? tdb.prepare("SELECT a.installer_id, a.method, a.score FROM wfm_assignments a JOIN wfm_works w ON w.id = a.work_id WHERE w.work_order_id = ? AND a.state NOT IN ('cancelled','rejected') ORDER BY a.created_at DESC LIMIT 1").get(wo.id) as any : undefined;
  const score = asg?.score ? JSON.parse(asg.score) : null;
  ok("2. Заказ TMF622 → в техучёте заказ " + (ord ?? "—") + " → наряд TMF697 в WFM, назначен автоматически по баллам", ord && wo && asg?.method === "auto" && score?.total != null,
    wo ? `${wo.id} (${wo.state}), ${asg?.installer_id}, балл ${score?.total} (близость ${score?.proximity ?? "—"}, загрузка ${score?.load}, навык ${score?.skill}); кандидатов ${score?.candidates?.length}` : `продукт ${prod?.id}`);
  const inst = asg?.installer_id as string;
  const aptId = wo?.appointment?.id;
  const aptM = aptId ? must(await bill.get(`/tmf-api/appointment/v4/appointment/${aptId}`), "apt mirror") : null;
  ok("   визит TMF646 в WFM на выбранное время, в биллинге — зеркало с тем же id", aptM && aptM.status === "confirmed" && Date.parse(aptM.validFor.startDateTime) === Date.parse(slot.validFor.startDateTime) && !/^APT-0{3}/.test(aptId),
    aptM ? `${aptM.id} ${aptM.status} ${aptM.validFor.startDateTime}; исполнитель ${inst} (в слоте был ${slot.relatedParty?.[0]?.id})` : "нет");
  const trk = a.orders?.[0];
  ok("   трекер абонента: инсталлятор назначен (из WFM)", trk?.installer?.id === inst, trk?.steps?.map((s: any) => `${s.done ? "✓" : "·"} ${s.title}`).join(" | "));

  if (process.env.WFM_SHOTS !== "0") {
    await shot("1-installer-day", `${bill.base}/app/?installer=${inst}`);
    await shot("2-installer-job", `${bill.base}/app/?installer=${inst}`, async (p) => { await p.getByText(wo.id).first().click(); await p.waitForTimeout(600); });
    await shot("3-installer-materials", `${bill.base}/app/?installer=${inst}`, async (p) => { await p.getByRole("button", { name: "Материалы" }).click(); await p.waitForTimeout(500); });
  }
  // 3. OSS / warehouse: port and ONT for the order (their MCP)
  const { connectMcp } = await import(pathToFileURL(join(TECH_DIR, "src", "scripts", "mcp-client.ts")).href);
  process.env.DALACOM_SIM_FIRST_FAIL = "1"; process.env.DALACOM_TEST_STEP_MS = "2500";                      // the MCP process of the tech module answers tests with the same pause
  const mcp = await connectMcp({ dbFile: TECH_DB, name: "wfm-check" });
  const view0 = (await (await fetch(`${TECH}/api/integration/wfm/workOrder/${wo.id}`, { headers: { Authorization: "Bearer demo-billing-token" } })).json() as any).work_order;
  const r1 = await mcp.call("reserve_port", { order_id: ord, address_id: view0.address.id });
  const ont = (tdb.prepare("SELECT serial FROM terminals WHERE kind='ONT' AND status='in_stock' ORDER BY serial LIMIT 1").get() as any)?.serial;
  const r2 = await mcp.call("issue_terminal", { ont_serial: ont, order_id: ord, installer_id: inst });
  ok("3. OSS: порт зарезервирован, склад выдал ONT назначенному инсталлятору (MCP техучёта)", r1.ok && r2.ok, `${r1.data?.port_id}, ${ont} → ${inst}`);
  const port = r1.data?.port_id as string;

  // 4. the installer through billing's app API
  const I = `/dalacom/v1/app/installers/${inst}`;
  const day0 = must(await bill.get(I), "installer day");
  const job = day0.jobs.find((j: any) => j.id === wo.id);
  ok("4. Приложение инсталлятора: «Мой день» из WFM, наряд с обязательными данными вида работы", day0.wfm === "tech" && job?.wfm?.required?.length >= 7, `${job?.wfm?.required?.map((r: any) => r.key).join(", ")}; смена ${day0.shift?.start ?? "—"}`);
  const sh = await bill.post(`${I}/shift`, { action: "start", lat: view0.address.lat, lon: view0.address.lon });
  ok("   «Начать смену» (с геоотметкой) → WFM", sh.status === 200 || /нет смены/i.test(JSON.stringify(sh.body)), sh.body?.message ?? JSON.stringify(sh.body).slice(0, 160));
  const norm = view0.spec.norm as Record<string, number>;
  // 14.12 (решение 4): «Получил на складе» без документа убран — склад выдаёт расходники документом ДП, инсталлятор принимает его в приложении
  const selfRcv = await bill.post(`${I}/materials/receive`, { items: Object.entries(norm).map(([code, qty]) => ({ code, qty })) });
  ok("   «Получил на складе» без документа склада — отказ 403", selfRcv.status === 403, selfRcv.body?.message);
  const login = await fetch(`${TECH}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login: "admin", password: "admin" }) });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const techPost = async (path: string, body: any) => { const r = await fetch(`${TECH}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) as any }; };
  const whId = (tdb.prepare("SELECT id FROM warehouses ORDER BY id LIMIT 1").get() as any)?.id as string;
  const mats = Object.entries(norm).map(([code, qty]) => ({ material_id: String(code).replace(/^DALACOM:MAT:/i, ""), qty: Number(qty) })).filter((x) => x.qty > 0);
  const inv = await techPost("/api/uto/materials/receive", { warehouse_id: whId, items: mats, invoice_no: "НК-WFM-CHECK" });
  const dp = await techPost("/api/uto/issue_bulk", { installer_id: inst, warehouse_id: whId, materials: mats });
  const uAcc = await bill.post(`${I}/uto/accept`, { document: dp.body?.document });
  ok("   «Материалы»: склад выдал документом ДП → инсталлятор подтвердил получение в приложении → остаток в WFM", inv.status === 200 && dp.status === 200 && uAcc.status === 200,
    `${dp.body?.document ?? JSON.stringify(dp.body).slice(0, 160)}: ${uAcc.body?.message ?? JSON.stringify(uAcc.body).slice(0, 200)}`);
  const act = async (b: any) => bill.post(`${I}/jobs/${wo.id}/act`, b);
  const steps: [string, any][] = [];
  steps.push(["Принять", await bill.post(`${I}/jobs/${wo.id}/stage`, { stage: "accepted" })]);
  steps.push(["Выехал", await bill.post(`${I}/jobs/${wo.id}/stage`, { stage: "enRoute" })]);
  steps.push(["На месте (геоотметка)", await bill.post(`${I}/jobs/${wo.id}/stage`, { stage: "onSite", lat: view0.address.lat, lon: view0.address.lon, accuracyM: 12 })]);
  steps.push(["Начать", await act({ action: "start" })]);
  // 14.12: порт ОРК берётся из брони — QR порта не сканируется
  steps.push(["Скан ONT", await act({ action: "scan_ont", value: ont })]);
  for (const k of ["photo_before", "photo_after"]) {
    const f = await bill.post(`${I}/jobs/${wo.id}/file`, { kind: k, dataUrl: PNG });
    steps.push([`${k} (файл ${f.body?.url ? "сохранён" : "—"})`, f.status === 200 ? await act({ action: k, url: f.body.url }) : f]);
  }
  steps.push(["Материалы по норме", await act({ action: "materials", items: norm })]);
  const bad = steps.filter(([, r]) => r.status !== 200);
  ok("   этапы и данные через WFM: " + steps.map(([n]) => n).join(" → "), !bad.length, bad.length ? bad.map(([n, r]) => `${n}: ${JSON.stringify(r.body).slice(0, 200)}`).join("; ") : steps.at(-1)![1].body?.message);
  const early = await bill.post(`${I}/jobs/${wo.id}/stage`, { stage: "done" });
  ok("   «Выполнено» до проверки услуги — отказ 409 SERVICE_NOT_CONFIRMED", early.status === 409 && early.body?.code === "SERVICE_NOT_CONFIRMED", early.body?.message);

  // 5. 14.12: абонент подтверждает монтаж SMS-кодом (вместо подписи) → OSS сам включает и проверяет услугу → 3 failed attempts → diagnosis
  const sign = await act({ action: "signature", url: "/x.png" });
  ok("5. Подпись абонента больше не принимается", sign.status !== 200, sign.body?.message);
  const self = await act({ action: "customer_confirmed", value: "X" });
  ok("   инсталлятор не может сам отметить «абонент подтвердил» — 403 USE_SMS_CODE", self.status === 403 && self.body?.code === "USE_SMS_CODE", self.body?.message);
  const sent = await bill.post(`${I}/jobs/${wo.id}/confirm-code`, {});
  ok("   «Отправить SMS-код» → код ушёл на телефон абонента (маска), срок 5 мин, повтор через 60 с", sent.status === 200 && sent.body?.sent && sent.body.expiresInSec === 300 && sent.body.resendInSec === 60 && !/\d{6}/.test(JSON.stringify(sent.body)), JSON.stringify(sent.body).slice(0, 200));
  const again = await bill.post(`${I}/jobs/${wo.id}/confirm-code`, {});
  ok("   повторная отправка раньше 60 с — 429 CODE_TOO_OFTEN", again.status === 429 && again.body?.code === "CODE_TOO_OFTEN", again.body?.message);
  const otp = must(await bill.post("/dalacom/v1/app/otp", { phone }), "otp");
  const tok = must(await bill.post("/dalacom/v1/app/otp/verify", { id: otp.id, code: /(\d{4,6})/.exec(otp.demoSms)![1] }), "otp verify").token as string;
  const cab = must(await bill.call("GET", `/dalacom/v1/app/accounts/${acc}`, undefined, { Authorization: `Bearer ${tok}` }), "cabinet");
  const code = /(\d{6})/.exec(String(cab.installSms?.text ?? ""))?.[1];
  ok("   демо: входящее SMS с кодом — только в приложении абонента этого счёта", !!code, cab.installSms?.text);
  const instDay = JSON.stringify(must(await bill.get(I), "day"));
  const jr = JSON.stringify((await bill.get(`/dalacom/v1/accounts/${acc}`)).body?.journal ?? "");
  ok("   кода нет у инсталлятора и в журнале", !!code && !instDay.includes(code!) && !jr.includes(code!), "проверено: «Мой день» и журнал счёта");
  const wrong = await bill.post(`${I}/jobs/${wo.id}/confirm-code/verify`, { code: code === "000000" ? "111111" : "000000" });
  ok("   неверный код — 422 CODE_WRONG, осталось попыток", wrong.status === 422 && wrong.body?.code === "CODE_WRONG", wrong.body?.message);
  const ready = await bill.post(`${I}/jobs/${wo.id}/confirm-code/verify`, { code });
  ok("   верный код → «Абонент подтвердил монтаж», OSS включает и проверяет услугу автоматически", ready.status === 200 && ready.body?.confirmed, JSON.stringify(ready.body).slice(0, 200));
  const reuse = await bill.post(`${I}/jobs/${wo.id}/confirm-code/verify`, { code });
  ok("   код одноразовый — повтор отклонён", reuse.status >= 400, reuse.body?.message);
  const seen = new Set<number>();
  const failed = await waitFor(async () => {
    const j = must(await bill.get(I), "day").jobs.find((x: any) => x.id === wo.id);
    if (j?.test?.state === "running") seen.add(j.test.attempts);
    return j?.test?.state === "failed" ? j : undefined;
  }, 40000);
  ok("   3 попытки не прошли → диагностика в наряде (что нарушено, причина, что проверить)", failed?.test?.diagnosis?.broken, failed ? `попытки в ходе: ${[...seen].join(", ")}; ${failed.test.diagnosis.broken}; ${failed.test.diagnosis.check}` : "нет результата");
  if (process.env.WFM_SHOTS !== "0") await shot("4-installer-diagnosis", `${bill.base}/app/?installer=${inst}`, async (p) => { await p.getByText(wo.id).first().click(); await p.waitForTimeout(600); });
  const still = await bill.post(`${I}/jobs/${wo.id}/stage`, { stage: "done" });
  ok("   «Выполнено» после неудачи — по-прежнему закрыто", still.status === 409, still.body?.code);

  // 6. retest → service_ok → complete → product active
  const re = await bill.post(`${I}/jobs/${wo.id}/test`, {});
  ok("6. «Исправил — повторить тест»", re.status === 200, re.body?.message);
  const passed = await waitFor(async () => { const j = must(await bill.get(I), "day").jobs.find((x: any) => x.id === wo.id); return j?.test?.state === "passed" ? j : undefined; }, 40000);
  ok("   система подтвердила: услуга работает (service_ok)", passed, passed?.test?.title);
  const done = await bill.post(`${I}/jobs/${wo.id}/stage`, { stage: "done" });
  ok("   «Выполнено» → наряд completed в WFM", done.status === 200, done.body?.message ?? JSON.stringify(done.body).slice(0, 200));
  const mirrorDone = await waitFor(async () => { const w = (await bill.get(`/tmf-api/workOrderManagement/v4/workOrder/${wo.id}`)).body; return w?.state === "completed" ? w : undefined; });
  ok("   зеркало TMF697 в биллинге: completed, визит completed", mirrorDone && (await bill.get(`/tmf-api/appointment/v4/appointment/${aptId}`)).body?.status === "completed", mirrorDone?.completionDate);
  const live = await waitFor(async () => { const x = await bill.acc360(acc); return x.products[0]?.status === "active" && x.products[0]?.startDate ? x : undefined; }, 30000);
  ok("   продукт активен в биллинге (activation_succeeded из шины техучёта), начисление с даты активации", live, live ? `${live.products[0].id} ${live.products[0].status} с ${live.products[0].startDate}` : JSON.stringify((await bill.acc360(acc)).products?.[0]?.status));
  const msgs = (await bill.get(`/dalacom/v1/messages?accountId=${acc}`)).body ?? [];
  ok("   абоненту: «инсталлятор выехал» и «интернет подключён» (TMF681 от CRM)", msgs.some((m: any) => /выехал/.test(m.content)) && msgs.some((m: any) => /подключён/.test(m.content)), msgs.map((m: any) => m.content).slice(0, 4).join(" | "));
  const inside = (await bill.get(`/dalacom/v1/app/accounts/${acc}/inside`)).body;
  const wfmLane = inside?.lanes?.find((l: any) => l.key === "wfm");
  ok("   «Что происходит внутри»: дорожка WFM из зеркал", wfmLane?.steps?.every((s: any) => s.state === "completed"), wfmLane?.steps?.map((s: any) => `${s.state === "completed" ? "✓" : "·"} ${s.title}`).join(" | "));

  // 7. no visit, 3 failed autotests → visit_required → the subscriber picks the time → WFM job
  const ORD2 = "ORD-WFM-VR-1";
  const acc2 = must(await bill.post("/dalacom/v1/accounts", { customer: { name: "Абонент без выезда", phone: "+7 701 555 44 22" }, paymentType: "postpaid", offeringId: "PO-DAL100", techOrderId: ORD2 }), "account2").id;
  const rr = await mcp.call("register_order", { order_id: ORD2, unit_id: "LOC-U-MNS146-005", customer: "Абонент без выезда" });
  const rs = await mcp.call("simulate_activation", { order_id: ORD2, outcome: "failure", reason: "Оптический уровень на ONT −29,4 дБм" });
  ok("7. Без выезда: линия застройщика, автотест не прошёл (симулятор сети)", rr.ok && rs.ok, `${rr.data?.connection_mode}, ${rr.data?.line?.ont_serial ?? ""}`);
  const vr = await waitFor(async () => { const x = (await bill.get(`/dalacom/v1/app/accounts/${acc2}`)).body; return x?.visitRequest?.state === "requested" ? x : undefined; }, 40000);
  ok("   visit_required из шины OSS → в кабинете «нужен визит», абоненту — о задержке (TMF681)", vr && vr.messages?.some((m: any) => /задерживается/.test(m.content)), vr ? `${vr.visitRequest.visitRequest}: ${vr.visitRequest.diagnosis?.metric}` : "нет события");
  const fixSlots = vr ? must(await bill.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: { id: vr.visitRequest.place, role: "installationAddress", "@referredType": "GeographicAddress" }, relatedEntity: [{ id: vr.visitRequest.spec, role: "work", "@referredType": "WorkSpecification" }] }), "fix slots").availableTimeSlot : [];
  const fs0 = fixSlots?.[0];
  ok("   время визита — из WFM по виду работы «Устранение неисправности при подключении» (норматив 1 ч)", fs0 && (Date.parse(fs0.validFor.endDateTime) - Date.parse(fs0.validFor.startDateTime)) === 3600000, fs0 ? `${fs0.validFor.startDateTime}, ${fs0.relatedParty?.[0]?.name}` : "нет");
  const bk = fs0 ? await bill.post(`/dalacom/v1/app/accounts/${acc2}/visit`, { validFor: fs0.validFor }) : { status: 0, body: null };
  const fixWo = bk.body?.workOrder ? (await bill.get(`/tmf-api/workOrderManagement/v4/workOrder/${bk.body.workOrder}`)).body : null;
  ok("   CRM отправила визит в OSS → наряд WFM с диагностикой, зеркало в биллинге", bk.status === 200 && fixWo?.id === bk.body.workOrder, bk.status === 200 ? `${bk.body.workOrder} ${fixWo?.state}, ${bk.body.installer?.name ?? "—"}, ${bk.body.start}` : JSON.stringify(bk.body).slice(0, 200));
  if (process.env.WFM_DEBUG) {
    const feed = async (t: string) => ((await (await fetch(`${TECH}/api/bus/${t}?from=0&limit=500`)).json()) as any).messages ?? [];
    for (const t of ["dalacom.service.inventory", "dalacom.workforce.workorder"]) console.log(t, (await feed(t)).filter((m: any) => JSON.stringify(m).includes(ord) || JSON.stringify(m).includes("ORD-WFM-VR-1")).map((m: any) => m.event?.title).join(", "));
    console.log("oss events", JSON.stringify((await bill.acc360(acc)).ossEvents?.map((e: any) => [e.id, e.action, e.command, e.channel, e.status, e.techOrderId])));
    console.log("acc2 oss", JSON.stringify((await bill.acc360(acc2)).ossEvents?.map((e: any) => [e.id, e.action, e.command, e.channel, e.status, e.techOrderId])));
    console.log("wfm", JSON.stringify((await bill.get("/dalacom/v1/wfm")).body));
  }
  if (process.env.WFM_SHOTS !== "0") ok("8. Экраны приложения инсталлятора сняты в браузере (data/screens/wfm-*.png), без ошибок страницы", !pageErrors.length, pageErrors.slice(0, 3).join("; "));
  await mcp.close();
  tdb.close();
} catch (e: any) {
  ok("ошибка сценария", false, e?.message ?? String(e));
} finally {
  await bill.dispose();
  tech.kill();
}
mkdirSync(join(ROOT, "data"), { recursive: true });
writeFileSync(join(ROOT, "data", "wfm-check.json"), JSON.stringify({ executed: new Date().toISOString(), techDir: TECH_DIR, results }, null, 2));
const nBad = results.filter((r) => !r.ok).length;
console.log(nBad ? `${nBad} шагов не пройдено` : "WFM техучёта ⇄ биллинг: все шаги пройдены");
process.exit(nBad ? 1 : 0);
