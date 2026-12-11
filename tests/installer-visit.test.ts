/**
 * Step 3 of the prompt «демо-стенд для руководства» in the app (10.12.2026): the installer's visit.
 *   Принять → Выехал → На месте → checklist (6 marks; the 7th «Система подтвердила: услуга работает» is set by the system) →
 *   «Монтаж готов — проверить услугу»: TMF653-like test, up to 3 attempts; the demo switch «проверка не пройдёт» (default on)
 *   fails the first round with a diagnosis → «Исправил — повторить тест» → passed → «Выполнено» (only now) → OSS switches
 *   the line on, billing starts; the ONT scanned on site is on the product (its Wi-Fi is then set in the app).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const T = { party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4", apt: "/tmf-api/appointment/v4", order: "/tmf-api/productOrderingManagement/v4",
  wo: "/tmf-api/workOrderManagement/v4", inv: "/tmf-api/productInventory/v4" };
const H = { Authorization: "Bearer demo-app-token" };
const ok = (r: any, code = 201) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function book(name: string, phone: string, addressId: string) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const ind = ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium }));
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }));
  const slots = ok(await s.post(`${T.apt}/searchTimeSlot`, { relatedPlace: place(addressId) }));
  const apt = ok(await s.post(`${T.apt}/appointment`, { validFor: slots.availableTimeSlot[0].validFor, relatedPlace: place(addressId), relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }));
  const o = ok(await s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100-NONE" }, appointment: { id: apt.id }, product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }] } }] }));
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  const inst = w.relatedParty.find((p: any) => p.role === "Installer").id;
  return { o, w: w.id as string, inst: inst as string, product: o.productOrderItem[0].product.id as string, acc: o.billingAccount.id as string };
}
const job = async (inst: string, wo: string) => ((await s.get(`${D}/app/installers/${inst}`, H)).body.jobs as any[]).find((j) => j.id === wo);
const act = (inst: string, wo: string, path: string, body: any = {}) => s.post(`${D}/app/installers/${inst}/jobs/${wo}/${path}`, body, H);

test("шаг 3: «Выполнено» — только после подтверждения системы; 3 попытки с диагностикой → «Исправил» → прошла → линия включена", async () => {
  const b = await book("Ержан Абаев", "+7 700 600 00 01", "ADDR-MNS-016");
  assert.equal((await act(b.inst, b.w, "stage", { stage: "done" })).body.code, "SERVICE_NOT_CONFIRMED", "закрыть наряд до проверки нельзя (правило 8)");
  for (const stage of ["accepted", "enRoute", "onSite"]) ok(await act(b.inst, b.w, "stage", { stage }), 200);
  let j = await job(b.inst, b.w);
  assert.equal(j.stage, "onSite");
  assert.equal(j.checklist.length, 6);
  assert.equal(j.systemCheck, "Система подтвердила: услуга работает");
  assert.equal((await act(b.inst, b.w, "test")).body.code, "CHECKLIST_INCOMPLETE", "проверка — после чек-листа");
  for (const c of j.checklist) ok(await act(b.inst, b.w, "checklist", { item: c.key }), 200);
  const t1 = ok(await act(b.inst, b.w, "test"), 200).test;
  assert.deepEqual([t1.state, t1.attempts, t1.maxAttempts], ["running", 1, 3], "попытка 1 из 3");
  assert.equal((await act(b.inst, b.w, "stage", { stage: "done" })).body.code, "SERVICE_NOT_CONFIRMED", "во время проверки «Выполнено» закрыта");
  await wait(4700);
  j = await job(b.inst, b.w);
  assert.equal(j.test.state, "failed", "демо-переключатель «проверка не пройдёт» включён по умолчанию");
  assert.equal(j.test.failedAttempts, 3);
  assert.match(j.test.diagnosis.broken, /−29,4 дБм, норма −27…−8 дБм/);
  assert.ok(j.test.diagnosis.cause && j.test.diagnosis.check);
  assert.equal((await act(b.inst, b.w, "stage", { stage: "done" })).body.code, "SERVICE_NOT_CONFIRMED");
  assert.equal((await s.get(`${T.inv}/product/${b.product}`)).body.status, "pendingActive", "линия не включена, начислений нет");
  // the subscriber's tracker: «идёт подключение» / the fault
  const trk = ok(await s.get(`${D}/orders/${b.o.id}`), 200);
  assert.equal(trk.test.state, "failed");
  assert.match(trk.steps.find((x: any) => x.key === "visit").note, /устраняет неисправность/);
  ok(await act(b.inst, b.w, "test"), 200);   // «Исправил — повторить тест»
  await wait(1700);
  j = await job(b.inst, b.w);
  assert.equal(j.test.state, "passed");
  assert.equal(j.test.title, "Услуга работает — можно уходить");
  assert.ok(j.test.checks.some((c: any) => c.value === "−21,6 дБм"));
  ok(await act(b.inst, b.w, "stage", { stage: "done" }), 200);
  await s.settle(600);
  const p = ok(await s.get(`${T.inv}/product/${b.product}`), 200);
  assert.equal(p.status, "active", "после «Выполнено» OSS включила линию");
  assert.equal(p.productCharacteristic.find((c: any) => c.name === "ontSerial")?.value, "DLCM016", "ONT, отсканированный на месте, — на подписке");
  assert.equal(ok(await s.get(`${T.wo}/workOrder/${b.w}`), 200).state, "completed");
});

test("шаг 3: переключатель ведущего выключен — проверка проходит с первой попытки; «Не могу исправить» — работа ждёт сети, разбирает оператор", async () => {
  ok(await s.post(`${D}/oss/demo-test`, { failsFirst: false }), 200);
  assert.equal(ok(await s.get(`${D}/oss/demo-test`), 200).failsFirst, false);
  const b = await book("Самат Демо", "+7 700 600 00 02", "ADDR-MNS-027");
  for (const stage of ["accepted", "enRoute", "onSite"]) ok(await act(b.inst, b.w, "stage", { stage }), 200);
  for (const c of (await job(b.inst, b.w)).checklist) ok(await act(b.inst, b.w, "checklist", { item: c.key }), 200);
  ok(await act(b.inst, b.w, "test"), 200);
  await wait(1700);
  assert.equal((await job(b.inst, b.w)).test.state, "passed");
  ok(await s.post(`${D}/oss/demo-test`, { failsFirst: true }), 200);
  // «Не могу исправить»: WFM gives the job to another installer, who starts with an empty checklist
  const c = await book("Нурлан Демо", "+7 700 600 00 03", "ADDR-MNS-029");
  for (const stage of ["accepted", "enRoute", "onSite"]) ok(await act(c.inst, c.w, "stage", { stage }), 200);
  for (const x of (await job(c.inst, c.w)).checklist) ok(await act(c.inst, c.w, "checklist", { item: x.key }), 200);
  ok(await act(c.inst, c.w, "test"), 200);
  assert.equal((await act(c.inst, c.w, "cantfix", { reason: "Авария на ветке" })).body.code, "TEST_NOT_FAILED", "«Не могу исправить» — только после 3 неудачных попыток");
  await wait(4700);
  assert.equal((await act(c.inst, c.w, "cantfix", { reason: " " })).body.code, "REASON_REQUIRED", "причина обязательна");
  const out = ok(await act(c.inst, c.w, "cantfix", { reason: "Авария на ветке" }), 200);
  assert.equal(out.state, "held", "работа на паузе «ждёт сети» (бриф WFM §1 п.5)");
  const j2 = await job(c.inst, c.w);
  assert.equal(j2.state, "held");
  assert.match(j2.note, /Ждёт сети — разбирает оператор центра управления/);
  assert.equal((await act(c.inst, c.w, "stage", { stage: "done" })).body.code, "SERVICE_NOT_CONFIRMED", "«Выполнено» закрыта");
  assert.equal(ok(await s.get(`${T.inv}/product/${c.product}`), 200).status, "pendingActive", "услуга не включена, начислений нет");
  const att = ok(await s.get(`${D}/attention`), 200) as any;
  const items = Array.isArray(att) ? att : att.items ?? att.open ?? [];
  assert.ok(JSON.stringify(items).includes("INSTALL_CANNOT_FIX"), "у оператора центра управления — «Требует внимания»");
});
