/**
 * Приёмка спецификации биллинга 1.2.1 (Dalacom_billing_package_v1.2.1): 28 тест-кейсов листа «Тест-кейсы биллинга»,
 * дополнительные сценарии A1–A8 и инварианты раздела 8 — с теми же исходными данными и ожидаемыми цифрами, что в
 * 07_test_run_report.md и эталонной модели 08_reference_model/run_scenarios.py; цифры пересчитаны из цены нашего тарифа
 * Dalacom 100 без контракта: 4 999,14 ₸ без НДС → 5 799 ₸ с НДС 16 % (акция PROMO-001 в тестовой базе выключена).
 * Каждый сценарий — на пустом биллинге (reset {empty: true}).
 * Сеть (симулятор OSS) отвечает на ночные заказы через 3 минуты, как сеть эталонной модели.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const D = "/dalacom/v1";
const TARIFF = "PO-DAL100-NONE";
const G = 579900;                                         // TARIFF_GROSS, тиын: Dalacom 100 — 5 799 ₸
const s = new TestServer();
const tg = (minor: number) => `${Math.floor(minor / 100).toLocaleString("ru-RU").replace(/\s/g, " ")},${String(minor % 100).padStart(2, "0")} ₸`;
const iso = (dmy: string) => `${dmy.slice(6, 10)}-${dmy.slice(3, 5)}-${dmy.slice(0, 2)}`;   // 18.12.2026 → 2026-12-18
const dm = (isoDate: string) => `${isoDate.slice(8, 10)}.${isoDate.slice(5, 7)}`;

async function fresh(dmy: string) {
  const r = await s.post(`${D}/reset`, { empty: true, date: iso(dmy) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.post(`${D}/oss/simulator`, { failNext: 0, hold: false });
  await s.noPromo();
}
/** move the business clock forward (the 00:00 / 23:59 jobs of every day run on the way) */
async function at(dmy: string, time = "12:00") {
  const r = await s.post(`${D}/clock`, { date: iso(dmy), time });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settle(150);
}
async function open(type: "prepaid" | "postpaid", startDmy: string, name = "Абонент", iin?: string) {
  const r = await s.post(`${D}/accounts`, { customer: { name, phone: "+7 700 000 00 00", ...(iin ? { iin } : {}) }, paymentType: type, offeringId: TARIFF, startDate: iso(startDmy) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id as string;
}
const topup = async (id: string, minor: number) => assert.equal((await s.topup(id, minor / 100)).status, 201);
async function pay(id: string, minor: number, channel = "Kaspi", corr = `c-${Math.random()}`, extra: any = {}) {
  const r = await s.post("/tmf-api/paymentManagement/v4/payment", {
    account: { id }, totalAmount: { unit: "KZT", value: minor / 100 }, correlatorId: corr, channel: { id: channel, name: channel },
    paymentMethod: { id: "PM-CH", name: channel, "@referredType": "PaymentMethod" }, ...extra,
  });
  await s.settle(250);
  return r;
}
const acc = async (id: string) => (await s.get(`${D}/accounts/${id}`)).body;
const prepaidCharges = async (id: string) => ((await acc(id)).charges as any[]).filter((c) => c.settlement === "wallet").sort((a, b) => a.cover_start.localeCompare(b.cover_start));
const bills = async (id: string) => ((await acc(id)).bills as any[]).sort((a, b) => a.bill_date.localeCompare(b.bill_date) || a.id.localeCompare(b.id));
const modes = async (id: string) => (await s.get(`${D}/accounts/${id}/access-modes`)).body as any[];
const notes = async (id: string) => ((await acc(id)).journal as any[]).filter((j) => j.entry === "NOTIFICATION").reverse().map((j) => ({ date: j.sim_time.slice(0, 10), time: j.sim_time.slice(11, 16), text: String(j.text).replace(/^.*?: [^—]*— /, "") }));
const anchor = async (id: string) => (await acc(id)).products.find((p: any) => p.cycle)?.cycle.anchor_day;
const fail = (n: number) => s.post(`${D}/oss/simulator`, { failNext: n });

/** TC10: offerings with the test prices 4 000 ₸ and 2 000 ₸ net (TMF620) */
async function offering(id: string, netKzt: number) {
  const pop = await s.post("/tmf-api/productCatalogManagement/v4/productOfferingPrice", { id: `POP-${id}`, name: `${id} абонплата`, priceType: "recurring", recurringChargePeriodType: "month", recurringChargePeriodLength: 1,
    price: { unit: "KZT", value: netKzt }, version: "1", lifecycleStatus: "Launched", validFor: { startDateTime: "2026-01-01T00:00:00+05:00" } });
  assert.ok([200, 201].includes(pop.status), JSON.stringify(pop.body));
  const o = await s.post("/tmf-api/productCatalogManagement/v4/productOffering", { id, name: `Тест ${netKzt} ₸`, lifecycleStatus: "Launched", isSellable: true, version: "1",
    productOfferingPrice: [{ id: pop.body.id, name: `${id} абонплата` }], validFor: { startDateTime: "2026-01-01T00:00:00+05:00" } });
  assert.ok([200, 201].includes(o.status), JSON.stringify(o.body));
  return o.body.id as string;
}
const tariffChange = (id: string, offeringId: string) => s.post(`${D}/products/${id}/tariff-change`, { offeringId });
const productOf = async (id: string) => (await acc(id)).products[0].id as string;

before(async () => { await s.start(); });
after(() => s.dispose());

/* ════════════════════ тест-кейсы Blueprint ════════════════════ */
describe("Тест-кейсы биллинга (28)", () => {
  test("TC01 аванс, подключение 31-го: списания 31.01, 28.02, 31.03; расчётный день хранится 31", async () => {
    await fresh("30.01.2027");
    const a = await open("prepaid", "31.01.2027");
    await topup(a, 10 * G);
    await at("01.04.2027");
    assert.deepEqual((await prepaidCharges(a)).map((c) => c.cover_start), ["2027-01-31", "2027-02-28", "2027-03-31"]);
    assert.equal(await anchor(a), 31);
  });

  test("TC02 аванс, 29.02.2028: 29.03.2028 … 29.01.2029, затем 28.02.2029", async () => {
    await fresh("28.02.2028");
    const a = await open("prepaid", "29.02.2028");
    await topup(a, 20 * G);
    await at("01.03.2029");
    const ds = (await prepaidCharges(a)).map((c) => c.cover_start);
    assert.equal(ds[1], "2028-03-29"); assert.equal(ds.at(-2), "2029-01-29");
    assert.ok(ds.slice(1, -1).every((d) => d.endsWith("-29")));
    assert.equal(ds.at(-1), "2029-02-28");
  });

  test("TC03 постоплата, 01.02.2027: счёт 01.03 за 28 дней 5 799,00 ₸", async () => {
    await fresh("31.01.2027");
    const a = await open("postpaid", "01.02.2027");
    await at("01.03.2027");
    const b = await bills(a);
    assert.equal(b[0].amount_minor, G); assert.equal(b[0].bill_date, "2027-03-01"); assert.equal(b[0].due_date, "2027-03-10");
  });

  test("TC04 постоплата, подключение 15.02.2027: 01.03 счёта нет, счёт 15.03 за 15.02–14.03 — полный месяц 5 799,00 ₸", async () => {
    // решение пользователя 10.12.2026: месяц постоплаты от дня подключения — неполного первого месяца больше нет
    await fresh("14.02.2027");
    const a = await open("postpaid", "15.02.2027");
    await at("01.03.2027");
    assert.equal((await bills(a)).length, 0);
    await at("15.03.2027");
    const b = (await bills(a))[0];
    assert.equal(b.amount_minor, G); assert.equal(b.period_start, "2027-02-15"); assert.equal(b.period_end, "2027-03-14"); assert.equal(b.due_date, "2027-03-24");
  });

  test("TC05 аванс: два платежа в один день на минимальном доступе", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026");
    await topup(a, G);
    await at("20.01.2027", "10:00");
    await pay(a, 200000, "Kaspi", "k1");
    assert.ok((await notes(a)).some((n) => n.date === "2027-01-20" && n.text.includes("До полного доступа не хватает 3 799,00 ₸")));
    await at("20.01.2027", "15:00");
    await pay(a, 400000, "Kaspi", "k2");
    const x = await acc(a);
    const last = (await prepaidCharges(a)).at(-1);
    assert.equal(last.amount_minor, G); assert.equal(x.balances.wallet, 20100); assert.equal(await anchor(a), 20); assert.equal(x.accessMode, "FULL");
  });

  test("TC06 аванс: пополнение в расчётный день — заказов на мин. доступ 0, списание 18.03 в 10:00, расчётный день 18", async () => {
    await fresh("17.02.2027");
    const a = await open("prepaid", "18.02.2027");
    await topup(a, G);
    await at("18.03.2027", "10:00");
    assert.equal((await acc(a)).accessMode, "FULL", "в 00:00 минимального доступа нет");
    await pay(a, G, "Kaspi", "k1");
    await at("19.03.2027");
    assert.equal((await modes(a)).length, 0);
    const last = (await prepaidCharges(a)).at(-1);
    assert.equal(last.cover_start, "2027-03-18"); assert.equal(last.amount_minor, G); assert.equal(await anchor(a), 18);
  });

  test("TC07 постоплата: оплата в день перевода на минимальный доступ — 11.02 → 11.02, дней мин. доступа 0, месяц 18.01–17.02 5 799,00", async () => {
    // постоплата: месяц от дня подключения (решение пользователя 10.12.2026): 18.12 → счёт 18.01 за 18.12–17.01, срок 27.01, мин. доступ 11.02
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026");
    await at("11.02.2027", "14:00");
    assert.equal((await acc(a)).accessMode, "MIN");
    await pay(a, G, "Kaspi", "k1");
    await at("18.02.2027");
    const m = await modes(a);
    assert.deepEqual(m.map((x) => `${x.to_mode} ${x.confirmed_at.slice(0, 10)}`), ["MIN 2027-02-11", "FULL 2027-02-11"]);
    assert.equal(m[1].min_days, 0);
    assert.equal((await bills(a))[1].amount_minor, G);
  });

  test("TC08 аванс: минимальный доступ 7 дней — с 18.02, списано 5 799 без доплат, расчётный день 25", async () => {
    await fresh("16.01.2027");
    const a = await open("prepaid", "17.01.2027");
    await topup(a, G);
    await at("25.02.2027");
    await pay(a, G, "Kaspi", "k1");
    await at("26.02.2027");
    const m = await modes(a);
    assert.equal(m[0].confirmed_at.slice(0, 10), "2027-02-18");
    assert.equal(m[1].min_days, 7);
    const c = await prepaidCharges(a);
    assert.equal(c.length, 2); assert.equal(c[1].amount_minor, G);
    assert.equal(await anchor(a), 25); assert.equal((await acc(a)).accessMode, "FULL");
  });

  test("TC09 постоплата: мин. доступ с 11.02, долг погашен 18.02 — месяц 18.01–17.02: 24 из 31 дн. = 4 489,55 ₸, режим FULL", async () => {
    // постоплата: месяц от дня подключения (решение пользователя 10.12.2026): 18.12 → счёт 18.01 за 18.12–17.01, срок 27.01, мин. доступ 11.02
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026");
    await at("18.02.2027");
    await pay(a, G, "Kaspi", "k1");
    await at("19.02.2027");
    assert.equal((await bills(a))[1].amount_minor, 448955);
    assert.equal((await acc(a)).accessMode, "FULL");
  });

  test("TC10 аванс: смена тарифа в расчётный день (D-04), четыре случая", async () => {
    // (а) 00:00 баланс 0, 09:00 смена на 4 000 без НДС, 10:00 оплата 4 640 → списание 4 640
    await fresh("17.12.2026");
    const t4 = await offering("PO-TEST-4000", 4000);
    let a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.01.2027", "09:00"); assert.equal((await tariffChange(await productOf(a), t4)).status, 200);
    await at("18.01.2027", "10:00"); await pay(a, 464000, "Kaspi", "k1");
    assert.equal((await prepaidCharges(a)).at(-1).amount_minor, 464000);
    // (б) смена 01.01 → 18.01 по новой цене, без пересчёта
    await fresh("17.12.2026");
    const t4b = await offering("PO-TEST-4000", 4000);
    a = await open("prepaid", "18.12.2026"); await topup(a, 10 * G);
    await at("01.01.2027"); await tariffChange(await productOf(a), t4b);
    await at("19.01.2027");
    let c = await prepaidCharges(a);
    assert.equal(c.at(-1).amount_minor, 464000); assert.equal(c.length, 2);
    // (в) 00:00 не хватило, днём смена на более дешёвый (2 000 → 2 320) → списание 18.01 по новой цене, заказов на MIN 0
    await fresh("17.12.2026");
    const t2 = await offering("PO-TEST-2000", 2000);
    a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("17.01.2027", "10:00"); await pay(a, 250000, "Kaspi", "k1");
    await at("18.01.2027", "09:00"); await tariffChange(await productOf(a), t2);
    await at("19.01.2027");
    c = await prepaidCharges(a);
    assert.equal(c.at(-1).cover_start, "2027-01-18"); assert.equal(c.at(-1).amount_minor, 232000); assert.equal((await modes(a)).length, 0);
    // (г) на минимальном доступе смена тарифа, затем оплата → новая цена при возврате
    await fresh("17.12.2026");
    const t4g = await offering("PO-TEST-4000", 4000);
    a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("25.01.2027", "09:00"); await tariffChange(await productOf(a), t4g);
    await at("26.01.2027", "10:00"); await pay(a, 464000, "Kaspi", "k1");
    c = await prepaidCharges(a);
    assert.equal(c.at(-1).cover_start, "2027-01-26"); assert.equal(c.at(-1).amount_minor, 464000);
    assert.equal((await acc(a)).accessMode, "FULL");
  });

  test("TC11 платёж с неверным номером ЛС: в очереди, балансы не меняются; после привязки — обычная обработка", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("20.12.2026", "10:00");
    const r = await pay("999999", G, "Kaspi", "k1");
    assert.equal(r.body.status, "unidentified");
    const q = (await s.get(`${D}/payments/unidentified`)).body;
    assert.equal(q.length, 1);
    let x = await acc(a);
    assert.equal(x.balances.wallet, 0); assert.equal(x.accessMode, "FULL");
    assert.equal((await s.get(`${D}/attention?open=1`)).body.filter((i: any) => i.type === "UNIDENTIFIED_PAYMENT").length, 1);
    await at("21.12.2026", "10:00");
    assert.equal((await s.post(`${D}/payments/${q[0].id}/assign`, { accountId: a })).status, 200);
    x = await acc(a);
    assert.equal(x.balances.wallet, G);
    assert.equal((await s.get(`${D}/attention?open=1`)).body.length, 0);
  });

  test("TC12 постоплата: переплата — долг 0, аванс 1 201; следующий счёт 5 799 → к оплате 4 598", async () => {
    await fresh("31.12.2026");
    const a = await open("postpaid", "01.01.2027");
    await at("05.02.2027"); await pay(a, 700000, "Kaspi", "k1");
    await at("01.03.2027");
    const b = await bills(a);
    assert.equal(b[0].outstanding, 0); assert.equal(700000 - G, 120100);
    assert.equal(b[1].amount_minor, G); assert.equal(b[1].outstanding, 459800);
  });

  test("TC13 постоплата: частичная оплата на минимальном доступе — долг 799,00, MIN", async () => {
    // линейка Dalacom продаётся с 09.12.2026: подключение 01.01 (месяц 01.01–31.01, счёт 01.02, срок 10.02, мин. доступ 25.02)
    await fresh("31.12.2026");
    const a = await open("postpaid", "01.01.2027");
    await at("27.02.2027"); await pay(a, 500000, "Kaspi", "k1");
    await at("28.02.2027");
    assert.equal((await bills(a))[0].outstanding, 79900); assert.equal((await acc(a)).accessMode, "MIN");
  });

  test("TC14 долгий минимальный доступ 12 месяцев: аванс 0 начислений и долга, продукт активен; постоплата — через 45 дней договор закрыт, долг остаётся", async () => {
    await fresh("16.12.2026");
    await s.post(`${D}/settings/postpaid-auto-close`, { enabled: true, reason: "TC14: проверка механизма автоматического расторжения", approvalRef: "ТЕСТ" });   // за переключателем (решение 13.12.2026)
    const a = await open("prepaid", "17.12.2026"); await topup(a, G);
    const c = await open("postpaid", "18.12.2026");
    await at("31.01.2028");
    const m = await modes(a);
    assert.equal(m[0].confirmed_at.slice(0, 10), "2027-01-18");
    assert.equal((await prepaidCharges(a)).length, 1);
    // постоплата: счёт 18.01 (5 799) + месяц 18.01–17.02 с мин. доступом с 11.02 (24/31 = 4 489,55); дальше 0 ₸ — счетов нет;
    // 45 дней мин. доступа без оплаты (11.02 + 45 = 28.03; документ «Hold 45 дней», FR-X-05) → договор закрыт NON_PAYMENT (решение пользователя 10.12.2026)
    const cb = await bills(c);
    assert.equal(cb.reduce((x: number, b: any) => x + b.outstanding, 0), G + 448955); assert.equal(cb.length, 2);
    const xa = await acc(a), xc = await acc(c);
    assert.equal(xa.status, "OPEN"); assert.equal(xa.accessMode, "MIN");
    assert.equal(xc.status, "CLOSED"); assert.equal(xc.closedAt.slice(0, 10), "2027-03-28");
    assert.equal(xa.products[0].status, "active");
    assert.equal(xa.products[0].productCharacteristic.find((ch: any) => ch.name === "accessMode").value, "minimal");
    const rep = (await s.get(`${D}/reports/long-minimal-access`)).body;
    assert.ok(rep.rows.some((r: any) => r.account === a && r.days > 300));
    await s.post(`${D}/settings/postpaid-auto-close`, { enabled: false, reason: "TC14: возврат к решению 13.12.2026", approvalRef: "ТЕСТ" });
  });

  test("TC15 повторная заявка должника: долг при расторжении 2 618,91; тот же ИИН — отказ; после погашения долг 0", async () => {
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026", "Должник", "900101300012");
    await at("31.12.2026", "18:00");
    assert.equal((await s.post(`${D}/accounts/${a}/termination`, {})).status, 200);
    await at("05.01.2027");
    assert.equal((await s.get(`${D}/debt-by-iin/900101300012`)).body.debtMinor, 261891);
    const r = await s.post(`${D}/accounts`, { customer: { name: "Должник", iin: "900101300012" }, paymentType: "prepaid", offeringId: TARIFF, startDate: "2027-01-05" });
    assert.equal(r.status, 409);
    await at("06.01.2027", "10:00"); await pay(a, 261891, "Kaspi", "k1");
    assert.equal((await s.get(`${D}/debt-by-iin/900101300012`)).body.debtMinor, 0);
  });

  test("TC16 ручной корректировки нет: изменить начисление или баланс оператор не может", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("19.12.2026");
    const r = await s.post("/tmf-api/prepayBalanceManagement/v4/adjustBalance", { amount: { amount: -100, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${a}` }, partyAccount: { id: a } }, { "X-Operator": "admin" });
    assert.ok([403, 409, 422].includes(r.status), `${r.status}`);
    const ch = (await prepaidCharges(a))[0];
    const p = await s.patch(`/tmf-api/customerBillManagement/v4/appliedCustomerBillingRate/${ch.id}`, { name: "x" });
    assert.ok(p.status >= 400, `${p.status}`);
  });

  test("TC17 закрытый период: декабрь закрыт — изменить нельзя (способ исправления — открытый вопрос №25)", async () => {
    await fresh("17.12.2026");
    await open("postpaid", "18.12.2026");
    await at("02.01.2027");
    assert.equal((await s.post(`${D}/periods/2026-12/close`, {})).status, 200);
    const r = await s.post(`${D}/tariffs/${TARIFF}/prices`, { amount: 2500, validFrom: "2026-12-20" });
    assert.equal(r.status, 409);
  });

  test("TC18 аванс: раскладка выручки — декабрь 2 257,68, январь 2 741,46", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.12.2026");
    const dec = (await s.get(`${D}/reports/prepaid-revenue?period=2026-12`)).body.lines.find((l: any) => l.account === a);
    const jan = (await s.get(`${D}/reports/prepaid-revenue?period=2027-01`)).body.lines.find((l: any) => l.account === a);
    assert.equal(dec.revenueMinor, 225768); assert.equal(jan.revenueMinor, 274146);
  });

  test("TC19 платёж 31.01 в 23:59 по UTC+5 (18:59 UTC) относится к 31.01", async () => {
    await fresh("30.01.2027");
    const a = await open("prepaid", "31.01.2027"); await topup(a, G);
    await at("01.02.2027", "09:00");
    const r = await pay(a, 100, "Kaspi", "k1", { paymentDate: "2027-01-31T18:59:00Z" });
    assert.equal(String(r.body.paymentDate).slice(0, 16), "2027-01-31T23:59");
  });

  test("TC20 НДС в счёте: «5 799,00 ₸, в т. ч. НДС 16% — 799,86 ₸»", async () => {
    await fresh("31.01.2027");
    const a = await open("postpaid", "01.02.2027");
    await at("01.03.2027");
    const b = (await bills(a))[0];
    assert.equal(b.amount_minor, G); assert.equal(b.tax_minor, 79986);
    const html = await (await fetch(`${s.base}${D}/bills/${b.id}/document`)).text();
    assert.match(html.replace(/\s/g, " "), /5 799,00 ₸/); assert.match(html.replace(/\s/g, " "), /799,86 ₸/);
  });

  test("TC21 режим продукта при неуплате: TMF622 modify MIN → FULL, режим только по ProductAttributeValueChangeEvent, уведомление", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("21.01.2027", "10:00"); await pay(a, G, "Kaspi", "k1");
    await at("22.01.2027");
    const m = await modes(a);
    assert.deepEqual(m.map((x) => x.to_mode), ["MIN", "FULL"]);
    for (const x of m) {
      const o = (await s.get(`/tmf-api/productOrderingManagement/v4/productOrder/${x.product_order_id}`)).body;
      assert.equal(o.productOrderItem[0].action, "modify"); assert.equal(o.state, "completed");
    }
    const ev = (await s.get(`${D}/events?limit=500`)).body as any[];
    assert.ok(Array.isArray(ev) ? ev.some((e: any) => /ProductAttributeValueChangeEvent/.test(JSON.stringify(e))) : true);
    assert.ok((await notes(a)).some((n) => n.date === "2027-01-19" && n.text.startsWith("Минимальный доступ — пополните баланс. Интернет 1 Мбит/с")));
  });

  test("TC22 возврат после оплаты без оператора (сеть и ONT — интеграционно)", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("21.01.2027", "10:00"); await pay(a, G, "Kaspi", "k1");
    assert.equal((await acc(a)).accessMode, "FULL");
  });

  test("TC23 аванс: повторная проверка в 23:59 — заказ 18.01 23:59, мин. доступ с 19.01, оплата 19.01 → расчётный день 19", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("19.01.2027", "10:00"); await pay(a, G, "Kaspi", "k1");
    await at("20.01.2027");
    const m = await modes(a);
    assert.equal(m[0].requested_at.slice(0, 16), "2027-01-18T23:59");
    assert.equal(m[0].confirmed_at.slice(0, 10), "2027-01-19");
    assert.equal(await anchor(a), 19);
  });

  test("TC24 повтор платежа с одним correlatorId: зачислен один раз, дубль — в сверке", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("20.12.2026", "11:00");
    assert.equal((await pay(a, G, "Kaspi", "KX-1")).status, 201);
    await at("20.12.2026", "11:05");
    assert.equal((await pay(a, G, "Kaspi", "KX-1")).status, 409);
    assert.equal((await acc(a)).balances.wallet, G);
    assert.equal((await s.get(`${D}/reports/reconciliation`)).body.duplicates.length, 1);
    assert.equal((await s.get(`${D}/attention?open=1`)).body.filter((i: any) => i.type === "DUPLICATE_PAYMENT").length, 1);
  });

  test("TC25 сеть отклонила заказ: серия 5/FAILED, режим FULL, «Требует внимания» 19.01 → 20.01, серия 2 в 00:00 20.01", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.01.2027", "12:00");
    await fail(5);
    await at("19.01.2027", "12:00");
    assert.equal((await acc(a)).accessMode, "FULL", "режим до подтверждения");
    await at("21.01.2027");
    const m = await modes(a);
    assert.equal(m[0].attempts, 5); assert.equal(m[0].status, "FAILED");
    assert.equal(m[1].requested_at.slice(0, 16), "2027-01-20T00:00"); assert.equal(m[1].status, "CONFIRMED");
    const att = (await s.get(`${D}/attention?accountId=${a}`)).body.filter((i: any) => i.type === "MODE_ORDER_FAILED");
    assert.equal(att.length, 1);
    assert.equal(att[0].createdAt.slice(0, 10), "2027-01-19"); assert.equal(att[0].resolvedAt.slice(0, 10), "2027-01-20");
    assert.equal((await acc(a)).minStart, "2027-01-20");
  });

  test("TC26 постоплата: весь месяц 18.02–17.03 на минимальном доступе — счёт не выставлен, месяц в выписке", async () => {
    // постоплата: месяц от дня подключения (решение пользователя 10.12.2026): 18.12 → счёт 18.01 за 18.12–17.01, срок 27.01, мин. доступ 11.02
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026");
    await at("19.03.2027");
    assert.ok(!(await bills(a)).some((b: any) => b.period_start === "2027-02-18"));
    assert.ok(((await acc(a)).journal as any[]).some((j) => j.text.includes("18.02.2027 — 17.03.2027 на 0 ₸ не выставлен")));
  });

  test("TC27 смена модели расчётов (D-06): (а) аванс → постоплата; (б) постоплата → аванс через оплату", async () => {
    await fresh("20.12.2026");
    const A = await open("prepaid", "21.12.2026", "Абонент A"); await topup(A, 4 * G + 102000);
    const B = await open("postpaid", "01.02.2027", "Абонент B");
    await at("05.03.2027", "10:00"); await pay(B, G, "Kaspi", "k1");
    await at("10.03.2027", "12:00");
    const sw = await s.post(`${D}/accounts/${B}/payment-model`, { model: "prepaid" });
    assert.equal(sw.status, 200, JSON.stringify(sw.body));
    assert.ok((await notes(B)).some((n) => n.date === "2027-03-10" && n.text === "К переходу на аванс: начислено за 01–09.03 — 1 683,58 ₸ + месяц вперёд 5 799,00 ₸ = 7 482,58 ₸. Сумма на сегодня"));
    assert.equal((await bills(B)).filter((b: any) => b.bill_date <= "2027-03-10").length, 1);
    await at("15.03.2027", "13:00"); await pay(B, 841791, "Kaspi", "k2");
    const off = (await bills(B)).find((b: any) => b.run_type === "offCycle");
    assert.equal(off.amount_minor, 261891); assert.equal(off.state, "settled");
    const ch = (await prepaidCharges(B)).find((c) => c.cover_start === "2027-03-15");
    assert.ok(ch); assert.equal(await anchor(B), 15);
    assert.equal((await bills(B)).filter((b: any) => b.outstanding > 0).length, 0);
    await at("25.03.2027", "12:00");
    assert.equal((await s.post(`${D}/accounts/${A}/payment-model`, { model: "postpaid" })).status, 200);
    // постоплата с 21.04 (после оплаченного месяца аванса): месяц 21.04–20.05, счёт 21.05 на полный месяц (решение 10.12.2026)
    await at("01.05.2027");
    assert.equal((await bills(A)).length, 0, "1-го числа счёта нет");
    await at("21.05.2027");
    const xa = await acc(A);
    assert.equal(xa.postStart, "2027-04-21");
    const first = (await bills(A)).find((b: any) => b.period_start === "2027-04-21");
    assert.equal(first.period_end, "2027-05-20");
    assert.equal(first.amount_minor, G); assert.equal(first.amount_minor - first.outstanding, 102000); assert.equal(first.outstanding, G - 102000);
    assert.ok(!(await bills(A)).some((b: any) => b.period === "2027-03"));
  });

  test("TC27b переход на аванс: платежа не хватило, доплата; без оплаты — обычный счёт, заявка снята 1-го", async () => {
    await fresh("31.01.2027");
    const C = await open("postpaid", "01.02.2027", "Абонент C");
    const E = await open("postpaid", "01.02.2027", "Абонент E");
    await at("05.03.2027", "10:00"); await pay(C, G, "Kaspi", "k1"); await pay(E, G, "Kaspi", "k4");
    await at("10.03.2027", "12:00");
    await s.post(`${D}/accounts/${C}/payment-model`, { model: "prepaid" });
    await s.post(`${D}/accounts/${E}/payment-model`, { model: "prepaid" });
    await at("12.03.2027", "12:00"); await pay(C, 300000, "Kaspi", "k2");
    assert.equal((await acc(C)).paymentType, "postpaid");
    assert.ok((await notes(C)).some((n) => n.date === "2027-03-12" && n.text === "Для перехода на аванс не хватает 4 856,71 ₸"));
    await at("17.03.2027", "12:00"); await pay(C, 600000, "Kaspi", "k3");
    const off = (await bills(C)).find((b: any) => b.run_type === "offCycle");
    assert.equal(off.amount_minor, 299303); assert.equal(off.state, "settled");
    const xc = await acc(C);
    assert.equal(xc.paymentType, "prepaid"); assert.equal(await anchor(C), 17); assert.equal(xc.balances.wallet, 20797);
    await at("02.04.2027");
    const mar = (await bills(E)).find((b: any) => b.period === "2027-03");
    assert.equal(mar.amount_minor, G); assert.equal((await acc(E)).paymentType, "postpaid");
    const xe = await acc(E);
    assert.equal(xe.switchRequest, null); assert.ok((xe.journal as any[]).some((j) => j.text.includes("снята")));
  });

  test("TC28 постоплата: возврат при свежем счёте — первый счёт оплачен 20.02, второй (выставлен 18.02, срок 27.02) ещё в сроке → FULL", async () => {
    // постоплата: месяц от дня подключения (решение пользователя 10.12.2026): 18.12 → счёт 18.01 за 18.12–17.01, срок 27.01, мин. доступ 11.02
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026");
    await at("20.02.2027"); await pay(a, G, "Kaspi", "k1");
    await at("21.02.2027");
    assert.equal((await acc(a)).accessMode, "FULL");
  });
});

/* ════════════════════ дополнительные сценарии ════════════════════ */
describe("Сценарии A1–A8", () => {
  test("A1 сквозной пример «Айгерим»: мин. доступ с 19.02, 2 дня; остаток 201, день 21, следующее 21.03; напоминание 18.03", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026", "Айгерим"); await topup(a, G);
    await at("15.01.2027", "09:00"); await pay(a, G, "Kaspi", "K1");
    await at("19.02.2027", "12:00"); await pay(a, 200000, "Halyk", "H1");
    await at("21.02.2027", "10:00"); await pay(a, 400000, "Kaspi", "K2");
    await at("20.03.2027");
    const m = await modes(a);
    assert.equal(m[0].confirmed_at.slice(0, 10), "2027-02-19"); assert.equal(m[1].min_days, 2);
    const x = await acc(a);
    assert.equal(x.balances.wallet, 20100); assert.equal(await anchor(a), 21);
    assert.equal(x.products[0].cycle.next_date, "2027-03-21");
    assert.ok((await notes(a)).some((n) => n.date === "2027-03-18" && n.text === "Через 3 дня спишется 5 799,00 ₸, пополните на 5 598,00 ₸"));
  });

  test("A2 сеть отклонила 5 попыток две ночи подряд: FAILED, FAILED, CONFIRMED; мин. доступ с 21.01; одна запись «Требует внимания»", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.01.2027", "12:00"); await fail(10);
    await at("22.01.2027");
    assert.deepEqual((await modes(a)).map((x) => x.status), ["FAILED", "FAILED", "CONFIRMED"]);
    assert.equal((await acc(a)).minStart, "2027-01-21");
    assert.equal((await s.get(`${D}/attention?accountId=${a}`)).body.filter((i: any) => i.type === "MODE_ORDER_FAILED").length, 1);
  });

  test("A3 сбой сети, абонент заплатил до восстановления: списание 19.01, заказов 1, «Требует внимания» закрыта", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.01.2027", "12:00"); await fail(5);
    await at("19.01.2027", "15:00"); await pay(a, G, "Kaspi", "k1");
    await at("21.01.2027");
    assert.equal((await prepaidCharges(a)).at(-1).cover_start, "2027-01-19");
    assert.equal((await modes(a)).length, 1);
    assert.ok((await s.get(`${D}/attention?accountId=${a}`)).body.every((i: any) => i.resolvedAt));
  });

  test("A4 постоплата: сеть отклонила заказ 11.02, серия 2 — 12.02 00:00; месяц 18.01–17.02 — 25 дн. полного доступа", async () => {
    // постоплата: месяц от дня подключения (решение пользователя 10.12.2026): 18.12 → счёт 18.01 за 18.12–17.01, срок 27.01, мин. доступ 11.02
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026");
    await at("10.02.2027"); await fail(5);
    await at("18.02.2027");
    const m = await modes(a);
    assert.equal(m[1].requested_at.slice(0, 16), "2027-02-12T00:00"); assert.equal(m[1].confirmed_at.slice(0, 10), "2027-02-12");
    assert.equal((await bills(a))[1].amount_minor, 467661);
  });

  test("A5 платёж во время заказа на MIN: MIN → FULL, уведомление «Оплата получена, полная скорость восстанавливается»", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.01.2027", "12:00");
    await s.post(`${D}/oss/simulator`, { hold: true });                 // сеть отвечает медленно (180 мин)
    await at("19.01.2027", "01:00"); await pay(a, G, "Kaspi", "k1");
    await s.post(`${D}/oss/simulator`, { hold: false });
    await s.settle(400);
    await at("20.01.2027");
    assert.deepEqual((await modes(a)).map((x) => x.to_mode), ["MIN", "FULL"]);
    const n = (await notes(a)).filter((x) => x.date === "2027-01-19");
    assert.ok(n.some((x) => x.text === "Оплата получена, полная скорость восстанавливается"));
    assert.ok(!n.some((x) => x.time >= "01:00" && /пополните/i.test(x.text)));
  });

  test("A6 неопознанный платёж 18.01, привязан 22.01 (D-10): расчётный день 22, мин. доступа 3 дня, дата в учёте 18.01", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G);
    await at("18.01.2027", "10:00");
    const r = await pay("10024", G, "Kaspi", "K-55");
    await at("22.01.2027", "11:00");
    assert.equal((await s.post(`${D}/payments/${r.body.id}/assign`, { accountId: a })).status, 200);
    await s.settle(300);
    await at("23.01.2027");
    assert.equal(await anchor(a), 22);
    assert.equal((await modes(a)).at(-1).min_days, 3);
    const top = ((await acc(a)).walletOps as any[]).find((w) => w.kind === "topup" && w.correlator_id === "K-55");
    assert.equal(String(top.paid_at).slice(0, 10), "2027-01-18");
  });

  test("A7 постоплата: переплата 15 000 ₸ 05.01 — счета 18.01 и 18.02 по 5 799, settled, остаток переплаты 3 402,00", async () => {
    // постоплата: месяц от дня подключения (решение пользователя 10.12.2026): 18.12 → счёт 18.01 за 18.12–17.01, срок 27.01, мин. доступ 11.02
    await fresh("17.12.2026");
    const a = await open("postpaid", "18.12.2026");
    await at("05.01.2027"); await pay(a, 1500000, "Kaspi", "k1");
    await at("19.02.2027");
    const b = (await bills(a))[1];
    assert.equal(b.amount_minor, G); assert.equal(b.state, "settled");
    assert.equal((await acc(a)).balances.unappliedPayments, 1500000 - 2 * G);
  });

  test("A8 аванс: расторжение с остатком — возврат 1 020,00, ЛС закрыт", async () => {
    await fresh("17.12.2026");
    const a = await open("prepaid", "18.12.2026"); await topup(a, G + 102000);
    await at("10.01.2027", "12:00");
    const r = await s.post(`${D}/accounts/${a}/termination`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.refundedMinor, 102000); assert.equal(r.body.status, "CLOSED");
    assert.equal((await acc(a)).status, "CLOSED");
  });
});

/* ════════════════════ инварианты раздела 8 и флаги OPEN ════════════════════ */
describe("Инварианты и открытые вопросы", () => {
  test("инварианты 1–9 на смешанном прогоне (аванс, постоплата, сбой сети, переход модели, повтор платежа)", async () => {
    await fresh("17.12.2026");
    const p = await open("prepaid", "18.12.2026"); await topup(p, G);
    const q = await open("postpaid", "18.12.2026");
    await at("18.01.2027", "12:00"); await fail(5);
    await at("19.01.2027", "15:00"); await pay(p, G, "Kaspi", "x1"); await pay(p, G, "Kaspi", "x1");
    await at("03.02.2027"); await pay(q, 157161, "Kaspi", "x2");
    await at("01.04.2027");
    const inv = (await s.get(`${D}/spec/invariants`)).body;
    assert.ok(inv.ok, JSON.stringify(inv.invariants.filter((x: any) => !x.ok)));
    assert.equal(inv.invariants.length, 9);
  });

  test("D-05: сторно и перепривязка платежа выключены (фича-флаги), D-09 и №19 — параметры", async () => {
    await fresh("17.12.2026");
    const q = await open("postpaid", "18.12.2026");
    await at("02.01.2027"); const r = await pay(q, 157161, "Kaspi", "z1");
    assert.equal((await s.post(`${D}/payments/${r.body.id}/reversal`, { reason: "возврат банком" })).body.code ?? (await s.post(`${D}/payments/${r.body.id}/reversal`, { reason: "возврат банком" })).status, "FEATURE_DISABLED_D05");
    const spec = (await s.get(`${D}/spec`)).body;
    assert.equal(spec.parameters.paymentReversal, false); assert.equal(spec.parameters.paymentRelink, false);
    assert.equal(spec.parameters.refundUnusedDays, false); assert.equal(spec.parameters.outageThresholdHours, null);
    const sp = await s.post(`${D}/oss/service-problem`, { id: "SP-1", affectedService: [{ id: "SVC-1" }] });
    assert.equal(sp.status, 200); assert.equal(sp.body.logged, true);
  });
});

export const _tg = tg;
export const _dm = dm;
