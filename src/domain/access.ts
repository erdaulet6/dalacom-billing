/**
 * Billing blueprint v2 (№16–19, №34, №42): unpaid → MINIMAL ACCESS (1 Mbit/s + whitelist) for both models, never a full cut;
 * the product stays active, only its access mode changes. Billing does not command the network: it raises a TMF622 product
 * order (action modify, characteristic accessMode = minimal | full); OSS executes it (service order in OSS — here the queue
 * below: the DALACOM tech module or the simulator) and the mode is recorded on the TMF637 product.
 *
 * Access decisions (billing, BSS) and their execution in OSS — kept apart, as TM Forum separates them:
 *  - the DECISION is the account's access_state (billing restricts/restores the moment the rule fires);
 *  - the FACT is the last CONFIRMED OSS command; TMF637 products turn suspended/active only on confirmation.
 * Every decision becomes an OSS command (oss_event) processed by a queue with retries:
 *  - channel "tech": DALACOM tech-accounting module (POST /api/integration/service-events, contract from its INTEGRATION.md);
 *  - channel "simulator": the local OSS simulator (also used for products not linked to a tech order).
 * Commands (agreed with the tech module):
 *  - unpaid (both models) → profile_change WELCOME-1M (minimal access), paid → profile_change back to the tariff profile;
 *  - prepaid without money → profile_change to WELCOME-1M (Free 1 Mbit/s, the line is NOT cut) / back to the tariff profile;
 *  - activate → new subscription: charging starts on the confirmed activation date (TMFS005: "costs are due from the date
 *    a product status is updated to activated"); profile_change on a tariff change.
 */
import { DUNNING, OSS, OSS_SIM_DELAY_MS, SPEC } from "../config.ts";
import { addDays, clock, diffDays } from "../clock.ts";
import { openAttention, resolveAttention } from "./attention.ts";
import { afterCommit, all, one, run, seqId, tx } from "../db.ts";
import { publish } from "../engine/events.ts";
import { repo } from "../engine/repo.ts";
import { fmt } from "../money.ts";
import { productPriceOn, trialDaysOf } from "./catalog.ts";
import { balances, getAccount, productsOf, syncAccount, syncProductStatuses, charOf, activateProduct, setChars, availableBalance, type Account } from "./accounts.ts";
import { C, journal, RU_REASON } from "./common.ts";
import { dateOf } from "./accounts.ts";
import { closeWOOnActivation, workOrderOfProduct } from "./workorders.ts";
import { notify } from "./notify.ts";
import { liveProducts, monthlyOf, onPrepaidActivated } from "./cycle.ts";
import { tryAutopay } from "./paymethods.ts";
import { hrefOf } from "../engine/repo.ts";
import { syncOrdersForProduct } from "./orders.ts";
import { serviceOf, tmfAttempt } from "./tmfoss.ts";

type Refs = { billId?: string; paymentId?: string; walletOpId?: string };

/* ───────────── simulator controls (demo: show failures and retries) ───────────── */
export const simulator = { failNext: 0, hold: false, lastError: "Таймаут ответа BNG (симуляция сбоя OSS)" };

/* ───────────── facts ───────────── */

/** actual access state = last confirmed restrict/restore command */
export function confirmedAccess(accountId: string): { state: "active" | "restricted"; at?: string; commandId?: string } {
  const e = one<any>("SELECT id, action, confirmed FROM oss_event WHERE account_id=? AND action IN ('restrict','restore') AND status='confirmed' ORDER BY created DESC, id DESC LIMIT 1", accountId);
  return e ? { state: e.action === "restrict" ? "restricted" : "active", at: e.confirmed, commandId: e.id } : { state: "active" };
}
export function pendingAccessCommand(accountId: string) {
  return one<any>("SELECT * FROM oss_event WHERE account_id=? AND action IN ('restrict','restore') AND status<>'confirmed' ORDER BY created DESC, id DESC LIMIT 1", accountId);
}

export function ossDoc(id: string) {
  const e = one<any>("SELECT * FROM oss_event WHERE id=?", id)!;
  return {
    id: e.id, account: e.account_id, action: e.action, command: e.command, profile: e.profile, reasonCode: e.reason_code, reason: e.reason,
    effectiveAt: e.effective_at, bill: e.bill_id, payment: e.payment_id, walletOperation: e.wallet_op_id, product: e.product_id, techOrderId: e.tech_order_id,
    products: JSON.parse(e.products), channel: e.channel, status: e.status, attempts: e.attempts, lastError: e.last_error, nextAttempt: e.next_attempt,
    ossResponse: e.oss_response, createdAt: e.created, confirmedAt: e.confirmed,
  };
}

/* ───────────── decisions → commands ───────────── */

/** while demo history is replayed, commands go to the simulator; the current state is then synced to the tech module */
export const channelState = { forceSimulator: false };
function channelFor(products: any[]) {
  if (channelState.forceSimulator) return "simulator" as const;
  if (OSS.mode === "tmf") return products.some((p) => serviceOf(p) || charOf(p, "techOrderId")) ? "tmf" as const : "simulator" as const;
  return OSS.mode === "tech" && products.some((p) => charOf(p, "techOrderId")) ? "tech" as const : "simulator" as const;
}

/**
 * Send the CURRENT access state of every account linked to tech orders to the tech module
 * (after loading demo data or after switching OSS_MODE to tech). Idempotent on the tech side by event_id.
 */
