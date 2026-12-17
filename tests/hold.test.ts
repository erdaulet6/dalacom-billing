/**
 * Hold, отключение и смена жильца по QR — документ «Dalacom_GPON_Hold_Otklyuchenie_TMF» (10.12.2026):
 *   Hold 7–45 дней (F-07, решение 10.12: было 90), не больше 45 дней за 365 (D-05); на Hold — Welcome 1 Мбит/с, не обрыв (F-08); TMF637 suspended;
 *   постоплата — дни Hold не начисляются; аванс — следующее списание сдвигается на дни Hold, при раннем возврате — обратно;
 *   вернуть можно в любой момент (FR-R-01); продление без сброса начала (FR-H-12); старт с даты до 30 дней вперёд (FR-H-06);
 *   напоминания за 7/3/1 день (FR-X-01); сам заканчивается в дату (D-06 RESUME_BILLING).
 *   Отключение (S4): сейчас или в конце оплаченного периода, отмена до даты (T9); OSS service_terminate — ONT остаётся
 *   на Welcome, Wi-Fi сброшен; счета остаются в приложении (FR-T-09).
 *   Смена жильца (S5): запрос нового жильца → ответ прежнего (съехал / перенести / я здесь живу) или таймаут 72 ч.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2028-01-13"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4", inv: "/tmf-api/productInventory/v4" };
const APP = { Authorization: "Bearer demo-app-token" };
const app = (acc: string) => s.get(`${D}/app/accounts/${acc}`, APP).then((r) => r.body);
const post = (acc: string, what: string, body: any = {}) => s.post(`${D}/app/accounts/${acc}/${what}`, body, APP);
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const ossOf = async (acc: string) => ((await s.get(`${D}/oss-events?accountId=${acc}`)).body as any[]);

test("постоплата: Hold 10 дней — 1 Мбит/с (не обрыв), TMF637 suspended, сам заканчивается в дату, 10 дней не начисляются", async () => {
  const acc = await s.account("Hold Постоплата", "postpaid", "PO-DAL100-NONE", "2028-01-13");
  await s.setDate("2028-01-15");
  assert.equal((await post(acc, "hold", { days: 5 })).body.code, "HOLD_DAYS", "меньше 7 дней — нельзя");
  assert.equal((await post(acc, "hold", { days: 46 })).body.code, "HOLD_LIMIT_EXCEEDED", "больше 45 дней — нельзя (F-07)");
  ok(await post(acc, "hold", { days: 10, reason: "VACATION" }));
  await s.settle(600);
  let a = await app(acc);
  assert.equal(a.hold.state, "on");
  assert.equal(a.hold.until, "2028-01-25");
  assert.equal(a.hold.reason, "VACATION");
  assert.equal(a.products[0].status, "suspended", "TMF637: продукт приостановлен по факту сети");
  const ev = (await ossOf(acc)).find((e) => e.action === "hold");
  assert.equal(ev?.command, "profile_change", "Hold — смена профиля, линия не обрывается");
  assert.equal(ev?.profile, "WELCOME-1M");
  assert.equal((await post(acc, "hold", { days: 7 })).status, 409, "второй Hold поверх первого — нельзя");
  await s.setDate("2028-01-18");
  assert.ok((await app(acc)).messages.some((m: any) => /Через 7 дн\./.test(m.content)), "напоминание за 7 дней");
  await s.setDate("2028-01-25");
  await s.settle(600);
  a = await app(acc);
  assert.equal(a.hold.state, "none", "Hold закончился сам");
  assert.equal(a.products[0].status, "active");
  assert.ok(a.messages.some((m: any) => /Интернет снова работает/.test(m.content)));
  assert.equal((await ossOf(acc)).find((e) => e.action === "unhold")?.profile, "BB-100", "вернулся профиль тарифа");
  await s.setDate("2028-02-14");
  // the charges that cover the hold (whatever the cycle): days on hold are not charged, the formula says why
  const lines = ((await s.get(`${D}/charges?accountId=${acc}`)).body as any[]).filter((c) => c.kind === "recurring" && c.cover_start <= "2028-01-24" && c.cover_end >= "2028-01-15");
  assert.ok(lines.length, "есть начисление за период с Hold");
  const span = lines.reduce((x, c) => x + Math.round((Date.parse(c.cover_end) - Date.parse(c.cover_start)) / 86400000) + 1, 0);
  assert.equal(lines.reduce((x, c) => x + c.days, 0), span - 10, "10 дней Hold не начисляются");
  assert.ok(lines.some((c) => /Hold не начисляются/.test(c.formula ?? "")), "в формуле видно, почему дней меньше");
});

test("аванс: Hold сдвигает следующее списание на дни Hold; вернуть можно в любой момент — обратно на неиспользованные дни", async () => {
  await s.setDate("2028-03-05");
  const acc = await s.account("Hold Аванс", "prepaid", "PO-DAL100-NONE", "2028-03-05");
  await s.topup(acc, 20000);
  await s.settle(600);
  let a = await app(acc);
  assert.equal(a.next.date, "2028-04-05", "оплачен месяц 05.03 — 04.04");
  await s.setDate("2028-03-10");
  ok(await post(acc, "hold", { days: 10 }));
  await s.settle(600);
  a = await app(acc);
  assert.equal(a.next.date, "2028-04-15", "оплаченные дни не сгорают: списание на 10 дней позже");
  await s.setDate("2028-03-12");
  ok(await post(acc, "hold/end"));   // на 2-й день вернуть можно — одним шагом (FR-R-01)
  await s.settle(600);
  a = await app(acc);
  assert.equal(a.hold.state, "none");
  assert.equal(a.products[0].status, "active");
  assert.equal(a.next.date, "2028-04-07", "8 неиспользованных дней Hold вернулись: 15.04 → 07.04");
  assert.equal(a.hold.left, 43, "в лимит засчитаны только 2 дня на паузе (FR-R-05)");
});

test("Hold: старт с будущей даты, продление без сброса начала, лимит 45 дней за 365", async () => {
  await s.setDate("2028-05-02");
  const acc = await s.account("Hold Лимит", "postpaid", "PO-DAL100-NONE", "2028-05-02");
  assert.equal((await post(acc, "hold", { days: 30, start: "2028-06-10" })).body.code, "HOLD_START", "дальше 30 дней вперёд — нельзя");
  ok(await post(acc, "hold", { days: 30, start: "2028-05-10", reason: "REPAIR" }));
  let a = await app(acc);
  assert.equal(a.hold.state, "scheduled");
  assert.equal(a.products[0].status, "active", "до даты начала интернет работает как обычно");
  await s.setDate("2028-05-10");
  await s.settle(600);
  a = await app(acc);
  assert.equal(a.hold.state, "on", "Hold начался сам в выбранный день");
  assert.equal(a.hold.until, "2028-06-09");
  assert.equal((await post(acc, "hold/extend", { days: 46 })).body.code, "HOLD_LIMIT_EXCEEDED");
  ok(await post(acc, "hold/extend", { days: 35 }));
  a = await app(acc);
  assert.equal(a.hold.from, "2028-05-10", "дата начала не сбрасывается");
  assert.equal(a.hold.until, "2028-06-14");
  // счёт за 02.05–01.06 (8 дней до Hold, −50 % по акции = 748 ₸, срок 11.06) абонент оплатил вовремя — иначе Hold закрыт просрочкой
  await s.setDate("2028-06-03");
  const inv = (await s.acc360(acc)).bills[0];
  assert.ok(inv && inv.outstanding > 0 && inv.outstanding < 149652, `счёт за 8 дней со скидкой, не отрицательный: ${inv?.outstanding}`);
  assert.ok([200, 201].includes((await s.pay(acc, inv.outstanding / 100)).status));
  await s.setDate("2028-06-14");
  await s.settle(600);
  a = await app(acc);
  assert.equal(a.hold.state, "none");
  assert.equal(a.hold.left, 10, "за 365 дней использовано 35 из 45");
  assert.equal(a.hold.available, true, `Hold недоступен: ${a.hold.reason}`);
  assert.equal((await post(acc, "hold", { days: 11 })).body.code, "HOLD_LIMIT_EXCEEDED", "остаток лимита — 10 дней");
});

test("смена варианта оплаты в приложении: аванс → постоплата сразу; обратно в том же оплаченном месяце — без второго списания", async () => {
  await s.setDate("2028-05-03");
  const acc = await s.account("Смена Оплаты", "prepaid", "PO-DAL100-NONE", "2028-05-03");
  await s.topup(acc, 10000);
  await s.settle(400);
  ok(await post(acc, "payment-model", { model: "postpaid" }));
  let a = await app(acc);
  assert.equal(a.paymentType, "postpaid");
  assert.equal((await post(acc, "payment-model", { model: "postpaid" })).status, 422, "та же модель — отказ");
  ok(await post(acc, "payment-model", { model: "prepaid" }));
  a = await app(acc);
  assert.equal(a.paymentType, "prepaid", "оплаченный месяц аванса ещё идёт — обратно сразу, без доплаты");
  assert.equal(a.next.date, "2028-06-03", "списание не повторяется: следующее — в конце оплаченного месяца");
  const debits = ((await s.get(`${D}/charges?accountId=${acc}`)).body as any[]).filter((c) => c.kind === "recurring" && c.amount_minor > 0);
  assert.equal(debits.length, 1, "за май списано один раз");
});

test("отключение: в конце оплаченного периода (аванс) — отмена до даты; сейчас — ЛС закрыт, ONT на Welcome, счета остаются", async () => {
  await s.setDate("2028-06-02");
  const acc = await s.account("Отключение Аванс", "prepaid", "PO-DAL100-NONE", "2028-06-02");
  await s.topup(acc, 10000);
  await s.settle(400);
  assert.equal((await post(acc, "disconnect", {})).status, 422, "без подтверждения — отказ");
  let a = await app(acc);
  assert.equal(a.paidUntil, "2028-07-02");
  const plan = ok(await post(acc, "disconnect", { confirm: true, when: "periodEnd", churnReason: "Переезжаю", retentionOffered: true }));
  assert.equal(plan.effectiveDate, "2028-07-02");
  a = await app(acc);
  assert.deepEqual(a.disconnect?.date, "2028-07-02");
  assert.equal(a.hold.available, false, "при запланированном отключении Hold не берётся");
  ok(await post(acc, "disconnect/cancel"));
  assert.equal((await app(acc)).disconnect, null, "отмена до даты (T9)");
  ok(await post(acc, "disconnect", { confirm: true, when: "periodEnd" }));
  await s.setDate("2028-07-02");
  await s.settle(600);
  a = await app(acc);
  assert.equal(a.status, "CLOSED", "в дату — договор закрыт, нового списания нет");
  const ev = (await ossOf(acc)).find((e) => e.action === "release");
  assert.equal(ev?.command, "service_terminate");
  assert.ok(a.messages.some((m: any) => /ONT остаётся в квартире/.test(m.content)), "уведомление: ONT на Welcome, Wi-Fi сброшен");
  assert.equal(((await s.get(`${D}/charges?accountId=${acc}`)).body as any[]).filter((c) => c.kind === "recurring" && c.amount_minor > 0).length, 1, "за июль не списано");
  assert.ok(Array.isArray(a.bills), "счета остаются в приложении (FR-T-09)");
  assert.equal((await post(acc, "hold", { days: 7 })).status, 409, "у закрытого ЛС Hold не берётся");
});

/* ───────── смена жильца по QR ───────── */

