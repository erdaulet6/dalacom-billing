/**
 * Fictional demo data. All customers, ИИН and phone numbers are invented. The seed replays three months of
 * operations through the real business logic (the business clock is moved day by day), and ends on DEMO_TODAY.
 */
import { migrateIdentities } from "./identity.ts";
import { runDailyJobs } from "./jobs.ts";
import { clock } from "../clock.ts";
import { getSetting, tx, wipe } from "../db.ts";
import { hrefOf, repo } from "../engine/repo.ts";
import { store } from "../engine/store.ts";
import { changeTariff } from "./accounts.ts";
import { channelState, drainOss, syncToTech, tick } from "./access.ts";
import { linkServices } from "./tmfoss.ts";
import { billingRun } from "./billing.ts";
import { popDoc, promoOffMinor } from "./catalog.ts";
import { C, ref } from "./common.ts";
import { money, withVat } from "../money.ts";
import { BILLING } from "../config.ts";
import { createAccount, pay, topup } from "./service.ts";
import { one } from "../db.ts";
import { localDateTime } from "../clock.ts";
import { runAs } from "../actor.ts";
import { principalByLogin, seedStaff } from "./staff.ts";
import { balances, getAccount } from "./accounts.ts";
import { settleActivations } from "./access.ts";
import { createInstaller, createParty, customerRef } from "./parties.ts";
import { addressRef, seedAddresses, SERVICE_SPEC } from "./places.ts";
import { createInstallationWO, WO, workOrderOfProduct } from "./workorders.ts";
import { CREW, ensureCrew, reportRequest, RS, seedRevenueSharing } from "./revshare.ts";
import { TECH_ORDER_INSTALLER } from "./orders.ts";

/** the demo history starts with the Dalacom line (09.12.2026) and runs ~2 months, so the postpaid cycle, the overdue minimal access
 *  and the prepaid shortfall have happened by the business date of the demo */
export const DEMO_TODAY = process.env.DEMO_TODAY ?? "2027-02-16";

type Tariff = { id: string; name: string; category: string; desc: string; prices: [number, string, string?][]; status?: string; oneTime?: [string, number][]; discount?: [string, number, number];
  /** TMF620 bundle: the base internet offering + options it is made of */ bundle?: string[];
  /** price after the fixed-term contract ends («цена без акции», 2026 BSS v1 → Тарифы DALACOM, M) */ listPrice?: number;
  /** offering terms (TMF620 productOfferingTerm) */ terms?: ("contract" | "testDrive" | "permanent")[];
  /** BSS sheet: main selling point vs the competitor */ usp?: string; retireOn?: string;
  /** Speed Boost line (09.12.2026): shared POP id, download speed, contract term, advertising price, own spec, launch date */
  popId?: string; speed?: number; termMonths?: number; refPrice?: number; spec?: string; trialDays?: number; options?: [string, number, number, number][] };

/** Speed Boost line («Dalacom_Тарифы_TMForum Cloude 17.34.xlsx», 09.12.2026): launch = TMF620 validFor.startDateTime */
export const SB_LAUNCH = "2026-12-09";
/** plan code, monthly price with VAT, download speed by term (none / 12 / 24 / 36 months), advertising price for the storefront
 *  (ReferenceProductOfferingPrice, chargeable = false; the customer's decision 09.12.2026: fixed prices 6 999 / 9 999 / 14 999 ₸) */
const SB_PLANS: [string, number, number[], number][] = [["100", 5799, [100, 100, 200, 300], 6999], ["200", 7999, [200, 300, 400, 500], 9999], ["500", 9999, [500, 500, 600, 700], 14999]];
const SB_TERMS: [number, string, string][] = [[0, "NONE", "без контракта"], [12, "12M", "контракт 12 мес"], [24, "24M", "контракт 24 мес"], [36, "36M", "контракт 36 мес"]];
/** TMF671 promotions — «Dalacom_Тарифы_TMForum с учетам акции.xlsx», лист «АКЦИИ» (реестр) and «TMF_ProductOfferingPrice» (POP-PROMO-…).
 *  id, name, segment, service, plans (all), minimal contract term, discount %, months, start, end (none), combinable, channels.
 *  The yellow cells of the sheet are the customer's file assumptions: new connections only, every plan and term, combinable with
 *  Speed Boost and the free ТВ+ month. Price versions of the discount: PROMO_PRICE_VERSIONS (v2 from 13.12.2026 — whole tenge). */
export const SB_PROMOS: { id: string; name: string; segment: string; minTerm: number; pct: number; months: number; from: string; to?: string; combinable: boolean; channels: string }[] = [
  { id: "PROMO-001", name: "Скидка 50% на Интернет первые 3 месяца", segment: "newConnection", minTerm: 0, pct: 50, months: 3, from: SB_LAUNCH, combinable: true, channels: "Приложение, сайт, офисы продаж" },
];
/** versions of the promotional discount price (business decision 13.12.2026): v1 from the launch with tiyn (−2 899,50 ₸),
 *  v2 from 13.12.2026 — the promo price rounded DOWN to a whole tenge in the subscriber's favour: discount 2 900 / 4 000 / 5 000 ₸,
 *  price 2 899 / 3 999 / 4 999 ₸. `to` is exclusive (the first day of the next version). */
