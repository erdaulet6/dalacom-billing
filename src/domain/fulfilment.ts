/**
 * 15.12 (задание пользователя): «Новая опция» в едином каталоге продуктов (TMF620) и способ предоставления услуги.
 *
 * Способы (выбирает администратор при создании опции):
 *   none      — без технической активации: опция начинает работать и начисляться вместе с интернетом (как SIM и ТВ+ сейчас);
 *   oss       — активация через OSS (техучёт);
 *   uto_wfm   — выдача оборудования через УТО и WFM;
 *   external  — активация через внешний сервис;
 *   mobile    — активация через мобильного оператора.
 *
 * Для технических способов нужен профиль активации (настраивается в CRM). Нет подходящего профиля — опцию нельзя опубликовать.
 * ДЕМО-СТЕНД: все технические способы — СИМУЛЯЦИЯ (шаги со статусами и событиями по профилю: сколько секунд на шаг, исход «успех/ошибка»).
 * Команды в техучёт, в УТО/WFM, во внешние сервисы и мобильному оператору НЕ отправляются — это сказано в каждом журнале и в интерфейсе.
 *
 * Деньги (правило задания):
 *   - техническая опция начисляется только после подтверждения успешного предоставления (TMF637 startDate = день подтверждения);
 *   - ошибка активации — startDate нет, денег нет; сотрудник может повторить активацию;
 *   - отключение — начисления прекращаются с даты заявки (terminationDate исключительно — завтра, как при расторжении), запускается
 *     обратный процесс (возврат оборудования, отмена у сервиса/оператора, команда в OSS); по его окончании продукт terminated.
 *
 * Хранение (TM Forum): способ и профиль опции — prodSpecCharValueUse оферты TMF620 (fulfilmentMode, activationProfile);
 * ход предоставления — характеристики подписки TMF637 (activationState, fulfilStage, fulfilLog). Профили активации —
 * расширение DALACOM (settings «activation-profiles»), описано в docs/Опции-способы-предоставления.md.
 */
import { BILLING } from "../config.ts";
import { addDays, clock, localDateTime } from "../clock.ts";
import { getSetting, nextCounter, one, run, seqId, setSetting } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { toMinor, withVat } from "../money.ts";
import { charOf, getAccount, optionHooks, productDoc, productsOf, setChars, syncAccount } from "./accounts.ts";
import { isOption, isSellable, offering, popDoc, trialDaysOf } from "./catalog.ts";
import { C, journal, ref } from "./common.ts";
import { onPrepaidActivated } from "./cycle.ts";
import { notify } from "./notify.ts";
import { optionAllowed, setOptionTariffs } from "./promoAdmin.ts";
import { syncOrdersForProduct } from "./orders.ts";
import { optionLimits } from "./quote.ts";

export type Mode = "none" | "oss" | "uto_wfm" | "external" | "mobile";
export const MODES: Record<Mode, string> = {
  none: "Без технической активации", oss: "Активация через OSS", uto_wfm: "Выдача оборудования через УТО и WFM",
  external: "Активация через внешний сервис", mobile: "Активация через мобильного оператора",
};
/** what a profile of each way must say (the operator types the values — nothing is filled in by the system) */
export const PROFILE_FIELDS: Record<Exclude<Mode, "none">, [key: string, label: string][]> = {
  oss: [["serviceCode", "Код услуги в OSS"]],
  uto_wfm: [["equipment", "Оборудование (модель из каталога УТО)"], ["workType", "Вид работ WFM"]],
  external: [["provider", "Внешний сервис"], ["endpoint", "Адрес API сервиса (необязательно)"]],
  mobile: [["operator", "Мобильный оператор"], ["planCode", "Код тарифа или услуги у оператора"]],
};
const OPTIONAL = new Set(["endpoint"]);
/** the steps of the demo simulation — what the subscriber and the staff see while the service is being provided / taken back */
const STEPS: Record<Exclude<Mode, "none">, { on: string[]; off: string[] }> = {
  oss: { on: ["Команда активации отправлена в OSS", "OSS применила профиль на линии", "OSS подтвердила предоставление услуги"], off: ["Команда отключения отправлена в OSS", "OSS подтвердила отключение"] },
  uto_wfm: { on: ["Оборудование зарезервировано на складе УТО", "Наряд WFM создан и назначен инсталлятору", "Инсталлятор передал оборудование абоненту", "Получение оборудования подтверждено"],
    off: ["Наряд WFM на возврат оборудования создан", "Оборудование возвращено на склад УТО"] },
  external: { on: ["Запрос активации отправлен во внешний сервис", "Сервис создал подписку абонента", "Сервис подтвердил доступ"], off: ["Запрос отмены отправлен во внешний сервис", "Сервис подтвердил отмену"] },
  mobile: { on: ["Запрос активации отправлен мобильному оператору", "Оператор зарезервировал услугу", "Оператор подтвердил активацию"], off: ["Запрос отключения отправлен оператору", "Оператор подтвердил отключение"] },
};
const SIM = " (симуляция демо-стенда)";
const bad = (msg: string, code = "INVALID_OPTION") => new TmfError(422, msg, "Unprocessable Entity", code);

