/** The sign-in screen's countdown of the SMS code in a browser, on a temporary base (npm run check:countdown). */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { TestServer } from "../tests/helpers.ts";

const OUT = join(import.meta.dirname, "..", "data", "screens"); mkdirSync(OUT, { recursive: true });
let bad = 0;
const ok = (c: any, text: string, more = "") => { if (!c) bad++; console.log(`${c ? "✓" : "✗"} ${text}${more ? ` — ${more}` : ""}`); };
const sec = (t: string) => { const m = /(\d+):(\d\d)/.exec(t); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
const s = new TestServer({ SMS_DEMO: "on", OTP_RESEND_SEC: "9" } as any);
let br: any;
try {
  await s.start();
  const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/chromium"].find((x) => x && existsSync(x));
  br = await chromium.launch({ executablePath: exe, headless: true });
  for (const lang of ["ru", "kk"]) {
    const c = await br.newContext({ viewport: { width: 393, height: 760 }, isMobile: true, hasTouch: true });
    await c.addInitScript((l: string) => { try { localStorage.setItem("dalacom-lang", l); } catch { /* */ } }, lang);
    const p = await c.newPage(); p.setDefaultTimeout(15000); p.on("pageerror", (e: Error) => ok(false, "ошибка страницы", e.message));
    const phone = lang === "ru" ? "+77015550101" : "+77015550102";
    // the code was asked a moment ago from another tab: the server refuses the second one
    const first = await s.post("/dalacom/v1/app/otp", { phone });
    ok(first.body.resendInSec === 9, `${lang}: сервер называет срок нового кода`, JSON.stringify(first.body.resendInSec));
    await p.goto(`${s.base}/app/?login=1`);
    await p.locator("#c-phone").fill(phone); await p.locator(".lg__go").tap();
    await p.locator(".cdw").waitFor();
    const a = sec(await p.locator(".cdw b").innerText()); await p.screenshot({ path: join(OUT, `countdown-${lang}.png`) });
    await p.waitForTimeout(2200); const b = sec(await p.locator(".cdw b").innerText());
    ok(a > b && a - b <= 3, `${lang}: секунды идут сами`, `${a} → ${b}`);
    ok(await p.locator(".lg__go").isDisabled(), `${lang}: кнопка ждёт вместе с отсчётом`);
    await p.locator(".cdw").waitFor({ state: "detached" }); ok(await p.locator(".lg__go").isEnabled(), `${lang}: в ноль плашка ушла, кнопка доступна`);
    await p.locator(".lg__go").tap(); await p.locator("#c-phone").waitFor({ state: "detached" }); ok(true, `${lang}: новый код отправлен`);
    await p.waitForTimeout(500); await p.screenshot({ path: join(OUT, `countdown-code-${lang}.png`) });
    await c.close();
  }
} catch (e) { ok(false, "проверка остановилась", String(e)); } finally { await br?.close(); await s.stop(); }
console.log(bad ? `Ошибок: ${bad}` : "Отсчёт OK"); process.exit(bad ? 1 : 0);
