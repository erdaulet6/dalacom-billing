/**
 * Tariffs = TMF620 ProductOffering with recurring ProductOfferingPrice (POP) versions.
 * A POP carries `version` and `validFor`; the price applicable on a day is the POP whose validFor covers it.
 * Charges freeze the POP id, version and amount, so a later price change never alters issued bills.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { BILLING } from "../config.ts";
import { addDays, clock, localDate, localDateTime } from "../clock.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { one } from "../db.ts";
import { includedTax, money, toMinor, fmt, withVat } from "../money.ts";
import { C, journal, ref } from "./common.ts";
import { actor } from "../actor.ts";
import { approvalOf, creatorOf } from "./offeringLifecycle.ts";

/** speed profile in the DALACOM tech-accounting catalog (service_profiles) for each tariff */
export const OFFERING_PROFILE: Record<string, string> = {
  // сетка «2026 BSS v1»: профиль по скорости; BB-200 — новый профиль для 200 Мбит/с (завести в каталоге OSS / техучёта)
  "NET-1": "WELCOME-1M",
};

/** amountMinor = the monthly sum the customer pays (net + VAT); netMinor = the catalog price without VAT */
export interface PriceVersion { popId: string; version: string; amountMinor: number; netMinor: number; from: string; to?: string /* inclusive local date */ }

const dateOf = (dt?: string) => (dt ? localDate(new Date(dt)) : undefined);

export function offering(id: string) { return repo.get(C.offering[0], C.offering[1], id); }
export function mustOffering(id: string | undefined) {
  const o = id ? offering(id) : undefined;
  if (!o) throw new TmfError(422, `Тариф (ProductOffering) '${id}' не найден`, "Unprocessable Entity", "OFFERING_NOT_FOUND");
  return o;
}
/** a test sale (TMF622 channel TEST, PRODUCT_CATALOG.md 6.5): inside it an offering «In test» may be ordered */
export const testSaleScope = new AsyncLocalStorage<boolean>();
export function isSellable(o: any) {
  if (/^in test$/i.test(String(o.lifecycleStatus ?? ""))) return testSaleScope.getStore() === true;
  // TMF620 validFor.endDateTime: the end of sale (exclusive); running subscriptions stay on the offering
  const end = o.validFor?.endDateTime ? dateOf(o.validFor.endDateTime) : undefined;
  return o.isSellable !== false && /^(launched|active)$/i.test(String(o.lifecycleStatus ?? "Launched")) && !(end && end <= clock.today());
}
/** the default value of a characteristic the offering fixes (TMF620 prodSpecCharValueUse) */
export const charUseOf = (o: any, name: string): any => {
  const u = (o?.prodSpecCharValueUse ?? []).find((x: any) => x.name === name);
  return u?.productSpecCharacteristicValue?.find((x: any) => x.isDefault)?.value ?? u?.productSpecCharacteristicValue?.[0]?.value;
};
/** every value of a characteristic the offering allows (TMF620 prodSpecCharValueUse.productSpecCharacteristicValue) */
export const charValuesOf = (o: any, name: string): any[] =>
  ((o?.prodSpecCharValueUse ?? []).find((x: any) => x.name === name)?.productSpecCharacteristicValue ?? []).map((x: any) => x.value);
/** OSS speed profile: the offering's own bandwidthProfile (catalog data, PRODUCT_CATALOG.md 5.6), else the old fixed map,
 *  else from its downloadSpeed — BB-<Mbps> */
export function profileOf(o: any): string | undefined {
  if (!o) return undefined;
  const own = charUseOf(o, "bandwidthProfile");
  if (own) return String(own);
  if (OFFERING_PROFILE[o.id]) return OFFERING_PROFILE[o.id];
  const v = speedOf(o);
  return v ? `BB-${v}` : undefined;
}
/** download speed, Mbit/s, of an offering (TMF620 prodSpecCharValueUse downloadSpeed) */
export const speedOf = (o: any): number | undefined => {
  const u = (o?.prodSpecCharValueUse ?? []).find((x: any) => x.name === "downloadSpeed");
  const v = u?.productSpecCharacteristicValue?.find((x: any) => x.isDefault)?.value ?? u?.productSpecCharacteristicValue?.[0]?.value;
  return v == null ? undefined : Number(v);
};
/** the contract terms an offering allows, months (TMF620 productOfferingTerm[].duration in months), e.g. [0, 12, 24, 36] */
export const offeringTerms = (o: any): number[] =>
  (o?.productOfferingTerm ?? []).filter((x: any) => x.duration?.units === "month").map((x: any) => Number(x.duration.amount));
/** the contract term FIXED by an offering: only when it allows exactly one term; an offering with a choice of terms
 *  (Dalacom 100 / 300 / 500, decision D1) leaves it to the order (characteristic contractTermMonths) — undefined */
export const termOf = (o: any): number | undefined => {
  const t = offeringTerms(o);
  return t.length === 1 ? t[0] : undefined;
};
/** options of the grid («Опции вне пакета») are added to a running tariff, never ordered on their own */
export const isOption = (o: any) => o?.category?.[0]?.name === "Опции";

