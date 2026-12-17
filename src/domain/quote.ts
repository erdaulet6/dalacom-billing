/**
 * The one price calculation of the Speed Boost line (documents «Промт_тарифы_Dalacom_TMForum 2» and «тарифы Даласом», 09.12.2026):
 *   monthly total = internet (Dalacom 100 / 200 / 500, the same price for every contract term) + SIM count × SIM price + ТВ+
 * Everything is read from the TMF620 catalog: prices (POP), the download speed (prodSpecCharValueUse), the contract term
 * (productOfferingTerm), the SIM limit (PO-BNDL-CONV bundledProductOfferingOption), the ТВ+ trial (100 % discount POP, days)
 * and the advertising price (ReferenceProductOfferingPrice, chargeable = false — shown only, never billed).
 * The Helper shows this result instantly; the TMF622 order recomputes it on the server before anything is created.
 * The result is shaped like a TMF648 Quote (quoteItem with action = add, quoteTotalPrice); there is no separate TMF648 API.
 */
import { optionAllowed } from "./promoAdmin.ts";
import { BILLING } from "../config.ts";
import { clock, localDate } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { money } from "../money.ts";
import { C } from "./common.ts";
import { isOption, isSellable, offering, offeringTerms, priceOn, promoOffMinor as promoOff, promotionFor, refPriceOn, speedOf, termOf, trialDaysOf } from "./catalog.ts";

export const SB_BUNDLE = "PO-BNDL-CONV", SB_SIM = "PO-MOB-SIM", SB_TV = "PO-TV-PLUS";
const unprocessable = (msg: string, code: string) => new TmfError(422, msg, "Unprocessable Entity", code);
const dateOf = (dt?: string) => (dt ? localDate(new Date(dt)) : undefined);

/** limits of a part in the configurable bundle (TMF620 bundledProductOfferingOption) */
export function optionLimits(id: string) {
  const x = offering(SB_BUNDLE)?.bundledProductOffering?.find((b: any) => b.id === id)?.bundledProductOfferingOption;
  return { min: Number(x?.numberRelOfferLowerLimit ?? 0), max: Number(x?.numberRelOfferUpperLimit ?? 0), def: Number(x?.numberRelOfferDefault ?? 0) };
}
/** the internet offering may carry SIM and ТВ+ only when the configurable bundle lists it */
export const inBundle = (offeringId: string) => !!offering(SB_BUNDLE)?.bundledProductOffering?.some((b: any) => b.id === offeringId);

/** the speed of the same plan without a contract. Since D1 (one offering per speed, the term chosen in the order) it is the
 *  offering's own speed; a legacy offering with one fixed term looks for its «без договора» twin */
function baseSpeedOf(o: any): number | undefined {
  if (termOf(o) == null) return speedOf(o);
  const twin = repo.list(C.offering[0], C.offering[1], (x) => x.name === o.name && termOf(x) === 0)[0];
  return speedOf(twin ?? o);
}

/** termMonths: the contract term the subscriber picks (0 = без договора) when the offering allows a choice (TMF620 productOfferingTerm[]);
 *  extras — 15.12: options of the catalog other than SIM and ТВ+ (created in the CRM), each with its quantity */
export interface QuoteInput { offeringId: string; sims?: number; tv?: boolean; date?: string; termMonths?: number; extras?: { offeringId: string; quantity: number }[] }
const maxQty = (o: any) => Number((o?.prodSpecCharValueUse ?? []).find((u: any) => u.name === "maxQuantity")?.productSpecCharacteristicValue?.[0]?.value ?? 1);

