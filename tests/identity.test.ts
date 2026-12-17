/**
 * Учётная запись абонента (решение руководства 13.12.2026 — правила DALACOM; форма ресурса — TMF720 DigitalIdentity):
 * один подтверждённый номер — один личный кабинет — несколько лицевых счетов. Party (TMF632) → Customer (TMF629) →
 * BillingAccount (TMF666) → Product (TMF637) не меняются.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { TestServer } from "./helpers.ts";

const s = new TestServer({ IDENTITY_STEP_UP: "on" });
const D = "/dalacom/v1";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const codeOf = (sms: string) => String(sms).match(/\d{4}/)![0];
const ok = (r: any, st = 200) => { assert.equal(r.status, st, JSON.stringify(r.body)); return r.body; };

async function sms(phone: string) { const r = ok(await s.post(`${D}/app/otp`, { phone })); return { id: r.id as string, code: codeOf(r.demoSms) }; }
/** SMS → verify (→ second factor) → login; returns the login answer (token, accounts) */
async function signIn(phone: string, second?: { method: string; value: string }, device?: string) {
  const c = await sms(phone);
  const v = ok(await s.post(`${D}/app/otp/verify`, { id: c.id, code: c.code, device }));
  let token = v.token, dev: string | undefined;
  if (v.stepUp) {
    if (!second) return { stepUp: v.stepUp, otp: c.id };
    const st = ok(await s.post(`${D}/app/otp/step-up`, { id: c.id, ...second }));
    token = st.token; dev = st.device;
  }
  const login = ok(await s.post(`${D}/app/login`, { login: phone, otp: c.id }, bearer(token)));
  return { ...login, device: dev };
}

before(async () => { await s.start(); await s.reset(); });
after(() => s.dispose());

test("номер входа: любые записи приводятся к +7XXXXXXXXXX, городские и короткие номера — нет", async () => {
  for (const p of ["8 (705) 111-22-33", "+7 705 111 22 33", "7051112233", "77051112233"]) {
    const r = await s.post(`${D}/app/otp`, { phone: p });
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
  }
  for (const p of ["+7 727 000 22 02", "+7 705 11", "+1 202 555 0101", "abc"]) assert.equal((await s.post(`${D}/app/otp`, { phone: p })).status, 422, p);
  const ids = (await s.get(`${D}/identities?phone=${encodeURIComponent("8 705 111 22 33")}`)).body;
  assert.equal(ids.length, 0, "код отправлен — кабинета ещё нет, он появляется после подтверждения");
});

test("повторная регистрация и параллельные запросы: один номер — одна учётная запись", async () => {
  const phone = "+7 705 222 33 44";
  const a = await sms(phone), b = await sms(phone);
  const [va, vb] = await Promise.all([s.post(`${D}/app/otp/verify`, { id: a.id, code: a.code }), s.post(`${D}/app/otp/verify`, { id: b.id, code: b.code })]);
  assert.equal(va.status, 200, JSON.stringify(va.body)); assert.equal(vb.status, 200, JSON.stringify(vb.body));
  assert.equal(va.body.identity.id, vb.body.identity.id, "два кода одного номера — один кабинет");
  const again = await signIn("8 705 222 33 44");
  assert.equal(again.identity.id, va.body.identity.id);
  const list = (await s.get(`${D}/identities?phone=${encodeURIComponent(phone)}`)).body;
  assert.equal(list.length, 1);
  assert.equal(list[0].contactMedium[0].characteristic.phoneNumber, "+77052223344");
  // анкета из приложения: один раз и только на подтверждённый номер
  const t = bearer(again.token);
  const cm = [{ mediumType: "mobile", characteristic: { phoneNumber: "8 705 222 33 44" } }];
  const ind = ok(await s.post("/tmf-api/party/v4/individual", { givenName: "Дана", familyName: "Повторова", contactMedium: cm }, t), 201);
  assert.equal(ind.contactMedium[0].characteristic.phoneNumber, "+77052223344", "контактный телефон тоже в +7XXXXXXXXXX");
  assert.equal((await s.post("/tmf-api/party/v4/individual", { givenName: "Дана", familyName: "Дубль", contactMedium: cm }, t)).status, 403, "вторая анкета на тот же кабинет — нет");
  const di = (await s.get(`${D}/identities/${va.body.identity.id}`)).body;
  assert.equal(di.relatedParty[0].id, ind.id, "кабинет связан с Party");
});

