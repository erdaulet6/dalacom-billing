/**
 * Step 3 of the prompt «демо-стенд для руководства» in the app (10.12.2026): the installer's visit.
 *   Принять → Выехал → На месте → checklist (4 marks + «Абонент подтвердил монтаж SMS-кодом», 14.12; the last
 *   «Система подтвердила: услуга работает» is set by the system) → the right SMS code starts the TMF653-like test by itself, up to 3 attempts; the demo switch «проверка не пройдёт» (default on)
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
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100" }, appointment: { id: apt.id }, product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }] } }] }));
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  const inst = w.relatedParty.find((p: any) => p.role === "Installer").id;
  return { o, w: w.id as string, inst: inst as string, product: o.productOrderItem[0].product.id as string, acc: o.billingAccount.id as string };
}
const job = async (inst: string, wo: string) => ((await s.get(`${D}/app/installers/${inst}`, H)).body.jobs as any[]).find((j) => j.id === wo);
const act = (inst: string, wo: string, path: string, body: any = {}) => s.post(`${D}/app/installers/${inst}/jobs/${wo}/${path}`, body, H);
/** 14.12: the subscriber's SMS code (demo: the SMS is shown only in the subscriber's own cabinet) */
async function smsCode(phone: string, acc: string) {
  const o = ok(await s.post(`${D}/app/otp`, { phone }), 200);
  const tok = ok(await s.post(`${D}/app/otp/verify`, { id: o.id, code: /(\d{4,6})/.exec(o.demoSms)![1] }), 200).token as string;
  const cab = ok(await s.get(`${D}/app/accounts/${acc}`, { Authorization: `Bearer ${tok}` }), 200);
  return /(\d{6})/.exec(String(cab.installSms?.text ?? ""))![1];
}
/** the installer's marks (not the SMS point), then «Отправить SMS-код» → the subscriber tells the code → the test starts by itself */
async function confirmBySms(b: { inst: string; w: string; acc: string }, phone: string) {
  for (const c of (await job(b.inst, b.w)).checklist) if (c.key !== "customerSms") ok(await act(b.inst, b.w, "checklist", { item: c.key }), 200);
  ok(await act(b.inst, b.w, "confirm-code"), 200);
  const r = ok(await act(b.inst, b.w, "confirm-code/verify", { code: await smsCode(phone, b.acc) }), 200);
  assert.equal(r.confirmed, true, JSON.stringify(r));
  assert.ok(r.test?.test, JSON.stringify(r));
  return r.test.test;
}

