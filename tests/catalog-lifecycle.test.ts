/**
 * Жизненный цикл и согласование тарифа (docs/PRODUCT_CATALOG.md раздел 6, решения PO E1–E4; src/domain/offeringLifecycle.ts).
 * Всё через TMF620 PATCH /productOffering/{id}: отправка автором, визы финансов / техники / юриста, тестовая продажа
 * (заказ TMF622 канала TEST), утверждение руководителем коммерческого блока; отклонение — он же (E4); снятие с продажи —
 * заявка продакта или руководителя → визы финансов и техники → руководитель (решение PO 17.12).
 * Приёмка T01 (сквозной путь) — tests/console-plans.test.ts; здесь T03 (разделение прав), T07 (снятие с продажи) и отказы.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer, ADMIN_PW } from "./helpers.ts";

const s = new TestServer();
const locked = new TestServer({ ACCESS_CONTROL: "on" });
before(async () => {
  await s.start(); await s.reset();
  await locked.start();
  const admin = (await locked.post(`/dalacom/v1/auth/login`, { login: "admin", password: ADMIN_PW })).body.token;
  assert.equal((await locked.post(`/dalacom/v1/reset`, {}, { Authorization: `Bearer ${admin}` })).status, 200);
});
after(async () => { await s.dispose(); await locked.dispose(); });

const D = "/dalacom/v1";
const PC = "/tmf-api/productCatalogManagement/v4";
const PO = "/tmf-api/productOrderingManagement/v4/productOrder";
const as = (login: string) => ({ "X-Operator": login });
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const err = (r: any, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.code, code, JSON.stringify(r.body)); };
const today = async () => (await s.get(`${D}/clock`)).body.today as string;
const get = async (id: string) => ok(await s.get(`${PC}/productOffering/${id}`));
const visa = async (id: string, who: string, role: string, decision = "approved", extra: any = {}) => {
  const cur = await get(id);
  return s.patch(`${PC}/productOffering/${id}`, { approval: [...(cur.approval ?? []), { role, decision, ...extra }] }, as(who));
};
let n = 0;
const draft = async (author = "product") => {
  const code = `L${++n}`;
  ok(await s.post(`${D}/tariffs`, { code, name: `Dalacom Цикл ${n}`, priceWithVat: 7000, validFrom: await today(), speed: 300, terms: [{ months: 0 }] }, as(author)), 201);
  return `PO-DAL${code}`;
};
const submit = (id: string, who = "product") => s.patch(`${PC}/productOffering/${id}`, { approvalStatus: "pendingReview" }, as(who));
const testOrder = async (id: string, who = "abon") => {
  const acc = (await s.get(`${D}/accounts`)).body[0].id;
  return s.post(PO, { channel: [{ id: "TEST", name: "TEST" }], billingAccount: { id: acc }, productOrderItem: [{ id: "1", action: "add", productOffering: { id } }] }, as(who));
};
const publish = async (id: string) => {
  ok(await submit(id));
  for (const [who, role] of [["fin", "finance"], ["engineer", "technical"], ["lawyer", "legal"]]) ok(await visa(id, who, role));
  const order = ok(await testOrder(id), 201);
  ok(await visa(id, "abon", "testSale", "approved", { productOrder: { id: order.id } }));
  return ok(await visa(id, "boss-comm", "head"));
};

test("T03 четыре глаза: автор не ставит визу на свой тариф (FOUR_EYES); один человек — одна виза на версию (E2); без права — 403", async () => {
  const id = await draft("admin");                                   // admin has every function: only the rule stops him
  ok(await submit(id, "admin"));
  err(await visa(id, "admin", "finance"), 403, "FOUR_EYES");
  ok(await visa(id, "demo", "finance"));
  err(await visa(id, "demo", "technical"), 403, "FOUR_EYES");        // E2: demo already gave a visa on this version
  err(await visa(id, "kassir", "legal"), 403, "FORBIDDEN");          // no catalogApproveLegal
  err(await visa(id, "lawyer", "technical"), 403, "FORBIDDEN");      // the lawyer gives the legal visa only
  err(await visa(id, "fin", "finance"), 409, "APPROVAL_DONE");
});

test("этапы: виза не по этапу — 409; правка журнала виз — 422; отказ без комментария — 422; содержание на согласовании не меняется", async () => {
  const id = await draft();
  err(await visa(id, "fin", "finance"), 409, "APPROVAL_STAGE");      // a draft is not on approval yet
  ok(await submit(id));
  err(await visa(id, "boss-comm", "head"), 409, "APPROVAL_STAGE");
  err(await visa(id, "abon", "testSale", "approved", { productOrder: { id: "SO-1" } }), 409, "APPROVAL_STAGE");
  const cur = await get(id);
  err(await s.patch(`${PC}/productOffering/${id}`, { approval: [{ ...cur.approval[0], decision: "approved" }, { role: "finance", decision: "approved" }] }, as("fin")), 422, "APPROVAL_HISTORY");
  err(await visa(id, "fin", "finance", "rejected"), 422, "COMMENT_REQUIRED");
  err(await s.patch(`${PC}/productOffering/${id}`, { name: "Другое имя" }, as("product")), 409, "OFFERING_LOCKED");
  err(await s.patch(`${PC}/productOffering/${id}`, { approvalStatus: "approved" }, as("boss-comm")), 409, "APPROVAL_STAGE");
});

test("в продажу — только визами: прямой перевод в Launched и создание сразу Launched — 409 LIFECYCLE_TRANSITION", async () => {
  const id = await draft();
  err(await s.patch(`${PC}/productOffering/${id}`, { lifecycleStatus: "Launched" }, as("admin")), 409, "LIFECYCLE_TRANSITION");
  err(await s.patch(`${PC}/productOffering/${id}`, { lifecycleStatus: "In test" }, as("boss-comm")), 409, "LIFECYCLE_TRANSITION");
  err(await s.post(`${PC}/productOffering`, { name: "Сразу в продажу", lifecycleStatus: "Launched" }, as("product")), 409, "LIFECYCLE_TRANSITION");
  const po = ok(await s.post(`${PC}/productOffering`, { name: "Через TMF620" }, as("product")), 201);
  assert.deepEqual([po.lifecycleStatus, po.approvalStatus, po.isSellable], ["In study", "draft", false]);
  ok(await s.patch(`${PC}/productOffering/${po.id}`, { lifecycleStatus: "In design", description: "черновик правится" }, as("product")));
  err(await submit(po.id), 422, "NO_PRICE");
});

test("отказ: тариф возвращается автору (In design, rejected), правка разрешена; повторная отправка — версия 2, визы заново", async () => {
  const id = await draft();
  ok(await submit(id));
  ok(await visa(id, "fin", "finance"));
  const r = ok(await visa(id, "lawyer", "legal", "rejected", { comment: "Нет текста оферты на казахском" }));
  assert.deepEqual([r.lifecycleStatus, r.approvalStatus, r.statusReason], ["In design", "rejected", "Юрист: Нет текста оферты на казахском"]);
  ok(await s.patch(`${PC}/productOffering/${id}`, { nameKk: "Dalacom Цикл", descriptionKk: "GPON интернет" }, as("product")));
  const v2 = ok(await submit(id));
  assert.deepEqual([v2.version, v2.approvalStatus], ["2", "pendingReview"]);
  ok(await visa(id, "fin", "finance"));                               // a new version: the finance visa of v1 does not count
  ok(await visa(id, "engineer", "technical"));
  assert.equal((await get(id)).approvalStatus, "pendingReview", "юрист ещё не согласовал версию 2");
  assert.equal(ok(await visa(id, "lawyer", "legal")).lifecycleStatus, "In test");
});

test("тестовая продажа (E1, 6.5): тариф In test обычным заказом не продаётся; канал TEST — только с правом catalogTestSale; виза — по заказу TEST", async () => {
  const id = await draft();
  ok(await submit(id));
  for (const [who, role] of [["fin", "finance"], ["engineer", "technical"], ["lawyer", "legal"]]) ok(await visa(id, who, role));
  const normal = await s.post(`${D}/accounts`, { customer: { name: "Обычный абонент", phone: "+7 700 000 00 01" }, paymentType: "prepaid", offeringId: id, startDate: await today() });
  err(normal, 422, "OFFERING_NOT_SELLABLE");
  assert.equal(ok(await s.get(`${D}/tariffs`)).find((t: any) => t.id === id).isSellable, false, "витрина не продаёт In test");
  err(await testOrder(id, "kassir"), 403, "FORBIDDEN");             // TMF622 needs «order»; the cashier has neither
  err(await testOrder(id, "buh"), 403, "FORBIDDEN");
  err(await visa(id, "abon", "testSale"), 422, "TEST_SALE_ORDER");  // no order
  const acc = (await s.get(`${D}/accounts`)).body[1].id;
  const plain = ok(await s.post(PO, { billingAccount: { id: acc }, productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100" } }] }, as("abon")), 201);
  err(await visa(id, "abon", "testSale", "approved", { productOrder: { id: plain.id } }), 422, "TEST_SALE_ORDER");
  const order = ok(await testOrder(id), 201);
  err(await visa(id, "product", "testSale", "approved", { productOrder: { id: order.id } }), 403, "FORBIDDEN");
  assert.equal(ok(await visa(id, "abon", "testSale", "approved", { productOrder: { id: order.id } })).approvalStatus, "pendingFinal");
  const fail = ok(await visa(id, "boss-comm", "head", "rejected", { comment: "Начисление не совпало с ценой" }));
  assert.deepEqual([fail.lifecycleStatus, fail.approvalStatus], ["In design", "rejected"]);
});

const retire = (id: string, who: string, body: any = {}) => s.patch(`${PC}/productOffering/${id}`, { approvalStatus: "pendingRetire", ...body }, as(who));
const sellable = async (id: string) => ok(await s.get(`${D}/tariffs`)).find((t: any) => t.id === id).isSellable;

test("T07 снятие с продажи (решение PO 17.12): заявка продакта → визы финансов и техники → руководитель; пока идёт — тариф продаётся; архив Obsolete — без действующих подписок", async () => {
  const id = await draft();
  const pub = await publish(id);
  assert.deepEqual([pub.lifecycleStatus, pub.isSellable], ["Launched", true]);
  assert.equal(await sellable(id), true);
  err(await s.patch(`${PC}/productOffering/${id}`, { description: "новое описание" }, as("product")), 409, "OFFERING_LOCKED");
  // напрямую не снимает никто, даже руководитель — только заявкой
  err(await s.patch(`${PC}/productOffering/${id}`, { lifecycleStatus: "Retired", statusReason: "сразу" }, as("boss-comm")), 409, "RETIRE_ROUTE");
  err(await s.patch(`${PC}/productOffering/${id}`, { validFor: { ...pub.validFor, endDateTime: `${await today()}T23:59:59+05:00` } }, as("boss-comm")), 409, "RETIRE_ROUTE");
  err(await retire(id, "fin", { statusReason: "x" }), 403, "FORBIDDEN");                 // финансы визируют, но заявку не подают
  err(await retire(id, "product"), 422, "COMMENT_REQUIRED");
  err(await retire(id, "product", { statusReason: "x", validFor: { endDateTime: "2020-01-01T00:00:00+05:00" } }), 422, "INVALID_DATE");
  const req = ok(await retire(id, "product", { statusReason: "Заменён сеткой 2027" }));
  assert.deepEqual([req.approvalStatus, req.lifecycleStatus, req.isSellable], ["pendingRetire", "Launched", true]);
  assert.equal(await sellable(id), true, "пока заявка согласуется, тариф продаётся");
  err(await retire(id, "boss-comm", { statusReason: "ещё раз" }), 409, "APPROVAL_STAGE");
  err(await visa(id, "boss-comm", "head"), 409, "APPROVAL_STAGE");                        // руководитель — после финансов и техники
  err(await visa(id, "fin", "legal"), 409, "APPROVAL_STAGE");                             // юрист в снятии не участвует
  err(await visa(id, "product", "finance"), 403, "FORBIDDEN");
  ok(await visa(id, "fin", "finance"));
  err(await visa(id, "fin", "finance"), 403, "FOUR_EYES");
  const tech = ok(await visa(id, "engineer", "technical"));
  assert.deepEqual([tech.approvalStatus, tech.lifecycleStatus, tech.isSellable], ["pendingRetireFinal", "Launched", true]);
  const ret = ok(await visa(id, "boss-comm", "head"));
  assert.deepEqual([ret.approvalStatus, ret.lifecycleStatus, ret.isSellable, ret.validFor.endDateTime.slice(0, 10), ret.statusReason],
    ["approved", "Retired", false, await today(), "Заменён сеткой 2027"]);
  assert.deepEqual(ret.approval.filter((x: any) => x.action === "retire").map((x: any) => `${x.role}:${x.decision}`), ["author:submitted", "finance:approved", "technical:approved", "head:approved"]);
  const late = await s.post(`${D}/accounts`, { customer: { name: "Поздний абонент", phone: "+7 700 000 00 02" }, paymentType: "prepaid", offeringId: id, startDate: await today() });
  err(late, 422, "OFFERING_NOT_SELLABLE");
  err(await s.patch(`${PC}/productOffering/${id}`, { lifecycleStatus: "Obsolete" }, as("boss-comm")), 409, "OFFERING_IN_USE");   // the test-sale product is on it
  err(await s.patch(`${PC}/productOffering/${id}`, { lifecycleStatus: "Launched" }, as("boss-comm")), 409, "LIFECYCLE_TRANSITION");

  const other = await draft();
  err(await s.patch(`${PC}/productOffering/${other}`, { lifecycleStatus: "Rejected", statusReason: "Не нужен" }, as("product")), 403, "FORBIDDEN");
  err(await s.patch(`${PC}/productOffering/${other}`, { lifecycleStatus: "Rejected" }, as("boss-comm")), 422, "COMMENT_REQUIRED");
  const rej = ok(await s.patch(`${PC}/productOffering/${other}`, { lifecycleStatus: "Rejected", statusReason: "Дублирует Dalacom 300" }, as("boss-comm")));
  assert.deepEqual([rej.lifecycleStatus, rej.approvalStatus], ["Rejected", "rejected"]);
  err(await submit(other), 409, "APPROVAL_STAGE");
});

test("T07b снятие: отказ визы оставляет тариф в продаже; заявка руководителя — после финансов и техники сразу в силу; будущая дата — продажи до неё", async () => {
  const id = await draft();
  await publish(id);
  ok(await retire(id, "product", { statusReason: "Мало продаж" }));
  err(await visa(id, "engineer", "technical", "rejected"), 422, "COMMENT_REQUIRED");
  const no = ok(await visa(id, "engineer", "technical", "rejected", { comment: "На нём 40 абонентов в Маншуке, замены нет" }));
  assert.deepEqual([no.approvalStatus, no.lifecycleStatus, no.isSellable], ["approved", "Launched", true]);
  assert.equal(await sellable(id), true);

  // руководитель подаёт сам: его заявка — его решение, после виз финансов и техники снятие вступает в силу
  const day = (await today()).replace(/^(\d{4})/, (y) => String(Number(y) + 1));
  const req = ok(await retire(id, "admin", { statusReason: "Новая сетка", validFor: { endDateTime: `${day}T00:00:00+05:00` } }));
  assert.equal(req.validFor.endDateTime ?? null, no.validFor.endDateTime ?? null, "дата продаж не меняется до утверждения");
  err(await visa(id, "admin", "finance"), 403, "FOUR_EYES");                              // admin (все права, в т.ч. руководителя) подал — сам не визирует
  ok(await visa(id, "fin", "finance"));
  const done = ok(await visa(id, "engineer", "technical"));
  assert.deepEqual([done.approvalStatus, done.lifecycleStatus, done.isSellable, done.validFor.endDateTime.slice(0, 10)], ["approved", "Launched", true, day]);
});

test("витрина без черновиков (6.6): без входа TMF620 и /tariffs показывают только Launched / Retired; сотрудник с просмотром тарифов видит черновики", async () => {
  // черновик заводит продакт (22.12: черновика MOB-START в каталоге больше нет — прежние предложения удалены)
  const token = ok(await locked.post(`${D}/auth/login`, { login: "product", password: "demo" })).token;
  const auth = { Authorization: `Bearer ${token}` };
  const clk = ok(await locked.get(`${D}/clock`)).today;
  ok(await locked.post(`${D}/tariffs`, { code: "DRAFT1", name: "Dalacom Черновик", priceWithVat: 7000, validFrom: clk, speed: 300, terms: [{ months: 0 }] }, auth), 201);
  const DRAFT = "PO-DALDRAFT1";
  const list = ok(await locked.get(`${PC}/productOffering?fields=id,lifecycleStatus`));
  assert.ok(list.length > 0 && list.every((o: any) => /^(Launched|Retired|Obsolete)$/.test(o.lifecycleStatus)), JSON.stringify(list.filter((o: any) => !/^(Launched|Retired)$/.test(o.lifecycleStatus))));
  assert.ok(!(await locked.get(`${PC}/productOffering?fields=id`)).body.some((o: any) => o.id === DRAFT), "fields=id: черновик скрыт и без lifecycleStatus в ответе");
  err(await locked.get(`${PC}/productOffering/${DRAFT}`), 404, "NOT_FOUND");
  assert.ok(!ok(await locked.get(`${D}/tariffs`)).some((t: any) => t.id === DRAFT));
  assert.equal(ok(await locked.get(`${PC}/productOffering/${DRAFT}`, auth)).lifecycleStatus, "In design");
  assert.ok(ok(await locked.get(`${D}/tariffs`, auth)).some((t: any) => t.id === DRAFT));
});
