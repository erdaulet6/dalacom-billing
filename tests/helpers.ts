/** Test harness: an isolated server (own temporary SQLite file and port) driven only over HTTP. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";

const ROOT = join(import.meta.dirname, "..");

async function freePort(): Promise<number> {
  return new Promise((res) => { const s = createServer(); s.listen(0, () => { const p = (s.address() as any).port; s.close(() => res(p)); }); });
}

export interface Res { status: number; body: any; headers: Headers }

/** the administrator's password on a test server (the real one comes from ADMIN_PASSWORD on the server, never from the code) */
export const ADMIN_PW = "test-admin-pass";

export class TestServer {
  proc?: ChildProcess;
  port = 0;
  dir = mkdtempSync(join(tmpdir(), "dalacom-test-"));
  db = join(this.dir, "test.db");
  log = "";
  constructor(public extraEnv: Record<string, string> = {}) {}
  get base() { return `http://127.0.0.1:${this.port}`; }

  async start() {
    if (!this.port) this.port = await freePort();
    this.proc = spawn(process.execPath, ["--import", "tsx", join(ROOT, "src", "server.ts")], {
      cwd: ROOT, env: { ...process.env, PORT: String(this.port), PUBLIC_URL: `http://127.0.0.1:${this.port}`, DB_FILE: this.db, TICK_MS: "0", OSS_SIM_DELAY_MS: "30", ACCESS_CONTROL: "off", OSS_RETRY_BASE_MS: "200", NODE_NO_WARNINGS: "1", ADMIN_PASSWORD: ADMIN_PW, IDENTITY_STEP_UP: "off", OTP_RESEND_SEC: "0", OTP_PER_PHONE_HOUR: "1000", OTP_PER_CLIENT_HOUR: "100000", ...this.extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc.stdout!.on("data", (d) => (this.log += d));
    this.proc.stderr!.on("data", (d) => (this.log += d));
    const me = this.proc;
    me.once("exit", (code) => { if (this.proc === me) console.error(`[TestServer] server exited unexpectedly (code ${code}):\n${this.log.slice(-4000)}`); });
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      try { const r = await fetch(`${this.base}/dalacom/v1/health`); if (r.ok) return this; } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not start:\n${this.log}`);
  }

  async stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = undefined;
    await new Promise<void>((res) => { p.once("exit", () => res()); p.kill(); });
  }

  async restart() { await this.stop(); await this.start(); }
  async dispose() { await this.stop(); try { rmSync(this.dir, { recursive: true, force: true }); } catch { /* windows file lock */ } }

  async call(method: string, path: string, body?: any, headers: Record<string, string> = {}): Promise<Res> {
    const go = () => fetch(this.base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    // a reused keep-alive socket can be reset while the server is busy with a long synchronous job (Windows); GET is safe to repeat
    const r = await go().catch((e) => { if (method === "GET" && /ECONNRESET|socket/i.test(String(e?.cause?.code ?? e?.cause?.message ?? e))) return go(); throw e; });
    const text = await r.text();
    let json: any = text;
    try { json = text ? JSON.parse(text) : undefined; } catch { /* html */ }
    return { status: r.status, body: json, headers: r.headers };
  }
  get = (p: string, h?: Record<string, string>) => this.call("GET", p, undefined, h);
  post = (p: string, b?: any, h?: Record<string, string>) => this.call("POST", p, b, h);
  patch = (p: string, b?: any, h?: Record<string, string>) => this.call("PATCH", p, b, { "content-type": "application/merge-patch+json", ...h });

  /* domain shortcuts */
  async reset() { const r = await this.post("/dalacom/v1/reset"); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); }
  /** Test tariffs of the billing tests, created by the test itself over TMF620 (POST productOfferingPrice + productOffering), so that
   *  the billing rules are checked on fixed prices that do not change with the commercial grid (PO decision R1, 15.12.2026):
   *  home100 — 6 000 ₸ (BB-100), home300 — 7 990 ₸ until 30.11.2026 then 8 990 ₸ (BB-300), mobile20 — 3 490 ₸;
   *  spec — the test price of the billing specification 1.2.1 and blueprint: TARIFF_NET 3 000 ₸ without VAT = 3 480 ₸ (BB-100).
   *  The commercial pilot PO-PILOT-TEST costs 4 140,01 ₸ (R4); the acceptance figures of the specification stay on its own price. Ids are server-made. */
  tariff = { home100: "", home300: "", mobile20: "", spec: "" };
  async testTariffs() {
    const PC = "/tmf-api/productCatalogManagement/v4";
    const must = (r: Res) => { if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body; };
    // price lists give the sum with VAT 16 %; the catalog stores it without VAT, never above the sum (as the seed does)
    const netOf = (gross: number) => { const g = Math.round(gross * 100); let n = Math.round(g / 1.16); while (n + Math.round(n * 0.16) > g) n--; return n / 100; };
    const pop = async (name: string, gross: number, from: string, to?: string) => must(await this.post(`${PC}/productOfferingPrice`, {
      name, priceType: "recurring", recurringChargePeriodType: "month", recurringChargePeriodLength: 1, lifecycleStatus: "Launched", version: "1",
      price: { unit: "KZT", value: netOf(gross) }, tax: [{ taxCategory: "VAT", taxRate: 16 }],
      validFor: { startDateTime: `${from}T00:00:00+05:00`, ...(to ? { endDateTime: `${to}T00:00:00+05:00` } : {}) } })).id as string;
    const offer = async (name: string, profile: string | null, prices: string[]) => must(await this.post(`${PC}/productOffering`, {
      name: `${name} (тест)`, description: "Тестовый тариф автотестов биллинга", lifecycleStatus: "Launched", isSellable: true, isBundle: false, version: "1",
      validFor: { startDateTime: "2026-01-01T00:00:00+05:00" }, category: [{ id: "TEST", name: "Тест" }],
      ...(profile ? { prodSpecCharValueUse: [{ name: "bandwidthProfile", valueType: "string", productSpecCharacteristicValue: [{ value: profile, isDefault: true, valueType: "string" }] }] } : {}),
      productOfferingPrice: prices.map((id) => ({ id, "@referredType": "ProductOfferingPrice" })) })).id as string;
    this.tariff = {
      home100: await offer("Дом 100", "BB-100", [await pop("Дом 100 — абонплата", 6000, "2026-01-01")]),
      home300: await offer("Дом 300", "BB-300", [await pop("Дом 300 — абонплата v1", 7990, "2026-01-01", "2026-12-01"), await pop("Дом 300 — абонплата v2", 8990, "2026-12-01")]),
      mobile20: await offer("Мобильный 20", null, [await pop("Мобильный 20 — абонплата", 3490, "2026-01-01")]),
      spec: await offer("Тариф спецификации 1.2.1", "BB-100", [await pop("Тариф спецификации 1.2.1 — абонплата", 3480, "2026-01-01")]),
    };
    return this.tariff;
  }
  /** the demo starts with no Manshuk subscribers: a test that needs app orders places them like the app does (TMF632/629/645/646/622) */
  async appOrder(name: string, phone: string, offering: string, houseId: string, slot = 0) {
    const place = { id: houseId, role: "installationAddress", "@referredType": "GeographicAddress" };
    const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
    const must = (r: any) => { if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body; };
    const ind = must(await this.post("/tmf-api/party/v4/individual", { givenName: name.split(" ")[0], familyName: name.split(" ").slice(1).join(" "), contactMedium }));
    const cust = must(await this.post("/tmf-api/customerManagement/v4/customer", { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }));
    must(await this.post("/tmf-api/serviceQualificationManagement/v4/checkServiceQualification", { serviceQualificationItem: [{ id: "1", service: { place: [place] } }] }));
    const slots = must(await this.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: place }));
    const apt = must(await this.post("/tmf-api/appointment/v4/appointment", { validFor: slots.availableTimeSlot[slot].validFor, relatedPlace: place, relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }));
    return must(await this.post("/tmf-api/productOrderingManagement/v4/productOrder", { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
      productOrderItem: [{ id: "1", action: "add", productOffering: { id: offering }, appointment: { id: apt.id }, product: { place: [place], productCharacteristic: [{ name: "paymentType", value: "prepaid" }] } }] }));
  }
  /** the test checks the billing mechanics without the launch promotion: PROMO-001 is retired in the TEST database (TMF671 PATCH) */
  async noPromo(off = true) { const r = await this.patch("/tmf-api/promotionManagement/v4/promotion/PROMO-001", { lifecycleStatus: off ? "Retired" : "Active" }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); }
  async setDate(date: string) { const r = await this.post("/dalacom/v1/clock", { date, allowPast: true }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); await this.settle(); }
  async account(name: string, paymentType: "postpaid" | "prepaid", offeringId: string, startDate: string) {
    const r = await this.post("/dalacom/v1/accounts", { customer: { name, phone: "+7 700 000 00 00" }, paymentType, offeringId, startDate });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    await this.waitActivated(r.body.id);
    return r.body.id as string;
  }
  /** OSS confirms activation asynchronously; charging starts on the confirmed date */
  async waitActivated(accountId: string, ms = 4000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const a = (await this.get(`/dalacom/v1/accounts/${accountId}`)).body;
      if (a.products?.length && a.products.every((p: any) => p.startDate || p.status !== "pendingActive" || (p.productCharacteristic ?? []).find((c: any) => c.name === "requestedStartDate")?.value > a.today)) return a;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`activation of ${accountId} not confirmed`);
  }
  async run(accountId: string, extra: any = {}) { return this.post("/dalacom/v1/billing-runs", { accountId, ...extra }); }
  async acc360(id: string) { return (await this.get(`/dalacom/v1/accounts/${id}`)).body; }
  async pay(accountId: string, value: number, key = randomUUID(), extra: any = {}) {
    return this.post("/tmf-api/paymentManagement/v4/payment", {
      account: { id: accountId }, totalAmount: { unit: "KZT", value },
      paymentMethod: { id: "PM-TEST", name: "Тестовый платёж", "@referredType": "PaymentMethod" }, ...extra,
    }, { "Idempotency-Key": key });
  }
  async topup(accountId: string, amount: number, key = randomUUID()) {
    return this.post("/tmf-api/prepayBalanceManagement/v4/topupBalance", {
      amount: { amount, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${accountId}` }, partyAccount: { id: accountId },
    }, { "Idempotency-Key": key });
  }
  /** wait for the OSS simulator (async confirmations) */
  async settle(ms = 250) { await new Promise((r) => setTimeout(r, ms)); }
}

export const KZT = (minor: number) => minor / 100;
