/**
 * Security of the DALACOM app (audit 09.12), with ACCESS_CONTROL=on:
 *  - no shared app token: a subscriber gets his own session only after the SMS code and touches only his own billing accounts;
 *  - an installer signs in by his work phone + SMS code and sees / changes only his own TMF697 work orders;
 *  - unknown internal changes need a user (default deny); the IIN is masked and cannot be searched without personalData.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { TestServer, ADMIN_PW } from "./helpers.ts";

const s = new TestServer({ ACCESS_CONTROL: "on", IDENTITY_STEP_UP: "on" });
const D = "/dalacom/v1";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
let admin = "";

/** SMS code (the demo answer carries it) → verify (gives the session of the TMF720 identity) → login.
 *  A number that already owns connections signs in on a new device only after a second factor (here: the billing account number). */
async function appSignIn(phone: string, account?: string) {
  const sent = (await s.post(`${D}/app/otp`, { phone })).body;
  const v = await s.post(`${D}/app/otp/verify`, { id: sent.id, code: String(sent.demoSms).match(/\d{4}/)![0] });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  let verify = v.body, auth: any = {};
  if (v.body.stepUp) {
    assert.ok(account, "номеру с подключениями нужен второй фактор");
    assert.equal(v.body.token, undefined, "без второго фактора — без сеанса");
    const st = await s.post(`${D}/app/otp/step-up`, { id: sent.id, method: "account", value: account });
    assert.equal(st.status, 200, JSON.stringify(st.body));
    verify = st.body;
  }
  if (verify.token) auth = bearer(verify.token);
  return { verify, login: await s.post(`${D}/app/login`, { login: phone, otp: sent.id }, auth) };
}
const phoneOfAccount = async (acc: string) => {
  const ba = (await s.get(`/tmf-api/accountManagement/v4/billingAccount/${acc}`, bearer(admin))).body;
  const cust = (await s.get(`/tmf-api/customerManagement/v4/customer/${ba.relatedParty.find((p: any) => p.role === "Customer").id}`, bearer(admin))).body;
  const party = (await s.get(`/tmf-api/party/v4/individual/${cust.engagedParty.id}`, bearer(admin))).body;
  return party.contactMedium.find((m: any) => m.characteristic?.phoneNumber).characteristic.phoneNumber as string;
};

before(async () => {
  await s.start();
  admin = (await s.post(`${D}/auth/login`, { login: "admin", password: ADMIN_PW })).body.token;
  assert.equal((await s.post(`${D}/reset`, {}, bearer(admin))).status, 200);
});
after(() => s.dispose());

test("приложение без входа: изменения запрещены (401), открыты тарифы, адрес, QR ONT, список инсталляторов", async () => {
  assert.equal((await s.post(`${D}/app/installers/INST-01/jobs/WO-000001/stage`, { stage: "done" })).status, 401, "закрыть наряд без входа нельзя");
  assert.equal((await s.post(`${D}/app/installers/INST-01/jobs/WO-000001/decline`, { reason: "sick" })).status, 401);
  assert.equal((await s.post(`${D}/app/accounts/LS-100001/wifi`, { ssid: "x", password: "12345678" })).status, 401);
  assert.equal((await s.get(`${D}/app/accounts/LS-100001`)).status, 401);
  assert.equal((await s.post(`${D}/some-unknown-change`, {})).status, 401, "неизвестное изменение — только после входа");
  assert.equal((await s.get(`${D}/tariffs`)).status, 200);
  assert.equal((await s.get(`${D}/app/installers`)).status, 200);
  assert.equal((await s.post(`${D}/app/login`, { login: "+7 700 000 00 01" })).status, 401, "вход без SMS-кода — нет");
});

test("абонент: своя сессия после SMS-кода, видит и меняет только свои лицевые счета", async () => {
  const phone = await phoneOfAccount("LS-100001");
  const { login } = await appSignIn(phone, "LS-100001");
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const t = login.body.token as string;
  const mine: string[] = login.body.accounts.map((a: any) => a.id);
  assert.ok(mine.includes("LS-100001"));
  assert.equal((await s.get(`${D}/app/accounts/LS-100001`, bearer(t))).status, 200);
  const other = ["LS-100002", "LS-100003", "LS-100004"].find((x) => !mine.includes(x))!;
  assert.equal((await s.get(`${D}/app/accounts/${other}`, bearer(t))).status, 403, "чужой ЛС");
  assert.equal((await s.post(`${D}/app/accounts/${other}/wifi`, { ssid: "x", password: "12345678" }, bearer(t))).status, 403);
  assert.equal((await s.get("/tmf-api/party/v4/individual", bearer(t))).status, 403, "список людей — не для приложения");
  assert.equal((await s.get(`${D}/accounts`, bearer(t))).status, 403, "консоль — не для приложения");
  assert.equal((await s.post(`${D}/app/installers/INST-01/jobs/WO-000001/stage`, { stage: "done" }, bearer(t))).status, 403, "абонент не закрывает наряды");
  assert.equal((await s.post(`${D}/auth/app/logout`, { token: t })).status, 200);
  assert.equal((await s.get(`${D}/app/accounts/LS-100001`, bearer(t))).status, 401, "после выхода сессия не действует");
});

