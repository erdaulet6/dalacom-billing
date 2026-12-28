/**
 * UI check in a real browser (Edge/Chrome via playwright-core) on an isolated server with demo data:
 *  - every section on a laptop (1440×900) and a phone (390×844): renders, no console errors, no horizontal page scroll
 *  - the brand intro (WebGL): plays, hands over, once per session, Esc skips
 *  - scenarios through the UI: paying off an overdue postpaid account, topping up a restricted prepaid account
 * Screenshots: data/screens/*.png      Requires: npm run build
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { TestServer, ADMIN_PW } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, "..");
if (!existsSync(join(ROOT, "dist", "index.html"))) { console.error("Сначала соберите интерфейс: npm run build"); process.exit(1); }
const OUT = join(ROOT, "data", "screens");
mkdirSync(OUT, { recursive: true });

// as in production: changes only after sign-in (TMF672 rights). The admin's session is put into every page below.
const s = new TestServer({ ACCESS_CONTROL: "on", IDENTITY_STEP_UP: "on" });
await s.start();
const signIn = async (login: string, password: string) => { const r = await s.post("/dalacom/v1/auth/login", { login, password }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return r.body.token as string; };
const ADMIN = await signIn("admin", ADMIN_PW);
{ const r = await s.post("/dalacom/v1/reset", {}, { Authorization: `Bearer ${ADMIN}` }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); }
const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
// WebGL in headless mode runs on the CPU (SwiftShader): the brand intro is WebGL2
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const errors: string[] = [];
let last = "старт";
const ok = (cond: any, name: string, extra = "") => { last = name; console.log(`${cond ? "✓" : "✗"} ${name}${extra ? `  ${extra}` : ""}`); if (!cond) failed++; };

async function page(w: number, h: number, intro = false, session: string | null = ADMIN, lang: string | null = "ru"): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  if (session) await ctx.addInitScript((t) => localStorage.setItem("dalacom-session", t), session);
  if (!intro) await ctx.addInitScript(() => { sessionStorage.setItem("dalacom-intro-v3", "1"); sessionStorage.setItem("dalacom-splash-v3", "1"); });
  if (lang) await ctx.addInitScript((l) => localStorage.setItem("dalacom-lang", l), lang);
  const p = await ctx.newPage();
  p.on("console", (m) => { if (m.type() === "error" && !/EventSource|favicon|ERR_INCOMPLETE_CHUNKED|status of 422/.test(m.text())) errors.push(m.text() + (m.location()?.url ? ` @ ${m.location().url}` : "")); });
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("response", (r) => { if ((r.status() === 404 && !/favicon/.test(r.url())) || r.status() === 401) { let fr = ""; try { fr = r.request().frame().url(); } catch { /* detached */ } errors.push(`${r.status()} ${r.url()} (страница ${p.url()}${fr && fr !== p.url() ? `, фрейм ${fr}` : ""}) после «${last}»`); } });
  return p;
}

const PAGES: [string, string][] = [
  ["overview", "Дебиторская задолженность"], ["accounts", "Лицевые счета"], ["accounts/LS-100002", "Почему нет доступа?"], ["tariffs", "Dalacom 300"], ["tickets", "Обращения клиентов"],
  ["bills", "Неопознанные платежи"], ["bills/INV-202701-000001", "За что начислено"], ["payments", "Зарегистрировать платёж"], ["prepaid", "Операции по балансам"],
  ["oss", "Проверка отказоустойчивости"], ["tmf", "TMF API и соответствие"],
  ["orders", "Реестры выплат"], ["notifications", "Уведомления абонентам"], ["staff", "Матрица прав"],
];

// brand intro (public/brand/dalacom-intro.js, 21.12.2026): after sign-in the logo gathers from fibre lines and flies into the side menu; Esc skips it
{
  const p = await page(1440, 900, true, null);
  const playing = () => p.waitForFunction(() => (window as any).__dalacomPlaying === true, null, { timeout: 8000 }).then(() => true, () => false);
  const stopped = (ms: number) => p.waitForFunction(() => (window as any).__dalacomPlaying === false, null, { timeout: ms }).then(() => true, () => false);
  const enter = async () => { await p.locator("input[name=login]").fill("admin"); await p.locator("input[name=password]").fill(ADMIN_PW); await p.getByRole("button", { name: "Войти" }).click(); };
  await p.goto(`${s.base}/`);
  await enter();
  const on = await playing();
  await p.waitForTimeout(1400);
  await p.screenshot({ path: join(OUT, "00-intro.png") });
  const gone = await stopped(8000) && await p.locator("canvas").count() === 0;
  ok(on && gone && await p.locator(".sb__brand .brand__wm").first().isVisible(), "интро DALACOM после входа: логотип собирается и уходит в меню, консоль открыта");
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  await enter();
  await playing();
  await p.keyboard.press("Escape");
  ok(await stopped(1000), "интро: Esc пропускает");
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  await enter();
  await playing();
  await p.mouse.click(700, 450);
  ok(await stopped(1000) && await p.locator("canvas").count() === 0 && await p.locator(".sb__brand .brand__wm").first().isVisible(), "интро: клик по экрану пропускает — логотип сразу на месте");
  await p.context().close();
}

for (const [label, w, h] of [["laptop", 1440, 900], ["mobile", 390, 844]] as const) {
  const p = await page(w, h);
  for (const [route, text] of PAGES) {
    await p.goto(`${s.base}/#/${route}`, { waitUntil: "networkidle" });
    const visible = await p.locator("main").getByText(text, { exact: false }).first()   // the page itself (on a phone the side menu is folded under its top strip)
      .waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
    await p.waitForTimeout(600);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await p.screenshot({ path: join(OUT, `${label}-${route.replace(/\//g, "_")}.png`), fullPage: label === "laptop" ? false : false });
    ok(visible && overflow <= 1, `${label} #/${route}`, overflow > 1 ? `горизонтальная прокрутка ${overflow}px` : "");
  }
  await p.context().close();
}

