/**
 * Installer app with the WFM of the tech module (WFM_MODE=tech). Business package: role «Инсталлятор» — tabs «Мой день · Материалы ·
 * Профиль»; actions of the WFM brief: «Начать смену» (geo), «Не выйду», «Не могу продолжить», статус «На смене / В командировке», «Заберите роутер на складе», «Выехал»,
 * «Начать работу» (geo — отметка у адреса), «Передать заявку», «Сканировать», «Фото», «Подпись абонента», «Списать материалы», «Монтаж готов», «Исправил — повторить тест»,
 * «Не могу исправить», «Выполнено» (only with all the data of the kind of work and OSS «услуга работает»), «Не выполнено»,
 * «Абонента нет», «Нужна информация». Every step goes to WFM through billing (/dalacom/v1/app/installers/:id/…); what is
 * required to close a job comes from WFM (the catalog of works), not from here.
 */
import { useEffect, useRef, useState } from "react";
import { Emblem, Icon } from "../icons.tsx";
import { LangSwitch, useLang } from "./lang.tsx";
import { api, D, goHome, initials, speedOf } from "./shared.tsx";
import { MiniMap } from "./installer.tsx";
import { Scanner } from "./scanner.tsx";
import { say } from "./notices.tsx";
import { CodeWait, mmss, useCountdown, waitOf } from "./countdown.tsx";

/** QR на наклейке ONT: «DALACOM:ONT:DAL-ONT-016», ссылка с серийным номером или сам номер — берём серийный номер */
const serialOf = (t: string) => { const s = String(t).trim(); const m = /(?:ONT[:/=])([A-Za-z0-9-]+)\s*$/.exec(s) ?? /[?&](?:sn|serial)=([^&#]+)/i.exec(s); return (m ? decodeURIComponent(m[1]) : s).toUpperCase(); };
import { DayHero, EmptyDayArt, type DayStatus } from "./dayhero.tsx";

type Tab = "day" | "done" | "mat" | "me";
/** an action of the installer; null = refused, the reason is already shown (or given to onErr — a field shows it at its own place) */
export type Post = (p: string, b?: any, onErr?: (text: string) => void) => Promise<any>;
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Almaty" }) : "");
const dmy = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Asia/Almaty" }) : "");
/** YYYY-MM-DD (a day of an absence period) → 12.12 */
const ddm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
/** the browser's geolocation (null when refused or unavailable — WFM marks the stage «без геолокации» then) */
const geo = () => new Promise<{ lat: number; lon: number; accuracyM: number } | null>((res) => {
  if (!navigator.geolocation) return res(null);
  navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }), () => res(null), { timeout: 6000, maximumAge: 60000 });
});
/** a photo from the camera, made smaller on the phone (≤ 1280 px, JPEG) before it is sent */
const shrink = (f: File) => new Promise<string>((res, rej) => {
  const img = new Image();
  img.onload = () => {
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    res(c.toDataURL("image/jpeg", 0.8)); URL.revokeObjectURL(img.src);
  };
  img.onerror = () => rej(new Error("Не удалось прочитать фото"));
  img.src = URL.createObjectURL(f);
});
const STATE: Record<string, [string, string]> = { acknowledged: ["Назначен", "new"], pending: ["Ожидает", "acc"], held: ["Отложен", "acc"], inProgress: ["В работе", "go"], completed: ["Выполнен", "done"], failed: ["Не выполнен", "acc"], cancelled: ["Отменён", "acc"] };