test("шаг 3: «Выполнено» — только после подтверждения системы; 3 попытки с диагностикой → «Исправил» → прошла → линия включена", async () => {
  const b = await book("Ержан Абаев", "+7 700 600 00 01", "ADDR-MNS-016");
  assert.equal((await act(b.inst, b.w, "stage", { stage: "done" })).body.code, "SERVICE_NOT_CONFIRMED", "закрыть наряд до проверки нельзя (правило 8)");
  for (const stage of ["accepted", "enRoute", "onSite"]) ok(await act(b.inst, b.w, "stage", { stage }), 200);
  let j = await job(b.inst, b.w);
  assert.equal(j.stage, "onSite");
  assert.deepEqual(j.checklist.map((c: any) => c.key), ["ontQr", "photoBefore", "photoAfter", "materials", "customerSms"], "14.12: без QR порта и подписи");
  assert.equal(j.systemCheck, "Система подтвердила: услуга работает");
  assert.equal((await act(b.inst, b.w, "test")).body.code, "CHECKLIST_INCOMPLETE", "проверка — после чек-листа");
  assert.equal((await act(b.inst, b.w, "checklist", { item: "customerSms" })).body.code, "USE_SMS_CODE", "подтверждение абонента инсталлятор сам не ставит");
  assert.equal((await act(b.inst, b.w, "checklist", { item: "signature" })).body.code, "INVALID_ITEM", "подписи больше нет");
  assert.equal((await act(b.inst, b.w, "confirm-code")).body.code, "CHECKLIST_INCOMPLETE", "код — после остальных пунктов");
  const t1 = await confirmBySms(b, "+7 700 600 00 01");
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
  assert.match(trk.address, /\d/, "адрес визита абонент видит под датой и временем");
  assert.match(trk.orderDay, /^\d{4}-\d\d-\d\d$/);
  assert.match(trk.steps.find((x: any) => x.key === "visit").note, /завершает настройку подключения/);
  ok(await act(b.inst, b.w, "test"), 200);   // «Исправил — повторить тест»
  await wait(1700);
  j = await job(b.inst, b.w);
  assert.equal(j.test.state, "passed");
  assert.equal(j.test.title, "Услуга работает — можно уходить");
  assert.ok(j.test.checks.some((c: any) => c.value === "−21,6 дБм"));
  ok(await act(b.inst, b.w, "stage", { stage: "done" }), 200);
  await s.settle(600);
  // 13.12: аванс — после «Выполнено» линия технически готова на Welcome 1 Мбит/с; тариф и начисления — только после оплаты
  let p = ok(await s.get(`${T.inv}/product/${b.product}`), 200);
  const ch = (x: any, n: string) => x.productCharacteristic.find((c: any) => c.name === n)?.value;
  assert.equal(p.status, "pendingActive", "до оплаты коммерческий профиль не включается");
  assert.equal(ch(p, "activationState"), "techReady");
  assert.equal(ch(p, "ontSerial"), "DLCM016", "ONT, отсканированный на месте, — на подписке");
  assert.equal(ok(await s.get(`${T.wo}/workOrder/${b.w}`), 200).state, "completed");
  let trk2 = ok(await s.get(`${D}/orders/${b.o.id}`), 200);
  assert.deepEqual(trk2.steps.map((x: any) => x.key), ["accepted", "assigned", "visit", "ready", "invoice", "paid", "activated", "charges"]);
  assert.deepEqual(trk2.steps.map((x: any) => x.done), [true, true, true, true, true, false, false, false]);
  assert.equal(trk2.steps.find((x: any) => x.key === "paid").title, "Ожидается оплата");
  const need = Number(ch(p, "prepayNeedMinor"));
  assert.ok(need > 0);
  const charges = async () => ((await s.get(`${D}/accounts/${b.acc}`)).body.charges ?? []).filter((c: any) => c.amountMinor > 0 || c.amount_minor > 0).length;
  assert.equal(await charges(), 0, "до оплаты ничего не начислено");
  const key = "7d1f0c2a-0000-4000-8000-000000000001" as const;
  assert.equal((await s.topup(b.acc, need / 100, key)).status < 300, true);
  await s.settle(900);
  p = ok(await s.get(`${T.inv}/product/${b.product}`), 200);
  assert.equal(p.status, "active", "оплата поступила → OSS включила тариф");
  trk2 = ok(await s.get(`${D}/orders/${b.o.id}`), 200);
  assert.ok(trk2.steps.every((x: any) => x.done), JSON.stringify(trk2.steps));
  const n1 = await charges();
  assert.ok(n1 >= 1);
  await s.topup(b.acc, need / 100, key);   // повтор того же платежа — не проводится второй раз
  await s.topup(b.acc, 100, "7d1f0c2a-0000-4000-8000-000000000002");   // другая оплата — на баланс, без второго списания за тот же месяц
  await s.settle(600);
  assert.equal(await charges(), n1, "двойного списания нет");
});

test("шаг 3: переключатель ведущего выключен — проверка проходит с первой попытки; «Не могу исправить» — работа ждёт сети, разбирает оператор", async () => {
  ok(await s.post(`${D}/oss/demo-test`, { failsFirst: false }), 200);
  assert.equal(ok(await s.get(`${D}/oss/demo-test`), 200).failsFirst, false);
  const b = await book("Самат Демо", "+7 700 600 00 02", "ADDR-MNS-027");
  for (const stage of ["accepted", "enRoute", "onSite"]) ok(await act(b.inst, b.w, "stage", { stage }), 200);
  await confirmBySms(b, "+7 700 600 00 02");
  await wait(1700);
  assert.equal((await job(b.inst, b.w)).test.state, "passed");
  ok(await s.post(`${D}/oss/demo-test`, { failsFirst: true }), 200);
  // «Не могу исправить»: WFM gives the job to another installer, who starts with an empty checklist
  const c = await book("Нурлан Демо", "+7 700 600 00 03", "ADDR-MNS-029");
  for (const stage of ["accepted", "enRoute", "onSite"]) ok(await act(c.inst, c.w, "stage", { stage }), 200);
  await confirmBySms(c, "+7 700 600 00 03");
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
