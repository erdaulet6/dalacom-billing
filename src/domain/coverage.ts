/**
 * Service qualification for the subscriber app (the role of ENKI/OSS, TMF645), built from the network data that already exist:
 *  - Маншук: houses, cabinets and routes from the GPON network map «FINAL Manshuk GPON map11»
 *    (map-src/manshuk-gpon-map → public/map/manshuk/index.html, npm run map:import). The map's house status decides:
 *    «можно подключить» — connectable from the app; «подключён» — already on the network (not offered again);
 *    «нет техвозможности» — the nearest cabinet is beyond the drop norm → waiting list.
 *    One subscription per house: a house with an active or ordered subscription is not offered again.
 *  Only Маншук (Manshuk Mametova) is served: no other settlements or residential blocks.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../config.ts";
import { repo } from "../engine/repo.ts";
import { C } from "./common.ts";

export interface Address {
  id: string; name: string; city: string; feasibility: "confirmed" | "unverified" | "out_of_zone" | "social";
  box: string | null; freePorts: number; street?: string | null; number?: string | null;
  route?: { cabinet: string; routeM: number | null; dropM: number | null; via: string | null } | null;
  mapUrl?: string; buildingId?: string;
  /** the network map shows the house as already connected («Подключён») */
  mapConnected?: boolean;
  /** the developer installed an ONT in every flat: the subscriber activates it by the QR code on the ONT, no installer visit */
  ontPreinstalled?: boolean;
  /** a block of flats (ЖК): one subscription per flat, not per house */
  flats?: number;
  /** entrances and floors of the block (flats are numbered entrance by entrance, floor by floor) */
  entrances?: number; floors?: number;
}

/**
 * Blocks of flats on the Маншук map (the user, 10.12: «ЖК и выбор квартиры — там уже должны быть ОНТ, квартирант просто покупает услугу»).
 * The map has one: «16-квартирный дом для сотрудников» (object flat16, ТОО «Ен-дала») at the end of ул. Восточная, whose houses go 1–10 — It has 18 flats: 3 entrances × 3 floors × 2 flats (the user, 10.12.2026; the map label says 16).
 * so its address is Восточная, 11. An ONT stands in every flat; its serial is DLCM + the house number (2 digits) + the flat (2 digits).
 */
export const MDU = [{ buildingId: "flat16", name: "18-квартирный дом", street: "Восточная", number: "11", flats: 18, entrances: 3, floors: 3, code: "11", cabinet: "1/7" }] as const;

/** demo: private houses of Маншук where an ONT is already installed (fitted when the network was built) — connected by QR, no visit */
export const MANSHUK_ONT = ["MNS-h10", "MNS-h12", "MNS-h44", "MNS-h88", "MNS-h90", "MNS-h97", "MNS-h98", "MNS-h99"];   // Целинная 11, 13; Победы 7; Дала 5, 7, 14, 15, 16
/** serial number of a preinstalled ONT (printed on the ONT and in its QR code): DLCM + the house's object number on the map */
export const ontSerialOf = (addressId: string, flat?: string | number) => {
  const m = MDU.find((x) => `MNS-${x.buildingId}` === addressId);
  return m && flat != null ? `DLCM${m.code}${String(flat).padStart(2, "0")}` : `DLCM${addressId.replace(/\D/g, "").padStart(3, "0")}`;
};
/** the house (or the flat of a block of flats) of a preinstalled ONT by its serial */
export function ontBySerial(serial: string) {
  const s = String(serial).trim().toUpperCase();
  const f = /^DLCM(\d{2})(\d{2})$/.exec(s);
  if (f) {
    const m = MDU.find((x) => x.code === f[1]);
    const n = Number(f[2]);
    const a = m && allAddresses().find((x) => x.id === `MNS-${m.buildingId}`);
    return a && n >= 1 && n <= m!.flats ? { address: a, flat: String(n), serial: s } : undefined;
  }
  const h = /^DLCM(\d{3})$/.exec(s);
  if (!h) return undefined;
  const a = allAddresses().find((x) => x.ontPreinstalled && x.id === `MNS-h${Number(h[1])}`);
  return a ? { address: a, flat: null as string | null, serial: s } : undefined;
}

