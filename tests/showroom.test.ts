/** The demo stand with real phones (src/domain/showroom.ts): consent on the phone, secrets, whose account the stand may read. */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const D = "/dalacom/v1";
let s: TestServer;
const HOUSE = "ADDR-MNS-029";
before(async () => { s = new TestServer(); await s.start(); await s.reset(); });
after(() => s.stop());
const K = (key: string) => ({ "x-stand-key": key }), P = (push: string, tok?: string) => ({ "x-show-key": push, ...(tok ? { "x-app-token": tok } : {}) });
async function signIn(phone: string) {
  const o = await s.post(`${D}/app/otp`, { phone }); const code = String(o.body.demoSms).match(/\d{4}/)![0];
  const v = await s.post(`${D}/app/otp/verify`, { id: o.body.id, code }); return { v, otp: o.body.id };
}

test("QR: одноразовый; чужой ключ не видит показ; экран, шаги и отключение", async () => {
  const st = (await s.post(`${D}/stand/session`, {})).body;
  assert.equal((await s.get(`${D}/stand/session/${st.id}/state`, K("wrong"))).status, 404);
  const j = await s.post(`${D}/stand/join`, { token: st.join.sub }); assert.equal(j.status, 200); assert.equal(j.body.side, "sub");
  assert.equal((await s.post(`${D}/stand/join`, { token: st.join.sub })).status, 404, "тот же QR второй раз");
  assert.equal((await s.post(`${D}/stand/push`, { frame: { html: "<b>x</b>", w: 390, h: 700 } }, P("stranger"))).status, 404);
  await s.post(`${D}/stand/push`, { frame: { html: "<b>Экран</b>", cls: "", lang: "kk", w: 390, h: 700 }, scroll: 12, events: [{ type: "dalacom:journey", step: "open" }, { type: "evil" }] }, P(j.body.push));
  let x = (await s.get(`${D}/stand/session/${st.id}/state?sub=0`, K(st.key))).body.sub;
  assert.equal(x.frame.html, "<b>Экран</b>"); assert.equal(x.scroll, 12); assert.equal(x.events.length, 1); assert.equal(x.online, true); assert.equal(x.push, undefined, "ключ телефона стенду не отдаётся");
  x = (await s.get(`${D}/stand/session/${st.id}/state?sub=${x.seq}`, K(st.key))).body.sub;
  assert.equal(x.frame, undefined, "тот же экран второй раз не шлётся"); assert.equal(x.events.length, 0);
  await s.post(`${D}/stand/leave`, {}, P(j.body.push));
  x = (await s.get(`${D}/stand/session/${st.id}/state`, K(st.key))).body.sub;
  assert.equal(x.linked, false); assert.notEqual(x.join, st.join.sub, "новый QR");
  assert.equal((await s.post(`${D}/stand/push`, {}, P(j.body.push))).status, 404);
});

test("лицевой счёт на стенде — только своего вошедшего абонента", async () => {
  const phone = "+7 701 900 00 05", acc = (await s.appOrder("Айгуль Сатпаева", phone, "PO-DAL100", HOUSE)).billingAccount.id;
  const st = (await s.post(`${D}/stand/session`, {})).body, j = (await s.post(`${D}/stand/join`, { token: st.join.sub })).body;
  await s.post(`${D}/stand/push`, { account: acc }, P(j.push));
  assert.equal((await s.get(`${D}/stand/session/${st.id}/inside`, K(st.key))).status, 404, "без входа в приложение");
  const stranger = (await signIn("+7 701 900 00 01")).v.body.token;
  await s.post(`${D}/stand/push`, { account: acc }, P(j.push, stranger));
  assert.equal((await s.get(`${D}/stand/session/${st.id}/inside`, K(st.key))).status, 404, "чужой счёт");
  assert.equal((await s.get(`${D}/stand/session/${st.id}/state`, K(st.key))).body.sub.account, null);
  const own = (await signIn(phone)).v.body.token; assert.ok(own);
  await s.post(`${D}/stand/push`, { account: acc }, P(j.push, own));
  const i = await s.get(`${D}/stand/session/${st.id}/inside`, K(st.key)); assert.equal(i.status, 200); assert.equal(i.body.account, acc);
  assert.equal((await s.get(`${D}/stand/session/${st.id}/events`, K(st.key))).body.accountId, acc);
  await s.post(`${D}/stand/leave`, {}, P(j.push));
  assert.equal((await s.get(`${D}/stand/session/${st.id}/inside`, K(st.key))).status, 404, "телефон ушёл — счёта на стенде нет");
});

test("по номеру: спрашивает только телефон с этим номером, с тем же числом; можно отказаться", async () => {
  const st = (await s.post(`${D}/stand/session`, {})).body;
  const inv = await s.post(`${D}/stand/session/${st.id}/invite`, { side: "sub", phone: "8 701 900 00 02" }, K(st.key)); assert.equal(inv.status, 200);
  const me = (await signIn("+7 701 900 00 02")).v.body.token, other = (await signIn("+7 701 900 00 03")).v.body.token;
  assert.ok(me && other);
  const A = (t: string) => ({ Authorization: `Bearer ${t}` });
  assert.equal((await s.get(`${D}/app/stand-invite`, A(other))).body.invite, null);
  assert.ok((await s.get(`${D}/app/stand-invite`)).status >= 401);
  const q = (await s.get(`${D}/app/stand-invite`, A(me))).body.invite; assert.equal(q.code, inv.body.code);
  assert.equal((await s.post(`${D}/app/stand-invite`, { id: q.id, accept: true }, A(other))).status, 404);
  await s.post(`${D}/app/stand-invite`, { id: q.id, accept: false }, A(me));
  assert.equal((await s.get(`${D}/stand/session/${st.id}/state`, K(st.key))).body.sub.invite.state, "no");
  await s.post(`${D}/stand/session/${st.id}/invite`, { side: "sub", phone: "8 701 900 00 02" }, K(st.key));
  const q2 = (await s.get(`${D}/app/stand-invite`, A(me))).body.invite;
  const l = await s.post(`${D}/app/stand-invite`, { id: q2.id, accept: true }, A(me)); assert.equal(l.body.side, "sub"); assert.ok(l.body.push);
  assert.equal((await s.post(`${D}/stand/session/${st.id}/invite`, { side: "sub", phone: "8 701 900 00 02" }, K(st.key))).status, 409, "экран уже занят");
});
