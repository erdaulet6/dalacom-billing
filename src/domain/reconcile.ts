/**
 * Money reconciliation with the bank, and payment reversal.
 *  - reversal: the bank cancels a payment (chargeback/return). The payment is kept (status "reversed"), its allocations
 *    are marked reversed, the debt reopens and the dunning rule runs again — nothing is deleted.
 *  - reconciliation: a bank statement (bankRef, date, account, amount) is matched to TMF676 payments by correlatorId.
 *    "Bank confirmed 100, billing posted 99" → the missing line is shown and can be posted (idempotent by bankRef).
 */
import { clock, addDays } from "../clock.ts";
import { all, one, run, seqId } from "../db.ts";
import { TmfError } from "../engine/errors.ts";
import { actor } from "../actor.ts";
import { fmt } from "../money.ts";
import { getAccount, getCustomer, syncAccount } from "./accounts.ts";
import { evaluatePostpaid } from "./access.ts";
import { afterAllocation } from "./billing.ts";
import { journal } from "./common.ts";
import { allocate, postPayment } from "./payments.ts";
import { SPEC } from "../config.ts";

/** OPEN D-05: payment relink and reversal exist only behind feature flags, off by default (spec §6.6) */
function assertFlag(on: boolean, name: string) {
  if (!on) throw new TmfError(409, `${name} выключено: вопрос D-05 открыт (перепривязка и сторно платежа не решены). Включается параметром ${name}=true, только с причиной и записью в журнал`, "Conflict", "FEATURE_DISABLED_D05");
}

export function reversePayment(paymentId: string, reason: unknown) {
  assertFlag(SPEC.paymentReversal, "PAYMENT_REVERSAL");
  const p = one<any>("SELECT * FROM payment WHERE id=?", paymentId);
  if (!p) throw new TmfError(404, `Платёж ${paymentId} не найден`, "Not Found", "PAYMENT_NOT_FOUND");
  if (p.status === "reversed") throw new TmfError(409, `Платёж ${paymentId} уже сторнирован ${p.reversed_at}`, "Conflict", "ALREADY_REVERSED");
  const why = String(reason ?? "").trim();
  if (why.length < 5) throw new TmfError(422, "Укажите причину сторно (не короче 5 символов), например «возврат банком: оспорено держателем карты»", "Unprocessable Entity", "REASON_REQUIRED");
  if (one("SELECT 1 FROM refund WHERE payment_id=?", paymentId)) throw new TmfError(409, `По платежу ${paymentId} уже был возврат аванса — сторно невозможно`, "Conflict", "HAS_REFUND");
  const now = clock.nowIso();
  const allocs = all<any>("SELECT * FROM allocation WHERE source_type='payment' AND source_id=? AND reversed_at IS NULL", paymentId);
  run("UPDATE allocation SET reversed_at=? WHERE source_type='payment' AND source_id=? AND reversed_at IS NULL", now, paymentId);
  run("UPDATE payment SET status='reversed', reversed_at=?, reversal_reason=? WHERE id=?", now, why, paymentId);
  journal(p.account_id, "PAYMENT_REVERSED", `Сторно платежа ${paymentId} на ${fmt(p.amount_minor)}: «${why}». Отменено разнесение: ${allocs.map((a) => `${a.bill_id} ${fmt(a.amount_minor)}`).join(", ") || "—"}; задолженность восстановлена`, { book: "AR", amount: p.amount_minor, refType: "Payment", refId: paymentId });
  const t = allocate(p.account_id);   // other money of the account (advance, credit notes) may cover the reopened bills
  for (const a of allocs) t.bills.add(a.bill_id);
  t.payments.add(paymentId);
  afterAllocation(p.account_id, t);
  evaluatePostpaid(p.account_id);
  syncAccount(p.account_id);
  return { id: paymentId, status: "reversed", reopened: allocs.map((a) => ({ bill: a.bill_id, amountMinor: a.amount_minor })) };
}

