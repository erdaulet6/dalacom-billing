/**
 * Bill calculation (ODA TMFC031): recurring charges with proration and price versions, postpaid bills for
 * closed periods, prepaid period debits, adjustments with reason, on-demand bills.
 * Repeating any run is safe: unique indexes (charge_once, bill_once, wallet_debit_once) plus explicit checks.
 */
import { notify } from "./notify.ts";
import { nextAnchored, processPrepaid } from "./cycle.ts";
import { BILLING, SPEC } from "../config.ts";
import { addDays, clock, diffDays, localDateTime, periodDays, periodEnd, periodOf, periodStart, prevPeriod, isPeriod } from "../clock.ts";
import { all, one, run, seqId, nextCounter } from "../db.ts";
import { nextPeriod } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { divRound, fmt, includedTax, money, prorate, toMinor } from "../money.ts";
import { balances, dateOf, getAccount, getCustomer, mustAccount, productsOf, syncAccount, walletBalance, availableBalance, type Account } from "./accounts.ts";
import { contractOf, priceVersions, oneTimePrices, productDiscounts, promoOffMinor, versionsFor } from "./catalog.ts";
import { ADJUSTMENT_APPROVAL_MINOR } from "../config.ts";
import { actor, can, requirePermission } from "../actor.ts";
import { tx } from "../db.ts";
import { bus } from "../engine/events.ts";
import { C, journal, ref } from "./common.ts";
import { allocate, syncPayments, unappliedOfCredit } from "./payments.ts";
import { restore, restrict, evaluatePostpaid } from "./access.ts";
import { syncBucket, walletDebitDoc } from "./prepaid.ts";

/** the due date of a postpaid bill: BILLING.dueAfterDays after the bill date (13.01 → 22.01), on-cycle and off-cycle alike */
export function dueDateOf(billDate: string): string {
  return addDays(billDate, BILLING.dueAfterDays);
}

/**
 * Postpaid month from the connection day (user, 10.12.2026 — replaces «счёт 1-го за прошлый месяц»): connected 13.12 →
 * the month 13.12–12.01, the bill on 13.01 for it, payable by 22.01. The anchor day is kept like prepaid §6.1
 * (31 → 28.02 → 31.03). One account = one anchor: the first activation of the account (or post_start after a prepaid →
 * postpaid change, D-06 — the day after the paid advance month). A cycle is keyed by the calendar month it ENDS in
 * (charge.period / bill.period = the month of the bill): consecutive cycles end in consecutive months, so the key is unique;
 * a month can be closed as soon as it is over (every cycle ending in it is billed by the 1st of the next month), and an
 * account connected on the 1st keeps exactly the former calendar keys.
 */
export interface Cycle { key: string; start: string; end: string; days: number }
export function postAnchorDate(accountId: string): string | null {
  const acc = getAccount(accountId);
  if (!acc) return null;
  const acts = productsOf(accountId).filter((p) => p.startDate && p.status !== "cancelled").map((p) => dateOf(p.startDate)!).sort();
  if (!acts.length) return acc.post_start ?? null;
  return acc.post_start && acc.post_start > acts[0] ? acc.post_start : acts[0];
}
/** the cycle of an anchor that contains `date` (the first cycle for a date before the anchor) */
export function cycleAt(anchor: string, date: string): Cycle {
  const day = Number(anchor.slice(8, 10));
  for (let s = anchor; ;) {
    const n = nextAnchored(s, day);
    if (date < n) return { key: periodOf(addDays(n, -1)), start: s, end: addDays(n, -1), days: diffDays(s, n) };
    s = n;
  }
}
/** the cycle of an anchor that ends in the calendar month `period` (none for the anchor's own month when it is not the 1st) */
export function cycleEndingIn(anchor: string, period: string): Cycle | null {
  if (anchor > periodEnd(period)) return null;
  let c: Cycle | null = cycleAt(anchor, periodEnd(period));
  if (c.key !== period) c = c.start > anchor ? cycleAt(anchor, addDays(c.start, -1)) : null;
  return c && c.key === period ? c : null;
}
/** the postpaid cycle of an account that contains `date` */
export function postCycleOf(accountId: string, date = clock.today()): Cycle | null {
  const a = postAnchorDate(accountId);
  return a ? cycleAt(a, date) : null;
}
/** a calendar month as a cycle (kept for reports that still go by calendar months) */
export const calendarCycle = (period: string): Cycle => ({ key: period, start: periodStart(period), end: periodEnd(period), days: periodDays(period) });
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

/**
 * Days on minimal access of an account (blueprint №17: not charged). Taken from the FACT: confirmed OSS commands
 * restrict → restore; the restriction day counts as minimal, the day full access returns counts as full
 * (a same-day return gives 0 minimal days — test case 7).
 */
export const minimalDays = (accountId: string, from: string, to: string) => factDays(accountId, "restrict", "restore", from, to);
/** days on Hold (the subscriber paused the internet, hold.ts): not charged either — the user, 10.12: «10 дней Hold → платит за 20» */
export const holdDays = (accountId: string, from: string, to: string) => factDays(accountId, "hold", "unhold", from, to);
/** days between a confirmed `on` command and the confirmed `off` one: the `on` day counts, the `off` day does not */
function factDays(accountId: string, on: string, off: string, from: string, to: string): Set<string> {
  const ev = all<any>("SELECT action, substr(confirmed,1,10) d FROM oss_event WHERE account_id=? AND action IN (?,?) AND status='confirmed' ORDER BY confirmed, id", accountId, on, off);
  const out = new Set<string>();
  let since: string | null = null;
  const fill = (a: string, bEx: string) => { for (let d = a < from ? from : a; d < bEx && d <= to; d = addDays(d, 1)) out.add(d); };
  for (const e of ev) {
    if (e.action === on && since === null) since = e.d;
    else if (e.action === off && since !== null) { fill(since, e.d); since = null; }
  }
  if (since !== null) fill(since, addDays(to, 1));
  return out;
}

/** spec v1.2.1 §3: Charge.type = RECURRING only — no one-time fees and no discounts in the pilot billing (ONT is outside billing) */
const RECURRING_ONLY = true;
const vatOf = (netMinor: number) => divRound(netMinor * BILLING.vatRateBp, 10000, "half-up");

