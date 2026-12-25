/**
 * Подтверждение личности через eGov QR — отдельный адаптер (как sms.ts): сменить сервис = заменить только этот файл.
 *  - EGOV_PROVIDER=kazeds — бесплатный релей KazEDS (sign.mussin.kz), временно до официального подключения к eGov;
 *  - без EGOV_PROVIDER выключено: кнопки в приложении нет, маршруты отвечают 404;
 *  - EGOV_TEST_PHONES — кому доступна проба: номера входа через запятую; «*» — всем (только для своего компьютера); пусто — никому.
 *
 * Шаг 1 (24.12.2026) — проба. Релей только передаёт подпись, а мы её криптографически ЕЩЁ НЕ проверяем (нужны цепочка НУЦ РК,
 * OCSP и ГОСТ — NCANode). Поэтому signatureVerified всегда false, результат нигде не сохраняется, в журнал не пишется и никаких
 * прав не даёт; восстановление доступа по eGov по-прежнему закрыто (EGOV_IDENTITY в identity.ts). ИИН наружу — только 4 цифры.
 */
import { randomBytes, X509Certificate } from "node:crypto";
import { TmfError } from "../engine/repo.ts";
import { toE164Kz } from "./phone.ts";

export function egovOn(loginPhone: string) {
  if (process.env.EGOV_PROVIDER !== "kazeds") return false;
  const list = (process.env.EGOV_TEST_PHONES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return list.includes("*") || list.some((x) => { const p = toE164Kz(x); return !!p && p === toE164Kz(loginPhone); });
}
const relay = () => (process.env.EGOV_RELAY_URL ?? "https://sign.mussin.kz/relay/v1/egov").replace(/\/+$/, "");

type State = "pending" | "scanned" | "completed" | "expired" | "rejected";
interface Session { owner: string; relayId: string; nonce: string; expires: number }
/** only in memory, for the few minutes the QR lives; one per cabinet */
const sessions = new Map<string, Session>();

const off = () => new TmfError(404, "Подтверждение через eGov не подключено", "Not Found", "EGOV_OFF");
const down = () => new TmfError(502, "Сервис eGov QR не отвечает — попробуйте ещё раз", "Bad Gateway", "EGOV_UNAVAILABLE");
async function ask(path: string, body?: unknown): Promise<any> {
  try {
    const r = await fetch(relay() + path, { signal: AbortSignal.timeout(10_000), redirect: "error",
      ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (e) { console.error("eGov QR:", (e as Error).message); throw down(); }
}

export async function startEgov(owner: string, loginPhone: string) {
  if (!egovOn(loginPhone)) throw off();
  const nonce = randomBytes(16).toString("hex"), title = "Подтверждение личности в DALACOM";
  const a = await ask("/sessions", {
    description: title, organisation: { nameRu: "DALACOM", bin: process.env.EGOV_ORG_BIN ?? "000000000000" }, signMethod: "XML",
    documentsToSign: [{ id: 1, nameRu: title, documentXml: `<identity><service>DALACOM</service><nonce>${nonce}</nonce><timestamp>${new Date().toISOString()}</timestamp></identity>` }],
  });
  const expires = Math.min(Date.parse(a?.expires_at) || 0, Date.now() + 10 * 60_000);
  // the button of the phone opens this link: only the eGov Mobile address, whatever the relay answers
  if (!/^[\w-]{8,64}$/.test(a?.session_id ?? "") || !/^mobileSign:https:\/\//.test(a?.qr_content ?? "") || !/^https:\/\/m\.egov\.kz\//.test(a?.deeplink ?? "") || expires < Date.now()) {
    console.error("eGov QR: неожиданный ответ сервиса"); throw down();
  }
  for (const [k, s] of sessions) if (s.owner === owner || s.expires < Date.now()) sessions.delete(k);
  const id = randomBytes(12).toString("base64url");
  sessions.set(id, { owner, relayId: a.session_id, nonce, expires });
  return { id, qr: a.qr_content as string, deeplink: a.deeplink as string, expiresInSec: Math.round((expires - Date.now()) / 1000) };
}

export async function egovStatus(owner: string, loginPhone: string, id: string): Promise<{ status: State; result?: ReturnType<typeof readSigned> }> {
  if (!egovOn(loginPhone)) throw off();
  const s = sessions.get(id);
  if (!s || s.owner !== owner) throw new TmfError(404, "Запрос eGov не найден — получите новый QR", "Not Found", "NOT_FOUND");
  if (s.expires < Date.now()) { sessions.delete(id); return { status: "expired" }; }
  const a = await ask(`/${encodeURIComponent(s.relayId)}/status`);
  if (a?.status === "expired" || a?.status === "rejected") { sessions.delete(id); return { status: a.status }; }
  if (a?.status !== "completed") return { status: a?.status === "scanned" ? "scanned" : "pending" };
  sessions.delete(id);                                        // a signed answer is read once
  return { status: "completed", result: readSigned(a.signedDocuments?.[0]?.documentXml, s.nonce) };
}

const bad = (why: string) => { console.error("eGov QR:", why); return new TmfError(422, "Ответ eGov не подошёл — получите новый QR", "Unprocessable Entity", "EGOV_BAD_ANSWER"); };
/** the signed XML: our own nonce inside, the name and the ИИН from the certificate. The signature itself is NOT verified here */
export function readSigned(xml: unknown, nonce: string) {
  const x = typeof xml === "string" && xml.length < 200_000 ? xml : "";
  const nonces = [...x.matchAll(/<nonce>\s*([0-9a-f]+)\s*<\/nonce>/g)];
  if (nonces.length !== 1 || nonces[0][1] !== nonce) throw bad("в ответе не наш запрос");
  const der = x.match(/<(?:\w+:)?X509Certificate>([\s\S]*?)<\/(?:\w+:)?X509Certificate>/)?.[1]?.replace(/&#(?:13|xD);|\s/gi, "");
  if (!der || !/<(?:\w+:)?SignatureValue[\s>]/.test(x)) throw bad("нет подписи или сертификата");
  let subject = "", validTo = 0;
  try { const c = new X509Certificate(Buffer.from(der, "base64")); subject = c.subject ?? ""; validTo = Date.parse(c.validTo); } catch { throw bad("сертификат не читается"); }
  const part = (k: string) => subject.split("\n").find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1).trim() ?? "";
  const iin = part("serialNumber").match(/^IIN(\d{12})$/)?.[1];
  if (!iin) throw bad("в сертификате нет ИИН");
  if (validTo < Date.now()) throw new TmfError(422, "Срок ЭЦП истёк — обновите ключ в eGov Mobile", "Unprocessable Entity", "EGOV_CERT_EXPIRED");
  return { name: part("CN"), iinMasked: `•••• ${iin.slice(-4)}`, signatureVerified: false as const };
}