test("инсталлятор: вход по рабочему номеру и SMS-коду, только свои наряды", async () => {
  const list = (await s.get(`${D}/app/installers`)).body as any[];
  const me = list.find((i) => i.id === "INST-01"), other = list.find((i) => i.id === "INST-02");
  const { login } = await appSignIn(me.phone);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.staff.installer.id, "INST-01");
  assert.equal(login.body.staff.userinfo.userAssets[0].entityId, "INST-01", "TMF691 userinfo: роль инсталлятора");
  const t = login.body.staff.token as string;
  assert.equal((await s.get(`${D}/app/installers/INST-01`, bearer(t))).status, 200);
  assert.equal((await s.get(`${D}/app/installers/${other.id}`, bearer(t))).status, 403, "чужие наряды");
  assert.equal((await s.post(`${D}/app/installers/${other.id}/jobs/WO-000001/stage`, { stage: "done" }, bearer(t))).status, 403);
  assert.equal((await s.get(`${D}/app/accounts/LS-100001`, bearer(t))).status, 403, "кабинет абонента — не для инсталлятора");
  // WFM №18: отсутствие — только через руководителя; из приложения можно лишь «На смене»
  const away = await s.post(`${D}/app/installers/INST-01/availability`, { availability: "dayOff" }, bearer(t));
  assert.equal(away.status, 422, JSON.stringify(away.body));
  assert.equal(away.body.code, "ABSENCE_NEEDS_LEAD");
  assert.equal((await s.post(`${D}/app/installers/INST-01/availability`, { availability: "onShift" }, bearer(t))).status, 200);
});

test("ИИН скрыт без права «персональные данные», искать по ИИН и телефону нельзя", async () => {
  const kassir = (await s.post(`${D}/auth/login`, { login: "kassir", password: "demo" })).body.token;
  const people = (await s.get("/tmf-api/party/v4/individual?limit=50", bearer(kassir))).body as any[];
  const ids = people.flatMap((p) => (p.individualIdentification ?? []).filter((x: any) => /iin/i.test(x.identificationType)).map((x: any) => x.identificationId));
  assert.ok(ids.length > 0, "в демо есть ИИН");
  assert.ok(ids.every((v: string) => v.startsWith("••••")), `ИИН замаскирован: ${ids.slice(0, 3)}`);
  assert.equal((await s.get("/tmf-api/party/v4/individual?individualIdentification.identificationId=900101400123", bearer(kassir))).status, 403);
  const full = (await s.get("/tmf-api/party/v4/individual?limit=50", bearer(admin))).body as any[];
  assert.ok(full.some((p) => (p.individualIdentification ?? []).some((x: any) => /^\d{12}$/.test(x.identificationId))), "администратор видит ИИН");
});

