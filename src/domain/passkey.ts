/**
 * Быстрый вход: ключ доступа Passkey (W3C WebAuthn Level 2). Face ID, Touch ID, отпечаток или PIN устройства разблокируют
 * ключ на самом устройстве; на сервер DALACOM приходит только открытый ключ (при регистрации) и подпись (при входе).
 * Биометрические данные на сервер не передаются и не хранятся.
 *
 * Без CBOR: браузер отдаёт открытый ключ в SPKI (AuthenticatorAttestationResponse.getPublicKey()) и алгоритм
 * (getPublicKeyAlgorithm()); подпись входа проверяется node:crypto. Аттестация производителя не запрашивается ("none").
 */
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { clock } from "../clock.ts";
import { one, run, seqId } from "../db.ts";
import { TmfError } from "../engine/repo.ts";
import { history } from "./identity.ts";

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const fromB64u = (s: unknown) => Buffer.from(String(s ?? ""), "base64url");
const bad = (msg: string, code = "PASSKEY_INVALID") => new TmfError(422, msg, "Unprocessable Entity", code);

/** одноразовые вызовы (challenge) живут 5 минут в памяти процесса */
const CHALLENGES = new Map<string, { kind: "create" | "get"; identityId: string | null; expires: number; otpId?: string }>();
function newChallenge(kind: "create" | "get", identityId: string | null, otpId?: string) {
  const now = Date.now();
  for (const [k, v] of CHALLENGES) if (v.expires < now) CHALLENGES.delete(k);
  const c = b64u(randomBytes(32));
  CHALLENGES.set(c, { kind, identityId, expires: now + 300_000, otpId });
  return c;
}
function takeChallenge(c: string, kind: "create" | "get") {
  const v = CHALLENGES.get(c);
  CHALLENGES.delete(c);
  if (!v || v.kind !== kind || v.expires < Date.now()) throw bad("Запрос ключа устарел — повторите", "PASSKEY_CHALLENGE");
  return v;
}

