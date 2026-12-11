/**
 * Installer app with the WFM of the tech module (WFM_MODE=tech). Business package: role «Монтажник» — tabs «Мой день · Материалы ·
 * Профиль»; actions of the WFM brief: «Начать смену» (geo), «Не выйду», «Не могу продолжить», «Принять», «Выехал», «На месте» (geo),
 * «Начать», «Сканировать», «Фото», «Подпись абонента», «Списать материалы», «Монтаж готов», «Исправил — повторить тест»,
 * «Не могу исправить», «Выполнено» (only with all the data of the kind of work and OSS «услуга работает»), «Не выполнено»,
 * «Абонента нет», «Нужна информация». Every step goes to WFM through billing (/dalacom/v1/app/installers/:id/…); what is
 * required to close a job comes from WFM (the catalog of works), not from here.
 */
import { useEffect, useRef, useState } from "react";
import { Emblem, Icon } from "../icons.tsx";
import { LangSwitch, useLang } from "./lang.tsx";
import { api, D, initials, speedOf } from "./shared.tsx";
import { MiniMap } from "./installer.tsx";

type Tab = "day" | "mat" | "me";
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Almaty" }) : "");
const dmy = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Asia/Almaty" }) : "");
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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [msg, setMsg] = useState<string>();
  const [sheet, setSheet] = useState<null | "wont" | "cant">(null);
  const post = async (path: string, body: any = {}) => {
    setBusy(true); setErr(undefined); setMsg(undefined);
    try { const r = await api("POST", `${D}/app/installers/${id}${path}`, body); setMsg(r?.message); await onReload(); return r; }
    catch (e: any) { setErr(e.message); return null; } finally { setBusy(false); }
  };
  const jobs = d.jobs as any[];
  const active = jobs.filter((j) => !["completed", "cancelled", "failed"].includes(j.state));
  const done = jobs.filter((j) => ["completed", "failed"].includes(j.state));
  const job = open ? jobs.find((j) => j.id === open) : null;
  // a running service check changes by time on WFM's side: ask again until it is over
  const running = jobs.some((j) => j.test?.state === "running");
  useEffect(() => { if (!running) return; const k = setInterval(() => { void onReload(); }, 1500); return () => clearInterval(k); }, [running, onReload]);
  const i = d.installer, sh = d.shift ?? {};
  return (
    <div className="screen ins">
      <div className="ins__bar"><span className="brand brand--light"><Emblem className="brand__g" /><b>DALACOM</b></span><i className="ins__div" aria-hidden="true" /><span className="ins__app">Монтаж</span><span className="grow" /><LangSwitch light /></div>
      <div className="ins__body" style={{ paddingBottom: 96 }}>
        {err && <div className="err" role="alert">{err}</div>}
        {msg && !err && <div className="hint" role="status"><Icon name="check" /> {msg}</div>}
        {tab === "day" && !job && <>
          <h1 className="ins__h">Мой день</h1>
          <p className="ins__date"><b translate="no">{i.name}</b> · {dmy(new Date().toISOString())}</p>
          {who}
          <div className="card" style={{ padding: 14, marginBottom: 14 }}>
            {sh.off ? <p><b>Вы сняты с линии</b>{sh.off.until ? <> до {hm(sh.off.until)}</> : null} — работы переданы другим.</p>
              : !sh.start ? <p className="muted">Сегодня смены нет.</p>
              : <p>Смена {hm(sh.start)}–{hm(sh.end)}{sh.started ? <> · начата в {hm(sh.started)}</> : null}</p>}
            {sh.request?.state === "pending" && <p className="muted small">«Не выйду» — ждёт подтверждения руководителя полевой службы.</p>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              {sh.start && !sh.started && !sh.off && <button className="b" disabled={busy} onClick={async () => { const g = await geo(); await post("/shift", { action: "start", lat: g?.lat ?? null, lon: g?.lon ?? null }); }}><Icon name="play" />Начать смену</button>}
              {!sh.off && sh.request?.state !== "pending" && <button className="b b--ghost2" disabled={busy} onClick={() => setSheet("wont")}>Не выйду</button>}
              {sh.started && !sh.off && <button className="b b--ghost2" disabled={busy} onClick={() => setSheet("cant")}>Не могу продолжить</button>}
            </div>
          </div>
          {!active.length && <div className="ins__empty">Нарядов нет. Новый наряд появится здесь при обновлении экрана.</div>}
          <ul className="jl">{[...active, ...done].map((j) => {
            const [label, cls] = STATE[j.state] ?? [j.state, "acc"];
            return <li key={j.id}><button type="button" className="jrow" onClick={() => { setOpen(j.id); setMsg(undefined); setErr(undefined); }}>
              <Icon name="pin" /><span className="jrow__t"><b>{j.address ?? j.wfm?.address?.name ?? "Адрес уточняется"}</b><span>{j.wfm?.spec?.name ?? "Наряд"}</span>
                <small><span translate="no">{j.id}</span>{j.slot?.startDateTime ? <> · {dmy(j.slot.startDateTime)} {String(j.slot.startDateTime).slice(11, 16)}–{String(j.slot.endDateTime ?? "").slice(11, 16)}</> : null}</small></span>
              <span className={`chip2 chip2--${cls}`}>{label}</span><Icon name="chev" /></button></li>;
          })}</ul>
        </>}
        {tab === "day" && job && <WfmJob j={job} busy={busy} post={post} onBack={() => setOpen(null)} />}
        {tab === "mat" && <Materials m={d.materials} busy={busy} post={post} />}
        {tab === "me" && <div className="card" style={{ padding: 16 }}>
          <div className="inst__row"><span className="ava">{initials(i.name)}</span><div className="grow"><b translate="no">{i.name}</b><span className="muted small">Инсталлятор DALACOM</span></div></div>
          <dl className="jd__rows jd__rows--sm"><div><dt>Табельный номер</dt><dd translate="no">{i.id}</dd></div><div><dt>Рабочий телефон</dt><dd translate="no">{i.phone ?? "—"}</dd></div>
            <div><dt>Выполнено нарядов</dt><dd>{done.filter((j) => j.state === "completed").length}</dd></div></dl>
          {onLogout && <button type="button" className="pf2__out" onClick={onLogout}><Icon name="logout" />Выйти из приложения</button>}
        </div>}
      </div>
      <nav className="tabbar" style={{ gridTemplateColumns: "repeat(3, 1fr)" }} aria-label="Разделы">
        {([["day", "Мой день", "calendar"], ["mat", "Материалы", "box"], ["me", "Профиль", "user"]] as [Tab, string, string][]).map(([k, l, ic]) =>
          <button key={k} type="button" className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined} onClick={() => { setTab(k); setOpen(null); }}><Icon name={ic} />{l}</button>)}
      </nav>
      {sheet && <ShiftSheet kind={sheet} busy={busy} onClose={() => setSheet(null)} onSend={async (b) => { const r = await post("/shift", b); if (r) setSheet(null); }} />}
    </div>
  );
}

