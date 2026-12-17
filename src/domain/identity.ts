/**
 * Digital Identity (TMF720) личного кабинета абонента. Решение руководства 13.12.2026 — правило DALACOM (не требование TM Forum):
 * «один подтверждённый номер телефона — один личный кабинет — несколько лицевых счетов».
 *
 * Модель SID не меняется: Party (TMF632) → Customer (TMF629) → BillingAccount (TMF666) → Product (TMF637).
 * Учётная запись входа (digital_identity) — отдельная сущность: постоянный id (DI-…), ссылка на Party, подтверждённый номер
 * входа +7XXXXXXXXXX (уникален среди действующих кабинетов — индекс базы), состояние, способы входа, сеансы, история.
 * Контактный телефон Party и номер входа — разные вещи: контактные телефоны глобально не уникальны.
 *
 * Единый механизм идентификации клиента (identifyCustomer) — для приложения, сайта, CRM, консоли, прямого API и импорта:
 * клиент находится по подтверждённым идентификаторам — номеру входа (учётная запись) и ИИН/БИН. Совпал номер, но ИИН другой —
 * ручная проверка (di_review), автоматического объединения разных людей нет. Совпал только контактный телефон — новый клиент
 * и отметка «возможный дубликат» для сотрудника.
 */
import { createHash, randomBytes } from "node:crypto";
import { actor } from "../actor.ts";
import { clock } from "../clock.ts";
import { afterCommit, afterRollback, all, inTx, one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { journal } from "./common.ts";
import { createCustomerRole, createParty, ensureCustomerLink, partyDoc, partyName } from "./parties.ts";
import { maskPhone, mustKzPhone, mustLoginPhone, toE164Kz } from "./phone.ts";

export type IdentityStatus = "active" | "suspended" | "locked" | "released";
export interface Identity { id: string; party_id: string | null; party_type: "Individual" | "Organization" | null; login_phone: string; status: IdentityStatus; status_reason: string | null; created: string; updated: string; last_login: string | null }
type PartyType = "Individual" | "Organization";

const now = () => clock.nowIso();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const by = () => { const a = actor(); return a.identityId ? `identity:${a.identityId}` : a.id; };
const conflict = (msg: string, code: string, extra?: any) => Object.assign(new TmfError(409, msg, "Conflict", code), extra ? { details: extra } : {});

export const identityById = (id: string) => one<Identity>("SELECT * FROM digital_identity WHERE id=?", String(id ?? ""));
export const identityByPhone = (e164: string) => one<Identity>("SELECT * FROM digital_identity WHERE login_phone=? AND status<>'released'", e164);
export const identityOfParty = (partyId: string) => one<Identity>("SELECT * FROM digital_identity WHERE party_id=? AND status<>'released'", partyId);

export function history(identityId: string, action: string, oldV: string | null, newV: string | null, reason?: string, who = by()) {
  run("INSERT INTO di_history (identity_id, at, action, old_value, new_value, actor, reason) VALUES (?,?,?,?,?,?,?)", identityId, now(), action, oldV, newV, who, reason ?? null);
}

/* ───────── Party helpers ───────── */
const phoneOfDoc = (d: any): string | null => { for (const m of d?.contactMedium ?? []) { const e = toE164Kz(m?.characteristic?.phoneNumber); if (e) return e; } return null; };
export const iinOfParty = (type: PartyType | null, id: string) => { const d = type ? partyDoc(type, id) : undefined; return (d?.individualIdentification ?? d?.organizationIdentification ?? [])[0]?.identificationId ?? null; };
const iinCol = (coll: string) => (coll === "/individual" ? "$.individualIdentification[0].identificationId" : "$.organizationIdentification[0].identificationId");
/** the party with this IIN/BIN (TMF632 individualIdentification / organizationIdentification) */
export function partyByIin(iin: string): { id: string; type: PartyType } | undefined {
  for (const [coll, type] of [["/individual", "Individual"], ["/organization", "Organization"]] as const) {
    const r = one<any>(`SELECT id FROM res WHERE api='TMF632' AND coll=? AND json_extract(body, '${iinCol(coll)}')=? LIMIT 1`, coll, iin);
    if (r) return { id: r.id, type };
  }
  return undefined;
}
/** parties that are customers and list this phone as a contact (used once: at the first sign-in and in the migration report) */
function customerPartiesWithContact(e164: string): { id: string; type: PartyType }[] {
  return all<any>("SELECT DISTINCT party_id, party_type FROM customer WHERE party_id IS NOT NULL").filter((c) => phoneOfDoc(partyDoc(c.party_type, c.party_id)) === e164)
    .map((c) => ({ id: c.party_id, type: c.party_type }));
}
const customerOfParty = (p: { id: string; type: PartyType }) => one<any>("SELECT id FROM customer WHERE party_id=? ORDER BY created LIMIT 1", p.id)?.id
  ?? createCustomerRole({ type: p.type, id: p.id, name: partyName(partyDoc(p.type, p.id)) || p.id });

/* ───────── reviews (ручная проверка) ───────── */
export function openReview(kind: string, o: { identityId?: string | null; phone?: string | null; partyIds?: string[]; details: any }): string {
  const parties = JSON.stringify([...(o.partyIds ?? [])].sort());
  const open = one<any>("SELECT id FROM di_review WHERE kind=? AND status='open' AND COALESCE(phone,'')=? AND COALESCE(party_ids,'')=?", kind, o.phone ?? "", parties);
  if (open) return open.id;
  const id = seqId("IDR");
  run("INSERT INTO di_review (id, kind, status, identity_id, phone, party_ids, details, created, created_by) VALUES (?,?,?,?,?,?,?,?,?)",
    id, kind, "open", o.identityId ?? null, o.phone ?? null, parties, JSON.stringify(o.details), now(), by());
  // the migration report is a queue for the employee, not a financial event: no journal line at every start
  if (kind !== "migration") journal(null, "ATTENTION", `Проверка учётной записи ${id} (${KIND_RU[kind] ?? kind})${o.phone ? `: ${maskPhone(o.phone)}` : ""}`, { refType: "IdentityReview", refId: id });
  return id;
}
export const KIND_RU: Record<string, string> = {
  iin_mismatch: "номер входа совпал, ИИН другой", possible_duplicate: "возможный дубликат клиента", migration: "спорная связь при переносе",
  recovery: "восстановление доступа без старого номера", recycled_number: "номер перевыпущен другому человеку",
};

/* ───────── identity lifecycle ───────── */
function insertIdentity(phone: string, party?: { id: string; type: PartyType } | null, reason = "номер подтверждён SMS-кодом"): Identity {
  const id = seqId("DI");
  try {
    run("INSERT INTO digital_identity (id, party_id, party_type, login_phone, status, created, updated) VALUES (?,?,?,?,?,?,?)", id, party?.id ?? null, party?.type ?? null, phone, "active", now(), now());
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message)) throw conflict("На этот номер уже есть личный кабинет DALACOM — войдите по номеру телефона", "PHONE_TAKEN");
    throw e;
  }
  run("INSERT INTO di_credential (id, identity_id, type, status, created) VALUES (?,?,?,?,?)", seqId("CRD"), id, "sms_otp", "active", now());
  history(id, "created", null, phone, reason);
  if (party) history(id, "linked", null, party.id, reason);
  return identityById(id)!;
}
/** link a not yet registered identity to its party; one live identity per party (index) */
export function linkParty(identityId: string, party: { id: string; type: PartyType }, reason: string) {
  const di = identityById(identityId);
  if (!di) throw new TmfError(404, "Учётная запись не найдена", "Not Found", "NOT_FOUND");
  if (di.party_id === party.id) return;
  if (di.party_id) throw conflict("Учётная запись уже связана с другим клиентом", "IDENTITY_LINKED");
  try {
    const r = run("UPDATE digital_identity SET party_id=?, party_type=?, updated=? WHERE id=? AND party_id IS NULL", party.id, party.type, now(), identityId);
    if (!r.changes) throw conflict("Учётная запись уже связана с другим клиентом", "IDENTITY_LINKED");
  } catch (e) {
    if (/UNIQUE/i.test((e as Error).message)) throw conflict("У этого клиента уже есть личный кабинет с другим номером", "PARTY_HAS_IDENTITY");
    throw e;
  }
  history(identityId, "linked", null, party.id, reason);
}
/** the identity of a confirmed login phone: the existing one, or a new one (not yet a customer). A first sign-in of a phone that
 *  a single customer lists as contact links that customer (office contracts); several such customers — a manual check. */
