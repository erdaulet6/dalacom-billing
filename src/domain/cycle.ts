/**
 * Prepaid (аванс) — billing specification v1.2.1 §6.1–6.3, §6.7, decisions D-03, D-04 (07.12.2026).
 *
 *  §6.1 billing day: anchor_day = activation day, the first debit on the activation day; next_charge_date = the anchor
 *       day of the next month, min(anchor_day, days in month); anchor_day is kept as the original number (31 → 28.02 → 31.03).
 *       The debit is always the full TARIFF_GROSS, no proration.
 *  §6.2 00:00 of the billing day: balance ≥ T → debit; otherwise mark "wait until 23:59", the mode is not touched, nothing is
 *       debited, there is no debt. A payment during that day debits at once, anchor_day unchanged. 23:59: still short →
 *       ask for MIN (INSUFFICIENT_FUNDS), minimal access counts from the next day.
 *  §6.3 after every payment while on MIN (or on the way to it): balance ≥ T → debit, anchor_day = today, ask for FULL (PAID);
 *       otherwise «до полного доступа не хватает X ₸». The days on minimal access are free.
 *  D-04 tariff change: from the next billing day; at once if this billing day's debit has not happened yet (payment during
 *       the day and the 23:59 check use the new price); on minimal access — on the return (debit at payment).
 *  §6.7 every debit (net of VAT) is split by days between calendar months; the rounding remainder goes to the last month.
 * Call inside tx().
 */
import { BILLING, SPEC } from "../config.ts";
import { addDays, clock, diffDays, periodOf } from "../clock.ts";
import { all, one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { divRound, fmt, includedTax, money } from "../money.ts";
import { availableBalance, dateOf, getAccount, mustAccount, neverPaid, productsOf, promoAlteration, syncAccount, charOf, setChars } from "./accounts.ts";
import { contractOf, mustOffering, OFFERING_PROFILE, priceOn, productDiscounts, promoOffMinor, productPriceOn, profileOf } from "./catalog.ts";
import { C, journal, ref } from "./common.ts";
import { notify } from "./notify.ts";
import { tryAutopay } from "./paymethods.ts";
import { syncBucket, walletDebitDoc } from "./prepaid.ts";
import { insertLines, syncChargeDocs } from "./billing.ts";
import { activeModeOrder, fullPending, minPending, modeOf, requestActivation, requestMode, tryPrepayActivation } from "./access.ts";
import { resolveAttention } from "./attention.ts";

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** the billing date of the month after `date`, keeping the anchor day (31 → 28.02 → 31.03) */
export function nextAnchored(date: string, anchor: number): string {
  let y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7)) + 1;
  if (m > 12) { m = 1; y++; }
  const d = Math.min(anchor, daysIn(y, m));
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export const cycleOf = (productId: string) => one<any>("SELECT * FROM prepaid_cycle WHERE product_id=?", productId);
export const liveProducts = (accountId: string) => productsOf(accountId).filter((p) => p.startDate && !["terminated", "cancelled"].includes(p.status) && (!p.terminationDate || dateOf(p.terminationDate)! > clock.today()));
/** the offering the next debit uses: the pending tariff (D-04) or the current one */
const offeringFor = (p: any) => cycleOf(p.id)?.pending_offering ?? p.productOffering.id;
/** TMF671 promotion on the product (TMF637 productPriceAlteration): the discount of its NEXT debit — the n-th month of the
 *  subscription counted by the debits made so far; none after the promotion's months (e.g. −50 % for debits 1–3) */
export function promoOff(p: any, grossMinor: number) {
  // paid months only: the free 1 Mbit/s (0 ₸) does not use up the promotion — it runs for the first 3 PAID debits
  const done = one<{ n: number }>("SELECT COUNT(*) AS n FROM charge WHERE product_id=? AND kind='recurring' AND amount_minor>0", p.id)?.n ?? 0;
  const d = productDiscounts(p, p.productOffering?.id).find((x) => done < x.months);
  return d ? { ...d, month: done + 1, offMinor: promoOffMinor(grossMinor, d.percentage) } : null;
}
/** the promotion still running on a product, for the cabinet: prepaid — by paid debits (promoOff); postpaid — by date,
 *  N full months from the tariff's start (billing.planLines) */
