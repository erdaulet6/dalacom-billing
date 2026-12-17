/**
 * Сквозная приёмка каталога (вопрос PO 15.12.2026: «тариф, заведённый в нашем модуле, правильно проходит в биллинг, OSS и дальше?»).
 * Один новый тариф по всей цепочке, ни одного прямого вызова в обход: автор заводит черновик TMF620 → визы финансов, техники, юриста →
 * тестовая продажа TMF622 канала TEST → утверждение руководителем → витрина и расчёт Helper → заказ абонента TMF622 → визит TMF646 и
 * наряд TMF697 → команда OSS с профилем скорости тарифа → подписка TMF637 → списание за месяц; затем новая цена через визы (E3, F1),
 * смена тарифа (профиль в OSS меняется), снятие с продажи (E4: действующий абонент продолжает обслуживаться).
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
  apt: "/tmf-api/appointment/v4", wo: "/tmf-api/workOrderManagement/v4" };
const as = (login: string) => ({ "X-Operator": login });
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });
const today = async () => (await s.get(`${D}/clock`)).body.today as string;
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

const offeringVisa = async (id: string, who: string, role: string, extra: any = {}) => {
  const cur = ok(await s.get(`${PC}/productOffering/${id}`));
  return ok(await s.patch(`${PC}/productOffering/${id}`, { approval: [...(cur.approval ?? []), { role, decision: "approved", ...extra }] }, as(who)));
};
const priceVisa = async (popId: string, who: string, role: string) => {
  const cur = ok(await s.get(`${PC}/productOfferingPrice/${popId}`));
  return ok(await s.patch(`${PC}/productOfferingPrice/${popId}`, { approval: [...cur.approval, { role, decision: "approved" }] }, as(who)));
};

/** the subscriber's order from the app: internet only, prepaid, the chosen contract term */
async function appOrder(name: string, phone: string, offering: string, addressId: string, term: number) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const ind = ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium }), 201);
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }), 201);
  const slots = ok(await s.post(`${T.apt}/searchTimeSlot`, { relatedPlace: place(addressId) }), 201);
  const apt = ok(await s.post(`${T.apt}/appointment`, { validFor: slots.availableTimeSlot[3].validFor, relatedPlace: place(addressId), relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }), 201);
  return ok(await s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: offering }, appointment: { id: apt.id },
      product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }, { name: "contractTermMonths", value: term }] } }] }), 201);
}

const ossOf = async (acc: string) => ok(await s.get(`${D}/oss-events?accountId=${acc}`)) as any[];
const sub = async (pid: string) => (ok(await s.get(`${D}/subscriptions`)) as any[]).find((p) => p.id === pid);
const debits = async (acc: string) => (ok(await s.get(`${D}/journal?accountId=${acc}&limit=200`)) as any[]).filter((j) => j.entry === "PERIOD_DEBIT");

