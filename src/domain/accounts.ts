/**
 * Customers, billing accounts (TMF666 BillingAccount) and subscriptions (TMF637 Product).
 * Balances are always computed from the ledger tables; the TMF documents are projections.
 */
import { addDays, clock, localDate, localDateTime, isDate } from "../clock.ts";
import { all, nextCounter, one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { store } from "../engine/store.ts";
import { fmt, money } from "../money.ts";
import { isOption, isSellable, mustOffering, priceOn, oneTimePrices, discountPrices, OFFERING_PROFILE, profileOf, trialDaysOf, promotionFor, promotionOfPop, productPriceOn, promoOffMinor, termOf } from "./catalog.ts";
import { requestActivation } from "./access.ts";
import { BILLING, OSS } from "../config.ts";
import { C, journal, ref } from "./common.ts";
import { createCustomerRole, createParty, customerView, type CustomerView } from "./parties.ts";

export interface Account { id: string; customer_id: string; payment_type: "postpaid" | "prepaid"; state: string; access_state: "active" | "restricted"; access_reason: string | null; access_since: string | null; created: string;
  /** spec v1.2.1 §3 */ status: "OPEN" | "CLOSED"; closed_at: string | null; min_start: string | null; retry_target: "FULL" | "MIN" | null; mode_series: number; post_start: string | null; switch_request: string | null }
export type Customer = CustomerView;

export const getAccount = (id: string) => one<Account>("SELECT * FROM account WHERE id=?", id);
/** the customer (TMF629 Customer + TMF632 Individual/Organization) of a billing account */
export const getCustomer = (id: string) => customerView(id);
export function mustAccount(id: string | undefined, status = 422): Account {
  const a = id ? getAccount(id) : undefined;
  if (!a) throw new TmfError(status, `Лицевой счёт (BillingAccount) '${id}' не найден`, status === 404 ? "Not Found" : "Unprocessable Entity", "ACCOUNT_NOT_FOUND");
  return a;
}

export const dateOf = (dt?: string) => (dt ? localDate(new Date(dt)) : undefined);

/* ───────────────────────────── balances ───────────────────────────── */

export interface BillRow { id: string; account_id: string; period: string; period_start: string; period_end: string; bill_date: string; due_date: string; amount_minor: number; tax_minor: number; run_type: string; state: string; created: string; paid: number; outstanding: number; overdue: boolean }

export function billsOf(accountId: string, today = clock.today()): BillRow[] {
  return all<any>(`SELECT b.*, COALESCE((SELECT SUM(amount_minor) FROM allocation a WHERE a.bill_id=b.id AND a.reversed_at IS NULL),0) AS paid
                   FROM bill b WHERE account_id=? ORDER BY bill_date, id`, accountId)
    .map((b) => ({ ...b, paid: Number(b.paid), outstanding: b.amount_minor - Number(b.paid), overdue: b.amount_minor - Number(b.paid) > 0 && b.due_date < today }));
}

export function walletBalance(accountId: string): number {
  const r = one<any>(`SELECT COALESCE(SUM(CASE WHEN kind IN ('topup','adjust_credit') THEN amount_minor ELSE -amount_minor END),0) AS b
                      FROM wallet_op WHERE account_id=? AND status='completed'`, accountId);
  return Number(r?.b ?? 0);
}

export function reservedBalance(accountId: string): number {
  return Number(one<any>("SELECT COALESCE(SUM(amount_minor),0) AS r FROM reservation WHERE account_id=? AND status='completed'", accountId)?.r ?? 0);
}
/** prepaid money that can be spent: balance minus active reservations */
export function availableBalance(accountId: string): number { return walletBalance(accountId) - reservedBalance(accountId); }

export function balances(accountId: string, today = clock.today()) {
  const bills = billsOf(accountId, today);
  const s = (sql: string) => Number(one<any>(sql, accountId)?.s ?? 0);
  const payments = s("SELECT COALESCE(SUM(amount_minor),0) s FROM payment WHERE account_id=? AND status='succeeded'");
  const paymentAlloc = s("SELECT COALESCE(SUM(a.amount_minor),0) s FROM allocation a JOIN payment p ON a.source_type='payment' AND a.source_id=p.id WHERE p.account_id=? AND a.reversed_at IS NULL AND p.status='succeeded'");
  const refunds = s("SELECT COALESCE(SUM(amount_minor),0) s FROM refund WHERE account_id=?");
  const creditNotes = s("SELECT COALESCE(SUM(-amount_minor),0) s FROM charge WHERE account_id=? AND settlement='credit_note'");
  const creditAlloc = s("SELECT COALESCE(SUM(a.amount_minor),0) s FROM allocation a JOIN charge c ON a.source_type='credit_note' AND a.source_id=c.id WHERE c.account_id=? AND a.reversed_at IS NULL");
  const unbilled = s("SELECT COALESCE(SUM(amount_minor),0) s FROM charge WHERE account_id=? AND settlement='bill' AND bill_id IS NULL");
  const outstanding = bills.reduce((a, b) => a + b.outstanding, 0);
  const overdue = bills.filter((b) => b.overdue).reduce((a, b) => a + b.outstanding, 0);
  const unappliedPayments = payments - paymentAlloc - refunds;
  const unappliedCredit = creditNotes - creditAlloc;
  return {
    billed: bills.reduce((a, b) => a + b.amount_minor, 0),
    paid: payments,
    outstanding, overdue, unappliedPayments, unappliedCredit, unbilled,
    /** net debt: open bills minus money already received but not yet applied */
    debt: outstanding - unappliedPayments - unappliedCredit,
    wallet: walletBalance(accountId),
    reserved: reservedBalance(accountId),
    available: availableBalance(accountId),
    oldestOverdue: bills.find((b) => b.overdue),
  };
}

export function paymentStatus(acc: Account, b = balances(acc.id)) {
  if (acc.payment_type === "prepaid") return acc.access_state === "restricted" ? "insufficientFunds" : "prepaid";
  return b.overdue > 0 ? "overdue" : b.outstanding > 0 ? "due" : "paidUp";
}

/* ───────────────────────────── projections ───────────────────────────── */

export function accountDoc(acc: Account) {
  const cust = getCustomer(acc.customer_id)!;
  const b = balances(acc.id);
  const now = clock.nowUtc();
  const bal = (balanceType: string, minor: number) => ({ balanceType, amount: money(minor), validFor: { startDateTime: now } });
  const prev = repo.get(C.account[0], C.account[1], acc.id) ?? {};
  return {
    ...prev,
    id: acc.id,
    name: `${acc.id} · ${cust.name}`,
    accountType: acc.payment_type,
    description: acc.payment_type === "prepaid" ? "Предоплатный лицевой счёт" : "Постоплатный лицевой счёт",
    state: acc.access_state === "restricted" ? "suspended" : acc.state,
    paymentStatus: paymentStatus(acc, b),
    accountBalance: acc.payment_type === "prepaid"
      ? [bal("prepaidBalance", b.wallet)]
      : [bal("receivableBalance", b.outstanding), bal("overdueBalance", b.overdue), bal("unappliedPayments", b.unappliedPayments + b.unappliedCredit), bal("unbilledCharges", b.unbilled)],
    relatedParty: [{ ...ref(["TMF629", "/customer"] as const, cust.id, cust.name), role: "Customer", "@referredType": "Customer" }],
    contact: [{ contactType: "primary", contactName: cust.name, validFor: { startDateTime: acc.created }, contactMedium: [
      ...(cust.phone ? [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: cust.phone } }] : []),
      ...(cust.email ? [{ mediumType: "email", characteristic: { contactType: "email", emailAddress: cust.email } }] : []),
    ] }],
    lastModified: now,
    "@type": "BillingAccount",
  };
}

