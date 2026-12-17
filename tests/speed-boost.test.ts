/**
 * Линейка Speed Boost (документы «Промт_тарифы_Dalacom_TMForum 2» и «тарифы Даласом», 09.12.2026), строго по TMF620/TMF622/TMF637:
 *   12 предложений «тариф × срок» (цена не зависит от срока, срок повышает скорость), SIM 2 890 ₸ (0–9), ТВ+ 1 500 ₸ (30 дней бесплатно),
 *   рекламная цена (ReferenceProductOfferingPrice, не начисляется), единый расчёт Helper = заказ = биллинг, цена договора фиксирована на срок.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-02-17"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const PC = "/tmf-api/productCatalogManagement/v4";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4",
  apt: "/tmf-api/appointment/v4", wo: "/tmf-api/workOrderManagement/v4", inv: "/tmf-api/productInventory/v4" };
const ok = (r: any, code = 201) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });
const quote = async (offering: string, sims = 0, tv = false) => s.get(`${D}/quote?offering=${offering}&sims=${sims}&tv=${tv ? 1 : 0}`);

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

test("TMF620: 12 предложений «тариф × срок» — цена от срока не зависит, скорость растёт (Speed Boost); SIM, ТВ+ с пробным периодом, пакет 0–9 SIM; старая сетка снята", async () => {
  const speeds: Record<string, number[]> = { "100": [100, 100, 200, 300], "200": [200, 300, 400, 500], "500": [500, 500, 600, 700] };
  const prices: Record<string, number> = { "100": 579900, "200": 799900, "500": 999900 };
  const list = (await s.get(`${D}/tariffs`)).body as any[];
  for (const plan of ["100", "200", "500"])
    for (const [j, suf] of ["NONE", "12M", "24M", "36M"].entries()) {
      const o = ok(await s.get(`${PC}/productOffering/PO-DAL${plan}-${suf}`), 200);
      assert.equal(o.lifecycleStatus, "Launched");
      assert.match(o.validFor.startDateTime, /^2026-12-09/);
      assert.equal(o.prodSpecCharValueUse[0].name, "downloadSpeed");
      assert.equal(o.prodSpecCharValueUse[0].productSpecCharacteristicValue[0].value, speeds[plan][j], `${plan} ${suf}`);
      assert.equal(o.productOfferingTerm[0].duration.amount, [0, 12, 24, 36][j]);
      assert.equal(o.productSpecification.id, "PS-INET-GPON");
      const t = list.find((x) => x.id === o.id);
      assert.equal(t.versions.at(-1).amountMinor, prices[plan], "абонплата с НДС ровно, без копеечной ошибки");
      assert.equal(t.profile, `BB-${speeds[plan][j]}`, "профиль скорости OSS — по downloadSpeed");
      // рекламная цена: отдельный POP, не начисляется
      const ref = o.productOfferingPrice.find((r: any) => /-REF$/.test(r.id));
      const pop = ok(await s.get(`${PC}/productOfferingPrice/${ref.id}`), 200);
      assert.equal(pop["@type"], "ReferenceProductOfferingPrice");
      assert.equal(pop.chargeable, false);
      assert.equal(t.versions.length, 1, "рекламная цена не попадает в версии абонплаты");
    }
  const tv = ok(await s.get(`${PC}/productOffering/PO-TV-PLUS`), 200);
  const trial = ok(await s.get(`${PC}/productOfferingPrice/${tv.productOfferingPrice.find((r: any) => /TRIAL/.test(r.id)).id}`), 200);
  assert.deepEqual([trial.priceType, trial.percentage, trial.recurringChargePeriodType, trial.recurringChargePeriodLength], ["discount", 100, "day", 30]);
  const b = ok(await s.get(`${PC}/productOffering/PO-BNDL-CONV`), 200);
  assert.equal(b.isBundle, true);
  assert.deepEqual(b.bundledProductOffering.find((x: any) => x.id === "PO-MOB-SIM").bundledProductOfferingOption, { numberRelOfferLowerLimit: 0, numberRelOfferUpperLimit: 9, numberRelOfferDefault: 2 });
  // в каталоге только линейка Dalacom: старой сетки «2026 BSS v1» нет; Welcome остаётся
  for (const id of ["NET-100", "TV-200", "ALL-500", "OPT-SIM"]) assert.equal(list.find((x) => x.id === id), undefined, id);
  assert.equal(list.find((x) => x.id === "NET-1").isSellable, true);
});

test("единый расчёт: контроль из «Dalacom_Тарифы_TMForum с учетам акции» (Dalacom 100, 36 мес, 1 SIM, ТВ+, PROMO-001) — 10 189 ₸/мес, 1-й месяц 5 789 ₸, 2–3-й 7 289 ₸, за срок 356 604 ₸", async () => {
  const q = ok(await quote("PO-DAL100-36M", 1, true), 200);
  assert.equal(q.totalMinor, 1018900, "обычная абонплата: 5 799 + 2 890 + 1 500");
  assert.equal(q.firstMonthMinor, 578900, "1-й месяц: ТВ+ бесплатно и −50 % на интернет");
  assert.equal(q.promoMonthMinor, 728900, "2–3-й месяц: −50 % на интернет");
  assert.equal(q.termTotalMinor, 35660400, "за 36 мес с акцией");
  assert.equal(q.termTotalMinor + q.promotion.savingMinor, 36530400, "без акции было бы 365 304 ₸");
  assert.deepEqual([q.promotion.id, q.promotion.percentage, q.promotion.months, q.promotion.offMinor, q.promotion.internetMinor, q.promotion.savingMinor, q.promotion.popId],
    ["PROMO-001", 50, 3, 290000, 289900, 870000, "POP-PROMO-001-DAL100-V2"]);
  // витрина акции (решение 13.12: вниз до целого тенге в пользу абонента): 2 899 / 3 999 / 4 999 ₸ первые 3 мес — на любом сроке договора
  for (const [off, now] of [["PO-DAL100-NONE", 289900], ["PO-DAL200-12M", 399900], ["PO-DAL500-24M", 499900], ["PO-DAL500-36M", 499900]] as const)
    assert.equal(ok(await quote(off), 200).promotion?.internetMinor, now, off);
  assert.equal(q.refPriceMinor, 699900, "рекламная цена — фикс заказчика 6 999 ₸");
  assert.equal(q.refSavingMinor, 120000);
  assert.equal(ok(await quote("PO-DAL500-36M"), 200).refSavingMinor, 500000, "Dalacom 500: 14 999 − 9 999");
  assert.deepEqual([q.offering.speed, q.offering.baseSpeed, q.offering.boost, q.offering.termMonths], [300, 100, 200, 36]);
  assert.equal(q.netMinor + q.taxMinor, q.totalMinor, "НДС не начисляется повторно: цены уже с НДС");
  assert.deepEqual(q.quoteItem.map((i: any) => [i.action, i.productOffering.id, i.quantity]), [["add", "PO-DAL100-36M", 1], ["add", "PO-MOB-SIM", 1], ["add", "PO-TV-PLUS", 1]]);
  // таблица сочетаний
  for (const [off, sims, tv, total] of [["PO-DAL100-NONE", 0, false, 5799], ["PO-DAL200-12M", 0, false, 7999], ["PO-DAL500-24M", 0, false, 9999], ["PO-DAL200-36M", 0, true, 9499],
    ["PO-DAL200-24M", 2, true, 15279], ["PO-DAL500-36M", 9, true, 37509], ["PO-DAL500-NONE", 0, true, 11499]] as const)
    assert.equal(ok(await quote(off, sims, tv), 200).totalMinor, total * 100, `${off} ${sims} SIM ${tv ? "+ ТВ+" : ""}`);
  // срок не меняет цену — только скорость
  const t0 = ok(await quote("PO-DAL200-NONE"), 200), t36 = ok(await quote("PO-DAL200-36M"), 200);
  assert.equal(t0.totalMinor, t36.totalMinor);
  assert.deepEqual([t0.offering.speed, t36.offering.speed], [200, 500]);
  assert.equal(t0.termTotalMinor, 799900 * 12 - 400000 * 3, "без контракта — на горизонт 12 мес, из них 3 по акции");
  // ограничения из каталога
  assert.equal((await quote("PO-DAL100-12M", 10)).body.code, "SIM_LIMIT");
  assert.equal((await quote("NET-1", 1)).body.code, "OPTIONS_NOT_ALLOWED", "к бесплатному 1 Мбит/с опции не подключаются");
  // TMF620 lifecycle: снятое с продажи (Retired) в тестовой базе предложение не считается
  assert.equal((await s.patch("/tmf-api/productCatalogManagement/v4/productOffering/PO-DAL500-NONE", { lifecycleStatus: "Retired" })).status, 200);
  assert.equal((await quote("PO-DAL500-NONE")).body.code, "OFFERING_NOT_SELLABLE");
});

test("TMF622: интернет + ТВ+ + 2 SIM — отдельные подписки TMF637 (reliesOn); сумма проверяется сервером; срок задан предложением", async () => {
  const bad = await order("Цена Устарела", "+7 700 500 00 01", "PO-DAL100-36M", "ADDR-MNS-016", { sims: 2, tv: true, seen: 10189 });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, "PRICE_CHANGED");
  const wrongTerm = await order("Срок Другой", "+7 700 500 00 02", "PO-DAL100-36M", "ADDR-MNS-016", { term: 12 });
  assert.equal(wrongTerm.body.code, "CONTRACT_TERM");
  const tooMany = await order("Много Сим", "+7 700 500 00 03", "PO-DAL100-36M", "ADDR-MNS-016", { sims: 10 });
  assert.equal(tooMany.body.code, "SIM_LIMIT");

  const o = ok(await order("Ерлан Спидбуст", "+7 700 500 00 04", "PO-DAL100-36M", "ADDR-MNS-016", { sims: 2, tv: true, seen: 13079 }));
  assert.equal(o.orderTotalPrice[0].price.taxIncludedAmount.value, 13079, "5 799 + 1 500 + 2 × 2 890");
  const ids = o.productOrderItem.map((i: any) => i.product.id);
  assert.equal(new Set(ids).size, 4, "интернет, ТВ+ и каждая SIM — своя подписка");
  const main = ok(await s.get(`${T.inv}/product/${ids[0]}`), 200);
  assert.equal(main.productCharacteristic.find((c: any) => c.name === "contractTermMonths").value, 36, "срок — из предложения");
  assert.equal(main.productCharacteristic.find((c: any) => c.name === "bandwidthProfile").value, "BB-300");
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
  assert.equal(tvp.productCharacteristic.find((c: any) => c.name === "chargeFrom").value, "2027-03-19");
  const charged = () => s.get(`${D}/charges?accountId=${acc}`).then((r) => (r.body as any[]).filter((c) => c.kind === "recurring"));
  const first = await charged();
  assert.equal(first.reduce((a, c) => a + c.amount_minor, 0), 579900 + 2 * 289000, "1-й месяц: интернет и SIM, ТВ+ бесплатно");
  assert.ok(!first.some((c) => c.product_id === tvId));
  const opt = await s.post(`${D}/products/${tvId}/tariff-change`, { offeringId: "PO-DAL200-NONE", effectiveDate: "2027-02-26" });
  assert.equal(opt.status, 422);
  assert.equal(opt.body.code, "OPTION_NO_TARIFF", "у опции нет своего тарифа");
  await s.setDate("2027-03-19");
  const tvCharges = (await charged()).filter((c) => c.product_id === tvId);
  assert.equal(tvCharges.length, 1);
  assert.equal(tvCharges[0].amount_minor, 150000);
});

test("новая цена в каталоге: действует для новых расчётов на всех сроках тарифа; договор на срок сохраняет свою цену", async () => {
  const o = ok(await order("Фикс Цена", "+7 700 500 00 05", "PO-DAL200-24M", "ADDR-MNS-022", { slot: 3 }));
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.topup(o.billingAccount.id, 20000));
  ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }), 200);
  await s.settle(600);
  // 8 999 ₸ с НДС с 01.06.2027 (без НДС 7 757,76 ₸)
  const r = ok(await s.post(`${D}/tariffs/PO-DAL200-NONE/prices`, { amount: 7757.76, validFrom: "2027-06-01" }), 200);
  assert.equal(r.amountMinor, 899900);
  const list = (await s.get(`${D}/tariffs`)).body as any[];
  for (const suf of ["NONE", "12M", "24M", "36M"]) assert.equal(list.find((x) => x.id === `PO-DAL200-${suf}`).versions.at(-1).amountMinor, 899900, `PO-DAL200-${suf}`);
  await s.setDate("2027-06-02");
  assert.equal(ok(await quote("PO-DAL200-24M"), 200).totalMinor, 899900, "Helper берёт актуальную версию");
  const sub = ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.id === o.productOrderItem[0].product.id);
  assert.equal(sub.currentPrice.amountMinor, 799900, "действующий договор на 24 мес — по цене на день подключения");
});

test("Контрольный пример ТЗ 13.12: Dalacom 200 на 36 мес (500 Мбит/с) + 2 SIM, без ТВ+, PROMO-001 → интернет 3 999 ₸, SIM 5 780 ₸, первые 3 месяца 9 779 ₸, с 4-го — 13 779 ₸; все цифры — из серверного расчёта", async () => {
  await s.setDate("2027-02-17");
  const q = ok(await quote("PO-DAL200-36M", 2, false), 200);
  assert.equal(q.offering.speed, 500, "36 мес → 500 Мбит/с");
  assert.equal(q.offering.termMonths, 36);
  assert.equal(q.promotion?.internetMinor, 399900, "интернет по акции 3 999 ₸ (вниз до тенге)");
  const sim = q.quoteItem.find((i: any) => i.productOffering.id === "PO-MOB-SIM");
  assert.equal(sim.quantity, 2);
  assert.equal(sim.quoteItemPrice[0].price.taxIncludedAmount.value, 5780, "SIM 2 × 2 890 = 5 780 ₸");
  assert.equal(q.firstMonthMinor, 977900, "1-й месяц 9 779 ₸");
  assert.equal(q.promoMonthMinor, 977900, "2–3-й месяц 9 779 ₸");
  assert.equal(q.totalMinor, 1377900, "с 4-го месяца 13 779 ₸");
  // та же цифра — в любом тарифе линейки: 2 899 / 3 999 / 4 999
  for (const [off, now] of [["PO-DAL100-12M", 289900], ["PO-DAL200-NONE", 399900], ["PO-DAL500-36M", 499900]] as const)
    assert.equal(ok(await quote(off), 200).promotion?.internetMinor, now, off);
});
