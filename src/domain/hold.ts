/**
 * Hold, отключение и смена жильца по QR — документ «Dalacom_GPON_Hold_Otklyuchenie_TMF» (10.12.2026) и решения пользователя.
 *
 * Модель (F-01, F-02): ONT и порт — инфраструктура адреса, всегда работают на Welcome 1 Мбит/с. Hold и Отключение не
 * выключают линию, а меняют коммерческий слой и привязку абонента к ONT.
 *
 * Hold (S1–S3):
 *  - TMF622 ProductOrder modify (category Hold, product status suspended, holdType/holdReason/holdDays) → OSS profile_change
 *    на Welcome 1 Мбит/с (F-08: интернет на 1 Мбит/с, не обрыв — мессенджеры, приложение, оплата работают; FR-H-10).
 *  - 7–45 дней (F-07, решение 10.12: было 90; минимум 7 — слова пользователя и D-08), не больше 45 дней за скользящие 365 (D-05),
 *    неиспользованные дни возвращаются в лимит (FR-R-05); старт сейчас или с даты до 30 дней вперёд (FR-H-06), причина из списка.
 *  - продление без сброса даты начала, итог ≤ 45 (FR-H-12, T3); вернуть интернет — в любой момент одним шагом (FR-R-01).
 *  - день окончания: интернет возвращается сам (D-06 RESUME_BILLING); напоминания за 7, 3 и 1 день (FR-X-01/02).
 *  - деньги — по подтверждённому факту сети (раздел 4): постоплата — дни Hold не начисляются; аванс — следующее списание
 *    сдвигается на дни Hold (при раннем возврате — обратно на неиспользованные).
 *  - нельзя при просроченном долге, на минимальном доступе, при запланированном отключении (S1).
 * Отключение (S4): TMF622 delete, сейчас или в конце оплаченного периода (выбор абонента); перед ним — предложение Retention
 * Hold (FR-H-05); OSS service_terminate: ONT → Welcome 1 Мбит/с, Wi-Fi → пароль с наклейки, связь ONT–абонент закрыта;
 * порт НЕ освобождается и ONT остаётся в квартире (F-04, F-05, FR-T-*). Счета и оплата долга остаются в приложении (FR-T-09).
 * Смена жильца (S5): новый жилец сканирует ONT с чужим договором → запрос (TMF622 TenantChange, held) → прежний жилец:
 * «съехал — отключить» / «перенести договор» / «я здесь живу»; без ответа за 72 ч (24 ч, если он на Hold «переезд») —
 * автоотключение TENANT_CHANGE (D-09, FR-Q-04/05); не больше 3 запросов на ONT за 30 дней (FR-Q-07).
 */
import { addDays, clock, diffDays } from "../clock.ts";
import { OSS } from "../config.ts";
import { all, one, run, seqId } from "../db.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { balances, charOf, getAccount, getCustomer, mustAccount, productsOf } from "./accounts.ts";
import { enqueue, modeOf, minPending, ossHooks, pendingAccessCommand } from "./access.ts";
import { openAttention } from "./attention.ts";
import { C, journal } from "./common.ts";
import { ontBySerial } from "./coverage.ts";
import { notify } from "./notify.ts";
import { terminateAccount } from "./lifecycle.ts";

export const HOLD = { minDays: 7, maxDays: 45, perYear: 45, startAheadMax: 30, remind: [7, 3, 1] } as const;
export const HOLD_REASONS: Record<string, string> = { VACATION: "Отпуск", REPAIR: "Ремонт", RELOCATION: "Переезд", OTHER: "Другое" };
export const TAKEOVER = { timeoutH: 72, timeoutMovingH: 24, maxPer30Days: 3 } as const;
export type TerminationReason = "CUSTOMER_REQUEST" | "TENANT_CHANGE" | "NON_PAYMENT" | "RELOCATION" | "HOLD_EXPIRED";

export interface HoldRow { id: string; account_id: string; start_date: string; end_date: string; days: number; status: "active" | "ended" | "cancelled"; block_event: string | null; unblock_event: string | null; shifted_days: number; ended_on: string | null; ended_by: string | null; created: string; hold_type: string; reason: string | null; order_id: string | null }

/** the running or scheduled hold of an account (one at a time) */
export const holdOf = (accountId: string) => one<HoldRow>("SELECT * FROM service_hold WHERE account_id=? AND status='active' ORDER BY created DESC LIMIT 1", accountId);
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const live = (accountId: string) => productsOf(accountId).filter((p) => p.startDate && !["terminated", "cancelled"].includes(p.status));
const confirmedAt = (id: string | null) => (id ? one<any>("SELECT substr(confirmed,1,10) d FROM oss_event WHERE id=? AND status='confirmed'", id)?.d ?? null : null);
const tariffProfile = (accountId: string) => live(accountId).map((p) => charOf(p, "bandwidthProfile")).find(Boolean) ?? null;
const accountRef = (id: string) => ({ id, href: hrefOf(C.account[0], C.account[1], id), "@referredType": "BillingAccount" });

/** D-05: days of Hold used in the rolling 365 days (ended holds — the days really on hold; the running one — as planned) */
export function holdDaysUsed(accountId: string, exceptId?: string) {
  const since = addDays(clock.today(), -365);
  return all<HoldRow>("SELECT * FROM service_hold WHERE account_id=? AND start_date>? AND status IN ('active','ended') AND id<>?", accountId, since, exceptId ?? "")
    .reduce((a, h) => a + (h.status === "ended" ? Math.min(h.days, Math.max(0, diffDays(h.start_date, h.ended_on ?? h.end_date))) : h.days), 0);
}
const holdLeft = (accountId: string, exceptId?: string) => Math.max(0, HOLD.perYear - holdDaysUsed(accountId, exceptId));

