/**
 * Сетка Dalacom 100 / 300 / 500 (решения PO R3, R6, D1–D5 — docs/PRODUCT_CATALOG.md), строго по TMF620/TMF622/TMF637:
 *   3 предложения, сроки договора 0 / 12 / 24 / 36 мес в productOfferingTerm[] (абонент выбирает срок в заказе, срок фиксирует цену и
 *   не меняет скорость), профиль OSS в данных (bandwidthProfile), каталог и категории, SIM 2 890 ₸ (0–9), ТВ+ 1 500 ₸ (30 дней бесплатно),
 *   без витринных цен (D5); единый расчёт Helper = заказ = биллинг, цена договора фиксирована на срок.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const PC = "/tmf-api/productCatalogManagement/v4";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4",
  apt: "/tmf-api/appointment/v4", wo: "/tmf-api/workOrderManagement/v4", inv: "/tmf-api/productInventory/v4" };
const ok = (r: any, code = 201) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });
const quote = async (offering: string, sims = 0, tv = false, term?: number) => s.get(`${D}/quote?offering=${offering}&sims=${sims}&tv=${tv ? 1 : 0}${term != null ? `&term=${term}` : ""}`);

/** the app order: internet + ТВ+ + SIM items related to it (TMF622 productOrderItemRelationship reliesOn) */
async function order(name: string, phone: string, offering: string, addressId: string, o: { sims?: number; tv?: boolean; seen?: number; term?: number; slot?: number } = {}) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium })).id, name, "@referredType": "Individual" }, contactMedium }));
  const slots = ok(await s.post(`${T.apt}/searchTimeSlot`, { relatedPlace: place(addressId) }));
  const apt = ok(await s.post(`${T.apt}/appointment`, { validFor: slots.availableTimeSlot[o.slot ?? 0].validFor, relatedPlace: place(addressId), relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }));
  const rel = [{ id: "1", relationshipType: "reliesOn" }];
  const items = [{ id: "1", action: "add", productOffering: { id: offering }, appointment: { id: apt.id },
      product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }, ...(o.term != null ? [{ name: "contractTermMonths", value: o.term }] : [])] } },
    ...(o.tv ? [{ id: "tv", action: "add", productOffering: { id: "PO-TV-PLUS" }, productOrderItemRelationship: rel }] : []),
    ...Array.from({ length: o.sims ?? 0 }, (_, k) => ({ id: `sim${k + 1}`, action: "add", productOffering: { id: "PO-MOB-SIM" }, productOrderItemRelationship: rel }))];
  return s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }], productOrderItem: items,
    ...(o.seen != null ? { orderTotalPrice: [{ priceType: "recurring", price: { taxIncludedAmount: { unit: "KZT", value: o.seen } } }] } : {}) });
}