export function WfmInstallerApp({ d, id, onReload, onLogout, who }: { d: any; id: string; onReload: () => Promise<void> | void; onLogout?: () => void; who?: React.ReactNode }) {
  const [tab, setTab] = useState<Tab>("day");
  const [open, setOpen] = useState<string | null>(null);
  const kzL = useLang() === "kk";
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<null | "wont" | "cant">(null);
  // the answer to a press is a notification, not a line on the page: such a line stayed on every tab until the next press (25.12.2026)
  const post: Post = async (path, body = {}, onErr) => {
    setBusy(true);
    try { const r = await api("POST", `${D}/app/installers/${id}${path}`, body); say(r?.message); await onReload(); return r; }
    catch (e: any) { if (onErr) onErr(e.message); else say(e.message, { bad: true }); return null; } finally { setBusy(false); }
  };
  const jobs = d.jobs as any[];
  // the newest assigned job first (14.12, the user): a job that just came in is seen without scrolling
  const active = jobs.filter((j) => !["completed", "cancelled", "failed"].includes(j.state)).sort((a, b) => String(b.created ?? "").localeCompare(String(a.created ?? "")));
  // 15.12 (пользователь): выполненные — не в «Нарядах на сегодня», а отдельным свёрнутым блоком «Выполненные», новые сверху
  const done = jobs.filter((j) => ["completed", "failed"].includes(j.state)).sort((a, b) => String(b.created ?? "").localeCompare(String(a.created ?? "")));
  const job = open ? jobs.find((j) => j.id === open) : null;
  const row = (j: any) => { const [label, cls] = STATE[j.state] ?? [j.state, "acc"];
    return <li key={j.id}><button type="button" className="jrow" onClick={() => { setOpen(j.id); }}>
      <Icon name="pin" /><span className="jrow__t"><b>{j.address ?? j.wfm?.address?.name ?? "Адрес уточняется"}</b><span>{j.wfm?.spec?.name ?? "Наряд"}</span>
        <small><span translate="no">{j.id}</span>{j.slot?.startDateTime ? <> · {dmy(j.slot.startDateTime)} {String(j.slot.startDateTime).slice(11, 16)}–{String(j.slot.endDateTime ?? "").slice(11, 16)}</> : null}</small></span>
      <span className={`chip2 chip2--${cls}`}>{label}</span><Icon name="chev" /></button></li>; };
  // a running service check changes by time on WFM's side: ask again until it is over
  const running = jobs.some((j) => j.test?.state === "running" || j.wfm?.characteristic?.service_check?.state === "checking");
  useEffect(() => { if (!running) return; const k = setInterval(() => { void onReload(); }, 1500); return () => clearInterval(k); }, [running, onReload]);
  const i = d.installer, sh = d.shift ?? {};
  // shift start (management decision 13.12): autostart on the installer's first DELIBERATE open of the app inside his shift —
  // the app is on screen and in focus. A background refresh (hidden tab, screen off, prefetch) is not a start. The no-show
  // control after 15 minutes and the lead's confirmation (WFM №19) stay as they are.
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current || !sh.start || sh.started || sh.off) return;
    const inShift = () => { const t = Date.now(); return t >= Date.parse(sh.start) && !(sh.end && t >= Date.parse(sh.end)); };
    if (!inShift()) return;
    const go = () => {
      if (auto.current || document.visibilityState !== "visible" || !document.hasFocus() || !inShift()) return;
      auto.current = true; off();
      void (async () => { const g = await geo(); await api("POST", `${D}/app/installers/${id}/shift`, { action: "start", trigger: "app_open", lat: g?.lat ?? null, lon: g?.lon ?? null }).catch(() => undefined); await onReload(); })();
    };
    const off = () => { document.removeEventListener("visibilitychange", go); removeEventListener("focus", go); removeEventListener("pointerdown", go); };
    document.addEventListener("visibilitychange", go); addEventListener("focus", go); addEventListener("pointerdown", go);
    go();
    return off;
  }, [sh.start, sh.end, sh.started, sh.off, id, onReload]);
  // the logo in the bar: back to «Мой день» (an open work order closes)
  useEffect(() => { const home = () => { setTab("day"); setOpen(null); }; addEventListener("dalacom:home", home); return () => removeEventListener("dalacom:home", home); }, []);
  const lang = useLang();
  const [reloading, setReloading] = useState(false);
  // «12 декабря» / «12 желтоқсан» (browsers do not all know the Kazakh month names — they are spelt here)
  const KK_MONTHS = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];
  const almaty = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Almaty" }));
  const longDate = lang === "kk" ? `${almaty.getDate()} ${KK_MONTHS[almaty.getMonth()]}` : almaty.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
  // the status under the shift — what WFM knows now (not a switch: the installer is on shift unless the lead or a request took him off)
  const now = Date.now();
  const dayStatus: DayStatus = sh.off?.type === "business_trip" ? { tone: "trip", text: "В командировке" }
    : sh.off ? { tone: "off", text: "Снят с линии" }
    : !sh.start ? { tone: "idle", text: "Сегодня смены нет" }
    : now < Date.parse(sh.start) ? { tone: "idle", text: lang === "kk" ? `Ауысым ${hm(sh.start)}-тен` : `Смена с ${hm(sh.start)}` }
    : sh.end && now >= Date.parse(sh.end) ? { tone: "idle", text: "Смена закончилась" }
    : { tone: "on", text: "На смене" };
  return (
    <div className="screen ins">
      <div className="ins__bar"><a className="brand brand--light ins__brand" href="/app/" onClick={goHome} aria-label="DALACOM — Мой день"><Emblem className="brand__g" /><span><b>DALACOM</b><small className="ins__app">Монтаж</small></span></a><span className="grow" /><LangSwitch light /></div>
      {tab === "day" && !job && <DayHero name={i.name} date={longDate} shift={sh.start && !sh.off ? `${hm(sh.start)}–${hm(sh.end)}` : null} status={dayStatus} />}
      <div className={`ins__body ${tab === "day" && !job ? "ins__body--sheet" : ""}`} style={{ paddingBottom: 96 }}>
        {tab === "day" && !job && <>
          <i className="dh__grab" aria-hidden="true" />
          <div className="dh__hrow"><h2 className="dh__h">Наряды на сегодня</h2><span className={`dh__n ${active.length ? "dh__n--on" : ""}`} aria-label={`Нарядов: ${active.length}`}>{active.length}</span></div>
          {who}
          {/* set by the field service lead (an absence, a business trip) or by «Сообщить об отсутствии» / «Не могу продолжить» */}
          {(sh.off || sh.request?.state === "pending") && <div className="wst"><div className="wst__sh">
            {sh.off?.type === "business_trip" ? <span><b>В командировке</b>{sh.off.until ? <> до {dmy(sh.off.until)}</> : null} — новые заявки вам не назначаются, ваши переданы другим.</span>
              : sh.off ? <span><b>Вы сняты с линии</b>{sh.off.until ? <> до {hm(sh.off.until)}</> : null} — работы переданы другим.</span>
              : <span>Заявка об отсутствии{sh.request?.day ? <> ({ddm(sh.request.day)}{sh.request.date_to && sh.request.date_to !== sh.request.day ? <>–{ddm(sh.request.date_to)}</> : null})</> : null} ждёт подтверждения руководителя полевой службы.</span>}
          </div></div>}
          {!active.length && !done.length && <div className="dh__empty"><EmptyDayArt /><b>Пока нет нарядов</b>
            <button type="button" className="dh__ref" disabled={reloading} onClick={async () => { setReloading(true); try { await onReload(); } finally { setReloading(false); } }}><Icon name="reset" />Обновить</button></div>}
          {active.length > 0 && <ul className="jl">{active.map(row)}</ul>}
          {!active.length && done.length > 0 && <p className="jl__all">{kzL ? "Ашық нарядтар жоқ — орындалғандары «Орындалды» бөлімінде." : "Открытых нарядов нет — выполненные во вкладке «Выполнено»."}</p>}
          {!sh.off && (sh.request?.state !== "pending" || sh.started) && <div className="jx dh__rows">
            {sh.request?.state !== "pending" && <button type="button" className="jx__r" disabled={busy} onClick={() => setSheet("wont")}><Icon name="calendar" /><span><b>Сообщить об отсутствии</b><small>Укажите причину и период отсутствия</small></span><Icon name="chev" /></button>}
            {sh.started && <button type="button" className="jx__r" disabled={busy} onClick={() => setSheet("cant")}><Icon name="alert" /><span><b>Не могу продолжить</b><small>Работы дня перейдут другим инсталляторам</small></span><Icon name="chev" /></button>}
          </div>}
        </>}
        {tab === "day" && job && <WfmJob j={job} busy={busy} post={post} onBack={() => setOpen(null)} />}
        {/* 15.12 (пользователь): выполненные наряды — своя вкладка внизу, не в «Моём дне» */}
        {tab === "done" && job && <WfmJob j={job} busy={busy} post={post} onBack={() => setOpen(null)} />}
        {tab === "done" && !job && <>
          <h1 className="ins__h">{kzL ? "Орындалды" : "Выполнено"}</h1>
          {done.length ? <ul className="jl">{done.map(row)}</ul>
            : <div className="dh__empty"><EmptyDayArt /><b>{kzL ? "Орындалған нарядтар әзірге жоқ" : "Выполненных нарядов пока нет"}</b></div>}
        </>}
        {tab === "mat" && <Materials m={d.materials} busy={busy} post={post} id={id} onReload={onReload} />}
        {tab === "me" && <div className="card" style={{ padding: 16 }}>
          <div className="inst__row"><span className="ava">{initials(i.name)}</span><div className="grow"><b translate="no">{i.name}</b><span className="muted small">Инсталлятор DALACOM</span></div></div>
          <dl className="jd__rows jd__rows--sm"><div><dt>Табельный номер</dt><dd translate="no">{i.id}</dd></div><div><dt>Рабочий телефон</dt><dd translate="no">{i.phone ?? "—"}</dd></div>
            <div><dt>Выполнено нарядов</dt><dd>{done.filter((j) => j.state === "completed").length}</dd></div></dl>
          {onLogout && <button type="button" className="pf2__out" onClick={onLogout}><Icon name="logout" />Выйти из приложения</button>}
        </div>}
      </div>
      <nav className="tabbar" style={{ gridTemplateColumns: "repeat(4, 1fr)" }} aria-label="Разделы">
        {([["day", kzL ? "Менің күнім" : "Мой день", "calendar"], ["done", kzL ? "Орындалды" : "Выполнено", "clipcheck"], ["mat", kzL ? "Материалдар" : "Материалы", "box"], ["me", kzL ? "Профиль" : "Профиль", "user"]] as [Tab, string, string][]).map(([k, l, ic]) =>
          <button key={k} type="button" className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined} onClick={() => { setTab(k); setOpen(null); }}><Icon name={ic} />{l}{k === "mat" && d.materials?.pending_issues > 0 && <span style={{ position: "absolute", top: 2, left: "calc(50% + 6px)", minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: "var(--danger, #E5484D)", color: "#fff", fontSize: 11, fontWeight: 700, lineHeight: "18px", boxShadow: "0 0 0 2px #fff" }} aria-label={`Ждут подтверждения: ${d.materials.pending_issues}`}>{d.materials.pending_issues}</span>}</button>)}
      </nav>
      {sheet && <ShiftSheet kind={sheet} busy={busy} onClose={() => setSheet(null)} onSend={async (b) => { const r = await post("/shift", b); if (r) setSheet(null); }} />}
    </div>
  );
}

