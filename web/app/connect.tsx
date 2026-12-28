/**
 * Connection flow of the subscriber app. The subscriber types the address; the network check (TMF645) tells whether an ONT is
 * already installed in the flat:
 *   ONT installed (some Manshuk houses) → scan the QR code on the ONT → Wi-Fi name and password →
 *     tariff (Welcome · 1 Мбит/с is free and always on) → name and phone confirmed by an SMS code → Apple Pay for a paid
 *     tariff → the line is switched on at once (TMF622 order without a work order, TMF654 top-up).
 *   no ONT → tariff → visit date in a calendar and a time window (TMF646) → name and phone → order (TMF622) → WFM assigns
 *     an installer automatically (TMF697 work order); the job lands in the installer app, he goes and connects the flat.
 */
import { useLang } from "./lang.tsx";
import { useEffect, useRef, useState } from "react";
import { Emblem, Icon, Wordmark } from "../icons.tsx";
import { Scanner } from "./scanner.tsx";
import { SmsBanner } from "./smsbanner.tsx";
import { toStand } from "./showroom.tsx";
import { live } from "../live.ts";
import { Builder, SIM_ID, TV_ID, yearsLabel, type Promo, type Sel } from "./builder.tsx";
import { MiniMap } from "./installer.tsx";
import { houseLabel, toLatLon, toXY, useVpts } from "./vmap.tsx";
import { Map3D, type Map3DApi } from "./map3d.tsx";
import { freeOnt } from "./portal.tsx";
import { deviceToken, StepUp } from "./identity.tsx";
import { api, ApiError, appToken, goHome, D, TA, TMF, addDays, DayMon, dd, gridTariffs, defaultPlan, initials, MGEN, MONTHS, MONTHS_FULL, PhoneInput, planName, priceOf, QrSvg, slotLabel, speedOf, tg, tgm, tgp, toTop, uid, wdOf } from "./shared.tsx";
import { OFFER_PDF, OfferScreen } from "./offer.tsx";
import { ConnectionCard } from "./connection.tsx";
import { CodeWait, mmss, plain, useCountdown, waitOf } from "./countdown.tsx";
import { OutageBanner } from "./outage.tsx";
import { Appear, LoadError, Skeleton, SkeletonAvatar, SkeletonBlock, SkeletonCalendar, SkeletonCard, SkeletonSlots, SkeletonText } from "./skeleton.tsx";

const placeRef = (a: any) => ({ id: a.id, href: a.href, name: a.name, role: "installationAddress", "@referredType": "GeographicAddress" });
const SERVICE = { id: "CFS_InternetAccess_GPON", name: "Домашний интернет GPON", "@referredType": "ServiceSpecification" };
const charOf = (svc: any, name: string) => svc?.serviceCharacteristic?.find((c: any) => c.name === name)?.value;

/** TMF645: can the place be connected, and is an ONT already there */
export async function qualify(a: any) {
  const r = await api("POST", TA.sq, { instantSyncQualification: true, provideUnavailabilityReason: true, serviceQualificationItem: [{ id: "1", service: { serviceSpecification: SERVICE, place: [placeRef(a)] } }] });
  const it = r.serviceQualificationItem[0];
  const ok = it.qualificationResult === "qualified";
  const route = charOf(it.service, "routeLengthToCabinet");
  const cab = it.service?.supportingResource?.[0]?.id;
  // 15.12: the points of the TMF645 answer for the demo stand — only what the answer really carries; the equipment state is not part of it
  const why = it.eligibilityUnavailabilityReason?.[0]?.code as string | undefined;
  const fp = charOf(it.service, "freePorts"), ff = charOf(it.service, "freeFlats"), sc = charOf(it.service, "servingCabinet");
  const checks: SqCheck[] = [
    { k: "Адрес в техучёте", v: why === "ADDRESS_NOT_FOUND" ? "не найден" : "найден", s: why === "ADDRESS_NOT_FOUND" ? "bad" : "ok" },
    { k: "Покрытие GPON", v: why === "OUT_OF_COVERAGE" ? "вне зоны" : why === "SURVEY_REQUIRED" ? "не подтверждено" : "есть", s: why === "OUT_OF_COVERAGE" || why === "SURVEY_REQUIRED" ? "bad" : "ok" },
    { k: "Обслуживающая ОРК", v: sc ? String(sc) : "не назначена", s: sc ? "ok" : "bad" },
    { k: ff != null ? "Свободные квартиры" : "Свободные порты", v: String(ff ?? fp ?? "—"), s: Number(ff ?? fp ?? 0) > 0 ? "ok" : "bad" },
    { k: "Состояние оборудования", v: "не проверяется", s: "skip" },
    { k: "ONT в доме", v: charOf(it.service, "ontInstalled") ? "есть — без выезда" : "нет — визит инсталлятора", s: "ok" },
    { k: "Услуга", v: ok ? "можно подключить" : "сейчас нельзя", s: ok ? "ok" : "bad" },
  ];
  return { ...a, available: ok, ont: !!charOf(it.service, "ontInstalled"), flats: Number(charOf(it.service, "flatCount") ?? 0) || undefined, sq: r.id, checks,
    verdict: ok ? (route != null ? `${route} м до шкафа ${String(cab ?? "").replace(/^.*\((\d)\)\/(\d+)$/, "$1/$2")}` : "") : it.eligibilityUnavailabilityReason?.[0]?.label ?? "Подключение недоступно" };
}

/** the demo stand (web/stand) shows the subscriber's way as a business process: each step of this screen is told to the parent page.
 *  A normal tab does nothing, unless its owner agreed to show this phone on the stand (showroom.tsx). */
export type SqCheck = { k: string; v: string; s: "ok" | "bad" | "skip" };
export const tell = (step: string, text: string, state: "done" | "bad" | "run" | "wait" = "done", checks?: SqCheck[]) => {
  toStand({ type: "dalacom:journey", step, text, state, at: new Date().toISOString(), ...(checks ? { checks } : {}) });
};
/** the stand's WFM lane follows the calendar (14.12): open → date → time (WFM checks) → held (time + installer) | conflict; released / left */
export const tellWfm = (phase: "open" | "date" | "time" | "held" | "conflict" | "released" | "left", extra: { date?: string; time?: string } = {}) => {
  toStand({ type: "dalacom:wfm", phase, ...extra, at: new Date().toISOString() });
};

/** why an address cannot be connected right now: a clear title per reason, not one generic refusal */
export function whyNot(v: string = "") {
  if (/Все квартиры/i.test(v)) return { kind: "connected", cls: "on", icon: "check", title: "Все квартиры уже подключены", text: "В этом доме интернет DALACOM работает в каждой квартире. Если это ваша — управляйте подключением в кабинете." };
  if (/уже подключён/i.test(v)) return { kind: "connected", cls: "on", icon: "check", title: "Этот дом уже подключён", text: "По этому адресу интернет DALACOM уже работает. Если это ваш дом — управляйте подключением в кабинете." };
  if (/уже оформлена заявка/i.test(v)) return { kind: "pending", cls: "info", icon: "clock", title: "По этому дому уже есть заявка", text: "Инсталлятор приедет в назначенный день. Статус заявки — в кабинете." };
  if (/Нет техвозможности/i.test(v)) return { kind: "far", cls: "info", icon: "pin", title: "Дом пока далеко от оптики", text: "Ближайший шкаф сети дальше, чем можно провести кабель к дому. Сеть Маншука расширяется — оставьте заявку в поддержке 7799." };
  if (/Нет свободных портов/i.test(v)) return { kind: "ports", cls: "info", icon: "clock", title: "Все порты в шкафу заняты", text: "Добавим порты и подключим вас в первую очередь — оставьте заявку в поддержке 7799." };
  if (/Социальный/i.test(v)) return { kind: "social", cls: "info", icon: "info", title: "Социальный объект", text: "Школы, ФАП и акимат подключает оператор по отдельному договору." };
  return { kind: "survey", cls: "info", icon: "info", title: "Нужно обследование дома", text: v || "Техническую возможность подтвердит инженер на месте." };
}

type Step = "addr" | "qr" | "self" | "activating" | "tariff" | "date" | "contacts" | "booked";
const FLOW: Record<string, Step[]> = { self: ["addr", "qr", "self"], visit: ["addr", "tariff", "date", "contacts"] };
/** the heading of each step (the user's mockup «Четыре экрана DALACOM»: Ваш адрес → Ваш тариф → Визит инсталлятора → Проверьте заявку) */
const TITLE: Record<Step, string> = { addr: "Ваш адрес", qr: "Быстрое подключение", self: "Быстрое подключение", activating: "Подключаем", tariff: "Ваш тариф", date: "Визит инсталлятора", contacts: "Проверьте заявку", booked: "Заявка принята" };

