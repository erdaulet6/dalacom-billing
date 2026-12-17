/**
 * Постоплата по blueprint биллинга v2: счёт 5 799 ₸ (Dalacom 100) 1-го числа, срок до 10-го → просрочка; через 15 дней после срока —
 * минимальный доступ (TMF622 modify, подписка остаётся активной) → 2 000 ₸ (частичная оплата, минимальный доступ сохраняется)
 * → 3 799 ₸ (счёт закрыт, полный доступ возвращается тем же заказом modify).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.noPromo(); await s.setDate("2028-01-01"); });
after(() => s.dispose());

const BILLS = "/tmf-api/customerBillManagement/v4/customerBill";
const PROD = "/tmf-api/productInventory/v4/product";
const ORDERS = "/tmf-api/productOrderingManagement/v4/productOrder";
let acc = "", billId = "", productId = "";
const mode = (p: any) => p.productCharacteristic.find((c: any) => c.name === "accessMode")?.value;

test("выставление счёта 5 799 ₸ за закрытый период: 1-го числа, срок оплаты до 10-го", async () => {
  await s.setDate("2027-12-01");
  acc = await s.account("Тест Постоплата", "postpaid", "PO-DAL100-NONE", "2027-12-01");
  productId = (await s.acc360(acc)).products[0].id;
  const early = await s.run(acc, { postpaidPeriod: "2027-12" });
  assert.equal(early.status, 422, "незакрытый период не выставляется");
  assert.equal(early.body.code, "PERIOD_NOT_CLOSED");
  await s.setDate("2028-01-01");
  const r = await s.run(acc);
  assert.equal(r.status, 200);
  // спец. 1.2.1 §5 шаг 2: счёт выставила задача 00:00 1-го числа; ручной запуск его не дублирует
  assert.equal(r.body.results[0].outcome, "already_billed");
  const bills = (await s.acc360(acc)).bills;
  assert.equal(bills.length, 1);
  assert.equal(bills[0].amount_minor, 579900);
  billId = bills[0].id;
  const bill = (await s.get(`${BILLS}/${billId}`)).body;
  assert.equal(bill.amountDue.value, 5799);
  assert.equal(bill.state, "sent");
  assert.equal(bill.paymentDueDate, "2028-01-10T23:59:59+05:00");
  assert.equal(bill.billingPeriod.startDateTime, "2027-12-01T00:00:00+05:00");
  assert.equal(bill.taxIncludedAmount.value, 5799);
  assert.equal(bill.taxExcludedAmount.value, 4999.14, "цена в каталоге без НДС, НДС 16 % сверху");
});

test("после срока — просрочка, но полный доступ; минимальный доступ через 15 дней после срока (25-го)", async () => {
  await s.setDate("2028-01-10");
  assert.equal((await s.acc360(acc)).balances.overdue, 0, "10-е — ещё в срок");
  await s.setDate("2028-01-11");
  let a = await s.acc360(acc);
  assert.equal(a.balances.overdue, 579900);
  assert.equal(a.accessState, "active", "до 25-го доступ полный");
  await s.setDate("2028-01-25");
  await s.settle();
  a = await s.acc360(acc);
  assert.equal(a.accessState, "restricted");
  assert.equal(a.accessReason, "overdue");
  const ev = a.ossEvents.find((e: any) => e.action === "restrict");
  assert.equal(ev.command, "commercial_block");
  assert.equal(ev.profile, "limited");
  assert.equal(ev.status, "confirmed");
  assert.match(ev.reason, /минимальный доступ с 2028-01-25/);
  const p = (await s.get(`${PROD}/${productId}`)).body;
  assert.equal(p.status, "active", "подписка остаётся активной — меняется только режим");
  assert.equal(mode(p), "minimal");
  const order = (await s.get(`${ORDERS}?category=accessModeChange`)).body.find((o: any) => o.billingAccount?.id === acc);
  assert.equal(order.state, "completed");
  assert.equal(order.productOrderItem[0].action, "modify");
  assert.equal(order.productOrderItem[0].product.productCharacteristic[0].value, "minimal");
  const ba = (await s.get(`/tmf-api/accountManagement/v4/billingAccount/${acc}`)).body;
  assert.equal(ba.paymentStatus, "overdue");
});

test("частичная оплата 2 000 ₸ уменьшает долг, минимальный доступ сохраняется", async () => {
  const r = await s.pay(acc, 2000);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.paymentItem[0].item.id, billId);
  const bill = (await s.get(`${BILLS}/${billId}`)).body;
  assert.equal(bill.state, "partiallyPaid");
  assert.equal(bill.remainingAmount.value, 3799);
  await s.settle();
  const a = await s.acc360(acc);
  assert.equal(a.balances.overdue, 379900);
  assert.equal(a.accessState, "restricted");
  assert.equal(a.ossEvents.filter((e: any) => e.action === "restore").length, 0);
});

test("оплата 3 799 ₸ закрывает счёт — полный доступ тем же заказом TMF622 modify", async () => {
  const r = await s.pay(acc, 3799);
  assert.equal(r.status, 201);
  const bill = (await s.get(`${BILLS}/${billId}`)).body;
  assert.equal(bill.state, "settled");
  assert.equal(bill.appliedPayment.length, 2);
  await s.settle();
  const a = await s.acc360(acc);
  assert.equal(a.balances.outstanding, 0);
  assert.equal(a.accessState, "active");
  const restore = a.ossEvents.find((e: any) => e.action === "restore");
  assert.equal(restore.payment, r.body.id);
  assert.equal(restore.status, "confirmed");
  assert.equal(mode((await s.get(`${PROD}/${productId}`)).body), "full");
  const kinds = a.journal.map((j: any) => j.entry);
  for (const k of ["BILL_ISSUED", "PAYMENT", "ACCESS_RESTRICT", "ACCESS_RESTORE"]) assert.ok(kinds.includes(k), k);
});

test("в счёт за январь входят только дни полного доступа (минимальный доступ 25.01 — день оплаты не начисляется)", async () => {
  await s.setDate("2028-02-01");
  // счёт выставлен задачей 00:00 1-го числа (спец. 1.2.1 §5 шаг 2)
  const jan = (await s.acc360(acc)).bills.find((b: any) => b.period === "2028-01");
  assert.ok(jan, "счёт за январь выставлен 01.02");
  // минимальный доступ подтверждён 25.01, полный — тоже 25.01 (оплата в тот же день) → 0 дней минимального доступа
  assert.equal(jan.amount_minor, 579900);
});

test("повторный запуск цикла не создаёт второй счёт", async () => {
  const r = await s.run(acc);
  assert.equal(r.body.results[0].outcome, "already_billed");
  const bills = (await s.get(`${BILLS}?billingAccount.id=${acc}`)).body;
  assert.equal(bills.length, 2);
});
