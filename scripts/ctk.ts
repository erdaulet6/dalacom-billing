/**
 * Runs the OFFICIAL TM Forum Conformance Test Kits (github.com/tmforum-rand/CTK-*, copied unchanged into /ctk)
 * against a fresh server with demo data. Only config.json is filled in, as the CTK README instructs:
 * the API URL and POST payloads that reference existing demo entities.
 * Results: data/ctk-summary.json + data/ctk-results/<CTK>.html|json
 *   npm run ctk            (needs internet once for `npm install` inside each CTK)
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { TestServer } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const RUN = join(ROOT, "data", "ctk-run");
const OUT = join(ROOT, "data", "ctk-results");
mkdirSync(RUN, { recursive: true });
mkdirSync(OUT, { recursive: true });

const s = new TestServer();
await s.start();
await s.reset();
const base = s.base;   // 127.0.0.1: newman 4 inside the CTKs cannot resolve "localhost" on recent Node versions

const pm = { id: "PM-TEST", name: "Тестовый платёж (CTK)", "@referredType": "PaymentMethod" };
const KITS: { dir: string; api: string; path: string; payloads?: (cfg: any) => void }[] = [
  { dir: "CTK-TMF666-Account", api: "TMF666", path: "/tmf-api/accountManagement/v4/", payloads: (c) => {
    for (const k of Object.keys(c.payloads)) if (c.payloads[k].POST?.payload?.relatedParty) c.payloads[k].POST.payload.relatedParty = c.payloads[k].POST.payload.relatedParty.map((p: any) => ({ id: p.id ?? "CTK-1", ...p }));
  } },
  { dir: "CTK-TMF678-CustomerBill", api: "TMF678", path: "/tmf-api/customerBillManagement/v4/", payloads: (c) => { c.payloads.CustomerBillOnDemand.POST.payload = { billingAccount: { id: "LS-100001" } }; } },
  { dir: "CTK-TMF676_Payment", api: "TMF676", path: "/tmf-api/paymentManagement/v4/", payloads: (c) => {
    c.payloads.Payment.POST.payload = { account: { id: "LS-100002" }, paymentMethod: pm, totalAmount: { unit: "KZT", value: 100 } };
  } },
  { dir: "CTK-TMF654-PrepayBalance", api: "TMF654", path: "/tmf-api/prepayBalanceManagement/v4/", payloads: (c) => {
    const acc = "LS-100003";
    if (c.payloads.Bucket) c.payloads.Bucket.POST.payload = { usageType: "data", partyAccount: { id: acc }, remainingValue: { amount: 10240, units: "MB" } };
    if (c.payloads.TopupBalance) c.payloads.TopupBalance.POST.payload = { amount: { amount: 50, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, partyAccount: { id: acc } };
    if (c.payloads.AdjustBalance) c.payloads.AdjustBalance.POST.payload = { amount: { amount: 10, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, reason: "CTK" };
    if (c.payloads.ReserveBalance) c.payloads.ReserveBalance.POST.payload = { amount: { amount: 20, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, partyAccount: { id: acc } };
  } },
  { dir: "CTK-TMF620-ProductCatalog", api: "TMF620", path: "/tmf-api/productCatalogManagement/v4/" },
  { dir: "CTK-TMF637-ProductInventory", api: "TMF637", path: "/tmf-api/productInventory/v4/" },
  { dir: "CTK-TMF622-ProductOrdering", api: "TMF622", path: "/tmf-api/productOrderingManagement/v4/" },
  { dir: "CTK-TMF681-Communication", api: "TMF681", path: "/tmf-api/communicationManagement/v4/" },
  { dir: "CTK-TMF632-Party", api: "TMF632", path: "/tmf-api/party/v4/" },
  { dir: "CTK-TMF669-PartyRole", api: "TMF669", path: "/tmf-api/partyRoleManagement/v4/" },
  { dir: "CTK-TMF629-Customer", api: "TMF629", path: "/tmf-api/customerManagement/v4/" },
];

const summary: any = { executed: new Date().toISOString(), server: base, note: "Official CTK repositories from github.com/tmforum-rand, unmodified; only config.json was filled in", kits: [] };
let failedKits = 0;
for (const k of KITS) {
  const dir = join(RUN, k.dir);
  const keepModules = existsSync(join(dir, "ctk", "node_modules"));
  if (keepModules) cpSync(join(dir, "ctk", "node_modules"), join(RUN, `${k.dir}.node_modules`), { recursive: true });
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  cpSync(join(ROOT, "ctk", k.dir), dir, { recursive: true });
  if (keepModules) { cpSync(join(RUN, `${k.dir}.node_modules`), join(dir, "ctk", "node_modules"), { recursive: true }); rmSync(join(RUN, `${k.dir}.node_modules`), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
  const cfgFile = join(dir, "config.json");
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
  cfg.url = `${base}${k.path}`;
  cfg.payloads ??= {};
  k.payloads?.(cfg);
  writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
  if (!existsSync(join(dir, "ctk", "node_modules", "newman"))) {
    console.log(`… ${k.dir}: npm install`);
    const npm = spawnSync(`${process.platform === "win32" ? "npm.cmd" : "npm"} install --no-audit --no-fund`, { cwd: join(dir, "ctk"), shell: true, encoding: "utf8" });
    if (npm.status !== 0) { console.log(npm.stdout, npm.stderr); }
  }
  const r = spawnSync(process.execPath, ["index.js"], { cwd: join(dir, "ctk"), encoding: "utf8", timeout: 600000 });
  const resFile = join(dir, "jsonResults.json");
  if (!existsSync(resFile)) {
    failedKits++;
    summary.kits.push({ ctk: k.dir, api: k.api, error: (r.stdout + r.stderr).slice(-2000) });
    console.log(`✖ ${k.dir}: no results\n${(r.stdout + r.stderr).slice(-800)}`);
    continue;
  }
  const run = JSON.parse(readFileSync(resFile, "utf8")).run;
  const items = run.executions.map((e: any) => {
    const as = e.assertions ?? [];
    const failed = as.filter((a: any) => a.error);
    return { name: e.item.name, method: e.request.method, status: e.response?.code, assertions: as.length, failed: failed.length, errors: failed.map((a: any) => `${a.assertion}: ${String(a.error.message).slice(0, 300)}`) };
  });
  const st = run.stats;
  const entry = {
    ctk: k.dir, api: k.api, url: cfg.url,
    requests: { total: st.requests.total, failed: st.requests.failed },
    assertions: { total: st.assertions.total, failed: st.assertions.failed, passed: st.assertions.total - st.assertions.failed },
    scripts: { failed: st.testScripts.failed },
    items,
  };
  if (st.assertions.failed || st.requests.failed || st.testScripts.failed) failedKits++;
  summary.kits.push(entry);
  copyFileSync(resFile, join(OUT, `${k.dir}.json`));
  if (existsSync(join(dir, "htmlResults.html"))) copyFileSync(join(dir, "htmlResults.html"), join(OUT, `${k.dir}.html`));
  console.log(`${entry.assertions.failed || entry.requests.failed || entry.scripts.failed ? "✖" : "✔"} ${k.dir.padEnd(30)} requests ${st.requests.total - st.requests.failed}/${st.requests.total}  assertions ${entry.assertions.passed}/${entry.assertions.total}  script errors ${st.testScripts.failed}`);
  for (const it of items.filter((i: any) => i.failed || !i.status)) console.log(`    ✖ ${it.method} ${it.name} → ${it.status ?? "no response"}  ${it.errors.slice(0, 2).join(" | ")}`);
}
writeFileSync(join(ROOT, "data", "ctk-summary.json"), JSON.stringify(summary, null, 2));
await s.dispose();
console.log(`\nCTK: ${summary.kits.length - failedKits}/${summary.kits.length} kits without failures · details: data/ctk-summary.json, data/ctk-results/`);
process.exit(failedKits ? 1 : 0);
