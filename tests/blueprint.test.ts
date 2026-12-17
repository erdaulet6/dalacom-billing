/**
 * Тест-кейсы из «billing_blueprint_v2.xlsx» (лист «Тест-кейсы биллинга», 22 сценария) — с теми же исходными данными и
 * ожидаемыми правилами. Тариф — наш Dalacom 100 без контракта: 4 999,14 ₸ без НДС → 5 799 ₸ с НДС 16 %; акция PROMO-001
 * в тестовой базе выключена — проверяется механика спецификации, цифры пересчитаны из цены тарифа.
 * Три независимых стенда, чтобы даты сценариев не пересекались: A — аванс, B — постоплата, C — платежи и прочие правила.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const D = "/dalacom/v1";
const TARIFF = "PO-DAL100-NONE";                        // Dalacom 100: 4 999,14 ₸ без НДС = 5 799 ₸ в месяц
const MONTH = 579900;

const at = async (s: TestServer, date: string, time?: string) => {
  const r = await s.post(`${D}/clock`, { date, allowPast: true, ...(time ? { time } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settle(350);
};
async function open(s: TestServer, name: string, type: "prepaid" | "postpaid", startDate: string, extra: any = {}) {
  const r = await s.post(`${D}/accounts`, { customer: { name, phone: "+7 700 000 00 00", ...extra }, paymentType: type, offeringId: TARIFF, startDate });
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
  before(async () => { await s.start(); await s.reset(); await s.noPromo(); await at(s, "2030-12-17"); });
  after(() => s.dispose());
  let rev = "", tc1 = "", tc8 = "", tc6 = "", tc14 = "", tc10 = "";

  test("№18 раскладка выручки: списание 18.12.2030 за 18.12–17.01, 4 999,14 ₸ без НДС → декабрь 2 257,68, январь 2 741,46", async () => {
    rev = await open(s, "№18 Раскладка", "prepaid", "2030-12-18");
    await s.topup(rev, 5799);
    await at(s, "2030-12-18");
    assert.deepEqual(await debits(s, rev), ["2030-12-18"]);
    const dec = (await s.get(`${D}/reports/prepaid-revenue?period=2030-12`)).body.lines.find((l: any) => l.account === rev);
    const jan = (await s.get(`${D}/reports/prepaid-revenue?period=2031-01`)).body.lines.find((l: any) => l.account === rev);
    assert.equal(dec.netMinor, 499914);
    assert.equal(dec.days, 14); assert.equal(dec.revenueMinor, 225768);
    assert.equal(jan.days, 17); assert.equal(jan.revenueMinor, 274146);
  });

  test("подготовка №6, №8, №14: подключение 18.01.2031 с месячной суммой на балансе", async () => {
    tc8 = await open(s, "№8 Семь дней", "prepaid", "2031-01-18");
    tc14 = await open(s, "№14 Долгий мин. доступ", "prepaid", "2031-01-18");
    for (const id of [tc8, tc14]) await s.topup(id, 5799);
    await at(s, "2031-01-18");
    assert.deepEqual(await debits(s, tc8), ["2031-01-18"]);
    assert.equal((await acc(s, tc8)).balances.wallet, 0);
  });

  test("№1 подключение 31-го: списания 31.01, 28.02, 31.03 — расчётный день хранится как 31, а не как дата прошлого списания", async () => {
    tc1 = await open(s, "№1 Тридцать первое", "prepaid", "2031-01-31");
    await s.topup(tc1, 20000);
    await at(s, "2031-01-31");
    await at(s, "2031-02-18");                                              // №8 и №14: расчётный день, денег нет
    tc6 = await open(s, "№6 Пополнение в расчётный день", "prepaid", "2031-02-18");
    await s.topup(tc6, 5799);
    await at(s, "2031-02-18");
    await at(s, "2031-02-28");
    await at(s, "2031-03-28");
    assert.deepEqual(await debits(s, tc1), ["2031-01-31", "2031-02-28"], "28.03 — не расчётный день");
  });

  test("№8 минимальный доступ 7 дней: оплата 5 799 ₸ 25.02 — списан только месяц вперёд, расчётный день 25-е", async () => {
    const a0 = await acc(s, tc8);
    assert.equal(a0.accessState, "restricted", "с 18.02 минимальный доступ");
    await at(s, "2031-02-25");
    assert.equal((await s.pay(tc8, 5799)).status, 201);
    await s.settle(400);
    const a = await acc(s, tc8);
    assert.deepEqual(await debits(s, tc8), ["2031-01-18", "2031-02-25"], "за 18–24.02 ничего не доплачивается");
    assert.equal(a.accessState, "active");
    assert.equal(a.balances.wallet, 0);
  });

  test("№6 пополнение в расчётный день: 18.03 в 00:00 минимальный доступ, в 10:00 платёж 5 799 ₸ — полный доступ, расчётный день остаётся 18-м", async () => {
    await at(s, "2031-03-18", "00:00");
    assert.equal((await acc(s, tc6)).accessState, "restricted");
    await at(s, "2031-03-18", "10:00");
    await s.pay(tc6, 5799);
    await s.settle(400);
    const a = await acc(s, tc6);
    assert.equal(a.accessState, "active");
    assert.deepEqual(await debits(s, tc6), ["2031-02-18", "2031-03-18"], "доплат нет");
    await at(s, "2031-04-17");
    tc10 = tc6;                                                             // №10 продолжается на этом счёте
  });

  test("№1 (окончание) 31.03 — снова 31-е число", async () => {
    await at(s, "2031-03-31");
    assert.deepEqual(await debits(s, tc1), ["2031-01-31", "2031-02-28", "2031-03-31"]);
  });

  test("№10 смена тарифа в расчётный день: заявка 17.04 на 18.04 — 18.04 списывается полная сумма нового тарифа", async () => {
    await at(s, "2031-04-17");
    const pid = (await acc(s, tc10)).products.find((p: any) => p.status === "active").id;
    const ch = await s.post(`${D}/products/${pid}/tariff-change`, { offeringId: "PO-DAL200-NONE", effectiveDate: "2031-04-18" });
    assert.equal(ch.status, 200, JSON.stringify(ch.body));
    await s.topup(tc10, 8000);
    await at(s, "2031-04-18");
    await s.settle(500);
    const ops = (await acc(s, tc10)).walletOps.filter((w: any) => w.kind === "period_debit" && w.status === "completed" && w.period === "2031-04-18");
    assert.equal(ops.length, 1);
    assert.equal(ops[0].amount_minor, 799900, "Dalacom 200 — 7 999 ₸ полной суммой");
  });

  test("№5 два платежа в один день на минимальном доступе: после 1-го (2 000) «не хватает 3 799,00 ₸», после 2-го (4 000) — списано 5 799, остаток 201, новый расчётный день", async () => {
    await at(s, "2031-05-05");
    const id = await open(s, "№5 Два платежа", "prepaid", "2031-05-05");
    await s.settle(400);
    assert.equal((await acc(s, id)).accessState, "active", "спец. 1.2.1 §6.2: в день подключения ждём до 23:59, режим не меняется");
    await at(s, "2031-05-06", "09:00");
    assert.equal((await acc(s, id)).accessState, "restricted", "баланс 0 — минимальный доступ со следующего дня");
    await at(s, "2031-05-07", "10:00");
    await s.pay(id, 2000);
    await s.settle(300);
    assert.equal((await acc(s, id)).accessState, "restricted");
    assert.ok((await msgs(s, id)).some((m) => m.includes("не хватает 3 799,00 ₸")));
    await at(s, "2031-05-07", "15:00");
    await s.pay(id, 4000);
    await s.settle(400);
    const a = await acc(s, id);
    assert.equal(a.accessState, "active");
    assert.equal(a.balances.wallet, 20100);
    assert.deepEqual(await debits(s, id), ["2031-05-07"], "новый расчётный день — 07-е");
  });

  test("№14 (аванс) долгий минимальный доступ: 12 месяцев без оплат — начислений 0, долга 0, продукт активен в режиме minimal", async () => {
    await at(s, "2032-02-18");
    const a = await acc(s, tc14);
    assert.deepEqual(await debits(s, tc14), ["2031-01-18"]);
    assert.equal(a.balances.wallet, 0);
    assert.equal(a.accessState, "restricted");
    assert.equal(a.products[0].status, "active");
    assert.equal(a.products[0].productCharacteristic.find((c: any) => c.name === "accessMode").value, "minimal");
    void cycle;
  });

  test("№2 подключение 29.02.2032: списания 29.03.2032 … 29.01.2033, затем 28.02.2033", async () => {
    const id = await open(s, "№2 Високосный", "prepaid", "2032-02-29");
    await s.topup(id, 80000);
    await at(s, "2032-02-29");
    await at(s, "2033-01-29");
    await at(s, "2033-02-28");
    const d = await debits(s, id);
    assert.deepEqual(d.slice(0, 2), ["2032-02-29", "2032-03-29"]);
    assert.deepEqual(d.slice(-2), ["2033-01-29", "2033-02-28"]);
    assert.equal(d.length, 13);
  });
});

/* ═══════════════ B — постоплата ═══════════════ */
describe("B · постоплата (месяц от дня подключения, счёт на следующий день, срок 9 дней, мин. доступ через 15 дней)", () => {
  // решение пользователя 10.12.2026: расчётный месяц постоплаты идёт от дня подключения (13.12 → 13.12–12.01, счёт 13.01,
  // срок 22.01) — вместо «счёт 1-го за календарный месяц, срок до 10-го» листа «Прогон постоплата»
  const s = new TestServer();
  before(async () => { await s.start(); await s.reset(); await s.noPromo(); await at(s, "2030-12-18"); });
  after(() => s.dispose());
  let tc7 = "", tc9 = "", tc3 = "", tc4 = "", tc12 = "", tc13 = "";

  test("подготовка: активация 18.12.2030 → счёт 18.01.2031 за полный месяц 18.12–17.01 = 5 799,00 ₸, срок 27.01", async () => {
    tc7 = await open(s, "№7 Оплата в день перевода", "postpaid", "2030-12-18");
    tc9 = await open(s, "№9 Минимальный в конце месяца", "postpaid", "2030-12-18");
    await at(s, "2031-01-01");
    assert.equal((await acc(s, tc7)).bills.length, 0, "1-го числа счёт больше не выставляется");
    await at(s, "2031-01-18");
    for (const id of [tc7, tc9]) {
      const b = await bill(s, id, "2031-01");                               // месяц 18.12–17.01 — по месяцу окончания
      assert.equal(b.amountMinor, MONTH);
      const doc = (await s.get(`/tmf-api/customerBillManagement/v4/customerBill/${b.billId}`)).body;
      assert.equal(doc.billingPeriod.startDateTime, "2030-12-18T00:00:00+05:00");
      assert.equal(doc.billingPeriod.endDateTime, "2031-01-17T23:59:59+05:00");
      assert.equal(doc.paymentDueDate, "2031-01-27T23:59:59+05:00");
    }
    await at(s, "2031-02-01");
    tc3 = await open(s, "№3 Полный месяц", "postpaid", "2031-02-01");
    tc12 = await open(s, "№12 Переплата", "postpaid", "2031-02-01");
    tc13 = await open(s, "№13 Частичная на минимальном", "postpaid", "2031-02-01");
  });

  test("№7 оплата в день перевода на минимальный доступ: 11.02 00:00 минимальный (срок 27.01 + 15), 14:00 оплата — дней минимального доступа 0", async () => {
    await at(s, "2031-02-10");
    assert.equal((await acc(s, tc7)).accessState, "active", "до 11.02 доступ полный");
    await at(s, "2031-02-11", "00:00");
    assert.equal((await acc(s, tc7)).accessState, "restricted");
    assert.equal((await acc(s, tc9)).accessState, "restricted");
    await at(s, "2031-02-11", "14:00");
    await s.pay(tc7, 5799);
    await s.settle(400);
    assert.equal((await acc(s, tc7)).accessState, "active");
  });

  test("№3, №4 подключение 01.02 (месяц 01.02–28.02) и 15.02 (месяц 15.02–14.03 — тоже полный, без пропорции)", async () => {
    await at(s, "2031-02-15");
    tc4 = await open(s, "№4 С середины месяца", "postpaid", "2031-02-15");
    await at(s, "2031-02-18");
    await s.pay(tc9, 5799);                                                 // №9: долг погашен 18.02
    await s.settle(400);
    assert.equal((await bill(s, tc7, "2031-02")).amountMinor, MONTH, "№7: месяц 18.01–17.02 полностью");
    assert.equal((await bill(s, tc9, "2031-02")).amountMinor, 448955, "№9: 5 799 × 24/31 = 4 489,55 — 7 дней минимального доступа (11–17.02) не начислены");
    await at(s, "2031-03-01");
    assert.equal((await bill(s, tc3, "2031-02")).amountMinor, MONTH, "№3: 5 799,00 без пропорции");
    assert.equal((await acc(s, tc4)).bills.length, 0, "№4: месяц 15.02–14.03 ещё идёт");
    await at(s, "2031-03-15");
    const b4 = await bill(s, tc4, "2031-03");
    assert.equal(b4.amountMinor, MONTH, "№4: 15.02–14.03 — полный месяц 5 799,00");
  });

  test("№20 НДС в счёте: «5 799,00 ₸, в т. ч. НДС 16% — 799,86 ₸»", async () => {
    const b = await bill(s, tc12, "2031-02");
    const doc = (await s.get(`/tmf-api/customerBillManagement/v4/customerBill/${b.billId}`)).body;
    assert.equal(doc.taxIncludedAmount.value, 5799);
    assert.equal(doc.taxExcludedAmount.value, 4999.14);
    assert.equal(doc.taxItem[0].taxAmount.value, 799.86);
    assert.equal(doc.taxItem[0].taxRate, 16);
  });

  test("№12 переплата: счёт 5 799, оплачено 7 000 → долг 0, аванс 1 201; следующий счёт 5 799 → к оплате 4 598", async () => {
    await s.pay(tc12, 7000);
    let a = await acc(s, tc12);
    assert.equal(a.balances.outstanding, 0);
    assert.equal(a.balances.unappliedPayments, 120100);
    await bill(s, tc13, "2031-02");
    await at(s, "2031-03-25");
    await at(s, "2031-04-01");
    await bill(s, tc12, "2031-03");
    a = await acc(s, tc12);
    assert.equal(a.balances.outstanding, 459800);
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
    assert.equal(cmd.command, "commercial_block", "ограничение за неуплату — коммерческая блокировка (пакет OSS), не WELCOME-1M");
    assert.match(cmd.ossResponse, /1 Мбит\/с \+ белый список/);
    const cab = (await s.get(`${D}/app/accounts/${tc13}`)).body;
    assert.match(cab.access.verdict, /Минимальный доступ/);
  });

  test("№13 частичная оплата на минимальном доступе: долг 5 799 − 5 000 = 799,00 — минимальный доступ сохраняется", async () => {
    await s.pay(tc13, 5000);
    await s.settle(400);
    const a = await acc(s, tc13);
    const feb = a.bills.find((b: any) => b.period === "2031-02");
    assert.equal(feb.outstanding, 79900);
    assert.equal(a.accessState, "restricted");
  });

  test("№14 (постоплата) долгий минимальный доступ: долг не растёт — за апрель и май начислений нет; через 45 дней договор закрыт", async () => {
    await s.post(`${D}/settings/postpaid-auto-close`, { enabled: true, reason: "№14: проверка механизма автоматического расторжения", approvalRef: "ТЕСТ" });   // за переключателем (решение 13.12.2026)
    const mar = await bill(s, tc13, "2031-03");
    assert.equal(mar.amountMinor, 448955, "март: дни 1–24 полного доступа");
    const debt = (await acc(s, tc13)).balances.outstanding;
    await at(s, "2031-05-01");
    await bill(s, tc13, "2031-04");
    await at(s, "2031-06-01");
    await bill(s, tc13, "2031-05");
    assert.equal((await acc(s, tc13)).balances.outstanding, debt);
    assert.equal((await acc(s, tc13)).products[0].status, "terminated", "45 дней на минимальном доступе без оплаты — договор закрыт (FR-X-05), когда переключатель включён");
    await s.post(`${D}/settings/postpaid-auto-close`, { enabled: false, reason: "№14: возврат к решению 13.12.2026", approvalRef: "ТЕСТ" });
  });
});

