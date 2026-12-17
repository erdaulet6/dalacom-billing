/**
 * Prototype: a resident joins the Wi-Fi of the ONT that already works at 1 Mbit/s (the network profile WELCOME-1M while the ONT is
 * at home — a state of the network, not a tariff: PO decisions R2 / Q4). The phone opens the captive portal of DALACOM by itself
 * ("Вход в сеть"): the portal knows the ONT, so it knows the house.
 *   Wi-Fi settings → network of the ONT (password from the sticker) → captive portal → sign-up / sign-in by an SMS code →
 *   full speed: a tariff of the Dalacom grid with Apple Pay → cabinet: own Wi-Fi name and password (goes to the ONT, never stored in BSS) → reconnect.
 * Every step is the real backend: TMF632/629 party and customer, TMF622 order (selfInstall on the chosen tariff), TMF654 top-up.
 */
import { useEffect, useState } from "react";
import { Emblem, Icon } from "../icons.tsx";
import { api, D, TA, TMF, gridTariffs, priceOf, speedOf, store, TariffPicker, tgm, uid } from "./shared.tsx";
import { ApplePay, OfferText, PasswordInput, PhoneConfirm } from "./connect.tsx";
import { LoadError, SkeletonBlock, SkeletonCard, SkeletonList } from "./skeleton.tsx";

type Scene = "settings" | "joining" | "portal" | "signup" | "cabinet" | "wifi" | "speed" | "rejoin";
const KEY = "dalacom-portal";
const STICKER_PW = "dala-7Kq3Tz";

const NARRATION: { scene: Scene[]; title: string; text: string }[] = [
  { scene: ["settings", "joining"], title: "ONT уже раздаёт Wi-Fi", text: "В доме Маншука ONT уже стоит и даёт 1 Мбит/с — это состояние сети, не тариф: интернет есть ещё до договора." },
  { scene: ["portal"], title: "Captive portal DALACOM", text: "Сеть пускает новичка только на портал и белый список. ONT знает свой дом — адрес вводить не нужно." },
  { scene: ["signup"], title: "Договор по SMS-коду", text: "TMF632/629 — абонент. Телефон подтверждён кодом — это подпись оферты. Заказа ещё нет: его оформит выбор скорости." },
  { scene: ["cabinet", "wifi"], title: "Свой пароль Wi-Fi", text: "Пароль уходит прямо на ONT (OSS / TR-069). В BSS — только имя сети и отметка «пароль задан»." },
  { scene: ["speed"], title: "Полная скорость", text: "TMF622 — заказ selfInstall на выбранный тариф, Apple Pay пополняет баланс (TMF654), биллинг списывает месяц и включает скорость: OSS получает профиль тарифа." },
  { scene: ["rejoin"], title: "Новая сеть", text: "ONT перезапустил Wi-Fi с новым паролем. Телефон подключается заново — уже на выбранной скорости." },
];

/** a free preinstalled ONT (a flat of a ЖК, src/domain/coverage.ts MDU): the first one not connected yet */
export const freeOnt = () => api("GET", `${D}/app/ont/free`);

