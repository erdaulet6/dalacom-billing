/** MCP server (stdio) driven by the official SDK client, like an AI agent would. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { TestServer } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const s = new TestServer();
let client: Client;
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { isError: !!r.isError, data: r.structuredContent as any };
};

before(async () => {
  await s.start(); await s.reset();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.BILLING_URL = s.base;
  env.NODE_NO_WARNINGS = "1";
  client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", join(ROOT, "src/mcp/server.ts")], cwd: ROOT, env, stderr: "pipe" }));
});
after(async () => { await client?.close(); await s.dispose(); });

test("инструменты MCP перечислены с описаниями", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  for (const n of ["find_account", "get_account", "why_no_access", "explain_bill", "explain_charge", "run_billing_cycle", "register_test_payment", "topup_balance", "unidentified_payments", "get_overview", "set_business_date", "reconcile_bank_statement", "order_status", "installer_rewards", "customer_notifications"])
    assert.ok(names.includes(n), n);
  assert.ok(tools.every((t) => (t.description ?? "").length > 40));
});

test("агент: «почему у Арны не работает интернет?» → найти, объяснить, оплатить, проверить", async () => {
  const f = await call("find_account", { query: "Арна" });
  assert.equal(f.data.ok, true);
  const acc = f.data.accounts[0].account_id;
  assert.equal(f.data.accounts[0].access_fact, "restricted");
  const why = await call("why_no_access", { account_id: acc });
  assert.equal(why.data.steps[1].state, "fail");
  assert.match(why.data.verdict, /Минимальный доступ .*просроченн/);
  const bill = await call("explain_bill", { bill_id: "INV-202610-000002" });
  assert.match(bill.data.summary, /29 900,00 ₸/);
  const p1 = await call("register_test_payment", { account_id: acc, amount_kzt: 19900, external_ref: "KASPI-MCP-0001", bill_id: "INV-202610-000002" });
  assert.equal(p1.data.ok, true, JSON.stringify(p1.data));
  assert.equal(p1.data.allocated[0].amount_kzt, 19900);
  const p2 = await call("register_test_payment", { account_id: acc, amount_kzt: 19900, external_ref: "KASPI-MCP-0001", bill_id: "INV-202610-000002" });
  assert.equal(p2.data.payment_id, p1.data.payment_id, "повтор с тем же external_ref — тот же платёж");
  await s.settle(400);
  const after = await call("why_no_access", { account_id: acc });
  assert.deepEqual(after.data.steps.map((x: any) => x.state), ["ok", "ok", "ok"]);
  const j = (await s.get(`/dalacom/v1/journal?accountId=${acc}`)).body;
  assert.ok(j.some((x: any) => x.actor === "SYS-mcp" && x.entry === "PAYMENT"), "действия агента видны в журнале");
});

test("агент: пополнение предоплаты возвращает тариф; ошибки — понятным кодом", async () => {
  const t = await call("topup_balance", { account_id: "LS-100004", amount_kzt: 7500, external_ref: "KASPI-MCP-0002" });
  assert.equal(t.data.ok, true, JSON.stringify(t.data));
  assert.equal(t.data.balance_kzt, 1500);
  const again = await call("topup_balance", { account_id: "LS-100004", amount_kzt: 7500, external_ref: "KASPI-MCP-0002" });
  assert.equal(again.data.idempotent_replay, true);
  const bad = await call("get_account", { account_id: "LS-999999" });
  assert.equal(bad.isError, true);
  assert.equal(bad.data.error.code, "ACCOUNT_NOT_FOUND");
  const ov = await call("get_overview", {});
  assert.equal(ov.data.ok, true);
  assert.ok(ov.data.prepaid_balance_kzt > 0);
});

test("агент: заказ из приложения, вознаграждение инсталлятору и уведомления абоненту", async () => {
  const placed = await s.appOrder("Агент Тест", "+7 700 900 10 10", "PO-DAL200-NONE", "ADDR-MNS-055");
  const o = await call("order_status", { order_or_account: placed.billingAccount.id });
  assert.equal(o.data.ok, true, JSON.stringify(o.data));
  assert.equal(o.data.orders[0].state, "inProgress");
  const r = await call("installer_rewards", { period: "2026-11" });
  assert.equal(r.data.ok, true);
  assert.ok(r.data.rewards.length >= 3);
  const m = await call("customer_notifications", { account_id: "LS-100002" });
  assert.ok(m.data.messages.some((x: any) => x.subject === "Доступ ограничен"));
});