/** a disconnection planned for the end of the paid period */
export const plannedDisconnect = (accountId: string) => one<any>("SELECT * FROM disconnect_request WHERE account_id=? AND status='scheduled' ORDER BY created DESC LIMIT 1", accountId);

/** what the app shows: the hold now, or whether one can be taken */
export function holdView(accountId: string) {
  const h = holdOf(accountId);
  const today = clock.today();
  const common = { min: HOLD.minDays, perYear: HOLD.perYear, startAheadMax: HOLD.startAheadMax, reasons: HOLD_REASONS };
  if (h) {
    const scheduled = !h.block_event;
    const on = !!confirmedAt(h.block_event);
    const resuming = !!h.unblock_event;
    const maxDays = Math.min(HOLD.maxDays, holdLeft(accountId, h.id));
    return { ...common, state: scheduled ? "scheduled" : resuming ? "resuming" : on ? "on" : "starting", id: h.id, type: h.hold_type, reason: h.reason,
      from: h.start_date, until: h.end_date, lastDay: addDays(h.end_date, -1), days: h.days, daysOn: on ? Math.max(0, diffDays(h.start_date, today)) : 0,
      canResume: !resuming && !scheduled, canCancel: scheduled, canExtend: !resuming && maxDays > h.days, maxDays, max: maxDays,
      left: holdLeft(accountId) };
  }
  const left = holdLeft(accountId);
  const why = blocker(accountId);
  return { ...common, state: "none", available: !why, reason: why ?? null, left, max: Math.min(HOLD.maxDays, left) };
}

function blocker(accountId: string): string | undefined {
  const acc = getAccount(accountId);
  if (!acc || acc.status === "CLOSED") return "Лицевой счёт закрыт";
  if (!live(accountId).some((p) => p.status === "active")) return "Hold доступен для подключённого интернета";
  if (plannedDisconnect(accountId)) return "Отключение уже запланировано — сначала отмените его";
  if (modeOf(acc) !== "FULL" || minPending(accountId)) return "Сейчас минимальный доступ — сначала оплатите, затем можно взять Hold";
  if (balances(accountId).overdue > 0) return "Есть просроченный счёт — сначала оплатите его";
  if (pendingAccessCommand(accountId)) return "Сеть выполняет предыдущую команду — попробуйте через минуту";
  const left = holdLeft(accountId);
  if (left < HOLD.minDays) return `Лимит Hold — ${HOLD.perYear} дней за 365 дней — использован: осталось ${left} дн.`;
  return undefined;
}

/** TMF622 ProductOrder (modify) for the products of the account: status suspended / active */
function statusOrder(accountId: string, status: "suspended" | "active", description: string, chars: Record<string, string | number> = {}, startDate = clock.today()): string {
  const acc = getAccount(accountId)!;
  const id = seqId("SO");
  const productCharacteristic = Object.entries(chars).map(([name, value]) => ({ name, value, valueType: typeof value === "number" ? "integer" : "string" }));
  repo.upsert(C.order[0], C.order[1], {
    id, category: status === "suspended" ? "Hold" : "HoldEnd", description, state: "inProgress", orderDate: clock.nowIso(), requestedStartDate: `${startDate}T00:00:00+05:00`, priority: "4",
    billingAccount: accountRef(acc.id),
    relatedParty: [{ id: acc.customer_id, href: hrefOf("TMF629", "/customer", acc.customer_id), role: "Customer", "@referredType": "Customer" }],
    channel: [{ id: "APP", name: "app", "@referredType": "SalesChannel" }],
    productOrderItem: live(accountId).map((p, i) => ({ id: String(i + 1), action: "modify", state: "inProgress",
      product: { id: p.id, href: p.href, name: p.name, status, ...(productCharacteristic.length ? { productCharacteristic } : {}), "@referredType": "Product" } })),
    "@type": "ProductOrder",
  });
  return id;
}
const setOrderState = (id: string | null, state: string) => { const o = id ? repo.get(C.order[0], C.order[1], id) : null; if (o) repo.upsert(C.order[0], C.order[1], { ...o, state, ...(state === "completed" || state === "cancelled" ? { completionDate: clock.nowIso() } : {}) }); };

