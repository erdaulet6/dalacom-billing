/**
 * 14.12 (решения пользователя): бронь времени визита до заказа.
 *   · без входа — только с X-Visit-Hold: 1, снять — только своим ключом X-Hold-Key;
 *   · решение 3: бронь, не оформленная в заказ за срок (VISIT_HOLD_MIN), отменяется автоматически — время снова свободно;
 *     бронь, которую забрал заказ, не трогается.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer, ADMIN_PW } from "./helpers.ts";

const s = new TestServer({ ACCESS_CONTROL: "on" });
let A: Record<string, string> = {};
before(async () => {
  await s.start();
  A = { Authorization: `Bearer ${(await s.post("/dalacom/v1/auth/login", { login: "admin", password: ADMIN_PW })).body.token}` };
  await s.post("/dalacom/v1/reset", undefined, A);
});
after(() => s.dispose());

const T = "/tmf-api/appointment/v4";
const place = { id: "ADDR-MNS-016", role: "installationAddress", "@referredType": "GeographicAddress" };
const at = async (time: string) => { const r = await s.post("/dalacom/v1/clock", { date: "2027-02-01", time, allowPast: true }, A); assert.equal(r.status, 200, JSON.stringify(r.body)); };

test("бронь без входа: только с X-Visit-Hold, снять — только своим ключом", async () => {
  await at("10:00");
  const slot = (await s.post(`${T}/searchTimeSlot`, { relatedPlace: place })).body.availableTimeSlot[0];
  assert.equal((await s.post(`${T}/appointment`, { validFor: slot.validFor, relatedPlace: place })).status, 401, "без заголовка брони — как раньше, нужен вход");
  const h = await s.post(`${T}/appointment`, { validFor: slot.validFor, relatedPlace: place }, { "X-Visit-Hold": "1" });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  const key = h.headers.get("x-hold-key");
  assert.ok(key && key.length === 32, "ключ снятия — в заголовке ответа");
  assert.equal((await s.call("PATCH", `${T}/appointment/${h.body.id}`, { status: "cancelled" }, { "content-type": "application/merge-patch+json", "X-Hold-Key": "0".repeat(32) })).body.code, "HOLD_KEY");
  assert.equal((await s.call("PATCH", `${T}/appointment/${h.body.id}`, { status: "confirmed" }, { "content-type": "application/merge-patch+json", "X-Hold-Key": key! })).body.code, "HOLD_KEY", "по ключу — только снять");
  const r = await s.call("PATCH", `${T}/appointment/${h.body.id}`, { status: "cancelled" }, { "content-type": "application/merge-patch+json", "X-Hold-Key": key! });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "cancelled");
});

test("решение 3: бронь без заказа старше 30 мин отменяется автоматически, время снова свободно", async () => {
  await at("11:00");
  const slot = (await s.post(`${T}/searchTimeSlot`, { relatedPlace: place })).body.availableTimeSlot[0];
  const h = await s.post(`${T}/appointment`, { validFor: slot.validFor, relatedPlace: place }, { "X-Visit-Hold": "1" });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  await at("11:20");
  await s.post(`${T}/searchTimeSlot`, { relatedPlace: place });
  const read = async () => (await s.get(`${T}/appointment/${h.body.id}`, A)).body;
  assert.equal((await read()).status, "initialized", "до срока бронь держится");
  await at("11:31");
  await s.post(`${T}/searchTimeSlot`, { relatedPlace: place });   // любой запрос времени (и фоновый обход раз в минуту) снимает истёкшие
  const a = await read();
  assert.equal(a.status, "cancelled", JSON.stringify(a));
  assert.match(JSON.stringify(a.note), /отменена автоматически/);
});