export const MAP_FILE = join(ROOT, "public", "map", "manshuk", "index.html");
const SOCIAL = ["школа", "ФАП", "админ"];
let cache: { map: any; addresses: Address[] } | undefined;

export function manshuk() {
  if (cache) return cache;
  if (!existsSync(MAP_FILE)) return (cache = { map: null, addresses: [] });
  const m = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(readFileSync(MAP_FILE, "utf8"));
  const map = m ? JSON.parse(m[1]) : null;
  if (!map) return (cache = { map: null, addresses: [] });
  const cab = new Map<string, any>(map.cabinets.map((c: any) => [c.id, c]));
  const base = (b: any) => `${b.street ? b.street : "улица уточняется"}, ${b.number ? `д. ${b.number}` : "дом б/н"}`;
  const dup = new Map<string, number>();
  for (const b of map.buildings) dup.set(base(b), (dup.get(base(b)) ?? 0) + 1);
  const addresses: Address[] = map.buildings.map((b: any) => {
    const social = SOCIAL.includes(b.kind);
    const c = b.cabinet_id ? cab.get(b.cabinet_id) : undefined;
    const name = `Маншук, ${b.name ? `${b.name}, ` : ""}${base(b)}${(dup.get(base(b)) ?? 0) > 1 ? ` (объект ${b.id.toUpperCase()})` : ""}`;
    return {
      id: `MNS-${b.id}`, buildingId: b.id, name, city: "Маншук", street: b.street, number: b.number,
      feasibility: social ? "social" : b.cabinet_id ? "confirmed" : "out_of_zone",
      box: b.cabinet_id ? `ОРКСПн ${b.cabinet_id}` : null,
      ...(b.status === "on" ? { mapConnected: true } : {}),
      freePorts: c ? Math.max(0, c.ports - 0) : 0,
      route: b.cabinet_id ? { cabinet: b.cabinet_id, routeM: b.route_m ?? null, dropM: b.drop_m ?? null, via: b.via ?? null } : null,
      mapUrl: `/map/manshuk/#obj=${b.id}`,
      ...(MANSHUK_ONT.includes(`MNS-${b.id}`) ? { ontPreinstalled: true } : {}),
    } satisfies Address;
  });
  for (const m of MDU) {
    const c = cab.get(m.cabinet);
    addresses.push({ id: `MNS-${m.buildingId}`, buildingId: m.buildingId, name: `Маншук, ${m.street}, д. ${m.number} (${m.name})`, city: "Маншук", street: m.street, number: m.number,
      feasibility: c ? "confirmed" : "unverified", box: c ? `ОРКСПн ${m.cabinet}` : null, freePorts: m.flats, route: null, mapUrl: `/map/manshuk/#obj=${m.buildingId}`,
      ontPreinstalled: true, flats: m.flats, entrances: m.entrances, floors: m.floors });
  }
  return (cache = { map, addresses });
}
export const resetCoverageCache = () => { cache = undefined; };

export const allAddresses = () => manshuk().addresses;
export const addressById = (id: string) => allAddresses().find((a) => a.id === id);

/** live subscriptions at an address (one subscription per private house) */
export function subscriptionsAt(addressId: string) {
  return repo.list(C.product[0], C.product[1], (p) => (p.place ?? []).some((pl: any) => pl.id === addressId) && !["terminated", "cancelled"].includes(p.status));
}

/** flats of a block of flats: which ONT is free, which is connected already */
export function flatsOf(addressId: string) {
  const a = addressById(addressId);
  if (!a?.flats) return undefined;
  const subs = subscriptionsAt(a.id);
  return { address: { id: a.id, name: a.name }, flats: Array.from({ length: a.flats }, (_, i) => {
    const n = String(i + 1);
    const p = subs.find((x) => (x.productCharacteristic ?? []).some((c: any) => c.name === "flat" && String(c.value) === n));
    // 18 flats = 3 entrances × 3 floors × 2 (the user, 10.12): entrance 1 — flats 1–6, floor 1 — flats 1–2
    const per = a.entrances ? Math.ceil(a.flats! / a.entrances) : 0, perFloor = per && a.floors ? Math.ceil(per / a.floors) : 0;
    const place = per ? { entrance: Math.floor(i / per) + 1, ...(perFloor ? { floor: Math.floor((i % per) / perFloor) + 1 } : {}) } : {};
    return { flat: n, serial: ontSerialOf(a.id, n), taken: !!p, state: p ? (p.status === "pendingActive" ? "pending" : "connected") : "free", ...place };
  }) };
}

