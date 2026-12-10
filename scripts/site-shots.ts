/**
 * Screens of the real subscriber app for the public site (public/site/assets/img/screen-*.png),
 * shot at 2x on an isolated server with demo data. The demo-mode bar of the app is hidden on the shots.
 *   npx tsx scripts/site-shots.ts      (needs npm run build)
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { TestServer } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "public", "site", "assets", "img");
mkdirSync(OUT, { recursive: true });
const s = new TestServer();
await s.start();
await s.reset();
const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((p) => p && existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true });
const HIDE = ".demo-bar{display:none!important}";

async function phone(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  return p;
}
const shot = async (p: Page, name: string) => { await p.addStyleTag({ content: HIDE }); await p.waitForTimeout(500); await p.screenshot({ path: join(OUT, name), quality: 86 }); console.log("✓", name); };

try {
  // order flow: address in Manshuk → tariffs → visit slots
  const p = await phone();
  await p.goto(`${s.base}/app/`, { waitUntil: "networkidle" });
  await p.getByText("Подключить интернет").click();
  await p.locator(".search input").fill("Победы 11");
  await p.locator(".opt").first().click();
  await p.getByText("Подключение доступно ·").first().waitFor({ timeout: 8000 }).catch(() => undefined);
  await shot(p, "screen-address.jpg");
  await p.getByText("Подключение доступно — дальше").click();
  await p.locator(".tariff").nth(1).click();
  await shot(p, "screen-tariff.jpg");
  await p.getByRole("button", { name: /Выбрать/ }).click();
  await shot(p, "screen-visit.jpg");
  await p.context().close();

  // cabinet with money on the balance (LS-100008) and on minimal access (LS-100004)
  for (const [tel, name] of [["+7 747 000 88 08", "screen-cabinet.jpg"], ["+7 777 000 55 05", "screen-minimal.jpg"]]) {
    const c = await phone();
    await c.goto(`${s.base}/app/`, { waitUntil: "networkidle" });
    await c.getByText("Я уже абонент").click();
    await c.locator(".in").fill(tel);
    await c.getByRole("button", { name: "Войти" }).click();
    await c.waitForTimeout(1200);
    await shot(c, name);
    if (name === "screen-minimal.jpg") {
      // the same account's notifications: what the subscriber is told about minimal access
      await c.getByRole("button", { name: /Уведомления/ }).click();
      await c.waitForTimeout(600);
      await shot(c, "screen-inbox.jpg");
    }
    await c.context().close();
  }

} finally {
  await browser.close();
  await s.dispose();
}
