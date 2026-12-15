/**
 * Тест-кейсы из «billing_blueprint_v2.xlsx» (лист «Тест-кейсы биллинга», 22 сценария) — с теми же исходными данными и
 * ожидаемыми цифрами. Тариф — тестовая цена пилота: 3 000 ₸ без НДС → 3 480 ₸ с НДС 16 % («Параметры»).
 * Три независимых стенда, чтобы даты сценариев не пересекались: A — аванс, B — постоплата, C — платежи и прочие правила.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const D = "/dalacom/v1";
// тариф спецификации: 3 000 ₸ без НДС = 3 480 ₸ в месяц — тест заводит его сам через TMF620 (s.tariff.spec)
const MONTH = 348000;

const at = async (s: TestServer, date: string, time?: string) => {
  const r = await s.post(`${D}/clock`, { date, allowPast: true, ...(time ? { time } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settle(350);
};
async function open(s: TestServer, name: string, type: "prepaid" | "postpaid", startDate: string, extra: any = {}) {
  const r = await s.post(`${D}/accounts`, { customer: { name, phone: "+7 700 000 00 00", ...extra }, paymentType: type, offeringId: s.tariff.spec, startDate });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id as string;
}
const acc = (s: TestServer, id: string) => s.acc360(id);
const debits = async (s: TestServer, id: string) => (await acc(s, id)).walletOps.filter((w: any) => w.kind === "period_debit" && w.status === "completed").map((w: any) => w.period).sort();
const cycle = async (s: TestServer, id: string) => (await s.get(`${D}/accounts/${id}`)).body.products.map((p: any) => p.id);
const msgs = async (s: TestServer, id: string) => ((await s.get(`${D}/messages?accountId=${id}`)).body as any[]).map((m) => m.content);
const bill = async (s: TestServer, id: string, period: string) => (await s.run(id, { postpaidPeriod: period })).body.results[0];

/* ═══════════════ A — аванс ═══════════════ */
describe("A · аванс (расчётный день = дата подключения)", () => {
  const s = new TestServer();
  before(async () => { await s.start(); await s.reset(); await s.testTariffs(); await at(s, "2026-12-17"); });
  after(() => s.dispose());
  let rev = "", tc1 = "", tc8 = "", tc6 = "", tc14 = "", tc10 = "";

  test("№18 раскладка выручки: списание 18.12.2026 за 18.12–17.01, 3 000 ₸ без НДС → декабрь 1 354,84, январь 1 645,16", async () => {
    rev = await open(s, "№18 Раскладка", "prepaid", "2026-12-18");
    await s.topup(rev, 3480);
    await at(s, "2026-12-18");
    assert.deepEqual(await debits(s, rev), ["2026-12-18"]);
    const dec = (await s.get(`${D}/reports/prepaid-revenue?period=2026-12`)).body.lines.find((l: any) => l.account === rev);
    const jan = (await s.get(`${D}/reports/prepaid-revenue?period=2027-01`)).body.lines.find((l: any) => l.account === rev);
    assert.equal(dec.netMinor, 300000);
    assert.equal(dec.days, 14); assert.equal(dec.revenueMinor, 135484);
    assert.equal(jan.days, 17); assert.equal(jan.revenueMinor, 164516);
  });

  test("подготовка №6, №8, №14: подключение 18.01.2027 с месячной суммой на балансе", async () => {
    tc8 = await open(s, "№8 Семь дней", "prepaid", "2027-01-18");
    tc14 = await open(s, "№14 Долгий мин. доступ", "prepaid", "2027-01-18");
    for (const id of [tc8, tc14]) await s.topup(id, 3480);
    await at(s, "2027-01-18");
    assert.deepEqual(await debits(s, tc8), ["2027-01-18"]);
    assert.equal((await acc(s, tc8)).balances.wallet, 0);
  });

  test("№1 подключение 31-го: списания 31.01, 28.02, 31.03 — расчётный день хранится как 31, а не как дата прошлого списания", async () => {
    tc1 = await open(s, "№1 Тридцать первое", "prepaid", "2027-01-31");
    await s.topup(tc1, 20000);
    await at(s, "2027-01-31");
    await at(s, "2027-02-18");                                              // №8 и №14: расчётный день, денег нет
    tc6 = await open(s, "№6 Пополнение в расчётный день", "prepaid", "2027-02-18");
    await s.topup(tc6, 3480);
    await at(s, "2027-02-18");
    await at(s, "2027-02-28");
    await at(s, "2027-03-28");
    assert.deepEqual(await debits(s, tc1), ["2027-01-31", "2027-02-28"], "28.03 — не расчётный день");
  });

  test("№8 минимальный доступ 7 дней: оплата 3 480 ₸ 25.02 — списан только месяц вперёд, расчётный день 25-е", async () => {
    const a0 = await acc(s, tc8);
    assert.equal(a0.accessState, "restricted", "с 18.02 минимальный доступ");
    await at(s, "2027-02-25");
    assert.equal((await s.pay(tc8, 3480)).status, 201);
    await s.settle(400);
    const a = await acc(s, tc8);
    assert.deepEqual(await debits(s, tc8), ["2027-01-18", "2027-02-25"], "за 18–24.02 ничего не доплачивается");
    assert.equal(a.accessState, "active");
    assert.equal(a.balances.wallet, 0);
  });

  test("№6 пополнение в расчётный день: 18.03 в 00:00 минимальный доступ, в 10:00 платёж 3 480 ₸ — полный доступ, расчётный день остаётся 18-м", async () => {
    await at(s, "2027-03-18", "00:00");
    assert.equal((await acc(s, tc6)).accessState, "restricted");
    await at(s, "2027-03-18", "10:00");
    await s.pay(tc6, 3480);
    await s.settle(400);
    const a = await acc(s, tc6);
    assert.equal(a.accessState, "active");
    assert.deepEqual(await debits(s, tc6), ["2027-02-18", "2027-03-18"], "доплат нет");
    await at(s, "2027-04-17");
    tc10 = tc6;                                                             // №10 продолжается на этом счёте
  });

  test("№1 (окончание) 31.03 — снова 31-е число", async () => {
    await at(s, "2027-03-31");
    assert.deepEqual(await debits(s, tc1), ["2027-01-31", "2027-02-28", "2027-03-31"]);
  });

  test("№10 смена тарифа в расчётный день: заявка 17.04 на 18.04 — 18.04 списывается полная сумма нового тарифа", async () => {
    await at(s, "2027-04-17");
    const pid = (await acc(s, tc10)).products.find((p: any) => p.status === "active").id;
    const ch = await s.post(`${D}/products/${pid}/tariff-change`, { offeringId: "PO-DAL300", effectiveDate: "2027-04-18" });
    assert.equal(ch.status, 200, JSON.stringify(ch.body));
    await s.topup(tc10, 8000);
    await at(s, "2027-04-18");
    await s.settle(500);
    const ops = (await acc(s, tc10)).walletOps.filter((w: any) => w.kind === "period_debit" && w.status === "completed" && w.period === "2027-04-18");
    assert.equal(ops.length, 1);
    assert.equal(ops[0].amount_minor, 799900, "Dalacom 300 — 7 999 ₸ полной суммой");
  });

  test("№5 два платежа в один день на минимальном доступе: после 1-го «не хватает 1 480,00 ₸», после 2-го — списано 3 480, остаток 520, новый расчётный день", async () => {
    await at(s, "2027-05-05");
    const id = await open(s, "№5 Два платежа", "prepaid", "2027-05-05");
    await s.settle(400);
    assert.equal((await acc(s, id)).accessState, "active", "спец. 1.2.1 §6.2: в день подключения ждём до 23:59, режим не меняется");
    await at(s, "2027-05-06", "09:00");
    assert.equal((await acc(s, id)).accessState, "restricted", "баланс 0 — минимальный доступ со следующего дня");
    await at(s, "2027-05-07", "10:00");
    await s.pay(id, 2000);
    await s.settle(300);
    assert.equal((await acc(s, id)).accessState, "restricted");
    assert.ok((await msgs(s, id)).some((m) => m.includes("не хватает 1 480,00 ₸")));
    await at(s, "2027-05-07", "15:00");
    await s.pay(id, 2000);
    await s.settle(400);
    const a = await acc(s, id);
    assert.equal(a.accessState, "active");
    assert.equal(a.balances.wallet, 52000);
    assert.deepEqual(await debits(s, id), ["2027-05-07"], "новый расчётный день — 07-е");
  });

  test("№14 (аванс) долгий минимальный доступ: 12 месяцев без оплат — начислений 0, долга 0, продукт активен в режиме minimal", async () => {
    await at(s, "2028-02-18");
    const a = await acc(s, tc14);
    assert.deepEqual(await debits(s, tc14), ["2027-01-18"]);
    assert.equal(a.balances.wallet, 0);
    assert.equal(a.accessState, "restricted");
    assert.equal(a.products[0].status, "active");
    assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessMode").value, "minimal");
    void cycle;
  });

  test("№2 подключение 29.02.2028: списания 29.03.2028 … 29.01.2029, затем 28.02.2029", async () => {
    const id = await open(s, "№2 Високосный", "prepaid", "2028-02-29");
    await s.topup(id, 60000);
    await at(s, "2028-02-29");
    await at(s, "2029-01-29");
    await at(s, "2029-02-28");
    const d = await debits(s, id);
    assert.deepEqual(d.slice(0, 2), ["2028-02-29", "2028-03-29"]);
    assert.deepEqual(d.slice(-2), ["2029-01-29", "2029-02-28"]);
    assert.equal(d.length, 13);
  });
});

