/**
 * Надёжность: повтор оплаты/пополнения, конфликт ключа, одновременные операции, повторный запуск цикла,
 * сохранность журнала и событий после перезапуска.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.noPromo(); await s.setDate("2028-01-01"); });
after(() => s.dispose());

const PAY = "/tmf-api/paymentManagement/v4/payment";
let acc = "", billId = "", pre = "";

test("подготовка: счёт на 5 799 ₸ (Dalacom 100)", async () => {
  await s.setDate("2027-12-01");
  acc = await s.account("Тест Надёжность", "postpaid", "PO-DAL100-NONE", "2027-12-01");
  pre = await s.account("Тест Надёжность Предоплата", "prepaid", "PO-DAL100-NONE", "2027-12-01");
  await s.setDate("2028-01-01");
  billId = (await s.run(acc)).body.results[0].billId;
  assert.ok(billId);
});

test("повтор платежа с тем же ключом не проводит деньги дважды", async () => {
  const key = randomUUID();
  const a = await s.pay(acc, 1000, key);
  const b = await s.pay(acc, 1000, key);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(b.headers.get("idempotent-replayed"), "true");
  assert.equal(a.body.id, b.body.id);
  const pays = (await s.get(`${PAY}?account.id=${acc}`)).body;
  assert.equal(pays.length, 1);
  assert.equal((await s.acc360(acc)).balances.outstanding, 479900);
});

test("повтор по correlatorId (TMF676, спец. 1.2.1 D-07) → 409 DUPLICATE_PAYMENT, в сверку; конфликт Idempotency-Key → 409", async () => {
  const body = (v: number) => ({ account: { id: acc }, totalAmount: { unit: "KZT", value: v }, correlatorId: "BANK-TX-777", paymentMethod: { id: "PM-TEST" } });
  const a = await s.post(PAY, body(500));
  const b = await s.post(PAY, body(500));
  assert.equal(a.status, 201);
  assert.equal(b.status, 409);
  assert.equal(b.body.code, "DUPLICATE_PAYMENT");
  assert.equal(b.body["@type"], "Error");
  const key = randomUUID();
  const r1 = await s.pay(acc, 100, key);
  const r2 = await s.pay(acc, 100, key);
  assert.equal(r2.body.id, r1.body.id, "повтор того же вызова с Idempotency-Key — тот же платёж");
  const d = await s.pay(acc, 200, key);
  assert.equal(d.status, 409);
  assert.equal(d.body.code, "IDEMPOTENCY_KEY_REUSED");
  assert.equal((await s.acc360(acc)).balances.outstanding, 579900 - 100000 - 50000 - 10000);
});

test("непроводимый платёж — rejected; неизвестный ЛС — в очередь разбора; платёж на аванс — на баланс (blueprint №13, №5)", async () => {
  const before = (await s.acc360(acc)).balances;
  const t1 = await s.pay(acc, 10.555);
  assert.equal(t1.status, 201);
  assert.equal(t1.body.status, "rejected");
  assert.match(t1.body.description, /2 decimal/);
  const t2 = await s.pay(acc, -5);
  assert.equal(t2.body.status, "rejected");
  const t3 = await s.pay("LS-999999", 100);
  assert.equal(t3.body.status, "unidentified", "неопознанный платёж — в очередь ручного разбора");
  assert.ok((await s.get("/dalacom/v1/payments/unidentified")).body.some((q: any) => q.id === t3.body.id && q.status === "queued"));
  const t4 = await s.post(PAY, { totalAmount: { unit: "KZT", value: 1 } });
  assert.equal(t4.status, 400, "нарушение схемы Payment_Create (нет account, paymentMethod) — 400");
  assert.equal(t4.body.code, "SCHEMA_VALIDATION");
  const preBefore = (await s.acc360(pre)).balances.wallet;
  const t5 = await s.pay(pre, 100);
  assert.equal(t5.body.status, "succeeded");
  assert.match(t5.body.description, /на баланс/);
  assert.equal((await s.acc360(pre)).balances.wallet, preBefore + 10000);
  const empty = await s.post(PAY, { account: { id: "15463151" }, paymentMethod: {}, totalAmount: {} }, { "Idempotency-Key": randomUUID() });
  assert.equal(empty.status, 201, "пример из CTK TMF676: платёж без суммы на неизвестный счёт");
  assert.equal(empty.body.status, "rejected");
  for (const r of [t1, t2, empty]) assert.equal((await s.get(`${PAY}/${r.body.id}`)).body.status, "rejected");
  assert.deepEqual((await s.acc360(acc)).balances, before, "баланс и задолженность не изменились");
  const j = (await s.get("/dalacom/v1/journal?limit=500")).body.filter((x: any) => x.entry === "PAYMENT_REJECTED");
  assert.ok(j.length >= 4);
});

test("20 одновременных платежей и 10 одновременных дублей сохраняют согласованность", async () => {
  const before = (await s.acc360(acc)).balances.outstanding;
  const dupKey = randomUUID();
  const results = await Promise.all([
    ...Array.from({ length: 20 }, () => s.pay(acc, 10)),
    ...Array.from({ length: 10 }, () => s.pay(acc, 50, dupKey)),
  ]);
  assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.find((r) => r.status !== 201)?.body));
  assert.equal(new Set(results.slice(20).map((r) => r.body.id)).size, 1, "дубли вернули один и тот же платёж");
  const after = (await s.acc360(acc)).balances;
  assert.equal(before - after.outstanding, 20 * 1000 + 5000);
  // сумма разнесений = сумма оплат по счёту
  const bill = (await s.get(`/dalacom/v1/bills/${billId}`)).body;
  const allocated = bill.allocations.reduce((a: number, x: any) => a + x.amount_minor, 0);
  assert.equal(bill.bill.paid, allocated);
  assert.equal(bill.bill.outstanding, after.outstanding);
});

test("одновременные пополнения и запуски цикла: одно списание, верный баланс", async () => {
  const key = randomUUID();
  const ups = await Promise.all([
    ...Array.from({ length: 8 }, () => s.topup(pre, 1000)),
    ...Array.from({ length: 5 }, () => s.topup(pre, 2000, key)),
  ]);
  assert.ok(ups.every((r) => r.status === 201), JSON.stringify(ups.filter((r) => r.status !== 201).map((r) => [r.status, r.body?.message])));
  await Promise.all(Array.from({ length: 6 }, () => s.run(pre)));
  await s.settle(400);
  const a = await s.acc360(pre);
  // аванс: месяц списывается один раз в расчётный день, повторы и одновременные пополнения не дают второго списания
  const debits = a.walletOps.filter((w: any) => w.kind === "period_debit" && w.status === "completed");
  const since = debits.filter((w: any) => w.period >= "2028-01-01");
  assert.equal(since.length, 1, JSON.stringify(debits.map((w: any) => w.period)));
  assert.equal(a.accessState, "active");
  const runsPost = await Promise.all(Array.from({ length: 4 }, () => s.run(acc)));
  assert.ok(runsPost.every((r) => r.body.results[0].outcome === "already_billed"));
});

test("финансовый журнал, события и дата симуляции сохраняются после перезапуска", async () => {
  const j1 = (await s.get("/dalacom/v1/journal?limit=5000")).body.length;
  const e1 = (await s.get("/dalacom/v1/events?limit=5000")).body.length;
  const a1 = await s.acc360(acc);
  const c1 = (await s.get("/dalacom/v1/clock")).body.today;
  await s.restart();
  const j2 = (await s.get("/dalacom/v1/journal?limit=5000")).body; assert.equal(j2.length, j1, JSON.stringify(j2.slice(0, j2.length - j1).map((j: any) => [j.sim_time, j.entry, j.text])));
  assert.ok((await s.get("/dalacom/v1/events?limit=5000")).body.length >= e1);
  const a2 = await s.acc360(acc);
  assert.deepEqual(a2.balances, a1.balances);
  assert.equal(a2.payments.length, a1.payments.length);
  assert.equal((await s.get("/dalacom/v1/clock")).body.today, c1);
  // идемпотентность переживает перезапуск
  const key = randomUUID();
  const p1 = await s.pay(acc, 1, key);
  await s.restart();
  const p2 = await s.pay(acc, 1, key);
  assert.equal(p2.body.id, p1.body.id);
  assert.equal(p2.headers.get("idempotent-replayed"), "true");
});