test("сквозной путь нового тарифа: каталог → согласование → витрина → заказ → монтаж → OSS → списание → новая цена → смена тарифа → снятие с продажи", async (t) => {
  const d0 = await today();

  // 1. автор заводит черновик: 6 500 ₸ с НДС, 300 Мбит/с, без договора и на 12 мес
  const draft = ok(await s.post(`${D}/tariffs`, { code: "E2E", name: "Dalacom Проверка", priceWithVat: 6500, validFrom: d0, speed: 300, terms: [{ months: 0 }, { months: 12 }] }, as("product")), 201);
  const id = "PO-DALE2E";
  assert.deepEqual([draft.lifecycleStatus, draft.profile], ["In design", "BB-300"]);
  assert.equal(draft.netMinor, 560345, "в каталоге цена без НДС: 6 500 / 1,16 = 5 603,45 ₸");
  assert.equal((ok(await s.get(`${D}/tariffs`)) as any[]).find((x) => x.id === id)?.isSellable, false, "черновик не продаётся");

  // 2. маршрут согласования до продажи
  ok(await s.patch(`${PC}/productOffering/${id}`, { approvalStatus: "pendingReview" }, as("product")));
  for (const [who, role] of [["fin", "finance"], ["engineer", "technical"], ["lawyer", "legal"]]) await offeringVisa(id, who, role);
  const acc0 = (ok(await s.get(`${D}/accounts`)) as any[])[0].id;
  const testSale = ok(await s.post(`${T.order}/productOrder`, { channel: [{ id: "TEST", name: "TEST" }], billingAccount: { id: acc0 }, productOrderItem: [{ id: "1", action: "add", productOffering: { id } }] }, as("abon")), 201);
  await offeringVisa(id, "abon", "testSale", { productOrder: { id: testSale.id } });
  const launched = await offeringVisa(id, "boss-comm", "head");
  assert.deepEqual([launched.lifecycleStatus, launched.isSellable], ["Launched", true]);

  // 3. витрина и расчёт Helper видят тариф с той же ценой
  const card = (ok(await s.get(`${D}/tariffs`)) as any[]).find((x) => x.id === id);
  assert.equal(card.isSellable, true);
  assert.equal(ok(await s.get(`${D}/quote?offering=${id}&sims=0&tv=0&term=0`)).totalMinor, 650000, "расчёт: 6 500,00 ₸ в месяц");

  // 4. абонент оформляет подключение в приложении; инсталлятор выполняет наряд
  const house = "ADDR-MNS-016";   // свободный дом посёлка (тот же, что в приёмке T04; база у каждого файла своя)
  const o = await appOrder("Проверка Сквозная", "+7 700 777 00 01", id, house, 12);
  const acc = o.billingAccount.id;
  const pid = o.productOrderItem[0].product.id;
  const wo = (ok(await s.get(`${T.wo}/workOrder`)) as any[]).find((x) => x.order?.[0]?.id === o.id);
  assert.ok(wo, "наряд создан по заказу");
  ok(await s.topup(acc, 20000), 201);
  ok(await s.patch(`${T.wo}/workOrder/${wo.id}`, { state: "completed" }));
  await s.settle(800);

  // 5. OSS получил команду с профилем скорости тарифа и подтвердил её
  const act = (await ossOf(acc)).filter((e) => e.profile === "BB-300");
  t.diagnostic(`OSS: ${(await ossOf(acc)).map((e) => `${e.action}/${e.command} ${e.profile} ${e.status}`).join("; ")}`);
  assert.ok(act.length, "в OSS ушла команда с профилем BB-300");
  assert.ok(act.some((e) => /confirmed|done|ok/i.test(e.status)), "OSS подтвердил профиль");

  // 6. подписка активна, цена — версия каталога, деньги списаны ровно по цене
  const p1 = await sub(pid);
  assert.equal(p1.status, "active");
  assert.equal(p1.productOffering.id, id);
  assert.equal(p1.currentPrice.amountMinor, 650000);
  const d1 = await debits(acc);
  t.diagnostic(`списания: ${JSON.stringify(d1.map((j) => `${j.amount_minor} · ${j.text}`))}`);
  assert.equal(d1.length, 1, "одно списание за первый месяц");
  assert.equal(d1[0].amount_minor, -650000, "списано ровно 6 500,00 ₸ — цена тарифа из каталога");

  // 7. новая цена 7 000 ₸ через визы: действующий абонент на договоре остаётся на 6 500, новое подключение — 7 000
  const from = plusDays(await today(), 5);
  const pr = ok(await s.post(`${D}/tariffs/${id}/prices`, { amount: 6034.48, validFrom: from }, as("product")));
  assert.equal(pr.approvalStatus, "pendingReview");
  assert.equal(ok(await s.get(`${D}/quote?offering=${id}&sims=0&tv=0&term=0`)).totalMinor, 650000, "до утверждения расчёт по старой цене");
  await priceVisa(pr.popId, "fin", "finance");
  assert.equal((await priceVisa(pr.popId, "boss-comm", "head")).approvalStatus, "approved");
  await s.setDate(from);
  assert.equal((await sub(pid)).currentPrice.amountMinor, 650000, "действующий абонент — прежняя цена (F1)");
  assert.equal(ok(await s.get(`${D}/quote?offering=${id}&sims=0&tv=0&term=0`)).totalMinor, 700000, "новое подключение — 7 000,00 ₸");

  // 8. второй абонент подключается уже по новой цене — и платит именно её
  const o2 = await appOrder("Новый Абонент", "+7 700 777 00 02", id, "ADDR-MNS-022", 0);
  const acc2 = o2.billingAccount.id, pid2 = o2.productOrderItem[0].product.id;
  const wo2 = (ok(await s.get(`${T.wo}/workOrder`)) as any[]).find((x) => x.order?.[0]?.id === o2.id);
  ok(await s.topup(acc2, 20000), 201);
  ok(await s.patch(`${T.wo}/workOrder/${wo2.id}`, { state: "completed" }));
  await s.settle(800);
  assert.ok((await ossOf(acc2)).some((e) => e.profile === "BB-300" && /confirmed/.test(e.status)), "второму OSS включил BB-300");
  assert.deepEqual((await debits(acc2)).map((j) => j.amount_minor), [-700000], "второму списано 7 000,00 ₸");

  // 9. первый абонент меняет тариф на Dalacom 500 — с его следующего расчётного дня (месяц уже оплачен)
  const ch = ok(await s.post(`${D}/products/${pid}/tariff-change`, { offeringId: "PO-DAL500", effectiveDate: await today() }, as("abon")));
  t.diagnostic(`смена тарифа: ${ch.effective}`);

  // 10. тариф снимают с продажи (решение PO 17.12): заявка продакта → визы финансов и техники → руководитель; новым не продаётся, второй абонент остаётся
  ok(await s.patch(`${PC}/productOffering/${id}`, { approvalStatus: "pendingRetire", statusReason: "Сквозная проверка" }, as("product")));
  assert.equal((ok(await s.get(`${D}/tariffs`)) as any[]).find((x) => x.id === id)?.isSellable, true, "пока заявка согласуется, тариф продаётся");
  await offeringVisa(id, "fin", "finance");
  await offeringVisa(id, "engineer", "technical");
  const ret = await offeringVisa(id, "boss-comm", "head");
  assert.equal(ret.isSellable, false);
  assert.equal((ok(await s.get(`${D}/tariffs`)) as any[]).find((x) => x.id === id)?.isSellable, false);

  // 11. наступает 11.02: у первого — Dalacom 500 и профиль BB-500 в OSS; у второго — 11.02 ещё оплаченный месяц
  await s.setDate("2027-02-11");
  await s.settle(1000);
  const ev1 = await ossOf(acc);
  t.diagnostic(`OSS первого: ${ev1.map((e) => `${e.action} ${e.profile} ${e.status}`).join("; ")}`);
  assert.ok(ev1.some((e) => e.profile === "BB-500" && /confirmed/.test(e.status)), "OSS подтвердил BB-500");
  const p2 = await sub(pid);
  assert.equal(p2.productOffering.id, "PO-DAL500");
  const deb = await debits(acc);
  t.diagnostic(`списания первого: ${deb.map((j) => `${j.amount_minor} · ${j.text}`).join(" | ")}`);
  assert.equal(deb[0].amount_minor, -p2.currentPrice.amountMinor, "второй месяц списан по цене Dalacom 500");

  // 12. второй абонент: следующее списание 18.02 по своей цене, хотя тариф уже снят с продажи
  await s.setDate(plusDays(from, 31));
  await s.settle(800);
  const deb2 = await debits(acc2);
  t.diagnostic(`списания второго: ${deb2.map((j) => `${j.amount_minor} · ${j.text}`).join(" | ")}`);
  assert.equal((await sub(pid2)).status, "active", "подписка на снятом тарифе продолжает действовать");
  assert.deepEqual(deb2.map((j) => j.amount_minor), [-700000, -700000], "второй месяц второго — 7 000,00 ₸ на снятом с продажи тарифе");
});