test("единая идентификация во всех каналах: консоль и CRM находят клиента по ИИН, тот же номер с другим ИИН — на проверку", async () => {
  // консоль: клиент с ИИН демо-абонента → тот же клиент, второй лицевой счёт, новой Party нет
  const before = (await s.get("/tmf-api/party/v4/individual?limit=500")).body.length;
  const erlan = ((await s.get(`${D}/accounts`)).body as any[]).find((a) => JSON.stringify(a).includes("Ерлан Касымов"))!.id;
  const acc = ok(await s.post(`${D}/accounts`, { customer: { name: "Ерлан Касымов", iin: "850315300456", phone: "+7 705 000 44 04" }, paymentType: "prepaid" }));
  const ba = (await s.get(`/tmf-api/accountManagement/v4/billingAccount/${acc.id}`)).body;
  const rp = ba.relatedParty.find((p: any) => p.role === "Customer");
  assert.equal(rp["@referredType"], "Customer", "TMF666 relatedParty → TMF629 Customer, а не Individual");
  const first = (await s.get(`/tmf-api/accountManagement/v4/billingAccount/${erlan}`)).body.relatedParty.find((p: any) => p.role === "Customer");
  assert.equal(rp.id, first.id, "тот же клиент — новый лицевой счёт");
  assert.equal((await s.get("/tmf-api/party/v4/individual?limit=500")).body.length, before, "новой Party нет");
  // тот же номер входа, другой ИИН — ни объединения, ни нового клиента: ручная проверка
  const r = await s.post(`${D}/accounts`, { customer: { name: "Другой Человек", iin: "990101300999", phone: "8 701 000 11 01" }, paymentType: "prepaid" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, "IDENTITY_REVIEW");
  const rev = (await s.get(`${D}/identity/reviews?status=open`)).body.find((x: any) => x.kind === "iin_mismatch");
  assert.ok(rev, "проверка открыта");
  assert.ok(!JSON.stringify(rev.details).includes("990101300999"), "в проверке ИИН замаскирован");
  // CRM (TMF632 напрямую): вторая Party с тем же ИИН — нет
  const dup = await s.post("/tmf-api/party/v4/individual", { givenName: "Айгерим", familyName: "Копия", individualIdentification: [{ identificationType: "IIN", identificationId: "900101400123" }] });
  assert.equal(dup.status, 409); assert.equal(dup.body.code, "DUPLICATE_PARTY");
  // совпал только контактный телефон (семья, офис) — клиент создаётся, сотруднику — отметка «возможный дубликат»
  const fam = await s.post("/tmf-api/party/v4/individual", { givenName: "Сын", familyName: "Сейткали", contactMedium: [{ mediumType: "mobile", characteristic: { phoneNumber: "+7 701 000 11 01" } }] });
  assert.equal(fam.status, 201, "контактные телефоны глобально не уникальны");
  assert.ok((await s.get(`${D}/identity/reviews?status=open`)).body.some((x: any) => x.kind === "possible_duplicate" && x.party_ids.includes(fam.body.id)));
});

test("новое устройство: SMS мало для номера с подключениями — второй фактор; доверенное устройство его не спрашивает", async () => {
  const phone = "+7 701 000 11 01";
  const st = await signIn(phone);
  assert.ok(st.stepUp, "второй фактор");
  assert.deepEqual(st.stepUp.methods.filter((m: string) => m !== "passkey"), ["account", "iin4"]);
  assert.equal((await s.post(`${D}/app/login`, { login: phone, otp: st.otp })).status, 401, "без второго фактора вход не завершается");
  const bad = await s.post(`${D}/app/otp/step-up`, { id: st.otp, method: "account", value: "LS-100002" });
  assert.equal(bad.status, 422, "чужой лицевой счёт не подходит");
  const good = ok(await s.post(`${D}/app/otp/step-up`, { id: st.otp, method: "iin4", value: "0123" }));
  assert.match(good.token, /^app_/); assert.match(good.device, /^dev_/);
  const login = ok(await s.post(`${D}/app/login`, { login: phone, otp: st.otp }, bearer(good.token)));
  assert.equal(login.token, good.token, "один вход — один сеанс");
  assert.ok(login.accounts.some((a: any) => a.id === "LS-100001"), "подключения кабинета");
  const again = await signIn(phone, undefined, good.device);
  assert.ok(!again.stepUp && again.token, "доверенное устройство");
  // чужой лицевой счёт
  assert.equal((await s.get(`${D}/app/accounts/LS-100002`, bearer(again.token))).status, 403);
  // активные сеансы: видны, завершаются
  const me = ok(await s.get(`${D}/app/identity`, bearer(again.token)));
  assert.ok(me.sessions.length >= 2);
  assert.equal(me.sessions.filter((x: any) => x.current).length, 1);
  ok(await s.post(`${D}/app/identity/sessions/end-others`, {}, bearer(again.token)));
  assert.equal((await s.get(`${D}/app/me`, bearer(good.token))).status, 401, "другой сеанс завершён");
  assert.equal((await s.get(`${D}/app/me`, bearer(again.token))).status, 200);
});

test("смена номера: подтверждены старый и новый, номер уникален, уведомление, другие сеансы завершены; id кабинета прежний", async () => {
  const oldPhone = "+7 702 000 66 06", newPhone = "+7 707 555 66 77";
  const a = await signIn(oldPhone, { method: "iin4", value: "0321" });
  const b = await signIn(oldPhone, { method: "iin4", value: "0321" });       // второе устройство
  const t = bearer(a.token);
  assert.equal((await s.post(`${D}/app/identity/phone/start`, { newPhone: "+7 701 000 11 01" }, t)).status, 409, "номер чужого кабинета");
  const start = ok(await s.post(`${D}/app/identity/phone/start`, { newPhone }, t));
  const wrong = await s.post(`${D}/app/identity/phone/confirm`, { oldId: start.old.id, oldCode: "0000", newId: start.new.id, newCode: codeOf(start.new.demoSms) }, t);
  assert.ok(wrong.status >= 400, "без кода со старого номера — нет");
  const done = ok(await s.post(`${D}/app/identity/phone/confirm`, { oldId: start.old.id, oldCode: codeOf(start.old.demoSms), newId: start.new.id, newCode: codeOf(start.new.demoSms) }, t));
  assert.equal(done.id, a.identity.id, "постоянный id не меняется");
  assert.equal(done.contactMedium[0].characteristic.phoneNumber, "+77075556677");
  assert.ok(done.endedSessions >= 1);
  assert.equal((await s.get(`${D}/app/me`, bearer(b.token))).status, 401, "сеанс второго устройства завершён");
  const me = ok(await s.get(`${D}/app/me`, t));
  assert.equal(me.phone, "+77075556677");
  assert.ok(me.accounts.length >= 1, "подключения остались в кабинете");
  const hist = ok(await s.get(`${D}/app/identity`, t)).history;
  assert.ok(hist.some((h: any) => h.action === "phone_changed"));
  const notices = (await s.get(`${D}/journal?limit=50`)).body;
  assert.ok(JSON.stringify(notices).includes("уведомление на старый номер"));
  // старый номер теперь свободен: вход по нему — новый пустой кабинет, без чужих счетов
  const fresh = await signIn(oldPhone);
  assert.ok(!fresh.stepUp);
  assert.notEqual(fresh.identity.id, a.identity.id);
  assert.deepEqual(fresh.accounts, []);
});

test("перевыпущенный номер: новый владелец SMS получил, доступа к чужим счетам нет; после проверки номер освобождается, данные прежнего владельца целы", async () => {
  const phone = "+7 777 000 55 05";                                         // демо-абонент LS по этому номеру
  const owner = (await s.get(`${D}/identities?phone=${encodeURIComponent(phone)}`)).body[0];
  const st = await signIn(phone);
  assert.ok(st.stepUp, "SMS — недостаточно");
  const req = ok(await s.post(`${D}/app/identity/recycled`, { id: st.otp, name: "Новый Владелец" }));
  const rev = (await s.get(`${D}/identity/reviews?status=open`)).body.find((x: any) => x.id === req.reviewId);
  assert.equal(rev.kind, "recycled_number");
  assert.equal((await s.post(`${D}/identity/reviews/${rev.id}/decision`, { decision: "approve", note: "проверено" })).status, 422, "без подтверждения личности — нет");
  ok(await s.post(`${D}/identity/reviews/${rev.id}/decision`, { decision: "approve", note: "Справка оператора связи о перевыпуске номера, удостоверение в офисе", evidence: "office_id_document" }));
  const old = (await s.get(`${D}/identities/${owner.id}`)).body;
  assert.equal(old.status, "released");
  const fresh = await signIn(phone);
  assert.ok(!fresh.stepUp); assert.notEqual(fresh.identity.id, owner.id); assert.deepEqual(fresh.accounts, []);
  const acc = ((await s.get(`${D}/accounts`)).body as any[]).find((a) => JSON.stringify(a).includes("Гульнара Нурланова"));
  assert.ok(acc, "лицевой счёт прежнего владельца сохранён");
});

test("восстановление без старого номера: заявка; ИИН, ФИО и SMS на новый номер — недостаточно; доступ после проверки удостоверения", async () => {
  const lostPhone = "+7 705 000 44 04", newPhone = "+7 700 999 88 77";
  const owner = (await s.get(`${D}/identities?phone=${encodeURIComponent(lostPhone)}`)).body[0];
  const c = await sms(newPhone);
  ok(await s.post(`${D}/app/otp/verify`, { id: c.id, code: c.code }));
  const req = ok(await s.post(`${D}/app/identity/recovery`, { otp: c.id, newPhone, name: "Ерлан Касымов", iin: "850315300456", account: "LS-100003" }));
  const me = ok(await s.get(`${D}/identities?phone=${encodeURIComponent(newPhone)}`))[0];
  assert.ok(!me?.relatedParty, "SMS на новый номер не даёт доступа к кабинету владельца");
  assert.equal((await s.post(`${D}/identity/reviews/${req.reviewId}/decision`, { decision: "approve", note: "ИИН совпал", evidence: "iin" })).status, 422);
  const eg = await s.post(`${D}/identity/reviews/${req.reviewId}/decision`, { decision: "approve", note: "eGov", evidence: "egov", identityId: owner.id });
  assert.equal(eg.body.code, "EGOV_NOT_CONNECTED", "eGov — после интеграции");
  const d = ok(await s.post(`${D}/identity/reviews/${req.reviewId}/decision`, { decision: "approve", note: "Удостоверение личности проверено в офисе", evidence: "office_id_document", identityId: owner.id }));
  assert.equal(d.identity.contactMedium[0].characteristic.phoneNumber, "+77009998877");
  assert.equal(d.identity.id, owner.id);
  const after = (await s.get(`${D}/identities/${owner.id}`)).body;
  assert.ok(after.history.some((h: any) => h.action === "devices_revoked"), "прежние устройства и ключи отключены");
  const st = await signIn(newPhone);
  assert.ok(st.stepUp, "на новом устройстве — второй фактор");
});

test("ключ доступа (Face ID / Touch ID): сервер хранит только открытый ключ и проверяет подпись; быстрый вход без SMS", async () => {
  const login = await signIn("+7 747 000 88 08", undefined) as any;
  let token = login.token;
  if (login.stepUp) { const acc = (await s.get(`${D}/identities?phone=${encodeURIComponent("+7 747 000 88 08")}`)).body[0]; const full = (await s.get(`${D}/identities/${acc.id}`)).body;
    const st = ok(await s.post(`${D}/app/otp/step-up`, { id: login.otp, method: "account", value: full.accounts[0] })); token = st.token; }
  const t = bearer(token);
  const origin = s.base, rpId = "127.0.0.1";
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const opt = ok(await s.post(`${D}/app/identity/passkey/options`, {}, t));
  assert.equal(opt.authenticatorSelection.userVerification, "required");
  const cdCreate = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opt.challenge, origin })).toString("base64url");
  const credId = Buffer.from("test-credential-0001").toString("base64url");
  const reg = ok(await s.post(`${D}/app/identity/passkey`, { id: credId, publicKey: spki, algorithm: -7, clientDataJSON: cdCreate, deviceName: "iPhone (тест)" }, t));
  assert.match(reg.id, /^CRD-/);
  const lo = ok(await s.post(`${D}/app/passkey/login-options`, {}));
  const cd = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: lo.challenge, origin }));
  const authData = Buffer.concat([createHash("sha256").update(rpId).digest(), Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
  const sig = sign("sha256", Buffer.concat([authData, createHash("sha256").update(cd).digest()]), privateKey);
  const assertion = { id: credId, clientDataJSON: cd.toString("base64url"), authenticatorData: authData.toString("base64url"), signature: sig.toString("base64url") };
  const q = ok(await s.post(`${D}/app/passkey/login`, { assertion }));
  assert.match(q.token, /^app_/);
  assert.equal((await s.post(`${D}/app/passkey/login`, { assertion })).status, 422, "вызов одноразовый — повтор подписи не проходит");
  const me = ok(await s.get(`${D}/app/identity`, bearer(q.token)));
  const cred = me.credential.find((c: any) => c.tokenType === "webauthn-public-key");
  assert.ok(cred && !JSON.stringify(me).includes(spki), "открытый ключ наружу не отдаётся, биометрии нет вовсе");
});

test("перенос существующих абонентов: отчёт о дублях, кабинеты только для однозначных, ничего не удалено", async () => {
  const rep = ok(await s.get(`${D}/identity/report`));
  assert.ok(rep.customers > 0);
  assert.ok(rep.unambiguous.length > 0);
  assert.ok(Array.isArray(rep.sharedPhone) && Array.isArray(rep.duplicateIin) && Array.isArray(rep.notMobile));
  const again = ok(await s.post(`${D}/identity/migrate`, {}));
  assert.equal(again.created, 0, "повторный перенос ничего не создаёт");
  const accounts = (await s.get(`/tmf-api/accountManagement/v4/billingAccount?limit=500`)).body.length;
  assert.ok(accounts >= rep.customers, "лицевые счета на месте");
});
