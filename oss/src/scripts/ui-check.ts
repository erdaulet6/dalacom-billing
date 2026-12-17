/**
 * UI-проверки дашборда и интро в реальном браузере (Edge/Chrome из системы).
 * Поднимает свой API на :4098 с отдельной базой data/ui-check.db. Требуется собранный дашборд (npm run build).
 *   npm run check:ui          BROWSER_CHANNEL=chrome npm run check:ui
 * Скриншоты сохраняются в docs/screenshots/.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { openDb, ROOT } from '../core/db.ts';
import { resetDemo } from '../core/seed.ts';
import { connectMcp } from './mcp-client.ts';

const PORT = 4098;
const URL = `http://localhost:${PORT}/`;
const DB = resolve(ROOT, 'data/ui-check.db');
const SHOTS = resolve(ROOT, 'docs/screenshots');
mkdirSync(SHOTS, { recursive: true });
if (!existsSync(resolve(ROOT, 'dist/index.html'))) { console.error('Сначала соберите дашборд: npm run build'); process.exit(1); }
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) rmSync(f, { force: true });
{ const db = openDb(DB); resetDemo(db); db.close(); }

const api = spawn(process.execPath, ['--import', 'tsx', resolve(ROOT, 'src/api/server.ts')], {
  cwd: ROOT, env: { ...process.env, DALACOM_DB: DB, PORT: String(PORT), NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise<void>((res, rej) => { const t = setTimeout(() => rej(new Error('API не стартовал')), 20000); api.stdout!.on('data', (d) => { if (String(d).includes('http://localhost')) { clearTimeout(t); res(); } }); });

const loginRes = await fetch(`http://localhost:${PORT}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password: 'admin' }) });
const SESSION = /dl_session=([^;]+)/.exec(loginRes.headers.get('set-cookie') ?? '')?.[1];
if (!SESSION) { console.error('Не удалось войти admin/admin'); process.exit(1); }

let browser: Browser;
const channel = process.env.BROWSER_CHANNEL;
try { browser = await chromium.launch({ channel: channel ?? 'msedge' }); }
catch { browser = await chromium.launch({ channel: channel ?? 'chrome' }); }

const results: Array<{ name: string; ok: boolean }> = [];
// UI_ONLY=<подстрока>[|<подстрока>…] — запустить только проверки, в названии которых есть одна из подстрок (для отладки)
const ONLY = process.env.UI_ONLY?.split('|').filter(Boolean);
async function test(name: string, fn: () => Promise<string | void>) {
  if (ONLY?.length && !ONLY.some((s) => name.includes(s))) return;
  try { const n = await fn(); results.push({ name, ok: true }); console.log(`  \x1b[32m✔\x1b[0m ${name}${n ? `  \x1b[2m${n}\x1b[0m` : ''}`); }
  catch (e) {
    results.push({ name, ok: false }); console.log(`  \x1b[31m✖ ${name}\x1b[0m\n    ${(e as Error).message.split('\n')[0]}`);
    if (ONLY?.length) console.log(`    ${(e as Error).stack?.split('\n').find((l) => l.includes('ui-check.ts'))?.trim() ?? ''}`);   // при отладке — строка проверки
  }
}
function expect(c: unknown, m: string): asserts c { if (!c) throw new Error(m); }

/** Состояние интро на первом кадре — до первой отрисовки. */
const FIRST_FRAME = `
  window.__first = null;
  requestAnimationFrame(() => {
    const el = document.getElementById('dl-intro');
    window.__first = { cls: document.documentElement.classList.contains('dl-intro'), display: el ? getComputedStyle(el).display : 'none',
      before: getComputedStyle(document.documentElement, '::before').backgroundImage };
  });`;
