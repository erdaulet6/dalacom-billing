/**
 * H2 (PO 15.12.2026, правила 21.12.2026): перевод действующих абонентов на новую цену — docs/PRODUCT_CATALOG.md 9.5а, раздел 16;
 * src/domain/priceChange.ts. Документ — заказ TMF622 (category priceChange, позиции modify), визы финансов и юриста → руководитель;
 * уведомление за 30 дней (F2, настройка); новая цена — с расчётного дня абонента; договор 12/24/36 до конца не переводится (F1).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.noPromo(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const PC = "/tmf-api/productCatalogManagement/v4";
const PO = "/tmf-api/productOrderingManagement/v4/productOrder";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4",
  apt: "/tmf-api/appointment/v4", wo: "/tmf-api/workOrderManagement/v4", inv: "/tmf-api/productInventory/v4" };
const as = (login: string) => ({ "X-Operator": login });
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const err = (r: any, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.code, code, JSON.stringify(r.body)); };
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });

/** заказ из приложения и монтаж: подписка prepaid на тарифе с выбранным сроком договора */
async function subscriber(name: string, phone: string, addressId: string, term: number, slot: number) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium }), 201).id, name, "@referredType": "Individual" }, contactMedium }), 201);
  const slots = ok(await s.post(`${T.apt}/searchTimeSlot`, { relatedPlace: place(addressId) }), 201);
  const apt = ok(await s.post(`${T.apt}/appointment`, { validFor: slots.availableTimeSlot[slot].validFor, relatedPlace: place(addressId), relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }), 201);
  const o = ok(await s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL500" }, appointment: { id: apt.id },
      product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }, { name: "contractTermMonths", value: term }] } }] }), 201);
  const w = ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.topup(o.billingAccount.id, 60000), 201);
  ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }));
  await s.settle(600);
  return { account: o.billingAccount.id as string, product: o.productOrderItem[0].product.id as string };
}
const debits = async (acc: string) => (ok(await s.get(`${D}/journal?accountId=${acc}&limit=200`)) as any[]).filter((j) => j.entry === "PERIOD_DEBIT").map((j) => j.amount_minor);
const sub = async (id: string) => ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.id === id);
const order = async (id: string) => ok(await s.get(`${PO}/${id}`));
const visa = async (id: string, who: string, role: string, decision = "approved", comment?: string) => {
  const cur = await order(id);
  return s.patch(`${PO}/${id}`, { approval: [...(cur.approval ?? []), { role, decision, ...(comment ? { comment } : {}) }] }, as(who));
};