export function WifiPortal() {
  const saved = (() => { try { return JSON.parse(store.get(KEY) ?? "null"); } catch { return null; } })();
  const [scene, setScene] = useState<Scene>("settings");
  const [ont, setOnt] = useState<any>(saved?.ont);
  const [account, setAccount] = useState<string | undefined>(saved?.account);
  const [me, setMe] = useState<{ id: string; name: string; phone: string } | undefined>(saved?.me);
  const [ssid, setSsid] = useState<string>(saved?.ssid ?? "");
  const [a, setA] = useState<any>();
  const [err, setErr] = useState<string>();

  useEffect(() => { if (!ont) freeOnt().then((o) => { setOnt(o); setSsid(`DALACOM-${o.serial.slice(-3)}`); }, (e) => setErr(e.message)); }, []);
  useEffect(() => { store.set(KEY, JSON.stringify({ ont, account, me, ssid })); }, [ont, account, me, ssid]);
  const load = () => account ? api("GET", `${D}/app/accounts/${account}`).then(setA, () => undefined) : Promise.resolve();
  useEffect(() => { load(); }, [account, scene]);
  const p = a?.products?.[0];
  const speed = p ? speedOf(p.profile) ?? "1" : "1";
  const reset = () => { store.set(KEY, null); location.reload(); };

  const join = () => { setScene("joining"); setTimeout(() => setScene(account || me ? "cabinet" : "portal"), 1600); };
  const step = NARRATION.findIndex((n) => n.scene.includes(scene));

  return (
    <div className="pt">
      <div className="pt__col">
        <div className="duo__cap"><b>Телефон жильца</b><span>подключается к Wi-Fi своего ONT</span><button className="lnk" onClick={reset}>заново</button></div>
        <div className="phone pt__phone">
          <div className="os"><span>9:41</span><span className="os__r">{scene === "settings" ? "" : <><Icon name="wifi" />{ssid}</>}<i className="os__bat" /></span></div>
          {err && !ont && <div style={{ margin: 16 }}><LoadError text="Не удалось найти свободный ONT для демонстрации. Попробуйте ещё раз." onRetry={() => { setErr(undefined); freeOnt().then((o) => { setOnt(o); setSsid(`DALACOM-${o.serial.slice(-3)}`); }, (e) => setErr(e.message)); }} /></div>}
          {err && ont && <div className="err" style={{ margin: 16 }}>{err}</div>}
          {!ont && !err && <SkeletonBlock label="Загружаем" className="pt__skel"><SkeletonList count={4} lines={1} /></SkeletonBlock>}
          {ont && scene === "settings" && <Settings ssid={ssid} onJoin={join} />}
          {scene === "joining" && <div className="pt__join"><span className="spin" /><b>Подключение к «{ssid}»…</b><span>Wi-Fi ONT {ont?.serial}</span></div>}
          {ont && scene === "portal" && <Captive ssid={ssid}><Portal ont={ont} onSignup={() => setScene("signup")} /></Captive>}
          {ont && scene === "signup" && <Captive ssid={ssid}><Signup onDone={(c) => { setMe(c); setScene("cabinet"); }} onBack={() => setScene("portal")} /></Captive>}
          {scene === "cabinet" && !a && !me && <SkeletonBlock label="Загружаем кабинет" className="pt__skel"><SkeletonCard lines={3} action /><SkeletonList count={2} lines={1} /></SkeletonBlock>}
          {scene === "cabinet" && (a || (me && !account)) && <Captive ssid={ssid}><Cabinet a={a} me={me} speed={speed} onWifi={() => setScene("wifi")} onSpeed={() => setScene("speed")} /></Captive>}
          {scene === "wifi" && a && <Captive ssid={ssid}><WifiForm a={a} ssid={ssid} onDone={(s) => { setSsid(s); setScene("rejoin"); }} onBack={() => setScene("cabinet")} /></Captive>}
          {scene === "speed" && (a || me) && <Captive ssid={ssid}><Speed a={a} me={me} ont={ont} onOrdered={setAccount} onDone={() => { load(); setScene("cabinet"); }} onBack={() => setScene("cabinet")} /></Captive>}
          {scene === "rejoin" && <Settings ssid={ssid} fresh onJoin={join} />}
        </div>
      </div>
      <ol className="pt__story" aria-label="Что происходит в системе">
        {NARRATION.map((n, i) => <li key={n.title} className={i === step ? "on" : i < step ? "done" : ""}><i>{i < step ? <Icon name="check" /> : i + 1}</i><div><b>{n.title}</b><span>{n.text}</span></div></li>)}
        <li className="pt__links"><a href="/app/" target="_blank" rel="noreferrer">Приложение абонента</a> · <a href="/#/accounts" target="_blank" rel="noreferrer">Консоль биллинга</a>{account ? <> · счёт {account}</> : null}</li>
      </ol>
    </div>
  );
}

