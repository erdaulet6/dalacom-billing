/**
 * Management dashboard (руководитель): the business in one screen, read from the billing ledger.
 *   revenue      = charges of the period (TMF678 AppliedCustomerBillingRate, postpaid and prepaid alike, VAT incl.)
 *   collected    = money received in the month: TMF676 payments + TMF654 wallet top-ups
 *   collection % = collected / revenue
 *   base         = TMF637 products by status; new connections by start date
 *   receivables  = open bills by days past due (aging)
 * Money in minor units (tiyn); months are business-calendar periods (YYYY-MM).
 */
import { clock, periodOf, prevPeriod, periodStart, periodEnd } from "../clock.ts";
import { all, one } from "../db.ts";
import { repo } from "../engine/repo.ts";
import { balances } from "./accounts.ts";
import { C } from "./common.ts";
import { RS, sharesView } from "./revshare.ts";

const num = (sql: string, ...p: any[]) => Number(one<any>(sql, ...p)?.s ?? 0);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function dashboard(monthsBack = 6) {
  const today = clock.today();
  const current = periodOf(today);
  const periods: string[] = [current];
  while (periods.length < monthsBack) periods.unshift(prevPeriod(periods[0]));

  const products = repo.list(C.product[0], C.product[1]);
  const startOf = (p: any) => String(p.startDate ?? p.creationDate ?? "").slice(0, 10);

  const months = periods.map((p) => {
    const s = periodStart(p), e = periodEnd(p);
    const revenue = num("SELECT COALESCE(SUM(amount_minor),0) s FROM charge WHERE period=? AND settlement IN ('bill','wallet')", p);
    const payments = num("SELECT COALESCE(SUM(amount_minor),0) s FROM payment WHERE status='succeeded' AND substr(payment_date,1,10) BETWEEN ? AND ?", s, e);
    const topups = num("SELECT COALESCE(SUM(amount_minor),0) s FROM wallet_op WHERE kind='topup' AND status='completed' AND substr(sim_created,1,10) BETWEEN ? AND ?", s, e);
    const active = products.filter((x) => startOf(x) && startOf(x) <= e && !["pendingActive", "cancelled", "aborted"].includes(x.status) && !(x.terminationDate && String(x.terminationDate).slice(0, 10) < s)).length;
    const added = products.filter((x) => { const d = startOf(x); return d >= s && d <= e && x.status !== "pendingActive"; }).length;
    const ended = products.filter((x) => { const d = String(x.terminationDate ?? "").slice(0, 10); return d && d >= s && d <= e; }).length;
    // still unpaid of this period's bills (prepaid charges are settled from the wallet, so they are collected by definition)
    const open = num(`SELECT COALESCE(SUM(b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation x WHERE x.bill_id=b.id AND x.reversed_at IS NULL),0)),0) s FROM bill b WHERE b.period=?`, p);
    const notDue = num(`SELECT COALESCE(SUM(b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation x WHERE x.bill_id=b.id AND x.reversed_at IS NULL),0)),0) s FROM bill b WHERE b.period=? AND b.due_date >= ?`, p, today);
    return { period: p, partial: p === current, notDue, revenue, received: payments + topups, payments, topups, open, collectionRate: revenue ? Math.max(0, revenue - open) / revenue : null, active, added, ended };
  });

  // the headline compares the last CLOSED month with the one before (the current month is still running)
  const cur = months[months.length - 2], prev = months[months.length - 3], now = months[months.length - 1];

  // receivables and the base today
  const accs = all<any>("SELECT * FROM account");
  const aging = { current: 0, d1_15: 0, d16_30: 0, d30p: 0 };
  let outstanding = 0, overdue = 0, overdueAccounts = 0, wallet = 0, restricted = 0;
  const debtors: { id: string; overdue: number; days: number }[] = [];
  for (const a of accs) {
    const b = balances(a.id, today);
    outstanding += b.outstanding; overdue += b.overdue;
    if (a.payment_type === "prepaid") wallet += b.wallet;
    if (a.access_state === "restricted") restricted++;
    if (b.overdue > 0) overdueAccounts++;
    let worst = 0;
    for (const bill of all<any>(`SELECT b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation x WHERE x.bill_id=b.id AND x.reversed_at IS NULL),0) AS open, b.due_date FROM bill b WHERE b.account_id=?`, a.id)) {
      const open = Number(bill.open);
      if (open <= 0) continue;
      const late = daysBetween(bill.due_date, today);
      if (late <= 0) aging.current += open; else if (late <= 15) aging.d1_15 += open; else if (late <= 30) aging.d16_30 += open; else aging.d30p += open;
      worst = Math.max(worst, late);
    }
    if (b.overdue > 0) debtors.push({ id: a.id, overdue: b.overdue, days: worst });
  }

  // tariff mix of the current period's revenue
  const tariffs = all<any>("SELECT COALESCE(offering_name,'Прочее') name, SUM(amount_minor) revenue, COUNT(DISTINCT product_id) products FROM charge WHERE period=? AND settlement IN ('bill','wallet') GROUP BY offering_name ORDER BY revenue DESC", cur.period)
    .map((t) => ({ name: t.name, revenue: Number(t.revenue), products: Number(t.products) }));

  // the same tariff mix for every month of the chart: the month picker of the dashboard switches between them without another request
  const tariffsByPeriod = Object.fromEntries(periods.map((p) => [p, all<any>("SELECT COALESCE(offering_name,'Прочее') name, SUM(amount_minor) revenue, COUNT(DISTINCT product_id) products FROM charge WHERE period=? AND settlement IN ('bill','wallet') GROUP BY offering_name ORDER BY revenue DESC", p)
    .map((t) => ({ name: t.name, revenue: Number(t.revenue), products: Number(t.products) }))]));
  const activeNow = products.filter((x) => x.status === "active").length;
  const shares = sharesView();
  return {
    today, period: cur.period, previous: prev?.period ?? null, running: now, months,
    kpi: {
      revenue: cur.revenue, revenuePrev: prev?.revenue ?? 0,
      received: cur.received, receivedPrev: prev?.received ?? 0,
      collectionRate: cur.collectionRate, collectionRatePrev: prev?.collectionRate ?? null, notDue: cur.notDue,
      subscribers: activeNow, added: cur.added, addedPrev: prev?.added ?? 0, ended: cur.ended,
      arpu: cur.active ? Math.round(cur.revenue / cur.active) : 0,
      arpuPrev: prev?.active ? Math.round(prev.revenue / prev.active) : 0,
      outstanding, overdue, overdueAccounts, prepaidBalance: wallet, restricted, accounts: accs.length,
      prepaid: accs.filter((a) => a.payment_type === "prepaid").length, postpaid: accs.filter((a) => a.payment_type === "postpaid").length,
    },
    aging, tariffs, tariffsByPeriod,
    debtors: debtors.sort((a, b) => b.overdue - a.overdue).slice(0, 5),
    decisions: {
      payoutsToApprove: repo.list(RS.report[0], RS.report[1]).filter((r: any) => (r.partyRevSharingReportItem ?? []).some((i: any) => i.status === "draft")).length,
      installerAccrued: Math.round(shares.filter((x) => x.status === "accrued").reduce((a, x) => a + x.amount, 0) * 100),
      unidentifiedPayments: num("SELECT COUNT(*) s FROM unidentified_payment WHERE status='queued'"),
      ossFailed: num("SELECT COUNT(*) s FROM oss_event WHERE status='failed'"),
      ossPending: num("SELECT COUNT(*) s FROM oss_event WHERE status='sent'"),
      ordersOpen: repo.list(C.order[0], C.order[1], (o: any) => o.state === "inProgress").length,
    },
  };
}