export function ensureIdentity(phoneIn: string): Identity {
  const phone = mustLoginPhone(phoneIn);
  let di = identityByPhone(phone);
  if (!di) {
    // a party that ever had a cabinet (also a released one: the number was recycled) is never claimed by SMS alone
    const owners = customerPartiesWithContact(phone).filter((p) => !one("SELECT 1 FROM digital_identity WHERE party_id=?", p.id));
    di = insertIdentity(phone, owners.length === 1 ? owners[0] : null, owners.length === 1 ? "первый вход: номер — контакт договора клиента" : "номер подтверждён SMS-кодом");
    if (owners.length > 1) openReview("possible_duplicate", { identityId: di.id, phone, partyIds: owners.map((p) => p.id), details: { why: "Номер указан контактом у нескольких клиентов — кабинет не связан автоматически" } });
  }
  return di;
}
export function customersOfIdentity(identityId: string | null | undefined): string[] {
  if (!identityId) return [];
  return all<any>("SELECT c.id FROM customer c JOIN digital_identity d ON d.party_id = c.party_id WHERE d.id=? AND d.status='active' ORDER BY c.created", identityId).map((r) => r.id);
}
export function accountsOfIdentity(identityId: string | null | undefined): Set<string> {
  if (!identityId) return new Set();
  return new Set(all<any>(`SELECT a.id FROM account a JOIN customer c ON c.id = a.customer_id JOIN digital_identity d ON d.party_id = c.party_id
    WHERE d.id=? AND d.status='active'`, identityId).map((r) => r.id));
}