export function syncAccount(accountId: string) {
  const acc = getAccount(accountId);
  if (acc) repo.upsert(C.account[0], C.account[1], accountDoc(acc));
}

/* ───────────────────────────── create ───────────────────────────── */

/** TMF632 party + TMF629 Customer role (+ ledger link) */
export function createCustomer(c: { kind?: string; name: string; iin?: string; phone?: string; email?: string }, opts: { silent?: boolean } = {}): Customer {
  const party = createParty(c, opts);
  return getCustomer(createCustomerRole(party, opts))!;
}

export function newAccountId() { return `LS-${100000 + nextCounter("LS")}`; }

export function insertAccount(id: string, customerId: string, type: string): Account {
  if (type !== "postpaid" && type !== "prepaid") throw new TmfError(422, "Тип расчётов (accountType) должен быть 'postpaid' или 'prepaid'", "Unprocessable Entity", "INVALID_ACCOUNT_TYPE");
  run("INSERT INTO account (id, customer_id, payment_type, state, access_state, created) VALUES (?,?,?,?,?,?)", id, customerId, type, "active", "active", clock.nowIso());
  const cust = getCustomer(customerId)!;
  journal(id, "ACCOUNT_OPENED", `Открыт ${type === "prepaid" ? "предоплатный" : "постоплатный"} лицевой счёт ${id} для «${cust.name}»`, { refType: "BillingAccount", refId: id });
  return getAccount(id)!;
}

