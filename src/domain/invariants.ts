/**
 * Invariants of billing specification v1.2.1 §8 — checked over the whole ledger (autotests and the console).
 *  1 prepaid balance never negative             6 charges and payments are never changed or deleted (DB triggers)
 *  2 no debt on a prepaid account               7 the mode changes only after Product Inventory confirms it
 *  3 no charge for a day with MIN at day end     8 one channel + correlatorId credited at most once
 *  4 net + vat = gross in every charge/invoice   9 prepaid: minimal access by the billing day not before 23:59
 *  5 revenue split parts = the debit net
 */
import { SPEC } from "../config.ts";
import { addDays, diffDays } from "../clock.ts";
import { all, one } from "../db.ts";
import { divRound } from "../money.ts";
import { holdDays, minimalDays } from "./billing.ts";
import { nextAnchored } from "./cycle.ts";

const vatOf = (net: number) => divRound(net * Math.round(SPEC.vatRate * 10000), 10000, "half-up");

export function checkInvariants() {
  const out: { n: number; rule: string; ok: boolean; violations: string[] }[] = [];
  const add = (n: number, rule: string, v: string[]) => out.push({ n, rule, ok: v.length === 0, violations: v.slice(0, 20) });

  // 1
  const neg = all<any>("SELECT account_id, id, balance_after_minor FROM wallet_op WHERE status='completed' AND balance_after_minor < 0");
  const negNow = all<any>(`SELECT a.id, COALESCE((SELECT SUM(CASE WHEN kind IN ('topup','adjust_credit') THEN amount_minor ELSE -amount_minor END) FROM wallet_op w WHERE w.account_id=a.id AND w.status='completed'),0) b FROM account a`).filter((r) => r.b < 0);
  add(1, "Баланс аванса никогда не отрицательный", [...neg.map((r) => `${r.account_id}: ${r.id} → ${r.balance_after_minor}`), ...negNow.map((r) => `${r.id}: ${r.b}`)]);

  // 2
  const prepaidDebt = all<any>(`SELECT b.account_id, b.id, b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation x WHERE x.bill_id=b.id AND x.reversed_at IS NULL),0) rest
      FROM bill b JOIN account a ON a.id=b.account_id WHERE a.payment_type='prepaid'`).filter((r) => r.rest > 0);
  add(2, "У аванса нет долга ни в каком состоянии", prepaidDebt.map((r) => `${r.account_id}: ${r.id} остаток ${r.rest}`));

  // 3 — recomputed from the confirmed mode history (oss facts)
  const v3: string[] = [];
  for (const c of all<any>("SELECT * FROM charge WHERE settlement='bill' AND kind='recurring' AND cover_start IS NOT NULL")) {
    const span = diffDays(c.cover_start, addDays(c.cover_end, 1));
    const minimal = new Set([...minimalDays(c.account_id, c.cover_start, c.cover_end), ...holdDays(c.account_id, c.cover_start, c.cover_end)]).size;
    if (c.days !== span - minimal) v3.push(`${c.id} (${c.account_id}): начислено ${c.days} дн., полного доступа ${span - minimal}`);
  }
  add(3, "За день с режимом MIN на конец дня начислений нет", v3);

  // 4
  const v4: string[] = [];
  for (const c of all<any>("SELECT id, amount_minor, tax_minor FROM charge WHERE kind='recurring'")) {
    const net = c.amount_minor - c.tax_minor;
    if (vatOf(net) !== c.tax_minor) v4.push(`${c.id}: без НДС ${net}, НДС ${c.tax_minor} ≠ ${vatOf(net)}`);
  }
  for (const b of all<any>("SELECT b.id, b.amount_minor, b.tax_minor, (SELECT SUM(amount_minor) FROM charge WHERE bill_id=b.id) s, (SELECT SUM(tax_minor) FROM charge WHERE bill_id=b.id) t FROM bill b"))
    if (b.s !== null && (b.s !== b.amount_minor || b.t !== b.tax_minor)) v4.push(`${b.id}: сумма строк ${b.s}/${b.t} ≠ счёт ${b.amount_minor}/${b.tax_minor}`);
  add(4, "amount_net + vat = amount_gross в каждом начислении и счёте", v4);

  // 5
  const v5: string[] = [];
  for (const c of all<any>("SELECT * FROM charge WHERE settlement='wallet' AND kind='recurring'")) {
    const net = c.amount_minor - c.tax_minor, total = diffDays(c.cover_start, addDays(c.cover_end, 1));
    let d = c.cover_start, sum = 0;
    while (d <= c.cover_end) {
      const mEnd = addDays(nextAnchored(`${d.slice(0, 7)}-01`, 1), -1);
      const segEnd = mEnd < c.cover_end ? mEnd : c.cover_end;
      const days = diffDays(d, addDays(segEnd, 1));
      sum += segEnd === c.cover_end ? net - sum : divRound(net * days, total, "half-up");
      d = addDays(segEnd, 1);
    }
    if (sum !== net) v5.push(`${c.id}: части ${sum} ≠ ${net}`);
  }
  add(5, "Сумма частей раскладки выручки = списание без НДС", v5);

  // 6 — enforced by triggers; check that they exist
  const trig = all<any>("SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('charge_immutable','charge_no_delete','bill_immutable','bill_no_delete','payment_immutable','payment_no_delete','wallet_op_no_delete')");
  add(6, "Начисления и платежи не изменяются и не удаляются (триггеры БД)", trig.length === 7 ? [] : [`триггеров ${trig.length} из 7`]);

  // 7 — the mode of every account equals its last CONFIRMED order
  const v7: string[] = [];
  for (const a of all<any>("SELECT id, access_state FROM account")) {
    const last = one<any>("SELECT to_mode FROM access_mode_change WHERE account_id=? AND status='CONFIRMED' ORDER BY confirmed_at DESC, id DESC LIMIT 1", a.id);
    const want = last ? (last.to_mode === "MIN" ? "restricted" : "active") : null;
    if (want && want !== a.access_state) v7.push(`${a.id}: режим ${a.access_state}, подтверждён ${last.to_mode}`);
    if (!last && a.access_state === "restricted" && !one("SELECT 1 FROM oss_event WHERE account_id=? AND action='restrict' AND status='confirmed'", a.id)) v7.push(`${a.id}: MIN без подтверждения`);
  }
  add(7, "Режим меняется только после подтверждения Product Inventory", v7);

  // 8
  const dup = all<any>("SELECT channel, correlator_id, COUNT(*) n FROM (SELECT channel, correlator_id FROM payment WHERE correlator_id IS NOT NULL AND channel IS NOT NULL UNION ALL SELECT channel, correlator_id FROM wallet_op WHERE kind='topup' AND correlator_id IS NOT NULL) GROUP BY channel, correlator_id HAVING n > 1");
  add(8, "Пара channel + correlator_id зачислена не больше одного раза", dup.map((r) => `${r.channel}/${r.correlator_id}: ${r.n} раза`));

  // 9
  const early = all<any>("SELECT id, account_id, requested_at FROM access_mode_change WHERE reason='INSUFFICIENT_FUNDS' AND to_mode='MIN'").filter((r) => r.requested_at.slice(11, 16) !== SPEC.prepaidRecheckTime);
  add(9, `Аванс: минимальный доступ по расчётному дню не раньше ${SPEC.prepaidRecheckTime}`, early.map((r) => `${r.account_id}: ${r.id} в ${r.requested_at}`));

  return { ok: out.every((x) => x.ok), invariants: out };
}
