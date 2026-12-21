/**
 * Subscriber notifications as TMF681 CommunicationMessage (Communication Management API v4).
 * Billing decides WHAT to tell the subscriber and WHEN (bill issued, payment due soon, access restricted/restored,
 * low prepaid balance, payment received, service activated, order accepted); the delivery channel (SMS gateway,
 * push to the DALACOM app) belongs to the Communication component — here the message is recorded as sent.
 * One message per business fact: a dedup key makes repeated ticks and replays harmless.
 * Call inside tx().
 */
import { addDays, clock } from "../clock.ts";
import { all, one, run, seqId } from "../db.ts";
import { repo } from "../engine/repo.ts";
import { fmt } from "../money.ts";
import { availableBalance, getAccount, getCustomer, productsOf } from "./accounts.ts";
import { productPriceOn } from "./catalog.ts";
import { C, journal } from "./common.ts";

const env = process.env;
export const NOTIFY = {
  /** reminder this many days before the due date of an unpaid bill */
  reminderDays: Number(env.REMINDER_DAYS ?? 3),
  /** prepaid: warn this many days before the next monthly debit when the balance will not cover it */
  lowBalanceDays: Number(env.LOW_BALANCE_DAYS ?? 5),
};

export type NotifyKind = "order_accepted" | "activated" | "bill_issued" | "due_reminder" | "restricted" | "restored" | "payment_received" | "topup" | "low_balance" | "autopay" | "wifi_changed" | "support_reply" | "hold" | "disconnected" | "takeover" | "outage" | "outage_over" | "prepay_request" | "price_change";

export const KIND_RU: Record<NotifyKind, string> = {
  order_accepted: "Заказ принят", wifi_changed: "Пароль Wi-Fi изменён", activated: "Интернет работает!", bill_issued: "Новый счёт", due_reminder: "Напоминание об оплате",
  restricted: "Доступ ограничен", restored: "Доступ восстановлен", payment_received: "Платёж получен", topup: "Баланс пополнен",
  low_balance: "Пополните баланс", autopay: "Автоплатёж", support_reply: "Ответ поддержки", hold: "Hold", disconnected: "Интернет отключён", takeover: "Смена жильца", outage: "Авария на линии", outage_over: "Связь восстановлена", prepay_request: "Счёт на предоплату", price_change: "Изменение абонентской платы",
};

/** record a message for the account's customer; returns the message id or undefined when it was already sent */
export function notify(accountId: string, kind: NotifyKind, dedupKey: string, content: string, opts: { subject?: string; priority?: "high" | "normal" } = {}): string | undefined {
  if (one("SELECT 1 FROM notification WHERE dedup_key=?", dedupKey)) return;
  const acc = getAccount(accountId);
  if (!acc) return;
  const cust = getCustomer(acc.customer_id)!;
  const id = seqId("MSG");
  run("INSERT INTO notification (id, dedup_key, account_id, kind, created) VALUES (?,?,?,?,?)", id, dedupKey, accountId, kind, clock.nowIso());
  const now = clock.nowUtc();
  const subject = opts.subject ?? KIND_RU[kind];
  repo.upsert(C.message[0], C.message[1], {
    id, subject, content, description: `${KIND_RU[kind]} · ${accountId}`,
    messageType: cust.phone ? "SMS" : "email", priority: opts.priority ?? (kind === "restricted" || kind === "due_reminder" || kind === "outage" ? "high" : "normal"),
    scheduledSendTime: now, sendTime: now, sendTimeComplete: now, tryTimes: 1, logFlag: true, state: "completed",
    receiver: [{
      id: cust.id, name: cust.name, ...(cust.phone ? { phoneNumber: cust.phone } : {}), ...(cust.email ? { email: cust.email } : {}), appUserId: accountId,
      party: { id: cust.id, name: cust.name, role: "customer", "@referredType": cust.kind === "organization" ? "Organization" : "Individual" },
    }],
    sender: { id: "DALACOM-BILLING", name: "DALACOM", phoneNumber: "7799" },
    characteristic: [
      { name: "billingAccount", value: accountId, valueType: "string" },
      { name: "notificationKind", value: kind, valueType: "string" },
      { name: "dedupKey", value: dedupKey, valueType: "string" },
    ],
    "@type": "CommunicationMessage",
  });
  journal(accountId, "NOTIFICATION", `Уведомление ${id} (${cust.phone ? "SMS " + cust.phone : "e-mail"}): ${subject} — ${content}`, { refType: "CommunicationMessage", refId: id });
  return id;
}

export function messagesOf(accountId: string) {
  return repo.list(C.message[0], C.message[1], (m) => m.characteristic?.some((c: any) => c.name === "billingAccount" && c.value === accountId)).reverse();
}

/** daily: reminders before the due date (TMFS005: the bill cycle defines the reminder dates) and low prepaid balance */
/** prepaid: monthly fees that will be debited on the 1st of the next month */
export function nextDebitOf(accountId: string, firstOfNext: string): number {
  return productsOf(accountId).filter((p) => p.startDate && !["terminated", "cancelled"].includes(p.status) && (!p.terminationDate || p.terminationDate.slice(0, 10) > firstOfNext))
    .reduce((a, p) => a + (productPriceOn(p, p.productOffering.id, firstOfNext)?.amountMinor ?? 0), 0);
}

export function notifyTick() {
  const today = clock.today();
  const bills = all<any>(`SELECT b.id, b.account_id, b.due_date, b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation a WHERE a.bill_id=b.id AND a.reversed_at IS NULL),0) AS outstanding
                          FROM bill b WHERE b.due_date >= ? AND b.due_date <= ?`, today, addDays(today, NOTIFY.reminderDays));
  for (const b of bills) {
    if (b.outstanding <= 0) continue;
    notify(b.account_id, "due_reminder", `due:${b.id}`, `Счёт ${b.id}: к оплате ${fmt(b.outstanding)} до ${b.due_date}. Оплатить можно в приложении DALACOM или через Kaspi.`);
  }
  const nextFirst = (() => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })();
  if (addDays(today, NOTIFY.lowBalanceDays) < nextFirst) return;
  for (const a of all<any>("SELECT id FROM account WHERE payment_type='prepaid' AND access_state='active'")) {
    const need = nextDebitOf(a.id, nextFirst);
    const bal = availableBalance(a.id);
    if (need > 0 && bal < need) notify(a.id, "low_balance", `low:${a.id}:${nextFirst.slice(0, 7)}`, `${nextFirst}: спишется абонплата ${fmt(need)}, на балансе ${fmt(bal)}. Пополните на ${fmt(need - bal)}, чтобы скорость не снизилась.`);
  }
}

