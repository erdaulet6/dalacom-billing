/**
 * TMF676 Payment / Refund and allocation of money to bills.
 * Allocation order: explicit paymentItem bills first, then oldest open bills (by due date). Money not yet
 * applied stays as an account credit and is applied automatically to the next bill.
 */
import { clock, isoWithOffset } from "../clock.ts";
import { afterRollback, all, one, run, seqId } from "../db.ts";
import { openAttention } from "./attention.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { BILLING } from "../config.ts";
import { fmt, money, toMinor } from "../money.ts";
import { balances, billsOf, getAccount, mustAccount } from "./accounts.ts";
import { C, journal, ref } from "./common.ts";

export const unappliedOfPayment = (paymentId: string) => Number(one<any>(
  `SELECT p.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation WHERE source_type='payment' AND source_id=p.id AND reversed_at IS NULL),0)
          - COALESCE((SELECT SUM(amount_minor) FROM refund WHERE payment_id=p.id),0) AS u FROM payment p WHERE id=? AND status='succeeded'`, paymentId)?.u ?? 0);

export const unappliedOfCredit = (chargeId: string) => Number(one<any>(
  `SELECT -c.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation WHERE source_type='credit_note' AND source_id=c.id AND reversed_at IS NULL),0) AS u FROM charge c WHERE id=?`, chargeId)?.u ?? 0);

export interface Touched { bills: Set<string>; payments: Set<string> }

function insertAlloc(sourceType: "payment" | "credit_note", sourceId: string, billId: string, amount: number, accountId: string, t: Touched) {
  run("INSERT INTO allocation (source_type, source_id, bill_id, amount_minor, created, sim_created) VALUES (?,?,?,?,?,?)",
    sourceType, sourceId, billId, amount, new Date().toISOString(), clock.nowIso());
  journal(accountId, "ALLOCATION", `${sourceType === "payment" ? "Платёж" : "Кредит-нота"} ${sourceId} → счёт ${billId}: ${fmt(amount)}`, { book: "NONE", amount, refType: "CustomerBill", refId: billId });
  t.bills.add(billId);
  if (sourceType === "payment") t.payments.add(sourceId);
}

/** apply unapplied money of the account to its open bills */
export function allocate(accountId: string, explicit?: { paymentId: string; items: { billId: string; amountMinor?: number }[] }): Touched {
  const t: Touched = { bills: new Set(), payments: new Set() };
  const open = () => billsOf(accountId).filter((b) => b.outstanding > 0).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id.localeCompare(b.id));
  if (explicit) {
    for (const it of explicit.items) {
      const bill = open().find((b) => b.id === it.billId);
      if (!bill) continue;
      const amt = Math.min(it.amountMinor ?? bill.outstanding, bill.outstanding, unappliedOfPayment(explicit.paymentId));
      if (amt > 0) insertAlloc("payment", explicit.paymentId, bill.id, amt, accountId, t);
    }
  }
  const sources: { type: "payment" | "credit_note"; id: string; left: () => number }[] = [
    ...all<any>("SELECT id FROM charge WHERE account_id=? AND settlement='credit_note' ORDER BY created, id", accountId).map((r) => ({ type: "credit_note" as const, id: r.id, left: () => unappliedOfCredit(r.id) })),
    ...all<any>("SELECT id FROM payment WHERE account_id=? AND status='succeeded' ORDER BY created, id", accountId).map((r) => ({ type: "payment" as const, id: r.id, left: () => unappliedOfPayment(r.id) })),
  ];
  for (const s of sources) {
    let left = s.left();
    for (const b of open()) {
      if (left <= 0) break;
      const amt = Math.min(left, b.outstanding);
      insertAlloc(s.type, s.id, b.id, amt, accountId, t);
      left -= amt;
    }
  }
  return t;
}

/* ───────────── projections ───────────── */

export function paymentDoc(id: string) {
  const p = one<any>("SELECT * FROM payment WHERE id=?", id)!;
  const prev = repo.get(C.payment[0], C.payment[1], id) ?? {};
  const acc = getAccount(p.account_id)!;
  const allocs = all<any>("SELECT * FROM allocation WHERE source_type='payment' AND source_id=? AND reversed_at IS NULL ORDER BY id", id);
  return {
    ...prev,
    id, correlatorId: p.correlator_id ?? undefined,
    name: prev.name ?? `Платёж ${id}`,
    description: p.status === "reversed" ? `Платёж сторнирован банком: ${p.reversal_reason}` : p.description ?? prev.description,
    paymentDate: p.payment_date, status: p.status, statusDate: prev.statusDate ?? p.payment_date,
    account: ref(C.account, acc.id, prev.account?.name ?? acc.id, "BillingAccount"),
    amount: money(p.amount_minor), totalAmount: money(p.amount_minor),
    paymentMethod: prev.paymentMethod ?? { id: "PM-TEST", name: "Тестовый платёж (режим симуляции)", "@referredType": "PaymentMethod" },
    paymentItem: allocs.map((a) => ({ id: String(a.id), amount: money(a.amount_minor), totalAmount: money(a.amount_minor), item: ref(C.bill, a.bill_id, `Счёт ${a.bill_id}`, "CustomerBill") })),
    "@type": "Payment",
  };
}