async function newPage(opts: BrowserContextOptions & { lang?: 'ru' | 'kk'; noIntro?: boolean; anon?: boolean } = {}): Promise<Page> {
  const { lang, noIntro, anon, ...ctxOpts } = opts;
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true, ...ctxOpts });
  // По умолчанию пользователь уже вошёл (admin); anon — без входа, для проверок экрана входа
  if (!anon) await ctx.addCookies([{ name: 'dl_session', value: SESSION!, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await ctx.addInitScript(FIRST_FRAME);
  if (lang) await ctx.addInitScript((l) => localStorage.setItem('dalacom-lang', l), lang);
  if (noIntro) await ctx.addInitScript(() => sessionStorage.setItem('dalacom-intro-v2', '1'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('    pageerror:', e.message));
  return page;
}
const first = (p: Page) => p.waitForFunction(() => (window as any).__first).then(() => p.evaluate(() => (window as any).__first));
const introGone = (p: Page, timeout = 4500) => p.waitForSelector('#dl-intro', { state: 'detached', timeout });

console.log('\nDALACOM · UI-проверки (браузер: ' + (channel ?? 'msedge') + ')\n');

/* ── Интро (защищённая часть: index.html не меняется) ── */
await test('Интро (WebGL): фон на первом кадре, село → сигнал → стеклянная лента → D → DALACOM ≈6,5 с, логотип встаёт точно в шапку; повторов в вкладке нет', async () => {
  const p = await newPage();
  await p.addInitScript(() => {
    (window as any).__fly = null;
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames: any, o: any) {
      const a = orig.call(this, frames, o);
      if (this.classList?.contains('dl-brand')) (window as any).__fly = frames[frames.length - 1].transform;
      return a;
    } as any;
  });
  const t0 = Date.now();
  await p.goto(URL);
  const f = await first(p);
  expect(f.cls && f.display === 'flex' && f.before.includes('radial-gradient'), `первый кадр: ${JSON.stringify(f)}`);
  await p.waitForTimeout(1300);
  await p.screenshot({ path: resolve(SHOTS, '00-intro.png') });
  await introGone(p, 10000);
  const dt = Date.now() - t0;
  expect(dt > 5000 && dt < 9000, `интро длилось ${dt} мс`);
  const fly = await p.evaluate(() => (window as any).__fly);
  expect(fly && /translate\(.+\) scale\(/.test(fly), 'нет перелёта логотипа в шапку');
  expect(await p.locator('#brand-mark').isVisible(), 'нет логотипа в шапке');
  await p.reload();
  expect(!(await first(p)).cls, 'интро повторилось после обновления');
  await p.goto(URL + '#/ont/DAL-ONT-003'); await p.waitForSelector('[data-testid=terminal-card]');
  await p.goBack();
  expect(await p.locator('#dl-intro').count() === 0, 'интро после «назад»');
  await p.context().close();
  return `≈${dt} мс; перелёт ${fly}`;
});
await test('Интро пропускается кликом и Esc; фокус — на заголовок', async () => {
  for (const how of ['click', 'esc']) {
    const p = await newPage();
    await p.goto(URL); await p.waitForTimeout(450);
    if (how === 'click') await p.mouse.click(200, 700); else await p.keyboard.press('Escape');
    await introGone(p, 1000);
    expect(await p.evaluate(() => document.activeElement?.id) === 'module-title', `${how}: фокус не на заголовке`);
    await p.context().close();
  }
});
await test('reduced motion и отсутствие Web Animations: рабочий экран сразу; прямая ссылка без интро', async () => {
  const a = await newPage({ reducedMotion: 'reduce' }); await a.goto(URL);
  expect(!(await first(a)).cls, 'интро при reduced motion'); await a.waitForSelector('[data-testid=orders-table]'); await a.context().close();
  const b = await newPage(); await b.addInitScript(() => { (Element.prototype as any).animate = undefined; }); await b.goto(URL);
  expect(!(await first(b)).cls, 'интро без WAAPI'); await b.waitForSelector('[data-testid=orders-table]'); await b.context().close();
  const c = await newPage(); await c.goto(URL + '#/order/ORD-1001');
  expect(!(await first(c)).cls, 'интро на прямой ссылке'); await c.context().close();
});

/* ── Язык, шрифт, навигация, клавиатура ── */
await test('Казахский по умолчанию; ҚАЗ/РУС переключает разделы и очереди, выбор запоминается', async () => {
  const p = await newPage({ noIntro: true });
  await p.goto(URL); await p.waitForSelector('[data-testid=orders-table]');
  expect(await p.evaluate(() => document.documentElement.lang) === 'kk', 'lang != kk');
  expect((await p.locator('[data-nav=main]').textContent())!.includes('Диспетчерлік') && (await p.locator('[data-nav=faults]').textContent())!.includes('Апаттар'), 'меню не на казахском');
  expect((await p.locator('[data-q=attention]').textContent())!.includes('Назар аудару керек'), 'очередь не на казахском');
  await p.screenshot({ path: resolve(SHOTS, '01-dispatch-kk.png') });
  await p.getByRole('button', { name: 'РУС' }).click();
  expect((await p.locator('[data-q=attention]').textContent())!.includes('Требуют внимания'), 'очередь не переключилась');
  await p.reload(); await p.waitForSelector('[data-testid=orders-table]');
  expect(await p.evaluate(() => document.documentElement.lang) === 'ru', 'язык не запомнен');
  await p.context().close();
});
await test('Моноширинный шрифт для ID содержит казахские буквы Ә Ғ Қ Ң Ө Ұ Ү Һ І', async () => {
  const p = await newPage({ noIntro: true });
  await p.goto(URL); await p.waitForSelector('.w-mono');
  const r: any = await p.evaluate(`(async () => {
    const chars = 'ӘҒҚҢӨҰҮҺІәғқңөұүһі';
    await document.fonts.load('400 20px "IBM Plex Mono"', chars);
    const c = document.createElement('canvas').getContext('2d');
    const w = (font, ch) => { c.font = font; return c.measureText(ch).width; };
    const ref = w('20px "IBM Plex Mono"', 'M');
    const widths = [...chars].map((ch) => w('20px "IBM Plex Mono"', ch));
    const fallbackDiff = [...chars].filter((ch) => Math.abs(w('20px "IBM Plex Mono", serif', ch) - w('20px serif', ch)) > 0.01).length;
    return { ref, same: widths.every((x) => Math.abs(x - ref) < 0.01), fallbackDiff, n: chars.length };
  })()`);
  expect(r.same && r.fallbackDiff === r.n, `ширины: ${JSON.stringify(r)}`);
  await p.context().close();
  return `все ${r.n} глифов в IBM Plex Mono, ширина ${r.ref.toFixed(1)} px`;
});
await test('Навигация и URL: 5 разделов, «назад»; управление с клавиатуры', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru' });
  await p.goto(URL); await p.waitForSelector('[data-testid=orders-table]');
  for (const [nav, url, sel] of [['network', '#/network', '[data-testid=ports]'], ['equipment', '#/equipment', '[data-testid=registry]'], ['orders', '#/orders', '[data-testid=order-card]'], ['log', '#/log', '[data-testid=event-log]']] as const) {
    await p.locator(`[data-nav=${nav}]`).click(); await p.waitForSelector(sel);
    expect(p.url().endsWith(url), `${nav}: ${p.url()}`);
  }
  await p.goBack(); await p.waitForSelector('[data-testid=order-card]');
  // Клавиатура: фокус на пункте меню → Enter; Tab до очереди → Enter; Enter по ссылке заказа
  await p.locator('[data-nav=main]').focus(); await p.keyboard.press('Enter'); await p.waitForSelector('[data-testid=orders-table]');
  await p.locator('[data-q=attention]').focus(); await p.keyboard.press('Enter');
  expect(await p.locator('[data-q=attention]').getAttribute('aria-pressed') === 'true', 'очередь не выбрана с клавиатуры');
  await p.locator('tr[data-order="ORD-0802"] a').focus(); await p.keyboard.press('Enter');
  await p.waitForSelector('[data-testid=order-card][data-order="ORD-0802"]');
  await p.context().close();
  return 'Enter по меню, очереди и ссылке заказа';
});

/* ── Сценарии ТЗ ── */
await test('Сценарий 1: Диспетчерская → «Требуют внимания» → ORD-1004 → причина → ответственный блок', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru', viewport: { width: 1366, height: 768 } });
  await p.goto(URL); await p.waitForSelector('[data-testid=orders-table]');
  await p.locator('[data-q=attention]').click();
  const ids = await p.locator('tr[data-order]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-order')));
  expect(ids.includes('ORD-1004'), `в очереди: ${ids}`);
  const row = p.locator('tr[data-order="ORD-1004"]');
  const rowText = await row.innerText();
  expect(rowText.includes('Требуется проверка адреса') && rowText.includes('Техучёт сети'), `строка: ${rowText}`);
  const box = await row.boundingBox();
  expect(box && box.y + box.height <= 768, 'ORD-1004 не виден без прокрутки на 1366×768');
  await p.screenshot({ path: resolve(SHOTS, '01-dispatch-attention-1366.png') });
  await row.click();
  await p.waitForSelector('[data-testid=order-card][data-order="ORD-1004"]');
  const reason = await p.locator('[data-testid=order-reason]').innerText();
  const owner = await p.locator('[data-testid=order-owner]').innerText();
  expect(reason.includes('Требуется проверка адреса') && owner === 'Техучёт сети', `${reason} / ${owner}`);
  await p.context().close();
  return `причина: «${reason.replace(/\s+/g, ' ').slice(0, 60)}…» · ответственный: ${owner}`;
});
await test('Сценарий 2: Атлас → занятый порт 01 → заказ → ONT → история устройства', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru', viewport: { width: 1366, height: 768 } });
  await p.goto(URL + '#/network'); await p.waitForSelector('[data-testid=ports]');
  // Атлас открывается на ЖК ул. Целинная, 2; частный дом ORD-0901 (ул. Независимости, 15) выбирается в списке домов с. Маншук
  await p.locator('[data-testid=house-select-manshuk]').selectOption('LOC-B-MNS-027');
  await p.waitForFunction(() => (document.querySelector('[data-testid=house-select-manshuk]') as HTMLSelectElement | null)?.value === 'LOC-B-MNS-027' && !document.querySelector('[data-testid=house]'));
  await p.locator('[data-port="1"]').click();
  await p.waitForSelector('[data-testid=port-card]');
  expect(p.url().endsWith('#/port/ORKSPN-MNS-1-3-P01'), p.url());
  const card = await p.locator('[data-testid=port-card]').innerText();
  expect(card.includes('Занят') && card.includes('ORD-0901') && card.includes('DAL-ONT-001'), card);
  const last = await p.locator('[data-testid=ports] [data-port]').last().boundingBox(); const pc = await p.locator('[data-testid=port-card]').boundingBox();
  expect(last && pc && last.y + last.height <= 768 && pc.y < 768, 'панель ОРК/карточка не видны без прокрутки на 1366×768');
  await p.screenshot({ path: resolve(SHOTS, '02-atlas-1366.png') });
  await p.locator('[data-testid=port-card] a', { hasText: 'ORD-0901' }).click();
  await p.waitForSelector('[data-testid=order-card][data-order="ORD-0901"]');
  await p.locator('[data-row=ont] a', { hasText: 'DAL-ONT-001' }).click();
  await p.waitForSelector('[data-testid=terminal-card][data-serial="DAL-ONT-001"]');
  const hist = await p.locator('[data-testid=history] li').allInnerTexts();
  expect(hist.length === 3 && hist[0].includes('Оприходован') && hist[2].includes('ОРКСПн 50/001(1)/3 · порт 01'), hist.join(' | '));
  await p.context().close();
  return hist.map((h) => h.split('\n')[1]).join(' → ');
});
await test('Поиск заказа по квартире: «8» → ORD-2102 (кв. 8), Enter открывает заказ', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru' });
  await p.goto(URL + '#/order/ORD-0802'); await p.waitForSelector('[data-testid=order-finder]');
  await p.locator('[data-testid=order-site] .a-pick__btn').click();
  await p.locator('[data-testid=order-site-menu] [data-site=all]').click();
  // кв. 8 (ЖК ул. Целинная, 2) — точное совпадение квартиры выше заказов, у которых «8» только в номере (ORD-08xx)
  await p.locator('[data-testid=order-search]').fill('8');
  await p.waitForSelector('#order-results li[role=option]');
  const first = await p.locator('#order-results li[role=option]').first().innerText();
  expect(first.includes('ORD-2102'), first);
  await p.keyboard.press('Enter');
  await p.waitForSelector('[data-testid=order-card][data-order="ORD-2102"]');
  await p.goto(URL); await p.waitForSelector('[data-testid=orders-table]');
  await p.locator('[data-testid=dispatch-search]').fill('17');
  const rows = await p.locator('tr[data-order]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-order')));
  expect(rows.includes('ORD-2103'), `диспетчерская: ${rows}`);
  await p.context().close();
  return `первый результат: ${first.split(/\s+/).slice(0, 3).join(' ')}`;
});
await test('Экспорт CSV совпадает с выборкой на экране', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru' });
  await p.goto(URL); await p.waitForSelector('[data-testid=orders-table]');
  await p.locator('[data-q=in_progress]').click();
  const screen = await p.locator('tr[data-order]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-order')));
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('[data-testid=export-csv]').click()]);
  const file = await dl.path();
  const lines = readFileSync(file!, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
  const csvIds = lines.slice(1).map((l) => l.split(';')[0]);
  expect(JSON.stringify(csvIds) === JSON.stringify(screen), `CSV ${csvIds} ≠ экран ${screen}`);
  await p.context().close();
  return `${csvIds.length} строк, порядок совпадает`;
});

