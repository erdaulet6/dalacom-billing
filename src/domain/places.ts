/**
 * Places and feasibility, exactly as TM Forum exposes them:
 *   TMF673 GeographicAddress            — every address of the Маншук as-built scheme «ВПТС» (the tech module's ADDR-MNS-… ids;
 *                                         read-only in the API)
 *   TMF673 GeographicAddressValidation  — "type an address, get the matching ones" (validationResult success | partial | fails)
 *   TMF645 CheckServiceQualification    — can GPON internet be provided at this place (qualificationResult qualified | unqualified,
 *                                         eligibilityUnavailabilityReason, supportingResource = the ОРКСПн cabinet)
 * The rules (the serving cabinet named on the scheme, one subscription per private house) come from coverage.ts.
 * Call inside tx().
 */
import { clock } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { allAddresses, addressById, checkAddress, mduList, ontSerialOf, verdict, type Address, type Mdu } from "./coverage.ts";
import { db } from "../db.ts";
import { ref } from "./common.ts";

export const PL = { address: ["TMF673", "/geographicAddress"], validation: ["TMF673", "/geographicAddressValidation"], sq: ["TMF645", "/checkServiceQualification"] } as const;
export const SERVICE_SPEC = { id: "CFS_InternetAccess_GPON", name: "Домашний интернет GPON", "@referredType": "ServiceSpecification" };

/** TMF673 document of an address: the street and house number as the ВПТС scheme writes them, the building of the tech
 *  module's directory (LOC-B-MNS-…) as its geographicLocation: a GeoJSON point, bbox = the scheme's lon/lat (±20 m) */
export function addressDoc(a: Address) {
  return {
    id: a.id, name: a.name, city: a.city, country: "KZ",
    ...(a.street ? { streetType: "улица", streetName: a.street } : {}), ...(a.number ? { streetNr: a.number } : {}),
    ...(a.buildingId ? { geographicLocation: { id: a.buildingId, name: a.code ?? a.buildingId, "@type": "GeoJsonPoint", ...(a.lat != null && a.lon != null ? { bbox: [a.lon, a.lat, a.lon, a.lat] } : {}), "@referredType": "GeographicLocation" } } : {}),
    "@type": "GeographicAddress",
  };
}
export function seedAddresses(opts: { silent?: boolean } = { silent: true }) {
  for (const a of allAddresses()) repo.upsert(PL.address[0], PL.address[1], addressDoc(a), opts);
}

/**
 * At every start (idempotent): the TMF673 directory follows the ВПТС scheme — a new or renamed scheme address is upserted —
 * and records made on the old illustrated map (MNS-h…, MNS-flat16) move to the scheme address with the same street and house
 * number when exactly one scheme address has them. TMF637 product place, TMF622 order item place, TMF646 appointment
 * relatedPlace and TMF697 work order place are rewritten; the old TMF673 documents are kept, so every old reference stays
 * readable. An old address with no unique match is left as it was (reported in the log).
 */
