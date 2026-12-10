/**
 * "I paid — why doesn't my internet work?" Three separate facts:
 *   1. did the money arrive (payment / top-up)?
 *   2. did it cover the debt that caused the restriction (overdue past grace / the period debit)?
 *   3. did OSS confirm the restoration (decision ≠ fact)?
 * Plus a plain explanation of any charge line.
 */
import { DUNNING, OSS } from "../config.ts";
import { addDays, clock } from "../clock.ts";
import { all, one } from "../db.ts";
import { TmfError } from "../engine/errors.ts";
import { fmt } from "../money.ts";
import { balances, getAccount, getCustomer, mustAccount, productsOf, walletBalance, charOf } from "./accounts.ts";
import { confirmedAccess, ossDoc, restrictableOverdue, restrictionDateOf } from "./access.ts";
import { monthlyNeed } from "./cycle.ts";

type Step = { key: string; title: string; state: "ok" | "wait" | "fail" | "none"; text: string; ref?: string };

export function explainAccess(accountId: string) {
  const acc = mustAccount(accountId, 404);
  const cust = getCustomer(acc.customer_id)!;
  const fact = confirmedAccess(acc.id);
  const lastCmd = one<any>("SELECT id FROM oss_event WHERE account_id=? AND action IN ('restrict','restore') ORDER BY created DESC, id DESC LIMIT 1", acc.id);
  const cmd = lastCmd ? ossDoc(lastCmd.id) : undefined;
  const lastRestrict = one<any>("SELECT * FROM oss_event WHERE account_id=? AND action='restrict' ORDER BY created DESC LIMIT 1", acc.id);
  const since = lastRestrict?.effective_at ?? "0000";
  const steps: Step[] = [];

  if (acc.payment_type === "postpaid") {
    const pay = one<any>("SELECT * FROM payment WHERE account_id=? AND status='succeeded' AND payment_date >= ? ORDER BY payment_date DESC LIMIT 1", acc.id, since)
      ?? one<any>("SELECT * FROM payment WHERE account_id=? AND status='succeeded' ORDER BY payment_date DESC LIMIT 1", acc.id);
    const rev = one<any>("SELECT * FROM payment WHERE account_id=? AND status='reversed' ORDER BY reversed_at DESC LIMIT 1", acc.id);
    steps.push(pay
      ? { key: "money", title: "Платёж поступил", state: "ok", ref: pay.id, text: `${pay.id} на ${fmt(pay.amount_minor)} — ${pay.payment_date.slice(0, 16).replace("T", " ")}${pay.correlator_id ? `, банк: ${pay.correlator_id}` : ""}${rev ? `. Внимание: платёж ${rev.id} сторнирован банком (${rev.reversal_reason})` : ""}` }
      : { key: "money", title: "Платёж поступил", state: lastRestrict ? "fail" : "none", text: lastRestrict ? "После ограничения платежей не поступало" : "Платежей нет" });
    const r = restrictableOverdue(acc.id);
    const b = balances(acc.id);
    const blocking = r.amount > 0 && r.amount >= Math.max(1, DUNNING.minRestrictDebtMinor);
    steps.push(blocking
      ? { key: "debt", title: "Долг погашен", state: "fail", ref: r.oldest.id, text: `Не погашено ${fmt(r.amount)} просроченной задолженности: счёт ${r.oldest.id}, срок ${r.oldest.due_date}, минимальный доступ с ${restrictionDateOf(r.oldest.due_date)}. Для восстановления нужно оплатить ${fmt(r.amount)}` }
      : { key: "debt", title: "Долг погашен", state: "ok", text: `Просроченной задолженности нет${b.outstanding ? `; к оплате ${fmt(b.outstanding)} по счетам, срок которых ещё не наступил — на доступ не влияет` : ""}${b.overdue && !blocking ? ` (просрочено ${fmt(b.overdue)}, но ниже порога или в льготном периоде)` : ""}` });
  } else {
    const top = one<any>("SELECT * FROM wallet_op WHERE account_id=? AND kind='topup' AND status='completed' ORDER BY sim_created DESC LIMIT 1", acc.id);
    steps.push(top
      ? { key: "money", title: "Пополнение поступило", state: "ok", ref: top.id, text: `${top.id}: +${fmt(top.amount_minor)} — ${top.sim_created.slice(0, 16).replace("T", " ")}; баланс сейчас ${fmt(walletBalance(acc.id))}` }
      : { key: "money", title: "Пополнение поступило", state: acc.access_state === "restricted" ? "fail" : "none", text: "Пополнений нет" });
    // blueprint №6–8: the last billing day — debited (full month ahead) or not (minimal access, no debt)
    const last = one<any>("SELECT * FROM wallet_op WHERE account_id=? AND kind='period_debit' ORDER BY sim_created DESC, id DESC LIMIT 1", acc.id);
    const need = monthlyNeed(acc.id);
    const bal = walletBalance(acc.id);
    steps.push(!last
      ? { key: "debt", title: "Абонплата на месяц вперёд", state: "none", text: "Расчётный день ещё не наступал" }
      : last.status === "completed" && acc.access_state === "active"
        ? { key: "debt", title: `Расчётный день ${last.period}: месяц оплачен`, state: "ok", ref: last.id, text: `${last.id}: −${fmt(last.amount_minor)} на месяц вперёд, остаток ${fmt(last.balance_after_minor)}` }
        : { key: "debt", title: "Баланса хватает на месяц", state: "fail", ref: last.id, text: `Абонплата ${fmt(need)}, на балансе ${fmt(bal)}: до полного доступа не хватает ${fmt(Math.max(0, need - bal))}. Долга нет — дни минимального доступа бесплатны` });
  }

  // what was sent, in the words of the channel: TMF641 orders carry accessMode / speedProfile, the other channels a command and profile
  const what = (c: any) => c.channel === "tmf" ? (c.action === "restrict" ? "restriction, accessMode=limited" : c.action === "restore" ? "restoration, accessMode=full" : `profileChange, speedProfile=${c.profile}`) : `${c.command}${c.profile ? ` → ${c.profile}` : ""}`;
  if (!cmd) steps.push({ key: "oss", title: "OSS подтвердила", state: acc.access_state === "restricted" ? "wait" : "none", text: "Команд OSS не было — доступ не менялся" });
  else if (cmd.status === "confirmed") steps.push({ key: "oss", title: cmd.action === "restore" ? "OSS вернула полный доступ" : "OSS включила минимальный доступ", state: cmd.action === "restore" ? "ok" : "fail", ref: cmd.id, text: `${cmd.id} (${cmd.channel === "tech" ? "техучёт DALACOM" : cmd.channel === "tmf" ? "OSS DALACOM, TMF641" : "симулятор OSS"}, ${what(cmd)}) — ${cmd.confirmedAt?.slice(0, 16).replace("T", " ")}: ${cmd.ossResponse}` });
  else if (cmd.status === "sent") steps.push({ key: "oss", title: cmd.action === "restore" ? "OSS вернула полный доступ" : "OSS включила минимальный доступ", state: "wait", ref: cmd.id, text: `${cmd.id}: команда ${what(cmd)} отправлена в ${cmd.channel === "tech" ? "техучёт" : cmd.channel === "tmf" ? "OSS (TMF641)" : "OSS"}, ждём подтверждения${cmd.attempts ? ` (попытка ${cmd.attempts + 1}; ошибка: ${cmd.lastError})` : ""}` });
  else steps.push({ key: "oss", title: "OSS подтвердила", state: "fail", ref: cmd.id, text: `${cmd.id}: OSS вернула ошибку после ${cmd.attempts} попыток — ${cmd.lastError}. Нужна ручная проверка («Повторить»)` });

  const decision = acc.access_state;
  const verdict =
    decision === "active" && fact.state === "active" ? "Доступ открыт: решение биллинга и состояние в OSS совпадают."
    : decision === "active" && fact.state === "restricted" ? "Биллинг уже разрешил доступ, но OSS ещё не подтвердила восстановление — смотрите шаг 3."
    : decision === "restricted" && fact.state === "active" ? "Биллинг принял решение о минимальном доступе (заказ TMF622 modify); OSS ещё не применила его."
    : acc.payment_type === "prepaid" ? "Минимальный доступ (1 Мбит/с + белый список: приложение DALACOM, Kaspi, банки, eGov): на балансе не хватает на месяц абонплаты. Пополните — спишется месяц вперёд, полный доступ вернётся, расчётный день станет датой пополнения. Долга нет."
    : `Минимальный доступ (1 Мбит/с + белый список) за просроченный счёт. ${steps[1].state === "fail" ? steps[1].text : ""} Дни минимального доступа не начисляются; полный доступ — после полного погашения просрочки.`;
  return {
    account: acc.id, customer: cust.name, paymentType: acc.payment_type,
    decision: { state: decision, reason: acc.access_reason, since: acc.access_since },
    fact: { state: fact.state, confirmedAt: fact.at, command: fact.commandId },
    steps, verdict, lastCommand: cmd ?? null,
    products: productsOf(acc.id).map((p) => ({ id: p.id, name: p.name, status: p.status, profile: charOf(p, "accessProfile"), techOrderId: charOf(p, "techOrderId") ?? null })),
  };
}