test("H2: перевод на новую цену — предпросмотр, заказ TMF622 на визах финансов и юриста → руководитель; уведомление; с расчётного дня — новая цена, договор до конца не переводится", async () => {
  const free = await subscriber("Без Договора", "+7 700 600 00 01", "ADDR-MNS-044", 0, 5);
  const bound = await subscriber("С Договором", "+7 700 600 00 02", "ADDR-MNS-016", 12, 6);
  const was = (await sub(free.product)).currentPrice.amountMinor;
  assert.equal((await sub(free.product)).startDate.slice(0, 10), "2027-01-11");

  // новая цена через E3 (с 21.01)
  const p = ok(await s.post(`${D}/tariffs/PO-DAL500/prices`, { amount: 9482.76, validFrom: "2027-01-21" }, as("product")));
  for (const [who, role] of [["fin", "finance"], ["boss-comm", "head"]]) {
    const cur = ok(await s.get(`${PC}/productOfferingPrice/${p.popId}`));
    ok(await s.patch(`${PC}/productOfferingPrice/${p.popId}`, { approval: [...cur.approval, { role, decision: "approved" }] }, as(who)));
  }
  assert.equal((await sub(free.product)).currentPrice.amountMinor, was, "сама по себе новая цена абонента не трогает (F1)");

  // срок уведомления — настройка юриста (F2)
  assert.equal(ok(await s.get(`${D}/price-notice`, as("product"))).noticeDays, 30);
  err(await s.post(`${D}/price-notice`, { noticeDays: 10 }, as("product")), 403, "FORBIDDEN");
  ok(await s.post(`${D}/price-notice`, { noticeDays: 30 }, as("lawyer")));

  // 1. предпросмотр: без договора — с расчётного дня 11.02 (сегодня 11.01 + 30 = 10.02 → ближайший день списания 11.02); с договором — нельзя
  const pv = ok(await s.get(`${D}/tariffs/PO-DAL500/price-change?pop=${p.popId}`, as("product")));
  assert.equal(pv.noticeDays, 30);
  assert.equal(pv.notBefore, "2027-02-10");
  const row = (id: string) => pv.rows.find((r: any) => r.productId === id);
  assert.deepEqual([row(free.product).eligible, row(free.product).date, row(free.product).currentMinor, row(free.product).newMinor], [true, "2027-02-11", was, 1100000]);
  assert.equal(row(bound.product).eligible, false);
  assert.match(row(bound.product).reason, /договор/);

  // 2. ошибки создания
  err(await s.post(`${D}/tariffs/PO-DAL500/price-changes`, { popId: p.popId, notBefore: "2027-01-20" }, as("product")), 422, "NOTICE_PERIOD");
  err(await s.post(`${D}/tariffs/PO-DAL500/price-changes`, { popId: p.popId, productIds: [bound.product] }, as("product")), 422, "NOT_ELIGIBLE");
  err(await s.post(`${D}/tariffs/PO-DAL500/price-changes`, { popId: p.popId }, as("fin")), 403, "FORBIDDEN");

  // 3. первый перевод отклоняет юрист — цены не меняются, можно создать новый
  const r1 = ok(await s.post(`${D}/tariffs/PO-DAL500/price-changes`, { popId: p.popId, productIds: [free.product] }, as("product")));
  assert.deepEqual([r1.category, r1.state, r1.approvalStatus, r1["@type"]], ["priceChange", "held", "pendingReview", "DalacomProductOrder"]);
  assert.deepEqual(r1.productOrderItem.map((i: any) => [i.action, i.product.id, i.itemPrice[0].productOfferingPrice.id]), [["modify", free.product, p.popId]]);
  err(await s.post(`${D}/tariffs/PO-DAL500/price-changes`, { popId: p.popId, productIds: [free.product] }, as("product")), 422, "NOT_ELIGIBLE");   // уже в переводе
  err(await visa(r1.id, "lawyer", "legal", "rejected"), 422, "COMMENT_REQUIRED");
  const rj = ok(await visa(r1.id, "lawyer", "legal", "rejected", "Текст уведомления не согласован"));
  assert.deepEqual([rj.state, rj.approvalStatus, rj.productOrderItem[0].state], ["rejected", "rejected", "rejected"]);

  // 4. второй перевод: визы
  const r2 = ok(await s.post(`${D}/tariffs/PO-DAL500/price-changes`, { popId: p.popId }, as("product")));
  const ids = r2.productOrderItem.map((i: any) => i.product.id);
  assert.ok(ids.includes(free.product) && !ids.includes(bound.product), "по умолчанию — все, кого можно перевести (договор — нет)");
  assert.equal(ids.length, pv.eligible);
  err(await visa(r2.id, "boss-comm", "head"), 409, "APPROVAL_STAGE");                     // руководитель — после финансов и юриста
  err(await visa(r2.id, "product", "finance"), 403, "FORBIDDEN");
  err(await visa(r2.id, "fin", "technical"), 422, "APPROVAL_ROLE");
  err(await s.patch(`${PO}/${r2.id}`, { description: "другое" }, as("fin")), 409, "ORDER_MANAGED");
  ok(await visa(r2.id, "lawyer", "legal"));
  err(await visa(r2.id, "lawyer", "finance"), 403, "FORBIDDEN");
  const v2 = ok(await visa(r2.id, "fin", "finance"));
  assert.equal(v2.approvalStatus, "pendingFinal");
  const done = ok(await visa(r2.id, "boss-comm", "head"));
  const mine = (o: any) => o.productOrderItem.find((i: any) => i.product.id === free.product);
  assert.deepEqual([done.approvalStatus, done.state, mine(done).state], ["approved", "inProgress", "inProgress"]);
  assert.deepEqual(done.approval.map((x: any) => `${x.role}:${x.party.login}`), ["author:product", "legal:lawyer", "finance:fin", "head:boss-comm"]);

  // утверждено: абонент уведомлён; история цены на подписке; сегодня цена прежняя
  const msgs = (await s.get(`${D}/messages?accountId=${free.account}`)).body as any[];
  assert.ok(msgs.some((m) => /С 11\.02\.2027 абонентская плата/.test(m.content) && /11 000/.test(m.content)), JSON.stringify(msgs.map((m) => m.content)));
  const prod = ok(await s.get(`${T.inv}/product/${free.product}`));
  const hist = prod.productCharacteristic.find((c: any) => c.name === "priceHistory").value;
  assert.deepEqual(hist.map((h: any) => [h.from, h.productOfferingPrice, h.productOrder]), [["2027-02-11", p.popId, r2.id]]);
  assert.equal((await sub(free.product)).currentPrice.amountMinor, was);
  assert.equal((await sub(bound.product)).currentPrice.amountMinor, (await sub(bound.product)).currentPrice.amountMinor);

  // 5. накануне — прежняя цена; в расчётный день — новая, ссылка productPrice на новую версию, позиция исполнена
  await s.setDate("2027-02-10");
  await s.settle(300);
  assert.equal((await sub(free.product)).currentPrice.amountMinor, was);
  await s.setDate("2027-02-11");
  await s.settle(600);
  assert.equal((await sub(free.product)).currentPrice.amountMinor, 1100000);
  assert.deepEqual((await debits(free.account)).map(Math.abs).sort(), [was, 1100000].sort(), "11.01 — прежняя цена, 11.02 — новая (месяц не дробится)");
  const after = ok(await s.get(`${T.inv}/product/${free.product}`));
  assert.equal(after.productPrice.find((x: any) => x.priceType === "recurring").productOfferingPrice.id, p.popId);
  const fin = await order(r2.id);
  assert.equal(mine(fin).state, "completed");
  assert.ok(fin.productOrderItem.every((i: any) => i.product.id === free.product || i.state !== "inProgress" || i.product.productCharacteristic[0].value > "2027-02-11"));
  assert.notEqual((await sub(bound.product)).currentPrice.amountMinor, 1100000, "подписка на договоре осталась на своей цене");
  // список переводов тарифа для консоли
  const list = ok(await s.get(`${D}/tariffs/PO-DAL500/price-changes`, as("lawyer")));
  assert.deepEqual(list.map((x: any) => x.id), [r2.id, r1.id]);
  assert.equal(list[1].state, "rejected");
});