export interface Segment { productId: string; productName: string; offeringId: string; offeringName: string; popId: string; version: string; unitMinor: number; start: string; end: string; days: number; periodDays: number; amountMinor: number; taxMinor: number; formula: string }

/** recurring charge segments of a product in a postpaid cycle (split by price versions; a part of the cycle — by its days) */
export function chargeSegments(p: any, cyc: Cycle, opts: { notAfter?: string } = {}): Segment[] {
  const offeringId = p.productOffering?.id;
  if (!offeringId || !p.billingAccount?.id || ["cancelled", "aborted "].includes(p.status)) return [];
  const pS = cyc.start, pE = cyc.end, pd = cyc.days;
  if (!p.startDate) return [];                                    // not activated yet: nothing is due (TMFS005)
  const acc0 = getAccount(p.billingAccount.id);
  // D-06: after a prepaid → postpaid change the postpaid charges start the day after the paid period
  let start0 = acc0?.post_start && acc0.post_start > dateOf(p.startDate)! ? acc0.post_start : dateOf(p.startDate)!;
  // a free trial (ТВ+ 30 days): the option is charged from the characteristic chargeFrom
  const trialEnd = p.productCharacteristic?.find((c: any) => c.name === "chargeFrom")?.value;
  if (trialEnd && trialEnd > start0) start0 = String(trialEnd);
  const termEx = dateOf(p.terminationDate);
  const start = start0 > pS ? start0 : pS;
  let end = termEx ? addDays(termEx, -1) : pE;
  if (end > pE) end = pE;
  if (opts.notAfter && end > opts.notAfter) end = opts.notAfter;
  if (start > end) return [];
  const segs: Segment[] = [];
  let covered = 0;
  const minimal = minimalDays(p.billingAccount.id, start, end);
  const hold = holdDays(p.billingAccount.id, start, end);
  for (const v of versionsFor(p, offeringId)) {
    const s = v.from > start ? v.from : start;
    const e = v.to && v.to < end ? v.to : end;
    if (s > e) continue;
    const span = Math.round((Date.parse(e) - Date.parse(s)) / 86400000) + 1;
    covered += span;
    let off = 0, held = 0;
    for (let d = s; d <= e; d = addDays(d, 1)) if (hold.has(d)) held++; else if (minimal.has(d)) off++;
    off += held;
    const days = span - off;                                   // only days of FULL access are charged (spec §6.4, invariant 3)
    if (days <= 0) continue;
    // PRORATION_BASE = net (D-02): net = round_half_up(TARIFF_NET × full_days / days_of_the_cycle), vat = round_half_up(net × VAT), gross = net + vat
    const net = divRound(v.netMinor * days, pd, "half-up");
    const tax = vatOf(net);
    const amount = net + tax;
    segs.push({
      productId: p.id, productName: p.name, offeringId, offeringName: p.productOffering?.name ?? offeringId, popId: v.popId, version: v.version,
      unitMinor: v.amountMinor, start: s, end: e, days, periodDays: pd, amountMinor: amount, taxMinor: tax,
      formula: (days === pd ? `${fmt(v.netMinor)} без НДС × полный месяц ${dmy(s)} — ${dmy(e)} (${pd} дн.)` : `${fmt(v.netMinor)} без НДС × ${days}/${pd} дн. ${held ? "работы" : "полного доступа"} (${s} — ${e}) = ${fmt(net)}`)
        + ` + НДС ${BILLING.vatRateBp / 100}% ${fmt(tax)} = ${fmt(amount)}` + (off - held ? `; ${off - held} дн. минимального доступа не начисляются` : "") + (held ? `; ${held} дн. Hold не начисляются` : ""),
    });
  }
  const need = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  if (covered !== need) throw new TmfError(422, `Для тарифа ${offeringId} нет цены на часть периода ${start} — ${end}`, "Unprocessable Entity", "NO_PRICE");
  return segs;
}

export interface Line { kind: "recurring" | "onetime" | "discount"; productId: string; offeringId: string; offeringName: string; popId: string; version: string | null; unitMinor: number;
  period: string; start: string; end: string; days: number | null; periodDays: number | null; amountMinor: number; formula: string; reason?: string;
  /** VAT of the line: net × rate, half-up (D-02); when absent — the VAT contained in amountMinor */ taxMinor?: number }

const exists = (kind: string, productId: string, period: string, start: string, popId: string) =>
  kind === "onetime"
    ? one<any>("SELECT id FROM charge WHERE product_id=? AND pop_id=? AND kind='onetime'", productId, popId)
    : one<any>("SELECT id FROM charge WHERE product_id=? AND period=? AND cover_start=? AND pop_id=? AND kind=?", productId, period, start, popId, kind);

/** months between the activation period and a period (0 = activation month) */
const monthIndex = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));

