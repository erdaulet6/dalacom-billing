/**
 * Order-to-Cash on TM Forum resources only (the DALACOM app flow):
 *   TMF632 Individual → TMF629 Customer → TMF673 address validation → TMF645 checkServiceQualification → TMF646 searchTimeSlot +
 *   appointment → TMF622 productOrder → TMF697 workOrder (installer = TMF669 PartyRole) → completed → OSS activation →
 *   order completed, charging starts; installer pay: TMF736 algorithms, TMF738 model, TMF737 report (four-eyes);
 *   TMF670 payment methods and autopay; TMF681 notifications; subscriber cabinet; GPON tariffs 4 990 / 5 990 / 6 990 ₸.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const T = {
  order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4", role: "/tmf-api/partyRoleManagement/v4",
  addr: "/tmf-api/geographicAddressManagement/v4", sq: "/tmf-api/serviceQualificationManagement/v4", apt: "/tmf-api/appointment/v4", wo: "/tmf-api/workOrderManagement/v4",
  rsr: "/tmf-api/revenueSharingReportManagement/v5", rsm: "/tmf-api/revenueSharingModelManagement/v5", rsa: "/tmf-api/revenueSharingAlgorithmManagement/v5",
  pm: "/tmf-api/paymentMethod/v4", cm: "/tmf-api/communicationManagement/v4", inv: "/tmf-api/productInventory/v4", acc: "/tmf-api/accountManagement/v4",
};
const as = (op: string) => ({ "X-Operator": op });
const place = (id: string) => ({ id, role: "installationAddress", "@referredType": "GeographicAddress" });
const ok = (r: any, code = 201) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };

/** the subscriber app, step by step */
async function app(name: string, phone: string, offering: string, addressId: string, o: { slot?: number; customer?: any; orderKey?: string; chars?: any[] } = {}) {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = o.customer ?? ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium })).id, name, "@referredType": "Individual" }, contactMedium }));
  const sq = ok(await s.post(`${T.sq}/checkServiceQualification`, { serviceQualificationItem: [{ id: "1", service: { place: [place(addressId)] } }] }));
  const slots = ok(await s.post(`${T.apt}/searchTimeSlot`, { relatedPlace: place(addressId) }));
  const slot = slots.availableTimeSlot[o.slot ?? 0];
  const apt = ok(await s.post(`${T.apt}/appointment`, { validFor: slot.validFor, relatedPlace: place(addressId), relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }));
  const body = { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: offering }, appointment: { id: apt.id }, product: { place: [place(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }, ...(o.chars ?? [])] } }] };
  const order = await s.post(`${T.order}/productOrder`, body, o.orderKey ? { "Idempotency-Key": o.orderKey } : {});
  return { cust, sq, slots, apt, order, body };
}
/** the app sign-in: SMS code (the demo answer carries it) → verify → login with the confirmed code */
async function appLogin(phone: string) {
  const sent = ok(await s.post(`${D}/app/otp`, { phone }), 200);
  ok(await s.post(`${D}/app/otp/verify`, { id: sent.id, code: String(sent.demoSms).match(/\d{4}/)![0] }), 200);
  return s.post(`${D}/app/login`, { login: phone, otp: sent.id });
}
const woOf = async (orderId: string) => ((await s.get(`${T.wo}/workOrder`)).body as any[]).find((w) => w.order?.[0]?.id === orderId);
const msgs = async (acc: string) => (await s.get(`${D}/messages?accountId=${acc}`)).body as any[];
const kinds = (m: any[]) => m.map((x) => x.characteristic.find((c: any) => c.name === "notificationKind").value);