/** the subscriber takes a hold: `days` days from `start` (today or up to 30 days ahead) */
export function startHold(accountId: string, input: number | { days: unknown; start?: unknown; reason?: unknown; type?: unknown }) {
  mustAccount(accountId);
  const o = typeof input === "number" ? { days: input } : input;
  const n = Number(o.days);
  const today = clock.today();
  const start = o.start ? String(o.start) : today;
  const type = String(o.type ?? "SELF_SERVICE") === "RETENTION" ? "RETENTION" : "SELF_SERVICE";
  const reason = HOLD_REASONS[String(o.reason ?? "")] ? String(o.reason) : "OTHER";
  if (holdOf(accountId)) throw new TmfError(409, "Hold уже оформлен", "Conflict", "HOLD_EXISTS");
  const why = blocker(accountId);
  if (why) throw new TmfError(409, why, "Conflict", "HOLD_NOT_AVAILABLE");
  const max = Math.min(HOLD.maxDays, holdLeft(accountId));
  if (!Number.isInteger(n) || n < HOLD.minDays) throw new TmfError(422, `Hold — от ${HOLD.minDays} до ${max} дней`, "Unprocessable Entity", "HOLD_DAYS");
  if (n > max) throw new TmfError(422, `Hold — не больше ${HOLD.maxDays} дней и не больше ${HOLD.perYear} дней за 365 дней: сейчас можно до ${max} дн.`, "Unprocessable Entity", "HOLD_LIMIT_EXCEEDED");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start < today || start > addDays(today, HOLD.startAheadMax))
    throw new TmfError(422, `Начало Hold — с сегодня до ${dm(addDays(today, HOLD.startAheadMax))}`, "Unprocessable Entity", "HOLD_START");
  const until = addDays(start, n);
  const id = seqId("HLD");
  const text = `Hold ${n} дн. (${HOLD_REASONS[reason].toLowerCase()}): ${dm(start)} — ${dm(addDays(until, -1))}, интернет вернётся ${dm(until)}`;
  const order = statusOrder(accountId, "suspended", text, { holdType: type, holdReason: reason, holdDays: n, holdStart: start, holdEnd: addDays(until, -1) }, start);
  run("INSERT INTO service_hold (id, account_id, start_date, end_date, days, status, created, hold_type, reason, order_id) VALUES (?,?,?,?,?, 'active', ?,?,?,?)", id, accountId, start, until, n, clock.nowIso(), type, reason, order);
  journal(accountId, "ORDER", `${text}. Заказ ${order} (TMF622 modify, status=suspended, holdType=${type})${start > today ? ` — начнётся ${dm(start)}` : ""}`, { refType: "ProductOrder", refId: order });
  if (start > today) notify(accountId, "hold", `hold-plan:${id}`, `Hold запланирован: с ${dm(start)} по ${dm(addDays(until, -1))} интернет будет на паузе, ${dm(until)} вернётся сам. Отменить можно в «Мой интернет».`);
  else begin(accountId, id);
  return holdView(accountId);
}

/** the hold starts: the line goes to Welcome 1 Mbit/s (OSS profile_change) */
function begin(accountId: string, holdId: string) {
  const h = one<HoldRow>("SELECT * FROM service_hold WHERE id=?", holdId)!;
  const reason = `Hold до ${dm(addDays(h.end_date, -1))} включительно: скорость 1 Мбит/с, абонплата 0 ₸`;
  const ev = enqueue(getAccount(accountId)!, "hold", { command: "profile_change", profile: OSS.welcomeProfile, code: "hold", reason, products: live(accountId), orderId: h.order_id ?? undefined });
  run("UPDATE service_hold SET block_event=? WHERE id=?", ev, h.id);
  journal(accountId, "ORDER", `Hold ${h.id} начинается → OSS ${ev}: профиль ${OSS.welcomeProfile} (1 Мбит/с, линия не обрывается); ONT и Wi-Fi остаются за абонентом`, { refType: "OssEvent", refId: ev });
}

/** the hold ends: by the subscriber (any time), by the 00:00 job on its date; a scheduled one is cancelled */
export function endHold(accountId: string, by: "subscriber" | "auto" = "subscriber") {
  const h = holdOf(accountId);
  if (!h) throw new TmfError(404, "Hold не оформлен", "Not Found", "NO_HOLD");
  if (h.unblock_event) return holdView(accountId);
  const today = clock.today();
  if (!h.block_event) {
    run("UPDATE service_hold SET status='cancelled', ended_on=?, ended_by=? WHERE id=?", today, by, h.id);
    setOrderState(h.order_id, "cancelled");
    journal(accountId, "ORDER", `Запланированный Hold ${h.id} отменён до начала`, { refType: "ProductOrder", refId: h.order_id ?? h.id });
    notify(accountId, "hold", `hold-cancel:${h.id}`, "Запланированный Hold отменён — интернет работает как обычно.");
    return holdView(accountId);
  }
  const acc = getAccount(accountId)!;
  // a bill could become overdue during the hold: then the line stays on 1 Mbit/s as minimal access
  const stayMin = modeOf(acc) !== "FULL" || minPending(accountId);
  const reason = by === "auto" ? `Hold закончился ${dm(today)} — интернет возвращается` : `Абонент вернул интернет: ${dm(today)}${today < h.end_date ? ` вместо ${dm(h.end_date)}` : ""}`;
  const order = statusOrder(accountId, "active", reason);
  const ev = enqueue(acc, "unhold", { command: "profile_change", profile: tariffProfile(accountId), code: "hold_end", reason, products: live(accountId), orderId: order });
  run("UPDATE service_hold SET unblock_event=?, ended_by=? WHERE id=?", ev, by, h.id);
  journal(accountId, "ORDER", `${reason}. Заказ ${order} (TMF622 modify, status=active) → OSS ${ev}: профиль тарифа${stayMin ? " (ограничение за долг — 1 Мбит/с + белый список — остаётся в OSS)" : ""}`, { refType: "ProductOrder", refId: order });
  return holdView(accountId);
}