/* ───────── activation profiles (DALACOM extension) ───────── */
export interface Profile { id: string; name: string; mode: Exclude<Mode, "none">; params: Record<string, string>; simulate: { result: "success" | "fail"; stepSec: number; failReason: string }; updated: string }
export const profiles = (): Profile[] => { try { return JSON.parse(getSetting("activation-profiles") ?? "[]"); } catch { return []; } };
export const profileById = (id?: string | null) => (id ? profiles().find((p) => p.id === id) : undefined);
export function saveProfile(input: any, id?: string) {
  const all = profiles();
  const mode = String(input?.mode ?? "") as Exclude<Mode, "none">;
  if (!PROFILE_FIELDS[mode]) throw bad("Способ предоставления профиля: OSS, УТО и WFM, внешний сервис или мобильный оператор", "INVALID_MODE");
  const name = String(input?.name ?? "").trim();
  if (name.length < 3 || name.length > 80) throw bad("Название профиля: от 3 до 80 символов", "INVALID_NAME");
  const params: Record<string, string> = {};
  for (const [k, label] of PROFILE_FIELDS[mode]) {
    const v = String(input?.params?.[k] ?? "").trim();
    if (!v && !OPTIONAL.has(k)) throw bad(`Профиль «${MODES[mode]}»: заполните «${label}»`, "PROFILE_INCOMPLETE");
    if (v) params[k] = v.slice(0, 200);
  }
  const result = input?.simulate?.result === "fail" ? "fail" : "success";
  const stepSec = Math.round(Number(input?.simulate?.stepSec ?? 2));
  if (!Number.isFinite(stepSec) || stepSec < 1 || stepSec > 60) throw bad("Длительность шага симуляции: от 1 до 60 секунд", "INVALID_STEP");
  const failReason = String(input?.simulate?.failReason ?? "").trim().slice(0, 200) || "Внешняя система отказала в предоставлении";
  const prev = id ? all.find((p) => p.id === id) : undefined;
  if (id && !prev) throw new TmfError(404, `Профиль ${id} не найден`, "Not Found", "NOT_FOUND");
  if (prev && prev.mode !== mode && optionsWithProfile(prev.id).length) throw bad(`Профиль ${prev.id} уже используют опции — способ предоставления у него не меняется`, "PROFILE_IN_USE");
  const p: Profile = { id: prev?.id ?? `AP-${String(nextCounter("AP")).padStart(3, "0")}`, name, mode, params, simulate: { result, stepSec, failReason }, updated: clock.nowIso() };
  setSetting("activation-profiles", JSON.stringify(prev ? all.map((x) => (x.id === p.id ? p : x)) : [...all, p]));
  journal(null, "SETTING", `Профиль активации ${p.id} «${p.name}» (${MODES[mode]}) ${prev ? "изменён" : "создан"}; симуляция: ${result === "success" ? "успех" : `ошибка — ${failReason}`}, шаг ${stepSec} с`, { refType: "ActivationProfile", refId: p.id });
  return p;
}