export function syncToTech(): string[] {
  if (OSS.mode === "simulator") return [];
  const ids: string[] = [];
  for (const a of all<any>("SELECT * FROM account ORDER BY id")) {
    const products = productsOf(a.id).filter((p) => p.startDate && !["terminated", "cancelled"].includes(p.status) && (OSS.mode === "tmf" ? serviceOf(p) : charOf(p, "techOrderId")));
    if (!products.length) continue;
    const acc = getAccount(a.id)!;
    const restricted = acc.access_state === "restricted";
    const command = restricted ? "commercial_block" : "commercial_unblock";
    const profile = restricted ? OSS.limitedProfile : charOf(products[0], "bandwidthProfile");
    ids.push(enqueue(acc, restricted ? "restrict" : "restore", { command, profile, code: restricted ? (acc.access_reason ?? "overdue") : "sync", reason: `Синхронизация состояния с техучётом DALACOM: ${restricted ? "доступ ограничен" : "доступ открыт"}`, products }));
  }
  if (ids.length) journal(null, "OSS_ERROR", `Синхронизация с техучётом: отправлено команд ${ids.length} (${ids.join(", ")})`, { refType: "OssEvent", refId: ids[0] });
  return ids;
}

export type OssAction = "restrict" | "restore" | "activate" | "hold" | "unhold" | "release";
/** Hold (hold / unhold) and the subscriber's disconnection (release) are handled in hold.ts; it registers here (no import cycle) */
export const ossHooks: { onConfirmed?: (e: any) => void } = {};
export function enqueue(acc: Account, action: OssAction, o: { command: string; profile?: string | null; code: string; reason: string; refs?: Refs; product?: any; products?: any[]; orderId?: string }) {
  const id = seqId("OSS");
  const products = o.products ?? (o.product ? [o.product] : productsOf(acc.id).filter((p) => !["terminated", "cancelled"].includes(p.status) && p.startDate));
  const channel = channelFor(products);
  run(`INSERT INTO oss_event (id, account_id, action, command, profile, reason_code, reason, effective_at, bill_id, payment_id, wallet_op_id, product_id, tech_order_id, products,
        channel, status, attempts, next_attempt, created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'sent',0,?,?)`,
    id, acc.id, action, o.command, o.profile ?? null, o.code, o.reason, clock.nowIso(), o.refs?.billId ?? null, o.refs?.paymentId ?? null, o.refs?.walletOpId ?? null,
    o.product?.id ?? null, o.product ? charOf(o.product, "techOrderId") ?? null : null, JSON.stringify(products.map((p) => p.id)), channel,
    new Date(Date.now() + OSS_SIM_DELAY_MS).toISOString(), new Date().toISOString());
  if (o.orderId) run("UPDATE oss_event SET product_order_id=? WHERE id=?", o.orderId, id);
  publish("OSS", "AccessCommand", "Create", ossDoc(id));
  afterCommit(() => setTimeout(() => { void processOss(); }, OSS_SIM_DELAY_MS + 5));
  return id;
}

const tariffProfileOf = (accountId: string) => productsOf(accountId).map((p) => charOf(p, "bandwidthProfile")).find(Boolean) ?? null;

/** TMF622 product order (modify): the access mode of every live subscription of the account */
function accessModeOrder(accountId: string, mode: "minimal" | "full", reason: string): string {
  const acc = getAccount(accountId)!;
  const prods = productsOf(accountId).filter((p) => p.startDate && !["terminated", "cancelled"].includes(p.status));
  const id = seqId("SO");
  const cust = repo.get("TMF629", "/customer", acc.customer_id);
  repo.upsert(C.order[0], C.order[1], {
    id, category: "accessModeChange", description: `${mode === "minimal" ? "Перевод на минимальный доступ (1 Мбит/с + белый список)" : "Возврат полного доступа"}: ${reason}`,
    state: "inProgress", orderDate: clock.nowIso(), requestedStartDate: clock.nowIso(), priority: "1",
    billingAccount: { id: acc.id, href: hrefOf(C.account[0], C.account[1], acc.id), "@referredType": "BillingAccount" },
    relatedParty: [{ id: acc.customer_id, href: hrefOf("TMF629", "/customer", acc.customer_id), name: cust?.name, role: "Customer", "@referredType": "Customer" }],
    channel: [{ id: "BILLING", name: "billing", "@referredType": "SalesChannel" }],
    productOrderItem: prods.map((p, i) => ({ id: String(i + 1), action: "modify", state: "inProgress",
      product: { id: p.id, href: p.href, name: p.name, productCharacteristic: [{ name: "accessMode", value: mode, valueType: "string" }], "@referredType": "Product" } })),
    "@type": "ProductOrder",
  });
  return id;
}

/* ───────────── access mode: decision → TMF622 order → confirmation (spec v1.2.1 §4, D-01) ───────────── */

export type Mode = "FULL" | "MIN";
export type ModeReason = "INSUFFICIENT_FUNDS" | "OVERDUE" | "PAID" | "RETRY" | "SYNC";
/** the last CONFIRMED mode of the account (BillingAccount.access_mode) */
export const modeOf = (acc: Account): Mode => (acc.access_state === "restricted" ? "MIN" : "FULL");
export const activeModeOrder = (accountId: string) => one<any>("SELECT * FROM access_mode_change WHERE account_id=? AND status='REQUESTED' ORDER BY requested_at DESC, id DESC LIMIT 1", accountId);
const queuedModeOrders = (accountId: string) => all<any>("SELECT * FROM access_mode_change WHERE account_id=? AND status='QUEUED' ORDER BY requested_at, id", accountId);
const codeOf = (r: ModeReason, acc: Account) => (r === "OVERDUE" ? "overdue" : r === "INSUFFICIENT_FUNDS" ? "insufficient_funds" : acc.payment_type === "prepaid" ? "insufficient_funds" : "overdue");

/** NOTE_MIN / NOTE_PAID_RESTORING — texts of the reference model 1.2.1 */
export const NOTE_MIN = "Минимальный доступ — пополните баланс. Интернет 1 Мбит/с, приложение Dalacom, Kaspi и банки — на полной скорости";
export const NOTE_PAID_RESTORING = "Оплата получена, полная скорость восстанавливается";

/**
 * Ask for an access mode. One order per account at a time: while one runs, a different target is queued behind it.
 * Nothing changes in billing until Product Inventory confirms the mode (TMF637 ProductAttributeValueChangeEvent).
 */