const key = (street?: string | null, nr?: string | null) => `${String(street ?? "").toLowerCase().replace(/ё/g, "е").replace(/^ул\.\s*/, "").trim()}|${String(nr ?? "").toLowerCase().trim()}`;
export function migrateAddresses() {
  let upserted = 0;
  for (const a of allAddresses()) { const d = addressDoc(a), cur = repo.get(PL.address[0], PL.address[1], a.id); if (!cur || cur.name !== d.name || cur.streetName !== d.streetName || cur.streetNr !== d.streetNr) { repo.upsert(PL.address[0], PL.address[1], d, { silent: true }); upserted++; } }
  const old = repo.list(PL.address[0], PL.address[1], (x) => /^MNS-/.test(String(x.id)));
  if (!old.length) return { upserted, moved: 0, unmatched: [] as string[] };
  const byKey = new Map<string, Address[]>();
  for (const a of allAddresses()) if (a.street && a.number && !a.flats) byKey.set(key(a.street, a.number), [...(byKey.get(key(a.street, a.number)) ?? []), a]);
  const to = new Map<string, Address>();
  const unmatched: string[] = [];
  // a ЖК of the user's decision (public/map/manshuk-mdu.json «previous»): the old block moves flat for flat, its ONT serial with it
  const prev = new Map<string, Mdu>();
  for (const m of mduList()) for (const id of m.previous ?? []) prev.set(id, m);
  for (const o of old) {
    const m = prev.get(o.id);
    if (m && addressById(m.id)) { to.set(o.id, addressById(m.id)!); continue; }
    const hit = byKey.get(key(o.streetName, o.streetNr)) ?? []; if (hit.length === 1) to.set(o.id, hit[0]); else unmatched.push(o.id);
  }
  const flatOf = (p: any) => Number((p.productCharacteristic ?? []).find((c: any) => c.name === "flat")?.value);
  const fits = (p: any, pl: any) => { const m = prev.get(pl?.id); return !m || (flatOf(p) >= 1 && flatOf(p) <= m.flats); };
  const swap = (pl: any) => { const n = pl?.id ? to.get(pl.id) : undefined; return n ? { ...pl, id: n.id, href: addressRef(n.id).href, name: n.name } : pl; };
  const used = (pl: any) => !!(pl?.id && to.has(pl.id));
  // orders, visits and work orders of an old ЖК stay where they are: only a subscription knows its flat
  const usedHouse = (pl: any) => used(pl) && !prev.has(pl.id);
  let moved = 0;
  const fix = (api: string, coll: string, has: (d: any) => boolean, change: (d: any) => any) => {
    for (const d of repo.list(api, coll, has)) { repo.upsert(api, coll, change(d), { silent: true }); moved++; }
  };
  const serials = new Map<string, string>();
  fix("TMF637", "/product", (p) => (p.place ?? []).some((pl: any) => used(pl) && fits(p, pl)), (p) => {
    const m = prev.get(p.place.find(used)?.id);
    if (!m) return { ...p, place: p.place.map(swap) };
    const ont = (p.productCharacteristic ?? []).find((c: any) => c.name === "ontSerial")?.value, now = ontSerialOf(m.id, flatOf(p));
    if (ont && ont !== now) serials.set(String(ont), now);
    return { ...p, place: p.place.map(swap), productCharacteristic: (p.productCharacteristic ?? []).map((c: any) => (c.name === "ontSerial" ? { ...c, value: now } : c)) };
  });
  for (const [a, b] of serials) db.prepare("UPDATE takeover SET ont_serial=? WHERE ont_serial=?").run(b, a);
  const swapH = (pl: any) => (usedHouse(pl) ? swap(pl) : pl);
  fix("TMF622", "/productOrder", (o) => (o.productOrderItem ?? []).some((i: any) => (i.product?.place ?? []).some(usedHouse)),
    (o) => ({ ...o, productOrderItem: o.productOrderItem.map((i: any) => (i.product?.place ? { ...i, product: { ...i.product, place: i.product.place.map(swapH) } } : i)) }));
  fix("TMF646", "/appointment", (a) => usedHouse(a.relatedPlace), (a) => ({ ...a, relatedPlace: swap(a.relatedPlace) }));
  fix("TMF697", "/workOrder", (w) => usedHouse(w.place) || (Array.isArray(w.place) && w.place.some(usedHouse)), (w) => ({ ...w, place: Array.isArray(w.place) ? w.place.map(swapH) : swapH(w.place) }));
  return { upserted, moved, unmatched: [...unmatched, ...prev.keys()].filter((id) => repo.list("TMF637", "/product", (p) => (p.place ?? []).some((pl: any) => pl.id === id)).length > 0) };
}
export const addressRef = (id: string, role = "installationAddress") => { const a = addressById(id); return { ...ref(PL.address, id, a?.name ?? id), role, "@referredType": "GeographicAddress" }; };

/** TMF673 POST geographicAddressValidation */
export function validateAddress(doc: any) {
  const s = doc.submittedGeographicAddress ?? {};
  const text = [s.name, s.city, s.streetName, s.streetNr].filter(Boolean).join(" ");
  if (!text.trim()) throw new TmfError(422, "submittedGeographicAddress: укажите улицу и дом (streetName, streetNr) или name", "Unprocessable Entity", "EMPTY_ADDRESS");
  const found = checkAddress(text);
  const exact = found.filter((a) => (!s.streetNr || String(a.number ?? "").toLowerCase() === String(s.streetNr).toLowerCase()));
  const pick = exact.length === 1 ? exact : found.length === 1 ? found : [];
  Object.assign(doc, {
    state: "done", validationDate: clock.nowUtc(),
    validationResult: pick.length === 1 ? "success" : found.length ? "partial" : "fails",
    ...(pick.length === 1 ? { validGeographicAddress: repo.get(PL.address[0], PL.address[1], pick[0].id) ?? addressDoc(pick[0]) } : {}),
    ...(doc.provideAlternative !== false && found.length && pick.length !== 1 ? { alternateGeographicAddress: found.slice(0, 10).map((a) => repo.get(PL.address[0], PL.address[1], a.id) ?? addressDoc(a)) } : {}),
  });
}

