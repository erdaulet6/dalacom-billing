/**
 * Подключение по QR — экран успеха и Wi-Fi (13.12.2026):
 *  - постоплата: в трекере нет «Оплата первого месяца» — вместо неё «Постоплата» с датой первого счёта и сроком оплаты;
 *  - полоса «Биллинг» стенда: 0 ₸ до подключения → продукт привязан к абоненту (TMF637 + TMF666) → начисления начаты (дата и сумма);
 *    «Способ оплаты» в полосе больше нет;
 *  - Wi-Fi: имя и пароль уходят в OSS (здесь — симулятор ACS, помечен так в журнале); пароль не хранится ни в продукте,
 *    ни в журнале, ни в уведомлениях; «пароль задан» ставится только после подтверждения.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2028-03-13"); });
after(() => s.dispose());

const D = "/dalacom/v1";
const T = { order: "/tmf-api/productOrderingManagement/v4", party: "/tmf-api/party/v4", customer: "/tmf-api/customerManagement/v4", inv: "/tmf-api/productInventory/v4" };
const APP = { Authorization: "Bearer demo-app-token" };
const ok = (r: any, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body)); return r.body; };

async function qr(name: string, phone: string, serial: string, paymentType: "postpaid" | "prepaid") {
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", characteristic: { phoneNumber: phone } }];
  const cust = ok(await s.post(`${T.customer}/customer`, { name, engagedParty: { id: ok(await s.post(`${T.party}/individual`, { givenName, familyName: rest.join(" "), contactMedium }), 201).id, name, "@referredType": "Individual" }, contactMedium }), 201);
  return ok(await s.post(`${T.order}/productOrder`, { notificationContact: phone, relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100-NONE" }, product: { place: [{ id: "ADDR-MNS-146", role: "installationAddress", "@referredType": "GeographicAddress" }],
      productCharacteristic: [{ name: "paymentType", value: paymentType }, { name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: serial }] } }] }), 201);
}

test("постоплата по QR: трекер без «Оплата первого месяца», первый счёт и срок оплаты; полоса «Биллинг» — три этапа без «Способ оплаты»", async () => {
  const o = await qr("Постоплата Успех", "+7 700 811 40 09", "DLCM0209", "postpaid");
  await s.settle(800);
  const acc = o.billingAccount.id;
  const a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  assert.equal(a.paymentType, "postpaid");
  const steps = a.orders[0].steps;
  assert.ok(!steps.some((x: any) => x.title === "Оплата первого месяца"), "при постоплате нечего оплачивать до подключения");
  assert.deepEqual(steps.map((x: any) => x.key), ["accepted", "ont", "activated", "charges", "period", "bill", "paidpost"], "постоплата: своя последовательность");
  assert.deepEqual(steps.map((x: any) => x.done), [true, true, true, true, false, false, false]);
  assert.equal(steps.find((x: any) => x.key === "period").title, "Расчётный месяц до 12.04.2028");
  assert.equal(steps.find((x: any) => x.key === "bill").title, "Счёт 13.04.2028");
  assert.equal(steps.find((x: any) => x.key === "paidpost").note, "оплатить до 22.04.2028");
  assert.equal(a.next.kind, "bill");

  const inside = ok(await s.get(`${D}/app/accounts/${acc}/inside`, APP));
  const billing = inside.lanes.find((l: any) => l.key === "billing").steps;
  assert.deepEqual(billing.map((x: any) => x.key), ["zero", "bound", "charges"]);
  assert.deepEqual(billing.map((x: any) => x.state), ["completed", "completed", "completed"]);
  assert.match(billing[1].note, new RegExp(`ЛС ${acc}`));
  assert.match(billing[2].note, /^с 13\.03 · .+₸\/мес · первый счёт 13\.04$/);
});

test("Wi-Fi: применяется через OSS (симулятор ACS), пароль нигде в BSS не хранится; проверки длины — до отправки", async () => {
  const o = await qr("Вайфай Успех", "+7 700 811 40 10", "DLCM0210", "postpaid");
  await s.settle(800);
  const acc = o.billingAccount.id;
  const PW = "Secret-Wifi-2028";
  assert.equal(ok(await s.post(`${D}/app/accounts/${acc}/wifi`, { ssid: "Дом", password: "1234567" }, APP), 422).code, "WIFI_PASSWORD");
  assert.equal(ok(await s.post(`${D}/app/accounts/${acc}/wifi`, { ssid: "", password: PW }, APP), 422).code, "WIFI_SSID");
  let a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  assert.equal(a.products[0].wifiPasswordSet, false, "без подтверждения — пароль не задан");

  const r = ok(await s.post(`${D}/app/accounts/${acc}/wifi`, { ssid: "Дом Вайфай", password: PW }, APP));
  assert.equal(r.applied, true);
  assert.equal(r.source, "simulator");
  assert.match(r.message, /^СИМУЛЯТОР ACS/);
  a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  assert.equal(a.products[0].wifiSsid, "Дом Вайфай");
  assert.equal(a.products[0].wifiPasswordSet, true);

  const p = ok(await s.get(`${T.inv}/product/${a.products[0].id}`));
  const inside = ok(await s.get(`${D}/app/accounts/${acc}/inside`, APP));
  const all = JSON.stringify([p, inside.log, a.messages]);
  assert.ok(!all.includes(PW), "пароль Wi-Fi не попадает в продукт, журнал и уведомления");
  assert.ok(inside.log.some((e: any) => /СИМУЛЯТОР ACS/.test(e.text)), "журнал честно говорит, что применил симулятор");
  assert.equal(inside.lanes.find((l: any) => l.key === "oss").steps.find((x: any) => x.key === "wifi").state, "completed");
});

// what left the wallet for the subscription (TMF654 period debits; the charge line keeps the gross price, the promotion is applied at the debit)
const recurring = async (acc: string) => ((await s.get(`${D}/accounts/${acc}`)).body.walletOps as any[]).filter((w) => w.kind === "period_debit" && w.status === "completed");
const lane = async (acc: string, key: string) => ok(await s.get(`${D}/app/accounts/${acc}/inside`, APP)).lanes.find((l: any) => l.key === key).steps;

test("аванс по QR без оплаты: техготовность на Welcome → счёт на предоплату → оплата → тариф в OSS → одно списание; полоса «Оплата» по шагам", async () => {
  const o = await qr("Аванс Шлюз", "+7 700 811 40 11", "DLCM0211", "prepaid");
  await s.settle(800);
  const acc = o.billingAccount.id;
  let a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  assert.equal(a.products[0].status, "pendingActive", "коммерческий профиль до оплаты не включается");
  let steps = a.orders[0].steps;
  assert.deepEqual(steps.map((x: any) => x.key), ["accepted", "ont", "ready", "invoice", "paid", "activated", "charges"], "QR — без шагов визита");
  assert.deepEqual(steps.map((x: any) => x.done), [true, true, true, true, false, false, false]);
  assert.equal((await recurring(acc)).length, 0, "до оплаты ничего не начислено");
  let pay = await lane(acc, "pay");
  assert.deepEqual(pay.map((x: any) => x.state), ["completed", "active", "pending"]);
  assert.match(pay[0].note, /₸ · \d\d:\d\d$/);
  assert.ok(a.messages.some((m: any) => /Оплатите .+ за первый месяц/.test(m.content ?? m.text ?? JSON.stringify(m))), "абоненту ушёл счёт на предоплату (TMF681)");

  const need = Number(ok(await s.get(`${T.inv}/product/${a.products[0].id}`)).productCharacteristic.find((c: any) => c.name === "prepayNeedMinor").value);
  ok(await s.topup(acc, need / 100), 201);
  await s.settle(800);
  a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  assert.equal(a.products[0].status, "active");
  assert.ok(a.orders[0].steps.every((x: any) => x.done), JSON.stringify(a.orders[0].steps));
  const ch = await recurring(acc);
  assert.equal(ch.reduce((x, c) => x + c.amount_minor, 0), need, "списан ровно первый месяц");
  pay = await lane(acc, "pay");
  assert.deepEqual(pay.map((x: any) => x.state), ["completed", "completed", "completed"]);
  const bill = await lane(acc, "billing");
  assert.deepEqual(bill.map((x: any) => x.state), ["completed", "completed", "completed"]);
  ok(await s.topup(acc, need / 100), 201);   // повторная оплата — на баланс, без второго списания
  await s.settle(600);
  assert.equal((await recurring(acc)).length, ch.length, "двойного списания нет");
});

test("аванс: OSS не подтвердила тариф — ошибка видна отдельно, деньги не списаны; повтор прошёл — одно списание", async () => {
  const o = await qr("Аванс Ошибка", "+7 700 811 40 12", "DLCM0212", "prepaid");
  await s.settle(800);
  const acc = o.billingAccount.id;
  ok(await s.post(`${D}/oss/simulator`, { hold: false, failNext: 99 }), 200);
  const p0 = ok(await s.get(`${D}/app/accounts/${acc}`, APP)).products[0];
  const need = Number(ok(await s.get(`${T.inv}/product/${p0.id}`)).productCharacteristic.find((c: any) => c.name === "prepayNeedMinor").value);
  ok(await s.topup(acc, need / 100), 201);
  await s.settle(4000);   // все попытки серии с паузами 200 мс × 2^n
  let a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  const act = a.orders[0].steps.find((x: any) => x.key === "activated");
  assert.equal(a.products[0].status, "pendingActive");
  assert.equal(act.bad, true, JSON.stringify(act));
  assert.match(act.note, /деньги не списаны/);
  assert.equal((await recurring(acc)).length, 0, "при ошибке активации — без списания");
  ok(await s.post(`${D}/oss/simulator`, { hold: false, failNext: 0 }), 200);
  const ev = ((await s.get(`${D}/oss-events?accountId=${acc}`)).body as any[]).find((e) => e.command === "profile_change");
  ok(await s.post(`${D}/oss-commands/${ev.id}/retry`, {}), 200);
  await s.settle(800);
  a = ok(await s.get(`${D}/app/accounts/${acc}`, APP));
  assert.equal(a.products[0].status, "active");
  assert.equal((await recurring(acc)).reduce((x, c) => x + c.amount_minor, 0), need, "после успешного повтора — ровно одно списание");
});

test("события стенда (§7): конверт с id, correlationId, заказом, ЛС, системой, типом, статусами и результатом; догрузка после id без дублей и без чужих событий", async () => {
  const o = await qr("События Стенд", "+7 700 811 40 13", "DLCM0213", "prepaid");
  await s.settle(800);
  const acc = o.billingAccount.id;
  const all1 = ok(await s.get(`${D}/app/accounts/${acc}/events`, APP));
  assert.equal(all1.accountId, acc);
  assert.equal(all1.correlationId, o.id, "события заказа связаны его номером");
  const ev = all1.events;
  assert.ok(ev.length >= 3);
  assert.ok(ev.every((e: any, i: number) => i === 0 || e.id > ev[i - 1].id), "по возрастанию id");
  assert.ok(ev.every((e: any) => e.accountId === acc && e.correlationId === o.id && e.eventId && e.source && e.type && e.at && ["ok", "error", "retry"].includes(e.result)));
  const ready = ev.find((e: any) => e.type === "TECH_READY");
  assert.deepEqual([ready.prevStatus, ready.newStatus, ready.simulated], ["pendingActive", "techReady", true], "в тестах OSS — симулятор, и это видно");
  const last = ev[ev.length - 1].id;
  assert.equal(ok(await s.get(`${D}/app/accounts/${acc}/events?after=${last}`, APP)).events.length, 0, "после последнего — пусто");
  const need = Number(ok(await s.get(`${T.inv}/product/${o.productOrderItem[0].product.id}`)).productCharacteristic.find((c: any) => c.name === "prepayNeedMinor").value);
  ok(await s.topup(acc, need / 100), 201);
  await s.settle(800);
  const more = ok(await s.get(`${D}/app/accounts/${acc}/events?after=${last}`, APP)).events;
  assert.ok(more.length >= 2 && more.every((e: any) => e.id > last), "догрузка — только новые");
  assert.ok(more.some((e: any) => e.type === "PREPAY_PAID") && more.some((e: any) => e.type === "ACTIVATION"));
  assert.ok(more.some((e: any) => e.simulated), "команды симулятора помечены");
});

test("отключение (§6, 10.x): ONT застройщика остаётся на Welcome; ONT DALACOM после выезда — к демонтажу; стенд гасит подключение и показывает отключение; штрафов нет", async () => {
  // QR: ONT застройщика
  const o1 = await qr("Отключение Квартира", "+7 700 811 40 14", "DLCM0214", "postpaid");
  await s.settle(800);
  const a1 = o1.billingAccount.id;
  ok(await s.post(`${D}/app/accounts/${a1}/disconnect`, { confirm: true, when: "now" }, APP));
  await s.settle(900);
  const l1 = ok(await s.get(`${D}/app/accounts/${a1}/inside`, APP));
  assert.equal(l1.disconnected, true);
  const oss1 = l1.lanes.find((l: any) => l.key === "oss").steps;
  assert.deepEqual(oss1.map((x: any) => x.key), ["x-stop", "x-ont", "x-res"], "подключение заменено последовательностью отключения");
  assert.match(oss1[1].title, /Welcome 1 Мбит\/с/);
  assert.equal(l1.lanes.find((l: any) => l.key === "wfm").steps[0].key, "x-none", "квартира — без выезда");
  assert.equal(l1.lanes.find((l: any) => l.key === "pay").steps[0].note, "автоматических штрафов нет");
  // выезд инсталлятора: ONT DALACOM
  const r = await s.appOrder("Отключение Дом", "+7 700 811 40 15", "PO-DAL100-NONE", "ADDR-MNS-046", 1);
  const a2 = r.billingAccount.id;
  ok(await s.topup(a2, 20000), 201);
  const w = ((await s.get("/tmf-api/workOrderManagement/v4/workOrder")).body as any[]).find((x) => x.order?.[0]?.id === r.id);
  ok(await s.patch(`/tmf-api/workOrderManagement/v4/workOrder/${w.id}`, { state: "completed" }));
  await s.settle(900);
  ok(await s.post(`${D}/app/accounts/${a2}/disconnect`, { confirm: true, when: "now" }, APP));
  await s.settle(900);
  const l2 = ok(await s.get(`${D}/app/accounts/${a2}/inside`, APP));
  const oss2 = l2.lanes.find((l: any) => l.key === "oss").steps;
  assert.match(oss2[1].title, /к демонтажу/, JSON.stringify(oss2));
  assert.deepEqual(l2.lanes.find((l: any) => l.key === "wfm").steps.map((x: any) => x.key), ["x-wo", "x-off", "x-diag"]);
  const msgs = ok(await s.get(`${D}/app/accounts/${a2}`, APP)).messages;
  assert.ok(msgs.some((m: any) => /инсталлятор свяжется с вами и заберёт/.test(m.content)), "абоненту сказано, что ONT заберут");
});