export const PROMO_PRICE_VERSIONS: { version: string; from: string; to?: string; floorToTenge: boolean; note: string }[] = [
  { version: "1", from: SB_LAUNCH, to: "2026-12-13", floorToTenge: false, note: "Версия 1 (лист «АКЦИИ», 10.12.2026): скидка с тиынами; закрыта 12.12.2026, история сохранена." },
  { version: "2", from: "2026-12-13", floorToTenge: true, note: "Версия 2 (решение 13.12.2026): акционная цена округляется вниз до целого тенге в пользу абонента; скидка только на интернет." },
];
/** TMF620 ProductSpecification of the Speed Boost line with its characteristics */
const SB_SPECS: [string, string, string, [string, string, string][]][] = [
  ["PS-INET-GPON", "Интернет GPON", "Домашний интернет GPON (FTTH): CFS-InternetAccess; ресурсы — ONT, порт OLT", [["downloadSpeed", "integer", "Скорость, Мбит/с: 100, 200, 300, 400, 500, 600, 700"], ["accessTechnology", "string", "GPON (FTTH)"]]],
  ["PS-MOB-SIM", "Мобильная связь", "SIM-карта: CFS-MobileVoiceData; ресурсы — SIM, MSISDN", [["msisdn", "string", "Номер — задаётся при заказе"], ["simType", "string", "eSIM / физическая — задаётся при заказе"]]],
  ["PS-TV-PLUS", "ТВ+", "Интерактивное ТВ: CFS-IPTV; ресурс — ТВ-приставка (по желанию)", [["channelCount", "integer", "До 150 каналов"], ["trialPeriod", "integer", "Бесплатный период, дней: 30"]]],
  ["PS-BNDL-CONV", "Конвергентный пакет", "Интернет + SIM + ТВ+ одним договором (isBundle)", []],
];
const TARIFFS: Tariff[] = [
  // сетка «2026 BSS v1» → лист «Тарифы DALACOM», блок 1: интернет (solo). Цены с НДС 16 %; в каталоге хранятся без НДС
  { id: "NET-1", name: "Welcome", category: "Интернет", desc: "1 Мбит/с, 0 ₸, без срока — пока ONT установлен дома: приложение Dalacom, оплата, мессенджеры, госуслуги", prices: [[0, SB_LAUNCH]], terms: ["permanent"],
    usp: "Связь не пропадает никогда: пока ONT дома, работают 1 Мбит/с. Переход на любой тариф — в один клик" },
  // линейка Speed Boost (документы «Промт_тарифы_Dalacom_TMForum 2» и «тарифы Даласом», 09.12.2026): цена не зависит от срока,
  // срок договора повышает скорость; 12 предложений «тариф × срок» (TMF620 productOfferingTerm + prodSpecCharValueUse downloadSpeed)
  ...SB_PLANS.flatMap(([code, price, speeds, ad]) => SB_TERMS.map(([months, suf, label], j): Tariff => ({
    id: `PO-DAL${code}-${suf}`, name: `Dalacom ${code}`, category: "Интернет", spec: "PS-INET-GPON", popId: `POP-DAL${code}-RC`,
    desc: `Интернет GPON ${speeds[j]} Мбит/с, ${label}${speeds[j] > speeds[0] ? ` (Speed Boost +${speeds[j] - speeds[0]} Мбит/с)` : ""}`,
    prices: [[price, SB_LAUNCH]], speed: speeds[j], termMonths: months, refPrice: ad }))),
  { id: "PO-MOB-SIM", name: "SIM-карта", category: "Опции", spec: "PS-MOB-SIM", desc: "Мобильная связь: голос и мобильный интернет · eSIM или пластик · до 9 SIM на лицевой счёт", prices: [[2890, SB_LAUNCH]], popId: "POP-MOB-SIM-RC" },
  { id: "PO-TV-PLUS", name: "ТВ+", category: "Опции", spec: "PS-TV-PLUS", desc: "Интерактивное ТВ: до 150 каналов · первые 30 дней бесплатно", prices: [[1500, SB_LAUNCH]], popId: "POP-TV-RC", trialDays: 30 },
  { id: "PO-BNDL-CONV", name: "Конвергентный пакет", category: "Пакеты", spec: "PS-BNDL-CONV", desc: "Интернет Dalacom (одно предложение «тариф × срок») + SIM (0–9) + ТВ+ (0–1); цена — сумма компонентов, пакетной скидки нет", prices: [],
    options: [...SB_PLANS.flatMap(([code]) => SB_TERMS.map(([, suf]): [string, number, number, number] => [`PO-DAL${code}-${suf}`, 0, 1, 0])), ["PO-MOB-SIM", 0, 9, 2], ["PO-TV-PLUS", 0, 1, 0]] },
];
/** internet offerings of the pilot grid (revenue sharing pays the installer for connecting them) */
export const GRID_CATEGORIES = ["Интернет"];