/** the phone's own Wi-Fi settings (not DALACOM UI) */
function Settings({ ssid, fresh, onJoin }: { ssid: string; fresh?: boolean; onJoin: () => void }) {
  const [ask, setAsk] = useState(false);
  const [pw, setPw] = useState(fresh ? "" : STICKER_PW);
  const nets: [string, number][] = [["Beeline_5G", 2], ["TP-Link_4C1A", 1], ["Kazakhtelecom-37", 1]];
  return (
    <div className="ios">
      <div className="ios__h"><span className="ios__back">‹ Настройки</span><b>Wi-Fi</b></div>
      <div className="ios__g"><div className="ios__row"><span>Wi-Fi</span><i className="ios__sw" /></div></div>
      {fresh && <div className="ios__note">Сеть «{ssid}» перезапущена с вашим паролем. Подключитесь заново.</div>}
      <div className="ios__cap">Сети</div>
      <div className="ios__g">
        <button className="ios__row ios__net" onClick={() => setAsk(true)}><span><b>{ssid}</b>{fresh ? <small>ваша сеть</small> : <small>ONT DALACOM в доме</small>}</span><span className="ios__ic"><Icon name="lock" /><Icon name="wifi" /></span></button>
        {nets.map(([n]) => <div key={n} className="ios__row ios__net ios__net--off"><span>{n}</span><span className="ios__ic"><Icon name="lock" /><Icon name="wifi" /></span></div>)}
      </div>
      {!fresh && <div className="ios__hint">Пароль — на наклейке ONT: <code>{STICKER_PW}</code></div>}
      {ask && <div className="ios__sheet" role="dialog" aria-label="Пароль сети">
        <div className="ios__sheet-p">
          <div className="ios__sh"><button className="lnk" onClick={() => setAsk(false)}>Отменить</button><b>Введите пароль для «{ssid}»</b><button className="lnk" disabled={pw.length < 8} onClick={() => { setAsk(false); onJoin(); }}>Подкл.</button></div>
          <input className="in" type="text" value={pw} autoFocus onChange={(e) => setPw(e.target.value)} placeholder="Пароль" aria-label="Пароль сети" />
          {fresh && <div className="hint">Введите пароль, который вы задали в кабинете.</div>}
        </div>
      </div>}
    </div>
  );
}

/** the system "Вход в сеть" sheet that phones open on a captive network */
function Captive({ ssid, children }: { ssid: string; children: React.ReactNode }) {
  return (
    <div className="cap">
      <div className="cap__bar"><span className="lnk">Отменить</span><b>Вход в сеть</b><span className="cap__ssid">{ssid}</span></div>
      <div className="cap__url"><Icon name="lock" />portal.dalacom.kz</div>
      <div className="cap__body">{children}</div>
    </div>
  );
}

function Portal({ ont, onSignup }: { ont: any; onSignup: () => void }) {
  return (
    <div className="body">
      <div className="pt__hero"><span className="brand brand--light"><Emblem className="brand__g" /><b>DALACOM</b></span>
        <h2>Интернет уже работает</h2><p>1 Мбит/с работает, пока ONT дома. Полная скорость — после выбора тарифа и оплаты.</p></div>
      <div className="ont-ok"><span className="verdict__ic"><Icon name="router" /></span><div><b>ONT {ont.serial}</b><span>{ont.address.name}{ont.flat ? `, кв. ${ont.flat}` : ""}</span></div></div>
      <div className="pt__works"><span>Уже работает:</span>{["Приложение DALACOM", "Kaspi", "Halyk", "eGov", "WhatsApp"].map((x) => <i key={x}>{x}</i>)}</div>
      <button className="b" onClick={onSignup}>Войти или зарегистрироваться</button>
      <div className="hint">Регистрация — минута: имя и телефон с SMS-кодом. Адрес и ONT мы уже знаем.</div>
    </div>
  );
}

/** a new resident: name + phone (SMS) → the customer (TMF632/629), no order yet: 1 Mbit/s is the network, not a tariff (R2).
 *  The order is placed with the tariff the resident picks (Speed). */
function Signup({ onDone, onBack }: { onDone: (c: { id: string; name: string; phone: string }) => void; onBack: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("+7 ");
  const [otp, setOtp] = useState<string>();
  const [agree, setAgree] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [key] = useState(uid);
  const go = async () => {
    setBusy(true); setErr(undefined);
    try {
      const [givenName, ...rest] = name.trim().split(/\s+/);
      const contactMedium = [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: phone } }];
      const ind = await api("POST", TA.individual, { givenName, familyName: rest.join(" "), fullName: name.trim(), contactMedium }, `${key}-party`);
      const cust = await api("POST", TA.customer, { name: name.trim(), engagedParty: { id: ind.id, name: name.trim(), "@referredType": "Individual" }, contactMedium }, `${key}-customer`);
      onDone({ id: cust.id, name: cust.name, phone });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="body">
      <button className="lnk" onClick={onBack}>‹ Назад</button>
      <h2 className="pt__h">Регистрация</h2>
      <label className="lbl" htmlFor="p-name">Имя и фамилия</label><input id="p-name" className="in" value={name} onChange={(e) => setName(e.target.value)} placeholder="Как к вам обращаться" />
      <PhoneConfirm phone={phone} onPhone={(v) => { setPhone(v); setOtp(undefined); }} confirmed={otp} onConfirmed={setOtp} />
      <label className="chk"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><OfferText onAccept={() => setAgree(true)} /></label>
      {err && <div className="err">{err}</div>}
      <button className="b" disabled={busy || !otp || name.trim().length < 2 || !agree} onClick={go}>{busy ? "Регистрируем…" : "Войти в кабинет"}</button>
    </div>
  );
}

