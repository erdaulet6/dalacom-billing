/**
 * Parties as TM Forum models them (SID Party / PartyRole):
 *   TMF632 Individual | Organization — WHO (name, ИИН/БИН as individualIdentification / organizationIdentification, contactMedium)
 *   TMF629 Customer   — the customer ROLE of that party (engagedParty → Individual/Organization); BillingAccount.relatedParty points to it
 *   TMF669 PartyRole  — other roles, here "Installer" (engagedParty → Individual for staff, Organization for a partner company)
 * Billing keeps only customer.id → party link; names, documents and phones live in the TMF632 documents.
 * Call inside tx().
 */
import { clock } from "../clock.ts";
import { one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { C, ref } from "./common.ts";

export interface CustomerView { id: string; kind: "individual" | "organization"; name: string; iin: string | null; phone: string | null; email: string | null; created: string; partyId: string | null; partyType: "Individual" | "Organization" }

export const P = {
  individual: ["TMF632", "/individual"],
  organization: ["TMF632", "/organization"],
  customer: ["TMF629", "/customer"],
  partyRole: ["TMF669", "/partyRole"],
} as const;

const contactMedium = (phone?: string | null, email?: string | null) => [
  ...(phone ? [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "mobile", phoneNumber: phone } }] : []),
  ...(email ? [{ mediumType: "email", preferred: !phone, characteristic: { contactType: "email", emailAddress: email } }] : []),
];
const phoneOf = (doc: any) => doc?.contactMedium?.find((m: any) => m.characteristic?.phoneNumber)?.characteristic.phoneNumber ?? null;
const emailOf = (doc: any) => doc?.contactMedium?.find((m: any) => m.characteristic?.emailAddress)?.characteristic.emailAddress ?? null;

export function partyRef(type: "Individual" | "Organization", id: string, name: string, role?: string) {
  return { ...ref(type === "Individual" ? P.individual : P.organization, id, name), ...(role ? { role } : {}), "@referredType": type };
}
export const partyDoc = (type: "Individual" | "Organization", id: string) => { const c = type === "Individual" ? P.individual : P.organization; return repo.get(c[0], c[1], id); };
export const partyName = (doc: any) => doc?.fullName ?? doc?.formattedName ?? doc?.tradingName ?? doc?.name ?? [doc?.givenName, doc?.familyName].filter(Boolean).join(" ");

/** TMF632: an individual or an organization */
export function createParty(p: { kind?: string; name: string; iin?: string | null; phone?: string | null; email?: string | null }, opts: { silent?: boolean; id?: string } = {}) {
  const name = String(p.name ?? "").trim();
  if (name.length < 2) throw new TmfError(422, "Укажите имя клиента (не короче 2 символов)", "Unprocessable Entity", "INVALID_CUSTOMER");
  if (p.iin && !/^\d{12}$/.test(String(p.iin))) throw new TmfError(422, "ИИН/БИН должен состоять из 12 цифр", "Unprocessable Entity", "INVALID_IIN");
  if (p.kind === "organization") {
    const id = opts.id ?? seqId("ORG", 4);
    repo.upsert(...P.organization, {
      id, name, tradingName: name, isLegalEntity: true, status: "validated",
      ...(p.iin ? { organizationIdentification: [{ identificationType: "BIN", identificationId: String(p.iin), issuingAuthority: "Республика Казахстан" }] } : {}),
      contactMedium: contactMedium(p.phone, p.email), "@type": "Organization",
    }, opts);
    return { type: "Organization" as const, id, name };
  }
  const parts = name.split(/\s+/);
  const id = opts.id ?? seqId("IND", 4);
  repo.upsert(...P.individual, {
    id, givenName: parts[0], familyName: parts.length > 1 ? parts.slice(1).join(" ") : "", fullName: name, formattedName: name, status: "validated",
    ...(p.iin ? { individualIdentification: [{ identificationType: "IIN", identificationId: String(p.iin), issuingAuthority: "Республика Казахстан" }] } : {}),
    contactMedium: contactMedium(p.phone, p.email), "@type": "Individual",
  }, opts);
  return { type: "Individual" as const, id, name };
}