/* ═══════════════ C — платежи и прочие правила ═══════════════ */
describe("C · платежи, долг по ИИН, корректировки, закрытый период, время", () => {
  const s = new TestServer();
  before(async () => { await s.start(); await s.reset(); await s.noPromo(); await at(s, "2031-01-01"); });
  after(() => s.dispose());

  test("№11 платёж с несуществующим ЛС: в очереди ручного разбора, ни один баланс не меняется; после привязки — обычная обработка", async () => {
    const id = await open(s, "№11 Получатель", "postpaid", "2031-01-01");
    const r = await s.pay("LS-999999", 5799);
    assert.equal(r.status, 201);
    assert.equal(r.body.status, "unidentified");
    assert.equal((await acc(s, id)).balances.paid, 0);
    const a = await s.post(`${D}/payments/${r.body.id}/assign`, { accountId: id }, { "X-Operator": "buh" });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal((await acc(s, id)).balances.paid, 579900);
    assert.equal((await s.post(`${D}/payments/${r.body.id}/assign`, { accountId: id })).status, 409);
  });

  test("№15 повторная заявка должника: тот же ИИН с непогашенным долгом — договор не заключается", async () => {
    const debtor = await open(s, "№15 Должник", "postpaid", "2031-01-01", { iin: "900101400999" });
    await at(s, "2031-02-01");
    await s.run(debtor);
    const pid = (await acc(s, debtor)).products[0].id;
    await s.patch(`/tmf-api/productInventory/v4/product/${pid}`, { status: "terminated" });
    const again = await s.post(`${D}/accounts`, { customer: { name: "№15 Должник", iin: "900101400999" }, paymentType: "postpaid", offeringId: TARIFF });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "DEBT_EXISTS");
    await s.pay(debtor, (await acc(s, debtor)).balances.outstanding / 100);
    const ok = await s.post(`${D}/accounts`, { customer: { name: "№15 Должник", iin: "900101400999" }, paymentType: "postpaid", offeringId: TARIFF });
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
    assert.equal((await s.post(`${D}/periods/2030-12/close`, {}, { "X-Operator": "boss-bill" })).status, 200);
    const late = await open(s, "№17 Поздний", "postpaid", "2031-02-01");
    assert.equal((await s.run(late, { postpaidPeriod: "2030-12" })).body.results[0].outcome, "closed");
    const price = await s.post(`${D}/tariffs/${TARIFF}/prices`, { amount: 3100, validFrom: "2030-12-20" });
    assert.ok([409, 422].includes(price.status));
  });

  test("№19 платёж 31.01 в 23:59 по местному времени (UTC+5) относится к 31.01", async () => {
    const id = await open(s, "№19 Полночь", "postpaid", "2031-02-01");
    await at(s, "2031-03-31", "23:59");
    const p = await s.pay(id, 100);
    assert.match(p.body.paymentDate, /^2031-03-31T23:59/);
    assert.match(p.body.paymentDate, /\+05:00$/);
  });

  test("№22 приложение на минимальном доступе: кабинет показывает баланс и оплату; после зачисления полный доступ возвращается сам", async () => {
    await at(s, "2031-04-02");
    const id = await open(s, "№22 Приложение", "prepaid", "2031-04-02");
    await s.settle(400);
    await at(s, "2031-04-03", "09:00");                                     // спец. 1.2.1: минимальный доступ — со следующего дня после 23:59
    let cab = (await s.get(`${D}/app/accounts/${id}`)).body;
    assert.equal(cab.access.fact.state, "restricted");
    assert.match(cab.access.verdict, /Минимальный доступ/);
    await s.pay(id, 5799);                                                  // оплата через канал (Kaspi) — TMF676
    for (let i = 0; i < 40 && cab.access.fact.state !== "active"; i++) { await s.settle(100); cab = (await s.get(`${D}/app/accounts/${id}`)).body; }
    assert.equal(cab.access.fact.state, "active", "без звонка оператору");
  });
});