/** a recurring POP that applies WITHOUT a fixed-term contract (TMF620 POP.productOfferingTerm, duration 0) — «цена без договора» */
const noContractPop = (p: any) => (p.productOfferingTerm ?? []).some((t: any) => t.duration?.amount === 0);
/** the contract term chosen by the subscriber (product characteristic contractTermMonths: 0 | 12 | 24 | 36); none = contract price */
export const contractOf = (p: any): number | undefined => {
  const v = p?.productCharacteristic?.find((c: any) => c.name === "contractTermMonths")?.value;
  return v == null || v === "" ? undefined : Number(v);
};
/** recurring monthly price versions of an offering, sorted by start date. contractMonths = 0 → the «без договора» versions
 *  (when the offering has them); otherwise the contract price */
export function priceVersions(offeringId: string, contractMonths?: number): PriceVersion[] {
  const o = offering(offeringId);
  if (!o) return [];
  const all = (o.productOfferingPrice ?? []).map((r: any) => repo.get(C.pop[0], C.pop[1], r.id)).filter((p: any) => p && p.priceType === "recurring" && p.price && p.chargeable !== false && !onPriceRoute(p));
  const nc = all.filter(noContractPop);
  const use = contractMonths === 0 && nc.length ? nc : all.filter((p: any) => !noContractPop(p));
  const out: PriceVersion[] = [];
  for (const p of use) {
    const from = dateOf(p.validFor?.startDateTime) ?? "1970-01-01";
    // validFor.endDateTime is exclusive (00:00 of the next version's first day)
    const endEx = dateOf(p.validFor?.endDateTime);
    const net = toMinor(p.price.value, "price");
    out.push({ popId: p.id, version: String(p.version ?? "1"), amountMinor: withVat(net), netMinor: net, from, to: endEx ? addDays(endEx, -1) : undefined });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}

function pops(offeringId: string): any[] {
  const o = offering(offeringId);
  return (o?.productOfferingPrice ?? []).map((r: any) => repo.get(C.pop[0], C.pop[1], r.id)).filter(Boolean);
}
/** one-time fees (TMFS005: e.g. activation fee, charged with the activation period) */
export function oneTimePrices(offeringId: string) {
  return pops(offeringId).filter((p) => p.priceType === "oneTime" && p.price).map((p) => ({ popId: p.id, name: p.name, amountMinor: withVat(toMinor(p.price.value, "price")) }));
}
/** The one promotion rounding rule of DALACOM (commercial decision 13.12.2026, replaces the fractional promo prices of the
 *  first Excel for new offers): the promotional price of the internet is rounded DOWN to a whole tenge in the subscriber's
 *  favour — 7 999 ₸ −50 % = 3 999 ₸ (not 3 999,50). Returns the discount in minor units (tiyn): gross − floor-to-tenge(price).
 *  Internal VAT and proration keep full precision — this rounds only the monthly promotional price. */
export function promoOffMinor(grossMinor: number, percentage: number) {
  const promoPrice = Math.floor((grossMinor * (100 - percentage)) / 100 / 100) * 100;
  return Math.max(0, grossMinor - promoPrice);
}
/** promotional discounts: percentage of the recurring charge for the first N months after activation */
export function discountPrices(offeringId: string) {
  return pops(offeringId).filter((p) => p.priceType === "discount" && typeof p.percentage === "number" && p.recurringChargePeriodType !== "day")
    .map((p) => ({ popId: p.id, name: p.name, percentage: p.percentage as number, months: Number(p.recurringChargePeriodLength ?? 1),
      version: String(p.version ?? "1"), from: dateOf(p.validFor?.startDateTime) ?? null, to: p.validFor?.endDateTime ? addDays(dateOf(p.validFor.endDateTime)!, -1) : null /* inclusive */ }));
}

/* ───── TMF671 promotions («Dalacom_Тарифы_TMForum с учетам акции.xlsx», лист «АКЦИИ», 10.12.2026) ─────
 * Promotion.pattern = criteria (segment, offerings, minimal contract term) + action (actionType discount, actionValue %,
 * actionEntityRef = the discount ProductOfferingPrice of the catalog). A new connection made while the promotion is active
 * gets it on its TMF637 product (productPrice.productPriceAlteration); billing discounts only such products. */
export interface PromoTerms { id: string; name: string; percentage: number; months: number; from: string; to?: string; segment: string; offerings: string[]; minTermMonths: number; popIds: string[] }
const crit = (pat: any, param: string) => (pat?.criteriaGroup ?? []).flatMap((g: any) => g.criteria ?? []).filter((c: any) => c.criteriaParameter === param).map((c: any) => String(c.criteriaValue));
export function promoTerms(x: any): PromoTerms {
  const pat = x.pattern?.[0] ?? {};
  const act = (pat.action ?? []).filter((a: any) => a.actionType === "discount");
  return {
    // how long the discount lasts is the discount POP's own period (recurringChargePeriodType month × length), as in the catalog sheet
    id: x.id, name: x.name, percentage: Number(act[0]?.actionValue ?? 0), months: Number(repo.get(C.pop[0], C.pop[1], act[0]?.actionEntityRef?.id ?? "")?.recurringChargePeriodLength ?? 0),
    from: dateOf(x.validFor?.startDateTime) ?? "1970-01-01", to: dateOf(x.validFor?.endDateTime), segment: crit(pat, "customerSegment")[0] ?? "",
    offerings: crit(pat, "productOffering.id"), minTermMonths: Number(crit(pat, "productOfferingTerm.months.min")[0] ?? 0),
    popIds: act.map((a: any) => a.actionEntityRef?.id).filter(Boolean),
  };
}
/** promotions running on a date (validFor covers it; endDateTime exclusive), retired / in-design ones excluded */
export function activePromotions(date = clock.today()): PromoTerms[] {
  return repo.list(C.promotion[0], C.promotion[1]).filter((x) => !/retired|in design|inDesign/i.test(String(x.lifecycleStatus ?? ""))).map(promoTerms)
    .filter((t) => t.from <= date && (!t.to || date < t.to) && t.percentage > 0 && t.months > 0);
}
/** a ProductOfferingPrice valid on a date (validFor; endDateTime exclusive) */
export function popValidOn(popId: string, date: string) {
  const p = repo.get(C.pop[0], C.pop[1], popId);
  if (!p) return false;
  const from = dateOf(p.validFor?.startDateTime) ?? "1970-01-01", to = dateOf(p.validFor?.endDateTime);
  return from <= date && (!to || date < to);
}
/** the promotion a NEW connection of this offering gets on this date (the first match), with its discount POP of this offering */
export function promotionFor(offeringId: string, date: string, termMonths = 0) {
  const own = new Set((offering(offeringId)?.productOfferingPrice ?? []).map((r: any) => r.id));
  for (const t of activePromotions(date)) {
    if (t.offerings.length && !t.offerings.includes(offeringId)) continue;
    if (termMonths < t.minTermMonths) continue;
    // the discount price version valid on the connection day (TMF620 POP validFor; a closed version keeps its products)
    const popId = t.popIds.find((id) => own.has(id) && popValidOn(id, date));
    if (popId) return { ...t, popId };
  }
  return null;
}
/** the promotion (TMF671) a discount POP belongs to, if any */
export const promotionOfPop = (popId: string) => repo.list(C.promotion[0], C.promotion[1]).map(promoTerms).find((t) => t.popIds.includes(popId));
/** TMF637: the promotional discounts written on a product (productPrice[].productPriceAlteration) */
export function productAlterations(p: any): { popId: string; percentage: number; months: number; name: string; promotionId?: string }[] {
  return (p?.productPrice ?? []).flatMap((pp: any) => pp.productPriceAlteration ?? []).filter((a: any) => a.priceType === "discount" && a.productOfferingPrice?.id)
    .map((a: any) => ({ popId: a.productOfferingPrice.id, percentage: Number(a.price?.percentage ?? 0), months: Number(a.applicationDuration ?? 0), name: a.name, promotionId: promotionOfPop(a.productOfferingPrice.id)?.id }));
}
/** discounts billing applies to a product: catalog discounts that are not tied to a promotion (all products of the offering)
 *  + promotional ones only when the product carries them (new connections made during the promotion) */
export function productDiscounts(p: any, offeringId = p?.productOffering?.id) {
  const own = productAlterations(p);
  const plain = discountPrices(offeringId).filter((d) => !promotionOfPop(d.popId));
  return [...plain.map((d) => ({ ...d, promotionId: undefined as string | undefined })),
    ...own.filter((a) => a.percentage > 0 && a.months > 0).map((a) => ({ popId: a.popId, name: a.name, percentage: a.percentage, months: a.months, promotionId: a.promotionId }))];
}

/** free trial of an option in days (100 % discount POP with a day period, e.g. ТВ+ 30 days); 0 = none */
export function trialDaysOf(offeringId: string): number {
  const p = pops(offeringId).find((x) => x.priceType === "discount" && x.percentage === 100 && x.recurringChargePeriodType === "day");
  return p ? Number(p.recurringChargePeriodLength ?? 0) : 0;
}
/** advertising (reference) price with VAT on a date — TMF620 ReferenceProductOfferingPrice, chargeable = false; never billed */
export function refPriceOn(offeringId: string, date: string): number | undefined {
  const p = pops(offeringId).find((x) => x.chargeable === false && x.price && (dateOf(x.validFor?.startDateTime) ?? "") <= date && (!x.validFor?.endDateTime || date < dateOf(x.validFor.endDateTime)!));
  return p ? withVat(toMinor(p.price.value, "price")) : undefined;
}

export function priceOn(offeringId: string, date: string, contractMonths?: number): PriceVersion | undefined {
  return priceVersions(offeringId, contractMonths).find((v) => v.from <= date && (!v.to || date <= v.to));
}
/** the price versions a product is charged by — decision F1 (PO 15.12.2026, variant A, PRODUCT_CATALOG.md 7.2): the price is
 *  fixed on the product. A running product pays the version it was connected with (TMF637 productPrice[recurring]
 *  .productOfferingPrice; older products without the link — the version valid on the activation day), with or without a
 *  contract and after the contract term too; a later catalog price is for new connections. Moving a subscriber to a new
 *  price is a separate decision (TMF622 modify, H2), not a side effect of a new catalog version. */
export function versionsFor(p: any, offeringId: string): PriceVersion[] {
  const vs = priceVersions(offeringId, contractOf(p));
  const start = p?.startDate ? dateOf(p.startDate) : undefined;
  if (!start || offeringId !== p.productOffering?.id) return vs;
  // H2 (priceChange.ts): an approved move to a new price — the product characteristic priceHistory [{ from, productOfferingPrice, previous }]
  const hist = (p.productCharacteristic ?? []).find((c: any) => c.name === "priceHistory")?.value;
  const moves: any[] = Array.isArray(hist) ? [...hist].filter((h) => h?.from && h?.productOfferingPrice).sort((a, b) => String(a.from).localeCompare(String(b.from))) : [];
  const linked = moves.length ? moves[0].previous : p.productPrice?.find((x: any) => x.priceType === "recurring")?.productOfferingPrice?.id;
  const lock = vs.find((v) => v.popId === linked) ?? vs.find((v) => v.from <= start && (!v.to || start <= v.to));
  if (!lock) return vs;
  if (!moves.length) return [{ ...lock, from: lock.from < start ? lock.from : start, to: undefined }];
  const any = [...vs, ...priceVersions(offeringId, 0), ...priceVersions(offeringId)];
  const out: PriceVersion[] = [{ ...lock, from: lock.from < start ? lock.from : start, to: addDays(String(moves[0].from), -1) }];
  moves.forEach((m, i) => {
    const v = any.find((x) => x.popId === m.productOfferingPrice);
    if (v) out.push({ ...v, from: String(m.from), to: moves[i + 1] ? addDays(String(moves[i + 1].from), -1) : undefined });
  });
  return out;
}
/** the price of a running product: its offering, its contract term and the price fixed for the term */
export const productPriceOn = (p: any, offeringId: string, date: string) => versionsFor(p, offeringId).find((v) => v.from <= date && (!v.to || date <= v.to));

/** TMF620 POP document for a recurring monthly price: price = WITHOUT VAT, tax = VAT on top (blueprint №1, №26) */
export function popDoc(id: string, name: string, netMinor: number, version: string, from: string, to?: string) {
  const gross = withVat(netMinor);
  return {
    id, name, description: `Абонентская плата ${fmt(netMinor)} без НДС; к оплате ${fmt(gross)} в месяц, в т. ч. НДС ${BILLING.vatRateBp / 100}% ${fmt(gross - netMinor)}`, isBundle: false, lifecycleStatus: "Launched",
    priceType: "recurring", recurringChargePeriodType: "month", recurringChargePeriodLength: 1, version,
    price: money(netMinor),
    tax: [{ taxCategory: "VAT", taxRate: BILLING.vatRateBp / 100, taxAmount: money(gross - netMinor) }],
    validFor: { startDateTime: localDateTime(from), ...(to ? { endDateTime: localDateTime(addDays(to, 1)) } : {}) },
    lastUpdate: clock.nowUtc(),
  };
}

/* ───── E3 (PO 15.12.2026): a new price of a tariff on sale goes through approval — finance → head of the commercial unit ─────
 * The new POP version is created In design with approvalStatus pendingReview (the same Dalacom extension as ProductOffering,
 * PRODUCT_CATALOG.md 6.3, 7.3). Until the head approves it, billing and the storefront do not see it (priceVersions skips it);
 * the approval (TMF620 PATCH /productOfferingPrice/{id}, priceApproval.ts) launches it and closes the previous version. */
/** a price version still on the approval route (or rejected on it): not a price yet */
export const onPriceRoute = (p: any) => /^(in study|in design|in test|rejected)$/i.test(String(p?.lifecycleStatus ?? ""));
/** recurring POPs of an offering on the route, newest first */
export const priceProposals = (offeringId: string) => pops(offeringId).filter((p) => p.priceType === "recurring" && onPriceRoute(p))
  .sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0));