/** «Сообщить об отсутствии» (type, period and reason; the lead confirms) / «Не могу продолжить» (reason; the jobs of the day go to others) */
function ShiftSheet({ kind, busy, onClose, onSend }: { kind: "wont" | "cant"; busy: boolean; onClose: () => void; onSend: (b: any) => void }) {
  const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
  const [type, setType] = useState("");
  const [reason, setReason] = useState("");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const badPeriod = !from || !to || from < today || to < from;
  return (
    <div className="sheet" onClick={onClose}><div className="sheet__p" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={kind === "wont" ? "Сообщить об отсутствии" : "Не могу продолжить"}>
      <h2>{kind === "wont" ? "Сообщить об отсутствии" : "Не могу продолжить"}</h2>
      <div className="hint">{kind === "wont" ? "Руководитель полевой службы подтвердит — система передаст ваши работы на эти дни другим инсталляторам." : "Текущая работа будет отложена, она и остальные работы дня перейдут другим инсталляторам."}</div>
      {kind === "wont" && <div className="reasons">{[["sick", "Больничный"], ["vacation", "Отпуск"], ["training", "Обучение"]].map(([k, l]) =>
        <label key={k} className={`reason ${type === k ? "on" : ""}`}><input type="radio" name="t" checked={type === k} onChange={() => setType(k)} />{l}</label>)}</div>}
      {kind === "wont" && <div className="abs__per">
        <label><span>С</span><input className="in" type="date" min={today} value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
        <label><span>По</span><input className="in" type="date" min={from || today} value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>}
      <textarea className="in in--ta" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Причина" />
      <button className="b" disabled={busy || !reason.trim() || (kind === "wont" && (!type || badPeriod))} onClick={() => onSend(kind === "wont" ? { action: "wont_come", type, reason, from, to } : { action: "cant_continue", reason })}>Отправить</button>
      <button className="b b--ghost2" onClick={onClose}>Отмена</button>
    </div></div>
  );
}

