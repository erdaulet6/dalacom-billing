/**
 * ЖК «ул. Целинная, д. 2» (решение пользователя 11.12.2026, public/map/manshuk-mdu.json): 18 квартир = 3 подъезда × 3 этажа × 2, свой PON-3;
 * ЖК «ул. Атамекен, д. 8а» — 6 квартир = 1 подъезд × 2 этажа × 3.
 * ONT уже стоит в каждой квартире — жилец выбирает квартиру (или сканирует QR на ONT) и только покупает услугу.
 * Одна подписка — на квартиру, а не на дом; TMF645 говорит, что дом многоквартирный (flatCount).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2028-02-01"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4",
  inv: "/tmf-api/productInventory/v4", sq: "/tmf-api/serviceQualificationManagement/v4", addr: "/tmf-api/geographicAddressManagement/v4" };
const ok = (r: any, code = 201) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };
const ADDR = "ADDR-MNS-146";

async function buy(name: string, phone: string, serial: string) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium })).id, name, "@referredType": "Individual" }, contactMedium }));
  return s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100-NONE" }, product: { place: [{ id: ADDR, role: "installationAddress", "@referredType": "GeographicAddress" }],
      productCharacteristic: [{ name: "paymentType", value: "postpaid" }, { name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: serial }] } }] });
}

test("ЖК: адрес из списка ЖК — Целинная, 2, 18 квартир; TMF645 — ONT установлен, flatCount = 18; у каждой квартиры свой ONT", async () => {
  const sq = ok(await s.post(`${T.sq}/checkServiceQualification`, { instantSyncQualification: true, serviceQualificationItem: [{ id: "1", service: { place: [{ id: ADDR, role: "installationAddress", "@referredType": "GeographicAddress" }] } }] }));
  const it = sq.serviceQualificationItem[0];
  assert.equal(it.qualificationResult, "qualified");
  const ch = Object.fromEntries(it.service.serviceCharacteristic.map((c: any) => [c.name, c.value]));
  assert.equal(ch.ontInstalled, true);
  assert.equal(ch.installationType, "selfInstall");
  assert.equal(ch.flatCount, 18);
  const f = ok(await s.get(`${D}/app/addresses/${ADDR}/flats`), 200);
  assert.match(f.address.name, /ул\. Целинная, д\. 2$/);
  assert.equal(f.flats.length, 18);
  assert.ok(f.flats.every((x: any) => !x.taken));
  assert.equal(f.flats[2].serial, "DLCM0203");
  const o = ok(await s.get(`${D}/app/ont/DLCM0203`), 200);
  assert.deepEqual([o.address.id, o.flat, o.taken], [ADDR, "3", false], "QR на ONT квартиры 3 → дом и квартира");
  assert.equal((await s.get(`${D}/app/ont/DLCM0219`)).status, 404, "19-й квартиры в доме нет");
  assert.equal((await s.get(`${D}/app/addresses/ADDR-MNS-077/flats`)).status, 404, "частный дом — не ЖК");
});

test("ЖК: квартира 3 подключена — занята только она, соседи подключаются; повторно ту же квартиру — нельзя", async () => {
  const r = await buy("Жилец Третьей", "+7 700 811 00 03", "DLCM0203");
  const o = ok(r);
  await s.settle(800);
  const p = ok(await s.get(`${T.inv}/product/${o.productOrderItem[0].product.id}`), 200);
  assert.equal(p.productCharacteristic.find((c: any) => c.name === "flat").value, "3");
  assert.equal(p.status, "active", "ONT уже стоит — без выезда инсталлятора");
  const f = ok(await s.get(`${D}/app/addresses/${ADDR}/flats`), 200);
  assert.deepEqual(f.flats.filter((x: any) => x.taken).map((x: any) => x.flat), ["3"]);
  assert.equal((await buy("Другой Жилец", "+7 700 811 00 13", "DLCM0203")).status, 409, "квартира 3 уже подключена");
  ok(await buy("Жилец Пятой", "+7 700 811 00 05", "DLCM0205"));
  const v = ok(await s.post(`${T.sq}/checkServiceQualification`, { instantSyncQualification: true, serviceQualificationItem: [{ id: "1", service: { place: [{ id: ADDR, role: "installationAddress", "@referredType": "GeographicAddress" }] } }] }));
  assert.equal(v.serviceQualificationItem[0].qualificationResult, "qualified", "дом доступен, пока есть свободные квартиры");
});
