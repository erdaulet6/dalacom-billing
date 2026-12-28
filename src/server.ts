import { fulfilmentDue, fulfilmentTick } from "./domain/fulfilment.ts";
import { runDailyJobs } from "./domain/jobs.ts";
import express from "express";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { ACCESS, INTERNAL_BASE, PORT, PRODUCTION, PUBLIC_URL, ROOT, SPECS_DIR, TICK_MS, BILLING, OSS, WFM } from "./config.ts";
import { clock } from "./clock.ts";
import { tx } from "./db.ts";
import { tmfErrorHandler, tmfRouter } from "./engine/router.ts";
import { loadSpecs, SCHEMA_PATH } from "./engine/specs.ts";
import { dalacomRouter } from "./api/dalacom.ts";
import { consoleRouter } from "./api/console-extra.ts";
import { registerHooks } from "./domain/hooks.ts";
import { confirm, processOss, tick } from "./domain/access.ts";
import { handleTmfEvent, linkServices, onTmfFacts, subscribeHubs, tmfState } from "./domain/tmfoss.ts";
import { pollTechBus, techHealth } from "./domain/tech.ts";
import { refreshOutages } from "./domain/outage.ts";
import { pollWfm } from "./domain/wfmTech.ts";
import { expireVisitHolds } from "./domain/appointments.ts";
import { TmfError } from "./engine/errors.ts";
import { keepAwake, keepLife } from "./release.ts";
import { techAssets, techProxy } from "./techProxy.ts";
import { gate } from "./gate.ts";
import { seedStaff } from "./domain/staff.ts";
import { ensureCrew } from "./domain/revshare.ts";
import { seedPromotions } from "./domain/seed.ts";
import { migrateAddresses } from "./domain/places.ts";
import { migrateIdentities } from "./domain/identity.ts";
import { migrateCatalogPO, purgeRetiredOfferings } from "./domain/catalogMigration.ts";
import { repo } from "./engine/repo.ts";

/** Text files of the built front end (console, subscriber app, public site) sent gzipped when the browser accepts it;
 *  compressed once per file version and kept in memory. Everything else falls through to express.static. */
function gzipStatic(root: string): express.RequestHandler {
  const TYPES: Record<string, string> = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8" };
  const cache = new Map<string, { mtime: number; body: Buffer }>();
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (!/\bgzip\b/.test(req.header("accept-encoding") ?? "")) return next();
    let path: string;
    try { path = decodeURIComponent(req.path); } catch { return next(); }
    if (path.endsWith("/")) path += "index.html";
    const type = TYPES[extname(path)];
    const file = resolve(root, "." + path);
    if (!type || !file.startsWith(resolve(root) + sep)) return next();
    let st;
    try { st = statSync(file); } catch { return next(); }
    if (!st.isFile() || st.size < 1024) return next();
    let hit = cache.get(file);
    if (!hit || hit.mtime !== st.mtimeMs) { hit = { mtime: st.mtimeMs, body: gzipSync(readFileSync(file)) }; cache.set(file, hit); }
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", hit.body.length);
    res.setHeader("Last-Modified", st.mtime.toUTCString());
    res.end(req.method === "HEAD" ? undefined : hit.body);
  };
}

// NODE_ENV=production: refuse to start with the demo defaults (shared demo tokens, access control off)
if (PRODUCTION) {
  const demo = [...Object.entries(ACCESS.tokens), ["TECH_TOKEN", OSS.techToken], ["OSS_EVENT_TOKEN", OSS.eventToken]].filter(([, v]) => !v || String(v).startsWith("demo-")).map(([k]) => k);
  if (!ACCESS.enforced) demo.push("ACCESS_CONTROL=off");
  if (demo.length) { console.error(`NODE_ENV=production: задайте свои значения вместо демо: ${demo.join(", ")}`); process.exit(1); }
}
registerHooks();
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  // CORS: only this host and the allowed sites (CORS_ORIGINS); by default localhost / 127.0.0.1 on any port (the demo portals)
  const origin = req.header("origin");
  if (origin && (ACCESS.corsOrigins.length ? ACCESS.corsOrigins.includes(origin) : /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key, Accept, X-Operator, Authorization, X-Visit-Hold, X-Hold-Key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "X-Total-Count, X-Result-Count, Location, Idempotent-Replayed, X-Hold-Key");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});
