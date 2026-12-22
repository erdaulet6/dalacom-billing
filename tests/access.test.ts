/**
 * Staff and rights strictly by TM Forum (TMF632 Individual, TMF669 PartyRole, TMF672 PermissionSet / CheckPermission)
 * with the check switched on (ACCESS_CONTROL=on): every change needs a signed-in employee or a system token.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { TestServer, ADMIN_PW } from "./helpers.ts";

const s = new TestServer({ ACCESS_CONTROL: "on" });
const D = "/dalacom/v1";
const R672 = "/tmf-api/rolesAndPermissionsManagement/v5";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const tokens: Record<string, string> = {};
async function signIn(login: string, password = login === "admin" ? ADMIN_PW : "demo") {
  const r = await s.post(`${D}/auth/login`, { login, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return (tokens[login] = r.body.token as string);
}
const pay = (who: Record<string, string>, accountId = "LS-100001", value = 100) => s.post("/tmf-api/paymentManagement/v4/payment",
  { account: { id: accountId }, totalAmount: { unit: "KZT", value }, paymentMethod: { id: "PM-TEST", name: "Касса", "@referredType": "PaymentMethod" } },
  { ...who, "Idempotency-Key": `acc-${Math.random()}` });

before(async () => {
  await s.start();
  const admin = await signIn("admin");
  const r = await s.post(`${D}/reset`, {}, bearer(admin));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  for (const l of ["kassir", "buh", "abon", "boss-bill"]) await signIn(l);
});
after(() => s.dispose());

test("без входа изменения и просмотр данных запрещены (401); открыты только тарифы, каталог и вход", async () => {
  const r = await s.post(`${D}/billing-runs`, { accountId: "LS-100001" });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "AUTH_REQUIRED");
  assert.equal((await s.get(`${D}/accounts`)).status, 401, "лицевые счета — после входа");
  assert.equal((await s.get("/tmf-api/accountManagement/v4/billingAccount")).status, 401);
  assert.equal((await s.get(`${D}/tariffs`)).status, 200, "тарифы — публично (сайт)");
  assert.equal((await s.get("/tmf-api/productCatalogManagement/v4/productOffering")).status, 200, "каталог TMF620 — публично");
  assert.equal((await s.get("/tmf-api/productInventory/v4/product?fields=status,place")).status, 200, "карта: статус и адрес без ПДн");
  assert.equal((await s.get("/tmf-api/productInventory/v4/product")).status, 401, "полные подписки — после входа");
  assert.equal((await s.post(`${D}/billing-runs`, {}, { "X-Operator": "admin" })).status, 401, "X-Operator при включённой проверке не даёт прав");
});

test("неверный пароль — 401, пароль нигде не отдаётся", async () => {
  const r = await s.post(`${D}/auth/login`, { login: "kassir", password: "x" });
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "BAD_CREDENTIALS");
  const staff = JSON.stringify((await s.get(`${D}/staff`, bearer(tokens.admin))).body);
  assert.ok(!/secret|salt|password/i.test(staff));
});

test("кассир: проводит платёж, но не запускает расчётный цикл (403 с подсказкой)", async () => {
  assert.equal((await pay(bearer(tokens.kassir))).status, 201);
  const r = await s.post(`${D}/billing-runs`, { accountId: "LS-100001" }, bearer(tokens.kassir));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "FORBIDDEN");
  assert.match(r.body.message, /Бухгалтер/);
});

test("бухгалтер запускает цикл; руководитель только смотрит и закрывает период", async () => {
  assert.equal((await s.post(`${D}/billing-runs`, { accountId: "LS-100001" }, bearer(tokens.buh))).status, 200);
  assert.equal((await pay(bearer(tokens["boss-bill"]))).status, 403);
  assert.equal((await s.get(`${D}/accounts/LS-100001`, bearer(tokens.admin))).status, 200);
  const close = await s.post(`${D}/periods/2026-12/close`, {}, bearer(tokens.buh));
  assert.equal(close.status, 403, "закрытие периода — руководитель");
});

test("«мои права»: /auth/me по TMF672 PermissionSet", async () => {
  const me = (await s.call("GET", `${D}/auth/me`, undefined, bearer(tokens.kassir))).body;
  assert.equal(me.enforced, true);
  assert.equal(me.user.role, "Кассир");
  assert.equal(me.user.permissionSet, "PS-kassir");
  assert.deepEqual([...me.user.can].sort(), ["payment", "prepayBalance", "unidentifiedPayment"]);
});

test("TM Forum: TMF632 Individual → TMF669 PartyRole → TMF672 PermissionSet", async () => {
  const ind = (await s.get("/tmf-api/party/v4/individual/IND-kassir", bearer(tokens.admin))).body;
  assert.equal(ind.givenName, "Гульмира");
  const pr = (await s.get("/tmf-api/partyRoleManagement/v4/partyRole/PR-kassir", bearer(tokens.admin))).body;
  assert.equal(pr.name, "Кассир");
  assert.equal(pr.engagedParty.id, "IND-kassir");
  const ps = (await s.get(`${R672}/permissionSet/PS-kassir`, bearer(tokens.admin))).body;
  assert.equal(ps.user.securityPrincipal.id, "PR-kassir");
  assert.equal(ps.user.securityPrincipal["@type"], "PartyRoleRef");
  assert.equal(ps.granter.partyOrPartyRole.id, "PR-admin");
  assert.ok(ps.permission.some((p: any) => p.permissionSpecification.id === "PSP-payment-write"));
  const psp = (await s.get(`${R672}/permissionSpecification/PSP-payment-write`, bearer(tokens.admin))).body;
  assert.deepEqual([psp.function, psp.action], ["payment", "write"]);
  const sys = (await s.get(`${R672}/permissionSet/PS-SYS-oss`, bearer(tokens.admin))).body;
  assert.equal(sys.user.securityPrincipal["@type"], "ResourceRef");
  const pss = (await s.get(`${R672}/permissionSpecificationSet/PSS-cashier`, bearer(tokens.admin))).body;
  assert.equal(pss.involvementRole, "Кассир");
});

test("TMF672 CheckPermission: ответ в characteristic permissionGranted", async () => {
  const ask = (user: string, spec: string) => s.post(`${R672}/checkPermission`, {
    "@type": "CheckPermission",
    user: { "@type": "RelatedSecurityPrincipal", role: "Сотрудник", securityPrincipal: { "@type": "PartyRoleRef", id: user } },
    permissionSpecification: { "@type": "PermissionSpecificationRef", id: spec },
  }, bearer(tokens.kassir));
  const yes = await ask("PR-buh", "PSP-billingRun-write");
  assert.equal(yes.status, 201, JSON.stringify(yes.body));
  assert.equal(yes.body.state, "done");
  assert.equal(yes.body.characteristic.find((c: any) => c.name === "permissionGranted").value, true);
  const no = await ask("PR-kassir", "PSP-billingRun-write");
  assert.equal(no.body.characteristic.find((c: any) => c.name === "permissionGranted").value, false);
  assert.equal((await s.get(`${R672}/checkPermission/${no.body.id}`, bearer(tokens.admin))).status, 200);
});

test("права меняются через TMF672 сразу: админ убирает у кассира платежи", async () => {
  const ps = (await s.get(`${R672}/permissionSet/PS-kassir`, bearer(tokens.admin))).body;
  const kept = ps.permission.filter((p: any) => p.permissionSpecification.id !== "PSP-payment-write");
  assert.equal((await s.patch(`${R672}/permissionSet/PS-kassir`, { permission: kept }, bearer(tokens.kassir))).status, 403, "кассир не меняет права");
  assert.equal((await s.patch(`${R672}/permissionSet/PS-kassir`, { permission: kept }, bearer(tokens.admin))).status, 200);
  assert.equal((await pay(bearer(tokens.kassir))).status, 403);
  assert.equal((await s.patch(`${R672}/permissionSet/PS-kassir`, { permission: ps.permission }, bearer(tokens.admin))).status, 200);
  assert.equal((await pay(bearer(tokens.kassir))).status, 201);
});

test("системы по токену: приложение, OSS; чужой токен — 403", async () => {
  const app = bearer("demo-app-token");
  assert.equal((await s.post(`${D}/app/login`, { login: "+7 777 000 55 05" })).status, 401);
  assert.equal((await s.post(`${D}/app/login`, { login: "+7 777 000 55 05" }, app)).status, 401, "вход в приложение — только по SMS-коду, токен системы его не заменяет");
  assert.equal((await s.post(`${D}/billing-runs`, {}, app)).status, 403);
  const ev = { eventType: "ServiceOrderStateChangeEvent", event: { serviceOrder: { id: "SO-X", state: "completed" } } };
  assert.equal((await s.post("/tmf-api/ossListener/v4/listener/serviceOrderStateChangeEvent", ev, bearer("demo-oss-token"))).status, 201);
  assert.equal((await s.post("/tmf-api/ossListener/v4/listener/serviceOrderStateChangeEvent", ev, app)).status, 403);
  assert.equal((await s.post(`${D}/billing-runs`, {}, bearer("wrong"))).status, 401);
  const sq = await s.post("/tmf-api/serviceQualificationManagement/v4/checkServiceQualification", { instantSyncQualification: true, serviceQualificationItem: [{ id: "1", service: { serviceSpecification: { id: "GPON" }, place: [{ id: "ADDR-MNS-077", "@referredType": "GeographicAddress" }] } }] });
  assert.notEqual(sq.status, 401, "проверка адреса на карте — без входа");
});

test("выход: сессия больше не действует", async () => {
  const t = await signIn("abon");
  assert.equal((await s.post(`${D}/auth/logout`, {}, bearer(t))).status, 200);
  const r = await s.post(`${D}/accounts`, {}, bearer(t));
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "INVALID_TOKEN");
});

test("каждая роль видит свои разделы (TMF672 action read): чужой раздел — 403 с подсказкой, кто его видит", async () => {
  for (const l of ["kassir", "buh", "abon", "boss-bill"]) await signIn(l);   // the logout test above ended the abon session
  const see = async (login: string, path: string) => (await s.get(path.startsWith("/") ? path : `${D}/${path}`, bearer(tokens[login]))).status;
  // кассир: платежи и счета да; обзор, заказы, OSS, сотрудники — нет
  assert.equal(await see("kassir", "payments"), 200);
  assert.equal(await see("kassir", "accounts"), 200);
  for (const p of ["overview", "orders", "oss-events", "staff", "messages", "apis"]) assert.equal(await see("kassir", p), 403, `кассир: ${p}`);
  const f = await s.get(`${D}/overview`, bearer(tokens.kassir));
  assert.equal(f.body.code, "FORBIDDEN");
  assert.match(f.body.message, /просмотр: Обзор.*Этот раздел видят: .*Бухгалтер/);
  // оператор абонотдела: заказы, уведомления, OSS — да; обзор и сотрудники — нет
  for (const p of ["orders", "messages", "oss-events", "accounts"]) assert.equal(await see("abon", p), 200, `абонотдел: ${p}`);
  for (const p of ["overview", "staff"]) assert.equal(await see("abon", p), 403, `абонотдел: ${p}`);
  // руководитель: обзор и отчёты да, сотрудники и уведомления — нет
  assert.equal(await see("boss-bill", "overview"), 200);
  for (const p of ["staff", "messages"]) assert.equal(await see("boss-bill", p), 403, `руководитель: ${p}`);
  // бухгалтер: обзор, счета, заказы (выплаты инсталляторам); OSS и уведомления — нет
  for (const p of ["overview", "bills", "orders"]) assert.equal(await see("buh", p), 200, `бухгалтер: ${p}`);
  for (const p of ["oss-events", "messages", "staff"]) assert.equal(await see("buh", p), 403, `бухгалтер: ${p}`);
  // TMF API — то же правило
  assert.equal(await see("kassir", "/tmf-api/rolesAndPermissionsManagement/v5/permissionSet"), 403);
  assert.equal(await see("admin", "/tmf-api/rolesAndPermissionsManagement/v5/permissionSet"), 200);
  // «мои права» — разделы для меню
  const me = (await s.get(`${D}/auth/me`, bearer(tokens.kassir))).body.user;
  assert.deepEqual([...me.reads].sort(), ["account", "bill", "catalog", "payment", "prepayBalance"]);
});

test("персональные данные: без права personalData ИИН, телефон и e-mail маскируются в каждом ответе", async () => {
  const withIin = (await s.get(`${D}/accounts`, bearer(tokens.admin))).body.find((a: any) => a.customer?.iin);
  assert.ok(withIin, "в демо есть абонент с ИИН");
  const full = (await s.get(`${D}/accounts/${withIin.id}`, bearer(tokens.abon))).body;
  assert.match(String(full.customer.iin), /^\d{12}$/, "абонотдел видит ИИН полностью");
  const masked = (await s.get(`${D}/accounts/${withIin.id}`, bearer(tokens.kassir))).body;
  assert.match(String(masked.customer.iin), /^•+\d{4}$/, "кассир — только 4 последние цифры");
  assert.ok(!JSON.stringify(masked).includes(String(full.customer.iin)), "полного ИИН нет нигде в ответе");
  const boss = (await s.get(`${D}/accounts/${withIin.id}`, bearer(tokens["boss-bill"]))).body;
  assert.match(String(boss.customer.iin), /^•+\d{4}$/, "руководитель — без полных ПДн");
  const tmf = await s.get(`/tmf-api/accountManagement/v4/billingAccount/${withIin.id}`, bearer(tokens.kassir));
  assert.equal(tmf.status, 200);
  assert.ok(!JSON.stringify(tmf.body).includes(String(full.customer.iin)), "TMF666 — тоже маскируется");
  const matrix = (await s.get(`${D}/staff/matrix`, bearer(tokens.admin))).body;
  assert.equal(matrix.rows.find((r: any) => r.function === "personalData").access.cashier, "none");
  assert.equal(matrix.rows.find((r: any) => r.function === "payment" && r.kind === "change").access.cashier, "write");
});