function proposePriceVersion(o: any, amountMinor: number, validFrom: string, last: PriceVersion | undefined) {
  const a: any = actor();
  if (!(validFrom > clock.today())) throw new TmfError(422, `Новая цена согласуется заранее: дата начала — не раньше ${addDays(clock.today(), 1)}`, "Unprocessable Entity", "INVALID_DATE");
  const open = priceProposals(o.id).find((p) => !/^rejected$/i.test(String(p.lifecycleStatus)));
  if (open) throw new TmfError(409, `У тарифа «${o.name}» уже есть новая цена на согласовании: v${open.version} с ${dateOf(open.validFor?.startDateTime)}. Дождитесь решения или отклонения`, "Conflict", "PRICE_PENDING");
  const used = pops(o.id).filter((p) => p.priceType === "recurring" && !noContractPop(p)).map((p) => Number(p.version ?? 0));
  const version = String(Math.max(Number(last?.version ?? 0), ...used, 0) + 1);
  const sharers = last ? repo.list(C.offering[0], C.offering[1], (x) => (x.productOfferingPrice ?? []).some((r: any) => r.id === last.popId)) : [o];
  const id = sharers.length > 1 ? `${last!.popId}-V${version}` : `POP-${o.id.replace(/^PO-/, "")}-V${version}`;
  const name = `${o.name} — абонплата v${version}`;
  repo.upsert(C.pop[0], C.pop[1], { ...popDoc(id, name, amountMinor, version, validFrom), lifecycleStatus: "In design", approvalStatus: "pendingReview",
    approval: [{ role: "author", decision: "submitted", party: { id: String(a.principalId ?? a.id), name: a.name, role: a.roleName ?? "", login: a.id, "@referredType": "PartyRole" }, date: clock.nowUtc(), version }] });
  for (const x of sharers.length ? sharers : [o])
    repo.upsert(C.offering[0], C.offering[1], { ...x, productOfferingPrice: [...(x.productOfferingPrice ?? []), ref(C.pop, id, name)], lastUpdate: clock.nowUtc() });
  journal(null, "PRICE_VERSION", `Тариф «${o.name}»: новая цена v${version} — ${fmt(withVat(amountMinor))} с НДС с ${validFrom} отправлена на согласование (финансы → руководитель коммерческого блока) — ${a.name}. Действующие абоненты остаются на своей цене (F1)`, { refType: "ProductOffering", refId: o.id });
  return { offeringId: o.id, popId: id, version, netMinor: amountMinor, amountMinor: withVat(amountMinor), validFrom, approvalStatus: "pendingReview" };
}