/* ───────── the one server-side identification of a customer (every channel) ───────── */
export interface CustomerInput { party?: any; name?: string; phone?: string | null; iin?: string | null; email?: string | null; kind?: string; channel: string }
export function identifyCustomer(inp: CustomerInput): string {
  const a = actor();
  const iin = inp.iin ? String(inp.iin).trim() : null;
  const reviewIin = (phone: string | null, p: { id: string; type: PartyType }, have: string, why: string) => {
    // the request is refused and its transaction rolled back — the manual check is recorded after the rollback (own transaction)
    const rec = { phone, partyIds: [p.id], details: { channel: inp.channel, existingIin: `***${have.slice(-4)}`, givenIin: `***${iin!.slice(-4)}`, why } };
    let done = false;
    const save = () => { if (!done) { done = true; openReview("iin_mismatch", rec); } };
    if (inTx()) { afterRollback(save); afterCommit(save); } else save();
    throw conflict(`${why}. Обращение передано сотруднику на проверку; клиент не создан и не объединён`, "IDENTITY_REVIEW");
  };
  // 1) the app: the signed-in identity is the customer
  if (a.identityId) {
    const di = identityById(a.identityId);
    if (!di || di.status !== "active") throw new TmfError(403, "Учётная запись недоступна", "Forbidden", "IDENTITY_INACTIVE");
    if (di.party_id) {
      const have = iinOfParty(di.party_type, di.party_id);
      if (iin && have && have !== iin) reviewIin(di.login_phone, { id: di.party_id, type: di.party_type! }, have, "ИИН не совпадает с ИИН владельца кабинета");
      return customerOfParty({ id: di.party_id, type: di.party_type! });
    }
    const p = createParty({ kind: inp.kind, name: inp.name ?? "", phone: di.login_phone, iin, email: inp.email });
    linkParty(di.id, p, `регистрация (${inp.channel})`);
    return createCustomerRole(p);
  }
  // 2) an explicit party or customer reference (TMF622 / TMF666 relatedParty)
  const pid = inp.party?.id ? String(inp.party.id) : undefined;
  if (pid && ensureCustomerLink(pid)) return pid;
  if (pid) {
    const t: PartyType = inp.party["@referredType"] === "Organization" ? "Organization" : "Individual";
    if (partyDoc(t, pid)) return customerOfParty({ id: pid, type: t });
    // an id of an outside system (CRM) unknown here: identified below by phone / ИИН like any new customer (as before 13.12)
  }
  const phone = inp.phone ? mustKzPhone(inp.phone) : null;
  // 3) the login phone of an existing cabinet — the same person, unless the IIN says otherwise
  const di = phone ? identityByPhone(phone) : undefined;
  if (di?.party_id) {
    const have = iinOfParty(di.party_type, di.party_id);
    if (iin && have && have !== iin) reviewIin(phone, { id: di.party_id, type: di.party_type! }, have, "На этот номер уже есть личный кабинет другого клиента (ИИН не совпадает)");
    return customerOfParty({ id: di.party_id, type: di.party_type! });
  }
  // 4) the IIN/BIN of an existing party
  if (iin) { const p = partyByIin(iin); if (p) return customerOfParty(p); }
  // 5) a new customer; a matching contact phone alone is not a confirmed identifier — a note for the employee, no merge
  const same = phone ? customerPartiesWithContact(phone) : [];
  const p = createParty({ kind: inp.kind, name: inp.name ?? inp.party?.name ?? "", phone, iin, email: inp.email });
  if (same.length) openReview("possible_duplicate", { phone, partyIds: [p.id, ...same.map((x) => x.id)], details: { channel: inp.channel, why: "Контактный телефон уже есть у другого клиента; ИИН не указан или другой — объединение только после проверки" } });
  return createCustomerRole(p);
}