test("сетка «2026 BSS v1» в TMF620: цены с НДС, пакеты — bundle из интернета и опций, срочный контракт; линейка GPON снята с продажи; опция отдельно не заказывается", async () => {
  const PO = "/tmf-api/productCatalogManagement/v4";
  for (const [id, price] of [["NET-200", 5990], ["NET-500", 7990], ["TV-100", 5490], ["TV-500", 9990], ["ALL-200", 10380], ["ALL-500", 12880], ["OPT-SIM", 2890], ["NET-1", 0]] as const) {
    const o = ok(await s.get(`${PO}/productOffering/${id}`), 200);
    const pop = ok(await s.get(`${PO}/productOfferingPrice/${o.productOfferingPrice[0].id}`), 200);
    // blueprint №1, №26: price WITHOUT VAT in the catalog, VAT 16 % on top — the customer pays the round sum
    assert.equal(Math.round((pop.price.value + pop.tax[0].taxAmount.value) * 100), price * 100, id);
    assert.equal(pop.tax[0].taxRate, 16);
  }
  // 3 990 ₸ с НДС 16 % не представима ценой без НДС в тиынах: к оплате 3 989,99 ₸ (не выше объявленной)
  const t100 = ((await s.get(`${D}/tariffs`)).body as any[]).find((t) => t.id === "NET-100");
  assert.equal(t100.versions[0].amountMinor, 398999);
  const all = ok(await s.get(`${PO}/productOffering/ALL-100`), 200);
  assert.equal(all.isBundle, true);
  assert.deepEqual(all.bundledProductOffering.map((b: any) => b.id), ["NET-100", "OPT-TV", "OPT-SIM"]);
  assert.ok(all.productOfferingTerm.some((t: any) => t.name === "Срочный контракт" && /12 \/ 24 \/ 36/.test(t.description) && /12\s389/.test(t.description)));
  for (const id of ["PO-GPON-100", "PO-GPON-300", "PO-GPON-500"]) {
    const o = ok(await s.get(`${PO}/productOffering/${id}`), 200);
    assert.equal(o.lifecycleStatus, "Retired");
    assert.equal(o.isSellable, false);
  }
  assert.equal(ok(await s.get(`${PO}/productOffering/MOB-PRO`), 200).lifecycleStatus, "In design");
  const opt = await app("Тест Опция", "+7 700 111 22 99", "OPT-TV", "ADDR-MNS-050", { slot: 6 });
  assert.equal(opt.order.status, 422);
  assert.equal(opt.order.body.code, "OPTION_NEEDS_TARIFF");
  const spec = ok(await s.get("/tmf-api/productCatalogManagement/v4/productSpecification/PS-GPON"), 200);
  const declared = spec.productSpecCharacteristic.map((c: any) => c.name);
  const prod = ((await s.get(`${T.inv}/product`)).body as any[]).find((p) => p.productCharacteristic?.length);
  for (const c of prod.productCharacteristic) assert.ok(declared.includes(c.name), `характеристика ${c.name} не объявлена в TMF620`);
});

test("четыре тарифа связаны: Welcome; срок договора 0 лет — цена без договора в заказе и подписке; пакеты пересчитываются от цены частей", async () => {
  const list = (await s.get(`${D}/tariffs`)).body as any[];
  const t = (id: string) => list.find((x) => x.id === id);
  assert.equal(t("NET-1").name, "Welcome");
  assert.equal(t("NET-WIFI100").isSellable, false, "Wi-Fi 100 снят: дублировал Старт 100");
  // decision 09.12: without a contract the price is the same as with one — no separate «без договора» price
  assert.equal(t("NET-100").noContract, null);
  assert.equal(t("ALL-100").noContract, null);
  assert.equal(t("NET-1").noContract, null);
  // срок договора из приложения: 0 → подписка по той же цене, что и с договором
  const r = await app("Без Договора", "+7 700 123 45 67", "PO-DAL100-NONE", "ADDR-MNS-016", { slot: 5, chars: [{ name: "contractTermMonths", value: 0 }] });
  const order = ok(r.order);
  const pid = order.productOrderItem[0].product.id;
  const prod = ok(await s.get(`${T.inv}/product/${pid}`), 200);
  assert.equal(prod.productCharacteristic.find((c: any) => c.name === "contractTermMonths")?.value, 0);
  const sub = ((await s.get(`${D}/subscriptions`)).body as any[]).find((p) => p.id === pid);
  assert.equal(sub.currentPrice.amountMinor, 579900, "Dalacom 100 без контракта — 5 799 ₸");
  const bad = await app("Срок Неверный", "+7 700 123 45 68", "PO-DAL100-NONE", "ADDR-MNS-022", { slot: 5, chars: [{ name: "contractTermMonths", value: 7 }] });
  assert.equal(bad.order.status, 422);
  assert.equal(bad.order.body.code, "CONTRACT_TERM");
  // новая цена опции ТВ с даты → новые версии цен всех пакетов с ней с той же даты (сумма частей с НДС)
  const tv = ok(await s.post(`${D}/tariffs/OPT-TV/prices`, { amount: 1379.31, validFrom: "2030-01-01" }), 200);
  assert.equal(tv.amountMinor, 160000);
  assert.deepEqual(tv.bundles.map((b: any) => b.offeringId).sort(), ["ALL-100", "ALL-200", "TV-100", "TV-200"]);
  const after = (await s.get(`${D}/tariffs`)).body as any[];
  const v = (id: string) => after.find((x) => x.id === id).versions.at(-1);
  assert.deepEqual([v("TV-100").amountMinor, v("TV-100").from], [558999, "2030-01-01"]);
  assert.equal(v("ALL-200").amountMinor, 599000 + 160000 + 289000);
  assert.equal(v("TV-500").from, "2026-12-01", "ТВ Расширенный — другая опция, Турбо 500 + ТВ не меняется");
});