export function Connect({ onBack, onDone, onAccount, onInstaller, preAddr, preTariff, preOnt, preMonths, preSims, preTv, preExtras, me, qr }: {
  onBack: () => void; onDone: (acc: string) => void; /** the order opened a billing account: remembered at once, however this screen is left */ onAccount?: (acc: string) => void; onInstaller: (id: string, account?: string) => void; preAddr?: string | null; preTariff?: string; preOnt?: string | null; preMonths?: number; preSims?: number; preTv?: boolean; preExtras?: Record<string, number>;
  /** «Подключиться по QR модема» (the user, 10.12): start at the scanner — the address comes from the ONT */
  qr?: boolean;
  /** signed in: the new connection opens one more billing account (ЛС) of the same customer — no name, phone or SMS again */
  me?: { customerId: string; name: string; phone: string } | null;
}) {
  const [step, setStep] = useState<Step>(qr && !preOnt ? "qr" : "addr");
  const [dir, setDir] = useState<"fwd" | "back">("fwd");          // which way the next screen slides in
  useEffect(() => { toTop(); }, [step]);
  useEffect(() => { tell("start", qr ? "Подключение по QR модема" : "Нажал «Подключить интернет»"); }, []);
  const [addr, setAddr] = useState<any>();
  const [checking, setChecking] = useState(false);
  const [ont, setOnt] = useState<any>();
  /** QR on an ONT with the previous tenant's contract → the tenant change (doc S5) */
  const [tko, setTko] = useState<any>();
  const [tariff, setTariff] = useState<any>();
  const [slot, setSlot] = useState<any>();
  /** the visit time held in WFM the moment it is picked (TMF646 initialized, installer fixed; no work order before the order).
   *  key: the release key of this hold (X-Hold-Key) — only this screen can let it go */
  const hold = useRef<{ apt: any; key: string; at: number; start: string } | null>(null);
  const holdSeq = useRef(0);
  const [holding, setHolding] = useState(false);
  const [conflict, setConflict] = useState<{ msg: string; alt: any[]; n: number }>();
  const [holdErr, setHoldErr] = useState<string>();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("+7 ");
  const [agree, setAgree] = useState(false);
  const [promo, setPromo] = useState(false);                       // «Хочу получать специальные предложения» (the mockup), optional
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [key] = useState(uid);
  /** one booking attempt = its own idempotency keys: a retry after a refused order is a new request (TMF idempotency) */
  const attempt = useRef(0);
  const [account, setAccount] = useState<string>();
  // the demo stand (web/stand) follows this account from the moment the order exists, before the cabinet is opened
  useEffect(() => { if (account) toStand({ type: "dalacom:account", account }); }, [account]);
  useEffect(() => { if (account) onAccount?.(account); }, [account]);
  const [pay, setPay] = useState(false);
  const [allT, setAllT] = useState<any[]>([]);
  // SIM cards and ТВ+ ordered with the internet (TMF622 items reliesOn it); undefined until the Helper reports — then its catalog defaults apply
  const [sims, setSims] = useState<number | undefined>(preSims);
  const [tv, setTv] = useState<boolean | undefined>(preTv);
  const [xs, setXs] = useState<Record<string, number>>(preExtras ?? {});   // 15.12: other options of the catalog
  const [months, setMonths] = useState<number>(preMonths ?? 0);    // contract term of the chosen offering: 0 / 12 / 24 / 36
  const [monthly, setMonthly] = useState<number>();               // the Helper total per month (tiyn), the server recomputes it
  const [firstMonth, setFirstMonth] = useState<number>();         // the first month (ТВ+ free for 30 days, the promotion)
  const [action, setAction] = useState<Promo>();                 // TMF671 promotion of a new connection (shown; the server writes it on the product)
  const pickPlan = (s: Sel) => { setTariff(s.offering); setSims(s.sims); setTv(s.tv); setXs(s.extras ?? {}); setMonths(s.months); setMonthly(s.totalMinor); setFirstMonth(s.firstMonthMinor); setAction(s.promo); };
  const priceNow = tariff ? monthly ?? priceOf(tariff) : 0;
  const payNow = tariff ? firstMonth ?? priceNow : 0;
  const extras = [tv ? "ТВ+" : "", sims ? `${sims} SIM` : "", ...Object.entries(xs).map(([id, n]) => `${allT.find((t: any) => t.id === id)?.name ?? id}${n > 1 ? ` × ${n}` : ""}`)].filter(Boolean).join(" и ");
  const [otp, setOtp] = useState<string>();                 // confirmed SMS code of the phone
  const [ptype, setPtype] = useState<"prepaid" | "postpaid">("prepaid");   // TMF666 accountType of the new ЛС
  // the house was chosen on the village map at the first step: its id and coordinates (TMF673 geographicLocation) go with the
  // order to CRM, OSS, УТО and WFM — the phone's geolocation is not asked again (13.12); a new house = back to the map
  const houseGeo = (a: any): Geo | undefined => { const b = a?.geographicLocation?.bbox; return Array.isArray(b) && b.length >= 2 && Number.isFinite(+b[0]) && Number.isFinite(+b[1]) ? { lat: +b[1], lon: +b[0] } as Geo : undefined; };
  const geo = houseGeo(addr);
  const [ssid, setSsid] = useState("");

  useEffect(() => {
    api("GET", `${D}/tariffs`).then((t: any[]) => {
      const g = gridTariffs(t);
      setAllT(t);
      setTariff(g.find((x) => x.id === preTariff) ?? defaultPlan(t) ?? g[0]);
    });
    if (preOnt) scanned(preOnt);
    else if (preAddr) api("GET", `${TA.address}/${encodeURIComponent(preAddr)}`).then((a) => pick(a, true), () => undefined);
  }, []);

  /** a house chosen on the map or in the search: TMF645 says whether it can be connected and whether an ONT is there.
   *  auto: the address came from the Map tab — go straight on when it can be connected */
  const asked = useRef(0);
  const pick = async (a: any, auto = false) => {
    const n = ++asked.current;
    setChecking(true); setAddr({ ...a, checking: true });
    tell("house", `Выбрал дом: ${String(a.name ?? "").replace(/^(с\.\s*)?Маншук,\s*/, "")}`); tell("sq", "Проверяем, можно ли подключить", "run");
    try { const v = await qualify(a); if (n !== asked.current) return; setAddr(v);
      tell("sq", v.available ? `Подключение доступно${v.verdict ? ` · ${v.verdict}` : ""}` : `Нельзя подключить сейчас: ${whyNot(v.verdict).title}`, v.available ? "done" : "bad", v.checks); if (auto && v.available) go(v.ont ? "qr" : "tariff"); }
    catch { if (n === asked.current) setAddr({ ...a, available: false, verdict: "", failed: true }); }
    finally { if (n === asked.current) setChecking(false); }
  };
  const pickId = (id: string) => { if (addr?.id === id) return; api("GET", `${TA.address}/${encodeURIComponent(id)}`).then((a) => pick(a), () => undefined); };
  async function scanned(serial: string) {
    setErr(undefined);
    try {
      const o = await api("GET", `${D}/app/ont/${encodeURIComponent(serial)}`);
      if (o.taken) { setTko(o); go("qr"); return; }
      setTko(undefined);
      const a = await api("GET", `${TA.address}/${encodeURIComponent(o.address.id)}`);
      setAddr({ ...a, available: true, ont: true }); setOnt(o); setSsid(`DALACOM-${o.serial.slice(-3)}`); go("self");
    } catch (e: any) { setErr(e.message); }
  }
  const flow = FLOW[step === "addr" ? (addr?.ont ? "self" : "visit") : ["qr", "self", "activating"].includes(step) ? "self" : "visit"];
  const idx = flow.indexOf(step);
  /** move to a step; the screen slides in from the side it comes from */
  function go(s: Step) { setErr(undefined); setDir(flow.indexOf(s) >= 0 && flow.indexOf(s) < idx ? "back" : "fwd"); setStep(s); }
  // the stand: the step the subscriber has just finished (forward only)
  const prevStep = useRef<Step>(step);
  // the stand (14.12): the screen the subscriber is on is the CURRENT step (outline + pulse, no check yet); leaving it back — upcoming again
  const RUN: Partial<Record<Step, [string, string]>> = { addr: ["house", "выбирает дом на карте"], tariff: ["tariff", "выбирает тариф"], date: ["slot", "выбирает время визита инсталлятора"], contacts: ["phone", "подтверждает телефон по SMS"] };
  const running = useRef<string | null>(null);
  const runNow = (key: string | null, text = "") => {
    if (running.current && running.current !== key) tell(running.current, "", "wait");
    running.current = key;
    if (key) tell(key, text, "run");
  };
  useEffect(() => {
    const was = prevStep.current; prevStep.current = step;
    if (dir !== "back") {
      if (was === "tariff" && step === "date" && tariff) { running.current = null; tell("tariff", `Тариф: ${tariff.name}${months ? ` на ${months / 12} ${months === 12 ? "год" : "года"}` : " без договора"}${extras ? ` + ${extras}` : ""}`); }
      if (was === "date" && step === "contacts" && slot) { running.current = null; tell("slot", `Визит: ${dd(slot.validFor.startDateTime.slice(0, 10))}, ${slotLabel(slot)}`); }
      if (step === "qr") { running.current = null; tell("tariff", "Модем уже дома — подключение без выезда"); }
    }
    const r = RUN[step];
    if (r && !(step === "contacts" && otp)) runNow(r[0], r[1]);
    else if (!r) runNow(null);
  }, [step]);
  useEffect(() => { if (otp) { running.current = null; tell("phone", "Телефон подтверждён по SMS"); runNow("order", "проверяет и оформляет заявку"); } }, [otp]);
  const back = () => { setErr(undefined); if (idx > 0) { setDir("back"); setStep(flow[idx - 1]); } else onBack(); };

  const contactsOk = me ? agree : name.trim().length >= 2 && !!otp && agree;
  const free = !!tariff && priceNow === 0;
  /** the SMS confirmation lives 5 minutes: when the server no longer accepts it, «подтверждён» goes away and «Получить код» is back */
  const codeGone = (e: any) => { if (e instanceof ApiError && e.code === "PHONE_NOT_CONFIRMED") setOtp(undefined); };
  const party = async () => {
    if (me) return { id: me.customerId, name: me.name };
    // the confirmed phone may already be a TMF629 Customer (registered in the app): order as that customer, never a second one
    const mine = await api("GET", `${D}/app/me`).catch(() => null);
    if (mine?.customer) return { id: mine.customer.id, name: mine.customer.name };
    const [givenName, ...rest] = name.trim().split(/\s+/);
    const contactMedium = [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: phone } }];
    const ind = await api("POST", TA.individual, { givenName, familyName: rest.join(" "), fullName: name.trim(), contactMedium }, `${key}-party`);
    return api("POST", TA.customer, { name: name.trim(), engagedParty: { id: ind.id, name: name.trim(), "@referredType": "Individual" }, contactMedium }, `${key}-customer`);
  };
  const order = (cust: any, extra: any, chars: any[]) => api("POST", `${TMF.order}/productOrder`, {
    notificationContact: me?.phone ?? phone, channel: [{ id: "APP", name: "app", "@referredType": "SalesChannel" }],
    relatedParty: [{ id: cust.id, name: cust.name, role: "Customer", "@referredType": "Customer" }],
    note: [{ text: "Абонент принял договор-оферту в приложении DALACOM" }, ...(me ? [{ text: `Ещё один лицевой счёт абонента ${me.name}: вход в кабинет по SMS-коду` }] : otp ? [{ id: otp, author: "SMS", text: `Телефон ${phone} подтверждён SMS-кодом — договор-оферта подписан` }] : []),
      ...(geo ? [{ text: `Дом выбран на карте села: ${addr.name} (${addr.geographicLocation?.name ?? addr.id}), координаты из справочника адресов` }] : []),
      ...(promo ? [{ text: "Абонент согласился получать специальные предложения DALACOM" }] : [])],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: tariff.id, name: tariff.name }, ...extra,
      product: { place: [placeRef(addr)], productCharacteristic: [{ name: "paymentType", value: priceOf(tariff) > 0 ? ptype : "prepaid" }, ...(priceOf(tariff) > 0 ? [{ name: "contractTermMonths", value: months }] : []),
        ...(geo ? [{ name: "geoLocation", value: `${geo.lat.toFixed(6)},${geo.lon.toFixed(6)}` }] : []), ...chars] } },
      // options of the internet: each one its own item related to it (TMF622 productOrderItemRelationship reliesOn)
      ...(tv ? [{ id: "tv", action: "add", productOffering: { id: TV_ID }, productOrderItemRelationship: [{ id: "1", relationshipType: "reliesOn" }] }] : []),
      ...Array.from({ length: sims ?? 0 }, (_, k) => ({ id: `sim${k + 1}`, action: "add", productOffering: { id: SIM_ID }, productOrderItemRelationship: [{ id: "1", relationshipType: "reliesOn" }] })),
      ...Object.entries(xs).flatMap(([oid, n]) => Array.from({ length: n }, (_, k) => ({ id: `x-${oid}-${k + 1}`, action: "add", productOffering: { id: oid }, productOrderItemRelationship: [{ id: "1", relationshipType: "reliesOn" }] })))],
    // the monthly sum shown in the Helper: the server recomputes it and refuses the order if the catalog price changed
    ...(monthly != null ? { orderTotalPrice: [{ priceType: "recurring", recurringChargePeriod: "month", price: { taxIncludedAmount: { unit: "KZT", value: monthly / 100 } } }] } : {}),
  }, `${key}-order-${attempt.current}`);

  /** ONT branch: order without a visit, then Apple Pay tops the balance up with the first month — OSS switches the line on */
  const paySelf = async () => {
    const cust = await party();
    const o = await order(cust, {}, [{ name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: ont.serial },
      ...(ssid.trim() ? [{ name: "wifiSsid", value: ssid.trim() }] : [])]);
    const acc = o.billingAccount.id;
    if (payNow > 0 && ptype === "prepaid") await api("POST", `${TMF.prepay}/topupBalance`, { amount: { amount: payNow / 100, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, partyAccount: { id: acc },
      description: "Apple Pay · Kaspi Gold ··4417 — первый месяц (тестовый платёж)" }, `${key}-topup`);
    setAccount(acc);
  };
  /** TMF646 POST appointment without a work order: WFM checks the time and fixes the installer in one step (409 SLOT_UNAVAILABLE → fresh times) */
  const postHold = async (s: any, cust?: { id: string; name: string }) => {
    let k = "";
    const apt = await api("POST", TA.appointment, { validFor: s.validFor, relatedPlace: placeRef(addr), category: "installation",
      // WFM: the installer of that exact time (role performer) comes with the slot
      relatedParty: [...(cust ? [{ id: cust.id, name: cust.name, role: "Customer", "@referredType": "Customer" }] : []), ...(s.relatedParty ?? [])] },
      `${key}-hold-${uid()}`, { headers: { "X-Visit-Hold": "1" }, onHeaders: (h) => { k = h.get("X-Hold-Key") ?? ""; } });
    return { apt, key: k, at: Date.now(), start: s.validFor.startDateTime as string };
  };
  /** let the held time go (another time, back, a new house, the screen closed): TMF646 PATCH cancelled with the hold's key */
  const release = (why: "released" | "left" = "released") => {
    holdSeq.current++;
    const h = hold.current; hold.current = null;
    if (h?.key) api("PATCH", `${TA.appointment}/${h.apt.id}`, { status: "cancelled" }, undefined, { headers: { "X-Hold-Key": h.key } }).catch(() => {});
    if (h) tellWfm(why);
  };
  const visitWords = (s: any) => ({ date: dd(s.validFor.startDateTime.slice(0, 10)), time: slotLabel(s) });
  /** the subscriber picked a time: hold it in WFM at once — the stand shows «Время визита ✓, Инсталлятор назначен ✓» only after WFM's answer */
  const pickSlot = async (s: any) => {
    release(); setConflict(undefined); setHoldErr(undefined); setSlot(s);
    if (!s) return;
    const n = holdSeq.current;
    tellWfm("time", visitWords(s)); setHolding(true);
    try {
      const h = await postHold(s);
      if (n !== holdSeq.current) { if (h.key) api("PATCH", `${TA.appointment}/${h.apt.id}`, { status: "cancelled" }, undefined, { headers: { "X-Hold-Key": h.key } }).catch(() => {}); return; }
      hold.current = h;
      tellWfm("held", visitWords(s)); tell("slot", `Визит: ${dd(s.validFor.startDateTime.slice(0, 10))}, ${slotLabel(s)} · время закреплено`);
    } catch (e: any) {
      if (n !== holdSeq.current) return;
      if (e instanceof ApiError && e.status === 409) {
        setSlot(undefined); setConflict((c) => ({ msg: e.message, alt: e.details?.availableTimeSlot ?? [], n: (c?.n ?? 0) + 1 }));
        tellWfm("conflict", visitWords(s));
      } else { setHoldErr("Не удалось закрепить это время. Проверьте связь и выберите время ещё раз."); setSlot(undefined); tellWfm("released"); }
    } finally { if (n === holdSeq.current) setHolding(false); }
  };
  // a new house or back to the tariff: the held time is let go; the screen closed: let go too
  useEffect(() => { if ((step === "addr" || step === "tariff") && hold.current) { release(); setSlot(undefined); tell("slot", "", "wait"); } }, [step]);
  useEffect(() => { if (step === "date") { if (hold.current && slot) tellWfm("held", visitWords(slot)); else tellWfm("open"); } }, [step]);
  useEffect(() => () => { if (hold.current) release("left"); }, []);

  /** visit branch: the held time (or a new hold), the order; WFM gives the work order to the installer of the hold */
  const book = async () => {
    setBusy(true); setErr(undefined); tell("order", "Нажал «Оформить заявку»", "run");
    let fresh: { apt: any; key: string } | null = null;
    try {
      const cust = await party();
      // a hold older than 20 minutes may be past WFM's hold time (DALACOM_SLOT_HOLD_MIN, 30 by default): hold again before the order
      let h = hold.current && hold.current.start === slot.validFor.startDateTime && Date.now() - hold.current.at < 20 * 60_000 ? hold.current : null;
      if (!h) { release(); h = fresh = await postHold(slot, cust); hold.current = h; }
      const o = await order(cust, { appointment: { id: h.apt.id, "@referredType": "Appointment" } }, []);
      hold.current = null;                                                // the order took the hold: nothing to release any more
      setAccount(o.billingAccount.id); setStep("booked");
    } catch (e: any) {
      attempt.current++;
      if (e instanceof ApiError && e.status === 409 && e.code === "SLOT_UNAVAILABLE") {
        // the time was taken meanwhile: back to the calendar with WFM's current times
        hold.current = null; setSlot(undefined); setConflict((c) => ({ msg: e.message, alt: e.details?.availableTimeSlot ?? [], n: (c?.n ?? 0) + 1 }));
        tell("order", `Заявка не прошла: ${e.message}`, "bad"); tellWfm("conflict", visitWords(slot)); setDir("back"); setStep("date");
      } else {
        codeGone(e); setErr(e.message); tell("order", `Заявка не прошла: ${e.message}`, "bad");
        // the order was refused after a new hold: free the installer's time (TMF646 status cancelled)
        if (fresh) release();
      }
    } finally { setBusy(false); }
  };

  /** Welcome — no payment: the ONT goes live at 1 Mbit/s right away */
  const connectFree = async () => {
    setBusy(true); setErr(undefined);
    try { await paySelf(); setStep("activating"); } catch (e: any) { codeGone(e); setErr(e.message); } finally { setBusy(false); }
  };

  if (step === "activating" && account) return <Activating account={account} wifi={ssid.trim() ? { ssid: ssid.trim(), own: false } : undefined} onDone={() => onDone(account)} />;
  if (step === "booked" && account) return <Booked account={account} slot={slot} onDone={() => onDone(account)} onInstaller={onInstaller} />;
  const house = addr?.id ?? null;
  return (
    <div className={`screen cx ${step === "addr" ? "cx--map" : ""}`}>
      <header className="cxh">
        <button type="button" className="cxh__b" onClick={back} aria-label="Назад"><Icon name="back" /></button>
        <a className="cxh__home" href="/app/" onClick={goHome} aria-label="DALACOM — на главную"><Wordmark className="cxh__wm" /></a>
        <span className="cxh__n">{`${Math.max(0, idx) + 1} из ${flow.length}`}</span>
        <div className="cxh__bar" role="progressbar" aria-label="Шаги заявки" aria-valuemin={1} aria-valuemax={flow.length} aria-valuenow={Math.max(0, idx) + 1}>
          {flow.map((s, i) => <i key={s} className={i <= idx ? "on" : ""} />)}
        </div>
      </header>

      {/* an outage at the chosen house: said on every step before the order, the order itself stays possible */}
      {step !== "addr" && (ont?.address?.id ?? addr?.id) && <div className="cx__out"><OutageBanner address={ont?.address?.id ?? addr.id} flat={ont?.flat} /></div>}
      <div key={step} className={`cx__in cx__in--${dir}`}>
      {step === "addr" && <AddrStep addr={addr} checking={checking} onHouse={pickId} onAddr={(a) => pick(a)} onClear={() => { asked.current++; setAddr(undefined); setChecking(false); }}
        onNext={() => go(addr?.ont ? "qr" : "tariff")} />}

      {step === "qr" && (tko ? <TakeoverStep ont={tko} me={me} onFree={() => scanned(tko.serial)} onBack={() => setTko(undefined)} /> : <QrStep addr={addr} onScan={scanned} err={err} />)}

      {step === "self" && ont && <div className="body cx__body">
        <div className="ont-ok"><span className="verdict__ic"><Icon name="check" /></span><div><b>ONT {ont.serial} найден</b><span>{ont.address.name}{ont.flat ? `, кв. ${ont.flat}` : ""}</span></div></div>
        <label className="lbl">Услуга</label>
        {allT.length > 0 ? <Builder all={allT} free initial={tariff?.id} initialMonths={months} initialSims={sims} initialTv={tv} initialExtras={xs} onChange={pickPlan} />
          : <SkeletonBlock label="Загружаем тарифы"><SkeletonCard lines={4} action /></SkeletonBlock>}
        <div className="hint"><Icon name="lock" /> 1 Мбит/с работает всегда, пока ONT дома: приложение, Kaspi, банки и eGov.{extras ? ` Интернет включится сразу после оплаты, ${extras} — вместе с ним.` : ""}</div>
        {!free && <PayType v={ptype} onChange={setPtype} />}
        <Who me={me} name={name} setName={setName} phone={phone} setPhone={(v) => { setPhone(v); setOtp(undefined); }} otp={otp} setOtp={setOtp} />
        <label className="chk2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><i aria-hidden="true" /><span><OfferText onAccept={() => setAgree(true)} /></span></label>
        {err && <div className="err">{err}</div>}
        {free || ptype === "postpaid" ? <button className="b" disabled={busy || !contactsOk || !tariff} onClick={connectFree}>{busy ? "Подключаем…" : free ? "Подключить бесплатно · 1 Мбит/с" : "Подключить · оплата по счёту"}</button>
          : <button className="b b--apple" disabled={!contactsOk || !tariff} onClick={() => setPay(true)}><span className="apple">Apple Pay</span>Оплатить {tariff ? tgm(payNow) : ""}</button>}
        <div className="hint">{free ? "Без срока и без оплаты. Полную скорость можно включить в кабинете в любой момент." : ptype === "postpaid" ? "Интернет включится сразу. Месяц считается от дня подключения: счёт — на следующий день после месяца, оплатить за 9 дней." : "Первый месяц вперёд — день оплаты станет расчётным днём. Подключение бесплатно."}</div>
      </div>}

      {step === "tariff" && <div className="body cx__body">
        <AddrCard addr={addr} house={house} onChange={() => go("addr")} />
        <h1 className="cx__t">{TITLE.tariff}</h1>
        {allT.length > 0 ? <Builder all={allT} initial={tariff?.id} initialMonths={months} initialSims={sims} initialTv={tv} initialExtras={xs} onChange={pickPlan} />
          : <SkeletonBlock label="Загружаем тарифы"><SkeletonCard lines={5} action /></SkeletonBlock>}
        {tariff && <div className="cx__dock">
          <p className="cx__dk"><b>{planName(tariff)}{extras ? <small> + <span>{extras}</span></small> : null}</b><span className="num" translate="no">{action ? tgm(action.monthMinor) : tgp(priceNow)}</span><span>/мес</span></p>
          {action && <p className="cx__dn">{`первые ${action.months} месяца по акции, далее ${tgp(priceNow)}/мес`}</p>}
          <button className="b cx__go" onClick={() => go("date")}>Выбрать время</button></div>}
      </div>}

      {step === "date" && <div className="body cx__body">
        <AddrCard addr={addr} house={house} onChange={() => go("addr")} />
        <h1 className="cx__t">{TITLE.date}</h1>
        <DateStep addr={addr} slot={slot} from={tariff?.availableFrom ?? undefined} onSlot={pickSlot} onNext={() => go("contacts")}
          onDate={(d) => { release(); setSlot(undefined); setConflict(undefined); setHoldErr(undefined); tellWfm("date", { date: dd(d) }); }}
          holding={holding} conflict={conflict} holdErr={holdErr} />
      </div>}

      {step === "contacts" && <div className="body cx__body">
        <h1 className="cx__t cx__t--top">{TITLE.contacts}</h1>
        <div className="rv">
          <div className="rv__r"><Icon name="pin" /><b>{shortAddr(addr.name)}</b><button type="button" className="rv__e" onClick={() => go("addr")}>Изменить</button></div>
          <div className="rv__r"><Icon name="wifi" /><b>{planName(tariff)}<span className="rv__sub">{action ? `${tgm(action.monthMinor)}/мес` : `${tgp(priceNow)}/мес`}{extras ? ` · ${extras}` : ""}</span>{action && <span className="rv__sub">{`первые ${action.months} месяца по акции, далее ${tgp(priceNow)}/мес`}</span>}</b><button type="button" className="rv__e" onClick={() => go("tariff")}>Изменить</button></div>
          <div className="rv__r"><Icon name="calendar" /><b><DayMon iso={slot.validFor.startDateTime.slice(0, 10)} /><span className="rv__sub">{slotLabel(slot).replace("–", " – ")}</span></b><button type="button" className="rv__e" onClick={() => go("date")}>Изменить</button></div>
        </div>
        <PayType v={ptype} onChange={setPtype} />
        <Who me={me} name={name} setName={setName} phone={phone} setPhone={(v) => { setPhone(v); setOtp(undefined); }} otp={otp} setOtp={setOtp} />
        <label className="chk2"><input type="checkbox" checked={promo} onChange={(e) => setPromo(e.target.checked)} /><i aria-hidden="true" /><span>Хочу получать специальные предложения от DALACOM</span></label>
        <label className="chk2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><i aria-hidden="true" /><span><OfferText onAccept={() => setAgree(true)} /></span></label>
        {err && <div className="err">{err}</div>}
        <button className="b cx__go" disabled={busy || !contactsOk} onClick={book}>{busy ? "Оформляем…" : "Оформить заявку"}</button>
        <div className="hint cx__hint">Инсталлятора назначит система. {ptype === "postpaid" ? "Месяц считается от дня подключения: счёт — на следующий день после месяца, оплатить за 9 дней." : "Первый месяц — в приложении до визита или в день подключения."}</div>
      </div>}
      </div>

      {pay && tariff && <ApplePay amount={payNow} label={`DALACOM · ${tariff.name}`} onCancel={() => setPay(false)} onPay={paySelf} onDone={() => { setPay(false); setStep("activating"); }} />}
    </div>
  );
}