export function requestMode(accountId: string, target: Mode, reason: ModeReason, note: string, refs: Refs = {}): string | undefined {
  const acc = getAccount(accountId)!;
  const running = activeModeOrder(accountId);
  if (running) {
    if (running.to_mode !== target && !queuedModeOrders(accountId).some((q) => q.to_mode === target)) {
      const id = seqId("AMC");
      run("INSERT INTO access_mode_change (id, account_id, from_mode, to_mode, reason, note, series, status, requested_at) VALUES (?,?,?,?,?,?,?, 'QUEUED', ?)",
        id, accountId, running.to_mode, target, reason, note, acc.mode_series ?? 0, clock.nowIso());
      journal(accountId, "ACCESS_MODE", `Заказ на режим ${target} поставлен в очередь (${id}): выполняется заказ ${running.product_order_id} на ${running.to_mode}`, { refType: "AccessModeChange", refId: id });
    }
    return;
  }
  if (target === modeOf(acc)) return;
  return sendModeOrder(accountId, target, reason, note, refs);
}

/** a new series: TMF622 ProductOrder (modify accessMode) + the OSS service command, up to MODE_ORDER_MAX_RETRIES attempts */
function sendModeOrder(accountId: string, target: Mode, reason: ModeReason, note: string, refs: Refs = {}, queuedId?: string): string {
  const acc = getAccount(accountId)!;
  const series = Number(acc.mode_series ?? 0) + 1;
  run("UPDATE account SET mode_series=? WHERE id=?", series, accountId);
  const mode = target === "MIN" ? "minimal" : "full";
  const order = accessModeOrder(accountId, mode, note);
  const code = codeOf(reason, acc);
  const id = enqueue(getAccount(accountId)!, target === "MIN" ? "restrict" : "restore", {
    command: target === "MIN" ? "commercial_block" : "commercial_unblock", profile: target === "MIN" ? OSS.limitedProfile : tariffProfileOf(accountId), code: reason === "SYNC" ? "sync" : code, reason: note, refs, orderId: order,
  });
  const amc = queuedId ?? seqId("AMC");
  if (queuedId) run("UPDATE access_mode_change SET status='REQUESTED', series=?, product_order_id=?, oss_event_id=?, requested_at=?, from_mode=? WHERE id=?", series, order, id, clock.nowIso(), modeOf(acc), amc);
  else run("INSERT INTO access_mode_change (id, account_id, from_mode, to_mode, reason, note, product_order_id, oss_event_id, series, attempts, status, requested_at) VALUES (?,?,?,?,?,?,?,?,?,0,'REQUESTED',?)",
    amc, accountId, modeOf(acc), target, reason, note, order, id, series, clock.nowIso());
  journal(accountId, target === "MIN" ? "ACCESS_RESTRICT" : "ACCESS_RESTORE",
    `Решение биллинга: ${target === "MIN" ? `минимальный доступ (${RU_REASON[code]})` : "полный доступ"} — ${note}. Заказ ${order} (TMF622 modify, accessMode=${mode}), серия ${series} → OSS ${id}${target === "MIN" ? `: ${SPEC.minAccessSpeedMbps} Мбит/с ко всему интернету, белый список без ограничения скорости; продукт остаётся active` : ""}. Режим в биллинге меняется только после подтверждения Product Inventory`,
    { refType: "ProductOrder", refId: order });
  return id;
}

/** the next queued order (if it still makes sense against the confirmed mode) */
function dequeue(accountId: string) {
  for (const q of queuedModeOrders(accountId)) {
    run("DELETE FROM access_mode_change WHERE id=?", q.id);
    if (q.to_mode === modeOf(getAccount(accountId)!)) continue;
    sendModeOrder(accountId, q.to_mode, q.reason, q.note ?? "заказ из очереди");
    return;
  }
}

/** OSS command of an access-mode order reached its final failure: the series is FAILED (D-01) */
function onModeSeriesFailed(e: any, attempts: number, error: string) {
  const amc = one<any>("SELECT * FROM access_mode_change WHERE oss_event_id=?", e.id);
  if (!amc) return;
  run("UPDATE access_mode_change SET status='FAILED', attempts=? WHERE id=?", attempts, amc.id);
  const o = amc.product_order_id ? repo.get(C.order[0], C.order[1], amc.product_order_id) : undefined;
  if (o) repo.upsert(C.order[0], C.order[1], { ...o, state: "failed", completionDate: clock.nowIso(), productOrderItem: (o.productOrderItem ?? []).map((i: any) => ({ ...i, state: "failed" })) });
  run("UPDATE account SET retry_target=? WHERE id=?", amc.to_mode, e.account_id);
  const acc = getAccount(e.account_id)!;
  openAttention(e.account_id, "MODE_ORDER_FAILED", amc.product_order_id, `заказ ${amc.product_order_id} на режим ${amc.to_mode}: ${attempts} попыток, ${error}`);
  journal(e.account_id, "ACCESS_MODE", `Серия ${amc.series} FAILED после ${attempts} попыток: режим остаётся ${modeOf(acc)}; алерт, «Требует внимания»; новая серия — в ${SPEC.modeRecheckTime}`, { refType: "ProductOrder", refId: amc.product_order_id });
  console.warn(`ALERT: access-mode order ${amc.product_order_id} for ${e.account_id} failed after ${attempts} attempts (${error})`);
  dequeue(e.account_id);
}
export const _onModeSeriesFailed = onModeSeriesFailed;