/** an approved price version (priceApproval.ts, after the head's visa): it closes the version before it and gives the bundles new prices */
export function launchPriceVersion(popId: string) {
  const pop = repo.get(C.pop[0], C.pop[1], popId);
  const from = dateOf(pop?.validFor?.startDateTime);
  if (!pop || !from) return [];
  const holders = repo.list(C.offering[0], C.offering[1], (x) => (x.productOfferingPrice ?? []).some((r: any) => r.id === popId));
  for (const h of holders)
    for (const v of priceVersions(h.id)) {
      if (v.popId === popId || v.from >= from || (v.to && v.to < from)) continue;
      const p = repo.get(C.pop[0], C.pop[1], v.popId);
      repo.upsert(C.pop[0], C.pop[1], { ...p, validFor: { ...p.validFor, endDateTime: localDateTime(from) }, lastUpdate: clock.nowUtc() });
    }
  return holders.flatMap((h) => syncBundles(h.id, from));
}

/** new price version from a date: closes the current version the day before. A staff member changing the price of a tariff
 *  on sale starts the E3 route instead (proposePriceVersion); the billing itself (seed, tests, bundles) sets it directly */
export function addPriceVersion(offeringId: string, amount: unknown, validFrom: string) {
  const o = mustOffering(offeringId);
  const amountMinor = toMinor(amount, "amount");                      // catalog price WITHOUT VAT (blueprint №1)
  if (amountMinor <= 0) throw new TmfError(422, "Цена должна быть больше нуля", "Unprocessable Entity", "INVALID_AMOUNT");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom)) throw new TmfError(422, "Дата начала цены — ГГГГ-ММ-ДД", "Unprocessable Entity", "INVALID_DATE");
  // a closed period is not recalculated: no price may start inside it (blueprint №30)
  if (one("SELECT 1 FROM period_close WHERE period=?", validFrom.slice(0, 7))) throw new TmfError(409, `Период ${validFrom.slice(0, 7)} закрыт: цена с ${validFrom} изменила бы начисления закрытого месяца`, "Conflict", "PERIOD_CLOSED");
  const versions = priceVersions(offeringId);
  const last = versions[versions.length - 1];
  if (last && validFrom <= last.from) throw new TmfError(422, `Новая версия должна начинаться после ${last.from} (начало действующей версии ${last.version})`, "Unprocessable Entity", "INVALID_DATE");
  if (actor().role !== "system" && /^(launched|active)$/i.test(String(o.lifecycleStatus ?? ""))) return proposePriceVersion(o, amountMinor, validFrom, last);
  if (last) {
    const p = repo.get(C.pop[0], C.pop[1], last.popId);
    repo.upsert(C.pop[0], C.pop[1], { ...p, validFor: { ...p.validFor, endDateTime: localDateTime(validFrom) }, lastUpdate: clock.nowUtc() });
  }
  // a version number taken by a proposal on the route (even a rejected one) is not reused
  const version = String(Math.max(Number(last?.version ?? 0), ...priceProposals(offeringId).map((p) => Number(p.version ?? 0)), 0) + 1);
  // one price shared by several offerings (Speed Boost: the same price for every contract term) changes on all of them
  const sharers = last ? repo.list(C.offering[0], C.offering[1], (x) => (x.productOfferingPrice ?? []).some((r: any) => r.id === last.popId)) : [o];
  const id = sharers.length > 1 ? `${last!.popId}-V${version}` : `POP-${offeringId.replace(/^PO-/, "")}-V${version}`;
  repo.upsert(C.pop[0], C.pop[1], popDoc(id, `${o.name} — абонплата v${version}`, amountMinor, version, validFrom));
  for (const x of sharers.length ? sharers : [o])
    repo.upsert(C.offering[0], C.offering[1], { ...x, productOfferingPrice: [...(x.productOfferingPrice ?? []), ref(C.pop, id, `${o.name} — абонплата v${version}`)], lastUpdate: clock.nowUtc() });
  journal(null, "PRICE_VERSION", `Тариф «${o.name}»: версия цены ${version} — ${fmt(amountMinor)} без НДС (${fmt(withVat(amountMinor))} с НДС) с ${validFrom}${last ? ` (v${last.version} ${fmt(last.amountMinor)} с НДС действует по ${addDays(validFrom, -1)})` : ""}`, { refType: "ProductOffering", refId: offeringId });
  const bundles = syncBundles(offeringId, validFrom);
  return { offeringId, popId: id, version, netMinor: amountMinor, amountMinor: withVat(amountMinor), validFrom, ...(bundles.length ? { bundles } : {}) };
}

