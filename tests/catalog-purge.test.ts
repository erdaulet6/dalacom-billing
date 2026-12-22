/**
 * Удаление прежних предложений из рабочей базы при запуске (docs/PRODUCT_CATALOG.md, раздел 17; purgeRetiredOfferings в
 * src/domain/catalogMigration.ts): концепты MOB-* уходят и в статусе «In design», черновик продакта остаётся.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); });
after(() => s.dispose());

const PC = "/tmf-api/productCatalogManagement/v4";
const OLD = ["MOB-START", "MOB-SMART", "MOB-PRO", "MOB-FAMILY"];
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const ids = async (coll: string) => (ok(await s.get(`${PC}/${coll}?limit=500`)) as any[]).map((x) => x.id).sort();

test("запуск на рабочей базе: концепты MOB-* удалены вместе с ценами, черновик продакта и остальной каталог — без изменений", async () => {
  const pop = ok(await s.post(`${PC}/productOfferingPrice`, { name: "Черновик — абонплата", priceType: "recurring", recurringChargePeriodType: "month", recurringChargePeriodLength: 1, lifecycleStatus: "In design", version: "1", price: { unit: "KZT", value: 4000 } }), 201).id;
  const draft = ok(await s.post(`${PC}/productOffering`, { name: "Черновик продакта", lifecycleStatus: "In design", isSellable: false, isBundle: false, version: "1", productOfferingPrice: [{ id: pop, "@referredType": "ProductOfferingPrice" }] }), 201).id;
  const offers = await ids("productOffering"), prices = await ids("productOfferingPrice");
  assert.ok(offers.includes(draft) && prices.includes(pop));
  await s.stop();
  // a database from before 22.12: the concepts are in it (the server makes its own ids, so they are written as copies of the draft)
  const db = new DatabaseSync(s.db);
  for (const id of OLD) for (const from of [draft, pop])
    db.prepare("INSERT INTO res (api, coll, scope, id, body, created, updated, seq) SELECT api, coll, scope, replace(id, ?, ?), replace(replace(body, ?, ?), ?, ?), created, updated, seq FROM res WHERE api='TMF620' AND id=?")
      .run(from, from === pop ? `POP-${id}` : id, draft, id, pop, `POP-${id}`, from);
  assert.equal((db.prepare("SELECT count(*) n FROM res WHERE api='TMF620' AND (id IN ('MOB-START','MOB-SMART','MOB-PRO','MOB-FAMILY') OR id IN ('POP-MOB-START','POP-MOB-SMART','POP-MOB-PRO','POP-MOB-FAMILY'))").get() as any).n, 8);
  db.close();
  await s.start();
  assert.deepEqual(await ids("productOffering"), offers);
  assert.deepEqual(await ids("productOfferingPrice"), prices);
  await s.restart();                                                             // повторный запуск ничего не меняет
  assert.deepEqual(await ids("productOffering"), offers);
});
