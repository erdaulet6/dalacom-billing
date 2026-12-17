/**
 * Аванс по blueprint биллинга v2: расчётный день = дата подключения, полный месяц без пропорции.
 * Подключение с нулевым балансом → списание не прошло, минимальный доступ (без долга) → пополнение 7 500 ₸ →
 * списано 5 799 ₸ (Dalacom 100) на месяц вперёд, остаток 1 701 ₸, полный доступ, новый расчётный день → повтор ничего не списывает.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.noPromo(); await s.setDate("2028-01-05"); });
after(() => s.dispose());

const BUCKET = "/tmf-api/prepayBalanceManagement/v4/bucket";
let acc = "";

test("подключение с нулевым балансом: списание не прошло — ждём до 23:59, минимальный доступ со следующего дня, долга нет (спец. 1.2.1 §6.2)", async () => {
  acc = await s.account("Тест Предоплата", "prepaid", "PO-DAL100-NONE", "2028-01-05");
  await s.settle(400);
  let a = await s.acc360(acc);
  assert.equal(a.accessState, "active", "в день подключения режим не меняется до 23:59");
  assert.ok(a.journal.some((j: any) => j.entry === "DEBIT_REJECTED" && /ждём до 23:59/.test(j.text)));
  await s.setDate("2028-01-06");
  a = await s.acc360(acc);
  assert.ok(a.journal.some((j: any) => j.entry === "DEBIT_REJECTED" && /^23:59: баланса не хватает/.test(j.text)));
  assert.equal(a.walletOps.filter((w: any) => w.kind === "period_debit").length, 0, "ничего не списано");
  assert.equal(a.accessState, "restricted");
  assert.equal(a.accessReason, "insufficient_funds");
  assert.equal(a.products[0].status, "active");
  assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessMode").value, "minimal");
  assert.equal(a.balances.wallet, 0, "долга нет");
});

test("пополнение 7 500 ₸ → списание 5 799 ₸ на месяц вперёд → остаток 1 701 ₸, полный доступ, расчётный день — дата пополнения", async () => {
  await s.setDate("2028-01-09");
  const t = await s.topup(acc, 7500);
  assert.equal(t.status, 201, JSON.stringify(t.body));
  await s.settle(400);
  const a = await s.acc360(acc);
  const ok = a.walletOps.filter((w: any) => w.kind === "period_debit" && w.status === "completed");
  assert.equal(ok.length, 1);
  assert.equal(ok[0].amount_minor, 579900);
  assert.equal(ok[0].period, "2028-01-09");
  assert.equal(a.balances.wallet, 170100);
  assert.equal((await s.get(`${BUCKET}/BKT-${acc}`)).body.remainingValue.amount, 1701);
  assert.equal(a.accessState, "active");
  assert.ok(a.ossEvents.some((e: any) => e.action === "restore" && e.status === "confirmed"));
  const charge = a.charges.find((c: any) => c.kind === "recurring");
  assert.equal(charge.cover_start, "2028-01-09");
  assert.equal(charge.cover_end, "2028-02-08");
  assert.equal(charge.amount_minor, 579900, "полный месяц без пропорции");
});

test("повторный запуск цикла и тики: второго списания до расчётного дня нет", async () => {
  await s.run(acc);
  await s.post("/dalacom/v1/tick");
  await s.setDate("2028-02-08");
  const a = await s.acc360(acc);
  assert.equal(a.walletOps.filter((w: any) => w.kind === "period_debit" && w.status === "completed").length, 1);
  assert.equal(a.balances.wallet, 170100);
});

test("расчётный день 09.02: баланса 1 701 ₸ не хватает — до 23:59 режим прежний, с 10.02 минимальный доступ, ничего не списано", async () => {
  await s.setDate("2028-02-09");
  await s.settle(400);
  assert.equal((await s.acc360(acc)).accessState, "active");
  await s.setDate("2028-02-10");
  await s.settle(400);
  const a = await s.acc360(acc);
  assert.equal(a.accessState, "restricted");
  assert.equal(a.balances.wallet, 170100);
});

test("обзор отличает пополнение кошелька от списания за услугу", async () => {
  const o = (await s.get("/dalacom/v1/overview?period=2028-01")).body;
  assert.ok(o.topups >= 750000);
  assert.ok(o.debits >= 579900);
  const j = (await s.get(`/dalacom/v1/journal?accountId=${acc}`)).body;
  assert.ok(["TOPUP", "PERIOD_DEBIT", "DEBIT_REJECTED"].every((k) => j.some((x: any) => x.entry === k)));
  assert.equal(j.find((x: any) => x.entry === "PERIOD_DEBIT").amount_minor, -579900);
});

test("ручных корректировок нет: оператор не может изменить баланс (403)", async () => {
  const r = await s.post("/tmf-api/prepayBalanceManagement/v4/adjustBalance", {
    amount: { amount: -2000, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, reason: "Тест",
  }, { "X-Operator": "kassir" });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "MANUAL_CORRECTION_FORBIDDEN");
  assert.equal((await s.acc360(acc)).balances.wallet, 170100);
});