/** the tariffs are linked: a bundle (TMF620 bundledProductOffering, e.g. «Всё в одном» = интернет + ТВ + SIM) costs the sum of
 *  its parts. A new price of a part gives every bundle that contains it a new price version from the same date. */
function syncBundles(partId: string, validFrom: string) {
  const out: { offeringId: string; amountMinor: number }[] = [];
  // a configurable bundle (bundledProductOfferingOption: the subscriber picks the parts) has no own price — it is the sum of what is ordered
  for (const b of repo.list(C.offering[0], C.offering[1], (o) => (o.bundledProductOffering ?? []).some((x: any) => x.id === partId) && !(o.bundledProductOffering ?? []).some((x: any) => x.bundledProductOfferingOption))) {
    // the sum is taken with VAT, as in the price list (3 989,99 + 1 500 + 2 890 = 8 380 ₸); the net price is the largest one whose
    // price with VAT does not exceed that sum (some sums are not representable in tiyn at 16 % VAT)
    const grosses = (b.bundledProductOffering as any[]).map((x) => priceOn(x.id, validFrom)?.amountMinor);
    if (grosses.some((n) => n == null)) continue;
    const gross = (grosses as number[]).reduce((a, n) => a + n, 0);
    const cur = priceOn(b.id, validFrom);
    if (cur && cur.amountMinor === gross) continue;
    let net = Math.round(gross / (1 + BILLING.vatRateBp / 10000));
    while (withVat(net) > gross) net--;
    const last = priceVersions(b.id).at(-1);
    if (last && validFrom <= last.from) continue;
    const r = addPriceVersion(b.id, (net / 100).toFixed(2), validFrom);
    out.push({ offeringId: b.id, amountMinor: r.amountMinor });
  }
  return out;
}