/** PAYMENT_RELINK (D-05, flag): a payment credited to the wrong account is reversed there and posted to the right one */
export function relinkPayment(paymentId: string, accountId: string, reason: unknown) {
  assertFlag(SPEC.paymentRelink, "PAYMENT_RELINK");
  const p = one<any>("SELECT * FROM payment WHERE id=?", paymentId);
  if (!p) throw new TmfError(404, `Платёж ${paymentId} не найден`, "Not Found", "PAYMENT_NOT_FOUND");
  const target = getAccount(accountId);
  if (!target || target.payment_type !== "postpaid") throw new TmfError(422, `Лицевой счёт ${accountId} не найден или не постоплатный`, "Unprocessable Entity", "ACCOUNT_NOT_FOUND");
  const why = String(reason ?? "").trim();
  if (why.length < 5) throw new TmfError(422, "Укажите причину перепривязки (не короче 5 символов)", "Unprocessable Entity", "REASON_REQUIRED");
  const was = SPEC.paymentReversal;
  (SPEC as any).paymentReversal = true;
  try { reversePayment(paymentId, `перепривязка на ${accountId}: ${why}`); } finally { (SPEC as any).paymentReversal = was; }
  const posted = postPayment({ accountId, amountMinor: p.amount_minor, correlatorId: undefined, description: `Перепривязка платежа ${paymentId}: ${why}`, channel: p.channel ?? "unknown", paidAt: p.paid_at ?? p.payment_date, linked: true });
  journal(accountId, "PAYMENT", `PAYMENT_RELINK: платёж ${paymentId} (${fmt(p.amount_minor)}) перенесён с ${p.account_id} на ${accountId} как ${posted.id} — «${why}» (${actor().name})`, { refType: "Payment", refId: posted.id });
  afterAllocation(accountId, posted.touched);
  evaluatePostpaid(accountId, posted.id);
  return { from: p.account_id, to: accountId, reversed: paymentId, posted: posted.id };
}

export interface BankLineIn { bankRef: string; date: string; accountId?: string; payer?: string; amount: number }

export function importStatement(source: string, lines: BankLineIn[]) {
  if (!lines.length) throw new TmfError(422, "Выписка пустая", "Unprocessable Entity", "EMPTY_STATEMENT");
  const id = seqId("BST", 5);
  let total = 0;
  const dates = lines.map((l) => l.date).sort();
  run("INSERT INTO bank_statement (id, source, period_from, period_to, lines, amount_minor, created, created_by) VALUES (?,?,?,?,?,0,?,?)",
    id, source, dates[0], dates[dates.length - 1], lines.length, clock.nowIso(), actor().id);
  for (const l of lines) {
    const amount = Math.round(Number(l.amount) * 100);
    total += amount;
    const pay = one<any>("SELECT * FROM payment WHERE correlator_id=?", l.bankRef);
    let status: string, note: string | null = null;
    if (!pay) { status = "missing_in_billing"; note = "Банк подтвердил, в биллинге платежа нет"; }
    else if (pay.amount_minor !== amount || (l.accountId && pay.account_id !== l.accountId)) { status = "amount_mismatch"; note = `В биллинге ${fmt(pay.amount_minor)} на ${pay.account_id}`; }
    else status = "matched";
    run("INSERT INTO bank_line (statement_id, bank_ref, bank_date, account_id, payer, amount_minor, status, payment_id, note) VALUES (?,?,?,?,?,?,?,?,?)",
      id, l.bankRef, l.date, l.accountId ?? null, l.payer ?? null, amount, status, pay?.id ?? null, note);
  }
  run("UPDATE bank_statement SET amount_minor=? WHERE id=?", total, id);
  const v = statementView(id);
  journal(null, "RECONCILIATION", `Сверка ${id} (${source}): строк ${v.summary.lines}, совпало ${v.summary.matched}, нет в биллинге ${v.summary.missingInBilling}, расхождение суммы ${v.summary.mismatch}, нет в банке ${v.summary.missingInBank}`, { refType: "BankStatement", refId: id });
  return v;
}

