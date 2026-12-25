/**
 * DALACOM subscriber app (PWA): connect home internet without visiting an office, then manage it.
 * Opens as a storefront without sign-in (tabs: home, tariffs, help, account); sign-in lives in the account tab and is asked
 * only for what needs it: balance, payment, notifications. The connection flow opens over the tabs.
 *   address check (ENKI/OSS, TMF645 role) → tariff (TMF620) → visit date (WFM) → contacts + offer → order (TMF622)
 *   cabinet: service state, balance (TMF654) / bills (TMF678), payment (TMF676/TMF654), autopay (TMF670),
 *   notifications (TMF681), order tracker, "AI assistant" = the billing's own explanation of the access state.
 * Every step is a TM Forum call: TMF673 address validation, TMF645 qualification, TMF646 slots and appointment, TMF632/629 party and
 *   customer, TMF622 order, TMF697 work order (the installer closes it). Demo mode: test payments; "installer done" is a button.
 */
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/golos-text/400.css";
import "@fontsource/golos-text/500.css";
import "@fontsource/golos-text/600.css";
import "@fontsource/geologica/600.css";
import "@fontsource/geologica/700.css";
import "@fontsource/geologica/800.css";
import "./styles.css";
import { startSheetDrag } from "./sheetdrag.ts";
import { Emblem, Icon, QrScanMark, Wordmark } from "../icons.tsx";
import { SmsBanner } from "./smsbanner.tsx";

import { api, appToken, goHome, setAppRole, D, TA, TMF, EMBED, dd, extrasOf, fmtPhone, GRID, gridTariffs, initials, PhoneInput, planName, priceOf, qs as query, speedOf, store, toTop, tg, tgm, tgp, uid } from "./shared.tsx";
import { Connect, DateStep, PasswordInput, qualify, tell, whyNot } from "./connect.tsx";
import { InstallerApp, InstallerSkeleton } from "./installer.tsx";
import { WifiPortal } from "./portal.tsx";
import { Builder, type Sel } from "./builder.tsx";
import { ProfileMenu } from "./profile.tsx";
import { askQuickLogin, QuickLoginOffer, deviceToken, hasLocalPasskey, passkeyLogin, passkeySupported, StepUp } from "./identity.tsx";
import { Hero } from "./hero.tsx";
import { houseLabel, useVpts, type VHouse } from "./vmap.tsx";
import { Map3D } from "./map3d.tsx";
import { startI18n } from "./i18n.ts";
import { LangSwitch, useLang } from "./lang.tsx";
import { Splash, splashWanted } from "./splash.tsx";
import { startGlass } from "./glass.ts";
import { ConnectionCard } from "./connection.tsx";
import { Appear, LoadError, Skeleton, SkeletonAvatar, SkeletonBlock, SkeletonCard, SkeletonList, SkeletonText, forgetKept, keep, kept } from "./skeleton.tsx";

/** decided once at start, before the home hero reads its own «already seen» flag */
const SPLASH = splashWanted();

type Tab = "home" | "map" | "help" | "me";
const KEY = "dalacom-app-account";
/** signed in without a connection yet: the TMF629 Customer (status Prospective) of the confirmed phone */
const ME_KEY = "dalacom-app-me";
type Me = { customerId: string; name: string; phone: string };
const readMe = (): Me | null => { try { return JSON.parse(store.get(ME_KEY) ?? "null"); } catch { return null; } };

function App() {
  return <AppBody />;
}
/** the demo stand (web/stand, «Начать заново»): the phone forgets its sign-in and opens the app from the start */
if (parent !== window) addEventListener("message", (e) => {
  if (e.source !== parent || e.data?.type !== "dalacom:reset") return;
  try { for (const k of Object.keys(localStorage)) if (k.startsWith("dalacom-") && k !== "dalacom-lang") localStorage.removeItem(k); } catch { /* private mode */ }
  location.replace(`/app/?intro=0&embed=1&lang=${encodeURIComponent(String(e.data.lang ?? "ru"))}`);
});
/** an employee signed in to the app (TMF691 userinfo + session token); kept on the phone like the subscriber's account */
const STAFF_KEY = "dalacom-app-staff";
type Staff = { token: string; userinfo: { sub: string; name: string; role: string; userAssets: any[] }; installer: { id: string; name: string } | null };
function AppBody() {
  const qs = query();
  const [staff, setStaff] = useState<Staff | null>(() => { try { return JSON.parse(store.get(STAFF_KEY) ?? "null"); } catch { return null; } });
  // the installer's sign-in is no longer valid (shared.tsx api → 401): back to the sign-in screen
  useEffect(() => {
    const off = (e: Event) => { if ((e as CustomEvent).detail === "inst" && !query().get("installer")) { store.set(STAFF_KEY, null); setStaff(null); setAppRole("sub"); } };
    addEventListener("dalacom:signed-out", off); return () => removeEventListener("dalacom:signed-out", off);
  }, []);
  if (qs.has("wifi")) { setAppRole("sub"); return <WifiPortal />; }   // prototype: Wi-Fi of the ONT → captive portal → cabinet
  if (qs.get("installer")) { setAppRole("inst"); return <div className="phone"><DemoInstaller id={qs.get("installer")!} /></div>; }
  // one app: an installer who signed in sees only his own work orders (TMF697), the subscriber screens are not his
  const staffOut = () => { api("POST", `${D}/auth/app/logout`, { token: appToken.get("inst") }).catch(() => undefined); appToken.set(null, "inst"); store.set(STAFF_KEY, null); setStaff(null); setAppRole("sub"); };
  if (staff?.installer && appToken.get("inst")) { setAppRole("inst"); return <div className="phone"><InstallerApp id={staff.installer.id} fixed onLogout={staffOut} /></div>; }
  setAppRole("sub");
  return <Subscriber onStaff={(x) => { appToken.set(x.token, "inst"); store.set(STAFF_KEY, JSON.stringify({ ...x, token: undefined })); setStaff(x); }} />;
}

/** demo link /app/?installer=INST-xx (the installer phone next to the subscriber phone): a demo session of that installer —
 *  the server gives it only while DEMO_LOGINS is on; a real installer signs in by his work phone and an SMS code */
function DemoInstaller({ id }: { id: string }) {
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string>();
  const start = () => { setErr(undefined); api("POST", `${D}/app/session/demo-installer`, { id }).then((r) => { appToken.set(r.token, "inst"); setOk(true); }, (e) => setErr(e.message)); };
  useEffect(start, [id]);
  return ok ? <InstallerApp id={id} /> : <InstallerSkeleton err={err} onRetry={start} />;
}

/** wide screens show the installer app next to the subscriber app once a job is assigned: the whole path at a glance */
const wide = () => matchMedia("(min-width: 1000px)").matches;

function Subscriber({ onStaff }: { onStaff: (s: Staff) => void }) {
  const qs = query();
  const preAddr = qs.get("addr");   // from the village map: /app/?addr=ADDR-MNS-048
  const preOnt = qs.get("ont");     // QR code on a preinstalled ONT: /app/?ont=DLCM010
  const [account, setAccount] = useState<string | null>(appToken.get("sub") ? store.get(KEY) : null);
  const [me, setMe] = useState<Me | null>(appToken.get("sub") ? readMe() : null);
  const [tab, setTab] = useState<Tab>(qs.has("login") ? "me" : qs.get("tab") === "map" ? "map" : "home");
  const [flow, setFlow] = useState<{ qr?: boolean; addr?: string; tariff?: string; months?: number; sims?: number; tv?: boolean; extras?: Record<string, number>; me?: { customerId: string; name: string; phone: string } } | null>(preAddr || preOnt ? {} : null);
  const [tariffs, setTariffs] = useState<any[]>(() => gridTariffs(kept<any[]>("tariffs") ?? []));
  const [allTariffs, setAllTariffs] = useState<any[]>(() => kept<any[]>("tariffs") ?? []);
  const retryTariffs = useRef<() => void>(() => undefined);
  // the tariffs: when the server does not answer (restarted, no network) the app asks again every few seconds instead of a
  // «Загрузка…» that never ends; meanwhile «Главная» says plainly that there is no connection
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let stop = false, t: any;
    const load = () => api("GET", `${D}/tariffs`).then((x: any[]) => { if (stop) return; setOffline(false); keep("tariffs", x); setAllTariffs(x); setTariffs(gridTariffs(x)); },
      () => { if (stop) return; setOffline(true); clearTimeout(t); t = setTimeout(load, 3000); });
    retryTariffs.current = () => { clearTimeout(t); load(); };
    load(); const back = () => { if (offline) { clearTimeout(t); load(); } };
    addEventListener("online", back);
    return () => { stop = true; clearTimeout(t); removeEventListener("online", back); };
  }, []);
  const go = (t: Tab) => { setTab(t); toTop(); };
  const signIn = (acc: string) => { store.set(KEY, acc); setAccount(acc); go("me"); };
  /** an account appeared for the one signed in here (the order just placed, or by the operator): the full cabinet from now on */
  const own = (acc: string) => { store.set(KEY, acc); setAccount(acc); };
  const signInProspect = (m: Me) => { store.set(ME_KEY, JSON.stringify(m)); setMe(m); go("me"); };
  // the subscriber's sign-in is no longer valid (shared.tsx api → 401): forget it, the cabinet tab shows the sign-in
  useEffect(() => {
    const off = (e: Event) => { if ((e as CustomEvent).detail === "sub") { forgetKept(); store.set(KEY, null); store.set(ME_KEY, null); setAccount(null); setMe(null); } };
    addEventListener("dalacom:signed-out", off); return () => removeEventListener("dalacom:signed-out", off);
  }, []);
  // the logo in any header: «Главная» (a connection flow in progress is left, as the back button would)
  useEffect(() => {
    const home = () => { if (flow) leave(); go("home"); };
    addEventListener("dalacom:home", home); return () => removeEventListener("dalacom:home", home);
  });
  const signOut = () => { forgetKept(); api("POST", `${D}/auth/app/logout`, { token: appToken.get("sub") }).catch(() => undefined); appToken.set(null, "sub"); store.set(KEY, null); store.set(ME_KEY, null); setAccount(null); setMe(null); go("home"); };
  const connect = (s?: Sel) => { setFlow(s ? { tariff: s.offering.id, months: s.months, sims: s.sims, tv: s.tv, extras: s.extras } : {}); toTop(); };
  const leave = () => { history.replaceState(null, "", "/app/"); setFlow(null); };
  /** the app is one phone (the user, 11.12): the three columns live on the demo stand (web/stand, npm run stand → :8790).
   *  auto = the job was just assigned — nothing opens by itself; a tap opens the installer's phone in a new tab */
  const showInstaller = (id: string, auto = false, _acc?: string) => { if (!auto) window.open(`/app/?installer=${encodeURIComponent(id)}&intro=0`, "_blank"); };
  const phone = flow ? (
    <div className="phone">
      <Connect qr={flow.qr} preAddr={flow.addr ?? preAddr} preOnt={preOnt} preTariff={flow.tariff} preMonths={flow.months} preSims={flow.sims} preTv={flow.tv} preExtras={flow.extras} me={flow.me} onBack={leave} onDone={(a) => { leave(); signIn(a); }} onAccount={own} onInstaller={(id, acc) => showInstaller(id, true, acc)} />
    </div>
  ) : (
    <div className="phone">
      {SPLASH && tab === "home" && <Splash />}
      <div className="view">
        {tab === "home" && <Home offline={offline} onRetry={() => retryTariffs.current()} account={account} tariffs={tariffs} all={allTariffs} onConnect={connect} onTab={go} onQr={() => { setFlow({ qr: true }); toTop(); }} />}
        {tab === "map" && <MapScreen onConnect={(addr) => { setFlow({ addr }); toTop(); }} />}
        {tab === "help" && <Help onTab={go} />}
        {tab === "me" && (account ? <Cabinet account={account} onLogout={signOut} onInstaller={(id, acc) => showInstaller(id, true, acc)} onSwitch={signIn} onAdd={(me) => { setFlow({ me }); toTop(); }} />
          : me ? <Prospect me={me} onAccount={own} onConnect={() => { setFlow({ me }); toTop(); }} onMap={() => go("map")} onLogout={signOut} />
          : <Login onDone={signIn} onProspect={signInProspect} onConnect={() => connect()} onStaff={onStaff} />)}
      </div>
      <nav className="tabbar" aria-label="Разделы" style={{ ["--i" as any]: TABS.findIndex((x) => x[0] === tab) }}>
        <span className="tabbar__ind" aria-hidden="true" />
        {TABS.map(([id, l]) => (
          <button key={id} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined}
            onClick={() => { if (tab !== id) { try { navigator.vibrate?.(8); } catch { /* no haptics */ } } go(id); }}>
            <TabIcon name={id} on={tab === id} /><span>{l}</span>{id === "me" && account ? <i className="tabbar__dot" aria-hidden="true" /> : null}</button>
        ))}
      </nav>
    </div>
  );
  return phone;
}


/** «Карта»: the 3D village map for the subscriber (map3d.tsx — the real houses of the ВПТС scheme, the roof says the status).
 *  The app draws the search and the house sheet: a tap on a house or a found address asks TMF645 whether it can be connected;
 *  «Подать заявку» opens the connection flow with that address already chosen. */