/* ───────────────────────────── products ───────────────────────────── */

export const charOf = (p: any, name: string): any => p?.productCharacteristic?.find((c: any) => c.name === name)?.value;
export const setChars = (chars: any[], values: Record<string, any>) => {
  const out = [...(chars ?? [])];
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const i = out.findIndex((c) => c.name === name);
    const c = { name, valueType: typeof value === "number" ? "number" : "string", value };
    if (i >= 0) out[i] = c; else out.push(c);
  }
  return out;
};

/** confirmed (actual) access of an account: the last CONFIRMED restrict/restore OSS command */
export function confirmedRestricted(accountId: string): boolean {
  const e = one<any>("SELECT action FROM oss_event WHERE account_id=? AND action IN ('restrict','restore') AND status='confirmed' ORDER BY created DESC, id DESC LIMIT 1", accountId);
  return e?.action === "restrict";
}

/** startDate is the CONFIRMED activation date; until then the product waits for activation (TMFS005) */
export function productDoc(p: { id: string; offeringId: string; accountId: string; requestedDate: string; startDate?: string; terminationDate?: string; status: string; relationship?: any[]; techOrderId?: string }) {
  const o = mustOffering(p.offeringId);
  const acc = getAccount(p.accountId)!;
  const cust = getCustomer(acc.customer_id)!;
  const ref0 = p.startDate ?? p.requestedDate;
  const price = priceOn(p.offeringId, ref0 > clock.today() ? ref0 : clock.today()) ?? priceOn(p.offeringId, ref0);
  const oneTime = oneTimePrices(p.offeringId);
  const discounts = discountPrices(p.offeringId).filter((d) => !promotionOfPop(d.popId));   // promotional ones go on the product only with the promotion (prepareConnect)
  return {
    id: p.id, name: o.name, description: `Подписка на тариф «${o.name}»`, isBundle: false, isCustomerVisible: true,
    orderDate: localDateTime(p.requestedDate),
    ...(p.startDate ? { startDate: localDateTime(p.startDate) } : {}),
    ...(p.terminationDate ? { terminationDate: localDateTime(p.terminationDate) } : {}),
    status: p.status,
    productOffering: ref(C.offering, o.id, o.name),
    billingAccount: ref(C.account, acc.id, `${acc.id} · ${cust.name}`, "BillingAccount"),
    relatedParty: [{ ...ref(["TMF629", "/customer"] as const, cust.id, cust.name), role: "Customer", "@referredType": "Customer" }],
    productCharacteristic: setChars([], {
      tariffCode: o.id, paymentType: acc.payment_type,
      bandwidthProfile: profileOf(o),
      requestedStartDate: p.requestedDate,
      activationState: p.startDate ? "active" : "awaitingActivation",
      activationDate: p.startDate,
      techOrderId: p.techOrderId,
      accessProfile: "full",
      accessMode: "full",
    }),
    productPrice: [
      ...(price ? [{ name: "Абонентская плата", priceType: "recurring", recurringChargePeriod: "month", price: { dutyFreeAmount: money(price.netMinor), taxIncludedAmount: money(price.amountMinor), taxRate: BILLING.vatRateBp / 100 }, productOfferingPrice: ref(C.pop, price.popId, `v${price.version}`) }] : []),
      ...oneTime.map((x) => ({ name: x.name, priceType: "oneTime", price: { taxIncludedAmount: money(x.amountMinor), taxRate: 0 }, productOfferingPrice: ref(C.pop, x.popId, x.name) })),
      ...discounts.map((x) => ({ name: x.name, priceType: "discount", description: `−${x.percentage}% на ${x.months} мес. с даты активации`, price: { percentage: x.percentage, taxRate: 0 }, productOfferingPrice: ref(C.pop, x.popId, x.name) })),
    ],
    ...(p.relationship?.length ? { productRelationship: p.relationship } : {}),
    "@type": "Product",
  };
}

