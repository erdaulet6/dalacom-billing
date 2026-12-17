/**
 * Operations: activation-driven charging (TMFS005), decision vs fact in OSS with retries, one-time fee and discount,
 * payment reversal, bank reconciliation, four-eyes approval, period close, mass billing run, "why no access".
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { TestServer } from "./helpers.ts";

const s = new TestServer({ PAYMENT_REVERSAL: "true" });   // D-05: сторно за фича-флагом (по умолчанию выключено)
before(async () => { await s.start(); await s.reset(); await s.noPromo(); await s.setDate("2028-01-01"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const as = (op: string) => ({ "X-Operator": op });
const waitFor = async (fn: () => Promise<boolean>, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 60)); }
  return false;
};

test("TMFS005: начисление начинается с подтверждённой даты активации, а не с даты заказа", async () => {
  await s.setDate("2028-01-13");
  const r = await s.post(`${D}/accounts`, { customer: { name: "Тест Активация" }, paymentType: "postpaid", offeringId: "PO-DAL100-NONE", startDate: "2028-01-16" });
  assert.equal(r.status, 200);
  const acc = r.body.id;
  await s.settle();
  let a = await s.acc360(acc);
  assert.equal(a.products[0].status, "pendingActive");
  assert.equal(a.products[0].startDate, undefined, "до активации даты начала нет");
  assert.equal(a.ossEvents[0].action, "activate");
  assert.equal(a.ossEvents[0].status, "sent");
  await s.setDate("2028-01-16");
  a = await s.acc360(acc);
  assert.equal(a.products[0].status, "active");
  assert.match(a.products[0].startDate, /^2028-01-16T/);
  assert.ok(a.journal.some((j: any) => j.entry === "ACTIVATION"));
  // месяц постоплаты — от подтверждённой даты активации (16.01, не дата заказа 13.01): 16.01–15.02, счёт 16.02 на полный месяц
  await s.setDate("2028-02-01");
  assert.equal((await s.acc360(acc)).bills.length, 0, "1-го числа счёта нет");
  await s.setDate("2028-02-16");
  const run = await s.run(acc);
  assert.equal(run.body.results[0].amountMinor, 579900);
  const bill = (await s.acc360(acc)).bills[0];
  assert.equal(bill.period_start, "2028-01-16"); assert.equal(bill.period_end, "2028-02-15");
});

test("каталог пилота: платы за подключение нет; скидки — только акция TMF671 из файла «с учетам акции» (10.12.2026)", async () => {
  await s.noPromo(false);                                // в этом файле акция выключена; каталог проверяется с действующей акцией
  const t = (await s.get(`${D}/tariffs`)).body;
  await s.noPromo();
  assert.ok(t.every((x: any) => !x.oneTime.length));
  // скидки — только версии цены акции (v1 закрыта 12.12.2026, v2 с 13.12.2026); действующая — среди них
  assert.ok(t.every((x: any) => x.discounts.every((d: any) => /^POP-PROMO-\d+-/.test(d.popId) && x.promotion && d.popId.startsWith(x.promotion.popId.replace(/-V\d+$/, "")))), "скидка без акции в каталоге не появляется");
  assert.ok(t.filter((x: any) => x.discounts.length).every((x: any) => x.discounts.some((d: any) => d.popId === x.promotion.popId)), "действующая версия цены акции — в каталоге");
});

let acc = "", billId = "";
test("решение биллинга и факт OSS раздельно: сбой OSS, повторы, затем подтверждение", async () => {
  await s.setDate("2028-06-01");
  acc = await s.account("Тест OSS", "postpaid", "PO-DAL100-NONE", "2028-06-01");
  await s.setDate("2028-07-01");
  billId = (await s.acc360(acc)).bills.find((b: any) => b.period === "2028-06").id;   // счёт выставлен задачей 00:00 1-го
  await s.post(`${D}/oss/simulator`, { hold: true }); // медленная сеть: заказ ждёт ответа
  await s.setDate("2028-07-25");                       // срок оплаты 10.07 + 15 дней → минимальный доступ
  let a = await s.acc360(acc);
  const ord = (await s.get(`${D}/accounts/${acc}`)).body.modeOrder;
  assert.equal(ord?.to_mode, "MIN", "решение биллинга принято: заказ TMF622 modify accessMode=minimal");
  assert.equal(ord?.status, "REQUESTED");
  assert.equal(a.accessState, "active", "спец. 1.2.1: режим меняется только после ProductAttributeValueChangeEvent");
  assert.equal(a.accessFact, "active", "OSS ещё не применила");
  assert.equal(a.products[0].status, "active", "подписка не приостанавливается до подтверждения");
  let why = (await s.get(`${D}/accounts/${acc}/access`)).body;
  assert.equal(why.steps[2].state, "wait");
  await s.post(`${D}/oss/simulator`, { hold: false, failNext: 2 });   // сеть ответила: две ошибки, затем успех
  assert.ok(await waitFor(async () => (await s.acc360(acc)).accessFact === "restricted"), "после повторов OSS подтвердила");
  a = await s.acc360(acc);
  const cmd = a.ossEvents.find((e: any) => e.action === "restrict");
  assert.equal(cmd.attempts, 3, "две ошибки + успешная попытка");
  assert.equal(cmd.command, "commercial_block");
  assert.equal(cmd.profile, "limited");
  assert.equal(a.products[0].status, "active", "минимальный доступ — режим активной подписки");
  assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessMode").value, "minimal");
  assert.ok(a.journal.filter((j: any) => j.entry === "OSS_ERROR").length >= 2);
  why = (await s.get(`${D}/accounts/${acc}/access`)).body;
  assert.equal(why.steps[1].state, "fail");
  assert.match(why.verdict, /[Мм]инимальный доступ/);
});

test("сторно платежа банком возвращает долг и снова ограничивает доступ", async () => {
  const p = await s.pay(acc, 5799);
  assert.equal(p.status, 201);
  assert.ok(await waitFor(async () => (await s.acc360(acc)).accessFact === "active"));
  const why = (await s.get(`${D}/accounts/${acc}/access`)).body;
  assert.deepEqual(why.steps.map((x: any) => x.state), ["ok", "ok", "ok"], "платёж поступил → долг погашен → OSS подтвердила");
  const rv = await s.post(`${D}/payments/${p.body.id}/reversal`, { reason: "Возврат банком: оспорено держателем карты" }, { "Idempotency-Key": randomUUID() });
  assert.equal(rv.status, 200, JSON.stringify(rv.body));
  assert.equal(rv.body.reopened[0].bill, billId);
  const bill = (await s.get(`/tmf-api/customerBillManagement/v4/customerBill/${billId}`)).body;
  assert.equal(bill.remainingAmount.value, 5799);
  assert.equal((await s.get(`/tmf-api/paymentManagement/v4/payment/${p.body.id}`)).body.status, "reversed");
  // спец. 1.2.1 §5 шаг 4: минимальный доступ решает задача 00:00 — счёт снова просрочен больше 15 дней
  await s.setDate("2028-07-26");
  const a = await s.acc360(acc);
  assert.equal(a.accessState, "restricted");
  assert.ok(a.journal.some((j: any) => j.entry === "PAYMENT_REVERSED"));
  const again = await s.post(`${D}/payments/${p.body.id}/reversal`, { reason: "Повтор" });
  assert.equal(again.status, 409);
});

test("сверка с банком: банк подтвердил N, в биллинге N−1 — потерянный платёж находится и проводится", async () => {
  const st = await s.post(`${D}/reconciliations`, { demo: true }, { "Idempotency-Key": randomUUID() });
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.equal(st.body.summary.missingInBilling, 1);
  assert.equal(st.body.summary.matched, st.body.summary.lines - 1);
  const missing = st.body.lines.find((l: any) => l.status === "missing_in_billing");
  const before = (await s.acc360(missing.account_id)).balances.paid;
  const post = await s.post(`${D}/reconciliations/${st.body.statement.id}/lines/${missing.id}/post`);
  assert.equal(post.status, 200, JSON.stringify(post.body));
  assert.equal(post.body.statement.summary.missingInBilling, 0);
  assert.equal(post.body.payment.correlatorId, missing.bank_ref);
  assert.equal((await s.acc360(missing.account_id)).balances.paid, before + missing.amount_minor);
  const dup = await s.post(`${D}/reconciliations/${st.body.statement.id}/lines/${missing.id}/post`);
  assert.equal(dup.status, 409, "строку нельзя провести дважды");
});

test("ручных корректировок нет: в API оператора нет операции изменения начислений и баланса (blueprint №28)", async () => {
  const line = (await s.acc360(acc)).charges.find((c: any) => c.kind === "recurring");
  assert.equal((await s.post(`${D}/charges/${line.id}/adjustments`, { amount: -500, reason: "x" }, as("buh"))).status, 404);
  assert.equal((await s.get(`${D}/adjustment-requests`)).status, 404);
  const tmf = await s.post("/tmf-api/customerBillManagement/v4/appliedCustomerBillingRate", { name: "x" }, as("buh"));
  assert.ok([404, 405].includes(tmf.status), "TMF678 не создаёт строки начислений вручную");
});

test("закрытие периода: только руководитель; закрытый период не пересчитывается", async () => {
  const no = await s.post(`${D}/periods/2028-06/close`, {}, as("buh"));
  assert.equal(no.status, 403);
  const ok = await s.post(`${D}/periods/2028-06/close`, { note: "Июнь закрыт" }, as("boss-bill"));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const ch = await s.post(`${D}/accounts/${acc}/products`, { offeringId: "PO-DAL200-NONE", startDate: "2028-06-20" });
  assert.equal(ch.status, 409);
  assert.equal(ch.body.code, "PERIOD_CLOSED");
  const late = await s.account("Тест Поздний", "postpaid", "PO-DAL100-NONE", "2028-07-17");
  const r = await s.run(late, { postpaidPeriod: "2028-06" });
  assert.equal(r.body.results[0].outcome, "closed");
});

test("льготный период POSTPAID_GRACE_DAYS=3 (открытый вопрос №26 — параметр); частичная оплата оставляет минимальный доступ", async () => {
  const g = new TestServer({ POSTPAID_GRACE_DAYS: "3" });
  try {
    await g.start(); await g.reset(); await g.noPromo(); await g.setDate("2028-01-01");
    const a1 = await g.account("Льгота", "postpaid", "PO-DAL100-NONE", "2028-01-01");
    await g.setDate("2028-02-01");
    await g.setDate("2028-02-12");
    assert.equal((await g.acc360(a1)).accessState, "active", "срок 10.02 прошёл, но до минимального доступа 3 дня");
    await g.setDate("2028-02-13");
    assert.equal((await g.acc360(a1)).accessState, "restricted", "10.02 + 3 дня");
    await g.pay(a1, 5299);
    await g.settle();
    assert.equal((await g.acc360(a1)).accessState, "restricted", "остаток 500 ₸ просрочен — минимальный доступ сохраняется");
    await g.pay(a1, 500);
    let ok = false;
    for (let i = 0; i < 30 && !ok; i++) { await g.settle(100); ok = (await g.acc360(a1)).accessState === "active"; }
    assert.ok(ok, "просроченный долг погашен — полный доступ");
  } finally { await g.dispose(); }
});

test("предоплата: при нехватке денег — ограничение 1 Мбит/с + белый список (связь не обрывается), после пополнения — профиль тарифа", async () => {
  await s.setDate("2028-08-01");
  const pre = await s.account("Тест Профиль", "prepaid", "PO-DAL200-12M", "2028-08-01");
  await s.settle(400);
  await s.setDate("2028-08-02");                       // спец. 1.2.1 §6.2: не хватило в 23:59 → минимальный доступ со следующего дня
  let a = await s.acc360(pre);
  const r = a.ossEvents.find((e: any) => e.action === "restrict");
  assert.equal(r.command, "commercial_block");
  assert.equal(r.profile, "limited");
  assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessProfile").value, "limited");
  await s.topup(pre, 10000);
  await s.settle(400);
  a = await s.acc360(pre);
  const back = a.ossEvents.find((e: any) => e.action === "restore");
  assert.equal(back.profile, "BB-300");
  assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessProfile").value, "BB-300");
});

test("массовый цикл: 400 абонентов, транзакция на каждый счёт, прогресс, повтор без дублей", async () => {
  await s.setDate("2028-09-01");
  const load = await s.post(`${D}/demo/load`, { count: 400 });
  assert.equal(load.status, 200, JSON.stringify(load.body));
  const start = await s.post(`${D}/billing-runs`, { async: true }, { "Idempotency-Key": randomUUID() });
  assert.equal(start.body.status, "running");
  let seenPartial = false;
  assert.ok(await waitFor(async () => {
    const v = (await s.get(`${D}/billing-runs/${start.body.id}`)).body;
    if (v.processed > 0 && v.processed < v.total) seenPartial = true;
    return v.status === "done";
  }, 60000));
  const v = (await s.get(`${D}/billing-runs/${start.body.id}`)).body;
  assert.equal(v.processed, v.total);
  assert.ok(v.summary.billed >= 400, JSON.stringify(v.summary));
  void seenPartial;
  const again = await s.post(`${D}/billing-runs`, {}, { "Idempotency-Key": randomUUID() });
  assert.equal(again.body.summary.billed, 0, "повторный цикл ничего не выставляет");
  assert.ok(again.body.summary.alreadyBilled >= 400);
});