// scenario 1: overdue postpaid account paid off in the UI → access restored
{
  const p = await page(1440, 900);
  await p.goto(`${s.base}/#/accounts/LS-100002`, { waitUntil: "networkidle" });
  await p.getByText("Почему нет доступа?").waitFor({ timeout: 8000 });
  ok(await p.getByText("Минимальный доступ (1 Мбит/с + белый список) за просроченный счёт", { exact: false }).isVisible(), "UI: «Почему нет доступа?» — три факта и вывод");
  await p.screenshot({ path: join(OUT, "flow-0-why-no-access.png") });
  await p.getByRole("button", { name: "Оплатить" }).first().click();
  const dlg = p.getByRole("dialog");
  await dlg.locator("select").nth(1).selectOption("INV-202701-000002");
  await dlg.locator("input[inputmode=decimal]").fill("2999.5");
  await p.screenshot({ path: join(OUT, "flow-1-payment-form.png") });
  await dlg.getByRole("button", { name: "Провести платёж" }).click();
  await dlg.getByText("проведён").waitFor({ timeout: 5000 });
  await p.screenshot({ path: join(OUT, "flow-2-payment-done.png") });
  await dlg.getByRole("button", { name: "Готово" }).click();
  await p.waitForTimeout(1500);
  await p.reload({ waitUntil: "networkidle" });
  await p.getByText("Почему доступ открыт?").waitFor({ timeout: 8000 }).catch(() => undefined);
  ok(await p.getByText("Полный доступ", { exact: true }).first().isVisible(), "UI: после оплаты просрочки доступ восстановлен");
  ok(await p.getByText("Почему доступ открыт?").isVisible(), "UI: три шага зелёные — платёж, долг, подтверждение OSS");
  await p.getByRole("tab", { name: /Доступ и (OSS|сеть)/ }).click();
  ok(await p.getByText("Восстановление").first().isVisible(), "UI: событие OSS «Восстановление» в карточке");
  await p.screenshot({ path: join(OUT, "flow-3-access-restored.png") });
  // validation message
  await p.getByRole("button", { name: "Оплатить" }).first().click();
  await p.getByRole("dialog").locator("input[inputmode=decimal]").fill("10.555");
  await p.getByRole("dialog").getByRole("button", { name: "Провести платёж" }).click();
  ok(await p.getByRole("dialog").getByRole("alert").first().waitFor({ state: "visible", timeout: 6000 }).then(() => true, () => false), "UI: понятная ошибка при сумме с 3 знаками");
  await p.context().close();
}

// scenario 3: bank reconciliation in the UI — the lost payment is found and posted
{
  const p = await page(1440, 900);
  await p.goto(`${s.base}/#/payments`, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: "Сверка с банком" }).click();
  await p.getByRole("button", { name: /Загрузить выписку Kaspi/ }).click();
  await p.getByText("нет в биллинге", { exact: true }).first().waitFor({ timeout: 8000 });
  await p.screenshot({ path: join(OUT, "flow-6-reconciliation.png") });
  await p.getByRole("button", { name: "Провести" }).first().click();
  const posted = await p.getByText("проведён при сверке").first().waitFor({ timeout: 8000 }).then(() => true, () => false);
  ok(posted, "UI: сверка с банком — потерянный платёж найден и проведён");
  await p.context().close();
}

// scenario 4: mass billing run with live progress (2 000 fictional subscribers)
{
  const p = await page(1440, 900);
  await p.goto(`${s.base}/#/bills`, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: /\+2 000 абонентов/ }).click();
  await p.getByText(/Добавлено 2000 абонентов/).waitFor({ timeout: 60000 });
  await p.getByRole("button", { name: "Запустить цикл по всем счетам" }).click();
  await p.getByText("идёт расчёт…").waitFor({ timeout: 10000 }).catch(() => undefined);
  await p.waitForTimeout(700);
  await p.screenshot({ path: join(OUT, "flow-7-mass-run-progress.png") });
  const done = await p.getByText(/выставлено: 2/).first().waitFor({ timeout: 240000 }).then(() => true, () => false);
  await p.screenshot({ path: join(OUT, "flow-8-mass-run-done.png") });
  ok(done, "UI: массовый цикл на 2 000+ счетов с прогрессом завершён");
  await p.context().close();
}

/** the app confirms a phone by an SMS code; the demo shows the SMS on screen */
/** 14.12: the subscriber's install code — the demo SMS is shown only in the subscriber's own cabinet (read with the phone's sign-in) */
async function installCodeOf(app: Page, acc: string) {
  // the subscriber's own app session (its sign-in already passed the cabinet's second step) reads the demo SMS
  const tok = await app.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("dalacom-app-token:") && !/:inst$/.test(k)).map((k) => localStorage.getItem(k)).find(Boolean) ?? "");
  const cab = await (await fetch(`${s.base}/dalacom/v1/app/accounts/${acc}`, { headers: { Authorization: `Bearer ${tok}` } })).json() as any;
  return /(\d{6})/.exec(String(cab.installSms?.text ?? ""))?.[1] ?? "";
}
async function smsConfirm(p: any, phone: string) {
  await p.locator("#c-phone").fill(phone);
  await p.getByRole("button", { name: "Получить код" }).click();
  const sms = await p.locator(".smsb__m").innerText({ timeout: 8000 });
  await p.locator("#c-code").fill(sms.match(/\b(\d{4})\b/)?.[1] ?? "");
  return p.locator(".otp__ok").waitFor({ timeout: 8000 }).then(() => true, () => false);
}