test("TMF620: 3 предложения Dalacom 100 / 300 / 500 со сроками 0/12/24/36, профиль OSS и модели оплаты в данных, каталог и категории; SIM, ТВ+ с пробным периодом, пакет 0–9 SIM; старая сетка снята", async () => {
  const prices: Record<string, number> = { "100": 579900, "300": 799900, "500": 999900 };
  const list = (await s.get(`${D}/tariffs`)).body as any[];
  const use = (o: any, n: string) => o.prodSpecCharValueUse.find((x: any) => x.name === n)?.productSpecCharacteristicValue;
  for (const plan of ["100", "300", "500"]) {
    const o = ok(await s.get(`${PC}/productOffering/PO-DAL${plan}`), 200);
    assert.equal(o.lifecycleStatus, "Launched");
    assert.match(o.validFor.startDateTime, /^2026-12-09/);
    assert.equal(use(o, "downloadSpeed")[0].value, Number(plan));
    assert.equal(use(o, "bandwidthProfile")[0].value, `BB-${plan}`, "профиль OSS — данные каталога (5.6)");
    assert.deepEqual(use(o, "paymentType").map((x: any) => [x.value, x.isDefault]), [["prepaid", true], ["postpaid", false]]);
    assert.equal(use(o, "holdAllowed")[0].value, true);
    assert.deepEqual(o.productOfferingTerm.map((t: any) => t.duration.amount), [0, 12, 24, 36]);
    assert.equal(o.productSpecification.id, "PS-INET-GPON");
    assert.equal(o.category[0].id, "CAT-INTERNET");
    assert.deepEqual(o.channel.map((c: any) => c.id), ["APP", "WEB", "SHOP"]);
    assert.equal(o.marketSegment[0].id, "RESIDENTIAL");
    assert.equal(o.nameKk, `Dalacom ${plan}`);
    assert.match(o.descriptionKk, /Мбит\/с/);
    assert.ok(!o.productOfferingPrice.some((r: any) => /-REF$/.test(r.id)), "витринной цены нет (D5)");
    const t = list.find((x) => x.id === o.id);
    assert.equal(t.versions.at(-1).amountMinor, prices[plan], "абонплата с НДС ровно, без копеечной ошибки");
    assert.equal(t.versions.length, 1);
    assert.equal(t.profile, `BB-${plan}`);
    assert.deepEqual(t.termList, [0, 12, 24, 36]);
    assert.equal(t.refPriceMinor, null);
  }
  for (const old of ["PO-DAL100-NONE", "PO-DAL200-36M", "PO-DAL500-12M"]) assert.equal((await s.get(`${PC}/productOffering/${old}`)).status, 404, old);
  // каталог и корневые категории (5.3)
  const cat = ok(await s.get(`${PC}/catalog/CAT-DALACOM-B2C`), 200);
  assert.deepEqual(cat.category.map((c: any) => c.id), ["CAT-INTERNET", "CAT-OPTIONS", "CAT-BUNDLES", "CAT-MOBILE"]);
  const inet = ok(await s.get(`${PC}/category/CAT-INTERNET`), 200);
  assert.equal(inet.isRoot, true);
  assert.deepEqual(inet.productOffering.map((x: any) => x.id), ["PO-PILOT-TEST", "PO-DAL100", "PO-DAL300", "PO-DAL500"]);
  assert.deepEqual(ok(await s.get(`${PC}/category/CAT-OPTIONS`), 200).productOffering.map((x: any) => x.id), ["PO-MOB-SIM", "PO-TV-PLUS"]);
  const tv = ok(await s.get(`${PC}/productOffering/PO-TV-PLUS`), 200);
  const trial = ok(await s.get(`${PC}/productOfferingPrice/${tv.productOfferingPrice.find((r: any) => /TRIAL/.test(r.id)).id}`), 200);
  assert.deepEqual([trial.priceType, trial.percentage, trial.recurringChargePeriodType, trial.recurringChargePeriodLength], ["discount", 100, "day", 30]);
  const b = ok(await s.get(`${PC}/productOffering/PO-BNDL-CONV`), 200);
  assert.equal(b.isBundle, true);
  assert.deepEqual(b.bundledProductOffering.map((x: any) => x.id), ["PO-DAL100", "PO-DAL300", "PO-DAL500", "PO-MOB-SIM", "PO-TV-PLUS"]);
  assert.deepEqual(b.bundledProductOffering.find((x: any) => x.id === "PO-MOB-SIM").bundledProductOfferingOption, { numberRelOfferLowerLimit: 0, numberRelOfferUpperLimit: 9, numberRelOfferDefault: 2 });
  // R1, R2: с запуском сетки 09.12.2026 сняты с продажи (Retired) сетка «2026 BSS v1», PO-HOME-*, PO-MOBILE-20, PO-BIZ-1000 и NET-1;
  // статус совпадает с датой окончания продаж, действующие подписки остаются на своём тарифе (Q8)
  const t1 = list.find((x) => x.id === "NET-1");
  assert.deepEqual([t1.isSellable, t1.lifecycleStatus, t1.saleEnds], [false, "Retired", "2026-12-09"], "NET-1");
  // 22.12.2026: прежние сетки удалены из каталога совсем
  for (const id of ["NET-100", "TV-200", "ALL-500", "OPT-SIM", "PO-HOME-100", "PO-HOME-300", "PO-HOME-500TV", "PO-MOBILE-20", "PO-BIZ-1000"]) assert.ok(!list.some((x) => x.id === id), id);
  // в продаже — только сетка, опции, пакет и пилот (R1 + R4)
  assert.deepEqual(list.filter((x) => x.isSellable).map((x) => x.id).sort(), ["PO-BNDL-CONV", "PO-DAL100", "PO-DAL300", "PO-DAL500", "PO-MOB-SIM", "PO-PILOT-TEST", "PO-TV-PLUS"]);
  // R4, D2: пилот 3 568,97 ₸ без НДС → 4 140,01 ₸ к оплате, 100 Мбит/с (BB-100), без срока договора
  const pilot = list.find((x) => x.id === "PO-PILOT-TEST");
  assert.deepEqual([pilot.versions.at(-1).netMinor, pilot.versions.at(-1).amountMinor, pilot.profile, pilot.speed, pilot.termList], [356897, 414001, "BB-100", 100, []]);
});