export function promoState(p: any, grossMinor: number, postpaid: boolean) {
  if (!postpaid) { const d = promoOff(p, grossMinor); return d ? { name: d.name, percentage: d.percentage, months: d.months, month: d.month, priceMinor: grossMinor - d.offMinor } : null; }
  const act = dateOf(p.startDate), today = clock.today();
  const d = productDiscounts(p, p.productOffering?.id).find((x) => x.promotionId);
  if (!d) return null;
  if (!act) return { name: d.name, percentage: d.percentage, months: d.months, month: 1, priceMinor: grossMinor - promoOffMinor(grossMinor, d.percentage) };
  let at = act, month = 1;
  while (month <= d.months) { const next = nextAnchored(at, Number(act.slice(8, 10))); if (today < next) break; at = next; month++; }
  return month <= d.months ? { name: d.name, percentage: d.percentage, months: d.months, month, priceMinor: grossMinor - promoOffMinor(grossMinor, d.percentage) } : null;
}
/** what the next debit takes: TARIFF_GROSS (net + VAT, half-up) minus a running promotion */
export const monthlyOf = (p: any, date: string) => { const g = productPriceOn(p, offeringFor(p), date)?.amountMinor ?? 0; return g - (promoOff(p, g)?.offMinor ?? 0); };
/** what full access costs for the next month: all live subscriptions of the account */
export const monthlyNeed = (accountId: string, date = clock.today()) => liveProducts(accountId).reduce((a, p) => a + monthlyOf(p, date), 0);

/** §6.1: activation confirmed — anchor_day = the activation day, next_charge_date = the activation date */
export function startCycle(productId: string, activationDate: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p || cycleOf(productId)) return;
  const acc = getAccount(p.billingAccount.id);
  if (acc?.payment_type !== "prepaid") return;
  // a free trial (ТВ+ 30 days): the first debit of the option is on the day the trial ends
  const trialEnd = p.productCharacteristic?.find((c: any) => c.name === "chargeFrom")?.value;
  const first = trialEnd && trialEnd > activationDate ? String(trialEnd) : activationDate;
  run("INSERT INTO prepaid_cycle (product_id, account_id, anchor_day, next_date, updated) VALUES (?,?,?,?,?)", productId, acc.id, Number(first.slice(8, 10)), first, clock.nowIso());
}

export type CycleOutcome = { accountId: string; type: "prepaid"; period: string; outcome: "debited" | "rejected" | "not_due" | "restricted" | "pending"; amountMinor?: number; walletOpId?: string; reason?: string };

/** D-04: the pending tariff becomes the product's tariff at the debit (TMF637 product modify + speed profile in OSS) */
function applyPendingTariff(p: any): any {
  const c = cycleOf(p.id);
  if (!c?.pending_offering || c.pending_offering === p.productOffering.id) return p;
  const o = mustOffering(c.pending_offering);
  const next = { ...p, name: o.name, productOffering: ref(C.offering, o.id, o.name), productCharacteristic: setChars(p.productCharacteristic, { tariffCode: o.id, bandwidthProfile: profileOf(o) }) };
  repo.upsert(C.product[0], C.product[1], next);
  run("UPDATE prepaid_cycle SET pending_offering=NULL WHERE product_id=?", p.id);
  journal(p.billingAccount.id, "TARIFF_CHANGE", `Смена тарифа применена при списании: «${p.name}» → «${o.name}» (D-04)`, { refType: "Product", refId: p.id });
  // the network gets the new speed the same day (TMF622 modify → OSS profile_change). On minimal access the line stays at 1 Mbit/s:
  // the return to full access then carries the tariff profile, which is already the new one.
  if (profileOf(o) !== charOf(p, "bandwidthProfile") && modeOf(getAccount(p.billingAccount.id)!) === "FULL") requestActivation(next, "profile_change", clock.today());
  return next;
}

