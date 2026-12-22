/**
 * «Сотрудники и права» (21.12.2026): the administrator adds and removes employees, issues a temporary password (changed at the
 * first sign-in), changes the job and the rights, loads many employees at once (rows of an Excel sheet). The sign-in screen
 * lists no demo logins; the administrator's password comes from ADMIN_PASSWORD.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { TestServer, ADMIN_PW } from "./helpers.ts";

const s = new TestServer({ ACCESS_CONTROL: "on" });
const D = "/dalacom/v1";
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
let admin = "";
const signIn = async (login: string, password: string) => s.post(`${D}/auth/login`, { login, password });

before(async () => {
  await s.start();
  const r = await signIn("admin", ADMIN_PW);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  admin = r.body.token;
  assert.equal((await s.post(`${D}/reset`, {}, bearer(admin))).status, 200);
  admin = (await signIn("admin", ADMIN_PW)).body.token;
});
after(() => s.dispose());

test("вход: демо-учёток нет, у администратора новый пароль", async () => {
  assert.deepEqual((await s.get(`${D}/auth/demo-accounts`)).body, []);
  assert.equal((await signIn("admin", "admin")).status, 401, "старый пароль admin не подходит");
  assert.equal((await signIn("kassir", "demo")).status, 200, "пароли остальных — прежние");
});

test("новый сотрудник: временный пароль, при входе — сначала смена пароля", async () => {
  const r = await s.post(`${D}/staff`, { familyName: "Сәрсенова", givenName: "Әйгерім", job: "Кассир", phone: "8 700 123 45 67" }, bearer(admin));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.login, "sarsenova.a", "логин из фамилии, казахские буквы — латиницей");
  assert.equal(r.body.role, "Кассир");
  assert.equal(r.body.phone, "+77001234567");
  assert.match(r.body.tempPassword, /^[a-z2-9]{10}$/);
  const list = (await s.get(`${D}/staff`, bearer(admin))).body;
  const me = list.find((p: any) => p.login === "sarsenova.a");
  assert.ok(me && me.temporaryCredential && me.permissionSet === "PS-sarsenova.a" && me.can.includes("payment"), "TMF672 PermissionSet по должности");

  const first = await signIn("sarsenova.a", r.body.tempPassword);
  assert.equal(first.status, 200);
  assert.equal(first.body.user.temporaryCredential, true);
  const t = first.body.token;
  const blocked = await s.get(`${D}/accounts`, bearer(t));
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, "PASSWORD_CHANGE_REQUIRED", "до смены пароля консоль закрыта");
  assert.equal((await s.post(`${D}/auth/password`, { current: "wrong", password: "kassa-2027" }, bearer(t))).body.code, "BAD_CURRENT_PASSWORD");
  assert.equal((await s.post(`${D}/auth/password`, { current: r.body.tempPassword, password: "short" }, bearer(t))).body.code, "WEAK_PASSWORD");
  const ch = await s.post(`${D}/auth/password`, { current: r.body.tempPassword, password: "kassa-2027" }, bearer(t));
  assert.equal(ch.status, 200, JSON.stringify(ch.body));
  assert.equal(ch.body.user.temporaryCredential, false);
  assert.equal((await s.get(`${D}/accounts`, bearer(t))).status, 200, "после смены пароля — работает");
  assert.equal((await signIn("sarsenova.a", r.body.tempPassword)).status, 401, "временный пароль больше не подходит");
  assert.equal((await signIn("sarsenova.a", "kassa-2027")).status, 200);

  // forgot the password: a new temporary one, the open sessions end
  const reset = await s.post(`${D}/staff/sarsenova.a/password`, {}, bearer(admin));
  assert.equal(reset.status, 200);
  assert.equal((await s.get(`${D}/accounts`, bearer(t))).status, 401, "сеанс закрыт");
  assert.equal((await signIn("sarsenova.a", "kassa-2027")).status, 401);
  assert.equal((await signIn("sarsenova.a", reset.body.tempPassword)).body.user.temporaryCredential, true);
});

test("только администратор управляет сотрудниками; занятый логин — 409", async () => {
  const kassir = (await signIn("kassir", "demo")).body.token;
  assert.equal((await s.post(`${D}/staff`, { familyName: "А", givenName: "Б", job: "cashier" }, bearer(kassir))).status, 403);
  assert.equal((await s.post(`${D}/staff/buh/password`, {}, bearer(kassir))).status, 403);
  assert.equal((await s.post(`${D}/staff`, { familyName: "Иванов", givenName: "Иван", job: "cashier", login: "kassir" }, bearer(admin))).body.code, "LOGIN_TAKEN");
  assert.equal((await s.post(`${D}/staff`, { familyName: "Иванов", givenName: "Иван", job: "Космонавт" }, bearer(admin))).body.code, "UNKNOWN_JOB");
});

test("права: должность и галочки вручную; себя не лишить доступа", async () => {
  const r = await s.patch(`${D}/staff/buh`, { reads: ["dashboard", "bill"], functions: ["bill"] }, bearer(admin));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.customRights, true);
  assert.deepEqual(r.body.can, ["bill"]);
  const buh = (await signIn("buh", "demo")).body.token;
  assert.equal((await s.get(`${D}/payments`, bearer(buh))).status, 403, "раздел платежей снят — сервер не пускает");
  const back = await s.patch(`${D}/staff/buh`, { job: "accountant", reads: null, functions: null }, bearer(admin));
  assert.equal(back.body.customRights, false, "вернули как у должности");
  const job = await s.patch(`${D}/staff/buh`, { job: "head" }, bearer(admin));
  assert.equal(job.body.role, "Руководитель расчётов");
  assert.equal((await s.patch(`${D}/staff/admin`, { job: "cashier" }, bearer(admin))).body.code, "OWN_ACCESS");
});

test("удаление: вход закрыт сразу, после сброса демо-данных не возвращается; себя не удалить", async () => {
  const kassir = (await signIn("kassir", "demo")).body.token;
  assert.equal((await s.call("DELETE", `${D}/staff/admin`, undefined, bearer(admin))).body.code, "OWN_ACCOUNT");
  const r = await s.call("DELETE", `${D}/staff/kassir`, undefined, bearer(admin));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await s.get(`${D}/accounts`, bearer(kassir))).status, 401, "сеанс удалённого закрыт");
  assert.equal((await signIn("kassir", "demo")).status, 401);
  assert.ok(!(await s.get(`${D}/staff`, bearer(admin))).body.some((p: any) => p.login === "kassir"));
  assert.equal((await s.get(`/tmf-api/partyRoleManagement/v4/partyRole/PR-kassir`, bearer(admin))).body.status, "inactive", "TMF669 остаётся для истории");
  // a demo reset rebuilds the TMF documents: the removed one stays removed, the added ones stay
  await s.post(`${D}/reset`, {}, bearer(admin));
  admin = (await signIn("admin", ADMIN_PW)).body.token;
  const list = (await s.get(`${D}/staff`, bearer(admin))).body;
  assert.ok(!list.some((p: any) => p.login === "kassir"), "удалённый не вернулся");
  assert.ok(list.some((p: any) => p.login === "sarsenova.a"), "добавленный сохранился");
});

test("загрузка из Excel: каждая строка отдельно, ошибки не мешают остальным", async () => {
  const r = await s.post(`${D}/staff/import`, { rows: [
    { familyName: "Жумабаев", givenName: "Ерлан", job: "Инсталлятор" },
    { familyName: "Жумабаев", givenName: "Ербол", job: "installer" },
    { familyName: "", givenName: "Без фамилии", job: "Кассир" },
    { familyName: "Ли", givenName: "Ольга", job: "Юрист", login: "olga.li", phone: "+7 701 000 11 22" },
  ] }, bearer(admin));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.map((x: any) => x.ok), [true, true, false, true]);
  assert.deepEqual(r.body.filter((x: any) => x.ok).map((x: any) => x.login), ["zhumabaev.e", "zhumabaev.e2", "olga.li"]);
  assert.ok(r.body.filter((x: any) => x.ok).every((x: any) => x.tempPassword.length === 10));
  const inst = await signIn("zhumabaev.e", r.body[0].tempPassword);
  assert.equal(inst.body.user.role, "Инсталлятор");
});

test("пароль администратора не в коде: без ADMIN_PASSWORD — временный из файла рядом с базой", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const t = new TestServer({ ACCESS_CONTROL: "on", ADMIN_PASSWORD: "" });
  await t.start();
  try {
    const txt = readFileSync(join(dirname(t.db), "admin-password.txt"), "utf8");
    const pw = /Временный пароль: (\S+)/.exec(txt)?.[1] ?? "";
    assert.match(pw, /^[a-z0-9]{10}$/);
    for (const old of ["admin", "auyl2026"]) assert.equal((await t.post(`${D}/auth/login`, { login: "admin", password: old })).status, 401, old);
    const r = await t.post(`${D}/auth/login`, { login: "admin", password: pw });
    assert.equal(r.status, 200);
    assert.equal(r.body.user?.temporaryCredential, true, "временный пароль меняется при первом входе");
  } finally { t.dispose(); }
});

test("свой пароль: опубликованные (auyl2026, admin) не принимаются", async () => {
  const r = await s.post(`${D}/auth/password`, { current: ADMIN_PW, password: "auyl2026" }, bearer(admin));
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "WEAK_PASSWORD");
});