test("регистрация без подключения (TMF632 Individual + TMF629 Customer «Prospective»): вход по SMS, свой профиль, без дублей; первый заказ — Approved", async () => {
  const phone = "+7 705 123 45 67";
  const { login } = await appSignIn(phone);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.account, null, "нового номера нет в биллинге — лицевого счёта нет");
  assert.equal(login.body.customer, null, "и клиента ещё нет");
  const t = bearer(login.body.token);
  const contactMedium = [{ mediumType: "mobile", characteristic: { contactType: "mobile", phoneNumber: phone } }];
  // чужой номер в анкете — нельзя
  assert.equal((await s.post("/tmf-api/party/v4/individual", { givenName: "Чужой", familyName: "Номер", contactMedium: [{ mediumType: "mobile", characteristic: { phoneNumber: "+7 700 000 00 00" } }] }, t)).status, 403);
  const ind = await s.post("/tmf-api/party/v4/individual", { givenName: "Алия", familyName: "Регистрова", fullName: "Алия Регистрова", contactMedium }, t);
  assert.equal(ind.status, 201, JSON.stringify(ind.body));
  const cust = await s.post("/tmf-api/customerManagement/v4/customer", { name: "Алия Регистрова", status: "Prospective", engagedParty: { id: ind.body.id, name: "Алия Регистрова", "@referredType": "Individual" }, contactMedium }, t);
  assert.equal(cust.status, 201, JSON.stringify(cust.body));
  assert.equal(cust.body.status, "Prospective");
  const me = (await s.get(`${D}/app/me`, t)).body;
  assert.equal(me.customer.id, cust.body.id);
  assert.equal(me.customer.status, "Prospective");
  assert.deepEqual(me.accounts, []);
  // один номер — один клиент: вторая регистрация запрещена
  assert.equal((await s.post("/tmf-api/customerManagement/v4/customer", { name: "Дубль", engagedParty: { id: ind.body.id, "@referredType": "Individual" }, contactMedium }, t)).status, 403);
  // повторный вход — тот же клиент, кабинет без лицевого счёта
  const again = (await appSignIn(phone)).login.body;
  assert.equal(again.customer.id, cust.body.id);
  assert.equal(again.account, null);
  // чужие лицевые счета по-прежнему закрыты
  assert.equal((await s.get(`${D}/app/accounts/LS-100001`, bearer(again.token))).status, 403);
  // первый заказ на этого клиента: появляется лицевой счёт, клиент — Approved (TMF629)
  const place = { id: "ADDR-MNS-045", role: "installationAddress", "@referredType": "GeographicAddress" };
  const slots = (await s.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: place }, bearer(again.token))).body;
  const apt = (await s.post("/tmf-api/appointment/v4/appointment", { validFor: slots.availableTimeSlot[0].validFor, relatedPlace: place, relatedParty: [{ id: cust.body.id, role: "Customer", "@referredType": "Customer" }] }, bearer(again.token))).body;
  const order = await s.post("/tmf-api/productOrderingManagement/v4/productOrder", { notificationContact: phone, relatedParty: [{ id: cust.body.id, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL100" }, appointment: { id: apt.id }, product: { place: [place], productCharacteristic: [{ name: "paymentType", value: "prepaid" }] } }] }, bearer(again.token));
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const after = (await s.get(`${D}/app/me`, bearer(again.token))).body;
  assert.equal(after.customer.status, "Approved");
  assert.equal(after.accounts.length, 1);
  assert.equal(after.accounts[0].id, order.body.billingAccount.id);
});

test("кабинет по TM Forum: обращение TMF621 от своего имени, профиль TMF632/TMF629 — только свои поля, договор TMF651 при заказе", async () => {
  const phone = "+7 705 765 43 21";
  const { login } = await appSignIn(phone);
  const t = bearer(login.body.token);
  const contactMedium = [{ mediumType: "mobile", characteristic: { contactType: "mobile", phoneNumber: phone } }];
  const ind = (await s.post("/tmf-api/party/v4/individual", { givenName: "Арман", familyName: "Кабинетов", contactMedium }, t)).body;
  const cust = (await s.post("/tmf-api/customerManagement/v4/customer", { name: "Арман Кабинетов", status: "Prospective", engagedParty: { id: ind.id, "@referredType": "Individual" }, contactMedium }, t)).body;
  const me0 = (await s.get(`${D}/app/me`, t)).body;
  assert.equal(me0.profile.customerId, cust.id);
  assert.deepEqual([me0.orders, me0.tickets, me0.agreements, me0.places], [[], [], [], []]);
  assert.equal(me0.notificationPreferences.sms, true);

  // TMF621: обращение — только от своего клиента; номер и статус ставит сервер
  const tt = await s.post("/tmf-api/troubleTicket/v4/troubleTicket", { name: "Вопрос", description: "Когда оптика дойдёт до моего дома?", severity: "minor", ticketType: "Вопрос",
    channel: { id: "APP", name: "app" }, relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }, t);
  assert.equal(tt.status, 201, JSON.stringify(tt.body));
  assert.match(tt.body.id, /^TT-/);
  assert.equal(tt.body.status, "acknowledged");
  assert.equal((await s.post("/tmf-api/troubleTicket/v4/troubleTicket", { description: "чужое", severity: "minor", ticketType: "Вопрос", relatedParty: [{ id: "CUST-0001", role: "Customer" }] }, t)).status, 403);
  assert.equal((await s.get("/tmf-api/troubleTicket/v4/troubleTicket", t)).status, 403, "общий список обращений приложению закрыт — только свои через /app/me");

  // профиль: имя и e-mail — да; статус клиента и телефон входа — нет
  assert.equal((await s.patch(`/tmf-api/party/v4/individual/${ind.id}`, { givenName: "Арман-Али" }, t)).status, 200);
  assert.equal((await s.patch(`/tmf-api/customerManagement/v4/customer/${cust.id}`, { status: "Approved" }, t)).status, 403);
  assert.equal((await s.patch(`/tmf-api/customerManagement/v4/customer/${cust.id}`, { contactMedium: [{ mediumType: "mobile", characteristic: { phoneNumber: "+7 700 111 11 11" } }] }, t)).status, 403);
  assert.equal((await s.patch(`/tmf-api/customerManagement/v4/customer/CUST-0001`, { characteristic: [] }, t)).status, 403, "чужой профиль");
  const places = [{ id: "ADDR-MNS-045", name: "Маншук, Шёлкового пути, д. 7" }];
  assert.equal((await s.patch(`/tmf-api/customerManagement/v4/customer/${cust.id}`, { characteristic: [{ name: "savedPlaces", valueType: "array", value: places }, { name: "notificationPreferences", valueType: "object", value: { sms: true, push: false, news: true } }] }, t)).status, 200);
  const me1 = (await s.get(`${D}/app/me`, t)).body;
  assert.equal(me1.profile.givenName, "Арман-Али");
  assert.deepEqual(me1.places, places);
  assert.deepEqual(me1.notificationPreferences, { sms: true, push: false, news: true });
  assert.equal(me1.tickets[0].id, tt.body.id);

  // заказ → договор-оферта TMF651 со ссылкой на шаблон и заказ
  const place = { id: "ADDR-MNS-044", role: "installationAddress", "@referredType": "GeographicAddress" };
  const slots = (await s.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: place }, t)).body;
  const aptR = await s.post("/tmf-api/appointment/v4/appointment", { validFor: slots.availableTimeSlot[0].validFor, relatedPlace: place, relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }] }, t);
  assert.equal(aptR.status, 201, JSON.stringify(aptR.body) + JSON.stringify(slots).slice(0, 300));
  const apt = aptR.body;
  const order = await s.post("/tmf-api/productOrderingManagement/v4/productOrder", { notificationContact: phone, relatedParty: [{ id: cust.id, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: "PO-DAL300" }, appointment: { id: apt.id }, product: { place: [place], productCharacteristic: [{ name: "paymentType", value: "prepaid" }, { name: "contractTermMonths", value: 24 }] } }] }, t);
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const me2 = (await s.get(`${D}/app/me`, t)).body;
  assert.equal(me2.orders.length, 1);
  assert.equal(me2.orders[0].id, order.body.id);
  assert.equal(me2.agreements.length, 1);
  const agr = (await s.get(`/tmf-api/agreementManagement/v4/agreement/${me2.agreements[0].id}`, bearer(admin))).body;
  assert.equal(agr.documentNumber, order.body.id);
  assert.equal(agr.engagedParty[0].id, cust.id);
  assert.equal(agr.agreementSpecification.id, "AS-OFFER");
  assert.equal(me2.agreements[0].url, "/docs/public-offer-dalacom.pdf");
});