/** TMF629: the customer role of a party + the ledger link */
export function createCustomerRole(party: { type: "Individual" | "Organization"; id: string; name: string }, opts: { silent?: boolean } = {}): string {
  const id = seqId("CUST", 4);
  const pd = partyDoc(party.type, party.id);
  repo.upsert(...P.customer, {
    id, name: party.name, status: "Approved", engagedParty: partyRef(party.type, party.id, party.name),
    contactMedium: pd?.contactMedium ?? [], validFor: { startDateTime: clock.nowUtc() }, "@type": "Customer",
  }, opts);
  run("INSERT INTO customer (id, party_id, party_type, created) VALUES (?,?,?,?)", id, party.id, party.type, clock.nowIso());
  return id;
}

/** a TMF629 Customer created through the API (e.g. by the CRM or the subscriber app) gets its ledger link on first use */
export function ensureCustomerLink(customerId: string): boolean {
  if (one("SELECT 1 FROM customer WHERE id=?", customerId)) return true;
  const c = repo.get(...P.customer, customerId);
  if (!c) return false;
  const t = c.engagedParty?.["@referredType"] === "Organization" ? "Organization" : "Individual";
  run("INSERT INTO customer (id, party_id, party_type, created) VALUES (?,?,?,?)", c.id, c.engagedParty?.id ?? null, t, clock.nowIso());
  return true;
}

/** the customer as billing needs it, read from TMF629 Customer + TMF632 party */
export function customerView(id: string): CustomerView | undefined {
  const row = one<any>("SELECT * FROM customer WHERE id=?", id);
  if (!row) return undefined;
  const c = repo.get(...P.customer, id);
  const pd = row.party_id ? partyDoc(row.party_type, row.party_id) : undefined;
  const iden = (pd?.individualIdentification ?? pd?.organizationIdentification ?? [])[0];
  return {
    id, kind: row.party_type === "Organization" ? "organization" : "individual", name: partyName(pd) || c?.name || id,
    iin: iden?.identificationId ?? null, phone: phoneOf(pd) ?? phoneOf(c), email: emailOf(pd) ?? emailOf(c), created: row.created,
    partyId: row.party_id, partyType: row.party_type,
  };
}

/** TMF666/TMF622 relatedParty → existing Customer, or an existing party (Customer role is added), or a new party + Customer */
export function resolveCustomer(party: any, fallback: { name?: string; phone?: string | null; iin?: string | null; email?: string | null } = {}): string {
  const pid = party?.id ? String(party.id) : undefined;
  if (pid && ensureCustomerLink(pid)) return pid;
  if (pid) {
    const t = party["@referredType"] === "Organization" ? "Organization" : "Individual";
    const pd = partyDoc(t, pid);
    if (pd) {
      const existing = one<any>("SELECT id FROM customer WHERE party_id=?", pid);
      return existing?.id ?? createCustomerRole({ type: t, id: pid, name: partyName(pd) });
    }
  }
  const p = createParty({ kind: party?.["@referredType"] === "Organization" ? "organization" : "individual", name: party?.name ?? fallback.name ?? "", phone: fallback.phone, iin: fallback.iin, email: fallback.email });
  return createCustomerRole(p);
}

export function customerRef(id: string) {
  const c = customerView(id);
  return { ...ref(P.customer, id, c?.name ?? id), role: "Customer", "@referredType": "Customer" };
}

/* ───────── installers: TMF669 PartyRole "Installer" ───────── */

export interface InstallerView { id: string; name: string; phone: string | null; kind: "staff" | "partner"; rating: number; partyId: string; partyType: string; status: string; settlementAccount: string | null;
  /** can he take visits now: TMF669 PartyRole.characteristic "availability" (+ "availableFrom" — the day he is back, "availabilityBy" — who set it) */
  availability: Availability; availableFrom: string | null; availabilityBy: string | null; availabilityDate: string | null }
const charVal = (doc: any, name: string) => doc?.characteristic?.find((c: any) => c.name === name)?.value;

export function createInstaller(o: { id: string; name: string; phone: string; kind: "staff" | "partner"; rating: number }, opts: { silent?: boolean } = {}) {
  const party = createParty({ kind: o.kind === "partner" ? "organization" : "individual", name: o.name, phone: o.phone }, opts);
  const settlement = `SA-${o.id}`;
  repo.upsert("TMF666", "/settlementAccount", {
    id: settlement, name: `Расчёты с инсталлятором ${o.name}`, accountType: "settlement", state: "active", description: "Счёт для выплат по модели вознаграждения (TMF738)",
    relatedParty: [{ ...partyRef(party.type, party.id, party.name, "Installer") }], lastModified: clock.nowUtc(), "@type": "SettlementAccount",
  }, opts);
  repo.upsert(...P.partyRole, {
    id: o.id, name: "Installer", roleType: { name: "Installer" }, status: "active", engagedParty: partyRef(party.type, party.id, party.name),
    characteristic: [
      { name: "engagement", value: o.kind === "partner" ? "partner" : "employee", valueType: "string" },
      { name: "skill", value: "GPON installation", valueType: "string" },
      { name: "rating", value: o.rating, valueType: "number" },
    ],
    contactMedium: contactMedium(o.phone), account: [ref(["TMF666", "/settlementAccount"] as const, settlement, `Расчёты ${o.name}`, "SettlementAccount")],
    validFor: { startDateTime: clock.nowUtc() }, "@type": "PartyRole",
  }, opts);
  return o.id;
}