export interface Rp { id: string; origins: string[] }
/** rpId — домен приложения; разрешённые origin — из WEBAUTHN_ORIGINS или адрес самого запроса */
export function rpOf(req: any): Rp {
  const host = String(req.get?.("host") ?? "localhost").replace(/:\d+$/, "");
  const id = process.env.WEBAUTHN_RP_ID || host;
  const origins = (process.env.WEBAUTHN_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return { id, origins: origins.length ? origins : [`${req.protocol}://${req.get?.("host")}`] };
}

function checkClientData(raw: unknown, type: string, rp: Rp) {
  let cd: any;
  try { cd = JSON.parse(fromB64u(raw).toString("utf8")); } catch { throw bad("clientDataJSON не читается"); }
  if (cd.type !== type) throw bad("Неверный тип запроса ключа");
  if (!rp.origins.includes(cd.origin)) throw bad("Ключ создан для другого сайта");
  return cd;
}

export function registrationOptions(identityId: string, phone: string, name: string, rp: Rp) {
  const ex = one<any>("SELECT group_concat(credential_id) ids FROM di_credential WHERE identity_id=? AND type='passkey' AND status='active'", identityId)?.ids;
  return {
    challenge: newChallenge("create", identityId), rp: { id: rp.id, name: "DALACOM" },
    user: { id: b64u(Buffer.from(identityId)), name: phone, displayName: name || phone },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" }, attestation: "none", timeout: 120000,
    excludeCredentials: ex ? String(ex).split(",").map((id) => ({ type: "public-key", id })) : [],
  };
}

export function registerPasskey(identityId: string, body: any, rp: Rp) {
  const cd = checkClientData(body?.clientDataJSON, "webauthn.create", rp);
  const ch = takeChallenge(cd.challenge, "create");
  if (ch.identityId !== identityId) throw bad("Запрос ключа другого кабинета");
  const alg = Number(body?.algorithm);
  if (![-7, -257].includes(alg)) throw bad("Алгоритм ключа не поддерживается (нужен ES256 или RS256)");
  try { createPublicKey({ key: fromB64u(body?.publicKey), format: "der", type: "spki" }); } catch { throw bad("Открытый ключ не читается"); }
  const credId = String(body?.id ?? "");
  if (!/^[A-Za-z0-9_-]{16,}$/.test(credId)) throw bad("Нет идентификатора ключа");
  const authData = fromB64u(body?.authenticatorData);
  if (authData.length >= 37 && !authData.subarray(0, 32).equals(createHash("sha256").update(rp.id).digest())) throw bad("Ключ создан для другого домена");
  const id = seqId("CRD");
  try {
    run("INSERT INTO di_credential (id, identity_id, type, credential_id, public_key, algorithm, sign_count, device_name, status, created) VALUES (?,?,?,?,?,?,?,?,?,?)",
      id, identityId, "passkey", credId, String(body.publicKey), alg, 0, String(body?.deviceName ?? "").slice(0, 60) || null, "active", clock.nowIso());
  } catch (e) { if (/UNIQUE/i.test((e as Error).message)) throw new TmfError(409, "Этот ключ уже добавлен", "Conflict", "PASSKEY_EXISTS"); throw e; }
  history(identityId, "passkey_added", null, id, String(body?.deviceName ?? "ключ доступа"));
  return { id, deviceName: body?.deviceName ?? null };
}

/** options for a sign-in; identityId null — any key of this site (быстрый вход без номера) */
export function assertionOptions(identityId: string | null, rp: Rp, otpId?: string) {
  const ids = identityId ? String(one<any>("SELECT group_concat(credential_id) ids FROM di_credential WHERE identity_id=? AND type='passkey' AND status='active'", identityId)?.ids ?? "") : "";
  return { challenge: newChallenge("get", identityId, otpId), rpId: rp.id, userVerification: "required", timeout: 120000,
    allowCredentials: ids ? ids.split(",").map((id) => ({ type: "public-key", id })) : [] };
}

/** checks the signature; returns the identity the key belongs to */
export function verifyAssertion(body: any, rp: Rp, expect?: { identityId?: string; otpId?: string }) {
  const cd = checkClientData(body?.clientDataJSON, "webauthn.get", rp);
  const ch = takeChallenge(cd.challenge, "get");
  const c = one<any>("SELECT * FROM di_credential WHERE credential_id=? AND type='passkey' AND status='active'", String(body?.id ?? ""));
  if (!c) throw new TmfError(401, "Ключ не найден или отключён — войдите по SMS", "Unauthorized", "PASSKEY_UNKNOWN");
  if ((ch.identityId && ch.identityId !== c.identity_id) || (expect?.identityId && expect.identityId !== c.identity_id) || (expect?.otpId && ch.otpId !== expect.otpId))
    throw new TmfError(401, "Ключ другого кабинета", "Unauthorized", "PASSKEY_FOREIGN");
  const authData = fromB64u(body?.authenticatorData);
  if (authData.length < 37 || !authData.subarray(0, 32).equals(createHash("sha256").update(rp.id).digest())) throw bad("Ключ для другого домена");
  const flags = authData[32];
  if (!(flags & 0x01) || !(flags & 0x04)) throw bad("Устройство не подтвердило владельца (нужны Face ID, Touch ID или PIN)");
  const signed = Buffer.concat([authData, createHash("sha256").update(fromB64u(body?.clientDataJSON)).digest()]);
  const key = createPublicKey({ key: fromB64u(c.public_key), format: "der", type: "spki" });
  if (!verify("sha256", signed, key, fromB64u(body?.signature))) throw new TmfError(401, "Подпись ключа неверна", "Unauthorized", "PASSKEY_SIGNATURE");
  const count = authData.readUInt32BE(33);
  if (count && c.sign_count && count <= c.sign_count) throw new TmfError(401, "Ключ похож на копию — войдите по SMS и удалите его", "Unauthorized", "PASSKEY_CLONED");
  run("UPDATE di_credential SET sign_count=?, last_used=? WHERE id=?", count, clock.nowIso(), c.id);
  return { identityId: c.identity_id as string, credentialId: c.id as string };
}

export function revokePasskey(identityId: string, credId: string) {
  const r = run("UPDATE di_credential SET status='revoked' WHERE id=? AND identity_id=? AND type='passkey' AND status='active'", credId, identityId);
  if (!r.changes) throw new TmfError(404, "Ключ не найден", "Not Found", "NOT_FOUND");
  history(identityId, "passkey_revoked", credId, null, "удалён владельцем");
  return { id: credId, state: "revoked" };
}