function MapScreen({ onConnect }: { onConnect: (addrId: string) => void }) {
  const data = useVpts();
  const [q, setQ] = useState("");
  const [focus, setFocus] = useState(false);
  const [sel, setSel] = useState<{ id: string; title: string; sub?: string; v?: any; err?: boolean } | null>(null);
  const ask = useRef(0);
  const pick = useCallback(async (h: VHouse) => {
    const n = ++ask.current;
    const title = h.title ? `${h.title}${h.number ? `, ${h.number}` : ""}` : houseLabel(h);
    setSel({ id: h.id, title });
    try {
      const a = await api("GET", `${TA.address}/${encodeURIComponent(h.id)}`);
      const v = await qualify(a);
      if (n === ask.current) setSel({ id: h.id, title, v });
    } catch { if (n === ask.current) setSel((s) => s && { ...s, err: true }); }
  }, []);
  const close = () => { ask.current++; setSel(null); };
  const norm = (x: string) => x.toLowerCase().replace(/ё/g, "е").replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  const dup = useMemo(() => { const m = new Map<string, number>(); for (const h of data?.houses ?? []) m.set(houseLabel(h), (m.get(houseLabel(h)) ?? 0) + 1); return m; }, [data]);
  const found = q.trim().length > 0 && data ? data.houses.filter((h) => norm(`${houseLabel(h)} ${h.name} ${h.title ?? ""}`).includes(norm(q))).slice(0, 6) : [];
  const choose = (h: VHouse) => { setQ(houseLabel(h)); setFocus(false); (document.activeElement as HTMLElement)?.blur(); pick(h); };
  const v = sel?.v, why = v && !v.available ? whyNot(v.verdict) : null;
  const tone = !v ? "wait" : v.available ? "ok" : why && ["connected", "pending"].includes(why.kind) ? "info" : "warn";
  // the map's free band: below the header, above the house sheet — the village and the chosen house are fitted there
  const top = useRef<HTMLElement>(null), sheet = useRef<HTMLElement>(null), scr = useRef<HTMLDivElement>(null);
  const [pad, setPad] = useState({ top: 0, bottom: 0 });
  useEffect(() => {
    const m = () => { const s = scr.current?.getBoundingClientRect(), a = top.current?.getBoundingClientRect(), b = sheet.current?.getBoundingClientRect(); if (!s || !a || !b) return;
      setPad({ top: Math.max(0, Math.round(a.bottom - s.top)), bottom: Math.max(0, Math.round(s.bottom - b.top)) }); };
    m(); const ro = new ResizeObserver(m); [top.current, sheet.current, scr.current].forEach((x) => x && ro.observe(x)); return () => ro.disconnect();
  }, []);
  return (
    <div className="screen mapscr" ref={scr}>
      <div className="mapscr__map">
        <Map3D selected={sel?.id} pad={pad} onHouse={(id) => { const h = data?.houses.find((x) => x.id === id); if (h) pick(h); }} label="Карта подключения: дома села Маншук" />
      </div>
      <header className="mtop" ref={top}>
        <div className="mtop__row"><Brand /><i className="mtop__div" aria-hidden="true" /><h1 className="mtop__t">Карта подключения</h1></div>
      <div className={`msearch ${focus && found.length ? "msearch--open" : ""}`}>
        <label className="msearch__f"><Icon name="search" /><input type="search" value={q} placeholder="Найти свой дом" aria-label="Адрес дома" autoComplete="off" enterKeyHint="search"
          onChange={(e) => setQ(e.target.value)} onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => setFocus(false), 150)}
          onKeyDown={(e) => { if (e.key === "Enter" && found[0]) choose(found[0]); if (e.key === "Escape") setQ(""); }} />
          {q && <button type="button" className="msearch__x" aria-label="Очистить" onClick={() => setQ("")}><Icon name="close" /></button>}</label>
        {focus && q.trim() && <ul className="msearch__l" aria-label="Найденные дома">
          {found.length ? found.map((h) => <li key={h.id}><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(h)}><Icon name="pin" />
            <span><b translate="no">{houseLabel(h)}</b><small>с. Маншук{(dup.get(houseLabel(h)) ?? 0) > 1 && h.code ? <> · <span translate="no">{h.code}</span></> : null}</small></span></button></li>)
            : <li className="msearch__none">Такого адреса на карте нет. Проверьте улицу и номер дома.</li>}
        </ul>}
      </div>
        <ul className="mleg" aria-label="Цвет крыши"><li><i className="mleg--on" />Подключён</li><li><i className="mleg--can" />Можно подключить</li><li><i className="mleg--wait" />Подключается</li><li><i className="mleg--none" />Далеко от оптики</li><li><i className="mleg--soc" />Соц. объект</li></ul>
      </header>
        <section ref={sheet} className={`hsheet ${sel ? "hsheet--on" : ""}`} aria-live="polite" aria-label="Выбранный дом">
          <i className="hsheet__grip" aria-hidden="true" />
          {sel ? <>
            <button type="button" className="hsheet__x" aria-label="Закрыть" onClick={close}><Icon name="close" /></button>
            <h2 className="hsheet__t" translate="no">{sel.title}</h2>
            <p className="hsheet__s">с. Маншук</p>
            {!v && !sel.err ? <div className="hsheet__skel" role="status" aria-busy="true"><span className="sr-only">Проверяем подключение</span><Skeleton h={18} w="62%" /></div>
              : <p className={`hsheet__st hsheet__st--${sel.err ? "warn" : tone} skel-in`}><i aria-hidden="true" />{sel.err ? "Не удалось проверить дом." : v!.available ? (v!.flats ? "ONT уже стоит в каждой квартире" : "Подключение доступно") : why!.title}</p>}
            {sel.err && <button type="button" className="b b--soft hsheet__go" onClick={() => { const h = data?.houses.find((x) => x.id === sel.id); if (h) pick(h); }}>Повторить</button>}
            {why && <p className="hsheet__why">{why.text}</p>}
            {v?.available ? <button type="button" className="b hsheet__go" onClick={() => onConnect(sel.id)}>Подключить этот дом<Icon name="arrow" /></button>
              : why && ["survey", "far", "ports"].includes(why.kind) ? <button type="button" className="b b--soft hsheet__go" onClick={() => onConnect(sel.id)}>Оставить заявку<Icon name="arrow" /></button>
              : !v && !sel.err ? <Skeleton h={54} r={14} className="hsheet__sk2" /> : null}
          </> : <>
            <h2 className="hsheet__t hsheet__t--idle">Выберите свой дом</h2>
            <p className="hsheet__why">Нажмите на дом на карте или найдите его по адресу — покажем, можно ли подключить интернет.</p>
          </>}
        </section>
    </div>
  );
}

/** the four sections of the bottom bar; the chosen one shows a filled icon on a sliding green pill (the mockup) */
const TABS = [["home", "Главная"], ["map", "Карта"], ["help", "Помощь"], ["me", "Кабинет"]] as const;
function TabIcon({ name, on }: { name: Tab; on: boolean }) {
  const p = { className: `ti ${on ? "ti--on" : ""}`, viewBox: "0 0 24 24", "aria-hidden": true as const };
  if (name === "home") return on
    ? <svg {...p}><path fill="currentColor" fillRule="evenodd" d="M3 10.2 11.3 3.4a1.1 1.1 0 0 1 1.4 0L21 10.2V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Zm7.2 10.8v-5.6h3.6V21Z" /></svg>
    : <svg {...p}><path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" d="M3.9 10.6 12 4l8.1 6.6V20.1H14.6v-5.4H9.4v5.4H3.9Z" /></svg>;
  if (name === "map") return on
    ? <svg {...p}><path fill="currentColor" fillRule="evenodd" d="M12 21.6s-7.4-6.3-7.4-12A7.4 7.4 0 0 1 19.4 9.6c0 5.7-7.4 12-7.4 12ZM12 6.9a2.7 2.7 0 1 0 0 5.4 2.7 2.7 0 0 0 0-5.4Z" /></svg>
    : <svg {...p}><g fill="none" stroke="currentColor" strokeWidth="1.8"><path strokeLinejoin="round" d="M12 20.6s-6.6-5.7-6.6-11A6.6 6.6 0 0 1 18.6 9.6c0 5.3-6.6 11-6.6 11Z" /><circle cx="12" cy="9.6" r="2.5" /></g></svg>;
  if (name === "help") return on
    ? <svg {...p}><circle cx="12" cy="12" r="9.4" fill="currentColor" /><path fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6" /><circle cx="12" cy="17" r="1.15" fill="#fff" /></svg>
    : <svg {...p}><circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" strokeWidth="1.8" /><path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6" /><circle cx="12" cy="17" r="1.1" fill="currentColor" /></svg>;
  return on
    ? <svg {...p}><circle cx="12" cy="7.8" r="4.3" fill="currentColor" /><path fill="currentColor" d="M3.6 20.6a8.4 8.4 0 0 1 16.8 0 .9.9 0 0 1-.9.9H4.5a.9.9 0 0 1-.9-.9Z" /></svg>
    : <svg {...p}><g fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="7.8" r="3.7" /><path strokeLinejoin="round" d="M4.5 20.6a7.5 7.5 0 0 1 15 0Z" /></g></svg>;
}

/** «Модем DALACOM уже дома?»: the DALACOM QR mark; a tap sweeps the scan line once, then the camera opens */
function QrCard({ onQr }: { onQr: () => void }) {
  const [go, setGo] = useState(false);
  const tap = () => {
    if (go) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { onQr(); return; }
    setGo(true); setTimeout(() => { setGo(false); onQr(); }, 460);
  };
  return <button type="button" className="qrin" onClick={tap}><span className="qrin__ic"><QrScanMark className={go ? "qrs--go" : ""} /></span>
    <span><b>Модем DALACOM уже дома?</b><small>Сканируйте QR-код на наклейке</small></span><Icon name="chev" /></button>;
}

/** a mass outage on the subscriber's line (OSS TMF656 → CRM TMF681): a banner until the line is back; updates live from the stream */
function OutageBanner({ account }: { account: string }) {
  const lang = useLang();
  const [o, setO] = useState<{ active: boolean; since?: string; text?: string } | null>(null);
  useEffect(() => {
    let stop = false; const load = () => api("GET", `${D}/app/accounts/${account}/outage`).then((x) => { if (!stop) setO(x); }, () => undefined);
    load(); const es = new EventSource(`${D}/stream`); let t: any; es.onmessage = () => { clearTimeout(t); t = setTimeout(load, 400); };
    return () => { stop = true; es.close(); clearTimeout(t); };
  }, [account]);
  if (!o?.active) return null;
  const since = o.since ? new Date(o.since).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Almaty" }) : null;
  return <div className="outage" role="alert"><span className="outage__ic" aria-hidden="true"><Icon name="warn" /></span>
    <div><b>Авария на линии{since ? <span className="outage__t" translate="no">{lang === "kk" ? ` · ${since}-тен бері` : ` · с ${since}`}</span> : null}</b><p>{o.text}</p></div></div>;
}

function Brand({ light }: { light?: boolean }) {
  return light
    ? <a className="brand brand--light" href="/app/" onClick={goHome} aria-label="DALACOM — на главную"><Emblem className="brand__g" /><b>DALACOM</b></a>
    : <a className="brand" href="/app/" onClick={goHome} aria-label="DALACOM — на главную"><Wordmark className="brand__wm" /></a>;
}

function Plan({ t, onConnect, wide }: { t: any; onConnect: (id: string) => void; wide?: boolean }) {
  const sp = speedOf(t.profile);
  return (
    <div className={`plan ${wide ? "plan--wide" : ""}`}>
      <span className="plan__n">{planName(t)}</span>
      <span className="plan__s">{sp ?? "—"}<small>Мбит/с</small></span>
      <span className="plan__p">{tgp(priceOf(t))}<small> в месяц</small></span>
      {extrasOf(t).length > 0 && <span className="plan__x">{extrasOf(t).map((x) => <i key={x}>{x}</i>)}</span>}
      {wide && <span className="plan__d">{t.description}</span>}
      <button className="b b--sm" onClick={() => onConnect(t.id)}>Подключить</button>
    </div>
  );
}

/** the top download speed of the offers on sale (TMF620 prodSpecCharValueUse) — «до … Мбит/с» on the home screen */
const topSpeed = (all: any[]) => { const v = all.filter((t) => t.isSellable && t.speed).map((t) => Number(t.speed)); return v.length ? Math.max(...v) : null; };
/** the one-time connection fee of the internet offers on sale (TMF620 oneTime POP); none → 0 ₸ */
const connectionFee = (all: any[]) => { const net = all.filter((t) => t.isSellable && t.speed); return net.length ? Math.max(0, ...net.map((t) => (t.oneTime ?? []).reduce((a: number, x: any) => a + x.amountMinor, 0))) : null; };

/** the tariff builder's silhouette: the title, the plan tabs, the term and the «Ваш выбор» card */
function BuilderSkeleton() {
  return <div className="skel-bld">
    <Skeleton h={26} w="62%" r={10} />
    <div className="skel-bld__tabs">{[0, 1, 2].map((k) => <Skeleton key={k} h={84} r={18} />)}</div>
    <Skeleton h={44} r={14} />
    <SkeletonCard lines={4} action />
  </div>;
}

function Home({ offline, onRetry, account, tariffs, all, onConnect, onTab, onQr }: { offline?: boolean; onRetry?: () => void; account: string | null; tariffs: any[]; all: any[]; onConnect: (s?: Sel) => void; onTab: (t: Tab) => void; onQr: () => void }) {
  return (
    <div className="screen">
      <div className="bar bar--home"><Brand /><span className="grow" /><LangSwitch /></div>
      <div className="body body--home">
        {account && <OutageBanner account={account} />}
        <Hero speed={topSpeed(all)} fee={connectionFee(all)} loading={!all.length} onCheck={() => onConnect()} />
        <QrCard onQr={onQr} />
        {all.length ? <Appear><Builder all={all} onConnect={onConnect} /></Appear>
          : <>{offline && <LoadError text="Нет связи с сервером. Тарифы появятся сами, как только связь вернётся." onRetry={onRetry} />}
            <SkeletonBlock label="Загружаем тарифы" className="bld-skel"><BuilderSkeleton /></SkeletonBlock></>}
        <h2 className="why-t">Почему DALACOM</h2>
        <ul className="why">
          {WHY.map(([img, t, s]) => <li key={img} className="why__i"><img src={`/app/img/${img}.webp`} alt="" width={855} height={430} loading="lazy" decoding="async" /><div><b>{t}</b><span>{s}</span></div></li>)}
          <li className="why__i why__i--map"><button type="button" onClick={() => onTab("map")}><img src="/app/img/why-map.webp" alt="" width={855} height={367} loading="lazy" decoding="async" />
            <div><b>Карта сети села Маншук Маметова</b><span className="why__go">Найти свой дом<Icon name="arrow" /></span></div></button></li>
        </ul>
      </div>
    </div>
  );
}

/** «Почему DALACOM» (the user's mockup): a photo and two lines each; the last row opens the map */
const WHY: [string, string, string][] = [
  ["why-visit", "Подключение в удобное время", "Вы выбираете время визита."],
  ["why-access", "Постоянный доступ", "До 1 Мбит/с"],
  ["why-kaspi", "Автоплатёж Kaspi", "Пополнит баланс на недостающую сумму в день списания."],
];

const FAQ: [string, string][] = [
  ["Где можно подключиться?", "В селе Маншук Маметова, в домах рядом со шкафами сети. Свой дом проверьте на карте или по адресу."],
  ["Сколько стоит подключение?", "Платы за подключение нет. Вы платите только ежемесячную абонентскую плату, цены указаны с НДС 16 %."],
  ["Когда списывается абонплата?", "В расчётный день: это день, когда инсталлятор подключил интернет. С баланса списывается полный месяц вперёд."],
  ["Что будет, если не пополнить баланс?", "Включится минимальный доступ: 1 Мбит/с, приложение, Kaspi, банки и eGov. Долга нет. После пополнения полный доступ вернётся сам."],
  ["Как я узнаю, что пора пополнить?", "Если на балансе не хватает, за три дня до расчётного дня придёт SMS с суммой. Все сообщения — в кабинете."],
];

function Help({ onTab }: { onTab: (t: Tab) => void }) {
  return (
    <div className="screen">
      <div className="bar bar--home"><Brand /><span className="grow" /><LangSwitch /></div>
      <div className="body body--home">
        <h1 className="pg-t">Помощь</h1>
        <a className="help-call" href="tel:7799" aria-label="Позвонить в поддержку DALACOM 7799"><b className="num">7799</b><span>Поддержка<br />DALACOM</span></a>
        <div className="faq">{FAQ.map(([q, a]) => <details key={q}><summary>{q}<Icon name="chev" /></summary><p>{a}</p></details>)}</div>
        <img className="art art--help" src="/app/img/cable.webp" alt="" width={864} height={660} loading="lazy" decoding="async" />
      </div>
    </div>
  );
}

/** «Кабинет»: one sign-in for everyone — the phone and an SMS code. A work phone of an employee opens his work app
 *  (the server answers with TMF691 userinfo and his party role), any other phone — the subscriber cabinet. */
