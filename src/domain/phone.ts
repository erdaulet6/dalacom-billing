/**
 * Казахстанский номер телефона — один формат во всех каналах: +7XXXXXXXXXX (E.164).
 * Принимаются 87771234567, +7 777 123-45-67, 77771234567, 7771234567 — это один номер.
 * Зона +7 общая с Россией; номера Казахстана — национальные коды 6xx и 7xx (план нумерации РК).
 * Номер входа в личный кабинет получает SMS, поэтому для него допускаются только мобильные и негеографические
 * коды 70x, 74x, 75x, 76x, 77x; городские коды 71x и 72x (7172 Астана, 727 Алматы…) для входа не подходят.
 */
import { TmfError } from "../engine/errors.ts";

export const E164_KZ = /^\+7[67]\d{9}$/;

/** to +7XXXXXXXXXX, or null when the text is not a Kazakhstan number */
export function toE164Kz(input: unknown): string | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  if (/[^\d+\s()\-.]/.test(raw)) return null;                     // letters and other signs — not a phone number
  if (raw.indexOf("+") > 0 || (raw.match(/\+/g) ?? []).length > 1) return null;
  const d = raw.replace(/\D/g, "");
  let national: string;
  if (raw.startsWith("+")) { if (d.length !== 11 || d[0] !== "7") return null; national = d.slice(1); }
  else if (d.length === 11 && (d[0] === "8" || d[0] === "7")) national = d.slice(1);
  else if (d.length === 10) national = d;
  else return null;
  const e = `+7${national}`;
  return E164_KZ.test(e) ? e : null;
}
/** a phone that can sign in by SMS: Kazakhstan, mobile or non-geographic code */
export const isLoginPhone = (e164: string | null | undefined) => !!e164 && /^\+77[04567]\d{8}$/.test(e164);

export function mustKzPhone(input: unknown, what = "Номер телефона"): string {
  const e = toE164Kz(input);
  if (!e) throw new TmfError(422, `${what}: введите казахстанский номер в формате +7 7XX XXX XX XX`, "Unprocessable Entity", "INVALID_PHONE");
  return e;
}
export function mustLoginPhone(input: unknown): string {
  const e = mustKzPhone(input, "Номер для входа");
  if (!isLoginPhone(e)) throw new TmfError(422, "Для входа нужен мобильный номер Казахстана: на городской номер SMS-код не придёт", "Unprocessable Entity", "INVALID_LOGIN_PHONE");
  return e;
}
/** +7 777 ***-**-67 — for the journal and notices */
export const maskPhone = (e164: string) => `+7 ${e164.slice(2, 5)} ***-**-${e164.slice(-2)}`;
/** the 10 national digits — the form the older code keys sessions and contacts by */
export const nationalOf = (e164: string) => e164.slice(2);
