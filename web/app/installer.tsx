/**
 * Installer app (the user's mockups «Монтаж · Мои наряды» and «Профиль инсталлятора»): the jobs WFM assigned to the installer
 * (TMF697 work orders). A list with two tabs (active / done) → a job card: the place on a flat plan of the village, the visit,
 * the subscriber with a call button, the tariff, the details. Steps (prompt «демо-стенд», step 3): «Принять» → «Выехал» → «На месте» →
 * the checklist (6 marks + the system's 7th) → «Монтаж готов — проверить услугу» (up to 3 attempts; a diagnosis when it fails,
 * «Исправил — повторить тест») → «Выполнено», open only after the system confirmed the service works (work order completed) —
 * OSS then switches the line on. «Передать заявку» rejects his assignment with the reason and WFM assigns another installer.
 * His status (on shift, day off, business trip, sick leave, vacation) is the TMF669 PartyRole characteristic "availability":
 * he changes it in his profile, the office in the console — both see the same value at once (TMF669 events → the live stream).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Emblem, Icon } from "../icons.tsx";
import { LangSwitch, useLang } from "./lang.tsx";
import { api, appToken, D, dd, geoToMap, initials, mapGeo, MONTHS_FULL, speedOf, WD } from "./shared.tsx";
import { WfmInstallerApp } from "./installer-wfm.tsx";

/** two steps for the installer: accept the job → connected (the work order completes, OSS switches the line on) */
const NEXT: Record<string, { to: string; label: string; icon: string; n: number }> = {
  assigned: { to: "accepted", label: "Принять", icon: "check", n: 1 },
  accepted: { to: "enRoute", label: "Выехал", icon: "navigate", n: 2 },
  enRoute: { to: "onSite", label: "На месте", icon: "pin", n: 3 },
  onSite: { to: "done", label: "Выполнено", icon: "check", n: 4 },
};
const STEPS = ["Принять", "Выехал", "На месте", "Чек-лист", "Проверка", "Выполнено"];
const STAGE: Record<string, [string, string]> = { assigned: ["Новая", "new"], accepted: ["В работе", "acc"], enRoute: ["В пути", "go"], onSite: ["На месте", "site"], done: ["Подключено", "done"] };
const MGEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
/** «10 декабря» */
function Dt({ iso }: { iso?: string | null }) {
  if (!iso) return <>—</>;
  return <>{Number(iso.slice(8, 10))} <span>{MGEN[Number(iso.slice(5, 7)) - 1]}</span></>;
}
const WDF = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
const wdf = (x: string) => WDF[new Date(`${x}T12:00:00Z`).getUTCDay()];
/** «Маншук, Целинная, д. 1» → «Целинная, 1» (the mockup's title of a job) */
const titleOf = (j: any) => {
  const parts = String(j.address ?? "").split(",").map((x) => x.trim()).filter(Boolean).filter((x) => !/^(с\.|пос|Маншук)/i.test(x));
  const num = parts.find((x) => /^(д\.|дом)\s*/i.test(x))?.replace(/^(д\.|дом)\s*/i, "");
  const street = parts.find((x) => !/^(д\.|дом|кв\.)/i.test(x));
  return street ? (num ? `${street}, ${num}` : street) : "Адрес уточняется";
};
const timeOf = (j: any) => (j.slot?.startDateTime ? `${j.slot.startDateTime.slice(11, 16)}–${String(j.slot.endDateTime ?? "").slice(11, 16)}` : "");
const stateOf = (j: any): [string, string] => j.state === "completed" ? (j.productStatus === "active" ? ["Подключено", "done"] : ["Включаем", "acc"]) : STAGE[j.stage] ?? STAGE.assigned;
const AV_TONE: Record<string, string> = { onShift: "on", dayOff: "off", businessTrip: "trip", sickLeave: "sick", vacation: "off" };

/** the dark brand bar of the mockup: DALACOM | Монтаж */
function Bar({ right }: { right?: ReactNode }) {
  return <div className="ins__bar"><span className="brand brand--light"><Emblem className="brand__g" /><b>DALACOM</b></span><i className="ins__div" aria-hidden="true" /><span className="ins__app">Монтаж</span><span className="grow" />{right}</div>;
}

/** the status line: a coloured dot and the state; «до …» when the day he is back is known */
function Avail({ i, all }: { i: any; all: Record<string, string> }) {
  const a = i.availability ?? "onShift";
  return <span className={`av av--${AV_TONE[a] ?? "off"}`}><i aria-hidden="true" />{all[a] ?? "На смене"}{a !== "onShift" && i.availableFrom ? <span className="av__until"> · выход <Dt iso={i.availableFrom} /></span> : null}</span>;
}