/** T3 / FR-H-12: a longer hold — the start date stays, the total ≤ 45 days and within the yearly limit */
export function extendHold(accountId: string, days: unknown) {
  const h = holdOf(accountId);
  if (!h || h.unblock_event) throw new TmfError(404, "Hold не оформлен", "Not Found", "NO_HOLD");
  const n = Number(days);
  const max = Math.min(HOLD.maxDays, holdLeft(accountId, h.id));
  if (!Number.isInteger(n) || n <= h.days) throw new TmfError(422, `Продлить можно только на больший срок, чем ${h.days} дн.`, "Unprocessable Entity", "HOLD_DAYS");
  if (n > max) throw new TmfError(422, `Hold — не больше ${HOLD.maxDays} дней и не больше ${HOLD.perYear} дней за 365 дней: можно до ${max} дн.`, "Unprocessable Entity", "HOLD_LIMIT_EXCEEDED");
  const until = addDays(h.start_date, n), extra = n - h.days;
  const text = `Hold продлён: ${h.days} → ${n} дн., интернет вернётся ${dm(until)}`;
  const order = statusOrder(accountId, "suspended", text, { holdType: h.hold_type, holdReason: h.reason ?? "OTHER", holdDays: n, holdStart: h.start_date, holdEnd: addDays(until, -1) }, h.start_date);
  const o = repo.get(C.order[0], C.order[1], order);
  if (o && h.order_id) repo.upsert(C.order[0], C.order[1], { ...o, productOrderRelationship: [{ id: h.order_id, href: hrefOf(C.order[0], C.order[1], h.order_id), relationshipType: "extends", "@referredType": "ProductOrder" }] });
  run("UPDATE service_hold SET end_date=?, days=? WHERE id=?", until, n, h.id);
  const prepaid = getAccount(accountId)?.payment_type === "prepaid";
  if (prepaid && h.shifted_days > 0) {
    for (const c of all<any>("SELECT * FROM prepaid_cycle WHERE account_id=?", accountId))
      run("UPDATE prepaid_cycle SET next_date=?, updated=? WHERE product_id=?", addDays(c.next_date, extra), clock.nowIso(), c.product_id);
    run("UPDATE service_hold SET shifted_days=shifted_days+? WHERE id=?", extra, h.id);
  }
  journal(accountId, "ORDER", `${text}. Заказ ${order} (TMF622 modify, связан с ${h.order_id})${prepaid && h.shifted_days > 0 ? `; следующее списание сдвинуто ещё на ${extra} дн.` : ""}`, { refType: "ProductOrder", refId: order });
  setOrderState(order, "completed");
  notify(accountId, "hold", `hold-ext:${h.id}:${n}`, `Hold продлён до ${dm(addDays(until, -1))} включительно — интернет вернётся ${dm(until)}.`);
  return holdView(accountId);
}

/** OSS confirmed a hold / disconnection command: money follows the fact */
function onConfirmed(e: any) {
  const today = clock.today();
  if (e.action === "release") {
    // the row passed in was read before the confirmation: the OSS answer is read again (it says whether the ONT stays or is dismantled)
    const resp = one<any>("SELECT oss_response FROM oss_event WHERE id=?", e.id)?.oss_response ?? e.oss_response;
    e = { ...e, oss_response: resp };
    journal(e.account_id, "TERMINATION", `OSS ${e.id}: ${e.oss_response ?? "ONT переведён в Welcome 1 Мбит/с"}`, { refType: "OssEvent", refId: e.id });
    // 13.12: an ONT of DALACOM put in by an installer goes back (dismantle work order); a developer's / subscriber's ONT stays on Welcome
    const dismantle = /демонтаж/i.test(String(e.oss_response ?? ""));
    notify(e.account_id, "disconnected", `rel:${e.id}`, dismantle
      ? "Интернет по договору отключён. Роутер (ONT) — собственность DALACOM: инсталлятор свяжется с вами и заберёт его. Счета и оплата — в приложении DALACOM."
      : "Интернет по договору отключён. ONT остаётся в квартире и работает на бесплатной скорости 1 Мбит/с, Wi-Fi сброшен на пароль с наклейки. Счета и оплата — в приложении DALACOM.");
    return;
  }
  const h = one<HoldRow>("SELECT * FROM service_hold WHERE block_event=? OR unblock_event=?", e.id, e.id);
  if (!h) return;
  setOrderState(e.product_order_id ?? null, "completed");
  const prepaid = getAccount(e.account_id)?.payment_type === "prepaid";
  if (e.action === "hold") {
    // prepaid: the paid month is used after the hold — the next debit moves by the hold days
    const shift = diffDays(today, h.end_date);
    if (prepaid && shift > 0) {
      for (const c of all<any>("SELECT * FROM prepaid_cycle WHERE account_id=?", e.account_id))
        run("UPDATE prepaid_cycle SET next_date=?, updated=? WHERE product_id=?", addDays(c.next_date, shift), clock.nowIso(), c.product_id);
      run("UPDATE service_hold SET shifted_days=? WHERE id=?", shift, h.id);
    }
    journal(e.account_id, "ORDER", `Hold подтверждён сетью (${e.id}): 1 Мбит/с до ${dm(addDays(h.end_date, -1))} включительно${prepaid ? `; оплаченный период и следующее списание сдвинуты на ${shift} дн.` : "; дни Hold не начисляются"}`, { refType: "OssEvent", refId: e.id });
    notify(e.account_id, "hold", `hold:${h.id}`, `Hold оформлен: до ${dm(addDays(h.end_date, -1))} включительно интернет работает на 1 Мбит/с (мессенджеры, приложение, оплата), абонплата 0 ₸. ${dm(h.end_date)} интернет вернётся сам. ${prepaid ? `Оплаченные дни не сгорают — следующее списание сдвинуто на ${shift} дн.` : "Дни Hold не входят в счёт."} Вернуть раньше можно в любой момент.`);
  } else {
    // ended early: the unused days of the shift go back (and back to the yearly limit — holdDaysUsed counts the real days)
    const unused = h.shifted_days > 0 ? Math.max(0, diffDays(today, h.end_date)) : 0;
    if (prepaid && unused > 0)
      for (const c of all<any>("SELECT * FROM prepaid_cycle WHERE account_id=?", e.account_id))
        run("UPDATE prepaid_cycle SET next_date=?, updated=? WHERE product_id=?", addDays(c.next_date, -unused), clock.nowIso(), c.product_id);
    run("UPDATE service_hold SET status='ended', ended_on=? WHERE id=?", today, h.id);
    const days = diffDays(h.start_date, today);
    journal(e.account_id, "ORDER", `Hold окончен (${e.id}): ${days} дн. на паузе${unused ? `; следующее списание возвращено на ${unused} дн. раньше` : ""}`, { refType: "OssEvent", refId: e.id });
    notify(e.account_id, "hold", `hold-end:${h.id}`, `Интернет снова работает на скорости тарифа. Hold длился ${days} дн.${prepaid ? "" : " — эти дни не начисляются."}`);
  }
}
ossHooks.onConfirmed = onConfirmed;