async function tenant(name: string, phone: string, serial: string) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium }), 201).id, name, "@referredType": "Individual" }, contactMedium }), 201);
  return s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100-NONE" }, product: { place: [{ id: "ADDR-MNS-146", role: "installationAddress", "@referredType": "GeographicAddress" }],
      productCharacteristic: [{ name: "paymentType", value: "postpaid" }, { name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: serial }] } }] });
}
async function phoneToken(phone: string) {
  const o = ok(await s.post(`${D}/app/otp`, { phone }));
  const code = /(\d{4,6})/.exec(o.demoSms)![1];
  return ok(await s.post(`${D}/app/otp/verify`, { id: o.id, code })).token as string;
}

test("смена жильца: запрос нового жильца → прежний «съехал» → его договор отключён, ONT только новому жильцу", async () => {
  await s.setDate("2028-08-01");
  const o = ok(await tenant("Прежний Жилец", "+7 700 811 20 07", "DLCM0207"), 201);
  await s.settle(800);
  const oldAcc = o.billingAccount.id;
  const info = ok(await s.get(`${D}/app/ont/DLCM0207`));
  assert.equal(info.taken, true);
  const tok = await phoneToken("+7 701 811 30 07");
  const NEW = { Authorization: `Bearer ${tok}` };
  const t = ok(await s.post(`${D}/app/takeover`, { serial: "DLCM0207", name: "Новый Жилец" }, NEW));
  assert.equal(t.status, "pending");
  assert.ok(t.msLeft > 71 * 3600000, "72 часа на ответ");
  const order = ok(await s.get(`${T.order}/productOrder/${t.orderId}`));
  assert.deepEqual([order.category, order.state], ["TenantChange", "held"], "TMF622: заказ нового жильца ждёт");
  assert.equal((await s.post(`${D}/app/takeover`, { serial: "DLCM0207" }, { Authorization: `Bearer ${await phoneToken("+7 702 811 30 07")}` })).body.code, "ONT_BUSY", "второй запрос по тому же ONT — нельзя");
  const old = await app(oldAcc);
  assert.equal(old.takeover?.id, t.id, "прежний жилец видит запрос в кабинете");
  assert.ok(old.messages.some((m: any) => /Новый жилец хочет подключить интернет/.test(m.content)));
  ok(await post(oldAcc, `takeover/${t.id}`, { answer: "LEFT" }));
  await s.settle(600);
  assert.equal((await app(oldAcc)).status, "CLOSED");
  assert.equal(ok(await s.get(`${D}/app/takeover/${t.id}`, NEW)).status, "approved");
  assert.equal((await tenant("Чужой Человек", "+7 705 811 40 07", "DLCM0207")).body.code, "ONT_RESERVED", "ONT закреплён за тем, кто просил");
  ok(await tenant("Новый Жилец", "+7 701 811 30 07", "DLCM0207"), 201);
  assert.equal(ok(await s.get(`${D}/app/takeover/${t.id}`, NEW)).status, "completed");
});

