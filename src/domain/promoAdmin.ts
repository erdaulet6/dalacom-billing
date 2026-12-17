/**
 * 15.12 (решение пользователя): акции и опции настраиваются из консоли (право «Каталог»), правила вводит сотрудник — система
 * ничего не подставляет сама.
 *
 * Акция (TMF671 Promotion):
 *  - pattern.criteriaGroup «Сегмент» (customerSegment = newConnection, productOfferingTerm.months.min) и «Тарифы»
 *    (productOffering.id = … по каждому выбранному предложению); action discount → скидочная цена (TMF620 POP, priceType discount,
 *    percentage, recurringChargePeriodLength = месяцев) на абонплату тарифа (popRelationship appliesTo — его POP-…-RC).
 *  - новая акция: процент, месяцы, тарифы, минимальный срок договора, даты; цена скидки по правилу 13.12 (вниз до целого тенге).
 *  - правка: название, тарифы, минимальный срок, дата окончания. Процент и месяцы у действующей акции не меняются — для этого
 *    новая акция, а эта завершается датой: подключённые по ней абоненты дорабатывают свою скидку (она записана в их подписке TMF637).
 *  - удаления нет: «Завершить с даты» (validFor.endDateTime, исключительно).
 *  - правка из консоли помечается в settings (promo-edited:<id>), и стартовая загрузка seedPromotions её больше не перезаписывает.
 *
 * Опция (ТВ+, SIM): на каких тарифах доступна — TMF620 productOfferingRelationship (relationshipType «addOnTo») на опции.
 *  Пока сотрудник не задал список, действует прежнее правило: тарифы конвергентного пакета (PO-BNDL-CONV).
 */
import { BILLING } from "../config.ts";
import { addDays, clock, localDate, localDateTime } from "../clock.ts";
import { getSetting, nextCounter, setSetting } from "../db.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { money, withVat } from "../money.ts";
import { isOption, isSellable, offering, priceVersions, promoOffMinor, promoTerms, speedOf, termOf } from "./catalog.ts";
import { C, journal, ref } from "./common.ts";

const bad = (msg: string, code = "INVALID_PROMOTION") => new TmfError(422, msg, "Unprocessable Entity", code);
const dateOf = (dt?: string) => (dt ? localDate(new Date(dt)) : undefined);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
export const PROMO_SEGMENTS: Record<string, string> = { newConnection: "Новые подключения" };
const TERMS = [0, 12, 24, 36];

