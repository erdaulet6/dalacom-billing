// Helper — помощник (решения PO R3, R6, D1 — docs/PRODUCT_CATALOG.md; 17.12 — тарифы из каталога, без зашитой сетки):
// тариф (любой интернет-тариф в продаже, в т.ч. новый после согласования) → срок договора (фиксирует цену, скорость не меняет) → SIM-карты (0–9) → ТВ+ (30 дней бесплатно) → «Ваш выбор».
// Всё берётся из каталога TMF620: цены, скорость, сроки предложения (productOfferingTerm[]), лимит SIM, пробный период. Сервер пересчитывает сумму при заказе.
import { useEffect, useRef, useState } from "react";
import { api, D, defaultPlan, internetPlans, planName, priceOf, tgm as tgc, tgp as tgm } from "./shared.tsx";

const TERMS = [0, 12, 24, 36];
export const yearsLabel = (y: number) => (y === 0 ? "без договора" : y === 1 ? "1 год" : `${y} года`);
const YEAR_CARD: Record<number, string> = { 0: "Без договора", 1: "1 год", 2: "2 года", 3: "3 года" };
export const SIM_ID = "PO-MOB-SIM", TV_ID = "PO-TV-PLUS", BUNDLE_ID = "PO-BNDL-CONV";

/** what the subscriber picked: the internet offering, the contract term and its options, with the monthly total and the first month */
/** promo: the TMF671 promotion of a new connection (PROMO-001: −50 % of the internet, first 3 months) — the month price while it runs */
export type Promo = { id: string; name: string; percentage: number; months: number; offMinor: number; internetMinor: number; monthMinor: number };
/** extras — 15.12: the other options of the catalog (created in the CRM): offering id → quantity */
export type Sel = { offering: any; sims: number; tv: boolean; months: number; totalMinor: number; firstMonthMinor: number; promo?: Promo; extras?: Record<string, number> };

/** a small signal meter: n of `of` bars lit — how fast, at a glance */
function Meter({ n, of }: { n: number; of: number }) {
  return <span className="spd__m" aria-hidden="true">{Array.from({ length: of }, (_, k) => <i key={k} className={k < n ? "lit" : ""} style={{ height: `${30 + k * 22}%` }} />)}</span>;
}