export function syncPayments(ids: Iterable<string>) {
  for (const id of ids) repo.upsert(C.payment[0], C.payment[1], paymentDoc(id));
}

/* ───────────── commands ───────────── */

export interface PaymentInput { accountId: string; amountMinor: number; correlatorId?: string; description?: string; items?: { billId: string; amountMinor?: number }[]; method?: any;
  /** TMF676 channel (Kaspi, Halyk, cash desk…): correlatorId is unique within it (D-07) */ channel: string;
  /** time of the payment in the channel, local UTC+5 (test case 19); defaults to the arrival time */ paidAt: string;
  /** a payment matched later by the operator (D-10): the key is already held by the unidentified payment */ linked?: boolean }

/** TMF676 channel of a payment body */
export const channelOf = (body: any): string => String(body?.channel?.name ?? body?.channel?.id ?? body?.paymentMethod?.name ?? "unknown");

/**
 * D-07 / invariant 8: one channel + correlatorId is credited at most once. A repeat is refused (409) and goes to
 * reconciliation and the «Требует внимания» queue — those records survive the refusal.
 */
export function claimPaymentKey(inp: { channel: string; correlatorId?: string; amountMinor: number; accountId?: string }, paymentId: string) {
  if (!inp.correlatorId) return;
  const ex = one<any>("SELECT payment_id FROM payment_key WHERE channel=? AND correlator_id=?", inp.channel, inp.correlatorId);
  if (ex) {
    const accountId = inp.accountId && one("SELECT 1 FROM account WHERE id=?", inp.accountId) ? inp.accountId : null;
    afterRollback(() => {
      run("INSERT INTO payment_duplicate (channel, correlator_id, amount_minor, account_ref, original_payment, received) VALUES (?,?,?,?,?,?)", inp.channel, inp.correlatorId, inp.amountMinor, inp.accountId ?? null, ex.payment_id, clock.nowIso());
      openAttention(accountId, "DUPLICATE_PAYMENT", `${inp.channel}/${inp.correlatorId}`, `повтор платежа ${inp.channel}/${inp.correlatorId} на ${fmt(inp.amountMinor)} — не зачислен, в сверке (первый — ${ex.payment_id})`);
      journal(accountId, "RECONCILIATION", `Повтор платежа ${inp.channel}/${inp.correlatorId} ${fmt(inp.amountMinor)} — не зачислен, в сверку (первый — ${ex.payment_id})`, { refType: "Payment", refId: ex.payment_id });
    });
    throw new TmfError(409, `Платёж ${inp.channel}/${inp.correlatorId} уже зачислен (${ex.payment_id}); повтор не зачисляется и передан в сверку`, "Conflict", "DUPLICATE_PAYMENT");
  }
  run("INSERT INTO payment_key (channel, correlator_id, payment_id, created) VALUES (?,?,?,?)", inp.channel, inp.correlatorId, paymentId, clock.nowIso());
}

/** paymentDate from the channel → local time UTC+5 (ISO with offset) */
export function paidAtOf(body: any): string {
  const v = body?.paymentDate;
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return isoWithOffset(new Date(v));
  return clock.nowIso();
}

