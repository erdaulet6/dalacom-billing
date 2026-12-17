#!/usr/bin/env node
/**
 * DALACOM · MCP server "BSS/OSS Billing" (stdio), in the same style as the DALACOM tech-accounting MCP module:
 * answers {ok:true,...} or isError + {ok:false,error:{code,message}}; money operations are idempotent by external_ref.
 * The server talks to the running billing over HTTP (BILLING_URL), as the TMF672 system user SYS-mcp (Authorization: Bearer BILLING_MCP_TOKEN, visible in the journal),
 * so every rule, transaction and OSS command stays in one place.
 *   npm run mcp      (the billing must be running: npm start)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE = (process.env.BILLING_URL ?? "http://localhost:8787").replace(/\/$/, "");
/** the agent is a TMF672 system user (SYS-mcp): its token and rights are in the billing (src/domain/staff.ts) */
const TOKEN = process.env.BILLING_MCP_TOKEN ?? "demo-mcp-token";
const D = `${BASE}/dalacom/v1`;
const T = `${BASE}/tmf-api`;

type Json = Record<string, any>;
class ApiError extends Error { constructor(public code: string, message: string, public status: number) { super(message); } }

async function http(method: string, url: string, body?: unknown, key?: string): Promise<Json> {
  let r: Response;
  try {
    r = await fetch(url, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${TOKEN}`, ...(key ? { "Idempotency-Key": key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e: any) {
    throw new ApiError("BILLING_UNAVAILABLE", `Биллинг недоступен по ${BASE} (${e?.cause?.code ?? e?.message}). Запустите: npm start`, 0);
  }
  const text = await r.text();
  const j = text ? JSON.parse(text) : {};
  if (!r.ok) throw new ApiError(j.code ?? `HTTP_${r.status}`, j.message ?? r.statusText, r.status);
  if (r.headers.get("Idempotent-Replayed")) (j as Json).idempotent_replay = true;
  return j;
}

const server = new McpServer(
  { name: "dalacom-billing", title: "DALACOM · BSS/OSS Billing (TM Forum)", version: "1.0.0" },
  {
    instructions: [
      "Биллинг DALACOM на контрактах TM Forum (TMF666 лицевые счета, TMF678 счета и начисления, TMF676 платежи, TMF654 предоплатный баланс, TMF620 тарифы, TMF637 подписки).",
      "Деньги — в тенге с двумя знаками; внутри хранятся тиыны. Даты — бизнес-дата биллинга (режим симуляции: set_business_date).",
      "Вопрос «я заплатил, почему не работает интернет?» → why_no_access: три факта — платёж поступил, долг погашен, OSS подтвердила восстановление.",
      "Вопрос «почему такая сумма?» → explain_bill / explain_charge: формула, дни, версия цены (без НДС + НДС 16 %), дни минимального доступа не начисляются.",
      "Платёж и пополнение идемпотентны по external_ref (номер банковской транзакции): повтор не проведёт деньги дважды.",
      "Минимальный доступ (1 Мбит/с + белый список) решает биллинг заказом TMF622 modify, применяет OSS (техучёт DALACOM или симулятор). Решение и факт показываются отдельно.",
      "Постоплата: расчётный месяц от дня подключения (13.12–12.01), счёт на следующий день (13.01), оплатить за 9 дней (до 22.01), минимальный доступ через 15 дней после срока, через 45 дней минимального доступа без оплаты — исключение сотруднику: он подтверждает отключение или оставляет договор (автоматическое расторжение выключено решением 13.12.2026; долг сохраняется). Аванс: месяц вперёд в расчётный день, при нехватке — минимальный доступ без долга.",
      "Ручных корректировок начислений нет. Платёж с неизвестным лицевым счётом — в очередь unidentified_payments.",
    ].join("\n"),
  },
);

function wrap(fn: (a: any) => Promise<Json>) {
  return async (args: any) => {
    try {
      const result = { ok: true, ...(await fn(args)) };
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (e: any) {
      const body = { ok: false, error: { code: e instanceof ApiError ? e.code : "INTERNAL_ERROR", message: String(e?.message ?? e) } };
      return { content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }], structuredContent: body as Json, isError: true };
    }
  };
}

const RO = { readOnlyHint: true, openWorldHint: false } as const;
const RW = { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false } as const;
const accountId = z.string().min(3).describe("Лицевой счёт, например LS-100002");
const kzt = (m: number | null | undefined) => (m == null ? null : Math.round(m) / 100);

server.registerTool("find_account", {
  title: "Найти лицевой счёт",
  description: "Поиск лицевого счёта по номеру ЛС, ФИО/наименованию, ИИН/БИН или телефону. Возвращает тип расчёта, тариф, задолженность, просрочку, баланс и состояние доступа (решение биллинга и факт OSS).",
  inputSchema: { query: z.string().min(1).describe("Текст поиска: «Арна», «LS-100002», «900101400123»") },
  annotations: RO,
}, wrap(async ({ query }) => {
  const rows = (await http("GET", `${D}/accounts?q=${encodeURIComponent(query)}`)) as any;
  return { count: rows.length, accounts: rows.slice(0, 20).map((a: any) => ({
    account_id: a.id, customer: a.customer.name, payment_type: a.paymentType, tariffs: a.tariffs.map((t: any) => t.name),
    outstanding_kzt: kzt(a.balances.outstanding), overdue_kzt: kzt(a.balances.overdue), prepaid_balance_kzt: kzt(a.balances.wallet),
    access_decision: a.accessState, access_fact: a.accessFact, access_reason: a.accessReason })) };
}));

server.registerTool("get_account", {
  title: "Карточка лицевого счёта",
  description: "Клиент, подписки (с датой активации), балансы, последние счета, платежи и команды OSS.",
  inputSchema: { account_id: accountId }, annotations: RO,
}, wrap(async ({ account_id }) => {
  const a = await http("GET", `${D}/accounts/${encodeURIComponent(account_id)}`);
  return {
    account_id: a.id, customer: a.customer, payment_type: a.paymentType, service_state: a.service?.label, network_access: a.service?.network, access_decision: a.accessState, access_fact: a.accessFact,
    balances_kzt: Object.fromEntries(Object.entries(a.balances).filter(([, v]) => typeof v === "number").map(([k, v]) => [k, kzt(v as number)])),
    products: a.products.map((p: any) => ({ id: p.id, name: p.name, status: p.status, activation: p.startDate ?? "ждёт подтверждения OSS", end: p.terminationDate ?? null })),
    bills: a.bills.slice(0, 6).map((b: any) => ({ id: b.id, period: b.period, amount_kzt: kzt(b.amount_minor), outstanding_kzt: kzt(b.outstanding), due: b.due_date, overdue: b.overdue, state: b.state })),
    payments: a.payments.slice(0, 6).map((p: any) => ({ id: p.id, date: p.payment_date, amount_kzt: kzt(p.amount_minor), status: p.status, bank_ref: p.correlator_id })),
    oss_commands: a.ossEvents.slice(0, 6).map((e: any) => ({ id: e.id, action: e.action, command: e.command, profile: e.profile, status: e.status, attempts: e.attempts, response: e.ossResponse, error: e.lastError })),
  };
}));

server.registerTool("why_no_access", {
  title: "Почему нет доступа?",
  description: "Ответ на «я заплатил, почему интернет не работает»: три отдельных факта — поступил ли платёж/пополнение, погашен ли долг (просрочка или абонплата периода), подтвердила ли OSS восстановление. Плюс итоговый вывод.",
  inputSchema: { account_id: accountId }, annotations: RO,
}, wrap(async ({ account_id }) => {
  const x = await http("GET", `${D}/accounts/${encodeURIComponent(account_id)}/access`);
  return { account_id: x.account, customer: x.customer, verdict: x.verdict, decision: x.decision, fact: x.fact,
    steps: x.steps.map((s: any, i: number) => ({ step: i + 1, title: s.title, state: s.state, detail: s.text })) };
}));

server.registerTool("explain_bill", {
  title: "Объяснить счёт",
  description: "Счёт TMF678: период, сумма, срок оплаты, оплаты и остаток; каждая строка начисления с формулой (дни/месяц, версия цены, разовая плата, НДС, дни минимального доступа).",
  inputSchema: { bill_id: z.string().min(3).describe("Номер счёта, например INV-202701-000002") }, annotations: RO,
}, wrap(async ({ bill_id }) => { const x = await http("GET", `${D}/bills/${encodeURIComponent(bill_id)}/explain`); return { summary: x.text, lines: x.lines }; }));

server.registerTool("explain_charge", {
  title: "Объяснить начисление",
  description: "Почему начислена эта сумма: формула, период, версия цены, НДС, дни минимального доступа и куда вошла строка.",
  inputSchema: { charge_id: z.string().min(3).describe("CHG-000001") }, annotations: RO,
}, wrap(async ({ charge_id }) => { const x = await http("GET", `${D}/charges/${encodeURIComponent(charge_id)}/explain`); return { explanation: x.text }; }));

server.registerTool("run_billing_cycle", {
  title: "Запустить расчётный цикл",
  description: "Постоплата: счета за расчётные месяцы, закончившиеся к бизнес-дате (месяц идёт от дня подключения; postpaid_period ГГГГ-ММ — только месяцы, начавшиеся не позже него); предоплата: списание абонплаты за текущий месяц. Повтор безопасен — второй счёт и второе списание не создаются. Без account_id — по всем лицевым счетам (транзакция на каждый счёт).",
  inputSchema: { account_id: accountId.optional(), postpaid_period: z.string().regex(/^\d{4}-\d{2}$/).optional() }, annotations: RW,
}, wrap(async ({ account_id, postpaid_period }) => {
  const r = await http("POST", `${D}/billing-runs`, { accountId: account_id, postpaidPeriod: postpaid_period });
  return { run_id: r.id, business_date: r.simDate, postpaid_period: r.postpaidPeriod, prepaid_period: r.prepaidPeriod,
    summary: { ...r.summary, billedKzt: kzt(r.summary.billedMinor), debitedKzt: kzt(r.summary.debitedMinor) },
    results: r.results.slice(0, 30).map((x: any) => ({ account_id: x.accountId, outcome: x.outcome, amount_kzt: kzt(x.amountMinor), bill_id: x.billId, reason: x.reason })) };
}));

server.registerTool("register_test_payment", {
  title: "Провести тестовый платёж (TMF676)",
  description: "Регистрирует поступление денег на постоплатный лицевой счёт. external_ref — номер банковской транзакции: повтор с тем же номером вернёт тот же платёж, деньги не будут зачтены дважды. bill_id — направить на конкретный счёт (иначе по старшинству).",
  inputSchema: { account_id: accountId, amount_kzt: z.number().positive(), external_ref: z.string().min(3).describe("Номер банковской транзакции, например KASPI-20261202-5001"), bill_id: z.string().optional() },
  annotations: RW,
}, wrap(async ({ account_id, amount_kzt, external_ref, bill_id }) => {
  const p = await http("POST", `${T}/paymentManagement/v4/payment`, {
    account: { id: account_id, "@referredType": "BillingAccount" }, totalAmount: { unit: "KZT", value: amount_kzt }, correlatorId: external_ref,
    paymentMethod: { id: "PM-TEST", name: "Тестовый платёж (MCP)", "@referredType": "PaymentMethod" }, description: "Платёж через MCP-агента",
    ...(bill_id ? { paymentItem: [{ item: { id: bill_id, "@referredType": "CustomerBill" } }] } : {}),
  }, `pay:${external_ref}`);   // the agent's retry of the same call is replayed (Idempotency-Key); a bank repeat without it → 409 (D-07)
  const why = p.status === "succeeded" ? await http("GET", `${D}/accounts/${encodeURIComponent(account_id)}/access`) : null;
  return { payment_id: p.id, status: p.status, idempotent_replay: !!p.idempotent_replay, description: p.description,
    allocated: (p.paymentItem ?? []).map((i: any) => ({ bill_id: i.item.id, amount_kzt: i.amount.value })), access_after: why?.verdict ?? null };
}));

server.registerTool("topup_balance", {
  title: "Пополнить предоплатный баланс (TMF654)",
  description: "Зачисляет деньги на предоплатный баланс. Если абонент был на минимальном доступе и баланса хватает на месяц, абонплата спишется сразу, расчётный день станет датой пополнения, OSS вернёт тарифный профиль. external_ref защищает от двойного зачисления.",
  inputSchema: { account_id: accountId, amount_kzt: z.number().positive(), external_ref: z.string().min(3) }, annotations: RW,
}, wrap(async ({ account_id, amount_kzt, external_ref }) => {
  const t = await http("POST", `${T}/prepayBalanceManagement/v4/topupBalance`, {
    amount: { amount: amount_kzt, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${account_id}` }, partyAccount: { id: account_id }, description: "Пополнение через MCP-агента",
  }, `topup:${external_ref}`);
  const b = await http("GET", `${T}/prepayBalanceManagement/v4/bucket/BKT-${encodeURIComponent(account_id)}`);
  return { topup_id: t.id, status: t.status, idempotent_replay: !!t.idempotent_replay, balance_kzt: b.remainingValue?.amount, bucket_status: b.status };
}));