/** «с. Маншук, ул. Победы, д. 11» → «Победы, 11» */
export const shortAddr = (n: string = "") => n.replace(/^(с\.\s*)?Маншук,\s*/, "").replace(/^ул\.\s*/, "").replace(/,\s*д\.\s*/, ", ");

/** step 1 (the mockup's first screen): the village map, and a sheet with the search, the chosen house and its verdict.
 *  A tap on a house of the map or a found address asks TMF645; the button goes on only for a house that can be connected. */
function AddrStep({ addr, checking, onHouse, onAddr, onClear, onNext }: { addr: any; checking: boolean; onHouse: (id: string) => void; onAddr: (a: any) => void; onClear: () => void; onNext: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<any[]>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setFound(undefined); return; }
    const t = setTimeout(async () => {
      const v = await api("POST", TA.validate, { provideAlternative: true, submittedGeographicAddress: { name: q } }).catch(() => null);
      setFound(v ? (v.validGeographicAddress ? [v.validGeographicAddress] : v.alternateGeographicAddress ?? []) : []);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const here = useRef(addr?.id); here.current = addr?.id;
  const choose = (a: any) => {
    setQ(""); setFound(undefined); setOpen(false); (document.activeElement as HTMLElement)?.blur();
    here.current = a.id; onAddr(a);
  };
  const clear = () => onClear();
  const busy = !!addr && (addr.checking || checking);
  const u = addr && !busy && !addr.available && !addr.failed ? whyNot(addr.verdict) : null;
  const tone = !addr ? "idle" : busy ? "wait" : addr.failed ? "warn" : addr.available ? (addr.ont ? "ont" : "ok") : u && ["connected", "pending"].includes(u.kind) ? "info" : "warn";
  return (
    <div className="cxm">
      <div className="cxm__map"><Map3D selected={addr?.id} onHouse={(id) => { if (id !== here.current) onHouse(id); }} label="Карта села Маншук: выберите свой дом" /></div>
      <section className="cxs" aria-label="Ваш адрес">
        <i className="cxs__grip" aria-hidden="true" />
        <h1 className="cxs__t">Ваш адрес</h1>
        <p className="cxs__s">с. Маншук Маметова</p>
        <div className="cxs__q">
          <label className="cxs__f"><Icon name="search" /><input id="addr-q" type="search" value={q} placeholder="Найти улицу и дом" autoComplete="off" enterKeyHint="search" aria-label="Улица и дом"
            onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => { if (e.key === "Enter" && found?.[0]) choose(found[0]); if (e.key === "Escape") setQ(""); }} />
            {q && <button type="button" className="cxs__x" aria-label="Очистить" onClick={() => setQ("")}><Icon name="close" /></button>}</label>
          {open && q.trim().length >= 2 && found && <ul className="cxs__l" aria-label="Найденные адреса">
            {found.length ? found.slice(0, 5).map((a) => <li key={a.id}><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(a)}><Icon name="pin" /><b translate="no">{shortAddr(a.name)}</b>{found.filter((x) => x.name === a.name).length > 1 && a.geographicLocation?.name ? <small translate="no"> · {a.geographicLocation.name}</small> : null}</button></li>)
              : <li className="cxs__none">Адрес не найден на карте сети. Проверьте улицу и номер дома.</li>}
          </ul>}
        </div>
        {addr ? <div className={`cxs__h cxs__h--${tone}`} aria-live="polite">
          <span className="cxs__hi"><Icon name="pin" /></span>
          <div className="grow"><b>{shortAddr(addr.name)}</b>
            <span className="cxs__st">{busy ? <span className="cxs__sk" role="status" aria-busy="true"><span className="sr-only">Проверяем сеть у дома</span><Skeleton w={170} h={12} /></span> : <i aria-hidden="true" />}{busy ? null : addr.failed ? "Не удалось проверить дом. Попробуйте ещё раз." : addr.available ? (addr.ont ? "Роутер уже стоит — быстрое подключение" : "Подключение доступно") : u!.title}</span></div>
          <button type="button" className="cxs__chg" onClick={clear} aria-label="Выбрать другой дом"><Icon name="close" /></button>
        </div> : <p className="cxs__idle">Нажмите на свой дом на карте или найдите его по адресу. Например: <button type="button" className="lnk" onClick={() => { setQ("Победы 11"); setOpen(true); }}>Победы, 11</button>; ЖК, ONT в каждой квартире: <button type="button" className="lnk" onClick={() => { setQ("Атамекен 8а"); setOpen(true); }}>Атамекен, 8а</button></p>}
        {u && <p className="cxs__why">{u.text}</p>}
        {addr && !busy && !addr.failed && <OutageBanner address={addr.id} />}
        {u?.kind === "connected" ? <a className="b b--ghost2" href="/app/?login=1">Это мой дом — войти в кабинет</a>
          : u?.kind === "pending" ? <a className="b b--ghost2" href="/app/?login=1">Следить за заявкой в кабинете</a>
          : addr?.available && addr.ont && !busy ? <button type="button" className="b" onClick={onNext}><Icon name="qr" />Быстрое подключение по QR</button>
          : <button type="button" className="b" disabled={!addr?.available || busy} onClick={onNext}>Выбрать этот дом</button>}
      </section>
    </div>
  );
}