/** validates and posts a payment; returns the new payment id and the bills/payments touched by allocation */
export function postPayment(inp: PaymentInput): { id: string; touched: Touched } {
  const acc = mustAccount(inp.accountId);
  if (acc.payment_type === "prepaid")
    throw new TmfError(422, `Счёт ${acc.id} предоплатный: деньги зачисляются пополнением баланса (TMF654 topupBalance)`, "Unprocessable Entity", "PREPAID_ACCOUNT");
  if (!(inp.amountMinor > 0)) throw new TmfError(422, "Сумма платежа должна быть больше нуля", "Unprocessable Entity", "INVALID_AMOUNT");
  const id = seqId("PAY");
  if (!inp.linked) claimPaymentKey({ ...inp, accountId: acc.id }, id);
  const bills = billsOf(acc.id);
  let itemsTotal = 0;
  for (const it of inp.items ?? []) {
    const b = bills.find((x) => x.id === it.billId);
    if (!b) throw new TmfError(422, `Счёт '${it.billId}' не найден на лицевом счёте ${acc.id}`, "Unprocessable Entity", "BILL_NOT_FOUND");
    if (b.outstanding <= 0) throw new TmfError(422, `Счёт ${b.id} уже полностью оплачен`, "Unprocessable Entity", "BILL_SETTLED");
    if (it.amountMinor !== undefined && it.amountMinor <= 0) throw new TmfError(422, "Сумма по счёту в paymentItem должна быть больше нуля", "Unprocessable Entity", "INVALID_AMOUNT");
    itemsTotal += it.amountMinor ?? Math.min(b.outstanding, inp.amountMinor);
  }
  if (itemsTotal > inp.amountMinor) throw new TmfError(422, `Сумма paymentItem (${fmt(itemsTotal)}) больше суммы платежа (${fmt(inp.amountMinor)})`, "Unprocessable Entity", "ITEMS_EXCEED_TOTAL");
  const now = clock.nowIso();
  // the accounting date is paid_at from the channel; linked_at — when an unidentified payment was matched (D-10)
  run("INSERT INTO payment (id, account_id, amount_minor, method, correlator_id, description, status, payment_date, created, channel, paid_at, linked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    id, acc.id, inp.amountMinor, inp.method?.name ?? inp.channel ?? "test", inp.correlatorId ?? null, inp.description ?? null, "succeeded", inp.paidAt ?? now, new Date().toISOString(), inp.channel, inp.paidAt ?? now, inp.linked ? now : null);
  journal(acc.id, "PAYMENT", `Платёж ${id} на ${fmt(inp.amountMinor)} зачислен на ${acc.id}`, { book: "AR", amount: -inp.amountMinor, refType: "Payment", refId: id });
  const touched = allocate(acc.id, inp.items?.length ? { paymentId: id, items: inp.items } : undefined);
  touched.payments.add(id);
  const left = unappliedOfPayment(id);
  if (left > 0) journal(acc.id, "PAYMENT", `Остаток платежа ${id} ${fmt(left)} — аванс на лицевом счёте (будет зачтён в следующий счёт)`, { refType: "Payment", refId: id });
  return { id, touched };
}

export function parsePaymentBody(body: any): PaymentInput {
  const total = body.totalAmount ?? body.amount;
  if (!total || total.value === undefined) throw new TmfError(400, "totalAmount.value is required", "Bad Request", "INVALID_AMOUNT");
  if (total.unit && total.unit !== BILLING.currency) throw new TmfError(422, `Валюта ${total.unit} не поддерживается, используйте ${BILLING.currency}`, "Unprocessable Entity", "INVALID_CURRENCY");
  const amountMinor = toMinor(total.value, "totalAmount.value");
  if (body.amount?.value !== undefined && toMinor(body.amount.value, "amount.value") !== amountMinor)
    throw new TmfError(422, "amount и totalAmount должны совпадать (налог в платеже не выделяется)", "Unprocessable Entity", "AMOUNT_MISMATCH");
  const items = (body.paymentItem ?? []).map((it: any) => {
    if (!it?.item?.id) throw new TmfError(400, "paymentItem.item.id (CustomerBill id) is required", "Bad Request", "INVALID_ITEM");
    const v = it.amount?.value ?? it.totalAmount?.value;
    return { billId: String(it.item.id), amountMinor: v === undefined ? undefined : toMinor(v, "paymentItem.amount.value") };
  });
  return { accountId: String(body.account?.id ?? ""), amountMinor, correlatorId: body.correlatorId, description: body.description, items, method: body.paymentMethod, channel: channelOf(body), paidAt: paidAtOf(body) };
}

export function postRefund(body: any): string {
  const acc = mustAccount(String(body.account?.id ?? ""));
  const total = body.totalAmount ?? body.amount;
  if (total?.unit && total.unit !== BILLING.currency) throw new TmfError(422, `Валюта ${total.unit} не поддерживается`, "Unprocessable Entity", "INVALID_CURRENCY");
  const amountMinor = toMinor(total?.value, "totalAmount.value");
  if (amountMinor <= 0) throw new TmfError(422, "Сумма возврата должна быть больше нуля", "Unprocessable Entity", "INVALID_AMOUNT");
  let paymentId: string | undefined = body.payment?.id;
  if (paymentId) {
    if (!one("SELECT id FROM payment WHERE id=? AND account_id=?", paymentId, acc.id)) throw new TmfError(422, `Платёж ${paymentId} не найден на ${acc.id}`, "Unprocessable Entity", "PAYMENT_NOT_FOUND");
    if (unappliedOfPayment(paymentId) < amountMinor) throw new TmfError(422, `Вернуть можно только неразнесённый остаток платежа ${paymentId}: ${fmt(unappliedOfPayment(paymentId))}`, "Unprocessable Entity", "REFUND_EXCEEDS_CREDIT");
  } else {
    const cands = all<any>("SELECT id FROM payment WHERE account_id=? ORDER BY created DESC", acc.id).map((r) => r.id).filter((pid) => unappliedOfPayment(pid) >= amountMinor);
    if (!cands.length) throw new TmfError(422, `Аванс на счёте ${acc.id} (${fmt(balances(acc.id).unappliedPayments)}) меньше суммы возврата ${fmt(amountMinor)}`, "Unprocessable Entity", "REFUND_EXCEEDS_CREDIT");
    paymentId = cands[0];
  }
  const id = seqId("RFD");
  run("INSERT INTO refund (id, account_id, payment_id, amount_minor, status, created) VALUES (?,?,?,?,?,?)", id, acc.id, paymentId, amountMinor, "succeeded", clock.nowIso());
  journal(acc.id, "REFUND", `Возврат ${id} аванса ${fmt(amountMinor)} (платёж ${paymentId})`, { book: "AR", amount: amountMinor, refType: "Refund", refId: id });
  return id;
}