server.registerTool("unidentified_payments", {
  title: "Неопознанные платежи: очередь разбора",
  description: "Платежи с неизвестным лицевым счётом не теряются и не проводятся автоматически — они ждут ручного разбора. Без account_id показывает очередь; с payment_id и account_id привязывает платёж к счёту (постоплата — гасит счета, аванс — на баланс).",
  inputSchema: { payment_id: z.string().min(3).optional(), account_id: accountId.optional() }, annotations: RW,
}, wrap(async ({ payment_id, account_id }) => {
  if (payment_id && account_id) {
    const r = await http("POST", `${D}/payments/${encodeURIComponent(payment_id)}/assign`, { accountId: account_id });
    return { assigned: true, payment_id, account_id, result: r };
  }
  const q = await http("GET", `${D}/payments/unidentified`) as any;
  return { queue: (q as any[]).map((x) => ({ payment_id: x.id, amount_kzt: kzt(x.amount_minor), account_ref: x.account_ref, channel: x.channel, received: x.received, status: x.status, assigned_to: x.assigned_account ?? null })) };
}));

server.registerTool("get_overview", {
  title: "Обзор биллинга",
  description: "Выставлено и оплачено за период, общая задолженность, просрочка, предоплатный баланс, пополнения против списаний, ограничения, очередь OSS.",
  inputSchema: { period: z.string().regex(/^\d{4}-\d{2}$/).optional() }, annotations: RO,
}, wrap(async ({ period }) => {
  const o = await http("GET", `${D}/overview${period ? `?period=${period}` : ""}`);
  return { period: o.period, business_date: o.today, billed_kzt: kzt(o.billed), paid_kzt: kzt(o.paid), outstanding_kzt: kzt(o.outstanding), overdue_kzt: kzt(o.overdue),
    overdue_accounts: o.overdueAccounts, prepaid_balance_kzt: kzt(o.prepaidBalance), topups_kzt: kzt(o.topups), debits_kzt: kzt(o.debits), restricted_accounts: o.restricted,
    oss_queue: o.oss, unidentified_payments: o.unidentifiedPayments };
}));

