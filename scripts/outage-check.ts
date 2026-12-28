/**
 * An outage while a person is still connecting, on temporary databases (npm run check:outage): the tech module oss/ ⇄ billing ⇄ the app in a browser.
 * No outage → the house is chosen → the cabinet of that house fails → the card comes by itself on the tariff step and stays up to the order →
 * the message and the card in the cabinet → the dispatcher confirms the restoration → the card goes, the second message comes.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { ADMIN_PW, TestServer } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, ".."), OUT = join(ROOT, "data", "screens"), D = "/dalacom/v1", PORT = Number(process.env.OUTAGE_PORT ?? 4196), TECH = `http://127.0.0.1:${PORT}`;
mkdirSync(OUT, { recursive: true });
let bad = 0;
const ok = (c: any, text: string, more = "") => { if (!c) bad++; console.log(`${c ? "✓" : "✗"} ${text}${more ? ` — ${more}` : ""}`); };
async function until<T>(f: () => Promise<T>, ms = 20000): Promise<T | undefined> { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await f().catch(() => undefined); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return undefined; }

const tech = spawn(process.execPath, ["--import", "tsx", "src/api/server.ts"], { cwd: join(ROOT, "oss"), stdio: "ignore", env: { ...process.env, NODE_NO_WARNINGS: "1", DALACOM_DB: join(mkdtempSync(join(tmpdir(), "dalacom-outage-")), "tech.db"), PORT: String(PORT) } });
const bill = new TestServer({ OSS_MODE: "tech", WFM_MODE: "tech", TECH_URL: TECH, TECH_POLL_MS: "400", WFM_POLL_MS: "400", OUTAGE_POLL_MS: "500", ACCESS_CONTROL: "on", DEMO_LOGINS: "off", SMS_DEMO: "on", DEMO_PAYMENTS: "on" });
let br: any;
try {
  if (!await until(async () => (await fetch(`${TECH}/api/health`)).ok, 40000)) throw new Error("Техучёт не стартовал");
  const login = await fetch(`${TECH}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login: "admin", password: "admin" }) });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const oss = async (path: string, body?: unknown) => (await fetch(`${TECH}/api/oss/${path}`, { method: body ? "POST" : "GET", headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  await bill.start();
  const A = { Authorization: `Bearer ${(await bill.post(`${D}/auth/login`, { login: "admin", password: ADMIN_PW })).body.token}` };
  await bill.post(`${D}/reset`, {}, A);
  await bill.post(`${D}/clock`, { date: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Almaty" }).format(new Date()), allowPast: true }, A);

  const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium"].find((x) => x && existsSync(x));
  br = await chromium.launch({ executablePath: exe, headless: true, args: ["--use-angle=swiftshader"] });
  const c = await br.newContext({ viewport: { width: 393, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await c.addInitScript(() => { try { if (!localStorage.getItem("dalacom-lang")) localStorage.setItem("dalacom-lang", "ru"); } catch { /* */ } });
  const p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e: Error) => ok(false, "ошибка страницы", e.message));
  const card = p.locator(".outage"), shot = (n: string) => p.screenshot({ path: join(OUT, `outage-${n}.png`) });
  const shown = (ms = 15000) => card.waitFor({ timeout: ms }).then(() => true, () => false), gone = () => card.waitFor({ state: "detached", timeout: 20000 }).then(() => true, () => false);

  await p.goto(`${bill.base}/app/`);
  await p.getByRole("button", { name: "Проверить адрес" }).tap(); await p.locator("#addr-q").fill("Победы 12"); await p.locator(".cxs__l button").first().tap();
  const next = p.getByRole("button", { name: "Выбрать этот дом" }); await p.locator(".cxs .b:not([disabled])").waitFor();
  ok(await card.count() === 0, "аварии нет — карточки нет");
  await next.tap(); await p.locator(".spd__c").first().waitFor();

  // the cabinet of this very house fails
  const net = (await (await fetch(`${bill.base}/map/manshuk-vpts.json`)).json()) as any;
  const box = Object.values(net).filter(Array.isArray).flat().find((x: any) => /Победы, д\. 12$/.test(String(x?.name ?? "")) && x.box)?.box as string | undefined;
  if (!box) throw new Error("не найден шкаф дома «Победы, 12» в manshuk-vpts.json");
  let t0 = Date.now(); const sim = await oss("problems/simulate", { scenario: "distribution", target: box });
  if (!sim.problem_id) throw new Error("авария не создана: " + JSON.stringify(sim));
  ok(await shown(), "шаг «Тариф»: предупреждение появилось само, без перезагрузки", `${Date.now() - t0} мс`); await shot("1-tariff");
  await p.getByRole("button", { name: /Выбрать время/ }).tap(); await p.locator(".cal__d:not([disabled])").first().tap(); ok(await card.isVisible(), "шаг «Время»: предупреждение на месте");
  await p.locator(".slot:not(.slot--off)").first().tap(); await p.locator(".cx__dock .cx__go:not([disabled])").tap();
  await p.locator("#c-name").fill("Айдана Тестова"); ok(await card.isVisible(), "шаг «Контакты»: предупреждение на месте"); await shot("2-contacts");
  // the same house from the start: said right on the map sheet
  const q = await c.newPage(); await q.goto(`${bill.base}/app/`); await q.getByRole("button", { name: "Проверить адрес" }).tap(); await q.locator("#addr-q").fill("Победы 12"); await q.locator(".cxs__l button").first().tap();
  ok(await q.locator(".cxs .outage").waitFor({ timeout: 10000 }).then(() => true, () => false), "выбор дома: предупреждение сразу под адресом");
  ok(await q.getByRole("button", { name: "Выбрать этот дом" }).isEnabled(), "оформить заявку по-прежнему можно");
  await q.evaluate(() => document.fonts.ready); await q.waitForTimeout(600); await q.screenshot({ path: join(OUT, "outage-3-address.png") }); await q.close();

  await p.locator("#c-phone").fill("+7 701 555 44 33"); await p.getByRole("button", { name: /Получить код|код/i }).first().tap();
  const code = /(\d{4})/.exec(await p.locator(".smsb__m").innerText())![1]; const cc = p.locator("#c-code"); if (await cc.count()) await cc.fill(code);
  const conf = p.getByRole("button", { name: /^Подтвердить/ }); if (await conf.count()) await conf.first().tap().catch(() => undefined);
  await p.locator(".chk2").last().tap(); await p.getByRole("button", { name: "Оформить заявку" }).tap(); await p.getByText(/Заявка SO-\d+ принята/).waitFor();
  ok(await p.getByText(/Ваша заявка в силе/).first().waitFor().then(() => true, () => false), "заявка принята: «заявка в силе, подключение может задержаться»"); await shot("4-accepted");
  // the visit card: the address under the date; the screen changes its language in place, wholly
  const adr = p.locator(".cn__addr"), say = (l: string) => p.evaluate((x: string) => dispatchEvent(new StorageEvent("storage", { key: "dalacom-lang", newValue: x })), l);
  ok(/Победы.*12/.test(await adr.innerText()) && await p.evaluate(() => { const w = document.querySelector(".cn__when")!.getBoundingClientRect(), x = document.querySelector(".cn__addr")!.getBoundingClientRect(); return x.top >= w.bottom - 1; }), "адрес визита — под датой и временем", await adr.innerText());
  await p.locator(".cn").evaluate((e: Element) => e.scrollIntoView({ block: "center" })); await p.waitForTimeout(400); await shot("7-address-ru");
  await say("kk"); await p.getByText(/өтінімі қабылданды/).waitFor(); const kz = await p.locator(".fin--top").innerText() + await p.locator(".cn").innerText() + await p.locator(".screen .hint").last().innerText();
  ok(!/принята|приедет|начн[её]т|только|когда|Адрес/i.test(kz), "экран «Заявка принята» по-казахски — целиком", kz.replace(/\s+/g, " ").slice(0, 160)); await shot("7-address-kk"); await say("ru"); await p.getByText(/Заявка SO-\d+ принята/).waitFor();
  await p.getByRole("button", { name: "Перейти в личный кабинет" }).tap(); await p.locator(".cab2").first().waitFor(); ok(await shown(), "личный кабинет: предупреждение есть");
  const acc = (await bill.get(`${D}/accounts`, A)).body; const id = (Array.isArray(acc) ? acc : acc.accounts ?? acc.items).find((a: any) => /Айдана/.test(JSON.stringify(a)))?.id;
  const news = async () => (await bill.get(`${D}/app/accounts/${id}`, A)).body.messages.map((m: any) => m.subject as string).filter((s: string) => /Авария|Связь/.test(s));
  ok((await news()).join() === "Авария на линии", "уведомление абоненту — одно", (await news()).join(", "));
  // Kazakh
  await p.evaluate(() => { localStorage.setItem("dalacom-lang", "kk"); }); await p.reload(); await shown(); await p.waitForTimeout(500);
  const kk = await card.innerText(); ok(!/[а-я]* (заявка|авария|линии|сообщим)/i.test(kk), "по-казахски — целиком", kk.replace(/\s+/g, " ")); await shot("5-kk");
  await p.evaluate(() => { localStorage.setItem("dalacom-lang", "ru"); }); await p.reload(); await shown();

  // restored
  t0 = Date.now(); const done = await oss(`problem/${sim.problem_id}/desk`, { action: "cancel", reason: "связь есть, проверено" });
  if (!done.ok) throw new Error("авария не снята: " + JSON.stringify(done));
  ok(await gone(), "связь восстановлена: предупреждение ушло само", `${Date.now() - t0} мс`);
  ok((await until(async () => (await news()).length === 2)) && (await news())[0] === "Связь восстановлена", "и пришло уведомление", (await news()).join(", "));
  await shot("6-after");
} catch (e: any) { ok(false, "прогон прерван", e.message.slice(0, 600)); }
finally { await br?.close(); tech.kill(); await bill.dispose(); }
console.log(bad ? `Ошибок: ${bad}` : "Авария во время подключения OK"); process.exit(bad ? 1 : 0);
