/** Shared helpers of the subscriber and installer apps */
import { useEffect, useMemo, useState } from "react";
import { qrMatrix } from "../qr.ts";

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
export async function api<X = any>(method: string, path: string, body?: any, key?: string): Promise<X> {
  const tok = appToken.get();
  const r = await fetch(path, { method, headers: { "content-type": method === "PATCH" ? "application/merge-patch+json" : "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(key ? { "Idempotency-Key": key } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  const j = t ? JSON.parse(t) : undefined;
  if (!r.ok) throw new Error(j?.message ?? `HTTP ${r.status}`);
  return j;
}
/** the public offer (договор-оферта) the subscriber accepts; for now the AUYL TELECOM document (the user, 10.12) */
export const OFFER_URL = "https://auyltelecom.kz/assets/docs/public-offer.pdf";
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
export const EMBED = qs().has("embed");

/** QR code as crisp SVG modules with a quiet zone */
export function QrSvg({ text, size = 168 }: { text: string; size?: number }) {
  const m = useMemo(() => qrMatrix(text), [text]);
  const n = m.length + 8;
  const d = m.flatMap((row, y) => row.map((v, x) => (v ? `M${x + 4} ${y + 4}h1v1h-1z` : ""))).join("");
  return (
    <svg className="qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={`QR-код: ${text}`}>
      <rect width={n} height={n} fill="#fff" /><path d={d} fill="#0A2E33" />
    </svg>
  );
}

/** the tariff grid «2026 BSS v1» (TMF620 categories) — what the app sells */
export const GRID = ["Интернет", "Интернет + ТВ", "Всё в одном"] as const;
export const GRID_SHORT: Record<string, string> = { "Интернет": "Интернет", "Интернет + ТВ": "+ ТВ", "Всё в одном": "Всё в одном" };
/** paid, sellable offerings of the grid (Welcome is free and switches on by itself — it is not ordered) */
/** the storefront: sellable offerings of the grid, without those already withdrawn from sale on a date (TMF620 validFor.endDateTime) */
export const gridTariffs = (list: any[]) => list.filter((t) => t.isSellable && !t.saleEnds && (GRID as readonly string[]).includes(t.category) && (priceOf(t) ?? 0) > 0);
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
        <span className="tariff__d"><b>{planName(t)}</b>{extrasOf(t).length ? ` · ${extrasOf(t).join(" · ")}` : t.id === "NET-WIFI100" ? " · без ТВ и SIM" : t.id === "NET-1" ? " · бесплатно, без срока" : ""}</span></button>)}</div>
      {list.some(hasContract) && <div className="hint">Роутер Wi-Fi (ONT){cat !== "Интернет" ? " и ТВ-приставка 4K" : ""} в комплекте. Цена фиксирована на срок контракта 12 / 24 / 36 мес.</div>}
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

/** The village map (public/map/manshuk) is drawn in its own units: 1 unit ≈ 2.1 m (its scale bar), north up, and its author
 *  anchored the village on the globe at VIL = 50.7473° N, 70.8446° E — the middle of the map, (605, 462). A point picked on the
 *  map becomes WGS 84 (the order's geoLocation, which the installer opens in a navigator) and back. The map is a scheme: the
 *  point is as exact as the scheme, which is what the installer needs to find the gate. */
const VIL = { lat: 50.7473, lon: 70.8446, x: 605, y: 462, m: 2.1 };
const M_PER_DEG = 111320;
export const mapToGeo = (x: number, y: number) => ({
  lat: VIL.lat - ((y - VIL.y) * VIL.m) / M_PER_DEG,
  lon: VIL.lon + ((x - VIL.x) * VIL.m) / (M_PER_DEG * Math.cos((VIL.lat * Math.PI) / 180)),
});
export const geoToMap = (lat: number, lon: number) => ({
  x: VIL.x + ((lon - VIL.lon) * M_PER_DEG * Math.cos((VIL.lat * Math.PI) / 180)) / VIL.m,
  y: VIL.y - ((lat - VIL.lat) * M_PER_DEG) / VIL.m,
});
/** the houses and streets of the map (scripts/import-map.ts writes it), loaded once */
let GEO: Promise<any> | undefined;
export const mapGeo = () => (GEO ??= fetch("/map/manshuk-geo.json").then((r) => r.json()).catch(() => null));