/** Product Inventory confirmed the mode (TMF637 ProductAttributeValueChangeEvent accessMode) */
function onModeConfirmed(e: any) {
  const amc = one<any>("SELECT * FROM access_mode_change WHERE oss_event_id=?", e.id);
  const target: Mode = e.action === "restrict" ? "MIN" : "FULL";
  const acc = getAccount(e.account_id)!;
  const prev = modeOf(acc);
  const today = clock.today();
  if (target === "MIN") {
    run("UPDATE account SET access_state='restricted', access_reason=?, access_since=? WHERE id=?", e.reason_code === "sync" ? (acc.access_reason ?? "overdue") : e.reason_code, clock.nowIso(), acc.id);
    // the first day of minimal access: the confirmation date; prepaid — not earlier than the day after the billing day (23:59)
    const planned = acc.payment_type === "prepaid" ? one<any>("SELECT MAX(min_planned) d FROM prepaid_cycle WHERE account_id=?", acc.id)?.d : null;
    run("UPDATE account SET min_start=? WHERE id=?", planned && planned > today ? planned : today, acc.id);
  } else {
    run("UPDATE account SET access_state='active', access_reason=NULL, access_since=? WHERE id=?", clock.nowIso(), acc.id);
  }
  let minDays: number | null = null;
  if (target === "FULL" && prev === "MIN" && acc.min_start) {
    minDays = Math.max(0, diffDays(acc.min_start, today));
    run("UPDATE account SET min_start=NULL WHERE id=?", acc.id);
    run("UPDATE prepaid_cycle SET min_planned=NULL WHERE account_id=?", acc.id);
    resolveAttention({ accountId: acc.id, type: "NONPAYMENT_REVIEW" }, "system", "долг оплачен, полный доступ подтверждён OSS");
  }
  if (amc) run("UPDATE access_mode_change SET status='CONFIRMED', confirmed_at=?, attempts=?, min_days=? WHERE id=?", clock.nowIso(), Number(e.attempts) + 1, minDays, amc.id);
  run("UPDATE account SET retry_target=NULL WHERE id=?", acc.id);
  resolveAttention({ accountId: acc.id, type: "MODE_ORDER_FAILED" }, "system", `режим ${target} подтверждён`);
  journal(acc.id, "ACCESS_MODE", `Product Inventory: ProductAttributeValueChangeEvent accessMode=${target === "MIN" ? "minimal" : "full"} — режим ${target} подтверждён${minDays !== null ? `; дней минимального доступа: ${minDays}` : ""}`, { refType: "ProductOrder", refId: amc?.product_order_id ?? e.product_order_id });
  if (e.reason_code !== "sync") {
    if (target === "MIN") notify(acc.id, "restricted", `oss:${e.id}`, queuedModeOrders(acc.id).some((q) => q.to_mode === "FULL") ? NOTE_PAID_RESTORING : NOTE_MIN);
    else notify(acc.id, "restored", `oss:${e.id}`, `Полный доступ восстановлен.`);
  }
}

/** compatibility: the old decision helpers now ask for a mode */
export function restrict(accountId: string, code: "overdue" | "insufficient_funds", reason: string, refs: Refs = {}): string | undefined {
  return requestMode(accountId, "MIN", code === "overdue" ? "OVERDUE" : "INSUFFICIENT_FUNDS", reason, refs);
}
export function restore(accountId: string, reason: string, refs: Refs = {}): string | undefined {
  return requestMode(accountId, "FULL", "PAID", reason, refs);
}

/** is a MIN order running or queued (the subscriber is on the way to minimal access)? */
export const minPending = (accountId: string) => !!one("SELECT 1 FROM access_mode_change WHERE account_id=? AND to_mode='MIN' AND status IN ('REQUESTED','QUEUED')", accountId);
export const fullPending = (accountId: string) => !!one("SELECT 1 FROM access_mode_change WHERE account_id=? AND to_mode='FULL' AND status IN ('REQUESTED','QUEUED')", accountId);

/** new subscription (activate) or tariff change (profile_change) — charging starts when OSS confirms */
/* ───────────── prepaid: no commercial profile before the payment (13.12) ─────────────
 * A new subscriber connection on prepaid (TMF622 order with a visit or by QR, the first service of the account, a paid tariff):
 *   OSS reports the line up → «техническая готовность», the ONT stays on Welcome 1 Mbit/s (tech module: the order is registered
 *   with WELCOME-1M) → the first month is requested (journal PREPAY_REQUEST + TMF681) → the payment (or the balance / autopay
 *   already there) → TMF622-driven profile_change to the tariff in OSS → only on OSS confirmation: TMF637 active + one debit
 *   (onPrepaidActivated). Failed OSS command → retried, nothing debited. Accounts opened by staff directly keep §6.1–6.3. */
const optionsOf = (p: any) => productsOf(p.billingAccount.id).filter((x) => x.id !== p.id && !x.startDate && !["cancelled", "terminated"].includes(x.status)
  && (x.productRelationship ?? []).some((r: any) => r.relationshipType === "reliesOn" && r.product?.id === p.id));
