/**
 * Акция PROMO-001 «Скидка 50% на Интернет первые 3 месяца» (файл «Dalacom_Тарифы_TMForum с учетам акции», лист «АКЦИИ»), строго по TM Forum:
 *   TMF671 Promotion (сегмент, тарифы, мин. срок — pattern.criteriaGroup; действие discount 50 → TMF620 POP priceType=discount, 3 мес),
 *   новому подключению — TMF637 productPrice[].productPriceAlteration и TMF622 itemPrice[].priceAlteration,
 *   списание аванса: 3 месяца по 50 % отдельной строкой скидки, с 4-го — полная цена; действующие абоненты акцию не получают.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4",
  apt: "/tmf-api/appointment/v4", wo: "/tmf-api/workOrderManagement/v4", inv: "/tmf-api/productInventory/v4",
  pc: "/tmf-api/productCatalogManagement/v4", promo: "/tmf-api/promotionManagement/v4" };
const ok = (r: any, code = 201) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });

async function order(name: string, phone: string, offering: string, addressId: string, paymentType: "prepaid" | "postpaid", slot = 0) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium })).id, name, "@referredType": "Individual" }, contactMedium }));
  const slots = ok(await s.post(`${T.apt}/searchTimeSlot`, { relatedPlace: place(addressId) }));
  const apt = ok(await s.post(`${T.apt}/appointment`, { validFor: slots.availableTimeSlot[slot].validFor, relatedPlace: place(addressId), relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }));
  return ok(await s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: offering }, appointment: { id: apt.id },
      product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: paymentType }] } }] }));
}
async function install(o: any) {
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }), 200);
  await s.settle(600);
}
const mine: string[] = [];   // products connected by these tests (with the promotion)
const lines = (acc: string, productId: string) => s.get(`${D}/charges?accountId=${acc}`).then((r) => (r.body as any[]).filter((c) => c.product_id === productId));

test("TMF671: акция PROMO-001 в каталоге — сегмент, все тарифы, любой срок; скидка 50 % — POP priceType=discount на 3 месяца", async () => {
  const p = ok(await s.get(`${T.promo}/promotion/PROMO-001`), 200);
  assert.equal(p.name, "Скидка 50% на Интернет первые 3 месяца");
  assert.equal(p.lifecycleStatus, "Active");
  assert.equal(p.validFor.startDateTime.slice(0, 10), "2026-12-09");
  const crit = p.pattern[0].criteriaGroup.flatMap((g: any) => g.criteria);
  assert.ok(crit.some((c: any) => c.criteriaParameter === "customerSegment" && c.criteriaValue === "newConnection"));
  assert.equal(crit.filter((c: any) => c.criteriaParameter === "productOffering.id").length, 12, "3 тарифа × 4 срока");
  const act = p.pattern[0].action;
  assert.deepEqual(act.map((a: any) => [a.actionType, Number(a.actionValue), a.actionEntityRef.id]),
    ["100", "200", "500"].flatMap((c) => [["discount", 50, `POP-PROMO-001-DAL${c}`], ["discount", 50, `POP-PROMO-001-DAL${c}-V2`]]));
  // версия 1 — как в файле: −2 499,57 / −3 447,84 / −4 309,91 ₸ без НДС (с НДС −2 899,50 / −3 999,50 / −4 999,50); закрыта 12.12.2026, не удалена
  for (const [code, net] of [["100", -2499.57], ["200", -3447.84], ["500", -4309.91]] as const) {
    const pop = ok(await s.get(`${T.pc}/productOfferingPrice/POP-PROMO-001-DAL${code}`), 200);
    assert.deepEqual([pop.priceType, pop.percentage, pop.recurringChargePeriodType, pop.recurringChargePeriodLength, pop.version], ["discount", 50, "month", 3, "1"]);
    assert.equal(pop.price.value, net, `DAL${code}`);
    assert.equal(pop.validFor.endDateTime.slice(0, 10), "2026-12-13", "v1 действует по 12.12.2026 включительно");
  }
  // версия 2 с 13.12.2026 (решение руководства): скидка 2 900 / 4 000 / 5 000 ₸ с НДС — цена 2 899 / 3 999 / 4 999 ₸
  for (const code of ["100", "200", "500"]) {
    const pop = ok(await s.get(`${T.pc}/productOfferingPrice/POP-PROMO-001-DAL${code}-V2`), 200);
    assert.deepEqual([pop.priceType, pop.percentage, pop.version, pop.validFor.startDateTime.slice(0, 10), pop.validFor.endDateTime ?? null], ["discount", 50, "2", "2026-12-13", null]);
  }
  const v2 = ((await s.get(`${D}/tariffs`)).body as any[]).filter((x) => /^PO-DAL\d+-NONE$/.test(x.id)).map((x) => [x.id, x.promotion?.popVersion, x.promotion?.discountMinor, x.promotion?.promoPriceMinor]);
  assert.deepEqual(v2, [["PO-DAL100-NONE", "2", 290000, 289900], ["PO-DAL200-NONE", "2", 400000, 399900], ["PO-DAL500-NONE", "2", 500000, 499900]], "витрина получает цену акции с сервера");
  const t = ((await s.get(`${D}/tariffs`)).body as any[]).find((x) => x.id === "PO-DAL200-24M");
  assert.equal(t.promotion.id, "PROMO-001", "витрина приложения видит акцию в каталоге");
});

test("аванс: новое подключение — 3 списания по 50 % (строка скидки), с 4-го месяца полная цена; акция записана в TMF637 и TMF622", async () => {
  const o = await order("Акция Аванс", "+7 700 600 00 01", "PO-DAL100-NONE", "ADDR-MNS-016", "prepaid");
  const it = o.productOrderItem[0];
  assert.equal(it.itemPrice[0].priceAlteration[0].priceType, "discount");
  assert.equal(it.itemPrice[0].priceAlteration[0].applicationDuration, 3);
  assert.equal(it.itemPrice[0].priceAlteration[0].productOfferingPrice.id, "POP-PROMO-001-DAL100-V2");
  assert.equal(o.orderTotalPrice[0].price.taxIncludedAmount.value, 5799, "обычная абонплата в заказе, скидка — priceAlteration");
  const pid = it.product.id, acc = o.billingAccount.id;
  const prod = ok(await s.get(`${T.inv}/product/${pid}`), 200);
  const alt = prod.productPrice.find((x: any) => x.priceType === "recurring").productPriceAlteration[0];
  assert.deepEqual([alt.price.percentage, alt.applicationDuration, alt.productOfferingPrice.id], [50, 3, "POP-PROMO-001-DAL100-V2"]);

  ok(await s.topup(acc, 20000));
  await install(o);
  for (const [k, date] of [[1, "2027-01-11"], [2, "2027-02-11"], [3, "2027-03-11"], [4, "2027-04-11"]] as const) {
    if (k > 1) await s.setDate(date);
    const l = (await lines(acc, pid)).filter((c) => c.cover_start === date);
    const rec = l.filter((c) => c.kind === "recurring"), disc = l.filter((c) => c.kind === "discount");
    assert.equal(rec.length, 1, `месяц ${k}: одно списание`);
    assert.equal(rec[0].amount_minor, 579900, `месяц ${k}: строка абонплаты — полная цена`);
    assert.equal(disc.reduce((a, c) => a + c.amount_minor, 0), k <= 3 ? -290000 : 0, `месяц ${k}: скидка ${k <= 3 ? "−2 900 ₸ (2 899 ₸ к оплате)" : "нет"}`);
  }
  mine.push(pid);
});

test("постоплата: скидка 50 % ровно 3 полных месяца с включения тарифа — неполные первый и последний месяцы по дням", async () => {
  await s.setDate("2027-05-03");
  const o = await order("Акция Счёт", "+7 700 600 00 02", "PO-DAL200-12M", "ADDR-MNS-022", "postpaid", 2);
  const pid = o.productOrderItem[0].product.id, acc = o.billingAccount.id;
  mine.push(pid);
  await install(o);
  ok(await s.pay(acc, 60000));   // аванс на постоплатный счёт: счета гасятся, доступ не ограничивается
  await s.setDate("2027-10-02");
  const prod = ok(await s.get(`${T.inv}/product/${pid}`), 200);
  const act = prod.startDate.slice(0, 10), day = Number(act.slice(8, 10));
  const end = `2027-08-${String(day - 1).padStart(2, "0")}`;          // 3 полных месяца: act … (act + 3 мес − 1 день)
  const all = await lines(acc, pid);
  const disc = all.filter((c) => c.kind === "discount").sort((a, b) => a.cover_start.localeCompare(b.cover_start));
  assert.equal(disc[0].cover_start, act, "скидка с первого дня тарифа");
  assert.equal(disc.at(-1).cover_end, end, "и до конца третьего полного месяца");
  assert.ok(!all.some((c) => c.kind === "discount" && c.cover_start > end), "после — без скидки");
  for (const d of disc) {
    const r = all.find((x) => x.kind === "recurring" && x.period === d.period)!;
    const full = r.amount_minor - Math.floor(r.amount_minor / 2 / 100) * 100;   // акционная цена — вниз до тенге (решение 13.12)
    assert.equal(d.amount_minor, -(d.days >= r.days ? full : Math.round(full * d.days / r.days)), `${d.period}: −50 % за ${d.days} из ${r.days} дн.`);
  }
  // 3 полных месяца по 50 % ≈ 1,5 месячной платы (дни месяцев разные — разница в тиынах)
  const sum = -disc.reduce((a, c) => a + c.amount_minor, 0);
  assert.ok(Math.abs(sum - 799900 * 1.5) < 80000, `скидка ${sum / 100} ₸`);
});

test("1 Мбит/с → первый платный тариф: акция начинается с первой оплаты, бесплатный период её не тратит (аванс)", async () => {
  await s.setDate("2027-10-05");
  const acc = await s.account("Акция Бесплатный", "prepaid", "NET-1", "2027-10-05");
  await s.setDate("2027-10-20");                                   // две недели на 1 Мбит/с
  const p0 = ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.billingAccount?.id === acc);
  assert.equal(p0.productOffering.id, "NET-1");
  mine.push(p0.id);
  ok(await s.topup(acc, 10000));
  const up = await s.post(`${D}/app/accounts/${acc}/upgrade`, { offeringId: "PO-DAL100-NONE" }, { Authorization: "Bearer demo-app-token" });
  assert.ok([200, 201].includes(up.status), JSON.stringify(up.body));
  const prod = ok(await s.get(`${T.inv}/product/${p0.id}`), 200);
  const alt = prod.productPrice.find((x: any) => x.priceType === "recurring").productPriceAlteration?.[0];
  assert.equal(alt?.productOfferingPrice.id, "POP-PROMO-001-DAL100-V2", "первый платный тариф — это подключение, акция записана");
  const dates = ["2027-10-20", "2027-11-20", "2027-12-20", "2028-01-20"];
  for (const [k, date] of dates.entries()) {
    if (k) { ok(await s.topup(acc, 6000)); await s.setDate(date); }
    const l = (await lines(acc, p0.id)).filter((c) => c.cover_start === date);
    assert.equal(l.filter((c) => c.kind === "recurring")[0]?.amount_minor, 579900, `платёж ${k + 1}: абонплата`);
    assert.equal(l.filter((c) => c.kind === "discount").reduce((a, c) => a + c.amount_minor, 0), k < 3 ? -290000 : 0, `платёж ${k + 1}: ${k < 3 ? "со скидкой" : "без скидки"}`);
  }
});

test("1 Мбит/с → платный тариф на постоплате: акция на новой подписке; смена платного на платный — без акции", async () => {
  await s.setDate("2028-02-03");
  const acc = await s.account("Акция Бесплатный Счёт", "postpaid", "NET-1", "2028-02-03");
  const p0 = ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.billingAccount?.id === acc);
  const r = ok(await s.post(`${D}/products/${p0.id}/tariff-change`, { offeringId: "PO-DAL200-NONE", effectiveDate: "2028-02-10" }), 200);
  const alt = r.opened.productPrice.find((x: any) => x.priceType === "recurring").productPriceAlteration?.[0];
  assert.equal(alt?.productOfferingPrice.id, "POP-PROMO-001-DAL200-V2");
  mine.push(r.opened.id);
});

test("демо-абоненты, подключённые с 09.12, получили акцию; смена тарифа акцию не даёт", async () => {
  const subs = (await s.get(`${D}/subscriptions`)).body as any[];
  const promo = (p: any) => (p.productPrice ?? []).some((x: any) => (x.productPriceAlteration ?? []).some((a: any) => /^POP-PROMO-001-/.test(a.productOfferingPrice?.id ?? "")));
  // демо-история: первая подписка каждого ЛС LS-100001…008 — новое подключение; следующая на том же ЛС — смена тарифа
  const demo = subs.filter((p) => !mine.includes(p.id) && /^LS-10000[1-8]$/.test(p.billingAccount?.id ?? "") && /^PO-DAL/.test(p.productOffering?.id ?? "")).sort((a, b) => a.id.localeCompare(b.id));
  const first = new Map<string, any>();
  for (const p of demo) if (!first.has(p.billingAccount.id)) first.set(p.billingAccount.id, p);
  assert.equal(first.size, 8);
  for (const p of first.values()) assert.ok(promo(p), `${p.id}: новое подключение с 09.12 — акция PROMO-001`);
  // LS-100007: смена Dalacom 200 → 500 — не новое подключение, акции нет
  const changes = demo.filter((p) => first.get(p.billingAccount.id) !== p);
  assert.ok(changes.length >= 1);
  for (const p of changes) assert.ok(!promo(p), `${p.id}: смена тарифа — без акции`);
  // смена тарифа у абонента с акцией: новый тариф без акции (акция — только новому подключению)
  const cur = subs.find((p) => p.id === mine[0]);
  const r = await s.post(`${D}/products/${cur.id}/tariff-change`, { offeringId: "PO-DAL500-NONE", effectiveDate: "2027-09-10" });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  await s.setDate("2027-09-11");
  const after = ((await s.get(`${D}/subscriptions`)).body as any[]).filter((p) => p.productOffering?.id === "PO-DAL500-NONE" && p.billingAccount?.id === cur.billingAccount?.id);
  for (const p of after) assert.ok(!(p.productPrice ?? []).some((x: any) => (x.productPriceAlteration ?? []).length), `${p.id}: смена тарифа — без акции`);
});