/** TMF632 create through any API (CRM, import, direct): the same duplicate rules before the party is stored */
export function guardPartyCreate(doc: any, type: PartyType) {
  for (const m of doc.contactMedium ?? []) if (m?.characteristic?.phoneNumber) m.characteristic.phoneNumber = mustKzPhone(m.characteristic.phoneNumber, "Контактный телефон");
  const iin = (doc.individualIdentification ?? doc.organizationIdentification ?? [])[0]?.identificationId;
  if (iin) { const p = partyByIin(String(iin)); if (p) throw conflict(`Клиент с этим ИИН/БИН уже есть (${p.id}) — используйте его`, "DUPLICATE_PARTY", { partyId: p.id }); }
  const a = actor(), phone = phoneOfDoc(doc);
  if (a.identityId) {                                       // the app registers its own (not yet linked) identity
    const di = identityById(a.identityId);
    if (!di || di.party_id || di.login_phone !== phone) throw new TmfError(403, "Анкета оформляется только на подтверждённый номер, один раз", "Forbidden", "APP_FORBIDDEN");
    return;
  }
}
/** after a party is stored by the app: the signed-in identity becomes this party's cabinet */
export function afterPartyCreate(doc: any, type: PartyType) {
  const a = actor();
  // a contact phone is not unique (family, company): the same number as another cabinet's login only marks a possible duplicate
  const phone = phoneOfDoc(doc), di = phone && !a.identityId ? identityByPhone(phone) : undefined;
  if (di?.party_id && di.party_id !== doc.id)
    openReview("possible_duplicate", { phone, partyIds: [doc.id, di.party_id], details: { channel: "TMF632", why: "Контактный телефон совпадает с номером входа другого кабинета — объединение только после проверки" } });
  if (a.identityId) linkParty(a.identityId, { id: doc.id, type }, "регистрация в приложении");
}
/** TMF629 create: one Customer per Party */
export function guardCustomerCreate(doc: any) {
  const pid = doc.engagedParty?.id;
  if (!pid) return;
  const c = one<any>("SELECT id FROM customer WHERE party_id=?", String(pid));
  if (c) throw conflict(`У клиента ${pid} уже есть роль Customer ${c.id}`, "DUPLICATE_CUSTOMER", { customerId: c.id });
}