test("обращение TMF621: клиент пишет из приложения → оператор отвечает и решает → ответ в приложении и уведомление TMF681; клиент сам обращение не меняет", async () => {
  const { login } = await appSignIn("+7 701 000 11 01", "LS-100001");       // демо-абонент с лицевым счётом (второй фактор — номер ЛС)
  const t = bearer(login.body.token);
  const me = (await s.get(`${D}/app/me`, t)).body;
  const tt = (await s.post("/tmf-api/troubleTicket/v4/troubleTicket", { name: "Интернет не работает", description: "Вечером пропадает интернет", severity: "minor", ticketType: "Интернет не работает",
    channel: { id: "APP", name: "Приложение DALACOM" }, relatedParty: [{ id: me.profile.customerId, role: "Customer", "@referredType": "Customer" }] }, t)).body;
  assert.equal((await s.patch(`/tmf-api/troubleTicket/v4/troubleTicket/${tt.id}`, { status: "resolved" }, t)).status, 403, "клиент не закрывает обращение сам");
  const op = await s.patch(`/tmf-api/troubleTicket/v4/troubleTicket/${tt.id}`, { status: "inProgress", note: [{ author: "Оператор", text: "Проверили линию — перезагрузите роутер" }] }, bearer(admin));
  assert.equal(op.status, 200, JSON.stringify(op.body));
  assert.equal(op.body.statusChange.at(-1).status, "inProgress");
  assert.ok(op.body.note[0].date, "дату ответа ставит сервер");
  const done = (await s.patch(`/tmf-api/troubleTicket/v4/troubleTicket/${tt.id}`, { status: "resolved", note: [...op.body.note, { author: "Оператор", text: "Готово" }] }, bearer(admin))).body;
  assert.equal(done.statusChange.length, 2);
  assert.ok(done.resolutionDate);
  const mine = (await s.get(`${D}/app/me`, t)).body.tickets.find((x: any) => x.id === tt.id);
  assert.equal(mine.status, "resolved");
  assert.deepEqual(mine.replies.map((r: any) => r.text), ["Проверили линию — перезагрузите роутер", "Готово"]);
  const msgs = (await s.get(`${D}/messages?accountId=${login.body.account}`, bearer(admin))).body as any[];
  assert.equal(msgs.filter((m) => String(m.content).includes(tt.id)).length, 2, "по уведомлению TMF681 на каждый ответ");
});