/** signed in, no connection yet (TMF629 Customer, status Prospective): connect from here, the name and phone are already known */
function Prospect({ me, onAccount, onConnect, onMap, onLogout }: { me: Me; onAccount: (acc: string) => void; onConnect: () => void; onMap: () => void; onLogout: () => void }) {
  // undefined = still asking (skeleton), null = no order; the answer is kept for the session (no flash of «нет подключения»)
  const [order, setOrder] = useState<any>(() => kept(`prospect:${me.phone}`));
  const [oErr, setOErr] = useState(false);
  const loadOrder = () => { setOErr(false); return api("GET", `${D}/app/me`).then((m) => { if (m.accounts?.length) return onAccount(m.accounts.at(-1).id); setOrder(keep(`prospect:${me.phone}`, (m.orders ?? []).find((o: any) => !["completed", "cancelled"].includes(o.state)) ?? null)); }, () => setOErr(true)); };
  useEffect(() => { loadOrder(); }, []);
  const first = me.name.split(/\s+/)[0];
  return (
    <div className="screen">
      <div className="bar bar--home"><Brand /><span className="grow" /><LangSwitch /></div>
      <div className="body body--home">
        <h1 className="pg-t">Кабинет</h1>
        <div className="cab-hero">
          <div className="cab-hi"><b>Сәлем,<br /><span translate="no">{first}</span>!</b><span translate="no">{fmtPhone(me.phone)}</span></div>
          <img className="cab-hero__art" src="/app/img/router.webp" alt="" width={868} height={430} decoding="async" />
        </div>
        <QuickLoginOffer />
        {order === undefined ? (oErr ? <LoadError onRetry={loadOrder} /> : <SkeletonBlock label="Загружаем заявку"><SkeletonCard lines={2} action /></SkeletonBlock>)
        : order ? <div className="cab-state skel-in">
          <span className="cab-state__k">{`Заявка ${order.id}`}</span>
          <b>{order.workOrderState === "completed" ? "Монтаж выполнен — включаем интернет" : "Заявка принята, инсталлятор приедет"}</b>
          {order.visit?.start && <p>{`Визит: ${dd(String(order.visit.start).slice(0, 10))}, ${String(order.visit.start).slice(11, 16)}–${String(order.visit.end ?? "").slice(11, 16)}`}{order.installer ? ` · ${order.installer}` : ""}</p>}
          {order.place && <p className="muted">{order.place}</p>}
        </div> : <div className="cab-state skel-in">
          <b>Подключения пока нет</b>
          <button className="b cab-state__go" onClick={onConnect}>Подключить интернет<Icon name="arrow" /></button>
          <button className="lnk cab-state__map" onClick={onMap}><Icon name="pin" />Найти свой дом на карте</button>
        </div>}
        <ProfileMenu onLogout={onLogout} onConnect={onConnect} />
      </div>
    </div>
  );
}

/** registration of a new phone after the SMS code: TMF632 Individual + TMF629 Customer (status Prospective) — no account, no services yet */
function Register({ phone, onDone }: { phone: string; onDone: (m: Me) => void }) {
  const [given, setGiven] = useState("");
  const [family, setFamily] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const ok = given.trim().length >= 2 && family.trim().length >= 2;
  const submit = async (e: any) => {
    e.preventDefault(); if (!ok) return;
    setBusy(true); setErr(undefined);
    try {
      const fullName = `${given.trim()} ${family.trim()}`;
      const contactMedium = [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: phone } }];
      const ind = await api("POST", TA.individual, { givenName: given.trim(), familyName: family.trim(), fullName, contactMedium });
      const c = await api("POST", TA.customer, { name: fullName, status: "Prospective", statusReason: "Регистрация в приложении, подключения пока нет",
        engagedParty: { id: ind.id, name: fullName, "@referredType": "Individual" }, contactMedium });
      onDone({ customerId: c.id, name: fullName, phone: fmtPhone(phone) });
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <form className="reg" onSubmit={submit}>
      <div className="login-intro"><span className="login-intro__ic"><Icon name="check" /></span><div><b>Номер подтверждён</b><p>{`Номер ${fmtPhone(phone)} ещё не зарегистрирован в DALACOM. Укажите имя — и вы в приложении, подключение можно оформить позже.`}</p></div></div>
      <label className="lbl" htmlFor="r-given">Имя</label>
      <input id="r-given" className="in" autoComplete="given-name" value={given} onChange={(e) => setGiven(e.target.value)} />
      <label className="lbl" htmlFor="r-family">Фамилия</label>
      <input id="r-family" className="in" autoComplete="family-name" value={family} onChange={(e) => setFamily(e.target.value)} />
      {err && <div className="err">{err}</div>}
      <button className="b" disabled={!ok || busy}>{busy ? "Регистрируем…" : "Зарегистрироваться"}</button>
    </form>
  );
}

/** sign-in by phone in two screens (the user's mockup, 10.12): the number → «Получить код», then «Введите код из SMS».
 *  The same POST /app/otp + /app/otp/verify + /app/login as before; a new number is registered after the code (TMF632 + TMF629). */
