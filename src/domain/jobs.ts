/**
 * Daily jobs — billing specification v1.2.1 §5. Local time UTC+5, the day starts at 00:00.
 *
 *  00:00 (MODE_RECHECK_TIME), in this order:
 *    1. payments with paid_at before 00:00 — already posted when they arrived;
 *    2. postpaid, the day after a postpaid month (the month runs from the connection day — user, 10.12.2026): the bill for
 *       that month, payable within BILLING.dueAfterDays (a 0 ₸ invoice is not issued — D-11);
 *    3. prepaid, next_charge_date = today: debit attempt; short → "wait until 23:59", the mode is untouched;
 *    4. postpaid: minimal access when an invoice is unpaid on due_date + POSTPAID_GRACE_DAYS; after
 *       POSTPAID_CLOSE_AFTER_MIN_DAYS (45) on minimal access with the debt unpaid — the contract is closed (NON_PAYMENT),
 *       warnings 7, 3 and 1 day before (Hold doc F-09 / FR-X-01, user 10.12.2026);
 *    5. recheck of modes (both models): where the last series failed — check the condition again, a new series;
 *    6. reminders (REMINDER_DAYS_BEFORE);
 *    7. dashboard figures.
 *  23:59 (PREPAID_RECHECK_TIME): prepaid accounts waiting since 00:00 — still short → ask for MIN from the next day.
 *
 * The jobs run day by day for every 00:00 and 23:59 between the last run and the business time, with the business time
 * pinned to the job moment; the OSS simulator answers inside the same moment (so the simulated history equals a
 * continuously running billing). The last moment done is kept in settings.jobs_mark ("YYYY-MM-DD HH:MM").
 */
import { SPEC } from "../config.ts";
import { TmfError } from "../engine/repo.ts";
import { addDays, clock, diffDays, isoWithOffset } from "../clock.ts";
import { all, getSetting, one, run, setSetting, tx } from "../db.ts";
import { fmt } from "../money.ts";
import { balances, getAccount, syncAccount, syncProductStatuses, productsOf, dateOf } from "./accounts.ts";
import { activeModeOrder, drainOss, ossPause, modeOf, pastDueBills, postpaidDunning, requestMode, restrictableOverdue, restrictionDateOf } from "./access.ts";
import { openAttention, resolveAttention } from "./attention.ts";
import { billPostpaid, cycleAt, postAnchorDate } from "./billing.ts";
import { journal } from "./common.ts";
import { prepaidMidnight, prepaidNeededMode, prepaidRecheck } from "./cycle.ts";
import { notify } from "./notify.ts";
import { disconnect, holdMidnight } from "./hold.ts";
import { applyDuePriceChanges } from "./priceChange.ts";

const MARK = "jobs_mark";
/** business time at which the simulated network answers the orders of the night (00:00 + 3 min) */
const NET_ANSWER = "00:03";
const keyNow = () => `${clock.today()} ${isoWithOffset(clock.now()).slice(11, 16)}`;
const MIDNIGHT = SPEC.modeRecheckTime, RECHECK = SPEC.prepaidRecheckTime;
function nextMoment(k: string): string {
  const [d, t] = k.split(" ");
  return t < RECHECK ? `${d} ${RECHECK}` : `${addDays(d, 1)} ${MIDNIGHT}`;
}
/** the latest job moment at or before k */
function lastMomentAt(k: string): string {
  const [d, t] = k.split(" ");
  return t >= RECHECK ? `${d} ${RECHECK}` : `${d} ${MIDNIGHT}`;
}

let running: Promise<number> | null = null;
/** run every due job moment up to the business time now; returns the number of moments run */
export function runDailyJobs(maxMoments = 1600): Promise<number> {
  if (!SPEC.jobs) return Promise.resolve(0);
  if (running) return running.then(() => runDailyJobs(maxMoments));
  let job!: Promise<number>;
  job = (async () => {
    await Promise.resolve();   // let `running` be assigned before the body (an early return must not leave it set)
    let n = 0;
    try {
      const now = keyNow();
      let mark = getSetting(MARK);
      if (!mark || mark > now) { setSetting(MARK, lastMomentAt(now)); return 0; }
      ossPause.on = true;
      for (let m = nextMoment(mark); m <= now && n < maxMoments; m = nextMoment(m), n++) {
        const [d, t] = m.split(" ");
        await clock.at(d, t, async () => {
          await tx(() => { t === RECHECK ? job2359() : job0000(); setSetting(MARK, m); });
        });
        // the network answers a few minutes later (reference model: 3 min): the orders of 00:00 — at 00:03 of the same day;
        // the orders of 23:59 — after the next day's 00:00 job (at 00:03), exactly as in a continuously running billing
        if (t === MIDNIGHT) await clock.at(d, NET_ANSWER, () => drainOss());
      }
    } finally { if (running === job) running = null; ossPause.on = false; }
    return n;
  })();
  running = job;
  return job;
}
/** the jobs start from the business time now (after a reset or a clock jump backwards) */
export function resetJobsMark() { setSetting(MARK, lastMomentAt(keyNow())); }
export const jobsMark = () => getSetting(MARK) ?? null;

