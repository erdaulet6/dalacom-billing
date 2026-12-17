/**
 * The cabinet menu — the same for a subscriber and for a customer without a connection yet. Every item reads or writes
 * TM Forum resources of the signed-in customer only (the server checks it, appAuth.ts):
 *   Мои заказы — TMF622 ProductOrder · Мои адреса — TMF673 address + TMF645 check, kept in TMF629 Customer.characteristic
 *   Уведомления — TMF681 · Настройки уведомлений — TMF629 Customer.characteristic · Профиль — TMF632 Individual
 *   Написать в поддержку — TMF621 TroubleTicket · Документы — TMF651 Agreement (the public offer signed by the SMS code)
 */
import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "../icons.tsx";
import { api, D, dd, fmtPhone, TA, tgp } from "./shared.tsx";
import { qualify, whyNot } from "./connect.tsx";
import { OfferScreen } from "./offer.tsx";
import { Security } from "./identity.tsx";
import { keep, kept, LoadError, SkeletonBlock, SkeletonCard, SkeletonList } from "./skeleton.tsx";
import { lang, setLang, type Lang } from "./i18n.ts";

const ORDER_STATE: Record<string, string> = { acknowledged: "Принят", inProgress: "В работе", completed: "Выполнен", cancelled: "Отменён", failed: "Не выполнен", held: "Отложен", pending: "Ждёт" };
const TT_STATE: Record<string, string> = { acknowledged: "Принято", inProgress: "В работе", pending: "Ждём вас", held: "Отложено", resolved: "Решено", closed: "Закрыто", rejected: "Отклонено", cancelled: "Отменено" };
const TOPICS = ["Подключение", "Интернет не работает", "Оплата и счета", "Мобильная связь", "ТВ+", "Другое"];
const VERSION = "1.0.0";
/** the support line shown in the app (demo: the real number is being agreed) */
const SUPPORT_PHONE = "7799";

type Page = "orders" | "places" | "inbox" | "notify" | "profile" | "security" | "support" | "docs" | "call" | null;

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="sheet" onClick={onClose}>
      <div className="sheet__p pm-sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="pm-sheet__h"><h2>{title}</h2><button className="ib" onClick={onClose} aria-label="Закрыть"><Icon name="close" /></button></div>
        {children}
      </div>
    </div>
  );
}