export { holdDays } from "./billing.ts";

/** 00:00: a scheduled hold starts, a running one ends on its date, reminders T−7 / T−3 / T−1; planned disconnections; takeover timeouts */
export function holdMidnight(accountId: string) {
  const today = clock.today();
  const d = plannedDisconnect(accountId);
  if (d && d.effective_date <= today) { runDisconnect(accountId, d); return; }
  takeoverTick(accountId);
  const h = holdOf(accountId);
  if (!h || h.unblock_event) return;
  if (!h.block_event) {
    if (h.start_date > today) return;
    const why = blocker(accountId);
    if (why) {
      run("UPDATE service_hold SET status='cancelled', ended_on=?, ended_by='system' WHERE id=?", today, h.id);
      setOrderState(h.order_id, "cancelled");
      notify(accountId, "hold", `hold-cancel:${h.id}`, `Запланированный Hold не начался: ${why.toLowerCase()}.`);
      return;
    }
    begin(accountId, h.id);
    return;
  }
  if (today >= h.end_date) { endHold(accountId, "auto"); return; }
  const left = diffDays(today, h.end_date);
  // FR-X-02: no reminder on the day the hold started (its notice already names the date)
  if ((HOLD.remind as readonly number[]).includes(left) && today > h.start_date)
    notify(accountId, "hold", `hold-T${left}:${h.id}:${h.end_date}`, `${left === 1 ? "Завтра" : `Через ${left} дн.`}, ${dm(h.end_date)}, Hold закончится и интернет вернётся на скорость тарифа${getAccount(accountId)?.payment_type === "prepaid" ? "" : " — начисления возобновятся"}. Продлить или вернуть раньше — в «Мой интернет».`);
}

/* ───────────── отключение (S4) ───────────── */

/** TMF622 ProductOrder delete with terminationReason */
function deleteOrder(accountId: string, reason: TerminationReason, date: string, note: string): string {
  const acc = getAccount(accountId)!;
  const id = seqId("SO");
  repo.upsert(C.order[0], C.order[1], {
    id, category: "Terminate", description: note, state: date > clock.today() ? "acknowledged" : "inProgress", orderDate: clock.nowIso(), requestedStartDate: `${date}T00:00:00+05:00`, priority: "4",
    billingAccount: accountRef(acc.id),
    relatedParty: [{ id: acc.customer_id, href: hrefOf("TMF629", "/customer", acc.customer_id), role: "Customer", "@referredType": "Customer" }],
    productOrderItem: live(accountId).map((p, i) => ({ id: String(i + 1), action: "delete", state: "inProgress",
      product: { id: p.id, href: p.href, name: p.name, productCharacteristic: [{ name: "terminationReason", value: reason, valueType: "string" }], "@referredType": "Product" } })),
    "@type": "ProductOrder",
  });
  return id;
}

/** when «в конце оплаченного периода» is: prepaid — the next debit date; otherwise null (postpaid stops today) */
export function paidUntil(accountId: string): string | null {
  const acc = getAccount(accountId);
  if (acc?.payment_type !== "prepaid") return null;
  const n = one<any>("SELECT MIN(next_date) d FROM prepaid_cycle WHERE account_id=?", accountId)?.d;
  return n && n > clock.today() ? n : null;
}