function Cabinet({ a, me, speed, onWifi, onSpeed }: { a?: any; me?: { name: string }; speed: string; onWifi: () => void; onSpeed: () => void }) {
  if (!a) return (
    <div className="body">
      <div className="pt__me"><span className="muted small">Здравствуйте, {me?.name.split(" ")[0]}</span>
        <div className="pt__speed"><b>1</b><small>Мбит/с</small></div><span>Пока ONT дома · без тарифа</span></div>
      <button className="pt__act" onClick={onSpeed}><span className="verdict__ic"><Icon name="bolt" /></span><span><b>Включить полную скорость</b><small>Dalacom 100 / 300 / 500 от 5 799 ₸</small></span><Icon name="arrow" /></button>
      <div className="hint">Свой пароль Wi-Fi можно задать после подключения тарифа.</div>
    </div>
  );
  const p = a.products?.[0];
  const free = !p?.price;
  return (
    <div className="body">
      <div className="pt__me"><span className="muted small">Здравствуйте, {a.customer.name.split(" ")[0]}</span>
        <div className="pt__speed"><b>{speed}</b><small>Мбит/с</small></div><span>{p?.name} · {free ? "0 ₸, без срока" : `${tgm(p.price)}/мес`}</span>
        <span className="muted small">Лицевой счёт {a.id}</span></div>
      <button className="pt__act" onClick={onWifi}><span className="verdict__ic"><Icon name="lock" /></span><span><b>Сменить пароль Wi-Fi</b><small>{p?.wifiPasswordSet ? "Свой пароль задан" : "Сейчас — пароль с наклейки ONT"}</small></span><Icon name="arrow" /></button>
      <button className="pt__act" onClick={onSpeed}><span className="verdict__ic"><Icon name="bolt" /></span><span><b>{free ? "Включить полную скорость" : "Услуги и баланс"}</b><small>{free ? "Dalacom 100 / 300 / 500 от 5 799 ₸" : `Баланс ${tgm(a.balances?.wallet ?? 0)}`}</small></span><Icon name="arrow" /></button>
      <a className="pt__act" href="/app/?login=1" target="_blank" rel="noreferrer"><span className="verdict__ic"><Icon name="users" /></span><span><b>Приложение DALACOM</b><small>Баланс, автоплатёж Kaspi, уведомления</small></span><Icon name="arrow" /></a>
    </div>
  );
}

function WifiForm({ a, ssid, onDone, onBack }: { a: any; ssid: string; onDone: (ssid: string) => void; onBack: () => void }) {
  const [name, setName] = useState(ssid);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { await api("POST", `${D}/app/accounts/${a.id}/wifi`, { ssid: name.trim(), password: pw }); setTimeout(() => onDone(name.trim()), 900); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <div className="body">
      <button className="lnk" onClick={onBack}>‹ Кабинет</button>
      <h2 className="pt__h">Wi-Fi дома</h2>
      <label className="lbl" htmlFor="pw-ssid">Имя сети</label><input id="pw-ssid" className="in" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
      <label className="lbl" htmlFor="pw-new">Новый пароль</label>
      <PasswordInput id="pw-new" value={pw} onChange={setPw} />
      <div className="hint">Пароль уйдёт прямо на ONT — в DALACOM он не хранится. Wi-Fi перезапустится, все устройства подключатся заново.</div>
      {err && <div className="err">{err}</div>}
      <button className="b" disabled={busy || !name.trim() || pw.length < 8} onClick={save}>{busy ? "Отправляем на ONT…" : "Сохранить"}</button>
    </div>
  );
}