export function explainCharge(chargeId: string) {
  const c = one<any>("SELECT * FROM charge WHERE id=?", chargeId);
  if (!c) throw new TmfError(404, `Начисление ${chargeId} не найдено`, "Not Found", "CHARGE_NOT_FOUND");
  const kind: Record<string, string> = { recurring: "абонентская плата", onetime: "разовая плата", discount: "скидка по акции", adjustment: "корректировка" };
  const adj = all<any>("SELECT id, amount_minor, reason FROM charge WHERE adjusts_charge_id=?", chargeId);
  const bill = c.bill_id ? one<any>("SELECT id, bill_date, due_date, state FROM bill WHERE id=?", c.bill_id) : undefined;
  const lines = [
    `${chargeId} — ${kind[c.kind]} «${c.offering_name ?? ""}»${c.cover_start ? ` за ${c.cover_start} — ${c.cover_end}` : ""}: ${fmt(c.amount_minor)} (в т.ч. НДС ${fmt(c.tax_minor)}, ставка ${c.tax_rate_bp / 100}%).`,
    c.formula ? `Расчёт: ${c.formula}.` : "",
    c.price_version ? `Цена взята из версии ${c.price_version} (${c.pop_id}) — ${fmt(c.unit_price_minor)}/мес; более поздние изменения цены на эту строку не влияют.` : "",
    c.adjusts_charge_id ? `Корректирует ${c.adjusts_charge_id}. Причина: «${c.reason}».` : "",
    adj.length ? `Корректировки: ${adj.map((a) => `${a.id} ${fmt(a.amount_minor)} («${a.reason}»)`).join("; ")}.` : "",
    bill ? `Входит в счёт ${bill.id} от ${bill.bill_date}, срок оплаты ${bill.due_date}.` : c.settlement === "wallet" ? "Списано с предоплатного баланса." : c.settlement === "credit_note" ? "Кредит-нота: зачтена в оплату счёта." : "Ещё не выставлено — войдёт в следующий счёт.",
  ].filter(Boolean);
  return { charge: c, text: lines.join(" "), adjustments: adj };
}