export function helperQuote(q: QuoteInput) {
  const o = offering(String(q.offeringId ?? ""));
  if (!o) throw unprocessable(`Предложение ${q.offeringId} не найдено`, "OFFERING_NOT_FOUND");
  if (!isSellable(o)) throw unprocessable(`«${o.name}» сейчас не продаётся`, "OFFERING_NOT_SELLABLE");
  const sims = Number(q.sims ?? 0), tv = q.tv === true;
  // 15.12: на каких тарифах доступна каждая опция — задаёт сотрудник в консоли (promoAdmin.optionAllowed); не задано — тарифы конвергентного пакета
  if (sims && !optionAllowed(SB_SIM, o.id)) throw unprocessable(`К «${o.name}» SIM-карты не подключаются`, "OPTIONS_NOT_ALLOWED");
  if (tv && !optionAllowed(SB_TV, o.id)) throw unprocessable(`К «${o.name}» ТВ+ не подключается`, "OPTIONS_NOT_ALLOWED");
  const lim = optionLimits(SB_SIM);
  if (!Number.isInteger(sims) || sims < lim.min || sims > Math.max(lim.max, 0)) throw unprocessable(`SIM-карт: от ${lim.min} до ${lim.max} на лицевой счёт`, "SIM_LIMIT");
  const from = dateOf(o.validFor?.startDateTime) ?? "1970-01-01";
  const date = q.date ?? (clock.today() < from ? from : clock.today());
  const allowed = offeringTerms(o);
  const asked = q.termMonths == null || Number.isNaN(Number(q.termMonths)) ? undefined : Number(q.termMonths);
  if (asked != null && termOf(o) == null && allowed.length && !allowed.includes(asked))
    throw unprocessable(`Срок договора ${asked} мес: для «${o.name}» допустимо ${allowed.map((m) => (m ? `${m} мес` : "без договора")).join(", ")}`, "CONTRACT_TERM");
  const term = termOf(o) ?? asked ?? 0;
  const priced = (id: string) => {
    const p = priceOn(id, date, term);
    if (!p) throw unprocessable(`У «${offering(id)?.name ?? id}» нет цены на ${date}${from > date ? ` — действует с ${from}` : ""}`, "NO_PRICE");
    return p;
  };
  const net = priced(o.id);
  const items: { offeringId: string; name: string; quantity: number; unitMinor: number; netMinor: number }[] = [{ offeringId: o.id, name: o.name, quantity: 1, unitMinor: net.amountMinor, netMinor: net.netMinor }];
  if (sims) { const p = priced(SB_SIM); items.push({ offeringId: SB_SIM, name: offering(SB_SIM).name, quantity: sims, unitMinor: p.amountMinor, netMinor: p.netMinor }); }
  const trialDays = tv ? trialDaysOf(SB_TV) : 0;
  if (tv) { const p = priced(SB_TV); items.push({ offeringId: SB_TV, name: offering(SB_TV).name, quantity: 1, unitMinor: p.amountMinor, netMinor: p.netMinor }); }
  // 15.12: the other options of the catalog — on sale, allowed on this tariff, within their quantity; a trial moves the first month like ТВ+
  let extraTrialOff = 0;
  const seenX = new Set<string>();
  for (const x of q.extras ?? []) {
    const xo = offering(String(x.offeringId ?? "")), n = Number(x.quantity ?? 1);
    if (!xo || !isOption(xo) || [SB_SIM, SB_TV].includes(xo.id)) throw unprocessable(`Опция ${x.offeringId} не найдена`, "OPTION_NOT_FOUND");
    if (seenX.has(xo.id)) throw unprocessable(`«${xo.name}» указана дважды`, "OPTION_LIMIT");
    seenX.add(xo.id);
    if (!isSellable(xo)) throw unprocessable(`«${xo.name}» сейчас не продаётся`, "OFFERING_NOT_SELLABLE");
    if (!optionAllowed(xo.id, o.id)) throw unprocessable(`К «${o.name}» «${xo.name}» не подключается`, "OPTIONS_NOT_ALLOWED");
    if (!Number.isInteger(n) || n < 1 || n > maxQty(xo)) throw unprocessable(`«${xo.name}»: от 1 до ${maxQty(xo)} на лицевой счёт`, "OPTION_LIMIT");
    const p = priced(xo.id);
    items.push({ offeringId: xo.id, name: xo.name, quantity: n, unitMinor: p.amountMinor, netMinor: p.netMinor });
    const td = trialDaysOf(xo.id);
    if (td) extraTrialOff += td >= 30 ? p.amountMinor * n : Math.round(p.amountMinor * n * td / 30);
  }

  const totalMinor = items.reduce((a, i) => a + i.unitMinor * i.quantity, 0);
  const netMinor = items.reduce((a, i) => a + i.netMinor * i.quantity, 0);
  // ТВ+ free for the first 30 days: the first month is paid without it (30 days = the first billing month)
  const tvMinor = tv ? items.find((i) => i.offeringId === SB_TV)!.unitMinor : 0;
  const firstMonthMinor = totalMinor - (trialDays >= 30 ? tvMinor : Math.round(tvMinor * trialDays / 30)) - extraTrialOff;
  // TMF671 promotion for a new connection (PROMO-001: −50 % of the internet for the first 3 months), the same rule as the debit (cycle.promoOff)
  const pr = promotionFor(o.id, date, term);
  const promoOffMinor = pr ? promoOff(net.amountMinor, pr.percentage) : 0;
  const promoMonths = pr ? Math.min(pr.months, term || 12) : 0;
  const speed = speedOf(o), baseSpeed = baseSpeedOf(o);
  const refMinor = refPriceOn(o.id, date);
  return {
    "@type": "Quote", quoteDate: clock.nowIso(), effectiveDate: date, availableFrom: from,
    offering: { id: o.id, name: o.name, speed: speed ?? null, baseSpeed: baseSpeed ?? null, boost: speed && baseSpeed ? speed - baseSpeed : 0, termMonths: term },
    sims, tv, trialDays, extras: (q.extras ?? []).map((x) => ({ offeringId: String(x.offeringId), quantity: Number(x.quantity ?? 1) })),
    quoteItem: items.map((i, k) => ({
      id: String(k + 1), action: "add", quantity: i.quantity, productOffering: { id: i.offeringId, name: i.name, "@referredType": "ProductOffering" },
      quoteItemPrice: [{ priceType: "recurring", recurringChargePeriod: "month",
        price: { taxIncludedAmount: money(i.unitMinor * i.quantity), dutyFreeAmount: money(i.netMinor * i.quantity), taxRate: BILLING.vatRateBp / 100 } }],
    })),
    quoteTotalPrice: [{ priceType: "recurring", recurringChargePeriod: "month", price: { taxIncludedAmount: money(totalMinor), dutyFreeAmount: money(netMinor), taxRate: BILLING.vatRateBp / 100 } }],
    totalMinor, netMinor, taxMinor: totalMinor - netMinor,
    /** month 1 (ТВ+ trial and promo), months 2..promo end, the regular month after */
    firstMonthMinor: firstMonthMinor - promoOffMinor, promoMonthMinor: pr ? totalMinor - promoOffMinor : null,
    promotion: pr ? { id: pr.id, name: pr.name, percentage: pr.percentage, months: pr.months, popId: pr.popId, offMinor: promoOffMinor,
      internetMinor: net.amountMinor - promoOffMinor, savingMinor: promoOffMinor * promoMonths } : null,
    /** for the whole term; without a contract — over a 12-month horizon (assumption of the tariff model) */
    termMonths: term || 12, termTotalMinor: totalMinor * (term || 12) - (totalMinor - firstMonthMinor) - promoOffMinor * promoMonths,
    /** advertising price of the internet (not charged) and the conditional saving */
    refPriceMinor: refMinor ?? null, refSavingMinor: refMinor != null ? refMinor - net.amountMinor : null,
    simMax: lim.max,
  };
}