server.registerTool("set_business_date", {
  title: "Бизнес-дата (симуляция)",
  description: "Переводит бизнес-дату вперёд (date или advance_days): наступают сроки оплаты, начинаются новые периоды, включается минимальный доступ, наступают расчётные дни аванса и плановые активации.",
  inputSchema: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), advance_days: z.number().int().min(1).max(400).optional() }, annotations: { ...RW, idempotentHint: false },
}, wrap(async ({ date, advance_days }) => {
  const r = await http("POST", `${D}/clock`, date ? { date } : { advanceDays: advance_days ?? 1 });
  return { business_date: r.today, simulated: r.simulated };
}));

server.registerTool("reconcile_bank_statement", {
  title: "Сверка с банком",
  description: "Загружает демо-выписку банка и сверяет её с платежами биллинга по номеру транзакции: совпало / нет в биллинге / расхождение суммы / нет в банке.",
  inputSchema: {}, annotations: RW,
}, wrap(async () => {
  const v = await http("POST", `${D}/reconciliations`, { demo: true });
  return { statement_id: v.statement.id, summary: v.summary, problems: v.lines.filter((l: any) => l.status !== "matched").map((l: any) => ({ line_id: l.id, bank_ref: l.bank_ref, account_id: l.account_id, amount_kzt: kzt(l.amount_minor), status: l.status, note: l.note })) };
}));