export function productsOf(accountId: string): any[] {
  return repo.listByAccount(C.product[0], C.product[1], accountId);
}

/** status a product should have today: dates + CONFIRMED access (the billing decision alone does not suspend a product) */
export function desiredStatus(p: any, acc: Account | undefined, today = clock.today()): string {
  if (["cancelled", "aborted "].includes(p.status)) return p.status;
  const start = dateOf(p.startDate);
  const end = dateOf(p.terminationDate);
  if (end && end <= today) return "terminated";
  if (p.status === "terminated" && !end) return "terminated";
  // a closed account (§6.9 / disconnection): its products stay terminated — the ONT is free for the next tenant at once (doc S4/S5)
  if (acc?.status === "CLOSED" && p.status === "terminated") return "terminated";
  if (!start || start > today) return "pendingActive";
  // Hold (hold.ts): the line is blocked by the subscriber's request — TMF637 suspended from the confirmed block until the confirmed unblock
  if (acc && one("SELECT 1 FROM service_hold h JOIN oss_event e ON e.id=h.block_event AND e.status='confirmed' WHERE h.account_id=? AND h.status='active'", acc.id)) return "suspended";
  // blueprint №16: minimal access is a MODE of an active product (characteristic accessMode), not a suspension
  return "active";
}

export function syncProductStatuses(accountId?: string) {
  const prods = accountId ? productsOf(accountId) : repo.list(C.product[0], C.product[1]);
  for (const p of prods) {
    const acc = p.billingAccount?.id ? getAccount(p.billingAccount.id) : undefined;
    if (!acc) continue;
    const s = desiredStatus(p, acc);
    const restricted = confirmedRestricted(acc.id);
    const profile = !restricted ? (charOf(p, "bandwidthProfile") ?? "full") : OSS.limitedProfile;
    const chars = p.productCharacteristic?.some((c: any) => c.name === "accessProfile") ? setChars(p.productCharacteristic, { accessProfile: profile, accessMode: restricted ? "minimal" : "full" }) : p.productCharacteristic;
    if (s !== p.status || JSON.stringify(chars) !== JSON.stringify(p.productCharacteristic ?? [])) repo.upsert(C.product[0], C.product[1], { ...p, status: s, productCharacteristic: chars });
  }
}

/** 15.12: technical options are provided by fulfilment.ts (set at its load; no import cycle) */
export const optionHooks: { start: (productId: string, why: string) => void } = { start: () => undefined };

