/**
 * Карточка дома на карте CRM (13.12 §4): только сотрудник с правом «account» видит абонентов, деньги и оборудование;
 * без входа — 401. ЖК — сначала подъезды и квартиры. Чего нет в данных (модель ONT, оптика без OSS) — null, не придумывается.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer, ADMIN_PW } from "./helpers.ts";

const s = new TestServer({ ACCESS_CONTROL: "on" });
let admin = "";
before(async () => { await s.start(); admin = (await s.post("/dalacom/v1/auth/login", { login: "admin", password: ADMIN_PW })).body.token; await s.post("/dalacom/v1/reset", {}, { Authorization: `Bearer ${admin}` }); });
after(() => s.dispose());
const D = "/dalacom/v1";
const A = () => ({ Authorization: `Bearer ${admin}` });
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };

test("карточка дома: без входа — 401; сотрудник видит ЖК по подъездам, абонента квартиры, тариф и счёт; данных OSS нет — null", async () => {
  assert.equal((await s.get(`${D}/houses/ADDR-MNS-146/card`)).status, 401, "публично — ни абонентов, ни денег");
  const name = "Карточка Дома";
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: "+7 700 811 50 01" } }];
  const ind = ok(await s.post("/tmf-api/party/v4/individual", { givenName: "Карточка", familyName: "Дома", contactMedium }, A()), 201);
  const cust = ok(await s.post("/tmf-api/customerManagement/v4/customer", { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }, A()), 201);
  const o = ok(await s.post("/tmf-api/productOrderingManagement/v4/productOrder", { notificationContact: "+7 700 811 50 01", relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100" }, product: { place: [{ id: "ADDR-MNS-146", role: "installationAddress", "@referredType": "GeographicAddress" }],
      productCharacteristic: [{ name: "paymentType", value: "postpaid" }, { name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: "DLCM0204" }] } }] }, A()), 201);
  await s.settle(800);
  const c = ok(await s.get(`${D}/houses/ADDR-MNS-146/card`, A()));
  assert.equal(c.general.id, "ADDR-MNS-146");
  assert.equal(c.general.flatsTotal, 18);
  assert.equal(c.flats.length, 18);
  assert.deepEqual(c.flats.filter((f: any) => f.taken).map((f: any) => f.flat), ["4"]);
  assert.deepEqual([...new Set(c.flats.map((f: any) => f.entrance))], [1, 2, 3], "18 квартир — 3 подъезда");
  const sub = c.subscribers.find((x: any) => x.flat === "4");
  assert.equal(sub.subscriber.account, o.billingAccount.id);
  assert.equal(sub.subscriber.name, name);
  assert.equal(sub.billing.paymentType, "postpaid");
  assert.equal(sub.billing.next.kind, "bill");
  assert.equal(sub.ont.serial, "DLCM0204");
  assert.equal(sub.ont.model, null, "модели нет в данных — не придумываем");
  assert.equal(sub.infra, null, "симулятор OSS — инвентаря линии нет, честно пусто");
});
