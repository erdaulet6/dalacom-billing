/**
 * Консоль: новый тариф (TMF620 ProductOffering на каждый срок + общий ProductOfferingPrice), «Атлас сети» (экран 3 макета OSS/WFM)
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

test("новый тариф: TMF620 — предложение на каждый срок со скоростью, одна цена (без НДС + НДС 16 %), в каталоге, в пакете и в продаже", async () => {
  const opt = ok(await s.get(`${D}/tariffs/plan-options`));
  assert.deepEqual(opt.terms.map((t: any) => t.months), [0, 12, 24, 36]);
  assert.ok(opt.profiles.some((p: any) => p.id === "BB-300" && p.speed === 300), "профили скорости берутся из каталога");
  const from = await today();
  const r = ok(await s.post(`${D}/tariffs`, { code: "T300", name: "Dalacom Тест 300", priceWithVat: "6 499,50", validFrom: from, terms: [{ months: 0, speed: 300 }, { months: 24, speed: 400 }] }, { "X-Operator": "admin", "Idempotency-Key": "plan-t300" }), 201);
  assert.equal(r.priceWithVatMinor, 649950);
  assert.equal(r.offerings.length, 2);
  // повтор с тем же ключом — тот же ответ, без дублей
  const again = await s.post(`${D}/tariffs`, { code: "T300", name: "Dalacom Тест 300", priceWithVat: "6 499,50", validFrom: from, terms: [{ months: 0, speed: 300 }, { months: 24, speed: 400 }] }, { "X-Operator": "admin", "Idempotency-Key": "plan-t300" });
  assert.equal(again.status, 201);
  assert.equal(again.headers.get("idempotent-replayed"), "true");

  const po = ok(await s.get(`${PC}/productOffering/PO-DALT300-24M`));
  assert.equal(po.lifecycleStatus, "Launched");
  assert.equal(po.productOfferingTerm[0].duration.amount, 24);
  assert.equal(po.prodSpecCharValueUse[0].productSpecCharacteristicValue[0].value, 400);
  assert.equal(po.productSpecification.id, "PS-INET-GPON");
  const pop = ok(await s.get(`${PC}/productOfferingPrice/POP-DALT300-RC`));
  assert.equal(pop.priceType, "recurring");
  assert.equal(Math.round(pop.price.value * 116) / 100 <= 6499.5, true, "цена без НДС не выше объявленной суммы");
  assert.equal(pop.tax[0].taxRate, 16);

  const list = ok(await s.get(`${D}/tariffs`));
  const t = list.find((x: any) => x.id === "PO-DALT300-NONE");
  assert.ok(t?.isSellable);
  assert.equal(t.profile, "BB-300");
  assert.equal(t.versions[0].amountMinor, 649950);
  const bundle = ok(await s.get(`${PC}/productOffering/PO-BNDL-CONV`));
  assert.ok(bundle.bundledProductOffering.some((b: any) => b.id === "PO-DALT300-24M"), "конвергентный пакет предлагает новый тариф");
});

test("новый тариф: проверки — скорость без профиля сети, повтор кода, без сроков, права (кассир не заводит тарифы)", async () => {
  const from = await today();
  const bad = await s.post(`${D}/tariffs`, { code: "T250", name: "Dalacom 250", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 250 }] }, { "X-Operator": "admin" });
  assert.equal(bad.status, 422);
  assert.match(JSON.stringify(bad.body), /нет профиля/);
  const dup = await s.post(`${D}/tariffs`, { code: "T300", name: "Другой", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 300 }] }, { "X-Operator": "admin" });
  assert.equal(dup.status, 409);
  const none = await s.post(`${D}/tariffs`, { code: "T301", name: "Без сроков", priceWithVat: 5000, validFrom: from, terms: [] }, { "X-Operator": "admin" });
  assert.equal(none.status, 422);
  const cashier = await s.post(`${D}/tariffs`, { code: "T302", name: "Кассир", priceWithVat: 5000, validFrom: from, terms: [{ months: 0, speed: 300 }] }, { "X-Operator": "kassir" });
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
  const o = await s.appOrder("Сериков Берик", "+77015550101", "PO-DAL100-NONE", "ADDR-MNS-019");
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
  const o = await s.appOrder("Жумабаева Айгерим", "+77015550102", "PO-DAL200-NONE", "ADDR-MNS-021");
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