function Speed({ a, me, ont, onOrdered, onDone, onBack }: { a?: any; me?: { id: string; name: string; phone: string }; ont?: any; onOrdered: (acc: string) => void; onDone: () => void; onBack: () => void }) {
  const [tariffs, setTariffs] = useState<any[]>([]);
  const [t, setT] = useState<any>();
  const [pay, setPay] = useState(false);
  const [done, setDone] = useState(false);
  const [key] = useState(uid);
  useEffect(() => { api("GET", `${D}/tariffs`).then((x: any[]) => { const g = gridTariffs(x).filter((y) => y.category === "Интернет"); setTariffs(g); setT(g.find((y) => y.id === "PO-DAL300") ?? g[0]); }); }, []);
  const free = !a || !a.products?.[0]?.price;
  const payNow = async () => {
    if (!a) {   // R2: no free tariff — TMF622 selfInstall order on the chosen tariff (prepaid: switched on by the payment below)
      const addr = await api("GET", `${TA.address}/${encodeURIComponent(ont.address.id)}`);
      const o = await api("POST", `${TMF.order}/productOrder`, {
        notificationContact: me!.phone, channel: [{ id: "WIFI-PORTAL", name: "wifi portal", "@referredType": "SalesChannel" }],
        relatedParty: [{ id: me!.id, name: me!.name, role: "Customer", "@referredType": "Customer" }],
        note: [{ text: "Регистрация на портале Wi-Fi DALACOM" }],
        productOrderItem: [{ id: "1", action: "add", productOffering: { id: t.id, name: t.name },
          product: { place: [{ id: addr.id, href: addr.href, name: addr.name, role: "installationAddress", "@referredType": "GeographicAddress" }],
            productCharacteristic: [{ name: "paymentType", value: "prepaid" }, { name: "contractTermMonths", value: 0 }, { name: "installationType", value: "selfInstall" }, { name: "ontSerial", value: ont.serial }] } }],
      }, `${key}-order`);
      const acc = o.billingAccount.id;
      await api("POST", `${TMF.prepay}/topupBalance`, { amount: { amount: priceOf(t) / 100, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, partyAccount: { id: acc },
        description: "Apple Pay · Kaspi Gold ··4417 — полная скорость с портала Wi-Fi (тестовый платёж)" }, `${key}-topup`);
      onOrdered(acc);
      return;
    }
    const need = Math.max(0, priceOf(t) - (a.balances?.wallet ?? 0));
    if (need > 0) await api("POST", `${TMF.prepay}/topupBalance`, { amount: { amount: need / 100, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${a.id}` }, partyAccount: { id: a.id },
      description: "Apple Pay · Kaspi Gold ··4417 — полная скорость с портала Wi-Fi (тестовый платёж)" }, `${key}-topup`);
    await api("POST", `${D}/app/accounts/${a.id}/upgrade`, { offeringId: t.id });
  };
  if (done) return (
    <div className="body pt__done"><div className="act__ring"><span className="act__ic"><Icon name="check" /></span></div>
      <h2>{speedOf(t.profile)} Мбит/с включены</h2><p>Месяц оплачен, сегодня — ваш расчётный день. Даже если баланс закончится, 1 Мбит/с останется.</p>
      <button className="b" onClick={onDone}>В кабинет</button></div>
  );
  return (
    <div className="body">
      <button className="lnk" onClick={onBack}>‹ Кабинет</button>
      <h2 className="pt__h">{free ? "Полная скорость" : "Услуги"}</h2>
      {free ? <>
        <TariffPicker tariffs={tariffs} value={t} onChange={setT} cats={["Интернет"]} />
        <button className="b b--apple" disabled={!t} onClick={() => setPay(true)}><span className="apple">Apple Pay</span>Оплатить {t ? tgm(priceOf(t)) : ""}</button>
        <div className="hint">ТВ и SIM — в приложении DALACOM, с визитом инсталлятора.</div>
      </> : <div className="hint">Сменить скорость и пополнить баланс можно в приложении DALACOM.</div>}
      {pay && t && <ApplePay amount={priceOf(t)} label={`DALACOM · ${t.name}`} onCancel={() => setPay(false)} onPay={payNow} onDone={() => { setPay(false); setDone(true); }} />}
    </div>
  );
}