/* ───────── options in the catalog ───────── */
const charUse = (o: any, name: string) => (o?.prodSpecCharValueUse ?? []).find((u: any) => u.name === name)?.productSpecCharacteristicValue?.[0]?.value;
/** the way an option is provided; SIM and ТВ+ (and any option without the characteristic) — none, as before */
export const modeOf = (o: any): Mode => (charUse(o, "fulfilmentMode") as Mode) ?? "none";
export const profileOf = (o: any): string | undefined => charUse(o, "activationProfile");
export const maxQtyOf = (o: any): number => Number(charUse(o, "maxQuantity") ?? 1);
const optionsWithProfile = (pid: string) => repo.list(C.offering[0], C.offering[1], (o) => isOption(o) && profileOf(o) === pid);
/** why an option cannot be published (null — it can) */
export function publishBlocker(o: any): string | null {
  const m = modeOf(o);
  if (m === "none") return null;
  const p = profileById(profileOf(o));
  if (!p) return `Для способа «${MODES[m]}» нужен профиль активации — создайте его в разделе «Профили активации» и выберите в опции`;
  if (p.mode !== m) return `Профиль ${p.id} — для способа «${MODES[p.mode]}», а у опции «${MODES[m]}»`;
  return null;
}
const use = (name: string, value: string | number) => ({ name, valueType: typeof value === "number" ? "integer" : "string", minCardinality: 0, maxCardinality: 1, productSpecCharacteristicValue: [{ value, isDefault: true }] });

export function optionsCatalog() {
  return repo.list(C.offering[0], C.offering[1], (o) => isOption(o)).map((o) => ({
    id: o.id, name: o.name, description: o.description ?? "", lifecycleStatus: o.lifecycleStatus ?? "Launched", sellable: isSellable(o),
    mode: modeOf(o), modeName: MODES[modeOf(o)], profile: profileOf(o) ?? null, maxQuantity: maxQtyOf(o), trialDays: trialDaysOf(o.id),
    builtIn: ["PO-MOB-SIM", "PO-TV-PLUS"].includes(o.id), blocker: publishBlocker(o),
  }));
}