const openAccounts = () => all<any>("SELECT id, payment_type FROM account WHERE status='OPEN' ORDER BY id");
const activated = (accountId: string) => productsOf(accountId).some((p) => p.startDate && dateOf(p.startDate)! <= clock.today());

/** postpaid mode by the rules now (for the nightly recheck) */
function postpaidNeededMode(accountId: string): "FULL" | "MIN" {
  if (restrictableOverdue(accountId).amount > 0) return "MIN";
  return pastDueBills(accountId).length ? modeOf(getAccount(accountId)!) : "FULL";
}

function job0000() {
  const today = clock.today();
  let bills = 0, debits = 0, mins = 0, rechecks = 0, closed = 0;
  applyDuePriceChanges(today);                            // H2: the day of a move to a new price — productPrice of the product follows
  for (const a of openAccounts()) {
    if (!activated(a.id)) continue;
    holdMidnight(a.id);                                   // Hold: ends by itself on its date (and the reminder the day before)
    if (a.payment_type === "postpaid") {
      // step 2: the bill on the day after the postpaid month (from the connection day: 13.12–12.01 → bill 13.01)
      const anchor = postAnchorDate(a.id), yesterday = addDays(today, -1);
      if (anchor && yesterday >= anchor && cycleAt(anchor, yesterday).end === yesterday) {
        const acc = getAccount(a.id)!;
        if (acc.switch_request) {
          journal(a.id, "MODEL_CHANGE", "Заявка на переход на аванс не оплачена до конца расчётного месяца — снята (вопрос №30), выставляется обычный счёт");
          run("UPDATE account SET switch_request=NULL WHERE id=?", a.id);
        }
        const r = billPostpaid(a.id);
        if (r.outcome === "billed") bills++;
      }
      // step 4b: 45 days on minimal access with the debt unpaid → the contract is closed (warnings 7, 3, 1 day before)
      if (nonPaymentClosure(a.id)) { closed++; continue; }
      // step 4: minimal access on due_date + GRACE
      const before = activeModeOrder(a.id);
      postpaidDunning(a.id);
      if (!before && activeModeOrder(a.id)) mins++;
      // step 6: reminders — 3 days before the due date and 3 days before minimal access
      for (const b of all<any>(`SELECT b.id, b.due_date, b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation x WHERE x.bill_id=b.id AND x.reversed_at IS NULL),0) AS rest FROM bill b WHERE b.account_id=?`, a.id)) {
        if (b.rest <= 0) continue;
        if (addDays(b.due_date, -SPEC.reminderDaysBefore) === today)
          notify(a.id, "due_reminder", `due:${b.id}`, `Напоминание: до ${b.due_date.slice(8, 10)}.${b.due_date.slice(5, 7)} оплатите ${fmt(b.rest)} по счёту ${b.id}`);
        if (addDays(restrictionDateOf(b.due_date), -SPEC.reminderDaysBefore) === today && modeOf(getAccount(a.id)!) === "FULL")
          notify(a.id, "due_reminder", `premin:${b.id}`, `Счёт ${b.id} не оплачен: через ${SPEC.reminderDaysBefore} дня — минимальный доступ (${SPEC.minAccessSpeedMbps} Мбит/с). Оплатите ${fmt(b.rest)}`);
      }
    } else {
      // step 3: prepaid debit attempt (+ its reminder)
      debits += prepaidMidnight(a.id).filter((x) => x.outcome === "debited").length;
    }
    // step 5: nightly recheck of modes, both models (decided 07.12)
    const acc = getAccount(a.id)!;
    if (acc.retry_target && !activeModeOrder(a.id)) {
      const need = acc.payment_type === "prepaid" ? prepaidNeededMode(a.id) : postpaidNeededMode(a.id);
      if (need !== modeOf(acc)) {
        journal(a.id, "ACCESS_MODE", `${MIDNIGHT}: режим ${modeOf(acc)}, по правилам нужен ${need} — новая серия заказов`);
        requestMode(a.id, need, "RETRY", `ночная перепроверка режимов: нужен ${need}`);
        rechecks++;
      } else {
        run("UPDATE account SET retry_target=NULL WHERE id=?", a.id);
        resolveAttention({ accountId: a.id, type: "MODE_ORDER_FAILED" }, "system", "условие перестало действовать");
      }
    }
    syncProductStatuses(a.id);
    syncAccount(a.id);
  }
  // step 7: dashboard figures of the day
  const minAccounts = Number(one<any>("SELECT COUNT(*) n FROM account WHERE status='OPEN' AND access_state='restricted'")?.n ?? 0);
  journal(null, "DAILY_JOB", `Задача ${MIDNIGHT} ${today}: счетов ${bills}, списаний ${debits}, заказов на мин. доступ ${mins}, новых серий ${rechecks}, договоров закрыто за неуплату ${closed}; ЛС на минимальном доступе ${minAccounts}`);
}