/** disconnection: now, or at the end of the paid period (the subscriber's choice); the retention offer comes first in the app */
export function disconnect(accountId: string, opts: { reason?: TerminationReason; note?: string; by?: "subscriber" | "system" | "operator"; when?: "now" | "periodEnd"; churnReason?: string; retentionOffered?: boolean } = {}) {
  const acc = mustAccount(accountId);
  if (acc.status === "CLOSED") throw new TmfError(409, "Договор уже закрыт", "Conflict", "ACCOUNT_CLOSED");
  const reason = opts.reason ?? "CUSTOMER_REQUEST";
  const note = opts.note ?? ({ CUSTOMER_REQUEST: "отключение по заявке абонента в приложении", TENANT_CHANGE: "смена жильца по QR", NON_PAYMENT: "45 дней без оплаты на минимальном доступе", RELOCATION: "перенос договора на новый адрес", HOLD_EXPIRED: "Hold истёк" } as const)[reason];
  if (plannedDisconnect(accountId)) throw new TmfError(409, "Отключение уже запланировано", "Conflict", "DISCONNECT_PLANNED");
  const until = opts.when === "periodEnd" ? paidUntil(accountId) : null;
  const id = seqId("DSC");
  if (until) {
    const order = deleteOrder(accountId, reason, until, `Отключение ${dm(until)} (конец оплаченного периода): ${note}`);
    run("INSERT INTO disconnect_request (id, account_id, effective_date, termination_reason, churn_reason, retention_offered, status, order_id, created) VALUES (?,?,?,?,?,?, 'scheduled', ?, ?)",
      id, accountId, until, reason, opts.churnReason ?? null, opts.retentionOffered ? 1 : 0, order, clock.nowIso());
    journal(accountId, "TERMINATION", `Отключение запланировано на ${dm(until)} (конец оплаченного периода), заказ ${order} (TMF622 delete, terminationReason=${reason})${opts.churnReason ? `; причина ухода: ${opts.churnReason}` : ""}`, { refType: "ProductOrder", refId: order });
    notify(accountId, "disconnected", `dsc-plan:${id}`, `Интернет отключится ${dm(until)} — оплаченный период вы используете полностью. Передумали — отмените в «Мой интернет».`);
    return { id, scheduled: true, effectiveDate: until, orderId: order };
  }
  run("INSERT INTO disconnect_request (id, account_id, effective_date, termination_reason, churn_reason, retention_offered, status, created) VALUES (?,?,?,?,?,?, 'scheduled', ?)",
    id, accountId, clock.today(), reason, opts.churnReason ?? null, opts.retentionOffered ? 1 : 0, clock.nowIso());
  return runDisconnect(accountId, plannedDisconnect(accountId)!, note);
}

/** T9: a planned disconnection is cancelled before its date */
export function cancelDisconnect(accountId: string) {
  const d = plannedDisconnect(accountId);
  if (!d) throw new TmfError(404, "Отключение не запланировано", "Not Found", "NO_DISCONNECT");
  run("UPDATE disconnect_request SET status='cancelled', done_on=? WHERE id=?", clock.today(), d.id);
  setOrderState(d.order_id, "cancelled");
  journal(accountId, "TERMINATION", `Запланированное отключение ${d.id} отменено абонентом (TMF622 cancel ${d.order_id ?? ""})`, { refType: "ProductOrder", refId: d.order_id ?? d.id });
  notify(accountId, "disconnected", `dsc-cancel:${d.id}`, "Отключение отменено — интернет продолжает работать.");
  return { id: d.id, cancelled: true };
}

/** S4: §6.9 termination (final bill / refund), then OSS service_terminate: ONT → Welcome, Wi-Fi reset, the link to the subscriber closed */
function runDisconnect(accountId: string, d: any, note0?: string) {
  const note = note0 ?? `отключение по заявке (${d.termination_reason})`;
  const prods = live(accountId);
  const h = holdOf(accountId);
  if (h) { run("UPDATE service_hold SET status='cancelled', ended_on=?, ended_by='disconnect' WHERE id=?", clock.today(), h.id); setOrderState(h.order_id, "cancelled"); }
  const order = d.order_id ?? deleteOrder(accountId, d.termination_reason, clock.today(), `Отключение: ${note}`);
  const r = terminateAccount(accountId, note);
  const ev = prods.length ? enqueue(getAccount(accountId)!, "release", { command: "service_terminate", code: d.termination_reason, reason: `Отключение: ${note}`, products: prods, orderId: order }) : null;
  run("UPDATE disconnect_request SET status='done', done_on=?, order_id=? WHERE id=?", clock.today(), order, d.id);
  setOrderState(order, "completed");
  if (d.churn_reason) journal(accountId, "TERMINATION", `Причина ухода: ${d.churn_reason}${d.retention_offered ? " (Hold предложен, абонент отказался)" : ""}`, { refType: "ProductOrder", refId: order });
  if (ev) journal(accountId, "TERMINATION", `OSS ${ev}: service_terminate (${d.termination_reason}) — ONT → Welcome 1 Мбит/с, Wi-Fi → пароль с наклейки, связь ONT–абонент закрыта; ONT остаётся в квартире (${prods.map((p) => p.id).join(", ")})`, { refType: "OssEvent", refId: ev });
  return { ...r, id: d.id, orderId: order, ossEvent: ev };
}

/* ───────────── смена жильца по QR (S5) ───────────── */

const ownerOfOnt = (serial: string) => repo.list(C.product[0], C.product[1], (x) => charOf(x, "ontSerial") === serial && !["terminated", "cancelled"].includes(x.status))[0];
const digits = (s: string) => String(s ?? "").replace(/\D/g, "").slice(-10);
export const takeoverOf = (id: string) => one<any>("SELECT * FROM takeover WHERE id=?", id);
/** the open request on an ONT (pending or approved, not yet used by the new tenant's order) */
export const openTakeover = (serial: string) => one<any>("SELECT * FROM takeover WHERE ont_serial=? AND status IN ('pending','approved','rejected') ORDER BY created DESC LIMIT 1", serial);

