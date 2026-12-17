/**
 * TM Forum: every resource returned by the nineteen APIs (after a full demo seed) is validated against the resource
 * definition of the ORIGINAL OpenAPI file (specs/official, checksums in specs/sources.json); requests sent by
 * the tests are validated by the server against *_Create definitions. Also checks TMF630 behaviour.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { TestServer } from "./helpers.ts";
import { loadSpecs } from "../src/engine/specs.ts";

const ROOT = join(import.meta.dirname, "..");
const sources = JSON.parse(readFileSync(join(ROOT, "specs/sources.json"), "utf8"));
const s = new TestServer();
before(async () => {
  await s.start(); await s.reset();
  for (const [i, h] of ["ADDR-MNS-031", "ADDR-MNS-043", "ADDR-MNS-051"].entries()) await s.appOrder(`Схема Тест${i}`, `+7 700 900 00 0${i}`, "PO-DAL200-NONE", h, i);
});
after(() => s.dispose());

const ajv = new (Ajv as any)({ strict: false, allErrors: true, validateSchema: false });
(addFormats as any)(ajv);
for (const f of ["base64", "int32", "int64", "float", "double"]) ajv.addFormat(f, true);
const specs: Record<string, any> = {};
// Open API v5 (OpenAPI 3 YAML) files are read through the same in-memory view the server uses (#/components/schemas → #/definitions)
const views = new Map(loadSpecs().map((x) => [x.id, x.doc]));
const relax = (x: any): any => Array.isArray(x) ? x.map(relax) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k === "oneOf" ? "anyOf" : k, relax(v)])) : x;
for (const a of sources.apis) {
  const raw = readFileSync(join(ROOT, a.localPath));
  assert.equal(createHash("sha256").update(raw).digest("hex"), a.sha256, `${a.id}: файл спецификации изменён`);
  specs[a.id] = views.get(a.id);
  ajv.addSchema({ $id: `spec:${a.id}`, definitions: a.localPath.endsWith(".yaml") ? relax(specs[a.id].definitions) : specs[a.id].definitions });
}
const basePath: Record<string, string> = { TMF666: "/tmf-api/accountManagement/v4", TMF678: "/tmf-api/customerBillManagement/v4", TMF676: "/tmf-api/paymentManagement/v4", TMF654: "/tmf-api/prepayBalanceManagement/v4", TMF620: "/tmf-api/productCatalogManagement/v4", TMF637: "/tmf-api/productInventory/v4", TMF622: "/tmf-api/productOrderingManagement/v4", TMF670: "/tmf-api/paymentMethod/v4", TMF681: "/tmf-api/communicationManagement/v4", TMF632: "/tmf-api/party/v4", TMF629: "/tmf-api/customerManagement/v4", TMF669: "/tmf-api/partyRoleManagement/v4", TMF673: "/tmf-api/geographicAddressManagement/v4", TMF645: "/tmf-api/serviceQualificationManagement/v4", TMF646: "/tmf-api/appointment/v4", TMF697: "/tmf-api/workOrderManagement/v4", TMF736: "/tmf-api/revenueSharingAlgorithmManagement/v5", TMF737: "/tmf-api/revenueSharingReportManagement/v5", TMF738: "/tmf-api/revenueSharingModelManagement/v5" };

const CASES: [string, string, string, number][] = [
  ["TMF666", "/billingAccount", "BillingAccount", 6],
  ["TMF678", "/customerBill", "CustomerBill", 5],   // демо 09.12: месяцы с 10.11 и 16.11 ещё идут (месяц постоплаты от дня подключения)
  ["TMF678", "/appliedCustomerBillingRate", "AppliedCustomerBillingRate", 10],
  ["TMF676", "/payment", "Payment", 3],
  ["TMF654", "/bucket", "Bucket", 2],
  ["TMF654", "/topupBalance", "TopupBalance", 2],
  ["TMF654", "/adjustBalance", "AdjustBalance", 5],
  ["TMF654", "/accumulatedBalance", "AccumulatedBalance", 2],
  ["TMF620", "/productOffering", "ProductOffering", 6],
  ["TMF620", "/productOfferingPrice", "ProductOfferingPrice", 7],
  ["TMF637", "/product", "Product", 6],
  ["TMF622", "/productOrder", "ProductOrder", 2],
  ["TMF670", "/paymentMethod", "PaymentMethod", 2],
  ["TMF681", "/communicationMessage", "CommunicationMessage", 20],
  ["TMF632", "/individual", "Individual", 10],
  ["TMF632", "/organization", "Organization", 2],
  ["TMF629", "/customer", "Customer", 10],
  ["TMF669", "/partyRole", "PartyRole", 3],
  ["TMF673", "/geographicAddress", "GeographicAddress", 100],
  ["TMF645", "/checkServiceQualification", "CheckServiceQualification", 3],
  ["TMF646", "/appointment", "Appointment", 3],
  ["TMF646", "/searchTimeSlot", "SearchTimeSlot", 3],
  ["TMF697", "/workOrder", "WorkOrder", 6],
  ["TMF736", "/partyRevSharingAlgorithm", "PartyRevSharingAlgorithm", 3],
  ["TMF738", "/partyRevSharingModel", "PartyRevSharingModel", 1],
  ["TMF737", "/partyRevSharingReport", "PartyRevSharingReport", 1],
];

for (const [api, coll, def, min] of CASES) {
  test(`${api} ${coll}: ответы соответствуют #/definitions/${def} оригинальной спецификации`, async () => {
    const r = await s.get(`${basePath[api]}${coll}`);
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body) && r.body.length >= min, `${coll}: ${r.body.length} < ${min}`);
    assert.equal(r.headers.get("x-total-count"), String(r.body.length));
    const v = ajv.compile({ $ref: `spec:${api}#/definitions/${def}` });
    for (const doc of r.body) assert.ok(v(doc), `${def} ${doc.id}: ${ajv.errorsText(v.errors)}`);
    const one = await s.get(`${basePath[api]}${coll}/${encodeURIComponent(r.body[0].id)}`);
    assert.equal(one.status, 200);
    assert.ok(v(one.body));
    assert.equal(one.body.href, `${s.base}${basePath[api]}${coll}/${r.body[0].id}`);
  });
}

test("TMF630: fields, фильтры, сортировка, пагинация", async () => {
  const B = basePath.TMF678 + "/customerBill";
  const f = await s.get(`${B}?fields=state,amountDue`);
  assert.deepEqual(Object.keys(f.body[0]).sort(), ["@type", "amountDue", "href", "id", "state"].sort());
  const st = await s.get(`${B}?state=settled`);
  assert.ok(st.body.every((b: any) => b.state === "settled"));
  const nested = await s.get(`${B}?billingAccount.id=LS-100002`);
  assert.ok(nested.body.length === 2 && nested.body.every((b: any) => b.billingAccount.id === "LS-100002"));
  const gt = await s.get(`${B}?amountDue.value.gt=4000`);
  assert.ok(gt.body.length > 0 && gt.body.every((b: any) => b.amountDue.value > 4000));
  const page = await s.get(`${B}?sort=-billDate&offset=1&limit=2`);
  assert.equal(page.body.length, 2);
  assert.equal(page.headers.get("x-total-count"), "5");
  assert.equal(page.headers.get("x-result-count"), "2");
});

test("TMF630: ошибки в формате Error, 404, 405 + Allow, непатчабельные атрибуты", async () => {
  const nf = await s.get(`${basePath.TMF678}/customerBill/NOPE`);
  assert.equal(nf.status, 404);
  for (const k of ["code", "reason", "message", "status", "@type"]) assert.ok(k in nf.body, k);
  const na = await s.call("DELETE", `${basePath.TMF678}/customerBill/INV-202701-000001`);
  assert.equal(na.status, 405);
  assert.match(na.headers.get("allow") ?? "", /GET/);
  const np = await s.patch(`${basePath.TMF678}/customerBill/INV-202702-000004`, { amountDue: { unit: "KZT", value: 1 } });
  assert.equal(np.status, 400);
  assert.equal(np.body.code, "NOT_PATCHABLE");
  const computed = await s.patch(`${basePath.TMF678}/customerBill/INV-202702-000004`, { state: "settled" });
  assert.equal(computed.status, 422);
  const hold = await s.patch(`${basePath.TMF678}/customerBill/INV-202702-000004`, { state: "onHold" });
  assert.equal(hold.status, 200);
  assert.equal(hold.body.state, "onHold");
});

test("TMF666/TMF637 через стандартные POST: создание счёта и подписки, проверка по схемам _Create", async () => {
  const ba = await s.post(`${basePath.TMF666}/billingAccount`, { name: "Клиент из TMF666", accountType: "prepaid", relatedParty: [{ id: "EXT-CRM-42", name: "Клиент из TMF666", role: "customer", "@referredType": "Individual" }] });
  assert.equal(ba.status, 201, JSON.stringify(ba.body));
  assert.match(ba.body.id, /^LS-\d{6}$/);
  assert.equal(ba.headers.get("location"), ba.body.href);
  const pr = await s.post(`${basePath.TMF637}/product`, { status: "created", productOffering: { id: "PO-DAL100-NONE" }, billingAccount: { id: ba.body.id } });
  assert.equal(pr.status, 201, JSON.stringify(pr.body));
  assert.equal(pr.body.status, "pendingActive", "до подтверждения активации OSS начисление не идёт");
  assert.equal(pr.body.startDate, undefined);
  await s.settle();
  const activated = (await s.get(`${basePath.TMF637}/product/${pr.body.id}`)).body;
  assert.equal(activated.status, "active");
  assert.ok(activated.startDate, "startDate = подтверждённая дата активации");
  assert.equal(pr.body.productPrice[0].price.taxIncludedAmount.value, 5799);
  // TMF620 lifecycle: предложение снято с продажи (Retired) в тестовой базе — новая подписка на него не создаётся
  assert.equal((await s.patch("/tmf-api/productCatalogManagement/v4/productOffering/PO-DAL500-NONE", { lifecycleStatus: "Retired" })).status, 200);
  const retired = await s.post(`${basePath.TMF637}/product`, { status: "created", productOffering: { id: "PO-DAL500-NONE" }, billingAccount: { id: ba.body.id } });
  assert.equal(retired.status, 422);
  assert.equal(retired.body.code, "OFFERING_NOT_SELLABLE");
  const bod = await s.post(`${basePath.TMF678}/customerBillOnDemand`, { billingAccount: { id: "LS-100001" } });
  assert.equal(bod.status, 201);
  assert.ok(["done", "rejected"].includes(bod.body.state));
  const v = ajv.compile({ $ref: "spec:TMF678#/definitions/CustomerBillOnDemand" });
  assert.ok(v(bod.body), ajv.errorsText(v.errors));
});

test("TMF654 POST /bucket (расширение из CTK 4.0.0): немонетарный бакет создаётся, денежный — 409", async () => {
  const B = `${basePath.TMF654}/bucket`;
  const r = await s.post(B, { usageType: "data", partyAccount: { id: "LS-100003" }, remainingValue: { amount: 10240, units: "MB" } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  for (const k of ["id", "href", "status", "usageType", "confirmationDate"]) assert.ok(r.body[k], k);
  const v = ajv.compile({ $ref: "spec:TMF654#/definitions/Bucket" });
  assert.ok(v(r.body), ajv.errorsText(v.errors));
  assert.equal((await s.get(`${B}/${r.body.id}`)).status, 200);
  const m = await s.post(B, { usageType: "monetary", partyAccount: { id: "LS-100003" } });
  assert.equal(m.status, 409);
  const wallet = (await s.get(`${B}/BKT-LS-100003`)).body.remainingValue.amount;
  assert.equal(wallet, 6303, "денежный баланс не изменился (акция — вниз до тенге, решение 13.12)");
});
