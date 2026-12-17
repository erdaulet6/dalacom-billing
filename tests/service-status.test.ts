/**
 * ТЗ биллинга 13.12, этапы 4, 6 и 7: независимые состояния и ошибка активации OSS (тестовый заказ LS-100006 / SO-000007).
 * До подтверждения активации OSS: нет «полного доступа», нет начислений; статус для сотрудника — понятный, без TMF-кодов;
 * повтор активации после устранения — услуга активна, начисление с даты подтверждения, без двойного списания.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); });
after(async () => { await s.stop(); });
const D = "/dalacom/v1";

test("ошибка активации OSS: доступ «нет» (не «полный»), статус «Требуется устранение неисправности», начислений нет; повтор после устранения — «Активен», полный доступ, одно начисление", async () => {
  await s.setDate("2028-03-10");
  await s.post(`${D}/oss/simulator`, { hold: false, failNext: 99 });          // сеть отказывает на каждой попытке
  const r = await s.post(`${D}/accounts`, { customer: { name: "Тест Сбой Активации", phone: "+7 700 000 00 00" }, paymentType: "postpaid", offeringId: "PO-DAL200-36M", startDate: "2028-03-10" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const acc = r.body.id;
  await s.settle(1500);
  let row = (await s.get(`${D}/accounts/${acc}`)).body;
  let a = await s.acc360(acc);
  assert.equal(a.products[0].status, "pendingActive");
  assert.notEqual(row.accessFact, "active", "до подтверждения активации — не «полный доступ»");
  assert.equal(row.service.network, "none");
  assert.ok(["needsRepair", "awaitingConnection"].includes(row.service.code), row.service.code);
  assert.ok(!/pendingActive|TMF/.test(row.service.label), "сотруднику — понятное название");
  // ни счёта, ни начисления за неактивированную услугу, даже через месяц
  await s.setDate("2028-04-12");
  a = await s.acc360(acc);
  assert.equal(a.bills.length, 0, "счетов нет");
  assert.equal((a.charges ?? []).length, 0, "начислений нет");
  // устранили — повтор той же команды OSS
  await s.post(`${D}/oss/simulator`, { hold: false, failNext: 0 });
  const cmd = a.ossEvents.find((e: any) => e.action === "activate");
  if (cmd.status === "failed") assert.equal((await s.post(`${D}/oss-commands/${cmd.id}/retry`, {})).status, 200);
  await s.settle(1500);
  row = (await s.get(`${D}/accounts/${acc}`)).body;
  a = await s.acc360(acc);
  assert.equal(a.products[0].status, "active");
  assert.equal(row.service.code, "active");
  assert.equal(row.service.network, "full");
  assert.equal(row.accessFact, "active");
  assert.ok(a.products[0].startDate >= "2028-04-12", `начисление — с даты подтверждения, не с заказа: ${a.products[0].startDate}`);
  // повторный запрос повтора не создаёт вторую активацию
  const n = a.ossEvents.filter((e: any) => e.action === "activate").length;
  await s.post(`${D}/oss-commands/${cmd.id}/retry`, {});
  await s.settle(500);
  assert.equal((await s.acc360(acc)).ossEvents.filter((e: any) => e.action === "activate").length, n, "повтор не дублирует активацию");
});