// scenario 5: subscriber app (PWA). Branch "no ONT": address → tariff → calendar → order → WFM assigns an installer → the job is in
// the installer app; he cannot come (ill) → another installer gets it at once; the new one goes through the steps → service active.
// Branch "ONT installed": address → QR on the ONT → name/phone → Apple Pay → the line is switched on with no visit.
{
  const p = await page(390, 844);
  await p.goto(`${s.base}/app/`, { waitUntil: "networkidle" });
  await p.screenshot({ path: join(OUT, "app-0-home.png") });
  ok(!(await p.getByText("Я уже абонент").isVisible()), "приложение: на главной нет кнопки «Я уже абонент»");
  ok(await p.locator(".prm__c").count() === 0, "приложение: на главной нет отдельного раздела «Акции» — акция видна в Helper");
  await p.getByRole("button", { name: "Проверить адрес" }).click();
  ok(await p.locator(".cxm__map .dmap").waitFor({ timeout: 3000 }).then(() => true, () => false) && (await p.locator(".cxh__n").innerText()) === "1 из 4", "приложение: заявка начинается с карты села — шаг 1 из 4");
  await p.locator("#addr-q").fill("Победы 12");
  await p.locator(".cxs__l button").first().click();
  ok(await p.getByText("Подключение доступно").waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: дом без ONT — «Подключение доступно», приедет инсталлятор");
  await p.screenshot({ path: join(OUT, "app-0-map.png") });
  await p.getByRole("button", { name: "Выбрать этот дом" }).click();
  ok(await p.locator(".spd__c").count() >= 3 && await p.locator(".cx__dk").isVisible() && await p.locator(".acard", { hasText: "Победы, 12" }).isVisible() && await p.locator(".acard .mm--3d .dmap").waitFor({ timeout: 3000 }).then(() => true, () => false), "приложение: шаг «Ваш тариф» — адрес, дом на карте села и сразу выбор из всех тарифов");
  const cards = (await p.locator(".spd__c").allInnerTexts()).join(" ").replace(/\s/g, "");
  ok(/100Мбит\/с/.test(cards) && /300Мбит\/с/.test(cards) && /500Мбит\/с/.test(cards) && !/₸/.test(cards), "приложение: карточки Dalacom 100 / 300 / 500 — только скорость, без цен");
  // 17.12: the cards come from the catalog (every internet tariff on sale), so a card is picked by its name, not by its place
  const plan = (name: string) => p.locator(".spd__c:not(.spd__c--free)", { hasText: name }).first().click();
  const simsTo = async (n: number) => { for (let k = 0; k < 10; k++) { const cur = Number(/(\d+)/.exec(await p.locator(".simst__v").innerText())?.[1] ?? 0); if (cur === n) return; await p.locator(".simst__b").nth(cur < n ? 1 : 0).click(); } };
  await plan("Dalacom 500");
  await p.locator(".seg4--cards button", { hasText: "3 года" }).click();
  ok((await p.locator(".seg4--cards button.on").innerText()).includes("цена фиксирована") && (await p.locator(".bld__sum").innerText()).includes("500 Мбит/с"), "приложение: Dalacom 500 на 3 года — цена фиксирована, скорость та же 500 Мбит/с (R6)");
  if (!(await p.locator(".tvopt.on").count())) await p.locator(".tvopt").click();
  await simsTo(1);
  await p.waitForTimeout(600);
  // PROMO-001 (TMF671): −50 % на интернет первые 3 месяца — 14 389 − 5 000 = 9 389 ₸ (акционная цена 4 999 ₸ — вниз до тенге, решение 13.12); с 4-го месяца 14 389 ₸
  ok(await p.locator(".bld__p", { hasText: /9\s*389\s*₸/ }).waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: помощник по акции — 4 999 + SIM 2 890 + ТВ+ 1 500 = 9 389 ₸ первые 3 мес");
  ok((await p.locator(".bld__sum").innerText()).replace(/\s/g, "").includes("С4-гомесяца—14389₸"), "приложение: с 4-го месяца — 14 389 ₸");
  ok((await p.locator(".bld__sum").innerText()).replace(/\s/g, "").includes("Первыймесяц—7889₸"), "приложение: первый месяц без ТВ+ и по акции — 7 889 ₸");
  await plan("Dalacom 300");
  await p.locator(".tvopt").click();
  await simsTo(3);
  ok((await p.locator(".bld__sum").innerText()).replace(/\s/g, "").includes("SIM-карты3"), "приложение: помощник — мобильная связь, SIM-карт до 9");
  await simsTo(0);
  ok(await p.locator(".simst__v", { hasText: "Получить SIM-карту" }).isVisible(), "приложение: 0 SIM — «Получить SIM-карту»");
  await p.locator(".tvopt").click();
  ok((await p.locator(".bld__sum").innerText()).includes("Dalacom 300") && await p.locator(".cx__dk", { hasText: "Dalacom 300" }).waitFor({ timeout: 4000 }).then(() => true, () => false), "приложение: помощник собрал Dalacom 300 + ТВ+, тариф и цена — над кнопкой");
  await p.screenshot({ path: join(OUT, "app-1-tariff.png") });
  await p.getByRole("button", { name: /Выбрать время/ }).click();
  await p.locator(".cal__d").first().waitFor({ timeout: 8000 });
  ok(await p.evaluate(() => { const c = document.querySelector(".cal")?.getBoundingClientRect(), ph = document.querySelector(".phone")?.getBoundingClientRect();
    return !!c && !!ph && c.height > 200 && c.top >= ph.top && c.top < ph.top + 340; }), "приложение: календарь визита виден сверху экрана, а не уехал за край");
  await p.locator(".cal__d:not([disabled])").nth(2).click();
  ok(await p.locator(".cal__d:not([disabled])").count() >= 10, "приложение: календарь визита на две недели");
  await p.locator(".slot:not(.slot--off)").first().click();
  ok(await p.locator(".cx__dock .cx__go:not([disabled])").waitFor({ timeout: 8000 }).then(() => true, () => false) && await p.locator(".slot").count() === 3 && await p.locator(".slot.on").count() === 1, "приложение: время выбрано — остались три свободных интервала");
  ok(await p.evaluate(() => { const b = document.querySelector(".cx__dock .cx__go")!.getBoundingClientRect(), ph = document.querySelector(".phone")!.getBoundingClientRect(); return b.top > ph.top && b.bottom <= Math.min(ph.bottom, innerHeight) + 1; }), "приложение: «К оформлению» видна сразу, без прокрутки");
  await p.screenshot({ path: join(OUT, "app-2-visit.png") });
  await p.getByRole("button", { name: "К оформлению" }).click();
  ok((await p.locator(".rv__r").count()) === 3 && (await p.locator(".cxh__n").innerText()) === "4 из 4", "приложение: «Проверьте заявку» — адрес, тариф и время с «Изменить»");
  await p.locator("#c-name").fill("Айдана Тестова");
  ok(await smsConfirm(p, "+7 701 555 44 33"), "приложение: телефон подтверждён SMS-кодом");
  // 13.12: the house picked on the village map is the location — no second «Геопозиция» block, no phone GPS
  ok(await p.locator(".grw, .grw__b").count() === 0 && !(await p.getByText("Геопозиция").count()), "приложение: повторного блока «Геопозиция» нет — дом и координаты взяты с карты села");
  await p.locator(".chk2").last().click();
  await p.getByRole("button", { name: "Оформить заявку" }).click();
  ok(await p.getByText(/Заявка SO-\d+ принята/).waitFor({ timeout: 8000 }).then(() => true, () => false) && await p.locator(".cn__inst .ava").waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: заявка TMF622 принята, инсталлятор назначен автоматически");
  await p.screenshot({ path: join(OUT, "app-3-order.png"), fullPage: true });
  const acc = (await p.locator(".hint").last().innerText()).match(/LS-\d+/)?.[0];
  const first = await p.locator(".cn__inst b").first().innerText();
  // the installer app: the job landed there; he declines (ill) → WFM reassigns
  const all = await (await fetch(`${s.base}/dalacom/v1/app/installers`, { headers: { Authorization: "Bearer demo-app-token" } })).json();
  const i1 = all.find((x: any) => x.name === first)?.id;
  const ia = await page(390, 844);
  await ia.goto(`${s.base}/app/?installer=${i1}`, { waitUntil: "domcontentloaded" });
  // the list (the mockup «Мои наряды») → the job card with the subscriber
  await ia.locator(".jrow").first().waitFor({ timeout: 8000 }).catch(() => undefined);
  await ia.screenshot({ path: join(OUT, "app-8-installer.png") });
  await ia.locator(".jrow").first().click();
  ok(await ia.getByText("Айдана Тестова").first().waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение инсталлятора: заявка пришла назначенному инсталлятору");
  await ia.locator(".job__pass").click();
  await ia.getByText("Заболел").click();
  await ia.getByRole("button", { name: "Передать заявку другому инсталлятору" }).click();
  ok(await ia.locator(".passed").waitFor({ timeout: 8000 }).then(() => true, () => false), "инсталлятор: «Передать заявку — заболел» → заявка передана другому");
  await ia.screenshot({ path: join(OUT, "app-9-declined.png") });
  ok(await p.getByText(/не сможет приехать — заболел/).waitFor({ timeout: 8000 }).then(() => true, () => false) && (await p.locator(".cn__inst b").first().innerText()) !== first, "абонент: видит замену инсталлятора и причину");
  await ia.locator(".passed .lnk").click();
  await ia.locator(".jrow").first().click();
  // step 3 of the prompt: Принять → Выехал → На месте → checklist → test (the demo switch is on: 3 failed attempts + diagnosis) → Исправил → Выполнено
  for (const b of ["Принять", "Выехал", "На месте"]) { await ia.getByRole("button", { name: b, exact: true }).click(); await ia.waitForTimeout(300); }
  // 14.12: без QR порта и подписи; монтаж подтверждает абонент SMS-кодом, проверка услуги запускается сама
  ok(await ia.getByRole("button", { name: "Отправить SMS-код" }).isDisabled() && !(await ia.getByRole("button", { name: "Монтаж готов — проверить услугу" }).count())
    && !(await ia.getByText(/QR порта|Подпись абонента/).count()), "инсталлятор: нет QR порта и подписи; SMS-код — только после остальных пунктов");
  for (let k = 0; k < 4; k++) { await ia.locator("label.ck__i").nth(k).click(); await ia.waitForTimeout(150); }
  ok(await ia.locator(".ck__i--sys input").count() === 0 && !(await ia.locator(".ck__i--sys.on").count()), "инсталлятор: пункты SMS и «Система подтвердила» ставит только система");
  await ia.getByRole("button", { name: "Отправить SMS-код" }).click();
  await ia.locator(".smsc__d").first().waitFor({ timeout: 5000 });
  ok(!/\d{6}/.test(await ia.locator(".smsc").innerText()), "инсталлятор: кода на экране нет — только маска телефона");
  const icode = await installCodeOf(p, acc!);
  ok(/^\d{6}$/.test(icode), "абонент: SMS с кодом подтверждения монтажа пришло в кабинет", icode ? "" : "кода нет в кабинете");
  await ia.locator(".smsc__d").first().fill(icode);
  await ia.getByRole("button", { name: "Подтвердить монтаж" }).click();
  ok(await ia.getByText(/попытка 1 из 3/).waitFor({ timeout: 4000 }).then(() => true, () => false) && await ia.getByRole("button", { name: "Выполнено" }).isDisabled(), "инсталлятор: «Система проверяет услугу · попытка 1 из 3», «Выполнено» заблокирована");
  ok(await ia.getByText("Требуется устранить неисправность · 3 попытки проверки не прошли").waitFor({ timeout: 10000 }).then(() => true, () => false) && /−29,4 дБм/.test(await ia.locator(".st--bad").innerText()), "инсталлятор: 3 попытки не прошли — диагностика: что нарушено, норма, что проверить");
  await ia.getByRole("button", { name: "Повторить проверку" }).click();
  ok(await ia.getByText("Услуга работает — можно уходить").waitFor({ timeout: 8000 }).then(() => true, () => false) && await ia.getByRole("button", { name: "Выполнено" }).isEnabled(), "инсталлятор: «Исправил — повторить тест» → услуга работает, «Выполнено» открылась");
  await ia.getByRole("button", { name: "Выполнено" }).click();
  // the card stays open: the finished job shows the day the internet was switched on, once OSS confirms it
  // 13.12: аванс — после «Выполнено» линия технически готова на 1 Мбит/с, тариф включится после оплаты абонента
  ok(await ia.getByText("Линия готова — тариф включится после оплаты абонента").waitFor({ timeout: 10000 }).then(() => true, () => false),
    "новый инсталлятор прошёл шаги: принять → выехал → на месте → чек-лист → проверка → выполнено; линия готова, тариф — после оплаты");
  await ia.getByRole("button", { name: "Мои наряды" }).click();
  await ia.getByRole("tab", { name: /Выполненные/ }).click();   // a finished job moves to the «Выполненные» tab
  ok(await ia.locator(".jrow .chip2--done").first().isVisible(), "инсталлятор: выполненный наряд — во вкладке «Выполненные»");
  await ia.context().close();
  await p.getByText("Перейти в личный кабинет").click();
  // after the installation the ONT is known: the window to create one's own Wi-Fi opens once (step 3.10 of the prompt) — later here
  if (await p.getByRole("heading", { name: "Создайте свою сеть Wi-Fi" }).waitFor({ timeout: 6000 }).then(() => true, () => false)) await p.getByRole("button", { name: "Позже" }).click();
  // 13.12: после монтажа без оплаты — «Линия готова, оплатите за первый месяц», тариф не включён, долга нет; оплата → тариф
  ok(await p.locator(".cab2 .cst", { hasText: "Линия готова" }).first().waitFor({ timeout: 8000 }).then(() => true, () => false)
    && await p.locator(".cab2 .cst", { hasText: "Линия готова" }).getByRole("button", { name: "Оплатить" }).isVisible(),
    "приложение: после монтажа без оплаты — «Линия готова», коммерческий тариф до оплаты не включён, кнопка «Оплатить»");
  await p.screenshot({ path: join(OUT, "app-4b-line-ready.png") });
  ok(/Акция\s*−50%/.test(await p.locator(".cab2 .cc__promo").innerText().catch(() => "")) && /месяц\s*1\s*из\s*3/.test(await p.locator(".cab2 .cc__promo").innerText().catch(() => ""))
    && (await p.locator(".cab2 .cc__h").first().innerText()).replace(/\s/g, "").includes("3999₸"),
    "приложение: кабинет нового абонента — акция PROMO-001, 3 999 ₸ вместо 7 999 ₸, месяц 1 из 3");
  await p.screenshot({ path: join(OUT, "app-5-active.png"), fullPage: true });
  // the order tracker lives in «Мои заказы» (10.12), not on the cabinet screen
  ok(!(await p.locator(".pm-trk").count()), "приложение: трекер заявки не на главном экране кабинета");
  await p.locator(".pm button, .pm a", { hasText: "Мои заказы" }).first().click();
  ok(await p.locator(".pm-trk").first().waitFor({ timeout: 6000 }).then(() => true, () => false), "приложение: «Мои заказы» — трекер заявки в работе сверху списка");
  await p.waitForTimeout(600);   // the sheet slides in
  await p.screenshot({ path: join(OUT, "app-5b-orders.png") });
  await p.keyboard.press("Escape"); await p.waitForTimeout(300);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 1, "приложение: без горизонтальной прокрутки на 390 px");
  void acc;
  { const accId = await p.evaluate(() => localStorage.getItem("dalacom-app-account"));
    const r = await s.post("/tmf-api/prepayBalanceManagement/v4/topupBalance", { amount: { amount: 20000, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${accId}` }, partyAccount: { id: accId } }, { Authorization: `Bearer ${ADMIN}`, "Idempotency-Key": "5b6f3a10-0000-4000-8000-0000000000aa" });
    if (r.status >= 300) throw new Error(JSON.stringify(r.body)); }
  // no reload: the cabinet follows the account by itself (SSE)
  ok(await p.locator(".cab2 .cst", { hasText: "Линия готова" }).waitFor({ state: "detached", timeout: 12000 }).then(() => true, () => false)
    && await p.locator(".cab2 .ctl__v", { hasText: /Мбит\/с/ }).first().waitFor({ timeout: 8000 }).then(() => true, () => false)
    && !(await p.locator(".cab2 .ctl__v", { hasText: "Минимальная" }).count()) && !(await p.locator(".cab2 .cst", { hasText: "Линия готова" }).count()),
    "приложение: оплата поступила → OSS включила тариф, скорость тарифа в кабинете");
  // branch: ONT preinstalled → QR → Apple Pay → switched on at once
  await p.evaluate(() => localStorage.removeItem("dalacom-app-account"));
  await p.goto(`${s.base}/app/`, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: "Проверить адрес" }).click();
  await p.locator("#addr-q").fill("Атамекен 8а");
  await p.locator(".cxs__l button").first().click();
  ok(await p.getByRole("button", { name: "Быстрое подключение по QR" }).waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: ЖК Атамекен, 8а — ONT уже стоит в каждой квартире, без инсталлятора");
  await p.getByRole("button", { name: "Быстрое подключение по QR" }).click();
  await p.locator(".flats__i").first().waitFor({ timeout: 8000 });
  ok(await p.locator(".ents__e").count() === 1 && await p.locator(".ents__f").count() === 2 && await p.locator(".flats__i").count() === 6, "приложение: ЖК Атамекен, 8а — 6 квартир, 1 подъезд × 2 этажа");
  await p.locator(".flats__i", { has: p.locator("b", { hasText: /^1$/ }) }).click();
  ok(await p.locator(".sticker", { hasText: "DLCM2801" }).waitFor({ timeout: 5000 }).then(() => true, () => false) && await p.locator(".sticker svg.qr").isVisible(), "приложение: наклейка ONT квартиры с QR-кодом (DLCM + код дома 28 + квартира)");
  await p.screenshot({ path: join(OUT, "app-10-qr.png") });
  await p.getByRole("button", { name: "Подключить квартиру 1" }).click();
  ok(await p.locator("#w-pw").count() === 0, "приложение: при подключении по QR пароль Wi-Fi не спрашивается — он с наклейки ONT");
  ok(await p.locator(".spd__c--free").count() === 0 && await p.getByRole("button", { name: /Подключить бесплатно/ }).count() === 0, "приложение: бесплатного тарифа 1 Мбит/с нет (R2) — сразу платный тариф");
  await p.locator(".spd__c:not(.spd__c--free)", { hasText: "Dalacom 300" }).first().click();
  await p.locator("#c-name").fill("Аружан Тестова");
  ok(await smsConfirm(p, "+7 701 555 66 77"), "приложение: SMS-код при подключении по QR");
  await p.locator(".chk2").last().click();
  await p.locator(".b--apple").click();
  await p.screenshot({ path: join(OUT, "app-11-applepay.png") });
  await p.locator(".ap__go").click();
  ok(await p.getByRole("heading", { name: "Интернет подключён!" }).waitFor({ timeout: 15000 }).then(() => true, () => false), "приложение: Apple Pay → ONT включён сразу, без выезда инсталлятора");
  ok(await p.getByRole("button", { name: "Настроить позже" }).isVisible() && !(await p.getByText(/счёт после месяца/).count()), "приложение: успех — «Настроить Wi-Fi →» и ссылка «Настроить позже», без «счёт после месяца» при авансе");
  ok(await p.locator(".act__sum", { hasText: "Следующее списание" }).count() === 1 && await p.locator(".act__sum", { hasText: "Оплачено по" }).count() === 1, "приложение: аванс — «Оплачено по …» и «Следующее списание …» из биллинга");
  await p.screenshot({ path: join(OUT, "app-12-live.png") });
  await p.getByRole("button", { name: "Настроить Wi-Fi →" }).click();
  ok(await p.getByRole("heading", { name: "Настройте свой Wi-Fi" }).waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: экран «Настройте свой Wi-Fi»");
  await p.locator("#wf-pw").fill("Aruzhan2025!");
  await p.locator("#wf-pw2").fill("Aruzhan2024!");
  ok(await p.getByRole("button", { name: "Сохранить настройки" }).isDisabled(), "приложение: пароли не совпадают — сохранить нельзя");
  await p.locator("#wf-pw2").fill("Aruzhan2025!");
  await p.getByRole("button", { name: "Сохранить настройки" }).click();
  ok(await p.getByRole("heading", { name: "Ваш Wi-Fi готов!" }).waitFor({ timeout: 10000 }).then(() => true, () => false), "приложение: Wi-Fi применён только после подтверждения OSS (ACS / TR-069) → «Ваш Wi-Fi готов!»");
  await p.getByRole("button", { name: "Перейти в личный кабинет" }).click();
  await p.locator(".cab2 .cc__h", { hasText: "Мой интернет" }).click();   // Wi-Fi lives in «Мой интернет» (mockup «E»)
  await p.getByRole("button", { name: /Сменить имя и пароль Wi-Fi/ }).click();
  await p.locator("#cw-pw").fill("Aruzhan2026");
  await p.getByRole("button", { name: "Сохранить" }).click();
  ok(await p.getByText(/перезапущен с новым паролем/).waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: после подключения пароль Wi-Fi меняется в кабинете");
  await p.screenshot({ path: join(OUT, "app-13-wifi.png") });
  await p.evaluate(() => localStorage.removeItem("dalacom-app-account"));
  await p.goto(`${s.base}/app/`, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: /Кабинет/ }).click();
  await smsConfirm(p, "+7 777 000 55 05");
  // решение 13.12.2026: номер с подключениями на новом устройстве — второй шаг (здесь 4 цифры ИИН владельца договора)
  ok(await p.getByRole("heading", { name: "Подтвердите, что кабинет ваш" }).waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: новое устройство — SMS недостаточно, второй шаг входа");
  await p.screenshot({ path: join(OUT, "app-5b-stepup.png") });
  await p.getByRole("button", { name: "4 цифры ИИН" }).click();
  await p.locator("#su-v").fill("0789");
  await p.getByRole("button", { name: "Подтвердить" }).click();
  ok(await p.locator(".cab2 .ctl__v", { hasText: "Минимальная" }).first().waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: вход по SMS-коду, предоплата 0 ₸ — минимальный доступ, AI-помощник объясняет");
  await p.screenshot({ path: join(OUT, "app-6-slow.png"), fullPage: true });
  await p.locator(".cab2 .ct__ib").click();   // the bell (mockup «E») opens the notifications
  await p.screenshot({ path: join(OUT, "app-7-inbox.png") });
  await p.context().close();
  const a = await page(1440, 900);
  await a.goto(`${s.base}/#/orders`, { waitUntil: "networkidle" });
  ok(await a.getByText("Айдана Тестова").first().waitFor({ timeout: 8000 }).then(() => true, () => false) && await a.getByText("Исполнен").first().isVisible(), "консоль: заказ из приложения исполнен, инсталлятору начислено");
  await a.screenshot({ path: join(OUT, "flow-6-orders.png"), fullPage: true });
  await a.context().close();
}

// languages: the app starts in Kazakh, without asking for the language; the subscriber can switch it
{
  const p = await page(390, 844, false, null, null);
  await p.goto(`${s.base}/app/`, { waitUntil: "networkidle" });
  ok(await p.getByRole("button", { name: "Мекенжайды тексеру" }).waitFor({ timeout: 8000 }).then(() => true, () => false) && await p.getByText("Басты бет").first().isVisible(), "приложение: первый запуск — сразу по-казахски");
  ok(await p.getByText("Тілді таңдаңыз").count() === 0, "приложение: при открытии язык не спрашивается");
  await p.screenshot({ path: join(OUT, "app-0-kk.png") });
  await p.getByRole("button", { name: "РУС" }).click();
  ok(await p.getByRole("button", { name: "Проверить адрес" }).waitFor({ timeout: 8000 }).then(() => true, () => false), "приложение: переключение ҚАЗ → РУС");
  await p.context().close();
}

// scenario 6: network map of Manshuk (the ВПТС scheme, /map/) → house card → "Подключить этот дом" → the app opens on the tariff step with the address
{
  const p = await page(1440, 900);
  await p.goto(`${s.base}/map/#ADDR-MNS-077`, { waitUntil: "networkidle" });
  ok(await p.getByText("Подключить этот дом").waitFor({ timeout: 8000 }).then(() => true, () => false), "карта Маншук: в карточке дома проверка TMF645 и кнопка подключения");
  ok(await p.locator(".mp__card", { hasText: "50/001(2)/4" }).isVisible(), "карта Маншук: в карточке шкаф по схеме ВПТС");
  ok(await p.locator(".mp__map .dmap--ready .dm__cabs").waitFor({ timeout: 3000 }).then(() => true, () => false) && Number(/(\d+)\s*дом/.exec(await p.locator(".mp__stats").innerText())?.[1] ?? 0) >= 145, "карта Маншук: карта села с сетью (шкафы) — все дома схемы, счётчики в шапке");
  ok(Number(/(\d+)\s*абонент/.exec(await p.locator(".mp__stats").innerText())?.[1] ?? 0) >= 1, "карта Маншук: абоненты на домах схемы посчитаны");
  await p.screenshot({ path: join(OUT, "map-1-house.png") });
  const [app] = await Promise.all([p.context().waitForEvent("page"), p.getByText("Подключить этот дом").click()]);
  await app.setViewportSize({ width: 390, height: 844 });
  ok(await app.locator(".spd__c").first().waitFor({ timeout: 8000 }).then(() => true, () => false) && await app.locator(".acard", { hasText: "Победы, 11" }).isVisible(), "карта → приложение: адрес выбран, сразу «Ваш тариф»");
  await app.screenshot({ path: join(OUT, "map-2-app.png") });
  await p.context().close();
}

// scenario 2: prepaid account restricted for zero balance → top up in the UI → debit → access restored
{
  const p = await page(1440, 900);
  await p.goto(`${s.base}/#/accounts/LS-100004`, { waitUntil: "networkidle" });
  ok(await p.getByText("не хватает на месяц").first().isVisible(), "UI: LS-100004 на минимальном доступе — не хватает на месяц");
  await p.getByRole("button", { name: "Пополнить" }).first().click();
  await p.getByRole("dialog").locator("input[inputmode=decimal]").fill("7500");
  await p.getByRole("dialog").getByRole("button", { name: "Пополнить" }).click();
  await p.waitForTimeout(1200);
  await p.reload({ waitUntil: "networkidle" });
  ok(await p.getByText(/^4\s702(,00)?\s₸$/).first().isVisible(), "UI: баланс 101 + 7 500 − 2 899 (2-й месяц Dalacom 100 по акции, вниз до тенге) = 4 702 ₸ — месяц вперёд в день пополнения");
  ok(await p.getByText("Полный доступ", { exact: true }).first().isVisible(), "UI: полный доступ вернулся после списания");
  await p.screenshot({ path: join(OUT, "flow-4-prepaid-restored.png") });
  await p.goto(`${s.base}/#/prepaid`, { waitUntil: "networkidle" });
  const seen = async (t: string) => p.getByText(t, { exact: true }).first().waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  ok(await seen("Пополнение кошелька") && await seen("Списание за услугу"), "UI: пополнение и списание различаются");
  await p.screenshot({ path: join(OUT, "flow-5-prepaid-ops.png") });
  await p.context().close();
}

// scenario 7: staff sign-in (TMF632 · TMF669 · TMF672): the cashier sees payments, not the billing run; "my rights"; the check
{
  const p = await page(1440, 900, false, null);
  await p.goto(`${s.base}/`, { waitUntil: "networkidle" });
  // 21.12.2026: no demo logins on the sign-in screen — only the login and the password
  const formIn = async (l: string, pw: string) => { await p.locator("input[name=login]").fill(l); await p.locator("input[name=password]").fill(pw); await p.getByRole("button", { name: "Войти" }).click(); };
  ok(await p.locator("form.login__form").waitFor({ timeout: 8000 }).then(() => true, () => false) && await p.locator(".login__card").count() === 0 && !(await p.getByText(/Демо-учётки/).isVisible()), "вход: только логин и пароль, демо-учёток на экране нет");
  await p.screenshot({ path: join(OUT, "staff-0-login.png") });
  await formIn("kassir", "demo");
  await p.getByRole("link", { name: "Личный кабинет" }).waitFor({ timeout: 8000 });
  await p.goto(`${s.base}/#/payments`, { waitUntil: "networkidle" });
  ok(await p.getByRole("button", { name: /Зарегистрировать платёж/ }).isVisible(), "кассир: кнопка «Зарегистрировать платёж» есть");
  await p.goto(`${s.base}/#/bills`, { waitUntil: "networkidle" });
  await p.getByText("Неопознанные платежи").first().waitFor({ timeout: 8000 });
  ok(!(await p.getByRole("button", { name: "Запустить цикл по всем счетам" }).isVisible()), "кассир: кнопки расчётного цикла нет");
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  ok(await p.locator(".prof").getByText("Регистрация и сторно платежей").waitFor({ timeout: 8000 }).then(() => true, () => false), "кассир: «Личный кабинет» — свои права по TMF672 (страница по аватару)");
  await p.screenshot({ path: join(OUT, "staff-1-my-rights.png") });
  // TMF672 action read: the cashier's menu holds only its sections; the masked IIN
  const menu = (await p.locator(".w-nav").textContent()) ?? "";
  ok(/Платежи/.test(menu) && /Лицевые счета/.test(menu) && !/Главная/.test(menu) && !/Пользователи и роли/.test(menu) && !/Заказы и монтаж/.test(menu) && !/OSS/i.test(menu) && !/УТО|ONT|Оборудование/i.test(menu),
    "кассир: в меню только свои разделы (без обзора, заказов, OSS, УТО, сотрудников)");
  await p.goto(`${s.base}/#/staff`, { waitUntil: "networkidle" });
  ok(!(await p.getByText("Матрица прав").isVisible()), "кассир: раздел «Сотрудники и права» не открывается");
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  await formIn("boss-bill", "demo");
  await p.getByRole("link", { name: "Личный кабинет" }).waitFor({ timeout: 8000 });
  const bossMenu = (await p.locator(".w-nav").textContent()) ?? "";
  ok(/Главная/.test(bossMenu) && !/Пользователи и роли/.test(bossMenu) && !/Уведомления/.test(bossMenu), "руководитель: дашборд и отчёты, без сотрудников и уведомлений");
  await p.goto(`${s.base}/#/overview`, { waitUntil: "networkidle" });
  ok(await p.getByRole("heading", { name: "Dashboard", exact: true }).waitFor({ timeout: 8000 }).then(() => true, () => false)
    && await p.locator(".chart svg").first().waitFor({ timeout: 8000 }).then(() => true, () => false)   // the figures come after the heading
    && await p.getByText("Собираемость").isVisible() && await p.getByText("ARPU").isVisible() && await p.locator(".chart svg").count() === 1,
    "руководитель: дашборд — выручка, собираемость, ARPU, график по месяцам");
  await p.screenshot({ path: join(OUT, "dashboard-head.png"), fullPage: true });
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  await formIn("admin", ADMIN_PW);
  await p.getByRole("link", { name: "Личный кабинет" }).waitFor({ timeout: 8000 });
  await p.goto(`${s.base}/#/staff`, { waitUntil: "networkidle" });
  ok(await p.getByText("Матрица прав").first().waitFor({ timeout: 8000 }).then(() => true, () => false), "администратор: матрица прав TMF672 по ролям");
  await p.getByRole("button", { name: "Проверить" }).click();
  ok(await p.getByText(/нельзя · /).waitFor({ timeout: 8000 }).then(() => true, () => false), "TMF672 CheckPermission: кассиру расчётный цикл — нельзя");
  await p.screenshot({ path: join(OUT, "staff-2-staff.png"), fullPage: true });
  // the administrator adds an employee: a temporary password and the text to copy (login + password + site link)
  await p.getByRole("button", { name: "Сотрудник", exact: true }).click();
  const add = p.getByRole("dialog", { name: "Новый сотрудник" });
  await add.getByLabel("Фамилия").fill("Тестова"); await add.getByLabel("Имя").fill("Айым");
  await add.getByLabel("Должность").selectOption({ label: "Кассир" });
  await add.getByRole("button", { name: /Добавить и выдать пароль/ }).click();
  const creds = (await p.locator(".staff__creds").textContent({ timeout: 8000 })) ?? "";
  const temp = /Временный пароль: (\S+)/.exec(creds)?.[1] ?? "";
  ok(/Логин: testova\.a/.test(creds) && temp.length === 10 && creds.includes(`Сайт: ${s.base}/`), "администратор: новый сотрудник — логин, временный пароль и ссылка одним текстом");
  await p.screenshot({ path: join(OUT, "staff-3-new.png") });
  await p.getByRole("button", { name: "Готово" }).click();
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  // the first sign-in with the temporary password asks for an own password, then the console opens
  await formIn("testova.a", temp);
  ok(await p.getByText(/придумайте свой пароль/).waitFor({ timeout: 8000 }).then(() => true, () => false), "временный пароль: сначала смена пароля");
  await p.getByLabel("Временный пароль").fill(temp); await p.getByLabel("Новый пароль", { exact: true }).fill("kassa-2027"); await p.getByLabel("Новый пароль ещё раз").fill("kassa-2027");
  await p.getByRole("button", { name: "Сохранить пароль" }).click();
  ok(await p.getByRole("link", { name: "Личный кабинет" }).waitFor({ timeout: 8000 }).then(() => true, () => false), "после смены пароля открывается консоль");
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  ok(await p.locator("form.login__form").waitFor({ timeout: 8000 }).then(() => true, () => false), "выход: снова экран входа");
  // one portal: demo / demo sees billing, OSS tech accounting and УТО in one menu; the role switcher re-signs in
  await formIn("demo", "demo");
  await p.getByRole("link", { name: "Личный кабинет" }).waitFor({ timeout: 8000 });
  const demoMenu = (await p.locator(".w-nav").textContent()) ?? "";
  ok(/Лицевые счета/.test(demoMenu) && /Диспетчерская/.test(demoMenu) && /Сеть/.test(demoMenu) && !/Мой день/.test(demoMenu) && /Оборудование/.test(demoMenu), "портал demo/demo: биллинг, OSS и УТО в одном меню; «Мой день» инсталлятора — только в его приложении (15.12)");
  await p.goto(`${s.base}/#/uto`, { waitUntil: "networkidle" });
  ok(await p.locator("iframe.tech__f, .tech .empty, .tech").first().waitFor({ timeout: 8000 }).then(() => true, () => false), "портал: раздел УТО открывается внутри сайта (модуль техучёта или честное сообщение)");
  await p.screenshot({ path: join(OUT, "portal-1-uto.png") });
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  await formIn("sklad", "demo");
  await p.waitForFunction(() => /Кладовщик/.test(document.querySelector(".umenu")?.textContent ?? ""), null, { timeout: 8000 });
  const skladMenu = (await p.locator(".w-nav").textContent()) ?? "";
  ok(/Оборудование/.test(skladMenu) && !/Лицевые счета/.test(skladMenu) && !/Диспетчерская/.test(skladMenu) && !/Мой день/.test(skladMenu), "кладовщик видит только УТО");
  await p.getByRole("link", { name: "Личный кабинет" }).click();
  await p.getByRole("button", { name: "Выйти" }).click();
  await p.context().close();
}

// registration without a connection (TMF632 Individual + TMF629 Customer «Prospective») → a cabinet without an account
{
  const p = await page(390, 844);
  await p.goto(`${s.base}/app/?login=1`, { waitUntil: "networkidle" });
  await smsConfirm(p, "+7 708 555 00 11");   // the right code opens the registration form at once (no «confirmed» tick on this screen)
  ok(await p.locator("#r-given").waitFor({ timeout: 8000 }).then(() => true, () => false), "регистрация: новый номер — анкета, а не отказ «нет подключения»");
  await p.locator("#r-given").fill("Тест"); await p.locator("#r-family").fill("Регистрация");
  await p.getByRole("button", { name: "Зарегистрироваться" }).click();
  ok(await p.getByText("Подключения пока нет").waitFor({ timeout: 8000 }).then(() => true, () => false) && (await p.locator(".cab-hi").innerText()).includes("Тест"),
    "регистрация: кабинет без подключения — имя, телефон и «Подключить интернет»");
  const menu = (await p.locator(".pm__i, .pm__out").allInnerTexts()).join("|");
  ok(["Мои заказы", "Мои адреса", "Уведомления", "Настройки уведомлений", "Профиль", "Язык", "Написать в поддержку", "Позвонить", "Документы", "Выйти из профиля"].every((x) => menu.includes(x)), "кабинет: меню — заказы, адреса, уведомления, профиль, язык, поддержка, документы, выход");
  await p.locator(".pm__i", { hasText: "Написать в поддержку" }).click();
  await p.locator("#tt-text").fill("Проверка обращения из автотеста");
  await p.getByRole("button", { name: "Отправить" }).click();
  ok(await p.getByText(/Обращение TT-\d+ принято/).waitFor({ timeout: 8000 }).then(() => true, () => false), "кабинет: обращение в поддержку — TMF621 TroubleTicket принят");
  await p.context().close();
}
await browser.close();await s.dispose();
if (errors.length) { console.log("Ошибки консоли браузера:\n  " + [...new Set(errors)].join("\n  ")); failed++; }
console.log(failed ? `${failed} проверок интерфейса не пройдено` : "Интерфейс OK · скриншоты в data/screens");
process.exit(failed ? 1 : 0);