export function explainBill(billId: string) {
  const b = one<any>("SELECT * FROM bill WHERE id=?", billId);
  if (!b) throw new TmfError(404, `Счёт ${billId} не найден`, "Not Found", "BILL_NOT_FOUND");
  const lines = all<any>("SELECT id FROM charge WHERE bill_id=? ORDER BY period, cover_start, kind", billId).map((l) => explainCharge(l.id).text);
  const paid = all<any>("SELECT * FROM allocation WHERE bill_id=? AND reversed_at IS NULL ORDER BY id", billId);
  const sum = paid.reduce((a, x) => a + x.amount_minor, 0);
  const acc = getAccount(b.account_id)!;
  return {
    bill: b, account: acc.id,
    text: `Счёт ${billId} (${acc.id}) за ${b.period_start} — ${b.period_end}: ${fmt(b.amount_minor)}, оплатить до ${b.due_date} 23:59. Оплачено ${fmt(sum)}${paid.length ? ` (${paid.map((p) => `${p.source_id} ${fmt(p.amount_minor)}`).join(", ")})` : ""}, остаток ${fmt(b.amount_minor - sum)}.${b.amount_minor - sum > 0 && addDays(b.due_date, 0) < clock.today() ? " Счёт просрочен." : ""}`,
    lines,
  };
}