export function tariffsView() {
  return repo.list(C.offering[0], C.offering[1]).map((o) => ({
    id: o.id, name: o.name, description: o.description, lifecycleStatus: o.lifecycleStatus, isSellable: isSellable(o),
    category: o.category?.[0]?.name, validFor: o.validFor,
    versions: priceVersions(o.id).map((v) => ({ ...v, current: v.from <= clock.today() && (!v.to || clock.today() <= v.to) })),
    /** «без договора» (contract term 0): the price after / without a fixed-term contract */
    noContract: (() => { const v = priceVersions(o.id, 0).find((x) => x.from <= clock.today() && (!x.to || clock.today() <= x.to)); return v && priceVersions(o.id, 0)[0]?.popId !== priceVersions(o.id)[0]?.popId ? v : null; })(),
    oneTime: oneTimePrices(o.id), discounts: discountPrices(o.id), profile: profileOf(o) ?? null,
    /** TMF671: the promotion a new connection of this offering gets today (the storefront shows the price during it) */
    promotion: (() => { const t = promotionFor(o.id, clock.today(), termOf(o) ?? 0); if (!t) return null;
      // the promo price of the internet from the one server rule (promoOffMinor: floor to a whole tenge), so no client recomputes it
      const full = priceVersions(o.id).find((x) => x.from <= clock.today() && (!x.to || clock.today() <= x.to))?.amountMinor;
      const pop = repo.get(C.pop[0], C.pop[1], t.popId);
      return { id: t.id, name: t.name, percentage: t.percentage, months: t.months, popId: t.popId, popVersion: String(pop?.version ?? "1"), segment: t.segment, until: t.to ?? null,
        ...(full != null ? { discountMinor: promoOffMinor(full, t.percentage), promoPriceMinor: full - promoOffMinor(full, t.percentage) } : {}) }; })(),
    isBundle: !!o.isBundle, bundle: (o.bundledProductOffering ?? []).map((b: any) => ({ id: b.id, name: b.name, ...(b.bundledProductOfferingOption ? {
      min: b.bundledProductOfferingOption.numberRelOfferLowerLimit, max: b.bundledProductOfferingOption.numberRelOfferUpperLimit, default: b.bundledProductOfferingOption.numberRelOfferDefault } : {}) })),
    /** Speed Boost line: download speed (prodSpecCharValueUse), contract term (productOfferingTerm), the storefront price (not charged), free trial days */
    speed: speedOf(o) ?? null, termMonths: termOf(o) ?? null, trialDays: trialDaysOf(o.id) || null,
    /** the contract terms the subscriber may choose (D1: one offering per speed, productOfferingTerm[]) and the Kazakh texts (D4) */
    termList: offeringTerms(o), nameKk: o.nameKk ?? null, descriptionKk: o.descriptionKk ?? null,
    refPriceMinor: refPriceOn(o.id, (() => { const f = dateOf(o.validFor?.startDateTime); return f && f > clock.today() ? f : clock.today(); })()) ?? null,
    availableFrom: dateOf(o.validFor?.startDateTime) ?? null, saleEnds: dateOf(o.validFor?.endDateTime) ?? null,
    terms: (o.productOfferingTerm ?? []).map((t: any) => ({ name: t.name, description: t.description })),
    /** the approval route (PRODUCT_CATALOG.md 6): status, version, the visas of every version, the author */
    approvalStatus: approvalOf(o), version: String(o.version ?? "1"), approval: o.approval ?? [], statusReason: o.statusReason ?? null, author: creatorOf(o.id) ?? null,
    /** E3: new prices on the approval route (and the last rejected one, so the author sees why) */
    priceProposals: (() => { const ps = priceProposals(o.id); const open = ps.filter((p) => !/^rejected$/i.test(String(p.lifecycleStatus))); return (open.length ? open : ps.slice(0, 1)).map((p) => ({
      popId: p.id, version: String(p.version ?? ""), netMinor: toMinor(p.price.value, "price"), amountMinor: withVat(toMinor(p.price.value, "price")), from: dateOf(p.validFor?.startDateTime),
      approvalStatus: p.approvalStatus ?? null, lifecycleStatus: p.lifecycleStatus, approval: p.approval ?? [], statusReason: p.statusReason ?? null })); })(),
  }));
}

