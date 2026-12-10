/**
 * Places and feasibility, exactly as TM Forum exposes them:
 *   TMF673 GeographicAddress            — every house of the Manshuk network map + the tech-accounting demo addresses (read-only in the API)
 *   TMF673 GeographicAddressValidation  — "type an address, get the matching ones" (validationResult success | partial | fails)
 *   TMF645 CheckServiceQualification    — can GPON internet be provided at this place (qualificationResult qualified | unqualified,
 *                                         eligibilityUnavailabilityReason, supportingResource = the ОРКСПн cabinet)
 * The rules (cabinet zone ≤ 350 m, one subscription per private house) come from coverage.ts (network map data).
 * Call inside tx().
 */
import { clock } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { allAddresses, addressById, checkAddress, verdict, type Address } from "./coverage.ts";
import { ref } from "./common.ts";

export const PL = { address: ["TMF673", "/geographicAddress"], validation: ["TMF673", "/geographicAddressValidation"], sq: ["TMF645", "/checkServiceQualification"] } as const;
export const SERVICE_SPEC = { id: "CFS_InternetAccess_GPON", name: "Домашний интернет GPON", "@referredType": "ServiceSpecification" };

/** TMF673 document of an address */
export function addressDoc(a: Address) {
  const tech = !a.id.startsWith("MNS-");
  const m = tech ? /^(.*?),\s*ул\.\s*([^,]+),\s*(\d+\w*),\s*(подъезд\s*\d+)/.exec(a.name) : null;
  return {
    id: a.id, name: a.name, city: a.city, country: "KZ",
    ...(tech ? (m ? { streetType: "улица", streetName: m[2].trim(), streetNr: m[3], geographicSubAddress: [{ id: `${a.id}-E`, buildingName: m[1].trim(), name: m[4], subAddressType: "entrance" }] } : {})
      : { ...(a.street ? { streetName: a.street } : {}), ...(a.number ? { streetNr: a.number } : {}) }),
    "@type": "GeographicAddress",
  };
}
export function seedAddresses(opts: { silent?: boolean } = { silent: true }) {
  for (const a of allAddresses()) repo.upsert(PL.address[0], PL.address[1], addressDoc(a), opts);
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
      ...(q.address?.route?.cabinet ? { supportingResource: [{ id: q.address.route.cabinet, name: q.address.route.cabinet, "@referredType": "PhysicalResource" }] } : {}),
      ...(q.address ? { serviceCharacteristic: [
        { name: "ontInstalled", value: !!q.address.ontPreinstalled, valueType: "boolean" },
        { name: "installationType", value: q.address.ontPreinstalled ? "selfInstall" : "technicianVisit", valueType: "string" },
        ...(q.address.flats ? [{ name: "flatCount", value: q.address.flats, valueType: "number" }] : []),
        ...(q.verdict?.available && q.address.route?.routeM != null ? [{ name: "routeLengthToCabinet", value: Math.round(q.address.route.routeM), valueType: "number" }, ...(q.address.route.via ? [{ name: "dropPole", value: q.address.route.via, valueType: "string" }] : [])] : []),
      ] } : {}),
    };
    if (q.reason && doc.provideUnavailabilityReason !== false) it.eligibilityUnavailabilityReason = [{ code: q.reason.code, label: q.reason.label }];
  }
  Object.assign(doc, { state: "done", qualificationResult: all ? "qualified" : "unqualified", checkServiceQualificationDate: clock.nowUtc(), effectiveQualificationDate: clock.nowUtc(), instantSyncQualification: true });
}