/** the monthly sum counts smoothly to its new value (no reload); with «reduce motion» it changes at once */
function Money({ minor }: { minor: number }) {
  const [shown, setShown] = useState(minor);
  const from = useRef(minor);
  useEffect(() => {
    const a = from.current, b = minor;
    if (a === b) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { from.current = b; setShown(b); return; }
    const t0 = performance.now(), ms = 320;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      const v = Math.round((a + (b - a) * e) / 100) * 100;
      setShown(k < 1 ? v : b); from.current = k < 1 ? v : b;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [minor]);
  return <span className="num">{tgc(shown)}</span>;
}

/** onConnect — a standalone Helper with its own «Подключить» button; onChange — inside the checkout (the choice is reported up).
 *  free — the free 1 Mbit/s card is selectable (a preinstalled ONT); initial — the internet offering to start from (default: the middle plan by speed) */
export function Builder({ all, onConnect, onChange, free, initial, initialSims, initialTv, initialMonths, initialExtras }: { all: any[]; onConnect?: (s: Sel) => void;
  onChange?: (s: Sel) => void; free?: boolean; initial?: string; initialSims?: number; initialTv?: boolean; initialMonths?: number; initialExtras?: Record<string, number> }) {
  const by = (id: string) => all.find((t) => t.id === id && t.isSellable);
  const bundle = all.find((t) => t.id === BUNDLE_ID);
  const simLim = bundle?.bundle?.find((b: any) => b.id === SIM_ID) ?? { min: 0, max: 0, default: 0 };
  const tvLim = bundle?.bundle?.find((b: any) => b.id === TV_ID);
  const plans = internetPlans(all);
  const m = plans.find((t) => t.id === initial);
  const [plan, setPlan] = useState<string>(m?.id ?? defaultPlan(all)?.id ?? "");
  const [years, setYears] = useState<number>(initialMonths != null && TERMS.includes(initialMonths) ? TERMS.indexOf(initialMonths) : m ? 0 : 3);
  const [sims, setSims] = useState<number>(initialSims ?? simLim.default ?? 0);
  const [tv, setTv] = useState<boolean>(initialTv ?? !!tvLim?.default);
  const [isFree, setFree] = useState(!!free && initial === "NET-1");
  const offOf = (id: string) => by(id);
  /** the terms the offering allows (TMF620 productOfferingTerm[]) */
  const termsOf = (o: any): number[] => o?.termList?.length ? o.termList : [0];
  const base = by("NET-1"), simOpt = by(SIM_ID), tvOpt = by(TV_ID);
  const paid = offOf(plan);
  useEffect(() => { if (paid && !termsOf(paid).includes(TERMS[years])) setYears(TERMS.indexOf(termsOf(paid)[0])); },
    [paid?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const offering = isFree && base ? base : paid;
  const simUnit = simOpt ? priceOf(simOpt) : 0, tvUnit = tvOpt ? priceOf(tvOpt) : 0;
  const own = offering && offering !== base ? priceOf(offering) : 0;
  // 15.12: на каких тарифах доступна опция — задаёт сотрудник в консоли (addOnFor из каталога); где её нет, блок не показываем
  const simOk = !!simOpt && offering !== base && (!simOpt.addOnFor || simOpt.addOnFor.includes(offering?.id));
  const tvOk = !!tvOpt && offering !== base && (!tvOpt.addOnFor || tvOpt.addOnFor.includes(offering?.id));
  const nSims = simOk ? sims : 0, hasTv = tvOk && tv;
  // 15.12: the other options of the catalog — on sale and allowed on the chosen tariff; a toggle (one) or a counter (several)
  const [ext, setExt] = useState<Record<string, number>>(initialExtras ?? {});
  const extraOpts = all.filter((t) => t.category === "Опции" && t.isSellable && t.id !== SIM_ID && t.id !== TV_ID);
  const extOk = (o: any) => offering !== base && (!o.addOnFor || o.addOnFor.includes(offering?.id));
  const extSel = extraOpts.filter((o) => extOk(o) && (ext[o.id] ?? 0) > 0).map((o) => [o, Math.min(ext[o.id], o.maxQuantity ?? 1)] as [any, number]);
  const extMinor = extSel.reduce((a, [o, n]) => a + priceOf(o) * n, 0);
  const extKey = extSel.map(([o, n]) => `${o.id}:${n}`).join(",");
  const total = own + nSims * simUnit + (hasTv ? tvUnit : 0) + extMinor;
  const trial = hasTv ? tvOpt.trialDays ?? 0 : 0;
  // ONE price source (ТЗ биллинга 13.12, этап 3): the server quote (GET /quote = TMF648-shaped helperQuote) gives every figure of
  // «Ваш выбор», for the contract term picked (term). Until it answers, the same rule shows a preview: promo price of the internet rounded DOWN to a whole tenge.
  const months = offering === base ? 0 : TERMS[years];
  const key = offering && offering !== base ? `${offering.id}|${nSims}|${hasTv ? 1 : 0}|${extKey}|${months}` : "";
  const [q, setQ] = useState<{ key: string; v: any } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const [id, n, t, x, mo] = key.split("|");
    api("GET", `${D}/quote?offering=${encodeURIComponent(id)}&sims=${n}&tv=${t}&term=${mo}${x ? `&extras=${encodeURIComponent(x)}` : ""}`).then((v) => { if (live) setQ({ key, v }); }).catch(() => undefined);
    return () => { live = false; };
  }, [key]);
  const sq = q && q.key === key ? q.v : null;
  const pr = offering && offering !== base ? (sq ? sq.promotion : offering.promotion) : null;
  const offLocal = pr ? own - Math.floor((own * (100 - pr.percentage)) / 100 / 100) * 100 : 0;
  const off = sq?.promotion ? sq.promotion.offMinor : offLocal;
  const totalS = sq ? sq.totalMinor as number : total;
  const promo: Promo | undefined = pr ? { id: pr.id, name: pr.name, percentage: pr.percentage, months: pr.months, offMinor: off, internetMinor: sq?.promotion ? sq.promotion.internetMinor : own - off, monthMinor: sq?.promoMonthMinor ?? totalS - off } : undefined;
  const first = sq ? sq.firstMonthMinor as number : total - (trial >= 30 ? tvUnit : Math.round(tvUnit * trial / 30)) - off;
  const sel = (): Sel => ({ offering, sims: nSims, tv: hasTv, months, totalMinor: totalS, firstMonthMinor: first, promo, extras: Object.fromEntries(extSel.map(([o, n]) => [o.id, n])) });
  useEffect(() => { if (offering) onChange?.(sel()); },
    [offering?.id, nSims, hasTv, totalS, first, off, extKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!paid || !offering) return null;
  const pick = <T,>(set: (v: T) => void) => (v: T) => { setFree(false); set(v); };
  const speed = paid.speed ?? 0;
  const speeds = [...new Set(plans.map((t) => t.speed as number))];

  return (
    <section className={`bld card ${isFree ? "bld--off" : ""}`} aria-label="Helper — помощник">
      <div className="bld__h"><b>Helper — помощник</b><span className="muted small">соберите подключение</span></div>

      <div className="bld__g" role="radiogroup" aria-label="Интернет">
        <h3 className="bld__t">Интернет</h3>
        <div className={`spd ${free && base ? "spd--4" : ""}`}>
          {free && base && <button type="button" role="radio" aria-checked={isFree} className={`spd__c spd__c--free ${isFree ? "on" : ""}`} onClick={() => setFree(true)}>
            <span className="spd__k">Бесплатно</span><span className="spd__v"><b>1</b><small>Мбит/с</small></span><Meter n={1} of={4} /><span className="spd__s">{planName(base)} · 0 ₸</span></button>}
          {plans.map((o) => { const on = !isFree && o.id === plan; return (
            <button key={o.id} type="button" role="radio" aria-checked={on} className={`spd__c ${on ? "on" : ""}`} onClick={() => pick(setPlan)(o.id)}>
              <span className="spd__k">{planName(o)}</span>
              <span className="spd__v"><b>{o.speed}</b><small>Мбит/с</small></span>
              <Meter n={Math.min(4, speeds.indexOf(o.speed) + 2)} of={4} />
            </button>); })}
        </div>
      </div>

      <div className="bld__g" role="radiogroup" aria-label="Срок договора">
        <h3 className="bld__t">Срок договора</h3>
        <span className="bld__st">Договор фиксирует цену на весь срок</span>
        <div className="seg4 seg4--cards">{TERMS.map((mo, y) => { const on = !isFree && y === years; if (!termsOf(paid).includes(mo)) return null; return (
          <button key={mo} type="button" role="radio" aria-checked={on} className={on ? "on" : ""} onClick={() => pick(setYears)(y)}>
            <b>{YEAR_CARD[y]}</b><small>{mo ? "цена фиксирована" : "помесячно"}</small></button>); })}</div>
      </div>

      {simOpt && (simOk || isFree) && <div className="bld__g">
        <h3 className="bld__t">Мобильная связь</h3>
        <span className="bld__st">SIM-карты</span>
        <div className="simst" role="group" aria-label="Количество SIM-карт">
          <button type="button" className="simst__b" disabled={sims <= simLim.min || isFree} onClick={() => pick(setSims)(sims - 1)} aria-label="Меньше SIM-карт">−</button>
          <output className="simst__v" aria-live="polite">{isFree || sims === 0 ? "Получить SIM-карту" : <><b>{sims}</b> SIM</>}</output>
          <button type="button" className="simst__b" disabled={sims >= simLim.max} onClick={() => pick(setSims)(sims + 1)} aria-label="Больше SIM-карт">+</button>
        </div>
        <span className="bld__st">{`До ${simLim.max} SIM на лицевой счёт · eSIM или пластик`}</span>
      </div>}

      {tvOpt && (tvOk || isFree) && <div className="bld__g">
        <h3 className="bld__t">Мультимедиа</h3>
        <label className={`tvopt ${hasTv ? "on" : ""}`}><input type="checkbox" checked={!isFree && tv} onChange={(e) => pick(setTv)(e.target.checked)} /><i aria-hidden="true" />
          <span><b>ТВ+</b><small>{`до 150 каналов${tvOpt.trialDays ? ` · первые ${tvOpt.trialDays} дней бесплатно` : ""}`}</small></span></label>
      </div>}

      {extraOpts.some(extOk) && <div className="bld__g">
        <h3 className="bld__t">Ещё опции</h3>
        {extraOpts.filter(extOk).map((o) => { const n = ext[o.id] ?? 0, max = o.maxQuantity ?? 1, set = (v: number) => setExt({ ...ext, [o.id]: Math.max(0, Math.min(max, v)) });
          const note = [o.trialDays ? `первые ${o.trialDays} дней бесплатно` : "", o.fulfilment && o.fulfilment !== "none" ? "начисление — после подключения" : ""].filter(Boolean).join(" · ");
          return max > 1
            ? <div key={o.id} className="xopt"><span><b>{o.name}</b><small>{tgm(priceOf(o))} в месяц{note ? ` · ${note}` : ""}</small></span>
                <span className="simst"><button type="button" className="simst__b" disabled={n <= 0} onClick={() => pick(set)(n - 1)} aria-label={`Меньше: ${o.name}`}>−</button>
                  <output className="simst__v" aria-live="polite">{n ? <b>{n}</b> : "Нет"}</output>
                  <button type="button" className="simst__b" disabled={n >= max} onClick={() => pick(set)(n + 1)} aria-label={`Больше: ${o.name}`}>+</button></span></div>
            : <label key={o.id} className={`tvopt ${n ? "on" : ""}`}><input type="checkbox" checked={!isFree && n > 0} onChange={(e) => pick(set)(e.target.checked ? 1 : 0)} /><i aria-hidden="true" />
                <span><b>{o.name}</b><small>{[o.description, `${tgm(priceOf(o))} в месяц`, note].filter(Boolean).join(" · ")}</small></span></label>; })}
      </div>}

      <div className="bld__sum" aria-live="polite">
        <span className="bld__tag">Ваш выбор</span>
        {offering === base ? <><div className="bld__p">0 ₸<small> в месяц</small></div>
          <div className="bld__row"><span>{planName(base)}</span><span>1 Мбит/с</span></div>
          <div className="hint">Без срока, пока ONT дома: мессенджеры, банки, eGov, оплата связи. Полную скорость можно включить в кабинете в любой момент.</div></> : <>
        <dl className="choice">
          <div><dt>Интернет</dt><dd>{planName(paid)}<span className="choice__sub">{speed} Мбит/с</span></dd></div>
          <div><dt>SIM-карты</dt><dd>{nSims ? <>{nSims} <span>шт.</span></> : "Не подключены"}</dd></div>
          <div><dt>ТВ+</dt><dd>{hasTv ? "Подключено" : "Не подключено"}</dd></div>
          <div><dt>Срок договора</dt><dd>{YEAR_CARD[years]}</dd></div>
        </dl>
        <hr className="bld__hr" />
        {promo && <span className="bld__promo"><i aria-hidden="true" />{`Скидка ${promo.percentage}% на интернет на ${promo.months} месяца`}</span>}
        <div className="bld__row"><span>Интернет {speed} Мбит/с</span>
          <span className="nw">{promo ? <><s className="muted">{tgm(own)}</s><b>{tgc(promo.internetMinor)}</b></> : <b>{tgm(own)}</b>}</span></div>
        {nSims > 0 && <div className="bld__row"><span>{`SIM-карты · ${nSims} × ${tgm(simUnit)}`}</span><b className="nw">{tgm(nSims * simUnit)}</b></div>}
        {extSel.map(([o, n]) => <div key={o.id} className="bld__row"><span>{n > 1 ? `${o.name} · ${n} × ${tgm(priceOf(o))}` : o.name}</span><b className="nw">{tgm(priceOf(o) * n)}</b></div>)}
        {hasTv && <div className="bld__row"><span>{trial > 0 ? `ТВ+ · первые ${trial} дней бесплатно` : "ТВ+"}</span><b className="nw">{tgm(tvUnit)}</b></div>}
        {promo && <div className="bld__note2">Скидка действует только на интернет.</div>}
        <hr className="bld__hr" />
        <div className="bld__p"><Money minor={promo ? promo.monthMinor : totalS} /><small> / мес.</small></div>
        {promo && <div className="bld__pn">{`Первые ${promo.months} месяца`}</div>}
        {hasTv && trial > 0 && <div className="bld__then">{`Первый месяц — ${tgc(first)} (ТВ+ бесплатно)`}</div>}
        {promo && <div className="bld__then">{`С ${promo.months + 1}-го месяца — ${tgm(totalS)}/мес.`}</div>}
        <div className="hint">{months ? `Цена фиксирована на ${yearsLabel(years)}.` : "Без договора: помесячно, без срока."}</div>
        {onConnect && <button className="b" onClick={() => onConnect(sel())}>Подключить за {tgc(first)}</button>}</>}
      </div>
    </section>
  );
}