/** a job: the stages, the data WFM requires to close it, the service check, the close */
function WfmJob({ j, busy, post, onBack }: { j: any; busy: boolean; post: (p: string, b?: any) => Promise<any>; onBack: () => void }) {
  const v = j.wfm ?? {};
  const ch = v.characteristic ?? {};
  const st = ch.stages ?? {};
  const req: any[] = v.required ?? [];
  const sc = ch.service_check;
  const kz = useLang() === "kk";
  const [why, setWhy] = useState<string | null>(null);
  const [prob, setProb] = useState<null | "no_client" | "fail" | "need_info" | "transfer">(null);
  const open = !["completed", "cancelled", "failed"].includes(j.state);
  const act = (b: any) => post(`/jobs/${j.id}/act`, b);
  // назначение автоматическое — «Принять» нет; роутер со склада → одна кнопка «Начать работу» (пользователь, 14.12: вместо «Выехал» + «Начать работу»).
  // Сервер получает те же два шага WFM подряд — «в пути», затем «начал работу» с геоотметкой у адреса; история наряда прежняя.
  const pick = v.pickup;
  const stepBtn = pick || st.started ? null : ["Начать работу", "play", async () => {
    const g = await geo();
    if (!st.enroute && !st.onsite) await post(`/jobs/${j.id}/stage`, { stage: "enRoute", ...(g ?? {}) });
    await act({ action: "start", lat: g?.lat ?? null, lon: g?.lon ?? null, accuracy_m: g?.accuracyM ?? null });
  }];
  const need = req.filter((r) => r.key !== "service_ok");
  const allIn = need.every((r) => r.done);
  const house = j.addressId ?? null;
  const phone = j.customer?.phone ? String(j.customer.phone).replace(/\s/g, "") : null;
  const [label, cls] = STATE[j.state] ?? [j.state, "acc"];
  return (
    <div className="jd">
      <button type="button" className="ins__back" onClick={onBack}><Icon name="back" />Мой день</button>
      <h1 className="jd__t">{j.address ?? v.address?.name ?? "Наряд"}</h1>
      <p className="jd__s">{v.spec?.name}</p>
      <span className={`chip2 chip2--${cls} jd__chip`}>{label}</span>
      {house && <MiniMap house={house} />}
      <dl className="jd__rows">
        <div><dt>Визит</dt><dd>{j.slot?.startDateTime ? `${dmy(j.slot.startDateTime)}, ${String(j.slot.startDateTime).slice(11, 16)}–${String(j.slot.endDateTime ?? "").slice(11, 16)}` : "—"}</dd></div>
        <div><dt>Абонент</dt><dd className="jd__who"><b translate="no">{j.customer?.name ?? "—"}</b>{phone && <a className="b-out" href={`tel:${phone}`}><Icon name="phone" />Позвонить</a>}</dd></div>
        {j.tariff && <div><dt>Тариф</dt><dd>{j.tariff}{speedOf(j.profile) ? ` · ${speedOf(j.profile)} Мбит/с` : ""}</dd></div>}
        {/* 14.12: порт — из брони заказа в техучёте (скан QR порта не нужен); расхождение на месте — «Сообщить о несоответствии» */}
        <div><dt>ОРК и порт</dt><dd>{j.port ? <span translate="no">{j.port.box} · порт {j.port.number}</span> : !open ? "—" : <span className="muted">нет брони — порт определит обследование</span>}
          {open && st.started && <PortMismatch busy={busy} act={act} sent={(ch.port_mismatch ?? []).length} />}</dd></div>
        {v.ont && <div><dt>ONT</dt><dd translate="no">{v.ont.serial}</dd></div>}
        {v.jeopardy && <div><dt>Срок</dt><dd className="bad">{v.jeopardy.text ?? "угроза срыва"}</dd></div>}
      </dl>
      {open && pick && <div className="pk" role="group" aria-label="Склад">
        <span className="pk__ic" aria-hidden="true"><Icon name="box" /></span>
        <div className="pk__t"><b>Заберите роутер на складе</b>
          <span>{pick.name}: кладовщик выдаст ONT под заказ <span translate="no">{v.order_id}</span>. Без него «Начать работу» не откроется.</span>
          <small>{pick.n ? `На складе ${pick.n} ONT` : "На складе нет свободных ONT — сообщите кладовщику"}</small>
          <button type="button" className="lnk" disabled={busy || !pick.n} onClick={() => post(`/jobs/${j.id}/demo-issue`)}>Кладовщик выдал ONT</button></div>
      </div>}
      {open && <div className="jd__act">
        {stepBtn && <button className="b" disabled={busy} onClick={stepBtn[2] as any}><Icon name={stepBtn[1] as string} />{busy ? "Отправляем…" : stepBtn[0] as string}</button>}
        {st.started && <div className="ck" role="group" aria-label="Что собрать для закрытия">
          <div className="ck__h"><b>Для закрытия</b><span translate="no">{kz ? `${req.length}-ден ${req.filter((r) => r.done).length}` : `${req.filter((r) => r.done).length} из ${req.length}`}</span></div>
          {req.map((r) => <Req key={r.key} r={r} j={j} busy={busy} act={act} post={post} req={req} />)}
        </div>}
        {sc?.state === "checking" && <div className="st st--run" role="status"><span className="spin" /><div><b translate="no">{kz ? `Жүйе қызметті тексеріп жатыр · 3 әрекеттің ${sc.attempt}-і` : `Система проверяет услугу: попытка ${sc.attempt} из 3`}</b><span>Не уходите — «Выполнено» откроется, когда система подтвердит, что интернет работает.</span></div></div>}
        {(sc?.state === "fail" || sc?.state === "cant_fix") && !ch.service_ok && <div className="st st--bad" role="alert"><div>
          {sc?.attempt === 0
            ? <><b>Проверка интернета не запустилась</b><span className="st__sub">{sc.diagnosis?.cause ?? "OSS не приняла запуск"}</span>
              <dl className="st__dl"><dt>Что сделать</dt><dd>{sc.diagnosis?.check ?? "Сообщите диспетчеру"}</dd></dl></>
            : <><b>Требуется устранить неисправность</b><span className="st__sub">OSS: проверка связи не пройдена{sc?.attempt ? ` · ${sc.attempt} попытки` : ""}</span>
          <dl className="st__dl"><dt>Что нарушено</dt><dd>{sc.diagnosis?.metric}{sc.diagnosis?.value ? ` — ${sc.diagnosis.value}, норма ${sc.diagnosis.norm}` : ""}</dd><dt>Вероятная причина</dt><dd>{sc.diagnosis?.cause ?? "—"}</dd><dt>Что проверить</dt><dd>{sc.diagnosis?.check ?? "—"}</dd></dl></>}</div></div>}
        {sc?.state === "fail" && !ch.service_ok && j.state !== "held" && <>
          <button className="b" disabled={busy || !allIn} onClick={() => post(`/jobs/${j.id}/test`)}><Icon name="check" />Повторить проверку</button>
          {why === null ? <button className="b b--ghost2" disabled={busy} onClick={() => setWhy("")}><Icon name="alert" />Не могу исправить</button> : <div className="cfx">
            <b className="cfx__h">Почему не можете исправить?</b>
            <input className="in" placeholder="Что не так на стороне сети" value={why} onChange={(e) => setWhy(e.target.value)} />
            <button className="b b--warn" disabled={busy || !why.trim()} onClick={() => post(`/jobs/${j.id}/cantfix`, { reason: why.trim() })}>Передать оператору центра управления</button>
            <button className="b b--ghost2" onClick={() => setWhy(null)}>Отмена</button></div>}</>}
        {/* 14.12: всё собрано, но проверка не запускалась (например, сбой до фикса) — инсталлятор не должен застрять без кнопки */}
        {st.started && allIn && !sc && !ch.service_ok && j.state !== "held" && need.some((r) => r.key === "customer_sms")
          && <button className="b" disabled={busy} onClick={() => post(`/jobs/${j.id}/test`)}><Icon name="check" />{kz ? "Интернетті тексеру" : "Проверить интернет"}</button>}
        {j.state === "held" && <div className="st st--run" role="status"><Icon name="clock" /><div><b>Работа отложена</b><span>{v.state_reason}</span></div></div>}
        {ch.service_ok && <div className="st st--ok" role="status"><Icon name="check" /><div><b>Услуга работает — можно уходить</b>{ch.service_ok.measures ? <span translate="no">{String(ch.service_ok.measures).replace(/^Симулятор сети \(демо\):\s*/, "").replace(/^./, (x) => x.toUpperCase())}</span> : null}</div></div>}
        {st.started && <button className="b" disabled={busy || !req.every((r) => r.done)} onClick={() => post(`/jobs/${j.id}/stage`, { stage: "done" })}><Icon name="check" />Выполнено</button>}
        {prob ? <Reason title={PROB[prob][0]} hint={PROB[prob][2]} busy={busy} onCancel={() => setProb(null)}
          onSend={async (reason) => { const r = await act({ action: prob, reason }); setProb(null); if (r && prob === "transfer") onBack(); }} />
          : <div className="jx">
            <b className="jx__h">Проблема с заявкой</b>
            {(Object.keys(PROB) as (keyof typeof PROB)[]).filter((k) => k === "transfer" ? !st.started : k === "need_info" ? true : !!(st.enroute || st.onsite)).map((k) =>
              <button key={k} type="button" className="jx__r" disabled={busy} onClick={() => setProb(k)}><Icon name={PROB[k][3]} /><span><b>{PROB[k][0]}</b><small>{PROB[k][1]}</small></span><Icon name="chev" /></button>)}
          </div>}
      </div>}
      {!open && j.state === "completed" && <div className={`st ${j.activation?.state === "failed" ? "st--bad" : "st--ok"}`}><Icon name={j.activation?.state === "failed" ? "warn" : "check"} /><div><b>Наряд выполнен</b>
        {j.productStatus === "active" ? <span>Интернет включён</span>
          : j.activation?.state === "payment" ? <span>Линия готова. Тариф включится, когда абонент оплатит первый месяц</span>
          : j.activation?.state === "failed" ? <><span>Тариф не включился. Сообщите диспетчеру — вашей работы больше не нужно</span>{j.activation.error ? <small>{j.activation.error}</small> : null}</>
          : <span>OSS включает услугу…</span>}</div></div>}
    </div>
  );
}

