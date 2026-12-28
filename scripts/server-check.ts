/**
 * Rehearsal of the PUBLIC server on temporary databases (npm run check:server). The other checks start the billing by themselves, in
 * a test mode; here it is started by the file Plesk starts (deploy/plesk/crm.mjs: billing + tech module as its child), with its own
 * tokens, sign-in required, the simulated business date — and a BAD LINK between the two systems:
 *   every answer of the event bus that carries messages is lost once on the way (what a restart or a time-out at that second does).
 * Subscriber A pays before the installer comes, B after; on the way the billing is killed and started again, then the tech module.
 * Then the life of the service: outage and its end, hold, the next month without money, top-up, disconnection.
 */
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const ROOT = join(import.meta.dirname, ".."), dir = mkdtempSync(join(tmpdir(), "dalacom-server-")), D = "/dalacom/v1", T = "/tmf-api";
const P = Number(process.env.SERVER_PORT ?? 4230), OSS_PORT = P + 1, LINK = P + 2, B = `http://127.0.0.1:${P}`, O = `http://127.0.0.1:${OSS_PORT}`;
/** SERVER_FRESH=1: the server had lived on the moved date, then got deploy/plesk/base.json — a clean base on the real date; the journey goes on it */
const FRESH = process.env.SERVER_FRESH === "1";
const DATE = FRESH ? new Date(Date.now() + 5 * 36e5).toISOString().slice(0, 10) : process.env.SERVER_DATE ?? "2027-02-23", LOSS = process.env.LINK_LOSS !== "0";
const env: any = { ...process.env, NODE_NO_WARNINGS: "1", PORT: String(P), PUBLIC_URL: B, PLESK_BASE: "old", OSS_PORT: String(OSS_PORT), TECH_URL: `http://127.0.0.1:${LINK}`, DB_FILE: join(dir, "billing.db"), OSS_DB: join(dir, "oss.db"),
  ACCESS_CONTROL: "on", DEMO_LOGINS: "off", SMS_DEMO: "on", DEMO_PAYMENTS: "on", ADMIN_PASSWORD: "rehearsal-admin-1", DALACOM_ADMIN_PASSWORD: "rehearsal-oss-1", DALACOM_DEMO_PASSWORD: "rehearsal-oss-2",
  TECH_TOKEN: "t-billing", TECH_ORDERS_TOKEN: "t-orders", DALACOM_INTEGRATION_TOKENS: JSON.stringify({ "t-billing": "billing", "t-orders": "orders", "t-network": "network" }), OSS_EVENT_TOKEN: "t-event", APP_TOKEN: "t-app", BANK_TOKEN: "t-bank", MCP_TOKEN: "t-mcp",
  DALACOM_TEST_STEP_MS: "800", OTP_RESEND_SEC: "0" };
let bad = 0, app: ChildProcess | undefined, log = "", lost = 0;
const ok = (c: any, text: string, more: any = "") => { if (!c) bad++; console.log(`${c ? "✓" : "✗"} ${text}${more !== "" && more != null ? ` — ${typeof more === "string" ? more : JSON.stringify(more).slice(0, 2600)}` : ""}`); return !!c; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<R>(f: () => Promise<R>, ms = 20000): Promise<R | undefined> { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await f().catch(() => undefined); if (v) return v; await sleep(200); } return undefined; }

/* the bad link: the tech module has answered, the billing never gets it */
const dropped = new Set<string>();
const link = createServer((q, s) => {
  const chunks: Buffer[] = []; q.on("data", (c) => chunks.push(c)); q.on("end", () => {
    const r = request({ host: "127.0.0.1", port: OSS_PORT, path: q.url, method: q.method, headers: { ...q.headers, host: `127.0.0.1:${OSS_PORT}` } }, (a) => {
      const out: Buffer[] = []; a.on("data", (c) => out.push(c)); a.on("end", () => {
        const body = Buffer.concat(out);
        if (LOSS && /^\/api\/bus\//.test(q.url ?? "")) try {
          const j = JSON.parse(String(body)), last = j.messages?.at(-1);
          const key = last ? `${q.url!.split("?")[0]}|${/group=([\w-]+)/.exec(q.url!)?.[1]}|${last.offset}` : "";
          if (key && !dropped.has(key)) { dropped.add(key); lost++; s.destroy(); return; }
        } catch { /* not a feed */ }
        s.writeHead(a.statusCode ?? 502, a.headers); s.end(body);
      });
    });
    r.on("error", () => s.destroy()); r.end(Buffer.concat(chunks));
  });
});