function readOption(input: any, isNew: boolean) {
  const name = String(input?.name ?? "").trim();
  if (name.length < 2 || name.length > 60) throw bad("Название опции: от 2 до 60 символов", "INVALID_NAME");
  const description = String(input?.description ?? "").trim().slice(0, 300);
  const mode = String(input?.mode ?? "none") as Mode;
  if (!MODES[mode]) throw bad("Способ предоставления: один из пяти", "INVALID_MODE");
  const profile = mode === "none" ? null : String(input?.profile ?? "").trim() || null;
  const maxQuantity = Number(input?.maxQuantity ?? 1);
  if (!Number.isInteger(maxQuantity) || maxQuantity < 1 || maxQuantity > 9) throw bad("Сколько штук на лицевой счёт: от 1 до 9", "INVALID_QTY");
  const trialDays = Number(input?.trialDays ?? 0);
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 90) throw bad("Пробный период: от 0 до 90 дней", "INVALID_TRIAL");
  const out: any = { name, description, mode, profile, maxQuantity, trialDays };
  if (isNew) {
    const gross = toMinor(String(input?.priceWithVat ?? "").replace(",", ".").replace(/\s/g, ""), "priceWithVat");
    if (gross <= 0) throw bad("Абонплата должна быть больше нуля (бесплатная опция — через пробный период)", "INVALID_AMOUNT");
    const from = String(input?.validFrom ?? "").trim() || clock.today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from < clock.today()) throw bad(`Начало продаж: не раньше сегодняшнего дня (${clock.today()})`, "INVALID_DATE");
    Object.assign(out, { gross, from });
  }
  return out;
}
function trialPop(id: string, days: number, from: string) {
  return { id, name: `Пробный период ${days} дн.`, isBundle: false, lifecycleStatus: "Launched", version: "1", priceType: "discount", percentage: 100,
    recurringChargePeriodType: "day", recurringChargePeriodLength: days, validFor: { startDateTime: localDateTime(from) }, lastUpdate: clock.nowUtc(), "@type": "ProductOfferingPrice" };
}
/** a new option: TMF620 offering «In design» (not on sale) + its monthly price; published separately */
export function createOption(input: any) {
  const v = readOption(input, true);
  let code = "";
  do code = String(nextCounter("OPT")).padStart(3, "0"); while (offering(`PO-OPT-${code}`));
  const id = `PO-OPT-${code}`, popId = `POP-OPT-${code}-RC`;
  let net = Math.round(v.gross / (1 + BILLING.vatRateBp / 10000));
  while (withVat(net) > v.gross) net--;
  repo.upsert(C.pop[0], C.pop[1], { ...popDoc(popId, `${v.name} — абонплата v1`, net, "1", v.from), "@type": "ProductOfferingPrice" });
  const prices = [ref(C.pop, popId, `${v.name} — абонплата v1`)];
  if (v.trialDays) { repo.upsert(C.pop[0], C.pop[1], trialPop(`POP-OPT-${code}-TRIAL`, v.trialDays, v.from)); prices.push(ref(C.pop, `POP-OPT-${code}-TRIAL`, `Пробный период ${v.trialDays} дн.`)); }
  repo.upsert(C.offering[0], C.offering[1], {
    id, name: v.name, description: v.description || v.name, version: "1", isBundle: false, isSellable: false, lifecycleStatus: "In design",
    category: [{ id: "Опции", name: "Опции" }], validFor: { startDateTime: localDateTime(v.from) }, productOfferingPrice: prices,
    prodSpecCharValueUse: [use("fulfilmentMode", v.mode), ...(v.profile ? [use("activationProfile", v.profile)] : []), use("maxQuantity", v.maxQuantity)],
    lastUpdate: clock.nowUtc(), "@type": "ProductOffering",
  });
  setOptionTariffs(id, { offerings: Array.isArray(input?.offerings) ? input.offerings : [] });
  journal(null, "PRICE_VERSION", `Новая опция «${v.name}» (${id}, TMF620): ${(v.gross / 100).toFixed(2)} ₸ в месяц с НДС с ${v.from}; ${MODES[v.mode as Mode]}${v.profile ? `, профиль ${v.profile}` : ""}; черновик — не продаётся до публикации`, { refType: "ProductOffering", refId: id });
  return optionsCatalog().find((x) => x.id === id);
}
export function updateOption(id: string, input: any) {
  const o = offering(id);
  if (!o || !isOption(o)) throw new TmfError(404, `Опция ${id} не найдена`, "Not Found", "NOT_FOUND");
  if (["PO-MOB-SIM", "PO-TV-PLUS"].includes(id) && input?.mode && input.mode !== "none") throw bad("SIM-карта и ТВ+ работают как раньше — без технической активации", "BUILT_IN");
  const v = readOption({ ...input, priceWithVat: undefined }, false);
  const live = repo.list(C.product[0], C.product[1], (p) => p.productOffering?.id === id && !["terminated", "cancelled"].includes(p.status)).length;
  if (live && v.mode !== modeOf(o)) throw bad(`У опции ${live} подключённых абонентов — способ предоставления не меняется. Снимите опцию с продажи и создайте новую`, "IN_USE");
  const keep = (o.prodSpecCharValueUse ?? []).filter((u: any) => !["fulfilmentMode", "activationProfile", "maxQuantity"].includes(u.name));
  const next = { ...o, name: v.name, description: v.description || o.description, lastUpdate: clock.nowUtc(),
    prodSpecCharValueUse: [...keep, ...(id === "PO-MOB-SIM" || id === "PO-TV-PLUS" ? [] : [use("fulfilmentMode", v.mode), ...(v.profile ? [use("activationProfile", v.profile)] : []), use("maxQuantity", v.maxQuantity)])] };
  // the option on sale must stay publishable: a technical way without a fitting profile takes it off sale until it is set
  const blocker = publishBlocker(next);
  if (blocker && /launched/i.test(String(o.lifecycleStatus))) throw bad(`Опция в продаже: ${blocker}`, "PROFILE_REQUIRED");
  repo.upsert(C.offering[0], C.offering[1], next);
  journal(null, "PRICE_VERSION", `Опция «${v.name}» (${id}) изменена: ${MODES[v.mode as Mode]}${v.profile ? `, профиль ${v.profile}` : ""}`, { refType: "ProductOffering", refId: id });
  return optionsCatalog().find((x) => x.id === id);
}
export function publishOption(id: string, on: boolean) {
  const o = offering(id);
  if (!o || !isOption(o)) throw new TmfError(404, `Опция ${id} не найдена`, "Not Found", "NOT_FOUND");
  if (on) { const b = publishBlocker(o); if (b) throw bad(b, "PROFILE_REQUIRED"); }
  repo.upsert(C.offering[0], C.offering[1], { ...o, isSellable: on, lifecycleStatus: on ? "Launched" : "Retired", lastUpdate: clock.nowUtc() });
  journal(null, "PRICE_VERSION", `Опция «${o.name}» (${id}) ${on ? "опубликована — продаётся" : "снята с продажи; подключённые продолжают работать и начисляться"}`, { refType: "ProductOffering", refId: id });
  return optionsCatalog().find((x) => x.id === id);
}