test("единый расчёт: контроль из «Dalacom_Тарифы_TMForum с учетам акции» (Dalacom 100, 36 мес, 1 SIM, ТВ+, PROMO-001) — 10 189 ₸/мес, 1-й месяц 5 789 ₸, 2–3-й 7 289 ₸, за срок 356 605,50 ₸", async () => {
  const q = ok(await quote("PO-DAL100", 1, true, 36), 200);
  assert.equal(q.totalMinor, 1018900, "обычная абонплата: 5 799 + 2 890 + 1 500");
  assert.equal(q.firstMonthMinor, 578900, "1-й месяц: ТВ+ бесплатно и −50 % на интернет");
  assert.equal(q.promoMonthMinor, 728900, "2–3-й месяц: −50 % на интернет");
  assert.equal(q.termTotalMinor, 35660400, "за 36 мес с акцией");
  assert.equal(q.termTotalMinor + q.promotion.savingMinor, 36530400, "без акции было бы 365 304 ₸");
  assert.deepEqual([q.promotion.id, q.promotion.percentage, q.promotion.months, q.promotion.offMinor, q.promotion.internetMinor, q.promotion.savingMinor, q.promotion.popId],
    ["PROMO-001", 50, 3, 290000, 289900, 870000, "POP-PROMO-001-DAL100-V2"]);
  // витрина акции (решение 13.12: вниз до целого тенге в пользу абонента): 2 899 / 3 999 / 4 999 ₸ первые 3 мес — на любом сроке договора
  for (const [off, term, now] of [["PO-DAL100", 0, 289900], ["PO-DAL300", 12, 399900], ["PO-DAL500", 24, 499900], ["PO-DAL500", 36, 499900]] as const)
    assert.equal(ok(await quote(off, 0, false, term), 200).promotion?.internetMinor, now, `${off} ${term}`);
  assert.equal(q.refPriceMinor, null, "витринных цен нет (D5)");
  assert.deepEqual([q.offering.speed, q.offering.baseSpeed, q.offering.boost, q.offering.termMonths], [100, 100, 0, 36], "срок не меняет скорость (R6)");
  assert.equal(q.netMinor + q.taxMinor, q.totalMinor, "НДС не начисляется повторно: цены уже с НДС");
  assert.deepEqual(q.quoteItem.map((i: any) => [i.action, i.productOffering.id, i.quantity]), [["add", "PO-DAL100", 1], ["add", "PO-MOB-SIM", 1], ["add", "PO-TV-PLUS", 1]]);
  // таблица сочетаний
  for (const [off, term, sims, tv, total] of [["PO-DAL100", 0, 0, false, 5799], ["PO-DAL300", 12, 0, false, 7999], ["PO-DAL500", 24, 0, false, 9999], ["PO-DAL300", 36, 0, true, 9499],
    ["PO-DAL300", 24, 2, true, 15279], ["PO-DAL500", 36, 9, true, 37509], ["PO-DAL500", 0, 0, true, 11499]] as const)
    assert.equal(ok(await quote(off, sims, tv, term), 200).totalMinor, total * 100, `${off} ${term} мес ${sims} SIM ${tv ? "+ ТВ+" : ""}`);
  // срок не меняет ни цену, ни скорость — только фиксирует цену на срок
  const t0 = ok(await quote("PO-DAL300"), 200), t36 = ok(await quote("PO-DAL300", 0, false, 36), 200);
  assert.equal(t0.totalMinor, t36.totalMinor);
  assert.deepEqual([t0.offering.speed, t36.offering.speed, t0.offering.termMonths, t36.offering.termMonths], [300, 300, 0, 36]);
  assert.equal(t0.termTotalMinor, 799900 * 12 - 400000 * 3, "без контракта — на горизонт 12 мес, из них 3 по акции");
  // ограничения из каталога
  assert.equal((await quote("PO-DAL100", 10, false, 12)).body.code, "SIM_LIMIT");
  assert.equal((await quote("PO-DAL100", 0, false, 7)).body.code, "CONTRACT_TERM", "срок не из списка предложения");
  assert.equal((await quote("NET-1")).body.code, "OFFERING_NOT_SELLABLE", "бесплатного тарифа нет (R2): 1 Мбит/с — профиль сети");
  assert.equal((await quote("NET-200")).body.code, "OFFERING_NOT_FOUND", "прежней сетки в каталоге нет (22.12)");
});