/** the first month of a new connection: the internet + the options ordered with it (an option in a free trial — 0 now) */
export function prepayNeed(p: any): number {
  const today = clock.today();
  return [p, ...optionsOf(p)].reduce((a, x) => a + (x !== p && trialDaysOf(x.productOffering?.id) > 0 ? 0 : monthlyOf(x, today)), 0);
}
export function prepayGated(p: any): boolean {
  const acc = getAccount(p?.billingAccount?.id);
  if (!acc || acc.payment_type !== "prepaid" || acc.status === "CLOSED") return false;
  if (!p.productOrderItem?.[0]?.productOrderId) return false;
  if (charOf(p, "installationType") !== "selfInstall" && !workOrderOfProduct(p.id)) return false;
  if (liveProducts(acc.id).some((x) => x.id !== p.id)) return false;
  return prepayNeed(p) > 0;
}
function techReady(p: any, by: string, cmdId: string) {
  const accountId = p.billingAccount.id, now = clock.nowIso(), need = prepayNeed(p);
  repo.upsert(C.product[0], C.product[1], { ...p, productCharacteristic: setChars(p.productCharacteristic, { activationState: "techReady", techReadyAt: now, prepayNeedMinor: need, prepayRequestedAt: now }) });
  if (workOrderOfProduct(p.id)) closeWOOnActivation(p.id, clock.today());
  journal(accountId, "TECH_READY", `Техническая готовность «${p.name}» (${by}, ${cmdId}): ONT на линии, профиль ${OSS.welcomeProfile} 1 Мбит/с — коммерческий профиль до оплаты не включается`, { refType: "Product", refId: p.id });
  journal(accountId, "PREPAY_REQUEST", `Счёт на предоплату: ${fmt(need)} за первый месяц «${p.name}» — тариф включится после оплаты`, { refType: "Product", refId: p.id });
  if (!tryPrepayActivation(accountId))
    notify(accountId, "prepay_request", `prepay:${p.id}`, `Линия готова. Оплатите ${fmt(need)} за первый месяц — интернет «${p.name}» включится сразу после оплаты.`, { priority: "high" });
}
/** a payment (or the balance already there, or autopay) covers the first month of a technically ready line → the tariff to OSS */
export function tryPrepayActivation(accountId: string): boolean {
  let any = false;
  for (const p of productsOf(accountId).filter((x) => !x.startDate && charOf(x, "activationState") === "techReady" && !charOf(x, "prepayPaidAt"))) {
    const need = prepayNeed(p);
    let bal = availableBalance(accountId);
    if (bal < need && tryAutopay(accountId, need - bal, clock.today())) bal = availableBalance(accountId);
    if (bal < need) continue;
    const fresh = repo.get(C.product[0], C.product[1], p.id);
    repo.upsert(C.product[0], C.product[1], { ...fresh, productCharacteristic: setChars(fresh.productCharacteristic, { prepayPaidAt: clock.nowIso(), prepayPaidMinor: need }) });
    journal(accountId, "PREPAY_PAID", `Оплата поступила: на балансе ${fmt(bal)} покрывает первый месяц ${fmt(need)} — тариф «${p.name}» отправлен в OSS; списание — после подтверждения OSS`, { refType: "Product", refId: p.id });
    requestActivation(repo.get(C.product[0], C.product[1], p.id), "profile_change", clock.today());
    any = true;
  }
  return any;
}

export function requestActivation(product: any, kind: "activate" | "profile_change", requestedDate: string) {
  const acc = getAccount(product.billingAccount.id)!;
  const profile = charOf(product, "bandwidthProfile");
  return enqueue(acc, "activate", {
    command: kind, profile, code: kind === "activate" ? "new_subscription" : "tariff_change",
    reason: kind === "activate" ? `Активация «${product.name}» (план: ${requestedDate})` : `Смена тарифа на «${product.name}» с ${requestedDate}`, product, products: [product],
  });
}

/* ───────────── postpaid: minimal access and its return (spec §5 step 4, §6.5, D-08) ───────────── */

/** the date minimal access starts for an unpaid invoice: due_date + POSTPAID_GRACE_DAYS */
export const restrictionDateOf = (dueDate: string) => addDays(dueDate, SPEC.postpaidGraceDays);

const openBills = (accountId: string) => all<any>(`SELECT b.id, b.due_date, b.amount_minor - COALESCE((SELECT SUM(amount_minor) FROM allocation a WHERE a.bill_id=b.id AND a.reversed_at IS NULL),0) AS outstanding
                         FROM bill b WHERE account_id=? ORDER BY due_date, id`, accountId).filter((r) => r.outstanding > 0);

/** unpaid invoices whose due_date + GRACE has come (they put the account on minimal access) */
export function restrictableOverdue(accountId: string) {
  const today = clock.today();
  const rows = openBills(accountId).filter((r) => restrictionDateOf(r.due_date) <= today);
  return { amount: rows.reduce((a, r) => a + r.outstanding, 0), oldest: rows[0] as any, overdue: balances(accountId).overdue };
}
/** D-08: invoices whose due date has passed (a fresh invoice not yet due does not block the return) */
export const pastDueBills = (accountId: string) => openBills(accountId).filter((r) => r.due_date < clock.today());

/** 00:00 job, step 4: minimal access when an invoice is unpaid on due_date + GRACE */
export function postpaidDunning(accountId: string) {
  const acc = getAccount(accountId);
  if (!acc || acc.payment_type !== "postpaid" || acc.status === "CLOSED") return;
  if (modeOf(acc) !== "FULL" || activeModeOrder(accountId) || acc.retry_target) return;
  const r = restrictableOverdue(accountId);
  if (r.amount > 0 && r.amount >= Math.max(1, DUNNING.minRestrictDebtMinor))
    requestMode(accountId, "MIN", "OVERDUE", `счёт ${r.oldest.id} не оплачен: срок ${r.oldest.due_date}, минимальный доступ с ${restrictionDateOf(r.oldest.due_date)}, долг ${fmt(r.amount)}`, { billId: r.oldest.id });
}

/** after a payment: on MIN (or on the way to it) and no invoice past its due date → FULL (D-08) */
export function postpaidReturn(accountId: string, lastPaymentId?: string) {
  const acc = getAccount(accountId);
  if (!acc || acc.payment_type !== "postpaid" || acc.status === "CLOSED") return;
  const onMin = modeOf(acc) === "MIN" || minPending(accountId);
  if (!onMin || pastDueBills(accountId).length) return;
  if (modeOf(acc) === "FULL" && !activeModeOrder(accountId)) {
    // the MIN order never went through (series failed): nothing to return, the condition is gone
    run("UPDATE account SET retry_target=NULL WHERE id=?", accountId);
    resolveAttention({ accountId, type: "MODE_ORDER_FAILED" }, "system", "абонент оплатил — условие перестало действовать");
    return;
  }
  const b = balances(accountId);
  requestMode(accountId, "FULL", "PAID", `нет счетов, срок оплаты которых прошёл${lastPaymentId ? ` (платёж ${lastPaymentId})` : ""}${b.outstanding > 0 ? `; остаток ${fmt(b.outstanding)} к оплате в срок` : ""}`, { paymentId: lastPaymentId });
}

