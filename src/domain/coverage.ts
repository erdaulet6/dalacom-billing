/**
 * Service qualification for the subscriber app (the role of ENKI/OSS, TMF645), built from the network data that already exist.
 * Маншук — ONE list of houses and streets for billing and the tech module (the user's decision, 11.12.2026): the as-built scheme
 * «ВПТС итог.» that the tech module loads (dalacom-tech-accounting/db/seed-manshuk.json), copied by `npm run vpts:import`
 * into public/map/manshuk-vpts.json. Every address keeps the tech module's id (ADDR-MNS-…): WFM and tech calls need no mapping.
 *   «confirmed»   — the scheme names the serving cabinet (ОРКСПн on a pole) → can be connected from the app;
 *   «out_of_zone» — «не в зоне шкафа» on the scheme → waiting list;
 *   «social»      — school, ФАП, akimat: connected by the operator through its ОРК.
 * One subscription per private house: a house with an active or ordered subscription is not offered again.
 * The 3D village map (public/map/manshuk, scripts/import-map.ts) now draws these same ВПТС houses (ids ADDR-MNS-…); its old demo houses (MNS-h…) are no longer a source: old records stay readable,
 * src/domain/places.ts migrateAddresses() moves their references to the scheme addresses at start.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../config.ts";
import { repo } from "../engine/repo.ts";
import { C } from "./common.ts";
import { techOrderAt } from "./techLines.ts";

export interface Address {
  id: string; name: string; city: string; feasibility: "confirmed" | "unverified" | "out_of_zone" | "social";
  /** the serving cabinet (TMF639 resource of the tech module): its id and name on the scheme */
  boxId?: string | null; box: string | null; freePorts: number; street?: string | null; number?: string | null;
  route?: { cabinet: string; cabinetName: string; routeM: number | null; dropM: number | null; via: string | null } | null;
  /** the building of the tech module's directory (LOC-B-MNS-…), the scheme code (MNS001), the kind of building, WGS 84 */
  buildingId?: string; code?: string | null; kind?: string; title?: string | null; lat?: number; lon?: number;
  /** the developer installed an ONT in every flat: the subscriber activates it by the QR code on the ONT, no installer visit */
  ontPreinstalled?: boolean;
  /** a block of flats (ЖК): one subscription per flat, not per house */
  flats?: number;
  /** entrances and floors of the block (flats are numbered entrance by entrance, floor by floor) */
  entrances?: number; floors?: number;
}

/**
 * Blocks of flats (ЖК): THE ONE PLACE is public/map/manshuk-mdu.json (read here and by the app map). The user's decision of
 * 11.12.2026: ул. Целинная, д. 2 (new, 18 flats = 3 entrances × 3 floors × 2, own PON-3, code 02) and ул. Атамекен, д. 8а
 * (the scheme house ADDR-MNS-028, 6 flats = 1 entrance × 2 floors × 3, own PON-4, code 28). An ONT stands in every flat:
 * DLCM + code + flat. The block's cabinet is a scheme box or one described in the block's own network.boxes;
 * a block with no cabinet would be «unverified» (survey).
 * MDU_FILE=<another json> replaces the file (tests).
 */
export interface Mdu { id: string; loc?: string; name: string; street?: string | null; number?: string | null; kind?: string; lat?: number; lon?: number; flats: number; entrances?: number; floors?: number;
  code: string; box?: string | null; previous?: string[];
  /** the tech module keeps one address per entrance (<id>-1, <id>-2, …): billing resolves a flat to its entrance on every tech call */
  techAddressPerEntrance?: boolean; network?: { boxes?: { id: string; name: string; capacity: number }[] } }
export const mduList = () => mdus();
/** the entrance of a flat: flats go entrance by entrance (18 flats, 3 entrances → 1–6, 7–12, 13–18) */
export const entranceOf = (m: { flats: number; entrances?: number }, flat?: string | number | null) => {
  const n = Number(flat); if (!m.entrances || !(n >= 1 && n <= m.flats)) return undefined;
  return Math.floor((n - 1) / Math.ceil(m.flats / m.entrances)) + 1;
};
export const MDU_FILE = join(ROOT, "public", "map", "manshuk-mdu.json");
let mduCache: Mdu[] | undefined;
const mdus = (): Mdu[] => {
  if (mduCache) return mduCache;
  const f = process.env.MDU_FILE ?? MDU_FILE;
  try { mduCache = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).blocks ?? [] : []; } catch (e) { console.error(`ЖК ${f}: ${(e as Error).message}`); mduCache = []; }
  return mduCache!;
};