/** TMF620 productOfferingTerm of the grid («Акции и контракты» of 2026 BSS v1); the test drive is a proposal — billing spec 1.2.1 charges RECURRING only, so it is not a discount POP */
function termsOf(t: Tariff) {
  const fmtK = (v: number) => `${new Intl.NumberFormat("ru-RU").format(v)} ₸`;
  return (t.terms ?? []).map((k) => k === "contract"
    ? { name: "Срочный контракт", description: `1, 2 или 3 года (12 / 24 / 36 мес); абонплата не повышается весь срок${t.listPrice ? `. Без договора и после срока — ${fmtK(t.listPrice)} в месяц (цена без акции) или новый контракт` : ""}. Досрочно — без штрафа: вернуть оборудование или выкупить по остаточной стоимости`, duration: { amount: 12, units: "month" }, "@type": "ProductOfferingTerm" }
    : k === "testDrive"
      ? { name: "Тест-драйв 30 дней", description: "При переходе от другого провайдера (договор или квитанция за 2 месяца): подключение и 1-й месяц 0 ₸; отказ в 30 дней — без оплаты с возвратом оборудования. Статус: предложение, ждёт утверждения (вопрос №1)", duration: { amount: 30, units: "day" }, "@type": "ProductOfferingTerm" }
      : { name: "Без срока", description: "Действует, пока ONT установлен у абонента; включается при установке ONT и после окончания платного тарифа", "@type": "ProductOfferingTerm" });
}

/** TMF620 lifecycle: Launched → Retired — removed from sale, existing subscribers stay on it */
export function retireOfferings(day: string) {
  for (const t of TARIFFS.filter((x) => x.retireOn && x.retireOn <= day)) {
    const o = repo.get(C.offering[0], C.offering[1], t.id);
    if (o && o.lifecycleStatus !== "Retired")
      repo.upsert(C.offering[0], C.offering[1], { ...o, lifecycleStatus: "Retired", isSellable: false, validFor: { ...o.validFor, endDateTime: localDateTime(t.retireOn!) }, lastUpdate: clock.nowUtc() }, { silent: true });
  }
}

const SPECS: Record<string, string> = { "Интернет": "PS-GPON" };

/** characteristics of TMF637 products, declared in the TMF620 ProductSpecification (TM Forum: characteristic values follow the spec) */
const SPEC_CHARS: [string, string, string][] = [
  ["tariffCode", "string", "Код тарифа (ProductOffering.id)"],
  ["paymentType", "string", "Тип расчётов лицевого счёта: postpaid | prepaid"],
  ["bandwidthProfile", "string", "Профиль скорости в OSS / техучёте (BB-100, BB-300, BB-500)"],
  ["requestedStartDate", "date", "Дата подключения, выбранная абонентом"],
  ["activationState", "string", "awaitingActivation | active — по факту подтверждения OSS"],
  ["activationDate", "date", "Дата активации, подтверждённая OSS (с неё начисление, TMFS005)"],
  ["techOrderId", "string", "Номер заказа в модуле техучёта DALACOM (ORD-…)"],
  ["accessProfile", "string", "Применённый OSS профиль: профиль тарифа (BB-100/300/500) | limited — ограничение за неуплату (1 Мбит/с + белый список) | WELCOME-1M — Hold"],
  ["installationType", "string", "selfInstall — «Быстрое подключение»: ONT уже установлен в доме, абонент подключает по QR-коду | без значения — визит инсталлятора"],
  ["geoLocation", "string", "Геопозиция телефона абонента при оформлении заказа: «широта,долгота» (WGS 84) — инсталлятор открывает её в навигаторе"],
  ["geoAccuracyM", "number", "Точность геопозиции, м"],
  ["ontSerial", "string", "Серийный номер ONT с QR-наклейки (TMF639)"],
  ["flat", "string", "Квартира, в которой установлен ONT"],
  ["wifiSsid", "string", "Имя сети Wi-Fi, заданное абонентом при подключении по QR"],
  ["wifiPasswordSet", "boolean", "Абонент задал свой пароль Wi-Fi: пароль передан на ONT и в BSS не хранится"],
  ["contractTermMonths", "number", "Срок договора, выбранный абонентом: 0 — без договора (цена без акции), 12 / 24 / 36 — акционная цена фиксирована на срок"],
  ["chargeFrom", "date", "Начисление опции с этой даты: бесплатный период (ТВ+ — 30 дней после подключения)"],
  ["accessMode", "string", "Режим доступа (спецификация 1.2.1, №1, №16): full — полный | minimal — 1 Мбит/с ко всему интернету, белый список без ограничения скорости; меняется заказом TMF622 modify, продукт остаётся active"],
];

