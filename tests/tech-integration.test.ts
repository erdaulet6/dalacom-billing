/**
 * OSS_MODE=tech: billing ↔ DALACOM tech-accounting module, by the contract in its docs/INTEGRATION.md:
 *  - activation result comes from its bus (topic dalacom.service.inventory, group "billing") → charging starts on that date
 *  - overdue → minimal access: POST /api/integration/service-events {type: profile_change, profile_id: WELCOME-1M} with Authorization: Bearer <billing token>
 *  - prepaid without money → profile_change WELCOME-1M; after top-up → the tariff profile
 *  - business refusal (409 PROFILE_EXCEEDS_ONT) is final, network failure is retried
 * A stub with the same HTTP contract stands in for the module.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { TestServer } from "./helpers.ts";

const received: any[] = [];
const bus: any[] = [];
let committed = 0, dropNext = 0;
let failProfile = false;
const active: any[] = [];   // TMF638 services OSS calls active
let stub: Server;
let stubPort = 0;

function startStub() {
  return new Promise<void>((res) => {
    stub = createServer((req, rsp) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const json = (code: number, o: any) => { rsp.writeHead(code, { "content-type": "application/json" }); rsp.end(JSON.stringify(o)); };
        if (req.url === "/api/health") return json(200, { ok: true, mode: "stub" });
        if (req.url?.startsWith("/api/bus/dalacom.service.inventory")) {
          // as the real bus: from an offset or from the committed one; commit=true remembers the last message of the answer
          const q = new URL(req.url, "http://x").searchParams, from = q.has("from") ? Number(q.get("from")) : committed, out = bus.slice(from, from + Number(q.get("limit") ?? 20));
          if (out.length && dropNext > 0) { dropNext--; return void rsp.destroy(); }   // the answer is lost on the way
          if (q.get("commit") === "true" && out.length) committed = Math.max(committed, from + out.length);
          return json(200, { ok: true, topic: "dalacom.service.inventory", count: out.length, messages: out.map((e, i) => ({ topic: "dalacom.service.inventory", offset: from + i + 1, key: e.event.service.order_id, event: e })) });
        }
        if (req.url === "/api/integration/service-events" && req.method === "POST") {
          if (req.headers.authorization !== "Bearer demo-billing-token") return json(401, { ok: false, error: { code: "UNAUTHORIZED", message: "Токен не распознан." } });
          const ev = JSON.parse(body);
          received.push(ev);
          if (failProfile && ["profile_change", "commercial_unblock"].includes(ev.type)) return json(409, { ok: false, error: { code: "PROFILE_EXCEEDS_ONT", message: `Профиль ${ev.profile_id} превышает возможности ONT` } });
          return json(200, { ok: true, applied: true, order_id: ev.order_id, message: `${ev.type} принят техучётом` });
        }
        if (req.url === "/tmf-api/serviceInventory/v5/service?state=active") return json(200, active);
        json(404, { ok: false, error: { code: "NOT_FOUND", message: req.url } });
      });
    }).listen(0, () => { stubPort = (stub.address() as any).port; res(); });
  });
}

let s: TestServer;
before(async () => {
  await startStub();
  s = new TestServer({ OSS_MODE: "tech", TECH_URL: `http://127.0.0.1:${stubPort}`, TECH_POLL_MS: "150", OSS_MAX_ATTEMPTS: "3", TECH_FACTS_MS: "300" });
  await s.start(); await s.reset(); await s.noPromo(); await s.setDate("2029-01-01");
});
after(async () => { await s.dispose(); stub.close(); });

const waitFor = async (fn: () => Promise<boolean>, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 80)); }
  return false;
};
let acc = "";

test("активация приходит из шины техучёта: начисление с даты события, а не с даты заказа", async () => {
  const r = await s.post("/dalacom/v1/accounts", { customer: { name: "Абонент из техучёта" }, paymentType: "postpaid", offeringId: "PO-DAL100", startDate: "2029-01-02", techOrderId: "ORD-7001" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  acc = r.body.id;
  await s.settle(400);
  let a = await s.acc360(acc);
  assert.equal(a.products[0].status, "pendingActive", "ждём событие активации от техучёта");
  const cmd = a.ossEvents.find((e: any) => e.action === "activate");
  assert.equal(cmd.channel, "tech");
  assert.equal(cmd.techOrderId, "ORD-7001");
  bus.push({ eventId: "EVT-1", eventTime: "2029-01-05T07:30:00.000Z", eventType: "ServiceStateChangeEvent", title: "activation_succeeded",
    description: "Услуга по ORD-7001 активирована на OLT-01", event: { service: { order_id: "ORD-7001", state: "active" } } });
  assert.ok(await waitFor(async () => !!(await s.acc360(acc)).products[0].startDate));
  a = await s.acc360(acc);
  assert.match(a.products[0].startDate, /^2029-01-05T/, "дата активации из события техучёта (12:30 по Алматы)");
  assert.ok(a.journal.some((j: any) => j.entry === "ACTIVATION" && /техучёт DALACOM/.test(j.text)));
});

test("просрочка → ограничение: commercial_block в техучёт с токеном биллинга; оплата → commercial_unblock", async () => {
  // месяц постоплаты от дня активации из события техучёта (решение пользователя 10.12.2026): 05.01–04.02, счёт 05.02, срок 14.02
  await s.setDate("2029-02-05");
  const bill = (await s.acc360(acc)).bills.find((b: any) => b.period_start === "2029-01-05");   // выставлен задачей 00:00 05.02
  assert.equal(bill.amount_minor, 579900, "полный месяц 05.01–04.02 = 5 799,00 ₸ (Dalacom 100)");
  assert.equal(bill.due_date, "2029-02-14");
  await s.setDate("2029-03-01");                    // срок 14.02 + 15 дней
  assert.ok(await waitFor(async () => received.some((e) => e.type === "commercial_block" && e.order_id === "ORD-7001")));
  const blk = received.find((e) => e.type === "commercial_block" && e.order_id === "ORD-7001");
  assert.match(blk.event_id, /^OSS-\d+-PRD-\d+$/, "event_id = команда OSS: повтор не задвоит событие в техучёте");
  assert.ok(await waitFor(async () => (await s.acc360(acc)).accessFact === "restricted"));
  const why = (await s.get(`/dalacom/v1/accounts/${acc}/access`)).body;
  assert.match(why.steps[2].text, /техучёт DALACOM/);
  await s.pay(acc, 5799);
  assert.ok(await waitFor(async () => received.some((e) => e.type === "commercial_unblock" && e.order_id === "ORD-7001")));
  assert.ok(await waitFor(async () => (await s.acc360(acc)).accessFact === "active"));
});

test("предоплата: commercial_block; отказ техучёта (409) на снятие — без повторов, с причиной", async () => {
  await s.setDate("2029-03-01");
  const r = await s.post("/dalacom/v1/accounts", { customer: { name: "Предоплата техучёт" }, paymentType: "prepaid", offeringId: "PO-DAL300", startDate: "2029-03-01", techOrderId: "ORD-7002" });
  const pre = r.body.id;
  bus.push({ eventId: "EVT-2", eventTime: "2029-03-01T05:00:00.000Z", title: "activation_succeeded", description: "ORD-7002 активирован", event: { service: { order_id: "ORD-7002" } } });
  assert.ok(await waitFor(async () => !!(await s.acc360(pre)).products[0].startDate));
  // баланс 0 в день активации (расчётный день): ждём до 23:59 → минимальный доступ со следующего дня (спец. 1.2.1 §6.2)
  await s.setDate("2029-03-02");
  assert.ok(await waitFor(async () => received.some((e) => e.type === "commercial_block" && e.order_id === "ORD-7002")));
  failProfile = true;
  await s.topup(pre, 10000);
  assert.ok(await waitFor(async () => (await s.acc360(pre)).ossEvents.some((e: any) => e.action === "restore" && e.status === "failed")));
  const a = await s.acc360(pre);
  const f = a.ossEvents.find((e: any) => e.action === "restore");
  assert.equal(f.attempts, 1, "бизнес-отказ не повторяется");
  assert.match(f.lastError, /PROFILE_EXCEEDS_ONT/);
  // спец. 1.2.1: режим меняется только по подтверждению — серия FAILED, режим остаётся MIN, запись «Требует внимания»
  assert.equal(a.accessState, "restricted", "режим MIN: OSS не применила тарифный профиль");
  assert.equal(a.accessFact, "restricted", "факт: OSS не применила тарифный профиль");
  const att = (await s.get("/dalacom/v1/attention?open=1")).body.filter((i: any) => i.account === pre && i.type === "MODE_ORDER_FAILED");
  assert.equal(att.length, 1, "«Требует внимания»: заказ на смену режима не выполнен");
  failProfile = false;
  const retry = await s.post(`/dalacom/v1/oss-commands/${f.id}/retry`);
  assert.equal(retry.status, 200);
  assert.ok(await waitFor(async () => (await s.acc360(pre)).accessFact === "active"));
  assert.ok(received.some((e) => e.type === "commercial_unblock" && e.order_id === "ORD-7002"));
});

test("OSS спрашивает лицевой счёт по заказу техучёта: продукт TMF637 с techOrderId → billingAccount; неизвестный заказ — 404 (база счетов в OSS не копируется)", async () => {
  const r = await s.call("GET", "/dalacom/v1/accounts/by-tech-order/ord-7001", undefined, { authorization: "Bearer demo-oss-token" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.tech_order_id, "ORD-7001");
  assert.equal(r.body.account.id, acc, "тот же лицевой счёт, что создан с techOrderId ORD-7001");
  assert.ok(r.body.product.id, "продукт TMF637");
  const miss = await s.call("GET", "/dalacom/v1/accounts/by-tech-order/ORD-NOPE", undefined, { authorization: "Bearer demo-oss-token" });
  assert.equal(miss.status, 404);
});

test("дата биллинга сдвинута вперёд, а техучёт живёт по настоящей: подключение — сегодняшним днём биллинга, а не прошлым числом (репетиция 23.12.2026)", async () => {
  await s.setDate("2029-04-10");
  const r = await s.post("/dalacom/v1/accounts", { customer: { name: "Абонент со сдвигом даты" }, paymentType: "postpaid", offeringId: "PO-DAL100", startDate: "2029-04-10", techOrderId: "ORD-7003" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  bus.push({ eventId: "EVT-7003", eventTime: new Date().toISOString(), eventType: "ServiceStateChangeEvent", title: "activation_succeeded",
    description: "Услуга по ORD-7003 активирована", event: { service: { order_id: "ORD-7003", state: "active" } } });
  assert.ok(await waitFor(async () => !!(await s.acc360(r.body.id)).products[0].startDate));
  const p = (await s.acc360(r.body.id)).products[0];
  assert.match(p.startDate, /^2029-04-10T/, "день подключения — по часам биллинга");
  assert.equal(p.productCharacteristic.find((c: any) => c.name === "activationDate").value, "2029-04-10");
});

test("сообщение шины «услуга включена» потерялось (биллинг перезапускали) — биллинг сам сверяется с фактом OSS и начинает начисление", async () => {
  const r = await s.post("/dalacom/v1/accounts", { customer: { name: "Потерянное сообщение" }, paymentType: "postpaid", offeringId: "PO-DAL100", startDate: (await s.get("/dalacom/v1/health")).body.businessDate, techOrderId: "ORD-7090" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settle(900);
  assert.equal((await s.acc360(r.body.id)).products[0].status, "pendingActive", "в OSS услуги ещё нет — ничего не выдумываем");
  active.push({ id: "SVC-ORD-7090", state: "active", startDate: new Date().toISOString(), serviceCharacteristic: [{ name: "orderId", value: "ORD-7090" }] });
  assert.ok(await waitFor(async () => (await s.acc360(r.body.id)).products[0].status === "active"), "услуга включилась по факту OSS");
  const a = await s.acc360(r.body.id);
  assert.equal(a.journal.filter((j: any) => j.entry === "ACTIVATION").length, 1, "включение — один раз");
  assert.ok(a.ossEvents.find((e: any) => e.action === "activate").ossResponse.includes("сверка"));
});

test("ответ шины потерялся по дороге (перезапуск, обрыв связи) — сообщение читается снова, а не пропадает", async () => {
  const r = await s.post("/dalacom/v1/accounts", { customer: { name: "Абонент с обрывом связи" }, paymentType: "postpaid", offeringId: "PO-DAL100", techOrderId: "ORD-7091" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await s.settle(400);
  dropNext = 2;   // the reading and the repeated reading
  bus.push({ eventId: "EVT-7091", eventTime: new Date().toISOString(), eventType: "ServiceStateChangeEvent", title: "activation_succeeded", description: "Услуга по ORD-7091 активирована", event: { service: { order_id: "ORD-7091", state: "active" } } });
  assert.ok(await waitFor(async () => !!(await s.acc360(r.body.id)).products[0].startDate), "услуга включена со второго чтения");
  assert.equal(dropNext, 0);
  assert.match((await s.acc360(r.body.id)).ossEvents.find((e: any) => e.action === "activate").ossResponse, /EVT-7091/, "по сообщению шины, а не по сверке");
  assert.ok(await waitFor(async () => committed === bus.length), "после обработки сообщение отмечено прочитанным");
});