/* ───────── providing the service (TMF637 subscription of an option) ───────── */
type Log = { at: string; text: string; ok?: boolean };
const logOf = (p: any): Log[] => { try { return JSON.parse(charOf(p, "fulfilLog") ?? "[]"); } catch { return []; } };
const nowIso = () => new Date().toISOString();
const later = (sec: number) => new Date(Date.now() + sec * 1000).toISOString();
const optOf = (p: any) => offering(p?.productOffering?.id ?? "");
export const isTechnical = (p: any) => modeOf(optOf(p)) !== "none";

function save(p: any, chars: Record<string, any>, extra: Record<string, any> = {}) {
  const next = { ...p, ...extra, productCharacteristic: setChars(p.productCharacteristic, chars) };
  repo.upsert(C.product[0], C.product[1], next);
  return next;
}
/** start providing a technical option (its internet works): steps by the profile; money only after success */
export function startFulfilment(productId: string, why: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p || p.startDate || ["terminated", "cancelled"].includes(p.status)) return;
  const o = optOf(p), mode = modeOf(o) as Exclude<Mode, "none">, prof = profileById(profileOf(o));
  if (mode === ("none" as any)) return;
  const acc = p.billingAccount.id;
  if (!prof) {
    save(p, { activationState: "failed", fulfilError: "Нет профиля активации", fulfilLog: JSON.stringify([...logOf(p), { at: nowIso(), text: "Нет профиля активации — предоставление не начато", ok: false }]) });
    journal(acc, "ACTIVATION", `«${p.name}» (${p.id}): нет профиля активации — предоставление не начато, деньги не начисляются`, { refType: "Product", refId: p.id });
    return;
  }
  const log = [...logOf(p), { at: nowIso(), text: `${MODES[mode]}: начато (${why}), профиль ${prof.id}${SIM}` }];
  save(p, { activationState: "activating", fulfilmentMode: mode, activationProfile: prof.id, fulfilStage: 0, fulfilNextAt: later(prof.simulate.stepSec), fulfilError: "", fulfilLog: JSON.stringify(log) });
  journal(acc, "ACTIVATION", `«${p.name}» (${p.id}): предоставление начато — ${MODES[mode]}, профиль ${prof.id}${SIM}. Начисление начнётся после подтверждения`, { refType: "Product", refId: p.id });
  notify(acc, "order_accepted", `opt-start:${p.id}:${log.length}`, `«${p.name}» подключается. Начислять начнём только после того, как услуга заработает.`);
}

