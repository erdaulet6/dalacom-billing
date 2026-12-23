/**
 * Business clock. In simulation mode the operator can move the date forward (e.g. past a due date);
 * the offset is persisted, so it survives a restart. Calendar logic works on local dates (YYYY-MM-DD)
 * in the billing time zone.
 */
import { BILLING } from "./config.ts";
import { getSetting, setSetting } from "./db.ts";

let offsetMs = Number(getSetting("clock_offset_ms") ?? 0);
/** the daily jobs (00:00 / 23:59) run with the business time pinned to their moment (spec v1.2.1 §5) */
let pinned: Date | null = null;

export const clock = {
  now(): Date { return pinned ? new Date(pinned) : new Date(Date.now() + offsetMs); },
  /** run fn with the business time pinned to a local date and time (the job moments of the day-by-day run) */
  async at<T>(date: string, time: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = pinned;
    pinned = new Date(localDateTime(date, `${time}:00`));
    try { return await fn(); } finally { pinned = prev; }
  },
  pinnedNow(): boolean { return pinned !== null; },
  nowIso(): string { return isoWithOffset(clock.now()); },
  /** technical timestamp (creation/lastUpdate) in UTC, RFC 3339 "Z" form */
  nowUtc(): string { return clock.now().toISOString(); },
  today(): string { return localDate(clock.now()); },
  offsetMs(): number { return offsetMs; },
  simulated(): boolean { return Math.abs(offsetMs) > 60_000; },
  /** set the business date; the business time restarts at 10:00 local and then flows in real time */
  setDate(date: string, time = "10:00") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must be YYYY-MM-DD");
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Error("time must be HH:MM");
    const real = new Date();
    const timeOfDay = `${time}:00`;
    const target = new Date(`${date}T${timeOfDay}${tzOffset(new Date(`${date}T12:00:00Z`))}`);
    offsetMs = target.getTime() - real.getTime();
    setSetting("clock_offset_ms", String(offsetMs));
  },
  advanceDays(n: number) {
    offsetMs += Math.round(n * 86400000);
    setSetting("clock_offset_ms", String(offsetMs));
  },
  reset() { offsetMs = 0; setSetting("clock_offset_ms", "0"); },
  reload() { offsetMs = Number(getSetting("clock_offset_ms") ?? 0); },
};

const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: BILLING.timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: BILLING.timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const offFmt = new Intl.DateTimeFormat("en-US", { timeZone: BILLING.timeZone, timeZoneName: "longOffset" });

export function localDate(d: Date): string { return dateFmt.format(d); }
function localTimeIso(d: Date): string { return timeFmt.format(d); }
/** "+05:00" for the billing zone at instant d */
export function tzOffset(d: Date): string {
  const name = offFmt.formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(name);
  return m ? `${m[1]}:${m[2] ?? "00"}` : "+00:00";
}
/** ISO 8601 with the billing zone offset, e.g. 2026-12-02T10:15:00+05:00 */
export function isoWithOffset(d: Date): string { return `${localDate(d)}T${localTimeIso(d)}${tzOffset(d)}`; }
/** local date + time -> RFC 3339 date-time in the billing zone */
export function localDateTime(date: string, time = "00:00:00"): string {
  return `${date}T${time}${tzOffset(new Date(`${date}T12:00:00Z`))}`;
}

/** the business date of an event stamped by another system (tech accounting, OSS). Its clock is the real one, billing's may be simulated
 *  (moved forward): a moment that already happened is shifted by the same offset, so an activation of today never starts in the past.
 *  An event stamped later than the real time already carries the business time and is taken as it is; without simulation nothing changes. */
export function eventDate(at?: string | null): string {
  const t = at ? Date.parse(at) : Date.now();
  if (!Number.isFinite(t)) return clock.today();
  return localDate(new Date(clock.simulated() && t <= Date.now() + 60_000 ? t + clock.offsetMs() : t));
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}
export const periodOf = (date: string) => date.slice(0, 7);
export const periodStart = (p: string) => `${p}-01`;
export function periodEnd(p: string): string {
  const [y, m] = p.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export const periodDays = (p: string) => Number(periodEnd(p).slice(8, 10));
export function prevPeriod(p: string): string {
  const [y, m] = p.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
export function nextPeriod(p: string): string {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
export const isPeriod = (p: unknown): p is string => typeof p === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
export const isDate = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