export function ProfileMenu({ onLogout, onInbox, onConnect, tracker }: { onLogout: () => void; onInbox?: () => void; onConnect?: () => void; tracker?: ReactNode }) {
  const [me, setMe] = useState<any>(() => kept("me"));     // kept for the session: the menu and its pages never blank on a refresh
  const [meErr, setMeErr] = useState(false);
  const [page, setPage] = useState<Page>(null);
  const [l, setL] = useState<Lang>(lang());
  const load = () => api("GET", `${D}/app/me`).then((x) => { keep("me", x); setMe(x); setMeErr(false); }, () => setMeErr(true));
  /** a page that needs the profile: its silhouette until the first answer, a plain error with «Повторить» if there is none */
  const need = (node: () => ReactNode, skel: ReactNode = <SkeletonList count={3} lines={2} />) =>
    me ? node() : meErr ? <LoadError onRetry={load} /> : <SkeletonBlock label="Загружаем данные">{skel}</SkeletonBlock>;
  useEffect(() => { load(); const on = (e: Event) => setL((e as CustomEvent<Lang>).detail); addEventListener("dalacom:lang", on); return () => removeEventListener("dalacom:lang", on); }, []);
  const close = () => { setPage(null); load(); };
  const n = (x?: any[]) => (x?.length ? <span className="pm__n">{x.length}</span> : null);
  const item = (p: Page | (() => void), ic: string, label: string, extra?: ReactNode) => (
    <button className="pm__i" onClick={() => (typeof p === "function" ? p() : setPage(p))}><Icon name={ic} /><span className="pm__l">{label}</span>{extra}<Icon name="chev" /></button>
  );
  return (
    <>
      <nav className="pm" aria-label="Кабинет">
        <div className="pm__g">
          {item("orders", "order", "Мои заказы", tracker ? <span className="pm__tag">в работе</span> : n(me?.orders))}
          {item("places", "pin", "Мои адреса", n(me?.places))}
          {item(onInbox ?? "inbox", "bell", "Уведомления")}
          {item("notify", "edit", "Настройки уведомлений")}
          {item("profile", "users", "Профиль")}
          {item("security", "lock", "Вход и безопасность", me?.identity?.passkeys ? <span className="pm__hint">Face ID</span> : undefined)}
        </div>
        <div className="pm__g">
          <div className="pm__i pm__i--static"><Icon name="globe" /><span className="pm__l">Язык</span>
            <span className="pm__seg" translate="no" role="group" aria-label="Тіл / Язык">
              <button className={l === "kk" ? "on" : ""} aria-pressed={l === "kk"} onClick={() => setLang("kk")}>Қазақша</button>
              <button className={l === "ru" ? "on" : ""} aria-pressed={l === "ru"} onClick={() => setLang("ru")}>Русский</button></span></div>
          {item("support", "chat", "Написать в поддержку", me?.tickets?.some((t: any) => !["resolved", "closed", "cancelled", "rejected"].includes(t.status)) ? <span className="pm__tag">открыто</span> : <span className="pm__hint">онлайн</span>)}
          {item("call", "phone", "Позвонить", <span className="pm__hint">на связи 24/7</span>)}
          {item("docs", "docs", "Документы", n(me?.agreements))}
        </div>
        <button className="pm__out" onClick={onLogout}><span>Выйти из профиля</span><Icon name="logout" /></button>
        <div className="pm__ver">Версия приложения {VERSION}</div>
      </nav>
      {page === "orders" && <Sheet title="Мои заказы" onClose={close}>{tracker}{need(() => <Orders me={me} onConnect={onConnect} />)}</Sheet>}
      {page === "places" && <Sheet title="Мои адреса" onClose={close}>{need(() => <Places me={me} onSaved={load} onConnect={onConnect} />, <SkeletonList count={2} lines={1} />)}</Sheet>}
      {page === "inbox" && <Sheet title="Уведомления" onClose={close}><Empty icon="bolt" text="Уведомлений пока нет. Здесь появятся визит инсталлятора, оплата и ответы поддержки." /></Sheet>}
      {page === "notify" && <Sheet title="Настройки уведомлений" onClose={close}>{need(() => <NotifySettings me={me} onSaved={load} />, <SkeletonList count={3} lines={0} />)}</Sheet>}
      {page === "profile" && <Sheet title="Профиль" onClose={close}>{need(() => <Profile me={me} onSaved={() => { load(); }} />, <SkeletonCard lines={4} action />)}</Sheet>}
      {page === "support" && <Sheet title="Поддержка" onClose={close}>{need(() => <Support me={me} onSent={load} />, <SkeletonCard lines={3} action />)}</Sheet>}
      {page === "call" && <Sheet title="Позвонить" onClose={close}><Call /></Sheet>}
      {page === "docs" && <Sheet title="Документы" onClose={close}>{need(() => <Docs me={me} />, <SkeletonList count={2} lines={2} />)}</Sheet>}
      {page === "security" && <Sheet title="Вход и безопасность" onClose={close}><Security onPhoneChanged={load} /></Sheet>}
    </>
  );
}

function Empty({ icon, text, children }: { icon: string; text: string; children?: ReactNode }) {
  return <div className="pm-empty"><span className="pm-empty__ic"><Icon name={icon} /></span><p>{text}</p>{children}</div>;
}