/** «Не выйду» (type and reason; the lead confirms) / «Не могу продолжить» (reason; the jobs of the day go to others) */
function ShiftSheet({ kind, busy, onClose, onSend }: { kind: "wont" | "cant"; busy: boolean; onClose: () => void; onSend: (b: any) => void }) {
  const [type, setType] = useState("");
  const [reason, setReason] = useState("");
  return (
    <div className="sheet" onClick={onClose}><div className="sheet__p" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={kind === "wont" ? "Не выйду" : "Не могу продолжить"}>
      <h2>{kind === "wont" ? "Не выйду сегодня" : "Не могу продолжить"}</h2>
      <div className="hint">{kind === "wont" ? "Руководитель полевой службы подтвердит — система передаст ваши работы на сегодня другим инсталляторам." : "Текущая работа будет отложена, она и остальные работы дня перейдут другим инсталляторам."}</div>
      {kind === "wont" && <div className="reasons">{[["sick", "Больничный"], ["vacation", "Отпуск"], ["training", "Обучение"]].map(([k, l]) =>
        <label key={k} className={`reason ${type === k ? "on" : ""}`}><input type="radio" name="t" checked={type === k} onChange={() => setType(k)} />{l}</label>)}</div>}
      <textarea className="in in--ta" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Причина" />
      <button className="b" disabled={busy || !reason.trim() || (kind === "wont" && !type)} onClick={() => onSend(kind === "wont" ? { action: "wont_come", type, reason } : { action: "cant_continue", reason })}>Отправить</button>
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
  const [prob, setProb] = useState<null | "no_client" | "fail" | "need_info">(null);
  const open = !["completed", "cancelled", "failed"].includes(j.state);
  const act = (b: any) => post(`/jobs/${j.id}/act`, b);
  const stepBtn = !st.accepted ? ["Принять", () => post(`/jobs/${j.id}/stage`, { stage: "accepted" })]
    : !st.enroute ? ["Выехал", () => post(`/jobs/${j.id}/stage`, { stage: "enRoute" })]
    : !st.onsite ? ["На месте", async () => { const g = await geo(); await post(`/jobs/${j.id}/stage`, { stage: "onSite", ...(g ?? {}) }); }]
    : !st.started ? ["Начать", () => act({ action: "start" })] : null;
  const need = req.filter((r) => r.key !== "service_ok");
  const allIn = need.every((r) => r.done);
  const house = j.addressId?.startsWith("MNS-") ? j.addressId.slice(4) : null;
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
        {v.port && <div><dt>Порт</dt><dd translate="no">{v.port.box} · порт {v.port.number}</dd></div>}
        {v.ont && <div><dt>ONT</dt><dd translate="no">{v.ont.serial}</dd></div>}
        {v.jeopardy && <div><dt>Срок</dt><dd className="bad">{v.jeopardy.text ?? "угроза срыва"}</dd></div>}
        {ch.needs_pickup && <div><dt>Склад</dt><dd>Получите ONT под этот заказ перед выездом</dd></div>}
      </dl>
      {open && <div className="jd__act">
        {stepBtn && <button className="b" disabled={busy} onClick={stepBtn[1] as any}><Icon name="check" />{busy ? "Отправляем…" : stepBtn[0] as string}</button>}
        {st.started && <div className="ck" role="group" aria-label="Что собрать для закрытия">
          <div className="ck__h"><b>Для закрытия</b><span translate="no">{kz ? `${req.length}-ден ${req.filter((r) => r.done).length}` : `${req.filter((r) => r.done).length} из ${req.length}`}</span></div>
          {req.map((r) => <Req key={r.key} r={r} j={j} busy={busy} act={act} post={post} />)}
        </div>}
        {st.started && !sc && !ch.service_ok && req.some((r) => r.key === "service_ok") && <button className="b" disabled={busy || !allIn} onClick={() => post(`/jobs/${j.id}/test`)}><Icon name="router" />Монтаж готов</button>}
        {sc?.state === "checking" && <div className="st st--run" role="status"><span className="spin" /><div><b translate="no">{kz ? `Жүйе қызметті тексеріп жатыр · 3 әрекеттің ${sc.attempt}-і` : `Система проверяет услугу: попытка ${sc.attempt} из 3`}</b><span>Не уходите — «Выполнено» откроется, когда система подтвердит, что интернет работает.</span></div></div>}
        {(sc?.state === "fail" || sc?.state === "cant_fix") && !ch.service_ok && <div className="st st--bad" role="alert"><div>
          <b>Услуга не работает: диагностика системы</b>
          <dl className="st__dl"><dt>Что нарушено</dt><dd>{sc.diagnosis?.metric}{sc.diagnosis?.value ? ` — ${sc.diagnosis.value}, норма ${sc.diagnosis.norm}` : ""}</dd><dt>Вероятная причина</dt><dd>{sc.diagnosis?.cause ?? "—"}</dd><dt>Что проверить</dt><dd>{sc.diagnosis?.check ?? "—"}</dd></dl></div></div>}
        {sc?.state === "fail" && !ch.service_ok && j.state !== "held" && <>
          <button className="b" disabled={busy || !allIn} onClick={() => post(`/jobs/${j.id}/test`)}><Icon name="check" />Исправил — повторить тест</button>
          {why === null ? <button className="b b--ghost2" disabled={busy} onClick={() => setWhy("")}><Icon name="alert" />Не могу исправить</button> : <div className="cfx">
            <b className="cfx__h">Почему не можете исправить?</b>
            <input className="in" placeholder="Что не так на стороне сети" value={why} onChange={(e) => setWhy(e.target.value)} />
            <button className="b b--warn" disabled={busy || !why.trim()} onClick={() => post(`/jobs/${j.id}/cantfix`, { reason: why.trim() })}>Передать оператору центра управления</button>
            <button className="b b--ghost2" onClick={() => setWhy(null)}>Отмена</button></div>}</>}
        {j.state === "held" && <div className="st st--run" role="status"><Icon name="clock" /><div><b>Работа отложена</b><span>{v.state_reason}</span></div></div>}
        {ch.service_ok && <div className="st st--ok" role="status"><Icon name="check" /><div><b>Услуга работает — можно уходить</b>{ch.service_ok.measures ? <span translate="no">{ch.service_ok.measures}</span> : null}</div></div>}
        {st.started && <button className="b" disabled={busy || !req.every((r) => r.done)} onClick={() => post(`/jobs/${j.id}/stage`, { stage: "done" })}><Icon name="check" />Выполнено</button>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {st.onsite && <button className="b b--ghost2" disabled={busy} onClick={() => setProb("no_client")}>Абонента нет</button>}
          <button className="b b--ghost2" disabled={busy} onClick={() => setProb("need_info")}>Нужна информация</button>
          {st.accepted && <button className="b b--ghost2" disabled={busy} onClick={() => setProb("fail")}>Не выполнено</button>}
        </div>
        {prob && <Reason title={prob === "no_client" ? "Абонента нет" : prob === "fail" ? "Не выполнено" : "Нужна информация"} busy={busy} onCancel={() => setProb(null)} onSend={async (reason) => { await act({ action: prob, reason }); setProb(null); }} />}
      </div>}
      {!open && j.state === "completed" && <div className="st st--ok"><Icon name="check" /><div><b>Наряд выполнен</b><span>{j.productStatus === "active" ? "Интернет включён" : "OSS включает услугу…"}</span></div></div>}
    </div>
  );
}

function Reason({ title, busy, onCancel, onSend }: { title: string; busy: boolean; onCancel: () => void; onSend: (r: string) => void }) {
  const [r, setR] = useState("");
  return <div className="cfx"><b className="cfx__h">{title}: причина</b><input className="in" value={r} onChange={(e) => setR(e.target.value)} placeholder="Причина" />
    <button className="b b--warn" disabled={busy || !r.trim()} onClick={() => onSend(r.trim())}>Отправить</button><button className="b b--ghost2" onClick={onCancel}>Отмена</button></div>;
}

/** one item WFM requires to close the job, with its control: scan, photo, signature, materials, note; geo and service_ok are marks */
function Req({ r, j, busy, act, post }: { r: any; j: any; busy: boolean; act: (b: any) => Promise<any>; post: (p: string, b?: any) => Promise<any> }) {
  const v = j.wfm ?? {};
  const [val, setVal] = useState("");
  const [qty, setQty] = useState<Record<string, number>>(() => ({ ...(v.spec?.norm ?? {}) }));
  const file = useRef<HTMLInputElement>(null);
  const [sig, setSig] = useState(false);
  const upload = async (kind: string, dataUrl: string) => { const f = await post(`/jobs/${j.id}/file`, { kind, dataUrl }); if (f?.url) await act({ action: kind, url: f.url }); };
  const head = <span className={`ck__i ${r.key === "service_ok" ? "ck__i--sys" : ""} ${r.done ? "on" : ""}`} style={{ cursor: "default" }}><i aria-hidden="true"><Icon name="check" /></i><span>{r.label}{r.key === "service_ok" ? <small>ставит система, нажать нельзя</small> : null}</span></span>;
  if (r.done || r.key === "service_ok" || r.key === "geo") return head;
  const demo = r.key === "scan_port" && v.port ? `DALACOM:PORT:${v.port.id}` : r.key === "scan_ont" && v.ont ? v.ont.serial : null;
  return <div style={{ marginBottom: 10 }}>{head}
    {(r.key === "scan_port" || r.key === "scan_ont") && <div style={{ display: "flex", gap: 6 }}>
      <input className="in" value={val} onChange={(e) => setVal(e.target.value)} placeholder={r.key === "scan_port" ? "QR порта на коробке" : "Серийный номер ONT"} />
      <button className="b" disabled={busy || !val.trim()} onClick={() => act({ action: r.key, value: val.trim() })}><Icon name="qr" /></button>
      {demo && !val && <button type="button" className="lnk" onClick={() => setVal(demo)}>демо-скан</button>}</div>}
    {(r.key === "photo_before" || r.key === "photo_after") && <>
      <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) await upload(r.key, await shrink(f)); }} />
      <button className="b b--ghost2" disabled={busy} onClick={() => file.current?.click()}><Icon name="camera" />Фото</button></>}
    {r.key === "signature" && (sig ? <SignPad onDone={async (url) => { await upload("signature", url); setSig(false); }} /> : <button className="b b--ghost2" disabled={busy} onClick={() => setSig(true)}><Icon name="edit" />Подпись абонента</button>)}
    {r.key === "materials" && <div>{Object.keys(qty).map((m) => <label key={m} style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0" }}><span className="grow" translate="no">{m}</span>
      <input className="in" type="number" min={0} style={{ width: 90 }} value={qty[m]} onChange={(e) => setQty({ ...qty, [m]: Number(e.target.value) })} /></label>)}
      <button className="b b--ghost2" disabled={busy} onClick={() => act({ action: "materials", items: qty })}>Списать материалы</button></div>}
    {r.key === "note" && <div style={{ display: "flex", gap: 6 }}><input className="in" value={val} onChange={(e) => setVal(e.target.value)} placeholder="Что найдено и что сделано" />
      <button className="b" disabled={busy || !val.trim()} onClick={() => act({ action: "note", value: val.trim() })}><Icon name="check" /></button></div>}
  </div>;
}