function seedCatalog() {
  // TMF651: the template of the contract every connection is signed by — the DALACOM public offer (its text is approved by the lawyer)
  repo.upsert("TMF651", "/agreementSpecification", {
    id: "AS-OFFER", name: "Договор-оферта DALACOM", version: "1", lifecycleStatus: "Active", isBundle: false,
    description: "Публичная оферта на услуги связи DALACOM: интернет GPON, мобильная связь, ТВ+. Принимается SMS-кодом в приложении при оформлении подключения",
    attachment: [{ name: "Договор-оферта DALACOM", url: "/docs/public-offer-dalacom.pdf", mimeType: "application/pdf", "@referredType": "Attachment" }],
    validFor: { startDateTime: localDateTime(SB_LAUNCH) }, lastUpdate: clock.nowUtc(), "@type": "AgreementSpecification",
  }, { silent: true });
  for (const [cat, id] of Object.entries(SPECS)) {
    repo.upsert("TMF620", "/productSpecification", {
      id, name: `Спецификация: ${cat}`, description: `Технические характеристики услуг «${cat}»`, brand: "DALACOM", isBundle: false,
      lifecycleStatus: "Launched", version: "1", lastUpdate: clock.nowUtc(), validFor: { startDateTime: localDateTime("2026-01-01") }, "@type": "ProductSpecification",
      productSpecCharacteristic: SPEC_CHARS.map(([name, valueType, description]) => ({ name, valueType, description, configurable: name === "paymentType", "@type": "ProductSpecificationCharacteristic" })),
    }, { silent: true });
  }
  for (const [id, name, description, chars] of SB_SPECS) {
    repo.upsert("TMF620", "/productSpecification", {
      id, name, description, brand: "DALACOM", isBundle: id === "PS-BNDL-CONV", lifecycleStatus: "Launched",
      // TMF620: a bundle specification lists its parts
      ...(id === "PS-BNDL-CONV" ? { bundledProductSpecification: SB_SPECS.filter((x) => x[0] !== id).map(([b, n]) => ({ id: b, href: hrefOf("TMF620", "/productSpecification", b), name: n, "@type": "BundledProductSpecification" })) } : {}), version: "1", lastUpdate: clock.nowUtc(),
      validFor: { startDateTime: localDateTime(SB_LAUNCH) }, "@type": "ProductSpecification",
      productSpecCharacteristic: [...chars, ...SPEC_CHARS].map(([n, valueType, d]) => ({ name: n, valueType, description: d, configurable: n === "paymentType" || n === "msisdn" || n === "simType", "@type": "ProductSpecificationCharacteristic" })),
    }, { silent: true });
  }
  /** VAT-inclusive sum → the catalog net price in tiyn, never above the announced sum */
  const netOf = (amount: number) => {
    const gross = Math.round(amount * 100);
    let net = Math.round(gross / (1 + BILLING.vatRateBp / 10000));
    while (withVat(net) > gross) net--;
    return net;
  };
  for (const t of TARIFFS) {
    const code = t.id.replace(/^PO-/, "");
    const from0 = t.prices[0]?.[1] ?? SB_LAUNCH;
    const refs = t.prices.map(([amount, from, to], i) => {
      const id = t.popId ?? `POP-${code}-V${i + 1}`;
      // the list above gives the monthly sum WITH VAT; the catalog stores the price WITHOUT VAT (blueprint №1, №26)
      const gross = Math.round(amount * 100);
      let net = Math.round(gross / (1 + BILLING.vatRateBp / 10000));
      while (withVat(net) > gross) net--;                 // 3 990 ₸ с НДС 16 % не представима ценой без НДС в тиынах → 3 989,99 ₸ (не выше объявленной)
      repo.upsert(C.pop[0], C.pop[1], popDoc(id, `${t.name} — абонплата v${i + 1}`, net, String(i + 1), from, to), { silent: true });
      return ref(C.pop, id, `${t.name} — абонплата v${i + 1}`);
    });
    // advertising (reference) price: shown on the storefront only, never charged and never sent to billing (TMF620 extension, chargeable = false)
    if (t.refPrice) {
      const id = t.popId!.replace(/-RC$/, "-REF");
      repo.upsert(C.pop[0], C.pop[1], { ...popDoc(id, `${t.name} — рекламная цена`, netOf(t.refPrice), "1", from0), "@type": "ReferenceProductOfferingPrice", chargeable: false,
        description: `Рекламная (условная) цена ${t.refPrice} ₸ с НДС для витрины; не начисляется и не передаётся в биллинг`, referenceFor: ref(C.pop, t.popId!, `${t.name} — абонплата`) }, { silent: true });
      refs.push(ref(C.pop, id, `${t.name} — рекламная цена`));
    }
    // free trial (TV+: 30 days): a 100 % price alteration; billing starts charging the option after it (product characteristic chargeFrom)
    if (t.trialDays) {
      const id = t.id === "PO-TV-PLUS" ? "POP-TV-TRIAL" : `POP-${code}-TRIAL`;
      repo.upsert(C.pop[0], C.pop[1], { id, name: `${t.name}: ${t.trialDays} дней бесплатно`, description: `Акция при запуске: первые ${t.trialDays} дней после подключения ${t.name} не начисляется`, isBundle: false,
        lifecycleStatus: "Launched", priceType: "discount", percentage: 100, recurringChargePeriodType: "day", recurringChargePeriodLength: t.trialDays, version: "1",
        validFor: { startDateTime: localDateTime(from0) }, lastUpdate: clock.nowUtc(), "@type": "ProductOfferingPrice" }, { silent: true });
      refs.push(ref(C.pop, id, `${t.name}: ${t.trialDays} дней бесплатно`));
    }
    // «без договора» costs the same as the contract price (decision 09.12: «100 Мбит/с без никаких договоров — 3 990 ₸»):
    // no separate no-contract POP; listPrice («цена без акции») stays only as information about the price after the contract
    for (const [name, amount] of t.oneTime ?? []) {
      const id = `POP-${code}-ONETIME`;
      repo.upsert(C.pop[0], C.pop[1], { id, name, description: `Разовая плата: ${name}`, isBundle: false, lifecycleStatus: "Launched", priceType: "oneTime", version: "1",
        price: money(Math.round(amount * 100)), validFor: { startDateTime: localDateTime(t.prices[0][1]) }, lastUpdate: clock.nowUtc() }, { silent: true });
      refs.push(ref(C.pop, id, name));
    }
    if (t.discount) {
      const [name, pct, months] = t.discount;
      const id = `POP-${code}-PROMO`;
      repo.upsert(C.pop[0], C.pop[1], { id, name, description: `${name}: −${pct}% от абонплаты первые ${months} мес. с даты активации`, isBundle: false, lifecycleStatus: "Launched",
        priceType: "discount", percentage: pct, recurringChargePeriodType: "month", recurringChargePeriodLength: months, version: "1",
        validFor: { startDateTime: localDateTime(t.prices[0][1]) }, lastUpdate: clock.nowUtc() }, { silent: true });
      refs.push(ref(C.pop, id, name));
    }
    repo.upsert(C.offering[0], C.offering[1], {
      id: t.id, name: t.name, description: t.desc, version: "1", isBundle: !!t.bundle || !!t.options, isSellable: !t.status,
      lifecycleStatus: t.status ?? "Launched", category: [{ id: t.category, name: t.category }],
      ...(t.bundle ? { bundledProductOffering: t.bundle.map((b) => ({ id: b, href: hrefOf("TMF620", "/productOffering", b), name: TARIFFS.find((x) => x.id === b)?.name, "@referredType": "ProductOffering" })) } : {}),
      ...(t.options ? { bundledProductOffering: t.options.map(([b, lo, hi, def]) => ({ id: b, href: hrefOf("TMF620", "/productOffering", b), name: TARIFFS.find((x) => x.id === b)?.name,
        bundledProductOfferingOption: { numberRelOfferLowerLimit: lo, numberRelOfferUpperLimit: hi, numberRelOfferDefault: def }, "@referredType": "ProductOffering" })) } : {}),
      ...(t.terms?.length ? { productOfferingTerm: termsOf(t) } : {}),
      ...(t.termMonths != null ? { productOfferingTerm: [{ name: t.termMonths ? `Контракт ${t.termMonths} мес` : "Без контракта", duration: { amount: t.termMonths, units: "month" },
        description: t.termMonths ? "Абонплата фиксирована в тенге на весь срок; досрочное расторжение — без неустойки" : "Без срочного контракта", "@type": "ProductOfferingTerm" }] } : {}),
      ...(t.speed ? { prodSpecCharValueUse: [{ name: "downloadSpeed", valueType: "integer", minCardinality: 1, maxCardinality: 1,
        productSpecCharacteristicValue: [{ value: t.speed, unitOfMeasure: "Mbps", isDefault: true, valueType: "integer" }],
        productSpecification: { id: t.spec, href: hrefOf("TMF620", "/productSpecification", t.spec!), "@referredType": "ProductSpecification" } }] } : {}),
      productSpecification: t.spec ? { id: t.spec, href: hrefOf("TMF620", "/productSpecification", t.spec), name: SB_SPECS.find((x) => x[0] === t.spec)?.[1], version: "1", "@referredType": "ProductSpecification" }
        : { id: SPECS[t.category], href: hrefOf("TMF620", "/productSpecification", SPECS[t.category]), name: `Спецификация: ${t.category}`, version: "1", "@referredType": "ProductSpecification" },
      validFor: { startDateTime: localDateTime(from0), ...(t.retireOn ? { endDateTime: localDateTime(t.retireOn) } : {}) }, productOfferingPrice: refs, lastUpdate: clock.nowUtc(),
    }, { silent: true });
  }
  seedPromotions();
}