/* ───────── devices, sessions ───────── */
export function issueDevice(identityId: string, name?: string) {
  const token = "dev_" + randomBytes(24).toString("base64url");
  run("INSERT INTO di_device (token_hash, identity_id, name, created, last_used) VALUES (?,?,?,?,?)", sha(token), identityId, name ?? null, now(), now());
  return token;
}
export function deviceTrusted(identityId: string, token: unknown) {
  if (!token || typeof token !== "string") return false;
  const d = one<any>("SELECT * FROM di_device WHERE token_hash=? AND identity_id=? AND revoked IS NULL", sha(token), identityId);
  if (d) run("UPDATE di_device SET last_used=? WHERE token_hash=?", now(), d.token_hash);
  return !!d;
}
export function endSessions(identityId: string, exceptTokenHash: string | null, reason: string) {
  const r = run(`DELETE FROM app_session WHERE identity_id=? ${exceptTokenHash ? "AND token_hash<>?" : ""}`, identityId, ...(exceptTokenHash ? [exceptTokenHash] : []));
  history(identityId, "sessions_ended", String(r.changes), null, reason);
  return Number(r.changes);
}
export function setStatus(identityId: string, status: IdentityStatus, reason: string) {
  const di = identityById(identityId);
  if (!di) throw new TmfError(404, "Учётная запись не найдена", "Not Found", "NOT_FOUND");
  if (!reason?.trim()) throw new TmfError(422, "Укажите основание", "Unprocessable Entity", "REASON_REQUIRED");
  run("UPDATE digital_identity SET status=?, status_reason=?, updated=? WHERE id=?", status, reason, now(), identityId);
  history(identityId, "status", di.status, status, reason);
  if (status !== "active") endSessions(identityId, null, `состояние ${status}`);
  return identityById(identityId)!;
}
/** a sign-in step that needs a second factor: a phone that already owns connections, on a device not seen before */
export function stepUpMethods(di: Identity) {
  const passkeys = Number(one<any>("SELECT COUNT(*) n FROM di_credential WHERE identity_id=? AND type='passkey' AND status='active'", di.id)?.n ?? 0);
  const iin = di.party_id ? iinOfParty(di.party_type, di.party_id) : null;
  return [...(passkeys ? ["passkey"] : []), "account", ...(iin ? ["iin4"] : [])];
}
export function checkKnowledge(di: Identity, method: string, value: unknown): boolean {
  const v = String(value ?? "").trim().toUpperCase().replace(/\s/g, "");
  if (method === "account") return !!v && accountsOfIdentity(di.id).has(v.startsWith("LS-") ? v : `LS-${v}`);
  if (method === "iin4") { const iin = di.party_id ? iinOfParty(di.party_type, di.party_id) : null; return !!iin && /^\d{4}$/.test(v) && iin.endsWith(v); }
  return false;
}

/* ───────── phone change, recovery, recycled number ───────── */
export function changeLoginPhone(identityId: string, newPhoneIn: string, reason: string, opts: { keepSessionHash?: string | null; revokeDevices?: boolean } = {}) {
  const di = identityById(identityId);
  if (!di) throw new TmfError(404, "Учётная запись не найдена", "Not Found", "NOT_FOUND");
  const phone = mustLoginPhone(newPhoneIn);
  if (phone === di.login_phone) throw new TmfError(422, "Это текущий номер входа", "Unprocessable Entity", "SAME_PHONE");
  const other = identityByPhone(phone);
  if (other && other.id !== di.id) {
    // a number confirmed by SMS but never registered can be taken over by its owner's change; a real cabinet — never
    if (other.party_id) throw conflict("Этот номер уже используется для входа в другой личный кабинет", "PHONE_TAKEN");
    run("UPDATE digital_identity SET status='released', status_reason=?, updated=? WHERE id=?", `номер перешёл в кабинет ${di.id}`, now(), other.id);
    history(other.id, "released", other.login_phone, null, `номер перешёл в кабинет ${di.id}`);
  }
  try { run("UPDATE digital_identity SET login_phone=?, status='active', status_reason=NULL, updated=? WHERE id=?", phone, now(), di.id); }
  catch (e) { if (/UNIQUE/i.test((e as Error).message)) throw conflict("Этот номер уже используется для входа в другой личный кабинет", "PHONE_TAKEN"); throw e; }
  history(di.id, "phone_changed", di.login_phone, phone, reason);
  // the contact phone of the party follows the login phone only where it was the same number
  if (di.party_id && di.party_type) {
    const pd = partyDoc(di.party_type, di.party_id);
    if (pd && phoneOfDoc(pd) === di.login_phone) {
      const cm = (pd.contactMedium ?? []).map((m: any) => (toE164Kz(m?.characteristic?.phoneNumber) === di.login_phone ? { ...m, characteristic: { ...m.characteristic, phoneNumber: phone } } : m));
      repo.upsert("TMF632", di.party_type === "Individual" ? "/individual" : "/organization", { ...pd, contactMedium: cm });
      history(di.id, "contact_changed", di.login_phone, phone, "контактный телефон клиента = номер входа");
    }
  }
  const ended = endSessions(di.id, opts.keepSessionHash ?? null, "смена номера входа");
  if (opts.revokeDevices) {
    run("UPDATE di_device SET revoked=? WHERE identity_id=? AND revoked IS NULL", now(), di.id);
    run("UPDATE di_credential SET status='revoked' WHERE identity_id=? AND type='passkey' AND status='active'", di.id);
    history(di.id, "devices_revoked", null, null, "доступ восстановлен без старого номера — прежние устройства и ключи отключены");
  }
  return { identity: identityById(di.id)!, endedSessions: ended };
}