const start = async () => {
  app = spawn(process.execPath, ["deploy/plesk/crm.mjs"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  app.stdout!.on("data", (d) => (log += d)); app.stderr!.on("data", (d) => (log += d));
  return until(async () => (await fetch(`${B}${D}/health`)).ok && (await fetch(`${O}/api/health`)).ok, 60000);
};
const kill = async () => { const p = app!; await new Promise<void>((r) => { p.once("exit", () => r()); p.kill("SIGKILL"); }); };
/** the tech module of THIS rehearsal: by its own port */
const ossPid = () => { try { return process.platform === "win32" ? Number(execFileSync("powershell", ["-NoProfile", "-Command", `(Get-NetTCPConnection -LocalPort ${OSS_PORT} -State Listen -ErrorAction SilentlyContinue).OwningProcess | Select -First 1`]).toString()) : Number(execFileSync("sh", ["-c", `lsof -ti tcp:${OSS_PORT} -sTCP:LISTEN`]).toString().split("\n")[0]); } catch { return 0; } };

type H = Record<string, string>;
const call = async (m: string, path: string, body?: any, h: H = {}, base = B) => { const r = await fetch(base + path, { method: m, headers: { "content-type": m === "PATCH" ? "application/merge-patch+json" : "application/json", ...h }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); let j: any = t; try { j = JSON.parse(t); } catch { /* text */ } return { status: r.status, body: j, headers: r.headers }; };
const must = async (m: string, path: string, body?: any, h: H = {}, base = B) => { const r = await call(m, path, body, h, base); if (r.status >= 300) throw new Error(`${m} ${path}: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`); return r.body; };
const bearer = (t: string): H => ({ Authorization: `Bearer ${t}` });
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

try {
  await new Promise<void>((r) => link.listen(LINK, "127.0.0.1", () => r()));
  const init = spawnSync(process.execPath, ["deploy/plesk/setup.mjs"], { cwd: ROOT, env, encoding: "utf8" });
  if (init.status !== 0) throw new Error("setup: " + init.stdout + init.stderr);
  // the public base is older than this one: its shifts were made for two months and end before the business date — the server prolongs them
  const { DatabaseSync } = await import("node:sqlite"), shifts = (sql: string) => { const db = new DatabaseSync(env.OSS_DB, { timeout: 5000 }); try { return db.prepare(sql).get() as any; } finally { db.close(); } };
  shifts(`DELETE FROM wfm_shifts WHERE start_at > '${new Date(Math.min(Math.max(Date.parse(`${DATE}T00:00:00Z`) - 2 * 864e5, Date.now() + 864e5), Date.now() + 30 * 864e5)).toISOString()}'`);
  ok(await start(), "сервер поднялся файлом запуска Plesk: биллинг и техучёт");
  const last = shifts("SELECT max(start_at) d FROM wfm_shifts WHERE type = 'shift'").d as string;
  ok(Date.parse(last) > Date.now() + 170 * 864e5, "график инсталляторов кончался — техучёт сам продлил его на полгода", last.slice(0, 10));
  let adm = bearer((await must("POST", `${D}/auth/login`, { login: "admin", password: env.ADMIN_PASSWORD })).token);
  if (!FRESH) await must("POST", `${D}/clock`, { date: DATE, allowPast: true }, adm);
  else {
    // what the public server has: the moved date, a subscriber, an employee with an own password, a tariff and a setting of the operator
    const { statSync, existsSync } = await import("node:fs"), { basename, dirname } = await import("node:path");
    await must("POST", `${D}/clock`, { date: "2027-02-23", allowPast: true }, adm);
    const h = bearer((await must("POST", `${D}/app/otp/verify`, await (async () => { const o = await must("POST", `${D}/app/otp`, { phone: "+7 701 555 40 09" }); return { id: o.id, code: /(\d{4,6})/.exec(o.demoSms)![1] }; })())).token); ok(h, "прежняя база: абонент вошёл");
    const sql = (file: string, q: string, write = false) => { const db = new DatabaseSync(file, { timeout: 5000 }); try { return write ? db.prepare(q).run() as any : db.prepare(q).all() as any[]; } finally { db.close(); } };
    await kill(); for (let i = 0; i < 40 && ossPid(); i++) { try { process.kill(ossPid()); } catch { /* gone */ } await sleep(300); }
    sql(env.DB_FILE, "UPDATE staff_member SET phone='+7 700 111 22 33', given_name='Проверка' WHERE login='kassir'", true);
    sql(env.DB_FILE, "UPDATE credential SET (secret_hash, salt) = (SELECT secret_hash, salt FROM credential WHERE login='admin') WHERE login='kassir'", true);
    sql(env.DB_FILE, "INSERT INTO staff_member (login,given_name,family_name,job,created) SELECT 'novyi','Новый','Сотрудник',job,created FROM staff_member WHERE login='kassir'", true);
    sql(env.DB_FILE, "INSERT INTO credential (login,principal_id,kind,secret_hash,salt) SELECT 'novyi','PR-novyi','staff',secret_hash,salt FROM credential WHERE login='admin'", true);
    sql(env.DB_FILE, "UPDATE staff_member SET status='removed' WHERE login='demo'", true); sql(env.DB_FILE, "DELETE FROM credential WHERE login='demo'", true);
    sql(env.DB_FILE, `INSERT INTO res (api,coll,scope,id,body,created,updated,seq) SELECT api,coll,scope,'PO-SVOI',replace(json_set(body,'$.id','PO-SVOI','$.name','Свой тариф','$.validFor.startDateTime','2027-02-20T00:00:00+05:00'),'/PO-DAL100"','/PO-SVOI"'),created,updated,99999 FROM res WHERE id='PO-DAL100' AND coll='/productOffering'`, true);
    sql(env.DB_FILE, "INSERT OR REPLACE INTO settings (key,value) VALUES ('price_notice_days','45')", true);
    const sums = () => { const x: any = {}; for (const t of ["account", "res", "staff_member", "settings", "counters", "journal"]) x[t] = JSON.stringify(sql(env.DB_FILE, `SELECT * FROM ${t}`)).length; return JSON.stringify(x) + JSON.stringify(sql(env.OSS_DB, "SELECT count(*) n, max(start_at) m FROM wfm_shifts")); };
    const was = sums(), oldFiles = [env.DB_FILE, env.OSS_DB]; delete env.PLESK_BASE;
    const t0 = Date.now(); ok(await start(), "перезапуск с чистого листа", `${Math.round((Date.now() - t0) / 100) / 10} с`);
    ok(sums() === was && oldFiles.every((f) => existsSync(f)), "прежние базы на месте и не изменились");
    env.DB_FILE_NEW = join(dirname(env.DB_FILE), basename(env.DB_FILE, ".db") + "-2026-12-28.db"); const OSSNEW = join(dirname(env.OSS_DB), basename(env.OSS_DB, ".db") + "-2026-12-28.db");
    ok(statSync(env.DB_FILE_NEW).size > 0 && basename((await must("GET", "/api/health", undefined, {}, O)).db) === basename(OSSNEW), "биллинг и техучёт — на новых базах");
    const hl = await must("GET", `${D}/health`); ok(hl.businessDate === DATE && !hl.simulated, "дата настоящая", hl.businessDate);
    ok(sql(env.DB_FILE_NEW, "SELECT count(*) n FROM account")[0].n === 0, "абонентов нет");
    adm = bearer((await must("POST", `${D}/auth/login`, { login: "admin", password: env.ADMIN_PASSWORD })).token);
    for (const l of ["kassir", "novyi"]) ok((await call("POST", `${D}/auth/login`, { login: l, password: env.ADMIN_PASSWORD })).status < 300, `сотрудник ${l} входит своим паролем`);
    ok((await call("POST", `${D}/auth/login`, { login: "demo", password: "demo" })).status >= 400, "удалённый сотрудник не вернулся");
    const offers = await must("GET", `${T}/productCatalogManagement/v4/productOffering?limit=200`), own = offers.find((o: any) => o.id === "PO-SVOI");
    ok(own && Date.parse(own.validFor.startDateTime) <= Date.now() && offers.some((o: any) => o.id === "PO-DAL500"), "тарифы перенесены, свой тариф в продаже уже сегодня", own?.validFor);
    ok(sql(env.DB_FILE_NEW, "SELECT value FROM settings WHERE key='price_notice_days'")[0].value === "45", "настройки перенесены");
    await kill(); for (let i = 0; i < 20 && ossPid(); i++) await sleep(300);
    ok(await start() && sums() === was, "второй перезапуск: та же новая база"); adm = bearer((await must("POST", `${D}/auth/login`, { login: "admin", password: env.ADMIN_PASSWORD })).token);
  }
  const c360 = (id: string) => must("GET", `${D}/accounts/${id}`, undefined, adm);

  const sms = async (phone: string) => { const o = await must("POST", `${D}/app/otp`, { phone }); return { id: o.id, code: /(\d{4,6})/.exec(o.demoSms)![1] }; };
  /** address → time → order, by the subscriber's own session */
  const subscriber = async (name: string, phone: string, house: string, offering: string, payment: "prepaid" | "postpaid") => {
    const h = bearer((await must("POST", `${D}/app/otp/verify`, await sms(phone))).token);
    const place = { id: house, role: "installationAddress", "@referredType": "GeographicAddress" }, contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
    const [givenName, familyName] = name.split(" ");
    const ind = await must("POST", `${T}/party/v4/individual`, { givenName, familyName, contactMedium }, h);
    const cust = await must("POST", `${T}/customerManagement/v4/customer`, { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }, h);
    const slots = (await must("POST", `${T}/appointment/v4/searchTimeSlot`, { relatedPlace: place }, h)).availableTimeSlot;
    const apt = await must("POST", `${T}/appointment/v4/appointment`, { validFor: slots[0].validFor, relatedPlace: place, relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }, h);
    const o = await must("POST", `${T}/productOrderingManagement/v4/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
      productOrderItem: [{ id: "1", action: "add", productOffering: { id: offering }, appointment: { id: apt.id }, product: { place: [place], productCharacteristic: [{ name: "paymentType", value: payment }] } }] }, h);
    return { h, acc: o.billingAccount.id as string, phone, house, name };
  };
  type Sub = Awaited<ReturnType<typeof subscriber>>;
  const topup = (s: Sub, v: number) => must("POST", `${T}/prepayBalanceManagement/v4/topupBalance`, { amount: { amount: v, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${s.acc}` }, partyAccount: { id: s.acc } }, { ...s.h, "Idempotency-Key": randomUUID() });
  const cab = (s: Sub) => must("GET", `${D}/app/accounts/${s.acc}`, undefined, s.h);

  /** the installer: every step of the app up to «услуга работает» */
  const install = async (s: Sub) => {
    const trk = (await c360(s.acc)).orders[0], wo = trk.workOrder.id as string, inst = trk.installer.id as string;
    const phone = (await must("GET", `${D}/installers`, undefined, adm)).installers.find((i: any) => i.id === inst).phone;
    const o = await sms(phone); await must("POST", `${D}/app/otp/verify`, o);
    const h = bearer((await must("POST", `${D}/app/login`, { login: phone, otp: o.id })).staff.token);
    const I = `${D}/app/installers/${inst}`, J = `${I}/jobs/${wo}`, job = async () => (await must("GET", I, undefined, h)).jobs.find((j: any) => j.id === wo);
    await call("POST", `${I}/shift`, { action: "start", trigger: "app_open", lat: null, lon: null }, h);
    const iss = await must("POST", `${J}/demo-issue`, {}, h);
    for (const stage of ["accepted", "enRoute", "onSite"]) await must("POST", `${J}/stage`, { stage, lat: 51, lon: 71, accuracyM: 12 }, h);
    await must("POST", `${J}/act`, { action: "start" }, h);
    const j0 = await job(), ont = iss.ont_serial ?? iss.serial ?? j0.wfm?.ont?.serial ?? j0.wfm?.ont ?? j0.ont;
    await must("POST", `${J}/act`, { action: "scan_ont", value: String(ont) }, h);
    for (const kind of ["photo_before", "photo_after"]) { const f = await must("POST", `${J}/file`, { kind, dataUrl: PNG }, h); await must("POST", `${J}/act`, { action: kind, url: f.url }, h); }
    const norm = (await job()).wfm?.norm ?? (await job()).wfm?.spec?.norm; if (norm) await must("POST", `${J}/act`, { action: "materials", items: norm }, h);
    await must("POST", `${J}/confirm-code`, {}, h);
    const code = /(\d{6})/.exec(String((await cab(s)).installSms?.text ?? ""))![1];
    await must("POST", `${J}/confirm-code/verify`, { code }, h);
    const passed = await until(async () => { const j = await job(); if (j.test?.state === "failed") await call("POST", `${J}/test`, {}, h); return j.test?.state === "passed"; }, 40000);
    return { passed, wo, inst, done: () => must("POST", `${J}/stage`, { stage: "done" }, h), job, h };
  };
  const activated = (s: Sub, ms = 45000) => until(async () => { const p = (await c360(s.acc)).products[0]; return p.status === "active" && p.startDate ? p : undefined; }, ms);
  const debits = async (s: Sub) => (await c360(s.acc)).journal.filter((j: any) => /DEBIT|CHARGE/i.test(j.entry)).length;

  // ── A: pays 20 000 before the visit, B: pays after it
  const A = await subscriber("Айгуль Репетиция", "+7 701 555 40 01", "ADDR-MNS-076", "PO-DAL500", "prepaid");
  await topup(A, 20000); ok(A.acc, "абонент A: заявка и 20 000 ₸ до монтажа", A.acc);
  const C = await subscriber("Берик Репетиция", "+7 701 555 40 02", "ADDR-MNS-029", "PO-DAL100", "prepaid"); ok(C.acc, "абонент B: заявка без оплаты", C.acc);

  const a = await install(A); ok(a.passed, "A: монтаж пройден, система подтвердила услугу", `${a.wo}, ${a.inst}`);
  await a.done();
  const pa = await activated(A); ok(pa, "A: тариф включился сам после «Выполнено»", pa?.startDate ?? { product: (await c360(A.acc)).products[0].status, oss: (await c360(A.acc)).ossEvents?.map((e: any) => [e.command, e.status, e.last_error]) });
  const ba = (await cab(A)).balance; ok(await until(async () => JSON.stringify((await cab(A))).includes("9221") || (await debits(A)) > 0, 5000), "A: первый месяц списан", ba ?? "");
  ok(await until(async () => (await a.job())?.wfm?.activation == null || (await a.job()) === undefined || (await c360(A.acc)).orders[0].workOrder.state === "completed"), "A: наряд закрыт, «OSS включает услугу…» не висит");

  // ── the billing is killed right after «Выполнено»
  const b = await install(C); ok(b.passed, "B: монтаж пройден"); await b.done(); await kill();
  ok(await start(), "биллинг убит сразу после «Выполнено» и поднялся снова");
  const waits = await until(async () => { const x = await cab(C); return JSON.stringify(x).includes("techReady") ? x : undefined; }, 40000);
  ok(waits, "B: после перезапуска биллинг знает, что линия готова, и ждёт оплату");
  await topup(C, 20000); ok(await activated(C), "B: оплатил — тариф включился");

  // ── the tech module dies: the launcher brings it back
  const pid = ossPid(); if (pid) process.kill(pid); ok(pid && await until(async () => ossPid() > 0 && ossPid() !== pid && (await fetch(`${O}/api/health`)).ok, 60000), "техучёт упал — поднялся сам");

  // ── an outage at A's house
  const lo = await call("POST", "/api/auth/login", { login: "admin", password: env.DALACOM_ADMIN_PASSWORD }, {}, O), ck: H = { cookie: lo.headers.get("set-cookie")!.split(";")[0] };
  const sim = await must("POST", "/api/oss/problems/simulate", { scenario: "distribution", target: "ORKSPN-MNS-2-4" }, ck, O);
  const says = (path: string, h: H = {}) => until(async () => (await must("GET", path, undefined, h)).active, 30000);
  ok(await says(`${D}/app/addresses/ADDR-MNS-076/outage`), "авария: видна при выборе дома"); ok(!(await must("GET", `${D}/app/addresses/ADDR-MNS-029/outage`)).active, "авария: у чужого дома её нет");
  ok(await says(`${D}/app/accounts/${A.acc}/outage`, A.h), "авария: видна подключённому абоненту A");
  const news = async (s: Sub) => (await cab(s)).messages.map((m: any) => m.subject as string).filter((x: string) => /Авария|восстановлена/.test(x));
  ok((await until(async () => (await news(A)).length > 0, 10000)) && (await news(A)).length === 1, "авария: уведомление одно", await news(A)); ok((await news(C)).length === 0, "авария: B не потревожен");
  await must("POST", `/api/oss/problem/${sim.problem_id}/desk`, { action: "cancel", reason: "проверено" }, ck, O);
  ok(await until(async () => !(await must("GET", `${D}/app/accounts/${A.acc}/outage`, undefined, A.h)).active, 30000), "авария снята — предупреждение ушло"); ok(await until(async () => (await news(A)).length === 2, 15000), "и пришло «Связь восстановлена»", await news(A));

  // ── the life of the service: what the billing decided is what the network does
  const net = async (s: Sub) => { const ord = (await c360(s.acc)).products[0].productCharacteristic.find((c: any) => c.name === "techOrderId").value; const l = await must("GET", `${T}/serviceInventory/v5/service`, undefined, bearer("t-billing"), O);
    const v = l.filter((x: any) => (x.serviceCharacteristic ?? []).some((c: any) => c.name === "orderId" && c.value === ord)).at(-1); return JSON.stringify(v?.serviceCharacteristic ?? v ?? null) + ` state=${v?.state}`; };
  const profile = (s: Sub, re: RegExp, ms = 25000) => until(async () => re.test(await net(s)), ms);
  ok(await profile(A, /BB-500|500M|"500/), "сеть: у A профиль 500", (await net(A)).slice(0, 500));
  await must("POST", `${D}/app/accounts/${A.acc}/hold`, { days: 10, reason: "отпуск" }, A.h); ok(await profile(A, /WELCOME-1M/), "Hold: сеть перешла на 1 Мбит/с");
  await must("POST", `${D}/app/accounts/${A.acc}/hold/end`, {}, A.h); ok(await profile(A, /BB-500|500M/), "Hold снят: сеть вернулась на 500");
  // two months later the money is over → minimal access; the money comes → the tariff
  const d = new Date(`${DATE}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 4); d.setUTCDate(d.getUTCDate() + 1);   // on the charging day itself the billing waits for the money until 23:59
  await must("POST", `${D}/clock`, { date: d.toISOString().slice(0, 10), allowPast: true }, adm);
  ok(await profile(C, /"accessMode","valueType":"string","value":"limited"/, 40000), "деньги кончились: B на минимальном доступе и в биллинге, и в сети", await (async () => { const x = await c360(C.acc); return { today: x.today, balance: x.balance ?? x.wallet, fact: x.accessFact, j: x.journal.slice(0, 14).map((j: any) => `${String(j.at ?? j.created ?? j.business_date).slice(0, 10)} ${j.entry} ${String(j.text).slice(0, 90)}`) }; })());
  await topup(C, 40000); ok(await profile(C, /"accessMode","valueType":"string","value":"full".*BB-100/, 40000), "B пополнил — скорость вернулась");
  await must("POST", `${D}/app/accounts/${C.acc}/disconnect`, { confirm: true, when: "now" }, C.h);
  ok(await until(async () => (await c360(C.acc)).products[0].status === "terminated"), "B отключился в приложении"); ok(await until(async () => /WELCOME-1M|terminated|inactive/.test(await net(C))), "сеть: линия B снята с тарифа", (await net(C)).slice(-60));

  // ── nothing left behind
  const st = await must("GET", `${D}/oss-events`, undefined, adm); const left = st.filter((e: any) => !["confirmed", "cancelled", "superseded"].includes(e.status));
  ok(!left.length, "зависших команд в техучёт нет", left.map((e: any) => `${e.id} ${e.command} ${e.status} ${e.last_error ?? ""}`).join("; "));
  if (LOSS) ok(lost > 0, "связь и правда рвалась", `потеряно ответов: ${lost}`);
  const errs = log.split("\n").filter((l) => /Error|error:|poll:|unhandled/i.test(l)); ok(!errs.length, "в журнале сервера нет ошибок", errs.slice(0, 4).join(" | "));
} catch (e: any) { ok(false, "ошибка сценария", e?.stack?.slice(0, 900) ?? String(e)); console.log(log.slice(-1500)); }
finally {
  if (app && app.exitCode === null) await kill();
  const p = ossPid(); if (p) { try { process.kill(p); } catch { /* gone */ } }
  link.closeAllConnections(); link.close(); await sleep(500);
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
}
console.log(bad ? `Репетиция сервера: ошибок ${bad}` : "Репетиция сервера OK");
process.exit(bad ? 1 : 0);