test("TM Forum поток приложения: Party → Customer → SQ → визит → заказ; подписка, наряд TMF697 с инсталлятором-PartyRole, визит подтверждён", async () => {
  const key = randomUUID();
  const r = await app("Тест Заказов", "+7 700 111 22 33", "PO-DAL200-NONE", "ADDR-MNS-077", { orderKey: key });
  assert.match(r.cust.id, /^CUST-/);
  assert.equal(r.sq.state, "done");
  assert.equal(r.sq.qualificationResult, "qualified");
  assert.deepEqual([r.sq.serviceQualificationItem[0].service.supportingResource[0].id, r.sq.serviceQualificationItem[0].service.supportingResource[0].name], ["ORKSPN-MNS-2-4", "ОРКСПн 50/001(2)/4"], "шкаф по схеме ВПТС");
  assert.equal(r.slots.status, "done");
  assert.equal(r.apt.status, "initialized");
  const o = ok(r.order);
  assert.match(o.id, /^SO-/);
  assert.equal(o.state, "inProgress");
  assert.equal(o.productOrderItem[0].appointment.id, r.apt.id);
  assert.equal(o.relatedParty[0]["@referredType"], "Customer");
  const again = await s.post(`${T.order}/productOrder`, r.body, { "Idempotency-Key": key });
  assert.equal(again.body.id, o.id, "повтор с тем же ключом — тот же заказ");
  const acc = ok(await s.get(`${T.acc}/billingAccount/${o.billingAccount.id}`), 200);
  assert.equal(acc.relatedParty[0].id, r.cust.id);
  assert.equal(acc.relatedParty[0]["@referredType"], "Customer");
  const p = ok(await s.get(`${T.inv}/product/${o.productOrderItem[0].product.id}`), 200);
  assert.equal(p.status, "pendingActive");
  assert.equal(p.place[0].id, "ADDR-MNS-077");
  assert.equal(p.realizingResource[0].id, "ORKSPN-MNS-2-4");
  assert.equal(p.productOrderItem[0].productOrderId, o.id);
  assert.ok(!p.productCharacteristic.some((c: any) => ["installerId", "slot", "addressId"].includes(c.name)), "инсталлятор/время/адрес — не характеристики подписки");
  const w = await woOf(o.id);
  assert.equal(w.state, "inProgress");
  assert.equal(w.appointment.id, r.apt.id);
  assert.equal(w.place.id, "ADDR-MNS-077");
  const inst = w.relatedParty.find((x: any) => x.role === "Installer");
  assert.equal(inst["@referredType"], "PartyRole");
  const role = ok(await s.get(`${T.role}/partyRole/${inst.id}`), 200);
  assert.equal(role.name, "Installer");
  assert.equal(w.workOrderItem[0].work.workforceEmployeeAssignment[0].workforceEmployee.id, inst.id);
  assert.equal(w.workOrderItem[0].relatedEntity[0].id, p.id);
  const apt = ok(await s.get(`${T.apt}/appointment/${r.apt.id}`), 200);
  assert.equal(apt.status, "confirmed");
  assert.deepEqual(apt.relatedEntity.map((e: any) => e["@referredType"]).sort(), ["ProductOrder", "WorkOrder"]);
  const t = ok(await s.get(`${D}/orders/${o.id}`), 200);
  assert.deepEqual(t.steps.map((x: any) => x.done), [true, true, false, false, false]);
  assert.deepEqual(t.steps.map((x: any) => x.key).slice(-3), ["visit", "paid", "activated"], "аванс: оплата за интернет — перед «Интернет подключён»");
});