// one portal: the tech-accounting module (OSS + УТО) under /oss and /api, raw (before the JSON parser)
app.use(techProxy());
app.use(express.json({ type: ["application/json", "application/*+json"], limit: "4mb" }));
// who is acting and may they change this (TMF672 rights; src/gate.ts)
app.use(gate());
// OSS_MODE=tmf: TMF641 / TMF638 events from OSS (hubs subscribed at start); facts confirm the queued commands
app.post(/^\/tmf-api\/ossListener\/v4\/listener\/([A-Za-z]+)$/, async (req, res, next) => {
  if (req.header("authorization") !== `Bearer ${OSS.eventToken}`) return next(new TmfError(401, "Нужен токен OSS (Authorization: Bearer …)", "Unauthorized", "OSS_TOKEN"));
  try {
    await handleTmfEvent(String(req.params[0]), req.body ?? {}, confirm);
    res.status(201).end();
  } catch (e) { next(e); }
});
app.use(tmfRouter());
app.use(INTERNAL_BASE, dalacomRouter());
app.use(INTERNAL_BASE, consoleRouter());   // «Атлас сети», автотест наряда, новый тариф (console-extra.ts)
const swaggerDir = join(createRequire(import.meta.url).resolve("swagger-ui-dist/package.json"), "..");
app.use("/swagger-ui", express.static(swaggerDir));
// TMF630 @schemaLocation of the Dalacom sub-classes (DalacomProductOffering, DalacomProductOfferingPrice, DalacomPartyRole)
app.use(SCHEMA_PATH, express.static(join(SPECS_DIR, "dalacom"), { extensions: ["json"] }));
const dist = join(ROOT, "dist");
if (existsSync(dist)) {
  app.use(gzipStatic(dist));
  app.use(express.static(dist));
  app.use(techAssets());
  // subscriber app (PWA): its own entry point
  app.get(/^\/app(\/.*)?$/, (req, res) => (req.path === "/app" ? res.redirect(301, "/app/") : res.sendFile(join(dist, "app", "index.html"))));
  app.get(/^\/(?!tmf-api|dalacom|api\/|oss\/).*/, (_req, res) => res.sendFile(join(dist, "index.html")));
}
app.use((req, _res, next) => next(new TmfError(404, `No route for ${req.method} ${req.path}`, "Not Found", "NOT_FOUND")));
app.use(tmfErrorHandler);

