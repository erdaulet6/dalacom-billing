/**
 * Консоль: новый тариф (TMF620 ProductOffering — одна скорость, список сроков договора (D1) + ProductOfferingPrice), «Атлас сети» (экран 3 макета OSS/WFM)
 * и «Подтверждение системы» наряда (автотест при подключении, изменение 3 пакета OSS/WFM 08.12).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); });
after(() => s.dispose());

const D = "/dalacom/v1";
const PC = "/tmf-api/productCatalogManagement/v4";
const WO = "/tmf-api/workOrderManagement/v4";
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const today = async () => (await s.get(`${D}/clock`)).body.today as string;

/** one step of the approval route by a person (TMF620 PATCH, offeringLifecycle.ts) */
const visa = async (id: string, who: string, role: string, extra: any = {}) => {
  const cur = ok(await s.get(`${PC}/productOffering/${id}`));
  return ok(await s.patch(`${PC}/productOffering/${id}`, { approval: [...(cur.approval ?? []), { role, decision: "approved", ...extra }] }, { "X-Operator": who }));
};

test("новый тариф: TMF620 — одно предложение, одна скорость, сроки договора списком, одна цена (без НДС + НДС 16 %); черновик → согласование → тестовая продажа → публикация: в категории, в пакете и в продаже (T01)", async () => {
  const opt = ok(await s.get(`${D}/tariffs/plan-options`));
  assert.deepEqual(opt.terms.map((t: any) => t.months), [0, 12, 24, 36]);
  assert.ok(opt.profiles.some((p: any) => p.id === "BB-300" && p.speed === 300), "профили скорости берутся из каталога");
  const from = await today();
  const r = ok(await s.post(`${D}/tariffs`, { code: "T300", name: "Dalacom Тест 300", priceWithVat: "6 499,50", validFrom: from, speed: 300, terms: [{ months: 0 }, { months: 24 }] }, { "X-Operator": "product", "Idempotency-Key": "plan-t300" }), 201);
  assert.deepEqual([r.lifecycleStatus, r.approvalStatus], ["In design", "draft"], "новый тариф — черновик, не в продаже");
  assert.equal(r.priceWithVatMinor, 649950);
  assert.equal(r.offerings.length, 1);
  assert.deepEqual([r.speed, r.profile], [300, "BB-300"]);
  // повтор с тем же ключом — тот же ответ, без дублей
  const again = await s.post(`${D}/tariffs`, { code: "T300", name: "Dalacom Тест 300", priceWithVat: "6 499,50", validFrom: from, speed: 300, terms: [{ months: 0 }, { months: 24 }] }, { "X-Operator": "product", "Idempotency-Key": "plan-t300" });
  assert.equal(again.status, 201);
  assert.equal(again.headers.get("idempotent-replayed"), "true");

  let po = ok(await s.get(`${PC}/productOffering/PO-DALT300`));
  assert.equal(po.lifecycleStatus, "In design");
  assert.equal(ok(await s.get(`${D}/tariffs`)).find((x: any) => x.id === "PO-DALT300").isSellable, false);
  assert.ok(!ok(await s.get(`${PC}/category/CAT-INTERNET`)).productOffering.some((x: any) => x.id === "PO-DALT300"), "черновик не в категории");
  assert.ok(!ok(await s.get(`${PC}/productOffering/PO-BNDL-CONV`)).bundledProductOffering.some((b: any) => b.id === "PO-DALT300"), "черновик не в пакете");
  // route: the author sends it; finance, technical and legal (different people) → In test; a test sale (channel TEST) → the head publishes
  assert.equal(ok(await s.patch(`${PC}/productOffering/PO-DALT300`, { approvalStatus: "pendingReview" }, { "X-Operator": "product" })).approvalStatus, "pendingReview");
  await visa("PO-DALT300", "fin", "finance");
  await visa("PO-DALT300", "engineer", "technical");
  assert.deepEqual((({ lifecycleStatus, approvalStatus }) => [lifecycleStatus, approvalStatus])(await visa("PO-DALT300", "lawyer", "legal")), ["In test", "testSale"]);
  const acc = await s.account("Тестовая продажа", "prepaid", "PO-DAL100", from);
  const order = ok(await s.post("/tmf-api/productOrderingManagement/v4/productOrder", { channel: [{ id: "TEST", name: "TEST" }], billingAccount: { id: acc },
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DALT300" } }] }, { "X-Operator": "abon" }), 201);
  assert.equal((await visa("PO-DALT300", "abon", "testSale", { productOrder: { id: order.id } })).approvalStatus, "pendingFinal");
  po = await visa("PO-DALT300", "boss-comm", "head");
  assert.deepEqual([po.lifecycleStatus, po.approvalStatus, po.isSellable], ["Launched", "approved", true]);
  assert.deepEqual(po.approval.map((v: any) => `${v.role}:${v.party.login}`), ["author:product", "finance:fin", "technical:engineer", "legal:lawyer", "testSale:abon", "head:boss-comm"]);
  assert.deepEqual(po.productOfferingTerm.map((t: any) => t.duration.amount), [0, 24]);
  assert.equal(po.prodSpecCharValueUse.find((x: any) => x.name === "downloadSpeed").productSpecCharacteristicValue[0].value, 300);
  assert.equal(po.prodSpecCharValueUse.find((x: any) => x.name === "bandwidthProfile").productSpecCharacteristicValue[0].value, "BB-300");
  assert.equal(po.category[0].id, "CAT-INTERNET");
  assert.ok(ok(await s.get(`${PC}/category/CAT-INTERNET`)).productOffering.some((x: any) => x.id === "PO-DALT300"), "тариф в категории каталога");
  assert.equal(po.productSpecification.id, "PS-INET-GPON");
  const pop = ok(await s.get(`${PC}/productOfferingPrice/POP-DALT300-RC`));
  assert.equal(pop.priceType, "recurring");
  assert.equal(Math.round(pop.price.value * 116) / 100 <= 6499.5, true, "цена без НДС не выше объявленной суммы");
  assert.equal(pop.tax[0].taxRate, 16);

  const list = ok(await s.get(`${D}/tariffs`));
  const t = list.find((x: any) => x.id === "PO-DALT300");
  assert.ok(t?.isSellable);
  assert.equal(t.profile, "BB-300");
  assert.equal(t.versions[0].amountMinor, 649950);
  const bundle = ok(await s.get(`${PC}/productOffering/PO-BNDL-CONV`));
  assert.ok(bundle.bundledProductOffering.some((b: any) => b.id === "PO-DALT300"), "конвергентный пакет предлагает новый тариф");
});

test("новый тариф: проверки — скорость без профиля сети, разные скорости по срокам, повтор кода, без сроков, права (кассир не заводит тарифы)", async () => {
  const from = await today();
  const two = await s.post(`${D}/tariffs`, { code: "T299", name: "Буст", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 300 }, { months: 24, speed: 500 }] }, { "X-Operator": "admin" });
  assert.equal(two.status, 422, "срок не меняет скорость (R6)");
  assert.equal(two.body.code, "INVALID_SPEED");
  const bad = await s.post(`${D}/tariffs`, { code: "T250", name: "Dalacom 250", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 250 }] }, { "X-Operator": "admin" });
  assert.equal(bad.status, 422);
  assert.match(JSON.stringify(bad.body), /нет профиля/);
  const dup = await s.post(`${D}/tariffs`, { code: "T300", name: "Другой", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 300 }] }, { "X-Operator": "admin" });
  assert.equal(dup.status, 409);
  const none = await s.post(`${D}/tariffs`, { code: "T301", name: "Без сроков", priceWithVat: 5000, validFrom: from, terms: [] }, { "X-Operator": "admin" });
  assert.equal(none.status, 422);
  const cashier = await s.post(`${D}/tariffs`, { code: "T302", name: "Кассир", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 300 }] }, { "X-Operator": "kassir" });
  assert.equal((await s.post(`${D}/tariffs`, { code: "T303", name: "Финансы", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 300 }] }, { "X-Operator": "fin" })).status, 403, "согласующий не заводит тарифы");
  assert.equal(cashier.status, 403);
});

