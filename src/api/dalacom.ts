/**
 * Internal project operations (not part of any TMF API), under /dalacom/v1.
 * Writes run in the same serialized transaction as the TMF endpoints and accept an Idempotency-Key header.
 */
import { codeState, memoryMb, previousRun, RELEASE, STARTED } from "../release.ts";
import { internetOfferings, optionTargets } from "../domain/promoAdmin.ts";
import { offering as offeringOf } from "../domain/catalog.ts";
import { candidates, createPriceChange, noticeDays, priceChangesOf, setNoticeDays } from "../domain/priceChange.ts";
const optUse = (id: string, n: string) => (offeringOf(id)?.prodSpecCharValueUse ?? []).find((u: any) => u.name === n)?.productSpecCharacteristicValue?.[0]?.value;
const optMax = (id: string) => Number(optUse(id, "maxQuantity") ?? 1), optMode = (id: string) => String(optUse(id, "fulfilmentMode") ?? "none");
const inBundleList = () => internetOfferings().map((o) => o.id).filter((id) => !!offeringOf("PO-BNDL-CONV")?.bundledProductOffering?.some((b: any) => b.id === id));
import { dashboard } from "../domain/dashboard.ts";
import { ossSession, ossSignIn, ossSignOut } from "../techProxy.ts";
import express, { type Request, type Response } from "express";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ACCESS, BILLING, PRODUCTION, PUBLIC_URL, ROOT, OSS_SIM_DELAY_MS, INTERNAL_BASE, DUNNING, OSS, ADJUSTMENT_APPROVAL_MINOR, SPEC } from "../config.ts";
import { actor } from "../actor.ts";
import { seesDrafts } from "../gate.ts";
import { publicOffering } from "../domain/offeringLifecycle.ts";
import { explainAccess, explainBill, explainCharge } from "../domain/explain.ts";
import { demoStatement, importStatement, markPosted, relinkPayment, reversePayment, statements, statementView } from "../domain/reconcile.ts";
import { generateLoad } from "../domain/load.ts";
import { techHealth, techState } from "../domain/tech.ts";
import { tmfState } from "../domain/tmfoss.ts";
import { changePassword, createStaff, importStaff, login, logout, me, removeStaff, resetStaffPassword, staffList, staffOptions, rightsMatrix, updateStaff } from "../domain/staff.ts";
import { appSessionByToken, closeAppSession, openAppSession, phoneDigits } from "../appAuth.ts";
import { identityRoutes, signInByOtp } from "./identityRoutes.ts";
import { customersOfIdentity, identityById, identityView } from "../domain/identity.ts";
import { nationalOf, toE164Kz } from "../domain/phone.ts";
import { closePeriod, dueDateOf, planLines, postCycleOf, runView, startBillingRun } from "../domain/billing.ts";
import { assignUnidentified } from "../domain/hooks.ts";
import { cycleOf, liveProducts, monthlyNeed, monthlyOf, prepaidRevenue, prepaidTariffChange, promoState, upgradeFromFree } from "../domain/cycle.ts";
import { checkInvariants } from "../domain/invariants.ts";
import { answerTakeover, cancelDisconnect, cancelTakeover, disconnect, endHold, extendHold, holdView, openTakeover, paidUntil, plannedDisconnect, requestTakeover, resolveTakeoverDispute, startHold, takeoverForOld, takeoverOf, takeoverView } from "../domain/hold.ts";
import { changePaymentModel, debtByIin, logServiceProblem, longMinimalAccess, switchQuote, terminateAccount } from "../domain/lifecycle.ts";
import { ossPause, processOss, retryCommand, simulator, confirmedAccess, syncToTech } from "../domain/access.ts";
import { pay } from "../domain/service.ts";
import { clock, isPeriod, periodOf, prevPeriod, periodStart, periodEnd, addDays, localDate } from "../clock.ts";
import { all, one, tx } from "../db.ts";
import { outageAtAddress, outageOfAccount } from "../domain/outage.ts";
import { bus, recentEvents } from "../engine/events.ts";
import { idemCheck, idemStore } from "../engine/idempotency.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { loadSpecs } from "../engine/specs.ts";
import { traffic } from "../engine/router.ts";
import { fmt } from "../money.ts";
import { balances, billsOf, changeTariff, connectTariff, getAccount, getCustomer, lastChargedDate, mustAccount, productsOf, walletBalance } from "../domain/accounts.ts";
import { ossDoc, tick } from "../domain/access.ts";
import { runDailyJobs, resetJobsMark, jobsMark, autoCloseView, setAutoClose, nonPaymentDecision } from "../domain/jobs.ts";
import { attentionList, resolveAttention } from "../domain/attention.ts";
import { chargeDoc } from "../domain/billing.ts";
import { consumeOtp, otpRow, sendOtp, verifyOtp } from "../domain/otp.ts";
import { addPriceVersion, contractOf, mustOffering, offering, priceOn, productPriceOn, profileOf, tariffsView } from "../domain/catalog.ts";
import { helperQuote } from "../domain/quote.ts";
import { C, journal } from "../domain/common.ts";
import { createAccount } from "../domain/service.ts";
import { seedDemo, seedEmpty, seedStand } from "../domain/seed.ts";
import { linkedProducts, orderTracker, ordersOf, WO_STAGES } from "../domain/orders.ts";
import { serviceStatus } from "../domain/status.ts";
import { algorithmsView, installersSummary, MODEL_ID, RS, sharesView } from "../domain/revshare.ts";
import { attachOnt, cantFixWO, CHECKLIST, checklistOf, declineWO, installerOfWO, isTechMirror, markChecklist, productOfWO, rejectedOf, setFieldStage, setTestFailsFirst, stageOf, startServiceTest, SYSTEM_CHECK, testFailsFirst, testView, workOrderOfProduct, workOrders } from "../domain/workorders.ts";
import { notify } from "../domain/notify.ts";
import { AVAILABILITY, customerView, installers, installerView, setAvailability, worksOn } from "../domain/parties.ts";
import { allAddresses, flatsOf, ontBySerial, ontSerialOf } from "../domain/coverage.ts";
import { AP, slotLabel } from "../domain/appointments.ts";
import { messagesOf } from "../domain/notify.ts";
import { autopayMethod, methodsOf } from "../domain/paymethods.ts";
import { accountEvents, insideView } from "../domain/inside.ts";
import { showroomRoutes } from "./showroomRoutes.ts";
import { houseCard } from "../domain/housecard.ts";
import { bookFixVisit, fileDir, installerAct, installerDay, installerAvailability, installerDemoIssue, installerMaterials, installerShift, installerUto, installerUtoAccept, installerUtoReject, installerUtoReturn, saveFile, visitRequestOfAccount, wfmInfo, wfmTech, wfmView } from "../domain/wfmTech.ts";
import { demoInstallSms, sendInstallCode, verifyInstallCode } from "../domain/installCode.ts";
import { charOf, setChars } from "../domain/accounts.ts";

const h = (fn: (req: Request, res: Response) => any) => async (req: Request, res: Response, next: any) => {
  try { const out = await fn(req, res); if (!res.headersSent) res.json(out); } catch (e) { next(e); }
};

/** POST with idempotency: same key + same body -> stored response */
const write = (scope: string, fn: (req: Request) => any) => h(async (req, res) => {
  const key = req.header("Idempotency-Key") ?? undefined;
  const body = { params: req.params, body: req.body ?? {} };
  const out = await tx(async () => {
    const replay = idemCheck(`dalacom:${scope}`, key, body);
    if (replay) return { replay: true, body: replay.body, status: replay.status };
    const result = await fn(req);
    idemStore(`dalacom:${scope}`, key, body, 200, result, result?.id);
    return { replay: false, body: result, status: 200 };
  });
  if (out.replay) res.setHeader("Idempotent-Replayed", "true");
  res.status(out.status).json(out.body);
});

const like = (q: string) => `%${q.toLowerCase()}%`;