/** OSS confirmed the activation: charging starts on this date */
export function activateProduct(productId: string, date: string, commandId: string, by: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p || p.startDate) return;
  const next = { ...p, startDate: localDateTime(date), productCharacteristic: setChars(p.productCharacteristic, { activationState: "active", activationDate: date }) };
  next.status = desiredStatus(next, getAccount(p.billingAccount.id));
  repo.upsert(C.product[0], C.product[1], next);
  const planned = charOf(p, "requestedStartDate");
  // options ordered with the internet (ТВ+, SIM: productRelationship reliesOn) start together with it; a free trial moves their charging
  for (const k of productsOf(p.billingAccount.id).filter((x) => !x.startDate && !["cancelled", "terminated"].includes(x.status)
    && (x.productRelationship ?? []).some((r: any) => r.relationshipType === "reliesOn" && r.product?.id === productId))) {
    // 15.12: an option with a technical way (OSS, УТО и WFM, external service, mobile operator) is provided first — money only after success
    const fm = (repo.get(C.offering[0], C.offering[1], k.productOffering?.id ?? "")?.prodSpecCharValueUse ?? []).find((u: any) => u.name === "fulfilmentMode")?.productSpecCharacteristicValue?.[0]?.value;
    if (fm && fm !== "none") { optionHooks.start(k.id, `интернет «${p.name}» подключён ${date}`); continue; }
    const trial = trialDaysOf(k.productOffering.id);
    const kn = { ...k, startDate: localDateTime(date), productCharacteristic: setChars(k.productCharacteristic, { activationState: "active", activationDate: date, ...(trial ? { chargeFrom: addDays(date, trial) } : {}) }) };
    kn.status = desiredStatus(kn, getAccount(p.billingAccount.id));
    repo.upsert(C.product[0], C.product[1], kn);
    journal(p.billingAccount.id, "ACTIVATION", `«${k.name}» (${k.id}) подключена вместе с «${p.name}» с ${date}${trial ? `: ${trial} дней бесплатно, начисление с ${addDays(date, trial)}` : ""}`, { refType: "Product", refId: k.id });
  }
  journal(p.billingAccount.id, "ACTIVATION", `Активация «${p.name}» подтверждена (${by}, ${commandId}): начисление с ${date}${planned && planned !== date ? ` (план был ${planned})` : ""}`, { refType: "Product", refId: productId });
  syncAccount(p.billingAccount.id);
}

/** last date already charged (billed or debited) for a product */
export function lastChargedDate(productId: string): string | undefined {
  return one<any>("SELECT MAX(cover_end) AS d FROM charge WHERE product_id=? AND kind='recurring'", productId)?.d ?? undefined;
}

export function assertOpenDate(date: string, what: string) {
  const closed = one<any>("SELECT period FROM period_close WHERE period >= ? ORDER BY period LIMIT 1", date.slice(0, 7));
  if (closed && date.slice(0, 7) <= closed.period)
    throw new TmfError(409, `${what}: период ${closed.period} закрыт — изменения внутри закрытого периода запрещены`, "Conflict", "PERIOD_CLOSED");
}

/** validates a new subscription and builds the TMF637 document (no write) */
export function prepareConnect(accountId: string, offeringId: string, startDate: string, id = seqId("PRD"), techOrderId?: string) {
  const acc = mustAccount(accountId);
  const o = mustOffering(offeringId);
  if (!isSellable(o)) throw new TmfError(422, `Тариф «${o.name}» ${o.validFor?.endDateTime && o.lifecycleStatus === "Launched" ? `снят с продажи с ${dateOf(o.validFor.endDateTime)}` : `сейчас не продаётся (${o.lifecycleStatus})`}`, "Unprocessable Entity", "OFFERING_NOT_SELLABLE");
  if (isOption(o)) throw new TmfError(422, `«${o.name}» — опция: подключается к действующему тарифу, отдельно не заказывается`, "Unprocessable Entity", "OPTION_NEEDS_TARIFF");
  if (!isDate(startDate)) throw new TmfError(400, "Дата подключения должна быть в формате ГГГГ-ММ-ДД", "Bad Request", "INVALID_DATE");
  assertOpenDate(startDate, "Дата подключения");
  const price = priceOn(offeringId, startDate);
  if (!price) throw new TmfError(422, `У тарифа «${o.name}» нет цены, действующей на ${startDate}`, "Unprocessable Entity", "NO_PRICE");
  const active = productsOf(accountId).filter((p) => p.productOffering?.id === offeringId && !["terminated", "cancelled"].includes(p.status) && (!p.terminationDate || dateOf(p.terminationDate)! > startDate));
  if (active.length) throw new TmfError(409, `Тариф «${o.name}» уже подключён на счёте ${accountId} (${active[0].id})`, "Conflict", "ALREADY_SUBSCRIBED");
  if (techOrderId && !/^ORD-[A-Z0-9-]+$/i.test(techOrderId)) throw new TmfError(422, "Номер заказа техучёта: формат ORD-…", "Unprocessable Entity", "INVALID_TECH_ORDER");
  const doc: any = productDoc({ id, offeringId, accountId, requestedDate: startDate, status: "pendingActive", techOrderId: techOrderId?.toUpperCase() });
  // TMF671: a new connection made while a promotion runs gets its discount on the product (TMF637 productPriceAlteration);
  // a change between paid tariffs is not a new connection and gets none
  const promo = promotionFor(offeringId, startDate, termOf(o) ?? 0);
  const alt = promoAlteration(offeringId, startDate, price.amountMinor);
  const rc = doc.productPrice?.find((x: any) => x.priceType === "recurring");
  if (alt && rc) rc.productPriceAlteration = [alt];
  return { doc, o, price, acc, promo };
}