/* ───── a new internet plan from the console (TMF620 POST productOffering + productOfferingPrice) ─────
 * The operator enters every value: name, monthly price with VAT, start of sale, the contract terms on offer and the speed of each.
 * Stored the same way as the Speed Boost line: one offering per term (PO-DAL<code>-NONE | 12M | 24M | 36M, productOfferingTerm +
 * prodSpecCharValueUse downloadSpeed), one shared recurring POP (POP-DAL<code>-RC, price without VAT + VAT on top), spec PS-INET-GPON.
 * The speed must be one the network already has a profile for (BB-<Mbit/s> of the offerings on file). */
export const PLAN_TERMS: [number, string, string][] = [[0, "NONE", "Без договора"], [12, "12M", "Договор 12 мес"], [24, "24M", "Договор 24 мес"], [36, "36M", "Договор 36 мес"]];

/** OSS speed profiles the catalog already uses (WELCOME-1M aside) — the choices for a new plan */
export function speedProfiles(): { id: string; speed: number }[] {
  const ids = new Set<string>(Object.values(OFFERING_PROFILE));
  for (const o of repo.list(C.offering[0], C.offering[1])) { const p = profileOf(o); if (p) ids.add(p); }
  return [...ids].map((id) => ({ id, speed: Number(/^BB-(\d+)$/.exec(id)?.[1] ?? NaN) })).filter((x) => Number.isFinite(x.speed)).sort((a, b) => a.speed - b.speed);
}