function accountRow(a: any) {
  const c = getCustomer(a.customer_id)!;
  const b = balances(a.id);
  const prods = productsOf(a.id).filter((p) => !["terminated", "cancelled"].includes(p.status));
  return {
    id: a.id, paymentType: a.payment_type, accessState: a.access_state, accessReason: a.access_reason, accessSince: a.access_since, created: a.created,
    // spec v1.2.1 §3: access_mode = the last CONFIRMED mode; status OPEN | CLOSED
    accessMode: a.access_state === "restricted" ? "MIN" : "FULL", status: a.status, closedAt: a.closed_at, minStart: a.min_start, retryTarget: a.retry_target, switchRequest: a.switch_request, postStart: a.post_start,
    modeOrder: one<any>("SELECT id, to_mode, status, series, attempts, product_order_id FROM access_mode_change WHERE account_id=? AND status IN ('REQUESTED','QUEUED') ORDER BY requested_at LIMIT 1", a.id) ?? null,
    // before OSS confirmed any activation the line gives nothing — never «полный доступ» (LS-100006, 13.12)
    accessFact: (() => { const st = serviceStatus(a.id); return st.network === "none" ? "none" : confirmedAccess(a.id).state; })(),
    service: serviceStatus(a.id),
    ossPending: one<any>("SELECT id, action, command, status, attempts, last_error FROM oss_event WHERE account_id=? AND status<>'confirmed' ORDER BY created DESC LIMIT 1", a.id) ?? null,
    customer: { id: c.id, name: c.name, kind: c.kind, iin: c.iin, phone: c.phone, email: c.email, partyId: c.partyId, partyType: c.partyType },
    tariffs: prods.map((p) => ({ productId: p.id, offeringId: p.productOffering?.id, name: p.name, status: p.status, startDate: p.startDate, terminationDate: p.terminationDate,
      // the contract term of the subscriber (TMF637 productCharacteristic contractTermMonths) and its end — counted from the confirmed activation
      contractMonths: contractOf(p) ?? 0, contractUntil: (() => { const m = contractOf(p); if (!m || !p.startDate) return null; const d = new Date(String(p.startDate).slice(0, 10) + "T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() + m); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })() })),
    balances: b, oldestOverdue: b.oldestOverdue ? { id: b.oldestOverdue.id, due: b.oldestOverdue.due_date, outstanding: b.oldestOverdue.outstanding } : null,
    summary: accountSummary(a.id, a.payment_type, prods),
  };
}
/** 15.12 (макет карточки счёта): что подключено, цена без скидки, скидка акции, списано за текущий оплаченный месяц, оплачено по — из тех же
 *  правил, что и списания (cycle.monthlyOf: цена версии − акция), без отдельного пересчёта на клиенте */
function accountSummary(accountId: string, payType: string, prods: any[]) {
  const live = prods.filter((p) => p.startDate && ["active", "suspended"].includes(p.status));
  const today = clock.today();
  const full = live.reduce((s, p) => s + (productPriceOn(p, p.productOffering?.id, today)?.amountMinor ?? 0), 0);
  const net = live.reduce((s, p) => s + monthlyOf(p, today), 0);
  const inet = live.find((p) => !(p.productRelationship ?? []).some((r: any) => r.relationshipType === "reliesOn"));
  const opts = new Map<string, number>();
  for (const p of live) if (p !== inet) opts.set(p.name, (opts.get(p.name) ?? 0) + 1);
  const word = (n: string, k: number) => k === 1 ? n : /^SIM-карта$/.test(n) ? `${k} SIM-карт${k < 5 ? "ы" : ""}` : `${n} × ${k}`;
  const title = [inet?.name, ...[...opts].map(([n, k]) => word(n, k))].filter(Boolean).join(" + ");
  const cycles = live.map((p) => one<any>("SELECT next_date FROM prepaid_cycle WHERE product_id=?", p.id)?.next_date).filter(Boolean) as string[];
  const nextDate = cycles.length ? cycles.sort()[0] : null;
  const paidUntil = payType === "prepaid" && nextDate ? addDays(nextDate, -1) : null;
  // списано за текущий оплаченный месяц (аванс): списания абонплаты, период которых ещё идёт
  const debited = payType === "prepaid" ? Number(one<any>("SELECT COALESCE(SUM(amount_minor),0) s FROM wallet_op WHERE account_id=? AND kind='period_debit' AND status='completed' AND period>?", accountId, nextDate ? addDays(nextDate, -32) : "0000")?.s ?? 0) : null;
  const contractUntil = (() => { const p = inet; const m = p ? contractOf(p) : 0; if (!m || !p?.startDate) return null; const d = new Date(String(p.startDate).slice(0, 10) + "T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() + m); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
  return { title: title || null, fullMinor: full, promoOffMinor: full - net, monthMinor: net, debitedMinor: debited, paidUntil, nextDate, contractUntil };
}

function walletOps(accountId?: string) {
  return all<any>(`SELECT w.*, a.payment_type FROM wallet_op w JOIN account a ON a.id=w.account_id ${accountId ? "WHERE w.account_id=?" : ""} ORDER BY w.sim_created DESC, w.id DESC`, ...(accountId ? [accountId] : []));
}

function paymentsList(accountId?: string) {
  return all<any>(`SELECT p.*, a.customer_id AS cust_id FROM payment p JOIN account a ON a.id=p.account_id ${accountId ? "WHERE p.account_id=?" : ""} ORDER BY p.payment_date DESC, p.id DESC`, ...(accountId ? [accountId] : []))
    .map((p) => ({ ...p, customer: p.cust_id ? getCustomer(p.cust_id)?.name : undefined, allocations: all<any>("SELECT bill_id, amount_minor, sim_created, reversed_at FROM allocation WHERE source_type='payment' AND source_id=? ORDER BY id", p.id), refunds: all<any>("SELECT id, amount_minor, created FROM refund WHERE payment_id=?", p.id) }));
}

function billView(id: string) {
  const b = one<any>("SELECT * FROM bill WHERE id=?", id);
  if (!b) throw new TmfError(404, `Счёт ${id} не найден`, "Not Found", "BILL_NOT_FOUND");
  const acc = getAccount(b.account_id)!;
  const row = billsOf(acc.id).find((x) => x.id === id)!;
  const lines = all<any>("SELECT * FROM charge WHERE bill_id=? ORDER BY cover_start, id", id);
  const adjustments = all<any>(`SELECT * FROM charge WHERE adjusts_charge_id IN (SELECT id FROM charge WHERE bill_id=?) ORDER BY created`, id);
  const allocations = all<any>("SELECT * FROM allocation WHERE bill_id=? ORDER BY id", id).map((a) => ({
    ...a, payment: a.source_type === "payment" ? one<any>("SELECT id, payment_date, description, correlator_id FROM payment WHERE id=?", a.source_id) : null,
    creditNote: a.source_type === "credit_note" ? one<any>("SELECT id, reason, adjusts_charge_id FROM charge WHERE id=?", a.source_id) : null,
  }));
  return { bill: { ...b, paid: row.paid, outstanding: row.outstanding, overdue: row.overdue }, account: accountRow(acc), lines, adjustments, allocations, tmf: repo.get(C.bill[0], C.bill[1], id), vat: { rateBp: BILLING.vatRateBp, demo: BILLING.vatIsDemo } };
}

function invoiceHtml(id: string) {
  const v = billView(id);
  const b = v.bill, c = v.account.customer;
  const tr = (l: any) => `<tr><td>${l.id}</td><td>${l.kind === "recurring" ? `Абонентская плата «${l.offering_name}»` : `Корректировка: ${l.reason}`}<br><small>${l.formula ?? ""}${l.price_version ? ` · версия цены ${l.price_version}` : ""}</small></td><td>${l.cover_start ?? ""} — ${l.cover_end ?? ""}</td><td class=n>${fmt(l.amount_minor - l.tax_minor)}</td><td class=n>${fmt(l.tax_minor)}</td><td class=n>${fmt(l.amount_minor)}</td></tr>`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Счёт ${b.id}</title><style>
  body{font:14px/1.5 system-ui,sans-serif;color:#0B1526;max-width:880px;margin:32px auto;padding:0 16px}h1{font-size:22px;margin:0}table{width:100%;border-collapse:collapse;margin:16px 0}
  th,td{border-bottom:1px solid #E3E9F2;padding:8px;text-align:left;vertical-align:top}th{background:#F3F7FC;font-size:12px}.n{text-align:right;white-space:nowrap}.muted{color:#4A5872}
  .tot td{font-weight:700}.badge{display:inline-block;padding:2px 10px;border-radius:99px;background:#FFF3D6;color:#B86E1E;font-size:12px}.top{display:flex;justify-content:space-between;gap:16px;border-bottom:3px solid #0B6BDB;padding-bottom:12px}
  </style></head><body><div class="top"><div><b style="font-size:20px;color:#0B6BDB">DALACOM</b><div class="muted">BSS/OSS Billing · режим симуляции</div></div><div style="text-align:right"><h1>Счёт ${b.id}</h1><div class="muted">от ${b.bill_date} · оплатить до ${b.due_date} 23:59</div></div></div>
  <p><b>Плательщик:</b> ${c.name}${c.iin ? `, ИИН/БИН ${c.iin}` : ""}<br><b>Лицевой счёт:</b> ${v.account.id} (${v.account.paymentType === "postpaid" ? "постоплата" : "предоплата"})<br><b>Период:</b> ${b.period_start} — ${b.period_end}</p>
  <table><thead><tr><th>Строка</th><th>Начисление</th><th>Период</th><th class=n>Без НДС</th><th class=n>НДС ${BILLING.vatRateBp / 100}%${BILLING.vatIsDemo ? "*" : ""}</th><th class=n>Сумма</th></tr></thead><tbody>${v.lines.map(tr).join("")}
  <tr class="tot"><td colspan=3>Итого к оплате</td><td class=n>${fmt(b.amount_minor - b.tax_minor)}</td><td class=n>${fmt(b.tax_minor)}</td><td class=n>${fmt(b.amount_minor)}</td></tr></tbody></table>
  <p><b>Оплачено:</b> ${fmt(b.paid)} · <b>Остаток:</b> ${fmt(b.outstanding)} · <b>Состояние:</b> ${b.state}${b.overdue ? ' <span class="badge">просрочен</span>' : ""}</p>
  ${v.allocations.length ? `<p class="muted">Зачтено: ${v.allocations.map((a: any) => `${a.source_id} — ${fmt(a.amount_minor)}`).join("; ")}</p>` : ""}
  ${v.adjustments.length ? `<p class="muted">Корректировки после выставления (отдельные записи, счёт не изменён): ${v.adjustments.map((a: any) => `${a.id} ${fmt(a.amount_minor)} — «${a.reason}»`).join("; ")}</p>` : ""}
  ${BILLING.vatIsDemo ? `<p class="muted">* Ставка НДС ${BILLING.vatRateBp / 100}% — демонстрационная настройка (VAT_RATE_BP). Документ сформирован в режиме симуляции, не является налоговым документом.</p>` : ""}
  </body></html>`;
}

export function dalacomRouter() {
  const r = express.Router();
  // production: no simulated business date, no demo load, no reset of the data
  r.use((req, _res, next) => (PRODUCTION && /^\/(clock|tick|demo\/load|reset)$/.test(req.path) ? next(new TmfError(404, "Недоступно в рабочем режиме", "Not Found", "NOT_FOUND")) : next()));

  r.get("/health", h(() => ({ status: "ok", release: RELEASE, code: codeState(), started: STARTED, memoryMb: memoryMb(), previous: previousRun(), time: new Date().toISOString(), businessDate: clock.today(), simulated: clock.simulated() })));
  r.get("/config", h(() => ({
    currency: BILLING.currency, minorUnit: "тиын (1/100)", timeZone: BILLING.timeZone, dueAfterDays: BILLING.dueAfterDays,
    rounding: { mode: BILLING.roundingMode, unitMinor: BILLING.roundingUnitMinor }, vat: { rateBp: BILLING.vatRateBp, demo: BILLING.vatIsDemo },
    autoDebitOnTopup: BILLING.autoDebitOnTopup, ossSimulator: { delayMs: OSS_SIM_DELAY_MS }, publicUrl: PUBLIC_URL, internalBase: INTERNAL_BASE,
    dunning: { graceDays: DUNNING.graceDays, minRestrictDebtMinor: DUNNING.minRestrictDebtMinor }, approvalThresholdMinor: ADJUSTMENT_APPROVAL_MINOR,
    oss: { mode: OSS.mode, techUrl: OSS.techUrl, welcomeProfile: OSS.welcomeProfile, maxAttempts: OSS.maxAttempts }, operator: actor(),
  })));

  /* clock (simulation mode) */
  r.get("/clock", h(() => ({ now: clock.nowIso(), today: clock.today(), simulated: clock.simulated(), offsetDays: Math.round(clock.offsetMs() / 86400000 * 10) / 10, timeZone: BILLING.timeZone })));
  r.post("/clock", h(async (req) => {
    const b = req.body ?? {};
    const before = clock.today();
    // the background OSS loop must not answer at the target time before the night jobs of the days in between have run
    ossPause.on = true;
    try {
      await tx(() => {
        if (b.reset) clock.reset();
        else if (b.date) { if (b.date < before && !b.allowPast) throw new TmfError(422, "Дату можно только переводить вперёд (allowPast=true для отката в тестах)", "Unprocessable Entity", "CLOCK_BACKWARDS"); clock.setDate(String(b.date), b.time ? String(b.time) : undefined); }
        else if (b.advanceDays !== undefined) { const n = Number(b.advanceDays); if (!(n > 0 && n <= 400)) throw new TmfError(400, "advanceDays: 1..400", "Bad Request", "INVALID_DAYS"); clock.advanceDays(n); }
        if (b.reset || clock.today() < before) resetJobsMark();
      });
      await runDailyJobs();
    } finally { ossPause.on = false; }
    await processOss();
    await tx(() => tick());
    return { now: clock.nowIso(), today: clock.today(), simulated: clock.simulated() };
  }));
  r.post("/tick", h(async () => { const jobs = await runDailyJobs(); await tx(() => tick()); return { ok: true, today: clock.today(), jobs }; }));

  /* management dashboard (руководитель) */
  r.get("/dashboard", h((req) => dashboard(Math.min(12, Math.max(3, Number(req.query.months ?? 6)))))) ;
  /* overview */
  r.get("/overview", h((req) => {
    const period = isPeriod(req.query.period) ? String(req.query.period) : periodOf(clock.today());
    const pS = periodStart(period), pE = periodEnd(period);
    const s = (sql: string, ...p: any[]) => Number(one<any>(sql, ...p)?.s ?? 0);
    let outstanding = 0, overdue = 0, credit = 0, restricted = 0, wallet = 0, overdueAccounts = 0;
    const accs = all<any>("SELECT * FROM account");
    for (const a of accs) {
      const b = balances(a.id);
      outstanding += b.outstanding; overdue += b.overdue; credit += b.unappliedPayments + b.unappliedCredit;
      if (b.overdue > 0) overdueAccounts++;
      if (a.access_state === "restricted") restricted++;
      if (a.payment_type === "prepaid") wallet += b.wallet;
    }
    const inPeriod = (col: string) => `substr(${col},1,10) BETWEEN '${pS}' AND '${pE}'`;
    return {
      period, periodStart: pS, periodEnd: pE, today: clock.today(),
      billed: s(`SELECT COALESCE(SUM(amount_minor),0) s FROM bill WHERE ${inPeriod("bill_date")}`),
      billsCount: s(`SELECT COUNT(*) s FROM bill WHERE ${inPeriod("bill_date")}`),
      paid: s(`SELECT COALESCE(SUM(amount_minor),0) s FROM payment WHERE ${inPeriod("payment_date")}`),
      paymentsCount: s(`SELECT COUNT(*) s FROM payment WHERE ${inPeriod("payment_date")}`),
      topups: s(`SELECT COALESCE(SUM(amount_minor),0) s FROM wallet_op WHERE kind='topup' AND status='completed' AND ${inPeriod("sim_created")}`),
      debits: s(`SELECT COALESCE(SUM(amount_minor),0) s FROM wallet_op WHERE kind='period_debit' AND status='completed' AND ${inPeriod("sim_created")}`),
      rejectedDebits: s(`SELECT COUNT(*) s FROM wallet_op WHERE kind='period_debit' AND status='failed' AND ${inPeriod("sim_created")}`),
      outstanding, overdue, overdueAccounts, credit, prepaidBalance: wallet, restricted,
      accounts: { total: accs.length, postpaid: accs.filter((a) => a.payment_type === "postpaid").length, prepaid: accs.filter((a) => a.payment_type === "prepaid").length },
      recent: all<any>("SELECT * FROM journal WHERE entry NOT IN ('ALLOCATION') ORDER BY id DESC LIMIT 25"),
      lastRun: one<any>("SELECT * FROM billing_run ORDER BY started DESC LIMIT 1"),
      pendingApprovals: 0,
      unidentifiedPayments: one<any>("SELECT COUNT(*) n FROM unidentified_payment WHERE status='queued'")!.n,
      orders: { open: repo.list(C.order[0], C.order[1], (o) => o.state === "inProgress").length, completed: repo.list(C.order[0], C.order[1], (o) => o.state === "completed").length },
      installers: (() => { const sh = sharesView(); return { accrued: Math.round(sh.filter((x) => x.status === "accrued").reduce((a, x) => a + x.amount, 0) * 100), connections: sh.filter((x) => x.completed >= pS && x.completed <= pE).length,
        payoutsToApprove: repo.list(RS.report[0], RS.report[1]).filter((r) => (r.partyRevSharingReportItem ?? []).some((i: any) => i.status === "draft")).length }; })(),
      messages: Number(one<any>(`SELECT COUNT(*) s FROM notification WHERE ${inPeriod("created")}`)!.s),
      oss: { pending: one<any>("SELECT COUNT(*) n FROM oss_event WHERE status='sent'")!.n, failed: one<any>("SELECT COUNT(*) n FROM oss_event WHERE status='failed'")!.n,
        decisionNotApplied: all<any>("SELECT id FROM account").filter((a) => { const acc = getAccount(a.id)!; return (acc.access_state === "restricted") !== (confirmedAccess(a.id).state === "restricted"); }).length },
    };
  }));

  /* accounts */
  r.get("/accounts", h((req) => {
    // SQLite lower() does not fold Cyrillic: search in JS (ЛС, ФИО/наименование, ИИН/БИН, телефон)
    const q = String(req.query.q ?? "").trim().toLowerCase();
    const qd = q.replace(/[\s+()-]/g, "");
    const base = all<any>("SELECT a.* FROM account a ORDER BY a.id").map((a) => { const c = getCustomer(a.customer_id); return { ...a, cname: c?.name ?? "", ciin: c?.iin, cphone: c?.phone }; })
      .filter((a) => !q || a.id.toLowerCase().includes(q) || String(a.cname).toLowerCase().includes(q) || (qd && (String(a.ciin ?? "").includes(qd) || String(a.cphone ?? "").replace(/[\s+()-]/g, "").includes(qd))))
      .filter((a) => !req.query.type || a.payment_type === req.query.type);
    const limit = Number(req.query.limit ?? (req.query.debt || req.query.access ? 5000 : 300));
    let rows = base.slice(0, limit).map(accountRow);
    if (req.query.type) rows = rows.filter((a) => a.paymentType === req.query.type);
    if (req.query.access) rows = rows.filter((a) => a.accessState === req.query.access);
    if (req.query.debt === "overdue") rows = rows.filter((a) => a.balances.overdue > 0);
    if (req.query.debt === "open") rows = rows.filter((a) => a.balances.outstanding > 0);
    return rows;
  }));
  r.post("/accounts", write("account", async (req) => {
    const b = req.body ?? {};
    const out = await createAccount({ customer: b.customer ?? {}, paymentType: b.paymentType, offeringId: b.offeringId || undefined, startDate: b.startDate || undefined, techOrderId: b.techOrderId || undefined });
    return { id: out.account.id, account: accountRow(getAccount(out.account.id)), product: out.product };
  }));
  r.get("/accounts/:id", h((req) => {
    const acc = mustAccount(req.params.id as string, 404);
    return {
      ...accountRow(acc),
      products: productsOf(acc.id).map((p) => ({ ...p, lastCharged: lastChargedDate(p.id), currentPrice: p.productOffering?.id ? productPriceOn(p, p.productOffering.id, clock.today()) ?? null : null, cycle: cycleOf(p.id) ?? null })),
      monthlyNeed: acc.payment_type === "prepaid" ? monthlyNeed(acc.id) : null,
      bills: billsOf(acc.id).reverse(),
      payments: paymentsList(acc.id),
      charges: all<any>("SELECT * FROM charge WHERE account_id=? ORDER BY sim_created DESC, id DESC", acc.id),
      walletOps: walletOps(acc.id),
      ossEvents: all<any>("SELECT id FROM oss_event WHERE account_id=? ORDER BY created DESC", acc.id).map((e) => ossDoc(e.id)),
      journal: all<any>("SELECT * FROM journal WHERE account_id=? ORDER BY id DESC LIMIT 200", acc.id),
      messages: messagesOf(acc.id), paymentMethods: methodsOf(acc.id), autopay: autopayMethod(acc.id)?.id ?? null,
      orders: ordersOf(acc.id).map((o) => orderTracker(o.id)),
      rewards: sharesView({ account: acc.id }),
      tmf: { billingAccount: repo.get(C.account[0], C.account[1], acc.id), bucket: acc.payment_type === "prepaid" ? repo.get(C.bucket[0], C.bucket[1], `BKT-${acc.id}`) : null },
    };
  }));
  r.get("/accounts/:id/access", h((req) => explainAccess(req.params.id as string)));
  r.post("/accounts/:id/products", write("connect", (req) => {
    const p = connectTariff(req.params.id as string, String(req.body?.offeringId ?? ""), String(req.body?.startDate ?? clock.today()), req.body?.techOrderId || undefined);
    return { id: p.id, product: p };
  }));

  /* tariffs and subscriptions */
  // drafts and tariffs on approval: only the billing itself and the staff with the catalog read right (PRODUCT_CATALOG.md 6.6)
  // 15.12: у опций — на каких тарифах они доступны (null — тарифы конвергентного пакета); приложение не предлагает опцию там, где её нет
  r.get("/tariffs", h(() => { const a: any = actor(); const full = seesDrafts(a.login ? a : undefined); return tariffsView().filter((t) => full || publicOffering(t)).map((t: any) => (t.category === "Опции" ? { ...t, addOnFor: optionTargets(t.id) ?? inBundleList(), maxQuantity: t.id === "PO-MOB-SIM" ? null : optMax(t.id), fulfilment: optMode(t.id) } : t)); }));
  // the Helper price (Speed Boost line): internet + SIM × price + ТВ+, from the catalog; the order recomputes the same
  r.get("/quote", h((req) => helperQuote({ offeringId: String(req.query.offering ?? ""), sims: Number(req.query.sims ?? 0), tv: req.query.tv === "1" || req.query.tv === "true", termMonths: req.query.term == null ? undefined : Number(req.query.term), extras: String(req.query.extras ?? "").split(",").filter(Boolean).map((x) => { const [offeringId, n] = x.split(":"); return { offeringId, quantity: Number(n ?? 1) }; }) })));
  // H2 (9.5а): перевод действующих абонентов на новую цену — предпросмотр, заказ TMF622 на согласовании; F2 — срок уведомления
  r.get("/tariffs/:id/price-change", h((req) => candidates(String(req.params.id), String(req.query.pop ?? ""), req.query.from ? String(req.query.from) : undefined)));
  r.get("/tariffs/:id/price-changes", h((req) => priceChangesOf(String(req.params.id))));
  r.post("/tariffs/:id/price-changes", write("price-change", (req) => createPriceChange(String(req.params.id), req.body ?? {})));
  r.get("/price-notice", h(() => ({ noticeDays: noticeDays() })));
  r.post("/price-notice", write("price-notice", (req) => setNoticeDays(req.body?.noticeDays)));
  r.post("/tariffs/:id/prices", write("price", (req) => addPriceVersion(req.params.id as string, req.body?.amount, String(req.body?.validFrom ?? ""))));
  r.get("/subscriptions", h(() => repo.list(C.product[0], C.product[1]).map((p) => {
    const a = p.billingAccount?.id ? getAccount(p.billingAccount.id) : undefined;
    return { ...p, accountType: a?.payment_type, customer: a ? getCustomer(a.customer_id)?.name : undefined, lastCharged: lastChargedDate(p.id), currentPrice: p.productOffering?.id ? productPriceOn(p, p.productOffering.id, clock.today()) ?? null : null };
  }).reverse()));
  r.post("/products/:id/tariff-change", write("tariff-change", (req) => {
    const p = repo.get(C.product[0], C.product[1], String(req.params.id));
    // an option (ТВ+, SIM: productRelationship reliesOn the internet) has no tariff of its own — it is added or removed, not changed
    if ((p?.productRelationship ?? []).some((r: any) => r.relationshipType === "reliesOn")) throw new TmfError(422, `«${p.name}» — опция к ${p.productRelationship[0].product.id}: тариф меняется у интернета, опция подключается или отключается`, "Unprocessable Entity", "OPTION_NO_TARIFF");
    // D-04: prepaid — the new price from the next billing day (at once if today's debit has not happened; on MIN — at the return)
    if (p && getAccount(p.billingAccount?.id)?.payment_type === "prepaid") { mustOffering(String(req.body?.offeringId ?? "")); return { id: p.id, ...prepaidTariffChange(p.id, String(req.body?.offeringId)) }; }
    const out = changeTariff(req.params.id as string, String(req.body?.offeringId ?? ""), String(req.body?.effectiveDate ?? ""));
    return { id: out.opened.id, ...out };
  }));

  /* billing */
  r.post("/billing-runs", h(async (req, res) => {
    const key = req.header("Idempotency-Key") ?? undefined;
    const body = { params: {}, body: req.body ?? {} };
    const replay = await tx(() => idemCheck("dalacom:billing-run", key, body));
    if (replay) { res.setHeader("Idempotent-Replayed", "true"); return replay.body; }
    const b = req.body ?? {};
    const out = await startBillingRun({ accountId: b.accountId || undefined, postpaidPeriod: b.postpaidPeriod || undefined, prepaidPeriod: b.prepaidPeriod || undefined }, b.async === true);
    await tx(() => idemStore("dalacom:billing-run", key, body, 200, out, out.id));
    return out;
  }));
  r.get("/billing-runs", h(() => all<any>("SELECT id FROM billing_run ORDER BY started DESC LIMIT 20").map((x) => { const v = runView(x.id); return { ...v, results: v.results.slice(0, 50) }; })));
  r.get("/billing-runs/preview", h(() => {
    const today = clock.today();
    // postpaid months run from each account's connection day: the run bills every month finished by today
    return { today, postpaidPeriod: periodOf(today), prepaidPeriod: periodOf(today), postpaidRule: `счёт — на следующий день после расчётного месяца (от дня подключения), оплатить за ${BILLING.dueAfterDays} дн.` };
  }));
  r.get("/billing-runs/:id", h((req) => runView(req.params.id as string)));
  r.get("/bills", h((req) => {
    const q = String(req.query.q ?? "").toLowerCase();
    let rows = all<any>("SELECT a.id FROM account a ORDER BY a.id").flatMap((a) => billsOf(a.id).map((b) => ({ ...b, customer: getCustomer(getAccount(a.id)!.customer_id)!.name })));
    if (q) rows = rows.filter((b) => b.id.toLowerCase().includes(q) || b.account_id.toLowerCase().includes(q) || b.customer.toLowerCase().includes(q));
    if (req.query.state) rows = rows.filter((b) => b.state === req.query.state);
    if (req.query.overdue === "true") rows = rows.filter((b) => b.overdue);
    if (req.query.period) rows = rows.filter((b) => b.period === req.query.period);
    return rows.sort((a, b) => b.bill_date.localeCompare(a.bill_date) || b.id.localeCompare(a.id));
  }));
  r.get("/bills/:id", h((req) => billView(req.params.id as string)));
  r.get("/bills/:id/explain", h((req) => explainBill(req.params.id as string)));
  r.get("/bills/:id/document", (req, res, next) => { try { res.type("html").send(invoiceHtml(req.params.id)); } catch (e) { next(e); } });
  r.get("/charges", h((req) => all<any>(`SELECT * FROM charge ${req.query.accountId ? "WHERE account_id=?" : ""} ORDER BY sim_created DESC, id DESC LIMIT 500`, ...(req.query.accountId ? [req.query.accountId] : []))));
  r.get("/charges/:id", h((req) => {
    const c = one<any>("SELECT * FROM charge WHERE id=?", req.params.id);
    if (!c) throw new TmfError(404, `Начисление ${req.params.id} не найдено`, "Not Found", "CHARGE_NOT_FOUND");
    return { ...c, adjustments: all<any>("SELECT * FROM charge WHERE adjusts_charge_id=? ORDER BY created", c.id), tmf: chargeDoc(c.id) };
  }));
  // blueprint №28: no manual corrections of charges or balance (no endpoint)
  r.get("/charges/:id/explain", h((req) => explainCharge(req.params.id as string)));
  r.get("/periods", h(() => {
    const cur = periodOf(clock.today());
    const list: string[] = [];
    for (let q = cur, i = 0; i < 6; i++, q = prevPeriod(q)) list.push(q);
    return list.map((q) => {
      const c = one<any>("SELECT * FROM period_close WHERE period=?", q);
      const b = one<any>("SELECT COUNT(*) n, COALESCE(SUM(amount_minor),0) s FROM bill WHERE period=?", q)!;
      return { period: q, closed: !!c, closedBy: c?.closed_by ?? null, closedAt: c?.closed_at ?? null, bills: b.n, amountMinor: b.s, canClose: !c && periodEnd(q) < clock.today() };
    });
  }));
  r.post("/periods/:period/close", write("period-close", (req) => closePeriod(req.params.period as string, req.body?.note)));

  /* payments, prepaid, OSS, journal, events */
  r.get("/payments", h((req) => {
    const q = String(req.query.q ?? "").toLowerCase();
    const rejected = repo.list(C.payment[0], C.payment[1], (p) => p.status === "rejected").map((p) => ({
      id: p.id, account_id: p.account?.id ?? null, customer: "", payment_date: p.paymentDate, status: "rejected", description: p.description, correlator_id: p.correlatorId ?? null,
      amount_minor: typeof p.totalAmount?.value === "number" ? Math.round(p.totalAmount.value * 100) : null, allocations: [], refunds: [],
    }));
    return [...paymentsList(), ...rejected].sort((a: any, b: any) => String(b.payment_date).localeCompare(String(a.payment_date)) || String(b.id).localeCompare(String(a.id))).filter((p) => !q || p.id.toLowerCase().includes(q) || String(p.account_id ?? "").toLowerCase().includes(q) || String(p.customer).toLowerCase().includes(q) || String(p.correlator_id ?? "").toLowerCase().includes(q));
  }));
  r.post("/payments/:id/reversal", write("reversal", (req) => reversePayment(req.params.id as string, req.body?.reason)));
  /* ── billing specification v1.2.1 ── */
  r.get("/spec", h(() => ({ version: SPEC.version, parameters: SPEC, jobsMark: jobsMark(), open: {
    POSTPAID_GRACE_DAYS: "вопрос №26: 15 дней или 0", OUTAGE_THRESHOLD_HOURS: "вопрос №19", REFUND_UNUSED_DAYS: "D-09", PAYMENT_RELINK: "D-05", PAYMENT_REVERSAL: "D-05", TARIFF_NET: "вопрос №1: тестовая цена до утверждённой сетки" } })));
  r.get("/spec/invariants", h(() => checkInvariants()));
  r.get("/attention", h((req) => attentionList({ open: req.query.open === "1" || req.query.open === "true", accountId: req.query.accountId ? String(req.query.accountId) : undefined })));
  r.post("/attention/:id/resolve", write("attention", (req) => {
    const it = one<any>("SELECT * FROM attention_item WHERE id=?", req.params.id);
    if (!it) throw new TmfError(404, `Запись ${req.params.id} не найдена`, "Not Found", "NOT_FOUND");
    // MODE_ORDER_FAILED closes only on confirmation or when the condition stops; an unidentified payment — on linking
    if (it.type !== "DUPLICATE_PAYMENT") throw new TmfError(409, it.type === "MODE_ORDER_FAILED" ? "Закрывается автоматически: режим подтверждён или абонент оплатил" : "Закрывается привязкой платежа к лицевому счёту", "Conflict", "AUTO_RESOLVED_ONLY");
    resolveAttention({ type: it.type, ref: it.ref }, actor().id, String(req.body?.note ?? "сверка с каналом выполнена"));
    return { id: it.id, resolved: true };
  }));
  r.get("/accounts/:id/access-modes", h((req) => all<any>("SELECT * FROM access_mode_change WHERE account_id=? ORDER BY requested_at, id", req.params.id)));
  r.get("/accounts/:id/switch-quote", h((req) => switchQuote(mustAccount(String(req.params.id)).id)));
  r.post("/accounts/:id/payment-model", write("payment-model", (req) => changePaymentModel(String(req.params.id), String(req.body?.model ?? "") as any)));
  /* Financial Hold, day N+1 (decision 13.12.2026): automatic termination behind a switch; off → exception for an employee */
  r.get("/settings/postpaid-auto-close", h(() => autoCloseView()));
  r.post("/settings/postpaid-auto-close", write("postpaid-auto-close", (req) => setAutoClose(req.body ?? {}, actor().id)));
  r.post("/accounts/:id/nonpayment-decision", write("nonpayment-decision", (req) => nonPaymentDecision(String(req.params.id), req.body ?? {}, actor().id)));
  r.post("/accounts/:id/termination", write("termination", (req) => terminateAccount(String(req.params.id), String(req.body?.reason ?? "расторжение по заявлению"))));
  r.get("/debt-by-iin/:iin", h((req) => debtByIin(String(req.params.iin))));
  r.get("/reports/long-minimal-access", h(() => longMinimalAccess()));
  r.get("/reports/reconciliation", h(() => ({ duplicates: all<any>("SELECT * FROM payment_duplicate ORDER BY id DESC LIMIT 500"), unidentified: all<any>("SELECT * FROM unidentified_payment ORDER BY received DESC LIMIT 500") })));
  r.post("/oss/service-problem", write("service-problem", (req) => logServiceProblem(req.body ?? {})));
  r.get("/oss/service-problems", h(() => all<any>("SELECT id, received, affected FROM service_problem_log ORDER BY received DESC LIMIT 200")));
  r.post("/payments/:id/relink", write("reversal", (req) => relinkPayment(req.params.id as string, String(req.body?.accountId ?? ""), req.body?.reason)));
  /* blueprint №13: unidentified payments (unknown account number) wait for manual matching */
  r.get("/payments/unidentified", h(() => all<any>("SELECT * FROM unidentified_payment ORDER BY received DESC")));
  r.post("/payments/:id/assign", h((req) => tx(() => assignUnidentified(req.params.id as string, String(req.body?.accountId ?? "")))));
  /* blueprint №29: prepaid revenue by calendar month (net of VAT, split by days) */
  r.get("/reports/prepaid-revenue", h((req) => { const p = String(req.query.period ?? periodOf(clock.today())); if (!isPeriod(p)) throw new TmfError(400, "period: ГГГГ-ММ", "Bad Request", "INVALID_PERIOD"); return prepaidRevenue(p); }));
  r.get("/reconciliations", h(() => statements().map((st) => statementView(st.id))));
  r.get("/reconciliations/:id", h((req) => statementView(req.params.id as string)));
  r.post("/reconciliations", write("reconciliation", (req) => (req.body?.demo ? demoStatement() : importStatement(String(req.body?.source ?? "Выписка"), req.body?.lines ?? []))));
  r.post("/reconciliations/:id/lines/:line/post", h(async (req) => {
    const line = one<any>("SELECT * FROM bank_line WHERE id=? AND statement_id=?", Number(req.params.line), req.params.id);
    if (!line) throw new TmfError(404, "Строка выписки не найдена", "Not Found", "LINE_NOT_FOUND");
    if (line.status !== "missing_in_billing") throw new TmfError(409, `Строка уже ${line.status === "matched" ? "сверена" : "обработана"}`, "Conflict", "LINE_DONE");
    if (!line.account_id) throw new TmfError(422, "В строке выписки нет лицевого счёта — сначала определите плательщика", "Unprocessable Entity", "NO_ACCOUNT");
    return tx(async () => {
      const p = await pay(line.account_id, line.amount_minor / 100, { correlatorId: line.bank_ref, description: `Проведён по выписке ${line.statement_id} (${line.payer ?? ""})` });
      markPosted(line.id, p.id);
      return { payment: p, statement: statementView(line.statement_id) };
    });
  }));
  r.get("/prepaid", h(() => ({
    accounts: all<any>("SELECT * FROM account WHERE payment_type='prepaid' ORDER BY id").map((a) => {
      const cyc = all<any>("SELECT * FROM prepaid_cycle WHERE account_id=? ORDER BY next_date LIMIT 1", a.id)[0] ?? null;
      return { ...accountRow(a), wallet: walletBalance(a.id), monthlyNeed: monthlyNeed(a.id), billingDay: cyc ? { anchorDay: cyc.anchor_day, nextDate: cyc.next_date } : null };
    }),
    operations: walletOps(),
  })));
  r.get("/oss-events", h((req) => all<any>(`SELECT id FROM oss_event ${req.query.accountId ? "WHERE account_id=?" : ""} ORDER BY created DESC`, ...(req.query.accountId ? [req.query.accountId] : [])).map((e) => {
    const d = ossDoc(e.id);
    const a = getAccount(d.account)!;
    return { ...d, customer: getCustomer(a.customer_id)?.name, paymentType: a.payment_type };
  })));
  r.post("/oss-commands/:id/retry", h((req) => retryCommand(req.params.id as string)));
  r.get("/oss/status", h(async () => ({ mode: OSS.mode, tech: OSS.mode === "tech" ? techState : await techHealth(), tmf: OSS.mode === "tmf" ? tmfState : undefined, simulator: { failNext: simulator.failNext },
    pending: one<any>("SELECT COUNT(*) n FROM oss_event WHERE status='sent'")!.n, failed: one<any>("SELECT COUNT(*) n FROM oss_event WHERE status='failed'")!.n })));
  r.post("/oss/sync", h(async () => { const ids = await tx(() => syncToTech()); await processOss(); return { sent: ids }; }));
  r.post("/oss/simulator", h(async (req) => {
    if (req.body?.failNext !== undefined) simulator.failNext = Math.max(0, Math.min(20, Number(req.body.failNext)));
    if (req.body?.hold !== undefined) { simulator.hold = !!req.body.hold; if (!simulator.hold) await processOss(true); }
    return { failNext: simulator.failNext, hold: simulator.hold };
  }));
  // staff sign-in (TMF672 rights; src/domain/staff.ts). The session token goes back as Authorization: Bearer …
  // one portal: the same sign-in opens the tech-accounting (OSS / УТО) session for employees who see its sections
  const ossFor = async (res: Response, user: any) => {
    const s = user?.oss && !user?.temporaryCredential ? await ossSignIn(user.oss) : null;   // a temporary password: no OSS until it is changed
    // a previous employee's module session must not ride along in the same browser
    res.append("Set-Cookie", s ? s.cookie : "dl_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    if (!s) return { signedIn: false };
    return { signedIn: true, login: user.oss, role: s?.user?.roleName ?? s?.user?.role ?? null };
  };
  r.post("/auth/login", h(async (req, res) => { const out = await tx(() => login(req.body?.login, req.body?.password)); return { ...out, oss: await ossFor(res, out.user) }; }));
  // the portal's pages ask here before they use the module: the session is checked server-side (no 401 in the browser),
  // reopened by SSO when missing or belonging to another employee; signedIn false = no OSS rights or the module is down
  r.post("/auth/oss", h(async (req, res) => {
    const a: any = actor();
    if (!a.login) return { signedIn: false, reason: "not-signed-in" };
    const u = me(a);
    if (u.oss && (await ossSession(req.header("cookie"))) === u.oss) return { signedIn: true, login: u.oss, reused: true };
    return ossFor(res, u);
  }));
  r.post("/auth/logout", h(async (req, res) => {
    await ossSignOut(req.header("cookie"));
    res.append("Set-Cookie", "dl_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    const t = (req.header("authorization") ?? "").replace(/^Bearer\s+/i, ""); return t ? tx(() => logout(t)) : { ok: true };
  }));
  r.get("/auth/me", h(() => { const a: any = actor(); return { enforced: ACCESS.enforced, user: a.login ? me(a) : null }; }));
  // 21.12.2026: demo logins are no longer listed on the sign-in screen (public site) — the route answers an empty list for old clients
  r.get("/auth/demo-accounts", h(() => []));
  // the own password: a temporary one (issued by the administrator) is changed here before anything else works
  r.post("/auth/password", h(async (req) => { const a: any = actor(); return tx(() => changePassword(a?.login ? a : undefined, req.body?.current, req.body?.password)); }));
  r.get("/staff", h(() => staffList()));
  r.get("/staff/matrix", h(() => rightsMatrix()));
  r.get("/staff/options", h(() => staffOptions()));
  // the administrator (right «access»): add, many from Excel, a temporary password, job and rights, remove
  r.post("/staff", h(async (req) => { const a: any = actor(); return tx(() => createStaff(req.body ?? {}, a?.login)); }));
  r.post("/staff/import", h(async (req) => { const a: any = actor(); return tx(() => importStaff(req.body?.rows, a?.login)); }));
  r.post("/staff/:login/password", h(async (req) => tx(() => resetStaffPassword(req.params.login as string))));
  r.patch("/staff/:login", h(async (req) => { const a: any = actor(); return tx(() => updateStaff(req.params.login as string, req.body ?? {}, a?.login)); }));
  r.delete("/staff/:login", h(async (req) => { const a: any = actor(); return tx(() => removeStaff(req.params.login as string, a?.login)); }));
  r.post("/demo/load", h(async (req) => generateLoad(Number(req.body?.count ?? 2000))));
  r.get("/journal", h((req) => all<any>(`SELECT * FROM journal ${req.query.accountId ? "WHERE account_id=?" : ""} ORDER BY id DESC LIMIT ?`, ...(req.query.accountId ? [req.query.accountId] : []), Number(req.query.limit ?? 300))));
  r.get("/events", h((req) => recentEvents(Number(req.query.limit ?? 100), req.query.api ? String(req.query.api) : undefined)));
  r.get("/traffic", h(() => traffic.slice(0, 100)));
  r.get("/stream", (req, res) => {
    // X-Accel-Buffering: nginx (Plesk) does not buffer the stream even without extra directives
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write(": connected\n\n");
    const on = (ev: any) => res.write(`data: ${JSON.stringify({ api: ev.api, eventType: ev.eventType, eventTime: ev.eventTime, id: Object.values(ev.event ?? {})[0] && (Object.values(ev.event)[0] as any).id })}\n\n`);
    bus.on("event", on);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => { bus.off("event", on); clearInterval(ping); });
  });

  /* TMF APIs: provenance, routes, official spec for Swagger UI */
  r.get("/apis", h(() => {
    const src = JSON.parse(readFileSync(join(ROOT, "specs", "sources.json"), "utf8"));
    return { apis: loadSpecs().map((s) => ({ id: s.id, title: s.title, version: s.version, basePath: s.basePath, specBasePath: s.specBasePath, file: s.file, repo: s.repo, commit: s.commit, sha256: s.sha256, operations: s.routes.length, events: s.eventTypes })), oda: src.oda, ctk: src.ctk };
  }));
  r.get("/apis/:id/swagger.json", h((req) => {
    const s = loadSpecs().find((x) => x.id === req.params.id);
    if (!s) throw new TmfError(404, "API not found");
    const u = new URL(PUBLIC_URL);
    return { ...s.doc, host: req.headers.host ?? u.host, schemes: [u.protocol.replace(":", "")], basePath: s.basePath };
  }));
  r.get("/conformance", h(() => {
    const f = join(ROOT, "data", "conformance.json"), g = join(ROOT, "data", "ctk-summary.json");
    return { conformance: existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null, ctk: existsSync(g) ? JSON.parse(readFileSync(g, "utf8")) : null };
  }));

  /* Order-to-Activate (TMF622) */
  const orderRow = (o: any) => {
    const p = linkedProducts(o)[0];
    const acc = o.billingAccount?.id ? getAccount(o.billingAccount.id) : undefined;
    return { id: o.id, state: o.state, orderDate: o.orderDate, requestedStartDate: o.requestedStartDate, completionDate: o.completionDate, cancellationDate: o.cancellationDate,
      account: o.billingAccount?.id ?? null, customer: acc ? getCustomer(acc.customer_id)?.name : o.relatedParty?.[0]?.name ?? null,
      product: p ? (() => {
        const w = workOrderOfProduct(p.id);
        const apt = o.productOrderItem?.[0]?.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], o.productOrderItem[0].appointment.id) : undefined;
        return { id: p.id, name: p.name, status: p.status, activationDate: charOf(p, "activationDate") ?? null, address: p.place?.[0]?.name ?? null,
          workOrder: w ? { id: w.id, state: w.state, installerId: installerOfWO(w) ?? null } : null, installerId: w ? installerOfWO(w) ?? null : null,
          appointment: apt ? { id: apt.id, status: apt.status, date: apt.validFor?.startDateTime?.slice(0, 10), slot: slotLabel(apt) } : null, slot: apt ? slotLabel(apt) : null };
      })() : null,
      items: (o.productOrderItem ?? []).length, linked: !!p, orderTotalPrice: o.orderTotalPrice ?? [] };
  };
  r.get("/orders", h(() => repo.list(C.order[0], C.order[1]).reverse().map(orderRow)));
  r.get("/orders/:id", h((req) => orderTracker(req.params.id as string)));

  /* installers (BP-13): read-only views over TMF669 PartyRole, TMF697 WorkOrder, TMF736/TMF738/TMF737 — all changes go through those APIs */
  /* one rule for both: the TMF669 characteristic, and with WFM_MODE=tech the tech WFM (away = not auto-assigned, his jobs reassigned); if WFM refuses, the old status is put back */
  const setAvail = async (id: string, value: string, from: string | null, by: string) => {
    const prev = installerView(id);
    const v = await setAvailability(id, value, { from, by });   // checks the value and the return day
    if (wfmTech()) try { await installerAvailability(id, { availability: v.availability, available_from: v.availableFrom, by }); }
    catch (e) { if (prev) await setAvailability(id, prev.availability, { from: prev.availableFrom, by: prev.availabilityBy ?? by }).catch(() => {}); throw e; }
    return v;
  };
  /* the office sets an installer's availability (TMF669 PartyRole characteristic, the same one the installer sets in his app) */
  r.post("/installers/:id/availability", h(async (req) => setAvail(String(req.params.id), String(req.body?.availability ?? ""), req.body?.availableFrom ?? null, `${actor().name} (офис)`)));
  r.get("/installers", h(() => ({ installers: installersSummary().map((i) => ({ ...i, worksToday: worksOn(i, clock.today()) })), availabilities: AVAILABILITY, algorithms: algorithmsView(), model: MODEL_ID, reports: repo.list(RS.report[0], RS.report[1]).reverse() })));
  r.get("/installer-rewards", h((req) => sharesView({ installer: req.query.installer as string | undefined, period: req.query.period as string | undefined, account: req.query.account as string | undefined })));

  /* notifications (TMF681) */
  r.get("/messages", h((req) => (req.query.accountId ? messagesOf(String(req.query.accountId)) : repo.list(C.message[0], C.message[1]).reverse()).slice(0, Number(req.query.limit ?? 200))));

  /* SMS confirmation of the phone (2026 BSS v1: договор подписывается SMS-кодом) */
  r.post("/app/otp", h((req) => tx(() => sendOtp(String(req.body?.phone ?? ""), { purpose: "login", client: String(req.ip ?? "").slice(0, 64) || undefined }))));
  // a confirmed code opens the session of the TMF720 DigitalIdentity of this number (created at the first confirmation);
  // a number that already owns connections signs in on a new device only after a second factor (решение 13.12.2026)
  r.post("/app/otp/verify", h((req) => tx(() => {
    const o = otpRow(String(req.body?.id ?? ""));
    // an installer's work phone opens his work app by /app/login, not a subscriber cabinet
    if (o && installers().some((i: any) => i.status === "active" && toE164Kz(i.phone) === o.phone)) return verifyOtp(String(req.body?.id ?? ""), String(req.body?.code ?? ""));
    return signInByOtp(req, String(req.body?.id ?? ""), String(req.body?.code ?? ""));
  })));
  identityRoutes(r, h, appSessionOf);
  showroomRoutes(r, h, appSessionOf);
  r.post("/auth/app/logout", h(async (req) => { const t = String(req.body?.token ?? ""); if (t) await tx(() => { closeAppSession(t); }); return { ok: true }; }));
  // demo only (DEMO_LOGINS): the installer phone opened by link /app/?installer=INST-xx next to the subscriber phone
  r.post("/app/session/demo-installer", h(async (req) => {
    if (!ACCESS.demoLogins) throw new TmfError(404, "Недоступно", "Not Found", "NOT_FOUND");
    const i = installerView(String(req.body?.id ?? ""));
    if (!i || i.status !== "active") throw new TmfError(404, "Инсталлятор не найден", "Not Found", "NOT_FOUND");
    return { token: await tx(() => openAppSession("installer", i.id)), installer: { id: i.id, name: i.name } };
  }));

  /* subscriber app (PWA): demo sign-in by phone or account number, cabinet summary */
  /* the app sign-in: phone + SMS code, always. A work phone of an installer (TMF669 PartyRole Installer → contactMedium)
     opens his work app, any other phone — the subscriber cabinet. The answer is TMF691-style userinfo + the app session token. */
  r.post("/app/login", h(async (req) => {
    const q = String(req.body?.login ?? "").trim();
    const digits = phoneDigits(q);
    if (digits.length !== 10) throw new TmfError(400, "Введите номер телефона полностью: +7 и 10 цифр", "Bad Request", "INVALID_PHONE");
    if (!req.body?.otp) throw new TmfError(401, "Подтвердите вход кодом из SMS", "Unauthorized", "OTP_REQUIRED");
    const inst = installers().find((i: any) => i.status === "active" && phoneDigits(i.phone) === digits);
    if (inst) {
      consumeOtp(String(req.body.otp), q);
      const token = await tx(() => openAppSession("installer", inst.id));
      return { staff: { token, installer: { id: inst.id, name: inst.name },
        userinfo: { sub: inst.id, name: inst.name, role: "Инсталлятор", phone_number: inst.phone, userAssets: [{ entityType: "PartyRole", entityId: inst.id, role: "Installer", assetType: "WorkOrder" }] } } };
    }
    // the code must have passed /app/otp/verify (and the second factor, if this device needed one)
    const ctx = (() => { try { return JSON.parse(otpRow(String(req.body.otp))?.context ?? "{}") ?? {}; } catch { return {}; } })();
    if (ctx.stepUp !== "passed" || !ctx.identityId) throw new TmfError(401, "Подтвердите, что кабинет ваш (второй шаг входа)", "Unauthorized", "STEP_UP_REQUIRED");
    const o = consumeOtp(String(req.body.otp), q);
    const di = identityById(ctx.identityId);
    if (!di || di.status !== "active" || di.login_phone !== o.phone) throw new TmfError(401, "Войдите заново", "Unauthorized", "AUTH_REQUIRED");
    const ids = customersOfIdentity(di.id);
    const acc = ids.length ? one<any>(`SELECT * FROM account WHERE customer_id IN (${ids.map(() => "?").join(",")}) ORDER BY created DESC LIMIT 1`, ...ids) : undefined;
    // the session opened by /app/otp/verify (or the second factor) is kept: one sign-in — one session in «Активные сеансы»
    const cur = appSessionOf(req);
    const bearer = String(req.header("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const token = cur?.identityId === di.id ? bearer : await tx(() => openAppSession("phone", nationalOf(di.login_phone), di.id));
    return { account: acc?.id ?? null, accounts: ids.length ? accountsOfCustomers(ids) : [], token, customer: prospectOf(ids), identity: { id: di.id },
      userinfo: { sub: di.id, phone_number: di.login_phone, userAssets: ids.map((c) => ({ entityType: "Customer", entityId: c, role: "Customer" })) } };
  }));
  /* the signed-in subscriber: his TMF720 DigitalIdentity → TMF632 party → TMF629 Customer → TMF666 billing accounts («Мои подключения») */
  r.get("/app/me", h((req) => {
    const s = appSessionOf(req);
    if (!s || s.kind !== "phone") throw new TmfError(401, "Войдите по номеру телефона", "Unauthorized", "AUTH_REQUIRED");
    const di = s.identityId ? identityById(s.identityId) : undefined;
    const ids = customersOfIdentity(di?.id);
    const passkeys = di ? Number(one<any>("SELECT COUNT(*) n FROM di_credential WHERE identity_id=? AND type='passkey' AND status='active'", di.id)?.n ?? 0) : 0;
    return { phone: di?.login_phone ?? `+7${s.subject}`, identity: di ? { id: di.id, status: di.status, passkeys, nickname: identityView(di).nickname } : null,
      customer: prospectOf(ids), accounts: ids.length ? accountsOfCustomers(ids) : [], ...cabinetOf(ids) };
  }));
  r.get("/app/accounts/:id", h((req) => {
    const acc = mustAccount(req.params.id as string, 404);
    const c = getCustomer(acc.customer_id)!;
    const b = balances(acc.id);
    const prods = productsOf(acc.id).filter((p) => p.status !== "cancelled");
    return {
      id: acc.id, paymentType: acc.payment_type, customer: { id: c.id, name: c.name, phone: c.phone },
      /** one month of every live service of the account (internet + SIM + ТВ+, the promotion counted): what «оплата за 1 месяц» pays */
      monthMinor: monthlyNeed(acc.id),
      // the other connections of the same cabinet (TMF720 identity of the party), not every customer with the same contact phone
      accounts: accountsOfCustomers((() => { const p = one<any>("SELECT d.id FROM customer c JOIN digital_identity d ON d.party_id=c.party_id AND d.status='active' WHERE c.id=?", c.id); return p ? customersOfIdentity(p.id) : [c.id]; })()),
      access: explainAccess(acc.id), balances: b,
      products: prods.map((p) => ({ id: p.id, name: p.name, status: p.status, offeringId: p.productOffering?.id, profile: charOf(p, "bandwidthProfile"), tariffProfile: profileOf(offering(p.productOffering?.id ?? "")) ?? null, accessProfile: charOf(p, "accessProfile"),
        activationDate: charOf(p, "activationDate") ?? null, ontSerial: charOf(p, "ontSerial") ?? null, activationState: charOf(p, "activationState") ?? null, fulfilError: charOf(p, "fulfilError") || null,
        // 15.12: ONT поставил инсталлятор DALACOM (не предустановлен застройщиком по адресу) — при отключении его заберут (демонтаж, правило 13.12)
        ontReturn: !!charOf(p, "ontSerial") && !ontBySerial(String(charOf(p, "ontSerial"))), wifiSsid: charOf(p, "wifiSsid") ?? null, wifiPasswordSet: !!charOf(p, "wifiPasswordSet"), lineReady: charOf(p, "activationState") === "techReady" && !p.startDate, prepayNeedMinor: charOf(p, "prepayNeedMinor") ?? null, prepayPaid: !!charOf(p, "prepayPaidAt"), requestedStartDate: charOf(p, "requestedStartDate") ?? null, price: p.productOffering?.id ? productPriceOn(p, p.productOffering.id, clock.today())?.amountMinor ?? null : null, contractTermMonths: charOf(p, "contractTermMonths") ?? null,
        // TMF671 promotion still running on this product (its TMF637 productPriceAlteration): the next month's price and which month it is
        promo: (() => { const g = p.productOffering?.id ? productPriceOn(p, p.productOffering.id, clock.today())?.amountMinor : undefined;
          return g ? promoState(p, g, acc.payment_type === "postpaid") : null; })() })),
      bills: billsOf(acc.id).reverse().slice(0, 6),
      orders: ordersOf(acc.id).map((o) => orderTracker(o.id)),
      messages: messagesOf(acc.id).slice(0, 20), installSms: appSessionOf(req)?.kind === "phone" ? demoInstallSms(acc.id) : null,   // демо-стенд, только сам абонент (не CRM): входящее SMS с кодом подтверждения монтажа (только приложению абонента)
      paymentMethods: methodsOf(acc.id), autopay: autopayMethod(acc.id)?.id ?? null,
      next: nextCharge(acc.id, acc.payment_type),
      /** Hold (7–90 days, ≤ 90 per 365) now, or whether one can be taken */
      hold: holdView(acc.id), today: clock.today(),
      /** a planned disconnection (end of the paid period) and when the paid period ends — for «Отключить интернет» */
      disconnect: (() => { const d = plannedDisconnect(acc.id); return d ? { id: d.id, date: d.effective_date } : null; })(), paidUntil: paidUntil(acc.id),
      /** a new tenant asks for this ONT (QR tenant change): the answer is due before the deadline */
      takeover: acc.status === "CLOSED" ? null : takeoverForOld(acc.id),
      /** postpaid → prepaid requested: the sum to pay today (D-06); prepaid → postpaid is immediate */
      switchRequest: acc.payment_type === "postpaid" && acc.switch_request ? switchQuote(acc.id) : null,
      /** WFM_MODE=tech: OSS asked for a visit after 3 failed autotests (no truck roll) — the subscriber picks the time (TMF646) */
      visitRequest: wfmTech() ? visitRequestOfAccount(acc.id) : null,
      status: acc.status,
    };
  }));

  /* the subscriber's own cabinet in the app / Wi-Fi portal: Wi-Fi of the ONT, upgrade from the free 1 Mbit/s */
  /* the presenter panel above the three columns (prompt «демо-стенд», §2): «проверка не пройдёт» and «Начать заново».
     Demo only (DEMO_LOGINS) — in production the route does not exist. */
  r.get("/app/demo/presenter", h(() => { if (!ACCESS.demoLogins) throw new TmfError(404, "Недоступно", "Not Found", "NOT_FOUND"); return { failsFirst: testFailsFirst() }; }));
  r.post("/app/demo/presenter", h(async (req) => {
    if (!ACCESS.demoLogins) throw new TmfError(404, "Недоступно", "Not Found", "NOT_FOUND");
    if (req.body?.failsFirst !== undefined) setTestFailsFirst(!!req.body.failsFirst);
    if (req.body?.restart) { await seedStand(); return { failsFirst: testFailsFirst(), restarted: true, today: clock.today() }; }
    return { failsFirst: testFailsFirst() };
  }));
  /* «Что происходит внутри» — the centre column of the wide screen: CRM / OSS / WFM / Биллинг lanes and the log (prompt «демо-стенд», §2, §6) */
  r.get("/app/accounts/:id/inside", h((req) => insideView(String(req.params.id))));
  /* the full house card of the CRM map (13.12 §4): staff with the «account» read right; personal and financial data — never public */
  r.get("/houses/:id/card", h((req) => houseCard(String(req.params.id))));
  r.get("/app/accounts/:id/events", h((req) => accountEvents(String(req.params.id), Math.max(0, Number(req.query.after ?? 0) || 0))));
  // a mass outage on this account's line right now (TMF656 from OSS → TMF681 sent): the app shows a banner until «связь восстановлена»
  r.get("/app/accounts/:id/outage", h((req) => outageOfAccount(mustAccount(req.params.id as string, 404).id)));
  // the same for a house that is only being chosen (no order, no sign-in): whether there is an outage there now, nothing about the network
  r.get("/app/addresses/:id/outage", h((req) => outageAtAddress(String(req.params.id), req.query.flat ? String(req.query.flat) : undefined)));
  /* Wi-Fi name and password → ONT via OSS (ACS / TR-069). The password is never stored in BSS, the journal or notifications;
     the app shows «сохранено» only after OSS confirms (tech module), or the ACS simulator — labelled as such. ONT offline → 409 ONT_OFFLINE. */
  r.post("/app/accounts/:id/wifi", h(async (req) => {
    const acc = mustAccount(req.params.id as string, 404);
    const p = productsOf(acc.id).find((x) => x.status === "active" || x.status === "created");
    if (!p) throw new TmfError(422, "Нет подключённой услуги", "Unprocessable Entity", "NO_PRODUCT");
    const ssid = String(req.body?.ssid ?? "").trim(), pw = String(req.body?.password ?? "");
    if (!ssid || ssid.length > 32) throw new TmfError(422, "Имя сети: от 1 до 32 символов", "Unprocessable Entity", "WIFI_SSID");
    if (pw.length < 8 || pw.length > 63) throw new TmfError(422, "Пароль Wi-Fi: от 8 до 63 символов", "Unprocessable Entity", "WIFI_PASSWORD");
    const order = charOf(p, "techOrderId"), ont = charOf(p, "ontSerial") ?? "";
    let source: "tech" | "simulator", confirmedAt: string, reply: string;
    if (OSS.mode === "tech" && order) {
      let r: globalThis.Response;
      try {
        r = await fetch(`${OSS.techUrl}/api/integration/service-events`, { method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${OSS.techToken}` },
          body: JSON.stringify({ event_id: `WIFI-${p.id}-${Date.now()}`, order_id: order, type: "wifi_config", ssid, password: pw, occurred_at: new Date().toISOString() }), signal: AbortSignal.timeout(8000) });
      } catch (err: any) {
        throw new TmfError(503, "Техучёт сейчас недоступен — настройки не отправлены, попробуйте позже", "Service Unavailable", "OSS_UNAVAILABLE");
      }
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false || j.applied === false) {
        const code = j?.error?.code ?? `HTTP ${r.status}`;
        if (code === "ONT_OFFLINE") throw new TmfError(409, "Роутер сейчас не в сети — настройки не применены. Проверьте питание роутера и повторите.", "Conflict", "ONT_OFFLINE");
        throw new TmfError(r.status >= 500 ? 503 : 409, `Роутер не подтвердил настройки: ${j?.error?.message ?? code}`, "Conflict", "WIFI_NOT_APPLIED");
      }
      source = "tech"; confirmedAt = j.confirmed_at ?? new Date().toISOString(); reply = `техучёт ${order}: ${j.message ?? "настройки применены"}`;
    } else {
      // simulator: honest about the line — an open outage on this account means the ONT cannot be reached
      const last = one<any>("SELECT kind FROM notification WHERE account_id=? AND kind IN ('outage','outage_over') ORDER BY created DESC, rowid DESC LIMIT 1", acc.id);
      if (last?.kind === "outage") throw new TmfError(409, "Роутер сейчас не в сети (авария на линии) — настройки не применены. Повторите после восстановления связи.", "Conflict", "ONT_OFFLINE");
      if (OSS_SIM_DELAY_MS > 0) await new Promise((res) => setTimeout(res, Math.min(OSS_SIM_DELAY_MS, 1500)));
      source = "simulator"; confirmedAt = new Date().toISOString(); reply = `СИМУЛЯТОР ACS: Wi-Fi «${ssid}» применён на ONT ${ont} (TR-069 SetParameterValues), команда на оборудование не отправлялась`;
    }
    await tx(() => {
      const cur: any = repo.get(C.product[0], C.product[1], p.id) ?? p;
      repo.upsert(C.product[0], C.product[1], { ...cur, productCharacteristic: setChars(cur.productCharacteristic, { wifiSsid: ssid, wifiPasswordSet: true, wifiConfirmedAt: confirmedAt }) });
      journal(acc.id, "ORDER", `Wi-Fi «${ssid}»: абонент задал имя и пароль в приложении — ${reply}; пароль в BSS не хранится`, { refType: "Product", refId: p.id });
      notify(acc.id, "wifi_changed", `wifi:${Date.now()}`, `Wi-Fi сети «${ssid}» обновлён. Если это были не вы — позвоните 7799.`);
    });
    return { ssid, passwordSet: true, applied: true, confirmedAt, source, message: reply };
  }));
  /* payment model in the app: prepaid ↔ postpaid (D-06, only at zero debt) */
  r.post("/app/accounts/:id/visit", h((req) => { mustAccount(req.params.id as string, 404); return bookFixVisit(String(req.params.id), req.body ?? {}); }));
  r.post("/app/accounts/:id/payment-model", h((req) => tx(() => changePaymentModel(String(req.params.id), String(req.body?.model ?? "") as any))));
  /* Hold 7–90 days (now or from a date ≤ 30 days ahead), its extension and end; disconnection now or at the end of the paid period */
  r.post("/app/accounts/:id/hold", h((req) => tx(() => startHold(String(req.params.id), { days: req.body?.days, start: req.body?.start, reason: req.body?.reason, type: req.body?.type }))));
  r.post("/app/accounts/:id/hold/extend", h((req) => tx(() => extendHold(String(req.params.id), req.body?.days))));
  r.post("/app/accounts/:id/hold/end", h((req) => tx(() => endHold(String(req.params.id), "subscriber"))));
  r.post("/app/accounts/:id/disconnect", h((req) => tx(() => {
    if (req.body?.confirm !== true) throw new TmfError(422, "Подтвердите отключение", "Unprocessable Entity", "CONFIRM_REQUIRED");
    return disconnect(String(req.params.id), { when: req.body?.when === "periodEnd" ? "periodEnd" : "now", churnReason: req.body?.churnReason ? String(req.body.churnReason).slice(0, 200) : undefined, retentionOffered: !!req.body?.retentionOffered });
  })));
  r.post("/app/accounts/:id/disconnect/cancel", h((req) => tx(() => cancelDisconnect(String(req.params.id)))));
  /* QR tenant change: the previous tenant answers (LEFT / RELOCATE / LIVE_HERE) */
  r.post("/app/accounts/:id/takeover/:tid", h((req) => tx(() => answerTakeover(String(req.params.id), String(req.params.tid), String(req.body?.answer ?? "")))));
  /* QR tenant change: the new tenant (phone confirmed by SMS) asks for an ONT with someone else's contract */
  r.post("/app/takeover", h((req) => {
    const s = appSessionOf(req);
    if (!s || s.kind !== "phone") throw new TmfError(401, "Подтвердите номер телефона SMS-кодом", "Unauthorized", "AUTH_REQUIRED");
    return tx(() => requestTakeover(s.subject, String(req.body?.serial ?? ""), req.body?.name ? String(req.body.name).slice(0, 80) : undefined));
  }));
  const ownTakeover = (req: any) => {
    const s = appSessionOf(req), t = takeoverOf(String(req.params.id));
    if (!s || s.kind !== "phone" || !t || String(t.new_phone) !== String(s.subject).replace(/\D/g, "").slice(-10)) throw new TmfError(404, "Запрос не найден", "Not Found", "NO_TAKEOVER");
    return s;
  };
  r.get("/app/takeover/:id", h((req) => { ownTakeover(req); return tx(() => takeoverView(String(req.params.id))); }));
  r.post("/app/takeover/:id/cancel", h((req) => { const s = ownTakeover(req); return tx(() => cancelTakeover(String(req.params.id), s.subject)); }));
  /* the operator decides a tenant-change dispute by the documents on the flat */
  r.post("/takeover/:id/resolve", h((req) => tx(() => resolveTakeoverDispute(String(req.params.id), req.body?.winner === "new" ? "new" : "old", actor()?.name ?? "оператор"))));
  r.post("/app/accounts/:id/upgrade", h((req) => tx(() => {
    const acc = mustAccount(req.params.id as string, 404);
    const p = productsOf(acc.id).find((x) => x.status === "active");
    if (!p) throw new TmfError(422, "Нет активной услуги", "Unprocessable Entity", "NO_PRODUCT");
    return upgradeFromFree(p.id, String(req.body?.offeringId ?? ""));
  })));

  /* a block of flats (ЖК): its flats with a preinstalled ONT each — free or already connected (no personal data) */
  r.get("/app/addresses/:id/flats", h((req) => {
    const f = flatsOf(String(req.params.id));
    if (!f) throw new TmfError(404, "Это не многоквартирный дом", "Not Found", "NOT_MDU");
    return f;
  }));
  /* the first free preinstalled ONT (the Wi-Fi portal scene and the demo sticker): a flat of a ЖК (coverage.ts MDU) that is not
     connected yet; none while no ЖК is placed */
  r.get("/app/ont/free", h(() => {
    for (const a of allAddresses().filter((x) => x.ontPreinstalled)) {
      const f = a.flats ? flatsOf(a.id)?.flats.find((x) => !x.taken) : undefined;
      const serial = a.flats ? f?.serial : ontSerialOf(a.id);
      const o = serial ? ontBySerial(serial) : undefined;
      if (o && !openTakeover(o.serial) && !repo.list(C.product[0], C.product[1], (x) => charOf(x, "ontSerial") === o.serial && !["terminated", "cancelled"].includes(x.status)).length)
        return { serial: o.serial, flat: o.flat, address: { id: o.address.id, name: o.address.name }, taken: false, takeover: null };
    }
    throw new TmfError(404, "Свободного ONT нет: ONT заранее стоят только в квартирах ЖК, а ЖК ещё не нанесены на схему", "Not Found", "ONT_NOT_FOUND");
  }));
  /* QR code on a preinstalled ONT → its address and flat; taken = already connected */
  r.get("/app/ont/:serial", h((req) => {
    const o = ontBySerial(String(req.params.serial));
    if (!o) throw new TmfError(404, "Этот QR-код не от ONT DALACOM. Отсканируйте наклейку на своём ONT", "Not Found", "ONT_NOT_FOUND");
    const taken = repo.list(C.product[0], C.product[1], (x) => charOf(x, "ontSerial") === o.serial && !["terminated", "cancelled"].includes(x.status)).length > 0;
    // taken by a previous tenant's contract → the app offers the tenant change (doc S5); the request state, without personal data
    const t = openTakeover(o.serial);
    return { serial: o.serial, flat: o.flat, address: { id: o.address.id, name: o.address.name }, taken, takeover: t ? { status: t.status } : null };
  }));

  /* installer app: the jobs WFM assigned to an installer (TMF697 work orders), newest first; actions are TMF697 PATCH */
  r.get("/app/installers", h(() => installers().filter((i) => i.status === "active").map((i) => ({ id: i.id, name: i.name, rating: i.rating, kind: i.kind, ...(ACCESS.demoLogins ? { phone: i.phone ?? null } : {}) }))));
  r.get("/app/installers/:id", h((req) => {
    const i = installerView(String(req.params.id));
    if (!i) throw new TmfError(404, `Инсталлятор ${req.params.id} не найден`, "Not Found", "NOT_FOUND");
    if (wfmTech()) return wfmInstallerView(i);
    const jobs = workOrders((w) => installerOfWO(w) === i.id && w.state !== "cancelled").map((w) => {
      const p = productOfWO(w) ? repo.get(C.product[0], C.product[1], productOfWO(w)!) : undefined;
      const cust = customerView(w.relatedParty?.find((x: any) => x.role === "Customer")?.id ?? "");
      const stage = stageOf(w);
      return { id: w.id, state: w.state, stage, created: w.note?.[0]?.date ?? w.stateChangeDate, slot: w.workOrderItem?.[0]?.work?.deliveryTimeSlot ?? null, requestedStartDate: w.requestedStartDate ?? null,
        address: w.place?.name ?? null, addressId: w.place?.id ?? null, customer: cust ? { name: cust.name, phone: cust.phone } : null, account: w.billingAccount?.id ?? null,
        order: w.order?.[0]?.id ?? null, tariff: p?.name ?? null, profile: p ? profileOf(offering(p.productOffering?.id ?? "")) ?? null : null, productStatus: p?.status ?? null, lineReady: charOf(p, "activationState") === "techReady",
        geo: p ? charOf(p, "geoLocation") ?? null : null, geoAccuracyM: p ? charOf(p, "geoAccuracyM") ?? null : null,
        activationDate: p ? charOf(p, "activationDate") ?? null : null, completionDate: w.completionDate ?? null, note: w.note?.text ?? null,
        declinedBy: rejectedOf(w).map((x: any) => x.description),
        // step 3 of the prompt: the checklist (6 marks + the system's 7th) and the service test — «Выполнено» only after it passed
        checklist: CHECKLIST.map(([key, name]) => ({ key, name, done: checklistOf(w).includes(key) })), systemCheck: SYSTEM_CHECK, test: testView(w) };
    }).sort((a, b) => Number(a.state === "completed") - Number(b.state === "completed") || String(b.id).localeCompare(String(a.id), "en", { numeric: true }));
    return { installer: { id: i.id, name: i.name, phone: i.phone, rating: i.rating, kind: i.kind, availability: i.availability, availableFrom: i.availableFrom, availabilityBy: i.availabilityBy, availabilityDate: i.availabilityDate },
      availabilities: AVAILABILITY, today: clock.today(), jobs };
  }));

  /* the installer sets his own availability from the app (on shift, day off, business trip, sick leave, vacation) —
     the same TMF669 PartyRole characteristic the office changes in the console; WFM and the visit windows read it at once */
  r.post("/app/installers/:id/availability", h(async (req) => {
    const i = installerView(String(req.params.id));
    // WFM №18 (аудит 13.12): отсутствие инсталлятор не ставит себе сам — его работы ушли бы другим без руководителя.
    // Из приложения — только «На смене»; отпуск, больничный, командировка, выходной — заявкой «Сообщить об отсутствии» (подтверждает руководитель полевой службы).
    if (String(req.body?.availability ?? "") !== "onShift")
      throw new TmfError(422, "Отсутствие оформляется заявкой «Сообщить об отсутствии» — её подтверждает руководитель полевой службы", "Unprocessable Entity", "ABSENCE_NEEDS_LEAD");
    return setAvail(String(req.params.id), String(req.body?.availability ?? ""), req.body?.availableFrom ?? null, i ? `${i.name} (сам)` : "инсталлятор");
  }));

  /* the installer reports a step (TMF697 Work.workCharacteristic fieldStage); "done" closes the work order → OSS activation */
  r.post("/app/installers/:id/jobs/:wo/stage", h(async (req) => {
    const stage = String(req.body?.stage ?? ""), wo = String(req.params.wo), me = String(req.params.id);
    if (wfmTech()) {
      // the same buttons, the steps of WFM: Принять → Выехал → На месте (geo) → … → «Выполнено» only after «услуга работает»
      if (stage === "done") {
        const v = await wfmView(wo);
        if (!v?.characteristic?.service_ok) throw new TmfError(409, "«Выполнено» — после того как система подтвердит, что интернет работает: «Монтаж готов — проверить услугу»", "Conflict", "SERVICE_NOT_CONFIRMED");
        return installerAct(me, wo, { action: "complete" });
      }
      const action = ({ accepted: "accept", enRoute: "enroute", onSite: "onsite" } as Record<string, string>)[stage];
      if (!action) throw new TmfError(422, `Шаг ${stage}: accepted | enRoute | onSite | done`, "Unprocessable Entity", "INVALID_STAGE");
      return installerAct(me, wo, { action, lat: req.body?.lat ?? null, lon: req.body?.lon ?? null, accuracy_m: req.body?.accuracyM ?? null });
    }
    if (stage !== "done") return tx(() => setFieldStage(wo, me, stage));
    const w = repo.get("TMF697", "/workOrder", wo);
    if (!w || installerOfWO(w) !== me) throw new TmfError(409, `Наряд ${wo} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
    // rule 8 of the prompt: the installer cannot close the job until the system has confirmed the service works
    if (testView(w)?.state !== "passed") throw new TmfError(409, "«Выполнено» — после того как система подтвердит, что интернет работает: «Монтаж готов — проверить услугу»", "Conflict", "SERVICE_NOT_CONFIRMED");
    await tx(() => attachOnt(w));
    await repo.patch("TMF697", "/workOrder", wo, { state: "completed", note: { author: me, date: clock.nowUtc(), text: "ONT установлен, сигнал в норме" } });
    return { workOrder: wo, stage: "done" };
  }));

  /* the visit on site: the checklist marks and the service test (TMF653-like, up to 3 attempts with a diagnosis) */
  r.post("/app/installers/:id/jobs/:wo/checklist", h((req) => {
    if (wfmTech()) throw new TmfError(409, "В WFM техучёта данные для закрытия собираются действиями наряда: скан, фото, подпись, материалы", "Conflict", "USE_WFM_ACT");
    return tx(() => markChecklist(String(req.params.wo), String(req.params.id), String(req.body?.item ?? ""), req.body?.done !== false));
  }));
  r.post("/app/installers/:id/jobs/:wo/cantfix", h((req) => wfmTech() ? installerAct(String(req.params.id), String(req.params.wo), { action: "cant_fix", reason: String(req.body?.reason ?? "") })
    : tx(() => cantFixWO(String(req.params.wo), String(req.params.id), String(req.body?.reason ?? "")))));
  r.post("/app/installers/:id/jobs/:wo/test", h(async (req) => {
    if (!wfmTech()) return tx(() => startServiceTest(String(req.params.wo), String(req.params.id)));
    // «Монтаж готов» → OSS включает и проверяет услугу (до 3 попыток); после диагностики — «Исправил — повторить тест»
    const v = await wfmView(String(req.params.wo));
    return installerAct(String(req.params.id), String(req.params.wo), { action: v?.characteristic?.service_check?.state === "fail" ? "retest" : "install_ready" });
  }));
  /* WFM_MODE=tech — the mobile workplace of the WFM brief through the tech module (installer session, his own jobs only):
     every step of the work (scan, photo, signature, materials, «Не выполнено», «Абонента нет», «Нужна информация»), the shift
     («Начать смену», «Не выйду», «Не могу продолжить») and the materials on hand (получил / сдал на склад) */
  const needWfm = () => { if (!wfmTech()) throw new TmfError(404, "WFM техучёта не подключён (WFM_MODE=own)", "Not Found", "WFM_OFF"); };
  /* 14.12: монтаж подтверждает абонент одноразовым SMS-кодом (installCode.ts); инсталлятор видит только маску телефона и таймеры */
  r.post("/app/installers/:id/jobs/:wo/confirm-code", h((req) => { return sendInstallCode(String(req.params.id), String(req.params.wo)); }));
  r.post("/app/installers/:id/jobs/:wo/confirm-code/verify", h((req) => { return verifyInstallCode(String(req.params.id), String(req.params.wo), String(req.body?.code ?? "")); }));
  r.post("/app/installers/:id/jobs/:wo/act", h((req) => { needWfm(); const { installer_id: _x, ...b } = req.body ?? {};
    if (b.action === "customer_confirmed" || b.action === "signature") throw new TmfError(403, "Монтаж подтверждается только SMS-кодом абонента: «Отправить SMS-код»", "Forbidden", "USE_SMS_CODE");
    return installerAct(String(req.params.id), String(req.params.wo), b); }));
  r.post("/app/installers/:id/jobs/:wo/demo-issue", h(async (req) => {
    needWfm();
    const v = await wfmView(String(req.params.wo));
    if (v?.assignment?.installer_id !== String(req.params.id)) throw new TmfError(409, `Наряд ${req.params.wo} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
    return installerDemoIssue(String(req.params.wo));
  }));
  r.post("/app/installers/:id/jobs/:wo/file", h((req) => {
    needWfm();
    const w = repo.get("TMF697", "/workOrder", String(req.params.wo));
    if (!w || installerOfWO(w) !== String(req.params.id)) throw new TmfError(409, `Наряд ${req.params.wo} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
    return saveFile(w.id, String(req.body?.kind ?? ""), String(req.body?.dataUrl ?? ""));
  }));
  r.post("/app/installers/:id/shift", h((req) => { needWfm(); return installerShift(String(req.params.id), req.body); }));
  // 14.12 (решение 4): самостоятельное «Получил на складе» без документа склада убрано — получение только приёмкой документа ДП (/uto/accept)
  r.post("/app/installers/:id/materials/:kind", h((req) => { needWfm(); const k = String(req.params.kind);
    if (k === "receive") throw new TmfError(403, "Получение материалов — только приёмкой документа выдачи склада (ДП) в «Материалах».", "Forbidden", "RECEIVE_BY_DOCUMENT_ONLY");
    if (k !== "return") throw new TmfError(404, "return", "Not Found", "NOT_FOUND"); return installerMaterials(String(req.params.id), "return", req.body?.items); }));
  /* 14.12: склад УТО техучёта — документы выдачи на подтверждение («Подтвердить получение», частичный приём, недостача, отказ с причиной),
     «Моё оборудование», сдать на склад; решает УТО (/api/integration/wfm/installer/:id/uto…) */
  r.get("/app/installers/:id/uto", h((req) => { needWfm(); return installerUto(String(req.params.id)); }));
  r.post("/app/installers/:id/uto/accept", h((req) => { needWfm(); const b = req.body ?? {}; return installerUtoAccept(String(req.params.id), { document: String(b.document ?? ""), accept_serials: Array.isArray(b.accept_serials) ? b.accept_serials.map(String) : null, materials: Array.isArray(b.materials) ? b.materials : null, reason: b.reason ? String(b.reason) : null }); }));
  r.post("/app/installers/:id/uto/reject", h((req) => { needWfm(); return installerUtoReject(String(req.params.id), { document: String(req.body?.document ?? ""), reason: String(req.body?.reason ?? "") }); }));
  r.post("/app/installers/:id/uto/return", h((req) => { needWfm(); const b = req.body ?? {}; return installerUtoReturn(String(req.params.id), { warehouse_id: String(b.warehouse_id ?? ""), serials: Array.isArray(b.serials) ? b.serials.map(String) : [], basis: b.basis ? String(b.basis) : null }); }));
  /* photos and signatures of WFM jobs (staff only) */
  r.get("/wfm-files/:wo/:name", (req, res) => {
    const wo = String(req.params.wo), name = String(req.params.name);
    if (!/^WO-[A-Za-z0-9-]+$/.test(wo) || !/^[a-z_]+-\d+\.(png|jpg|webp)$/.test(name) || !existsSync(join(fileDir(wo), name))) { res.status(404).end(); return; }
    res.sendFile(join(fileDir(wo), name));
  });
  r.get("/wfm", h(() => wfmInfo()));
  /* the presenter's switch «проверка не пройдёт» (simulator only; default on) */
  r.get("/oss/demo-test", h(() => ({ failsFirst: testFailsFirst() })));
  r.post("/oss/demo-test", h((req) => { setTestFailsFirst(!!req.body?.failsFirst); return { failsFirst: testFailsFirst() }; }));

  /* the installer cannot come (ill, car, …): WFM reassigns the job to another free installer, the subscriber gets a message */
  r.post("/app/installers/:id/jobs/:wo/decline", h((req) => wfmTech() ? Promise.reject(new TmfError(409, "В WFM техучёта отказа от одной заявки нет: «Не могу продолжить» (снят с линии) или «Не выйду» — WFM переназначит работы", "Conflict", "USE_WFM_SHIFT")) : tx(() => {
    const out = declineWO(String(req.params.wo), String(req.params.id), String(req.body?.reason ?? "other"), req.body?.comment ? String(req.body.comment) : undefined);
    if (out.account) notify(out.account, "order_accepted", `reassign:${out.workOrder}:${out.to.id}`, `Инсталлятор сменился: ${out.from.name} не сможет приехать (${out.reason}). К вам приедет ${out.to.name} в то же время.`, { subject: "Инсталлятор сменился" });
    return out;
  })));

  r.post("/reset", h(async (req) => {
    if (req.body?.empty) { const out = await seedEmpty(req.body?.date ? String(req.body.date) : undefined); return { ok: true, empty: true, ...out }; }
    const ids = await seedDemo(); return { ok: true, today: clock.today(), accounts: ids };
  }));
  return r;
}

export { localDate };

/** WFM_MODE=tech: the installer's day from WFM («Мой день»: today and upcoming, the shift, the materials on hand) + his finished
 *  jobs from the billing mirrors; each job keeps the fields of the own mode and carries the WFM view (wfm) for the steps */
async function wfmInstallerView(i: any) {
  const d = await installerDay(i.id);
  const views = [...(d.today ?? []), ...(d.upcoming ?? [])];
  const jobOf = (w: any, v: any) => {
    const p = w && productOfWO(w) ? repo.get(C.product[0], C.product[1], productOfWO(w)!) : undefined;
    const cust = w ? customerView(w.relatedParty?.find((x: any) => x.role === "Customer")?.id ?? "") : undefined;
    return { id: v?.id ?? w.id, state: v?.state ?? w.state, stage: w ? stageOf(w) : "assigned", created: v?.order_date ?? w?.stateChangeDate, slot: w?.workOrderItem?.[0]?.work?.deliveryTimeSlot ?? null,
      requestedStartDate: w?.requestedStartDate ?? v?.requested_start_date ?? null, address: w?.place?.name ?? v?.address?.name ?? null, addressId: w?.place?.id ?? null,
      customer: { name: cust?.name ?? v?.customer ?? null, phone: cust?.phone ?? v?.contact ?? null }, account: w?.billingAccount?.id ?? null, order: w?.order?.[0]?.id ?? null,
      tariff: p?.name ?? null, profile: p ? profileOf(offering(p.productOffering?.id ?? "")) ?? null : null, productStatus: p?.status ?? null, lineReady: charOf(p, "activationState") === "techReady",
      geo: p ? charOf(p, "geoLocation") ?? null : null, geoAccuracyM: p ? charOf(p, "geoAccuracyM") ?? null : null, activationDate: p ? charOf(p, "activationDate") ?? null : null,
      completionDate: w?.completionDate ?? v?.completion_date ?? null, note: v?.state_reason ?? w?.note?.text ?? null, declinedBy: [], checklist: [], systemCheck: SYSTEM_CHECK, test: w ? testView(w) : null, wfm: v ?? null,
      // what the finished job is really waiting for: the first payment, a refusal of OSS, or OSS itself
      activation: !p || p.status === "active" ? null : (() => {
        const e = one<any>("SELECT status, last_error FROM oss_event WHERE product_id=? AND action='activate' ORDER BY created DESC, id DESC LIMIT 1", p.id);
        if (charOf(p, "activationState") === "techReady" && !charOf(p, "prepayPaidAt")) return { state: "payment", needMinor: Number(charOf(p, "prepayNeedMinor") ?? 0) };
        return e?.status === "failed" ? { state: "failed", error: e.last_error ?? null } : { state: "running" }; })(),
      port: v?.port ?? w?.workOrderItem?.[0]?.work?.workCharacteristic?.find((x: any) => x.name === "connectionPort")?.value ?? null };
  };
  const seen = new Set(views.map((v: any) => v.id));
  const jobs = [...views.map((v: any) => jobOf(repo.get("TMF697", "/workOrder", v.id), v)),
    ...workOrders((w) => isTechMirror(w) && installerOfWO(w) === i.id && !seen.has(w.id) && w.state !== "cancelled").map((w) => jobOf(w, null))]
    // 14.12 (the user): the newest assigned job is on top; finished ones go to the end
    .sort((a, b) => Number(a.state === "completed") - Number(b.state === "completed") || String(b.created ?? "").localeCompare(String(a.created ?? "")));
  return { wfm: "tech", installer: { id: i.id, name: i.name, phone: i.phone, rating: i.rating, kind: i.kind, availability: i.availability, availableFrom: i.availableFrom },
    availabilities: AVAILABILITY, today: localDate(new Date()), jobs, shift: d.shift ?? null, materials: d.materials ?? null };
}

/** the next charge of an account for the cabinet, by the billing's own rules (nothing new is decided here):
 *  prepaid  — the next debit of the cycle (prepaid_cycle.next_date, spec §6.1): the price on that day vs the available balance;
 *  postpaid — the bill for the current postpaid month (from the connection day: 13.12–12.01 → bill 13.01, due 22.01;
 *             planLines: Hold and minimal-access days not charged), less the advance already paid. An estimate: the days left
 *             in the month are counted as full access. */
function nextCharge(accountId: string, paymentType: string) {
  const b = balances(accountId);
  if (paymentType === "prepaid") {
    const live = liveProducts(accountId);
    const dates = live.map((p) => cycleOf(p.id)?.next_date as string | undefined).filter((d): d is string => !!d).sort();
    if (!dates.length) return null;
    const date = dates[0];
    const amountMinor = live.filter((p) => cycleOf(p.id)?.next_date === date).reduce((a, p) => a + monthlyOf(p, date), 0);
    // a missed debit day (not enough money): the debit waits for a top-up (spec §6.2–6.3), it is due now, not on a date
    // the calculator of the cabinet: every service with its own next debit (promotion counted) — what is debited when, and for what
    const parts = live.map((p) => { const d = cycleOf(p.id)?.next_date as string | undefined; const g = productPriceOn(p, p.productOffering.id, d ?? date)?.amountMinor ?? 0; const promo = promoState(p, g, false);
      return { productId: p.id, name: p.name, date: d ?? null, amountMinor: d ? monthlyOf(p, d) : 0, grossMinor: g, promo: promo ? { percentage: promo.percentage, month: promo.month, months: promo.months } : null }; })
      .sort((x, y) => (x.date ?? "9").localeCompare(y.date ?? "9"));
    return { kind: "debit", date, waiting: date < clock.today(), amountMinor, availableMinor: b.available, shortMinor: Math.max(0, amountMinor - b.available), parts };
  }
  const cyc = postCycleOf(accountId);
  if (!cyc) return null;
  const period = cyc.key;
  let amountMinor = 0;
  try { amountMinor = productsOf(accountId).flatMap((p) => planLines(p, cyc)).reduce((a, l) => a + l.amountMinor, 0); } catch { /* no price for a part of the month */ }
  if (!amountMinor) return null;
  const billDate = addDays(cyc.end, 1);
  const creditMinor = b.unappliedPayments + b.unappliedCredit;
  return { kind: "bill", period, date: billDate, dueDate: dueDateOf(billDate), amountMinor, creditMinor, toPayMinor: Math.max(0, amountMinor - creditMinor), estimate: true };
}

/** the app session of a request (Bearer app_… token), if any */
function appSessionOf(req: any) {
  const auth = String(req.header?.("authorization") ?? "");
  return /^Bearer\s+/i.test(auth) ? appSessionByToken(auth.replace(/^Bearer\s+/i, "").trim()) : undefined;
}
/** the TMF629 Customer of a confirmed phone (the newest): Prospective until the first order, then Approved */
function prospectOf(customerIds: string[]) {
  const id = customerIds.at(-1);
  if (!id) return null;
  const c = repo.get("TMF629", "/customer", id);
  return { id, name: getCustomer(id)?.name ?? c?.name ?? id, status: c?.status ?? null };
}
/** the cabinet of one sign-in, read from TM Forum resources of its customers only:
 *  profile (TMF632 Individual), saved places and notification preferences (TMF629 Customer.characteristic), orders (TMF622),
 *  requests to support (TMF621 TroubleTicket), signed contracts (TMF651 Agreement) */
function cabinetOf(ids: string[]) {
  const own = (refs: any[] | undefined) => (refs ?? []).some((p: any) => ids.includes(String(p?.id)));
  const cid = ids.at(-1);
  const cust = cid ? repo.get("TMF629", "/customer", cid) : undefined;
  const ind = cust?.engagedParty?.id ? repo.get("TMF632", "/individual", String(cust.engagedParty.id)) : undefined;
  const ch = (n: string) => (cust?.characteristic ?? []).find((c: any) => c.name === n)?.value;
  const email = (ind?.contactMedium ?? cust?.contactMedium ?? []).find((m: any) => m.mediumType === "email")?.characteristic?.emailAddress ?? null;
  return {
    customerCharacteristic: cust?.characteristic ?? [],
    profile: cust ? { customerId: cust.id, individualId: ind?.id ?? null, givenName: ind?.givenName ?? null, familyName: ind?.familyName ?? null, email, status: cust.status ?? null } : null,
    places: (ch("savedPlaces") as any[] | undefined) ?? [],
    notificationPreferences: { sms: true, push: true, news: false, ...((ch("notificationPreferences") as any) ?? {}) },
    orders: repo.list(C.order[0], C.order[1], (o) => own(o.relatedParty)).map((o) => ({
      id: o.id, state: o.state, orderDate: o.orderDate, requestedStartDate: o.requestedStartDate ?? null,
      items: (o.productOrderItem ?? []).map((i: any) => i.product?.name ?? i.productOffering?.name ?? i.productOffering?.id),
      place: (o.productOrderItem ?? []).map((i: any) => i.product?.place?.[0]?.name).find(Boolean) ?? null,
      monthly: (o.orderTotalPrice ?? []).find((p: any) => p.priceType === "recurring")?.price?.taxIncludedAmount?.value ?? null,
      // the installer's visit (TMF646 Appointment) and who comes (TMF697 work order → TMF669 Installer)
      ...(() => {
        const it = (o.productOrderItem ?? []).find((i: any) => i.appointment?.id);
        const apt = it ? repo.get("TMF646", "/appointment", String(it.appointment.id)) : undefined;
        const wo = it?.product?.id ? workOrderOfProduct(String(it.product.id)) : undefined;
        const inst = wo ? installerOfWO(wo) : undefined;
        return { visit: apt ? { start: apt.validFor?.startDateTime ?? null, end: apt.validFor?.endDateTime ?? null, status: apt.status } : null,
          installer: inst ? installers().find((x: any) => x.id === inst)?.name ?? null : null, workOrderState: wo?.state ?? null };
      })(),
    })).sort((a, b) => String(b.orderDate).localeCompare(String(a.orderDate))),
    tickets: repo.list("TMF621", "/troubleTicket", (t) => own(t.relatedParty)).map((t) => ({ id: t.id, name: t.name, description: t.description, status: t.status, ticketType: t.ticketType, creationDate: t.creationDate,
      replies: (t.note ?? []).map((n: any) => ({ author: n.author ?? "Поддержка DALACOM", date: n.date ?? null, text: n.text })) }))
      .sort((a, b) => String(b.creationDate).localeCompare(String(a.creationDate))),
    agreements: repo.list("TMF651", "/agreement", (a) => own(a.engagedParty)).map((a) => ({ id: a.id, name: a.name, status: a.status, documentNumber: a.documentNumber ?? null,
      initialDate: a.initialDate, startDate: a.agreementPeriod?.startDateTime ?? null, items: (a.agreementItem?.[0]?.productOffering ?? []).map((p: any) => p.name ?? p.id),
      url: repo.get("TMF651", "/agreementSpecification", String(a.agreementSpecification?.id ?? ""))?.attachment?.[0]?.url ?? null }))
      .sort((a, b) => String(b.initialDate).localeCompare(String(a.initialDate))),
  };
}
/** the billing accounts (ЛС) of one sign-in: address, tariff, state — for the account switcher in the app */
function accountsOfCustomers(customerIds: string[]) {
  if (!customerIds.length) return [];
  return all<any>(`SELECT id, payment_type FROM account WHERE customer_id IN (${customerIds.map(() => "?").join(",")}) ORDER BY created`, ...customerIds).map((a) => {
    const p = productsOf(a.id).filter((x) => x.status !== "cancelled").at(-1);
    return { id: a.id, paymentType: a.payment_type, address: p?.place?.[0]?.name ?? null, tariff: p?.name ?? null, status: p?.status ?? null };
  });
}