export function InstallerApp({ id: id0, fixed, onLogout }: { id: string; fixed?: boolean; onLogout?: () => void }) {
  const [id, setId] = useState(id0);
  const [all, setAll] = useState<any[]>([]);
  const [d, setD] = useState<any>();
  const [toast, setToast] = useState<any>();
  const [busy, setBusy] = useState<string>();
  const [err, setErr] = useState<string>();
  const [decl, setDecl] = useState<any>();
  const [passed, setPassed] = useState<any>();
  const [prof, setProf] = useState(false);
  const [view, setView] = useState<"active" | "done">("active");
  const [openJob, setOpenJob] = useState<string | null>(null);
  const [fOpen, setFOpen] = useState(false);
  const [flt, setFlt] = useState<Record<"active" | "done", { street: string; day: string }>>({ active: { street: "", day: "" }, done: { street: "", day: "" } });
  const seen = useRef<Set<string> | null>(null);
  const load = useCallback(() => api("GET", `${D}/app/installers/${id}`).then((x) => {
    if (seen.current) { const fresh = x.jobs.find((j: any) => !seen.current!.has(j.id)); if (fresh) { setToast(fresh); setTimeout(() => setToast(undefined), 6000); } }
    seen.current = new Set(x.jobs.map((j: any) => j.id));
    setD(x);
  }, (e) => setErr(e.message)), [id]);
  useEffect(() => { api("GET", `${D}/app/installers`).then(setAll, () => undefined); }, []);
  useEffect(() => {
    seen.current = null; setD(undefined); setOpenJob(null);
    // demo («Смотреть как», «Открыть приложение …» after a pass): each installer has his own session, so take the demo one for him
    if (!fixed) api("POST", `${D}/app/session/demo-installer`, { id }).then((r) => { appToken.set(r.token, "inst"); load(); }, (e) => setErr(e.message));
    else load();
    const es = new EventSource(`${D}/stream`); let t: any;
    es.onmessage = () => { clearTimeout(t); t = setTimeout(load, 250); };
    return () => es.close();
  }, [load]);
  const step = async (j: any) => {
    const n = NEXT[j.stage]; if (!n) return;
    setBusy(j.id); setErr(undefined);
    try { await api("POST", `${D}/app/installers/${id}/jobs/${j.id}/stage`, { stage: n.to }); await load(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(undefined); }
  };
  const call = async (j: any, path: string, body: any = {}) => {
    setBusy(j.id); setErr(undefined);
    try { await api("POST", `${D}/app/installers/${id}/jobs/${j.id}/${path}`, body); await load(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(undefined); }
  };
  // «Не могу исправить» with the reason: the job goes held «ждёт сети», the control-centre operator takes it (handoff2, WFM brief §1 p.5)
  const cantFix = (j: any, reason: string) => call(j, "cantfix", { reason });
  const decline = async (reason: string, comment: string) => {
    const j = decl; setDecl(undefined); setBusy(j.id); setErr(undefined);
    try { const r = await api("POST", `${D}/app/installers/${id}/jobs/${j.id}/decline`, { reason, comment }); setPassed(r); setOpenJob(null); await load(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(undefined); }
  };
  const setAvail = async (availability: string, availableFrom?: string) => {
    setErr(undefined);
    try { await api("POST", `${D}/app/installers/${id}/availability`, { availability, availableFrom: availableFrom || null }); await load(); return true; }
    catch (e: any) { setErr(e.message); return false; }
  };
  const open = (j: string) => { setOpenJob(j); requestAnimationFrame(() => document.querySelector(".phone .screen")?.scrollTo?.(0, 0)); window.scrollTo(0, 0); };

  if (!d) return (
    <div className="screen ins" aria-busy={!err}>
      <Bar />
      <div className="ins__body">
        {err ? <div className="err">{err}</div> : <span className="sr-only" role="status">Загрузка нарядов…</span>}
        <i className="sk" style={{ width: "52%", height: 18 }} /><i className="sk" style={{ width: "40%", height: 12, marginTop: 10 }} />
        <i className="sk" style={{ width: "62%", height: 34, marginTop: 26 }} /><i className="sk" style={{ width: "44%", height: 14, marginTop: 10 }} />
        {[0, 1, 2].map((k) => <i key={k} className="sk" style={{ height: 64, marginTop: 18, borderRadius: 14 }} />)}
      </div>
    </div>
  );
  // WFM_MODE=tech: the mobile workplace of the WFM brief («Мой день · Материалы · Профиль», the steps go to WFM of the tech module)
  if (d.wfm === "tech") return <WfmInstallerApp d={d} id={id} onReload={load} onLogout={onLogout}
    who={!fixed && all.length > 1 ? <label className="ins__who">Смотреть как<select value={id} onChange={(e) => setId(e.target.value)}>{all.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label> : null} />;
  const jobs = d.jobs as any[];
  const active = jobs.filter((j) => j.state !== "completed");
  const done = jobs.filter((j) => j.state === "completed");
  const i = d.installer;
  const avs: Record<string, string> = d.availabilities ?? {};
  const away = (i.availability ?? "onShift") !== "onShift";
  const job = openJob ? jobs.find((j) => j.id === openJob) : null;
  const sheets = <>
    {decl && <DeclineSheet j={decl} onCancel={() => setDecl(undefined)} onSend={decline} />}
    {prof && <ProfileSheet i={i} avs={avs} active={active.length} done={done.length} onClose={() => setProf(false)} onLogout={onLogout} onAvail={setAvail}
      onView={(v) => { setView(v); setOpenJob(null); setProf(false); }} />}
  </>;
  if (job) return (
    <div className="screen ins ins--job">
      <Bar right={<LangSwitch light />} />
      <JobCard j={job} busy={busy === job.id} err={err} onBack={() => setOpenJob(null)} onStep={() => step(job)} onDecline={() => setDecl(job)}
        onMark={(item, done) => call(job, "checklist", { item, done })} onTest={() => call(job, "test")} onCantFix={(reason) => cantFix(job, reason)} onRefresh={load} />
      {sheets}
    </div>
  );
  const list = view === "active" ? active : done;
  const f = flt[view];
  const setF = (x: Partial<{ street: string; day: string }>) => setFlt({ ...flt, [view]: { ...f, ...x } });
  const streets = [...new Set(list.map(streetOf).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, "ru"));
  const days = [...new Set<string>(list.map(dayOf).filter(Boolean))].sort((a, b) => (view === "active" ? a.localeCompare(b) : b.localeCompare(a)));
  const noAddr = list.some((j: any) => !streetOf(j));
  const dayCounts: Record<string, number> = {};
  for (const j of list.filter((j: any) => !f.street || (f.street === NO_ADDR ? !streetOf(j) : streetOf(j) === f.street))) { const x = dayOf(j); if (x) dayCounts[x] = (dayCounts[x] ?? 0) + 1; }
  const shown = list.filter((j: any) => (!f.street || (f.street === NO_ADDR ? !streetOf(j) : streetOf(j) === f.street)) && (!f.day || dayOf(j) === f.day));
  const nFlt = Number(!!f.street) + Number(!!f.day);
  return (
    <div className="screen ins">
      <Bar right={<LangSwitch light />} />
      {toast && <div className="ia__toast" role="status"><Icon name="bolt" /><div><b>Новая заявка {toast.id}</b><span>{toast.address}</span></div></div>}
      <div className="ins__body">
        <button type="button" className="ins__me" onClick={() => setProf(true)} aria-haspopup="dialog" aria-label={`${i.name}: профиль и статус`}>
          <b>{i.name}</b>
          <span className="ins__meta"><Avail i={i} all={avs} /><i className="ins__sep" aria-hidden="true" /><span className="ins__rt"><Icon name="star" />{String(i.rating).replace(".", ",")}</span></span>
        </button>
        {!fixed && all.length > 1 && <label className="ins__who">Смотреть как<select value={id} onChange={(e) => setId(e.target.value)}>{all.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
        <h1 className="ins__h">Мои наряды</h1>
        <p className="ins__date"><span>{wdf(d.today)}</span>, <Dt iso={d.today} /></p>
        {away && <div className="ins__away" role="status"><b>Вы не на смене</b><span>Новые наряды не назначаются{i.availableFrom ? <> до <Dt iso={i.availableFrom} /></> : null}.</span><button type="button" className="lnk" onClick={() => setAvail("onShift")}>Выйти на смену</button></div>}
        {err && <div className="err">{err}</div>}
        <div className="ins__tabs" role="tablist" aria-label="Наряды" style={{ ["--i" as any]: view === "active" ? 0 : 1 }}>
          <button role="tab" aria-selected={view === "active"} className={view === "active" ? "on" : ""} onClick={() => setView("active")}>Активные <span className="ins__n">{active.length}</span></button>
          <button role="tab" aria-selected={view === "done"} className={view === "done" ? "on" : ""} onClick={() => setView("done")}>Выполненные <span className="ins__n">{done.length}</span></button>
          <i className="ins__ind" aria-hidden="true" />
        </div>
        {list.length > 0 && <button type="button" className={`ins__flt ${fOpen ? "on" : ""}`} aria-expanded={fOpen} onClick={() => setFOpen(!fOpen)}><Icon name="filter" />Фильтры{nFlt ? <b>{nFlt}</b> : null}</button>}
        {fOpen && list.length > 0 && <div className="jf">
          <label><span>Улица</span><select value={f.street} onChange={(e) => setF({ street: e.target.value })}><option value="">Все улицы</option>{streets.map((x) => <option key={x} value={x}>{x}</option>)}{noAddr && <option value={NO_ADDR}>Адрес уточняется</option>}</select></label>
          <DayPicker days={days} counts={dayCounts} value={f.day} today={d.today} onChange={(x) => setF({ day: x })} />
          {nFlt > 0 && <button className="lnk jf__x" onClick={() => setF({ street: "", day: "" })}>Сбросить</button>}
        </div>}
        {passed && view === "active" && <div className="passed" role="status"><Icon name="swap" /><div><b>Заявка {passed.workOrder} передана</b><span>Система назначила {passed.to.name} (<Icon name="star" /> {passed.to.rating}) на то же время. Абонент получил SMS.</span>
          <button className="lnk" onClick={() => { setPassed(undefined); setId(passed.to.id); }}>Открыть приложение {passed.to.name} →</button></div></div>}
        {!list.length && <div className="ins__empty">{view === "active" ? "Новых нарядов нет. Когда абонент выберет время, наряд появится здесь сам." : "Выполненных нарядов пока нет."}</div>}
        {list.length > 0 && !shown.length && <div className="ins__empty">По фильтру ничего не найдено.</div>}
        <ul className="jl" key={view}>
          {shown.map((j: any, k: number) => {
            const [label, cls] = stateOf(j);
            const day = dayOf(j);
            return <li key={j.id} style={{ ["--k" as any]: Math.min(k, 8) }}><button type="button" className={`jrow ${toast?.id === j.id ? "jrow--fresh" : ""}`} onClick={() => open(j.id)}>
              <Icon name="pin" />
              <span className="jrow__t"><b>{titleOf(j)}</b><span>с. Маншук</span><small><span translate="no">{j.id}</span>{j.state !== "completed" && day ? <> · <Dt iso={day} /> {timeOf(j)}</> : null}</small></span>
              <span className={`chip2 chip2--${cls}`}>{label}</span><Icon name="chev" />
            </button></li>;
          })}
        </ul>
      </div>
      {sheets}
    </div>
  );
}

/** the order's geoLocation «lat,lon» on the village map (the point the subscriber marked, or where his phone was) */
const pointOf = (geo?: string | null) => { const m = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/.exec(geo ?? ""); return m ? geoToMap(Number(m[1]), Number(m[2])) : null; };
/** a job (the mockup's right screen): title, status, the place on the plan, route, visit, subscriber, tariff, details, the next step */
function JobCard({ j, busy, err, onBack, onStep, onDecline, onMark, onTest, onCantFix, onRefresh }: { j: any; busy: boolean; err?: string; onBack: () => void; onStep: () => void; onDecline: () => void;
  onMark: (item: string, done: boolean) => void; onTest: () => void; onCantFix: (reason: string) => void; onRefresh: () => void }) {
  const [why, setWhy] = useState<string | null>(null);
  const n = NEXT[j.stage];
  const test = j.test;
  const kz = useLang() === "kk";
  // the lines with numbers are written per language (the dictionary translates fixed texts only)
  const runTitle = test ? (kz ? `Жүйе қызметті тексеріп жатыр · ${test.maxAttempts} әрекеттің ${test.attempts}-і` : `Система проверяет услугу · попытка ${test.attempts} из ${test.maxAttempts}`) : "";
  const failTitle = test ? (kz ? `Қызмет жұмыс істемейді: ${test.maxAttempts} әрекет сәтсіз` : `Услуга не работает: ${test.maxAttempts} попытки не прошли`) : "";
  // the attempts of a running test appear one by one: ask the server again until it is over
  useEffect(() => { if (test?.state !== "running") return; const k = setInterval(onRefresh, 700); return () => clearInterval(k); }, [test?.state, onRefresh]);
  const listDone = (j.checklist ?? []).filter((x: any) => x.done).length, listAll = (j.checklist ?? []).length;
  const stepNo = j.stage === "assigned" ? 0 : j.stage === "accepted" ? 1 : j.stage === "enRoute" ? 2 : !test ? (listDone < listAll ? 3 : 4) : test.state === "passed" ? 5 : 4;
  const [label, cls] = stateOf(j);
  const day = dayOf(j);
  const phone = j.customer?.phone ? String(j.customer.phone).replace(/\s/g, "") : null;
  const route = j.geo ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(j.geo)}` : null;
  const house = j.addressId?.startsWith("MNS-") ? j.addressId.slice(4) : null;
  return (
    <div className="ins__body jd">
      <button type="button" className="ins__back" onClick={onBack}><Icon name="back" />Мои наряды</button>
      <h1 className="jd__t">{titleOf(j)}</h1>
      <p className="jd__s">с. Маншук</p>
      <span className={`chip2 chip2--${cls} jd__chip`}>{label}</span>
      {house && <MiniMap house={house} accuracyM={j.geoAccuracyM ? Number(j.geoAccuracyM) : null} point={pointOf(j.geo)} />}
      <div className="jd__geo">
        <span>{j.geoAccuracyM ? `Точность геопозиции ±${j.geoAccuracyM} м` : j.geo ? "Точка отмечена абонентом на карте" : "Геопозиции нет — по адресу"}</span>
        {route ? <a className="b-out" href={route} target="_blank" rel="noreferrer"><Icon name="navigate" />Маршрут</a> : null}
      </div>
      <dl className="jd__rows">
        <div><dt>Плановый визит</dt><dd>{day ? <><Dt iso={day} />{timeOf(j) ? `, ${timeOf(j)}` : ""}</> : "—"}</dd></div>
        {j.state === "completed" && <div><dt>Интернет включён</dt><dd>{j.productStatus === "active" ? <Dt iso={j.activationDate ?? j.completionDate} /> : <span className="muted">OSS включает…</span>}</dd></div>}
        <div><dt>Абонент</dt><dd className="jd__who"><b>{j.customer?.name ?? "—"}</b>{phone && <a className="b-out" href={`tel:${phone}`}><Icon name="phone" />Позвонить</a>}</dd></div>
        <div><dt>Тариф</dt><dd>{j.tariff ?? "Услуга"}{speedOf(j.profile) ? <span className="nw"> · {speedOf(j.profile)} Мбит/с</span> : null}</dd></div>
      </dl>
      <details className="jd__more">
        <summary><span><b>Детали наряда</b><small translate="no">{j.id}</small></span><Icon name="chev" /></summary>
        <dl className="jd__rows jd__rows--sm">
          <div><dt>Заказ</dt><dd translate="no">{j.order ?? "—"}</dd></div>
          <div><dt>Лицевой счёт</dt><dd translate="no">{j.account ?? "—"}</dd></div>
          <div><dt>Работа</dt><dd>Взять ONT со склада, проложить дроп, зарегистрировать ONT</dd></div>
          {j.declinedBy?.length > 0 && <div><dt>Передана</dt><dd>{j.declinedBy.at(-1)}</dd></div>}
          {house && <div><dt>Карта сети</dt><dd><a href={`/map/manshuk/#obj=${house}`} target="_blank" rel="noreferrer">Открыть дом на карте ↗</a></dd></div>}
        </dl>
      </details>
      {err && <div className="err">{err}</div>}
      {j.state !== "completed" && n && <div className="jd__act">
        <ol className="job__steps job__steps--6">{STEPS.map((s, k) => <li key={s} className={k < stepNo ? "on" : k === stepNo ? "cur" : ""}>{s}</li>)}</ol>
        {j.stage === "onSite" && <div className="ck" role="group" aria-label="Чек-лист монтажа">
          <div className="ck__h"><b>Чек-лист</b><span translate="no">{kz ? `${listAll + 1}-ден ${listDone + (test?.state === "passed" ? 1 : 0)}` : `${listDone + (test?.state === "passed" ? 1 : 0)} из ${listAll + 1}`}</span></div>
          {(j.checklist ?? []).map((x: any) => <label key={x.key} className={`ck__i ${x.done ? "on" : ""}`}>
            <input type="checkbox" checked={x.done} disabled={busy || !!test && test.state !== "failed"} onChange={(e) => onMark(x.key, e.target.checked)} /><i aria-hidden="true"><Icon name="check" /></i><span>{x.name}</span></label>)}
          <div className={`ck__i ck__i--sys ${test?.state === "passed" ? "on" : ""}`} aria-disabled="true"><i aria-hidden="true"><Icon name="check" /></i><span>{j.systemCheck}<small>ставит система, нажать нельзя</small></span></div>
        </div>}
        {j.stage === "onSite" && test?.state === "running" && <div className="st st--run" role="status"><span className="spin" /><div><b translate="no">{runTitle}</b><span>Не уходите — «Выполнено» откроется, когда система подтвердит, что интернет работает.</span>
          <div className="st__att">{Array.from({ length: test.maxAttempts }, (_, k) => <i key={k} className={k < (test.failedAttempts ?? 0) ? "bad" : k === test.attempts - 1 ? "run" : ""} />)}</div></div></div>}
        {j.stage === "onSite" && test?.state === "failed" && <div className="st st--bad" role="alert"><div>
          <b translate="no">{failTitle}</b>
          <dl className="st__dl"><dt>Что нарушено</dt><dd>{test.diagnosis.broken}</dd><dt>Вероятная причина</dt><dd>{test.diagnosis.cause}</dd><dt>Что проверить</dt><dd>{test.diagnosis.check}</dd></dl>
          {test.generated && <small className="muted">Значения — симулятор OSS (демо)</small>}</div></div>}
        {j.stage === "onSite" && test?.state === "passed" && <div className="st st--ok" role="status"><Icon name="check" /><div><b>{test.title}</b>
          {test.checks?.length > 0 && <ul className="st__ck">{test.checks.map((c: any) => <li key={c.name}><span>{c.name}</span>: <b translate="no">{c.value === "да" ? (kz ? "иә" : "да") : c.value}</b></li>)}</ul>}
          {test.generated && <small className="muted">Значения — симулятор OSS (демо)</small>}</div></div>}
        {j.stage !== "onSite" && <button className="b" disabled={busy} onClick={onStep}><Icon name={n.icon} />{busy ? "Отправляем…" : n.label}</button>}
        {j.stage === "onSite" && !test && <button className="b" disabled={busy || listDone < listAll} onClick={onTest}><Icon name="router" />{busy ? "Отправляем…" : "Монтаж готов — проверить услугу"}</button>}
        {j.stage === "onSite" && test?.state === "failed" && j.state === "held" && <div className="st st--run" role="status"><Icon name="clock" /><div><b>Работа на паузе: ждёт сети</b><span>Разбирает оператор центра управления. Заказ в работе, услуга не включена, ONT за абонентом.</span>{j.note ? <small className="muted">{j.note}</small> : null}</div></div>}
        {j.stage === "onSite" && test?.state === "failed" && j.state !== "held" && <>
          <button className="b" disabled={busy} onClick={onTest}><Icon name="check" />{busy ? "Отправляем…" : "Исправил — повторить тест"}</button>
          {why === null ? <button className="b b--ghost2" disabled={busy} onClick={() => setWhy("")}><Icon name="alert" />Не могу исправить</button> : <div className="cfx">
            <b className="cfx__h">Почему не можете исправить?</b>
            <div className="cfx__o">{["Авария на ветке", "BNG не применил профиль"].map((r) => <button key={r} type="button" className={why === r ? "on" : ""} aria-pressed={why === r} onClick={() => setWhy(r)}>{r}</button>)}</div>
            <input className="in" placeholder="Или опишите причину" value={["Авария на ветке", "BNG не применил профиль"].includes(why) ? "" : why} onChange={(e) => setWhy(e.target.value)} />
            <button className="b b--warn" disabled={busy || !why.trim()} onClick={() => onCantFix(why.trim())}>Передать оператору центра управления</button>
            <button className="b b--ghost2" disabled={busy} onClick={() => setWhy(null)}>Отмена</button></div>}</>}
        {j.stage === "onSite" && test && <button className="b" disabled={busy || test.state !== "passed"} onClick={onStep}><Icon name="check" />{busy && test.state === "passed" ? "Закрываем наряд…" : "Выполнено"}</button>}
        {j.stage !== "onSite" && <button className="b b--ghost2 job__pass" disabled={busy} onClick={onDecline}><Icon name="swap" />Передать заявку</button>}
      </div>}
    </div>
  );
}

/** the flat plan of the village around the house (public/map/manshuk-geo.json, made by map:import): streets, houses, the pin
 *  and the accuracy of the subscriber's geolocation as a circle; the street of the house is written along it */
/** the plan around a house (from the village map): streets, the neighbours, the house in emerald with a pin. span — how many map
 *  units the frame is wide (250 ≈ 500 m); point — where the subscriber marked the gate on the map (a small emerald dot);
 *  bare — a thumbnail: no street name, no accuracy ring */
export function MiniMap({ house, accuracyM = null, span = 250, point, bare }: { house: string; accuracyM?: number | null; span?: number; point?: { x: number; y: number } | null; bare?: boolean }) {
  const [g, setG] = useState<any>();
  useEffect(() => { mapGeo().then(setG); }, []);
  if (!g) return <div className="mm mm--sk" aria-hidden="true" />;
  const h = g.houses.find((x: any) => x.id === house);
  if (!h) return null;
  const W = span, H = W * 8 / 15, x0 = h.x - W / 2, y0 = h.y - H / 2;
  const near = g.houses.filter((x: any) => Math.abs(x.x - h.x) < W && Math.abs(x.y - h.y) < H);
  const st = g.streets.find((s: any) => s.n === h.street);
  const path = (p: number[][]) => p.map((q, k) => `${k ? "L" : "M"}${q[0]} ${q[1]}`).join("");
  const r = accuracyM ? Math.min(60, Math.max(6, accuracyM / g.unitM)) : 0;
  // the label runs the way the street is read (left to right)
  const lp: number[][] | null = st ? (st.p[0][0] <= st.p.at(-1)[0] ? st.p : [...st.p].reverse()) : null;
  // where along the street the house is; the label is set beside it, wholly inside the frame (tried on both sides, nearest first)
  let at = -1;
  if (lp && !bare) {
    const segs = lp.slice(1).map((q, k) => ({ a: lp[k], b: q, L: Math.hypot(q[0] - lp[k][0], q[1] - lp[k][1]) }));
    const total = segs.reduce((m, x) => m + x.L, 0);
    const pt = (len: number) => { let r = Math.max(0, Math.min(total, len)); for (const x of segs) { if (r <= x.L) { const t = r / x.L; return [x.a[0] + (x.b[0] - x.a[0]) * t, x.a[1] + (x.b[1] - x.a[1]) * t]; } r -= x.L; } return lp.at(-1)!; };
    let best = 1e9, run = 0, me = 0;
    for (const x of segs) { const dx = x.b[0] - x.a[0], dy = x.b[1] - x.a[1];
      const t = Math.max(0, Math.min(1, ((h.x - x.a[0]) * dx + (h.y - x.a[1]) * dy) / (x.L * x.L))), dist = Math.hypot(x.a[0] + t * dx - h.x, x.a[1] + t * dy - h.y);
      if (dist < best) { best = dist; me = run + t * x.L; } run += x.L; }
    const half = (`ул. ${h.street}`.length * 6.2 * .56) / 2, m = 5;
    const inside = (p: number[]) => p[0] > x0 + m && p[0] < x0 + W - m && p[1] > y0 + m && p[1] < y0 + H - m;
    for (const off of [-34, 34, -52, 52, -20, 20]) { const c = me + off; if (c - half >= 0 && c + half <= total && inside(pt(c - half)) && inside(pt(c + half))) { at = c; break; } }
  }
  return (
    <div className="mm" role="img" aria-label={`План: ${h.street}, ${h.number}`}>
      <svg viewBox={`${x0} ${y0} ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
        <rect x={x0} y={y0} width={W} height={H} className="mm__bg" />
        {g.streets.map((s: any) => <path key={s.n} d={path(s.p)} className={`mm__st ${s.main ? "mm__st--main" : ""}`} />)}
        {near.map((x: any) => <rect key={x.id} x={x.x - 4.5} y={x.y - 3.5} width={9} height={7} rx={.8} transform={`rotate(${x.a} ${x.x} ${x.y})`} className={x.id === house ? "mm__h mm__h--me" : "mm__h"} />)}
        {lp && at >= 0 && <><path id={`mm-${house}`} d={path(lp)} fill="none" stroke="none" /><text className="mm__lbl" dy="2.2"><textPath href={`#mm-${house}`} startOffset={at} textAnchor="middle">ул. {h.street}</textPath></text></>}
        {r > 0 && !bare && <circle cx={h.x} cy={h.y} r={r} className="mm__acc" />}
        {point && Math.abs(point.x - h.x) < W / 2 && Math.abs(point.y - h.y) < H / 2 && <g className="mm__pt"><circle cx={point.x} cy={point.y} r={span / 46} /><circle cx={point.x} cy={point.y} r={span / 110} /></g>}
        <g className="mm__pin" transform={`translate(${h.x} ${h.y}) scale(${2.1 * span / 250})`}><g className="mm__drop"><path d="M0 0C-1.2-2.4-4.6-5.2-4.6-8.6a4.6 4.6 0 0 1 9.2 0C4.6-5.2 1.2-2.4 0 0Z" /><circle cy={-8.6} r={1.7} /></g></g>
      </svg>
    </div>
  );
}

/** «Профиль инсталлятора» (the mockup): who he is, his status — he changes it here, the office in the console — his jobs, work data, sign-out */
function ProfileSheet({ i, avs, active, done, onClose, onLogout, onAvail, onView }: { i: any; avs: Record<string, string>; active: number; done: number; onClose: () => void; onLogout?: () => void;
  onAvail: (a: string, from?: string) => Promise<boolean>; onView: (v: "active" | "done") => void }) {
  const [pick, setPick] = useState(false);
  const [sel, setSel] = useState<string>(i.availability ?? "onShift");
  const [from, setFrom] = useState<string>(i.availableFrom ?? "");
  const [saving, setSaving] = useState(false);
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  const save = async (a = sel, f = from) => { setSaving(true); const ok = await onAvail(a, a === "onShift" ? undefined : f); setSaving(false); if (ok) setPick(false); };
  const changed = !!i.availabilityDate;
  return (
    <div className="sheet" onClick={onClose}><div className="sheet__p pf2" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Профиль инсталлятора">
      <i className="pf2__grip" aria-hidden="true" />
      <div className="pf2__h"><h2>Профиль инсталлятора</h2><button type="button" className="pf2__x" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button></div>
      <div className="pf2__me">
        <span className="pf2__ava" aria-hidden="true">{initials(i.name)}</span>
        <div><b>{i.name}</b><span>{i.kind === "partner" ? "Партнёр DALACOM" : "Штатный инсталлятор DALACOM"}</span>
          <button type="button" className="pf2__st" aria-expanded={pick} onClick={() => { setSel(i.availability ?? "onShift"); setFrom(i.availableFrom ?? ""); setPick(!pick); }}><Avail i={i} all={avs} /><span className="pf2__chg">Изменить</span></button></div>
      </div>
      {pick && <div className="pf2__pick">
        <div role="radiogroup" aria-label="Статус">
          {Object.entries(avs).map(([k, l]) => <label key={k} className={`pf2__opt ${sel === k ? "on" : ""}`}><input type="radio" name="avail" value={k} checked={sel === k} onChange={() => setSel(k)} /><span className={`av av--${AV_TONE[k] ?? "off"}`}><i aria-hidden="true" />{l}</span></label>)}
        </div>
        {sel !== "onShift" && <label className="pf2__from"><span>Выйду на работу</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><small>Необязательно. С этого дня система снова будет назначать вам наряды.</small></label>}
        <button className="b" disabled={saving || (sel === (i.availability ?? "onShift") && (sel === "onShift" || from === (i.availableFrom ?? "")))} onClick={() => save()}>{saving ? "Сохраняем…" : "Сохранить статус"}</button>
      </div>}
      {!pick && changed && i.availabilityBy && <p className="pf2__by">Статус изменил: {i.availabilityBy} · <Dt iso={i.availabilityDate.slice(0, 10)} /></p>}
      <h3 className="pf2__s">Мои наряды</h3>
      <div className="pf2__kpi">
        <button type="button" onClick={() => onView("active")}><b>{active}</b><span>Активные</span><Icon name="chev" /></button>
        <button type="button" onClick={() => onView("done")}><b>{done}</b><span>Выполненные</span><Icon name="chev" /></button>
      </div>
      <h3 className="pf2__s">Рабочие данные</h3>
      <dl className="pf2__rows">
        <div><dt>Табельный номер</dt><dd translate="no">{i.id}</dd></div>
        <div><dt>Рабочий телефон</dt><dd translate="no">{i.phone ?? "—"}</dd></div>
        <div><dt>Рейтинг</dt><dd><Icon name="star" />{String(i.rating).replace(".", ",")}</dd></div>
      </dl>
      {onLogout && <button type="button" className="pf2__out" onClick={onLogout}><Icon name="logout" />Выйти из приложения</button>}
    </div></div>
  );
}

const REASONS: [string, string][] = [["sick", "Заболел"], ["car", "Сломалась машина"], ["delayed", "Задерживаюсь на другом объекте"], ["family", "Семейные обстоятельства"], ["other", "Другое"]];
function DeclineSheet({ j, onCancel, onSend }: { j: any; onCancel: () => void; onSend: (reason: string, comment: string) => void }) {
  const [r, setR] = useState("");
  const [c, setC] = useState("");
  return (
    <div className="sheet" onClick={onCancel}><div className="sheet__p" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Передать заявку">
      <h2>Передать заявку</h2>
      <div className="hint">{j.id} · {j.address}. Укажите причину — система сразу передаст заявку другому свободному инсталлятору, время визита для абонента не изменится.</div>
      <div className="reasons">{REASONS.map(([k, l]) => <label key={k} className={`reason ${r === k ? "on" : ""}`}><input type="radio" name="reason" value={k} checked={r === k} onChange={() => setR(k)} />{l}</label>)}</div>
      <textarea className="in in--ta" value={c} onChange={(e) => setC(e.target.value)} placeholder={r === "other" ? "Опишите причину" : "Комментарий (необязательно)"} rows={2} />
      <button className="b" disabled={!r || (r === "other" && c.trim().length < 3)} onClick={() => onSend(r, c)}>Передать заявку другому инсталлятору</button>
      <button className="b b--ghost2" onClick={onCancel}>Отмена</button>
    </div></div>
  );
}

const NO_ADDR = "__none";
/** улица из адреса заявки: «Маншук, Целинная, д. 1» → «Целинная» */
const streetOf = (j: any): string | null => {
  const parts = String(j.address ?? "").split(",").map((x) => x.trim()).filter(Boolean).filter((x) => !/^(с\.|пос|Маншук)/i.test(x) && !/^(д\.|дом|кв\.)/i.test(x));
  return parts[0] ?? null;
};
/** день визита заявки (как на карточке): слот → желаемая дата → дата выполнения */
const dayOf = (j: any): string => String(j.slot?.startDateTime ?? j.requestedStartDate ?? j.completionDate ?? "").slice(0, 10);
const dayLabel = (x: string, today: string) => `${dd(x)}, ${WD[new Date(`${x}T12:00:00Z`).getUTCDay()]}${x === today ? " · сегодня" : ""}`;

/** фильтр «День визита» как календарь: месяц, дни с заявками отмечены точкой и числом, остальные неактивны */
function DayPicker({ days, counts, value, today, onChange }: { days: string[]; counts: Record<string, number>; value: string; today: string; onChange: (d: string) => void }) {
  const [open, setOpen] = useState(false);
  const start = value || days[0] || today;
  const [ym, setYm] = useState(() => start.slice(0, 7));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", out); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", out); document.removeEventListener("keydown", esc); };
  }, [open]);
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;                       // неделя с понедельника
  const total = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: total }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
  const shift = (k: number) => { const t = new Date(Date.UTC(y, m - 1 + k, 1)); setYm(t.toISOString().slice(0, 7)); };
  const has = new Set(days);
  const inMonth = days.filter((x) => x.startsWith(ym)).length;
  return (
    <div className="dp" ref={box}>
      <span className="dp__l">День визита</span>
      <button type="button" className={`dp__f ${value ? "on" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => { if (!open) setYm((value || days[0] || today).slice(0, 7)); setOpen(!open); }}>
        <Icon name="clock" /><span>{value ? dayLabel(value, today) : "Все дни"}</span>
      </button>
      {open && <div className="dpc" role="dialog" aria-label="Выбор дня визита">
        <div className="dpc__h">
          <button type="button" className="dpc__nav" onClick={() => shift(-1)} aria-label="Предыдущий месяц">‹</button>
          <b>{MONTHS_FULL[m - 1]} {y}</b>
          <button type="button" className="dpc__nav" onClick={() => shift(1)} aria-label="Следующий месяц">›</button>
        </div>
        <div className="dpc__w">{["пн", "вт", "ср", "чт", "пт", "сб", "вс"].map((w) => <span key={w}>{w}</span>)}</div>
        <div className="dpc__g">{cells.map((c, i) => c === null ? <span key={i} /> : (
          <button key={c} type="button" disabled={!has.has(c)} onClick={() => { onChange(c === value ? "" : c); setOpen(false); }}
            className={`dpc__d ${c === value ? "sel" : ""} ${c === today ? "today" : ""} ${has.has(c) ? "has" : ""}`}
            aria-label={`${dayLabel(c, today)}${counts[c] ? `, заявок: ${counts[c]}` : ""}`} aria-pressed={c === value}>
            {Number(c.slice(8))}{has.has(c) && <i>{counts[c] ?? ""}</i>}
          </button>))}
        </div>
        <div className="dpc__f">
          <span className="muted">{inMonth ? `Дней с заявками: ${inMonth}` : "В этом месяце заявок нет"}</span>
          <button type="button" className="lnk" onClick={() => { onChange(""); setOpen(false); }}>Все дни</button>
        </div>
      </div>}
    </div>
  );
}