export function createPlan(input: any) {
  const bad = (msg: string, code = "INVALID_PLAN") => new TmfError(422, msg, "Unprocessable Entity", code);
  const code = String(input?.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(code)) throw bad("Код тарифа: 2–10 латинских букв или цифр, например 300 или HOME300", "INVALID_CODE");
  const name = String(input?.name ?? "").trim();
  if (name.length < 3 || name.length > 60) throw bad("Название тарифа: от 3 до 60 символов", "INVALID_NAME");
  const description = String(input?.description ?? "").trim().slice(0, 300);
  const gross = toMinor(typeof input?.priceWithVat === "string" ? input.priceWithVat.replace(",", ".").replace(/\s/g, "") : input?.priceWithVat, "priceWithVat");
  if (gross <= 0) throw bad("Абонплата должна быть больше нуля", "INVALID_AMOUNT");
  const from = String(input?.validFrom ?? "").trim() || clock.today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw bad("Дата начала продаж: ГГГГ-ММ-ДД", "INVALID_DATE");
  if (from < clock.today()) throw bad(`Продажи можно начать не раньше сегодняшнего дня (${clock.today()})`, "INVALID_DATE");
  const profiles = speedProfiles();
  // D1: one offering per speed; the contract terms are a list on it (productOfferingTerm[]), the subscriber picks one in the order.
  // input.speed — the speed of the plan; the old form (terms[].speed) is still accepted when every term has the same speed
  const raw = (Array.isArray(input?.terms) ? input.terms : []).map((t: any) => (typeof t === "object" && t ? { months: Number(t.months), speed: t.speed } : { months: Number(t), speed: undefined }));
  if (!raw.length) throw bad("Выберите хотя бы один срок договора", "NO_TERMS");
  const speeds = new Set(raw.filter((t: any) => t.speed != null && t.speed !== "").map((t: any) => Number(t.speed)));
  if (input?.speed != null && input.speed !== "") speeds.add(Number(input.speed));
  if (speeds.size !== 1) throw bad("Скорость тарифа одна для всех сроков: срок договора фиксирует цену и не меняет скорость (решение R6)", "INVALID_SPEED");
  const speed = [...speeds][0];
  if (!profiles.some((p) => p.speed === speed)) throw bad(`Скорость ${speed} Мбит/с: для неё в сети нет профиля. Доступно: ${profiles.map((p) => p.speed).join(", ")}`, "INVALID_SPEED");
  const months: number[] = [];
  for (const t of raw) {
    if (!PLAN_TERMS.some(([m]) => m === t.months)) throw bad(`Срок договора ${t.months} мес. не из списка: без договора, 12, 24 или 36 мес`, "INVALID_TERM");
    if (months.includes(t.months)) throw bad(`Срок ${t.months} мес. указан дважды`, "INVALID_TERM");
    months.push(t.months);
  }
  months.sort((x, y) => x - y);
  const popId = `POP-DAL${code}-RC`, id = `PO-DAL${code}`;
  for (const x of [popId, id]) if (repo.get(C.offering[0], C.offering[1], x) || repo.get(C.pop[0], C.pop[1], x)) throw new TmfError(409, `Тариф с кодом ${code} уже есть в каталоге (${x})`, "Conflict", "PLAN_EXISTS");
  if (repo.list(C.offering[0], C.offering[1], (o) => o.name === name && isSellable(o)).length) throw new TmfError(409, `Тариф «${name}» уже продаётся — выберите другое название`, "Conflict", "PLAN_EXISTS");
  // the price list gives the sum WITH VAT; the catalog stores the price WITHOUT VAT, never above the announced sum (as the seed does)
  let net = Math.round(gross / (1 + BILLING.vatRateBp / 10000));
  while (withVat(net) > gross) net--;
  repo.upsert(C.pop[0], C.pop[1], { ...popDoc(popId, `${name} — абонплата v1`, net, "1", from), "@type": "ProductOfferingPrice" });
  const spec = { id: "PS-INET-GPON", href: hrefOf("TMF620", "/productSpecification", "PS-INET-GPON"), name: "Интернет GPON", version: "1", "@referredType": "ProductSpecification" };
  const specRef = { id: spec.id, href: spec.href, "@referredType": "ProductSpecification" };
  const use = (n: string, valueType: string, values: [unknown, boolean][], unitOfMeasure?: string) => ({ name: n, valueType, minCardinality: 1, maxCardinality: 1,
    productSpecCharacteristicValue: values.map(([value, isDefault]) => ({ value, isDefault, valueType, ...(unitOfMeasure ? { unitOfMeasure } : {}) })), productSpecification: specRef });
  const doc = {
    id, name, description: description || `Интернет GPON ${speed} Мбит/с; роутер Wi-Fi (ONT) в комплекте`,
    // a new plan is a draft: on sale only after the approval route (PRODUCT_CATALOG.md 6, offeringLifecycle.ts)
    version: "1", isBundle: false, isSellable: false, lifecycleStatus: "In design", approvalStatus: "draft", approval: [],
    category: [{ id: "CAT-INTERNET", name: "Интернет", href: hrefOf("TMF620", "/category", "CAT-INTERNET"), "@referredType": "Category" }],
    productOfferingTerm: months.map((m) => ({ name: PLAN_TERMS.find(([x]) => x === m)![2], duration: { amount: m, units: "month" },
      description: m ? "Абонплата фиксирована в тенге на весь срок договора; досрочное расторжение — без неустойки" : "Помесячно, без срочного договора", "@type": "ProductOfferingTerm" })),
    prodSpecCharValueUse: [use("downloadSpeed", "integer", [[speed, true]], "Mbps"), use("bandwidthProfile", "string", [[`BB-${speed}`, true]]),
      use("paymentType", "string", [["prepaid", true], ["postpaid", false]]), use("holdAllowed", "boolean", [[true, true]])],
    productSpecification: spec, validFor: { startDateTime: localDateTime(from) }, productOfferingPrice: [ref(C.pop, popId, `${name} — абонплата v1`)],
    lastUpdate: clock.nowUtc(), "@type": "ProductOffering",
  };
  const saved = repo.upsert(C.offering[0], C.offering[1], doc);
  // the category CAT-INTERNET and the convergent bundle get the plan when it is published (offeringLifecycle.ts afterPatch)
  journal(null, "CATALOG", `Новый тариф «${name}» (TMF620, черновик In design): ${fmt(gross)} в месяц с НДС (${fmt(net)} без НДС) с ${from}; ${speed} Мбит/с; сроки: ${months.map((m) => (m ? `${m} мес` : "без договора")).join(", ")}. В продаже — после согласования`, { refType: "ProductOffering", refId: id });
  return { code, name, lifecycleStatus: "In design", approvalStatus: "draft", popId, priceWithVatMinor: withVat(net), netMinor: net, validFrom: from, speed, profile: profileOf(saved),
    offerings: [{ id, termMonths: months, speed, profile: profileOf(saved) }] };
}
