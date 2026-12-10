/**
 * Account lifecycle operations of billing specification v1.2.1:
 *  §6.10 / D-06  change of the payment model — only with zero debt;
 *                prepaid → postpaid: postpaid charges from the day after the paid period, the balance goes into the first invoice;
 *                postpaid → prepaid — only through a payment: the request shows «К переходу: …»; a payment that brings the account
 *                to the sum on its date issues an offCycle invoice for the start of the current postpaid month…yesterday and settles it at once, the account turns
 *                prepaid, one month ahead is debited, anchor_day = the payment date; less → stays postpaid («не хватает Z ₸»);
 *                an unpaid request is dropped on the billing day of the postpaid month (question №30; the month runs from the
 *                connection day since 10.12.2026).
 *  §6.9          termination: charges up to the termination date, the account is closed, the prepaid balance is refunded
 *                (REFUND_UNUSED_DAYS — OPEN, D-09, a flag, off).
 *  №32           debt by ИИН for CRM (TMF666): a new contract only after the debt is paid.
 *  §6.11 / №38   TMF656 ServiceProblem from OSS — logged only (the threshold N is OPEN).
 * Call inside tx().
 */
import { SPEC } from "../config.ts";
import { addDays, clock, diffDays, periodEnd, periodOf } from "../clock.ts";
import { all, one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { divRound, fmt, money } from "../money.ts";
import { availableBalance, balances, dateOf, getAccount, getCustomer, mustAccount, productsOf, syncAccount, walletBalance } from "./accounts.ts";
import { activeModeOrder, modeOf, postpaidReturn } from "./access.ts";
import { afterAllocation, billPostpaid, chargeSegments, cycleAt, dueDateOf, insertLines, issueBill, minimalDays, postAnchorDate, postCycleOf, syncChargeDocs } from "./billing.ts";
import { C, journal, ref } from "./common.ts";
import { charge, liveProducts, monthlyNeed, nextAnchored } from "./cycle.ts";
import { notify } from "./notify.ts";
import { allocate, unappliedOfPayment } from "./payments.ts";
import { afterWalletChange, syncBucket } from "./prepaid.ts";

const vatOf = (net: number) => divRound(net * Math.round(SPEC.vatRate * 10000), 10000, "half-up");
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const debtOf = (accountId: string) => balances(accountId).outstanding;
const overpaymentOf = (accountId: string) => all<any>("SELECT id FROM payment WHERE account_id=? AND status='succeeded'", accountId).reduce((a, r) => a + unappliedOfPayment(r.id), 0);

/** the current postpaid month of the account (from the connection day); before activation — a month from today */
function cycleNow(accountId: string, today: string) {
  return postCycleOf(accountId, today) ?? cycleAt(today, today);
}

/** «Сумма к переходу» postpaid → prepaid on a date: accrued since the start of the postpaid month…yesterday + one month ahead − overpayment */
export function switchQuote(accountId: string, today = clock.today()) {
  const cyc = cycleNow(accountId, today);
  const st = cyc.start, last = addDays(today, -1);
  const n = cyc.days;
  let days = 0, net = 0;
  if (last >= st) {
    const minimal = minimalDays(accountId, st, last);
    days = diffDays(st, addDays(last, 1)) - [...minimal].length;
    for (const p of liveProducts(accountId)) {
      const v = chargeSegments(p, cyc, { notAfter: last });
      net += v.reduce((a, s) => a + (s.amountMinor - s.taxMinor), 0);
    }
  }
  const accrued = net + vatOf(net);
  // the advance month is still running (prepaid → postpaid → back before it ended): it is paid already, no month ahead is due
  const paidUntil = getAccount(accountId)?.post_start;
  const month = paidUntil && paidUntil > today ? 0 : monthlyNeed(accountId, today);
  const over = overpaymentOf(accountId);
  const total = Math.max(0, accrued + month - over);
  const label = last < st ? "текущий месяц — 0 дней" : st.slice(5, 7) === last.slice(5, 7) ? `${st.slice(8, 10)}–${dm(last)}` : `${dm(st)}–${dm(last)}`;
  return { accountId, date: today, from: st, to: last, fullDays: days, daysInMonth: n, accruedMinor: accrued, monthAheadMinor: month, overpaymentMinor: over, totalMinor: total, label };
}

/** D-06: request a change of the payment model (only at zero debt) */
export function changePaymentModel(accountId: string, model: "prepaid" | "postpaid") {
  const acc = mustAccount(accountId);
  if (acc.status === "CLOSED") throw new TmfError(409, `Лицевой счёт ${accountId} закрыт`, "Conflict", "ACCOUNT_CLOSED");
  if (!["prepaid", "postpaid"].includes(model)) throw new TmfError(400, "model: prepaid | postpaid", "Bad Request", "INVALID_MODEL");
  const debt = debtOf(accountId);
  if (debt > 0) {
    journal(accountId, "MODEL_CHANGE", `Смена модели отклонена: долг ${fmt(debt)} (только при нулевом долге, №21)`);
    throw new TmfError(409, `Смена модели расчётов — только при нулевом долге; долг ${fmt(debt)}`, "Conflict", "DEBT_EXISTS");
  }
  if (model === acc.payment_type) throw new TmfError(422, `Лицевой счёт уже ${model === "prepaid" ? "авансовый" : "постоплатный"}`, "Unprocessable Entity", "SAME_MODEL");
  if (model === "postpaid") return prepaidToPostpaid(accountId);
  // postpaid → prepaid: nothing is issued until the payment, only the sum is shown
  run("UPDATE account SET switch_request=? WHERE id=?", clock.nowIso(), accountId);
  const q = switchQuote(accountId);
  notify(accountId, "low_balance", `switch:${accountId}:${clock.nowIso()}`, `К переходу на аванс: начислено за ${q.label} — ${fmt(q.accruedMinor)} + месяц вперёд ${fmt(q.monthAheadMinor)}`
    + (q.overpaymentMinor ? ` − переплата ${fmt(q.overpaymentMinor)}` : "") + ` = ${fmt(q.totalMinor)}. Сумма на сегодня`);
  journal(accountId, "MODEL_CHANGE", `Заявка на переход постоплата → аванс: к оплате ${fmt(q.totalMinor)} на ${q.date}; счёт не выставляется до оплаты (D-06)`);
  if (q.totalMinor === 0) trySwitchOnPayment(accountId);
  syncAccount(accountId);
  return { accountId, requested: "prepaid", quote: switchQuote(accountId), model: getAccount(accountId)!.payment_type };
}

function prepaidToPostpaid(accountId: string) {
  const today = clock.today();
  const cycles = all<any>("SELECT * FROM prepaid_cycle WHERE account_id=?", accountId);
  const paidUntil = cycles.map((c) => c.next_date).sort()[0] ?? today;
  const bal = walletBalance(accountId);
  run("UPDATE account SET payment_type='postpaid', post_start=? WHERE id=?", paidUntil, accountId);
  run("DELETE FROM prepaid_cycle WHERE account_id=?", accountId);
  if (bal > 0) {
    // the rest of the balance becomes an advance on the postpaid account and is applied to the first invoice
    const op = seqId("ADJ");
    run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, reason, balance_after_minor, created, sim_created) VALUES (?,?,'adjust_debit',?,'completed',?,0,?,?)`,
      op, accountId, bal, "Перенос остатка аванса в постоплату (смена модели расчётов)", new Date().toISOString(), clock.nowIso());
    const pid = seqId("PAY");
    run("INSERT INTO payment (id, account_id, amount_minor, method, correlator_id, description, status, payment_date, created, channel, paid_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      pid, accountId, bal, "balance", null, `Остаток аванса ${fmt(bal)} — в первый постоплатный счёт`, "succeeded", clock.nowIso(), new Date().toISOString(), "BALANCE", clock.nowIso());
  }
  for (const p of productsOf(accountId)) repo.upsert(C.product[0], C.product[1], { ...p, productCharacteristic: (p.productCharacteristic ?? []).map((c: any) => c.name === "paymentType" ? { ...c, value: "postpaid" } : c) });
  journal(accountId, "MODEL_CHANGE", `Смена модели: аванс → постоплата; постоплатные начисления с ${paidUntil}; остаток ${fmt(bal)} — в первый счёт`);
  syncBucket(accountId);
  syncAccount(accountId);
  return { accountId, model: "postpaid", postpaidFrom: paidUntil, carriedMinor: bal };
}

/** a payment on a postpaid account with a pending request to switch to prepaid (D-06 steps 2–3) */
export function trySwitchOnPayment(accountId: string): boolean {
  const acc = getAccount(accountId)!;
  if (!acc.switch_request || acc.status === "CLOSED" || debtOf(accountId) > 0) return false;
  const today = clock.today();
  const q = switchQuote(accountId, today);
  if (q.totalMinor > 0) {
    notify(accountId, "low_balance", `switch-short:${accountId}:${clock.nowIso()}`, `Для перехода на аванс не хватает ${fmt(q.totalMinor)}`);
    return false;
  }
  if (q.accruedMinor > 0) {
    // offCycle invoice for the start of the postpaid month…yesterday, issued and settled at once from the money on the account
    const ids: string[] = [];
    const cyc = cycleNow(accountId, today);
    for (const p of liveProducts(accountId)) {
      const segs = chargeSegments(p, cyc, { notAfter: q.to });
      ids.push(...insertLines(acc, segs.map((s) => ({ kind: "recurring" as const, productId: p.id, offeringId: s.offeringId, offeringName: s.offeringName, popId: s.popId, version: s.version, unitMinor: s.unitMinor,
        period: cyc.key, start: s.start, end: s.end, days: s.days, periodDays: s.periodDays, amountMinor: s.amountMinor, taxMinor: s.taxMinor, formula: `${s.formula} (внеочередной счёт при переходе на аванс)` })), "bill"));
    }
    const billId = issueBill(acc, `${cyc.key}-OFF`, ids, "offCycle", q.from, q.to, today);
    journal(accountId, "MODEL_CHANGE", `Счёт (offCycle) ${billId} за ${q.label}: ${q.fullDays} дн. из ${q.daysInMonth}, ${fmt(q.accruedMinor)} — выставлен и сразу погашен`, { refType: "CustomerBill", refId: billId });
  }
  // the rest of the money moves to the prepaid balance (internal transfer, TMF654 TopupBalance)
  let moved = 0;
  for (const r of all<any>("SELECT id FROM payment WHERE account_id=? AND status='succeeded' ORDER BY created", accountId)) {
    const u = unappliedOfPayment(r.id);
    if (u <= 0) continue;
    run("INSERT INTO refund (id, account_id, payment_id, amount_minor, status, created) VALUES (?,?,?,?,?,?)", seqId("TRF"), accountId, r.id, u, "transferred", clock.nowIso());
    moved += u;
  }
  run("UPDATE account SET payment_type='prepaid', switch_request=NULL, post_start=NULL WHERE id=?", accountId);
  if (moved > 0) {
    const top = seqId("TOP");
    run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, reason, balance_after_minor, created, sim_created) VALUES (?,?,'topup',?,'completed',?,?,?,?)`,
      top, accountId, moved, "Перенос переплаты на баланс аванса (смена модели расчётов)", walletBalance(accountId) + moved, new Date().toISOString(), clock.nowIso());
  }
  // back to prepaid while the earlier advance month still runs: the cycle continues from its end, nothing is debited twice
  const paidUntil = acc.post_start && acc.post_start > today ? acc.post_start : null;
  const first = paidUntil ?? today;
  const anchor = Number(first.slice(8, 10));
  for (const p of liveProducts(accountId)) {
    run("DELETE FROM prepaid_cycle WHERE product_id=?", p.id);
    run("INSERT INTO prepaid_cycle (product_id, account_id, anchor_day, next_date, updated) VALUES (?,?,?,?,?)", p.id, accountId, anchor, first, clock.nowIso());
    repo.upsert(C.product[0], C.product[1], { ...p, productCharacteristic: (p.productCharacteristic ?? []).map((c: any) => c.name === "paymentType" ? { ...c, value: "prepaid" } : c) });
  }
  journal(accountId, "MODEL_CHANGE", `Смена модели: постоплата → аванс; расчётный день ${anchor} (${paidUntil ? `оплаченный месяц аванса идёт до ${addDays(paidUntil, -1)}, следующее списание ${paidUntil}` : "дата платежа"})`);
  if (!paidUntil) for (const p of liveProducts(accountId)) if (availableBalance(accountId) >= monthlyNeed(accountId, today)) charge(accountId, p, " (первое авансовое списание при переходе)");
  afterWalletChange(accountId);
  return true;
}