/** is any provision / take-back due now? A cheap read (no transaction) — the 1-second timer opens a transaction only when needed */
export function fulfilmentDue() {
  const now = nowIso();
  return one<any>(`SELECT 1 FROM res WHERE coll = '/product' AND (body LIKE '%"activating"%' OR body LIKE '%"deactivating"%') LIMIT 1`) != null
    && repo.list(C.product[0], C.product[1], (p) => ["activating", "deactivating"].includes(String(charOf(p, "activationState") ?? "")) && String(charOf(p, "fulfilNextAt") ?? "") <= now).length > 0;
}
/** one step of every running provision / take-back (the demo simulation; called every second) */
export function fulfilmentTick() {
  const due = repo.list(C.product[0], C.product[1], (p) => ["activating", "deactivating"].includes(String(charOf(p, "activationState") ?? "")) && String(charOf(p, "fulfilNextAt") ?? "") <= nowIso());
  for (const p of due) {
    const mode = String(charOf(p, "fulfilmentMode")) as Exclude<Mode, "none">, prof = profileById(String(charOf(p, "activationProfile") ?? ""));
    const st = String(charOf(p, "activationState")), stage = Number(charOf(p, "fulfilStage") ?? 0), steps = STEPS[mode]?.[st === "activating" ? "on" : "off"] ?? [];
    const acc = p.billingAccount.id, step = prof?.simulate.stepSec ?? 2;
    const log = logOf(p);
    // activation: the profile decides the outcome at the last step; taking back always completes in the demo
    if (st === "activating" && stage === steps.length - 1 && prof?.simulate.result === "fail") {
      const why = prof.simulate.failReason;
      save(p, { activationState: "failed", fulfilError: why, fulfilNextAt: "", fulfilLog: JSON.stringify([...log, { at: nowIso(), text: `Ошибка: ${why}${SIM}`, ok: false }]) });
      journal(acc, "ACTIVATION", `«${p.name}» (${p.id}): предоставление не удалось — ${why}${SIM}. Деньги не начислены`, { refType: "Product", refId: p.id });
      notify(acc, "order_accepted", `opt-fail:${p.id}:${log.length}`, `Не удалось подключить «${p.name}»: ${why}. Деньги не списаны — мы повторим подключение и сообщим.`);
      continue;
    }
    const text = steps[stage] ?? "Шаг";
    const nextLog = [...log, { at: nowIso(), text: `${text}${SIM}`, ok: true }];
    if (stage < steps.length - 1) { save(p, { fulfilStage: stage + 1, fulfilNextAt: later(step), fulfilLog: JSON.stringify(nextLog) }); continue; }
    if (st === "activating") {
      // success: charging starts today (the trial moves the first charge), prepaid — the first debit of the option now
      const today = clock.today(), trial = trialDaysOf(p.productOffering.id);
      const fresh = save(p, { activationState: "active", activationDate: today, fulfilNextAt: "", fulfilLog: JSON.stringify(nextLog), ...(trial ? { chargeFrom: addDays(today, trial) } : {}) }, { startDate: localDateTime(today), status: "active" });
      journal(acc, "ACTIVATION", `«${p.name}» (${p.id}) предоставлена — ${MODES[mode]}${SIM}: начисление с ${trial ? addDays(today, trial) : today}`, { refType: "Product", refId: p.id });
      if (getAccount(acc)?.payment_type === "prepaid") onPrepaidActivated(acc, fresh.id, today);
      syncOrdersForProduct(fresh.id);
      syncAccount(acc);
      notify(acc, "activated", `opt-ok:${p.id}`, `«${p.name}» работает!${trial ? ` Первые ${trial} дней бесплатно.` : ""}`);
    } else {
      save(p, { activationState: "terminated", fulfilNextAt: "", fulfilLog: JSON.stringify(nextLog) }, { status: "terminated" });
      journal(acc, "TERMINATION", `«${p.name}» (${p.id}) отключена — ${MODES[mode]}${SIM}: обратный процесс завершён`, { refType: "Product", refId: p.id });
      notify(acc, "disconnected", `opt-off:${p.id}`, `«${p.name}» отключена. Начисления прекращены.`);
    }
  }
}

