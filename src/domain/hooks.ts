/**
 * Business rules behind the TMF endpoints. The generic router validates the request against the official
 * *_Create / *_Update schema and opens the transaction; these hooks post to the ledger and fill the
 * response document from it.
 */
import { BILLING } from "../config.ts";
import { clock, localDateTime } from "../clock.ts";
import { all, one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { toMinor, money } from "../money.ts";
import {
  accountDoc, createCustomer, dateOf, deleteAccountRow, desiredStatus, getAccount, getCustomer, insertAccount, journalConnect,
  lastChargedDate, mustAccount, newAccountId, prepareConnect, syncAccount,
} from "./accounts.ts";
import { evaluatePostpaid, requestActivation } from "./access.ts";
import { afterAllocation, billOnDemand, computedBillState, debitPrepaid, syncBills } from "./billing.ts";
import { C, journal, ref } from "./common.ts";
import { claimPaymentKey, paymentDoc, parsePaymentBody, postPayment, postRefund, type PaymentInput } from "./payments.ts";
import { openAttention, resolveAttention } from "./attention.ts";
import { afterPostpaidPayment } from "./lifecycle.ts";
import { afterWalletChange, bucketId, postAdjust, postReserve, postTopup, releaseReserve, reservationDoc, syncBucket } from "./prepaid.ts";
import { store } from "../engine/store.ts";
import { notify } from "./notify.ts";
import { afterTopup } from "./cycle.ts";
import { actor } from "../actor.ts";
import { fmt, quantity } from "../money.ts";
import { registerOrderHooks } from "./orders.ts";
import { activateAfterInstallation } from "./access.ts";
import { registerWorkOrderHooks } from "./workorders.ts";
import { registerRevenueSharingHooks } from "./revshare.ts";
import { registerOfferingLifecycleHooks } from "./offeringLifecycle.ts";
import { registerPriceApprovalHooks } from "./priceApproval.ts";
import { registerPriceChangeHooks } from "./priceChange.ts";
import { checkServiceQualification, validateAddress } from "./places.ts";
import { bookAppointment, searchTimeSlot } from "./appointments.ts";
import { onWfmCompleted, techBookAppointment, techReleaseBooking, techSearchTimeSlot, wfmTech } from "./wfmTech.ts";
import { ensureCustomerLink, resolveCustomer } from "./parties.ts";
import { afterPartyCreate, guardCustomerCreate, guardPartyCreate } from "./identity.ts";
import { registerPaymentMethodHooks } from "./paymethods.ts";
import { checkPermission } from "./staff.ts";

const unprocessable = (msg: string, code: string) => new TmfError(422, msg, "Unprocessable Entity", code);

/** TMF676 payment to a prepaid account → TMF654 top-up of its balance (operation TOPUP), then the billing-day rules */
function payToBalance(doc: any, accountId: string, inp: PaymentInput) {
  const pid = seqId("PAY");
  if (!inp.linked) claimPaymentKey({ ...inp, accountId }, pid);
  const top: any = { amount: quantity(inp.amountMinor), usageType: "monetary", bucket: { id: bucketId(accountId) }, partyAccount: { id: accountId },
    description: `${inp.description ?? "Платёж"} ${inp.channel}${inp.correlatorId ? `/${inp.correlatorId}` : ""}` };
  postTopup(top);
  run("UPDATE wallet_op SET channel=?, correlator_id=?, paid_at=? WHERE id=?", inp.channel, inp.correlatorId ?? null, inp.paidAt, top.id);
  repo.upsert(C.topup[0], C.topup[1], top);
  const now = clock.nowIso();
  const given = { paymentMethod: doc.paymentMethod, channel: doc.channel, payer: doc.payer, name: doc.name, correlatorId: doc.correlatorId };
  for (const k of Object.keys(doc)) delete doc[k];
  Object.assign(doc, Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)), {
    id: pid, status: "succeeded", statusDate: now, paymentDate: inp.paidAt, description: `Зачислено на баланс: пополнение ${top.id} (TMF654)${inp.linked ? `; привязан ${now}` : ""}`,
    account: ref(C.account, accountId, accountId, "BillingAccount"), totalAmount: money(inp.amountMinor), amount: money(inp.amountMinor), paymentItem: [],
  });
  journal(accountId, "PAYMENT", `Платёж ${inp.channel} ${pid} ${fmt(inp.amountMinor)} → баланс аванса (${top.id})${inp.paidAt.slice(0, 10) !== clock.today() ? ` (дата в канале ${inp.paidAt.slice(0, 10)})` : ""}`, { refType: "Payment", refId: pid });
  afterWalletChange(accountId);
  notify(accountId, "payment_received", `pay:${pid}`, `Платёж ${fmt(inp.amountMinor)} зачислен на баланс (${pid}). Номер вашего лицевого счёта: ${accountId}.`);
  afterTopup(accountId, top.id);
}