/** automatic termination for debt (Financial Hold, day N+1): the console setting postpaid_auto_close, else SPEC (env, default off).
 *  Business decision 13.12.2026: off until the business confirms the rule; the mechanism stays behind this switch. */
export function autoCloseOn(): boolean {
  const v = getSetting("postpaid_auto_close");
  return v === "on" ? true : v === "off" ? false : SPEC.postpaidAutoClose;
}
export function autoCloseView() {
  const log = all<any>("SELECT sim_time, text, actor FROM journal WHERE entry='SETTING' AND ref_id='postpaid_auto_close' ORDER BY id DESC LIMIT 20").map((r) => ({ at: r.sim_time, text: r.text, by: r.actor }));
  return { enabled: autoCloseOn(), source: getSetting("postpaid_auto_close") ? "console" : "env", afterDays: SPEC.postpaidCloseAfterMinDays, history: log };
}
/** switch automatic termination: administrator, with the basis and the number of the approving document (both required) */
export function setAutoClose(input: { enabled?: unknown; reason?: unknown; approvalRef?: unknown }, by: string) {
  const enabled = input?.enabled === true || input?.enabled === "on";
  const reason = String(input?.reason ?? "").trim(), approval = String(input?.approvalRef ?? "").trim();
  if (!reason || !approval) throw new TmfError(422, "Укажите основание и номер документа, которым бизнес утвердил правило", "Unprocessable Entity", "APPROVAL_REQUIRED");
  setSetting("postpaid_auto_close", enabled ? "on" : "off");
  journal(null, "SETTING", `Автоматическое расторжение за неуплату ${enabled ? "ВКЛЮЧЕНО" : "выключено"} (${by}): ${reason}; документ ${approval}`, { refType: "Setting", refId: "postpaid_auto_close" });
  return autoCloseView();
}

/** closes the contract for non-payment (TMF622 delete, terminationReason NON_PAYMENT); the debt stays for collection */
function closeForNonPayment(accountId: string, debt: number, by: "system" | "operator", note: string) {
  const acc = getAccount(accountId)!;
  journal(accountId, "TERMINATION", `${SPEC.postpaidCloseAfterMinDays} дн. минимального доступа (с ${acc.min_start}) без оплаты долга ${fmt(debt)} — ${note} (NON_PAYMENT); долг остаётся на лицевом счёте и передаётся во взыскание`);
  disconnect(accountId, { reason: "NON_PAYMENT", by });
  const left = balances(accountId).outstanding;
  if (left > 0) journal(accountId, "COLLECTION", `Долг ${fmt(left)} передан во взыскание (договор закрыт за неуплату)`, { book: "AR", amount: 0 });
  notify(accountId, "disconnected", `nonpay-closed:${accountId}`, `Договор закрыт: ${SPEC.postpaidCloseAfterMinDays} дней без оплаты долга. Долг ${fmt(left)} остаётся к оплате — счета и оплата доступны в приложении DALACOM`);
}

/** postpaid on minimal access since min_start (day 1) with an unpaid overdue bill. Day N+1 (N = POSTPAID_CLOSE_AFTER_MIN_DAYS):
 *  automatic termination on → closed at 00:00 (NON_PAYMENT); off (decision 13.12.2026) → an exception NONPAYMENT_REVIEW for a
 *  responsible employee; the contract stays on minimal access, the debt and its reminders stay. A payment that clears the overdue
 *  bills returns full access (postpaidReturn), min_start is reset, the count stops and the exception closes */