/** the chosen address at the top of the tariff and visit steps: a small plan of the house and «Изменить» */
function AddrCard({ addr, house, onChange }: { addr: any; house: string | null; onChange: () => void }) {
  return (
    <div className="acard">
      <span className="acard__map">{house ? <MiniMap house={house} span={90} bare /> : <Icon name="pin" />}</span>
      <b className="grow">{shortAddr(addr.name)}</b>
      <button type="button" className="rv__e" onClick={onChange}>Изменить</button>
    </div>
  );
}

/** «Ваш тариф» (the mockup's second screen): the chosen offering as one card — speed, SIM cards, ТВ+, the monthly sum, the term.
 *  Everything from the catalog (TMF620) and the Helper; the server recomputes the sum at the order. */
type Geo = { lat: number; lon: number };
/** prepaid (аванс) or postpaid (по счёту): the TMF666 accountType of the new ЛС — two segments and one line about the chosen one */
function PayType({ v, onChange }: { v: "prepaid" | "postpaid"; onChange: (v: "prepaid" | "postpaid") => void }) {
  const OPTS = [["prepaid", "Аванс", "Оплата за месяц вперёд. Не хватило — 1\u00a0Мбит/\u2060с, без долга"], ["postpaid", "Постоплата", "Месяц от дня подключения, счёт после него, 9 дней на оплату"]] as const;
  return <div className="ptype2">
    <h2 className="cx__h2">Как платить</h2>
    <div className="ptype2__g" role="radiogroup" aria-label="Способ оплаты">
      {OPTS.map(([k, t]) => <label key={k} className={`ptype2__o ${v === k ? "on" : ""}`}><input type="radio" name="ptype" value={k} checked={v === k} onChange={() => onChange(k)} /><i aria-hidden="true" /><b>{t}</b></label>)}
    </div>
    <p className="ptype2__d">{OPTS.find((o) => o[0] === v)![2]}</p>
  </div>;
}
/** name and phone with an SMS code; signed in — the account owner is already known */
function Who({ me, name, setName, phone, setPhone, otp, setOtp }: { me?: { name: string; phone: string } | null; name: string; setName: (v: string) => void; phone: string; setPhone: (v: string) => void; otp?: string; setOtp: (v: string) => void }) {
  if (me) return <div className="who"><Icon name="users" /><div><b>{me.name}</b><span>{me.phone} · новый лицевой счёт в вашей учётной записи</span></div></div>;
  return <>
    <label className="lbl" htmlFor="c-name">Имя и фамилия</label><input id="c-name" className="in" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, Сериков Берик" autoComplete="name" />
    <PhoneConfirm phone={phone} onPhone={setPhone} confirmed={otp} onConfirmed={setOtp} />
  </>;
}
/** QR step: the sticker of the ONT in the house. A phone scans it with its camera (the QR opens this app with ?ont=) or connects this ONT with one tap. */
function QrStep({ addr, onScan, err }: { addr: any; onScan: (serial: string) => void; err?: string }) {
  const [cam, setCam] = useState(false);
  // started from «по QR модема» without an address: the demo sticker is a free preinstalled ONT; a real phone scans the real one
  const [demo, setDemo] = useState<any>();
  const [sn, setSn] = useState("");
  useEffect(() => { if (!addr) freeOnt().then(setDemo, () => undefined); }, [addr]);
  if (addr?.flats) return <FlatPick addr={addr} onScan={onScan} err={err} />;
  if (!addr) return (
    <div className="body">
      <p className="lead">Модем DALACOM (ONT) уже стоит дома? Наведите камеру на QR-код на его наклейке — адрес и квартира определятся сами.</p>
      {cam ? <Scanner onCode={(t) => { setCam(false); const m = /[?&]ont=([A-Z0-9]+)/i.exec(t) ?? /^(DLCM?\d{3,5})$/i.exec(t.trim()); if (m) onScan(m[1]); }} onClose={() => setCam(false)} />
        : <button type="button" className="b qr__cam" onClick={() => setCam(true)}><Icon name="camera" />Сканировать QR-код</button>}
      <label className="lbl" htmlFor="qr-sn">Или введите S/N с наклейки</label>
      <div className="qr__sn"><input id="qr-sn" className="in" value={sn} placeholder="Например, DLCM088" autoCapitalize="characters" spellCheck={false} onChange={(e) => setSn(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))} />
        <button type="button" className="b b--soft" disabled={sn.length < 5} onClick={() => onScan(sn)}>Найти</button></div>
      {err && <div className="err">{err}</div>}
      {demo && <><div className="qr__demo">Демо: наклейка свободного ONT в Маншуке</div>
        <button type="button" className="sticker sticker--btn" onClick={() => onScan(demo.serial)} aria-label={`Подключить демо-ONT ${demo.serial}`}>
          <div className="sticker__top"><b>DALACOM</b><span>GPON ONT · HG8145X6</span></div>
          <div className="sticker__body"><QrSvg text={`${location.origin}/app/?ont=${demo.serial}`} size={120} />
            <dl><dt>S/N</dt><dd>{demo.serial}</dd><dt>Адрес</dt><dd>{demo.address.name}{demo.flat ? `, кв. ${demo.flat}` : ""}</dd></dl></div>
          <div className="sticker__foot">Нажмите — как будто отсканировали</div>
        </button></>}
    </div>
  );
  const serial = `DLCM${addr.id.replace(/\D/g, "").padStart(3, "0")}`;
  const url = `${location.origin}/app/?ont=${serial}`;
  const canCam = typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia;
  return (
    <div className="body">
      <p className="lead">Найдите белый роутер DALACOM в доме: QR-код на наклейке снизу или сбоку. Наведите камеру телефона — приложение откроется на следующем шаге.</p>
      {cam ? <Scanner onCode={(t) => { setCam(false); const m = /[?&]ont=([A-Z0-9]+)/i.exec(t) ?? /^(DLCM?\d{3,5})$/i.exec(t.trim()); if (m) onScan(m[1]); }} onClose={() => setCam(false)} />
        : <div className="sticker" aria-label="Наклейка на ONT">
          <div className="sticker__top"><b>DALACOM</b><span>GPON ONT · HG8145X6</span></div>
          <div className="sticker__body"><QrSvg text={url} size={150} />
            <dl><dt>S/N</dt><dd>{serial}</dd><dt>Адрес</dt><dd>{addr.name}</dd></dl></div>
          <div className="sticker__foot">Отсканируйте, чтобы подключить интернет</div>
        </div>}
      {err && <div className="err">{err}</div>}
      {canCam && !cam && <button className="b b--ghost2" onClick={() => setCam(true)}><Icon name="camera" />Сканировать камерой</button>}
      <button className="b" onClick={() => onScan(serial)}><Icon name="qr" />Подключить этот ONT</button>
    </div>
  );
}