/* ── Линия без договора (модель застройщика) тоже попадает в «Требуют внимания» ── */
await test('Диспетчерская: красная квартира без договора (ЖК ул. Целинная, 2, кв. 10) — в «Требуют внимания», клик ведёт в атлас к причине', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru' });
  await p.goto(URL); await p.waitForSelector('[data-testid=orders-table]');
  const row = p.locator('tr[data-line="DLCM0210"]');
  expect(await row.count() === 1, 'строки линии DLCM0210 нет в таблице');
  expect(await row.getAttribute('data-queue') === 'attention', 'линия не в «Требуют внимания»');
  const txt = await row.innerText();
  expect(txt.includes('Без договора') && txt.includes('кв. 10') && txt.includes('Сетевой блок'), txt);
  expect(await p.locator('[data-testid=attention-list] [data-line="DLCM0210"]').count() === 1, 'нет в списке «Что требует внимания»');
  // Счётчик «Требуют внимания» включает линию
  const att = Number(await p.locator('[data-q=attention] b').innerText());
  const attRows = await p.locator('tr[data-queue=attention]').count();
  expect(att === attRows, `счётчик ${att} ≠ строк ${attRows}`);
  // Фильтр по дому: при выборе ЖК ул. Целинная, 2 строка остаётся, при ЖК ул. Атамекен, 8а — пропадает
  await p.locator('[data-testid=site-picker] button').first().click();
  await p.locator('[role=option]', { hasText: 'Целинная, 2' }).first().click();
  expect(await row.count() === 1, 'при фильтре «Целинная, 2» строка линии пропала');
  expect(txt.includes('Целинная, 2, под. 2'), `адрес линии: ${txt}`);
  await p.locator('[data-testid=site-picker] button').first().click();
  await p.locator('[role=option]', { hasText: 'Атамекен, 8а' }).first().click();
  expect(await row.count() === 0, 'при фильтре «Атамекен, 8а» видна линия «Целинная, 2»');
  await p.locator('[data-testid=site-picker] button').first().click();
  await p.locator('[role=option]', { hasText: 'Целинная, 2' }).first().click();
  await row.click();
  await p.waitForFunction(() => location.hash === '#/port/ORKSPN-MNS-ZHK2-2-P04', null, { timeout: 5000 });
  await p.waitForSelector('[data-testid=why-red]');
  await p.context().close();
  return `счётчик «Требуют внимания» = ${att}, клик → #/port/ORKSPN-MNS-ZHK2-2-P04 «Почему красное»`;
});

