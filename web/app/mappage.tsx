/**
 * The network map of с. Маншук on a full page: the public /map/ (site, the installer's «Открыть дом на карте») and the console
 * «Схема села». The 3D village map with its network (map3d.tsx network: the ВПТС houses, cables, poles, cabinets, the OLT). A tap on a house (or /map/#ADDR-MNS-048) → its card:
 * TMF645 says whether DALACOM can connect it, the cabinet and drop from the scheme → «Подключить этот дом» opens the app
 * on the tariff step with that address chosen (/app/?addr=…).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons.tsx";
import { TA } from "./shared.tsx";
import { houseLabel, useSubs, useVpts, type VHouse } from "./vmap.tsx";
import { Map3D, type Map3DApi } from "./map3d.tsx";
import { Skeleton, SkeletonBlock, SkeletonText } from "./skeleton.tsx";

const SERVICE = { id: "CFS_InternetAccess_GPON", name: "Домашний интернет GPON", "@referredType": "ServiceSpecification" };
const charOf = (svc: any, n: string) => svc?.serviceCharacteristic?.find((c: any) => c.name === n)?.value;
async function check(h: VHouse) {
  const r = await fetch(TA.sq, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instantSyncQualification: true, provideUnavailabilityReason: true,
    serviceQualificationItem: [{ id: "1", service: { serviceSpecification: SERVICE, place: [{ id: h.id, role: "installationAddress", "@referredType": "GeographicAddress" }] } }] }) });
  if (!r.ok) throw new Error(String(r.status));
  const it = (await r.json()).serviceQualificationItem[0];
  return { ok: it.qualificationResult === "qualified", why: it.eligibilityUnavailabilityReason?.[0] as { code: string; label: string } | undefined,
    cabinet: it.service?.supportingResource?.[0]?.name as string | undefined, drop: charOf(it.service, "dropLength") as number | undefined, pole: charOf(it.service, "dropPole") as string | undefined,
    flats: Number(charOf(it.service, "flatCount") ?? 0) || undefined };
}
const KIND: Record<string, string> = { жилой: "Жилой дом", прочее: "Строение", школа: "Школа", админ: "Административное здание", ФАП: "ФАП" };

/** the staff house card (console only): the loader comes from the console with the employee's rights; the public map has none */
export type CardLoader = (addressId: string) => Promise<any>;
export function MapPage({ embedded, onConnect, loadCard }: { embedded?: boolean; onConnect?: (id: string) => void; loadCard?: CardLoader }) {
  const data = useVpts();
  const subs = useSubs();
  const map = useRef<Map3DApi>(null);
  const [sel, setSel] = useState<VHouse | null>(null);
  const [v, setV] = useState<Awaited<ReturnType<typeof check>> | null | "err">(null);
  const [q, setQ] = useState("");
  const [card, setCard] = useState<any | null | "err">(null);
  const ask = useRef(0);
  const pick = useCallback((h: VHouse | null) => {
    const n = ++ask.current; setSel(h); setV(null); setCard(null);
    if (h && loadCard) loadCard(h.id).then((x) => n === ask.current && setCard(x), () => n === ask.current && setCard("err"));
    if (!embedded) history.replaceState(null, "", h ? `#${h.id}` : location.pathname + location.search);
    if (h) check(h).then((x) => n === ask.current && setV(x), () => n === ask.current && setV("err"));
  }, [embedded, loadCard]);
  useEffect(() => { const id = decodeURIComponent(location.hash.slice(1)); if (data && id) { const h = data.houses.find((x) => x.id === id); if (h) pick(h); } }, [data]);
  const norm = (x: string) => x.toLowerCase().replace(/ё/g, "е").replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  const found = useMemo(() => (q.trim() && data ? data.houses.filter((h) => norm(`${houseLabel(h)} ${h.name} ${h.code ?? ""} ${h.cabinet ?? ""}`).includes(norm(q))).slice(0, 7) : []), [q, data]);
  const stats = useMemo(() => {
    if (!data) return null;
    const c = (f: string) => data.houses.filter((h) => h.feasibility === f).length;
    return { houses: data.houses.length, can: c("confirmed"), far: c("out_of_zone"), subs: Object.values(subs).filter((s) => s !== "pending").length };
  }, [data, subs]);
  const go = (id: string) => (onConnect ? onConnect(id) : window.open(`/app/?addr=${encodeURIComponent(id)}`, "_blank", "noopener"));
  const ok = v && v !== "err" ? v : null;
  return (
    <div className={`mp ${embedded ? "mp--in" : ""}`}>
      <div className="mp__map"><Map3D ref={map} pad={embedded ? { top: 70, bottom: 60 } : { top: 110, bottom: 150 }} role={loadCard ? "staff" : "installer"} selected={sel?.id ?? null} onHouse={(id) => { const h = data?.houses.find((x) => x.id === id); if (h) pick(h); }} label="Схема села Маншук: дома и сеть" /></div>
      <header className="mp__top">
        {!embedded && <a className="mp__brand" href="/site/" aria-label="DALACOM"><img src="/brand/icon-32.png" alt="" width={24} height={24} /><b>DALACOM</b></a>}
        <div className="mp__q">
          <label><Icon name="search" /><input type="search" value={q} placeholder="Адрес, номер дома, шкаф" aria-label="Поиск по карте" onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && found[0]) { pick(found[0]); setQ(""); } if (e.key === "Escape") setQ(""); }} /></label>
          {found.length > 0 && <ul aria-label="Найдено">{found.map((h) => <li key={h.id}><button type="button" onClick={() => { pick(h); setQ(""); }}><Icon name="pin" /><span><b translate="no">{houseLabel(h)}</b><small translate="no">{h.code ?? h.id}{h.cabinet ? ` · ${h.cabinet}` : ""}</small></span></button></li>)}</ul>}
        </div>
        {stats && <div className="mp__stats"><span><b translate="no">{stats.houses}</b> домов</span><span><b translate="no">{stats.can}</b> у шкафа</span><span><b translate="no">{stats.subs}</b> абонентов</span></div>}
      </header>
      <div className="mp__leg"><ul className="mleg" aria-label="Цвет крыши"><li><i className="mleg--on" />Подключён</li><li><i className="mleg--can" />Можно подключить</li><li><i className="mleg--wait" />Подключается</li><li><i className="mleg--none" />Далеко от оптики</li><li><i className="mleg--soc" />Соц. объект</li></ul><small>Дома и сеть по исполнительной схеме ВПТС, точность ±20 м</small></div>
      {sel && loadCard && <HouseCard sel={sel} card={card} v={v} onClose={() => pick(null)} onConnect={() => go(sel.id)} />}
      {sel && !loadCard && <section className="mp__card" aria-live="polite" aria-label="Дом">
        <button type="button" className="mp__x" aria-label="Закрыть" onClick={() => pick(null)}><Icon name="close" /></button>
        <h2 translate="no">{sel.title ?? houseLabel(sel)}</h2>
        <p className="mp__s">{KIND[sel.kind] ?? sel.kind}{sel.flats ? ` · ${sel.flats} квартир` : ""} · с. Маншук <span translate="no">· {sel.code ?? sel.id}</span></p>
        <p className={`mp__st mp__st--${v === "err" ? "warn" : !v ? "wait" : ok!.ok ? "ok" : ok!.why?.code === "ALREADY_CONNECTED" ? "on" : "warn"}`}><i aria-hidden="true" />
          {v === "err" ? "Не удалось проверить дом" : !v ? <><span className="sr-only">Проверяем подключение</span><Skeleton w={180} h={14} className="mp__sk" /></> : ok!.ok ? (ok!.flats ? "ONT уже стоит в каждой квартире" : "Подключение доступно") : ok!.why?.label ?? "Подключение недоступно"}</p>
        {(sel.cabinet || sel.dropM != null) && <dl className="mp__dl">
          {sel.cabinet && <><dt>Шкаф</dt><dd translate="no">{sel.cabinet}</dd></>}
          {sel.dropM != null && <><dt>Ввод</dt><dd translate="no">{Math.round(sel.dropM)} м{sel.pole ? ` · опора ${sel.pole}` : ""}</dd></>}
        </dl>}
        {ok?.ok ? <button type="button" className="mp__go" onClick={() => go(sel.id)}>Подключить этот дом<Icon name="arrow" /></button>
          : ok && ["OUT_OF_COVERAGE", "SURVEY_REQUIRED", "NO_FREE_PORT"].includes(ok.why?.code ?? "") ? <button type="button" className="mp__go mp__go--soft" onClick={() => go(sel.id)}>Оставить заявку<Icon name="arrow" /></button> : null}
      </section>}
    </div>
  );
}