/** a block of flats (ЖК): the ONT already stands in every flat — the tenant picks the flat (or scans its ONT) and only buys the service */
function FlatPick({ addr, onScan, err }: { addr: any; onScan: (serial: string) => void; err?: string }) {
  const [list, setList] = useState<any[]>();
  const [sel, setSel] = useState<any>();
  const [cam, setCam] = useState(false);
  useEffect(() => { api("GET", `${D}/app/addresses/${encodeURIComponent(addr.id)}/flats`).then((r) => setList(r.flats), () => setList([])); }, [addr.id]);
  const free = list?.filter((f) => !f.taken).length ?? 0;
  return (
    <div className="body">
      <div className="flats__a"><Icon name="pin" /><span translate="no">{String(addr.name ?? "").replace(/^Маншук,\s*/, "")}</span></div>
      <p className="lead">В доме ONT уже стоит в каждой квартире. Выберите свою — или отсканируйте QR-код на ONT.</p>
      {!list ? <SkeletonBlock label="Загружаем квартиры" className="flats-skel">{[0, 1, 2].map((k) => <div key={k} className="flats-skel__e"><Skeleton h={14} w="60%" />{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} h={52} r={12} />)}</div>)}</SkeletonBlock> : <>
        {(() => {
          const btn = (f: any) => <button key={f.flat} type="button" role="radio" aria-checked={sel?.flat === f.flat} disabled={f.taken}
            className={`flats__i ${sel?.flat === f.flat ? "on" : ""} ${f.taken ? `is-${f.state}` : ""}`} title={f.taken ? (f.state === "pending" ? "Заявка уже оформлена" : "Уже подключена") : `Квартира ${f.flat}`}
            onClick={() => setSel(f)}><b translate="no">{f.flat}</b><small>{f.taken ? (f.state === "pending" ? "заявка" : "подключена") : "свободна"}</small></button>;
          // the house as it stands: entrance by entrance, the top floor first
          const ents = [...new Set(list.map((f) => f.entrance).filter(Boolean))] as number[];
          if (!ents.length) return <div className="flats" role="radiogroup" aria-label="Квартира">{list.map(btn)}</div>;
          return <div className="ents" role="radiogroup" aria-label="Квартира" style={{ gridTemplateColumns: `repeat(${Math.min(3, ents.length)}, minmax(0, 1fr))` }}>{ents.map((e) => {
            const fl = list.filter((f) => f.entrance === e), floors = [...new Set(fl.map((f) => f.floor))].sort((x, y) => y - x);
            return <div key={e} className="ents__e"><div className="ents__h">Подъезд {e}</div>
              {floors.map((n) => <div key={n} className="ents__f"><span className="ents__n" aria-hidden="true">{n}</span><div className="ents__r" style={{ gridTemplateColumns: `repeat(${Math.max(1, fl.filter((f) => f.floor === n).length)}, minmax(0, 1fr))` }}>{fl.filter((f) => f.floor === n).map(btn)}</div></div>)}</div>;
          })}</div>;
        })()}
        <div className="flats__k"><span><i className="k-free" />свободна · {free}</span><span><i className="k-on" />подключена</span></div></>}
      {sel && !cam && <div className="sticker" aria-label={`Наклейка на ONT квартиры ${sel.flat}`}>
        <div className="sticker__top"><b>DALACOM</b><span>GPON ONT · HG8145X6</span></div>
        <div className="sticker__body"><QrSvg text={`${location.origin}/app/?ont=${sel.serial}`} size={120} />
          <dl><dt>S/N</dt><dd>{sel.serial}</dd><dt>Адрес</dt><dd>{addr.name}, кв. {sel.flat}</dd></dl></div>
        <div className="sticker__foot">Такая наклейка — на ONT в квартире</div></div>}
      {cam && <Scanner onCode={(t) => { setCam(false); const m = /[?&]ont=([A-Z0-9]+)/i.exec(t) ?? /^(DLCM\d{3,5})$/i.exec(t.trim()); if (m) onScan(m[1]); }} onClose={() => setCam(false)} />}
      {err && <div className="err">{err}</div>}
      {!cam && <button className="b b--ghost2" onClick={() => setCam(true)}><Icon name="camera" />Сканировать QR на ONT</button>}
      <button className="b" disabled={!sel} onClick={() => sel && onScan(sel.serial)}>{sel ? `Подключить квартиру ${sel.flat}` : "Выберите квартиру"}</button>
    </div>
  );
}