/** kept for callers: postpaid return after a payment (dunning itself runs only in the 00:00 job) */
export function evaluatePostpaid(accountId: string, lastPaymentId?: string) { postpaidReturn(accountId, lastPaymentId); }

/* ───────────── execution (queue with retries) ───────────── */

let busy = false;
/** while the daily jobs replay the days, the network answers only inside the job moments (drainOss) */
export const ossPause = { on: false };
/** process due commands, oldest first, one at a time per account */
export async function processOss(force = false) {
  if (busy || (ossPause.on && !force)) return;
  busy = true;
  try {
    for (let guard = 0; guard < 500; guard++) {
      const due = all<any>(`SELECT * FROM oss_event e WHERE status='sent' ${force ? "" : "AND (next_attempt IS NULL OR next_attempt <= ?)"}
        AND NOT EXISTS (SELECT 1 FROM oss_event x WHERE x.account_id=e.account_id AND x.status='sent' AND (x.created < e.created OR (x.created = e.created AND x.id < e.id)) AND x.action<>'activate')
        ORDER BY created, id LIMIT 20`, ...(force ? [] : [new Date().toISOString()]));
      let progressed = false;
      for (const e of due) {
        const r = await attempt(e);
        if (r !== "waiting") progressed = true;
      }
      if (!progressed) break;
    }
  } finally {
    busy = false;
    // commands raised while the queue was busy (e.g. minimal access decided during an activation) run when they are due
    const next = one<any>("SELECT MIN(next_attempt) t FROM oss_event WHERE status='sent' AND next_attempt > ?", new Date().toISOString())?.t;
    if (next) { const wait = Date.parse(next) - Date.now(); if (wait < 10_000) setTimeout(() => { void processOss(); }, Math.max(5, wait + 5)).unref?.(); }
  }
}

type Outcome = { ok: true; response: string; activationDate?: string } | { ok: false; retry: boolean; error: string } | "waiting";

async function attempt(e: any): Promise<"done" | "retry" | "failed" | "waiting"> {
  let out: Outcome;
  try {
    out = e.channel === "tech" ? await techAttempt(e) : e.channel === "tmf" ? await tmfAttempt(e) : simulateAttempt(e);
  } catch (err: any) {
    out = { ok: false, retry: true, error: String(err?.message ?? err) };
  }
  if (out === "waiting") return "waiting";
  if (out.ok) { await confirm(e.id, out.response, out.activationDate); return "done"; }
  const o = out;
  return tx(() => {
    const attempts = Number(e.attempts) + 1;
    const final = !o.retry || attempts >= OSS.maxAttempts;
    const next = final ? null : new Date(Date.now() + OSS.retryBaseMs * 2 ** (attempts - 1)).toISOString();
    run("UPDATE oss_event SET attempts=?, last_error=?, next_attempt=?, status=? WHERE id=?", attempts, o.error, next, final ? "failed" : "sent", e.id);
    journal(e.account_id, "OSS_ERROR", `OSS ${e.id} (${e.command}): ${o.error}. ${final ? (o.retry ? `Попыток ${attempts} из ${OSS.maxAttempts} — серия завершена отказом` : "Отказ OSS без повтора") : `Повтор №${attempts + 1} из ${OSS.maxAttempts}`}`, { refType: "OssEvent", refId: e.id });
    run("UPDATE access_mode_change SET attempts=? WHERE oss_event_id=?", attempts, e.id);
    if (final && e.action !== "activate") onModeSeriesFailed(e, attempts, o.error);
    publish("OSS", "AccessCommand", "AttributeValueChange", ossDoc(e.id));
    return final ? "failed" : "retry";
  });
}

/** a self-install line (ONT preinstalled, activated by QR) is switched on only after the first month is paid (prepaid) */
export function selfInstallPaid(p: any): boolean {
  if (charOf(p, "installationType") !== "selfInstall") return true;
  const acc = getAccount(p?.billingAccount?.id);
  if (!acc || acc.payment_type !== "prepaid") return true;
  const price = p.productOffering?.id ? productPriceOn(p, p.productOffering.id, clock.today())?.amountMinor ?? 0 : 0;
  return balances(acc.id).wallet >= price;
}