/** the internet offerings a promotion or an option can be tied to: sellable, with a monthly price (the free 1 Mbit/s aside) */
export function internetOfferings() {
  return repo.list(C.offering[0], C.offering[1], (o) => !isOption(o) && !o.isBundle && o.id !== "NET-1" && isSellable(o) && priceVersions(o.id).length > 0)
    .map((o) => ({ id: o.id, name: o.name, termMonths: termOf(o) ?? 0, speed: speedOf(o) ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru") || a.termMonths - b.termMonths);
}
const currentPrice = (offeringId: string) => priceVersions(offeringId).find((v) => v.from <= clock.today() && (!v.to || clock.today() <= v.to)) ?? priceVersions(offeringId)[0];

function promotionView(x: any) {
  const t = promoTerms(x);
  const today = clock.today();
  const state = /retired/i.test(String(x.lifecycleStatus ?? "")) || (t.to && t.to <= today) ? "ended" : t.from > today ? "planned" : "active";
  return { id: x.id, name: x.name, percentage: t.percentage, months: t.months, segment: t.segment, minTermMonths: t.minTermMonths,
    offerings: t.offerings, from: t.from, lastDay: t.to ? addDays(t.to, -1) : null, state, edited: getSetting(`promo-edited:${x.id}`) === "1" };
}
export const promotionsView = () => repo.list(C.promotion[0], C.promotion[1]).map(promotionView).sort((a, b) => a.id.localeCompare(b.id));

/** the discount price of a promotion for the tariff behind this offering (one per recurring price, shared by its contract terms) */
function ensureDiscountPop(promoId: string, promoName: string, pct: number, months: number, offeringId: string, from: string, endEx?: string) {
  const rc = currentPrice(offeringId);
  if (!rc) throw bad(`У тарифа ${offeringId} нет действующей абонплаты — к нему нельзя привязать скидку`, "NO_PRICE");
  const existing = (offering(offeringId)?.productOfferingPrice ?? []).map((r: any) => repo.get(C.pop[0], C.pop[1], r.id))
    .find((p: any) => p && p.priceType === "discount" && String(p.description ?? "").includes(`promotion ${promoId} `) && !/retired/i.test(String(p.lifecycleStatus ?? "")));
  if (existing) return existing.id as string;
  const popId = `POP-${promoId}-${rc.popId.replace(/^POP-/, "").replace(/-RC$/, "")}`;
  if (!repo.get(C.pop[0], C.pop[1], popId)) {
    // the price list gives sums WITH VAT; the discount is stored without VAT, never above the announced discount (as the seed does)
    const gross = promoOffMinor(rc.amountMinor, pct);
    let net = Math.round(gross / (1 + BILLING.vatRateBp / 10000));
    while (withVat(net) > gross) net--;
    repo.upsert(C.pop[0], C.pop[1], {
      id: popId, name: `Акция: ${promoName} (${offering(offeringId)?.name ?? offeringId})`, isBundle: false, lifecycleStatus: "Launched", version: "1",
      description: `Скидка (PriceAlteration) ${pct}% на абонплату ${rc.popId} первые ${months} мес.; promotion ${promoId} (TMF671). Цена акции округляется вниз до целого тенге (решение 13.12.2026).`,
      priceType: "discount", percentage: pct, recurringChargePeriodType: "month", recurringChargePeriodLength: months, price: money(-net),
      popRelationship: [{ id: rc.popId, href: hrefOf("TMF620", "/productOfferingPrice", rc.popId), relationshipType: "appliesTo" }],
      validFor: { startDateTime: localDateTime(from), ...(endEx ? { endDateTime: localDateTime(endEx) } : {}) }, lastUpdate: clock.nowUtc(), "@type": "ProductOfferingPrice",
    });
  }
  // every contract term of the tariff that shares this recurring price gets the discount price in its list
  for (const o of repo.list(C.offering[0], C.offering[1], (x) => (x.productOfferingPrice ?? []).some((r: any) => r.id === rc.popId)))
    if (!(o.productOfferingPrice ?? []).some((r: any) => r.id === popId))
      repo.upsert(C.offering[0], C.offering[1], { ...o, productOfferingPrice: [...(o.productOfferingPrice ?? []), ref(C.pop, popId, `Акция: ${promoName}`)], lastUpdate: clock.nowUtc() });
  return popId;
}

function readInput(input: any, isNew: boolean) {
  const name = String(input?.name ?? "").trim();
  if (name.length < 3 || name.length > 80) throw bad("Название акции: от 3 до 80 символов", "INVALID_NAME");
  const all = new Set(internetOfferings().map((o) => o.id));
  const offerings = [...new Set((Array.isArray(input?.offerings) ? input.offerings : []).map(String))] as string[];
  if (!offerings.length) throw bad("Выберите хотя бы один тариф, на который действует акция", "NO_OFFERINGS");
  const unknown = offerings.filter((id) => !all.has(id));
  if (unknown.length) throw bad(`Эти тарифы не продаются или не найдены: ${unknown.join(", ")}`, "INVALID_OFFERING");
  const minTermMonths = Number(input?.minTermMonths ?? 0);
  if (!TERMS.includes(minTermMonths)) throw bad("Минимальный срок договора: любой, 12, 24 или 36 мес", "INVALID_TERM");
  const lastDay = input?.lastDay ? String(input.lastDay) : null;
  if (lastDay && !isDate(lastDay)) throw bad("Дата окончания: ГГГГ-ММ-ДД", "INVALID_DATE");
  const out: any = { name, offerings, minTermMonths, lastDay };
  if (isNew) {
    const pct = Number(input?.percentage), months = Number(input?.months);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw bad("Скидка: целое число процентов от 1 до 100", "INVALID_PERCENT");
    if (!Number.isInteger(months) || months < 1 || months > 36) throw bad("Сколько месяцев действует скидка: от 1 до 36", "INVALID_MONTHS");
    const from = String(input?.from ?? "").trim() || clock.today();
    if (!isDate(from)) throw bad("Дата начала: ГГГГ-ММ-ДД", "INVALID_DATE");
    if (from < clock.today()) throw bad(`Акцию можно начать не раньше сегодняшнего дня (${clock.today()})`, "INVALID_DATE");
    const segment = String(input?.segment ?? "newConnection");
    if (!PROMO_SEGMENTS[segment]) throw bad("Кому: новые подключения", "INVALID_SEGMENT");
    Object.assign(out, { pct, months, from, segment });
    if (lastDay && lastDay < from) throw bad("Дата окончания раньше даты начала", "INVALID_DATE");
  }
  return out;
}

const crit = (id: string, parameter: string, operator: string, value: string) => ({ id, criteriaParameter: parameter, criteriaOperator: operator, criteriaValue: value, "@type": "PromotionCriteria" });
function pattern(id: string, name: string, from: string, segment: string, minTerm: number, offerings: string[], actions: any[]) {
  return [{ id: `${id}-P1`, name, priority: 1, criteriaGroupLogicalRelationship: "AND", validFor: { startDateTime: localDateTime(from) },
    criteriaGroup: [
      { id: `${id}-G1`, groupName: "Сегмент", criteriaLogicalRelationship: "AND", criteria: [crit(`${id}-C1`, "customerSegment", "=", segment), crit(`${id}-C2`, "productOfferingTerm.months.min", ">=", String(minTerm))], "@type": "PromotionCriteriaGroup" },
      { id: `${id}-G2`, groupName: "Тарифы", criteriaLogicalRelationship: "OR", criteria: offerings.map((o, i) => crit(`${id}-T${i + 1}`, "productOffering.id", "=", o)), "@type": "PromotionCriteriaGroup" },
    ], action: actions, "@type": "PromotionPattern" }];
}
const action = (promoId: string, pct: number, popId: string) => ({ id: `${promoId}-A-${popId.replace(/^POP-/, "")}`, actionType: "discount", actionValue: String(pct),
  actionEntityRef: { id: popId, href: hrefOf("TMF620", "/productOfferingPrice", popId), name: popId, "@referredType": "ProductOfferingPrice" }, "@type": "PromotionAction" });

export function createPromotion(input: any) {
  const v = readInput(input, true);
  let id = "";
  do id = `PROMO-${String(nextCounter("PROMO")).padStart(3, "0")}`; while (repo.get(C.promotion[0], C.promotion[1], id));
  const endEx = v.lastDay ? addDays(v.lastDay, 1) : undefined;
  const pops = [...new Set(v.offerings.map((o: string) => ensureDiscountPop(id, v.name, v.pct, v.months, o, v.from, endEx)))] as string[];
  const doc = repo.upsert(C.promotion[0], C.promotion[1], {
    id, name: v.name, promotionType: "Discount", lifecycleStatus: "Active",
    description: `${v.name}: −${v.pct}% к абонплате интернета ${v.months} мес. с подключения. Кому: ${PROMO_SEGMENTS[v.segment].toLowerCase()}. Создана в консоли ${clock.today()}.`,
    validFor: { startDateTime: localDateTime(v.from), ...(endEx ? { endDateTime: localDateTime(endEx) } : {}) }, lastUpdate: clock.nowUtc(),
    pattern: pattern(id, v.name, v.from, v.segment, v.minTermMonths, v.offerings, pops.map((p) => action(id, v.pct, p))), "@type": "Promotion",
  });
  setSetting(`promo-edited:${id}`, "1");
  journal(null, "PRICE_VERSION", `Новая акция ${id} «${v.name}» (TMF671): −${v.pct}% на ${v.months} мес., тарифов ${v.offerings.length}, с ${v.from}${v.lastDay ? ` по ${v.lastDay}` : ""}`, { refType: "Promotion", refId: id });
  return promotionView(doc);
}

export function updatePromotion(id: string, input: any) {
  const x = repo.get(C.promotion[0], C.promotion[1], id);
  if (!x) throw new TmfError(404, `Акция ${id} не найдена`, "Not Found", "NOT_FOUND");
  const t = promoTerms(x);
  if (input?.percentage != null && Number(input.percentage) !== t.percentage || input?.months != null && Number(input.months) !== t.months)
    throw bad("Процент и срок скидки у действующей акции не меняются: создайте новую акцию, а эту завершите датой — подключённые по ней абоненты доработают свою скидку", "IMMUTABLE_TERMS");
  const v = readInput(input, false);
  if (v.lastDay && v.lastDay < clock.today() && v.lastDay !== (t.to ? addDays(t.to, -1) : null)) throw bad(`Завершить акцию можно не раньше сегодняшнего дня (${clock.today()})`, "INVALID_DATE");
  const endEx = v.lastDay ? addDays(v.lastDay, 1) : undefined;
  // a tariff added to the promotion gets its discount price; removed ones simply drop out of the criteria (their POP stays for history)
  const keep = (x.pattern?.[0]?.action ?? []) as any[];
  const have = new Set(keep.map((a) => a.actionEntityRef?.id));
  const added: any[] = [];
  for (const o of v.offerings) {
    const own = new Set((offering(o)?.productOfferingPrice ?? []).map((r: any) => r.id));
    if ([...have].some((p) => own.has(p))) continue;
    const popId = ensureDiscountPop(id, v.name, t.percentage, t.months, o, clock.today() > t.from ? clock.today() : t.from, endEx);
    if (!have.has(popId)) { have.add(popId); added.push(action(id, t.percentage, popId)); }
  }
  // the end date applies to the discount prices of this promotion too (validFor; the issued charges keep their frozen amounts)
  for (const a of [...keep, ...added]) {
    const p = repo.get(C.pop[0], C.pop[1], a.actionEntityRef?.id ?? "");
    if (p && !/retired/i.test(String(p.lifecycleStatus ?? ""))) repo.upsert(C.pop[0], C.pop[1], { ...p, validFor: { startDateTime: p.validFor?.startDateTime, ...(endEx ? { endDateTime: localDateTime(endEx) } : {}) }, lastUpdate: clock.nowUtc() });
  }
  const doc = repo.upsert(C.promotion[0], C.promotion[1], {
    ...x, name: v.name, validFor: { startDateTime: x.validFor?.startDateTime, ...(endEx ? { endDateTime: localDateTime(endEx) } : {}) }, lastUpdate: clock.nowUtc(),
    pattern: pattern(id, v.name, t.from, t.segment || "newConnection", v.minTermMonths, v.offerings, [...keep, ...added]),
  });
  setSetting(`promo-edited:${id}`, "1");
  const was = new Set(t.offerings);
  const plus = v.offerings.filter((o: string) => !was.has(o)), minus = t.offerings.filter((o) => !v.offerings.includes(o));
  journal(null, "PRICE_VERSION", `Акция ${id} «${v.name}» изменена в консоли${plus.length ? `; добавлены тарифы: ${plus.join(", ")}` : ""}${minus.length ? `; убраны: ${minus.join(", ")}` : ""}${v.minTermMonths !== t.minTermMonths ? `; договор от ${v.minTermMonths} мес.` : ""}${v.lastDay ? `; последний день ${v.lastDay}` : t.to ? "; срок окончания снят" : ""}. Подключённые ранее абоненты сохраняют свою скидку.`, { refType: "Promotion", refId: id });
  return promotionView(doc);
}

/* ───── options: on which tariffs ТВ+ / SIM are offered ───── */
const OPT_KEY = (id: string) => `option-tariffs:${id}`;
const inConvergentBundle = (offeringId: string) => !!offering("PO-BNDL-CONV")?.bundledProductOffering?.some((b: any) => b.id === offeringId);
/** the tariffs an option is offered on, as set in the console; null — not set, the convergent bundle decides */
export function optionTargets(optionId: string): string[] | null {
  if (getSetting(OPT_KEY(optionId)) !== "1") return null;
  return (offering(optionId)?.productOfferingRelationship ?? []).filter((r: any) => r.relationshipType === "addOnTo").map((r: any) => String(r.id));
}
export function optionAllowed(optionId: string, internetId: string) {
  const t = optionTargets(optionId);
  return t ? t.includes(internetId) : inConvergentBundle(internetId);
}
export function optionsView() {
  return repo.list(C.offering[0], C.offering[1], (o) => isOption(o) && isSellable(o)).map((o) => {
    const set = optionTargets(o.id);
    return { id: o.id, name: o.name, custom: !!set, offerings: set ?? internetOfferings().filter((x) => inConvergentBundle(x.id)).map((x) => x.id) };
  });
}
export function setOptionTariffs(optionId: string, input: any) {
  const o = offering(optionId);
  if (!o || !isOption(o)) throw new TmfError(404, `Опция ${optionId} не найдена`, "Not Found", "NOT_FOUND");
  const all = new Map(internetOfferings().map((x) => [x.id, x]));
  const ids = [...new Set((Array.isArray(input?.offerings) ? input.offerings : []).map(String))] as string[];
  const unknown = ids.filter((id) => !all.has(id));
  if (unknown.length) throw bad(`Эти тарифы не продаются или не найдены: ${unknown.join(", ")}`, "INVALID_OFFERING");
  const others = (o.productOfferingRelationship ?? []).filter((r: any) => r.relationshipType !== "addOnTo");
  repo.upsert(C.offering[0], C.offering[1], { ...o, lastUpdate: clock.nowUtc(),
    productOfferingRelationship: [...others, ...ids.map((id) => ({ id, href: hrefOf("TMF620", "/productOffering", id), name: all.get(id)!.name, relationshipType: "addOnTo", "@referredType": "ProductOffering" }))] });
  setSetting(OPT_KEY(optionId), "1");
  journal(null, "PRICE_VERSION", `Опция «${o.name}»: доступна на ${ids.length ? `тарифах ${ids.join(", ")}` : "ни одном тарифе"} (изменено в консоли). Уже подключённые опции не отключаются.`, { refType: "ProductOffering", refId: o.id });
  return optionsView().find((x) => x.id === optionId);
}