/** problems with a job: [title, what happens, placeholder of the reason, icon] */
const PROB = {
  transfer: ["Передать заявку", "Заболел и т. п. — система назначит другого инсталлятора", "Причина: например, заболел", "users"],
  need_info: ["Нужна информация", "Вопрос диспетчеру — наряд ждёт ответа", "Что нужно уточнить", "info"],
  no_client: ["Абонента нет", "Не открыли дверь, не отвечает на звонки", "Что произошло", "phone"],
  fail: ["Не выполнено", "Подключить не получилось", "Почему не выполнено", "alert"],
} as const;

function Reason({ title, hint, busy, onCancel, onSend }: { title: string; hint?: string; busy: boolean; onCancel: () => void; onSend: (r: string) => void }) {
  const [r, setR] = useState("");
  return <div className="cfx"><b className="cfx__h">{title}: причина</b><input className="in" value={r} onChange={(e) => setR(e.target.value)} placeholder={hint ?? "Причина"} autoFocus />
    <button className="b b--warn" disabled={busy || !r.trim()} onClick={() => onSend(r.trim())}>Отправить</button><button className="b b--ghost2" onClick={onCancel}>Отмена</button></div>;
}

/** one item WFM requires to close the job, with its control: scan, photo, signature, materials, note; geo and service_ok are marks */
function Req({ r, j, busy, act, post, req }: { r: any; j: any; busy: boolean; act: (b: any) => Promise<any>; post: (p: string, b?: any) => Promise<any>; req: any[] }) {
  const v = j.wfm ?? {};
  const [val, setVal] = useState("");
  const [cam, setCam] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>(() => ({ ...(v.spec?.norm ?? {}) }));
  const file = useRef<HTMLInputElement>(null);
  const [kit, setKit] = useState("full"), [cond, setCond] = useState("ok");
  const upload = async (kind: string, dataUrl: string) => { const f = await post(`/jobs/${j.id}/file`, { kind, dataUrl }); if (f?.url) await act({ action: kind, url: f.url }); };
  const head = <span className={`ck__i ${r.key === "service_ok" ? "ck__i--sys" : ""} ${r.done ? "on" : ""}`} style={{ cursor: "default" }}><i aria-hidden="true"><Icon name="check" /></i><span>{r.label}{r.key === "service_ok" ? <small>ставит система, нажать нельзя</small> : null}</span></span>;
  if (r.done || r.key === "service_ok" || r.key === "geo") return head;
  const demo = r.key === "scan_ont" && v.ont ? v.ont.serial : null;
  return <div style={{ marginBottom: 10 }}>{head}
    {r.key === "customer_sms" && <SmsConfirm j={j} busy={busy} post={post} ready={req.every((x) => x.done || x.key === "customer_sms" || x.key === "service_ok")} />}
    {r.key === "dismantle" && <div className="dmt">
      <label><span>Комплект</span><select className="in" value={kit} onChange={(e) => setKit(e.target.value)}>
        <option value="full">Полный: ONT, блок питания, патч-корд</option><option value="no_psu">Нет блока питания</option><option value="no_patch">Нет патч-корда</option><option value="ont_only">Только ONT</option></select></label>
      <label><span>Состояние</span><select className="in" value={cond} onChange={(e) => setCond(e.target.value)}>
        <option value="ok">Исправен, без повреждений</option><option value="damaged">Есть повреждения</option><option value="unknown">Не проверен</option></select></label>
      <button className="b b--ghost2" disabled={busy} onClick={() => act({ action: "dismantle_check", kit, condition: cond })}>Записать</button></div>}
    {(r.key === "scan_port" || r.key === "scan_ont") && <div className="scn">
      {cam ? <Scanner hint="Наведите камеру на QR-код на наклейке ONT" noReader="Этот браузер не читает QR-коды — введите серийный номер с наклейки вручную."
          onClose={() => setCam(false)} onCode={(t) => { setVal(serialOf(t)); setCam(false); }} />
        : <button type="button" className="scn__cam" disabled={busy} onClick={() => setCam(true)}><Icon name="qr" />{r.key === "scan_port" ? "Сканировать QR порта" : "Сканировать QR на ONT"}</button>}
      <input className="in" value={val} onChange={(e) => setVal(e.target.value)} placeholder="или введите номер вручную" aria-label={r.key === "scan_port" ? "Порт ОРК" : "Серийный номер ONT"} autoCapitalize="characters" spellCheck={false} />
      {val.trim() && <button className="b" disabled={busy} onClick={() => act({ action: r.key, value: val.trim() })}><Icon name="check" /><span translate="no">Записать {val.trim()}</span></button>}
      {demo && !val && !cam && <button type="button" className="lnk" onClick={() => setVal(demo)}>Подставить номер с наклейки</button>}</div>}
    {(r.key === "photo_before" || r.key === "photo_after") && <>
      <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) await upload(r.key, await shrink(f)); }} />
      <button className="b b--soft b--photo" disabled={busy} onClick={() => file.current?.click()}><Icon name="camera" />{r.key === "photo_before" ? "Сфотографировать до работ" : "Сфотографировать после работ"}</button></>}
    {r.key === "materials" && <div>{Object.keys(qty).map((m) => <label key={m} style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0" }}><span className="grow">{MAT_NAME[m] ?? m}</span>
      <input className="in" type="number" min={0} style={{ width: 90 }} value={qty[m]} onChange={(e) => setQty({ ...qty, [m]: Number(e.target.value) })} /></label>)}
      <button className="b b--ghost2" disabled={busy} onClick={() => act({ action: "materials", items: qty })}>Списать материалы</button></div>}
    {r.key === "note" && <div style={{ display: "flex", gap: 6 }}><input className="in" value={val} onChange={(e) => setVal(e.target.value)} placeholder="Что найдено и что сделано" />
      <button className="b" disabled={busy || !val.trim()} onClick={() => act({ action: "note", value: val.trim() })}><Icon name="check" /></button></div>}
  </div>;
}

type Sent = { phone: string; until: number; resendAt: number };
/** 14.12: монтаж подтверждает абонент одноразовым SMS-кодом. Инсталлятор видит только маску телефона и таймер — код приходит абоненту.
 *  После верного кода OSS сама запускает проверку интернета (TMF653); «Выполнено» — после подтверждения OSS. */