function simulateAttempt(e: any): Outcome {
  if (e.action === "activate" && e.command === "activate") {
    // TMF697: a line with an installation work order is activated only after the installer completes it
    const w = workOrderOfProduct(e.product_id);
    if (w && w.state !== "completed") return "waiting";
  }
  if (e.action === "activate") {
    const p = repo.get(C.product[0], C.product[1], e.product_id);
    const ready = charOf(p, "activationState") === "techReady";             // 13.12: the line is up on Welcome, the payment came — no planned date to wait for
    const planned = charOf(p, "requestedStartDate") ?? clock.today();
    if (!ready && planned > clock.today()) return "waiting";               // the line is activated on the planned date
    // ONT preinstalled: switched on once the first month is paid; prepaid new connection — technical readiness first (13.12)
    if (e.command === "activate" && !selfInstallPaid(p) && !prepayGated(p)) return "waiting";
  }
  if (simulator.hold && e.action !== "activate") return "waiting";        // a slow network: access-mode orders wait until released
  if (simulator.failNext > 0) { simulator.failNext--; return { ok: false, retry: true, error: simulator.lastError }; }
  const prods = JSON.parse(e.products) as string[];
  const text: Record<string, string> = {
    commercial_block: `СИМУЛЯТОР OSS: ограничение за неуплату — услуга active, operatingStatus limited: 1 Мбит/с + белый список (приложение DALACOM, Kaspi, банки, eGov); порт и ONT без изменений (${prods.join(", ")})`,
    commercial_unblock: `СИМУЛЯТОР OSS: ограничение снято — скорость тарифа, белый список больше не нужен (${prods.join(", ")})`,
    terminate: `СИМУЛЯТОР OSS: услуга снята, порт освобождён и вернулся в свободные; ONT ждёт возврата (${prods.join(", ")})`,
    service_terminate: (() => {
      const pp = (JSON.parse(e.products) as string[]).map((id) => repo.get(C.product[0], C.product[1], id)).find((x: any) => x && !x.productRelationship?.length);
      return pp && charOf(pp, "installationType") !== "selfInstall" && workOrderOfProduct(pp.id)
        ? `СИМУЛЯТОР OSS: договор закрыт (${e.reason_code ?? "CUSTOMER_REQUEST"}), коммерческий доступ снят; ONT DALACOM ${charOf(pp, "ontSerial") ?? ""} — к демонтажу инсталлятором (наряд создаёт техучёт; в режиме симулятора наряд не создаётся) (${prods.join(", ")})`
        : `СИМУЛЯТОР OSS: договор снят с ONT (${e.reason_code ?? "CUSTOMER_REQUEST"}) — профиль ${OSS.welcomeProfile} 1 Мбит/с, Wi-Fi сброшен на пароль с наклейки (TR-069), ONT свободен для нового жильца; порт и ONT остаются на адресе (${prods.join(", ")})`;
    })(),
    profile_change: e.action === "hold" ? `СИМУЛЯТОР OSS: Hold — профиль ${e.profile}: 1 Мбит/с без обрыва сессии (CoA), ONT и Wi-Fi абонента без изменений (${prods.join(", ")})`
      : e.profile === OSS.welcomeProfile ? `СИМУЛЯТОР OSS: минимальный доступ — профиль ${e.profile}: 1 Мбит/с + белый список (приложение DALACOM, Kaspi, банки, eGov), связь не оборвана (${prods.join(", ")})` : `СИМУЛЯТОР OSS: полный доступ — профиль ${e.profile ?? "тарифа"} (${prods.join(", ")})`,
    activate: `СИМУЛЯТОР OSS: услуга активирована${e.profile ? `, профиль ${e.profile}` : ""} (${prods.join(", ")})`,
  };
  return { ok: true, response: text[e.command] ?? `СИМУЛЯТОР OSS: ${e.command} выполнено` };
}