/** serial number of a preinstalled ONT (printed on the ONT and in its QR code): a flat of a ЖК — DLCM + code + flat (2 digits);
 *  a house — DLCM + the house's number in the directory (ADDR-MNS-016 → DLCM016: the installer's demo scan) */
export const ontSerialOf = (addressId: string, flat?: string | number) => {
  const m = mdus().find((x) => x.id === addressId);
  return m && flat != null ? `DLCM${m.code}${String(flat).padStart(2, "0")}` : `DLCM${addressId.replace(/\D/g, "").padStart(3, "0")}`;
};
/** the flat of a block of flats (or a house with a preinstalled ONT) by the ONT's serial */
export function ontBySerial(serial: string) {
  const s = String(serial).trim().toUpperCase();
  const f = /^DLCM(\d{2})(\d{2})$/.exec(s);
  if (f) {
    const m = mdus().find((x) => x.code === f[1]);
    const n = Number(f[2]);
    const a = m && addressById(m.id);
    return a && n >= 1 && n <= m!.flats ? { address: a, flat: String(n), serial: s } : undefined;
  }
  const h = /^DLCM(\d{3})$/.exec(s);
  if (!h) return undefined;
  const a = allAddresses().find((x) => x.ontPreinstalled && !x.flats && ontSerialOf(x.id) === s);
  return a ? { address: a, flat: null as string | null, serial: s } : undefined;
}

export const VPTS_FILE = join(ROOT, "public", "map", "manshuk-vpts.json");
let cache: { scheme: any; addresses: Address[] } | undefined;

export function manshuk() {
  if (cache) return cache;
  if (!existsSync(VPTS_FILE)) { console.error(`Нет ${VPTS_FILE}: запустите npm run vpts:import`); return (cache = { scheme: null, addresses: [] }); }
  const scheme = JSON.parse(readFileSync(VPTS_FILE, "utf8"));
  const boxes = new Map<string, any>(scheme.boxes.map((b: any) => [b.id, b]));
  const addresses: Address[] = scheme.houses.map((h: any) => {
    const c = h.box ? boxes.get(h.box) : undefined;
    return {
      id: h.id, buildingId: h.loc, code: h.code, kind: h.kind, title: h.title, lat: h.lat, lon: h.lon,
      name: h.name, city: "Маншук", street: h.street, number: h.number,
      feasibility: h.feasibility, boxId: c?.id ?? null, box: c?.name ?? null,
      freePorts: c ? Math.max(0, Number(c.capacity) || 0) : 0,
      route: c ? { cabinet: c.id, cabinetName: c.name, routeM: null, dropM: h.dropM ?? null, via: h.pole ? `опора ${h.pole}` : null } : null,
    } satisfies Address;
  });
  for (const m of mdus()) {
    const c = m.box ? boxes.get(m.box) ?? m.network?.boxes?.find((b) => b.id === m.box) : undefined;
    const i = addresses.findIndex((a) => a.id === m.id);
    const a: Address = { ...(i >= 0 ? addresses[i] : {}), id: m.id, name: m.name, city: "Маншук", street: m.street ?? null, number: m.number ?? null,
      ...(m.lat != null ? { lat: m.lat, lon: m.lon } : {}), ...(m.loc ? { buildingId: m.loc } : {}), ...(m.kind ? { kind: m.kind } : {}),
      feasibility: c ? "confirmed" : "unverified", boxId: c?.id ?? null, box: c?.name ?? null, freePorts: m.flats,
      route: c ? { cabinet: c.id, cabinetName: c.name, routeM: null, dropM: null, via: null } : null,
      ontPreinstalled: true, flats: m.flats, entrances: m.entrances, floors: m.floors };
    if (i >= 0) addresses[i] = a; else addresses.push(a);
  }
  return (cache = { scheme, addresses });
}
export const resetCoverageCache = () => { cache = undefined; mduCache = undefined; };

export const allAddresses = () => manshuk().addresses;
let byId: { list: Address[]; m: Map<string, Address> } | undefined;
export const addressById = (id: string) => {
  const list = allAddresses();
  if (byId?.list !== list) byId = { list, m: new Map(list.map((a) => [a.id, a])) };
  const a = byId.m.get(id);
  if (a) return a;
  // an entrance address of the tech module (ADDR-MNS-146-2) → the block billing keeps (ADDR-MNS-146)
  const e = /^(ADDR-.+)-(\d)$/.exec(id);
  return e && mdus().some((m) => m.id === e[1] && m.techAddressPerEntrance) ? byId.m.get(e[1]) : undefined;
};

