/**
 * Prepaid wallet (TMF654): one monetary Bucket per prepaid account.
 *  - TopupBalance  = money credited to the wallet (topup)
 *  - AdjustBalance = period debits for the service (adjustType "recurring", negative amount) and manual adjustments
 * A debit never makes the balance negative: with insufficient funds the AdjustBalance is stored with status "failed"
 * and the reason, and access is restricted.
 */
import { BILLING } from "../config.ts";
import { clock, localDateTime } from "../clock.ts";
import { one, run, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { fmt, quantity, toMinor } from "../money.ts";
import { availableBalance, getAccount, getCustomer, mustAccount, reservedBalance, walletBalance, syncAccount } from "./accounts.ts";
import { C, journal, ref } from "./common.ts";

export const bucketId = (accountId: string) => `BKT-${accountId}`;

function partyAccount(accountId: string) {
  const acc = getAccount(accountId)!;
  const cust = getCustomer(acc.customer_id)!;
  return { id: acc.id, href: ref(C.account, acc.id).href, name: `${acc.id} · ${cust.name}`, status: acc.access_state === "restricted" ? "suspended" : "active", "@referredType": "BillingAccount" };
}

export function syncBucket(accountId: string) {
  const acc = getAccount(accountId);
  if (!acc || acc.payment_type !== "prepaid") return;
  const bal = walletBalance(accountId);
  const reserved = reservedBalance(accountId);
  const cust = getCustomer(acc.customer_id)!;
  const id = bucketId(accountId);
  const last = one<any>("SELECT MAX(t) AS t FROM (SELECT MAX(sim_created) t FROM wallet_op WHERE account_id=? AND status='completed' UNION ALL SELECT MAX(sim_created) FROM reservation WHERE account_id=?)", accountId, accountId)?.t;
  repo.upsert(C.bucket[0], C.bucket[1], {
    id, name: `Денежный баланс ${accountId}`, description: `Предоплатный баланс лицевого счёта ${accountId}`, isShared: false,
    remainingValueName: `${fmt(bal)} (доступно ${fmt(bal - reserved)})`, remainingValue: quantity(bal), reservedValue: quantity(reserved),
    confirmationDate: new Date(Date.parse(last ?? acc.created)).toISOString(),
    usageType: "monetary", status: acc.access_state === "restricted" ? "suspended" : "active",
    partyAccount: partyAccount(accountId),
    relatedParty: [{ id: cust.id, name: cust.name, role: "customer", "@referredType": cust.kind === "organization" ? "Organization" : "Individual" }],
    validFor: { startDateTime: acc.created }, "@type": "Bucket",
  });
  repo.upsert(C.accumulated[0], C.accumulated[1], {
    id: `ACB-${accountId}`, name: `Итоговый баланс ${accountId}`, description: "Сумма денежных бакетов лицевого счёта",
    bucket: [ref(C.bucket, id, `Денежный баланс ${accountId}`)], partyAccount: partyAccount(accountId), totalBalance: quantity(bal), "@type": "AccumulatedBalance",
  });
}

/** AdjustBalance projection of a wallet operation (period debit or manual adjustment) */
export function walletDebitDoc(opId: string) {
  const w = one<any>("SELECT * FROM wallet_op WHERE id=?", opId)!;
  const sign = w.kind === "adjust_credit" ? 1 : -1;
  const prev = repo.get(C.adjust[0], C.adjust[1], opId) ?? {};
  return {
    ...prev,
    id: opId,
    description: w.kind === "period_debit" ? `Списание за услугу: ${w.reason ?? ""}` : `Корректировка баланса: ${w.reason ?? ""}`,
    reason: w.status === "failed" ? w.reason : w.kind === "period_debit" ? (w.period?.length === 10 ? `Абонплата: месяц с расчётного дня ${w.period}` : `Абонплата за ${w.period}`) : w.reason,
    adjustType: w.kind === "period_debit" ? "recurring" : "oneTime",
    amount: quantity(sign * w.amount_minor),
    usageType: "monetary",
    status: w.status,
    requestedDate: w.sim_created,
    confirmationDate: w.sim_created,
    bucket: ref(C.bucket, bucketId(w.account_id), `Денежный баланс ${w.account_id}`),
    partyAccount: partyAccount(w.account_id),
    ...(w.product_id ? { product: [ref(C.product, w.product_id, undefined, "Product")] } : {}),
    ...(w.period ? { validFor: { startDateTime: localDateTime(w.period.length === 10 ? w.period : `${w.period}-01`) } } : {}),
    "@type": "AdjustBalance",
  };
}

function accountOfBucket(body: any): string {
  const bId = String(body.bucket?.id ?? "");
  const fromBucket = bId.startsWith("BKT-") ? bId.slice(4) : undefined;
  const fromParty = body.partyAccount?.id ? String(body.partyAccount.id) : undefined;
  const accountId = fromBucket ?? fromParty;
  if (!accountId) throw new TmfError(422, "Укажите bucket.id (BKT-<лицевой счёт>) или partyAccount.id", "Unprocessable Entity", "BUCKET_NOT_FOUND");
  if (fromBucket && fromParty && fromBucket !== fromParty) throw new TmfError(422, `bucket ${bId} не принадлежит лицевому счёту ${fromParty}`, "Unprocessable Entity", "BUCKET_ACCOUNT_MISMATCH");
  const acc = mustAccount(accountId);
  if (acc.payment_type !== "prepaid") throw new TmfError(422, `${accountId} — постоплатный счёт: используйте платёж TMF676`, "Unprocessable Entity", "NOT_PREPAID");
  return accountId;
}

function amountOf(body: any): number {
  if (body.amount?.units && body.amount.units !== BILLING.currency) throw new TmfError(422, `Единица ${body.amount.units} не поддерживается, используйте ${BILLING.currency}`, "Unprocessable Entity", "INVALID_CURRENCY");
  if (body.usageType && body.usageType !== "monetary") throw new TmfError(422, "Поддерживается только денежный баланс (usageType=monetary)", "Unprocessable Entity", "INVALID_USAGE_TYPE");
  return toMinor(body.amount?.amount, "amount.amount");
}

/** TMF654 POST topupBalance (called from the beforeCreate hook): credits the wallet and fills the document */
export function postTopup(doc: any): string {
  const accountId = accountOfBucket(doc);
  const amountMinor = amountOf(doc);
  if (amountMinor <= 0) throw new TmfError(422, "Сумма пополнения должна быть больше нуля", "Unprocessable Entity", "INVALID_AMOUNT");
  const id = seqId("TOP");
  const bal = walletBalance(accountId);
  run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, reason, balance_after_minor, created, sim_created) VALUES (?,?,'topup',?,'completed',?,?,?,?)`,
    id, accountId, amountMinor, doc.reason ?? doc.description ?? "Пополнение баланса", bal + amountMinor, new Date().toISOString(), clock.nowIso());
  journal(accountId, "TOPUP", `Пополнение кошелька ${id}: +${fmt(amountMinor)}, баланс ${fmt(bal + amountMinor)}`, { book: "WALLET", amount: amountMinor, refType: "TopupBalance", refId: id });
  Object.assign(doc, {
    id, status: "completed", confirmationDate: clock.nowIso(), requestedDate: doc.requestedDate ?? clock.nowIso(),
    usageType: "monetary", amount: quantity(amountMinor), bucket: ref(C.bucket, bucketId(accountId), `Денежный баланс ${accountId}`),
    partyAccount: partyAccount(accountId), description: doc.description ?? `Пополнение баланса ${accountId}`,
  });
  return accountId;
}

/** TMF654 POST adjustBalance: manual credit (+) or debit (−); a debit beyond the balance is stored as failed */
export function postAdjust(doc: any): string {
  const accountId = accountOfBucket(doc);
  const amountMinor = amountOf(doc);
  if (amountMinor === 0) throw new TmfError(422, "Сумма корректировки не может быть нулевой", "Unprocessable Entity", "INVALID_AMOUNT");
  const bal = availableBalance(accountId);
  const id = seqId("ADJ");
  const debit = amountMinor < 0;
  const failed = debit && bal < -amountMinor;
  const reason = failed ? `Недостаточно средств: к списанию ${fmt(-amountMinor)}, доступно ${fmt(bal)}` : String(doc.reason ?? doc.description ?? "Корректировка баланса");
  run(`INSERT INTO wallet_op (id, account_id, kind, amount_minor, status, reason, balance_after_minor, created, sim_created) VALUES (?,?,?,?,?,?,?,?,?)`,
    id, accountId, debit ? "adjust_debit" : "adjust_credit", Math.abs(amountMinor), failed ? "failed" : "completed", reason, failed ? walletBalance(accountId) : walletBalance(accountId) + amountMinor, new Date().toISOString(), clock.nowIso());
  journal(accountId, failed ? "DEBIT_REJECTED" : "ADJUSTMENT", failed ? `Отказ в корректировке ${id}: ${reason}` : `Корректировка баланса ${id}: ${fmt(amountMinor)} — ${reason}`, { book: "WALLET", amount: failed ? 0 : amountMinor, refType: "AdjustBalance", refId: id });
  Object.assign(doc, walletDebitDoc(id), { id });
  return accountId;
}

/** TMF654 ReserveBalance: holds money on the balance (reduces the available amount) */
export function reservationDoc(id: string) {
  const r = one<any>("SELECT * FROM reservation WHERE id=?", id)!;
  const acc = getAccount(r.account_id)!;
  const cust = getCustomer(acc.customer_id)!;
  const prev = repo.get(C.reserve[0], C.reserve[1], id) ?? {};
  return {
    ...prev, id, status: r.status, description: prev.description ?? `Резерв средств на ${r.account_id}`, ...(r.reason ? { reason: r.reason } : {}),
    amount: quantity(r.amount_minor), usageType: "monetary", requestedDate: r.sim_created, confirmationDate: r.released ?? r.sim_created,
    bucket: ref(C.bucket, bucketId(r.account_id), `Денежный баланс ${r.account_id}`), partyAccount: partyAccount(r.account_id),
    relatedParty: [{ id: cust.id, name: cust.name, role: "customer", "@referredType": cust.kind === "organization" ? "Organization" : "Individual" }],
    "@type": "ReserveBalance",
  };
}

export function postReserve(doc: any): string {
  const accountId = accountOfBucket(doc);
  const amountMinor = amountOf(doc);
  if (amountMinor <= 0) throw new TmfError(422, "Сумма резерва должна быть больше нуля", "Unprocessable Entity", "INVALID_AMOUNT");
  const avail = availableBalance(accountId);
  const failed = avail < amountMinor;
  const id = seqId("RSV");
  const reason = failed ? `Недостаточно средств для резерва: нужно ${fmt(amountMinor)}, доступно ${fmt(avail)}` : String(doc.reason ?? doc.description ?? "Резерв средств");
  run("INSERT INTO reservation (id, account_id, amount_minor, status, reason, created, sim_created) VALUES (?,?,?,?,?,?,?)", id, accountId, amountMinor, failed ? "failed" : "completed", reason, new Date().toISOString(), clock.nowIso());
  journal(accountId, failed ? "DEBIT_REJECTED" : "ADJUSTMENT", failed ? `Отказ в резерве ${id}: ${reason}` : `Резерв ${id}: ${fmt(amountMinor)} заблокировано на балансе`, { book: "WALLET", amount: 0, refType: "ReserveBalance", refId: id });
  const keepDesc = doc.description;
  Object.assign(doc, reservationDoc(id), keepDesc ? { description: keepDesc } : {});
  return accountId;
}

export function releaseReserve(id: string, why: string) {
  const r = one<any>("SELECT * FROM reservation WHERE id=?", id);
  if (!r || r.status !== "completed") return r?.account_id as string | undefined;
  run("UPDATE reservation SET status='cancelled', released=? WHERE id=?", clock.nowIso(), id);
  journal(r.account_id, "ADJUSTMENT", `Резерв ${id} снят (${why}): ${fmt(r.amount_minor)} снова доступно`, { book: "WALLET", amount: 0, refType: "ReserveBalance", refId: id });
  return r.account_id as string;
}

export function afterWalletChange(accountId: string) {
  syncBucket(accountId);
  syncAccount(accountId);
}
