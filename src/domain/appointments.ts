/**
 * TMF646 Appointment: the installer visit.
 *   POST /searchTimeSlot  — free slots at a place: one-hour windows 09:00–18:00 (local), up to a year ahead; a window is free while
 *                           fewer installers are taken in it (booked visits / open work orders) than are active — all taken → the time is closed
 *   POST /appointment     — book a slot (status initialized); the product order confirms it (confirmed) and links itself
 *                           (relatedEntity ProductOrder) and the installer (relatedParty role Installer);
 *                           the work order completion closes it (completed); order cancellation cancels it (cancelled).
 * Call inside tx().
 */
import { BILLING, WFM } from "../config.ts";
import { addDays, clock, tzOffset } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { installers, worksOn } from "./parties.ts";

export const AP = { appointment: ["TMF646", "/appointment"], search: ["TMF646", "/searchTimeSlot"] } as const;
/** the visit grid: one-hour windows 09:00–18:00 local, every day; booking up to a year ahead */
const HOURS = Array.from({ length: 9 }, (_, i) => 9 + i);
const SLOTS: [string, string][] = HOURS.map((h) => [`${String(h).padStart(2, "0")}:00`, `${String(h + 1).padStart(2, "0")}:00`]);
export const HORIZON_DAYS = 366;
const at = (date: string, hm: string) => `${date}T${hm}:00${tzOffset(new Date(`${date}T12:00:00Z`))}`;
export const slotLabel = (a: any) => a?.validFor?.startDateTime ? `${a.validFor.startDateTime.slice(11, 16)}–${a.validFor.endDateTime?.slice(11, 16)}` : "";
export const appointmentDate = (a: any) => String(a?.validFor?.startDateTime ?? "").slice(0, 10);

/* ───── 14.12 (решение 3): истёкшая бронь времени отменяется синхронно в WFM, CRM и биллинге ─────
 * WFM техучёта публикует visit_hold_expired (TMF646 AppointmentStateChangeEvent) → cancelHoldOfWfm; страховочный обход по сроку
 * (expireVisitHolds) — для режима без техучёта и на случай потерянного события. Заказ, забравший бронь, делает её confirmed — такие не трогаем. */
const cancelHold = (a: any, why: string) => repo.upsert(AP.appointment[0], AP.appointment[1], { ...a, status: "cancelled", lastUpdate: clock.nowUtc(),
  note: [...(Array.isArray(a.note) ? a.note : []), { date: clock.nowUtc(), author: "system", text: why }] });
const wfmBooking = (a: any) => (a?.relatedEntity ?? []).find((e: any) => e?.["@referredType"] === "Appointment" && e?.role === "wfmBooking")?.id as string | undefined;
/** WFM сообщил, что его бронь истекла: запись визита CRM / биллинга по этой брони — cancelled (если заказ её ещё не забрал) */
export function cancelHoldOfWfm(holdId: string) {
  let n = 0;
  for (const a of repo.list(AP.appointment[0], AP.appointment[1], (x) => x.status === "initialized" && wfmBooking(x) === holdId)) { cancelHold(a, `Бронь времени ${holdId} истекла в WFM — визит отменён`); n++; }
  return n;
}
/** брони без заказа старше срока (WFM.holdMin) — cancelled; время снова свободно */
export function expireVisitHolds(now = clock.now().getTime()) {   // business clock: creationDate is stamped by it too
  const ttl = WFM.holdMin * 60_000;
  let n = 0;
  for (const a of repo.list(AP.appointment[0], AP.appointment[1], (x) => x.status === "initialized")) {
    const born = Date.parse(a.creationDate ?? a.lastUpdate ?? "");
    if (!Number.isFinite(born) || now - born < ttl) continue;
    cancelHold(a, `Бронь времени не оформлена в заказ за ${WFM.holdMin} мин — отменена автоматически`); n++;
  }
  return n;
}

const bookedMap = () => {
  const m = new Map<string, number>();
  for (const a of repo.list(AP.appointment[0], AP.appointment[1], (a) => ["initialized", "confirmed"].includes(a.status))) m.set(a.validFor?.startDateTime, (m.get(a.validFor?.startDateTime) ?? 0) + 1);
  return m;
};
/** installers with an open work order in a window (TMF697 requestedStartDate = the visit start): the same "busy" the WFM pick uses.
 *  Read here straight from the work-order store: workorders.ts imports this module, so no import back. */
