// Helper — помощник (сетка Dalacom 100 / 300 / 500, решения PO R3, R6, D1 — docs/PRODUCT_CATALOG.md):
// тариф → срок договора (фиксирует цену, скорость не меняет) → SIM-карты (0–9) → ТВ+ (30 дней бесплатно) → «Ваш выбор».
// Всё берётся из каталога TMF620: цены, скорость, сроки предложения (productOfferingTerm[]), лимит SIM, пробный период. Сервер пересчитывает сумму при заказе.
import { useEffect, useRef, useState } from "react";
import { planName, priceOf, tgm as tgc, tgp as tgm } from "./shared.tsx";

const PLANS = ["100", "300", "500"] as const;
const TERMS = [0, 12, 24, 36];
const HIT = "300";
export const yearsLabel = (y: number) => (y === 0 ? "без договора" : y === 1 ? "1 год" : `${y} года`);
const YEAR_CARD: Record<number, string> = { 0: "Без договора", 1: "1 год", 2: "2 года", 3: "3 года" };
export const SIM_ID = "PO-MOB-SIM", TV_ID = "PO-TV-PLUS", BUNDLE_ID = "PO-BNDL-CONV";

/** what the subscriber picked: the internet offering, the contract term and its options, with the monthly total and the first month */
/** promo: the TMF671 promotion of a new connection (PROMO-001: −50 % of the internet, first 3 months) — the month price while it runs */
export type Promo = { id: string; name: string; percentage: number; months: number; offMinor: number; internetMinor: number; monthMinor: number };
export type Sel = { offering: any; sims: number; tv: boolean; months: number; totalMinor: number; firstMonthMinor: number; promo?: Promo };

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
 *  free — the free 1 Mbit/s card is selectable (a preinstalled ONT); initial — the internet offering to start from (PO-DAL300) */