/* ── Живое обновление после MCP ── */
await test('Живое обновление: действия MCP видны в атласе и в заказе без перезагрузки', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru' });
  await p.goto(URL + '#/port/ORKSPN-MNS-1-3-P03'); await p.waitForSelector('[data-testid=port-card]');
  const navs: string[] = [];
  p.on('framenavigated', (f) => { if (f === p.mainFrame() && !f.url().includes('#')) navs.push(f.url()); });
  const freeBefore = await p.locator('.w-jack.st-free').count();
  const m = await connectMcp({ dbFile: DB, name: 'ui-check-agent' });
  try {
    await m.call('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-029' });
    await p.waitForSelector('[data-port="3"][data-state="reserved"]', { timeout: 3000 });
    expect(await p.locator('.w-jack.st-free').count() === freeBefore - 1, 'счётчик свободных не изменился');
    await p.waitForSelector('.toast', { timeout: 2000 });
    await m.call('issue_terminal', { ont_serial: 'DAL-ONT-003', order_id: 'ORD-1001', installer_id: 'INST-01' });
    await m.call('confirm_installation', { order_id: 'ORD-1001', port_id: 'ORKSPN-MNS-1-3-P03', ont_serial: 'DAL-ONT-003' });
    await p.waitForSelector('[data-port="3"][data-state="occupied"]', { timeout: 3000 });
    await p.goto(URL + '#/order/ORD-1001'); await p.waitForSelector('[data-row=service]');
    await m.call('simulate_activation', { order_id: 'ORD-1001', outcome: 'success' });
    await p.waitForSelector('[data-row="service"] .w-tag:has-text("Услуга активна")', { timeout: 3000 });
    expect((await p.locator('[data-testid=service-source]').textContent()) === 'Симулятор', 'источник не «Симулятор»');
    await p.screenshot({ path: resolve(SHOTS, '04-order-activated.png') });
  } finally { await m.close(); }
  expect(navs.length === 0, `перезагрузки: ${navs}`);
  await p.context().close();
  return 'резерв → монтаж → «Услуга активна» (Симулятор), без перезагрузки';
});
await test('Ошибка активации: монтаж состоялся, автотест 3 раза, причина видна, вопрос передаётся инсталлятору (выезд)', async () => {
  const m = await connectMcp({ dbFile: DB, name: 'ui-check-agent-2' });
  try {
    // Частный дом на том же шкафу ОРКСПн 50/001(1)/3 (с. Маншук, д. 9): адрес обследуется, затем обычное подключение — свободный порт 04
    await m.call('confirm_survey', { address_id: 'ADDR-MNS-010' });
    await m.call('register_order', { order_id: 'ORD-1002', address_id: 'ADDR-MNS-010' });
    await m.call('reserve_port', { order_id: 'ORD-1002', address_id: 'ADDR-MNS-010' });
    await m.call('issue_terminal', { ont_serial: 'DAL-ONT-004', order_id: 'ORD-1002', installer_id: 'INST-02' });
    await m.call('confirm_installation', { order_id: 'ORD-1002', port_id: 'ORKSPN-MNS-1-3-P04', ont_serial: 'DAL-ONT-004' });
    const p = await newPage({ noIntro: true, lang: 'ru' });
    await p.goto(URL + '#/order/ORD-1002'); await p.waitForSelector('[data-row="service"]');
    await m.call('simulate_activation', { order_id: 'ORD-1002', outcome: 'failure' });
    // Правило handoff2 (src/scripts/check.ts: test_failed_visit): OSS повторяет активацию и тест 3 раза (демо-пауза 2 с) и только потом
    // ставит «Ошибка активации»; ONT не зарегистрирован на OLT — причина на месте установки, нужен визит инсталлятора
    await p.waitForSelector('[data-row="service"] .w-tag:has-text("Ошибка активации")', { timeout: 15000 });
    expect(await p.locator('[data-row="port"] .w-tag').textContent() === 'Занят', 'порт не «Занят»');
    expect(await p.locator('[data-row="ont"] .w-tag').textContent() === 'Установлен', 'ONT не «Установлен»');
    expect(await p.locator('[data-testid=order-owner]').textContent() === 'Инсталлятор', 'не передано инсталлятору');
    expect((await p.locator('[data-testid=order-reason]').textContent())!.includes('Автотест не пройден 3 раза'), 'нет причины');
    expect((await p.locator('main').innerText()).includes('ONT не зарегистрирован'), 'не видно, что ONT не зарегистрирован на OLT');
    await p.screenshot({ path: resolve(SHOTS, '04-order-failed.png') });
    await p.context().close();
  } finally { await m.close(); }
});

/* ── Мобильная версия ── */
await test('Телефон 390×844: интро той же композиции, тап пропускает; заказ — сначала адрес и следующий шаг; паспорт — серийный номер и место', async () => {
  const mob = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const p = await newPage(mob);
  await p.goto(URL);
  expect((await first(p)).cls, 'интро не показано');
  await p.waitForTimeout(1350);
  const g = await p.locator('#dl-intro .dl-brand').boundingBox();
  expect(g && g.x >= 0 && g.x + g.width <= 390, 'бренд вне экрана');
  await p.screenshot({ path: resolve(SHOTS, '08-mobile-intro.png') });
  await p.touchscreen.tap(195, 600); await introGone(p, 1000);
  expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, 'горизонтальная прокрутка (диспетчерская)');
  await p.goto(URL + '#/order/ORD-0802'); await p.waitForSelector('[data-testid=order-card]');
  const next = await p.locator('[data-testid=order-next]').boundingBox(); const res = await p.locator('[data-row=port]').boundingBox();
  expect(next && res && next.y + next.height <= 844 && next.y < res.y, 'следующий шаг не на первом экране');
  expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, 'горизонтальная прокрутка (заказ)');
  await p.screenshot({ path: resolve(SHOTS, '07-mobile-order.png') });
  await p.goto(URL + '#/ont/DAL-ONT-010'); await p.waitForSelector('[data-testid=terminal-card]');
  const loc = await p.locator('[data-testid=passport-location]').boundingBox();
  expect(loc && loc.y + loc.height <= 844, 'местонахождение не на первом экране');
  await p.context().close();
});