export function verdict(a: Address) {
  if (a.flats) {
    const f = flatsOf(a.id)!.flats, free = f.filter((x) => !x.taken).length;
    const available = a.feasibility === "confirmed" && free > 0;
    return { ...a, available, connected: free === 0, freeFlats: free,
      verdict: free === 0 ? "Все квартиры дома уже подключены к DALACOM" : `ONT уже стоит в каждой квартире — выберите свою, подключение без инсталлятора · свободно ${free} из ${a.flats}` };
  }
  const taken = a.city === "Маншук" ? subscriptionsAt(a.id) : [];
  const busy = taken.length > 0 || !!a.mapConnected;
  const available = a.feasibility === "confirmed" && a.freePorts > 0 && !busy;
  const text = busy && !taken.length ? "Дом уже подключён к сети GPON — по карте сети Маншука" : busy ? (taken.some((p) => p.status === "pendingActive") ? "По этому дому уже оформлена заявка — инсталлятор приедет в назначенный день" : "Дом уже подключён к DALACOM")
    : a.feasibility === "confirmed" ? (a.freePorts > 0 ? a.ontPreinstalled ? (a.city === "Маншук" ? "ONT уже установлен в доме" : "ONT уже установлен в квартире") + " — подключение без инсталлятора, по QR-коду" : `Подключение доступно${a.route?.routeM != null ? ` · ${Math.round(a.route.routeM)} м до шкафа ${shortCab(a.route.cabinet)}` : ""}` : "Нет свободных портов в шкафу — заявка в лист ожидания")
      : a.feasibility === "out_of_zone" ? "Нет техвозможности: ближайший шкаф дальше нормы абонентского ввода — оставьте заявку, сеть расширяется"
        : a.feasibility === "social" ? "Социальный объект — подключается оператором через ОРК"
          : "Техническая возможность не подтверждена — нужен выезд на обследование";
  return { ...a, available, connected: busy, verdict: text };
}
export const shortCab = (id: string) => { const m = /\((\d)\)\/(\d+)/.exec(id); return m ? `${m[1]}/${m[2]}` : id; };

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[.,«»"()]/g, " ").replace(/\bд\b|\bул\b|\bдом\b/g, " ").split(/\s+/).filter(Boolean);
export function checkAddress(q: string) {
  const t = norm(q);
  if (!t.length || q.trim().length < 2) return [];
  return allAddresses()
    .filter((a) => { const n = norm(`${a.name} ${a.id}`); return t.every((w) => n.some((x) => x.startsWith(w) || (w.length > 3 && x.includes(w)))); })
    .slice(0, 30).map(verdict);
}

/** per-house state for the map overlay; no personal data (the map may be public) */
export function manshukOverlay() {
  const { addresses } = manshuk();
  const out: Record<string, { offer: string; subscriber?: "active" | "pending" | "restricted" }> = {};
  for (const a of addresses) {
    const subs = subscriptionsAt(a.id);
    const v = verdict(a);
    const sub = subs.find((p) => p.status === "suspended") ? "restricted" : subs.find((p) => p.status === "active") ? "active" : subs.length ? "pending" : undefined;
    out[a.buildingId!] = { offer: v.available ? "available" : a.feasibility, ...(sub ? { subscriber: sub } : {}) };
  }
  const vals = Object.values(out);
  return { buildings: out, summary: { houses: vals.length, available: vals.filter((v) => v.offer === "available").length, active: vals.filter((v) => v.subscriber === "active").length,
    pending: vals.filter((v) => v.subscriber === "pending").length, restricted: vals.filter((v) => v.subscriber === "restricted").length, outOfZone: vals.filter((v) => v.offer === "out_of_zone").length } };
}