export function Builder({ all, onConnect, onChange, free, initial, initialSims, initialTv, initialMonths }: { all: any[]; onConnect?: (s: Sel) => void;
  onChange?: (s: Sel) => void; free?: boolean; initial?: string; initialSims?: number; initialTv?: boolean; initialMonths?: number }) {
  const by = (id: string) => all.find((t) => t.id === id && t.isSellable);
  const bundle = all.find((t) => t.id === BUNDLE_ID);
  const simLim = bundle?.bundle?.find((b: any) => b.id === SIM_ID) ?? { min: 0, max: 0, default: 0 };
  const tvLim = bundle?.bundle?.find((b: any) => b.id === TV_ID);
  const m = initial?.match(/^PO-DAL(\d+)$/);
  const [plan, setPlan] = useState<string>(m?.[1] ?? HIT);
  const [years, setYears] = useState<number>(initialMonths != null && TERMS.includes(initialMonths) ? TERMS.indexOf(initialMonths) : m ? 0 : 3);
  const [sims, setSims] = useState<number>(initialSims ?? simLim.default ?? 0);
  const [tv, setTv] = useState<boolean>(initialTv ?? !!tvLim?.default);
  const [isFree, setFree] = useState(!!free && initial === "NET-1");
  const offOf = (p: string) => by(`PO-DAL${p}`);
  /** the terms the offering allows (TMF620 productOfferingTerm[]) */
  const termsOf = (o: any): number[] => o?.termList?.length ? o.termList : [0];
  const base = by("NET-1"), simOpt = by(SIM_ID), tvOpt = by(TV_ID);
  const paid = offOf(plan);
  useEffect(() => { if (paid && !termsOf(paid).includes(TERMS[years])) setYears(TERMS.indexOf(termsOf(paid)[0])); },
    [paid?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const offering = isFree && base ? base : paid;
  const simUnit = simOpt ? priceOf(simOpt) : 0, tvUnit = tvOpt ? priceOf(tvOpt) : 0;
  const own = offering && offering !== base ? priceOf(offering) : 0;
  const nSims = offering === base ? 0 : sims, hasTv = offering !== base && tv && !!tvOpt;
  const total = own + nSims * simUnit + (hasTv ? tvUnit : 0);
  const trial = hasTv ? tvOpt.trialDays ?? 0 : 0;
  // the promotion runs on the internet only (the same rule as the server: round(price × % / 100)); ТВ+ trial and promo add up in month 1
  const pr = offering && offering !== base ? offering.promotion : null;
  const off = pr ? Math.round(own * pr.percentage / 100) : 0;
  const promo: Promo | undefined = pr ? { id: pr.id, name: pr.name, percentage: pr.percentage, months: pr.months, offMinor: off, internetMinor: own - off, monthMinor: total - off } : undefined;
  const first = total - (trial >= 30 ? tvUnit : Math.round(tvUnit * trial / 30)) - off;
  const months = offering === base ? 0 : TERMS[years];
  const sel = (): Sel => ({ offering, sims: nSims, tv: hasTv, months, totalMinor: total, firstMonthMinor: first, promo });
  useEffect(() => { if (offering) onChange?.(sel()); },
    [offering?.id, nSims, hasTv, total, first, off]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!paid || !offering) return null;
  const pick = <T,>(set: (v: T) => void) => (v: T) => { setFree(false); set(v); };
  const speed = paid.speed ?? 0;

  return (
    <section className={`bld card ${isFree ? "bld--off" : ""}`} aria-label="Helper — помощник">
      <div className="bld__h"><b>Helper — помощник</b><span className="muted small">соберите подключение</span></div>

      <div className="bld__g" role="radiogroup" aria-label="Интернет">
        <h3 className="bld__t">Интернет</h3>
        <div className={`spd ${free && base ? "spd--4" : ""}`}>
          {free && base && <button type="button" role="radio" aria-checked={isFree} className={`spd__c spd__c--free ${isFree ? "on" : ""}`} onClick={() => setFree(true)}>
            <span className="spd__k">Бесплатно</span><span className="spd__v"><b>1</b><small>Мбит/с</small></span><Meter n={1} of={4} /><span className="spd__s">{planName(base)} · 0 ₸</span></button>}
          {PLANS.map((p, i) => { const on = !isFree && p === plan; const o = offOf(p); if (!o) return null; return (
            <button key={p} type="button" role="radio" aria-checked={on} className={`spd__c ${on ? "on" : ""}`} onClick={() => pick(setPlan)(p)}>
              <span className="spd__k">{p === HIT ? `${planName(o)} · хит` : planName(o)}</span>
              <span className="spd__v"><b>{o.speed}</b><small>Мбит/с</small></span>
              <Meter n={i + 2} of={4} />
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

      {simOpt && <div className="bld__g">
        <h3 className="bld__t">Мобильная связь</h3>
        <span className="bld__st">SIM-карты</span>
        <div className="simst" role="group" aria-label="Количество SIM-карт">
          <button type="button" className="simst__b" disabled={sims <= simLim.min || isFree} onClick={() => pick(setSims)(sims - 1)} aria-label="Меньше SIM-карт">−</button>
          <output className="simst__v" aria-live="polite">{isFree || sims === 0 ? "Получить SIM-карту" : <><b>{sims}</b> SIM</>}</output>
          <button type="button" className="simst__b" disabled={sims >= simLim.max} onClick={() => pick(setSims)(sims + 1)} aria-label="Больше SIM-карт">+</button>
        </div>
        <span className="bld__st">{`До ${simLim.max} SIM на лицевой счёт · eSIM или пластик`}</span>
      </div>}

      {tvOpt && <div className="bld__g">
        <h3 className="bld__t">Мультимедиа</h3>
        <label className={`tvopt ${hasTv ? "on" : ""}`}><input type="checkbox" checked={!isFree && tv} onChange={(e) => pick(setTv)(e.target.checked)} /><i aria-hidden="true" />
          <span><b>ТВ+</b><small>{`до 150 каналов${tvOpt.trialDays ? ` · первые ${tvOpt.trialDays} дней бесплатно` : ""}`}</small></span></label>
      </div>}

      <div className="bld__sum" aria-live="polite">
        <span className="bld__tag">Ваш выбор</span>
        {offering === base ? <><div className="bld__p">0 ₸<small> в месяц</small></div>
          <div className="bld__row"><span>{planName(base)}</span><span>1 Мбит/с</span></div>
          <div className="hint">Без срока, пока ONT дома: мессенджеры, банки, eGov, оплата связи. Полную скорость можно включить в кабинете в любой момент.</div></> : <>
        <dl className="choice">
          <div><dt>Интернет</dt><dd>{planName(paid)}<span className="choice__sub">{speed} Мбит/с</span></dd></div>
          <div><dt>SIM-карты</dt><dd>{nSims ? nSims : "нет"}</dd></div>
          <div><dt>ТВ+</dt><dd>{hasTv ? "да" : "нет"}</dd></div>
          <div><dt>Срок договора</dt><dd>{YEAR_CARD[years]}</dd></div>
        </dl>
        {promo ? <>
          <span className="bld__promo">{`Акция −${promo.percentage}% на интернет`}</span>
          <div className="bld__p"><Money minor={promo.monthMinor} /><small> в месяц</small></div>
          <div className="bld__pn">{`первые ${promo.months} месяца по акции`}</div>
          <div className="bld__row"><span>Интернет {speed} Мбит/с</span>
            <span className="nw"><s className="muted">{tgm(own)}</s>{tgc(promo.internetMinor)}</span></div>
          {hasTv && trial > 0 && <div className="bld__row"><span>Первый месяц — ТВ+ бесплатно</span><span>{tgc(first)}</span></div>}
          <div className="bld__row"><span>{`С ${promo.months + 1}-го месяца`}</span><span>{tgm(total)}</span></div>
        </> : <>
        <div className="bld__p"><Money minor={total} /><small> в месяц</small></div>
        <div className="bld__row"><span>Интернет {speed} Мбит/с</span>
          <span className="nw">{tgm(own)}</span></div>
        {hasTv && trial > 0 && <div className="bld__row"><span>Первый месяц — ТВ+ бесплатно</span><span>{tgm(first)}</span></div>}</>}
        <div className="hint">{`Роутер Wi-Fi в комплекте. ${months ? `Цена фиксирована на ${yearsLabel(years)}.` : "Без договора: помесячно, без срока."}`}</div>
        {onConnect && <button className="b" onClick={() => onConnect(sel())}>Подключить за {tgc(promo ? promo.monthMinor : total)}</button>}</>}
      </div>
    </section>
  );
}