/** a sign-in in progress outlives a look at another tab of the app: the phone, the code already sent and the step — in memory, while the code lives (5 min) */
type LoginDraft = { phone: string; step: "phone" | "code" | "second" | "reg"; second: string[]; sent?: { id: string; sms: string; at: number } };
let loginDraft: LoginDraft | null = null;
const readDraft = (): LoginDraft | null => (loginDraft && loginDraft.step !== "phone" && !(loginDraft.sent && Date.now() - loginDraft.sent.at < 300_000) ? { phone: loginDraft.phone, step: "phone", second: [] } : loginDraft);
function Login({ onDone, onProspect, onConnect, onStaff }: { onDone: (acc: string) => void; onProspect: (m: Me) => void; onConnect: () => void; onStaff: (s: Staff) => void }) {
  const [draft] = useState(readDraft);
  const [phone, setPhone] = useState(draft?.phone ?? "+7 ");
  const [step, setStep] = useState<"phone" | "code" | "second" | "reg">(draft?.step ?? "phone");
  const [second, setSecond] = useState<string[]>(draft?.second ?? []);
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const [sent, setSent] = useState<{ id: string; sms: string; at: number } | undefined>(draft?.sent);
  useEffect(() => { loginDraft = { phone, step, second, sent }; }, [phone, step, second, sent]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [wait, setWait] = useState(() => (draft?.sent ? Math.max(0, 30 - Math.floor((Date.now() - draft.sent.at) / 1000)) : 0));
  const [demo, setDemo] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  // demo: every installer on the line with his work phone (from TMF669 PartyRole) — the list grows with the crew
  const [staffDemo, setStaffDemo] = useState<{ id: string; name: string; phone: string }[]>([]);
  useEffect(() => { api("GET", `${D}/app/installers`).then((x: any[]) => setStaffDemo(x.filter((i) => i.phone).sort((a, b) => Number(a.kind === "partner") - Number(b.kind === "partner") || a.id.localeCompare(b.id, "en", { numeric: true }))), () => undefined); }, []);
  useEffect(() => { if (!wait) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);
  useEffect(() => { if (step === "code") codeRef.current?.focus({ preventScroll: true }); }, [step]);
  const full = phone.replace(/\D/g, "").length >= 11;
  const to = (s: typeof step, d: typeof dir = "fwd") => { setDir(d); setErr(undefined); setStep(s); };
  const send = async () => {
    if (!full || busy) return;
    setBusy(true); setErr(undefined); setCode("");
    try { const r = await api("POST", `${D}/app/otp`, { phone }); setSent({ id: r.id, sms: r.demoSms, at: Date.now() }); setWait(30); to("code"); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const verify = async (c: string) => {
    if (!sent || c.length !== 4 || busy) return;
    setBusy(true); setErr(undefined);
    try {
      const v = await api("POST", `${D}/app/otp/verify`, { id: sent.id, code: c, device: deviceToken() });
      // a number that already owns connections, on a device not seen before: the second step (решение 13.12.2026)
      if (v?.stepUp) { setSecond(v.stepUp.methods); to("second"); return; }
      if (v?.token) appToken.set(v.token);
      await finish();
    } catch (e: any) { setErr(e.message); setCode(""); } finally { setBusy(false); }
  };
  const finish = async () => {
    const r = await api("POST", `${D}/app/login`, { login: phone, otp: sent!.id });
    askQuickLogin();                                       // the cabinet offers Face ID after a sign-in by SMS
    loginDraft = null;                                     // signed in: nothing to come back to
    if (r.staff) return onStaff(r.staff);
    appToken.set(r.token, "sub");
    if (r.account) onDone(r.account);
    else if (r.customer) onProspect({ customerId: r.customer.id, name: r.customer.name, phone });
    else to("reg");                                        // a new phone: register (TMF632 + TMF629), no connection needed
  };
  // quick sign-in: the passkey of this phone (Face ID / Touch ID); the session opens without SMS
  const byKey = async () => {
    setBusy(true); setErr(undefined);
    try {
      const r = await passkeyLogin(); appToken.set(r.token, "sub");
      const me = await api("GET", `${D}/app/me`);
      if (me.accounts?.length) onDone(me.accounts.at(-1).id); else if (me.customer) onProspect({ customerId: me.customer.id, name: me.customer.name, phone: me.phone }); else { setPhone(me.phone); to("reg"); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const mmss = (n: number) => `0:${String(n).padStart(2, "0")}`;
  return (
    <div className="screen lg">
      <div className="bar bar--home"><Brand /><span className="grow" /><LangSwitch /></div>
      <div className={`body lg__in lg__in--${dir}`} key={step}>
        {step === "phone" && <>
          <h1 className="lg__h">Вход в кабинет</h1>
          <p className="lg__p">Введите номер телефона. Мы пришлём код по SMS.</p>
          <form className="lg__f" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <label className="lbl" htmlFor="c-phone">Телефон</label>
            <PhoneInput id="c-phone" className="in lg__phone" value={phone} onChange={setPhone} />
            {err && <div className="err">{err}</div>}
            <button className="b lg__go" disabled={!full || busy}>{busy ? "Отправляем…" : "Получить код"}</button>
          </form>
          {hasLocalPasskey() && passkeySupported() && <button type="button" className="b b--soft lg__go" disabled={busy} onClick={byKey}>Войти по Face ID / Touch ID</button>}
          <p className="lg__note">Новый номер зарегистрируем после подтверждения.</p>
          <div className="lg__sec">
            <h2 className="lg__h2">Ещё не подключены?</h2>
            <button type="button" className="lg__link" onClick={onConnect}>Оформить подключение<Icon name="arrow" /></button>
          </div>
          {staffDemo.length > 0 && <div className="lg__sec lg__demo">
            <button type="button" className="lg__dh" aria-expanded={demo} aria-controls="lg-demo" onClick={() => setDemo(!demo)}>
              <span><b>Вход для инсталляторов</b><span>Сотрудники входят по рабочему номеру.</span></span><Icon name="chev" />
            </button>
            <div className={`lg__fold ${demo ? "on" : ""}`} id="lg-demo"><div>
              <div className="staff-ph">{staffDemo.map((x) => <button key={x.id} type="button" tabIndex={demo ? 0 : -1} onClick={() => { setPhone(x.phone); setDemo(false); document.getElementById("c-phone")?.focus(); }}><b translate="no">{x.name}</b><span translate="no">{x.phone}</span></button>)}</div>
            </div></div>
          </div>}
        </>}
        {step === "code" && sent && <>
          <button type="button" className="lg__back" aria-label="Назад" onClick={() => { setSent(undefined); to("phone", "back"); }}><Icon name="arrow" /></button>
          <h1 className="lg__h">Введите код из SMS</h1>
          <p className="lg__p lg__to"><span>Код отправлен на</span> <b translate="no">{fmtPhone(phone)}</b></p>
          <button type="button" className="lg__link lg__link--sm" onClick={() => { setSent(undefined); to("phone", "back"); }}>Изменить номер</button>
          <SmsBanner text={sent.sms} onCode={(c) => { setCode(c); verify(c); }} />
          <form className="lg__f" onSubmit={(e) => { e.preventDefault(); verify(code); }}>
            <label className="lbl" htmlFor="c-code">Код из SMS</label>
            <input id="c-code" ref={codeRef} className="in lg__code" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={code}
              aria-invalid={err ? true : undefined}
              onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 4); setCode(v); setErr(undefined); if (v.length === 4) verify(v); }} />
            {err && <div className="err">{err}</div>}
            <button className="b lg__go" disabled={code.length !== 4 || busy}>{busy ? "Проверяем…" : "Войти"}</button>
          </form>
          <button type="button" className="lg__link lg__link--sm lg__again" disabled={wait > 0 || busy} onClick={send}>
            Отправить код повторно{wait > 0 && <span className="lg__t" translate="no">{mmss(wait)}</span>}
          </button>
        </>}
        {step === "second" && sent && <>
          <button type="button" className="lg__back" aria-label="Назад" onClick={() => { setSent(undefined); to("phone", "back"); }}><Icon name="arrow" /></button>
          <StepUp otp={sent.id} methods={second} onDone={async (r) => { appToken.set(r.token); setBusy(true); try { await finish(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }} />
          {err && <div className="err">{err}</div>}
        </>}
        {step === "reg" && <Register phone={phone} onDone={(m) => { loginDraft = null; onProspect(m); }} />}
      </div>
    </div>
  );
}

const KIND_IC: Record<string, string> = { restricted: "lock", restored: "unlock", activated: "check", bill_issued: "bill", due_reminder: "clock", payment_received: "pay", topup: "wallet", low_balance: "alert", autopay: "wallet", order_accepted: "order" };

/** one sign-in, several billing accounts (ЛС): a switcher and «Подключить ещё адрес» (a new ЛС of the same customer) */
function Accounts({ a, onSwitch, onAdd }: { a: any; onSwitch: (id: string) => void; onAdd: () => void }) {
  const list: any[] = a.accounts ?? [];
  const short = (x: any) => (x.address ?? "").replace(/^Маншук,\s*/, "") || x.tariff || "без услуги";
  return <div className="accs" role="tablist" aria-label="Лицевые счета">
    {list.map((x) => <button key={x.id} role="tab" aria-selected={x.id === a.id} className={`accs__i ${x.id === a.id ? "on" : ""}`} onClick={() => x.id !== a.id && onSwitch(x.id)}>
      <b>ЛС {x.id}</b><span>{short(x)}</span></button>)}
    <button className="accs__i accs__add" onClick={onAdd}><b>+ Ещё адрес</b><span>новый лицевой счёт</span></button>
  </div>;
}



/** the cabinet's silhouette (the mockup «E»): the number and the bell, the tariff card with balance and speed, the strip,
 *  three actions, «Мой интернет» and the assistant — no zero balance before the answer */
function CabinetSkeleton() {
  return <div className="screen cab cab2">
    <div className="ct"><Skeleton w={170} h={30} r={15} /><span className="grow" /><SkeletonAvatar size={40} /></div>
    <SkeletonBlock label="Загружаем кабинет" className="body skel-cab">
      <div className="skel-card"><Skeleton h={20} w="56%" /><Skeleton h={12} w="44%" />
        <div className="skel-cab__t"><div><Skeleton h={11} w="40%" /><Skeleton h={30} w="78%" r={10} /></div><div><Skeleton h={11} w="40%" /><Skeleton h={30} w="70%" r={10} /></div></div></div>
      <Skeleton h={56} r={18} />
      <div className="skel-cab__q">{[0, 1, 2].map((k) => <div key={k}><SkeletonAvatar size={52} /><Skeleton h={11} w={64} /></div>)}</div>
      <SkeletonCard lines={2} />
      <SkeletonCard lines={3} />
    </SkeletonBlock>
  </div>;
}

function Cabinet({ account, onLogout, onInstaller, onSwitch, onAdd }: { account: string; onLogout: () => void; onInstaller: (id: string, account?: string) => void;
  onSwitch: (id: string) => void; onAdd: (me: { customerId: string; name: string; phone: string }) => void }) {
  const [a, setA] = useState<any>(() => kept(`acc:${account}`));
  const [err, setErr] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [tab, setTab] = useState<"home" | "inbox">("home");
  const [sheet, setSheet] = useState<ReactNode>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const lang = useLang();
  // the last answer is kept for the session: a tab change or a background refresh never blanks the cabinet
  const load = useCallback(() => api("GET", `${D}/app/accounts/${account}`).then((x) => { keep(`acc:${account}`, x); setA(x); setErr(undefined); }, (e) => setErr(e.message)), [account]);
  useEffect(() => { setA(kept(`acc:${account}`)); setErr(undefined); }, [account]);
  useEffect(() => { load(); const es = new EventSource(`${D}/stream`); let t: any; es.onmessage = () => { clearTimeout(t); t = setTimeout(load, 300); }; return () => es.close(); }, [load]);
  // the internet is on and the ONT still has the sticker password → once, the window to create one's own Wi-Fi (the user, 10.12)
  useEffect(() => {
    const q = a?.products?.find((x: any) => x.status === "active" && x.ontSerial && !x.wifiPasswordSet);
    if (!q || store.get(`wifi-ask:${q.id}`)) return;
    store.set(`wifi-ask:${q.id}`, "1");
    setSheet(<WifiSheet a={a} p={q} create onSaved={load} onClose={() => setSheet(null)} />);
  }, [a, load]);
  // step 3 of the prompt: while the installer tests the line, the attempts change by time — ask again until it is over
  const runTest = a?.orders?.find((o: any) => o.state === "inProgress")?.test;
  // the wide demo screen: a visit in progress keeps the installer's phone and «Что происходит внутри» next to the cabinet
  const visitInst = a?.orders?.find((o: any) => o.state === "inProgress" && o.kind === "technicianVisit")?.installer?.id;
  useEffect(() => { if (visitInst && a?.id) onInstaller(visitInst, a.id); }, [visitInst, a?.id]);
  useEffect(() => { if (runTest?.state !== "running") return; const k = setInterval(load, 800); return () => clearInterval(k); }, [runTest?.state, load]);
  if (!a && err) return <div className="screen cab cab2"><div className="ct"><h1 className="ct__h">Кабинет</h1></div><div className="body">
    <LoadError text="Не удалось загрузить кабинет. Проверьте связь и попробуйте ещё раз." busy={retrying} onRetry={async () => { setRetrying(true); await load(); setRetrying(false); }} />
    <button className="b b--ghost2" onClick={onLogout}>Выйти из кабинета</button></div></div>;
  if (!a) return <CabinetSkeleton />;
  const pre = a.paymentType === "prepaid";
  const p = a.products.find((x: any) => x.status !== "terminated") ?? a.products[0];
  const pending = a.orders.find((o: any) => o.state === "inProgress");
  const slow = a.access.fact.state === "restricted";
  const kz = lang === "kk";
  const held = a.hold?.state === "on" || a.hold?.state === "resuming" || p?.status === "suspended";
  const closed = a.status === "CLOSED" || p?.status === "terminated";
  const status = !p ? ["Нет подключённых услуг", ""] : closed ? ["Интернет отключён", "bad"] : p.status === "pendingActive" ? ["Ждёт подключения", "wait"] : held ? ["На паузе (Hold)", "wait"] : slow ? ["Минимальный доступ", "bad"] : ["Услуга активна", "ok"];
  const speed = speedOf(p?.tariffProfile ?? p?.profile);
  const close = () => { setSheet(null); load(); };
  /** T9: cancel a disconnection planned for the end of the paid period */
  const undoOff = async () => { setUndoBusy(true); try { await api("POST", `${D}/app/accounts/${a.id}/disconnect/cancel`, {}); await load(); } catch (e: any) { setErr(e.message); } finally { setUndoBusy(false); } };
  const unread = a.messages.length;
  const pay = () => setSheet(<PaySheet a={a} onClose={close} needMinor={p?.lineReady && !p.prepayPaid ? p.prepayNeedMinor ?? undefined : undefined} />);
  const sub = (x: ReactNode, t: string) => setSheet(<CabSheet title={t} onClose={() => setSheet(null)}>{x}</CabSheet>);
  const wifiOk = !!(p?.ontSerial && p.status === "active");
  const addr = (x: any) => (x?.address ?? "").replace(/^Маншук,\s*/, "") || "—";
  const curAcc = (a.accounts ?? []).find((x: any) => x.id === a.id) ?? a.accounts?.[0];
  const term = p?.contractTermMonths ? `договор ${p.contractTermMonths / 12 === 1 ? "1 год" : `${p.contractTermMonths / 12} года`}` : "без договора";
  const sp = speed ?? "—";
  // options connected with the internet (SIM, ТВ+): the tariff line shows the internet only, so the whole month is named under it
  const opts: any[] = p && !closed ? a.products.filter((x: any) => x.id !== p.id && !["terminated", "cancelled"].includes(x.status) && x.price) : [];
  const optNames = [...opts.reduce((m: Map<string, number>, x: any) => { const n = /SIM/i.test(x.name) ? "SIM" : x.name; return m.set(n, (m.get(n) ?? 0) + 1); }, new Map<string, number>())].map(([n, k]) => (k > 1 || n === "SIM" ? `${k} ${n}` : n)).join(", ");
  const monthAll = [p, ...opts].reduce((s: number, x: any) => s + Number(x?.promo?.priceMinor ?? x?.price ?? 0), 0);
  const add = () => onAdd({ customerId: a.customer.id, name: a.customer.name, phone: a.customer.phone ?? "" });
  // the order in progress (TMF622 tracker) lives in «Мои заказы» (the user, 10.12), not on the main cabinet screen
  const tracker = pending?.kind === "technicianVisit" ? <div className="pm-trk"><ConnectionCard o={pending} onPay={pay} /></div> : pending ? (
    <div className="pm-trk"><div className="card__t"><Icon name="order" />Заказ {pending.id}</div>
          <ol className="trk">{pending.steps.map((s: any, i: number) => <li key={s.key} className={s.done ? "done" : s.bad ? "bad" : pending.steps.findIndex((x: any) => !x.done) === i ? "cur" : ""}><i>{s.done ? <Icon name="check" /> : i + 1}</i><span>{s.title}{s.note ? <em>{s.note}</em> : null}</span></li>)}</ol>
          {pending.installer && <div className="inst__row inst__row--mini"><span className="ava">{initials(pending.installer.name)}</span><div className="grow"><b>{pending.installer.name}</b><span className="muted small"><Icon name="star" /> {pending.installer.rating} · инсталлятор</span></div>
            {pending.installer.phone && <a className="ib" href={`tel:${pending.installer.phone.replace(/\s/g, "")}`} aria-label="Позвонить инсталлятору"><Icon name="phone" /></a>}</div>}
        </div>
  ) : null;
  if (tab === "inbox") return (
    <div className="screen cab cab2">
      <div className="ct"><button className="ct__b" aria-label="Назад" onClick={() => setTab("home")}><Icon name="back" /></button><h1 className="ct__h">Уведомления</h1></div>
      <div className="body">{a.messages.length ? a.messages.map((m: any) => { const k = m.characteristic?.find((c: any) => c.name === "notificationKind")?.value; return (
        <div key={m.id} className="msg"><span className={`msg__ic k-${k}`}><Icon name={KIND_IC[k] ?? "info"} /></span><div><b>{m.subject}</b><p>{m.content}</p><small>{m.sendTime?.slice(0, 16).replace("T", " ")} · {m.messageType}</small></div></div>); }) : <div className="muted">Уведомлений нет</div>}</div>
      {sheet}
    </div>
  );
  return (
    <div className="screen cab cab2">
      {/* the user's mockup «E · Светлая, по референсу» (10.12): number on top, the tariff with balance and speed, one line of what to do, three actions, «Мой интернет» */}
      <div className="ct">
        <button className="ct__who" aria-haspopup="dialog" onClick={() => sub(<WhoSheet a={a} addr={addr} onSwitch={(id) => { setSheet(null); onSwitch(id); }} onAdd={() => { setSheet(null); add(); }} />, "Мой аккаунт")}>
          <span translate="no">{a.customer.phone ? fmtPhone(a.customer.phone) : a.customer.name}</span><i aria-hidden="true" /></button>
        <span className="grow" />
        <button className="ct__ib" aria-label={unread ? `Уведомления: ${unread}` : "Уведомления"} onClick={() => { setTab("inbox"); toTop(); }}><Icon name="bell" />{unread ? <b translate="no">{unread > 9 ? "9+" : unread}</b> : null}</button>
      </div>
      <div className="body skel-in">
        <OutageBanner account={a.id} />
        <QuickLoginOffer />
        {p ? <div className="cc">
          <button className="cc__h" onClick={() => sub(<SvcCard a={a} p={p} status={status} />, "Моя услуга")}>
            <span><b>{planName(p)}</b><small>{p.promo ? <><s translate="no">{tgm(p.price)}</s> <span translate="no">{tgm(p.promo.priceMinor)}</span></> : <span translate="no">{tgm(p.price)}</span>} <span>в месяц</span> · <span>{term}</span></small>
              {opts.length > 0 && <small className="cc__all" translate="no">{kz ? `Барлығы ${optNames} қоса: айына ${tgm(monthAll)}` : `Всего с ${optNames}: ${tgm(monthAll)} в месяц`}</small>}
              {p.promo && <em className="cc__promo"><span>{`Акция −${p.promo.percentage}%`}</span> · <span>{`месяц ${p.promo.month} из ${p.promo.months}`}</span></em>}</span><Icon name="chev" /></button>
          <div className="cc__t">
            <div className="ctl"><span className="ctl__k">{pre ? "Баланс" : "К оплате"}</span><b className="ctl__v" translate="no">{tgm(pre ? a.balances.wallet : a.balances.outstanding)}</b>
              <button className="ctl__add" aria-label={pre ? "Пополнить баланс" : "Оплатить"} onClick={pay}><Icon name="plus" /></button></div>
            <div className="ctl"><span className="ctl__k">Скорость</span>
              <b className={`ctl__v ${closed ? "bad" : slow ? "bad" : p.status === "pendingActive" || held ? "wait" : ""}`}>{closed ? "Отключено" : held ? "Пауза" : slow ? "Минимальная" : p.status === "pendingActive" ? "Ждёт подключения" : <span translate="no">{sp} Мбит/с</span>}</b></div>
          </div>
        </div> : <div className="cc"><div className="cc__h"><span><b>Нет подключённых услуг</b></span></div></div>}
        {!closed && <Strip a={a} pre={pre} slow={slow} speed={sp} onPay={pay} />}
        {a.visitRequest && <div className="cst cst--warn"><p>{a.visitRequest.state === "requested"
            ? <><b>Нужен визит инсталлятора.</b> Подключение задерживается: автоматическая проверка линии не прошла{a.visitRequest.diagnosis?.metric ? <> ({String(a.visitRequest.diagnosis.metric).toLowerCase()})</> : null}. Выберите удобное время.</>
            : <><b>Визит инсталлятора</b> {String(a.visitRequest.start ?? "").slice(8, 10)}.{String(a.visitRequest.start ?? "").slice(5, 7)} в {String(a.visitRequest.start ?? "").slice(11, 16)}: инсталлятор устранит неисправность на линии.</>}</p>
          {a.visitRequest.state === "requested" && <button className="b cst__b" onClick={() => setSheet(<CabSheet title="Время визита" onClose={() => setSheet(null)}><VisitPick a={a} onDone={close} /></CabSheet>)}>Выбрать время</button>}</div>}
        {a.takeover && <div className="cst cst--warn"><p translate="no">{kz ? <><b>Жаңа тұрғын</b> сіздің мекенжайыңызда интернет қосқысы келеді. Жауап беріңіз.</> : <><b>Новый жилец</b> хочет подключить интернет по вашему адресу. Ответьте.</>}</p>
          <button className="b cst__b" onClick={() => setSheet(<TakeoverSheet a={a} t={a.takeover} onClose={close} />)}>{kz ? "Жауап беру" : "Ответить"}</button></div>}
        {a.disconnect && <div className="cst cst--warn"><p translate="no">{kz ? <>Интернет <b>{dmy(a.disconnect.date)}</b> ажыратылады — төленген кезеңнің соңында.</> : <>Интернет отключится <b>{dmy(a.disconnect.date)}</b> — в конце оплаченного периода.</>}</p>
          <button className="b cst__b" disabled={undoBusy} onClick={undoOff}>{kz ? "Болдырмау" : "Отменить"}</button></div>}
        {a.hold && a.hold.state !== "none" && <div className="cst cst--warn"><p translate="no">{a.hold.state === "starting" ? (kz ? "Интернетті үзіліске қоямыз…" : "Ставим интернет на паузу…") : a.hold.state === "resuming" ? (kz ? "Интернетті қайтарамыз…" : "Возвращаем интернет…")
            : a.hold.state === "scheduled" ? (kz ? <>Үзіліс жоспарланды: <b>{dmy(a.hold.from)} — {dmy(a.hold.lastDay)}</b>.</> : <>Пауза запланирована: <b>{dmy(a.hold.from)} — {dmy(a.hold.lastDay)}</b>.</>)
            : kz ? <>Интернет <b>{dmy(a.hold.lastDay)}</b> қоса алғанда 1 Мбит/с үзілісте, {dmy(a.hold.until)} өзі қайтады.</> : <>Интернет на паузе (1 Мбит/с) до <b>{dmy(a.hold.lastDay)}</b> включительно, вернётся сам {dmy(a.hold.until)}.</>}</p>
          {(a.hold.state === "on" || a.hold.state === "scheduled") && <button className="b cst__b" onClick={() => setSheet(<HoldSheet a={a} onClose={close} />)}>{kz ? "Толығырақ" : "Подробнее"}</button>}</div>}
        {/* 14.12: код подтверждения монтажа — входящее SMS (демо-стенд; в рабочем режиме только SMS-шлюз). Абонент сообщает код инсталлятору */}
        {a.installSms && <><SmsBanner key={a.installSms.id} from="DALACOM" text={a.installSms.text} />
          <div className="cst cst--info cst--sms" role="status"><p><b>{kz ? "Монтажды растау коды" : "Код подтверждения монтажных работ"}</b><br />
            <span className="cst__code" translate="no">{/\b(\d{6})\b/.exec(a.installSms.text)?.[1]}</span><br />
            {kz ? "Жабдық орнатылғаннан кейін кодты инсталляторға айтыңыз. Код 5 минут жарамды." : "Сообщите код инсталлятору после завершения установки оборудования. Код действует 5 минут."}</p></div></>}
        {p?.lineReady && <div className={`cst ${p.prepayPaid ? "cst--info" : "cst--warn"}`} role="status"><p translate="no">{p.prepayPaid
            ? (kz ? <><b>Төлем түсті</b><br />OSS тарифті қосып жатыр — бірнеше секунд.</> : <><b>Оплата поступила</b><br />OSS включает тариф — несколько секунд.</>)
            : (kz ? <><b>Желі дайын</b><br />Бірінші ай үшін <span className="nw">{tgm(p.prepayNeedMinor ?? 0)}</span> төлеңіз — тариф бірден қосылады. Оған дейін 1 Мбит/с.</> : <><b>Линия готова</b><br />Оплатите <span className="nw">{tgm(p.prepayNeedMinor ?? 0)}</span> за первый месяц — тариф включится сразу. До оплаты — 1 Мбит/с.</>)}</p>
          {!p.prepayPaid && <button className="b cst__b" onClick={() => setSheet(<PaySheet a={a} onClose={close} needMinor={p.prepayNeedMinor ?? undefined} />)}>{kz ? "Төлеу" : "Оплатить"}</button>}</div>}
        {pending?.kind === "technicianVisit" && ["enRoute", "onSite"].includes(pending.stage) && (() => {
          const who = pending.installer?.name ?? (kz ? "Инсталлятор" : "Инсталлятор"), tst = pending.test;
          const [title, line] = pending.stage === "enRoute"
            ? [kz ? "Инсталлятор жолда" : "Инсталлятор в пути", kz ? `${who} сізге келе жатыр.` : `${who} едет к вам.`]
            : !tst ? [kz ? "Инсталлятор орнында" : "Инсталлятор на месте", kz ? `${who} ONT-ты қосып жатыр.` : `${who} подключает ONT.`]
            : tst.state === "running" ? [kz ? "Қосылып жатыр…" : "Идёт подключение…", kz ? `Жүйе байланысты тексеріп жатыр: ${tst.maxAttempts} әрекеттің ${tst.attempts}-і.` : `Система проверяет связь: попытка ${tst.attempts} из ${tst.maxAttempts}.`]
            : tst.state === "failed" && pending.workOrder?.state === "held" ? [kz ? "Желі жағында ақау" : "Причина на стороне сети", kz ? "Оны орталық басқару операторы шешеді. Тапсырыс жұмыста, ақы алынбайды." : "Разбирает оператор центра управления. Заказ в работе, начислений нет."]
            : tst.state === "failed" ? [kz ? "Инсталлятор қосылымды баптауды аяқтап жатыр" : "Инсталлятор завершает настройку подключения", kz ? "Интернет дайын болғанда хабарлаймыз." : "Мы сообщим, когда интернет будет готов."]
            : [kz ? "Байланыс тексерілді" : "Связь проверена", kz ? "Интернет жұмыс істейді — инсталлятор нарядты жабады." : "Интернет работает — инсталлятор закрывает наряд."];
          return <div className={`cst ${tst?.state === "failed" ? "cst--warn" : "cst--info"}`} role="status"><p translate="no"><b>{title}</b><br />{line}</p>
            {pending.installer?.phone && <a className="b cst__b" href={`tel:${pending.installer.phone.replace(/\s/g, "")}`}>{kz ? "Қоңырау" : "Позвонить"}</a>}</div>;
        })()}
        {wifiOk && !p.wifiPasswordSet && <div className="cst cst--wifi"><p><b>Создайте свою сеть Wi-Fi</b><br />Сейчас пароль с наклейки ONT.</p>
          <button className="b cst__b" onClick={() => setSheet(<WifiSheet a={a} p={p} create onSaved={load} onClose={close} />)}>Создать</button></div>}
        <div className="cq">
          <button onClick={pay}><span><Icon name="plus" /></span>{pre ? "Пополнить" : "Оплатить"}</button>
          <button onClick={() => sub(<Payments a={a} pre={pre} />, "Платежи")}><span><Icon name="bill" /></span>Платежи</button>
          <a href="tel:7799"><span><Icon name="phone" /></span>Поддержка</a>
        </div>
        {p && <div className="cc">
          <button className="cc__h" onClick={() => sub(<>
              {wifiOk ? <><div className="pmrow"><span>{p.wifiSsid ?? `DALACOM-${p.ontSerial.slice(-3)}`}<small className="muted"> · ONT {p.ontSerial}</small></span><span className="muted small">{p.wifiPasswordSet ? "свой пароль" : "пароль с наклейки"}</span></div>
                <button className="b b--soft" onClick={() => setSheet(<WifiSheet a={a} p={p} create={!p.wifiPasswordSet} onSaved={load} onClose={close} />)}><Icon name="lock" />{p.wifiPasswordSet ? "Сменить имя и пароль Wi-Fi" : "Создать свою сеть Wi-Fi"}</button></> : <p className="muted">Роутер ещё не привязан к услуге — после подключения здесь можно будет сменить имя и пароль Wi-Fi.</p>}
              <a className="b b--ghost2" href="/map/" target="_blank" rel="noopener"><Icon name="map" />Карта сети</a>
              {!closed && p.status !== "pendingActive" && <div className="svcact">
                <button className="b b--soft" onClick={() => setSheet(<HoldSheet a={a} onClose={close} />)}><Icon name="clock" />{held ? "Пауза (Hold)" : "Поставить на паузу (Hold)"}</button>
                {a.disconnect ? <button className="b b--ghost2" disabled={undoBusy} onClick={undoOff}>Отменить отключение</button>
                  : <button className="b b--ghost2 svcact__off" onClick={() => setSheet(<OffSheet a={a} onClose={close} onHold={() => setSheet(<HoldSheet a={a} type="RETENTION" onClose={close} />)} />)}>Отключить интернет</button>}</div>}</>, "Мой интернет")}>
            <span><b className="cc__h2">Мой интернет</b></span><Icon name="chev" /></button>
          <div className="cc__t">
            <div className="ctl ctl--net"><b className="ctl__v" translate="no">{sp} Мбит/с</b><span className="ctl__k">по тарифу</span>
              <i className={`ctl__bar ${slow ? "bad" : ""}`} aria-hidden="true"><i style={{ width: slow ? "4%" : p.status === "active" ? "100%" : "0%" }} /></i>
              <span className={`ctl__s ${slow ? "bad" : p.status === "active" ? "ok" : ""}`}>{closed ? "отключено" : held ? "на паузе (Hold)" : slow ? "сейчас ограничено" : p.status === "active" ? "работает на полной скорости" : "ждёт подключения"}</span></div>
            <div className="ctl ctl--net"><b className="ctl__v" translate="no">GPON</b><span className="ctl__k">{/кв\./.test(curAcc?.address ?? "") ? "оптика до квартиры" : "оптика до дома"}</span>
              <i className="ctl__bar" aria-hidden="true"><i style={{ width: p.status === "active" ? "100%" : "0%" }} /></i>
              {addr(curAcc) !== "—" && <span className="ctl__s">{addr(curAcc)}</span>}</div>
          </div>
        </div>}
        <div className={`card ai ${slow ? "ai--warn" : ""}`}><div className="card__t"><Icon name="bolt" />AI-помощник</div>
          <p>{closed ? (a.balances.outstanding > 0 ? "Договор закрыт. Остался последний счёт — оплатите его в разделе «Счета». ONT остаётся дома на бесплатной скорости 1 Мбит/с." : "Договор закрыт, долгов нет. ONT остаётся дома на бесплатной скорости 1 Мбит/с — подключиться снова можно по QR-коду на нём.")
            : !p || p.status === "pendingActive" ? (pre ? "Как только инсталлятор подключит ONT, с баланса спишется месяц вперёд — этот день станет вашим расчётным днём. Не хватит денег — пополните до 23:59 того же дня, иначе со следующего дня минимальный доступ (1 Мбит/с + приложение, Kaspi, банки, eGov) без долга." : "Как только инсталлятор подключит ONT, интернет заработает, а абонплата начнёт считаться с этого дня. Счёт — на следующий день после месяца, оплатить за 9 дней.") : slow ? a.access.verdict : "Полный доступ: интернет работает на выбранной скорости, оплата в порядке."}</p>
          {slow && <button className="b" onClick={() => setSheet(<PaySheet a={a} onClose={close} />)}>{pre ? "Пополнить и вернуть скорость" : "Оплатить и восстановить доступ"}</button>}
        </div>
        <div className="card"><div className="card__t"><Icon name="pay" />Способ оплаты</div>
          {a.paymentMethods.length ? a.paymentMethods.map((m: any) => <div key={m.id} className="pmrow"><span>{m.name}{m.lastFourDigits ? ` ·${m.lastFourDigits}` : ""}</span>
            {pre && <label className="sw"><input type="checkbox" checked={a.autopay === m.id} onChange={async (e) => { await api("PATCH", `${TMF.pm}/paymentMethod/${m.id}`, { isPreferred: e.target.checked }); load(); }} /><i />автоплатёж</label>}</div>)
            : <div className="muted small">Не сохранён</div>}
          {pre && !a.paymentMethods.length && <button className="b b--soft" onClick={async () => { await api("POST", `${TMF.pm}/paymentMethod`, { name: "Kaspi Gold", "@type": "digitalWallet", isPreferred: true, account: [{ id: a.id }], description: "Kaspi Pay (демо-токен)" }); load(); }}>Подключить автоплатёж Kaspi</button>}
          {pre && <div className="hint">Автоплатёж доплатит ровно недостающую сумму в день списания — скорость не снизится.</div>}
        </div>
        {!closed && <div className="card"><div className="card__t"><Icon name="wallet" />Вариант оплаты</div>
          <div className="pmodel" role="radiogroup" aria-label="Вариант оплаты">{(["prepaid", "postpaid"] as const).map((m) => <button key={m} role="radio" aria-checked={a.paymentType === m} className={a.paymentType === m ? "on" : ""}
            onClick={() => a.paymentType !== m && setSheet(<ModelSheet a={a} to={m} onClose={close} />)}><b>{m === "prepaid" ? "Аванс" : "Постоплата"}</b><small>{m === "prepaid" ? "платите за месяц вперёд" : "счёт после месяца, 9 дней на оплату"}</small></button>)}</div>
          {a.switchRequest && <div className="hint">Заявка на аванс: оплатите <b translate="no">{tgm(a.switchRequest.totalMinor)}</b> — и счёт перейдёт на аванс.</div>}</div>}
        {!pre && a.bills.length > 0 && <div className="card"><div className="card__t"><Icon name="bill" />Счета</div>
          {a.bills.map((b: any) => <div key={b.id} className="billrow"><span><b>{b.id}</b><small>до {dd(b.due_date)}</small></span><span className={b.outstanding ? (b.overdue ? "bad" : "") : "ok"}>{b.outstanding ? tgm(b.outstanding) : "оплачен"}</span></div>)}</div>}
        <div className="foot">Лицевой счёт {a.id} · {pre ? "предоплата" : "постоплата"}</div>
        <ProfileMenu onLogout={onLogout} onInbox={() => { setTab("inbox"); toTop(); }} onConnect={add} tracker={tracker} />
      </div>
      {sheet}
    </div>
  );
}

/** a plain bottom sheet of the cabinet (title, ✕, content) — inside the phone frame on desktop */
/** OSS asked for a visit after 3 failed autotests (no truck roll, OSS brief §10): WFM's exact times → the agreed visit goes to OSS */
function VisitPick({ a, onDone }: { a: any; onDone: () => void }) {
  const vr = a.visitRequest;
  const [slot, setSlot] = useState<any>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const book = async () => { setBusy(true); setErr(undefined); try { await api("POST", `${D}/app/accounts/${a.id}/visit`, { validFor: slot.validFor }); onDone(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  return <>
    {err && <div className="err">{err}</div>}
    <DateStep addr={{ id: vr.place, name: vr.place }} spec={vr.spec} slot={slot} onSlot={setSlot} onNext={() => { if (!busy) void book(); }} next={busy ? "Записываем…" : "Записаться на визит"} />
  </>;
}

function CabSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="sheet ps" onClick={onClose}><div className="sheet__p ps__p cs" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
      <i className="ps__grab" aria-hidden="true" />
      <button type="button" className="ps__x" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button>
      <h2 className="ps__h">{title}</h2>
      <div className="cs__b">{children}</div>
    </div></div>
  );
}

/** the number on top: who is signed in, the addresses (billing accounts) and «Подключить ещё адрес» */
function WhoSheet({ a, addr, onSwitch, onAdd }: { a: any; addr: (x: any) => string; onSwitch: (id: string) => void; onAdd: () => void }) {
  const list: any[] = a.accounts?.length ? a.accounts : [{ id: a.id, address: "" }];
  return <>
    <div className="cwho"><span className="ava">{initials(a.customer.name)}</span><span><b>{a.customer.name}</b>{a.customer.phone && <small translate="no">{fmtPhone(a.customer.phone)}</small>}</span></div>
    <div className="cwho__l" role="radiogroup" aria-label="Адрес">
      {list.map((x) => <button key={x.id} role="radio" aria-checked={x.id === a.id} className={x.id === a.id ? "on" : ""} onClick={() => x.id !== a.id && onSwitch(x.id)}>
        <Icon name="pin" /><span><b>{addr(x) === "—" ? "Адрес не указан" : addr(x)}</b><small>Лицевой счёт <span translate="no">{x.id}</span></small></span>{x.id === a.id && <Icon name="check" />}</button>)}
    </div>
    <button className="b b--ghost2" onClick={onAdd}><Icon name="plus" />Подключить ещё адрес</button>
  </>;
}

/** the services debited on a prepaid date, numbered when the same name repeats (SIM-карта 1, SIM-карта 2) */
function debitParts(n: any): { productId: string; name: string; amountMinor: number; date: string | null; promo: any }[] {
  const all = (n?.parts ?? []) as any[];
  const count: Record<string, number> = {}, seen: Record<string, number> = {};
  for (const p of all) count[p.name] = (count[p.name] ?? 0) + 1;
  const no: Record<string, number> = {};
  for (const p of [...all].sort((x, y) => String(x.productId).localeCompare(String(y.productId)))) if (count[p.name] > 1) no[p.productId] = seen[p.name] = (seen[p.name] ?? 0) + 1;
  return all.map((p) => ({ ...p, name: no[p.productId] ? `${p.name} ${no[p.productId]}` : p.name }));
}
const dueNames = (n: any) => debitParts(n).filter((p) => p.date === n?.date).map((p) => p.name).join(", ");

/** one line of what to do now — by the billing's own rules (prepaid: debit of the month; postpaid: bill of the 1st, due the 10th) */
function Strip({ a, pre, slow, speed, onPay }: { a: any; pre: boolean; slow: boolean; speed: string; onPay: () => void }) {
  const l = useLang();
  const n = a.next;
  const kz = l === "kk";
  let tone = "ok", text: ReactNode = null, btn = false;
  if (pre && n?.shortMinor) {
    tone = n.waiting || slow ? "bad" : "warn"; btn = true;
    const what = dueNames(n);
    text = n.waiting || slow
      ? (kz ? <>Жетпейді: <b>{tgm(n.shortMinor)}</b> — <span className="nw">{tgm(n.amountMinor)}</span>{what ? ` (${what})` : ""} шегеру керек, баланста <span className="nw">{tgm(n.availableMinor)}</span>. Толтырыңыз — {speed} Мбит/с бірден қайтарамыз.</> : <>Не хватает <b>{tgm(n.shortMinor)}</b>: к списанию <span className="nw">{tgm(n.amountMinor)}</span>{what ? ` (${what})` : ""}, на балансе <span className="nw">{tgm(n.availableMinor)}</span>. Пополните — вернём {speed} Мбит/с сразу.</>)
      : (kz ? <>{dayMonthKkLoc(n.date)} <span className="nw">{tgm(n.amountMinor)}</span>{what ? ` (${what})` : ""} шегеріледі, баланста <span className="nw">{tgm(n.availableMinor)}</span>. Жетпейді: <b>{tgm(n.shortMinor)}</b> — 23:59-ға дейін толтырыңыз, жылдамдық төмендемейді.</> : <>{dayMonth(n.date)} спишем <span className="nw">{tgm(n.amountMinor)}</span>{what ? ` (${what})` : ""}, на балансе <span className="nw">{tgm(n.availableMinor)}</span>. Не хватает <b>{tgm(n.shortMinor)}</b> — пополните до 23:59, скорость не снизится.</>);
  } else if (pre && n) {
    text = kz ? <>{dayMonthKk(n.date)} — <b><span className="nw">{tgm(n.amountMinor)}</span></b> шегеріледі. Ақша жеткілікті.</> : <>{dayMonth(n.date)} спишем <b><span className="nw">{tgm(n.amountMinor)}</span></b>. Денег хватает.</>;
  } else if (!pre && a.balances.outstanding > 0) {
    tone = a.balances.overdue || slow ? "bad" : "warn"; btn = true;
    text = a.balances.overdue || slow
      ? (kz ? <>Мерзімі өткен: <b>{tgm(a.balances.outstanding)}</b>. Төлеңіз — қолжетімділік өзі қайтады.</> : <>Просрочено <b>{tgm(a.balances.outstanding)}</b>. Оплатите — доступ вернётся сам.</>)
      : (kz ? <>Төлеуге: <b>{tgm(a.balances.outstanding)}</b>.</> : <>К оплате <b>{tgm(a.balances.outstanding)}</b>.</>);
  } else if (!pre && n) {
    text = kz ? <>Келесі шот {dayMonthKk(n.date)}, төлеу мерзімі — {dayMonthKk(n.dueDate)}.</> : <>Следующий счёт {dayMonth(n.date)}, оплатить до {dayMonth(n.dueDate)}.</>;
  }
  if (!text) return null;
  return (
    <div className={`cst cst--${tone}`}>
      <p translate="no">{text}</p>
      {btn && <button className="b cst__b" onClick={onPay}>{pre ? "Пополнить" : "Оплатить"}</button>}
    </div>
  );
}
const MONTHS_KK = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];
const dayMonthKk = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS_KK[Number(d.slice(5, 7)) - 1]}`;
/** Kazakh case endings of the month names: «10 желтоқсанда» (locative), «10 қаңтарға дейін» (dative) */
const KK_LOC = ["да", "да", "да", "де", "да", "да", "де", "да", "те", "да", "да", "да"], KK_DAT = ["ға", "ға", "ға", "ге", "ға", "ға", "ге", "ға", "ке", "ға", "ға", "ға"];
const dayMonthKkLoc = (d: string) => dayMonthKk(d) + KK_LOC[Number(d.slice(5, 7)) - 1];
const dayMonthKkDat = (d: string) => dayMonthKk(d) + KK_DAT[Number(d.slice(5, 7)) - 1];

/** «Платежи»: the money that came in (TMF681 notices of the billing: payment, top-up, autopay) and, for postpaid, the bills */
function Payments({ a, pre }: { a: any; pre: boolean }) {
  const pays = a.messages.filter((m: any) => ["payment_received", "topup", "autopay"].includes(m.characteristic?.find((c: any) => c.name === "notificationKind")?.value));
  return <>
    {pays.length ? pays.map((m: any) => <div key={m.id} className="msg"><span className="msg__ic k-payment_received"><Icon name="pay" /></span><div><b>{m.subject}</b><p>{m.content}</p><small translate="no">{m.sendTime?.slice(0, 16).replace("T", " ")}</small></div></div>)
      : <p className="muted">Платежей пока нет.</p>}
    {!pre && a.bills.length > 0 && <><h3 className="cs__h3">Счета</h3>{a.bills.map((b: any) => <div key={b.id} className="billrow"><span><b translate="no">{b.id}</b><small>до {dd(b.due_date)}</small></span><span className={b.outstanding ? (b.overdue ? "bad" : "") : "ok"}>{b.outstanding ? tgm(b.outstanding) : "оплачен"}</span></div>)}</>}
  </>;
}

const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTHS_PREP = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const dayMonth = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS_GEN[Number(d.slice(5, 7)) - 1]}`;

/** «Моя услуга»: what the subscriber has — internet speed, TV+, mobile SIMs, contract term (from the TMF637 products) */
let CATALOG: Promise<any[]> | null = null;   // TMF620 offerings (public), read once: what each product of the subscriber includes
const catalog = () => (CATALOG ??= api("GET", `${D}/tariffs`).catch(() => { CATALOG = null; return []; }));
function SvcCard({ a, p, status }: { a: any; p: any; status: string[] }) {
  const [cat, setCat] = useState<any[] | undefined>(() => kept<any[]>("tariffs"));
  useEffect(() => { catalog().then(setCat); }, []);
  if (!p) return null;
  if (!cat) return <SkeletonBlock label="Загружаем услугу" className="card svc"><SkeletonText lines={2} h={14} /><SkeletonList count={2} avatar lines={1} /></SkeletonBlock>;
  const live = a.products.filter((x: any) => !["terminated", "cancelled"].includes(x.status));
  const off = (id: string) => cat.find((t) => t.id === id);
  const items: [string, string, string, boolean?][] = [];
  let sims = 0, tv = false;
  for (const x of live) {
    const o = off(x.offeringId), c = o?.category ?? "", parts: string[] = (o?.bundle ?? []).map((b: any) => String(b.name ?? ""));
    const sp = speedOf(x.tariffProfile ?? x.profile ?? o?.profile);   // a speed profile (BB-…) = home internet, whatever the category name
    if (/^Интернет/.test(c) || /^NET-/.test(x.offeringId ?? "") || (sp && !["PO-TV-PLUS", "PO-MOB-SIM"].includes(x.offeringId))) {
      items.push(["router", "Интернет", x.offeringId === "NET-1" ? "1 Мбит/с · бесплатно" : `${sp ?? "—"} Мбит/с · оптика GPON`]);
      if (parts.some((n) => /ТВ/.test(n))) tv = true;
      sims += parts.filter((n) => /SIM/.test(n)).length;
    } else if (c === "Мобильная связь") items.push(["phone", "Мобильная связь", [planName(o ?? x), o?.description].filter(Boolean).join(" · ")]);
    else if (x.offeringId === "PO-TV-PLUS") tv = true;
    else if (x.offeringId === "PO-MOB-SIM") sims++;
    // 15.12: the other options of the catalog — with the state of providing them (money only after the service works)
    else if (c === "Опции") {
      const st = x.activationState;
      const word = st === "activating" ? "подключается — начислим после подключения" : st === "failed" ? "не удалось подключить — деньги не списаны, мы повторим" : st === "deactivating" ? "отключается" : o?.description ?? "";
      items.push(["plus", o?.name ?? x.name, word, st === "activating" || st === "failed" || st === "deactivating" ? false : true]);
    }
  }
  if (tv) items.push(["tv", "ТВ+", off("PO-TV-PLUS")?.description ?? "Интерактивное ТВ"]);
  if (sims) items.push(["phone", "Мобильная связь", `${sims} SIM · ${off("PO-MOB-SIM")?.description ?? "голос и мобильный интернет"}`]);
  return (
    <div className="card svc">
      <div className="svc__h"><span className="muted small">Моя услуга</span><b>{planName(p)}</b>
        <span className="chip3">{p.contractTermMonths ? `Договор ${p.contractTermMonths / 12 === 1 ? "1 год" : `${p.contractTermMonths / 12} года`}` : "Без договора"}</span>
        {status[0] && <span className={`st st--${status[1]} svc__st`}><i />{status[0]}</span>}</div>
      {items.length > 0 && <ul className="svc__l">{items.map(([ic, t, d, ok], k) => <li key={k}><span className="svc__ic"><Icon name={ic} /></span><span><b>{t}</b><small>{d}</small></span>{ok !== false ? <i className="svc__ok"><Icon name="check" /></i> : <i className="svc__ok svc__ok--wait"><Icon name="clock" /></i>}</li>)}</ul>}
    </div>
  );
}

function WifiSheet({ a, p, create, onClose, onSaved }: { a: any; p: any; create?: boolean; onClose: () => void; onSaved?: () => Promise<unknown> }) {
  const [name, setName] = useState<string>(p.wifiSsid ?? `DALACOM-${p.ontSerial.slice(-3)}`);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string>();
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { await api("POST", `${D}/app/accounts/${a.id}/wifi`, { ssid: name.trim(), password: pw }); await onSaved?.(); setDone(true); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <div className="sheet" onClick={onClose}><div className="sheet__p" onClick={(e) => e.stopPropagation()}>
      <h2>{create ? "Создайте свою сеть Wi-Fi" : "Wi-Fi дома"}</h2>
      {done ? <><p>Готово. Wi-Fi <b>{name.trim()}</b> перезапущен с новым паролем — подключите устройства заново.</p><button className="b" onClick={onClose}>Понятно</button></> : <>
        {create && <p className="muted">Интернет подключён. Придумайте имя сети и пароль — сменить их можно в любой момент в «Мой интернет».</p>}
        <label className="lbl" htmlFor="cw-ssid">Имя сети</label><input id="cw-ssid" className="in" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
        <label className="lbl" htmlFor="cw-pw">{create ? "Пароль" : "Новый пароль"}</label>
        <PasswordInput id="cw-pw" value={pw} onChange={setPw} />
        <div className={`hint ${pw && pw.length < 8 ? "hint--bad" : ""}`}>{pw && pw.length < 8 ? "Нужно от 8 символов." : "Пароль уйдёт прямо на ONT — в DALACOM он не хранится. Все устройства подключатся заново."}</div>
        {err && <div className="err">{err}</div>}
        <button className="b" disabled={busy || !name.trim() || pw.length < 8 || pw.length > 63} onClick={save}>{busy ? "Отправляем на ONT…" : create ? "Создать сеть" : "Сохранить"}</button>
        {create && <button className="b b--ghost2" onClick={onClose}>Позже</button>}</>}
    </div></div>
  );
}

const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const addD = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** a bottom sheet in the style of the payment sheet */
function Sheet2({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  return <div className="sheet ps" onClick={onClose}><div className="sheet__p ps__p" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
    <i className="ps__grab" aria-hidden="true" />
    <button type="button" className="ps__x" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button>
    <h2 className="ps__h">{title}</h2>{children}</div></div>;
}

/** Hold (doc «Hold и Отключение», 10.12): 7–45 days, ≤ 45 per 365; now or from a date ≤ 30 days ahead; a reason;
 *  the line stays on 1 Mbit/s, 0 ₸; return any time, extend without moving the start */
function HoldSheet({ a, onClose, type }: { a: any; onClose: () => void; type?: "RETENTION" }) {
  const kz = useLang() === "kk";
  const h = a.hold ?? { state: "none", min: 7, max: 45, left: 45, perYear: 45, startAheadMax: 30, reasons: {} };
  const pre = a.paymentType === "prepaid";
  const today = a.today ?? new Date().toISOString().slice(0, 10);
  const opts = [7, 14, 21, 30, 45].filter((n) => n <= (h.max ?? 45));
  const [days, setDays] = useState(opts.includes(14) ? 14 : opts[0] ?? 7);
  const [reason, setReason] = useState("VACATION");
  const [later, setLater] = useState(false);
  const [start, setStart] = useState(addD(today, 1));
  const [ext, setExt] = useState<number>();
  const [open, setOpen] = useState<null | "start" | "reason">(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<string>();
  const go = async (path: string, body: any, ok: string) => { setBusy(true); setErr(undefined); try { await api("POST", `${D}/app/accounts/${a.id}/${path}`, body); setDone(ok); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const T = (ru: string, k: string) => (kz ? k : ru);
  const reasons: [string, string, string][] = [["VACATION", "Отпуск", "Демалыс"], ["REPAIR", "Ремонт", "Жөндеу"], ["RELOCATION", "Переезд", "Көшу"], ["OTHER", "Другое", "Басқа"]];
  if (done) return <Sheet2 title={T("Пауза (Hold)", "Үзіліс (Hold)")} onClose={onClose}><div className="fin"><div className="fin__ic"><Icon name="check" /></div><h2 translate="no">{done}</h2><button className="b" onClick={onClose}>Готово</button></div></Sheet2>;
  if (h.state !== "none") {
    const extOpts = [14, 21, 30, 45].filter((n) => n > h.days && n <= h.maxDays);
    return (
      <Sheet2 title={h.state === "scheduled" ? T("Пауза запланирована", "Үзіліс жоспарланды") : T("Интернет на паузе", "Интернет үзілісте")} onClose={onClose}>
        <div className="ps__row"><span>{T("Пауза", "Үзіліс")}</span><b translate="no">{dmy(h.from)} — {dmy(h.lastDay ?? addD(h.until, -1))}</b></div>
        <div className="ps__row"><span>{T("Интернет вернётся сам", "Интернет өзі қайтады")}</span><b translate="no">{dmy(h.until)}</b></div>
        <p className="muted" translate="no">{h.state === "scheduled" ? T(`До ${dmy(h.from)} интернет работает как обычно.`, `${dmy(h.from)} дейін интернет әдеттегідей жұмыс істейді.`)
          : pre ? T("Скорость 1 Мбит/с, абонплата 0 ₸. Оплаченные дни не сгорают — следующее списание сдвинуто на дни паузы; вернёте раньше — неиспользованные дни вернутся.", "Жылдамдық 1 Мбит/с, абонент төлемі 0 ₸. Төленген күндер жанбайды — келесі есептен шығару үзіліс күндеріне жылжыды; ертерек қайтарсаңыз, пайдаланылмаған күндер қайтады.")
          : T("Скорость 1 Мбит/с — мессенджеры, приложение и оплата работают. Дни паузы не войдут в счёт.", "Жылдамдық 1 Мбит/с — мессенджерлер, қосымша және төлем жұмыс істейді. Үзіліс күндері шотқа кірмейді.")}</p>
        {err && <div className="err">{err}</div>}
        {h.state === "scheduled" ? <button className="b ps__go b--ghost2" disabled={busy} onClick={() => go("hold/end", {}, T("Пауза отменена", "Үзіліс тоқтатылды"))}>{busy ? T("Отправляем…", "Жіберіп жатырмыз…") : T("Отменить паузу", "Үзілісті болдырмау")}</button>
          : h.canResume ? <>
            {h.canExtend && extOpts.length > 0 && <><div className="lbl">{T("Продлить паузу — всего дней", "Үзілісті ұзарту — барлық күн")}</div>
              <div className="ps__chips hold__d" role="radiogroup" aria-label={T("Продлить", "Ұзарту")}>{extOpts.map((n) => <button key={n} type="button" role="radio" aria-checked={ext === n} className={ext === n ? "on" : ""} onClick={() => setExt(ext === n ? undefined : n)}><span translate="no">{n} <small>{kz ? "күн" : "дн."}</small></span>{ext === n && <Icon name="check" />}</button>)}</div>
              {ext && <button className="b ps__go" disabled={busy} onClick={() => go("hold/extend", { days: ext }, T(`Пауза до ${dmy(addD(h.from, ext - 1))} включительно`, `Үзіліс ${dmy(addD(h.from, ext - 1))} қоса алғанда`))}><span translate="no">{T(`Продлить до ${dmy(addD(h.from, ext - 1))}`, `${dmy(addD(h.from, ext - 1))} дейін ұзарту`)}</span></button>}</>}
            <button className={`b ps__go ${ext ? "b--ghost2" : ""}`} disabled={busy} onClick={() => go("hold/end", {}, T("Возвращаем интернет — через минуту заработает", "Интернетті қайтарамыз — бір минуттан кейін жұмыс істейді"))}>{busy ? T("Отправляем…", "Жіберіп жатырмыз…") : T("Вернуть интернет сейчас", "Интернетті қазір қайтару")}</button></>
          : <div className="hint">{T("Сеть выполняет команду…", "Желі команданы орындап жатыр…")}</div>}
      </Sheet2>);
  }
  const from = later ? start : today;
  const until = addD(from, days), last = addD(until, -1);
  // 15.12 (макет пользователя): сумма-обещание сверху, срок — одна полоса, «Начало» и «Причина» — строки, ниже — что будет по датам
  const MON = kz ? ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"]
    : ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const dl = (d: string) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`;
  const range = from.slice(0, 7) === last.slice(0, 7) ? `${Number(from.slice(8, 10))}–${dl(last)}` : `${dl(from)} – ${dl(last)}`;
  const dword = (n: number) => kz ? "күн" : n % 10 === 1 && n % 100 !== 11 ? "день" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "дня" : "дней";
  const reasonName = (reasons.find(([k]) => k === reason) ?? reasons[0])[kz ? 2 : 1];
  return (
    <Sheet2 title={T("Пауза интернета", "Интернет үзілісі")} onClose={onClose}>
      {!h.available && h.reason ? <><p className="muted">{h.reason}</p><button className="b" onClick={onClose}>Понятно</button></> : <div className="hz">
        <div className="hz__promo"><span className="hz__pi" aria-hidden="true"><Icon name="pausec" /></span>
          <span><b>{T("0 ₸ за время паузы", "Үзіліс кезінде 0 ₸")}</b><small>{T("Скорость — 1 Мбит/с. Линия и роутер останутся за вами.", "Жылдамдық — 1 Мбит/с. Желі мен роутер сізде қалады.")}</small></span></div>
        <h3 className="hz__h">{T("Срок в днях", "Мерзімі, күн")}</h3>
        <div className="hz__seg" role="radiogroup" aria-label={T("Срок паузы в днях", "Үзіліс мерзімі, күн")}>
          {opts.map((n) => <button key={n} type="button" role="radio" aria-checked={days === n} className={days === n ? "on" : ""} onClick={() => setDays(n)}><span translate="no">{n}</span></button>)}</div>
        <div className="hz__rows">
          <div className="hz__dd">
            <button type="button" className="hz__row" aria-expanded={open === "start"} aria-haspopup="listbox" onClick={() => setOpen(open === "start" ? null : "start")}>
              <Icon name="calendar" /><span className="hz__k">{T("Начало", "Басталуы")}</span>
              <span className="hz__v" translate="no">{later ? dl(from) : `${T("Сегодня", "Бүгін")}, ${dl(today)}`}</span><Icon name="chev" /></button>
            {open === "start" && <><button type="button" className="hz__scrim" aria-label={T("Закрыть", "Жабу")} onClick={() => setOpen(null)} />
              <ul className="hz__menu" role="listbox" aria-label={T("Начало", "Басталуы")}>
                <li><button type="button" role="option" aria-selected={!later} className={!later ? "on" : ""} onClick={() => { setLater(false); setOpen(null); }}>{T("Сегодня", "Бүгін")}{!later && <Icon name="check" />}</button></li>
                <li><button type="button" role="option" aria-selected={later} className={later ? "on" : ""} onClick={() => setLater(true)}>{T("С другой даты", "Басқа күннен")}{later && <Icon name="check" />}</button></li>
                {later && <li className="hz__menu-date"><input className="in" type="date" aria-label={T("Дата начала паузы", "Үзілістің басталу күні")} value={start} min={addD(today, 1)} max={addD(today, h.startAheadMax ?? 30)} onChange={(e) => { if (e.target.value) { setStart(e.target.value); setOpen(null); } }} /></li>}
              </ul></>}
          </div>
          <div className="hz__dd">
            <button type="button" className="hz__row" aria-expanded={open === "reason"} aria-haspopup="listbox" onClick={() => setOpen(open === "reason" ? null : "reason")}>
              <Icon name="suitcase" /><span className="hz__k">{T("Причина", "Себебі")}</span><span className="hz__v">{reasonName}</span><Icon name="chev" /></button>
            {open === "reason" && <><button type="button" className="hz__scrim" aria-label={T("Закрыть", "Жабу")} onClick={() => setOpen(null)} />
              <ul className="hz__menu" role="listbox" aria-label={T("Причина", "Себебі")}>{reasons.map(([k, ru, kk]) =>
                <li key={k}><button type="button" role="option" aria-selected={reason === k} className={reason === k ? "on" : ""} onClick={() => { setReason(k); setOpen(null); }}>{kz ? kk : ru}{reason === k && <Icon name="check" />}</button></li>)}</ul></>}
          </div>
        </div>
        <div className="hz__plan">
          <ol className="hz__tl">
            <li><b translate="no">{range}</b><span>{T("Интернет на паузе", "Интернет үзілісте")}</span></li>
            <li><b translate="no">{dl(until)}</b><span>{T("Скорость восстановится автоматически", "Жылдамдық автоматты түрде қалпына келеді")}</span></li>
          </ol>
          <div className="hz__bill"><Icon name="calendar" />
            {pre ? <span><b>{T("Следующее списание", "Келесі есептен шығару")}</b>{a.next?.date
              ? <span className="hz__mv" translate="no"><s>{dl(a.next.date)}</s> → <em>{dl(addD(a.next.date, days))}</em></span>
              : <span className="hz__mv">{T("оплаченные дни сохранятся", "төленген күндер сақталады")}</span>}</span>
              : <span><b>{T("Счёт за месяц", "Айлық шот")}</b><span className="hz__mv"><em translate="no">{T(`${days} ${dword(days)} паузы не войдут в счёт`, `Үзілістің ${days} күні шотқа кірмейді`)}</em></span></span>}
          </div>
        </div>
        {h.left < (h.perYear ?? 45) && <div className="hint" translate="no">{T(`Пауза — не больше ${h.perYear} дней за год: осталось ${h.left} дн.`, `Үзіліс — жылына ${h.perYear} күннен аспайды: ${h.left} күн қалды.`)}</div>}
        {err && <div className="err">{err}</div>}
        <button className="b ps__go hz__go" disabled={busy} onClick={() => go("hold", { days, reason, ...(later ? { start } : {}), ...(type ? { type } : {}) }, later ? T(`Пауза запланирована с ${dmy(from)}`, `Үзіліс ${dmy(from)} бастап жоспарланды`) : T(`Пауза до ${dmy(last)} включительно`, `Үзіліс ${dmy(last)} қоса алғанда`))}>
          <span translate="no">{busy ? T("Отправляем…", "Жіберіп жатырмыз…") : T(`Поставить на паузу на ${days} ${dword(days)}`, `${days} күнге үзіліске қою`)}</span></button>
      </div>}
    </Sheet2>
  );
}

/** disconnection (doc S4): the pause offered first (FR-H-05), the reason, now or at the end of the paid period, a tick, the red button */
function OffSheet({ a, onClose, onHold }: { a: any; onClose: () => void; onHold: () => void }) {
  const kz = useLang() === "kk";
  const T = (ru: string, k: string) => (kz ? k : ru);
  const pre = a.paymentType === "prepaid";
  const offer = a.hold?.state === "none" && a.hold?.available;
  const [step, setStep] = useState<"keep" | "form">(offer ? "keep" : "form");
  const [why, setWhy] = useState<string>();
  const [when, setWhen] = useState<"now" | "periodEnd">(a.paidUntil ? "periodEnd" : "now");
  const [sure, setSure] = useState(false);
  const [pickWhy, setPickWhy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<any>();
  const reasons: [string, string][] = [["Переезжаю", "Көшемін"], ["Дорого", "Қымбат"], ["Плохо работает", "Нашар жұмыс істейді"], ["Ухожу к другому провайдеру", "Басқа провайдерге кетемін"], ["Другое", "Басқа"]];
  const date = when === "periodEnd" && a.paidUntil ? a.paidUntil : a.today;
  const off = async () => { setBusy(true); setErr(undefined); try { setDone(await api("POST", `${D}/app/accounts/${a.id}/disconnect`, { confirm: true, when, churnReason: why, retentionOffered: offer })); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  if (done) return <Sheet2 title={T("Отключить интернет", "Интернетті ажырату")} onClose={onClose}><div className="fin"><div className="fin__ic"><Icon name="check" /></div>
    <h2 translate="no">{done.scheduled ? T(`Интернет отключится ${dmy(done.effectiveDate)}`, `Интернет ${dmy(done.effectiveDate)} ажыратылады`) : T("Интернет отключён", "Интернет ажыратылды")}</h2>
    <p className="muted">{done.scheduled ? T("Оплаченный период используете полностью. Передумаете — отмените в «Мой интернет».", "Төленген кезеңді толық пайдаланасыз. Ойыңыз өзгерсе — «Менің интернетім» бөлімінде болдырмаңыз.")
      : T("ONT остаётся в квартире и работает на бесплатной скорости 1 Мбит/с, Wi-Fi сброшен на пароль с наклейки. Счета и оплата — в приложении.", "ONT пәтерде қалады және тегін 1 Мбит/с жылдамдықта жұмыс істейді, Wi-Fi жапсырмадағы құпия сөзге қайтарылды. Шоттар мен төлем — қосымшада.")}</p>
    <button className="b" onClick={onClose}>Готово</button></div></Sheet2>;
  if (step === "keep") return (
    <Sheet2 title={T("Может, лучше пауза?", "Мүмкін, үзіліс жақсырақ шығар?")} onClose={onClose}>
      <p className="muted" translate="no">{T(`Уезжаете или делаете ремонт — поставьте интернет на паузу до ${a.hold.max} дней. Он останется на 1 Мбит/с, абонплата 0 ₸, договор и Wi-Fi сохранятся. Вернуть можно в любой момент.`,
        `Кетсеңіз немесе жөндеу жасасаңыз — интернетті ${a.hold.max} күнге дейін үзіліске қойыңыз. Ол 1 Мбит/с жылдамдықта қалады, абонент төлемі 0 ₸, шарт пен Wi-Fi сақталады. Кез келген уақытта қайтаруға болады.`)}</p>
      <button className="b ps__go" onClick={onHold}><Icon name="clock" />{T("Поставить на паузу", "Үзіліске қою")}</button>
      <button className="b b--ghost2" onClick={() => setStep("form")}>{T("Нет, отключить", "Жоқ, ажырату")}</button>
    </Sheet2>);
  // 15.12 (макет пользователя): причина — строкой, «Когда отключить?» — две карточки-радио, что будет — одним блоком, красная кнопка
  const MON = kz ? ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"]
    : ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const dl = (d: string) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`;
  const isToday = date === a.today;
  const ontBack = (a.products ?? []).some((p: any) => p.ontReturn && !["terminated", "cancelled"].includes(p.status));
  const whyName = why ? (reasons.find(([ru]) => ru === why) ?? [why, why])[kz ? 1 : 0] : T("Выберите", "Таңдаңыз");
  return (
    <Sheet2 title={T("Отключить интернет", "Интернетті ажырату")} onClose={onClose}>
      <div className="oz">
        <p className="oz__acc" translate="no">{T(`Лицевой счёт ${a.id}`, `Дербес шот ${a.id}`)}</p>
        <div className="hz__rows">
          <div className="hz__dd">
            <button type="button" className="hz__row" aria-expanded={pickWhy} aria-haspopup="listbox" onClick={() => setPickWhy(!pickWhy)}>
              <Icon name="chat" /><span className="hz__k">{T("Причина", "Себебі")}</span><span className={`hz__v ${why ? "" : "oz__ph"}`}>{whyName}</span><Icon name="chev" /></button>
            {pickWhy && <><button type="button" className="hz__scrim" aria-label={T("Закрыть", "Жабу")} onClick={() => setPickWhy(false)} />
              <ul className="hz__menu" role="listbox" aria-label={T("Причина", "Себебі")}>{reasons.map(([ru, kk]) =>
                <li key={ru}><button type="button" role="option" aria-selected={why === ru} className={why === ru ? "on" : ""} onClick={() => { setWhy(ru); setPickWhy(false); }}>{kz ? kk : ru}{why === ru && <Icon name="check" />}</button></li>)}</ul></>}
          </div>
        </div>
        {pre && a.paidUntil && <>
          <h3 className="hz__h">{T("Когда отключить?", "Қашан ажырату керек?")}</h3>
          <div className="oz__when" role="radiogroup" aria-label={T("Когда отключить", "Қашан ажырату")}>
            <button type="button" role="radio" aria-checked={when === "periodEnd"} className={when === "periodEnd" ? "on" : ""} onClick={() => setWhen("periodEnd")}>
              <i aria-hidden="true" /><span><b translate="no">{dl(a.paidUntil)}</b><small>{T("В конце оплаченного периода", "Төленген кезең соңында")}</small></span></button>
            <button type="button" role="radio" aria-checked={when === "now"} className={when === "now" ? "on" : ""} onClick={() => setWhen("now")}>
              <i aria-hidden="true" /><span><b>{T("Сегодня", "Бүгін")}</b>{pre && <small>{T("Остаток аванса вернём", "Аванс қалдығын қайтарамыз")}</small>}</span></button>
          </div></>}
        <div className="oz__plan">
          <div className="oz__it"><Icon name="wifioff" /><span><b translate="no">{isToday ? T("Интернет отключится сегодня", "Интернет бүгін ажыратылады") : T(`${dl(date)} интернет отключится`, `${dl(date)} интернет ажыратылады`)}</b>
            {!pre && <small>{T("Придёт последний счёт — за дни до отключения.", "Соңғы шот келеді — ажыратылғанға дейінгі күндер үшін.")}</small>}</span></div>
          <div className="oz__it"><Icon name="routerc" />{ontBack
            ? <span><b>{T("Инсталлятор заберёт роутер", "Инсталлятор роутерді алып кетеді")}</b><small>{T("Время визита согласуем с вами.", "Келу уақытын сізбен келісеміз.")}</small></span>
            : <span><b>{T("Роутер остаётся в квартире", "Роутер пәтерде қалады")}</b><small>{T("Он перейдёт на бесплатные 1 Мбит/с, Wi-Fi сбросится на пароль с наклейки.", "Ол тегін 1 Мбит/с-қа ауысады, Wi-Fi жапсырмадағы құпия сөзге қайтарылады.")}</small></span>}</div>
        </div>
        <div className="oz__docs"><Icon name="bill" /><span><b>{T("Счета и платежи", "Шоттар мен төлемдер")}</b><small>{T("История останется в приложении.", "Тарих қосымшада қалады.")}</small></span></div>
        <label className="chk2"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /><i aria-hidden="true" /><span>{T("Понимаю, что интернет отключится", "Интернет ажыратылатынын түсінемін")}</span></label>
        {err && <div className="err">{err}</div>}
        <button className="b ps__go b--off oz__go" disabled={!sure || !why || busy} onClick={off}><span translate="no">{busy ? T("Отключаем…", "Ажыратып жатырмыз…") : isToday ? T("Отключить сегодня", "Бүгін ажырату") : T(`Отключить ${dl(date)}`, `${dl(date)} ажырату`)}</span></button>
        {!why && <div className="hint">{T("Выберите причину — так мы станем лучше.", "Себебін таңдаңыз — осылай біз жақсарамыз.")}</div>}
      </div>
    </Sheet2>
  );
}

/** QR tenant change (doc S5): the previous tenant answers — moved out / move the contract / I live here */
function TakeoverSheet({ a, t, onClose }: { a: any; t: any; onClose: () => void }) {
  const kz = useLang() === "kk";
  const T = (ru: string, k: string) => (kz ? k : ru);
  const [ans, setAns] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<string>();
  const opts: [string, string, string, string, string][] = [
    ["LEFT", "Я съехал — отключить", "Көштім — ажырату", "Договор по этому адресу закроется, ONT перейдёт новому жильцу.", "Осы мекенжайдағы шарт жабылады, ONT жаңа тұрғынға өтеді."],
    ["RELOCATE", "Перенести договор на новый адрес", "Шартты жаңа мекенжайға көшіру", "ONT здесь перейдёт новому жильцу, а DALACOM позвонит и подключит вас по новому адресу.", "Мұндағы ONT жаңа тұрғынға өтеді, ал DALACOM қоңырау шалып, сізді жаңа мекенжайда қосады."],
    ["LIVE_HERE", "Я здесь живу — отклонить", "Мен осында тұрамын — бас тарту", "Интернет продолжит работать. DALACOM решит вопрос по документам на квартиру.", "Интернет жұмысын жалғастырады. DALACOM мәселені пәтер құжаттары бойынша шешеді."]];
  const go = async () => { setBusy(true); setErr(undefined); try { await api("POST", `${D}/app/accounts/${a.id}/takeover/${t.id}`, { answer: ans }); setDone(ans); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  if (done) return <Sheet2 title={T("Смена жильца", "Тұрғынның ауысуы")} onClose={onClose}><div className="fin"><div className="fin__ic"><Icon name="check" /></div>
    <h2>{done === "LIVE_HERE" ? T("Интернет продолжает работать", "Интернет жұмысын жалғастырады") : T("Договор по этому адресу закрыт", "Осы мекенжайдағы шарт жабылды")}</h2>
    <p className="muted">{done === "LIVE_HERE" ? T("Мы свяжемся с вами, если понадобятся документы.", "Құжаттар қажет болса, сізбен хабарласамыз.") : done === "RELOCATE" ? T("DALACOM позвонит, чтобы подключить вас по новому адресу.", "DALACOM жаңа мекенжайда қосу үшін қоңырау шалады.") : T("Спасибо, что были с DALACOM.", "DALACOM-мен болғаныңызға рахмет.")}</p>
    <button className="b" onClick={onClose}>Готово</button></div></Sheet2>;
  return (
    <Sheet2 title={T("Новый жилец по вашему адресу", "Сіздің мекенжайыңызда жаңа тұрғын")} onClose={onClose}>
      <p className="muted" translate="no">{T(`Кто-то отсканировал ONT по адресу ${t.address ?? ""}${t.flat ? `, кв. ${t.flat}` : ""} и хочет подключить интернет. Ответьте до ${new Date(t.deadline).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} — без ответа договор по этому адресу отключится.`,
        `Біреу ${t.address ?? ""}${t.flat ? `, ${t.flat}-пәтер` : ""} мекенжайындағы ONT-ты сканерлеп, интернет қосқысы келеді. ${new Date(t.deadline).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} дейін жауап беріңіз — жауап болмаса, осы мекенжайдағы шарт ажыратылады.`)}</p>
      <div className="tko" role="radiogroup" aria-label={T("Ваш ответ", "Сіздің жауабыңыз")}>{opts.map(([k, ru, kk, nru, nkk]) => <button key={k} type="button" role="radio" aria-checked={ans === k} className={`tko__o ${ans === k ? "on" : ""}`} onClick={() => setAns(k)}><b>{kz ? kk : ru}</b><small>{kz ? nkk : nru}</small></button>)}</div>
      {err && <div className="err">{err}</div>}
      <button className={`b ps__go ${ans && ans !== "LIVE_HERE" ? "b--off" : ""}`} disabled={!ans || busy} onClick={go}>{busy ? T("Отправляем…", "Жіберіп жатырмыз…") : T("Ответить", "Жауап беру")}</button>
    </Sheet2>
  );
}

/** prepaid ↔ postpaid (D-06): only at zero debt; prepaid → postpaid at once, back — after paying the sum the server counts */
function ModelSheet({ a, to, onClose }: { a: any; to: "prepaid" | "postpaid"; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<any>();
  const go = async () => { setBusy(true); setErr(undefined); try { setDone(await api("POST", `${D}/app/accounts/${a.id}/payment-model`, { model: to })); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const kz = useLang() === "kk", T = (ru: string, kk: string) => (kz ? kk : ru);
  const title = to === "prepaid" ? T("Перейти на аванс", "Авансқа өту") : T("Перейти на постоплату", "Кейін төлеуге өту");
  if (done) {
    const q = done.quote;
    return <Sheet2 title={title} onClose={onClose}><div className="fin"><div className="fin__ic"><Icon name="check" /></div>
      <h2>{done.model === to ? (to === "prepaid" ? "Теперь у вас аванс" : "Теперь у вас постоплата") : "Заявка принята"}</h2>
      <p className="muted">{done.model === to ? (to === "postpaid" ? <>Оплаченные дни аванса доработают, остаток баланса учтём в первом счёте.</> : "Следующее списание — в конце оплаченного месяца.")
        : q ? <>Оплатите <b translate="no">{tgm(q.totalMinor)}</b> — дни этого месяца и месяц вперёд. После оплаты счёт перейдёт на аванс.</> : null}</p>
      <button className="b" onClick={onClose}>Готово</button></div></Sheet2>;
  }
  return (
    <Sheet2 title={title} onClose={onClose}>
      <ul className="ptl">{(to === "postpaid"
        ? [["calendar", T("Оплата после месяца", "Ай өткен соң төлем"), T("Месяц считается от дня перехода. Счёт придёт на следующий день, оплатить — за 9 дней.", "Ай ауысқан күннен бастап есептеледі. Шот келесі күні келеді, 9 күн ішінде төлеу керек.")],
           ["wallet", T("Остаток аванса", "Аванс қалдығы"), T("Оплаченные дни доработают, остаток баланса пойдёт в первый счёт.", "Төленген күндер аяғына дейін жұмыс істейді, баланс қалдығы алғашқы шотқа есептеледі.")]]
        : [["calendar", T("Оплата вперёд", "Алдын ала төлем"), T("Платите за месяц вперёд. Расчётный день — день оплаты.", "Бір ай алдын ала төлейсіз. Есеп күні — төлем күні.")],
           ["wallet", T("Первый платёж", "Алғашқы төлем"), T("Дни этого месяца и месяц вперёд. Сумму покажем после заявки.", "Осы айдың күндері және бір ай алдын ала. Соманы өтінімнен кейін көрсетеміз.")]]
      ).map(([ic, h, tx]) => <li key={ic}><span className="ptl__ic" aria-hidden="true"><Icon name={ic} /></span><span><b>{h}</b>{tx}</span></li>)}</ul>
      <p className="ptl__note"><Icon name="info" />{T("Сменить можно только без долга.", "Тек қарызсыз ауыстыруға болады.")}</p>
      {err && <div className="err">{err}</div>}
      <button className="b ps__go" disabled={busy} onClick={go}>{busy ? "Отправляем…" : title}</button>
    </Sheet2>
  );
}

function PaySheet({ a, onClose, needMinor }: { a: any; onClose: () => void; needMinor?: number }) {
  const pre = a.paymentType === "prepaid";
  const kz = useLang() === "kk";
  // one month of all services of the account (server: internet + SIM + ТВ+, the promotion counted) — the amount is never typed by hand
  const month = Number(a.monthMinor ?? a.products[0]?.price ?? 0) / 100;
  // prepaid: what the NEXT debit lacks (the services debited on that date vs the available balance) — not the whole month
  const need = pre ? (a.next?.shortMinor ?? Math.max(0, Math.round(month * 100) - a.balances.available)) / 100 : a.balances.outstanding / 100;
  const due = pre ? debitParts(a.next).filter((p) => p.date === a.next?.date) : [];
  const paid = pre ? debitParts(a.next).filter((p) => p.date && p.date > (a.next?.date ?? "")) : [];
  const sum = (v: number) => (Math.round(v * 100) % 100 ? v.toFixed(2).replace(".", ",") : String(Math.round(v)));
  // «Линия готова — оплатите первый месяц»: сумма приходит из баннера (сервер: prepayNeedMinor), пока у счёта ещё нет списаний
  const [amount, setAmount] = useState(sum(needMinor ? needMinor / 100 : need || month));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [key] = useState(uid);
  const [ok, setOk] = useState<string>();
  const pay = async () => {
    setBusy(true); setErr(undefined);
    try {
      const v = Number(amount.replace(",", "."));
      if (pre) await api("POST", `${TMF.prepay}/topupBalance`, { amount: { amount: v, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${a.id}` }, partyAccount: { id: a.id }, description: "Пополнение в приложении DALACOM (тестовый платёж)" }, key);
      else await api("POST", `${TMF.payment}/payment`, { account: { id: a.id }, totalAmount: { unit: "KZT", value: v }, correlatorId: `APP-${key.slice(0, 8).toUpperCase()}`, paymentMethod: { id: "PM-APP", name: "Kaspi (тест)", "@referredType": "PaymentMethod" }, description: "Оплата в приложении DALACOM (тестовый платёж)" }, key);
      setOk(pre ? `Баланс пополнен на ${tg(v)}` : `Платёж ${tg(v)} принят`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const val = Number(amount.replace(",", ".")) || 0;   // tiyn allowed: 2 899,50
  const amtRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  // «за 1 месяц» (the user, 10.12): the month price; «не хватает» / «по счёту» when it differs
  const chips: [number, string][] = [...(need > 0 && Math.abs(need - month) > 0.001 ? [[need, pre ? "не хватает" : "по счёту"] as [number, string]] : []), ...(month > 0 ? [[month, "за 1 месяц"] as [number, string]] : [])];
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="sheet ps" onClick={onClose}><div className="sheet__p ps__p" role="dialog" aria-modal="true" aria-labelledby="ps-h" onClick={(e) => e.stopPropagation()}>
      <i className="ps__grab" aria-hidden="true" />
      <button type="button" className="ps__x" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button>
      {ok ? <div className="fin"><div className="fin__ic"><Icon name="check" /></div><h2>{ok}</h2><p className="muted">Если был минимальный доступ — полный вернётся автоматически в течение минуты, как только денег хватит на месяц / просрочка будет погашена.</p><button className="b" onClick={onClose}>Готово</button></div> : <>
        <h2 id="ps-h" className="ps__h">{pre ? "Пополнить баланс" : "Оплата услуг"}</h2>
        {need > 0 && !pre && <p className="ps__need"><span>К оплате</span> <b translate="no">{tg(need)}</b></p>}
        {pre && a.next && due.length > 0 && <div className="ps__calc" translate="no">
          <div className="ps__calc-h">{a.next.waiting ? (kz ? "Қазір шегерілетіні" : "К списанию сейчас") : kz ? `${dayMonthKkLoc(a.next.date)} шегеріледі` : `Спишем ${dayMonth(a.next.date)}`}</div>
          {due.map((p) => <div key={p.name} className="ps__calc-r"><span>{p.name}{p.promo ? <small>{kz ? ` · акция −${p.promo.percentage}%, ${p.promo.months} айдың ${p.promo.month}-айы` : ` · акция −${p.promo.percentage}%, мес. ${p.promo.month} из ${p.promo.months}`}</small> : null}</span><b translate="no">{tgm(p.amountMinor)}</b></div>)}
          <div className="ps__calc-r"><span>{kz ? "Баланста" : "На балансе"}</span><b translate="no">− {tgm(a.next.availableMinor)}</b></div>
          <div className="ps__calc-r ps__calc-t"><span>{need > 0 ? (kz ? "Жетпейді" : "Не хватает") : (kz ? "Ақша жеткілікті" : "Денег хватает")}</span><b translate="no">{tgm(Math.round(need * 100))}</b></div>
          {paid.length > 0 && <p className="ps__calc-n">{kz ? `Төленген: ${paid.map((p) => `${p.name} — ${dayMonthKkDat(p.date!)} дейін`).join("; ")}.` : `Уже оплачено: ${paid.map((p) => `${p.name} — до ${dayMonth(p.date!)}`).join("; ")}.`}</p>}
        </div>}
        <div className="ps__amt">
          {editing
            ? <input ref={amtRef} className="ps__in" inputMode="numeric" aria-label={pre ? "Сумма пополнения" : "Сумма оплаты"} value={amount} autoFocus
                onChange={(e) => setAmount(e.target.value.replace(/[^\d,]/g, "").replace(/,(?=.*,)/g, "").replace(/(,\d{2}).*/, "$1").slice(0, 10))} onBlur={() => setEditing(false)} onKeyDown={(e) => e.key === "Enter" && setEditing(false)} />
            : <button type="button" className="ps__v" translate="no" onClick={() => setEditing(true)} aria-label={`${pre ? "Сумма пополнения" : "Сумма оплаты"}: ${tg(val)}. Изменить сумму`}>{tg(val)}</button>}
          <button type="button" className="ps__pen" aria-label="Изменить сумму" onClick={() => setEditing(true)}><Icon name="edit" /></button>
        </div>
        <div className="ps__chips">{chips.map(([x, label]) => { const on = Math.abs(val - x) < 0.001; return <button key={label} type="button" aria-pressed={on} className={on ? "on" : ""} onClick={() => { setAmount(sum(x)); setEditing(false); }}><span><span translate="no">{tg(x)}</span> <small>{label}</small></span>{on && <Icon name="check" />}</button>; })}</div>
        <div className="ps__row"><span>Способ оплаты</span><b translate="no">Kaspi</b></div>
        {err && <div className="err">{err}</div>}
        <button className="b ps__go" disabled={busy || !(val > 0)} onClick={pay}>{busy ? "Проводим…" : <>Перейти в Kaspi<Icon name="arrow" /></>}</button>
      </>}
    </div></div>
  );
}

if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch(() => undefined);
startI18n();
if (!/[?&]login=1/.test(location.search)) tell("open", "Открыл приложение DALACOM");
startSheetDrag();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
startGlass();