/** TMF637 PriceAlteration of the promotion a NEW paid tariff gets on this date (PROMO-001: −50 % for 3 paid months), or null.
 *  «New» = a new connection, or the first paid tariff after the free 1 Mbit/s (Welcome, ONT at home): the discount runs
 *  from the tariff's own start — the first paid month and the two after it (user, 10.12.2026). */
export function promoAlteration(offeringId: string, date: string, grossMinor: number) {
  const promo = promotionFor(offeringId, date, termOf(mustOffering(offeringId)) ?? 0);
  if (!promo) return null;
  const off = promoOffMinor(grossMinor, promo.percentage);
  return { name: promo.name, priceType: "discount", priority: 1, applicationDuration: promo.months, recurringChargePeriod: "month",
    description: `Акция ${promo.id}: −${promo.percentage}% к абонплате первые ${promo.months} оплаченных мес. — ${fmt(grossMinor - off)} вместо ${fmt(grossMinor)}`,
    price: { percentage: promo.percentage, taxIncludedAmount: money(-off), taxRate: BILLING.vatRateBp / 100 }, productOfferingPrice: ref(C.pop, promo.popId, promo.name), "@type": "PriceAlteration" };
}
/** the product has never been paid for: no recurring charge above 0 ₸ (the free 1 Mbit/s writes none) */
export const neverPaid = (productId: string) => !(one<{ n: number }>("SELECT COUNT(*) AS n FROM charge WHERE product_id=? AND kind='recurring' AND amount_minor>0", productId)?.n);

export function journalConnect(accountId: string, productId: string, o: any, price: { amountMinor: number; version: string }, startDate: string) {
  journal(accountId, "TARIFF_CONNECT", `Заказан тариф «${o.name}» с ${startDate} (${fmt(price.amountMinor)}/мес, версия цены ${price.version}), подписка ${productId} ждёт подтверждения активации от OSS`, { refType: "Product", refId: productId });
}

export function connectTariff(accountId: string, offeringId: string, startDate: string, techOrderId?: string) {
  const { doc, o, price } = prepareConnect(accountId, offeringId, startDate, undefined, techOrderId);
  repo.upsert(C.product[0], C.product[1], doc);
  journalConnect(accountId, doc.id, o, price, startDate);
  requestActivation(doc, "activate", startDate);
  syncAccount(accountId);
  return repo.get(C.product[0], C.product[1], doc.id);
}

/**
 * Tariff change from a date: the current product ends at effectiveDate (exclusive), a new product for the
 * new offering starts at effectiveDate once OSS applies the new speed profile. The month is charged in two prorated parts.
 */