/** the new tenant asks to connect an ONT that has the previous tenant's contract */
export function requestTakeover(phone: string, serial: string, name?: string) {
  const ont = ontBySerial(serial);
  if (!ont) throw new TmfError(404, "Этот QR-код не от ONT DALACOM", "Not Found", "ONT_NOT_FOUND");
  const p = ownerOfOnt(ont.serial);
  if (!p) throw new TmfError(409, "ONT свободен — подключайтесь как обычно", "Conflict", "ONT_FREE");
  const oldAcc = getAccount(p.billingAccount.id)!;
  const oldCust = getCustomer(oldAcc.customer_id);
  if (digits(oldCust?.phone ?? "") === digits(phone)) throw new TmfError(409, "Это ваш ONT — откройте свой кабинет", "Conflict", "SAME_PARTY");
  const open = openTakeover(ont.serial);
  if (open) {
    if (digits(open.new_phone) === digits(phone)) return takeoverView(open.id);
    throw new TmfError(409, open.status === "rejected" ? "По этому ONT идёт спор о смене жильца — DALACOM решит его по документам" : "По этому ONT уже идёт запрос смены жильца", "Conflict", "ONT_BUSY");
  }
  const n30 = one<any>("SELECT COUNT(*) n FROM takeover WHERE ont_serial=? AND created>?", ont.serial, new Date(Date.parse(clock.nowIso()) - 30 * 86400000).toISOString())?.n ?? 0;
  if (n30 >= TAKEOVER.maxPer30Days) throw new TmfError(429, `По этому ONT уже было ${n30} запроса за 30 дней — обратитесь в DALACOM, 7799`, "Too Many Requests", "TAKEOVER_LIMIT");
  const moving = holdOf(oldAcc.id)?.reason === "RELOCATION";
  const hours = moving ? TAKEOVER.timeoutMovingH : TAKEOVER.timeoutH;
  const deadline = new Date(Date.parse(clock.nowIso()) + hours * 3600000).toISOString();
  const id = seqId("TKO");
  const order = seqId("SO");
  repo.upsert(C.order[0], C.order[1], {
    id: order, category: "TenantChange", state: "held", orderDate: clock.nowIso(), priority: "3",
    description: `Смена жильца: ${ont.address.name}${ont.flat ? `, кв. ${ont.flat}` : ""} — ждёт ответа прежнего жильца до ${deadline} (или таймаут ${hours} ч)`,
    note: [{ text: `Новый жилец: ${name ?? ""} +7${digits(phone)} (телефон подтверждён SMS). Договор прежнего жильца: ${oldAcc.id}, продукт ${p.id}`, date: clock.nowIso() }],
    channel: [{ id: "APP", name: "app", "@referredType": "SalesChannel" }],
    productOrderItem: [{ id: "1", action: "add", state: "held",
      product: { place: [{ role: "installationAddress", id: ont.address.id, "@referredType": "GeographicAddress" }],
        productCharacteristic: [{ name: "ontSerial", value: ont.serial, valueType: "string" }, ...(ont.flat ? [{ name: "flat", value: ont.flat, valueType: "string" }] : [])],
        productRelationship: [{ id: p.id, href: p.href, relationshipType: "replaces", "@referredType": "Product" }] } }],
    "@type": "ProductOrder",
  });
  run("INSERT INTO takeover (id, ont_serial, address_id, flat, old_account, new_phone, new_name, order_id, status, deadline, created) VALUES (?,?,?,?,?,?,?,?, 'pending', ?, ?)",
    id, ont.serial, ont.address.id, ont.flat, oldAcc.id, digits(phone), name ?? null, order, deadline, clock.nowIso());
  journal(oldAcc.id, "ORDER", `Запрос смены жильца ${id} по ONT ${ont.serial}: новый жилец подтвердил телефон SMS-кодом; заказ ${order} (TMF622 TenantChange, held); ответ до ${deadline}`, { refType: "ProductOrder", refId: order });
  notify(oldAcc.id, "takeover", `tko:${id}`, `Новый жилец хочет подключить интернет по адресу ${ont.address.name}${ont.flat ? `, кв. ${ont.flat}` : ""}. Ответьте в приложении: «Я съехал — отключить», «Перенести договор на новый адрес» или «Я здесь живу». Без ответа за ${hours} ч договор по этому адресу отключится автоматически.`, { priority: "high" });
  return takeoverView(id);
}

/** what the new tenant sees (no personal data of the previous one — FR-Q-01) */
export function takeoverView(id: string) {
  const t = takeoverOf(id);
  if (!t) throw new TmfError(404, "Запрос не найден", "Not Found", "NO_TAKEOVER");
  if (t.status === "pending") takeoverTick(t.old_account);
  const x = takeoverOf(id)!;
  const a = ontBySerial(x.ont_serial);
  return { id: x.id, status: x.status, answer: x.answer, serial: x.ont_serial, address: a ? { id: a.address.id, name: a.address.name } : null, flat: x.flat,
    deadline: x.deadline, msLeft: Math.max(0, Date.parse(x.deadline) - Date.parse(clock.nowIso())), orderId: x.order_id };
}
/** the request the previous tenant has to answer (for their cabinet) */
export function takeoverForOld(accountId: string) {
  takeoverTick(accountId);
  const t = one<any>("SELECT * FROM takeover WHERE old_account=? AND status='pending' ORDER BY created LIMIT 1", accountId);
  if (!t) return null;
  const a = ontBySerial(t.ont_serial);
  return { id: t.id, address: a?.address.name ?? null, flat: t.flat, deadline: t.deadline, msLeft: Math.max(0, Date.parse(t.deadline) - Date.parse(clock.nowIso())) };
}