/** TMF620 discount prices of the promotions (one per plan, shared by its four terms) + TMF671 Promotion; idempotent (upsert),
 *  so it also runs on a billing that already has data — the existing subscribers keep their products (no promotion for them) */
export function seedPromotions() {
  const vat = (gross: number) => { let net = Math.round(gross / (1 + BILLING.vatRateBp / 10000)); while (withVat(net) > gross) net--; return net; };
  for (const pr of SB_PROMOS) {
    const actions: any[] = [];
    const offerIds: string[] = [];
    for (const [code, price] of SB_PLANS) {
      // versions of the discount price (TMF620 POP version + validFor; endDateTime exclusive). The earlier version is closed,
      // never deleted: products connected under it keep their reference, issued charges keep their frozen amounts
      for (const v of PROMO_PRICE_VERSIONS) {
        const popId = v.version === "1" ? `POP-${pr.id}-DAL${code}` : `POP-${pr.id}-DAL${code}-V${v.version}`;
        const gross = v.floorToTenge ? promoOffMinor(price * 100, pr.pct) : Math.round(price * 100 * pr.pct / 100);
        repo.upsert(C.pop[0], C.pop[1], {
          id: popId, name: `Акция: ${pr.name} (Dalacom ${code})${v.version === "1" ? "" : ` v${v.version}`}`, isBundle: false, lifecycleStatus: v.to ? "Retired" : "Launched", version: v.version,
          description: `Скидка (PriceAlteration) ${pr.pct}% на абонплату интернета POP-DAL${code}-RC первые ${pr.months} мес.; promotion ${pr.id} (TMF671). ${v.note}`,
          priceType: "discount", percentage: pr.pct, recurringChargePeriodType: "month", recurringChargePeriodLength: pr.months,
          price: money(-vat(gross)), popRelationship: [{ id: `POP-DAL${code}-RC`, href: hrefOf("TMF620", "/productOfferingPrice", `POP-DAL${code}-RC`), name: `Dalacom ${code} — абонплата`, relationshipType: "appliesTo" }],
          validFor: { startDateTime: localDateTime(v.from), ...(v.to ? { endDateTime: localDateTime(v.to) } : pr.to ? { endDateTime: localDateTime(pr.to) } : {}) }, lastUpdate: clock.nowUtc(), "@type": "ProductOfferingPrice",
        }, { silent: true });
        actions.push({ id: `${pr.id}-A-DAL${code}${v.version === "1" ? "" : `-V${v.version}`}`, actionType: "discount", actionValue: String(pr.pct), actionEntityRef: { id: popId, href: hrefOf("TMF620", "/productOfferingPrice", popId), name: `Dalacom ${code} v${v.version}`, "@referredType": "ProductOfferingPrice" }, "@type": "PromotionAction" });
        for (const [, suf] of SB_TERMS) {
          const id = `PO-DAL${code}-${suf}`;
          if (!offerIds.includes(id)) offerIds.push(id);
          const o = repo.get(C.offering[0], C.offering[1], id);
          if (o && !(o.productOfferingPrice ?? []).some((r: any) => r.id === popId))
            repo.upsert(C.offering[0], C.offering[1], { ...o, productOfferingPrice: [...(o.productOfferingPrice ?? []), ref(C.pop, popId, `Акция: ${pr.name}${v.version === "1" ? "" : ` v${v.version}`}`)], lastUpdate: clock.nowUtc() }, { silent: true });
        }
      }
    }
    const crit = (id: string, parameter: string, operator: string, value: string) => ({ id, criteriaParameter: parameter, criteriaOperator: operator, criteriaValue: value, "@type": "PromotionCriteria" });
    // 15.12: акцию изменили в консоли (тарифы, срок, окончание) — стартовая загрузка её не перезаписывает; цены скидки выше идемпотентны
    if (getSetting(`promo-edited:${pr.id}`) === "1" && repo.get(C.promotion[0], C.promotion[1], pr.id)) continue;
    repo.upsert(C.promotion[0], C.promotion[1], {
      id: pr.id, name: pr.name, promotionType: "Discount", lifecycleStatus: "Active",
      description: `${pr.name}: −${pr.pct}% к абонплате интернета ${pr.months} мес. с подключения. Цель: новые подключения. Совмещается со Speed Boost и бесплатным месяцем ТВ+: ${pr.combinable ? "да" : "нет"}. Каналы: ${pr.channels}.`,
      validFor: { startDateTime: localDateTime(pr.from), ...(pr.to ? { endDateTime: localDateTime(pr.to) } : {}) }, lastUpdate: clock.nowUtc(),
      pattern: [{
        id: `${pr.id}-P1`, name: pr.name, priority: 1, criteriaGroupLogicalRelationship: "AND", validFor: { startDateTime: localDateTime(pr.from) },
        criteriaGroup: [
          { id: `${pr.id}-G1`, groupName: "Сегмент", criteriaLogicalRelationship: "AND", criteria: [crit(`${pr.id}-C1`, "customerSegment", "=", pr.segment), crit(`${pr.id}-C2`, "productOfferingTerm.months.min", ">=", String(pr.minTerm))], "@type": "PromotionCriteriaGroup" },
          { id: `${pr.id}-G2`, groupName: "Тарифы", criteriaLogicalRelationship: "OR", criteria: offerIds.map((id, i) => crit(`${pr.id}-T${i + 1}`, "productOffering.id", "=", id)), "@type": "PromotionCriteriaGroup" },
        ],
        action: actions, "@type": "PromotionPattern",
      }],
      "@type": "Promotion",
    }, { silent: true });
  }
}

