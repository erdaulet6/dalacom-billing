/**
 * AttentionItem — the operator's «Требует внимания» queue (billing spec v1.2.1 §3).
 *  MODE_ORDER_FAILED     a series of access-mode orders failed; one item per failure, however many series follow;
 *                        closed only when the mode is confirmed or the condition stops (the subscriber paid)
 *  UNIDENTIFIED_PAYMENT  a payment with an unknown billing-account number waits for matching
 *  DUPLICATE_PAYMENT     a channel sent the same channel + correlatorId again (D-07)
 *  TENANT_DISPUTE        QR tenant change: the previous tenant says «я здесь живу» — decided by the documents (doc S5)
 *  RELOCATION            the previous tenant moves the contract to a new address (doc T10)
 *  NONPAYMENT_REVIEW     Financial Hold: postpaid debt unpaid after N days on minimal access while automatic termination is off
 *                        (decision 13.12.2026) — a responsible employee confirms the disconnection or keeps the contract;
 *                        closed automatically when the debt is paid
 */
import { clock } from "../clock.ts";
import { all, one, run, seqId } from "../db.ts";
import { journal } from "./common.ts";

export type AttentionType = "MODE_ORDER_FAILED" | "UNIDENTIFIED_PAYMENT" | "DUPLICATE_PAYMENT" | "TENANT_DISPUTE" | "RELOCATION" | "INSTALL_CANNOT_FIX" | "NONPAYMENT_REVIEW";

export const ATTENTION_RU: Record<AttentionType, string> = {
  MODE_ORDER_FAILED: "Сеть не выполнила заказ на смену режима",
  UNIDENTIFIED_PAYMENT: "Неопознанный платёж",
  DUPLICATE_PAYMENT: "Повтор платежа из канала",
  TENANT_DISPUTE: "Спор при смене жильца: прежний жилец отклонил запрос",
  RELOCATION: "Перенос договора на новый адрес",
  INSTALL_CANNOT_FIX: "Инсталлятор: «Не могу исправить» — разобрать причину на сети (оператор центра управления)",
  NONPAYMENT_REVIEW: "Долг не оплачен после срока ограниченного доступа: подтвердить отключение или оставить договор",
};

/** open an item; MODE_ORDER_FAILED and NONPAYMENT_REVIEW keep one open item per account */
export function openAttention(accountId: string | null, type: AttentionType, ref: string | null, note: string): string {
  if ((type === "MODE_ORDER_FAILED" || type === "NONPAYMENT_REVIEW") && accountId) {
    const open = one<any>("SELECT id FROM attention_item WHERE account_id=? AND type=? AND resolved_at IS NULL", accountId, type);
    if (open) return open.id;
  }
  const id = seqId("ATT");
  run("INSERT INTO attention_item (id, account_id, type, ref, note, created_at) VALUES (?,?,?,?,?,?)", id, accountId, type, ref, note, clock.nowIso());
  journal(accountId, "ATTENTION", `«Требует внимания» ${id}: ${ATTENTION_RU[type]} — ${note}`, { refType: "AttentionItem", refId: id });
  return id;
}

export function resolveAttention(where: { accountId?: string | null; type: AttentionType; ref?: string }, by = "system", why = ""): number {
  const rows = all<any>(`SELECT id, account_id FROM attention_item WHERE type=? AND resolved_at IS NULL ${where.accountId !== undefined ? "AND account_id IS ?" : ""} ${where.ref ? "AND ref=?" : ""}`,
    where.type, ...(where.accountId !== undefined ? [where.accountId] : []), ...(where.ref ? [where.ref] : []));
  for (const r of rows) {
    run("UPDATE attention_item SET resolved_at=?, resolved_by=? WHERE id=?", clock.nowIso(), by, r.id);
    journal(r.account_id, "ATTENTION", `«Требует внимания» ${r.id} закрыта${why ? `: ${why}` : ""}`, { refType: "AttentionItem", refId: r.id });
  }
  return rows.length;
}

export function attentionList(opts: { open?: boolean; accountId?: string } = {}) {
  return all<any>(`SELECT * FROM attention_item WHERE 1=1 ${opts.open ? "AND resolved_at IS NULL" : ""} ${opts.accountId ? "AND account_id=?" : ""} ORDER BY created_at DESC, id DESC LIMIT 500`,
    ...(opts.accountId ? [opts.accountId] : [])).map((r) => ({ id: r.id, account: r.account_id, type: r.type, title: ATTENTION_RU[r.type as AttentionType], ref: r.ref, note: r.note, createdAt: r.created_at, resolvedAt: r.resolved_at, resolvedBy: r.resolved_by }));
}
