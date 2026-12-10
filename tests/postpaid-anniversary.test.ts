/**
 * Постоплата: расчётный месяц от дня подключения (решение пользователя 10.12.2026).
 *   подключился 13.12 → месяц 13.12–12.01, счёт 13.01 на полный месяц (без пропорции по календарю), оплатить до 22.01;
 *   дни Hold внутри месяца не начисляются (пропорция по дням ЭТОГО месяца);
 *   минимальный доступ через 15 дней после срока; 45 дней минимального доступа без оплаты → договор закрыт (NON_PAYMENT),
 *   долг остаётся на лицевом счёте, предупреждения за 7, 3 и 1 день.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-12-13"); });
after(() => s.dispose());

const BILLS = "/tmf-api/customerBillManagement/v4/customerBill";
const D = "/dalacom/v1";
const APP = { Authorization: "Bearer demo-app-token" };
let a1 = "", a2 = "";

test("подключился 13.12 → счёт 13.01 за 13.12–12.01 на полный месяц, оплатить до 22.01", async () => {
  a1 = await s.account("Месяц от подключения", "postpaid", "PO-DAL100-NONE", "2027-12-13");
  a2 = await s.account("Закрытие за неуплату", "postpaid", "PO-DAL100-NONE", "2027-12-13");
  const early = await s.run(a1, { postpaidPeriod: "2028-01" });   // месяц 13.12–12.01 — ключ по месяцу окончания (месяц счёта)
  assert.equal(early.status, 422, "месяц 13.12–12.01 ещё идёт");
  assert.equal(early.body.code, "PERIOD_NOT_CLOSED");
  await s.setDate("2028-01-01");
  assert.equal((await s.acc360(a1)).bills.length, 0, "1-го числа счёт больше не выставляется");
  await s.setDate("2028-01-12");
  assert.equal((await s.acc360(a1)).bills.length, 0, "12.01 — месяц ещё не закончился");
  await s.setDate("2028-01-13");
  const bills = (await s.acc360(a1)).bills;
  assert.equal(bills.length, 1, "счёт выставлен задачей 00:00 13.01");
  const bill = (await s.get(`${BILLS}/${bills[0].id}`)).body;
  assert.equal(bill.billDate.slice(0, 10), "2028-01-13");
  assert.equal(bill.billingPeriod.startDateTime, "2027-12-13T00:00:00+05:00");
  assert.equal(bill.billingPeriod.endDateTime, "2028-01-12T23:59:59+05:00");
  assert.equal(bill.paymentDueDate, "2028-01-22T23:59:59+05:00");
  const charges = (await s.acc360(a1)).charges.filter((c: any) => c.bill_id === bills[0].id && c.kind === "recurring");
  assert.equal(charges.length, 1, "одна строка абонплаты — месяц не делится по календарю");
  assert.equal(charges[0].days, 31);
  assert.equal(charges[0].period_days, 31);
  assert.equal(charges[0].amount_minor, 579900, "полный месяц = ровно цена тарифа с НДС (D-02)");
  const again = await s.run(a1);
  assert.equal(again.body.results[0].outcome, "already_billed", "повторный запуск не выставляет второй счёт");
});

test("Hold 10 дней внутри месяца 13.01–12.02 не начисляются: 21 из 31 дня", async () => {
  await s.pay(a1, 5799);
  await s.setDate("2028-01-20");
  const r = await s.post(`${D}/app/accounts/${a1}/hold`, { days: 10 }, APP);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settle(600);
  await s.setDate("2028-02-13");
  const a = await s.acc360(a1);
  const bill = a.bills.find((b: any) => b.period_start === "2028-01-13");
  assert.ok(bill, JSON.stringify(a.bills));
  assert.equal(bill.period_end, "2028-02-12");
  assert.equal(bill.due_date, "2028-02-22");
  const line = a.charges.find((c: any) => c.bill_id === bill.id && c.kind === "recurring");
  assert.equal(line.period_days, 31, "пропорция по дням этого расчётного месяца");
  assert.equal(line.days, 21, line.formula);
  assert.match(line.formula, /10 дн\. Hold не начисляются/);
});

test("45 дней минимального доступа без оплаты → договор закрыт (NON_PAYMENT), долг остаётся, предупреждения 7/3/1", async () => {
  // счёт 13.01, срок 22.01, минимальный доступ с 06.02 (срок + 15 дней) — день 1; закрытие в 00:00 дня 46 = 22.03
  let a = await s.acc360(a2);
  assert.equal(a.accessState, "restricted", "с 06.02 — минимальный доступ");
  assert.equal(a.minStart, "2028-02-06");
  await s.setDate("2028-03-21");
  a = await s.acc360(a2);
  assert.equal(a.status, "OPEN");
  const warn = a.messages.map((m: any) => JSON.stringify(m)).filter((t: string) => /договор будет закрыт/.test(t));
  assert.equal(warn.length, 3, "предупреждения за 7, 3 и 1 день — по одному разу");
  await s.setDate("2028-03-22");
  await s.settle(600);
  a = await s.acc360(a2);
  assert.equal(a.status, "CLOSED", "день 46 — договор закрыт");
  assert.ok(a.balances.outstanding > 0, "долг остаётся на лицевом счёте");
  assert.ok(a.journal.some((j: any) => j.entry === "COLLECTION"), "долг передан во взыскание");
  assert.ok(a.messages.some((m: any) => /Договор закрыт/.test(JSON.stringify(m))));
  // the 0 ₸ months on minimal access: no new bills after the first partial one
  assert.ok(a.bills.every((b: any) => b.amount_minor > 0));
});