/** the subscriber app, step by step, on TM Forum APIs:
 *  TMF632 Individual → TMF629 Customer → TMF645 checkServiceQualification → TMF646 searchTimeSlot + appointment → TMF622 productOrder */
async function appOrder(name: string, phone: string, offeringId: string, date: string, addressId: string, slotStart: string) {
  const ext = { external: true };
  const [givenName, ...rest] = name.split(" ");
  const contactMedium = [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: phone } }];
  const ind = await repo.create("TMF632", "/individual", { givenName, familyName: rest.join(" "), fullName: name, contactMedium }, ext);
  const cust = await repo.create("TMF629", "/customer", { name, engagedParty: { id: ind.id, name, "@referredType": "Individual" }, contactMedium }, ext);
  const sq = await repo.create("TMF645", "/checkServiceQualification", { instantSyncQualification: true, provideUnavailabilityReason: true,
    serviceQualificationItem: [{ id: "1", service: { serviceSpecification: SERVICE_SPEC, place: [addressRef(addressId)] } }] }, ext);
  if (sq.qualificationResult !== "qualified") throw new Error(`seed: ${addressId} не прошёл проверку: ${JSON.stringify(sq.serviceQualificationItem[0].eligibilityUnavailabilityReason)}`);
  const search = await repo.create("TMF646", "/searchTimeSlot", { relatedPlace: addressRef(addressId) }, ext);
  const slot = search.availableTimeSlot.find((t: any) => t.validFor.startDateTime.startsWith(`${date}T${slotStart}`));
  if (!slot) throw new Error(`seed: нет интервала ${date} ${slotStart}`);
  const apt = await repo.create("TMF646", "/appointment", { validFor: slot.validFor, relatedPlace: addressRef(addressId), relatedParty: [customerRef(cust.id)], category: "installation" }, ext);
  return repo.create(C.order[0], C.order[1], {
    notificationContact: phone, channel: [{ id: "APP", name: "app", "@referredType": "SalesChannel" }],
    relatedParty: [{ id: cust.id, name, role: "Customer", "@referredType": "Customer" }],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: offeringId }, appointment: { id: apt.id, "@referredType": "Appointment" },
      product: { place: [addressRef(addressId)], productCharacteristic: [{ name: "paymentType", value: "prepaid" }] } }],
  }, ext);
}