/* ═══════════════ B — постоплата ═══════════════ */
describe("B · постоплата (месяц от дня подключения, счёт на следующий день, срок 9 дней, мин. доступ через 15 дней)", () => {
  // решение пользователя 10.12.2026: расчётный месяц постоплаты идёт от дня подключения (13.12 → 13.12–12.01, счёт 13.01,
  // срок 22.01) — вместо «счёт 1-го за календарный месяц, срок до 10-го» листа «Прогон постоплата»
  const s = new TestServer();
  before(async () => { await s.start(); await s.reset(); await s.testTariffs(); await at(s, "2026-12-18"); });
  after(() => s.dispose());
  let tc7 = "", tc9 = "", tc3 = "", tc4 = "", tc12 = "", tc13 = "";

  test("подготовка: активация 18.12.2026 → счёт 18.01.2027 за полный месяц 18.12–17.01 = 3 480,00 ₸, срок 27.01", async () => {
    tc7 = await open(s, "№7 Оплата в день перевода", "postpaid", "2026-12-18");
    tc9 = await open(s, "№9 Минимальный в конце месяца", "postpaid", "2026-12-18");
    await at(s, "2027-01-01");
    assert.equal((await acc(s, tc7)).bills.length, 0, "1-го числа счёт больше не выставляется");
    await at(s, "2027-01-18");
    for (const id of [tc7, tc9]) {
      const b = await bill(s, id, "2027-01");                               // месяц 18.12–17.01 — по месяцу окончания
      assert.equal(b.amountMinor, MONTH);
      const doc = (await s.get(`/tmf-api/customerBillManagement/v4/customerBill/${b.billId}`)).body;
      assert.equal(doc.billingPeriod.startDateTime, "2026-12-18T00:00:00+05:00");
      assert.equal(doc.billingPeriod.endDateTime, "2027-01-17T23:59:59+05:00");
      assert.equal(doc.paymentDueDate, "2027-01-27T23:59:59+05:00");
    }
    await at(s, "2027-02-01");
    tc3 = await open(s, "№3 Полный месяц", "postpaid", "2027-02-01");
    tc12 = await open(s, "№12 Переплата", "postpaid", "2027-02-01");
    tc13 = await open(s, "№13 Частичная на минимальном", "postpaid", "2027-02-01");
  });

  test("№7 оплата в день перевода на минимальный доступ: 11.02 00:00 минимальный (срок 27.01 + 15), 14:00 оплата — дней минимального доступа 0", async () => {
    await at(s, "2027-02-10");
    assert.equal((await acc(s, tc7)).accessState, "active", "до 11.02 доступ полный");
    await at(s, "2027-02-11", "00:00");
    assert.equal((await acc(s, tc7)).accessState, "restricted");
    assert.equal((await acc(s, tc9)).accessState, "restricted");
    await at(s, "2027-02-11", "14:00");
    await s.pay(tc7, 3480);
    await s.settle(400);
    assert.equal((await acc(s, tc7)).accessState, "active");
  });

  test("№3, №4 подключение 01.02 (месяц 01.02–28.02) и 15.02 (месяц 15.02–14.03 — тоже полный, без пропорции)", async () => {
    await at(s, "2027-02-15");
    tc4 = await open(s, "№4 С середины месяца", "postpaid", "2027-02-15");
    await at(s, "2027-02-18");
    await s.pay(tc9, 3480);                                                 // №9: долг погашен 18.02
    await s.settle(400);
    assert.equal((await bill(s, tc7, "2027-02")).amountMinor, MONTH, "№7: месяц 18.01–17.02 полностью");
    assert.equal((await bill(s, tc9, "2027-02")).amountMinor, 269419, "№9: 3 480 × 24/31 = 2 694,19 — 7 дней минимального доступа (11–17.02) не начислены");
    await at(s, "2027-03-01");
    assert.equal((await bill(s, tc3, "2027-02")).amountMinor, MONTH, "№3: 3 480,00 без пропорции");
    assert.equal((await acc(s, tc4)).bills.length, 0, "№4: месяц 15.02–14.03 ещё идёт");
    await at(s, "2027-03-15");
    const b4 = await bill(s, tc4, "2027-03");
    assert.equal(b4.amountMinor, MONTH, "№4: 15.02–14.03 — полный месяц 3 480,00");
  });

  test("№20 НДС в счёте: «3 480,00 ₸, в т. ч. НДС 16% — 480,00 ₸»", async () => {
    const b = await bill(s, tc12, "2027-02");
    const doc = (await s.get(`/tmf-api/customerBillManagement/v4/customerBill/${b.billId}`)).body;
    assert.equal(doc.taxIncludedAmount.value, 3480);
    assert.equal(doc.taxExcludedAmount.value, 3000);
    assert.equal(doc.taxItem[0].taxAmount.value, 480);
    assert.equal(doc.taxItem[0].taxRate, 16);
  });

  test("№12 переплата: счёт 3 480, оплачено 5 000 → долг 0, аванс 1 520; следующий счёт 3 480 → к оплате 1 960", async () => {
    await s.pay(tc12, 5000);
    let a = await acc(s, tc12);
    assert.equal(a.balances.outstanding, 0);
    assert.equal(a.balances.unappliedPayments, 152000);
    await bill(s, tc13, "2027-02");
    await at(s, "2027-03-25");
    await at(s, "2027-04-01");
    await bill(s, tc12, "2027-03");
    a = await acc(s, tc12);
    assert.equal(a.balances.outstanding, 196000);
  });

  test("№21 режим при неуплате: TMF622 modify → OSS 1 Мбит/с + белый список; продукт «active», режим «minimal»", async () => {
    const a = await acc(s, tc13);
    assert.equal(a.accessState, "restricted");
    assert.equal(a.products[0].status, "active");
    assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessMode").value, "minimal");
    const o = (await s.get(`/tmf-api/productOrderingManagement/v4/productOrder?category=accessModeChange`)).body.find((x: any) => x.billingAccount?.id === tc13);
    assert.equal(o.productOrderItem[0].action, "modify");
    assert.equal(o.state, "completed");
    const cmd = a.ossEvents.find((e: any) => e.action === "restrict");
    assert.equal(cmd.profile, "WELCOME-1M");
    assert.match(cmd.ossResponse, /1 Мбит\/с \+ белый список/);
    const cab = (await s.get(`${D}/app/accounts/${tc13}`)).body;
    assert.match(cab.access.verdict, /Минимальный доступ/);
  });

  test("№13 частичная оплата на минимальном доступе: долг 3 480 − 3 000 = 480,00 — минимальный доступ сохраняется", async () => {
    await s.pay(tc13, 3000);
    await s.settle(400);
    const a = await acc(s, tc13);
    const feb = a.bills.find((b: any) => b.period === "2027-02");
    assert.equal(feb.outstanding, 48000);
    assert.equal(a.accessState, "restricted");
  });

  test("№14 (постоплата) долгий минимальный доступ: долг не растёт — за апрель и май начислений нет; через 45 дней договор закрыт", async () => {
    const mar = await bill(s, tc13, "2027-03");
    assert.equal(mar.amountMinor, 269419, "март: дни 1–24 полного доступа");
    const debt = (await acc(s, tc13)).balances.outstanding;
    await at(s, "2027-05-01");
    await bill(s, tc13, "2027-04");
    await at(s, "2027-06-01");
    await bill(s, tc13, "2027-05");
    assert.equal((await acc(s, tc13)).balances.outstanding, debt);
    assert.equal((await acc(s, tc13)).products[0].status, "terminated", "45 дней на минимальном доступе без оплаты — договор закрыт (FR-X-05)");
  });
});