/** a manual check decided by an employee: recovery (new phone after identity proof), recycled number (release), duplicates */
export function decideReview(id: string, body: { decision?: unknown; note?: unknown; evidence?: unknown; identityId?: unknown }) {
  const r = one<any>("SELECT * FROM di_review WHERE id=?", String(id));
  if (!r) throw new TmfError(404, "Проверка не найдена", "Not Found", "NOT_FOUND");
  if (r.status !== "open") throw conflict("Проверка уже закрыта", "REVIEW_CLOSED");
  const decision = String(body?.decision ?? ""), note = String(body?.note ?? "").trim(), evidence = String(body?.evidence ?? "");
  if (!/^(approve|reject)$/.test(decision)) throw new TmfError(422, "decision: approve | reject", "Unprocessable Entity", "INVALID_DECISION");
  if (!note) throw new TmfError(422, "Укажите основание решения", "Unprocessable Entity", "REASON_REQUIRED");
  const d = JSON.parse(r.details ?? "{}");
  let result: any = {};
  if (decision === "approve" && (r.kind === "recovery" || r.kind === "recycled_number")) {
    // одного ИИН, ФИО или SMS на новый номер недостаточно: личность подтверждена документом в офисе или через eGov (после интеграции)
    if (evidence === "egov" && process.env.EGOV_IDENTITY !== "on") throw new TmfError(422, "Проверка через eGov ещё не подключена — подтвердите личность по удостоверению в офисе", "Unprocessable Entity", "EGOV_NOT_CONNECTED");
    if (!["office_id_document", "egov"].includes(evidence)) throw new TmfError(422, "evidence: office_id_document (удостоверение личности в офисе) или egov", "Unprocessable Entity", "EVIDENCE_REQUIRED");
  }
  if (decision === "approve" && r.kind === "recovery") {
    const target = String(body?.identityId ?? r.identity_id ?? "");
    const out = changeLoginPhone(target, d.newPhone, `восстановление доступа (${r.id}, ${evidence}): ${note}`, { revokeDevices: true });
    result = { identity: identityView(out.identity), endedSessions: out.endedSessions };
  }
  if (decision === "approve" && r.kind === "recycled_number") {
    // прежний владелец сохраняет договоры, счета, баланс и историю: учётная запись освобождает номер и ждёт восстановления
    const old = identityById(r.identity_id);
    if (old && old.status !== "released") {
      run("UPDATE digital_identity SET status='released', status_reason=?, updated=? WHERE id=?", `номер перевыпущен оператором другому человеку (${r.id})`, now(), old.id);
      history(old.id, "released", old.login_phone, null, `номер перевыпущен другому человеку (${r.id}, ${evidence}): ${note}`);
      endSessions(old.id, null, "номер освобождён");
    }
    result = { released: old?.id ?? null };
  }
  run("UPDATE di_review SET status=?, decided=?, decided_by=?, decision_note=?, evidence=? WHERE id=?", decision === "approve" ? "approved" : "rejected", now(), by(), note, evidence || null, r.id);
  journal(null, "ATTENTION", `Проверка учётной записи ${r.id} (${KIND_RU[r.kind] ?? r.kind}): ${decision === "approve" ? "одобрено" : "отклонено"} — ${note}`, { refType: "IdentityReview", refId: r.id });
  return { id: r.id, status: decision === "approve" ? "approved" : "rejected", ...result };
}
export const reviewList = (status?: string) => all<any>(`SELECT * FROM di_review ${status ? "WHERE status=?" : ""} ORDER BY created DESC LIMIT 500`, ...(status ? [status] : []))
  .map((r) => ({ ...r, kindRu: KIND_RU[r.kind] ?? r.kind, party_ids: JSON.parse(r.party_ids ?? "[]"), details: JSON.parse(r.details ?? "{}") }));