/** the installer reports the job done (TMF697 PATCH state=completed) → OSS activates the line */
/** pays the whole outstanding debt of an account (a demo payment of the bill amount) */
async function payBill(accountId: string, description: string) {
  const due = balances(accountId).outstanding;
  if (due > 0) await pay(accountId, due / 100, { description });
}
async function installerDone(productId: string) {
  const w = workOrderOfProduct(productId);
  if (w) await repo.patch(WO[0], WO[1], w.id, { state: "completed" }, { external: true });
}
const productOf = (accountId: string) => repo.listByAccount(C.product[0], C.product[1], accountId)[0];
/** tech-accounting orders with a truck roll: installation work order + the installer (as in the tech module's demo data) */
async function installedBy(accountId: string, techOrderId: string) {
  const inst = TECH_ORDER_INSTALLER[techOrderId];
  if (!inst) return;                                   // ORD-21xx: house handed over with an ONT in every flat — no visit, no work order
  const p = productOf(accountId);
  createInstallationWO({ product: p, accountId, customerId: getAccount(accountId)!.customer_id, installerId: inst, techOrderId });
  await installerDone(p.id);
}

/** one business day: operations in one transaction, then OSS confirms (simulator), then the daily tick */
async function at(date: string, fn: () => any) {
  clock.setDate(date);
  await runDailyJobs();                // spec v1.2.1 §5: the 00:00 / 23:59 jobs of every day up to this one
  await tx(async () => { await fn(); });
  await settleActivations();
  await drainOss();
  await tx(() => tick());
  await drainOss();
}

/**
 * Accounts are linked to orders of the DALACOM tech-accounting demo (characteristic techOrderId),
 * so with OSS_MODE=tech the same commands reach that module (commercial_block, profile_change WELCOME-1M …).
 */
export async function seedDemo() {
  channelState.forceSimulator = true;
  try {
    const out = await seedHistory();
    await tx(() => migrateIdentities());     // TMF720: the demo subscribers get their cabinets (one confirmed number — one cabinet)
    return out;
  } finally { channelState.forceSimulator = false; }
}

/** an empty billing (no demo accounts): staff, catalog and the operator — for the acceptance tests of spec 1.2.1 */
export async function seedEmpty(date = "2026-12-01") {
  await tx(() => { wipe(); store.resetSeq(); clock.reset(); seedStaff(); });
  clock.setDate(date, "00:00");
  await tx(() => { seedCatalog(); createParty({ kind: "organization", name: "DALACOM" }, { silent: true, id: "ORG-DALACOM" }); seedAddresses(); });
  await runDailyJobs();
  return { today: clock.today() };
}

/** the demo stand from a clean sheet: the real date (no simulation), catalog, operator, addresses, the whole crew of installers,
 *  revenue sharing — and no demo subscribers: the visit calendar of WFM and the billing date are the same «today» */
export async function seedStand() {
  channelState.forceSimulator = true;
  try {
    await tx(() => { wipe(); store.resetSeq(); clock.reset(); seedStaff(); });
    await tx(() => {
      seedCatalog();
      const op = createParty({ kind: "organization", name: "DALACOM" }, { silent: true, id: "ORG-DALACOM" });
      for (const c of CREW.filter((x) => ["INST-01", "INST-02", "INST-P01"].includes(x.id))) createInstaller(c, { silent: true });
      seedAddresses();
      seedRevenueSharing({ id: op.id, name: "DALACOM" }, TARIFFS.filter((t) => GRID_CATEGORIES.includes(t.category)).filter((t) => !t.status && t.id !== "NET-1").map((t) => ({ id: t.id, name: t.name })));
    });
    ensureCrew();
    await runDailyJobs();
    return { today: clock.today() };
  } finally { channelState.forceSimulator = false; }
}