export function SmsConfirm({ j, busy, post, ready }: { j: any; busy: boolean; post: Post; ready: boolean }) {
  // kept for the job: another tab or a reload must not hide the field of a code that is still valid
  const key = `dalacom-smsc:${j.id}`;
  const [sent, setSentS] = useState<Sent | null>(() => { try { const s = JSON.parse(sessionStorage.getItem(key) ?? "null"); return s?.until > Date.now() ? s : null; } catch { return null; } });
  const setSent = (s: Sent | null) => { setSentS(s); try { if (s) sessionStorage.setItem(key, JSON.stringify(s)); else sessionStorage.removeItem(key); } catch { /* private mode */ } };
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [wait, setWait] = useCountdown();                  // the server has just sent a code (from another tab, before a reload)
  const box = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => { if (!sent) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [sent]);
  const masked = j.customer?.phone ? String(j.customer.phone).replace(/\s/g, "").replace(/^(\+7)(\d{3})\d{3}\d{2}(\d{2})$/, "$1 $2 *** ** $3") : "телефон абонента";
  const send = async () => {
    setErr(null);
    try { const r = await post(`/jobs/${j.id}/confirm-code`, undefined, (text) => { const w = waitOf(text); if (w) setWait(w); else { setErr(text); say(text, { bad: true }); } }); if (r?.sent) { setSent({ phone: r.phone, until: Date.now() + r.expiresInSec * 1000, resendAt: Date.now() + r.resendInSec * 1000 }); setDigits(["", "", "", "", "", ""]); setTimeout(() => box.current[0]?.focus(), 50); } }
    catch (e: any) { setErr(e?.message ?? String(e)); }
  };
  const code = digits.join("");
  // ошибка (неверный или просроченный код) — уведомление с подсказкой и текст у самого поля; поле очищается для нового ввода
  const verify = async () => {
    setErr(null);
    const r = await post(`/jobs/${j.id}/confirm-code/verify`, { code }, (text) => { setErr(text); say(text, { bad: true, hint: /Осталось попыток/.test(text) ? "Введите код ещё раз или нажмите «Отправить ещё раз»." : "Нажмите «Отправить ещё раз»." }); });
    if (r) setSent(null); else { setDigits(["", "", "", "", "", ""]); box.current[0]?.focus({ preventScroll: true }); }
  };
  const put = (i: number, s: string) => {
    const d = s.replace(/\D/g, ""); if (d) setErr(null);
    if (d.length > 1) { const n = [...digits]; for (let k = 0; k < 6 - i && k < d.length; k++) n[i + k] = d[k]; setDigits(n); box.current[Math.min(5, i + d.length)]?.focus(); return; }
    const n = [...digits]; n[i] = d; setDigits(n); if (d && i < 5) box.current[i + 1]?.focus();
  };
  const left = Math.max(wait, sent ? Math.ceil((sent.resendAt - now) / 1000) : 0), alive = sent ? sent.until > now : false;
  return <div className="smsc">
    <p className="smsc__t">{sent ? "Введите код абонента" : "Отправьте код подтверждения абоненту."}</p>
    <p className="smsc__p" translate="no">{sent?.phone ?? masked}</p>
    {!ready && <p className="smsc__hint">Сначала соберите остальные пункты — затем код.</p>}
    {sent && <div className={`smsc__c ${err ? "smsc__c--bad" : ""}`} role="group" aria-label="Код из SMS абонента">{digits.map((d, i) =>
      <input key={i} ref={(el) => { box.current[i] = el; }} className="smsc__d" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={d} aria-label={`Цифра ${i + 1}`}
        onChange={(e) => put(i, e.target.value)} onKeyDown={(e) => { if (e.key === "Backspace" && !digits[i] && i > 0) box.current[i - 1]?.focus(); }} />)}</div>}
    {sent && alive && !err && <p className="smsc__hint">Код действует ещё <span className="num" translate="no">{mmss(Math.ceil((sent.until - now) / 1000))}</span></p>}
    {sent && !alive && !err && <p className="smsc__hint">Срок кода истёк — отправьте новый.</p>}
    {err && <p className="smsc__err" role="alert">{err}</p>}
    {wait > 0 && <CodeWait left={wait} />}
    {!sent ? <button className="b" disabled={busy || !ready || left > 0} onClick={send}><Icon name="chat" />Отправить SMS-код</button>
      : <><button className="b" disabled={busy || code.length !== 6 || !alive} onClick={verify}><Icon name="check" />Подтвердить монтаж</button>
        <button className="b b--ghost2" disabled={busy || left > 0} onClick={send}><Icon name="chat" /><span>Отправить ещё раз{left > 0 ? <span className="num" translate="no"> · {mmss(left)}</span> : null}</span></button></>}
  </div>;
}

/** «Сообщить о несоответствии»: порт или ОРК на месте не совпали с учётом — исключение руководителю полевой службы и оператору */
function PortMismatch({ busy, act, sent }: { busy: boolean; act: (b: any) => Promise<any>; sent: number }) {
  const [on, setOn] = useState(false), [r, setR] = useState("");
  if (!on) return <button type="button" className="lnk pm__b" disabled={busy} onClick={() => setOn(true)}>{sent ? `Сообщено (${sent}) · ещё` : "Сообщить о несоответствии"}</button>;
  return <div className="cfx pm__f"><input className="in" value={r} onChange={(e) => setR(e.target.value)} placeholder="Что не совпало: порт занят, другой ОРК, другой ONT…" autoFocus />
    <button className="b b--warn" disabled={busy || !r.trim()} onClick={async () => { await act({ action: "port_mismatch", reason: r.trim() }); setOn(false); setR(""); }}>Отправить</button>
    <button className="b b--ghost2" onClick={() => setOn(false)}>Отмена</button></div>;
}