function nonPaymentClosure(accountId: string): boolean {
  const acc = getAccount(accountId)!;
  if (acc.status !== "OPEN" || acc.payment_type !== "postpaid" || modeOf(acc) !== "MIN" || !acc.min_start) return false;
  const debt = restrictableOverdue(accountId).amount;
  if (debt <= 0) return false;
  const today = clock.today(), auto = autoCloseOn();
  const closeOn = addDays(acc.min_start, SPEC.postpaidCloseAfterMinDays);
  if (today < closeOn) {
    const left = diffDays(today, closeOn);
    if ([7, 3, 1].includes(left))
      notify(accountId, "disconnected", `nonpay-warn:${acc.min_start}:${left}`, auto
        ? `Долг ${fmt(debt)} не оплачен ${SPEC.postpaidCloseAfterMinDays - left} дн. — через ${left} дн. (${closeOn.slice(8, 10)}.${closeOn.slice(5, 7)}) договор будет закрыт. Оплатите долг в приложении DALACOM, чтобы сохранить договор и вернуть скорость тарифа`
        : `Долг ${fmt(debt)} не оплачен ${SPEC.postpaidCloseAfterMinDays - left} дн., интернет работает на минимальной скорости. Оплатите долг в приложении DALACOM, чтобы вернуть скорость тарифа`);
    return false;
  }
  if (!auto) {
    const ref = `${accountId}:${acc.min_start}`;
    if (!one("SELECT 1 FROM attention_item WHERE type='NONPAYMENT_REVIEW' AND ref=?", ref))
      openAttention(accountId, "NONPAYMENT_REVIEW", ref, `${SPEC.postpaidCloseAfterMinDays} дн. минимального доступа (с ${acc.min_start}) без оплаты долга ${fmt(debt)}. Автоматическое расторжение выключено (решение 13.12.2026): подтвердите отключение или оставьте договор`);
    return false;
  }
  closeForNonPayment(accountId, debt, "system", "договор закрывается автоматически");
  return true;
}

/** the responsible employee's decision on NONPAYMENT_REVIEW: close (confirm the disconnection) or keep the contract on minimal access */
export function nonPaymentDecision(accountId: string, input: { decision?: unknown; reason?: unknown }, by: string) {
  const acc = getAccount(accountId);
  if (!acc) throw new TmfError(404, `Лицевой счёт ${accountId} не найден`, "Not Found", "NOT_FOUND");
  const item = one<any>("SELECT * FROM attention_item WHERE account_id=? AND type='NONPAYMENT_REVIEW' AND resolved_at IS NULL", accountId);
  if (!item) throw new TmfError(409, "Нет открытого исключения по неуплате: долг оплачен или срок ограниченного доступа не истёк", "Conflict", "NO_REVIEW");
  const decision = String(input?.decision ?? ""), reason = String(input?.reason ?? "").trim();
  if (!/^(close|keep)$/.test(decision)) throw new TmfError(422, "decision: close (подтвердить отключение) или keep (оставить договор)", "Unprocessable Entity", "INVALID_DECISION");
  if (!reason) throw new TmfError(422, "Укажите основание решения", "Unprocessable Entity", "REASON_REQUIRED");
  const debt = restrictableOverdue(accountId).amount;
  if (decision === "close") {
    if (debt <= 0 || modeOf(acc) !== "MIN") throw new TmfError(409, "Долг уже оплачен — отключать нельзя", "Conflict", "DEBT_PAID");
    closeForNonPayment(accountId, debt, "operator", `отключение подтвердил сотрудник ${by}: ${reason}`);
  } else journal(accountId, "ATTENTION", `Сотрудник ${by} оставил договор на минимальном доступе (долг ${fmt(debt)} сохраняется): ${reason}`, { refType: "AttentionItem", refId: item.id });
  resolveAttention({ accountId, type: "NONPAYMENT_REVIEW" }, by, decision === "close" ? `отключение подтверждено: ${reason}` : `договор оставлен: ${reason}`);
  return { accountId, attentionId: item.id, decision, debtMinor: debt, status: getAccount(accountId)!.status };
}

function job2359() {
  let n = 0;
  for (const a of openAccounts()) if (a.payment_type === "prepaid") n += prepaidRecheck(a.id).filter((x) => x.outcome === "rejected").length;
  if (n) journal(null, "DAILY_JOB", `Задача ${RECHECK} ${clock.today()}: заказов на минимальный доступ ${n}`);
}

