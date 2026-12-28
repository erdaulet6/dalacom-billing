/** Shared helpers of the subscriber and installer apps */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { qrMatrix } from "../qr.ts";
import { typedPhone } from "./phone.ts";

export const D = "/dalacom/v1";
export const TMF = { order: "/tmf-api/productOrderingManagement/v4", prepay: "/tmf-api/prepayBalanceManagement/v4", payment: "/tmf-api/paymentManagement/v4", pm: "/tmf-api/paymentMethod/v4" };
/** TM Forum calls of the connection flow */
export const TA = {
  validate: "/tmf-api/geographicAddressManagement/v4/geographicAddressValidation",
  address: "/tmf-api/geographicAddressManagement/v4/geographicAddress",
  sq: "/tmf-api/serviceQualificationManagement/v4/checkServiceQualification",
  slots: "/tmf-api/appointment/v4/searchTimeSlot",
  appointment: "/tmf-api/appointment/v4/appointment",
  individual: "/tmf-api/party/v4/individual",
  customer: "/tmf-api/customerManagement/v4/customer",
  workOrder: "/tmf-api/workOrderManagement/v4/workOrder",
};
export const uid = () => ((crypto as any).randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
/** the app session of this phone screen (no shared app token): a subscriber who confirmed his phone, or an installer.
 *  The subscriber and the installer phones can run side by side (iframe, same site), so each keeps its own token. */
export type AppRole = "sub" | "inst";
let role: AppRole = "sub";
const TOKEN_KEY = (r: AppRole) => `dalacom-app-token:${r}`;
export const setAppRole = (r: AppRole) => { role = r; };
export const appToken = {
  get: (r: AppRole = role) => { try { return localStorage.getItem(TOKEN_KEY(r)); } catch { return null; } },
  set: (t: string | null, r: AppRole = role) => { try { t ? localStorage.setItem(TOKEN_KEY(r), t) : localStorage.removeItem(TOKEN_KEY(r)); } catch { /* private mode */ } },
};
/** a refused request: the TMF630 error with its HTTP status, code and details (e.g. 409 SLOT_UNAVAILABLE + details.availableTimeSlot) */
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public details?: any) { super(message); }
}
export async function api<X = any>(method: string, path: string, body?: any, key?: string, extra?: { headers?: Record<string, string>; onHeaders?: (h: Headers) => void; timeoutMs?: number }): Promise<X> {
  const who = role, tok = appToken.get(who);
  const r = await fetch(path, { ...(extra?.timeoutMs ? { signal: AbortSignal.timeout(extra.timeoutMs) } : {}), method, headers: { "content-type": method === "PATCH" ? "application/merge-patch+json" : "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(key ? { "Idempotency-Key": key } : {}), ...(extra?.headers ?? {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  extra?.onHeaders?.(r.headers);
  const t = await r.text();
  let j: any;
  // the hosting answers with its own HTML page while the application starts: plain words, not «Unexpected token <»
  try { j = t ? JSON.parse(t) : undefined; } catch { throw new ApiError("Сервер запускается — повторите через минуту", r.status, "NOT_READY"); }
  // the sign-in is gone (the portal restarted, the session ended): forget it and go back to the sign-in screen, not a dead screen
  if (r.status === 401 && j?.code === "INVALID_TOKEN" && tok && appToken.get(who) === tok) {
    appToken.set(null, who); window.dispatchEvent(new CustomEvent("dalacom:signed-out", { detail: who }));
  }
  // signed out in another tab (the same storage): this screen has no token any more — the sign-in screen too, not a refusal on every event
  else if (r.status === 401 && j?.code === "AUTH_REQUIRED" && !tok && !appToken.get(who)) window.dispatchEvent(new CustomEvent("dalacom:signed-out", { detail: who }));
  if (!r.ok) throw new ApiError(j?.message ?? `HTTP ${r.status}`, r.status, j?.code, j?.details);
  return j;
}
/** the public offer (договор-оферта) the subscriber accepts: «Публичный_договор_Dalacom..pdf» (the user, 11.12.2026) */
export const OFFER_URL = "/docs/public-offer-dalacom.pdf";
/** money: whole tenge without decimals, otherwise always two digits (2 899,50 ₸, not 2 899,5 ₸) */
export const tg = (v?: number | null) => (v == null ? "—" : `${new Intl.NumberFormat("ru-RU", { minimumFractionDigits: Math.round(v * 100) % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(v)} ₸`);
export const tgm = (minor?: number | null) => (minor == null ? "—" : tg(minor / 100));
/** a tariff price as advertised: whole tenge (3 990 ₸ is kept net of VAT as 3 989,99 ₸ — the price list shows 3 990 ₸) */
export const tgp = (minor?: number | null) => (minor == null ? "—" : tg(Math.round(minor / 100)));
export const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
export const MONTHS_FULL = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
export const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
export const dd = (s?: string | null) => (s ? `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]}` : "—");
export const addDays = (s: string, n: number) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const wdOf = (s: string) => new Date(`${s}T12:00:00Z`).getUTCDay();
export const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } } };
export const speedOf = (profile?: string | null) => profile?.match(/(\d+)/)?.[1];
export const priceOf = (t: any) => t.versions.find((v: any) => v.current)?.amountMinor ?? t.versions.at(-1)?.amountMinor;
export const planName = (t: any) => t.name.replace(/^DALACOM\s+/, "");
export const slotLabel = (s: any) => `${s.validFor.startDateTime.slice(11, 16)}–${s.validFor.endDateTime.slice(11, 16)}`;
export const initials = (n: string) => n.replace(/[«»"]/g, "").split(/\s+/).filter((w) => /^[A-ZА-ЯЁӘҒҚҢӨҰҮҺІ]/.test(w)).slice(0, 2).map((w) => w[0]).join("") || n.slice(0, 2);
export const qs = () => new URLSearchParams(location.search);
/** a Kazakhstan mobile number as people write it: +7 775 323 85 11 (any input with 10 digits after the country code) */
export const fmtPhone = (v: string) => { const d = v.replace(/\D/g, "").replace(/^[78](?=\d{10}$)/, ""); return d.length === 10 ? `+7 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : v; };
/** the phone field of the app: spaces by itself, extra digits are not taken, the caret stays where the number is edited */
export function PhoneInput({ id, className, value, onChange }: { id: string; className?: string; value: string; onChange: (v: string) => void }) {
  const el = useRef<HTMLInputElement>(null), after = useRef<number | null>(null);
  useLayoutEffect(() => {
    const n = after.current, i = el.current; after.current = null;
    if (n == null || !i || document.activeElement !== i) return;
    let p = value.length;
    for (let left = n; left > 0 && p > 0; p--) if (/\d/.test(value[p - 1])) left--;
    if (n > 0) i.setSelectionRange(p, p);
  });
  const [, again] = useState(0);
  return <input id={id} ref={el} className={className} value={value} inputMode="tel" autoComplete="tel" onChange={(e) => {
    after.current = e.target.value.slice(e.target.selectionStart ?? e.target.value.length).replace(/\D/g, "").length;   // digits right of the caret
    onChange(typedPhone(e.target.value, value)); again((x) => x + 1);
  }} />;
}
export const EMBED = qs().has("embed");

/** QR code as crisp SVG modules with a quiet zone */
export function QrSvg({ text, size = 168 }: { text: string; size?: number }) {
  const m = useMemo(() => qrMatrix(text), [text]);
  const n = m.length + 8;
  const d = m.flatMap((row, y) => row.map((v, x) => (v ? `M${x + 4} ${y + 4}h1v1h-1z` : ""))).join("");
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={`QR-код: ${text}`}>
      <rect width={n} height={n} fill="#fff" /><path d={d} fill="#0A1F44" />
    </svg>
  );
}

/** the tariff line (TMF620 category) — what the app sells: every internet offering on sale in the catalog; TV+ and SIM are options in the same order */
export const GRID = ["Интернет"] as const;
export const GRID_SHORT: Record<string, string> = { "Интернет": "Интернет" };
/** paid, sellable offerings of the grid (Welcome is free and switches on by itself — it is not ordered) */
/** the storefront: sellable offerings of the grid, without those already withdrawn from sale on a date (TMF620 validFor.endDateTime) */
export const gridTariffs = (list: any[]) => list.filter((t) => t.isSellable && !t.saleEnds && (GRID as readonly string[]).includes(t.category) && (priceOf(t) ?? 0) > 0);
/** the internet plans of the Helper, straight from the catalog (17.12, решение PO: без зашитой сетки): every paid internet offering
 *  on sale with a speed — Dalacom 100/300/500 and any tariff that passed the approval route — slowest first, then cheapest */
export const internetPlans = (list: any[]) => gridTariffs(list).filter((t) => t.speed && !t.isBundle)
  .sort((a, b) => a.speed - b.speed || (priceOf(a) ?? 0) - (priceOf(b) ?? 0));
/** the plan the Helper opens on when nothing was chosen yet: the middle one by speed (no hard-coded id) */
export const defaultPlan = (list: any[]) => { const p = internetPlans(list); return p[Math.floor((p.length - 1) / 2)]; };
/** what a bundle adds to the internet: TV, SIM (TMF620 bundledProductOffering without the base offering) */
export const extrasOf = (t: any): string[] => (t.bundle ?? []).slice(1).map((b: any) => (/SIM/.test(b.name) ? "SIM 30 ГБ" : b.name));
/** the fixed-term contract of the grid (TMF620 productOfferingTerm) */
export const hasContract = (t: any) => (t.terms ?? []).some((x: any) => /Срочный/.test(x.name));

/** category tabs + tariff cards of the grid */
export function TariffPicker({ tariffs, value, onChange, cats = GRID as unknown as string[] }: { tariffs: any[]; value?: any; onChange: (t: any) => void; cats?: string[] }) {
  const [cat, setCat] = useState<string>(value && cats.includes(value.category) ? value.category : cats[0]);
  useEffect(() => { if (value && cats.includes(value.category)) setCat(value.category); }, [value?.id]);
  const list = tariffs.filter((t) => t.category === cat);
  return (
    <div className="tp">
      {cats.length > 1 && <div className="tp__cats" role="tablist">{cats.map((c) => <button key={c} role="tab" aria-selected={c === cat} className={c === cat ? "on" : ""} onClick={() => {
        setCat(c); const same = tariffs.find((t) => t.category === c && t.profile === value?.profile) ?? tariffs.find((t) => t.category === c); if (same) onChange(same);
      }}>{GRID_SHORT[c] ?? c}</button>)}</div>}
      <div className="tariffs">{list.map((t) => <button key={t.id} className={`tariff ${value?.id === t.id ? "on" : ""}`} onClick={() => onChange(t)}>
        <span className="tariff__s">{speedOf(t.profile) ?? "—"}<small>Мбит/с</small></span>
        <span className="tariff__p">{tgm(priceOf(t))}<small>/мес</small></span>
        <span className="tariff__d"><b>{planName(t)}</b>{extrasOf(t).length ? ` · ${extrasOf(t).join(" · ")}` : t.id === "NET-1" ? " · бесплатно, без срока" : ""}</span></button>)}</div>
      {list.some(hasContract) && <div className="hint">{cat !== "Интернет" ? "ТВ-приставка 4K в комплекте. " : ""}Цена фиксирована на срок контракта 12 / 24 / 36 мес.</div>}
    </div>
  );
}

/** scroll the screen to the top: the page on a phone, the inner screen of the phone frame on a desktop */
export const toTop = () => { scrollTo(0, 0); document.querySelectorAll(".phone > .view, .phone > .screen").forEach((e) => e.scrollTo(0, 0)); };

/** «10 декабря»: the month in its own text node, so the Kazakh translator turns it into «желтоқсан» */
export const MGEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
export function DayMon({ iso }: { iso?: string | null }) {
  if (!iso) return <>—</>;
  return <>{Number(iso.slice(8, 10))} <span>{MGEN[Number(iso.slice(5, 7)) - 1]}</span></>;
}


/** a tap on the DALACOM logo in a header: back to the main screen (the subscriber — «Главная», the installer — «Мой день»).
 *  The screens listen for the event; the logo itself knows nothing about where it sits. */
export const goHome = (e?: { preventDefault: () => void }) => { e?.preventDefault(); window.dispatchEvent(new CustomEvent("dalacom:home")); };
