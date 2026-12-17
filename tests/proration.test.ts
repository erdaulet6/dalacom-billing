/**
 * Перерасчёт: подключение в середине месяца (ручная сверка суммы), корректировка с причиной, сохранность истории,
 * версии цен и смена тарифа с даты.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.testTariffs(); await s.setDate("2029-01-01"); });
after(() => s.dispose());

const BILLS = "/tmf-api/customerBillManagement/v4/customerBill";
const ACBR = "/tmf-api/customerBillManagement/v4/appliedCustomerBillingRate";
let acc = "", billId = "", lineId = "", productId = "";

test("подключение 17.01: месяц постоплаты 17.01–16.02 — полный, 6 000,00 ₸ (5 172,41 без НДС + НДС 827,59), счёт 17.02, срок 26.02", async () => {
  // решение пользователя 10.12.2026: месяц постоплаты от дня подключения — первого неполного календарного месяца больше нет
  await s.setDate("2029-01-17");
  acc = await s.account("Тест Перерасчёт", "postpaid", s.tariff.home100, "2029-01-17");
  productId = (await s.acc360(acc)).products[0].id;
  await s.setDate("2029-02-01");
  assert.equal((await s.acc360(acc)).bills.length, 0, "1-го числа счёта нет");
  await s.setDate("2029-02-17");
  // счёт выставлен задачей 00:00 17.02 (на следующий день после месяца)
  assert.equal((await s.run(acc)).body.results[0].outcome, "already_billed");
  billId = (await s.acc360(acc)).bills[0].id;
  const bill = (await s.get(`${BILLS}/${billId}`)).body;
  assert.equal(bill.amountDue.value, 6000);
  assert.equal(bill.taxExcludedAmount.value, 5172.41);
  assert.equal(bill.paymentDueDate, "2029-02-26T23:59:59+05:00");
  const lines = (await s.get(`${ACBR}?bill.id=${billId}`)).body;
  assert.equal(lines.length, 1);
  lineId = lines[0].id;
  const ch = Object.fromEntries(lines[0].characteristic.map((c: any) => [c.name, c.value]));
  assert.equal(ch.days, 31);
  assert.equal(ch.periodDays, 31);
  assert.equal(ch.priceVersion, "1");
  assert.equal(ch.unitPrice, 6000);
  assert.equal(lines[0].periodCoverage.startDateTime, "2029-01-17T00:00:00+05:00");
  assert.equal(lines[0].periodCoverage.endDateTime, "2029-02-16T23:59:59+05:00");
  assert.match(lines[0].description, /5 172,41 ₸ без НДС × полный месяц 17\.01\.2029 — 16\.02\.2029 \(31 дн\.\)/);
});

test("ручной корректировки начисления нет (blueprint №28): операции нет, начисление и счёт не меняются", async () => {
  const r = await s.post(`/dalacom/v1/charges/${lineId}/adjustments`, { amount: -903.23, reason: "Компенсация" });
  assert.equal(r.status, 404);
  assert.equal((await s.get(`${BILLS}/${billId}`)).body.amountDue.value, 6000);
  assert.equal((await s.get(`${ACBR}/${lineId}`)).body.taxIncludedAmount.value, 6000);
});

test("новая версия цены (без НДС) не меняет выставленный счёт", async () => {
  const p = await s.post(`/dalacom/v1/tariffs/${s.tariff.home100}/prices`, { amount: 7000, validFrom: "2029-02-24" });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.version, "2");
  assert.equal(p.body.amountMinor, 812000, "7 000 ₸ без НДС → 8 120 ₸ к оплате");
  const bill = (await s.get(`${BILLS}/${billId}`)).body;
  assert.equal(bill.amountDue.value, 6000);
  const line = (await s.get(`${ACBR}/${lineId}`)).body;
  assert.equal(Object.fromEntries(line.characteristic.map((x: any) => [x.name, x.value])).priceVersion, "1");
});

test("смена тарифа с 03.03: месяц 17.02–16.03 делится по дням и тарифам (пропорция по 28 дням); новая версия цены действующему не применяется (F1)", async () => {
  const early = await s.post(`/dalacom/v1/products/${productId}/tariff-change`, { offeringId: s.tariff.home300, effectiveDate: "2029-01-20" });
  assert.equal(early.status, 422, "дата внутри выставленного периода запрещена");
  assert.equal(early.body.code, "PERIOD_ALREADY_CHARGED");
  const r = await s.post(`/dalacom/v1/products/${productId}/tariff-change`, { offeringId: s.tariff.home300, effectiveDate: "2029-03-03" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.setDate("2029-03-17");
  const next = (await s.acc360(acc)).bills.find((b: any) => b.period_start === "2029-02-17");
  assert.ok(next, "счёт за 17.02–16.03 выставлен 17.03 задачей 00:00");
  // месяц 17.02–16.03 = 28 дней. Цена закреплена за продуктом (решение PO F1, 15.12.2026): новая версия Дом 100 v2 с 24.02 — для
  // новых подключений, действующий абонент остаётся на v1. Дом 100 v1 (5 172,41) 17.02–02.03 = 14 дн. → 2 586,21 + НДС 413,79 = 3 000,00;
  // Дом 300 (7 750) 03–16.03 = 14 дн., из них 13–16.03 — минимальный доступ (первый счёт, срок 26.02, не оплачен → с 13.03):
  // 10 дн. → 2 767,86 + НДС 442,86 = 3 210,72
  assert.equal(next.amount_minor, 300000 + 321072);
  const lines = (await s.get(`${ACBR}?bill.id=${next.id}`)).body;
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l: any) => Object.fromEntries(l.characteristic.map((x: any) => [x.name, x.value])).priceVersion === "1"), "v2 действующему не начисляется (F1)");
  assert.equal((await s.get(`${BILLS}/${billId}`)).body.amountDue.value, 6000, "первый счёт не меняется");
});

test("округление настраивается: правило и шаг в /config", async () => {
  const c = (await s.get("/dalacom/v1/config")).body;
  assert.equal(c.currency, "KZT");
  assert.equal(c.rounding.mode, "half-up");
  assert.equal(c.rounding.unitMinor, 1);
  assert.equal(c.timeZone, "Asia/Almaty");
  assert.equal(c.vat.demo, false, "НДС 16 % по НК РК, цены каталога без НДС");
  assert.equal(c.vat.rateBp, 1600);
  assert.equal(c.dueAfterDays, 9, "счёт на следующий день после месяца постоплаты, оплатить за 9 дней");
  assert.equal(c.dunning.graceDays, 15);
});