/** the subscriber signs with a finger on the installer's phone */
function SignPad({ onDone }: { onDone: (dataUrl: string) => void }) {
  const c = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const el = c.current!; const g = el.getContext("2d")!; g.lineWidth = 2.5; g.lineCap = "round"; g.strokeStyle = "#0B1F17";
    let on = false;
    const pt = (e: PointerEvent) => { const b = el.getBoundingClientRect(); return [(e.clientX - b.left) * el.width / b.width, (e.clientY - b.top) * el.height / b.height]; };
    const down = (e: PointerEvent) => { on = true; const [x, y] = pt(e); g.beginPath(); g.moveTo(x, y); };
    const move = (e: PointerEvent) => { if (!on) return; const [x, y] = pt(e); g.lineTo(x, y); g.stroke(); setDrawn(true); };
    const up = () => { on = false; };
    el.addEventListener("pointerdown", down); el.addEventListener("pointermove", move); addEventListener("pointerup", up);
    return () => { el.removeEventListener("pointerdown", down); el.removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
  }, []);
  return <div><canvas ref={c} width={600} height={220} style={{ width: "100%", height: 140, background: "#fff", border: "1.5px solid var(--line)", borderRadius: 12, touchAction: "none" }} aria-label="Поле для подписи" />
    <button className="b" disabled={!drawn} onClick={() => onDone(c.current!.toDataURL("image/png"))}>Сохранить подпись</button></div>;
}