/** Month calendar for a year ahead (TMF646 searchTimeSlot, asked month by month) and the hourly visit times of the chosen day */
const WDAY_FULL = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
export function DateStep({ addr, slot, from = "", onSlot, onNext, spec, next = "К оформлению", onDate, holding, conflict, holdErr }: { addr: any; slot: any; from?: string; onSlot: (s: any) => void; onNext: () => void;
  /** the kind of work (TMF713 WorkSpecification of WFM): its norm sets the length of the visit */
  spec?: string; next?: string;
  /** a day picked (the stand's WFM lane); holding: WFM is checking the picked time; conflict: the time was taken — WFM's current times */
  onDate?: (d: string) => void; holding?: boolean; conflict?: { msg: string; alt: any[]; n: number }; holdErr?: string }) {
  // the offering is sold from its launch (TMF620 validFor.startDateTime): earlier visit days are not offered
  const sold = (s: any) => s.validFor.startDateTime.slice(0, 10) >= from;
  const [today, setToday] = useState<string>();
  const [ym, setYm] = useState<string>("");                              // the shown month, YYYY-MM
  const [slots, setSlots] = useState<Record<string, any[]>>({});          // month → free slots
  const [date, setDate] = useState<string>(slot?.validFor.startDateTime.slice(0, 10) ?? "");
  const work = spec ? { relatedEntity: [{ id: spec, role: "work", "@referredType": "WorkSpecification" }] } : {};
  const ask = (from: string, to: string) => api("POST", TA.slots, { relatedPlace: placeRef(addr), ...work, requestedTimeSlot: [{ validFor: { startDateTime: `${from}T00:00:00Z`, endDateTime: `${to}T23:59:59Z` } }] });
  /** WFM of the tech module answers exact times (start, end = start + the norm of the work, the installer of that time) */
  const [exact, setExact] = useState(false);
  const [dayExact, setDayExact] = useState<Record<string, any[]>>({});
  const [failed, setFailed] = useState(false);                            // a failed ask: plain words and «Повторить»
  const [round, setRound] = useState(0);
  const [allTimes, setAllTimes] = useState(false);                         // «Другое время»: the whole day again
  const times = useRef<HTMLHeadingElement>(null);
  const picked = slot?.validFor.startDateTime as string | undefined;
  // the list got shorter: keep the chosen time on the screen, above the button
  useEffect(() => { if (picked && !allTimes) times.current?.nextElementSibling?.scrollIntoView({ block: "nearest" }); }, [picked, allTimes]);
  useEffect(() => {                                                        // first ask: today from the search date, the nearest free day
    if (today) return;
    api("POST", TA.slots, { relatedPlace: placeRef(addr), ...work }).then((r) => {
      setExact((r.relatedEntity ?? []).some((e: any) => e?.["@referredType"] === "WorkSpecification"));
      const first = (r.availableTimeSlot ?? []).find(sold)?.validFor.startDateTime as string | undefined;
      const off = first ? /([+-]\d\d):(\d\d)$/.exec(first) : null;
      const t = new Date(Date.parse(r.searchDate) + (off ? (Number(off[1]) * 60 + Math.sign(Number(off[1])) * Number(off[2])) * 60000 : 0)).toISOString().slice(0, 10);
      setToday(t); setYm((first ?? (from > t ? from : t)).slice(0, 7)); setDate((d) => d || (first?.slice(0, 10) ?? ""));
    }, () => setFailed(true));
  }, [round]);
  useEffect(() => {
    if (!ym || slots[ym]) return;
    const end = addDays(`${nextYm(ym)}-01`, -1);
    ask(`${ym}-01`, end).then((r) => setSlots((m) => ({ ...m, [ym]: (r.availableTimeSlot ?? []).filter(sold) })), () => setFailed(true));
  }, [ym, round]);
  useEffect(() => {                                                        // exact times: the whole chosen day from WFM
    if (!exact || !date || dayExact[date]) return;
    ask(date, date).then((r) => setDayExact((m) => ({ ...m, [date]: (r.availableTimeSlot ?? []).filter(sold) })), () => setFailed(true));
  }, [exact, date, round]);
  const retry = () => { setFailed(false); setRound((r) => r + 1); };
  // the time was taken: the shown free times are stale — ask WFM again (the month and the chosen day)
  useEffect(() => { if (!conflict) return; setSlots({}); setDayExact({}); setRound((r) => r + 1); }, [conflict?.n]);
  const failBox = failed && <LoadError text="Не удалось получить свободное время визита. Проверьте связь и попробуйте ещё раз." onRetry={retry} />;
  if (!today || !ym) return failBox || <SkeletonBlock label="Загружаем свободное время" className="cal cal--skel"><SkeletonCalendar rows={5} /></SkeletonBlock>;
  const last = addDays(today, 365);
  const ms = slots[ym];
  const has = new Set((ms ?? []).map((s) => s.validFor.startDateTime.slice(0, 10)));
  const first = `${ym}-01`;
  const start = addDays(first, -((wdOf(first) + 6) % 7));                 // Monday of the first week
  const days = Number(addDays(`${nextYm(ym)}-01`, -1).slice(8, 10));
  const rows = Math.ceil(((wdOf(first) + 6) % 7 + days) / 7);
  const cells = Array.from({ length: rows * 7 }, (_, i) => addDays(start, i));
  const canPrev = ym > today.slice(0, 7), canNext = nextYm(ym) <= last.slice(0, 7);
  const daySlots = (slots[date.slice(0, 7)] ?? []).filter((s) => s.validFor.startDateTime.startsWith(date));
  const go = (m: string) => { setYm(m); };
  const same = (x: any) => slot?.validFor.startDateTime === x.validFor.startDateTime;
  /** a time is picked → only it and its free neighbours stay (three in all), the rest open by «Другое время» */
  const near = (list: any[]) => { const i = list.findIndex(same); if (allTimes || i < 0) return list; const from = Math.max(0, Math.min(i - 1, list.length - 3)); return list.slice(from, from + 3); };
  const free = exact ? dayExact[date] ?? [] : daySlots, short = near(free);
  const folded = short.length < free.length;
  const take = (s: any) => { setAllTimes(false); onSlot(s); };
  const HOURS = Array.from({ length: 9 }, (_, k) => 9 + k);                 // the visit windows of a day, 09:00–18:00 (TMF646)
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  return (
    <>
      <div className="cal" role="grid" aria-label="Дата визита">
        <div className="cal__m"><button type="button" className="cal__nav" disabled={!canPrev} onClick={() => go(prevYm(ym))} aria-label="Предыдущий месяц"><Icon name="back" /></button>
          <span>{MONTHS_FULL[Number(ym.slice(5, 7)) - 1]} {ym.slice(0, 4)}</span>
          <button type="button" className="cal__nav cal__nav--r" disabled={!canNext} onClick={() => go(nextYm(ym))} aria-label="Следующий месяц"><Icon name="back" /></button></div>
        <div className="cal__w">{["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((w) => <span key={w}>{w}</span>)}</div>
        {!ms ? <div className="cal__g cal__g--skel" role="status" aria-busy="true"><span className="sr-only">Загружаем свободные дни</span>{cells.map((c) => <Skeleton key={c} h={38} r={12} style={c.slice(0, 7) === ym ? undefined : { visibility: "hidden" }} />)}</div>
        : <div className="cal__g skel-in">{cells.map((c) => {
          const inM = c.slice(0, 7) === ym;
          if (!inM) return <span key={c} className="cal__d cal__d--out" aria-hidden />;
          const ok = !!ms && has.has(c) && c <= last;
          return <button key={c} type="button" role="gridcell" disabled={!ok} aria-selected={date === c} aria-label={`${Number(c.slice(8, 10))} ${MONTHS_FULL[Number(c.slice(5, 7)) - 1]}${ok ? "" : " — нет свободного времени"}`}
            className={`cal__d ${date === c ? "on" : ""} ${c === today ? "today" : ""} ${c < today ? "past" : ""}`}
            onClick={() => { setDate(c); if (onDate) onDate(c); else onSlot(undefined); }}>{Number(c.slice(8, 10))}</button>;
        })}</div>}
      </div>
      {failBox}
      {conflict && <div className="cst cst--warn slotc" role="alert"><b>Это время только что заняли</b>
        <span>{conflict.alt.length ? "Свободно сейчас — выберите любое:" : "Выберите другое время в календаре."}</span>
        {conflict.alt.length > 0 && <div className="slotc__alt">{conflict.alt.slice(0, 6).map((s) => <button key={`${s.validFor.startDateTime}-${s.relatedParty?.[0]?.id ?? ""}`} type="button" className="slotc__b"
          onClick={() => { setDate(s.validFor.startDateTime.slice(0, 10)); onSlot(s); }}>{dd(s.validFor.startDateTime.slice(0, 10))}, {slotLabel(s)}</button>)}</div>}</div>}
      {holdErr && <div className="err" role="alert">{holdErr}</div>}
      {date ? <>
        <h2 className="cx__h2" ref={times}><DayMon iso={date} />{date.slice(0, 4) !== today.slice(0, 4) ? ` ${date.slice(0, 4)}` : ""}<span className="cx__h2s">{WDAY_FULL[wdOf(date)]}</span></h2>
        {exact ? <div className="slots" role="radiogroup" aria-label="Время визита">
          {!dayExact[date] && !failed && <SkeletonBlock label="Загружаем свободное время"><SkeletonSlots count={4} /></SkeletonBlock>}
          {short.map((s) => {
            const on = same(s);
            return <label key={s.validFor.startDateTime} className={`slot ${on ? "on" : ""}`}>
              <input type="radio" name="slot" checked={on} onChange={() => take(s)} /><i aria-hidden="true" />
              <b>{s.validFor.startDateTime.slice(11, 16)} – {String(s.validFor.endDateTime ?? "").slice(11, 16)}</b>{s.relatedParty?.[0]?.name ? <span translate="no">{s.relatedParty[0].name}</span> : null}
              {s.recommended ? <><span className="slot__br" aria-hidden="true" /><span className="slot__recw"><em className="slot__rec">Рекомендуем</em></span></> : null}</label>;
          })}
        </div> : !slots[date.slice(0, 7)] ? <SkeletonBlock label="Загружаем свободное время"><SkeletonSlots count={4} /></SkeletonBlock> : <div className="slots" role="radiogroup" aria-label="Время визита">
          {HOURS.map((h) => {
            const s = short.find((x) => Number(x.validFor.startDateTime.slice(11, 13)) === h);
            if (!s && folded) return null;
            const on = !!s && same(s);
            return <label key={h} className={`slot ${on ? "on" : ""} ${s ? "" : "slot--off"}`}>
              <input type="radio" name="slot" disabled={!s} checked={on} onChange={() => s && take(s)} /><i aria-hidden="true" />
              <b>{hh(h)} – {hh(h + 1)}</b>{!s && <span>все инсталляторы заняты</span>}</label>;
          })}
        </div>}
        {folded && <button type="button" className="cx__other" onClick={() => setAllTimes(true)}>Другое время</button>}
        {(exact ? dayExact[date]?.length === 0 : !!slots[date.slice(0, 7)] && !daySlots.length) && <div className="empty">На этот день всё занято — выберите другой</div>}
      </> : <div className="hint">Выберите день визита в календаре</div>}
      <div className="hint"><Icon name="users" /> {exact ? "Точное время визита. Инсталлятора назначит система: свободного именно в это время, с лучшим баллом." : "Инсталлятора назначит система: свободного в это время и с лучшим рейтингом."}</div>
      {slot && <div className="cx__dock">
        <p className="cx__dk" role="status" aria-live="polite">{holding ? <><Icon name="clock" /><span>Закрепляем время…</span></>
          : <><Icon name="check" /><b><DayMon iso={slot.validFor.startDateTime.slice(0, 10)} /><span translate="no">, {slotLabel(slot)}</span></b></>}</p>
        <button type="button" className="b cx__go" disabled={holding} onClick={onNext}>{next}</button></div>}
    </>
  );
}
const nextYm = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
const prevYm = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };

/** Apple Pay sheet (demo): card, amount, confirm with the side button / Face ID */
export function ApplePay({ amount, label, onPay, onCancel, onDone }: { amount: number; label: string; onPay: () => Promise<void>; onCancel: () => void; onDone: () => void }) {
  const [st, setSt] = useState<"idle" | "auth" | "ok" | "err">("idle");
  const [err, setErr] = useState<string>();
  const go = async () => {
    setSt("auth");
    try { await Promise.all([onPay(), new Promise((r) => setTimeout(r, 1300))]); setSt("ok"); setTimeout(onDone, 700); }
    catch (e: any) { setErr(e.message); setSt("err"); }
  };
  return (
    <div className="sheet ap" onClick={() => st === "idle" && onCancel()}>
      <div className="sheet__p ap__p" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Apple Pay">
        <div className="ap__h"><span className="apple apple--dark">Apple Pay</span><button className="lnk" onClick={onCancel} disabled={st !== "idle"}>Отменить</button></div>
        <div className="ap__card"><span className="ap__chip" /><div><b>Kaspi Gold</b><small>Visa ··4417</small></div></div>
        <div className="ap__row"><span>Получатель</span><b>{label}</b></div>
        <div className="ap__row"><span>Первый месяц</span><b>{tgm(amount)}</b></div>
        <div className="ap__tot"><span>Итого</span><b>{tgm(amount)}</b></div>
        {st === "err" ? <div className="err">{err}</div> : null}
        <button className={`ap__go ap__go--${st}`} onClick={go} disabled={st === "auth" || st === "ok"}>
          {st === "auth" ? <><span className="faceid" />Face ID…</> : st === "ok" ? <><Icon name="check" />Готово</> : st === "err" ? "Повторить" : "Подтвердить боковой кнопкой"}</button>
      </div>
    </div>
  );
}

/** after Apple Pay: OSS switches the preinstalled ONT on; the screen follows the real state of the account.
 *  Live → «Интернет подключён!» → «Настроить Wi-Fi» (SSID + password to the ONT via OSS ACS / TR-069) or «Настроить позже». */
function Activating({ account, wifi, onDone }: { account: string; wifi?: { ssid: string; own: boolean }; onDone: () => void }) {
  const [a, setA] = useState<any>();
  const [view, setView] = useState<"main" | "wifi" | "ready">("main");
  const [ready, setReady] = useState<string>("");
  useEffect(() => {
    let stop = false;
    const tick = async () => { try { const x = await api("GET", `${D}/app/accounts/${account}`); if (!stop) setA(x); } catch { /* retry */ } if (!stop) setTimeout(tick, 900); };
    tick();
    return () => { stop = true; };
  }, [account]);
  const p = a?.products?.[0];
  const live = p?.status === "active";
  const o = a?.orders?.[0];
  if (live && view === "wifi") return <WifiSetup account={account} ontSerial={p.ontSerial} current={p.wifiSsid ?? wifi?.ssid} onBack={() => setView("main")} onSaved={(s) => { setReady(s); setView("ready"); }} />;
  if (live && view === "ready") return <WifiReady ssid={ready} onDone={onDone} />;
  const fee = p?.promo?.priceMinor ?? p?.price;
  const prepaid = a?.paymentType === "prepaid";
  const paidTo = prepaid && a?.paidUntil ? addDays(a.paidUntil, -1) : undefined;
  const dl = (d?: string) => (d ? `${Number(d.slice(8, 10))} ${MGEN[Number(d.slice(5, 7)) - 1]}` : "—");
  return (
    <div className="screen">
      <div className={`act ${live ? "act--live" : ""}`}>
        <div className="act__ring"><span className="act__ic"><Icon name={live ? "check" : "router"} /></span></div>
        <h2>{live ? "Интернет подключён!" : "Включаем ваш ONT…"}</h2>
        <p>{live ? "Ваш домашний интернет готов к работе." : "Сеть регистрирует ONT и открывает порт — обычно несколько секунд."}</p>
        {!live && <OutageBanner account={account} />}
        {!a && <SkeletonBlock label="Загружаем заказ" className="act__skel"><SkeletonText lines={4} h={14} gap={14} /></SkeletonBlock>}
        {!live && o && <ol className="trk trk--light">{o.steps.map((s: any, i: number) => <li key={s.key} className={s.done ? "done" : s.bad ? "bad" : o.steps.findIndex((x: any) => !x.done) === i ? "cur" : ""}><i>{s.done ? <Icon name="check" /> : i + 1}</i><span>{s.title}{s.note ? <em>{s.note}</em> : null}</span></li>)}</ol>}
        {live && <div className="act__sum">
          <span>Скорость</span><b>{speedOf(p.tariffProfile ?? p.profile)} Мбит/с</b>
          <span>Тариф</span><b>{String(p.name ?? "").replace(/^DALACOM\s+/, "")}</b>
          <span>Абонплата</span><b>{fee ? <>{tgm(fee)}/мес{p.promo ? <small className="act__promo"> · акция −{p.promo.percentage} %</small> : null}</> : "0 ₸ · без срока"}</b>
          {fee && prepaid && paidTo ? <><span>Оплачено по</span><b>{dl(paidTo)}</b></> : null}
          {fee && prepaid && a?.next?.date ? <><span>Следующее списание</span><b>{dl(a.next.date)}</b></> : null}
          {fee && !prepaid && a?.next?.kind === "bill" ? <><span>Первый счёт</span><b>{dl(a.next.date)}, оплатить до {dl(a.next.dueDate)}</b></> : null}
          <span>Лицевой счёт</span><b>{a.id}</b>
        </div>}
        {live && <p className="act__hint">Теперь вы можете задать удобное название и пароль для своей сети Wi-Fi.</p>}
        <button className="b b--white" disabled={!live} onClick={() => setView("wifi")}>{live ? "Настроить Wi-Fi →" : "Подключаем…"}</button>
        {live && <button className="act__later" onClick={onDone}>Настроить позже</button>}
      </div>
    </div>
  );
}

/** password strength for the meter — technical hint only (length and character kinds), not a policy */
export const wifiStrength = (pw: string): 0 | 1 | 2 | 3 => {
  if (pw.length < 8) return 0;
  const kinds = [/[a-zа-яё]/, /[A-ZА-ЯЁ]/, /\d/, /[^\w\s]/].filter((r) => r.test(pw)).length;
  return pw.length >= 12 && kinds >= 3 ? 3 : kinds >= 2 ? 2 : 1;
};
const STRENGTH = ["Слишком короткий", "Слабый", "Средний", "Надёжный"];
const WIFI_STAGES = ["Передаём настройки", "Обновляем параметры роутера", "Проверяем результат", "Настройки успешно сохранены"];

/** «Настройте свой Wi-Fi»: the name and password go to OSS (ACS / TR-069); «сохранено» only after OSS confirms — offline ONT → an error, nothing applied */
export function WifiSetup({ account, ontSerial, current, onBack, onSaved }: { account: string; ontSerial?: string; current?: string; onBack: () => void; onSaved: (ssid: string) => void }) {
  const [name, setName] = useState<string>(current ?? (ontSerial ? `DALACOM-${String(ontSerial).slice(-3)}` : ""));
  const [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [show, setShow] = useState(false);
  const [stage, setStage] = useState(-1), [err, setErr] = useState("");
  const timers = useRef<any[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const st = wifiStrength(pw);
  const bad = !name.trim() ? "Введите название сети" : name.trim().length > 32 ? "Название сети — до 32 символов" : pw.length < 8 ? "Пароль — не короче 8 символов" : pw.length > 63 ? "Пароль — до 63 символов" : pw !== pw2 ? "Пароли не совпадают" : "";
  const busy = stage >= 0 && stage < 3;
  const save = async () => {
    if (bad || busy) return;
    setErr(""); setStage(0);
    timers.current.push(setTimeout(() => setStage((x) => (x === 0 ? 1 : x)), 700));
    try {
      const r = await api("POST", `${D}/app/accounts/${account}/wifi`, { ssid: name.trim(), password: pw });
      if (!r?.applied) throw new Error("Роутер не подтвердил настройки");
      setStage(2);
      timers.current.push(setTimeout(() => setStage(3), 450), setTimeout(() => onSaved(r.ssid ?? name.trim()), 1300));
    } catch (e: any) { timers.current.forEach(clearTimeout); setStage(-1); setErr(e?.message ?? "Не удалось сохранить настройки"); }
  };
  return (
    <div className="screen">
      <div className="head"><button className="ib" onClick={onBack} disabled={busy} aria-label="Назад"><Icon name="back" /></button><b className="head__t">Wi-Fi</b></div>
      <div className="body wfs">
        <h2 className="wfs__t">Настройте свой Wi-Fi</h2>
        <p className="muted">Придумайте название и пароль для вашей домашней сети.</p>
        {stage < 0 ? <>
          <label className="lbl" htmlFor="wf-ssid">Название сети (SSID)</label>
          <input id="wf-ssid" className="in" value={name} maxLength={32} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
          <label className="lbl" htmlFor="wf-pw">Пароль</label>
          <div className="pw"><input id="wf-pw" className="in" type={show ? "text" : "password"} value={pw} maxLength={63} autoComplete="new-password" placeholder="от 8 символов" onChange={(e) => setPw(e.target.value)} />
            <button type="button" className="pw__b" onClick={() => setShow(!show)} aria-label={show ? "Скрыть пароль" : "Показать пароль"}>{show ? "скрыть" : "показать"}</button></div>
          <div className={`wfs__meter wfs__meter--${st}`} aria-live="polite"><i /><i /><i /><span>{pw ? STRENGTH[st] : "Надёжность пароля"}</span></div>
          <label className="lbl" htmlFor="wf-pw2">Повторите пароль</label>
          <input id="wf-pw2" className="in" type={show ? "text" : "password"} value={pw2} maxLength={63} autoComplete="new-password" onChange={(e) => setPw2(e.target.value)} />
          <div className="wfs__warn"><Icon name="info" />После изменения настроек потребуется заново подключить устройства к Wi-Fi.</div>
          {err ? <div className="err" role="alert">{err}</div> : (pw2 && bad ? <div className="muted small">{bad}</div> : null)}
          <button className="b" disabled={!!bad} onClick={save}>Сохранить настройки</button>
        </> : <ol className="wfs__steps" aria-live="polite">{WIFI_STAGES.map((t, i) => <li key={t} className={i < stage || stage === 3 ? "done" : i === stage ? "cur" : ""}><i>{i < stage || stage === 3 ? <Icon name="check" /> : i === stage ? <span className="spin" /> : i + 1}</i><span>{t}</span></li>)}</ol>}
        <p className="wfs__note">Пароль уходит прямо на роутер через систему управления оборудованием (TR-069) и нигде у оператора не хранится.</p>
      </div>
    </div>
  );
}

/** «Ваш Wi-Fi готов!» — shown only after OSS confirmed */
export function WifiReady({ ssid, onDone }: { ssid: string; onDone: () => void }) {
  return (
    <div className="screen">
      <div className="act act--live">
        <div className="act__ring"><span className="act__ic"><Icon name="wifi" /></span></div>
        <h2>Ваш Wi-Fi готов!</h2>
        <div className="act__sum"><span>Название сети</span><b translate="no">{ssid}</b></div>
        <p>Подключите телефон и другие устройства к новой сети с вашим паролем.</p>
        <button className="b b--white" onClick={onDone}>Перейти в личный кабинет</button>
      </div>
    </div>
  );
}

/** visit branch done: who got the job, live progress, and the installer's app next to it */
function Booked({ account, slot, onDone, onInstaller }: { account: string; slot: any; onDone: () => void; onInstaller: (id: string, account?: string) => void }) {
  const [a, setA] = useState<any>();
  useEffect(() => {
    let stop = () => {};
    const load = () => api("GET", `${D}/app/accounts/${account}`).then(setA, (e) => { if (e?.status === 401) stop(); });
    load(); stop = live(load, { wait: 300 });
    return () => stop();
  }, [account]);
  const o = a?.orders?.[0];
  const inst = o?.installer;
  const kz = useLang() === "kk", T = (ru: string, k: string) => (kz ? k : ru);
  const day = slot.validFor.startDateTime.slice(0, 10) as string;
  const today = String(o?.orderDay ?? "") === day;                         // a visit of the same day: no «накануне»
  useEffect(() => { if (inst?.id) onInstaller(inst.id, account); }, [inst?.id]);
  return (
    <div className="screen">
      <div className="fin fin--top"><div className="fin__ic"><Icon name="check" /></div><h2>{T(`Заявка ${o?.id ?? ""} принята`, `${o?.id ?? ""} өтінімі қабылданды`)}</h2>
        <p>{T("Инсталлятор приедет", "Инсталлятор")} <b>{today ? T("сегодня", "бүгін") : dd(day)}, {slotLabel(slot)}</b>{T(".", " келеді.")}{o && !today ? T(" Накануне придёт SMS.", " Алдыңғы күні SMS келеді.") : ""}</p></div>
      <div className="body">
        <OutageBanner account={account} />
        {o ? <Appear><ConnectionCard o={o} onPay={onDone} /></Appear> : <SkeletonBlock label="Загружаем заявку"><SkeletonCard lines={4} /></SkeletonBlock>}
        {o && !inst && <SkeletonBlock label="Назначаем инсталлятора"><SkeletonCard avatar lines={1} /></SkeletonBlock>}
        <button className="b" onClick={onDone}>Перейти в личный кабинет</button>
        <div className="hint">{T(`Абонплата начнёт считаться только со дня, когда интернет заработает. Лицевой счёт ${account}.`, `Абоненттік төлем интернет іске қосылған күннен бастап қана есептеледі. Дербес шот ${account}.`)}</div>
      </div>
    </div>
  );
}

/** password field with show / generate */
export function PasswordInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false);
  const gen = () => { const a = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; const r = crypto.getRandomValues(new Uint32Array(10)); onChange(Array.from(r, (x) => a[x % a.length]).join("")); setShow(true); };
  return (
    <>
      <div className="pw">
        <input id={id} className="in" type={show ? "text" : "password"} value={value} maxLength={63} autoComplete="new-password" placeholder="от 8 символов" onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="pw__b" onClick={() => setShow(!show)} aria-label={show ? "Скрыть пароль" : "Показать пароль"}>{show ? "скрыть" : "показать"}</button>
      </div>
      <button type="button" className="lnk pw__gen" onClick={gen}>Придумать надёжный пароль</button>
    </>
  );
}

/** QR tenant change (doc S5): the ONT has the previous tenant's contract — the new tenant confirms the phone and asks;
 *  the previous tenant answers in their app (or the contract there is disconnected after 72 h without an answer) */
function TakeoverStep({ ont, me, onFree, onBack }: { ont: any; me?: any; onFree: () => void; onBack: () => void }) {
  const kz = useLang() === "kk";
  const T = (ru: string, k: string) => (kz ? k : ru);
  const [name, setName] = useState(me?.name ?? "");
  const [phone, setPhone] = useState(me?.phone ?? "+7 ");
  const [otp, setOtp] = useState<string>();
  const [t, setT] = useState<any>(() => { try { return JSON.parse(localStorage.getItem(`dalacom-takeover:${ont.serial}`) ?? "null"); } catch { return null; } });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const save = (v: any) => { setT(v); try { v ? localStorage.setItem(`dalacom-takeover:${ont.serial}`, JSON.stringify({ id: v.id })) : localStorage.removeItem(`dalacom-takeover:${ont.serial}`); } catch { /* private mode */ } };
  // the request's state: refreshed every few seconds while waiting
  useEffect(() => {
    if (!t?.id) return;
    let live = true;
    const pull = () => api("GET", `${D}/app/takeover/${t.id}`).then((v) => { if (live) setT(v); }, () => { if (live) save(null); });
    pull();
    const i = setInterval(pull, 5000);
    // back to the app (the phone was locked, another app was open): refresh at once
    const vis = () => { if (document.visibilityState === "visible") pull(); };
    addEventListener("focus", pull); document.addEventListener("visibilitychange", vis);
    return () => { live = false; clearInterval(i); removeEventListener("focus", pull); document.removeEventListener("visibilitychange", vis); };
  }, [t?.id]);
  const ask = async () => { setBusy(true); setErr(undefined); try { save(await api("POST", `${D}/app/takeover`, { serial: ont.serial, name: name.trim() || undefined })); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const cancel = async () => {
    setBusy(true); setErr(undefined);
    try { await api("POST", `${D}/app/takeover/${t.id}/cancel`, {}); save(null); onBack(); }
    catch { api("GET", `${D}/app/takeover/${t.id}`).then(setT, () => undefined); }   // already decided meanwhile: show the new state
    finally { setBusy(false); }
  };
  const where = `${ont.address?.name ?? ""}${ont.flat ? (kz ? `, ${ont.flat}-пәтер` : `, кв. ${ont.flat}`) : ""}`;
  const hours = t?.msLeft != null ? Math.max(1, Math.ceil(t.msLeft / 3600000)) : 72;
  if (t?.status) return (
    <div className="body tko-s">
      <h2 className="tko-s__h">{T("Смена жильца", "Тұрғынның ауысуы")}</h2>
      <p className="muted" translate="no">{where}</p>
      {t.status === "pending" && <div className="cst cst--warn"><p translate="no">{T(`Запрос отправлен прежнему жильцу. Ждём ответа — осталось до ${hours} ч. Без ответа его договор по этому адресу отключится и вы сможете подключиться.`, `Сұрау бұрынғы тұрғынға жіберілді. Жауап күтудеміз — ${hours} сағатқа дейін қалды. Жауап болмаса, оның осы мекенжайдағы шарты ажыратылады және сіз қосыла аласыз.`)}</p></div>}
      {(t.status === "approved" || t.status === "completed") && <div className="cst cst--wifi"><p>{T("ONT свободен — можно подключать интернет.", "ONT бос — интернетті қосуға болады.")}</p></div>}
      {t.status === "rejected" && <div className="cst cst--warn"><p>{T("Прежний жилец ответил, что живёт здесь. DALACOM решит вопрос по документам на квартиру и позвонит вам.", "Бұрынғы тұрғын осында тұратынын айтты. DALACOM мәселені пәтер құжаттары бойынша шешіп, сізге қоңырау шалады.")}</p></div>}
      {t.status === "cancelled" && <p className="muted">{T("Запрос закрыт.", "Сұрау жабылды.")}</p>}
      {err && <div className="err">{err}</div>}
      {t.status === "approved" ? <button className="b" onClick={() => { save(null); onFree(); }}>{T("Продолжить подключение", "Қосуды жалғастыру")}</button>
        : t.status === "pending" ? <button className="b b--ghost2" disabled={busy} onClick={cancel}>{T("Отозвать запрос", "Сұрауды кері қайтару")}</button>
        : <button className="b b--ghost2" onClick={() => { save(null); onBack(); }}>{T("Назад", "Артқа")}</button>}
    </div>);
  return (
    <div className="body tko-s">
      <h2 className="tko-s__h">{T("Здесь договор прежнего жильца", "Мұнда бұрынғы тұрғынның шарты бар")}</h2>
      <p className="muted" translate="no">{T(`ONT ${ont.serial} по адресу ${where} подключён на другого человека. Если теперь здесь живёте вы — подтвердите телефон, и мы спросим прежнего жильца. У него 72 часа на ответ; без ответа его договор отключится, и вы подключитесь.`,
        `${where} мекенжайындағы ONT ${ont.serial} басқа адамға қосылған. Енді мұнда сіз тұрсаңыз — телефонды растаңыз, біз бұрынғы тұрғыннан сұраймыз. Оған жауап беруге 72 сағат бар; жауап болмаса, оның шарты ажыратылады және сіз қосыласыз.`)}</p>
      {!me && <><label className="lbl" htmlFor="tko-name">{T("Ваше имя", "Атыңыз")}</label>
        <input id="tko-name" className="in" value={name} autoComplete="name" placeholder={T("Имя и фамилия", "Аты-жөні")} onChange={(e) => setName(e.target.value)} />
        <PhoneConfirm phone={phone} onPhone={setPhone} confirmed={otp} onConfirmed={setOtp} /></>}
      {err && <div className="err">{err}</div>}
      <button className="b" disabled={busy || (!me && (!otp || name.trim().length < 2))} onClick={ask}>{busy ? T("Отправляем…", "Жіберіп жатырмыз…") : T("Отправить запрос", "Сұрау жіберу")}</button>
      <button className="b b--ghost2" onClick={onBack}>{T("Назад", "Артқа")}</button>
    </div>);
}

/** phone + SMS code: the order is accepted only for a confirmed number (2026 BSS v1: договор подписывается SMS-кодом) */
export function PhoneConfirm({ phone, onPhone, confirmed, onConfirmed }: { phone: string; onPhone: (v: string) => void; confirmed?: string; onConfirmed: (id: string) => void }) {
  const [sent, setSent] = useState<{ id: string; sms: string }>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [wait, setWait] = useCountdown(), [early, setEarly] = useState(false);
  useEffect(() => { if (!wait) setEarly(false); }, [wait]);
  const send = async () => {
    setBusy(true); setErr(undefined); setCode("");
    try { const r = await api("POST", `${D}/app/otp`, { phone }, undefined, { timeoutMs: 25_000 }); setSent({ id: r.id, sms: r.demoSms }); setWait(r.resendInSec ?? 60); setEarly(false); } catch (e: any) { const w = waitOf(e); if (w) { setWait(w); setEarly(true); } else setErr(plain(e)); } finally { setBusy(false); }
  };
  const verify = async (c: string) => {
    setBusy(true); setErr(undefined);
    try {
      const v = await api("POST", `${D}/app/otp/verify`, { id: sent!.id, code: c, device: deviceToken() });
      if (v?.stepUp) { setStep({ otp: sent!.id, methods: v.stepUp.methods }); return; }    // the number already owns connections: second step
      if (v?.token) appToken.set(v.token); onConfirmed(sent!.id); setSent(undefined);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const [step, setStep] = useState<{ otp: string; methods: string[] }>();
  const full = phone.replace(/\D/g, "").length >= 11;
  if (step && !confirmed) return <div className="otp"><StepUp otp={step.otp} methods={step.methods} onDone={(r) => { appToken.set(r.token); onConfirmed(step.otp); setStep(undefined); setSent(undefined); }} /></div>;
  return (
    <div className="otp">
      <label className="lbl" htmlFor="c-phone">Телефон</label>
      <div className="otp__row">
        <PhoneInput id="c-phone" className="in" value={phone} onChange={(v) => { if (v !== phone) setWait(0); onPhone(v); setSent(undefined); }} />
        {confirmed ? <span className="otp__ok"><Icon name="check" />подтверждён</span>
          : <button type="button" className="b b--sm b--soft" disabled={!full || busy || wait > 0} onClick={send}>{wait > 0 ? <span className="num" translate="no">{mmss(wait)}</span> : sent ? "Ещё раз" : "Получить код"}</button>}
      </div>
      {sent && !confirmed && <>
        <SmsBanner text={sent.sms} onCode={(c) => { setCode(c); verify(c); }} />
        <label className="lbl" htmlFor="c-code">Код из SMS</label>
        <input id="c-code" className="in otp__code" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={code} placeholder="• • • •"
          onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 4); setCode(v); if (v.length === 4) verify(v); }} />
      </>}
      {early && !confirmed && <CodeWait left={wait} />}
      {err && <div className="err">{err}</div>}
    </div>
  );
}

/** «Принимаю договор-оферту …»: the word «договор-оферта» opens the offer inside the app (OfferScreen, back returns here);
 *  «Принимаю условия» there ticks the box. Kazakh has its own word order, so the sentence is written per language
 *  (translate="no": the page translator must not cut it) */
export function OfferText({ onAccept }: { onAccept?: () => void }) {
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const a = (w: string) => <a className="chk2__a" href={OFFER_PDF} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}>{w}</a>;
  return <>
    {lang === "kk"
      ? <span translate="no">DALACOM {a("шарт-офертасын")} және дербес деректерді өңдеуге келісімді қабылдаймын</span>
      : <span translate="no">Принимаю {a("договор-оферту")} DALACOM и согласие на обработку персональных данных</span>}
    {open && <OfferScreen onClose={() => setOpen(false)} onAccept={onAccept} />}
  </>;
}