const OPEN_WO = ["acknowledged", "pending", "held", "inProgress"];
const assigneeOf = (w: any) => { const a = w?.workOrderItem?.[0]?.work?.workforceEmployeeAssignment ?? []; return (a.find((x: any) => x.state !== "rejected") ?? a[0])?.workforceEmployee?.id as string | undefined; };
/** taken installers per window = the larger of booked visits and installers busy with a work order then (one visit → one work order,
 *  so the larger never counts a job twice, and a job without a visit — a reassigned one — still takes its installer) */
const takenMap = () => {
  const ap = bookedMap();
  const wo = new Map<string, Set<string>>();
  for (const w of repo.list("TMF697", "/workOrder", (x) => OPEN_WO.includes(x.state) && !!x.requestedStartDate)) {
    const id = assigneeOf(w); if (!id) continue;
    if (!wo.has(w.requestedStartDate)) wo.set(w.requestedStartDate, new Set());
    wo.get(w.requestedStartDate)!.add(id);
  }
  const m = new Map<string, number>();
  for (const k of new Set([...ap.keys(), ...wo.keys()])) m.set(k, Math.max(ap.get(k) ?? 0, wo.get(k)?.size ?? 0));
  return m;
};
/** installers who can take a visit on that day (on shift, or back from leave by then — worksOn); nobody → no free windows at all (not "at least one") */
const capacity = (date: string) => installers().filter((i) => worksOn(i, date)).length;

/** free slots from day `from` to day `to` (offsets from today, inclusive) */
export function freeSlots(days = 4, from = 1) {
  const out: { validFor: { startDateTime: string; endDateTime: string } }[] = [];
  const booked = takenMap();
  for (let d = Math.max(1, from); d <= Math.min(days, HORIZON_DAYS); d++) {
    const date = addDays(clock.today(), d), cap = capacity(date);
    for (const [s, e] of SLOTS) { const start = at(date, s); if ((booked.get(start) ?? 0) < cap) out.push({ validFor: { startDateTime: start, endDateTime: at(date, e) } }); }
  }
  return out;
}
const dayOffset = (date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${clock.today()}T00:00:00Z`)) / 86400000);

/** POST searchTimeSlot */
export function searchTimeSlot(doc: any) {
  expireVisitHolds();
  const wanted = (doc.requestedTimeSlot ?? []).map((t: any) => t.validFor).filter(Boolean);
  // the search window follows the requested range (the app's calendar asks month by month), at most a year ahead; default 4 days
  const until = wanted.map((w: any) => String(w.endDateTime ?? "").slice(0, 10)).filter(Boolean).sort().at(-1);
  const since = wanted.map((w: any) => String(w.startDateTime ?? "").slice(0, 10)).filter(Boolean).sort()[0];
  const days = until ? Math.min(HORIZON_DAYS, Math.max(4, dayOffset(until))) : 4;
  let slots = freeSlots(days, since ? dayOffset(since) : 1);
  if (wanted.length) slots = slots.filter((s) => wanted.some((w: any) => (!w.startDateTime || s.validFor.startDateTime >= w.startDateTime) && (!w.endDateTime || s.validFor.endDateTime <= w.endDateTime)));
  Object.assign(doc, { status: "done", searchDate: clock.nowUtc(), searchResult: slots.length ? "success" : "fail",
    availableTimeSlot: slots.map((s, i) => ({ id: String(i + 1), validFor: s.validFor })) });
}

/** POST appointment */
export function bookAppointment(doc: any) {
  expireVisitHolds();
  const start = doc.validFor?.startDateTime;
  if (!start || !doc.validFor?.endDateTime) throw new TmfError(422, "validFor.startDateTime и validFor.endDateTime обязательны", "Unprocessable Entity", "INVALID_SLOT");
  const d = dayOffset(start.slice(0, 10));
  if (!freeSlots(d, d).some((s) => s.validFor.startDateTime === start)) throw new TmfError(409, `Интервал ${start.slice(0, 16).replace("T", " ")} недоступен: нет свободных инсталляторов или время не из сетки визитов (${BILLING.timeZone})`, "Conflict", "SLOT_UNAVAILABLE");
  doc.status = "initialized";
  doc.category ??= "installation";
  doc.description ??= "Визит инсталлятора: монтаж ONT и подключение GPON";
}

export function patchAppointment(id: string, changes: Record<string, any>) {
  const a = repo.get(AP.appointment[0], AP.appointment[1], id);
  if (!a) return;
  repo.upsert(AP.appointment[0], AP.appointment[1], { ...a, ...changes, lastUpdate: clock.nowUtc() });
}