/** «Материалы»: on hands by the books of WFM (TMF639), ONT issued for orders, received / returned by scanning */
function Materials({ m, busy, post }: { m: any; busy: boolean; post: (p: string, b?: any) => Promise<any> }) {
  const items: any[] = m?.items ?? [];
  const [code, setCode] = useState("");
  const [qty, setQty] = useState(1);
  const [count, setCount] = useState<Record<string, number>>({});
  return <>
    <h1 className="ins__h">Материалы</h1>
    <ul className="jl">{items.map((x) => <li key={x.id}><div className="jrow" style={{ cursor: "default" }}><Icon name="box" /><span className="jrow__t"><b>{x.name}</b><small translate="no">{x.id}{x.low ? " · меньше минимума" : ""}{x.request ? ` · заявка ${x.request}` : ""}</small></span>
      <span className={`chip2 chip2--${x.low ? "acc" : "done"}`} translate="no">{x.qty} {x.unit}</span></div></li>)}</ul>
    {m?.onts?.length > 0 && <p className="hint">ONT на руках: <span translate="no">{m.onts.map((o: any) => `${o.serial}${o.order_id ? ` (${o.order_id})` : ""}`).join(", ")}</span></p>}
    <div className="card" style={{ padding: 14, marginTop: 12 }}>
      <b>Получил на складе</b>
      <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
        <select className="in" value={code} onChange={(e) => setCode(e.target.value)}><option value="">Материал (скан QR)</option>{items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <input className="in" type="number" min={1} style={{ width: 80 }} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
        <button className="b" disabled={busy || !code || !(qty > 0)} onClick={() => post("/materials/receive", { items: [{ code, qty }] })}><Icon name="plus" /></button>
      </div>
    </div>
    <div className="card" style={{ padding: 14, marginTop: 12 }}>
      <b>Сдал на склад</b><p className="muted small">Укажите, сколько сдаёте фактически — расхождение с учётом увидит руководитель полевой службы.</p>
      {items.map((x) => <label key={x.id} style={{ display: "flex", gap: 8, alignItems: "center", margin: "4px 0" }}><span className="grow">{x.name}</span>
        <input className="in" type="number" min={0} style={{ width: 90 }} value={count[x.id] ?? ""} placeholder={String(x.qty)} onChange={(e) => setCount({ ...count, [x.id]: Number(e.target.value) })} /></label>)}
      <button className="b b--ghost2" disabled={busy || !Object.keys(count).length} onClick={() => post("/materials/return", { items: Object.entries(count).map(([c, q]) => ({ code: c, qty: q })) })}>Сдать</button>
    </div>
  </>;
}