async function seedHistory() {
  await tx(() => { wipe(); store.resetSeq(); clock.reset(); seedStaff(); });
  clock.setDate("2026-10-01");
  await tx(() => {
    seedCatalog();
    // parties: the operator, installers (TMF632 + TMF669 PartyRole "Installer", same ids as in the tech module), addresses (TMF673)
    const op = createParty({ kind: "organization", name: "DALACOM" }, { silent: true, id: "ORG-DALACOM" });
    for (const c of CREW.filter((x) => ["INST-01", "INST-02", "INST-P01"].includes(x.id))) createInstaller(c, { silent: true });   // остальная бригада нанята 01.12
    seedAddresses();
    seedRevenueSharing({ id: op.id, name: "DALACOM" }, TARIFFS.filter((t) => GRID_CATEGORIES.includes(t.category)).filter((t) => !t.status && t.id !== "NET-1").map((t) => ({ id: t.id, name: t.name })));
  });
  const ids: Record<string, string> = {};
  const acc = async (customer: any, paymentType: string, offeringId: string, startDate: string, techOrderId?: string) =>
    (await createAccount({ customer, paymentType, offeringId, startDate, techOrderId })).account.id as string;
  // 09.12.2026 — запуск линейки Dalacom: первые подключения (новые подключения получают акцию PROMO-001, как в сетке)
  await at("2026-12-09", async () => {
    ids.a1 = await acc({ name: "Айгерим Сейткали", iin: "900101400123", phone: "+7 701 000 11 01", email: "aigerim@example.kz" }, "postpaid", "PO-DAL100-12M", "2026-12-09", "ORD-0901");
    await installedBy(ids.a1, "ORD-0901");
    ids.a2 = await acc({ kind: "organization", name: "ТОО «Арна Логистик»", iin: "180240000017", phone: "+7 727 000 22 02", email: "office@arna.example.kz" }, "postpaid", "PO-DAL500-36M", "2026-12-09", "ORD-2103");
    ids.a4 = await acc({ name: "Ерлан Касымов", iin: "850315300456", phone: "+7 705 000 44 04" }, "prepaid", "PO-DAL100-NONE", "2026-12-09");
    await topup(ids.a4, 15000, "Пополнение через терминал (тест)");
  });
  await at("2026-12-09", () => billingRun({}));
  await at("2027-01-09", async () => {
    ids.a5 = await acc({ name: "Гульнара Нурланова", iin: "920707450789", phone: "+7 777 000 55 05" }, "prepaid", "PO-DAL100-NONE", "2027-01-09", "ORD-2102");
    await topup(ids.a5, 3000, "Пополнение картой (тест)");          // хватит на один месяц по акции — следующий месяц не оплачен
    ids.a6 = await acc({ name: "Мадина Ержанова", iin: "950512450321", phone: "+7 702 000 66 06", email: "madina@example.kz" }, "postpaid", "PO-DAL500-24M", "2027-01-09", "ORD-0803");
    await installedBy(ids.a6, "ORD-0803");
  });
  await at("2027-01-09", () => billingRun({}));
  await at("2027-01-13", async () => {
    await payBill(ids.a1, "Оплата через Kaspi (тест)");               // первый счёт оплачен полностью
    await repo.create(C.paymentMethod[0], C.paymentMethod[1], { name: "Visa Halyk", "@type": "bankCard", cardNumber: "4400 4301 2345 7788", cvv: "123", expirationDate: "2028-09-30T00:00:00Z", brand: "Visa", account: [{ id: ids.a1 }] }, { external: true });
    // BP-13: отчёт TMF737 (реестр выплат инсталляторам) за декабрь формирует оператор
    await runAs(principalByLogin("buh")!, () => repo.create(RS.report[0], RS.report[1], reportRequest("2026-12"), { external: true }));
  });
  await at("2027-01-14", async () => {
    const r = repo.list(RS.report[0], RS.report[1])[0];
    const set = (status: string) => ({ partyRevSharingReportItem: r.partyRevSharingReportItem.map((i: any) => ({ id: i.id, status })) });
    await runAs(principalByLogin("boss-bill")!, () => repo.patch(RS.report[0], RS.report[1], r.id, set("approved"), { external: true }));     // согласует руководитель
    await runAs(principalByLogin("buh")!, () => repo.patch(RS.report[0], RS.report[1], r.id, set("paid"), { external: true }));          // выплачено
  });
  await at("2027-01-18", async () => {
    await pay(ids.a2, 2000, { description: "Частичная оплата по счёту (тест)" });
    ids.a7 = await acc({ name: "Тимур Абенов", iin: "910405300777", phone: "+7 701 000 77 07", email: "timur@example.kz" }, "postpaid", "PO-DAL500-12M", "2027-01-18", "ORD-0703");
    await installedBy(ids.a7, "ORD-0703");
  });
  await at("2027-01-24", async () => {
    ids.a3 = await acc({ name: "Данияр Ахметов", iin: "880220300654", phone: "+7 708 000 33 03" }, "postpaid", "PO-DAL200-12M", "2027-01-24", "ORD-0902");
    await installedBy(ids.a3, "ORD-0902");
    ids.a8 = await acc({ name: "Асель Сарсенова", iin: "960818450222", phone: "+7 747 000 88 08" }, "prepaid", "PO-DAL200-12M", "2027-01-24", "ORD-2101");
    await topup(ids.a8, 20000, "Пополнение через Kaspi (тест)");
    // TMF670: Kaspi с автоплатежом — при нехватке денег на абонплату доплатит ровно недостающее
    await repo.create(C.paymentMethod[0], C.paymentMethod[1], { name: "Kaspi Gold", "@type": "digitalWallet", isPreferred: true, account: [{ id: ids.a8 }],
      description: "Kaspi Pay, токен эквайера (тест)", authorizationCode: "KASPI-TOKEN-DEMO-2101" }, { external: true });
  });
  await at("2027-01-24", () => billingRun({ accountId: ids.a8 }));
  await at("2027-01-25", () => undefined);
  await at("2027-02-02", () => undefined);              // ТОО: счёт 09.01, срок 18.01 + 15 дней → минимальный доступ (TMF622 modify)
  await at("2027-02-08", () => { ensureCrew(); return billingRun({}); });   // в бригаду вышли ещё 4 инсталлятора (INST-03..06)
  await at("2027-02-09", async () => {
    await pay(ids.a6, 2000, { description: "Частичная оплата (тест)" });
    const p3 = repo.list(C.product[0], C.product[1], (p) => p.billingAccount?.id === ids.a3 && !!p.startDate)[0];
    if (p3) changeTariff(p3.id, "PO-DAL500-12M", "2027-02-23");
  });
  clock.setDate(DEMO_TODAY);
  await runDailyJobs();
  await tx(() => tick());
  await drainOss();
  channelState.forceSimulator = false;
  await tx(() => linkServices());     // TMF637 realizingService: products of known tech orders → OSS services
  await tx(() => syncToTech());       // OSS_MODE=tech|tmf: push the current state to OSS
  return ids;
}