/** unknown billing-account number: TMF676 Payment status "unidentified", queued for manual matching; no balance changes */
function queueUnidentified(doc: any, inp: PaymentInput) {
  const now = clock.nowIso();
  const pid = seqId("PAY");
  claimPaymentKey({ ...inp, accountId: undefined }, pid);
  run("INSERT INTO unidentified_payment (id, amount_minor, account_ref, correlator_id, channel, received, status, paid_at) VALUES (?,?,?,?,?,?, 'queued', ?)",
    pid, inp.amountMinor, inp.accountId || null, inp.correlatorId ?? null, inp.channel, now, inp.paidAt);
  openAttention(null, "UNIDENTIFIED_PAYMENT", pid, `${inp.channel} ${fmt(inp.amountMinor)}, указан ЛС «${inp.accountId || "—"}»`);
  journal(null, "PAYMENT_REJECTED", `Платёж ${pid} на ${fmt(inp.amountMinor)}: лицевой счёт «${inp.accountId || "не указан"}» не найден — в очереди ручного разбора, балансы не меняются`, { refType: "Payment", refId: pid });
  Object.assign(doc, { id: pid, status: "unidentified", statusDate: now, paymentDate: inp.paidAt, name: doc.name ?? `Платёж ${pid}`,
    description: `Неопознанный платёж: лицевой счёт «${inp.accountId || "не указан"}» не найден. Ожидает ручного разбора`, paymentMethod: doc.paymentMethod ?? {}, paymentItem: [] });
}

/**
 * Operator matches an unidentified payment to a billing account → normal processing (test case 11).
 * D-10: in accounting and reports — paid_at from the channel; access mode and billing day — from the moment of linking.
 */
export async function assignUnidentified(paymentId: string, accountId: string) {
  const q = one<any>("SELECT * FROM unidentified_payment WHERE id=?", paymentId);
  if (!q) throw new TmfError(404, `Неопознанный платёж ${paymentId} не найден`, "Not Found", "NOT_FOUND");
  if (q.status !== "queued") throw new TmfError(409, `Платёж ${paymentId} уже привязан к ${q.assigned_account}`, "Conflict", "ALREADY_ASSIGNED");
  const acc = getAccount(accountId);
  if (!acc) throw new TmfError(422, `Лицевой счёт ${accountId} не найден`, "Unprocessable Entity", "ACCOUNT_NOT_FOUND");
  const inp: PaymentInput = { accountId: acc.id, amountMinor: q.amount_minor, correlatorId: q.correlator_id ?? undefined, description: `Неопознанный платёж ${paymentId}, привязан оператором`,
    channel: q.channel ?? "unknown", paidAt: q.paid_at ?? q.received, linked: true };
  let posted: string;
  if (acc.payment_type === "prepaid") { const doc: any = {}; payToBalance(doc, acc.id, inp); repo.upsert(C.payment[0], C.payment[1], doc); posted = doc.id; }
  else {
    posted = postPayment(inp).id;
    repo.upsert(C.payment[0], C.payment[1], paymentDoc(posted));
    afterAllocation(acc.id, { bills: new Set(all<any>("SELECT id FROM bill WHERE account_id=?", acc.id).map((r) => r.id)), payments: new Set([posted]) });
    afterPostpaidPayment(acc.id, posted);
  }
  run("UPDATE unidentified_payment SET status='assigned', assigned_account=?, assigned_payment=?, assigned_by=?, assigned_at=? WHERE id=?", acc.id, posted, actor().id, clock.nowIso(), paymentId);
  resolveAttention({ type: "UNIDENTIFIED_PAYMENT", ref: paymentId }, actor().id, `привязан к ${acc.id}`);
  const orig = repo.get(C.payment[0], C.payment[1], paymentId);
  if (orig) repo.upsert(C.payment[0], C.payment[1], { ...orig, status: "succeeded", statusDate: clock.nowIso(), account: ref(C.account, acc.id, acc.id, "BillingAccount"), description: `Привязан оператором к ${acc.id}; проведён как ${posted}` });
  journal(acc.id, "PAYMENT", `Неопознанный платёж ${paymentId} (дата в канале ${String(q.paid_at ?? q.received).slice(0, 10)}) привязан к ${acc.id} (${actor().name}) и проведён как ${posted}; режим и расчётный день — с момента привязки`, { refType: "Payment", refId: posted });
  return { payment: paymentId, account: acc.id, posted };
}