/** qualification of one place for GPON internet */
export function qualify(addressId: string) {
  const a = addressById(addressId);
  if (!a) return { result: "unqualified" as const, reason: { code: "ADDRESS_NOT_FOUND", label: `Адрес ${addressId} не найден в данных сети` }, address: undefined, verdict: undefined };
  const v = verdict(a);
  const reason = v.available ? undefined
    : v.connected ? { code: "ALREADY_CONNECTED", label: v.verdict }
      : a.feasibility === "out_of_zone" ? { code: "OUT_OF_COVERAGE", label: v.verdict }
        : a.feasibility === "social" ? { code: "OPERATOR_CONNECTION_ONLY", label: v.verdict }
          : a.feasibility === "confirmed" ? { code: "NO_FREE_PORT", label: v.verdict }
            : { code: "SURVEY_REQUIRED", label: v.verdict };
  return { result: v.available ? "qualified" as const : "unqualified" as const, reason, address: a, verdict: v };
}

/** TMF645 POST checkServiceQualification (instant, synchronous) */
export function checkServiceQualification(doc: any) {
  const items = doc.serviceQualificationItem ?? [];
  if (!items.length) throw new TmfError(422, "serviceQualificationItem: укажите место (service.place)", "Unprocessable Entity", "NO_ITEMS");
  let all = true;
  for (const [i, it] of items.entries()) {
    const placeId = it.service?.place?.[0]?.id;
    if (!placeId) throw new TmfError(422, `serviceQualificationItem[${i}].service.place[0].id обязателен`, "Unprocessable Entity", "PLACE_REQUIRED");
    const q = qualify(String(placeId));
    if (q.result !== "qualified") all = false;
    it.id ??= String(i + 1);
    it.state = "done";
    it.qualificationResult = q.result;
    it.service = {
      ...it.service, serviceSpecification: it.service?.serviceSpecification ?? SERVICE_SPEC, state: "feasibilityChecked",
      place: [addressRef(String(placeId))],
      ...(q.address?.route?.cabinet ? { supportingResource: [{ id: q.address.route.cabinet, name: q.address.route.cabinetName, "@referredType": "PhysicalResource" }] } : {}),
      ...(q.address ? { serviceCharacteristic: [
        { name: "ontInstalled", value: !!q.address.ontPreinstalled, valueType: "boolean" },
        { name: "installationType", value: q.address.ontPreinstalled ? "selfInstall" : "technicianVisit", valueType: "string" },
        ...(q.address.flats ? [{ name: "flatCount", value: q.address.flats, valueType: "number" }] : []),
        // DALACOM extension (15.12): free capacity behind the serving cabinet — ports of the ОРК (or free flats with a developer ONT)
        ...(q.verdict && (q.verdict as any).freePorts != null ? [{ name: "freePorts", value: (q.verdict as any).freePorts, valueType: "number" }] : []),
        ...(q.verdict && (q.verdict as any).freeFlats != null ? [{ name: "freeFlats", value: (q.verdict as any).freeFlats, valueType: "number" }] : []),
        ...(q.address.route?.cabinetName ? [{ name: "servingCabinet", value: q.address.route.cabinetName, valueType: "string" }] : []),
        ...(q.verdict?.available && q.address.route?.dropM != null ? [{ name: "dropLength", value: Math.round(q.address.route.dropM), valueType: "number" }, ...(q.address.route.via ? [{ name: "dropPole", value: q.address.route.via, valueType: "string" }] : [])] : []),
      ] } : {}),
    };
    if (q.reason && doc.provideUnavailabilityReason !== false) it.eligibilityUnavailabilityReason = [{ code: q.reason.code, label: q.reason.label }];
  }
  Object.assign(doc, { state: "done", qualificationResult: all ? "qualified" : "unqualified", checkServiceQualificationDate: clock.nowUtc(), effectiveQualificationDate: clock.nowUtc(), instantSyncQualification: true });
}