/** an option is turned off: charges stop from tomorrow (today is the last charged day), a technical one runs the reverse process */
export function stopOption(productId: string, by: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p || !isOption(optOf(p))) throw new TmfError(404, `Опция ${productId} не найдена`, "Not Found", "NOT_FOUND");
  if (["terminated", "cancelled"].includes(p.status) || charOf(p, "activationState") === "deactivating") throw new TmfError(409, `«${p.name}» уже отключается или отключена`, "Conflict", "ALREADY_OFF");
  const acc = p.billingAccount.id, today = clock.today();
  if (!p.startDate) {
    // never provided (activating or failed): cancelled, no money was charged
    save(p, { activationState: "cancelled", fulfilNextAt: "", fulfilLog: JSON.stringify([...logOf(p), { at: nowIso(), text: `Подключение отменено (${by})` }]) }, { status: "cancelled" });
    journal(acc, "TERMINATION", `«${p.name}» (${p.id}): подключение отменено до предоставления (${by}) — начислений не было`, { refType: "Product", refId: p.id });
    return repo.get(C.product[0], C.product[1], p.id);
  }
  run("DELETE FROM prepaid_cycle WHERE product_id=?", p.id);                         // аванс: следующих списаний по опции нет
  const end = `${addDays(today, 1)}T00:00:00+05:00`;
  const mode = isTechnical(p) ? (String(charOf(p, "fulfilmentMode") || modeOf(optOf(p))) as Exclude<Mode, "none">) : null;
  if (!mode) {
    save(p, { activationState: "terminated" }, { status: "terminated", terminationDate: end });
    journal(acc, "TERMINATION", `«${p.name}» (${p.id}) отключена (${by}): начисление по ${today} включительно`, { refType: "Product", refId: p.id });
    notify(acc, "disconnected", `opt-off:${p.id}`, `«${p.name}» отключена. Начисления прекращены.`);
  } else {
    const step = profileById(String(charOf(p, "activationProfile") ?? profileOf(optOf(p)) ?? ""))?.simulate.stepSec ?? 2;
    save(p, { activationState: "deactivating", fulfilmentMode: mode, fulfilStage: 0, fulfilNextAt: later(step), fulfilLog: JSON.stringify([...logOf(p), { at: nowIso(), text: `Отключение начато (${by})${SIM}` }]) }, { terminationDate: end });
    journal(acc, "TERMINATION", `«${p.name}» (${p.id}): отключение (${by}) — начисление по ${today} включительно, запущен обратный процесс: ${MODES[mode]}${SIM}`, { refType: "Product", refId: p.id });
  }
  syncAccount(acc);
  return repo.get(C.product[0], C.product[1], p.id);
}
/** a failed provision is started again by the staff */
export function retryOption(productId: string, by: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p || charOf(p, "activationState") !== "failed") throw new TmfError(409, "Повторить можно только неудавшееся подключение", "Conflict", "NOT_FAILED");
  startFulfilment(productId, `повтор: ${by}`);
  return repo.get(C.product[0], C.product[1], productId);
}
/** a new option to a working internet subscription (staff, CRM): mode none — starts at once, technical — the provision starts */
export function addOption(internetId: string, offeringId: string, quantity = 1, by = "сотрудник") {
  const inet = repo.get(C.product[0], C.product[1], internetId);
  if (!inet || isOption(offering(inet.productOffering?.id))) throw new TmfError(404, `Подписка на интернет ${internetId} не найдена`, "Not Found", "NOT_FOUND");
  if (!inet.startDate || inet.status !== "active") throw bad("Опцию подключают к работающему интернету", "INTERNET_NOT_ACTIVE");
  const o = offering(offeringId);
  if (!o || !isOption(o) || !isSellable(o)) throw bad("Опция не найдена или не продаётся", "OPTION_NOT_SELLABLE");
  if (!optionAllowed(o.id, inet.productOffering.id)) throw bad(`«${o.name}» не подключается к «${inet.name}»`, "OPTIONS_NOT_ALLOWED");
  const q = Number(quantity);
  const acc = inet.billingAccount.id;
  const max = o.id === "PO-MOB-SIM" ? optionLimits("PO-MOB-SIM").max : maxQtyOf(o);
  const have = productsOf(acc).filter((x) => x.productOffering?.id === o.id && !["terminated", "cancelled"].includes(x.status)).length;
  if (!Number.isInteger(q) || q < 1 || have + q > max) throw bad(`«${o.name}»: не больше ${max} на лицевой счёт (уже ${have})`, "OPTION_LIMIT");
  const today = clock.today(), out: string[] = [];
  for (let k = 0; k < q; k++) {
    const kp: any = productDoc({ id: seqId("PRD"), offeringId: o.id, accountId: acc, requestedDate: today, status: "pendingActive",
      relationship: [{ relationshipType: "reliesOn", product: ref(C.product, inet.id, inet.name) }] });
    if (inet.place) kp.place = inet.place;
    repo.upsert(C.product[0], C.product[1], kp);
    out.push(kp.id);
    if (modeOf(o) === "none") {
      const trial = trialDaysOf(o.id);
      const fresh = save(kp, { activationState: "active", activationDate: today, ...(trial ? { chargeFrom: addDays(today, trial) } : {}) }, { startDate: localDateTime(today), status: "active" });
      if (getAccount(acc)?.payment_type === "prepaid") onPrepaidActivated(acc, fresh.id, today);
      journal(acc, "ACTIVATION", `«${o.name}» (${kp.id}) подключена к «${inet.name}» (${by}) с ${today}${trial ? `: ${trial} дней бесплатно` : ""}`, { refType: "Product", refId: kp.id });
    } else startFulfilment(kp.id, `подключение к работающему интернету: ${by}`);
  }
  syncAccount(acc);
  return out.map((id) => repo.get(C.product[0], C.product[1], id));
}
// the activation of the internet starts the technical options ordered with it (accounts.activateProduct calls through this hook)
optionHooks.start = startFulfilment;