test("Атлас сети: Маншук из карты сети — 14 ОРК на опорах + 4 в зданиях, порты по 8, подключённый дом занимает порт; цепочка до ONT", async () => {
  const before = ok(await s.get(`${D}/atlas`));
  const m = before.villages.find((v: any) => v.id === "manshuk");
  assert.equal(m.stats.ork, 18);
  assert.equal(m.stats.poles, 64);
  assert.deepEqual(m.groups.map((g: any) => g.id), ["ОМСп №1", "ОПСп №2", "ОРК 50/0"]);
  assert.ok(m.groups.every((g: any) => g.ork.every((k: any) => k.ports.length === 8)));
  const occ0 = m.stats.occ + m.stats.res;
  // a house of cabinet 1/1 is ordered and installed: its port turns «бронь», then «занят»
  const o = await s.appOrder("Сериков Берик", "+77015550101", "PO-DAL100", "ADDR-MNS-019");
  const mid = ok(await s.get(`${D}/atlas`)).villages.find((v: any) => v.id === "manshuk");
  assert.equal(mid.stats.occ + mid.stats.res, occ0 + 1);
  const port = mid.groups.flatMap((g: any) => g.ork).flatMap((k: any) => k.ports).find((p: any) => p.addressId === "ADDR-MNS-019");
  assert.equal(port.state, "res");
  assert.equal(port.order, o.id);
  const demo = before.villages.find((v: any) => v.id === "demo");
  assert.ok(demo.demo, "второе село — пример из макета, помечено как демо");
  assert.equal(before.houses.length, 2);
});

test("подтверждение системы: до монтажа — «ждёт монтажа», после — «услуга работает» с проверками по нормам брифа; источник указан", async () => {
  const o = await s.appOrder("Жумабаева Айгерим", "+77015550102", "PO-DAL300", "ADDR-MNS-021");
  const t0 = ok(await s.get(`${D}/orders/${o.id}/service-test`));
  assert.equal(t0.state, "waiting");
  const w = ((await s.get(`${WO}/workOrder`)).body as any[]).find((x) => x.order?.[0]?.id === o.id);
  ok(await s.patch(`${WO}/workOrder/${w.id}`, { state: "completed" }));
  await s.settle(800);
  const t1 = ok(await s.get(`${D}/orders/${o.id}/service-test`));
  assert.equal(t1.state, "passed", JSON.stringify(t1));
  assert.equal(t1.source, "simulator");
  assert.equal(t1.generated, true, "значения симулятора помечены");
  assert.deepEqual(t1.checks.map((c: any) => c.name), ["ONT зарегистрирован на OLT", "Оптический уровень Rx", "Скорость"]);
  assert.ok(t1.checks.every((c: any) => c.ok));
  assert.equal(t1.norms.rxMinDbm, -27);
});