/* TMF622: the orders of this customer, newest first */
function Orders({ me, onConnect }: { me: any; onConnect?: () => void }) {
  if (!me) return null;
  if (!me.orders.length) return me.accounts?.length
    ? <Empty icon="order" text="Ваше подключение оформлено до приложения, поэтому здесь его нет. Новые заказы появятся в этом списке.">{onConnect && <button className="b" onClick={onConnect}>Подключить ещё адрес</button>}</Empty>
    : <Empty icon="order" text="Заказов пока нет. Подключение оформляется за пару минут — выберите услуги и время визита.">{onConnect && <button className="b" onClick={onConnect}>Подключить интернет</button>}</Empty>;
  return <ul className="pm-list">{me.orders.map((o: any) => (
    <li key={o.id}><div className="pm-list__h"><b className="mono">{o.id}</b><span className={`pm-chip pm-chip--${o.state === "completed" ? "ok" : o.state === "cancelled" ? "off" : "wait"}`}>{ORDER_STATE[o.state] ?? o.state}</span></div>
      <div>{o.items.filter(Boolean).join(" + ")}</div>
      <div className="muted small">{[o.place, o.orderDate ? `оформлен ${dd(String(o.orderDate).slice(0, 10))}` : "", o.monthly != null ? `${tgp(Math.round(o.monthly * 100))}/мес` : ""].filter(Boolean).join(" · ")}</div></li>))}</ul>;
}