test("клиент — TMF629 Customer: повторный заказ того же Customer не создаёт второго клиента; Individual без роли получает роль Customer один раз", async () => {
  const first = await app("Тест Повтор", "+7 700 111 22 44", "PO-DAL100-NONE", "ADDR-MNS-044", { slot: 1 });
  const o1 = ok(first.order);
  const second = await app("", "", "PO-DAL500-NONE", "ADDR-MNS-045", { customer: first.cust, slot: 1 });
  const o2 = ok(second.order);
  const c1 = (await s.acc360(o1.billingAccount.id)).customer.id, c2 = (await s.acc360(o2.billingAccount.id)).customer.id;
  assert.equal(c1, c2);
  const ind = ok(await s.post(`${T.party}/individual`, { givenName: "Тест", familyName: "Без роли" }));
  const mk = () => s.post(`${T.acc}/billingAccount`, { name: "Тест", accountType: "postpaid", relatedParty: [{ id: ind.id, name: "Тест Без роли", role: "customer", "@referredType": "Individual" }] });
  const a1 = ok(await mk()), a2 = ok(await mk());
  assert.equal((await s.acc360(a1.id)).customer.id, (await s.acc360(a2.id)).customer.id);
  assert.equal((await s.acc360(a1.id)).customer.partyId, ind.id);
});