/** charge lines still to be created for a product in a period: recurring segments, promotional discounts, one-time fees */
export function planLines(p: any, cyc: Cycle): Line[] {
  if (!p.startDate) return [];
  const period = cyc.key;
  const act = dateOf(p.startDate)!;
  const out: Line[] = [];
  const base = { productId: p.id, offeringId: p.productOffering.id, offeringName: p.productOffering?.name ?? p.productOffering.id };
  for (const seg of chargeSegments(p, cyc)) {
    if (seg.amountMinor > 0 && !exists("recurring", p.id, period, seg.start, seg.popId))   // 0 ₸ (Welcome): no charge line
      out.push({ ...base, kind: "recurring", popId: seg.popId, version: seg.version, unitMinor: seg.unitMinor, period, start: seg.start, end: seg.end, days: seg.days, periodDays: seg.periodDays, amountMinor: seg.amountMinor, taxMinor: seg.taxMinor, formula: seg.formula });
    const k = monthIndex(act.slice(0, 7), period);
    for (const disc of productDiscounts(p, base.offeringId)) {   // TMF671 promotions only where the product carries them
      // §3 keeps plain discounts out of the pilot; a TMF671 promotion of the tariff file («с учетам акции», 10.12.2026) is billed
      if (RECURRING_ONLY && !disc.promotionId) continue;
      if (exists("discount", p.id, period, seg.start, disc.popId)) continue;
      if (disc.promotionId) {
        // TMF671 promotion: N FULL months from the tariff's start (as the N paid debits of a prepaid account, user 10.12.2026):
        // activated 15.05 → 15.05–14.08; a calendar month the window covers in part gets the discount for its days only
        let until = act; for (let m = 0; m < disc.months; m++) until = nextAnchored(until, Number(act.slice(8, 10)));
        const from = seg.start > act ? seg.start : act, to = seg.end < addDays(until, -1) ? seg.end : addDays(until, -1);
        if (from > to || !seg.days) continue;
        const days = diffDays(from, to) + 1;
        const full = promoOffMinor(seg.amountMinor, disc.percentage);
        const amount = -(days >= seg.days ? full : Math.round(full * days / seg.days));
        if (!amount) continue;
        out.push({ ...base, kind: "discount", popId: disc.popId, version: null, unitMinor: seg.amountMinor, period, start: from, end: to, days, periodDays: seg.periodDays, amountMinor: amount,
          formula: `${disc.name}: −${disc.percentage}% от ${fmt(seg.amountMinor)}${days < seg.days ? ` × ${days}/${seg.days} дн.` : ""} = ${fmt(amount)} (акция ${act} — ${addDays(until, -1)})` });
        continue;
      }
      if (k >= disc.months) continue;
      const amount = -prorate(seg.amountMinor, disc.percentage, 100);
      out.push({ ...base, kind: "discount", popId: disc.popId, version: null, unitMinor: seg.amountMinor, period, start: seg.start, end: seg.end, days: seg.days, periodDays: seg.periodDays,
        amountMinor: amount, formula: `${disc.name}: −${disc.percentage}% от ${fmt(seg.amountMinor)} = ${fmt(amount)} (месяц ${k + 1} из ${disc.months})` });
    }
  }
  if (!RECURRING_ONLY && act <= cyc.end) {
    for (const f of oneTimePrices(base.offeringId)) {
      if (exists("onetime", p.id, period, act, f.popId)) continue;
      out.push({ ...base, kind: "onetime", popId: f.popId, version: null, unitMinor: f.amountMinor, period: periodOf(act), start: act, end: act, days: null, periodDays: null,
        amountMinor: f.amountMinor, formula: `${f.name}: ${fmt(f.amountMinor)} (разово, при активации ${act})` });
    }
  }
  return out;
}