/** debit one month ahead from today: Charge(RECURRING, [today, next − 1]) and the wallet CHARGE operation */
export function charge(accountId: string, p0: any, why: string): CycleOutcome {
  const today = clock.today();
  const p = applyPendingTariff(p0);
  const c = cycleOf(p.id)!;
  const price = productPriceOn(p, p.productOffering.id, today)!;
  const promo = promoOff(p, price.amountMinor);                    // TMF671: −50 % for the first 3 debits of a new connection
  const amount = price.amountMinor - (promo?.offMinor ?? 0);
  const bal = availableBalance(accountId);
  const to = nextAnchored(today, c.anchor_day);
  const days = diffDays(today, to);
  const acc = mustAccount(accountId);
  const gross = price.amountMinor;
  const ids = insertLines(acc, [{ kind: "recurring", productId: p.id, offeringId: p.productOffering.id, offeringName: p.productOffering?.name ?? p.name, popId: price.popId,
    version: price.version, unitMinor: gross, period: periodOf(today), start: today, end: addDays(to, -1), days, periodDays: days, amountMinor: gross, taxMinor: gross - price.netMinor,
    formula: `${fmt(gross)} (${fmt(price.netMinor)} без НДС + НДС ${fmt(gross - price.netMinor)}) × полный месяц ${today} — ${addDays(to, -1)} (${days} дн.), без пропорции; расчётный день ${c.anchor_day}-е${why}` },
    // the promotion is its own line (TMF678 AppliedCustomerBillingRate type discount), like on a postpaid bill
    ...(promo ? [{ kind: "discount" as const, productId: p.id, offeringId: p.productOffering.id, offeringName: p.productOffering?.name ?? p.name, popId: promo.popId, version: null,
      unitMinor: gross, period: periodOf(today), start: today, end: addDays(to, -1), days, periodDays: days, amountMinor: -promo.offMinor, taxMinor: -includedTax(promo.offMinor),
      formula: `${promo.name}: −${promo.percentage}% от ${fmt(gross)} = −${fmt(promo.offMinor)} (месяц ${promo.month} из ${promo.months}); к списанию ${fmt(amount)}` }] : [])], "wallet");
  const opId = seqId("DEB");
  run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, period, product_id, charge_id, reason, balance_after_minor, created, sim_created) VALUES (?,?,'period_debit',?,'completed',?,?,?,?,?,?,?)`,
    opId, accountId, amount, today, p.id, ids[0], `Абонплата «${p.name}» за ${today} — ${addDays(to, -1)}`, bal - amount, new Date().toISOString(), clock.nowIso());
  run("UPDATE prepaid_cycle SET next_date=?, pending_2359=0, unpaid_period=0, updated=? WHERE product_id=?", to, clock.nowIso(), p.id);
  journal(accountId, "PERIOD_DEBIT", `Списание ${fmt(amount)} за ${today} — ${addDays(to, -1)}${promo ? ` (акция ${promo.promotionId ?? ""}: −${promo.percentage}%, месяц ${promo.month} из ${promo.months})` : ""}${why}; баланс ${fmt(bal - amount)}; следующее ${to}`, { book: "WALLET", amount: -amount, refType: "AdjustBalance", refId: opId });
  syncChargeDocs(ids);
  repo.upsert(C.adjust[0], C.adjust[1], walletDebitDoc(opId));
  return { accountId, type: "prepaid", period: today, outcome: "debited", amountMinor: amount, walletOpId: opId };
}

function after(accountId: string) { syncBucket(accountId); syncAccount(accountId); }

/** activation confirmed: the first debit on the activation day; not enough → wait until 23:59 (reference model, activation) */
export function onPrepaidActivated(accountId: string, productId: string, date: string): CycleOutcome[] {
  startCycle(productId, date);
  const out = dueToday(accountId, " (первое списание при активации)");
  after(accountId);
  return out;
}

/** §6.2 at 00:00 (and at activation): debit every product due today; short → pending until 23:59, the mode is untouched */
function dueToday(accountId: string, why = ""): CycleOutcome[] {
  const acc = mustAccount(accountId);
  if (acc.payment_type !== "prepaid" || acc.status === "CLOSED") return [];
  const today = clock.today();
  const out: CycleOutcome[] = [];
  for (const p of liveProducts(accountId)) {
    if (!cycleOf(p.id)) startCycle(p.id, dateOf(p.startDate)!);
    const c = cycleOf(p.id);
    if (!c || c.next_date > today || c.unpaid_period || c.pending_2359) continue;
    if (modeOf(getAccount(accountId)!) !== "FULL") continue;
    const amount = monthlyOf(p, today);
    if (amount === 0) {                                                        // Welcome (0 ₸): nothing to debit, the cycle just moves on
      run("UPDATE prepaid_cycle SET next_date=?, updated=? WHERE product_id=?", nextAnchored(today, c.anchor_day), clock.nowIso(), p.id);
      continue;
    }
    let bal = availableBalance(accountId);
    if (bal < amount && tryAutopay(accountId, amount - bal, today)) bal = availableBalance(accountId);
    if (bal >= amount) { out.push(charge(accountId, p, why)); continue; }
    if (c.next_date < today) run("UPDATE prepaid_cycle SET next_date=? WHERE product_id=?", today, p.id);   // a missed day is caught up today
    run("UPDATE prepaid_cycle SET pending_2359=1, updated=? WHERE product_id=?", clock.nowIso(), p.id);
    const reason = `Расчётный день: на балансе ${fmt(bal)}, не хватает ${fmt(amount - bal)} — ждём до ${SPEC.prepaidRecheckTime}, режим не меняется`;
    journal(accountId, "DEBIT_REJECTED", reason, { book: "WALLET", refType: "Product", refId: p.id });
    out.push({ accountId, type: "prepaid", period: today, outcome: "pending", amountMinor: amount, reason });
  }
  return out;
}

/** 00:00 job for a prepaid account: debits due today + the reminder REMINDER_DAYS_BEFORE days before the billing day */
export function prepaidMidnight(accountId: string): CycleOutcome[] {
  const out = dueToday(accountId);
  const acc = getAccount(accountId)!;
  const today = clock.today();
  if (acc.status !== "CLOSED" && modeOf(acc) === "FULL") {
    for (const p of liveProducts(accountId)) {
      const c = cycleOf(p.id);
      if (!c || c.unpaid_period || addDays(today, SPEC.reminderDaysBefore) !== c.next_date) continue;
      const need = monthlyOf(p, c.next_date), bal = availableBalance(accountId);
      if (bal < need) notify(accountId, "low_balance", `remind:${p.id}:${c.next_date}`, `Через ${SPEC.reminderDaysBefore} дня спишется ${fmt(need)}, пополните на ${fmt(need - bal)}`);
    }
  }
  after(accountId);
  return out;
}

/** 23:59 job (PREPAID_RECHECK_TIME): still short → ask for MIN, minimal access from the next day (§6.2, invariant 9) */
export function prepaidRecheck(accountId: string): CycleOutcome[] {
  const acc = getAccount(accountId);
  if (!acc || acc.payment_type !== "prepaid" || acc.status === "CLOSED") return [];
  const today = clock.today();
  const out: CycleOutcome[] = [];
  for (const p of liveProducts(accountId)) {
    const c = cycleOf(p.id);
    if (!c?.pending_2359) continue;
    const amount = monthlyOf(p, today);
    if (availableBalance(accountId) >= amount) { out.push(charge(accountId, p, ` (проверка ${SPEC.prepaidRecheckTime} по новой цене)`)); continue; }
    const from = addDays(today, 1);
    run("UPDATE prepaid_cycle SET pending_2359=0, unpaid_period=1, min_planned=?, updated=? WHERE product_id=?", from, clock.nowIso(), p.id);
    const reason = `${SPEC.prepaidRecheckTime}: баланса не хватает и сейчас (${fmt(availableBalance(accountId))} из ${fmt(amount)}) — заказ на минимальный доступ с ${from}`;
    journal(accountId, "DEBIT_REJECTED", reason, { book: "WALLET", refType: "Product", refId: p.id });
    requestMode(accountId, "MIN", "INSUFFICIENT_FUNDS", reason);
    out.push({ accountId, type: "prepaid", period: today, outcome: "rejected", amountMinor: amount, reason });
  }
  after(accountId);
  return out;
}

/** the condition of the prepaid mode for the nightly recheck: MIN while the billing day passed unpaid, FULL while a period is paid */
export function prepaidNeededMode(accountId: string): "FULL" | "MIN" {
  const today = clock.today();
  const cycles = all<any>("SELECT * FROM prepaid_cycle WHERE account_id=?", accountId);
  if (cycles.some((c) => c.unpaid_period)) return "MIN";
  const paid = one("SELECT 1 FROM charge WHERE account_id=? AND settlement='wallet' AND kind='recurring' AND cover_start<=? AND cover_end>=?", accountId, today, today);
  return paid ? "FULL" : modeOf(getAccount(accountId)!);
}

/**
 * A payment was credited to the balance (§6.2 payment on the billing day, §6.3 return of full access).
 * The mode decisions use linked_at for a payment matched later (D-10) — this runs at the moment of crediting.
 */
export function afterTopup(accountId: string, topupId: string) {
  const acc = getAccount(accountId);
  if (!acc || acc.payment_type !== "prepaid" || acc.status === "CLOSED") return;
  tryPrepayActivation(accountId);   // a technically ready new line waiting for its first month (13.12)
  const today = clock.today();
  const prods = liveProducts(accountId);
  // §6.2: the 00:00 debit failed today — the payment debits at once, anchor_day unchanged
  const pend = prods.filter((p) => cycleOf(p.id)?.pending_2359);
  if (pend.length) {
    for (const p of pend) if (availableBalance(accountId) >= monthlyOf(p, today)) charge(accountId, p, " (платёж в расчётный день, без перехода)");
    if (!prods.some((p) => cycleOf(p.id)?.pending_2359)) { after(accountId); return; }
  }
  const unpaid = prods.some((p) => cycleOf(p.id)?.unpaid_period);
  const needReturn = modeOf(acc) === "MIN" || minPending(accountId) || unpaid;
  if (!needReturn) { after(accountId); return; }
  // products whose month is already paid (a previous payment debited it, the FULL order is on its way) are not debited again
  const owing = prods.filter((p) => { const c = cycleOf(p.id); return !c || c.unpaid_period || c.next_date <= today; });
  if (!owing.length) {
    if (modeOf(acc) === "MIN" && !fullPending(accountId) && !minPending(accountId))
      requestMode(accountId, "FULL", "PAID", "месяц уже оплачен — возврат полного доступа", { walletOpId: topupId });
    after(accountId);
    return;
  }
  const need = owing.reduce((a, p) => a + monthlyOf(p, today), 0);
  const bal = availableBalance(accountId);
  if (bal < need) {
    notify(accountId, "low_balance", `short:${topupId}`, `До полного доступа не хватает ${fmt(need - bal)}`);
    after(accountId);
    return;
  }
  // §6.3: debit one month ahead, the new billing day is today; days on minimal access are free
  const anchor = Number(today.slice(8, 10));
  for (const p of owing) {
    run("UPDATE prepaid_cycle SET anchor_day=?, next_date=?, updated=? WHERE product_id=?", anchor, today, clock.nowIso(), p.id);
    charge(accountId, p, " (возврат полного доступа, новый расчётный день)");
  }
  const now = getAccount(accountId)!;
  if (modeOf(now) === "FULL" && !minPending(accountId)) {
    run("UPDATE account SET retry_target=NULL WHERE id=?", accountId);
    run("UPDATE prepaid_cycle SET min_planned=NULL WHERE account_id=?", accountId);
    resolveAttention({ accountId, type: "MODE_ORDER_FAILED" }, "system", "абонент оплатил — условие перестало действовать");
    journal(accountId, "ACCESS_MODE", "Режим и так FULL (заказ на MIN не был выполнен) — заказ на FULL не нужен");
  } else {
    requestMode(accountId, "FULL", "PAID", `пополнение покрывает месяц: списано ${fmt(need)} на месяц вперёд, новый расчётный день — ${anchor}-е`, { walletOpId: topupId });
  }
  after(accountId);
}

/** from Welcome (0 ₸) to a paid tariff: nothing was debited, so the new tariff starts today — the month is debited at once,
 *  today becomes the billing day, OSS gets the new speed profile (TMF622 modify → profile_change) */
export function upgradeFromFree(productId: string, offeringId: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  const accountId = p.billingAccount.id;
  const today = clock.today();
  const now = productPriceOn(p, p.productOffering.id, today)?.amountMinor ?? 0;
  if (now !== 0) return prepaidTariffChange(productId, offeringId);
  const o = mustOffering(offeringId);
  const price = priceOn(offeringId, today, contractOf(p));
  if (!price || price.amountMinor <= 0) throw new TmfError(422, `У тарифа «${o.name}» нет платной цены`, "Unprocessable Entity", "NO_PRICE");
  const bal = availableBalance(accountId);
  if (bal < price.amountMinor) throw new TmfError(422, `Пополните баланс: не хватает ${fmt(price.amountMinor - bal)}`, "Unprocessable Entity", "INSUFFICIENT_BALANCE");
  run("UPDATE prepaid_cycle SET pending_offering=?, anchor_day=?, next_date=?, pending_2359=0, unpaid_period=0, updated=? WHERE product_id=?", offeringId, Number(today.slice(8, 10)), today, clock.nowIso(), productId);
  // the first paid tariff after the free 1 Mbit/s: the product's recurring price becomes the paid one, with the promotion
  // (TMF671 → TMF637 productPriceAlteration) when one runs — the debit right below is its first discounted month
  if (neverPaid(productId)) {
    const alt = promoAlteration(offeringId, today, price.amountMinor);
    const rc = { name: "Абонентская плата", priceType: "recurring", recurringChargePeriod: "month",
      price: { dutyFreeAmount: money(price.netMinor), taxIncludedAmount: money(price.amountMinor), taxRate: BILLING.vatRateBp / 100 },
      productOfferingPrice: ref(C.pop, price.popId, o.name), ...(alt ? { productPriceAlteration: [alt] } : {}) };
    repo.upsert(C.product[0], C.product[1], { ...p, productPrice: [...(p.productPrice ?? []).filter((x: any) => x.priceType !== "recurring"), rc] });
  }
  journal(accountId, "TARIFF_CHANGE", `Переход с бесплатного «${p.name}» на «${o.name}» (${fmt(price.amountMinor)}/мес) — сразу, расчётный день ${Number(today.slice(8, 10))}-е`, { refType: "Product", refId: productId });
  const out = charge(accountId, repo.get(C.product[0], C.product[1], productId), " (переход с Welcome на платный тариф)");   // OSS gets the profile there
  after(accountId);
  return { productId, offeringId, effective: "сразу", debit: out };
}

/** D-04, prepaid: the new tariff from the next billing day; at once when today's debit has not happened yet */
export function prepaidTariffChange(productId: string, offeringId: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  const accountId = p.billingAccount.id;
  const c = cycleOf(productId);
  const o = mustOffering(offeringId);
  run("UPDATE prepaid_cycle SET pending_offering=?, updated=? WHERE product_id=?", offeringId, clock.nowIso(), productId);
  const price = priceOn(offeringId, clock.today())!;
  const acc = getAccount(accountId)!;
  const when = c?.pending_2359 ? "сразу: списание за этот расчётный день ещё не прошло" : (modeOf(acc) === "MIN" || c?.unpaid_period || minPending(accountId)) ? "при возврате полного доступа (списание при оплате)" : `со следующего расчётного дня ${c?.next_date}`;
  journal(accountId, "TARIFF_CHANGE", `Смена тарифа «${p.name}» → «${o.name}» (${fmt(price.amountMinor)}/мес): ${when} (D-04)`, { refType: "Product", refId: productId });
  if (c?.pending_2359 && availableBalance(accountId) >= price.amountMinor) charge(accountId, p, " (тариф сменён в расчётный день до списания)");
  after(accountId);
  return { productId, offeringId, effective: when };
}

/** §6.7: every prepaid debit (net of VAT) split by days between calendar months; the remainder goes to the last month */
export function prepaidRevenue(period: string) {
  const start = `${period}-01`, end = addDays(nextAnchored(start, 1), -1);
  const rows = all<any>("SELECT * FROM charge WHERE settlement='wallet' AND kind='recurring' AND cover_start <= ? AND cover_end >= ?", end, start);
  const lines = rows.map((c) => {
    const net = c.amount_minor - c.tax_minor;
    const total = diffDays(c.cover_start, addDays(c.cover_end, 1));
    const parts: { month: string; days: number; minor: number }[] = [];
    let d = c.cover_start, acc = 0;
    while (d <= c.cover_end) {
      const mEnd = addDays(nextAnchored(`${d.slice(0, 7)}-01`, 1), -1);
      const segEnd = mEnd < c.cover_end ? mEnd : c.cover_end;
      const days = diffDays(d, addDays(segEnd, 1));
      const last = segEnd === c.cover_end;
      const minor = last ? net - acc : divRound(net * days, total, "half-up");
      acc += minor;
      parts.push({ month: d.slice(0, 7), days, minor });
      d = addDays(segEnd, 1);
    }
    const mine = parts.find((x) => x.month === period)!;
    return { charge: c.id, account: c.account_id, product: c.product_id, cover: `${c.cover_start} — ${c.cover_end}`, netMinor: net, days: mine.days, totalDays: total, revenueMinor: mine.minor, parts };
  });
  return { period, revenueMinor: lines.reduce((a, l) => a + l.revenueMinor, 0), lines };
}

/** compatibility for the billing run API: the 00:00 step of every prepaid account */
export function processPrepaid(accountId: string): CycleOutcome[] { return prepaidMidnight(accountId); }