/* TMF673 + TMF645: saved places with the connection check; kept in TMF629 Customer.characteristic «savedPlaces» */
function Places({ me, onSaved, onConnect }: { me: any; onSaved: () => void; onConnect?: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<any[]>();
  const [checked, setChecked] = useState<Record<string, any>>({});
  const [err, setErr] = useState<string>();
  const places: any[] = me?.places ?? [];
  useEffect(() => { places.forEach((p) => { if (!checked[p.id]) qualify(p).then((v) => setChecked((m) => ({ ...m, [p.id]: v })), () => undefined); }); }, [places.map((p) => p.id).join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (q.trim().length < 2) { setFound(undefined); return; }
    const t = setTimeout(async () => { const v = await api("POST", TA.validate, { provideAlternative: true, submittedGeographicAddress: { name: q } }); setFound(v.validGeographicAddress ? [v.validGeographicAddress] : v.alternateGeographicAddress ?? []); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const save = async (list: any[]) => {
    setErr(undefined);
    try { await patchCustomer(me, [{ name: "savedPlaces", valueType: "array", value: list.map((p) => ({ id: p.id, name: p.name })) }]); onSaved(); } catch (x: any) { setErr(x.message); }
  };
  return (
    <div className="stack">
      {places.length ? <ul className="pm-list">{places.map((p) => { const v = checked[p.id]; const u = v && !v.available ? whyNot(v.verdict) : null; return (
        <li key={p.id}><div className="pm-list__h"><b>{p.name.replace(/^Маншук,\s*/, "")}</b><button className="lnk" onClick={() => save(places.filter((x) => x.id !== p.id))}>убрать</button></div>
          <div className={v ? (v.available ? "ok small" : "muted small") : "muted small"}>{!v ? "проверяем сеть…" : v.available ? `Можно подключить${v.ont ? " — ONT уже стоит, быстрое подключение" : ""}` : u!.title}</div>
          {v?.available && onConnect && <button className="b b--sm" onClick={onConnect}>Подключить по этому адресу</button>}</li>); })}</ul>
        : <Empty icon="pin" text="Сохраните адрес дома — сразу увидите, можно ли подключить интернет." />}
      <label className="lbl" htmlFor="pm-addr">Добавить адрес</label>
      <div className="search"><Icon name="search" /><input id="pm-addr" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Улица и дом, например: Целинная 11" /></div>
      {found?.length === 0 && <div className="muted small">Адрес не найден в цифровой карте села</div>}
      {found?.filter((a) => !places.some((p) => p.id === a.id)).map((a) => <button key={a.id} className="opt" onClick={() => { setQ(""); save([...places, a]); }}><b>{a.name}</b><span className="muted">сохранить</span></button>)}
      {err && <div className="err">{err}</div>}
    </div>
  );
}

/** PATCH TMF629 Customer.characteristic of the signed-in customer (the server allows only this and contactMedium) */
async function patchCustomer(me: any, characteristic: any[]) {
  const cur = await api("GET", `${D}/app/me`);
  const keep = (cur.customerCharacteristic ?? []).filter((c: any) => !characteristic.some((x) => x.name === c.name));
  return api("PATCH", `${TA.customer}/${me.profile.customerId}`, { characteristic: [...keep, ...characteristic] });
}

/* notification preferences: TMF629 Customer.characteristic «notificationPreferences» */
function NotifySettings({ me, onSaved }: { me: any; onSaved: () => void }) {
  const [p, setP] = useState<any>(me?.notificationPreferences ?? { sms: true, push: true, news: false });
  const [err, setErr] = useState<string>();
  const flip = async (k: string) => {
    const next = { ...p, [k]: !p[k] }; setP(next); setErr(undefined);
    try { await patchCustomer(me, [{ name: "notificationPreferences", valueType: "object", value: next }]); onSaved(); } catch (x: any) { setErr(x.message); setP(p); }
  };
  const row = (k: string, t: string, s: string, locked?: boolean) => (
    <label className={`pm-sw ${locked ? "pm-sw--lock" : ""}`}><span><b>{t}</b><small>{s}</small></span>
      <input type="checkbox" role="switch" checked={!!p[k] || !!locked} disabled={locked} onChange={() => flip(k)} /><i aria-hidden="true" /></label>
  );
  return (
    <div className="stack">
      {row("sms", "SMS", "Счета, срок оплаты, доступ к интернету")}
      {row("push", "Уведомления в приложении", "Визит инсталлятора, оплата, ответы поддержки")}
      {row("news", "Новости и акции DALACOM", "Новые услуги и предложения")}
      {row("security", "Коды входа и безопасность", "Приходят всегда — их нельзя отключить", true)}
      {err && <div className="err">{err}</div>}
    </div>
  );
}

/* TMF632 Individual: name and e-mail; the phone is the sign-in and stays */
function Profile({ me, onSaved }: { me: any; onSaved: () => void }) {
  const [given, setGiven] = useState(me?.profile?.givenName ?? "");
  const [family, setFamily] = useState(me?.profile?.familyName ?? "");
  const [email, setEmail] = useState(me?.profile?.email ?? "");
  const [msg, setMsg] = useState<string>();
  const [err, setErr] = useState<string>();
  if (!me?.profile?.individualId) return <div className="muted">Профиль появится после регистрации.</div>;
  const save = async (e: any) => {
    e.preventDefault(); setErr(undefined); setMsg(undefined);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setErr("Проверьте e-mail"); return; }
    const contactMedium = [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: me.phone } },
      ...(email ? [{ mediumType: "email", characteristic: { contactType: "email", emailAddress: email.trim() } }] : [])];
    try { await api("PATCH", `${TA.individual}/${me.profile.individualId}`, { givenName: given.trim(), familyName: family.trim(), fullName: `${given.trim()} ${family.trim()}`, contactMedium }); setMsg("Сохранено"); onSaved(); }
    catch (x: any) { setErr(x.message); }
  };
  return (
    <form className="stack" onSubmit={save}>
      <label className="lbl" htmlFor="pf-g">Имя</label><input id="pf-g" className="in" value={given} onChange={(e) => setGiven(e.target.value)} />
      <label className="lbl" htmlFor="pf-f">Фамилия</label><input id="pf-f" className="in" value={family} onChange={(e) => setFamily(e.target.value)} />
      <label className="lbl" htmlFor="pf-e">E-mail</label><input id="pf-e" className="in" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="для чеков и договоров" />
      <label className="lbl">Телефон входа</label><div className="in in--ro" translate="no">{fmtPhone(me.phone)}</div>
      <div className="muted small">Номер телефона — это ваш вход в DALACOM. Сменить его можно через поддержку.</div>
      {err && <div className="err">{err}</div>}{msg && <div className="ok small">{msg}</div>}
      <button className="b" disabled={given.trim().length < 2 || family.trim().length < 2}>Сохранить</button>
    </form>
  );
}

/* TMF621 TroubleTicket: a request on behalf of the signed-in customer, and the history with statuses */
function Support({ me, onSent }: { me: any; onSent: () => void }) {
  const [topic, setTopic] = useState(TOPICS[0]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [sent, setSent] = useState<string>();
  if (!me?.profile) return null;
  const send = async (e: any) => {
    e.preventDefault(); setBusy(true); setErr(undefined);
    try {
      const t = await api("POST", "/tmf-api/troubleTicket/v4/troubleTicket", { name: topic, description: text.trim(), severity: "minor", priority: "medium", ticketType: topic,
        channel: { id: "APP", name: "Приложение DALACOM" }, relatedParty: [{ id: me.profile.customerId, role: "Customer", "@referredType": "Customer" }] });
      setSent(t.id); setText(""); onSent();
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <form className="stack" onSubmit={send}>
        <label className="lbl" htmlFor="tt-topic">Тема</label>
        <select id="tt-topic" className="in" value={topic} onChange={(e) => setTopic(e.target.value)}>{TOPICS.map((t) => <option key={t}>{t}</option>)}</select>
        <label className="lbl" htmlFor="tt-text">Сообщение</label>
        <textarea id="tt-text" className="in in--area" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Опишите вопрос — ответим в приложении" />
        {err && <div className="err">{err}</div>}
        {sent && <div className="ok small">{`Обращение ${sent} принято. Ответ придёт в приложение.`}</div>}
        <button className="b" disabled={busy || text.trim().length < 5}>{busy ? "Отправляем…" : "Отправить"}</button>
      </form>
      {me.tickets.length > 0 && <><div className="lbl">Мои обращения</div><ul className="pm-list">{me.tickets.map((t: any) => (
        <li key={t.id}><div className="pm-list__h"><b>{t.name ?? t.ticketType}</b><span className={`pm-chip pm-chip--${["resolved", "closed"].includes(t.status) ? "ok" : "wait"}`}>{TT_STATE[t.status] ?? t.status}</span></div>
          <div className="small">{t.description}</div>
          {(t.replies ?? []).map((r: any, i: number) => <div key={i} className="pm-reply"><b>{r.author}</b><span>{r.text}</span></div>)}
          <div className="muted small"><span className="mono">{t.id}</span>{t.creationDate ? ` · ${dd(String(t.creationDate).slice(0, 10))}` : ""}</div></li>))}</ul></>}
    </div>
  );
}

function Call() {
  return <div className="stack">
    <a className="b" href={`tel:${SUPPORT_PHONE}`}><Icon name="phone" />{`Позвонить ${SUPPORT_PHONE}`}</a>
    <div className="muted small">Демо: номер контакт-центра DALACOM уточняется. Звонок бесплатный, на связи 24/7.</div>
  </div>;
}

/* TMF651 Agreement: contracts the customer signed (by the SMS code) and the public offer itself */
function Docs({ me }: { me: any }) {
  const [offer, setOffer] = useState(false);
  if (!me) return null;
  return <div className="stack">
    {me.agreements.length ? <ul className="pm-list">{me.agreements.map((a: any) => (
      <li key={a.id}><div className="pm-list__h"><b>{a.name}</b><span className="pm-chip pm-chip--ok">{a.status === "validated" ? "подписан" : a.status}</span></div>
        <div className="small">{a.items.filter(Boolean).join(" + ")}</div>
        <div className="muted small"><span className="mono">{a.id}</span>{a.documentNumber ? ` · заказ ${a.documentNumber}` : ""}{a.initialDate ? ` · ${dd(String(a.initialDate).slice(0, 10))}` : ""}</div></li>))}</ul>
      : <Empty icon="docs" text={me.accounts?.length ? "Ваш договор оформлен до приложения — его копию выдаст поддержка. Новые договоры появятся здесь." : "Подписанных договоров пока нет. Договор-оферта подписывается SMS-кодом при оформлении подключения."} />}
    <button type="button" className="pm-doc" onClick={() => setOffer(true)}><Icon name="docs" /><span>Договор-оферта DALACOM</span><Icon name="arrow" /></button>
    {offer && <OfferScreen onClose={() => setOffer(false)} />}
  </div>;
}