/** «Материалы»: on hands by the books of WFM (TMF639), ONT issued for orders, received / returned by scanning */
/** the 3D pictures of the materials (the user, 12.12: public/app/mat); anything without its own picture gets the box */
const MAT_PIC: Record<string, string> = { "MAT-CLAMP": "clamp", "MAT-CONN": "connector", "MAT-DROP": "drop", "MAT-PATCH": "patch", "MAT-ROSETTE": "rosette", ONT: "ont" };
/** the materials of the norm by name (the codes are the ones of the WFM catalog) */
const MAT_NAME: Record<string, string> = { "MAT-CLAMP": "Анкерный зажим, шт", "MAT-CONN": "Коннектор SC/APC, шт", "MAT-DROP": "Дроп-кабель, м", "MAT-PATCH": "Патч-корд SC/APC 1 м, шт", "MAT-ROSETTE": "Оптическая розетка, шт" };
const MatPic = ({ id }: { id: string }) => <span className="mt__pic" aria-hidden="true"><img src={`/app/mat/${MAT_PIC[id] ?? "box"}.png`} alt="" width={44} height={44} loading="lazy" decoding="async" /></span>;
function Materials({ m, busy, post, id, onReload }: { m: any; busy: boolean; post: (p: string, b?: any) => Promise<any>; id: string; onReload: () => Promise<void> | void }) {
  const items: any[] = m?.items ?? [];
  const [count, setCount] = useState<Record<string, number>>({});
  // 14.12: склад УТО техучёта — документы выдачи на подтверждение и «Моё оборудование» (решает УТО, здесь только действие инсталлятора)
  const [u, setU] = useState<any>(null);
  const [uErr, setUErr] = useState<string>();
  const [n, setN] = useState(0);
  const reload = async () => { setN((x) => x + 1); await onReload(); };
  useEffect(() => { let live = true; api("GET", `${D}/app/installers/${id}/uto`).then((r: any) => { if (live) { setU(r); setUErr(undefined); } }, (e: any) => { if (live) setUErr(e.message); }); return () => { live = false; }; }, [id, n, m?.pending_issues]);
  const [view, setView] = useState<string | null>(null);            // открытый документ
  const [part, setPart] = useState<Record<string, Set<string>>>({});  // документ → принятые серийные номера
  const [got, setGot] = useState<Record<string, Record<string, number>>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [disc, setDisc] = useState<string | null>(null);
  const [onts, setOnts] = useState(false);
  const [q, setQ] = useState("");
  const [stf, setStf] = useState("all");
  const [ret, setRet] = useState<Set<string>>(new Set());
  const [wh, setWh] = useState("");
  const [giving, setGiving] = useState(false);
  const kz = useLang() === "kk";
  const st = u?.stock;
  const pending: any[] = st?.pending ?? [];
  const onHand: any[] = (st?.on_hand?.by_model ?? []).flatMap((g: any) => g.items.map((it: any) => ({ ...it, model: g.model, kind: g.kind })));
  const toRet: any[] = (st?.to_return?.by_model ?? []).flatMap((g: any) => g.items.map((it: any) => ({ ...it, model: g.model, kind: g.kind })));
  const mine = [...onHand, ...toRet];
  const shown = mine.filter((x) => (!q.trim() || x.serial.includes(q.trim().toUpperCase().replace(/^DALACOM:ONT:/, ""))) && (stf === "all" || (stf === "free" ? x.status === "issued" && !x.order_id && !x.reserved_wo : stf === "order" ? !!(x.order_id || x.reserved_wo) : x.status !== "issued")));
  const ontN = onHand.filter((x) => x.kind === "ONT").length;
  const decide = async (d: any, kind: "all" | "part" | "reject") => {
    const sel = part[d.id];
    const g = got[d.id] ?? {};
    const r = (reason[d.id] ?? "").trim();
    const body = kind === "reject" ? { document: d.id, reason: r }
      : { document: d.id, reason: r || null, accept_serials: kind === "part" && sel ? [...sel] : null, materials: kind === "part" ? d.lines.map((l: any) => ({ material_id: l.material_id, qty: g[l.material_id] ?? l.qty_sent })) : null };
    const res = await post(`/uto/${kind === "reject" ? "reject" : "accept"}`, body);
    if (res) { setView(null); setDisc(null); await reload(); }
  };
  return <>
    <h1 className="ins__h">Материалы</h1>
    {uErr && <div className="err" role="alert">{uErr}</div>}
    {pending.length > 0 && <>
      <h2 className="mt__h">Ждут подтверждения получения <span className="chip2 chip2--acc">{pending.length}</span></h2>
      {pending.map((d) => {
        const sel = part[d.id] ?? new Set<string>(d.serials);
        const g = got[d.id] ?? {};
        const short = d.lines.some((l: any) => (g[l.material_id] ?? l.qty_sent) < l.qty_sent) || sel.size < d.serials.length;
        return <div key={d.id} className="card mt__card" data-doc={d.id}>
          <b translate="no">{d.id}</b>
          <span className="muted small">{d.from_name} · {dmy(d.created_at)} {hm(d.created_at)}</span>
          <ul className="jl" style={{ margin: "6px 0" }}>
            {d.items > 0 && <li><div className="jrow mt__row3" style={{ cursor: "default" }}><MatPic id="ONT" /><span className="jrow__t"><b>{d.ont_count === d.items ? "ONT" : "Оборудование"}</b></span><span className="chip2 chip2--done" translate="no">{d.items} шт</span></div></li>}
            {d.lines.map((l: any) => <li key={l.material_id}><div className="jrow mt__row3" style={{ cursor: "default" }}><MatPic id={l.material_id} /><span className="jrow__t"><b>{l.name}</b></span><span className="chip2 chip2--done" translate="no">{l.qty_sent} {l.unit}</span></div></li>)}
          </ul>
          {d.items > 0 && <button type="button" className="b b--ghost2" onClick={() => setView(view === d.id ? null : d.id)}>{view === d.id ? "Скрыть серийные номера" : "Посмотреть серийные номера"}</button>}
          {view === d.id && <ul style={{ listStyle: "none", padding: 0, margin: "6px 0", maxHeight: 260, overflow: "auto" }}>{d.serials.map((s0: string) => <li key={s0}>
            <label style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 0" }}><input type="checkbox" checked={sel.has(s0)} onChange={(e) => { const nx = new Set(sel); if (e.target.checked) nx.add(s0); else nx.delete(s0); setPart({ ...part, [d.id]: nx }); }} />
              <span translate="no" style={{ fontFamily: "var(--mono, monospace)" }}>{s0}</span></label></li>)}</ul>}
          {disc === d.id && <div style={{ display: "flex", flexDirection: "column", gap: 6, margin: "6px 0" }}>
            <span className="muted small">Отметьте полученные серийные номера выше и укажите фактически полученное количество — недостачу увидит склад.</span>
            {d.lines.map((l: any) => <label key={l.material_id} style={{ display: "flex", gap: 8, alignItems: "center" }}><span className="grow">{l.name}, {l.unit}</span>
              <input className="in" type="number" min={0} max={l.qty_sent} style={{ width: 90 }} value={g[l.material_id] ?? l.qty_sent} onChange={(e) => setGot({ ...got, [d.id]: { ...g, [l.material_id]: Number(e.target.value) } })} aria-label={`Получено: ${l.name}`} /></label>)}
            <textarea className="in in--ta" rows={2} value={reason[d.id] ?? ""} onChange={(e) => setReason({ ...reason, [d.id]: e.target.value })} placeholder="Причина расхождения или отказа" />
            <button className="b" disabled={busy || !short || !(reason[d.id] ?? "").trim()} onClick={() => decide(d, "part")}>Принять частично</button>
            <button className="b b--ghost2" disabled={busy || !(reason[d.id] ?? "").trim()} onClick={() => decide(d, "reject")}>Отказаться от всего документа</button>
          </div>}
          {disc !== d.id && <>
            <button className="b" disabled={busy} onClick={() => decide(d, "all")}><Icon name="check" />Подтвердить получение</button>
            <button className="b b--ghost2" disabled={busy} onClick={() => { setDisc(d.id); setView(d.id); }}>Сообщить о расхождении</button>
          </>}
        </div>;
      })}
    </>}
    {/* 15.12 (пользователь: «каша»): оборудование и расходники — две карточки; коды MAT-… не показываем; сдача — по кнопке, степперами */}
    <h2 className="mt__h">{kz ? "Жабдық" : "Оборудование"}</h2>
    <div className="mtc">
      <button type="button" className="mtr mtr--btn" onClick={() => setOnts(!onts)} aria-expanded={onts}>
        <MatPic id="ONT" />
        <span className="mtr__t"><b>ONT</b><small>{st ? [kz ? `бос ${st.on_hand.free_ont}` : `свободных ${st.on_hand.free_ont}`, ontN - st.on_hand.free_ont > 0 ? (kz ? `тапсырыс астында ${ontN - st.on_hand.free_ont}` : `под заказ ${ontN - st.on_hand.free_ont}`) : null, toRet.length ? (kz ? `қайтаруға ${toRet.length}` : `к возврату ${toRet.length}`) : null].filter(Boolean).join(" · ") : <i className="mtr__sk" aria-hidden="true" />}</small></span>
        {st ? <span className="mtr__q" translate="no">{ontN} {kz ? "дана" : "шт"}</span> : <i className="mtr__sk mtr__sk--q" aria-hidden="true" />}
        <span className="mtr__chev" aria-hidden="true"><Icon name="chev" /></span>
      </button>
      {onts && <div className="mtc__body">
        <input className="in" value={q} onChange={(e) => setQ(e.target.value)} placeholder={kz ? "Сериялық нөмірді іздеу" : "Поиск по серийному номеру"} aria-label="Поиск по серийному номеру" autoComplete="off" spellCheck={false} />
        <div className="mtf" role="radiogroup" aria-label="Фильтр">{[["all", kz ? "Барлығы" : "Все"], ["free", kz ? "Бос" : "Свободные"], ["order", kz ? "Тапсырыс астында" : "Под заказ"], ["ret", kz ? "Қайтаруға" : "К возврату"]].map(([k, l]) =>
          <button key={k} type="button" role="radio" aria-checked={stf === k} className={stf === k ? "on" : ""} onClick={() => setStf(k)}>{l}</button>)}</div>
        <ul className="mts">{shown.map((x) => {
          const canRet = (x.status === "issued" && !x.order_id) || x.status === "removed" || x.status === "ready_for_reuse";
          return <li key={x.serial}><label className={canRet ? "" : "off"}>
            <input type="checkbox" disabled={!canRet} checked={ret.has(x.serial)} onChange={(e) => { const nx = new Set(ret); if (e.target.checked) nx.add(x.serial); else nx.delete(x.serial); setRet(nx); }} aria-label={`Сдать ${x.serial}`} />
            <span><b translate="no">{x.serial}</b><small>{x.order_id ? <>{kz ? "тапсырыс" : "под заказ"} <span translate="no">{x.order_id}</span></> : x.reserved_wo ? <>{kz ? "наряд резерві" : "резерв под наряд"} <span translate="no">{x.reserved_wo}</span></> : x.status_label}</small></span></label></li>; })}
          {!shown.length && <li className="mts__none">{kz ? "Жабдық жоқ" : "Ничего не найдено"}</li>}</ul>
        {ret.size > 0 && <div className="mtc__go">
          <select className="in" value={wh} onChange={(e) => setWh(e.target.value)} aria-label="Склад"><option value="">{kz ? "Қойманы таңдаңыз" : "Выберите склад"}</option>{(st?.warehouses ?? []).map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          <button className="b" disabled={busy || !wh} onClick={async () => { const r = await post("/uto/return", { warehouse_id: wh, serials: [...ret] }); if (r) { setRet(new Set()); await reload(); } }}>{kz ? "Қоймаға тапсыру" : "Сдать на склад"} · {ret.size}</button>
          <small className="muted">{kz ? "Қойма қабылдауды растайды." : "Склад подтвердит приём; снятое при демонтаже уйдёт на диагностику."}</small>
        </div>}
      </div>}
    </div>
    {(st?.outgoing ?? []).length > 0 && <div className="hint">{kz ? "Қоймаға тапсырылды, қабылдауды күтуде" : "Сдано на склад, ждёт приёма"}: {(st.outgoing as any[]).map((d) => `${d.id} (${d.items} шт)`).join(", ")}</div>}
    {/* 14.12 (решение 4): «Получил на складе» без документа склада убран — получение только приёмкой документа выдачи (выше) */}
    <h2 className="mt__h">{kz ? "Шығын материалдары" : "Расходники"}</h2>
    <div className="mtc">
      {items.map((x) => <div key={x.id} className="mtr"><MatPic id={x.id} />
        <span className="mtr__t"><b>{x.name}</b>{(x.low || x.request) && <small className={x.low ? "mtr__low" : ""}>{[x.low ? (kz ? "аз қалды" : "мало, меньше минимума") : null, x.request ? `${kz ? "өтінім" : "заявка"} ${x.request}` : null].filter(Boolean).join(" · ")}</small>}</span>
        <span className={`mtr__q ${x.low ? "mtr__q--low" : ""}`} translate="no">{x.qty} {x.unit}</span></div>)}
      {!items.length && <p className="mts__none">{kz ? "Қолыңызда материал жоқ" : "Расходников на руках нет"}</p>}
    </div>
    {items.length > 0 && (!giving
      ? <button type="button" className="b b--ghost2 mtc__give" onClick={() => setGiving(true)}><Icon name="box" />{kz ? "Материалдарды қоймаға тапсыру" : "Сдать расходники на склад"}</button>
      : <div className="mtc mtc--give">
        <div className="mtc__head"><b>{kz ? "Қоймаға тапсыру" : "Сдать на склад"}</b><small>{kz ? "Нақты қанша тапсыратыныңызды көрсетіңіз — айырмашылықты басшы көреді." : "Сколько сдаёте фактически — расхождение с учётом увидит руководитель полевой службы."}</small></div>
        {items.map((x) => { const v = count[x.id] ?? 0, set = (n: number) => setCount({ ...count, [x.id]: Math.max(0, Math.min(Number(x.qty) || 0, n)) });
          return <div key={x.id} className="mtg"><span className="mtg__t">{x.name}<small translate="no">{kz ? "қолда" : "на руках"} {x.qty} {x.unit}</small></span>
            <span className="stp"><button type="button" onClick={() => set(v - 1)} disabled={v <= 0} aria-label={`Меньше: ${x.name}`}>−</button>
              <input inputMode="numeric" value={v} onChange={(e) => set(Number(e.target.value.replace(/\D/g, "")) || 0)} aria-label={`Сдаю: ${x.name}`} />
              <button type="button" onClick={() => set(v + 1)} disabled={v >= Number(x.qty)} aria-label={`Больше: ${x.name}`}>+</button></span></div>; })}
        {(() => { const sel = Object.entries(count).filter(([, q]) => q > 0);
          return <div className="mtc__act">
            <button className="b" disabled={busy || !sel.length} onClick={async () => { const r = await post("/materials/return", { items: sel.map(([c, q]) => ({ code: c, qty: q })) }); if (r) { setCount({}); setGiving(false); } }}>
              {sel.length ? (kz ? `Тапсыру · ${sel.length}` : `Сдать · ${sel.length} ${sel.length === 1 ? "позиция" : sel.length < 5 ? "позиции" : "позиций"}`) : (kz ? "Санын көрсетіңіз" : "Укажите количество")}</button>
            <button type="button" className="b b--ghost2" onClick={() => { setCount({}); setGiving(false); }}>{kz ? "Болдырмау" : "Отмена"}</button></div>; })()}
      </div>)}
  </>;
}