export function registerHooks() {
  registerOrderHooks();
  registerPaymentMethodHooks();
  registerWorkOrderHooks(activateAfterInstallation);
  registerRevenueSharingHooks();
  registerOfferingLifecycleHooks();
  registerPriceApprovalHooks();
  registerPriceChangeHooks();
  repo.on("TMF673", "/geographicAddressValidation", "beforeCreate", (doc) => validateAddress(doc));
  // TMF672: "may this user do that?" — the answer in characteristic permissionGranted, state done
  repo.on("TMF672", "/checkPermission", "beforeCreate", (doc) => { const a: any = actor(); checkPermission(doc, a.login ? a : undefined); });
  repo.on("TMF645", "/checkServiceQualification", "beforeCreate", (doc) => checkServiceQualification(doc));
  // the visit time: billing's own grid (WFM_MODE=own) or WFM of the tech module (WFM_MODE=tech, TMF646 there — wfmTech.ts)
  // абоненту — только время: исполнитель и сведения о распределении не раскрываются (ТЗ 13.12; эндпоинт открыт без входа). Исполнителя закрепляет бронь в WFM.
  repo.on("TMF646", "/searchTimeSlot", "beforeCreate", async (doc) => { await (wfmTech() ? techSearchTimeSlot(doc) : searchTimeSlot(doc)); for (const s of doc.availableTimeSlot ?? []) delete s.relatedParty; });
  repo.on("TMF646", "/appointment", "beforeCreate", (doc) => (wfmTech() ? techBookAppointment(doc) : bookAppointment(doc)));
  // визит отменён в CRM до заказа — WFM снимает бронь времени (исполнитель снова свободен)
  repo.on("TMF646", "/appointment", "afterPatch", (doc) => { if (wfmTech() && doc?.status === "cancelled") void techReleaseBooking(doc); });
  onWfmCompleted(activateAfterInstallation);
  // a TMF629 Customer created through the API (CRM / subscriber app) gets its billing link
  repo.on("TMF629", "/customer", "afterCreate", (doc) => { ensureCustomerLink(doc.id); });
  // readable sequential ids for parties and roles created through the API
  // one server-side identification for every channel (identity.ts): phones to +7XXXXXXXXXX, no second party with the same ИИН/БИН,
  // the app registers only its own confirmed number, once; one Customer role per party
  repo.on("TMF632", "/individual", "beforeCreate", (doc) => { guardPartyCreate(doc, "Individual"); doc.id = seqId("IND", 4); doc.status ??= "initialized"; });
  repo.on("TMF632", "/organization", "beforeCreate", (doc) => { guardPartyCreate(doc, "Organization"); doc.id = seqId("ORG", 4); doc.status ??= "initialized"; });
  repo.on("TMF632", "/individual", "afterCreate", (doc) => { afterPartyCreate(doc, "Individual"); });
  repo.on("TMF632", "/organization", "afterCreate", (doc) => { afterPartyCreate(doc, "Organization"); });
  repo.on("TMF629", "/customer", "beforeCreate", (doc) => { guardCustomerCreate(doc); doc.id = seqId("CUST", 4); doc.status ??= "Approved"; });
  // TMF621: a customer's request to support — the server numbers it and sets the dates; it starts «acknowledged»
  repo.on("TMF621", "/troubleTicket", "beforeCreate", (doc) => { doc.id = seqId("TT"); doc.status ??= "acknowledged"; doc.creationDate = clock.nowIso(); doc.lastUpdate = doc.creationDate; doc.statusChangeDate = doc.creationDate; });
  // TMF621: the operator answers (note) and moves the status; the history goes to statusChange, a reply reaches the customer (TMF681 when he has an account)
  repo.on("TMF621", "/troubleTicket", "beforePatch", (next, ctx) => {
    const prev = ctx.prev ?? {};
    const now = clock.nowIso();
    next.lastUpdate = now;
    if (ctx.patch?.status !== undefined && ctx.patch.status !== prev.status) {
      next.statusChange = [...(prev.statusChange ?? []), { changeDate: now, changeReason: ctx.patch.statusChangeReason ?? "", status: ctx.patch.status, "@type": "StatusChange" }];
      next.statusChangeDate = now;
      if (["resolved", "closed"].includes(ctx.patch.status)) next.resolutionDate ??= now;
    }
    const added = (next.note ?? []).slice((prev.note ?? []).length);
    for (const n of added) {
      n.date ??= now;
      const cust = (next.relatedParty ?? []).find((p: any) => p.role === "Customer")?.id;
      const acc = cust ? one<any>("SELECT id FROM account WHERE customer_id=? ORDER BY created DESC LIMIT 1", cust) : undefined;
      if (acc) notify(acc.id, "support_reply", `tt:${next.id}:${(prev.note ?? []).length + added.indexOf(n)}`, `Ответ поддержки по обращению ${next.id} «${next.name ?? next.ticketType}»: ${n.text}`);
    }
  });
  // TMF651: the contract a customer accepts (the DALACOM public offer signed by the SMS code)
  repo.on("TMF651", "/agreement", "beforeCreate", (doc) => { doc.id = seqId("AGR"); doc.status ??= "validated"; doc.initialDate ??= clock.nowIso(); });
  // extension required by CTK-TMF669 4.0.0 (see ATTRIBUTE_EXTENSIONS): every PartyRole carries roleType
  repo.on("TMF669", "/partyRole", "beforeCreate", (doc) => { doc.roleType ??= { name: doc.name }; });
  repo.on("TMF646", "/appointment", "beforeCreate", (doc) => { doc.id = seqId("APT"); });
  repo.on("TMF646", "/searchTimeSlot", "beforeCreate", (doc) => { doc.id = seqId("STS"); });
  repo.on("TMF645", "/checkServiceQualification", "beforeCreate", (doc) => { doc.id = seqId("CSQ"); });
  repo.on("TMF673", "/geographicAddressValidation", "beforeCreate", (doc) => { doc.id = seqId("GAV"); });
  /* ── TMF666 BillingAccount ── */
  repo.on(...C.account, "beforeCreate", (doc) => {
    const type = String(doc.accountType ?? "postpaid");
    const party = (doc.relatedParty ?? []).find((p: any) => !p.role || /customer|owner/i.test(p.role)) ?? doc.relatedParty?.[0];
    if (!party) throw unprocessable("relatedParty (клиент) обязателен", "CUSTOMER_REQUIRED");
    const cust = getCustomer(resolveCustomer(party, { name: party.name ?? doc.name }))!;
    const id = newAccountId();
    insertAccount(id, cust.id, type);
    const extra = { ...doc };
    Object.assign(doc, extra, accountDoc(getAccount(id)!), { id });
    if (extra.name) doc.name = extra.name;
  });
  repo.on(...C.account, "afterCreate", (doc) => { syncBucket(doc.id); });
  repo.on(...C.account, "beforePatch", (next, ctx) => {
    const acc = mustAccount(next.id, 404);
    if (ctx.patch?.accountType !== undefined && ctx.patch.accountType !== acc.payment_type) {
      const used = one("SELECT 1 FROM charge WHERE account_id=? UNION SELECT 1 FROM wallet_op WHERE account_id=? UNION SELECT 1 FROM payment WHERE account_id=?", acc.id, acc.id, acc.id);
      if (used) throw unprocessable("Тип расчётов нельзя изменить у счёта с начислениями или платежами", "ACCOUNT_TYPE_LOCKED");
      if (!["postpaid", "prepaid"].includes(ctx.patch.accountType)) throw unprocessable("accountType: postpaid | prepaid", "INVALID_ACCOUNT_TYPE");
      run("UPDATE account SET payment_type=? WHERE id=?", ctx.patch.accountType, acc.id);
    }
    // computed by the ledger, never taken from the request
    const computed = accountDoc(getAccount(acc.id)!);
    Object.assign(next, { accountType: computed.accountType, accountBalance: computed.accountBalance, paymentStatus: computed.paymentStatus, state: computed.state });
  });
  repo.on(...C.account, "beforeDelete", (doc) => {
    const acc = getAccount(doc.id);
    if (!acc) return;
    const used = one("SELECT 1 FROM charge WHERE account_id=? UNION SELECT 1 FROM wallet_op WHERE account_id=? UNION SELECT 1 FROM payment WHERE account_id=? UNION SELECT 1 FROM bill WHERE account_id=?", acc.id, acc.id, acc.id, acc.id);
    if (used) throw new TmfError(409, `Лицевой счёт ${acc.id} имеет финансовую историю и не может быть удалён`, "Conflict", "ACCOUNT_HAS_HISTORY");
    if (repo.listByAccount(...C.product, acc.id).length) throw new TmfError(409, `На счёте ${acc.id} есть подписки`, "Conflict", "ACCOUNT_HAS_PRODUCTS");
    run("DELETE FROM journal WHERE account_id=?", acc.id);
    deleteAccountRow(acc.id);
    store.delete(C.bucket[0], C.bucket[1], "", bucketId(acc.id));
    store.delete(C.accumulated[0], C.accumulated[1], "", `ACB-${acc.id}`);
  });

  /* ── TMF637 Product (subscription) ── */
  repo.on(...C.product, "beforeCreate", (doc) => {
    const accountId = doc.billingAccount?.id;
    if (!accountId) return;                        // inventory item without billing: stored as is
    const offeringId = doc.productOffering?.id;
    if (!offeringId) throw unprocessable("productOffering обязателен для подписки с billingAccount", "OFFERING_REQUIRED");
    if (doc.terminationDate) throw unprocessable("terminationDate задаётся при закрытии подписки", "INVALID_DATE");
    // startDate of the request = the planned date; the real start is the activation date confirmed by OSS (TMFS005)
    const startDate = doc.startDate ? dateOf(doc.startDate)! : clock.today();
    const given = (doc.productCharacteristic ?? []) as any[];
    const techOrderId = given.find((c) => c.name === "techOrderId")?.value;
    const { doc: built, o, price } = prepareConnect(String(accountId), String(offeringId), startDate, undefined, techOrderId ? String(techOrderId) : undefined);
    const keep = { productSerialNumber: doc.productSerialNumber, place: doc.place, description: doc.description };
    const extraChars = given.filter((c) => !built.productCharacteristic.some((b: any) => b.name === c.name));
    for (const k of Object.keys(doc)) delete doc[k];
    Object.assign(doc, built, Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined)));
    doc.productCharacteristic = [...built.productCharacteristic, ...extraChars];
    journalConnect(String(accountId), built.id, o, price, startDate);
  });
  repo.on(...C.product, "afterCreate", (doc) => {
    if (!doc.billingAccount?.id) return;
    requestActivation(doc, "activate", doc.productCharacteristic?.find((c: any) => c.name === "requestedStartDate")?.value ?? clock.today());
    syncAccount(doc.billingAccount.id);
  });
  repo.on(...C.product, "beforePatch", (next, ctx) => {
    const prev = ctx.prev, patch = ctx.patch ?? {};
    if (!prev.billingAccount?.id) return;
    if (patch.productOffering && patch.productOffering.id !== prev.productOffering?.id)
      throw unprocessable("Смена тарифа выполняется операцией POST /dalacom/v1/products/{id}/tariff-change с датой вступления в силу", "USE_TARIFF_CHANGE");
    if (patch.billingAccount && patch.billingAccount.id !== prev.billingAccount.id) throw unprocessable("Подписку нельзя перенести на другой лицевой счёт", "ACCOUNT_LOCKED");
    const charged = lastChargedDate(prev.id);
    if (patch.startDate && dateOf(patch.startDate) !== dateOf(prev.startDate) && charged) throw unprocessable(`Дата начала не меняется: по подписке уже есть начисления до ${charged}`, "PERIOD_ALREADY_CHARGED");
    if (patch.status && !["terminated", "cancelled", prev.status].includes(patch.status))
      throw unprocessable("Статус подписки вычисляется из дат и состояния доступа; вручную можно только terminated", "STATUS_COMPUTED");
    if (patch.status === "terminated" && !next.terminationDate) next.terminationDate = localDateTime(clock.today());
    if (next.terminationDate) {
      const end = dateOf(next.terminationDate)!;
      if (charged && end <= charged) throw unprocessable(`Подписка уже оплачена/выставлена по ${charged}; дата окончания должна быть позже`, "PERIOD_ALREADY_CHARGED");
    }
    next.status = desiredStatus(next, getAccount(prev.billingAccount.id));
  });
  repo.on(...C.product, "afterPatch", (doc) => { if (doc.billingAccount?.id) syncAccount(doc.billingAccount.id); });
  repo.on(...C.product, "beforeDelete", (doc) => {
    if (one("SELECT 1 FROM charge WHERE product_id=?", doc.id)) throw new TmfError(409, `По подписке ${doc.id} есть начисления; закройте её через terminationDate`, "Conflict", "PRODUCT_HAS_CHARGES");
  });

  /* ── TMF676 Payment / Refund ── */
  repo.on(...C.payment, "beforeCreate", (doc) => {
    let id: string;
    try {
      const inp = parsePaymentBody(doc);
      const acc = inp.accountId ? getAccount(inp.accountId) : undefined;
      // blueprint №13: the payment is identified by the billing-account number; an unknown number goes to the manual queue
      if (!acc && inp.amountMinor > 0) { queueUnidentified(doc, inp); return; }
      // blueprint №5, №8: a payment to a PREPAID account goes to its balance (TMF654 top-up), then the billing-day rules apply
      if (acc?.payment_type === "prepaid") { payToBalance(doc, acc.id, inp); return; }
      id = postPayment(inp).id;
    } catch (e) {
      // TMF676: the payment notification is registered even when it cannot be posted (unknown account, no amount,
      // wrong currency…): status "rejected" with the reason, no money movement. Duplicates (409) are still refused.
      if (!(e instanceof TmfError) || e.status === 409) throw e;
      const rid = seqId("PAY");
      const accId = doc.account?.id ? String(doc.account.id) : undefined;
      const known = accId ? getAccount(accId) : undefined;
      journal(known ? known.id : null, "PAYMENT_REJECTED", `Платёж ${rid} не проведён (${e.code}): ${e.message}`, { refType: "Payment", refId: rid });
      const now = clock.nowIso();
      Object.assign(doc, {
        id: rid, name: doc.name ?? `Платёж ${rid}`, status: "rejected", statusDate: now, paymentDate: now,
        description: `Платёж не проведён: ${e.message}`,
        account: { ...(doc.account ?? {}), ...(known ? { href: ref(C.account, known.id).href, "@referredType": "BillingAccount" } : {}) },
        paymentMethod: doc.paymentMethod ?? {}, totalAmount: doc.totalAmount ?? {}, paymentItem: [],
      });
      return;
    }
    const given = { paymentMethod: doc.paymentMethod, channel: doc.channel, payer: doc.payer, name: doc.name, authorizationCode: doc.authorizationCode };
    const built: any = paymentDoc(id);
    for (const k of Object.keys(doc)) delete doc[k];
    Object.assign(doc, built, Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined && !(typeof v === "object" && !Object.keys(v).length))));
  });
  repo.on(...C.payment, "afterCreate", (doc) => {
    if (doc.status !== "succeeded" || getAccount(doc.account?.id)?.payment_type !== "postpaid") return;
    const accountId = doc.account.id;
    afterAllocation(accountId, {
      bills: new Set(all<any>("SELECT id FROM bill WHERE account_id=?", accountId).map((r) => r.id)),
      payments: new Set(all<any>("SELECT id FROM payment WHERE account_id=?", accountId).map((r) => r.id)),
    });
    afterPostpaidPayment(accountId, doc.id);
    notify(accountId, "payment_received", `pay:${doc.id}`, `Платёж ${doc.totalAmount?.value?.toLocaleString?.("ru-RU") ?? doc.totalAmount?.value} ₸ получен (${doc.id}). Спасибо!`);
  });
  repo.on(...C.payment, "beforePatch", () => { throw new TmfError(409, "Проведённый платёж не изменяется; используйте возврат (refund)", "Conflict", "PAYMENT_IMMUTABLE"); });
  repo.on(...C.payment, "beforeDelete", () => { throw new TmfError(409, "Проведённый платёж не удаляется; используйте возврат (refund)", "Conflict", "PAYMENT_IMMUTABLE"); });

  repo.on(...C.refund, "beforeCreate", (doc) => {
    const id = postRefund(doc);
    const r = one<any>("SELECT * FROM refund WHERE id=?", id)!;
    Object.assign(doc, {
      id, status: "succeeded", refundDate: clock.nowIso(), amount: money(r.amount_minor), totalAmount: money(r.amount_minor),
      payment: ref(C.payment, r.payment_id, `Платёж ${r.payment_id}`, "Payment"), account: ref(C.account, r.account_id, r.account_id, "BillingAccount"),
    });
  });
  repo.on(...C.refund, "afterCreate", (doc) => syncAccount(doc.account.id));

  /* ── TMF654 Prepay balance ── */
  /* POST /bucket — extension required by CTK-TMF654 4.0.0 (absent from the spec file): non-monetary allowance buckets */
  repo.on(...C.bucket, "beforeCreate", (doc) => {
    const usage = String(doc.usageType ?? "");
    if (usage === "monetary") throw new TmfError(409, "Денежный бакет создаётся вместе с предоплатным лицевым счётом (один на счёт); пополнение — TMF654 topupBalance", "Conflict", "MONETARY_BUCKET_EXISTS");
    if (!["voice", "data", "sms", "other"].includes(usage)) throw unprocessable("usageType: voice | data | sms | other (денежный бакет создаётся вместе со счётом)", "INVALID_USAGE_TYPE");
    const accId = doc.partyAccount?.id ? String(doc.partyAccount.id) : undefined;
    const acc = accId ? mustAccount(accId) : undefined;
    doc.id = seqId("BKT");
    Object.assign(doc, {
      status: doc.status ?? "active", confirmationDate: clock.nowUtc(), requestedDate: doc.requestedDate ?? clock.nowUtc(),
      name: doc.name ?? `Пакет ${usage}${acc ? ` ${acc.id}` : ""}`, isShared: doc.isShared ?? false,
      description: doc.description ?? "Немонетарный бакет (пакет услуг): учитывается без финансового эффекта",
      ...(acc ? { partyAccount: { id: acc.id, href: ref(C.account, acc.id).href, name: acc.id, "@referredType": "BillingAccount" } } : {}),
    });
  });
  repo.on(...C.topup, "beforeCreate", (doc) => { postTopup(doc); });
  repo.on(...C.topup, "afterCreate", (doc) => {
    const accountId = doc.partyAccount.id;
    afterWalletChange(accountId);
    notify(accountId, "topup", `top:${doc.id}`, `Баланс пополнен на ${doc.amount?.amount} ₸ (${doc.id}).`);
    afterTopup(accountId, doc.id);
  });
  repo.on(...C.adjust, "beforeCreate", (doc) => {
    // blueprint №28: no manual corrections — the balance changes only by payments and system rules (an operator gets 403)
    if (actor().role !== "system") throw new TmfError(403, "Ручные корректировки баланса не предусмотрены: баланс меняется только платежами и системными правилами", "Forbidden", "MANUAL_CORRECTION_FORBIDDEN");
    postAdjust(doc);
  });
  repo.on(...C.adjust, "afterCreate", (doc) => afterWalletChange(doc.partyAccount.id));
  for (const c of [C.topup, C.adjust] as (readonly [string, string])[]) {
    repo.on(c[0], c[1], "beforePatch", (next, ctx) => {
      const allowed = ["description", "reason", "@type", "@baseType", "@schemaLocation"];
      const bad = Object.keys(ctx.patch ?? {}).filter((k) => !allowed.includes(k));
      if (bad.length) throw new TmfError(409, `Операция ${next.id} уже проведена (${ctx.prev.status}); изменить можно только description/reason. Для исправления создайте adjustBalance.`, "Conflict", "BALANCE_ACTION_IMMUTABLE");
    });
    repo.on(c[0], c[1], "beforeDelete", (doc) => {
      if (doc.status === "completed") throw new TmfError(409, `Проведённая операция ${doc.id} не удаляется; создайте adjustBalance`, "Conflict", "BALANCE_ACTION_IMMUTABLE");
      run("DELETE FROM wallet_op WHERE id=? AND status<>'completed'", doc.id);
    });
  }
  repo.on(...C.reserve, "beforeCreate", (doc) => { postReserve(doc); });
  repo.on(...C.reserve, "afterCreate", (doc) => afterWalletChange(doc.partyAccount.id));
  repo.on(...C.reserve, "beforePatch", (next, ctx) => {
    const allowed = ["description", "reason", "status", "@type", "@baseType", "@schemaLocation"];
    const bad = Object.keys(ctx.patch ?? {}).filter((k) => !allowed.includes(k));
    if (bad.length) throw new TmfError(409, `Резерв ${next.id}: можно изменить только status (cancelled — снять резерв), description, reason`, "Conflict", "RESERVATION_IMMUTABLE");
    if (ctx.patch?.status !== undefined && ctx.patch.status !== ctx.prev.status) {
      if (ctx.patch.status !== "cancelled") throw unprocessable("Резерв можно только снять: status=cancelled", "INVALID_STATUS");
      const acc = releaseReserve(next.id, "PATCH status=cancelled");
      Object.assign(next, reservationDoc(next.id), { description: next.description });
      if (acc) afterWalletChange(acc);
    }
  });
  repo.on(...C.reserve, "beforeDelete", (doc) => {
    const acc = releaseReserve(doc.id, "DELETE");
    if (acc) afterWalletChange(acc);
  });
  for (const coll of ["/transferBalance"]) {
    repo.on("TMF654", coll, "beforeCreate", () => {
      throw new TmfError(501, `${coll.slice(1)} не входит в контур DALACOM Billing (один денежный баланс на лицевой счёт)`, "Not Implemented", "NOT_IMPLEMENTED");
    });
  }

  /* ── TMF678 CustomerBill ── */
  repo.on(...C.bill, "beforePatch", (next, ctx) => {
    const b = one<any>("SELECT * FROM bill WHERE id=?", next.id);
    if (!b) return;
    const want = ctx.patch?.state;
    if (want === undefined) return;
    const paid = Number(one<any>("SELECT COALESCE(SUM(amount_minor),0) s FROM allocation WHERE bill_id=? AND reversed_at IS NULL", b.id)!.s);
    if (["partiallyPaid", "settled"].includes(want)) throw unprocessable("Состояния partiallyPaid и settled вычисляются по оплатам (TMF676)", "STATE_COMPUTED");
    if (paid > 0) throw unprocessable(`По счёту ${b.id} уже есть оплаты: состояние ${computedBillState(b, paid)}`, "STATE_COMPUTED");
    run("UPDATE bill SET state=? WHERE id=?", want, b.id);
    journal(b.account_id, "BILL_ISSUED", `Состояние счёта ${b.id}: ${b.state} → ${want}`, { refType: "CustomerBill", refId: b.id });
  });
  repo.on(...C.bill, "afterPatch", (doc) => syncBills([doc.id]));
  repo.on(...C.billOnDemand, "beforeCreate", (doc) => {
    const accountId = String(doc.billingAccount?.id ?? "");
    const acc = mustAccount(accountId);
    doc.id = seqId("BOD");
    try {
      const r = billOnDemand(acc.id);
      Object.assign(doc, {
        name: doc.name ?? `Счёт по требованию для ${acc.id}`, state: r.outcome === "billed" ? "done" : "rejected",
        description: r.outcome === "billed" ? `Выставлен счёт ${r.billId}` : r.reason,
        ...(r.billId ? { customerBill: ref(C.bill, r.billId, undefined, "CustomerBill") } : {}),
      });
    } catch (e) {
      if (!(e instanceof TmfError) || e.status !== 422) throw e;
      Object.assign(doc, { state: "rejected", description: e.message });
    }
    doc.billingAccount = ref(C.account, acc.id, acc.id, "BillingAccount");
    doc.lastUpdate = clock.nowIso();
  });

  /* ── TMF620 prices: money format ── */
  for (const ph of ["beforeCreate", "beforePatch"] as const) {
    repo.on(...C.pop, ph, (doc) => {
      if (doc.price?.value !== undefined) toMinor(doc.price.value, "price.value");
      if (doc.price?.unit && doc.price.unit !== BILLING.currency) throw unprocessable(`Валюта цены должна быть ${BILLING.currency}`, "INVALID_CURRENCY");
    });
  }
}

export { syncBills };