test("TMF622: интернет + ТВ+ + 2 SIM — отдельные подписки TMF637 (reliesOn); сумма проверяется сервером; срок — выбор абонента из списка предложения", async () => {
  const bad = await order("Цена Устарела", "+7 700 500 00 01", "PO-DAL100", "ADDR-MNS-016", { sims: 2, tv: true, seen: 10189, term: 36 });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, "PRICE_CHANGED");
  const wrongTerm = await order("Срок Другой", "+7 700 500 00 02", "PO-DAL100", "ADDR-MNS-016", { term: 18 });
  assert.equal(wrongTerm.body.code, "CONTRACT_TERM");
  const tooMany = await order("Много Сим", "+7 700 500 00 03", "PO-DAL100", "ADDR-MNS-016", { sims: 10, term: 36 });
  assert.equal(tooMany.body.code, "SIM_LIMIT");

  const o = ok(await order("Ерлан Спидбуст", "+7 700 500 00 04", "PO-DAL100", "ADDR-MNS-016", { sims: 2, tv: true, seen: 13079, term: 36 }));
  assert.equal(o.orderTotalPrice[0].price.taxIncludedAmount.value, 13079, "5 799 + 1 500 + 2 × 2 890");
  const ids = o.productOrderItem.map((i: any) => i.product.id);
  assert.equal(new Set(ids).size, 4, "интернет, ТВ+ и каждая SIM — своя подписка");
  const main = ok(await s.get(`${T.inv}/product/${ids[0]}`), 200);
  assert.equal(main.productCharacteristic.find((c: any) => c.name === "contractTermMonths").value, 36, "срок — выбор абонента");
  assert.equal(main.productCharacteristic.find((c: any) => c.name === "bandwidthProfile").value, "BB-100", "срок не меняет скорость");
  for (const id of ids.slice(1)) {
    const k = ok(await s.get(`${T.inv}/product/${id}`), 200);
    assert.equal(k.productRelationship[0].relationshipType, "reliesOn");
    assert.equal(k.productRelationship[0].product.id, ids[0]);
    assert.equal(k.status, "pendingActive");
  }

  // монтаж → активация: опции включаются вместе с интернетом; ТВ+ начисляется через 30 дней
  const acc = o.billingAccount.id;
  ok(await s.topup(acc, 40000));
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }), 200);
  await s.settle(600);
  const tvId = o.productOrderItem.find((i: any) => i.productOffering.id === "PO-TV-PLUS").product.id;
  const tvp = ok(await s.get(`${T.inv}/product/${tvId}`), 200);
  assert.equal(tvp.status, "active");
  assert.equal(tvp.productCharacteristic.find((c: any) => c.name === "chargeFrom").value, "2027-02-10");
  const charged = () => s.get(`${D}/charges?accountId=${acc}`).then((r) => (r.body as any[]).filter((c) => c.kind === "recurring"));
  const first = await charged();
  assert.equal(first.reduce((a, c) => a + c.amount_minor, 0), 579900 + 2 * 289000, "1-й месяц: интернет и SIM, ТВ+ бесплатно");
  assert.ok(!first.some((c) => c.product_id === tvId));
  const opt = await s.post(`${D}/products/${tvId}/tariff-change`, { offeringId: "PO-DAL300", effectiveDate: "2027-01-20" });
  assert.equal(opt.status, 422);
  assert.equal(opt.body.code, "OPTION_NO_TARIFF", "у опции нет своего тарифа");
  await s.setDate("2027-02-10");
  const tvCharges = (await charged()).filter((c) => c.product_id === tvId);
  assert.equal(tvCharges.length, 1);
  assert.equal(tvCharges[0].amount_minor, 150000);
});