/** the previous tenant answers: LEFT — disconnect; RELOCATE — the contract moves (operator task), the ONT here is freed; LIVE_HERE — dispute */
export function answerTakeover(accountId: string, id: string, answer: string, by = "subscriber") {
  const t = takeoverOf(id);
  if (!t || t.old_account !== accountId) throw new TmfError(404, "Запрос не найден", "Not Found", "NO_TAKEOVER");
  if (t.status !== "pending") throw new TmfError(409, "На этот запрос уже есть ответ", "Conflict", "TAKEOVER_DONE");
  if (!["LEFT", "RELOCATE", "LIVE_HERE", "TIMEOUT"].includes(answer)) throw new TmfError(422, "Ответ: LEFT, RELOCATE или LIVE_HERE", "Unprocessable Entity", "TAKEOVER_ANSWER");
  const now = clock.nowIso();
  if (answer === "LIVE_HERE") {
    run("UPDATE takeover SET status='rejected', answer=?, decided=? WHERE id=?", answer, now, id);
    const att = openAttention(accountId, "TENANT_DISPUTE", id, `ONT ${t.ont_serial}: прежний жилец ответил «я здесь живу», новый жилец +7${t.new_phone}. Решение — по документам на помещение; до решения ONT за прежним жильцом`);
    journal(accountId, "ORDER", `Смена жильца ${id}: абонент ответил «я здесь живу» — спор, задача ${att}; услуга без изменений`, { refType: "ProductOrder", refId: t.order_id });
    return { id, status: "rejected" };
  }
  run("UPDATE takeover SET status='approved', answer=?, decided=? WHERE id=?", answer, now, id);
  if (answer === "RELOCATE") {
    const att = openAttention(accountId, "RELOCATION", id, `Абонент переезжает и сохраняет договор: подключить его на новом адресе (ONT ${t.ont_serial} по старому адресу передан новому жильцу)`);
    journal(accountId, "ORDER", `Смена жильца ${id}: абонент переносит договор — задача оператору ${att}`, { refType: "ProductOrder", refId: t.order_id });
  }
  disconnect(accountId, { reason: answer === "RELOCATE" ? "RELOCATION" : "TENANT_CHANGE", by: by === "system" ? "system" : "subscriber",
    note: answer === "TIMEOUT" ? `смена жильца по QR: нет ответа до ${t.deadline}` : answer === "RELOCATE" ? "перенос договора на новый адрес (смена жильца по QR)" : "абонент съехал (смена жильца по QR)" });
  return { id, status: "approved" };
}

/** timeouts: a pending request without an answer by its deadline — the previous contract here is disconnected */
export function takeoverTick(accountId: string) {
  const now = clock.nowIso();
  for (const t of all<any>("SELECT * FROM takeover WHERE old_account=? AND status='pending' AND deadline<=?", accountId, now))
    if (getAccount(accountId)?.status !== "CLOSED") answerTakeover(accountId, t.id, "TIMEOUT", "system");
    else run("UPDATE takeover SET status='approved', answer='TIMEOUT', decided=? WHERE id=?", now, t.id);
}

/** the new tenant withdraws a request */
export function cancelTakeover(id: string, phone: string) {
  const t = takeoverOf(id);
  if (!t || digits(t.new_phone) !== digits(phone)) throw new TmfError(404, "Запрос не найден", "Not Found", "NO_TAKEOVER");
  if (t.status !== "pending") throw new TmfError(409, "Запрос уже решён", "Conflict", "TAKEOVER_DONE");
  run("UPDATE takeover SET status='cancelled', decided=? WHERE id=?", clock.nowIso(), id);
  setOrderState(t.order_id, "cancelled");
  journal(t.old_account, "ORDER", `Смена жильца ${id}: новый жилец отозвал запрос`, { refType: "ProductOrder", refId: t.order_id });
  return { id, status: "cancelled" };
}

/** the operator decides a dispute by the documents: the new tenant wins → the previous contract here is disconnected */
export function resolveTakeoverDispute(id: string, winner: "new" | "old", by: string) {
  const t = takeoverOf(id);
  if (!t || t.status !== "rejected") throw new TmfError(409, "Спора по этому запросу нет", "Conflict", "NO_DISPUTE");
  if (winner === "new") {
    run("UPDATE takeover SET status='approved', decided=? WHERE id=?", clock.nowIso(), id);
    if (getAccount(t.old_account)?.status !== "CLOSED") disconnect(t.old_account, { reason: "TENANT_CHANGE", by: "operator", note: `смена жильца по QR: спор решён в пользу нового жильца (${by})` });
  } else {
    run("UPDATE takeover SET status='cancelled', decided=? WHERE id=?", clock.nowIso(), id);
    setOrderState(t.order_id, "cancelled");
  }
  run("UPDATE attention_item SET resolved_at=?, resolved_by=? WHERE type='TENANT_DISPUTE' AND ref=? AND resolved_at IS NULL", clock.nowIso(), by, id);
  journal(t.old_account, "ORDER", `Спор по смене жильца ${id} решён в пользу ${winner === "new" ? "нового" : "прежнего"} жильца (${by})`, { refType: "ProductOrder", refId: t.order_id });
  return takeoverView(id);
}