await tx(() => { seedStaff(); ensureCrew(); });     // TMF632/TMF669 staff, TMF672 rights, system users (once)
// 17.12: каталог по решениям PO 15.12 на работающем биллинге (один раз; ничего не удаляется, правки консоли сохраняются)
await tx(() => {
  const m = migrateCatalogPO();
  if (m) console.log(`Каталог PO 15.12: заведено ${m.added.length} (${m.added.filter((x) => /^PO-/.test(x)).join(", ")}), снято с продажи ${m.retired.length}`);
});
// 22.12: прежние сетки удалены из каталога — снятые с продажи предложения без подписок и заказов уходят из рабочей базы
await tx(() => {
  const p = purgeRetiredOfferings();
  if (p) console.log(`Каталог: удалены прежние предложения без подписок — ${p.offerings.length} (${p.offerings.join(", ")}), цен ${p.prices}, спецификаций ${p.specs.length}`);
});
// TMF671 promotions + their TMF620 discount prices (idempotent): a running billing gets a new promotion without a demo reset
await tx(() => { if (repo.get("TMF620", "/productOffering", "PO-DAL100")) seedPromotions(); });
// TMF673 follows the ВПТС scheme of Маншук (11.12): new or renamed addresses are upserted without a demo reset, and records made on
// the old illustrated map (MNS-h…) move to the scheme address with the same street and number; old documents stay readable
await tx(() => {
  if (!repo.get("TMF620", "/productOffering", "PO-DAL100")) return;
  const m = migrateAddresses();
  if (m.upserted || m.moved || m.unmatched.length) console.log(`Адреса ВПТС: обновлено ${m.upserted}, перенесено записей ${m.moved}${m.unmatched.length ? `, без пары на схеме (остались как были): ${m.unmatched.join(", ")}` : ""}`);
});
// TMF720 (решение 13.12.2026): existing subscribers get a cabinet where the link number — customer is unambiguous; disputed ones go
// to a manual check (/dalacom/v1/identity/reviews). Idempotent; nothing existing is changed or deleted.
await tx(() => {
  const m = migrateIdentities();
  if (m.created || m.reviews) console.log(`Учётные записи (TMF720): создано ${m.created}, на проверку ${m.reviews}`);
});
await tx(() => tick());
await runDailyJobs().catch((e) => console.error("daily jobs:", e));   // spec v1.2.1 §5: catch up missed 00:00 / 23:59 jobs
void processOss();
setInterval(() => { void processOss(); }, 1000).unref();
// 15.12: предоставление и отключение технических опций (демо-симуляция по профилям активации)
setInterval(() => { try { if (!fulfilmentDue()) return; } catch { return; } void tx(() => fulfilmentTick()).catch((e) => console.error("option fulfilment:", e)); }, 1000).unref();
if (TICK_MS > 0) setInterval(() => { runDailyJobs().then(() => tx(() => tick())).catch((e) => console.error("tick:", e)); }, TICK_MS).unref();
// 25.12: an outage reaches those who are only connecting too (TMF656 affectedLocation → the app, TMF681)
if (OSS.mode !== "simulator") setInterval(() => { void refreshOutages().catch((e) => console.error("outages:", e)); }, Number(process.env.OUTAGE_POLL_MS ?? 5000)).unref();
if (OSS.mode === "tech") setInterval(() => { void pollTechBus().catch((e) => console.error("tech poll:", e)); }, OSS.pollMs).unref();
// WFM_MODE=tech: WFM work orders and OSS «нужен визит» from the tech module (consumer group billing-wfm) → billing mirrors, TMF681 to the subscriber
// 14.12 (решение 3): брони времени визита без заказа отменяются по сроку в любом режиме WFM
setInterval(() => { void tx(() => expireVisitHolds()).catch((e) => console.error("visit holds:", e)); }, 60_000).unref();
if (WFM.mode === "tech") setInterval(() => { void pollWfm().catch((e) => console.error("wfm poll:", e)); }, WFM.pollMs).unref();
else if (OSS.mode === "tmf") {
  await tx(() => linkServices());
  onTmfFacts(() => { void processOss(); });
  const hubs = setInterval(() => { void subscribeHubs().then((s) => { if (s.hubs.serviceOrdering && s.hubs.serviceInventory) clearInterval(hubs); }); }, 10_000);
  hubs.unref();
  void subscribeHubs();
} else void techHealth();

const httpServer = app.listen(PORT, () => {
  const ops = loadSpecs().reduce((a, s) => a + s.routes.length, 0);
  console.log(`DALACOM BSS/OSS Billing → ${PUBLIC_URL}`);
  console.log(`  TMF Open API: ${loadSpecs().map((s) => `${s.id} v${s.version}`).join(", ")} (${ops} операций)`);
  console.log(`  внутренние операции: ${PUBLIC_URL}${INTERNAL_BASE}   ·   Swagger: ${PUBLIC_URL}/api-docs.html`);
  console.log(`  OSS: ${OSS.mode === "tech" ? `техучёт DALACOM ${OSS.techUrl} (+ симулятор для несвязанных подписок)` : OSS.mode === "tmf" ? `TMF641/TMF638 → ${OSS.techUrl}, события на ${tmfState.callback}` : "локальный симулятор"}`);
  console.log(`  доступ: ${ACCESS.enforced ? "по правам TMF672 (вход в консоль, токены систем)" : "ACCESS_CONTROL=off — без входа (разработка, автотесты)"}`);
  console.log(`  бизнес-дата ${clock.today()} (${BILLING.timeZone})${clock.simulated() ? " · РЕЖИМ СИМУЛЯЦИИ: дата сдвинута" : ""}`);
});
keepLife();
keepAwake(PUBLIC_URL);
// keep idle connections longer than clients (fetch/undici, browsers) do: a server-side close racing a reused socket gives ECONNRESET
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;