server.registerTool("order_status", {
  title: "Статус заказа на подключение",
  description: "Трекер заказа TMF622 (из приложения DALACOM): принят → инсталлятор назначен → визит → интернет подключён. По номеру заказа SO-… или лицевому счёту LS-…",
  inputSchema: { order_or_account: z.string().min(3) }, annotations: RO,
}, wrap(async ({ order_or_account }) => {
  const id = String(order_or_account).toUpperCase();
  if (id.startsWith("SO-")) return await http("GET", `${D}/orders/${encodeURIComponent(id)}`);
  const orders = (await http("GET", `${D}/orders`) as any as any[]).filter((o) => o.account === id);
  if (!orders.length) throw new ApiError("NOT_FOUND", `У ${id} нет заказов`, 404);
  return { orders: await Promise.all(orders.map((o) => http("GET", `${D}/orders/${o.id}`))) };
}));

server.registerTool("installer_rewards", {
  title: "Вознаграждения инсталляторам",
  description: "Инсталляторы (TMF669 PartyRole Installer) и их вознаграждение по модели Revenue Sharing: выполненные наряды TMF697, применённые алгоритмы TMF736 (монтаж, бонус за день визита, надбавка партнёру), статус в отчёте TMF737 (accrued / draft / approved / paid).",
  inputSchema: { period: z.string().regex(/^\d{4}-\d{2}$/).optional(), installer_id: z.string().optional() }, annotations: RO,
}, wrap(async ({ period, installer_id }) => {
  const inst = await http("GET", `${D}/installers`);
  const qs = new URLSearchParams({ ...(period ? { period } : {}), ...(installer_id ? { installer: installer_id } : {}) }).toString();
  const rewards = await http("GET", `${D}/installer-rewards${qs ? `?${qs}` : ""}`) as any as any[];
  return { installers: inst.installers, algorithms: inst.algorithms, rewards: rewards.map((r) => ({ work_order: r.workOrder, installer: r.installer.name, account_id: r.account, order: r.order ?? r.techOrderId, completed: r.completed,
    amount_kzt: r.amount, formula: r.algorithms.map((a: any) => `${a.name} ${a.amount}`).join(" + "), status: r.status, report: r.report })) };
}));

server.registerTool("customer_notifications", {
  title: "Уведомления абоненту",
  description: "Что и когда биллинг сообщил абоненту (TMF681): счёт, напоминание за 3 дня до срока, минимальный доступ и возврат полного доступа, платёж, низкий баланс, автоплатёж.",
  inputSchema: { account_id: z.string().regex(/^LS-\d+$/i) }, annotations: RO,
}, wrap(async ({ account_id }) => {
  const m = await http("GET", `${D}/messages?accountId=${String(account_id).toUpperCase()}`) as any as any[];
  return { messages: m.map((x) => ({ id: x.id, sent: x.sendTime, channel: x.messageType, subject: x.subject, text: x.content })) };
}));

await server.connect(new StdioServerTransport());