/** live subscriptions at an address (one subscription per private house) */
export function subscriptionsAt(addressId: string) {
  return repo.list(C.product[0], C.product[1], (p) => (p.place ?? []).some((pl: any) => pl.id === addressId) && !["terminated", "cancelled"].includes(p.status));
}
/** the live subscriptions of every address at once (one pass over TMF637) */
export function liveByPlace() {
  const m = new Map<string, any[]>();
  for (const p of repo.list(C.product[0], C.product[1], (x) => !["terminated", "cancelled"].includes(x.status))) for (const pl of p.place ?? []) m.set(pl.id, [...(m.get(pl.id) ?? []), p]);
  return m;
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

export function verdict(a: Address, live: Map<string, any[]> = liveByPlace()) {
  if (a.flats) {
    const f = flatsOf(a.id)!.flats, free = f.filter((x) => !x.taken).length;
    const available = a.feasibility === "confirmed" && free > 0;
    return { ...a, available, connected: free === 0, freeFlats: free,
      verdict: free === 0 ? "Все квартиры дома уже подключены к DALACOM"
        : a.feasibility !== "confirmed" ? "Техническая возможность не подтверждена — нужен выезд на обследование: шкаф для дома ещё не назначен"
          : `ONT уже стоит в каждой квартире — выберите свою, подключение без инсталлятора · свободно ${free} из ${a.flats}` };
  }
  const taken = live.get(a.id) ?? [];
  // the ports of the cabinet: its capacity on the scheme minus the live subscriptions of the other houses it serves
  const used = a.boxId ? allAddresses().filter((x) => x.boxId === a.boxId && x.id !== a.id).reduce((n, x) => n + (live.get(x.id)?.length ?? 0), 0) : 0;
  const free = Math.max(0, a.freePorts - used);
  // OSS holds the line: the house is on a line with an order in the tech module even if billing has no subscription for it (14.12)
  const ossOrder = !taken.length ? techOrderAt(a.id) : undefined;
  const busy = taken.length > 0 || !!ossOrder;
  const available = a.feasibility === "confirmed" && free > 0 && !busy;
  const text = ossOrder ? "Дом уже подключён к DALACOM" : busy ? (taken.some((p) => p.status === "pendingActive") ? "По этому дому уже оформлена заявка — инсталлятор приедет в назначенный день" : "Дом уже подключён к DALACOM")
    : a.feasibility === "confirmed" ? (free > 0 ? a.ontPreinstalled ? "ONT уже установлен в доме — подключение без инсталлятора, по QR-коду" : `Подключение доступно${a.route ? ` · шкаф ${shortCab(a.route.cabinetName)}` : ""}${a.route?.dropM != null ? ` · ввод ${Math.round(a.route.dropM)} м` : ""}` : "Нет свободных портов в шкафу — заявка в лист ожидания")
      : a.feasibility === "out_of_zone" ? "Нет техвозможности: дом не в зоне шкафа по исполнительной схеме — оставьте заявку, сеть расширяется"
        : a.feasibility === "social" ? "Социальный объект — подключается оператором через ОРК"
          : "Техническая возможность не подтверждена — нужен выезд на обследование";
  return { ...a, available, connected: busy, freePorts: free, verdict: text };
}
/** «ОРКСПн 50/001(1)/3» → «1/3» */
export const shortCab = (id: string) => { const m = /\((\d)\)\/(\d+)/.exec(id); return m ? `${m[1]}/${m[2]}` : id.replace(/^ОРКСПн\s*|^ОРК\s*/, ""); };

const STOP = new Set(["с", "д", "ул", "дом", "село"]);
const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[.,«»"()]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w));
export function checkAddress(q: string) {
  const t = norm(q);
  if (!t.length || q.trim().length < 2) return [];
  const live = liveByPlace();
  return allAddresses()
    .filter((a) => { const n = norm(`${a.name} ${a.id} ${a.code ?? ""} ${a.title ?? ""}`); return t.every((w) => n.some((x) => x.startsWith(w) || (w.length > 3 && x.includes(w)))); })
    .slice(0, 30).map((a) => verdict(a, live));
}