/* ───── staff: the full house card, a right slide-out panel (prompt 13.12 §4) ───── */
const tg = (m?: number | null) => (m == null ? null : `${(m / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₸`);
const dmy = (d?: string | null) => (d ? d.slice(0, 10).split("-").reverse().join(".") : null);
const OS: Record<string, string> = { inProgress: "в работе", completed: "исполнен", cancelled: "отменён", acknowledged: "принят", held: "ждёт сети", failed: "ошибка", pending: "ожидает" };
const ST: Record<string, string> = { active: "Активна", pendingActive: "Ждёт активации", suspended: "Приостановлена", terminated: "Отключена", created: "Создана" };
function Row({ k, v, mono }: { k: string; v?: React.ReactNode; mono?: boolean }) {
  return <><dt>{k}</dt><dd className={v == null || v === "" ? "hc__nd" : mono ? "hc__mono" : ""} translate={mono ? "no" : undefined}>{v == null || v === "" ? "нет данных" : v}</dd></>;
}
function HouseCard({ sel, card, v, onClose, onConnect }: { sel: VHouse; card: any | null | "err"; v: any; onClose: () => void; onConnect: () => void }) {
  const c = card && card !== "err" ? card : null;
  const [flat, setFlat] = useState<string | null>(null);
  useEffect(() => setFlat(null), [sel.id]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  const subs: any[] = c?.subscribers ?? [];
  const shown = c?.flats ? subs.filter((x) => flat ? String(x.flat) === flat : false) : subs;
  const g = c?.general;
  return (
    <aside className="hc" aria-label={`Карточка дома ${sel.title ?? houseLabel(sel)}`}>
      <header className="hc__h">
        <div><h2 translate="no">{sel.title ?? houseLabel(sel)}</h2><p className="hc__sub">{g?.kind ?? KIND[sel.kind] ?? sel.kind} · <span translate="no">{sel.code ?? sel.id}</span></p></div>
        <button type="button" className="mp__x" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="hc__body">
        {card === "err" ? <p className="hc__err">Не удалось загрузить карточку — нет прав или сервер недоступен.</p> : !c ? <SkeletonBlock label="Загружаем данные систем" className="hc__skel"><SkeletonText lines={4} /></SkeletonBlock> : <>
          {c.flats && <section className="hc__s"><h3>Подъезды и квартиры</h3>
            {Array.from(new Set(c.flats.map((f: any) => f.entrance ?? 1))).map((en: any) => <div key={en} className="hc__ent"><span className="hc__entk">Подъезд {en}</span>
              <div className="hc__flats">{c.flats.filter((f: any) => (f.entrance ?? 1) === en).map((f: any) => <button key={f.flat} type="button" className={`hc__f ${f.taken ? `is-${f.status}` : ""} ${flat === f.flat ? "on" : ""}`} onClick={() => setFlat(flat === f.flat ? null : f.flat)} aria-pressed={flat === f.flat} title={f.taken ? `${f.account} · ${ST[f.status] ?? f.status}` : "свободна"}>{f.flat}</button>)}</div></div>)}
            {!flat && <p className="hc__hint">Выберите квартиру — откроются абонент, тариф, ONT и линия.</p>}
          </section>}
          <section className="hc__s"><h3>Общая информация</h3><dl className="hc__dl">
            <Row k="Адрес" v={g.address} /><Row k="Населённый пункт" v={g.region} /><Row k="ID адреса" v={g.id} mono /><Row k="Код РКА / схемы" v={g.rka} mono />
            <Row k="Координаты" v={g.lat != null ? `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}` : null} mono /><Row k="Тип объекта" v={g.kind} />
            {g.flatsTotal && <Row k="Квартир" v={`${g.flatsTotal}${g.entrances ? ` · подъездов ${g.entrances}` : ""}${g.floors ? ` · этажей ${g.floors}` : ""}`} />}
            <Row k="Статус" v={g.status} /><Row k="Техническая возможность" v={g.qualification === "qualified" ? g.tech : g.reason?.label ?? g.tech} />
            {c.route && <><Row k="Шкаф" v={c.route.cabinet} mono /><Row k="Ввод" v={c.route.dropM != null ? `${Math.round(c.route.dropM)} м${c.route.pole ? ` · ${c.route.pole}` : ""}` : null} /></>}
          </dl></section>
          {!subs.length && !c.flats && <section className="hc__s"><h3>Абонент</h3><p className="hc__hint">Абонента по этому адресу нет.</p>
            {v && v !== "err" && v.ok && <button type="button" className="mp__go" onClick={onConnect}>Подключить этот дом<Icon name="arrow" /></button>}</section>}
          {shown.map((x: any) => <Sub key={x.subscriber.contract} x={x} />)}
          {c.flats && flat && !shown.length && <section className="hc__s"><h3>Квартира {flat}</h3><p className="hc__hint">Свободна: ONT застройщика стоит, абонента нет.</p></section>}
        </>}
      </div>
    </aside>
  );
}
function Sub({ x }: { x: any }) {
  const s = x.subscriber, b = x.billing, o = x.ont, n = x.infra, h = x.history;
  return <>
    <section className="hc__s"><h3>Абонент{x.flat ? ` · кв. ${x.flat}` : ""}</h3><dl className="hc__dl">
      <Row k="ФИО" v={s.name} /><Row k="Телефон" v={s.phone} mono /><Row k="Лицевой счёт" v={s.account} mono /><Row k="Договор (подписка)" v={s.contract} mono />
      <Row k="Дата" v={dmy(s.contractDate)} /><Row k="Статус" v={ST[s.status] ?? s.status} />
    </dl>
      <div className="hc__acts">
        <a className="hc__a" href={`#/accounts/${s.account}`}><Icon name="user" />Абонент</a><a className="hc__a" href={`#/accounts/${s.account}`}><Icon name="wallet" />Лицевой счёт</a>
        <a className="hc__a" href="#/uto"><Icon name="router" />Оборудование</a><a className="hc__a" href="#/orders"><Icon name="order" />Заказ</a>
        <a className="hc__a" href="#/tickets"><Icon name="chat" />Создать обращение</a><a className="hc__a" href="#/oss-faults"><Icon name="gauge" />Диагностика</a>
      </div></section>
    <section className="hc__s"><h3>Тариф и биллинг</h3><dl className="hc__dl">
      <Row k="Тариф" v={b.tariff} /><Row k="Скорость" v={b.profile} mono /><Row k="Срок" v={b.termMonths ? `${b.termMonths} мес.` : "без договора"} />
      <Row k="Абонплата" v={b.feeMinor != null ? `${tg(b.feeMinor)}/мес` : null} /><Row k="Акция" v={b.promo ? `−${b.promo.percentage} % · месяц ${b.promo.month} из ${b.promo.months} · ${tg(b.promo.priceMinor)}` : "нет"} />
      <Row k="Опции" v={b.options.length ? b.options.join(", ") : "нет"} /><Row k="Модель оплаты" v={b.paymentType === "prepaid" ? "аванс" : b.paymentType === "postpaid" ? "постоплата" : null} />
      <Row k="Баланс" v={tg(b.balanceMinor)} /><Row k="Задолженность" v={b.debtMinor ? `${tg(b.debtMinor)}${b.overdueMinor ? ` · просрочено ${tg(b.overdueMinor)}` : ""}` : "нет"} />
      <Row k={b.next?.kind === "bill" ? "Следующий счёт" : "Следующее списание"} v={b.next ? `${dmy(b.next.date)}${b.next.amountMinor ? ` · ${tg(b.next.amountMinor)}` : ""}${b.next.dueDate ? ` · оплатить до ${dmy(b.next.dueDate)}` : ""}` : null} />
    </dl></section>
    <section className="hc__s"><h3>Оборудование ONT{x.inventorySource ? <small> · {x.inventorySource}</small> : null}</h3><dl className="hc__dl">
      <Row k="Производитель" v={o?.vendor} /><Row k="Модель" v={o?.model} /><Row k="Серийный номер" v={o?.serial} mono /><Row k="MAC" v={o?.mac} mono />
      <Row k="Дата установки" v={dmy(o?.installedAt ?? h.workOrder?.completed)} /><Row k="Статус" v={o?.status} /><Row k="Владелец" v={o?.ownership === "operator" ? "DALACOM" : o?.ownership} />
      <Row k="Оптический уровень" v={o?.optical != null ? `${o.optical} дБм` : null} /><Row k="Последние данные" v={o?.lastSeen} /><Row k="Связь" v={o?.link} />
    </dl></section>
    <section className="hc__s"><h3>Инфраструктура</h3><dl className="hc__dl">
      <Row k="OLT" v={n?.olt} mono /><Row k="PON-порт" v={n?.ponPort} mono /><Row k="Сплиттер" v={n?.splitter} mono /><Row k="ОРКСПн · порт" v={n?.ork ? `${n.ork}${n.orkPort ? ` · порт ${n.orkPort}` : ""}` : null} mono />
      <Row k="Профиль" v={b.profile} mono /><Row k="Трасса" v={n?.path} />
    </dl></section>
    <section className="hc__s"><h3>История</h3><dl className="hc__dl">
      <Row k="Последний заказ" v={h.order ? `${h.order.id} · ${dmy(h.order.date)} · ${OS[h.order.state] ?? h.order.state}` : null} mono />
      <Row k="Наряд" v={h.workOrder ? `${h.workOrder.id} · ${OS[h.workOrder.state] ?? h.workOrder.state}` : x.flat ? "без выезда (ONT застройщика)" : null} mono />
      <Row k="Инсталлятор" v={h.installer ? `${h.installer.name}${h.installer.phone ? ` · ${h.installer.phone}` : ""}` : !h.workOrder && x.flat ? "не нужен — подключение по QR" : null} />
      <Row k="Последний визит" v={dmy(h.workOrder?.completed ?? h.workOrder?.visit)} /><Row k="Активные аварии" v={h.outage ? "есть — авария на линии" : "нет"} />
    </dl>
      {h.events.length > 0 && <ul className="hc__ev">{h.events.map((e: any, i: number) => <li key={i}><time translate="no">{e.at}</time><span>{e.text}</span></li>)}</ul>}
    </section>
  </>;
}