/** demo statement: every payment with a bank reference in the period + one payment the billing never received */
export function demoStatement() {
  const to = clock.today(), from = addDays(to, -45);
  const nameOf = (accountId: string) => { const a = getAccount(accountId); return a ? getCustomer(a.customer_id)?.name ?? "" : ""; };
  const pays = all<any>("SELECT p.* FROM payment p WHERE correlator_id IS NOT NULL AND status='succeeded' AND substr(payment_date,1,10) BETWEEN ? AND ? ORDER BY payment_date", from, to).map((p) => ({ ...p, name: nameOf(p.account_id) }));
  const lines: BankLineIn[] = pays.map((p) => ({ bankRef: p.correlator_id, date: p.payment_date.slice(0, 10), accountId: p.account_id, payer: p.name, amount: p.amount_minor / 100 }));
  const t0 = one<any>("SELECT a.id FROM account a WHERE a.payment_type='postpaid' AND a.access_state='restricted' ORDER BY a.id LIMIT 1") ?? one<any>("SELECT a.id FROM account a WHERE a.payment_type='postpaid' ORDER BY a.id LIMIT 1");
  const target = t0 ? { id: t0.id, name: nameOf(t0.id) } : undefined;
  const ref = `KASPI-${to.replace(/-/g, "")}-${String(9000 + Number(one<any>("SELECT COUNT(*) n FROM bank_statement")!.n)).padStart(4, "0")}`;
  if (target) lines.push({ bankRef: ref, date: to, accountId: target.id, payer: target.name, amount: 5000 });
  return importStatement("Kaspi Bank · демо-выписка", lines);
}

export function statementView(id: string) {
  const st = one<any>("SELECT * FROM bank_statement WHERE id=?", id);
  if (!st) throw new TmfError(404, `Выписка ${id} не найдена`, "Not Found", "STATEMENT_NOT_FOUND");
  const lines = all<any>("SELECT * FROM bank_line WHERE statement_id=? ORDER BY bank_date, id", id);
  const refs = new Set(lines.map((l) => l.bank_ref));
  const missingInBank = all<any>("SELECT id, account_id, amount_minor, payment_date, correlator_id FROM payment WHERE status='succeeded' AND correlator_id IS NOT NULL AND substr(payment_date,1,10) BETWEEN ? AND ?", st.period_from, st.period_to)
    .filter((p) => !refs.has(p.correlator_id));
  const c = (s: string) => lines.filter((l) => l.status === s).length;
  return {
    statement: st, lines, missingInBank,
    summary: { lines: lines.length, amountMinor: st.amount_minor, matched: c("matched") + c("posted_now"), postedNow: c("posted_now"), missingInBilling: c("missing_in_billing"), mismatch: c("amount_mismatch"), missingInBank: missingInBank.length },
  };
}

export const statements = () => all<any>("SELECT * FROM bank_statement ORDER BY created DESC LIMIT 20");

/** mark a statement line as posted after the payment was registered (by its bankRef) */
export function markPosted(lineId: number, paymentId: string) {
  run("UPDATE bank_line SET status='posted_now', payment_id=?, note=? WHERE id=?", paymentId, `Проведён при сверке: ${paymentId}`, lineId);
  const l = one<any>("SELECT * FROM bank_line WHERE id=?", lineId)!;
  journal(l.account_id, "RECONCILIATION", `Сверка ${l.statement_id}: платёж ${l.bank_ref} на ${fmt(l.amount_minor)} найден в выписке и проведён (${paymentId})`, { refType: "Payment", refId: paymentId });
  return l;
}

export function accountName(id: string) { return getAccount(id)?.id; }