/* ───────── TMF720 view ───────── */
export function identityView(di: Identity, base = "/tmf-api/digitalIdentityManagement/v4") {
  const creds = all<any>("SELECT * FROM di_credential WHERE identity_id=? ORDER BY created", di.id);
  return {
    id: di.id, href: `${base}/digitalIdentity/${di.id}`, nickname: maskPhone(di.login_phone), status: di.status, statusReason: di.status_reason ?? undefined,
    creationDate: di.created, lastUpdate: di.updated,
    contactMedium: [{ mediumType: "mobile", preferred: true, characteristic: { contactType: "login", phoneNumber: di.login_phone } }],
    ...(di.party_id ? { individualIdentified: di.party_type === "Individual" ? { id: di.party_id, href: `/tmf-api/party/v4/individual/${di.party_id}`, "@referredType": "Individual" } : undefined,
      relatedParty: [{ id: di.party_id, role: "owner", "@referredType": di.party_type }] } : {}),
    credential: creds.map((c) => ({ id: c.id, state: c.status, creationDate: c.created, lastUpdate: c.last_used ?? c.created,
      ...(c.type === "passkey" ? { "@type": "TokenCredential", tokenType: "webauthn-public-key", name: c.device_name ?? "Ключ доступа" } : { "@type": "TokenCredential", tokenType: "sms-otp", name: "SMS-код на номер входа" }) })),
    "@type": "DigitalIdentity",
  };
}

/* ───────── migration of existing customers (решение 13.12, п. 8) ───────── */
export function identityReport() {
  const rows = all<any>("SELECT id, party_id, party_type FROM customer ORDER BY created");
  const byPhone = new Map<string, { customer: string; party: string; type: PartyType }[]>();
  const noPhone: string[] = [], notMobile: string[] = [], partyMissing: string[] = [];
  for (const c of rows) {
    if (!c.party_id || !partyDoc(c.party_type, c.party_id)) { partyMissing.push(c.id); continue; }
    const pd = partyDoc(c.party_type, c.party_id);
    const raw = (pd?.contactMedium ?? []).map((m: any) => m?.characteristic?.phoneNumber).find(Boolean);
    const e = toE164Kz(raw);
    if (!raw) { noPhone.push(c.id); continue; }
    if (!e || !/^\+77[04567]/.test(e)) { notMobile.push(c.id); continue; }
    (byPhone.get(e) ?? byPhone.set(e, []).get(e)!).push({ customer: c.id, party: c.party_id, type: c.party_type });
  }
  const iins = new Map<string, string[]>();
  for (const coll of ["/individual", "/organization"]) for (const r of all<any>(`SELECT id, json_extract(body, '${iinCol(coll)}') iin FROM res WHERE api='TMF632' AND coll=?`, coll))
    if (r.iin) (iins.get(r.iin) ?? iins.set(r.iin, []).get(r.iin)!).push(r.id);
  const unique = [...byPhone].filter(([, v]) => new Set(v.map((x) => x.party)).size === 1);
  const shared = [...byPhone].filter(([, v]) => new Set(v.map((x) => x.party)).size > 1);
  return { customers: rows.length, unambiguous: unique.map(([phone, v]) => ({ phone, party: v[0].party, type: v[0].type, customers: v.map((x) => x.customer) })),
    sharedPhone: shared.map(([phone, v]) => ({ phone, parties: [...new Set(v.map((x) => x.party))] })), duplicateIin: [...iins].filter(([, v]) => v.length > 1).map(([iin, v]) => ({ iin: `***${iin.slice(-4)}`, parties: v })),
    noPhone, notMobile, partyMissing };
}
/** creates identities only for unambiguous links; disputed ones go to a manual check. Idempotent. */
export function migrateIdentities() {
  const rep = identityReport();
  let created = 0, reviews = 0;
  for (const u of rep.unambiguous) {
    if (identityByPhone(u.phone) || identityOfParty(u.party)) continue;
    insertIdentity(u.phone, { id: u.party, type: u.type }, "перенос существующего клиента (однозначная связь номер — клиент)"); created++;
  }
  for (const s of rep.sharedPhone) { openReview("migration", { phone: s.phone, partyIds: s.parties, details: { why: "Один номер указан у нескольких клиентов — учётная запись не создана" } }); reviews++; }
  for (const d of rep.duplicateIin) { openReview("possible_duplicate", { partyIds: d.parties, details: { why: `Один ИИН ${d.iin} у нескольких клиентов` } }); reviews++; }
  return { ...rep, created, reviews };
}
