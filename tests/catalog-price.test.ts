/**
 * Новая цена опубликованного тарифа — маршрут E3 «финансы → руководитель коммерческого блока» (docs/PRODUCT_CATALOG.md 7.3, 9.5;
 * src/domain/priceApproval.ts). Версия цены TMF620 ProductOfferingPrice создаётся «на согласовании», визы — TMF620 PATCH
 * /productOfferingPrice/{id}. Пока цена не утверждена, её не видят биллинг и витрина. Фиксация цены за продуктом (F1, T04) —
 * tests/speed-boost.test.ts.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); });
after(() => s.dispose());

const D = "/dalacom/v1";
const PC = "/tmf-api/productCatalogManagement/v4";
const as = (login: string) => ({ "X-Operator": login });
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const err = (r: any, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.code, code, JSON.stringify(r.body)); };
const tariff = async (id: string) => ((await s.get(`${D}/tariffs`)).body as any[]).find((t) => t.id === id);
const pop = async (id: string) => ok(await s.get(`${PC}/productOfferingPrice/${id}`));
const visa = async (id: string, who: string, role: string, decision = "approved", comment?: string) => {
  const cur = await pop(id);
  return s.patch(`${PC}/productOfferingPrice/${id}`, { approval: [...(cur.approval ?? []), { role, decision, ...(comment ? { comment } : {}) }] }, as(who));
};
const propose = (id: string, amount: number, validFrom: string, who = "product") => s.post(`${D}/tariffs/${id}/prices`, { amount, validFrom }, as(who));

test("E3: новая цена тарифа в продаже — на согласовании, не видна биллингу и витрине; финансы → руководитель; после утверждения — новая версия", async () => {
  const before = await tariff("PO-DAL500");
  const cur = before.versions.at(-1);
  const p = ok(await propose("PO-DAL500", 9000, "2027-03-01"));
  assert.equal(p.approvalStatus, "pendingReview");
  assert.equal(p.amountMinor, 1044000, "9 000 ₸ без НДС → 10 440 ₸ к оплате");
  const t = await tariff("PO-DAL500");
  assert.deepEqual(t.versions.map((v: any) => v.popId), before.versions.map((v: any) => v.popId), "биллинг и витрина видят только утверждённые версии");
  assert.equal(t.versions.at(-1).to, undefined, "действующая версия не закрыта, пока цена не утверждена");
  assert.equal(t.priceProposals[0].popId, p.popId);
  assert.equal(t.priceProposals[0].approvalStatus, "pendingReview");
  const doc = await pop(p.popId);
  assert.equal(doc.lifecycleStatus, "In design");
  assert.deepEqual(doc.approval.map((x: any) => `${x.role}:${x.party.login}`), ["author:product"]);

  err(await propose("PO-DAL500", 9100, "2027-04-01"), 409, "PRICE_PENDING");               // одна цена на согласовании за раз
  err(await visa(p.popId, "boss-comm", "head"), 409, "APPROVAL_STAGE");                    // сначала финансы
  err(await visa(p.popId, "kassir", "finance"), 403, "FORBIDDEN");
  err(await visa(p.popId, "admin", "technical"), 422, "APPROVAL_ROLE");                    // у цены только финансы и руководитель
  ok(await visa(p.popId, "fin", "finance"));
  assert.equal((await pop(p.popId)).approvalStatus, "pendingFinal");
  err(await visa(p.popId, "fin", "head"), 403, "FORBIDDEN");
  ok(await visa(p.popId, "boss-comm", "head"));
  const done = await pop(p.popId);
  assert.equal(done.approvalStatus, "approved");
  assert.equal(done.lifecycleStatus, "Launched");
  const after = await tariff("PO-DAL500");
  assert.equal(after.versions.at(-1).popId, p.popId);
  assert.equal(after.versions.at(-1).from, "2027-03-01");
  assert.equal(after.versions.find((v: any) => v.popId === cur.popId).to, "2027-02-28", "прежняя версия действует по день до новой");
  assert.equal(after.priceProposals.length, 0);
  assert.deepEqual(done.approval.map((x: any) => `${x.role}:${x.decision}:${x.party.login}`), ["author:submitted:product", "finance:approved:fin", "head:approved:boss-comm"]);
});

test("E3 четыре глаза и отказ: автор не согласует свою цену; один человек — одна виза; отказ с причиной, следующая цена — новой версией", async () => {
  const p = ok(await propose("PO-DAL100", 5500, "2027-03-01", "admin"));                  // admin может всё — останавливает только правило
  err(await visa(p.popId, "admin", "finance"), 403, "FOUR_EYES");
  ok(await visa(p.popId, "demo", "finance"));
  err(await visa(p.popId, "demo", "head"), 403, "FOUR_EYES");                              // E2
  err(await visa(p.popId, "boss-comm", "head", "rejected"), 422, "COMMENT_REQUIRED");
  ok(await visa(p.popId, "boss-comm", "head", "rejected", "Рано повышать: сначала акция"));
  const rej = await pop(p.popId);
  assert.equal(rej.approvalStatus, "rejected");
  assert.equal(rej.lifecycleStatus, "Rejected");
  assert.match(rej.statusReason, /Рано повышать/);
  const t = await tariff("PO-DAL100");
  assert.equal(t.priceProposals[0].approvalStatus, "rejected", "автор видит отказ и причину");
  assert.ok(!t.versions.some((v: any) => v.popId === p.popId));
  err(await visa(p.popId, "fin", "finance"), 409, "APPROVAL_STAGE");                       // отклонённая цена закрыта
  const next = ok(await propose("PO-DAL100", 5400, "2027-03-01"));
  assert.equal(Number(next.version), Number(p.version) + 1, "номер отклонённой версии не переиспользуется");
});

test("E3 защита: цена согласуется заранее; версия на маршруте меняется только визами; цены тарифа в продаже вручную не добавляются", async () => {
  const today = (await s.get(`${D}/clock`)).body.today as string;
  err(await propose("PO-DAL300", 7000, today), 422, "INVALID_DATE");
  const p = ok(await propose("PO-DAL300", 7000, "2027-05-01"));
  err(await s.patch(`${PC}/productOfferingPrice/${p.popId}`, { price: { unit: "KZT", value: 1 } }, as("product")), 409, "PRICE_LOCKED");
  err(await s.patch(`${PC}/productOfferingPrice/${p.popId}`, { lifecycleStatus: "Launched" }, as("boss-comm")), 409, "PRICE_LOCKED");
  // прямое добавление готовой цены к тарифу в продаже — мимо маршрута
  const own = ok(await s.post(`${PC}/productOfferingPrice`, { name: "Обход", priceType: "recurring", recurringChargePeriodType: "month", lifecycleStatus: "Launched", price: { unit: "KZT", value: 1 } }, as("product")), 201);
  const o = ok(await s.get(`${PC}/productOffering/PO-DAL300`));
  err(await s.patch(`${PC}/productOffering/PO-DAL300`, { productOfferingPrice: [...o.productOfferingPrice, { id: own.id }] }, as("product")), 409, "OFFERING_LOCKED");
  // утвердить задним числом нельзя: дата наступила, пока цена ждала
  ok(await visa(p.popId, "fin", "finance"));
  await s.setDate("2027-05-02");
  err(await visa(p.popId, "boss-comm", "head"), 409, "PRICE_DATE_PASSED");
  ok(await visa(p.popId, "boss-comm", "head", "rejected", "Дата прошла"));
});

test("биллинг сам (без сотрудника) ставит цену сразу, как раньше: сид, тесты, пакеты", async () => {
  const r = ok(await s.post(`${D}/tariffs/PO-TV-PLUS/prices`, { amount: 1400, validFrom: "2027-07-01" }));
  assert.equal(r.approvalStatus, undefined);
  assert.equal((await tariff("PO-TV-PLUS")).versions.at(-1).popId, r.popId);
});