/* ═══════════════ C — платежи и прочие правила ═══════════════ */
describe("C · платежи, долг по ИИН, корректировки, закрытый период, время", () => {
  const s = new TestServer();
  before(async () => { await s.start(); await s.reset(); await s.testTariffs(); await at(s, "2027-01-01"); });
  after(() => s.dispose());

  test("№11 платёж с несуществующим ЛС: в очереди ручного разбора, ни один баланс не меняется; после привязки — обычная обработка", async () => {
    const id = await open(s, "№11 Получатель", "postpaid", "2027-01-01");
    const r = await s.pay("LS-999999", 3480);
    assert.equal(r.status, 201);
    assert.equal(r.body.status, "unidentified");
    assert.equal((await acc(s, id)).balances.paid, 0);
    const a = await s.post(`${D}/payments/${r.body.id}/assign`, { accountId: id }, { "X-Operator": "buh" });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal((await acc(s, id)).balances.paid, 348000);
    assert.equal((await s.post(`${D}/payments/${r.body.id}/assign`, { accountId: id })).status, 409);
  });

  test("№15 повторная заявка должника: тот же ИИН с непогашенным долгом — договор не заключается", async () => {
    const debtor = await open(s, "№15 Должник", "postpaid", "2027-01-01", { iin: "900101400999" });
    await at(s, "2027-02-01");
    await s.run(debtor);
    const pid = (await acc(s, debtor)).products[0].id;
    await s.patch(`/tmf-api/productInventory/v4/product/${pid}`, { status: "terminated" });
    const again = await s.post(`${D}/accounts`, { customer: { name: "№15 Должник", iin: "900101400999" }, paymentType: "postpaid", offeringId: s.tariff.spec });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "DEBT_EXISTS");
    await s.pay(debtor, (await acc(s, debtor)).balances.outstanding / 100);
    const ok = await s.post(`${D}/accounts`, { customer: { name: "№15 Должник", iin: "900101400999" }, paymentType: "postpaid", offeringId: s.tariff.spec });
    assert.equal(ok.status, 200, "после погашения — можно");
  });

  test("№16 ручной корректировки нет: оператор не может изменить начисление или баланс", async () => {
    const id = (await s.get(`${D}/accounts`)).body[0].id;
    const line = (await acc(s, id)).charges[0];
    if (line) assert.equal((await s.post(`${D}/charges/${line.id}/adjustments`, { amount: -100, reason: "x" }, { "X-Operator": "buh" })).status, 404);
    const pre = (await s.get(`${D}/accounts?type=prepaid`)).body[0].id;
    const r = await s.post("/tmf-api/prepayBalanceManagement/v4/adjustBalance", { amount: { amount: 100, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${pre}` } }, { "X-Operator": "kassir" });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "MANUAL_CORRECTION_FORBIDDEN");
  });

  test("№17 изменение закрытого периода: декабрь закрыт — ни пересчёт, ни цена с датой внутри декабря невозможны", async () => {
    assert.equal((await s.post(`${D}/periods/2026-12/close`, {}, { "X-Operator": "boss-bill" })).status, 200);
    const late = await open(s, "№17 Поздний", "postpaid", "2027-02-01");
    assert.equal((await s.run(late, { postpaidPeriod: "2026-12" })).body.results[0].outcome, "closed");
    const price = await s.post(`${D}/tariffs/${s.tariff.spec}/prices`, { amount: 3100, validFrom: "2026-12-20" });
    assert.ok([409, 422].includes(price.status));
  });

  test("№19 платёж 31.01 в 23:59 по местному времени (UTC+5) относится к 31.01", async () => {
    const id = await open(s, "№19 Полночь", "postpaid", "2027-02-01");
    await at(s, "2027-03-31", "23:59");
    const p = await s.pay(id, 100);
    assert.match(p.body.paymentDate, /^2027-03-31T23:59/);
    assert.match(p.body.paymentDate, /\+05:00$/);
  });

  test("№22 приложение на минимальном доступе: кабинет показывает баланс и оплату; после зачисления полный доступ возвращается сам", async () => {
    await at(s, "2027-04-02");
    const id = await open(s, "№22 Приложение", "prepaid", "2027-04-02");
    await s.settle(400);
    await at(s, "2027-04-03", "09:00");                                     // спец. 1.2.1: минимальный доступ — со следующего дня после 23:59
    let cab = (await s.get(`${D}/app/accounts/${id}`)).body;
    assert.equal(cab.access.fact.state, "restricted");
    assert.match(cab.access.verdict, /Минимальный доступ/);
    await s.pay(id, 3480);                                                  // оплата через канал (Kaspi) — TMF676
    for (let i = 0; i < 40 && cab.access.fact.state !== "active"; i++) { await s.settle(100); cab = (await s.get(`${D}/app/accounts/${id}`)).body; }
    assert.equal(cab.access.fact.state, "active", "без звонка оператору");
  });
});