test("смена жильца: без ответа 72 ч — договор прежнего отключается сам; «я здесь живу» — спор, ONT за прежним", async () => {
  await s.setDate("2028-09-01");
  const a = ok(await tenant("Молчащий Жилец", "+7 700 811 20 09", "DLCM0209"), 201);
  const b = ok(await tenant("Живущий Жилец", "+7 700 811 20 10", "DLCM0210"), 201);
  await s.settle(800);
  const NEW = { Authorization: `Bearer ${await phoneToken("+7 701 811 30 09")}` };
  const t1 = ok(await s.post(`${D}/app/takeover`, { serial: "DLCM0209" }, NEW));
  const t2 = ok(await s.post(`${D}/app/takeover`, { serial: "DLCM0210" }, NEW));
  ok(await post(b.billingAccount.id, `takeover/${t2.id}`, { answer: "LIVE_HERE" }));
  assert.equal(ok(await s.get(`${D}/app/takeover/${t2.id}`, NEW)).status, "rejected", "спор — решит DALACOM по документам");
  assert.notEqual((await app(b.billingAccount.id)).status, "CLOSED", "услуга прежнего жильца без изменений");
  const att: any = (await s.get(`${D}/attention?open=1`)).body;
  assert.ok((Array.isArray(att) ? att : att.items ?? []).some((x: any) => x.type === "TENANT_DISPUTE"), "задача оператору: спор при смене жильца");
  await s.setDate("2028-09-05");
  await s.settle(600);
  assert.equal(ok(await s.get(`${D}/app/takeover/${t1.id}`, NEW)).status, "approved", "72 ч без ответа — таймаут");
  assert.equal((await app(a.billingAccount.id)).status, "CLOSED", "договор прежнего жильца отключён (TENANT_CHANGE)");
});
