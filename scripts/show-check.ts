/**
 * The whole way with REAL phones on the demo stand, on temporary databases (npm run check:show) — every tap goes through the screens:
 *   tech module oss/ (own temp DB) ⇄ billing (OSS_MODE=tech, WFM_MODE=tech, sign-in required, no demo panel) ⇄ my.<domain> and stand.<domain> (scripts/stand.ts)
 *   phone 1 (subscriber) and phone 2 (installer) join the stand by QR / by number; the console and the stand are never reloaded.
 * Order → visit time → installer → router from the warehouse → photos, materials, SMS code → OSS test → done → charges in the billing.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { ADMIN_PW, TestServer } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, ".."), OSS = join(ROOT, "oss"), OUT = join(ROOT, "data", "screens"), D = "/dalacom/v1";
mkdirSync(OUT, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), "dalacom-show-"));
const P0 = Number(process.env.SHOW_PORT ?? 4180), TECH_PORT = P0, MY_PORT = P0 + 1, STAND_PORT = P0 + 2, MY = `http://localhost:${MY_PORT}`, STAND = `http://localhost:${STAND_PORT}`;
const kids: ChildProcess[] = [], errors: string[] = [];
let bad = 0;
const ok = (c: any, text: string, more = "") => { if (!c) bad++; console.log(`${c ? "✓" : "✗"} ${text}${more ? ` — ${more}` : ""}`); return !!c; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => Promise<T>, ms = 15000): Promise<T | undefined> { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await f().catch(() => undefined); if (v) return v; await sleep(80); } return undefined; }
const run = (args: string[], cwd: string, env: Record<string, string>) => { const p = spawn(process.execPath, ["--import", "tsx", ...args], { cwd, env: { ...process.env, NODE_NO_WARNINGS: "1", ...env } as any, stdio: ["ignore", "ignore", "pipe"] }); let e = ""; p.stderr!.on("data", (d) => (e += d)); (p as any).err = () => e; kids.push(p); return p; };

const bill = new TestServer({ OSS_MODE: "tech", WFM_MODE: "tech", TECH_URL: `http://127.0.0.1:${TECH_PORT}`, TECH_POLL_MS: "400", WFM_POLL_MS: "400", ACCESS_CONTROL: "on", DEMO_LOGINS: "off", SMS_DEMO: "on", DEMO_PAYMENTS: "on" });
try {
  const tech = run(["src/api/server.ts"], OSS, { DALACOM_DB: join(dir, "tech.db"), PORT: String(TECH_PORT), DALACOM_TEST_STEP_MS: "1500" });
  if (!await until(async () => (await fetch(`http://127.0.0.1:${TECH_PORT}/api/health`)).ok, 40000)) throw new Error("Техучёт не стартовал: " + (tech as any).err().slice(-800));
  await bill.start();
  const token = (await bill.post(`${D}/auth/login`, { login: "admin", password: ADMIN_PW })).body.token as string, A = { Authorization: `Bearer ${token}` };
  await bill.post(`${D}/reset`, {}, A);
  // SHOW_DATE=2027-02-20 — the simulated business date of the public server, while the tech module lives in the real day
  const today = process.env.SHOW_DATE ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Almaty", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  await bill.post(`${D}/clock`, { date: today, allowPast: true }, A);
  run(["scripts/stand.ts"], ROOT, { STAND_TARGET: bill.base, PORT: String(MY_PORT), STAND_PORT: String(MY_PORT), STAND_HOME: "/app/" });
  run(["scripts/stand.ts"], ROOT, { STAND_TARGET: bill.base, PORT: String(STAND_PORT), STAND_PORT: String(STAND_PORT), STAND_PHONE2: bill.base, STAND_APP: MY });
  await until(async () => (await fetch(`${MY}/app/`)).ok && (await fetch(`${STAND}/`)).ok);
  const st = await fetch(`${MY}${D}/stream`); ok(st.headers.get("x-accel-buffering") === "no", "поток событий через my.: nginx не копит (X-Accel-Buffering: no)"); await st.body?.cancel();

  const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium"].find((x) => x && existsSync(x));
  const br = await chromium.launch({ executablePath: exe, headless: true, args: ["--use-angle=swiftshader"] });
  const page = async (name: string, o: any, init = "ru") => { const c = await br.newContext(o); await c.addInitScript((l) => { try { if (!localStorage.getItem("dalacom-lang")) localStorage.setItem("dalacom-lang", l); } catch { /* */ } }, init); const p = await c.newPage(); p.setDefaultTimeout(12000); p.on("pageerror", (e) => errors.push(`${name}: ${e.message}`)); return p; };
  const phone = { viewport: { width: 393, height: 660 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, geolocation: { latitude: 51.0, longitude: 71.0 }, permissions: ["geolocation"] };
  const stand = await page("стенд", { viewport: { width: 1720, height: 980 } }), sub = await page("абонент", phone), inst = await page("инсталлятор", phone), crm = await page("консоль", { viewport: { width: 1440, height: 900 } });

  // the console: signed in once, never reloaded
  await crm.goto(`${bill.base}/`); await crm.evaluate((t) => localStorage.setItem("dalacom-session", t), token);
  await crm.locator("input").first().fill("admin"); await crm.locator("input[type=password]").fill(ADMIN_PW); await crm.keyboard.press("Enter");
  await crm.getByRole("link", { name: "Личный кабинет" }).waitFor(); await crm.keyboard.press("Escape");
  await crm.evaluate(() => { location.hash = "#/overview"; });
  ok(await crm.getByRole("heading", { name: "Dashboard", exact: true }).waitFor().then(() => true, () => false), "консоль: заголовок «Dashboard»");
  await crm.evaluate(() => { location.hash = "#/accounts"; (window as any).__same = 1; });

  // the stand: two QR codes
  await stand.goto(`${STAND}/`);
  const f1 = stand.frameLocator("iframe").nth(0); await f1.getByRole("button", { name: "Проверить адрес" }).click();
  ok(await stand.locator(".ln--app .sp--completed", { hasText: "Подключить" }).waitFor({ timeout: 9000 }).then(() => true, () => false), "стенд как раньше: два встроенных телефона, шаги идут от нажатий");
  await stand.getByRole("button", { name: "Настоящие телефоны" }).click();
  await stand.locator(".rl .qr").nth(1).waitFor(); await stand.screenshot({ path: join(OUT, "show-1-qr.png") });
  const link = async (i: number) => /QR-код: (.+)$/.exec((await stand.locator(".rl .qr").nth(i).getAttribute("aria-label"))!)![1];
  const [q1, q2] = [await link(0), await link(1)];
  ok(q1.startsWith(`${MY}/app/?stand=`), "стенд: QR ведёт на адрес приложения my.");
  await sub.goto(q1); ok(await sub.getByText("Показать этот экран на стенде?").waitFor().then(() => true, () => false), "телефон абонента: спрашивает согласие");
  ok(await stand.locator(".mir").count() === 0, "до согласия на стенде ничего не видно");
  await sub.screenshot({ path: join(OUT, "show-2-ask.png") });
  await sub.getByRole("button", { name: "Показать", exact: true }).click();
  const m1 = stand.locator(".ph").nth(0).frameLocator(".mir iframe"), m2 = stand.locator(".ph").nth(1).frameLocator(".mir iframe");
  ok(await m1.getByRole("button", { name: "Проверить адрес" }).waitFor().then(() => true, () => false), "стенд: экран абонента виден сразу после «Показать»");

  // the installer signs in on his phone; his number is an installer's work phone of WFM
  const staff = (await bill.get(`${D}/installers`, A)).body.installers.filter((i: any) => i.status === "active" && i.phone);
  const smsIn = async (p: Page, num: string) => {
    const f = p.locator("input[inputmode=tel]").first(); await f.fill(num);
    await p.getByRole("button", { name: /Получить код/ }).click();
    const code = /(\d{4})/.exec(await p.locator(".smsb__m").innerText())![1];
    const c = p.locator("#c-code"); if (!(await c.inputValue().catch(() => code))) await c.fill(code).catch(() => undefined);
    return code;
  };

  // ── the subscriber: address → tariff → time → order, all by taps
  await sub.getByRole("button", { name: "Проверить адрес" }).tap(); await sub.locator("#addr-q").fill("Победы 12"); await sub.locator(".cxs__l button").first().tap();
  await sub.getByRole("button", { name: "Выбрать этот дом" }).tap(); await sub.locator(".spd__c").first().waitFor();
  let t0 = Date.now(); await sub.locator(".spd__c", { hasText: "Dalacom 300" }).first().tap();
  ok(await m1.locator(".spd__c.on", { hasText: "Dalacom 300" }).waitFor({ timeout: 5000 }).then(() => true, () => false), "стенд: выбранный тариф виден на экране абонента", `${Date.now() - t0} мс`);
  await stand.screenshot({ path: join(OUT, "show-3-tariff.png") });
  await sub.getByRole("button", { name: /Выбрать время/ }).tap(); await sub.locator(".cal__d:not([disabled])").first().tap(); await sub.locator(".slot:not(.slot--off)").first().tap();
  await sub.locator(".cx__dock .cx__go:not([disabled])").tap(); await sub.locator("#c-name").fill("Айдана Тестова");
  const num = "+7 701 555 44 33";
  await sub.locator("#c-phone").fill(num); await sub.getByRole("button", { name: /Получить код|код/i }).first().tap();
  const code = /(\d{4})/.exec(await sub.locator(".smsb__m").innerText())![1];
  await sleep(700); const seen = await m1.locator("body").innerHTML(); ok(!seen.includes(code), "SMS-код абонента на стенде скрыт");
  const cc = sub.locator("#c-code"); if (await cc.count()) await cc.fill(code);
  const conf = sub.getByRole("button", { name: /^Подтвердить/ }); if (await conf.count()) await conf.first().tap().catch(() => undefined);
  await sub.locator(".chk2").last().tap(); await sub.getByRole("button", { name: "Оформить заявку" }).tap();
  ok(await sub.getByText(/Заявка SO-\d+ принята/).waitFor().then(() => true, () => false), "абонент: заявка принята");
  const acc = await until(async () => /LS-\d+/.exec(await stand.locator(".cz__who").innerText())?.[0]);
  ok(acc, "стенд: в середине — лицевой счёт этого абонента", acc);
  ok(await crm.getByText("Айдана Тестова").first().waitFor({ timeout: 6000 }).then(() => true, () => false), "консоль: новый лицевой счёт появился сам");
  await crm.screenshot({ path: join(OUT, "show-4-console.png") });
  const who = await until(async () => { const t = (await bill.get(`${D}/accounts/${acc}`, A)).body.orders?.[0]?.installer; return t?.id ? t : undefined; });
  ok(who, "WFM назначил инсталлятора", who?.name);

  // ── the installer: joins by his QR code before the sign-in, signs in by the work phone of the assigned installer
  await inst.goto(q2); await inst.getByRole("button", { name: "Показать", exact: true }).click(); await inst.locator("input[inputmode=tel]").first().waitFor();
  const wp = staff.find((i: any) => i.id === who.id).phone; await smsIn(inst, wp);
  const login = inst.getByRole("button", { name: /^(Войти|Подтвердить)/ }); if (await login.count()) await login.first().click().catch(() => undefined);
  ok(await inst.getByText("Наряды на сегодня").waitFor().then(() => true, () => false), "инсталлятор вошёл по рабочему номеру");
  ok(await m2.getByText("Наряды на сегодня").waitFor().then(() => true, () => false), "стенд: экран инсталлятора виден");
  const row = inst.locator(".jl button, .jl li").first(); ok(await row.waitFor().then(() => true, () => false), "наряд абонента — у инсталлятора"); await row.click();
  await stand.screenshot({ path: join(OUT, "show-5-job.png") });
  // console: the order opened in «Заказы» stays on screen and changes by itself
  const issued = inst.getByRole("button", { name: "Кладовщик выдал ONT" }); if (await issued.waitFor({ timeout: 4000 }).then(() => true, () => false)) await issued.click();
  t0 = Date.now(); await inst.getByRole("button", { name: "Начать работу" }).click(); await inst.getByText("Для закрытия").waitFor();
  const lane = (title: string, state: string, ms = 20000) => stand.locator(`.sp--${state}`, { hasText: title }).first().waitFor({ timeout: ms }).then(() => true, () => false);
  ok(await lane("На месте", "completed"), "стенд: «На месте» в дорожке WFM", `${Date.now() - t0} мс`);
  await inst.getByRole("button", { name: "Подставить номер с наклейки" }).click(); await inst.getByRole("button", { name: /^Записать/ }).click();
  const png = join(dir, "p.png"); writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  for (const n of ["до работ", "после работ"]) { const b = inst.getByRole("button", { name: new RegExp(`Сфотографировать ${n}`) }); await b.waitFor(); const [fc] = await Promise.all([inst.waitForEvent("filechooser"), b.click()]); await fc.setFiles(png); await b.waitFor({ state: "detached" }); }
  const mat = inst.getByRole("button", { name: "Списать материалы" }); if (await mat.count()) { await mat.click(); if (!await mat.waitFor({ state: "detached", timeout: 6000 }).then(() => true, () => false)) ok(false, "материалы списаны", await inst.locator(".err").innerText().catch(() => "")); }
  await inst.getByRole("button", { name: /Отправить (SMS-)?код/ }).click();
  const done1 = sub.getByRole("button", { name: /личный кабинет/i }); if (await done1.count()) await done1.first().tap();
  const six = await until(async () => /(\d{6})/.exec(await sub.locator(".smsb__m").innerText())?.[1], 10000);
  ok(six, "абонент: код подтверждения монтажа пришёл сам");
  // a wrong code: its message is at the top of a long page, the field — at the bottom; the text must come to where the person looks
  if (six) {
    await inst.locator(".smsc__d").first().click(); await inst.keyboard.type(six === "111111" ? "222222" : "111111"); await inst.getByRole("button", { name: /^Подтвердить/ }).click();
    const ntc = inst.locator(".ntc--bad", { hasText: "Неверный код" }); const shown = await ntc.waitFor({ timeout: 5000 }).then(() => true, () => false);
    await inst.bringToFront(); await until(async () => ((await ntc.boundingBox())?.y ?? -1) >= 0, 4000);   // a page in the background holds its animations
    const box = shown ? await ntc.boundingBox() : null, said = shown ? await ntc.innerText() : ""; await inst.screenshot({ path: join(OUT, "show-6-wrong-code.png") });
    ok(box && box.y >= 0 && box.y < 120 && await inst.evaluate(() => scrollY + [...document.querySelectorAll("*")].reduce((m, x) => Math.max(m, x.scrollTop), 0) > 100), "неверный код: сообщение на экране, хотя страница прокручена вниз", said);
    await ntc.click({ timeout: 3000 }).catch(() => undefined);   // it may have gone by itself already
    ok(await inst.getByRole("button", { name: /Отправить ещё раз/ }).count() === 1 && await inst.locator(".smsc__err").innerText() === said.split("\n")[0], "неверный код: у поля — текст и «Отправить ещё раз»", said.split("\n")[1]);
    // the refusal stays with the field: other tabs are clean, and the field of the code is there on return
    await inst.locator("nav.tabbar button", { hasText: "Материалы" }).click(); await inst.getByRole("heading", { name: "Материалы" }).waitFor();
    ok(!(await inst.locator(".ins__body").innerText()).includes("Неверный код"), "на других вкладках ошибки нет");
    await inst.locator("nav.tabbar button", { hasText: "Мой день" }).click(); await inst.locator(".jl button").first().click();
    ok(await inst.locator(".smsc__d").first().waitFor({ timeout: 5000 }).then(() => true, () => false), "вернулся в наряд — поле кода на месте");
  }
  if (six) { await inst.locator(".smsc__d").first().click(); await inst.keyboard.type(six); const v = inst.getByRole("button", { name: /^Подтвердить/ }); if (await v.count()) await v.first().click().catch(() => undefined); }
  ok(await until(async () => (await inst.getByText(/Услуга работает|Требуется устранить/).count()) > 0, 30000), "OSS проверил интернет");
  const again = inst.getByRole("button", { name: "Повторить проверку" }); if (await again.count()) { await stand.screenshot({ path: join(OUT, "show-6-fail.png") }); await again.click(); }
  ok(await inst.getByText(/Услуга работает/).waitFor({ timeout: 30000 }).then(() => true, () => false), "услуга работает — подтвердила система");
  await inst.getByRole("button", { name: "Выполнено", exact: true }).first().click();
  ok(await until(async () => (await bill.get(`${D}/accounts/${acc}`, A)).body.orders?.[0]?.workOrder?.state === "completed" || (await inst.getByText("Наряд выполнен").count()) > 0), "наряд закрыт");
  // prepaid: the test payment in the app, then OSS switches the tariff on
  const a1 = (await bill.get(`${D}/accounts/${acc}`, A)).body; const prepaid = (a1.paymentType ?? a1.account?.payment_type ?? a1.account?.paymentType) === "prepaid";
  await stand.screenshot({ path: join(OUT, "show-7-done.png") }); await sub.screenshot({ path: join(OUT, "show-7-sub.png") });
  if (prepaid) { const pay = sub.getByRole("button", { name: /Оплатить|Пополнить/ }).first(); if (await pay.waitFor({ timeout: 8000 }).then(() => true, () => false)) { await pay.tap(); await sleep(800); await sub.screenshot({ path: join(OUT, "show-8-pay.png") }); const go = sub.locator(".sheet, .ps").getByRole("button", { name: /Оплатить|Kaspi|Pay/ }).first(); if (await go.count()) await go.tap(); } }
  ok(await lane("Услуга активна", "completed", 30000), "стенд: «Услуга активна»");
  ok(await lane("Начисления начаты", "completed", 30000), "стенд: «Начисления начаты»");
  await sleep(1500); await stand.screenshot({ path: join(OUT, "show-9-active.png") }); await sub.screenshot({ path: join(OUT, "show-9-sub.png") });
  await crm.evaluate((a) => { location.hash = `#/accounts/${a}`; }, acc); await sleep(1500); await crm.screenshot({ path: join(OUT, "show-9-console.png") });
  ok(await crm.evaluate(() => (window as any).__same === 1), "консоль ни разу не перезагружалась");

  // ── leave and come back by the number
  await sub.locator(".show__on").tap({ trial: true }); sub.on("dialog", (d) => d.accept()); await sub.locator(".show__on").tap();
  ok(await stand.locator(".ph").nth(0).locator(".rl .qr").waitFor().then(() => true, () => false) && await until(async () => !/LS-\d+/.test(await stand.locator(".cz__who").innerText())), "телефон остановил показ — экрана и счёта на стенде нет");
  await stand.getByLabel("Номер телефона").first().fill(num); await stand.getByRole("button", { name: "Запросить" }).first().click();
  const n1 = await stand.locator(".rl__c b").innerText();
  ok(await sub.locator(".show__code b").waitFor().then(() => true, () => false) && await sub.locator(".show__code b").innerText() === n1, "по номеру: на телефоне то же число", n1);
  await sub.getByRole("button", { name: "Показать", exact: true }).tap();
  ok(await until(async () => (await stand.locator(".cz__who").innerText()).includes(acc!)), "по номеру: телефон снова на стенде, счёт на месте");
  ok(!errors.length, "ошибок на страницах нет", errors.join("; ").slice(0, 400));
  await br.close();
} catch (e: any) { bad++; console.log("✗ остановилось:", String(e?.stack ?? e).slice(0, 900)); }
finally { await bill.stop().catch(() => undefined); for (const k of kids) k.kill(); }
console.log(bad ? `Не прошло: ${bad}` : "Показ с телефонами OK"); process.exit(bad ? 1 : 0);