test("TMF697: инсталлятор закрыл наряд → OSS активировала → заказ completed, визит completed, начисление с даты наряда, вознаграждение по TMF736", async () => {
  const r = await app("Тест Монтаж", "+7 700 222 33 44", "PO-DAL200-NONE", "ADDR-MNS-046", { slot: 2 });
  const o = ok(r.order);
  const w = await woOf(o.id);
  const done = ok(await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" }), 200);
  assert.equal(done.state, "completed");
  assert.equal(done.workOrderItem[0].work.state, "completed");
  await s.settle(500);
  const order = ok(await s.get(`${T.order}/productOrder/${o.id}`), 200);
  assert.equal(order.state, "completed");
  const p = ok(await s.get(`${T.inv}/product/${o.productOrderItem[0].product.id}`), 200);
  assert.match(p.startDate, /^2027-01-11T/);
  assert.equal(ok(await s.get(`${T.apt}/appointment/${r.apt.id}`), 200).status, "completed");
  const share = ok(await s.get(`${D}/installer-rewards?account=${o.billingAccount.id}`), 200)[0];
  assert.equal(share.workOrder, w.id);
  assert.equal(share.status, "accrued");
  assert.equal(share.algorithms.find((a: any) => a.id === "RSA-GPON-INSTALL").amount, 5000);
  assert.ok(share.algorithms.some((a: any) => a.id === "RSA-GPON-ON-TIME"), "наряд выполнен не позже дня визита — бонус");
  assert.equal((await s.patch(`${T.wo}/workOrder/${w.id}`, { state: "completed" })).status, 409, "закрытый наряд не закрывается повторно");
  assert.equal(ok(await s.get(`${D}/installer-rewards?account=${o.billingAccount.id}`), 200).length, 1);
  assert.ok(kinds(await msgs(o.billingAccount.id)).includes("activated"));
});

test("TMF622 cancelProductOrder: до наряда — подписка, наряд и визит отменены, начислений нет; после активации — terminatedWithError", async () => {
  const r = await app("Тест Отмена", "+7 700 333 44 55", "PO-DAL200-NONE", "ADDR-MNS-047", { slot: 3 });
  const o = ok(r.order);
  const c = ok(await s.post(`${T.order}/cancelProductOrder`, { productOrder: { id: o.id }, cancellationReason: "передумал" }));
  assert.equal(c.state, "done");
  assert.equal(ok(await s.get(`${T.order}/productOrder/${o.id}`), 200).state, "cancelled");
  assert.equal((await woOf(o.id)).state, "cancelled");
  assert.equal(ok(await s.get(`${T.apt}/appointment/${r.apt.id}`), 200).status, "cancelled");
  const a = await s.acc360(o.billingAccount.id);
  assert.equal(a.products[0].status, "cancelled");
  assert.equal(a.charges.length, 0);
  const done = ((await s.get(`${D}/orders`)).body as any[]).find((x) => x.state === "completed");
  assert.equal(ok(await s.post(`${T.order}/cancelProductOrder`, { productOrder: { id: done.id } })).state, "terminatedWithError");
  assert.equal((await s.patch(`${T.order}/productOrder/${o.id}`, { state: "completed" })).status, 422);
});

test("Revenue Sharing: модель TMF738 и алгоритмы TMF736; отчёт TMF737 за ноябрь — формирует оператор, согласует руководитель (не автор), затем выплата", async () => {
  const model = ok(await s.get(`${T.rsm}/partyRevSharingModel/RSM-GPON-INSTALLERS`), 200);
  assert.equal(model.partyRevSharingModelItem.length, 7);   // 3 с октября + 4 нанятых 01.12
  const partner = model.partyRevSharingModelItem.find((i: any) => i.id === "INST-P01");
  assert.ok(partner.sharingModelItemInvolvement[0].offeringPrice[0].partyRevSharingAlgorithm.some((a: any) => a.id === "RSA-GPON-PARTNER"));
  assert.equal(partner.partyAccount["@referredType"], "SettlementAccount");
  assert.equal(ok(await s.get(`${T.rsa}/partyRevSharingAlgorithm/RSA-GPON-INSTALL`), 200).actionVariable[0].value, "5000");
  const req = { "@type": "PartyRevSharingReport", money: { unit: "KZT", value: 0 }, partyRevSharingModel: { id: "RSM-GPON-INSTALLERS", "@type": "PartyRevSharingModelRef" }, partyRevSharingReportItem: [{ "@type": "PartyRevSharingReportItem", billPeriod: { startDateTime: "2026-11-01T00:00:00+05:00" } }] };
  const rep = ok(await s.post(`${T.rsr}/partyRevSharingReport`, req, as("buh")));
  // ноябрь: 3 наряда по 6 000 (заказы техучёта); демо-абонентов Маншука на старте нет
  assert.equal(rep.money.value, 18000);
  assert.ok(rep.partyRevSharingReportItem.every((i: any) => i.status === "draft" && i.sharingReportItemIDetail.every((d: any) => d.id.startsWith("WO-"))));
  const set = (status: string) => ({ partyRevSharingReportItem: rep.partyRevSharingReportItem.map((i: any) => ({ id: i.id, status })) });
  assert.equal((await s.patch(`${T.rsr}/partyRevSharingReport/${rep.id}`, set("paid"), as("buh"))).status, 409, "сначала согласование");
  assert.equal((await s.patch(`${T.rsr}/partyRevSharingReport/${rep.id}`, set("approved"), as("buh"))).status, 403, "оператор не согласует");
  assert.equal(ok(await s.patch(`${T.rsr}/partyRevSharingReport/${rep.id}`, set("approved"), as("boss-bill")), 200).partyRevSharingReportItem[0].status, "approved");
  const paid = ok(await s.patch(`${T.rsr}/partyRevSharingReport/${rep.id}`, set("paid"), as("buh")), 200);
  assert.ok(paid.partyRevSharingReportItem.every((i: any) => i.status === "paid"));
  assert.equal((await s.post(`${T.rsr}/partyRevSharingReport`, req, as("buh"))).status, 422, "второй отчёт за тот же период пуст");
  const jan = ok(await s.post(`${T.rsr}/partyRevSharingReport`, { ...req, partyRevSharingReportItem: [{ "@type": "PartyRevSharingReportItem", billPeriod: { startDateTime: "2027-01-01T00:00:00+05:00" } }] }, as("admin")));
  assert.equal((await s.patch(`${T.rsr}/partyRevSharingReport/${jan.id}`, { partyRevSharingReportItem: jan.partyRevSharingReportItem.map((i: any) => ({ id: i.id, status: "approved" })) }, as("admin"))).status, 403, "автор не согласует свой отчёт");
  assert.equal((await s.patch(`${T.rsr}/partyRevSharingReport/${rep.id}`, { money: { unit: "KZT", value: 1 } }, as("boss-bill"))).status, 422, "сумма не редактируется");
});

test("TMF670: номер карты и CVV не хранятся; автоплатёж только у одного способа", async () => {
  const card = ok(await s.post(`${T.pm}/paymentMethod`, { name: "Visa", "@type": "bankCard", cardNumber: "4400 4301 0000 1234", cvv: "999", isPreferred: true, account: [{ id: "LS-100004" }] }));
  assert.equal(card.lastFourDigits, "1234");
  assert.equal(card.cardNumber, undefined);
  assert.equal(card.cvv, undefined);
  assert.ok(!JSON.stringify((await s.get(`${T.pm}/paymentMethod/${card.id}`)).body).includes("4400"));
  ok(await s.post(`${T.pm}/paymentMethod`, { name: "Kaspi", "@type": "digitalWallet", isPreferred: true, account: [{ id: "LS-100004" }] }));
  assert.equal((await s.get(`${T.pm}/paymentMethod/${card.id}`)).body.isPreferred, false);
  assert.equal((await s.post(`${T.pm}/paymentMethod`, { name: "x", "@type": "bankCard", account: [{ id: "LS-999999" }] })).status, 422);
});

test("карта сети Маншук: TMF673 адреса из схемы ВПТС (id техучёта), TMF645 — дом с абонентом не предлагается, вне зоны — отказ; один дом — одно подключение", async () => {
  const page = await fetch(`${s.base}/map/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Карта сети с\. Маншук/);
  const vpts = await (await fetch(`${s.base}/map/manshuk-vpts.json`)).json();
  assert.equal(vpts.houses.length, 145, "все дома исполнительной схемы");
  assert.ok(vpts.houses.every((h: any) => /^ADDR-MNS-\d{3}$/.test(h.id) && h.lat && h.lon), "id и координаты — из схемы техучёта");
  assert.equal(vpts.houses.find((h: any) => h.id === "ADDR-MNS-077").box, "ORKSPN-MNS-2-4");
  const a = ok(await s.get(`${T.addr}/geographicAddress/ADDR-MNS-077`), 200);
  assert.equal(a.streetName, "Победы");
  assert.equal(a.streetNr, "11");
  const v = ok(await s.post(`${T.addr}/geographicAddressValidation`, { provideAlternative: true, submittedGeographicAddress: { streetName: "Победы", streetNr: "9", city: "Маншук" } }));
  assert.equal(v.validationResult, "success");
  assert.equal(v.validGeographicAddress.id, "ADDR-MNS-032");
  const free = ok(await s.post(`${T.sq}/checkServiceQualification`, { serviceQualificationItem: [{ service: { place: [place("ADDR-MNS-031")] } }] }));
  assert.equal(free.qualificationResult, "qualified", "демо-подключённых домов на карте нет: дом у шкафа можно подключить");
  const busy = ok(await s.post(`${T.sq}/checkServiceQualification`, { serviceQualificationItem: [{ service: { place: [place("ADDR-MNS-077")] } }] }));
  assert.equal(busy.qualificationResult, "unqualified");
  assert.equal(busy.serviceQualificationItem[0].eligibilityUnavailabilityReason[0].code, "ALREADY_CONNECTED");
  const out = ok(await s.post(`${T.sq}/checkServiceQualification`, { serviceQualificationItem: [{ service: { place: [place("ADDR-MNS-025")] } }] }));
  assert.equal(out.serviceQualificationItem[0].eligibilityUnavailabilityReason[0].code, "OUT_OF_COVERAGE");
  const r = await app("Сосед Тест", "+7 700 555 66 77", "PO-DAL200-NONE", "ADDR-MNS-077", { slot: 4 });
  assert.equal(r.order.status, 409, "на Победы, 11 уже есть заказ из второго теста");
  const products = ok(await s.get(`${T.inv}/product?fields=status,place`), 200);
  assert.ok(products.some((p: any) => String(p.place?.[0]?.id ?? "").startsWith("ADDR-MNS-") && p.status === "active"), "слой карты строится по TMF637");
});

test("автоплатёж: в расчётный день не хватает на абонплату — доплачивается ровно недостающее, минимального доступа нет", async () => {
  const r = await app("Тест Автоплатёж", "+7 700 444 55 66", "PO-DAL200-NONE", "ADDR-MNS-048", { slot: 5 });
  const o = ok(r.order);
  const acc = o.billingAccount.id;
  await s.topup(acc, 1000);                                   // первый платёж до визита — не на весь месяц
  ok(await s.post(`${T.pm}/paymentMethod`, { name: "Kaspi Gold", "@type": "digitalWallet", isPreferred: true, account: [{ id: acc }] }));
  await s.patch(`${T.wo}/workOrder/${(await woOf(o.id)).id}`, { state: "completed" });
  await s.settle(600);
  const a = await s.acc360(acc);
  const debit = a.walletOps.find((w: any) => w.kind === "period_debit");
  assert.equal(debit.status, "completed");
  assert.equal(debit.amount_minor, 799900 - 399950, "1-й месяц по акции PROMO-001: 7 999 − 50 %");
  assert.ok(a.journal.some((j: any) => j.entry === "AUTOPAY"));
  assert.equal(a.accessState, "active");
  assert.equal(a.balances.wallet, 0);
  assert.ok(kinds(await msgs(acc)).includes("autopay"));
});

test("TMF681: счёт, напоминание за 3 дня до срока, минимальный доступ и возврат — по одному сообщению на факт", async () => {
  await s.setDate("2027-02-01");
  const acc = await s.account("Тест Уведомлений", "postpaid", "PO-HOME-100", "2027-02-01");
  await s.setDate("2027-03-01");
  await s.run(acc);
  const bill = (await s.acc360(acc)).bills[0].id;
  await s.setDate("2027-03-07");                              // срок 10.03 — напоминание за 3 дня
  await s.post(`${D}/tick`);
  await s.post(`${D}/tick`);
  let m = await msgs(acc);
  assert.equal(kinds(m).filter((k) => k === "bill_issued").length, 1);
  assert.equal(kinds(m).filter((k) => k === "due_reminder").length, 1, "напоминание один раз");
  assert.match(m.find((x) => kinds([x])[0] === "due_reminder").content, new RegExp(bill));
  await s.setDate("2027-03-25");                              // 10.03 + 15 дней — минимальный доступ
  await s.settle(400);
  assert.ok(kinds(await msgs(acc)).includes("restricted"));
  await s.pay(acc, 6000);
  await s.settle(400);
  m = await msgs(acc);
  assert.ok(kinds(m).includes("payment_received") && kinds(m).includes("restored"));
  const one = ok(await s.get(`${T.cm}/communicationMessage/${m[0].id}`), 200);
  assert.equal(one.state, "completed");
  assert.equal(one.receiver[0].phoneNumber, "+7 700 000 00 00");
});

test("приложение абонента: вход по телефону, кабинет с заказом, нарядом и визитом", async () => {
  ok((await app("Нурлан Байжанов", "+7 776 000 99 09", "PO-DAL200-NONE", "ADDR-MNS-049", { slot: 7 })).order);
  const login = ok(await appLogin("8 (776) 000-99-09"), 200);
  const cab = ok(await s.get(`${D}/app/accounts/${login.account}`), 200);
  assert.equal(cab.customer.name, "Нурлан Байжанов");
  assert.equal(cab.orders.length, 1);
  assert.match(cab.orders[0].workOrder.id, /^WO-/);
  assert.match(cab.orders[0].appointment.id, /^APT-/);
  // a new phone signs in too (registration without a connection): no customer and no billing account yet
  const fresh = ok(await appLogin("+7 000 000 00 00"), 200);
  assert.equal(fresh.account, null);
  assert.equal(fresh.customer, null);
  assert.equal((await s.post(`${D}/app/login`, { login: "8 (776) 000-99-09" })).status, 401, "без SMS-кода не входит");
});

test("приложение: постоплата при быстром подключении, геопозиция в заказе, несколько ЛС в одной учётной записи", async () => {
  const first = await app("Мульти Счёт", "+7 700 321 00 11", "PO-DAL200-NONE", "ADDR-MNS-030", { slot: 8, chars: [{ name: "geoLocation", value: "50.123456,72.654321" }, { name: "geoAccuracyM", value: 12 }] });
  const o1 = ok(first.order);
  const p1 = ok(await s.get(`${T.inv}/product/${o1.productOrderItem[0].product.id}`), 200);
  assert.equal(p1.productCharacteristic.find((c: any) => c.name === "geoLocation").value, "50.123456,72.654321");
  const w = await woOf(o1.id);
  const inst = ok(await s.get(`${D}/app/installers/${w.workOrderItem[0].work.workforceEmployeeAssignment.find((x: any) => x.state !== "rejected").workforceEmployee.id}`), 200);
  assert.equal(inst.jobs.find((j: any) => j.id === w.id).geo, "50.123456,72.654321", "инсталлятор видит геопозицию");
  const bad = await app("Гео Неверно", "+7 700 321 00 12", "PO-DAL200-NONE", "ADDR-MNS-029", { slot: 8, chars: [{ name: "geoLocation", value: "где-то тут" }] });
  assert.equal(bad.order.status, 422);
  assert.equal(bad.order.body.code, "INVALID_GEO");
  // the same customer, a second address: «Быстрое подключение» (ONT in a flat of the ЖК Атамекен, 8а) on postpaid — switched on at once, no payment first
  const serial = "DLCM2801";
  const o2 = ok(await s.post(`${T.order}/productOrder`, { notificationContact: "+7 700 321 00 11", relatedParty: [{ id: first.cust.id, name: "Мульти Счёт", role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100-12M" }, product: { place: [place("ADDR-MNS-028")], productCharacteristic: [{ name: "paymentType", value: "postpaid" }, { name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: serial }, { name: "contractTermMonths", value: 12 }] } }] }));
  assert.notEqual(o2.billingAccount.id, o1.billingAccount.id, "новый адрес — новый лицевой счёт");
  assert.equal(ok(await s.get(`${T.acc}/billingAccount/${o2.billingAccount.id}`), 200).accountType, "postpaid");
  await s.settle(800);
  assert.equal(ok(await s.get(`${T.inv}/product/${o2.productOrderItem[0].product.id}`), 200).status, "active", "постоплата: включается без предоплаты");
  const login = ok(await appLogin("+7 700 321 00 11"), 200);
  assert.deepEqual(login.accounts.map((a: any) => a.id).sort(), [o1.billingAccount.id, o2.billingAccount.id].sort(), "одна учётная запись — оба ЛС");
  const cab = ok(await s.get(`${D}/app/accounts/${o1.billingAccount.id}`), 200);
  assert.equal(cab.accounts.length, 2);
  assert.ok(cab.accounts.some((a: any) => a.paymentType === "postpaid" && /Атамекен/.test(a.address ?? "")));
});
