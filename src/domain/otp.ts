/**
 * SMS confirmation of the subscriber's phone in the app (2026 BSS v1: «Подписание договора — SMS-код», Blueprint BSS №4).
 * The code goes out as a TMF681 SMS through the notification simulator; in the demo the answer also carries it, so the
 * show can go on without a real SMS gateway (the SMS provider is open question №18).
 * Codes live in memory: 4 digits, 5 minutes, 5 attempts; a confirmed code is spent by one order.
 */
import { randomInt } from "node:crypto";
import { TmfError } from "../engine/repo.ts";
import { journal } from "./common.ts";
import { ACCESS } from "../config.ts";

interface Otp { id: string; phone: string; code: string; expires: number; tries: number; verified: boolean; used: boolean }
const TTL_MS = 5 * 60_000, MAX_TRIES = 5;
const otps = new Map<string, Otp>();
const digits = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-10);

export function sendOtp(phone: string) {
  if (digits(phone).length !== 10) throw new TmfError(400, "Введите номер телефона полностью: +7 и 10 цифр", "Bad Request", "INVALID_PHONE");
  for (const [k, v] of otps) if (v.expires < Date.now() || v.used) otps.delete(k);
  const o: Otp = { id: `OTP-${randomInt(1e9).toString(36).toUpperCase()}`, phone: digits(phone), code: String(randomInt(1000, 10000)), expires: Date.now() + TTL_MS, tries: 0, verified: false, used: false };
  otps.set(o.id, o);
  journal(null, "NOTIFICATION", `SMS-код подтверждения отправлен на +7 ${o.phone.slice(0, 3)} ***-**-${o.phone.slice(-2)} (TMF681, симулятор)`, { refType: "Otp", refId: o.id });
  // no SMS gateway yet (open question №18): in the demo the app shows the SMS; with SMS_DEMO=off the code is never in the answer
  return { id: o.id, expiresInSec: TTL_MS / 1000, ...(ACCESS.smsDemo ? { demoSms: `DALACOM: код подтверждения ${o.code}. Никому не сообщайте.` } : {}) };
}

/** the phone a code was sent to (10 digits) — after it is verified the app gets a session for this phone */
export const otpPhone = (id: string) => otps.get(String(id))?.phone ?? "";

export function verifyOtp(id: string, code: string) {
  const o = otps.get(String(id));
  if (!o || o.expires < Date.now()) throw new TmfError(410, "Код устарел — запросите новый", "Gone", "OTP_EXPIRED");
  if (o.tries >= MAX_TRIES) throw new TmfError(429, "Слишком много попыток — запросите новый код", "Too Many Requests", "OTP_LOCKED");
  o.tries++;
  if (String(code ?? "").trim() !== o.code) throw new TmfError(422, `Неверный код. Осталось попыток: ${MAX_TRIES - o.tries}`, "Unprocessable Entity", "OTP_WRONG");
  o.verified = true;
  return { id: o.id, verified: true };
}

/** an order from the app carries the confirmed code: the phone must match, the code is spent once */
export function consumeOtp(id: string, phone: string, spend = true) {
  const o = otps.get(String(id));
  if (!o || !o.verified || o.used || o.expires < Date.now()) throw new TmfError(422, "Телефон не подтверждён SMS-кодом — запросите код ещё раз", "Unprocessable Entity", "PHONE_NOT_CONFIRMED");
  if (o.phone !== digits(phone)) throw new TmfError(422, "Код подтверждал другой номер телефона", "Unprocessable Entity", "PHONE_MISMATCH");
  if (spend) o.used = true;
}