export function changeTariff(productId: string, offeringId: string, effectiveDate: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p) throw new TmfError(404, `Подписка (Product) '${productId}' не найдена`, "Not Found", "PRODUCT_NOT_FOUND");
  const accountId = p.billingAccount?.id;
  const acc = mustAccount(accountId);
  if (!isDate(effectiveDate)) throw new TmfError(400, "Дата смены тарифа должна быть в формате ГГГГ-ММ-ДД", "Bad Request", "INVALID_DATE");
  assertOpenDate(effectiveDate, "Дата смены тарифа");
  if (["terminated", "cancelled"].includes(p.status)) throw new TmfError(409, `Подписка ${productId} уже закрыта`, "Conflict", "PRODUCT_CLOSED");
  if (!p.startDate) throw new TmfError(409, `Подписка ${productId} ещё не активирована`, "Conflict", "NOT_ACTIVATED");
  if (p.productOffering?.id === offeringId) throw new TmfError(422, "Новый тариф совпадает с текущим", "Unprocessable Entity", "SAME_OFFERING");
  const start = dateOf(p.startDate)!;
  if (effectiveDate <= start) throw new TmfError(422, `Дата смены должна быть позже начала подписки (${start})`, "Unprocessable Entity", "INVALID_DATE");
  const charged = lastChargedDate(productId);
  if (charged && effectiveDate <= charged)
    throw new TmfError(422, `Период по ${charged} уже ${acc.payment_type === "prepaid" ? "списан" : "выставлен"} по текущему тарифу. Выберите дату после ${charged} или оформите корректировку начисления.`, "Unprocessable Entity", "PERIOD_ALREADY_CHARGED");
  const end = dateOf(p.terminationDate);
  if (end && effectiveDate >= end) throw new TmfError(422, `Подписка заканчивается ${end}`, "Unprocessable Entity", "INVALID_DATE");
  const o = mustOffering(offeringId);
  if (!isSellable(o)) throw new TmfError(422, `Тариф «${o.name}» сейчас не продаётся`, "Unprocessable Entity", "OFFERING_NOT_SELLABLE");
  const price = priceOn(offeringId, effectiveDate);
  if (!price) throw new TmfError(422, `У тарифа «${o.name}» нет цены на ${effectiveDate}`, "Unprocessable Entity", "NO_PRICE");

  const old = { ...p, terminationDate: localDateTime(effectiveDate) };
  old.status = desiredStatus(old, acc);
  repo.upsert(C.product[0], C.product[1], old);
  const id = seqId("PRD");
  const doc = productDoc({ id, offeringId, accountId: acc.id, requestedDate: effectiveDate, status: "pendingActive", techOrderId: charOf(p, "techOrderId"),
    relationship: [{ relationshipType: "replaces", product: ref(C.product, productId, p.name) }] });
  // from the free 1 Mbit/s to the first paid tariff — that is the paid connection, the promotion applies; paid → paid gets none
  const wasFree = (productPriceOn(p, p.productOffering?.id, effectiveDate)?.amountMinor ?? 0) === 0 && neverPaid(productId);
  const alt = wasFree ? promoAlteration(offeringId, effectiveDate, price.amountMinor) : null;
  const rc = (doc as any).productPrice?.find((x: any) => x.priceType === "recurring");
  if (alt && rc) rc.productPriceAlteration = [alt];
  repo.upsert(C.product[0], C.product[1], doc);
  requestActivation(doc, "profile_change", effectiveDate);
  journal(acc.id, "TARIFF_CHANGE", `Смена тарифа «${p.name}» → «${o.name}» с ${effectiveDate}: ${productId} действует по ${addDays(effectiveDate, -1)}, ${id} — с ${effectiveDate} (${fmt(price.amountMinor)}/мес) после смены профиля в OSS`, { refType: "Product", refId: id });
  syncAccount(acc.id);
  return { closed: repo.get(C.product[0], C.product[1], productId), opened: repo.get(C.product[0], C.product[1], id) };
}

export function deleteAccountRow(id: string) {
  run("DELETE FROM account WHERE id=?", id);
  store.delete(C.account[0], C.account[1], "", id);
}

/** blueprint №32: a new contract for an ИИН/БИН with an unpaid debt is refused until the debt is paid (test case 15) */
export function assertNoDebtByIin(iin: string | null | undefined) {
  if (!iin) return;
  const debts = all<any>("SELECT id FROM customer").map((r) => getCustomer(r.id)).filter((c) => c?.iin === iin)
    .flatMap((c) => all<any>("SELECT id FROM account WHERE customer_id=?", c!.id)).map((a) => ({ id: a.id, debt: balances(a.id).outstanding })).filter((x) => x.debt > 0);
  if (debts.length) throw new TmfError(409, `По ИИН/БИН ${iin} есть непогашенный долг ${fmt(debts.reduce((a, x) => a + x.debt, 0))} (${debts.map((x) => x.id).join(", ")}): договор и подключение — после погашения`, "Conflict", "DEBT_EXISTS");
}