test("новая цена в каталоге: действует для новых расчётов на любом сроке; договор на срок сохраняет свою цену", async () => {
  const o = ok(await order("Фикс Цена", "+7 700 500 00 05", "PO-DAL300", "ADDR-MNS-022", { slot: 3, term: 24 }));
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.topup(o.billingAccount.id, 20000));
  ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }), 200);
  await s.settle(600);
  // 8 999 ₸ с НДС с 01.06.2027 (без НДС 7 757,76 ₸)
  const r = ok(await s.post(`${D}/tariffs/PO-DAL300/prices`, { amount: 7757.76, validFrom: "2027-06-01" }), 200);
  assert.equal(r.amountMinor, 899900);
  const list = (await s.get(`${D}/tariffs`)).body as any[];
  assert.equal(list.find((x) => x.id === "PO-DAL300").versions.at(-1).amountMinor, 899900);
  await s.setDate("2027-06-02");
  assert.equal(ok(await quote("PO-DAL300", 0, false, 24), 200).totalMinor, 899900, "Helper берёт актуальную версию");
  const sub = ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.id === o.productOrderItem[0].product.id);
  assert.equal(sub.currentPrice.amountMinor, 799900, "действующий договор на 24 мес — по цене на день подключения");
});

test("T04 (F1, E3): новая цена не меняет начисления действующим — абонент без договора остаётся на своей версии, новый подключается по новой", async () => {
  const o = ok(await order("Без Договора", "+7 700 500 00 06", "PO-DAL500", "ADDR-MNS-044", { slot: 5, term: 0 }));
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.topup(o.billingAccount.id, 30000));
  ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }), 200);
  await s.settle(600);
  const pid = o.productOrderItem[0].product.id;
  const price = async () => ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.id === pid).currentPrice.amountMinor;
  assert.equal(await price(), 999900);
  // новая цена через согласование (E3): автор — продакт, финансы, руководитель коммерческого блока
  const today = (await s.get(`${D}/clock`)).body.today as string;
  const from = new Date(Date.parse(`${today}T00:00:00Z`) + 10 * 86400000).toISOString().slice(0, 10);
  const p = ok(await s.post(`${D}/tariffs/PO-DAL500/prices`, { amount: 9482.76, validFrom: from }, { "X-Operator": "product" }), 200);
  for (const [who, role] of [["fin", "finance"], ["boss-comm", "head"]]) {
    const cur = ok(await s.get(`${PC}/productOfferingPrice/${p.popId}`), 200);
    ok(await s.patch(`${PC}/productOfferingPrice/${p.popId}`, { approval: [...cur.approval, { role, decision: "approved" }] }, { "X-Operator": who }), 200);
  }
  await s.setDate(from);
  assert.equal(await price(), 999900, "действующий абонент без договора платит прежнюю цену (F1)");
  assert.equal(ok(await quote("PO-DAL500", 0, false, 0), 200).totalMinor, 1100000, "новое подключение — по новой цене 11 000 ₸");
});

test("заказ «интернет + 2 SIM + ТВ+» закрывается после подключения: завершены все позиции, а не только интернет (репетиция 23.12.2026)", async () => {
  const o = ok(await order("Проверка Заказа", "+7 700 777 00 23", "PO-DAL100", "ADDR-MNS-021", { sims: 2, tv: true }));
  assert.equal(o.state, "inProgress");
  ok(await s.topup(o.billingAccount.id, 50000));
  const wo = (ok(await s.get(`${T.wo}/workOrder?limit=500`), 200) as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.patch(`${T.wo}/workOrder/${wo.id}`, { state: "completed" }), 200);
  await s.settle(800);
  const done = ok(await s.get(`${T.order}/productOrder/${o.id}`), 200);
  assert.deepEqual(done.productOrderItem.map((i: any) => [i.id, i.state]), [["1", "completed"], ["tv", "completed"], ["sim1", "completed"], ["sim2", "completed"]]);
  assert.equal(done.state, "completed");
  assert.ok(done.completionDate, "дата исполнения заказа записана");
});