/** after a postpaid payment: allocation is done; the D-06 switch first, then the return of full access (D-08) */
export function afterPostpaidPayment(accountId: string, paymentId: string) {
  if (getAccount(accountId)?.switch_request && trySwitchOnPayment(accountId)) return;
  postpaidReturn(accountId, paymentId);
}

/** §6.9: termination on request — charges up to the date, the account is closed, the prepaid balance is refunded */
export function terminateAccount(accountId: string, reason = "расторжение по заявлению") {
  const acc = mustAccount(accountId);
  if (acc.status === "CLOSED") throw new TmfError(409, `Лицевой счёт ${accountId} уже закрыт ${acc.closed_at}`, "Conflict", "ACCOUNT_CLOSED");
  const today = clock.today();
  const live = liveProducts(accountId);
  let billId: string | undefined, refunded = 0;
  // the products end after today (terminationDate is exclusive)
  for (const p of productsOf(accountId).filter((x) => !["terminated", "cancelled"].includes(x.status)))
    repo.upsert(C.product[0], C.product[1], { ...p, status: p.startDate ? "terminated" : "cancelled", terminationDate: `${addDays(today, 1)}T00:00:00+05:00` });
  if (acc.payment_type === "postpaid" && postAnchorDate(accountId)) {
    // a finished month not billed yet (the 00:00 job has not run today) gets its own bill first
    billPostpaid(accountId, undefined, { evaluate: false });
    // the final bill: the current postpaid month from its start up to the termination date, by days (Hold doc FR-T-08)
    const cyc = postCycleOf(accountId, today)!;
    const ids: string[] = [];
    for (const p0 of live) {
      const p = repo.get(C.product[0], C.product[1], p0.id);
      const segs = chargeSegments({ ...p, status: "active" }, cyc, { notAfter: today });
      ids.push(...insertLines(acc, segs.map((s) => ({ kind: "recurring" as const, productId: p.id, offeringId: s.offeringId, offeringName: s.offeringName, popId: s.popId, version: s.version, unitMinor: s.unitMinor,
        period: cyc.key, start: s.start, end: s.end, days: s.days, periodDays: s.periodDays, amountMinor: s.amountMinor, taxMinor: s.taxMinor, formula: `${s.formula} (финальный расчёт по дату расторжения)` })), "bill"));
    }
    const total = ids.length ? Number(one<any>(`SELECT SUM(amount_minor) s FROM charge WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)!.s) : 0;
    if (total > 0) billId = issueBill(acc, `${cyc.key}-FIN`, ids, "offCycle", cyc.start, today, dueDateOf(today));
    syncChargeDocs(ids);
  } else {
    if (SPEC.refundUnusedDays) {
      // OPEN D-09 (flag on): the unused days of the current prepaid month return to the balance before the refund
      const c = one<any>("SELECT * FROM charge WHERE account_id=? AND settlement='wallet' AND kind='recurring' AND cover_start<=? AND cover_end>? ORDER BY cover_start DESC LIMIT 1", accountId, today, today);
      if (c) {
        const total = diffDays(c.cover_start, addDays(c.cover_end, 1)), unused = diffDays(today, c.cover_end);
        const back = divRound(c.amount_minor * unused, total, "half-up");
        if (back > 0) run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, reason, balance_after_minor, created, sim_created) VALUES (?,?,'adjust_credit',?,'completed',?,?,?,?)`,
          seqId("ADJ"), accountId, back, `Неиспользованные дни ${unused} из ${total} (REFUND_UNUSED_DAYS, D-09)`, walletBalance(accountId) + back, new Date().toISOString(), clock.nowIso());
      }
    }
    refunded = walletBalance(accountId);
    if (refunded > 0) {
      const id = seqId("RFB");
      run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, reason, balance_after_minor, created, sim_created) VALUES (?,?,'adjust_debit',?,'completed',?,0,?,?)`,
        seqId("ADJ"), accountId, refunded, `REFUND: возврат остатка аванса при расторжении (${id})`, new Date().toISOString(), clock.nowIso());
      run("INSERT INTO balance_refund (id, account_id, amount_minor, reason, created) VALUES (?,?,?,?,?)", id, accountId, refunded, reason, clock.nowIso());
      const cust = getCustomer(acc.customer_id)!;
      repo.upsert(C.refund[0], C.refund[1], { id, name: `Возврат остатка аванса ${accountId}`, description: `Возврат остатка аванса при расторжении — способ и срок возврата не заданы (открытый вопрос №6)`,
        status: "pending", refundDate: clock.nowIso(), amount: money(refunded), totalAmount: money(refunded), account: ref(C.account, accountId, accountId, "BillingAccount"),
        payer: { id: cust.id, name: cust.name, "@referredType": "Individual" }, "@type": "Refund" });
      journal(accountId, "REFUND", `Возврат остатка аванса ${fmt(refunded)} (Refund ${id}, TMF676)`, { book: "WALLET", amount: -refunded, refType: "Refund", refId: id });
    }
    run("DELETE FROM prepaid_cycle WHERE account_id=?", accountId);
  }
  run("UPDATE account SET status='CLOSED', closed_at=?, state='closed' WHERE id=?", clock.nowIso(), accountId);
  run("DELETE FROM access_mode_change WHERE account_id=? AND status='QUEUED'", accountId);
  const debt = debtOf(accountId);
  journal(accountId, "TERMINATION", `Расторжение (${reason}): ЛС закрыт; долг ${fmt(debt)}; ONT остаётся у абонента (в биллинге не отражается)`);
  if (acc.payment_type === "postpaid") afterAllocation(accountId, allocate(accountId));
  syncBucket(accountId);
  syncAccount(accountId);
  return { accountId, status: "CLOSED", finalBill: billId ?? null, refundedMinor: refunded, debtMinor: debt };
}

/** №32: debt by ИИН/БИН — the flag CRM asks before a new contract (TMF666) */
export function debtByIin(iin: string) {
  const accounts = all<any>("SELECT a.id, a.customer_id FROM account a").filter((a) => getCustomer(a.customer_id)?.iin === iin).map((a) => ({ id: a.id, debtMinor: debtOf(a.id) }));
  const debt = accounts.reduce((s, a) => s + a.debtMinor, 0);
  return { iin, debtMinor: debt, debt: fmt(debt), accounts: accounts.filter((a) => a.debtMinor > 0), contractAllowed: debt === 0 };
}

/** №19, №41: long minimal access — how many accounts and how long, frozen receivables */
export function longMinimalAccess() {
  const today = clock.today();
  const rows = all<any>("SELECT id, payment_type, min_start, access_since FROM account WHERE status='OPEN' AND access_state='restricted' ORDER BY id").map((a) => {
    const since = a.min_start ?? String(a.access_since ?? today).slice(0, 10);
    return { account: a.id, model: a.payment_type, since, days: Math.max(0, diffDays(since, today)), frozenDebtMinor: a.payment_type === "postpaid" ? debtOf(a.id) : 0, pendingOrder: !!activeModeOrder(a.id) };
  });
  return { today, accounts: rows.length, frozenDebtMinor: rows.reduce((s, r) => s + r.frozenDebtMinor, 0), rows };
}

/** §6.11: TMF656 ServiceProblem with the affected services — logged; no charges until OUTAGE_THRESHOLD_HOURS is decided */
export function logServiceProblem(body: any) {
  const sp = body?.event?.serviceProblem ?? body?.serviceProblem ?? body;
  const id = String(sp?.id ?? seqId("SPR"));
  const affected = (sp?.affectedService ?? []).map((s: any) => s.id).filter(Boolean);
  run("INSERT OR REPLACE INTO service_problem_log (id, received, body, affected) VALUES (?,?,?,?)", id, clock.nowIso(), JSON.stringify(body ?? {}), affected.join(","));
  journal(null, "SERVICE_PROBLEM", `TMF656 ServiceProblem ${id}: затронуто услуг ${affected.length}. Компенсация простоя не начисляется — порог N не задан (OUTAGE_THRESHOLD_HOURS, вопрос №19)`, { refType: "ServiceProblem", refId: id });
  return { id, affected, logged: true, compensation: "not applied: OUTAGE_THRESHOLD_HOURS is OPEN (question №19)" };
}