await test('Выбор участка: каждый пункт (дом целиком и подъезд) нажимается и фильтрует список — в Диспетчерской и Заказах, 1366×768', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru', viewport: { width: 1366, height: 768 } });
  await p.goto(URL + '#/'); await p.waitForSelector('[data-testid=orders-table]');
  const open = async (id: string) => { await p.locator(`[data-testid=${id}] .a-pick__btn`).click(); await p.waitForSelector(`[data-testid=${id}-menu]`); };
  // Сначала выбираем дом с коротким списком — так меню выходит за пределы карточки (тот самый баг с обрезкой).
  await open('site-picker');
  await p.locator('[data-testid=site-picker-menu] [data-site^="H:с. Маншук, ул. Целинная, 2"]').click();
  const sites = await (async () => { await open('site-picker'); const v = await p.locator('[data-testid=site-picker-menu] [data-site]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.site!)); await p.keyboard.press('Escape'); return v; })();
  expect(sites.length >= 9, `пунктов в меню: ${sites.length}`);
  let checked = 0;
  for (const s of sites) {
    await open('site-picker');
    const item = p.locator(`[data-testid=site-picker-menu] [data-site="${s}"]`);
    await item.scrollIntoViewIfNeeded();
    // Пункт действительно виден и сверху ничего не перекрывает его.
    const hit = await item.evaluate((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!top && el.contains(top) && r.bottom <= window.innerHeight; });
    expect(hit, `пункт ${s} перекрыт или за экраном`);
    const n = Number(await item.locator('.a-pick__n').innerText());
    await item.click();
    await p.waitForFunction(() => !document.querySelector('[data-testid=site-picker-menu]'));
    await p.locator('.a-stats [data-q=all]').click();
    const rows = await p.locator('[data-testid=orders-table] tbody tr[data-order]').count();
    expect(rows === n, `${s}: в таблице ${rows}, на пункте ${n}`);
    checked++;
  }
  // Заказы: выбор дома открывает первый заказ этого дома, листалка ограничена домом.
  await p.goto(URL + '#/orders'); await p.waitForSelector('[data-testid=order-finder]');
  await open('order-site');
  await p.locator('[data-testid=order-site-menu] [data-site^="H:с. Маншук, ул. Целинная, 2"]').click();
  await p.waitForFunction(() => /ORD-21/.test(location.hash));
  const pager = await p.locator('.a-pager__n').innerText();
  expect(/\/\s*3$/.test(pager.trim()), `листалка: ${pager}`);
  await open('order-site');
  await p.locator('[data-testid=order-site-menu] [data-site=ADDR-MNS-001]').click();
  await p.waitForFunction(() => location.hash.includes('ORD-1004'));
  await p.context().close();
  return `${checked} пунктов: каждый нажат, число строк совпало со счётчиком; в Заказах дом и адрес выбираются`;
});

await test('Вход в систему: без входа — только экран входа и закрытый API; неверный пароль; admin/admin → дашборд; профиль; выход; телефон', async () => {
  // API без сессии закрыт; TMF REST — только с токеном системы (аудит 13.12, приёмочный тест 19: анонимного доступа нет)
  const snap = await fetch(`${URL}api/snapshot`);
  const tmfAnon = await fetch(`${URL}tmf-api/resourceCatalog/v5/resourceSpecification`);
  const tmf = await fetch(`${URL}tmf-api/resourceCatalog/v5/resourceSpecification`, { headers: { Authorization: 'Bearer demo-billing-token' } });
  expect(snap.status === 401 && tmfAnon.status === 401 && tmf.status === 200, `snapshot ${snap.status}, tmf без токена ${tmfAnon.status}, tmf с токеном ${tmf.status}`);
  const p = await newPage({ lang: 'ru', anon: true, viewport: { width: 1366, height: 768 } });
  await p.goto(URL + '#/order/ORD-1001');
  await p.waitForSelector('[data-testid=login-screen]');
  await introGone(p, 6000).catch(() => null);
  expect(await p.locator('.w-nav, [data-testid=orders-table]').count() === 0, 'данные видны без входа');
  // Интро приземлило глобус в логотип формы
  const vis = await p.evaluate(() => getComputedStyle(document.getElementById('brand-mark')!).visibility);
  expect(vis !== 'hidden', 'логотип формы остался скрытым после интро');
  // Кнопка неактивна, пока поля пустые
  expect(await p.locator('[data-testid=login-form] button[type=submit]').isDisabled(), 'кнопка активна при пустых полях');
  await p.fill('[data-testid=login-input]', 'admin'); await p.fill('[data-testid=password-input]', 'wrong');
  await p.keyboard.press('Enter');
  await p.waitForSelector('.lg-err');
  expect((await p.locator('[data-testid=password-input]').inputValue()) === '', 'пароль не очищен после ошибки');
  // Показать / скрыть пароль
  await p.fill('[data-testid=password-input]', 'admin');
  await p.locator('.lg-eye').click();
  expect(await p.locator('[data-testid=password-input]').getAttribute('type') === 'text', 'пароль не показан');
  await p.screenshot({ path: resolve(SHOTS, '09-login.png') });
  await p.locator('[data-testid=login-form] button[type=submit]').click();
  // После входа — та страница, которую открывали
  await p.waitForSelector('[data-testid=order-card][data-order="ORD-1001"]');
  // Профиль со справочником
  await p.locator('[data-nav=profile]').click(); await p.waitForSelector('[data-testid=profile-card]');
  const secs = await p.locator('[data-section]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.section));
  expect(secs.join(',') === 'gpon,line,ports,roles,project,tools,v2,developer,flow,tr069', secs.join(','));
  const txt = await p.locator('main').innerText();
  for (const w of ['Gigabit-capable Passive Optical Network', 'OLT — Optical Line Terminal', 'MVP — Minimum Viable Product', 'Model Context Protocol', 'Transactional outbox']) expect(txt.includes(w), `нет «${w}»`);
  // Поиск: «ОРК» → термин из справочника + реальные коробки с местом и свободными портами
  await p.fill('[data-testid=handbook-search-input]', 'ОРК');
  await p.waitForSelector('[data-testid=hs-live]'); await p.waitForSelector('[data-testid=hs-terms]');
  const liveTxt = await p.locator('[data-testid=hs-live]').innerText();
  const termTxt = await p.locator('[data-testid=hs-terms]').innerText();
  expect(liveTxt.includes('ОРК 50/0/01') && liveTxt.includes('Акимат / полиция АТС50') && /Свободно \d+ из \d+/.test(liveTxt), liveTxt.slice(0, 200));
  expect(termTxt.includes('оптическая распределительная коробка'), termTxt.slice(0, 200));
  await p.locator('[data-testid=hs-terms] .h-hit').first().click(); await p.waitForTimeout(800);
  expect(await p.locator('.h-flash').count() > 0, 'термин не подсвечен');
  await p.fill('[data-testid=handbook-search-input]', 'ork-mns-0-04');
  await p.waitForFunction(() => document.querySelector('[data-testid=hs-live]')?.textContent?.includes('ОРК 50/0/04'), null, { timeout: 3000 });
  await p.fill('[data-testid=handbook-search-input]', 'DAL-ONT-003');
  await p.waitForFunction(() => document.querySelector('[data-testid=hs-live]')?.textContent?.includes('DAL-ONT-003'), null, { timeout: 3000 });
  await p.screenshot({ path: resolve(SHOTS, '12-handbook-search.png') });
  await p.fill('[data-testid=handbook-search-input]', '');
  await p.locator('.h-toc button', { hasText: '6. Команды MCP' }).click();
  await p.waitForFunction(() => { const r = document.getElementById('h-tools')?.getBoundingClientRect(); return !!r && r.top < 400 && r.top > 0; }, null, { timeout: 5000 }).catch(() => null);
  const tools = await p.locator('#h-tools').boundingBox();
  expect(tools && tools.y < 400, `раздел 6 не в зоне видимости: y=${tools?.y}`);
  await p.screenshot({ path: resolve(SHOTS, '10-profile.png') });
  // Сессия переживает перезагрузку; выход возвращает на экран входа
  await p.reload(); await p.waitForSelector('[data-testid=profile-card]');
  await p.locator('[data-testid=logout]').click();
  await p.waitForSelector('[data-testid=login-screen]');
  await p.reload(); await p.waitForSelector('[data-testid=login-screen]');
  await p.context().close();
  // Телефон: форма на весь экран, без прокрутки вбок
  const m = await newPage({ noIntro: true, lang: 'ru', anon: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await m.goto(URL); await m.waitForSelector('[data-testid=login-form]');
  const f = await m.locator('[data-testid=login-form]').boundingBox();
  expect(f && f.x >= 0 && f.x + f.width <= 390, 'форма шире экрана');
  await m.fill('[data-testid=login-input]', 'admin'); await m.fill('[data-testid=password-input]', 'admin'); await m.keyboard.press('Enter');
  await m.waitForSelector('[data-testid=orders-table]');
  expect(await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, 'горизонтальная прокрутка');
  await m.context().close();
  return 'API закрыт без входа (401), TMF — только с токеном системы; неверный пароль → ошибка; admin/admin → открытая страница; профиль; выход; телефон';
});

await test('Пульт демо: без входа его нет; admin проходит сценарии кнопкой через MCP, экран обновляется, сброс возвращает данные', async () => {
  const anon = await newPage({ noIntro: true, lang: 'ru', anon: true });
  await anon.goto(URL + '#/'); await anon.waitForSelector('[data-testid=login-screen]');
  expect(await anon.locator('[data-testid=pult-toggle]').count() === 0, 'пульт виден без входа');
  await anon.context().close();
  const p = await newPage({ noIntro: true, lang: 'ru', viewport: { width: 1366, height: 768 } });
  // Диспетчерская: «Что требует внимания» — дом, квартира, проблема, кто решает
  await p.goto(URL + '#/'); await p.waitForSelector('[data-testid=attention-list]');
  const att = await p.locator('[data-testid=attention-list]').innerText();
  expect(att.includes('ул. Атамекен') && att.includes('с. Маншук, д. 2') && att.includes('кв. 10') && att.includes('Сетевой блок'), att.slice(0, 300));
  const order = await p.locator('.a-flow > button').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.q));
  expect(order.join(',') === 'all,in_progress,done,attention', `порядок карточек: ${order}`);
  await p.goto(URL + '#/order/ORD-1001'); await p.waitForSelector('[data-testid=order-card]');
  await p.locator('[data-testid=pult-toggle]').click(); await p.waitForSelector('[data-testid=pult-next]');
  const place = await p.locator('[data-testid=pult-place]').innerText();
  // Частный дом ORD-1001 (с. Маншук, ул. Атамекен, д. 12) — без квартир, ONT ставится в доме
  expect(place.includes('ул. Атамекен, д. 12') && place.includes('ORD-1001'), place);
  // Прошлые проверки уже меняли ORD-1001 — пульт обязан предупредить; сброс убирает предупреждение
  await p.waitForSelector('[data-testid=pult-stale]');
  await p.locator('[data-testid=pult-reset]').click(); await p.locator('[data-testid=pult-reset-confirm]').click();
  await p.waitForFunction(() => !document.querySelector('[data-testid=pult-stale]'), null, { timeout: 15000 });
  // Обычное подключение: 6 шагов; после каждого пульт открывает нужный экран
  // Сброс пульта = resetDemo({ prune: true }) (решение 14.12): дубль ORD-0902 удалён, порт 02 свободен, DAL-ONT-002 — первый на складе
  const views = ['#/port/ORKSPN-MNS-1-3-P01', '#/port/ORKSPN-MNS-1-3-P02', '#/ont/DAL-ONT-002', '#/port/ORKSPN-MNS-1-3-P02', '#/order/ORD-1001', '#/ont/DAL-ONT-002'];
  // Каждый шаг выполняет своя роль со своими правами
  const who = ['Модуль заказов', 'Модуль заказов', 'Склад УТО', 'Инсталлятор', 'Сетевой блок', 'Модуль заказов'];
  const chips = await p.locator('[data-testid=pult-who]').allInnerTexts();
  expect(chips.length === 6 && chips.every((c, i) => c.includes(who[i])), `роли шагов: ${chips.join(' | ')}`);
  await p.locator('[data-testid=pult-roles-btn]').click();
  const rows = await p.locator('[data-testid=pult-roles] tr').count();
  expect(rows === 11, `в таблице прав ${rows} ролей, ожидалось 11 (с руководителем полевой службы и менеджером CRM)`);
  await p.screenshot({ path: 'docs/screenshots/pult-roles.png' });
  await p.locator('[data-testid=pult-roles-btn]').click();
  for (let i = 1; i <= 6; i++) {
    await p.locator('[data-testid=pult-next]').click();
    await p.waitForFunction((n) => document.querySelector('[data-scenario=classic] small')?.textContent === `${n}/6`, i, { timeout: 30000 });
    await p.waitForFunction((h) => location.hash === h, views[i - 1], { timeout: 5000 });
    const r = await p.locator('[data-testid=pult-result]').innerText();
    expect(!/Не получилось/.test(r), `шаг ${i}: ${r}`);
    expect(r.includes(`${who[i - 1]}:`), `шаг ${i}: в результате нет роли «${who[i - 1]}»: ${r}`);
  }
  const res = await p.locator('[data-testid=pult-result]').innerText();
  expect(res.includes('склад') || res.includes('История роутера'), res);
  await p.goto(URL + '#/order/ORD-1001');
  await p.waitForFunction(() => document.querySelector('main')?.textContent?.includes('Услуга активна'), null, { timeout: 8000 });
  // Из атласа: квартира ЖК ул. Целинная, 2 с роутером без договора → «Подключить жильца через пульт» → пульт открыт на ней
  await p.locator('[data-testid=pult-toggle]').click();
  await p.goto(URL + '#/port/ORKSPN-MNS-ZHK2-1-P01'); await p.waitForSelector('[data-testid=house]');
  await p.locator('[data-testid=house] [data-apt="5"]').click(); await p.waitForSelector('[data-testid=port-pult]');
  await p.locator('[data-testid=port-pult]').click();
  await p.waitForFunction(() => document.querySelector('[data-testid=pult-place]')?.textContent?.includes('кв. 5'), null, { timeout: 8000 });
  // Застройщик: 5 шагов; после каждого пульт открывает нужный экран
  await p.locator('[data-scenario=developer]').click();
  const place5 = await p.locator('[data-testid=pult-place]').innerText();
  expect(place5.includes('ул. Целинная, 2') && place5.includes('ORD-4005'), `нет адреса ЖК ул. Целинная, 2 / заказа ORD-4005: ${place5}`);
  const views5 = ['#/port/ORKSPN-MNS-ZHK2-1-P05', '#/port/ORKSPN-MNS-ZHK2-1-P05', '#/order/ORD-4005', '#/order/ORD-4005', '#/integration'];
  for (let i = 1; i <= 5; i++) {
    await p.locator('[data-testid=pult-next]').click();
    await p.waitForFunction((n) => document.querySelector('[data-scenario=developer] small')?.textContent === `${n}/5`, i, { timeout: 30000 });
    await p.waitForFunction((h) => location.hash === h, views5[i - 1], { timeout: 5000 });
    const r = await p.locator('[data-testid=pult-result]').innerText();
    expect(!/Не получилось/.test(r), `застройщик, шаг ${i}: ${r}`);
  }
  const dev = await p.locator('[data-testid=pult-result]').innerText();
  expect(/забрало [1-9]/.test(dev), dev);
  // Своя квартира: «Подключить другую квартиру» → кв. 6 → новый заказ ORD-4006 на линии этой квартиры
  await p.locator('[data-testid=pult-another]').click(); await p.waitForSelector('[data-testid=pult-units]');
  expect(await p.locator('[data-testid=pult-units] [data-unit="LOC-U-MNS146-008"]').isDisabled(), 'кв. 8 уже с договором (ORD-2102), но выбирается');
  await p.locator('[data-testid=pult-units] [data-unit="LOC-U-MNS146-006"]').click();
  await p.waitForFunction(() => document.querySelector('[data-testid=pult-place]')?.textContent?.includes('кв. 6'), null, { timeout: 8000 });
  expect((await p.locator('[data-testid=pult-place]').innerText()).includes('ORD-4006'), 'нет номера заказа ORD-4006');
  const views6 = ['#/port/ORKSPN-MNS-ZHK2-1-P06', '#/port/ORKSPN-MNS-ZHK2-1-P06', '#/order/ORD-4006', '#/order/ORD-4006', '#/integration'];
  for (let i = 1; i <= 5; i++) {
    await p.locator('[data-testid=pult-next]').click();
    await p.waitForFunction((n) => document.querySelector('[data-scenario=developer] small')?.textContent === `${n}/5`, i, { timeout: 30000 });
    await p.waitForFunction((h) => location.hash === h, views6[i - 1], { timeout: 5000 });
    const r = await p.locator('[data-testid=pult-result]').innerText();
    expect(!/Не получилось/.test(r), `кв. 6, шаг ${i}: ${r}`);
  }
  // Год: 6 шагов без ошибок
  await p.locator('[data-scenario=year]').click();
  for (let i = 1; i <= 6; i++) {
    await p.locator('[data-testid=pult-next]').click();
    await p.waitForFunction((n) => document.querySelector('[data-scenario=year] small')?.textContent === `${n}/6`, i, { timeout: 30000 });
    const r = await p.locator('[data-testid=pult-result]').innerText();
    expect(!/Не получилось/.test(r), `год, шаг ${i}: ${r}`);
  }
  // Непроверенный адрес: из атласа «Провести обследование через пульт» → 5 шагов → ORD-1004 подключён
  await p.locator('[data-testid=pult-toggle]').click();
  // Атлас помнит последний дом (после «Года» — частный дом ORD-0901, без сетки квартир) — ждём список домов с. Маншук
  await p.goto(URL + '#/network'); await p.waitForSelector('[data-testid=house-select-manshuk]');
  await p.locator('[data-testid=house-select-manshuk]').selectOption('LOC-B-MNS-001'); await p.waitForSelector('[data-testid=survey-pult]');
  await p.locator('[data-testid=survey-pult]').click();
  await p.waitForFunction(() => document.querySelector('[data-scenario=survey]')?.getAttribute('aria-selected') === 'true', null, { timeout: 8000 });
  expect((await p.locator('[data-testid=pult-place]').innerText()).includes('с. Маншук, д. 2'), 'пульт не на непроверенном адресе');
  for (let i = 1; i <= 5; i++) {
    await p.locator('[data-testid=pult-next]').click();
    await p.waitForFunction((n) => document.querySelector('[data-scenario=survey] small')?.textContent === `${n}/5`, i, { timeout: 30000 });
    const r = await p.locator('[data-testid=pult-result]').innerText();
    expect(!/Не получилось/.test(r), `новый адрес, шаг ${i}: ${r}`);
  }
  await p.waitForFunction(() => location.hash === '#/order/ORD-1004', null, { timeout: 5000 });
  await p.waitForFunction(() => document.querySelector('main')?.textContent?.includes('Услуга активна'), null, { timeout: 8000 });
  await p.screenshot({ path: resolve(SHOTS, '11-pult.png') });
  // Сброс
  await p.locator('[data-testid=pult-reset]').click(); await p.locator('[data-testid=pult-reset-confirm]').click();
  await p.waitForFunction(() => document.querySelector('[data-scenario=classic] small')?.textContent === '0/6', null, { timeout: 15000 });
  await p.goto(URL + '#/order/ORD-1001');
  await p.waitForFunction(() => document.querySelector('[data-testid=order-next]')?.textContent?.includes('Зарезервировать'), null, { timeout: 8000 });
  await p.context().close();
  // Старые данные: заказ изменён в обход пульта → пульт просит сбросить
  const m = await connectMcp({ dbFile: DB, name: 'ui-check-stale' });
  await m.call('reserve_port', { order_id: 'ORD-1001', address_id: 'ADDR-MNS-029' }); await m.close();
  const q = await newPage({ noIntro: true, lang: 'ru' });
  await q.goto(URL + '#/'); await q.waitForSelector('[data-testid=orders-table]');
  await q.locator('[data-testid=pult-toggle]').click(); await q.waitForSelector('[data-testid=pult-stale]');
  await q.locator('[data-testid=pult-reset]').click(); await q.locator('[data-testid=pult-reset-confirm]').click();
  await q.waitForFunction(() => !document.querySelector('[data-testid=pult-stale]'), null, { timeout: 15000 });
  await q.context().close();
  return '«Что требует внимания»; частный дом ORD-1001 по шагам; кнопка из атласа → застройщик кв. 5 и своя кв. 6; год; обследование; старые данные; сброс';
});

await test('TR-069: паспорт показывает связь с ACS, пинг кнопкой; кв. 10 ЖК ул. Целинная, 2 — пульт «Нет интернета»: не на связи → пинг не доставлен → Inform → 4/4 → снова в сети', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru' });
  // Роутер на связи: прошивка, сигнал, пинг кнопкой
  await p.goto(URL + '#/ont/DLCM0201'); await p.waitForSelector('[data-testid=device-mgmt]');
  expect(await p.locator('[data-testid=device-mgmt]').getAttribute('data-state') === 'online', 'B001 не на связи');
  await p.locator('[data-testid=device-ping]').click();
  await p.waitForSelector('[data-testid=device-result]');
  const r1 = await p.locator('[data-testid=device-result]').innerText();
  expect(/получено 4/.test(r1), `пинг B001: ${r1}`);
  await p.waitForFunction(() => document.querySelector('.a-dev__log li')?.textContent?.includes('Пинг 1.1.1.1'), null, { timeout: 8000 });
  await p.locator('[data-testid=device-mgmt]').screenshot({ path: resolve(SHOTS, '14-tr069-online.png') });
  // Пропавший роутер: «Не на связи», 5 дн, перезагрузка недоступна
  await p.goto(URL + '#/ont/DLCM0210'); await p.waitForSelector('[data-testid=device-mgmt]');
  const dm = await p.locator('[data-testid=device-mgmt]').innerText();
  expect(dm.includes('Не на связи') && /Последний Inform: 5 дн назад/.test(dm), dm.slice(0, 200));
  expect(await p.locator('[data-testid=device-reboot]').isDisabled(), 'перезагрузка доступна для офлайн-роутера');
  // «Почему красное» в атласе показывает, что видит ACS
  await p.goto(URL + '#/port/ORKSPN-MNS-ZHK2-2-P04'); await p.waitForSelector('[data-testid=why-tr069]');
  expect(/последний Inform 5 дн назад/.test(await p.locator('[data-testid=why-tr069]').innerText()), 'нет строки TR-069 в «Почему красное»');
  // Пульт: 5 шагов
  await p.locator('[data-testid=pult-toggle]').click(); await p.waitForSelector('[data-scenario=tr069]');
  await p.locator('[data-scenario=tr069]').click();
  const views = ['#/ont/DLCM0210', '#/ont/DLCM0210', '#/ont/DLCM0210', '#/ont/DLCM0210', '#/port/ORKSPN-MNS-ZHK2-2-P04'];
  const who = ['Сетевой блок', 'Сетевой блок', 'Сетевой блок', 'Сетевой блок', 'Сетевой блок'];
  const texts: string[] = [];
  for (let i = 1; i <= 5; i++) {
    await p.locator('[data-testid=pult-next]').click();
    await p.waitForFunction((n) => document.querySelector('[data-scenario=tr069] small')?.textContent === `${n}/5`, i, { timeout: 30000 });
    await p.waitForFunction((h) => location.hash === h, views[i - 1], { timeout: 5000 });
    const r = await p.locator('[data-testid=pult-result]').innerText();
    expect(!/Не получилось/.test(r) && r.includes(`${who[i - 1]}:`), `TR-069, шаг ${i}: ${r}`);
    texts.push(r);
  }
  expect(/не на связи/.test(texts[0]) && /не достучался/.test(texts[1]) && /снова на связи/.test(texts[2]) && /получено 4/.test(texts[3]), texts.join(' | '));
  await p.screenshot({ path: resolve(SHOTS, '15-tr069-pult.png') });
  // Итог: роутер на связи, квартира ушла из «Требуют внимания»
  await p.goto(URL + '#/ont/DLCM0210'); await p.waitForSelector('[data-testid=device-mgmt][data-state=online]', { timeout: 8000 });
  await p.goto(URL + '#/'); await p.waitForSelector('[data-testid=orders-table]');
  // Живое обновление: строка уходит без перезагрузки страницы
  await p.waitForFunction(() => !document.querySelector('tr[data-line="DLCM0210"]'), null, { timeout: 10000 })
    .catch(() => { throw new Error('кв. 10 осталась в Диспетчерской'); });
  // Сброс, чтобы следующие проверки шли на исходных данных
  await p.locator('[data-testid=pult-reset]').click(); await p.locator('[data-testid=pult-reset-confirm]').click();
  await p.waitForFunction(() => document.querySelector('[data-scenario=tr069] small')?.textContent === '0/5', null, { timeout: 15000 });
  await p.context().close();
  return 'B001 пинг 4/4; B020 «5 дн назад» → пульт 5 шагов от имени сетевого блока → снова в сети, ушла из Диспетчерской';
});

await test('Карта: метки домов, ОРК, OLT и коммутатора; точка дома уточняется кликом по карте; без интернета — честное предупреждение', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru', viewport: { width: 1600, height: 950 } });
  await p.goto(URL + '#/map'); await p.getByRole('button', { name: 'Живая схема' }).click(); await p.waitForSelector('[data-testid=map]');  // по умолчанию — 3D-макет
  await p.waitForFunction(() => document.querySelectorAll('.mk[data-obj]').length >= 9, null, { timeout: 8000 });
  const objs = await p.locator('.mk[data-obj]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.obj));
  for (const k of ['building:LOC-B-MNS-027', 'building:LOC-B-MNS-146', 'box:ORKSPN-MNS-1-3', 'olt:OLT-MNS', 'switch:SW-MNS']) expect(objs.includes(k), `нет метки ${k}`);
  // Коммутатор: модель, порты, шкаф, замки
  await p.locator('[data-pick="switch:SW-MNS"]').click(); await p.waitForSelector('[data-testid=map-card][data-obj="switch:SW-MNS"]');
  const sw = await p.locator('[data-testid=map-card]').innerText();
  expect(/Портов/.test(sw) && /Шкаф/.test(sw) && /Замков/.test(sw) && sw.includes("OLT50"), sw.slice(0, 300));
  await p.locator('.mp-back').click();
  // ЖК ул. Целинная, 2 → «Указать на карте» → клик → сохранить → точка уточнена, запись в истории
  await p.locator('[data-pick="building:LOC-B-MNS-146"]').click(); await p.waitForSelector('[data-testid=map-card]');
  await p.locator('[data-testid=map-pick]').click();
  const box = (await p.locator('[data-testid=map]').boundingBox())!;
  await p.mouse.click(box.x + 120, box.y + box.height - 160);
  await p.waitForSelector('[data-testid=map-pending]');
  await p.locator('[data-testid=map-save]').click();
  await p.waitForFunction(() => document.querySelector('[data-testid=map-msg]')?.textContent?.includes('Точка сохранена'), null, { timeout: 10000 });
  await p.waitForFunction(() => document.querySelector('.mk[data-obj="building:LOC-B-MNS-146"]'), null, { timeout: 8000 });
  const coords = await p.locator('[data-testid=map-coords]').innerText();
  expect(/^5\d\.\d{6}, \d{2}\.\d{6}$/.test(coords.trim()), coords);
  await p.screenshot({ path: resolve(SHOTS, '13-map.png') });
  await p.context().close();
  // Без интернета: подложка не грузится — предупреждение, метки остаются
  const off = await newPage({ noIntro: true, lang: 'ru' });
  await off.route(/tile\.openstreetmap\.org/, (r) => r.abort());
  await off.goto(URL + '#/map'); await off.getByRole('button', { name: 'Живая схема' }).click(); await off.waitForSelector('[data-testid=map-offline]', { timeout: 10000 });
  expect(await off.locator('.mk[data-obj]').count() >= 9, 'без интернета пропали метки');
  await off.context().close();
  return `${objs.length} меток; коммутатор с портами, шкафом и замками; ул. Новая, 7 получила точку ${coords.trim()}; офлайн-предупреждение`;
});

await test('Атлас: каждое звено цепочки объясняет «что это и зачем»; счётчики подсвечивают квартиры; красная квартира объясняет причину и перепроверяется', async () => {
  const p = await newPage({ noIntro: true, lang: 'ru', viewport: { width: 1600, height: 1000 } });
  await p.goto(URL + '#/port/ORKSPN-MNS-ZHK2-2-P04'); await p.waitForSelector('[data-testid=port-card]');
  // Красная кв. 10 (ЖК ул. Целинная, 2, подъезд 2): причина, что сделать, кто отвечает
  const why = await p.locator('[data-testid=why-red]').innerText();
  expect(why.includes('электропитание') && why.includes('Сетевой блок'), why);
  // Звенья цепочки: в сети Маншука нет ODF-шкафа (OLT → сплиттер → ОРКСПн → ONT), звено ODF не показывается
  const links = await p.locator('[data-testid=scheme] [data-chain]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.chain));
  expect(links.join(',') === 'olt,splitter,box,ont', `звенья: ${links}`);
  for (const k of ['olt', 'splitter', 'box', 'ont']) {
    await p.locator(`[data-chain=${k}]`).first().click();
    await p.waitForSelector(`[data-testid=chain-info][data-chain=${k}]`);
    const txt = await p.locator('[data-testid=chain-info]').innerText();
    expect(txt.includes('Зачем стоит'), `${k}: нет кнопки «Зачем стоит»`);
    // По умолчанию объяснение скрыто, по нажатию раскрывается и сворачивается обратно
    expect(await p.locator('[data-testid=chain-why-text]').count() === 0, `${k}: «Зачем стоит» раскрыто по умолчанию`);
    if (k === 'olt') await p.locator('[data-testid=chain-info]').screenshot({ path: 'docs/screenshots/chain-why-closed.png' });
    await p.locator('[data-testid=chain-why]').click();
    const w = await p.locator('[data-testid=chain-why-text]').innerText();
    expect(w.length > 30, `${k}: пустое объяснение`);
    if (k === 'olt') { await p.waitForTimeout(350); await p.locator('[data-testid=chain-info]').screenshot({ path: 'docs/screenshots/chain-why-open.png' }); }
    await p.locator('[data-testid=chain-why]').click();
    expect(await p.locator('[data-testid=chain-why-text]').count() === 0, `${k}: не свернулось`);
  }
  const ont = await p.locator('[data-testid=chain-info]').innerText();
  expect(ont.includes('DLCM0210'), 'звено ONT не показало роутер выбранного порта');
  await p.locator('[data-testid=chain-info] .mp-back').click();
  // Подсветка «Free 1 Мбит»: остальные квартиры приглушены
  await p.locator('[data-hl=free1]').click();
  // Приглушены ровно квартиры не в «Free 1 Мбит»: кв. 8, 17 (договоры ORD-2102/2103), красная кв. 10 и кв. 3, если дубль ORD-2101 не удалён сбросом пульта
  const dim = await p.locator('.a-apt.is-dim').count();
  const notFree = await p.locator('.a-apt:not([data-state="free1"])').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.apt));
  expect(dim === notFree.length && ['8', '17', '10'].every((n) => notFree.includes(n)), `приглушено ${dim}, не Free 1 Мбит: кв. ${notFree}`);
  // Смена дома сбрасывает подсветку
  await p.locator('.w-seg button', { hasText: 'Атамекен' }).click(); await p.waitForTimeout(400);
  expect(await p.locator('.a-apt.is-dim').count() === 0, 'подсветка не сбросилась при смене дома');
  // Перепроверка красной квартиры через MCP → квартира перестаёт быть красной
  await p.goto(URL + '#/port/ORKSPN-MNS-ZHK2-2-P04'); await p.waitForSelector('[data-testid=why-recheck]');
  await p.locator('[data-testid=why-recheck]').click();
  await p.waitForFunction(() => document.querySelector('[data-apt="10"]')?.getAttribute('data-state') === 'free1', null, { timeout: 10000 });
  await p.context().close();
  return '4 звена (в Маншуке без ODF) с объяснением; подсветка квартир; «почему красное» для кв. 10 и перепроверка через MCP';
});

await browser.close();
api.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? '\x1b[31m' : '\x1b[32m'}Итого: ${results.length - failed.length} из ${results.length} UI-проверок пройдено\x1b[0m · скриншоты: docs/screenshots/\n`);
process.exit(failed.length ? 1 : 0);