/* tech-accounting channel */
async function techAttempt(e: any): Promise<Outcome> {
  const prods = (JSON.parse(e.products) as string[]).map((id) => repo.get(C.product[0], C.product[1], id)).filter(Boolean);
  if (e.action === "activate" && e.command === "activate") return "waiting";  // confirmed by the bus poller (activation_succeeded)
  if (e.action === "activate") {
    const planned = charOf(prods[0], "requestedStartDate") ?? clock.today();
    if (planned > clock.today() && charOf(prods[0], "activationState") !== "techReady") return "waiting";
  }
  const linked = prods.filter((p) => charOf(p, "techOrderId"));
  const replies: string[] = [];
  for (const p of linked) {
    const order = charOf(p, "techOrderId");
    // service_terminate: the dismantle work order needs who and where (name, phone, account) — the tech module has no CRM
    const who = e.command === "service_terminate" ? (() => { const a = getAccount(p.billingAccount.id); const c = a ? repo.get("TMF629", "/customer", a.customer_id) : null;
      return { customer: c?.name ?? null, contact: c?.contactMedium?.find((m: any) => m.mediumType === "mobile")?.characteristic?.phoneNumber ?? null, account: a?.id ?? null }; })() : {};
    const body = { event_id: `${e.id}-${p.id}`, order_id: order, type: e.command, ...(e.command === "profile_change" ? { profile_id: e.profile ?? charOf(p, "bandwidthProfile") } : {}), ...(e.command === "service_terminate" ? { reason: e.reason_code, ...who } : {}), occurred_at: new Date().toISOString() };
    let r: Response;
    try {
      r = await fetch(`${OSS.techUrl}/api/integration/service-events`, { method: "POST", headers: { "content-type": "application/json", Authorization: `Bearer ${OSS.techToken}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    } catch (err: any) {
      return { ok: false, retry: true, error: `техучёт недоступен (${OSS.techUrl}): ${err?.cause?.code ?? err?.message ?? err}` };
    }
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) {
      const code = j?.error?.code ?? `HTTP ${r.status}`;
      return { ok: false, retry: r.status >= 500, error: `техучёт ${order}: ${code} — ${j?.error?.message ?? r.statusText}` };
    }
    const text = j.message
      ?? (j.commercial_block === true ? `коммерческая блокировка установлена; порт ${j.port_id} (${j.port_state_label ?? "занят"}) и ONT ${j.ont_serial} остаются закреплены`
        : j.commercial_block === false ? `блокировка снята, порт ${j.port_id} и ONT ${j.ont_serial} без изменений` : undefined)
      ?? (j.duplicate ? "повтор события, состояние не изменено" : "принято");
    replies.push(`${order}: ${text}`);
  }
  return { ok: true, response: `ТЕХУЧЁТ DALACOM: ${replies.join("; ") || "нет связанных заказов"}` };
}

/** apply the FACT: product statuses follow the confirmed command */
export async function confirm(id: string, response: string, activationDate?: string) {
  await tx(() => {
    const e = one<any>("SELECT * FROM oss_event WHERE id=?", id);
    if (!e || e.status === "confirmed") return;
    run("UPDATE oss_event SET status='confirmed', oss_response=?, confirmed=?, attempts=attempts+1, last_error=NULL, next_attempt=NULL WHERE id=?", response, clock.nowIso(), id);
    // prepaid new connection (13.12): the line is technically ready on Welcome 1 Mbit/s — no commercial profile before the payment
    const gp = e.action === "activate" && e.command === "activate" ? repo.get(C.product[0], C.product[1], e.product_id) : null;
    if (gp && !gp.startDate && prepayGated(gp)) {
      techReady(gp, e.channel === "tech" ? "техучёт DALACOM" : e.channel === "tmf" ? "OSS DALACOM (TMF641/TMF638)" : "симулятор OSS", id);
      publish("OSS", "AccessCommand", "StateChange", ossDoc(id));
      return;
    }
    if (e.product_order_id) {
      const o = repo.get(C.order[0], C.order[1], e.product_order_id);
      if (o) repo.upsert(C.order[0], C.order[1], { ...o, state: "completed", completionDate: clock.nowIso(), productOrderItem: (o.productOrderItem ?? []).map((i: any) => ({ ...i, state: "completed" })) });
    }
    if (e.action === "activate") {
      const p = repo.get(C.product[0], C.product[1], e.product_id);
      if (p) {
        const by = e.channel === "tech" ? "техучёт DALACOM" : e.channel === "tmf" ? "OSS DALACOM (TMF641/TMF638)" : "симулятор OSS";
        // the tariff starts on the day OSS CONFIRMED it (TMFS005): after a FAILED activation (fixed and retried later) the requested
        // date that already passed never back-dates the start — no charge for the days the service did not work (ТЗ биллинга 13.12, этап 7)
        const req = charOf(p, "requestedStartDate") as string | undefined, today = clock.today();
        const failedBefore = Number(e.attempts) > 0 && !!e.last_error;   // the command failed at least once before this confirmation
        const wasReady = charOf(p, "activationState") === "techReady";      // the prepaid line waited for the payment on Welcome: the tariff starts today
        activateProduct(p.id, wasReady ? today : activationDate ?? (failedBefore ? (req && req > today ? req : today) : req ?? today), id, by);
        const fresh = repo.get(C.product[0], C.product[1], p.id);
        if (fresh?.startDate) {
          const date = dateOf(fresh.startDate)!;
          syncOrdersForProduct(p.id);
          // prepaid (аванс): the billing day = the activation day, the first month is debited now (blueprint №6);
          // a tariff change continues the existing cycle (the new price applies from the next billing day)
          if (getAccount(e.account_id)?.payment_type === "prepaid") {
            const prev = one<any>("SELECT * FROM prepaid_cycle WHERE account_id=? AND product_id<>? ORDER BY next_date DESC LIMIT 1", e.account_id, p.id);
            if (e.command !== "activate" && prev) run("INSERT OR IGNORE INTO prepaid_cycle (product_id, account_id, anchor_day, next_date, pending_2359, unpaid_period, min_planned, updated) VALUES (?,?,?,?,?,?,?,?)", p.id, e.account_id, prev.anchor_day, prev.next_date > date ? prev.next_date : date, prev.pending_2359, prev.unpaid_period, prev.min_planned, clock.nowIso());
            else onPrepaidActivated(e.account_id, p.id, date);
          }
          if (e.command === "activate" || wasReady) {
            if (e.command === "activate") closeWOOnActivation(p.id, date);
            notify(e.account_id, "activated", `act:${p.id}`, `Интернет работает! «${p.name}» подключён ${date}. Начисление абонплаты — с этой даты. Спасибо, что выбрали DALACOM!`);
          } else notify(e.account_id, "activated", `act:${p.id}`, `Тариф изменён на «${p.name}» с ${date}.`);
        }
      }
    } else if (["hold", "unhold", "release"].includes(e.action)) {
      ossHooks.onConfirmed?.(e);
      syncProductStatuses(e.account_id);
      syncAccount(e.account_id);
    } else {
      journal(e.account_id, e.action === "restrict" ? "ACCESS_RESTRICT" : "ACCESS_RESTORE", `OSS выполнила сервисный заказ (${e.id}): ${response}`, { refType: "OssEvent", refId: id });
      onModeConfirmed(e);
      syncProductStatuses(e.account_id);
      syncAccount(e.account_id);
    }
    publish("OSS", "AccessCommand", "StateChange", ossDoc(id));
    if (e.action !== "activate") dequeue(e.account_id);
  });
}

/** TMF697 work order completed → OSS activates the line (simulator). With the tech module activation comes from its bus. */
const activations: Promise<void>[] = [];
export function activateAfterInstallation(productId: string, date: string): Promise<void> {
  const run1 = (async () => {
    const e = one<any>("SELECT * FROM oss_event WHERE product_id=? AND action='activate' AND command='activate' AND status IN ('sent','failed') ORDER BY created DESC LIMIT 1", productId);
    if (!e || e.channel === "tech" || e.channel === "tmf") return;
    const w = workOrderOfProduct(productId);
    await confirm(e.id, `СИМУЛЯТОР OSS: ONT зарегистрирован после монтажа${w ? ` (наряд ${w.id} выполнен)` : ""}, услуга активирована`, date);
  })();
  activations.push(run1);
  return run1;
}
/** wait for activations triggered by completed work orders (seed script, tests) */
export async function settleActivations() { while (activations.length) await Promise.all(activations.splice(0)); }

export async function retryCommand(id: string) {
  await tx(() => {
    const e = one<any>("SELECT * FROM oss_event WHERE id=?", id);
    if (!e) throw new Error("not found");
    if (e.status === "confirmed") return;
    run("UPDATE oss_event SET status='sent', next_attempt=? WHERE id=?", new Date().toISOString(), id);
    journal(e.account_id, "OSS_ERROR", `Повторная отправка команды ${id} вручную`, { refType: "OssEvent", refId: id });
  });
  await processOss();
  return ossDoc(id);
}

/** drain the queue now (seed script and tests): simulator commands only, ignoring retry delays */
export async function drainOss() {
  while (busy) await new Promise((r) => setTimeout(r, 5));
  await processOss(true);
}

/** periodic job: dunning for all accounts + product statuses (dates, confirmed access) + fresh balances */
/** periodic sync of projections; the billing rules themselves run in the daily jobs (jobs.ts, spec §5) */
export function tick() {
  for (const a of all<any>("SELECT id FROM account")) {
    syncProductStatuses(a.id);
    syncAccount(a.id);
  }
}

export { simulateAttempt as _simulateAttempt };
