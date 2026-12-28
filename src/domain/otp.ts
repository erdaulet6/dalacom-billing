/**
 * SMS-код подтверждения номера (2026 BSS v1: «Подписание договора — SMS-код», Blueprint BSS №4; решение 13.12.2026 по входу).
 * Безопасность (технические параметры, меняются переменными окружения):
 *  - код 4 цифры, действует OTP_TTL_SEC (300 с), не больше OTP_MAX_TRIES (5) попыток ввода;
 *  - однократный: подтверждённый код тратится один раз (вход, заказ, смена номера);
 *  - в базе только хеш кода (scrypt с солью) — коды переживают перезапуск сервера и не читаются из базы;
 *  - защита от массовых запросов: не чаще раза в OTP_RESEND_SEC (60 с) на номер, не больше OTP_PER_PHONE_HOUR (5) в час
 *    на номер и OTP_PER_CLIENT_HOUR (30) в час с одного адреса;
 *  - отправка — через адаптер SMS-шлюза (sms.ts); код в ответе только в демо-среде (SMS_DEMO=on).
 */
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { TmfError } from "../engine/repo.ts";
import { ACCESS } from "../config.ts";
import { one, run } from "../db.ts";
import { journal } from "./common.ts";
import { maskPhone, mustLoginPhone, toE164Kz } from "./phone.ts";
import { smsGateway } from "./sms.ts";

const num = (k: string, d: number) => { const raw = process.env[k]; const v = Number(raw); return raw != null && raw !== "" && Number.isFinite(v) && v >= 0 ? v : d; };
const TTL_S = () => num("OTP_TTL_SEC", 300), MAX_TRIES = () => num("OTP_MAX_TRIES", 5);
const RESEND_S = () => num("OTP_RESEND_SEC", 60), PER_PHONE_H = () => num("OTP_PER_PHONE_HOUR", 5), PER_CLIENT_H = () => num("OTP_PER_CLIENT_HOUR", 30);
const hash = (code: string, salt: string) => scryptSync(code, salt, 32).toString("hex");
const iso = (ms: number) => new Date(ms).toISOString();

export type OtpPurpose = "login" | "phone_change_old" | "phone_change_new" | "recovery";
export interface OtpRow { id: string; phone: string; purpose: OtpPurpose; expires: string; tries: number; verified: string | null; used: string | null; context: string | null }

export function sendOtp(phoneIn: string, opts: { purpose?: OtpPurpose; client?: string; context?: unknown } = {}) {
  const phone = mustLoginPhone(phoneIn);
  const now = Date.now(), purpose = opts.purpose ?? "login";
  const last = one<any>("SELECT created FROM otp_code WHERE phone=? ORDER BY created DESC LIMIT 1", phone);
  if (last && now - Date.parse(last.created) < RESEND_S() * 1000)
    throw new TmfError(429, `Код уже отправлен. Новый можно запросить через ${Math.ceil((RESEND_S() * 1000 - (now - Date.parse(last.created))) / 1000)} с`, "Too Many Requests", "OTP_TOO_OFTEN",
      { resendInSec: Math.ceil((RESEND_S() * 1000 - (now - Date.parse(last.created))) / 1000) });
  const hour = iso(now - 3600_000);
  if (Number(one<any>("SELECT COUNT(*) n FROM otp_code WHERE phone=? AND created>?", phone, hour)?.n ?? 0) >= PER_PHONE_H())
    throw new TmfError(429, "Слишком много кодов на этот номер — попробуйте через час", "Too Many Requests", "OTP_RATE_PHONE");
  if (opts.client && Number(one<any>("SELECT COUNT(*) n FROM otp_code WHERE client=? AND created>?", opts.client, hour)?.n ?? 0) >= PER_CLIENT_H())
    throw new TmfError(429, "Слишком много запросов кода — попробуйте позже", "Too Many Requests", "OTP_RATE_CLIENT");
  run("DELETE FROM otp_code WHERE expires < ?", iso(now - 86_400_000));        // старые записи — не дольше суток
  const id = `OTP-${randomBytes(9).toString("base64url")}`;
  const code = String(randomInt(1000, 10000)), salt = randomBytes(16).toString("hex");
  run("INSERT INTO otp_code (id, phone, purpose, code_hash, salt, expires, client, created, context) VALUES (?,?,?,?,?,?,?,?,?)",
    id, phone, purpose, hash(code, salt), salt, iso(now + TTL_S() * 1000), opts.client ?? null, iso(now), opts.context == null ? null : JSON.stringify(opts.context));
  const text = `DALACOM: код подтверждения ${code}. Никому не сообщайте.`;
  smsGateway().send(phone, text);
  journal(null, "NOTIFICATION", `SMS-код (${purpose}) отправлен на ${maskPhone(phone)} (TMF681)`, { refType: "Otp", refId: id });
  return { id, expiresInSec: TTL_S(), resendInSec: RESEND_S(), ...(ACCESS.smsDemo ? { demoSms: text } : {}) };
}

export const otpRow = (id: string) => one<OtpRow>("SELECT id, phone, purpose, expires, tries, verified, used, context FROM otp_code WHERE id=?", String(id ?? ""));
/** the phone (+7XXXXXXXXXX) a code was sent to */
export const otpPhone = (id: string) => otpRow(id)?.phone ?? "";

export function verifyOtp(id: string, code: string) {
  const o = one<any>("SELECT * FROM otp_code WHERE id=?", String(id ?? ""));
  if (!o || Date.parse(o.expires) < Date.now() || o.used) throw new TmfError(410, "Код устарел — запросите новый", "Gone", "OTP_EXPIRED");
  if (o.tries >= MAX_TRIES()) throw new TmfError(429, "Слишком много попыток — запросите новый код", "Too Many Requests", "OTP_LOCKED");
  run("UPDATE otp_code SET tries = tries + 1 WHERE id=?", o.id);
  const a = Buffer.from(hash(String(code ?? "").trim(), o.salt), "hex"), b = Buffer.from(o.code_hash, "hex");
  if (!timingSafeEqual(a, b)) throw new TmfError(422, `Неверный код. Осталось попыток: ${MAX_TRIES() - o.tries - 1}`, "Unprocessable Entity", "OTP_WRONG");
  if (!o.verified) run("UPDATE otp_code SET verified=? WHERE id=?", iso(Date.now()), o.id);
  return { id: o.id, verified: true };
}

/** a confirmed code is spent once: the phone and the purpose must match */
export function consumeOtp(id: string, phoneIn: string, spend = true, purpose?: OtpPurpose) {
  const o = otpRow(id);
  if (!o || !o.verified || o.used || Date.parse(o.expires) < Date.now()) throw new TmfError(422, "Телефон не подтверждён SMS-кодом — запросите код ещё раз", "Unprocessable Entity", "PHONE_NOT_CONFIRMED");
  if (o.phone !== toE164Kz(phoneIn)) throw new TmfError(422, "Код подтверждал другой номер телефона", "Unprocessable Entity", "PHONE_MISMATCH");
  if (purpose && o.purpose !== purpose) throw new TmfError(422, "Код запрошен для другого действия", "Unprocessable Entity", "OTP_PURPOSE");
  if (spend) run("UPDATE otp_code SET used=? WHERE id=? AND used IS NULL", iso(Date.now()), o.id);
  return o;
}