export function insertLines(acc: Account, lines: Line[], settlement: "bill" | "wallet"): string[] {
  return lines.map((l) => {
    const ex = exists(l.kind, l.productId, l.period, l.start, l.popId);
    if (ex) return ex.id as string;
    const id = seqId("CHG");
    run(`INSERT INTO charge (id, account_id, product_id, offering_id, offering_name, pop_id, price_version, unit_price_minor, kind, period, cover_start, cover_end, days, period_days,
          amount_minor, tax_minor, tax_rate_bp, formula, settlement, created, sim_created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, acc.id, l.productId, l.offeringId, l.offeringName, l.popId, l.version, l.unitMinor, l.kind, l.period, l.start, l.end, l.days, l.periodDays,
      l.amountMinor, l.taxMinor ?? includedTax(l.amountMinor), BILLING.vatRateBp, l.formula, settlement, new Date().toISOString(), clock.nowIso());
    return id;
  });
}

export const isClosedPeriod = (period: string) => !!one("SELECT 1 FROM period_close WHERE period=?", period);

/* ───────────── projections ───────────── */

export function chargeDoc(id: string) {
  const c = one<any>("SELECT * FROM charge WHERE id=?", id)!;
  const acc = getAccount(c.account_id)!;
  const ch = (name: string, value: any) => ({ name, valueType: typeof value === "number" ? "number" : "string", value });
  const name = c.kind === "recurring"
    ? `Абонентская плата «${c.offering_name}» за ${c.settlement === "bill" && c.cover_start ? `${dmy(c.cover_start)} — ${dmy(c.cover_end)}` : c.period}${c.days !== c.period_days ? ` (${c.days} из ${c.period_days} дн.)` : ""}`
    : c.kind === "onetime" ? `Разовая плата «${c.offering_name}»: ${c.formula?.split(":")[0] ?? "подключение"}`
    : c.kind === "discount" ? `Скидка «${c.offering_name}» за ${c.settlement === "bill" && c.cover_start ? `${dmy(c.cover_start)} — ${dmy(c.cover_end)}` : c.period}`
    : `Корректировка к ${c.adjusts_charge_id}: ${c.reason}`;
  return {
    id, name, type: c.kind, date: c.sim_created, description: c.formula ?? c.reason,
    isBilled: c.bill_id != null || c.settlement !== "bill",
    ...(c.bill_id ? { bill: ref(C.bill, c.bill_id, undefined, "CustomerBill") } : {}),
    billingAccount: ref(C.account, acc.id, undefined, "BillingAccount"),
    ...(c.product_id ? { product: ref(C.product, c.product_id, c.offering_name ?? undefined, "Product") } : {}),
    ...(c.cover_start ? { periodCoverage: { startDateTime: localDateTime(c.cover_start), endDateTime: localDateTime(c.cover_end, "23:59:59") } } : {}),
    taxExcludedAmount: money(c.amount_minor - c.tax_minor), taxIncludedAmount: money(c.amount_minor),
    appliedTax: [{ taxCategory: BILLING.vatIsDemo ? "VAT (демо-ставка)" : "VAT", taxRate: c.tax_rate_bp / 100, taxAmount: money(c.tax_minor) }],
    characteristic: [
      ...(c.pop_id ? [ch("productOfferingPrice", c.pop_id), ch("priceVersion", c.price_version), ch("unitPrice", c.unit_price_minor / 100)] : []),
      ...(c.days ? [ch("days", c.days), ch("periodDays", c.period_days)] : []),
      ch("settlement", c.settlement),
      ...(c.adjusts_charge_id ? [ch("adjustsCharge", c.adjusts_charge_id), ch("reason", c.reason)] : []),
    ],
    "@type": "AppliedCustomerBillingRate",
  };
}
export const syncChargeDocs = (ids: Iterable<string>) => syncCharges(ids);
export function syncCharges(ids: Iterable<string>) { for (const id of ids) repo.upsert(C.acbr[0], C.acbr[1], chargeDoc(id)); }

export function computedBillState(b: any, paid: number): string {
  if (paid <= 0 && b.amount_minor > 0) return ["new", "onHold", "validated"].includes(b.state) ? b.state : "sent";
  return paid >= b.amount_minor ? "settled" : "partiallyPaid";
}

export function billDoc(id: string) {
  const b = one<any>("SELECT * FROM bill WHERE id=?", id)!;
  const acc = getAccount(b.account_id)!;
  const cust = getCustomer(acc.customer_id)!;
  const allocs = all<any>("SELECT * FROM allocation WHERE bill_id=? AND reversed_at IS NULL ORDER BY id", id);
  const paid = allocs.reduce((a, x) => a + x.amount_minor, 0);
  const prev = repo.get(C.bill[0], C.bill[1], id) ?? {};
  return {
    ...prev,
    id, billNo: id, category: "normal", runType: b.run_type,
    billDate: localDateTime(b.bill_date, "09:00:00"),
    billingPeriod: { startDateTime: localDateTime(b.period_start), endDateTime: localDateTime(b.period_end, "23:59:59") },
    paymentDueDate: localDateTime(b.due_date, "23:59:59"),
    amountDue: money(b.amount_minor), remainingAmount: money(b.amount_minor - paid),
    taxIncludedAmount: money(b.amount_minor), taxExcludedAmount: money(b.amount_minor - b.tax_minor),
    taxItem: [{ taxCategory: BILLING.vatIsDemo ? "VAT (демо-ставка)" : "VAT", taxRate: BILLING.vatRateBp / 100, taxAmount: money(b.tax_minor) }],
    state: b.state,
    billingAccount: ref(C.account, acc.id, `${acc.id} · ${cust.name}`, "BillingAccount"),
    relatedParty: [{ id: cust.id, name: cust.name, role: "customer", "@referredType": cust.kind === "organization" ? "Organization" : "Individual" }],
    appliedPayment: allocs.map((a) => ({
      appliedAmount: money(a.amount_minor),
      payment: a.source_type === "payment"
        ? ref(C.payment, a.source_id, `Платёж ${a.source_id}`, "Payment")
        : { id: a.source_id, href: `${ref(C.acbr, a.source_id).href}`, name: `Кредит-нота ${a.source_id}`, "@referredType": "AppliedCustomerBillingRate" },
    })),
    billDocument: [{ id: `DOC-${id}`, name: `Счёт ${id}`, mimeType: "text/html", url: `/dalacom/v1/bills/${id}/document`, "@referredType": "Document" }],
    "@type": "CustomerBill",
  };
}

/** recompute bill states from allocations and refresh projections */
export function syncBills(ids: Iterable<string>) {
  for (const id of ids) {
    const b = one<any>("SELECT * FROM bill WHERE id=?", id);
    if (!b) continue;
    const paid = Number(one<any>("SELECT COALESCE(SUM(amount_minor),0) s FROM allocation WHERE bill_id=? AND reversed_at IS NULL", id)!.s);
    const st = computedBillState(b, paid);
    if (st !== b.state) run("UPDATE bill SET state=? WHERE id=?", st, id);
    repo.upsert(C.bill[0], C.bill[1], billDoc(id));
  }
}

export function afterAllocation(accountId: string, t: { bills: Set<string>; payments: Set<string> }) {
  syncBills(t.bills);
  syncPayments(t.payments);
  syncAccount(accountId);
}

/* ───────────── postpaid ───────────── */

export type RunOutcome = { accountId: string; type: string; period: string; outcome: string; amountMinor?: number; billId?: string; walletOpId?: string; reason?: string; lines?: number };

export function issueBill(acc: Account, period: string, lineIds: string[], runType: "onCycle" | "offCycle", pS: string, pE: string, dueOverride?: string): string {
  const lines = all<any>(`SELECT * FROM charge WHERE id IN (${lineIds.map(() => "?").join(",")})`, ...lineIds);
  const total = lines.reduce((a, l) => a + l.amount_minor, 0);
  const tax = lines.reduce((a, l) => a + l.tax_minor, 0);
  const today = clock.today();
  const id = `INV-${(isPeriod(period) ? period : periodOf(today)).replace("-", "")}-${String(nextCounter("INV")).padStart(6, "0")}`;
  const due = dueOverride ?? dueDateOf(today);
  run(`INSERT INTO bill (id, account_id, period, period_start, period_end, bill_date, due_date, amount_minor, tax_minor, run_type, state, created)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, acc.id, period, pS, pE, today, due, total, tax, runType, total > 0 ? "sent" : "settled", new Date().toISOString());
  run(`UPDATE charge SET bill_id=? WHERE id IN (${lineIds.map(() => "?").join(",")})`, id, ...lineIds);
  journal(acc.id, "BILL_ISSUED", `Выставлен счёт ${id} за ${dmy(pS)} — ${dmy(pE)}: ${fmt(total)} (в т.ч. НДС ${fmt(tax)}), срок оплаты ${due}`, { book: "AR", amount: total, refType: "CustomerBill", refId: id });
  syncCharges(lineIds);
  if (total > 0) notify(acc.id, "bill_issued", `bill:${id}`, `Счёт ${id} за ${dmy(pS)} — ${dmy(pE)}: ${fmt(total)}. Оплатить до ${due} в приложении DALACOM или через Kaspi.`);
  const t = allocate(acc.id);
  t.bills.add(id);
  afterAllocation(acc.id, t);
  return id;
}

/** the last finished postpaid cycle of an account (its end before today), not later than the cycle ending in `upTo` */
export function lastFinishedCycle(accountId: string, upTo?: string): Cycle | null {
  const anchor = postAnchorDate(accountId);
  if (!anchor) return null;
  const today = clock.today();
  const prev = (c: Cycle) => (c.start > anchor ? cycleAt(anchor, addDays(c.start, -1)) : null);
  let c: Cycle | null = prev(cycleAt(anchor, today));
  while (c && upTo && c.key > upTo) c = prev(c);
  return c;
}

/**
 * Bill the finished postpaid cycles of an account (idempotent per account and cycle): one bill for the last finished cycle
 * (≤ the cycle ending in `upTo`, if given) that also takes any earlier unbilled lines (TMFS005 catch-up since activation).
 */
export function billPostpaid(accountId: string, upTo?: string, opts: { evaluate?: boolean } = {}): RunOutcome {
  const acc = mustAccount(accountId);
  if (acc.payment_type !== "postpaid") throw new TmfError(422, `${accountId} — предоплатный счёт`, "Unprocessable Entity", "NOT_POSTPAID");
  if (upTo && !isPeriod(upTo)) throw new TmfError(400, "Период должен быть в формате ГГГГ-ММ", "Bad Request", "INVALID_PERIOD");
  const anchor = postAnchorDate(accountId);
  if (upTo && anchor) {
    // an explicit month: the postpaid month ending in it must be over
    const c = cycleEndingIn(anchor, upTo);
    if (c && c.end >= clock.today()) throw new TmfError(422, `Расчётный месяц ${dmy(c.start)} — ${dmy(c.end)} ещё не закончился: счёт за него можно выставить с ${dmy(addDays(c.end, 1))}`, "Unprocessable Entity", "PERIOD_NOT_CLOSED");
  }
  const cyc = lastFinishedCycle(accountId, upTo);
  const base = { accountId, type: "postpaid", period: cyc?.key ?? upTo ?? periodOf(clock.today()) };
  if (!cyc && upTo && isClosedPeriod(upTo)) return { ...base, outcome: "closed", reason: `Период ${upTo} закрыт: новые счета за него не выставляются` };
  if (!anchor || !cyc) {
    const cur = anchor ? cycleAt(anchor, clock.today()) : null;
    return { ...base, outcome: "not_due", reason: cur ? `Расчётный месяц ${dmy(cur.start)} — ${dmy(cur.end)} ещё идёт: счёт за него будет выставлен ${dmy(addDays(cur.end, 1))}` : "Нет подключённых услуг — счёт не выставляется" };
  }
  const existing = one<any>("SELECT id, amount_minor FROM bill WHERE account_id=? AND period=?", accountId, cyc.key);
  if (existing) return { ...base, outcome: "already_billed", billId: existing.id, amountMinor: existing.amount_minor, reason: `Счёт ${existing.id} за ${dmy(cyc.start)} — ${dmy(cyc.end)} уже выставлен — повторный запуск ничего не меняет` };
  if (isClosedPeriod(cyc.key)) return { ...base, outcome: "closed", reason: `Период ${cyc.key} закрыт: новые счета за него не выставляются` };
  // TMFS005: the first bill covers the cycle from the activation date; catch up every cycle since the anchor
  for (const p of productsOf(accountId)) {
    if (!p.startDate) continue;
    for (let c = cycleAt(anchor, anchor); c.start <= cyc.start; c = cycleAt(anchor, addDays(c.end, 1))) insertLines(acc, planLines(p, c), "bill");
  }
  const lineIds = all<any>(`SELECT id FROM charge WHERE account_id=? AND settlement='bill' AND bill_id IS NULL AND (kind='adjustment' OR period<=?) ORDER BY period, cover_start, kind, created, id`, accountId, cyc.key).map((r) => r.id);
  const total = lineIds.length ? Number(one<any>(`SELECT COALESCE(SUM(amount_minor),0) s FROM charge WHERE id IN (${lineIds.map(() => "?").join(",")})`, ...lineIds)!.s) : 0;
  if (!lineIds.length || (total === 0 && !SPEC.issueZeroInvoice)) {
    // D-11: a 0 ₸ invoice (the whole month on minimal access or Hold) is not issued; the month is shown in the statement
    const active = productsOf(accountId).some((p) => p.startDate && dateOf(p.startDate)! <= cyc.end);
    if (active) journal(accountId, "STATEMENT", `Счёт за ${dmy(cyc.start)} — ${dmy(cyc.end)} на 0 ₸ не выставлен — месяц в выписке: дней полного доступа 0`, { book: "AR", amount: 0 });
    return { ...base, outcome: "no_charges", reason: `Счёт за ${dmy(cyc.start)} — ${dmy(cyc.end)} на 0 ₸ не выставлен — месяц в выписке` };
  }
  const billId = issueBill(acc, cyc.key, lineIds, "onCycle", cyc.start, cyc.end);
  if (opts.evaluate !== false) evaluatePostpaid(accountId);
  const b = one<any>("SELECT amount_minor FROM bill WHERE id=?", billId)!;
  return { ...base, outcome: "billed", billId, amountMinor: b.amount_minor, lines: lineIds.length };
}

/** TMF678 customerBillOnDemand: a finished unbilled cycle first, otherwise an off-cycle bill for pending adjustments */
export function billOnDemand(accountId: string): RunOutcome {
  const acc = mustAccount(accountId);
  if (acc.payment_type !== "postpaid") throw new TmfError(422, `${accountId} — предоплатный счёт: счета не выставляются, используется списание с баланса`, "Unprocessable Entity", "NOT_POSTPAID");
  const r = billPostpaid(accountId);
  if (r.outcome === "billed") return r;
  const lineIds = all<any>("SELECT id FROM charge WHERE account_id=? AND settlement='bill' AND bill_id IS NULL ORDER BY created, id", accountId).map((x) => x.id);
  if (!lineIds.length) return { accountId, type: "postpaid", period: r.period, outcome: "no_charges", reason: r.reason ?? "Нет невыставленных начислений" };
  const today = clock.today();
  const billId = issueBill(acc, `OD-${String(nextCounter("OD")).padStart(6, "0")}`, lineIds, "offCycle", today, today);
  evaluatePostpaid(accountId);
  return { accountId, type: "postpaid", period: "off-cycle", outcome: "billed", billId, amountMinor: one<any>("SELECT amount_minor FROM bill WHERE id=?", billId)!.amount_minor };
}

/* ───────────── prepaid ───────────── */

/** debit the current period for a prepaid account (idempotent per product and period) */
/** prepaid: debits on the billing day (blueprint №6–8) — see cycle.ts; kept for the run and the API */
export function debitPrepaid(accountId: string): RunOutcome[] {
  return processPrepaid(accountId).map((o) => ({ accountId, type: "prepaid", period: o.period, outcome: o.outcome === "restricted" ? "no_charges" : o.outcome, amountMinor: o.amountMinor, walletOpId: o.walletOpId, reason: o.reason }));
}

/* ───────────── cycle run ───────────── */

function runPeriods(opts: { postpaidPeriod?: string; prepaidPeriod?: string }) {
  const today = clock.today();
  // postpaid: the finished cycles that START in this month or earlier (default — every cycle finished by today)
  const postpaidPeriod = opts.postpaidPeriod ?? periodOf(today);
  const prepaidPeriod = opts.prepaidPeriod ?? periodOf(today);
  if (!isPeriod(postpaidPeriod) || !isPeriod(prepaidPeriod)) throw new TmfError(400, "Период должен быть в формате ГГГГ-ММ", "Bad Request", "INVALID_PERIOD");
  if (prepaidPeriod > periodOf(today)) throw new TmfError(422, `Предоплата списывается за текущий период (${periodOf(today)}), не за будущий`, "Unprocessable Entity", "INVALID_PERIOD");
  return { today, postpaidPeriod, prepaidPeriod, explicitPostpaid: !!opts.postpaidPeriod };
}

function runAccount(a: Account, pp: string | undefined, pr: string, single: boolean): RunOutcome[] {
  try {
    if (a.payment_type === "postpaid") return [billPostpaid(a.id, pp)];
    const r = debitPrepaid(a.id);
    return r.length ? r : [{ accountId: a.id, type: "prepaid", period: pr, outcome: "no_charges", reason: "Расчётный день ещё не наступил или нет активированных подписок" }];
  } catch (e: any) {
    if (single || !(e instanceof TmfError)) throw e;
    return [{ accountId: a.id, type: a.payment_type, period: a.payment_type === "postpaid" ? pp ?? pr : pr, outcome: "error", reason: e.message }];
  }
}

function summarize(results: RunOutcome[]) {
  const sum = (o: string) => results.filter((r) => r.outcome === o);
  return { billed: sum("billed").length, billedMinor: sum("billed").reduce((a, r) => a + (r.amountMinor ?? 0), 0), alreadyBilled: sum("already_billed").length,
    debited: sum("debited").length, debitedMinor: sum("debited").reduce((a, r) => a + (r.amountMinor ?? 0), 0), alreadyDebited: sum("already_debited").length,
    rejected: sum("rejected").length, noCharges: sum("no_charges").length, closed: sum("closed").length, errors: sum("error").length };
}

/** in-transaction run (seed script): all accounts in the caller's transaction */
export function billingRun(opts: { accountId?: string; postpaidPeriod?: string; prepaidPeriod?: string }) {
  const { today, postpaidPeriod, prepaidPeriod, explicitPostpaid } = runPeriods(opts);
  const accounts = opts.accountId ? [mustAccount(opts.accountId)] : all<Account>("SELECT * FROM account ORDER BY id");
  const results = accounts.flatMap((a) => runAccount(a, explicitPostpaid ? postpaidPeriod : undefined, prepaidPeriod, !!opts.accountId));
  const id = seqId("RUN", 5);
  run("INSERT INTO billing_run (id, started, sim_date, postpaid_period, prepaid_period, account_id, result, status, total, processed, finished, actor) VALUES (?,?,?,?,?,?,?,'done',?,?,?,?)",
    id, new Date().toISOString(), today, postpaidPeriod, prepaidPeriod, opts.accountId ?? null, JSON.stringify(results), accounts.length, accounts.length, new Date().toISOString(), actor().id);
  return { id, simDate: today, postpaidPeriod, prepaidPeriod, results, summary: summarize(results) };
}

/**
 * Mass billing run: ONE TRANSACTION PER ACCOUNT, progress persisted in billing_run.processed.
 * An interrupted run is safe to start again: every account step is idempotent (bill_once / wallet_debit_once).
 */
export async function startBillingRun(opts: { accountId?: string; postpaidPeriod?: string; prepaidPeriod?: string }, background = false) {
  const { today, postpaidPeriod, prepaidPeriod, explicitPostpaid } = runPeriods(opts);
  const accounts = opts.accountId ? [mustAccount(opts.accountId)] : all<Account>("SELECT * FROM account ORDER BY id");
  const id = await tx(() => {
    const rid = seqId("RUN", 5);
    run("INSERT INTO billing_run (id, started, sim_date, postpaid_period, prepaid_period, account_id, result, status, total, processed, actor) VALUES (?,?,?,?,?,?,'[]','running',?,0,?)",
      rid, new Date().toISOString(), today, postpaidPeriod, prepaidPeriod, opts.accountId ?? null, accounts.length, actor().id);
    return rid;
  });
  const work = async () => {
    const results: RunOutcome[] = [];
    let last = Date.now();
    for (let i = 0; i < accounts.length; i++) {
      const a = accounts[i];
      const r = await tx(() => {
        const out = runAccount(getAccount(a.id) ?? a, explicitPostpaid ? postpaidPeriod : undefined, prepaidPeriod, !!opts.accountId);
        if (i + 1 === accounts.length || (i + 1) % 25 === 0) run("UPDATE billing_run SET processed=? WHERE id=?", i + 1, id);
        return out;
      });
      results.push(...r);
      if (Date.now() - last > 250) {
        last = Date.now();
        bus.emit("progress", { runId: id, processed: i + 1, total: accounts.length });
        // a background run hands the event loop back between accounts, so the server keeps answering (progress, console, app)
        if (background) await new Promise((done) => setImmediate(done));
      }
    }
    await tx(() => run("UPDATE billing_run SET status='done', processed=?, finished=?, result=? WHERE id=?", accounts.length, new Date().toISOString(), JSON.stringify(results), id));
    bus.emit("progress", { runId: id, processed: accounts.length, total: accounts.length, done: true });
    return { id, simDate: today, postpaidPeriod, prepaidPeriod, status: "done", total: accounts.length, processed: accounts.length, results, summary: summarize(results) };
  };
  if (!background) return work();
  void work().catch(async (e) => { console.error("billing run", id, e); await tx(() => run("UPDATE billing_run SET status='failed', finished=? WHERE id=?", new Date().toISOString(), id)); });
  return { id, simDate: today, postpaidPeriod, prepaidPeriod, status: "running", total: accounts.length, processed: 0, results: [] as RunOutcome[], summary: summarize([]) };
}

export function runView(id: string) {
  const r = one<any>("SELECT * FROM billing_run WHERE id=?", id);
  if (!r) throw new TmfError(404, `Расчётный цикл ${id} не найден`, "Not Found", "RUN_NOT_FOUND");
  const results = JSON.parse(r.result) as RunOutcome[];
  const shown = results.length > 300 ? results.filter((x) => !["already_billed", "no_charges"].includes(x.outcome)).slice(0, 300) : results;
  return { id: r.id, simDate: r.sim_date, postpaidPeriod: r.postpaid_period, prepaidPeriod: r.prepaid_period, status: r.status, total: r.total, processed: r.processed,
    started: r.started, finished: r.finished, actor: r.actor, results: shown, resultsTotal: results.length, summary: summarize(results) };
}

/* ───────────── adjustments ───────────── */

/**
 * Adjustment of a charge line with a mandatory reason. Always a separate record linked to the original line;
 * the original line and issued bills are never modified.
 *  - credit (amount < 0) of a billed line   -> credit note, applied to that bill (then to other open bills)
 *  - credit/debit of an unbilled line         -> goes on the next bill
 *  - prepaid line                             -> returned to / debited from the prepaid balance
 */
export function adjustCharge(chargeId: string, amount: unknown, reason: unknown) {
  const orig = one<any>("SELECT * FROM charge WHERE id=?", chargeId);
  if (!orig) throw new TmfError(404, `Начисление ${chargeId} не найдено`, "Not Found", "CHARGE_NOT_FOUND");
  if (!["recurring", "onetime"].includes(orig.kind)) throw new TmfError(422, "Корректируется исходное начисление (абонплата или разовая плата), а не скидка или корректировка", "Unprocessable Entity", "INVALID_TARGET");
  const why = String(reason ?? "").trim();
  if (why.length < 5) throw new TmfError(422, "Укажите причину корректировки (не короче 5 символов)", "Unprocessable Entity", "REASON_REQUIRED");
  const amountMinor = toMinor(amount, "amount");
  if (amountMinor === 0) throw new TmfError(422, "Сумма корректировки не может быть нулевой", "Unprocessable Entity", "INVALID_AMOUNT");
  const prevAdj = Number(one<any>("SELECT COALESCE(SUM(amount_minor),0) s FROM charge WHERE adjusts_charge_id=?", chargeId)!.s);
  if (orig.amount_minor + prevAdj + amountMinor < 0)
    throw new TmfError(422, `Кредит больше остатка начисления: начислено ${fmt(orig.amount_minor)}, уже скорректировано ${fmt(prevAdj)}, можно уменьшить не более чем на ${fmt(orig.amount_minor + prevAdj)}`, "Unprocessable Entity", "ADJUSTMENT_EXCEEDS_CHARGE");
  const acc = getAccount(orig.account_id)!;
  let settlement: "bill" | "credit_note" | "wallet" = "bill";
  if (orig.settlement === "wallet") settlement = "wallet";
  else if (orig.bill_id && amountMinor < 0) settlement = "credit_note";
  if (settlement === "wallet" && amountMinor > 0 && availableBalance(acc.id) < amountMinor)
    throw new TmfError(422, `Недостаточно средств для доначисления: доступно ${fmt(availableBalance(acc.id))}`, "Unprocessable Entity", "INSUFFICIENT_FUNDS");
  const id = seqId("CHG");
  run(`INSERT INTO charge (id, account_id, product_id, offering_id, offering_name, pop_id, price_version, unit_price_minor, kind, period, cover_start, cover_end, days, period_days,
       amount_minor, tax_minor, tax_rate_bp, formula, settlement, adjusts_charge_id, reason, created, sim_created)
       VALUES (?,?,?,?,?,?,?,?,'adjustment',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, acc.id, orig.product_id, orig.offering_id, orig.offering_name, orig.pop_id, orig.price_version, orig.unit_price_minor, orig.period, orig.cover_start, orig.cover_end, null, null,
    amountMinor, includedTax(amountMinor), orig.tax_rate_bp, `Корректировка ${fmt(amountMinor)} к ${chargeId} (${fmt(orig.amount_minor)})`, settlement, chargeId, why, new Date().toISOString(), clock.nowIso());
  journal(acc.id, "ADJUSTMENT", `Корректировка ${id} к ${chargeId}: ${fmt(amountMinor)} — «${why}»${settlement === "credit_note" ? ` (кредит-нота к счёту ${orig.bill_id})` : settlement === "wallet" ? " (на предоплатный баланс)" : " (в следующий счёт)"}`, { book: settlement === "wallet" ? "WALLET" : "AR", amount: settlement === "wallet" ? -amountMinor : amountMinor, refType: "AppliedCustomerBillingRate", refId: id });
  syncCharges([id]);
  if (settlement === "credit_note") {
    const t = allocate(acc.id);
    afterAllocation(acc.id, t);
    evaluatePostpaid(acc.id);
  } else if (settlement === "wallet") {
    const opId = seqId("ADJ");
    const bal = walletBalance(acc.id);
    run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, period, product_id, charge_id, reason, balance_after_minor, created, sim_created)
         VALUES (?,?,?,?,'completed',?,?,?,?,?,?,?)`, opId, acc.id, amountMinor < 0 ? "adjust_credit" : "adjust_debit", Math.abs(amountMinor), orig.period, orig.product_id, id, why,
      bal - amountMinor, new Date().toISOString(), clock.nowIso());
    repo.upsert(C.adjust[0], C.adjust[1], walletDebitDoc(opId));
    syncBucket(acc.id);
  }
  syncAccount(acc.id);
  return { id, settlement, amountMinor, unappliedCredit: settlement === "credit_note" ? unappliedOfCredit(id) : 0, balances: balances(acc.id) };
}

/* ───────────── four-eyes approval and period close ───────────── */

/**
 * Adjustment through the operator UI/API: above ADJUSTMENT_APPROVAL_KZT a supervisor must approve
 * (requested_by ≠ decided_by). Smaller adjustments are posted at once; a supervisor posts directly.
 */
export function requestAdjustment(chargeId: string, amount: unknown, reason: unknown) {
  const orig = one<any>("SELECT * FROM charge WHERE id=?", chargeId);
  if (!orig) throw new TmfError(404, `Начисление ${chargeId} не найдено`, "Not Found", "CHARGE_NOT_FOUND");
  const amountMinor = toMinor(amount, "amount");
  const why = String(reason ?? "").trim();
  const who = actor();
  if (Math.abs(amountMinor) > ADJUSTMENT_APPROVAL_MINOR && !can("periodClose", who)) {
    if (why.length < 5) throw new TmfError(422, "Укажите причину корректировки (не короче 5 символов)", "Unprocessable Entity", "REASON_REQUIRED");
    const id = seqId("APR");
    run("INSERT INTO adjustment_request (id, charge_id, account_id, amount_minor, reason, requested_by, requested_at, status) VALUES (?,?,?,?,?,?,?,'pending')",
      id, chargeId, orig.account_id, amountMinor, why, who.id, clock.nowIso());
    journal(orig.account_id, "APPROVAL", `Корректировка ${fmt(amountMinor)} к ${chargeId} больше порога ${fmt(ADJUSTMENT_APPROVAL_MINOR)} — запрос ${id} ждёт согласования руководителя («${why}»)`, { refType: "AdjustmentRequest", refId: id });
    return { id, status: "pending_approval", requestId: id, amountMinor, thresholdMinor: ADJUSTMENT_APPROVAL_MINOR };
  }
  return { ...adjustCharge(chargeId, amount, reason), status: "posted" };
}

export function decideAdjustment(requestId: string, approve: boolean, note?: string) {
  const sup = requirePermission("periodClose", "Согласование корректировки");
  const r = one<any>("SELECT * FROM adjustment_request WHERE id=?", requestId);
  if (!r) throw new TmfError(404, `Запрос ${requestId} не найден`, "Not Found", "REQUEST_NOT_FOUND");
  if (r.status !== "pending") throw new TmfError(409, `Запрос ${requestId} уже ${r.status === "approved" ? "согласован" : "отклонён"}`, "Conflict", "ALREADY_DECIDED");
  if (r.requested_by === sup.id) throw new TmfError(403, "Согласовать собственный запрос нельзя (принцип четырёх глаз)", "Forbidden", "FOUR_EYES");
  let result: any;
  if (approve) result = adjustCharge(r.charge_id, r.amount_minor / 100, r.reason);
  run("UPDATE adjustment_request SET status=?, decided_by=?, decided_at=?, decision_note=?, result_charge_id=? WHERE id=?",
    approve ? "approved" : "rejected", sup.id, clock.nowIso(), note ?? null, result?.id ?? null, requestId);
  journal(r.account_id, "APPROVAL", `${sup.name} ${approve ? "согласовал" : "отклонил"} запрос ${requestId} (${fmt(r.amount_minor)} к ${r.charge_id})${note ? `: ${note}` : ""}${result ? ` → ${result.id}` : ""}`, { refType: "AdjustmentRequest", refId: requestId });
  return { id: requestId, status: approve ? "approved" : "rejected", result };
}

export function closePeriod(period: string, note?: string) {
  const sup = requirePermission("periodClose", "Закрытие периода");
  if (!isPeriod(period)) throw new TmfError(400, "Период: ГГГГ-ММ", "Bad Request", "INVALID_PERIOD");
  if (periodEnd(period) >= clock.today()) throw new TmfError(422, `Период ${period} ещё не закончился`, "Unprocessable Entity", "PERIOD_NOT_CLOSED");
  if (isClosedPeriod(period)) throw new TmfError(409, `Период ${period} уже закрыт`, "Conflict", "ALREADY_CLOSED");
  const unbilled = all<any>(`SELECT DISTINCT c.account_id AS id FROM charge c JOIN account a ON a.id=c.account_id
    WHERE a.payment_type='postpaid' AND c.period=? AND c.bill_id IS NULL AND c.settlement='bill' AND c.kind<>'adjustment'`, period).map((r) => r.id);
  // postpaid month from the connection day: every postpaid month ending in this calendar month must be billed (the 00:00 job
  // bills it the next day; a 0 ₸ month has no bill — nothing to wait for)
  for (const a of all<Account>("SELECT * FROM account WHERE payment_type='postpaid' AND status<>'CLOSED' ORDER BY id")) {
    const anchor = postAnchorDate(a.id);
    const c = anchor ? cycleEndingIn(anchor, period) : null;
    if (!c || one("SELECT 1 FROM bill WHERE account_id=? AND period=?", a.id, period)) continue;
    const due = productsOf(a.id).flatMap((p) => planLines(p, c)).reduce((x, l) => x + l.amountMinor, 0);
    if (due > 0) unbilled.push(a.id);
  }
  if (unbilled.length) throw new TmfError(409, `В периоде ${period} есть невыставленные начисления или незаконченные расчётные месяцы постоплаты: ${unbilled.slice(0, 5).join(", ")}${unbilled.length > 5 ? "…" : ""}. Сначала запустите расчётный цикл`, "Conflict", "UNBILLED_CHARGES");
  run("INSERT INTO period_close (period, closed_by, closed_at, note) VALUES (?,?,?,?)", period, sup.id, clock.nowIso(), note ?? null);
  const totals = one<any>("SELECT COUNT(*) n, COALESCE(SUM(amount_minor),0) s FROM bill WHERE period=?", period);
  journal(null, "PERIOD_CLOSE", `${sup.name} закрыл период ${period}: ${totals.n} счетов на ${fmt(totals.s)}. Новые счета и изменения с датой внутри периода запрещены; корректировки проводятся отдельными записями в открытом периоде`, { refType: "Period", refId: period });
  return { period, closedBy: sup.id, bills: totals.n, amountMinor: totals.s };
}