export function installerView(id: string): InstallerView | undefined {
  const r = repo.get(...P.partyRole, id);
  if (!r || r.name !== "Installer") return undefined;
  const t = r.engagedParty?.["@referredType"] === "Organization" ? "Organization" : "Individual";
  const pd = partyDoc(t, r.engagedParty?.id);
  return { id: r.id, name: r.engagedParty?.name ?? partyName(pd), phone: phoneOf(r) ?? phoneOf(pd), kind: charVal(r, "engagement") === "partner" ? "partner" : "staff",
    rating: Number(charVal(r, "rating") ?? 0), partyId: r.engagedParty?.id, partyType: t, status: r.status ?? "active", settlementAccount: r.account?.[0]?.id ?? null,
    availability: (AVAILABILITY[charVal(r, "availability") as Availability] ? charVal(r, "availability") : "onShift") as Availability, availableFrom: charVal(r, "availableFrom") ?? null,
    availabilityBy: charVal(r, "availabilityBy") ?? null, availabilityDate: charVal(r, "availabilityDate") ?? null };
}
/** whether the installer works and takes visits. "onShift" is the only working state; the others say why he does not.
 *  The installer sets it in his app, the office in the console — both write the same TMF669 PartyRole characteristic. */
export const AVAILABILITY = { onShift: "На смене", dayOff: "Выходной", businessTrip: "В командировке", sickLeave: "На больничном", vacation: "В отпуске" } as const;
export type Availability = keyof typeof AVAILABILITY;
/** one rule everywhere (visit windows, WFM pick, lists): an active installer works on `date` when he is on shift,
 *  or when he is away but the day he is back (availableFrom) has come. Away with no return day — not counted on any day. */
export const worksOn = (i: InstallerView, date: string) => i.status === "active" && (i.availability === "onShift" || (!!i.availableFrom && date >= i.availableFrom));

/** set the availability (TMF669 PATCH of the characteristic; the change is published as a TMF669 AttributeValueChange event) */
export async function setAvailability(id: string, value: string, o: { from?: string | null; by: string }) {
  const i = installerView(id);
  if (!i) throw new TmfError(404, `Инсталлятор ${id} не найден`, "Not Found", "NOT_FOUND");
  if (!(value in AVAILABILITY)) throw new TmfError(422, `Неизвестный статус «${value}». Возможные: ${Object.entries(AVAILABILITY).map(([k, v]) => `${k} — ${v}`).join(", ")}`, "Unprocessable Entity", "INVALID_AVAILABILITY");
  const from = value === "onShift" ? null : o.from ? String(o.from).slice(0, 10) : null;
  if (from && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from <= clock.today())) throw new TmfError(422, "День выхода на работу должен быть позже сегодняшнего", "Unprocessable Entity", "INVALID_AVAILABILITY");
  const keep = ["availability", "availableFrom", "availabilityBy", "availabilityDate"];
  await repo.patch(...P.partyRole, id, null, { apply: (prev) => ({ ...prev, characteristic: [
    ...(prev.characteristic ?? []).filter((c: any) => !keep.includes(c.name)),
    { name: "availability", value, valueType: "string" },
    ...(from ? [{ name: "availableFrom", value: from, valueType: "string" }] : []),
    { name: "availabilityBy", value: o.by, valueType: "string" },
    { name: "availabilityDate", value: clock.nowUtc(), valueType: "string" },
  ] }) });
  return installerView(id)!;
}
export const installers = () => repo.list(...P.partyRole, (r) => r.name === "Installer").map((r) => installerView(r.id)!).filter(Boolean);
export const installerRef = (id: string) => { const i = installerView(id)!; return { ...ref(P.partyRole, id, i.name), role: "Installer", "@referredType": "PartyRole" }; };
