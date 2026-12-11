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
import { Icon, Wordmark } from "../icons.tsx";
import { Builder, SIM_ID, TV_ID, yearsLabel, type Promo, type Sel } from "./builder.tsx";
import { MiniMap } from "./installer.tsx";
import { freeOnt } from "./portal.tsx";
import { api, appToken, OFFER_URL, D, TA, TMF, addDays, DayMon, dd, geoToMap, gridTariffs, initials, mapGeo, mapToGeo, MONTHS, MONTHS_FULL, planName, priceOf, QrSvg, slotLabel, speedOf, tg, tgm, tgp, toTop, uid, wdOf } from "./shared.tsx";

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
  return { ...a, available: ok, ont: !!charOf(it.service, "ontInstalled"), flats: Number(charOf(it.service, "flatCount") ?? 0) || undefined, sq: r.id,
    verdict: ok ? (route != null ? `${route} м до шкафа ${String(cab ?? "").replace(/^.*\((\d)\)\/(\d+)$/, "$1/$2")}` : "") : it.eligibilityUnavailabilityReason?.[0]?.label ?? "Подключение недоступно" };
}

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

export function Connect({ onBack, onDone, onInstaller, preAddr, preTariff, preOnt, preMonths, preSims, preTv, me, qr }: {
  onBack: () => void; onDone: (acc: string) => void; onInstaller: (id: string, account?: string) => void; preAddr?: string | null; preTariff?: string; preOnt?: string | null; preMonths?: number; preSims?: number; preTv?: boolean;
  /** «Подключиться по QR модема» (the user, 10.12): start at the scanner — the address comes from the ONT */
  qr?: boolean;
  /** signed in: the new connection opens one more billing account (ЛС) of the same customer — no name, phone or SMS again */
  me?: { customerId: string; name: string; phone: string } | null;
}) {
  const [step, setStep] = useState<Step>(qr && !preOnt ? "qr" : "addr");
  const [dir, setDir] = useState<"fwd" | "back">("fwd");          // which way the next screen slides in
  useEffect(() => { toTop(); }, [step]);
  const [addr, setAddr] = useState<any>();
  const [checking, setChecking] = useState(false);
  const [ont, setOnt] = useState<any>();
  /** QR on an ONT with the previous tenant's contract → the tenant change (doc S5) */
  const [tko, setTko] = useState<any>();
  const [tariff, setTariff] = useState<any>();
  const [slot, setSlot] = useState<any>();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("+7 ");
  const [agree, setAgree] = useState(false);
  const [promo, setPromo] = useState(false);                       // «Хочу получать специальные предложения» (the mockup), optional
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [key] = useState(uid);
  const [account, setAccount] = useState<string>();
  const [pay, setPay] = useState(false);
  const [allT, setAllT] = useState<any[]>([]);
  // SIM cards and ТВ+ ordered with the internet (TMF622 items reliesOn it); undefined until the Helper reports — then its catalog defaults apply
  const [sims, setSims] = useState<number | undefined>(preSims);
  const [tv, setTv] = useState<boolean | undefined>(preTv);
  const [months, setMonths] = useState<number>(preMonths ?? 0);    // contract term of the chosen offering: 0 / 12 / 24 / 36
  const [monthly, setMonthly] = useState<number>();               // the Helper total per month (tiyn), the server recomputes it
  const [firstMonth, setFirstMonth] = useState<number>();         // the first month (ТВ+ free for 30 days, the promotion)
  const [action, setAction] = useState<Promo>();                 // TMF671 promotion of a new connection (shown; the server writes it on the product)
  const [editPlan, setEditPlan] = useState(false);                 // the Helper opened under the tariff card
  const pickPlan = (s: Sel) => { setTariff(s.offering); setSims(s.sims); setTv(s.tv); setMonths(s.months); setMonthly(s.totalMinor); setFirstMonth(s.firstMonthMinor); setAction(s.promo); };
  const priceNow = tariff ? monthly ?? priceOf(tariff) : 0;
  const payNow = tariff ? firstMonth ?? priceNow : 0;
  const extras = [tv ? "ТВ+" : "", sims ? `${sims} SIM` : ""].filter(Boolean).join(" и ");
  const [otp, setOtp] = useState<string>();                 // confirmed SMS code of the phone
  const [ptype, setPtype] = useState<"prepaid" | "postpaid">("prepaid");   // TMF666 accountType of the new ЛС
  const [geo, setGeo] = useState<Geo>();                    // the point the subscriber marked on the village map (for the installer)
  const [geoOpen, setGeoOpen] = useState(false);
  const [ssid, setSsid] = useState("");

  useEffect(() => {
    api("GET", `${D}/tariffs`).then((t: any[]) => {
      const g = gridTariffs(t);
      setAllT(t);
      setTariff(g.find((x) => x.id === preTariff) ?? g.find((x) => x.id === "PO-DAL200-36M") ?? g[0]);
    });
    if (preOnt) scanned(preOnt);
    else if (preAddr) api("GET", `${TA.address}/${encodeURIComponent(preAddr)}`).then((a) => pick(a, true), () => undefined);
  }, []);

  /** a house chosen on the map or in the search: TMF645 says whether it can be connected and whether an ONT is there.
   *  auto: the address came from the Map tab — go straight on when it can be connected */
  const asked = useRef(0);
  const pick = async (a: any, auto = false) => {
    const n = ++asked.current;
    setChecking(true); setAddr({ ...a, checking: true }); setGeo(undefined);
    try { const v = await qualify(a); if (n !== asked.current) return; setAddr(v); if (auto && v.available) go(v.ont ? "qr" : "tariff"); }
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
  const back = () => { setErr(undefined); if (idx > 0) { setDir("back"); setStep(flow[idx - 1]); } else onBack(); };

  const contactsOk = me ? agree : name.trim().length >= 2 && !!otp && agree;
  const free = !!tariff && priceNow === 0;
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
      ...(geo ? [{ text: `Точка для инсталлятора отмечена на карте села${geo.near ? `: рядом с домом ${geo.near}` : ""}` }] : []),
      ...(promo ? [{ text: "Абонент согласился получать специальные предложения DALACOM" }] : [])],
    productOrderItem: [{ id: "1", action: "add", productOffering: { id: tariff.id, name: tariff.name }, ...extra,
      product: { place: [placeRef(addr)], productCharacteristic: [{ name: "paymentType", value: priceOf(tariff) > 0 ? ptype : "prepaid" }, ...(priceOf(tariff) > 0 ? [{ name: "contractTermMonths", value: months }] : []),
        ...(geo ? [{ name: "geoLocation", value: `${geo.lat.toFixed(6)},${geo.lon.toFixed(6)}` }] : []), ...chars] } },
      // options of the internet: each one its own item related to it (TMF622 productOrderItemRelationship reliesOn)
      ...(tv ? [{ id: "tv", action: "add", productOffering: { id: TV_ID }, productOrderItemRelationship: [{ id: "1", relationshipType: "reliesOn" }] }] : []),
      ...Array.from({ length: sims ?? 0 }, (_, k) => ({ id: `sim${k + 1}`, action: "add", productOffering: { id: SIM_ID }, productOrderItemRelationship: [{ id: "1", relationshipType: "reliesOn" }] }))],
    // the monthly sum shown in the Helper: the server recomputes it and refuses the order if the catalog price changed
    ...(monthly != null ? { orderTotalPrice: [{ priceType: "recurring", recurringChargePeriod: "month", price: { taxIncludedAmount: { unit: "KZT", value: monthly / 100 } } }] } : {}),
  }, `${key}-order`);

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
  /** visit branch: book the window, order, WFM picks the installer */
  const book = async () => {
    setBusy(true); setErr(undefined);
    try {
      const cust = await party();
      const apt = await api("POST", TA.appointment, { validFor: slot.validFor, relatedPlace: placeRef(addr), category: "installation",
        // WFM: the installer of that exact time (role performer) comes with the slot
        relatedParty: [{ id: cust.id, name: cust.name, role: "Customer", "@referredType": "Customer" }, ...(slot.relatedParty ?? [])] }, `${key}-appointment`);
      const o = await order(cust, { appointment: { id: apt.id, "@referredType": "Appointment" } }, []);
      setAccount(o.billingAccount.id); setStep("booked");
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  /** Welcome — no payment: the ONT goes live at 1 Mbit/s right away */
  const connectFree = async () => {
    setBusy(true); setErr(undefined);
    try { await paySelf(); setStep("activating"); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (step === "activating" && account) return <Activating account={account} wifi={ssid.trim() ? { ssid: ssid.trim(), own: false } : undefined} onDone={() => onDone(account)} />;
  if (step === "booked" && account) return <Booked account={account} slot={slot} onDone={() => onDone(account)} onInstaller={onInstaller} />;
  const house = addr?.id?.startsWith("MNS-") ? addr.id.slice(4) : null;
  return (
    <div className={`screen cx ${step === "addr" ? "cx--map" : ""}`}>
      <header className="cxh">
        <button type="button" className="cxh__b" onClick={back} aria-label="Назад"><Icon name="back" /></button>
        <Wordmark className="cxh__wm" />
        <span className="cxh__n">{`${Math.max(0, idx) + 1} из ${flow.length}`}</span>
        <div className="cxh__bar" role="progressbar" aria-label="Шаги заявки" aria-valuemin={1} aria-valuemax={flow.length} aria-valuenow={Math.max(0, idx) + 1}>
          {flow.map((s, i) => <i key={s} className={i <= idx ? "on" : ""} />)}
        </div>
      </header>

      <div key={step} className={`cx__in cx__in--${dir}`}>
      {step === "addr" && <AddrStep addr={addr} checking={checking} onHouse={pickId} onAddr={(a) => pick(a)} onClear={() => { asked.current++; setAddr(undefined); setChecking(false); }}
        onNext={() => go(addr?.ont ? "qr" : "tariff")} />}

      {step === "qr" && (tko ? <TakeoverStep ont={tko} me={me} onFree={() => scanned(tko.serial)} onBack={() => setTko(undefined)} /> : <QrStep addr={addr} onScan={scanned} err={err} />)}

      {step === "self" && ont && <div className="body cx__body">
        <div className="ont-ok"><span className="verdict__ic"><Icon name="check" /></span><div><b>ONT {ont.serial} найден</b><span>{ont.address.name}{ont.flat ? `, кв. ${ont.flat}` : ""}</span></div></div>
        <label className="lbl">Услуга</label>
        {allT.length > 0 && <Builder all={allT} free initial={tariff?.id} initialSims={sims} initialTv={tv} onChange={pickPlan} />}
        <div className="hint"><Icon name="lock" /> 1 Мбит/с работает всегда, пока ONT дома: приложение, Kaspi, банки и eGov.{extras ? ` Интернет включится сразу после оплаты, ${extras} — вместе с ним.` : ""}</div>
        {!free && <PayType v={ptype} onChange={setPtype} />}
        <Who me={me} name={name} setName={setName} phone={phone} setPhone={(v) => { setPhone(v); setOtp(undefined); }} otp={otp} setOtp={setOtp} />
        <GeoRow geo={geo} onOpen={() => setGeoOpen(true)} onClear={() => setGeo(undefined)} />
        <label className="chk2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><i aria-hidden="true" /><span><OfferText /></span></label>
        {err && <div className="err">{err}</div>}
        {free || ptype === "postpaid" ? <button className="b" disabled={busy || !contactsOk || !tariff} onClick={connectFree}>{busy ? "Подключаем…" : free ? "Подключить бесплатно · 1 Мбит/с" : "Подключить · оплата по счёту"}</button>
          : <button className="b b--apple" disabled={!contactsOk || !tariff} onClick={() => setPay(true)}><span className="apple">Apple Pay</span>Оплатить {tariff ? tgm(payNow) : ""}</button>}
        <div className="hint">{free ? "Без срока и без оплаты. Полную скорость можно включить в кабинете в любой момент." : ptype === "postpaid" ? "Интернет включится сразу. Месяц считается от дня подключения: счёт — на следующий день после месяца, оплатить за 9 дней." : "Первый месяц вперёд — день оплаты станет расчётным днём. Подключение бесплатно."}</div>
      </div>}

      {step === "tariff" && <div className="body cx__body">
        <AddrCard addr={addr} house={house} onChange={() => go("addr")} />
        <h1 className="cx__t">{TITLE.tariff}</h1>
        {tariff && <PlanCard t={tariff} price={priceNow} first={firstMonth} promo={action} sims={sims ?? 0} tv={!!tv} months={months} />}
        <button type="button" className={`cx__more ${editPlan ? "on" : ""}`} aria-expanded={editPlan} onClick={() => setEditPlan(!editPlan)}>
          <span>{editPlan ? "Свернуть" : "Изменить тариф, срок, SIM и ТВ+"}</span><Icon name="chev" /></button>
        {/* the Helper is always mounted (it reports the catalog defaults to the card), shown under the card on «Изменить» */}
        <div className={`cx__fold ${editPlan ? "cx__fold--on" : ""}`} inert={!editPlan}><div>
          {allT.length > 0 && <Builder all={allT} initial={tariff?.id} initialSims={sims} initialTv={tv} onChange={pickPlan} />}
        </div></div>
        <button className="b cx__go" disabled={!tariff} onClick={() => { setEditPlan(false); go("date"); }}>Выбрать время</button>
      </div>}

      {step === "date" && <div className="body cx__body">
        <AddrCard addr={addr} house={house} onChange={() => go("addr")} />
        <h1 className="cx__t">{TITLE.date}</h1>
        <DateStep addr={addr} slot={slot} from={tariff?.availableFrom ?? undefined} onSlot={setSlot} onNext={() => go("contacts")} />
      </div>}

      {step === "contacts" && <div className="body cx__body">
        <h1 className="cx__t cx__t--top">{TITLE.contacts}</h1>
        <div className="rv">
          <div className="rv__r"><Icon name="pin" /><b>{shortAddr(addr.name)}</b><button type="button" className="rv__e" onClick={() => go("addr")}>Изменить</button></div>
          <div className="rv__r"><Icon name="wifi" /><b>{planName(tariff)}<span className="rv__sub">{tgp(priceNow)}/мес{extras ? ` · ${extras}` : ""}</span></b><button type="button" className="rv__e" onClick={() => { setEditPlan(true); go("tariff"); }}>Изменить</button></div>
          <div className="rv__r"><Icon name="calendar" /><b><DayMon iso={slot.validFor.startDateTime.slice(0, 10)} /><span className="rv__sub">{slotLabel(slot).replace("–", " – ")}</span></b><button type="button" className="rv__e" onClick={() => go("date")}>Изменить</button></div>
        </div>
        <PayType v={ptype} onChange={setPtype} />
        <Who me={me} name={name} setName={setName} phone={phone} setPhone={(v) => { setPhone(v); setOtp(undefined); }} otp={otp} setOtp={setOtp} />
        <GeoRow geo={geo} onOpen={() => setGeoOpen(true)} onClear={() => setGeo(undefined)} />
        <label className="chk2"><input type="checkbox" checked={promo} onChange={(e) => setPromo(e.target.checked)} /><i aria-hidden="true" /><span>Хочу получать специальные предложения от DALACOM</span></label>
        <label className="chk2"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><i aria-hidden="true" /><span><OfferText /></span></label>
        {err && <div className="err">{err}</div>}
        <button className="b cx__go" disabled={busy || !contactsOk} onClick={book}>{busy ? "Оформляем…" : "Оформить заявку"}</button>
        <div className="hint cx__hint">Инсталлятора назначит система. {ptype === "postpaid" ? "Месяц считается от дня подключения: счёт — на следующий день после месяца, оплатить за 9 дней." : "Первый месяц — в приложении до визита или в день подключения."}</div>
      </div>}
      </div>

      {geoOpen && addr && <GeoSheet addr={addr} house={house} geo={geo} onClose={() => setGeoOpen(false)} onPick={(g) => { setGeo(g); setGeoOpen(false); }} />}
      {pay && tariff && <ApplePay amount={payNow} label={`DALACOM · ${tariff.name}`} onCancel={() => setPay(false)} onPay={paySelf} onDone={() => { setPay(false); setStep("activating"); }} />}
    </div>
  );
}

/** «Маншук, Целинная, д. 4» → «Целинная, 4» */
const shortAddr = (n: string = "") => n.replace(/^Маншук,\s*/, "").replace(/,\s*д\.\s*/, ", ");

/** step 1 (the mockup's first screen): the village map, and a sheet with the search, the chosen house and its verdict.
 *  A tap on a house of the map or a found address asks TMF645; the button goes on only for a house that can be connected. */
function AddrStep({ addr, checking, onHouse, onAddr, onClear, onNext }: { addr: any; checking: boolean; onHouse: (id: string) => void; onAddr: (a: any) => void; onClear: () => void; onNext: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<any[]>();
  const [open, setOpen] = useState(false);
  const map = () => (frame.current?.contentWindow as any)?.ManshukMap;
  useEffect(() => {
    if (q.trim().length < 2) { setFound(undefined); return; }
    const t = setTimeout(async () => {
      const v = await api("POST", TA.validate, { provideAlternative: true, submittedGeographicAddress: { name: q } }).catch(() => null);
      setFound(v ? (v.validGeographicAddress ? [v.validGeographicAddress] : v.alternateGeographicAddress ?? []) : []);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const here = useRef(addr?.id); here.current = addr?.id;
  const onLoad = () => {
    const doc = frame.current?.contentDocument;
    doc?.addEventListener("map:building", (e: any) => { const id = e.detail?.id; if (id && `MNS-${id}` !== here.current) onHouse(`MNS-${id}`); });
    if (addr?.id?.startsWith("MNS-")) setTimeout(() => map()?.select?.(addr.id.slice(4)), 300);
  };
  const choose = (a: any) => {
    setQ(""); setFound(undefined); setOpen(false); (document.activeElement as HTMLElement)?.blur();
    onAddr(a);
    if (a.id?.startsWith("MNS-")) { here.current = a.id; map()?.select?.(a.id.slice(4)); }
  };
  const clear = () => { onClear(); map()?.close?.(); };
  const busy = !!addr && (addr.checking || checking);
  const u = addr && !busy && !addr.available && !addr.failed ? whyNot(addr.verdict) : null;
  const tone = !addr ? "idle" : busy ? "wait" : addr.failed ? "warn" : addr.available ? (addr.ont ? "ont" : "ok") : u && ["connected", "pending"].includes(u.kind) ? "info" : "warn";
  return (
    <div className="cxm">
      <div className="cxm__map"><iframe ref={frame} title="Карта села Маншук Маметова" src="/map/manshuk/?embed=1&sub=1" onLoad={onLoad} /></div>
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
            {found.length ? found.slice(0, 5).map((a) => <li key={a.id}><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(a)}><Icon name="pin" /><b>{shortAddr(a.name)}</b></button></li>)
              : <li className="cxs__none">Адрес не найден на карте сети. Проверьте улицу и номер дома.</li>}
          </ul>}
        </div>
        {addr ? <div className={`cxs__h cxs__h--${tone}`} aria-live="polite">
          <span className="cxs__hi"><Icon name="pin" /></span>
          <div className="grow"><b>{shortAddr(addr.name)}</b>
            <span className="cxs__st"><i aria-hidden="true" />{busy ? "Проверяем сеть у дома…" : addr.failed ? "Не удалось проверить дом. Попробуйте ещё раз." : addr.available ? (addr.ont ? "Роутер уже стоит — быстрое подключение" : "Подключение доступно") : u!.title}</span></div>
          <button type="button" className="cxs__chg" onClick={clear} aria-label="Выбрать другой дом"><Icon name="close" /></button>
        </div> : <p className="cxs__idle">Нажмите на свой дом на карте или найдите его по адресу. Например: <button type="button" className="lnk" onClick={() => { setQ("Целинная 4"); setOpen(true); }}>Целинная, 4</button>; с роутером в доме: <button type="button" className="lnk" onClick={() => { setQ("Целинная 11"); setOpen(true); }}>Целинная, 11</button></p>}
        {u && <p className="cxs__why">{u.text}</p>}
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
function PlanCard({ t, price, first, promo, sims, tv, months }: { t: any; price: number; first?: number; promo?: Promo; sims: number; tv: boolean; months: number }) {
  const speed = t.speed ?? speedOf(t.profile);
  return (
    <div className="pc" aria-label={`Выбран тариф ${planName(t)}`}>
      <div className="pc__h"><b className="pc__n">{planName(t)}</b><i className="pc__r" aria-hidden="true" /></div>
      <ul className="pc__l">
        {speed ? <li><Icon name="wifi" /><span>{speed} Мбит/с</span></li> : null}
        {sims > 0 && <li><SimIcon /><span>{sims} SIM</span></li>}
        {tv && <li><Icon name="tv" /><span>ТВ+</span></li>}
      </ul>
      {promo ? <>
        <div className="pc__p"><b className="num">{tgm(promo.monthMinor)}</b><span>/мес</span></div>
        <div className="pc__m">{`первые ${promo.months} месяца по акции, далее ${tgp(price)}/мес`}</div>
      </> : <div className="pc__p"><b className="num">{tgp(price)}</b><span>/мес</span></div>}
      <div className="pc__m">{months ? `Договор: ${yearsLabel(months / 12)}` : "Без договора, помесячно"}</div>
      {first != null && first < (promo ? promo.monthMinor : price) && <div className="pc__f">Первый месяц — {tgm(first)}: ТВ+ бесплатно</div>}
    </div>
  );
}
const SimIcon = () => <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M7 3h7.5L18 6.5V21H7Z" /><path d="M10 11.5h5v6h-5zM12.5 11.5v6M10 14.5h5" strokeWidth="1.4" /></svg>;

type Geo = { lat: number; lon: number; x: number; y: number; near?: string };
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
/** «Геопозиция · необязательно» (the mockup): opens the village map to mark the gate; once marked — where, and «убрать» */
function GeoRow({ geo, onOpen, onClear }: { geo?: Geo; onOpen: () => void; onClear: () => void }) {
  return <div className={`grw ${geo ? "grw--ok" : ""}`}>
    <button type="button" className="grw__b" onClick={onOpen}>
      <Icon name="navigate" />
      <span className="grw__t"><b>Геопозиция</b>{geo ? <span> · {geo.near ?? "точка отмечена"}</span> : <span className="muted"> · необязательно</span>}</span>
      <Icon name="chev" />
    </button>
    {geo && <button type="button" className="lnk grw__x" onClick={onClear}>убрать</button>}
  </div>;
}

/** Where exactly the installer should come — on our village map, not the phone's GPS (the user's rule, 10.12):
 *  the map opens on the chosen house, one finger moves it under a fixed pin, the card says which house the pin is at.
 *  «Я здесь» uses the phone's position only to move the map there. The point becomes WGS 84 (shared.tsx mapToGeo). */
function GeoSheet({ addr, house, geo, onClose, onPick }: { addr: any; house: string | null; geo?: Geo; onClose: () => void; onPick: (g: Geo) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [g, setG] = useState<any>();
  const [pt, setPt] = useState<{ x: number; y: number } | null>(null);
  const [moving, setMoving] = useState(false);
  const [note, setNote] = useState<string>();
  const map = () => (frame.current?.contentWindow as any)?.ManshukMap;
  useEffect(() => { mapGeo().then(setG); }, []);
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  // follow the middle of the map: while it moves the pin is lifted, when it stops the pin lands and names the house
  useEffect(() => {
    let last = "", still = 0, raf = 0;
    const tick = () => {
      const c = map()?.center?.();
      if (c) {
        const k = `${c.x.toFixed(1)},${c.y.toFixed(1)}`;
        if (k !== last) { last = k; still = performance.now(); setMoving(true); }
        else if (performance.now() - still > 160) { setMoving(false); setPt((p) => (p && Math.abs(p.x - c.x) < .05 && Math.abs(p.y - c.y) < .05 ? p : { x: c.x, y: c.y })); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  const me = g && house ? g.houses.find((h: any) => h.id === house) : null;
  const started = useRef(false);
  const fly = () => {
    const m = map(); if (!m || started.current) return;
    const start = geo ? { x: geo.x, y: geo.y } : me ? { x: me.x, y: me.y } : null;
    if (!start) return;
    started.current = true; m.panMode?.(); setTimeout(() => m.look?.(start.x, start.y, 150), 200);
  };
  useEffect(fly, [me]);    // the plan may arrive after the map: fly as soon as both are there
  // the house nearest to the pin, and how far the pin is from the chosen address
  const unit = g?.unitM ?? 2.1;
  const near = pt && g ? g.houses.reduce((b: any, h: any) => { const d = Math.hypot(h.x - pt.x, h.y - pt.y); return !b || d < b.d ? { h, d } : b; }, null) : null;
  const far = pt && me ? Math.round(Math.hypot(me.x - pt.x, me.y - pt.y) * unit) : null;
  // the house at the pin (within 40 m), its address only: one text the Kazakh translator can leave as it is
  const nearTxt = near && near.d * unit < 40 ? `${near.h.street}, ${near.h.number}` : undefined;
  const locate = () => {
    setNote(undefined);
    if (!("geolocation" in navigator)) { setNote("Телефон не даёт геопозицию — передвиньте карту сами"); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      const q = geoToMap(p.coords.latitude, p.coords.longitude);
      if (q.x < 200 || q.x > 1000 || q.y < 150 || q.y > 800) { setNote("Вы сейчас не в Маншуке — передвиньте карту к своему дому"); return; }
      map()?.look?.(q.x, q.y, 150);
    }, () => setNote("Нет доступа к геопозиции — передвиньте карту сами"), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  };
  return (
    <div className="gs" role="dialog" aria-modal="true" aria-label="Геопозиция для инсталлятора">
      <header className="gs__h">
        <button type="button" className="cxh__b" onClick={onClose} aria-label="Закрыть"><Icon name="close" /></button>
        <div><h2>Где вас найти</h2><p>Передвиньте карту: метка покажет, куда подойти инсталлятору</p></div>
      </header>
      <div className="gs__map">
        <iframe ref={frame} title="Карта села: отметьте точку" src="/map/manshuk/?embed=1&sub=1&pick=1" onLoad={fly} />
        <div className={`gs__pin ${moving ? "gs__pin--up" : ""}`} aria-hidden="true"><svg viewBox="-12 -30 24 32"><path d="M0 0C-2.6-5-10-11-10-18.5a10 10 0 0 1 20 0C10-11 2.6-5 0 0Z" /><circle cy="-18.5" r="3.6" /></svg><i /></div>
        <button type="button" className="gs__me" onClick={locate}><Icon name="navigate" />Я здесь</button>
      </div>
      <div className="gs__card" aria-live="polite">
        <b>{moving ? "Отпустите карту…" : nearTxt ?? (pt ? "Точка на карте" : "Передвиньте карту к своему дому")}</b>
        <span>{note ?? (far != null && !moving ? (far < 25 ? "Это ваш дом" : `До вашего дома: ${far} м`) : " ")}</span>
        <button type="button" className="b" disabled={!pt || moving} onClick={() => { if (!pt) return; const w = mapToGeo(pt.x, pt.y); onPick({ ...w, x: pt.x, y: pt.y, near: nearTxt }); }}>Готово</button>
      </div>
    </div>
  );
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
      {!list ? <div className="muted">Загрузка квартир…</div> : <>
        {(() => {
          const btn = (f: any) => <button key={f.flat} type="button" role="radio" aria-checked={sel?.flat === f.flat} disabled={f.taken}
            className={`flats__i ${sel?.flat === f.flat ? "on" : ""} ${f.taken ? `is-${f.state}` : ""}`} title={f.taken ? (f.state === "pending" ? "Заявка уже оформлена" : "Уже подключена") : `Квартира ${f.flat}`}
            onClick={() => setSel(f)}><b translate="no">{f.flat}</b><small>{f.taken ? (f.state === "pending" ? "заявка" : "подключена") : "свободна"}</small></button>;
          // the house as it stands: entrance by entrance, the top floor first
          const ents = [...new Set(list.map((f) => f.entrance).filter(Boolean))] as number[];
          if (!ents.length) return <div className="flats" role="radiogroup" aria-label="Квартира">{list.map(btn)}</div>;
          return <div className="ents" role="radiogroup" aria-label="Квартира">{ents.map((e) => {
            const fl = list.filter((f) => f.entrance === e), floors = [...new Set(fl.map((f) => f.floor))].sort((x, y) => y - x);
            return <div key={e} className="ents__e"><div className="ents__h">Подъезд {e}</div>
              {floors.map((n) => <div key={n} className="ents__f"><span className="ents__n" aria-hidden="true">{n}</span><div className="ents__r">{fl.filter((f) => f.floor === n).map(btn)}</div></div>)}</div>;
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

function Scanner({ onCode, onClose }: { onCode: (text: string) => void; onClose: () => void }) {
  const v = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string>();
  useEffect(() => {
    let stream: MediaStream | undefined, timer: any, stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stop) return;
        v.current!.srcObject = stream; await v.current!.play();
        const det = new (window as any).BarcodeDetector({ formats: ["qr_code"] });
        const loop = async () => { if (stop) return; try { const r = await det.detect(v.current); if (r[0]?.rawValue) { onCode(r[0].rawValue); return; } } catch { /* next frame */ } timer = setTimeout(loop, 250); };
        loop();
      } catch { setErr("Нет доступа к камере. Разрешите доступ к камере в настройках телефона."); }
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return <div className="scanner"><video ref={v} muted playsInline /><i className="scanner__frame" />{err && <div className="err">{err}</div>}<button className="ib ib--light scanner__x" onClick={onClose} aria-label="Закрыть камеру"><Icon name="close" /></button></div>;
}

/** Month calendar for a year ahead (TMF646 searchTimeSlot, asked month by month) and the hourly visit times of the chosen day */
const WDAY_FULL = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
export function DateStep({ addr, slot, from = "", onSlot, onNext, spec, next = "К оформлению" }: { addr: any; slot: any; from?: string; onSlot: (s: any) => void; onNext: () => void;
  /** the kind of work (TMF713 WorkSpecification of WFM): its norm sets the length of the visit */
  spec?: string; next?: string }) {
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
  useEffect(() => {                                                        // first ask: today from the search date, the nearest free day
    api("POST", TA.slots, { relatedPlace: placeRef(addr), ...work }).then((r) => {
      setExact((r.relatedEntity ?? []).some((e: any) => e?.["@referredType"] === "WorkSpecification"));
      const first = (r.availableTimeSlot ?? []).find(sold)?.validFor.startDateTime as string | undefined;
      const off = first ? /([+-]\d\d):(\d\d)$/.exec(first) : null;
      const t = new Date(Date.parse(r.searchDate) + (off ? (Number(off[1]) * 60 + Math.sign(Number(off[1])) * Number(off[2])) * 60000 : 0)).toISOString().slice(0, 10);
      setToday(t); setYm((first ?? (from > t ? from : t)).slice(0, 7)); setDate((d) => d || (first?.slice(0, 10) ?? ""));
    });
  }, []);
  useEffect(() => {
    if (!ym || slots[ym]) return;
    const end = addDays(`${nextYm(ym)}-01`, -1);
    ask(`${ym}-01`, end).then((r) => setSlots((m) => ({ ...m, [ym]: (r.availableTimeSlot ?? []).filter(sold) })));
  }, [ym]);
  useEffect(() => {                                                        // exact times: the whole chosen day from WFM
    if (!exact || !date || dayExact[date]) return;
    ask(date, date).then((r) => setDayExact((m) => ({ ...m, [date]: (r.availableTimeSlot ?? []).filter(sold) })), () => setDayExact((m) => ({ ...m, [date]: [] })));
  }, [exact, date]);
  if (!today || !ym) return <div className="muted cx__wait"><span className="spin" />Смотрим загрузку инсталляторов…</div>;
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
  const HOURS = Array.from({ length: 9 }, (_, k) => 9 + k);                 // the visit windows of a day, 09:00–18:00 (TMF646)
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  return (
    <>
      <div className="cal" role="grid" aria-label="Дата визита">
        <div className="cal__m"><button type="button" className="cal__nav" disabled={!canPrev} onClick={() => go(prevYm(ym))} aria-label="Предыдущий месяц"><Icon name="back" /></button>
          <span>{MONTHS_FULL[Number(ym.slice(5, 7)) - 1]} {ym.slice(0, 4)}</span>
          <button type="button" className="cal__nav cal__nav--r" disabled={!canNext} onClick={() => go(nextYm(ym))} aria-label="Следующий месяц"><Icon name="back" /></button></div>
        <div className="cal__w">{["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((w) => <span key={w}>{w}</span>)}</div>
        <div className="cal__g">{cells.map((c) => {
          const inM = c.slice(0, 7) === ym;
          if (!inM) return <span key={c} className="cal__d cal__d--out" aria-hidden />;
          const ok = !!ms && has.has(c) && c <= last;
          return <button key={c} type="button" role="gridcell" disabled={!ok} aria-selected={date === c} aria-label={`${Number(c.slice(8, 10))} ${MONTHS_FULL[Number(c.slice(5, 7)) - 1]}${ok ? "" : " — нет свободного времени"}`}
            className={`cal__d ${date === c ? "on" : ""} ${c === today ? "today" : ""} ${c < today ? "past" : ""}`}
            onClick={() => { setDate(c); onSlot(undefined); }}>{Number(c.slice(8, 10))}</button>;
        })}</div>
        {!ms && <div className="cal__load"><span className="spin" /></div>}
      </div>
      {date ? <>
        <h2 className="cx__h2"><DayMon iso={date} />{date.slice(0, 4) !== today.slice(0, 4) ? ` ${date.slice(0, 4)}` : ""}<span className="cx__h2s">{WDAY_FULL[wdOf(date)]}</span></h2>
        {exact ? <div className="slots" role="radiogroup" aria-label="Время визита">
          {!dayExact[date] && <div className="muted cx__wait"><span className="spin" />Смотрим свободное время…</div>}
          {(dayExact[date] ?? []).map((s) => {
            const on = slot?.validFor.startDateTime === s.validFor.startDateTime;
            return <label key={s.validFor.startDateTime} className={`slot ${on ? "on" : ""}`}>
              <input type="radio" name="slot" checked={on} onChange={() => onSlot(s)} /><i aria-hidden="true" />
              <b>{s.validFor.startDateTime.slice(11, 16)} – {String(s.validFor.endDateTime ?? "").slice(11, 16)}</b>{s.relatedParty?.[0]?.name ? <span translate="no">{s.relatedParty[0].name}</span> : null}</label>;
          })}
        </div> : <div className="slots" role="radiogroup" aria-label="Время визита">
          {HOURS.map((h) => {
            const s = daySlots.find((x) => Number(x.validFor.startDateTime.slice(11, 13)) === h);
            const on = !!s && slot?.validFor.startDateTime === s.validFor.startDateTime;
            return <label key={h} className={`slot ${on ? "on" : ""} ${s ? "" : "slot--off"}`}>
              <input type="radio" name="slot" disabled={!s} checked={on} onChange={() => s && onSlot(s)} /><i aria-hidden="true" />
              <b>{hh(h)} – {hh(h + 1)}</b>{!s && <span>все инсталляторы заняты</span>}</label>;
          })}
        </div>}
        {(exact ? dayExact[date]?.length === 0 : !daySlots.length) && <div className="empty">На этот день всё занято — выберите другой</div>}
      </> : <div className="hint">Выберите день визита в календаре</div>}
      <div className="hint"><Icon name="users" /> {exact ? "Точное время визита. Инсталлятора назначит система: свободного именно в это время, с лучшим баллом." : "Инсталлятора назначит система: свободного в это время и с лучшим рейтингом."}</div>
      <button type="button" className="b cx__go" disabled={!slot} onClick={onNext}>{next}</button>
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

/** after Apple Pay: OSS switches the preinstalled ONT on; the screen follows the real state of the account */
function Activating({ account, wifi, onDone }: { account: string; wifi?: { ssid: string; own: boolean }; onDone: () => void }) {
  const [a, setA] = useState<any>();
  useEffect(() => {
    let stop = false;
    const tick = async () => { try { const x = await api("GET", `${D}/app/accounts/${account}`); if (!stop) setA(x); } catch { /* retry */ } if (!stop) setTimeout(tick, 900); };
    tick();
    return () => { stop = true; };
  }, [account]);
  const p = a?.products?.[0];
  const live = p?.status === "active";
  const o = a?.orders?.[0];
  return (
    <div className="screen">
      <div className={`act ${live ? "act--live" : ""}`}>
        <div className="act__ring"><span className="act__ic"><Icon name={live ? "check" : "router"} /></span></div>
        <h2>{live ? "Интернет работает!" : "Включаем ваш ONT…"}</h2>
        <p>{live ? <>Скорость <b>{speedOf(p.tariffProfile ?? p.profile)} Мбит/с</b>. {wifi ? <>Сеть Wi-Fi <b>{wifi.ssid}</b>{wifi.own ? ", пароль — ваш." : ", пароль — на наклейке ONT. Сменить его можно в кабинете после подключения."}</> : "Wi-Fi и пароль — на той же наклейке ONT."}</> : "Сеть регистрирует ONT и открывает порт — обычно несколько секунд."}</p>
        {o && <ol className="trk trk--light">{o.steps.map((s: any, i: number) => <li key={s.key} className={s.done ? "done" : o.steps.findIndex((x: any) => !x.done) === i ? "cur" : ""}><i>{s.done ? <Icon name="check" /> : i + 1}</i><span>{s.title}{s.note ? <em>{s.note}</em> : null}</span></li>)}</ol>}
        {live && <div className="act__sum"><span>{p.price && a.paymentType === "prepaid" ? "Списано за месяц" : "Абонплата"}</span><b>{p.price ? <>{tgm(p.promo?.priceMinor ?? p.price)}{a.paymentType === "postpaid" ? " в месяц · счёт после месяца" : ""}</> : "0 ₸ · без срока"}</b><span>Лицевой счёт</span><b>{a.id}</b></div>}
        <button className="b b--white" disabled={!live} onClick={onDone}>{live ? "В личный кабинет" : "Подключаем…"}</button>
      </div>
    </div>
  );
}

/** visit branch done: who got the job, live progress, and the installer's app next to it */
function Booked({ account, slot, onDone, onInstaller }: { account: string; slot: any; onDone: () => void; onInstaller: (id: string, account?: string) => void }) {
  const [a, setA] = useState<any>();
  useEffect(() => {
    const load = () => api("GET", `${D}/app/accounts/${account}`).then(setA, () => undefined);
    load();
    const es = new EventSource(`${D}/stream`); let t: any;
    es.onmessage = () => { clearTimeout(t); t = setTimeout(load, 300); };
    return () => es.close();
  }, [account]);
  const o = a?.orders?.[0];
  const inst = o?.installer;
  useEffect(() => { if (inst?.id) onInstaller(inst.id, account); }, [inst?.id]);
  return (
    <div className="screen">
      <div className="fin fin--top"><div className="fin__ic"><Icon name="check" /></div><h2>Заявка {o?.id ?? ""} принята</h2>
        <p>Инсталлятор приедет <b>{dd(slot.validFor.startDateTime.slice(0, 10))}, {slotLabel(slot)}</b>. Накануне придёт SMS.</p></div>
      <div className="body">
        {inst ? <div className="card inst">
          <div className="inst__row"><span className="ava">{initials(inst.name)}</span><div className="grow"><b>{inst.name}</b><span className="muted small">{inst.kind === "partner" ? "Сертифицированный партнёр" : "Инсталлятор DALACOM"} · <Icon name="star" /> {inst.rating}</span></div>
            {inst.phone && <a className="ib" href={`tel:${inst.phone.replace(/\s/g, "")}`} aria-label="Позвонить инсталлятору"><Icon name="phone" /></a>}</div>
          <div className="inst__note"><Icon name="bolt" />Система назначила его автоматически: свободен в это окно, меньше всего заявок, высокий рейтинг. Заявка уже в его приложении.</div>
        </div> : <div className="card muted">Назначаем инсталлятора…</div>}
        {o && <div className="card"><div className="card__t"><Icon name="order" />Путь заявки</div>
          <ol className="trk">{o.steps.map((s: any, i: number) => <li key={s.key} className={s.done ? "done" : o.steps.findIndex((x: any) => !x.done) === i ? "cur" : ""}><i>{s.done ? <Icon name="check" /> : i + 1}</i><span>{s.title}{s.note ? <em>{s.note}</em> : null}</span></li>)}</ol></div>}
        <button className="b" onClick={onDone}>Перейти в личный кабинет</button>
        <div className="hint">Абонплата начнёт считаться только со дня, когда интернет заработает. Лицевой счёт {account}.</div>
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
  const [wait, setWait] = useState(0);
  useEffect(() => { if (!wait) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);
  const send = async () => {
    setBusy(true); setErr(undefined); setCode("");
    try { const r = await api("POST", `${D}/app/otp`, { phone }); setSent({ id: r.id, sms: r.demoSms }); setWait(30); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const verify = async (c: string) => {
    setBusy(true); setErr(undefined);
    try { const v = await api("POST", `${D}/app/otp/verify`, { id: sent!.id, code: c }); if (v?.token) appToken.set(v.token); onConfirmed(sent!.id); setSent(undefined); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const full = phone.replace(/\D/g, "").length >= 11;
  return (
    <div className="otp">
      <label className="lbl" htmlFor="c-phone">Телефон</label>
      <div className="otp__row">
        <input id="c-phone" className="in" value={phone} inputMode="tel" autoComplete="tel" onChange={(e) => { onPhone(e.target.value); setSent(undefined); }} />
        {confirmed ? <span className="otp__ok"><Icon name="check" />подтверждён</span>
          : <button type="button" className="b b--sm b--soft" disabled={!full || busy || wait > 0} onClick={send}>{wait > 0 ? `${wait} с` : sent ? "Ещё раз" : "Получить код"}</button>}
      </div>
      {sent && !confirmed && <>
        <div className="sms" role="status"><span className="sms__ic"><Icon name="phone" /></span><div><b>Сообщения · сейчас</b><span>{sent.sms}</span></div></div>
        <label className="lbl" htmlFor="c-code">Код из SMS</label>
        <input id="c-code" className="in otp__code" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={code} placeholder="• • • •"
          onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 4); setCode(v); if (v.length === 4) verify(v); }} />
      </>}
      {err && <div className="err">{err}</div>}
    </div>
  );
}

/** «Принимаю договор-оферту …» with the word «договор-оферта» linking to the offer (PDF); Kazakh has its own word order,
 *  so the sentence is written per language (translate="no": the page translator must not cut it) */
export function OfferText() {
  const lang = useLang();
  const a = (w: string) => <a className="chk2__a" href={OFFER_URL} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{w}</a>;
  return lang === "kk"
    ? <span translate="no">DALACOM {a("шарт-офертасын")} және дербес деректерді өңдеуге келісімді қабылдаймын</span>
    : <span translate="no">Принимаю {a("договор-оферту")} DALACOM и согласие на обработку персональных данных</span>;
}
