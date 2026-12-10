/**
 * Money is an integer number of minor units (tiyn). Conversion to/from the TMF Money/Quantity
 * representation ({value|amount: number}) happens only at the API boundary.
 */
import { BILLING } from "./config.ts";
import { TmfError } from "./engine/errors.ts";

export type Minor = number;

/** rounds a rational a/b (integers, b > 0) to an integer according to the configured mode */
export function divRound(a: number, b: number, mode = BILLING.roundingMode): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b <= 0) throw new Error(`divRound: bad operands ${a}/${b}`);
  const sign = a < 0 ? -1 : 1;
  const n = Math.abs(a);
  const q = Math.floor(n / b), r = n % b;
  let out = q;
  if (mode === "up") out = r ? q + 1 : q;
  else if (mode === "down") out = q;
  else if (mode === "half-up") out = r * 2 >= b ? q + 1 : q;
  else if (mode === "half-even") out = r * 2 > b || (r * 2 === b && q % 2 === 1) ? q + 1 : q;
  return sign * out;
}

/** round a minor amount to the configured step (1 tiyn or 100 = whole tenge) */
export function roundToUnit(minor: number): number {
  const u = BILLING.roundingUnitMinor;
  return u <= 1 ? minor : divRound(minor, u) * u;
}

/** amount * num / den rounded to the configured step (used for proration) */
export function prorate(amountMinor: number, num: number, den: number): number {
  const u = Math.max(1, BILLING.roundingUnitMinor);
  return divRound(amountMinor * num, den * u) * u;
}

/** VAT contained in a VAT-inclusive amount: amount * rate / (1 + rate), rounded to the tiyn */
export function includedTax(amountMinor: number, rateBp = BILLING.vatRateBp): number {
  return divRound(amountMinor * rateBp, 10000 + rateBp, "half-up");
}

/** blueprint №26: catalog prices are WITHOUT VAT; the customer pays net + VAT, rounded to the tiyn (3 000,00 → 3 480,00) */
export function withVat(netMinor: number, rateBp = BILLING.vatRateBp): number {
  return netMinor + divRound(netMinor * rateBp, 10000, "half-up");
}

export function toMajor(minor: number): number { return minor / BILLING.minorPerMajor; }

/** parse a major-unit number coming from an API (e.g. 2000.5) into minor units; rejects >2 decimals */
export function toMinor(value: unknown, field = "amount"): number {
  const v = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new TmfError(400, `${field}: a number is required`, "Bad Request", "INVALID_AMOUNT");
  const m = Math.round(v * BILLING.minorPerMajor);
  if (Math.abs(v * BILLING.minorPerMajor - m) > 1e-6) throw new TmfError(422, `${field}: at most 2 decimal places (1 tiyn) are allowed`, "Unprocessable Entity", "INVALID_AMOUNT");
  if (!Number.isSafeInteger(m)) throw new TmfError(422, `${field}: amount out of range`, "Unprocessable Entity", "INVALID_AMOUNT");
  return m;
}

/** TMF Money */
export const money = (minor: number) => ({ unit: BILLING.currency, value: toMajor(minor) });
/** TMF654 Quantity */
export const quantity = (minor: number) => ({ amount: toMajor(minor), units: BILLING.currency });

/** "6 000,00 ₸" */
export function fmt(minor: number): string {
  const s = (Math.abs(minor) / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ /g, " ");
  return `${minor < 0 ? "−" : ""}${s} ₸`;
}
