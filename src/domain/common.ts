import { clock } from "../clock.ts";
import { run } from "../db.ts";
import { actor } from "../actor.ts";
import { hrefOf } from "../engine/repo.ts";

/** TMF collections used by the billing domain */
export const C = {
  account: ["TMF666", "/billingAccount"],
  bill: ["TMF678", "/customerBill"],
  acbr: ["TMF678", "/appliedCustomerBillingRate"],
  billOnDemand: ["TMF678", "/customerBillOnDemand"],
  payment: ["TMF676", "/payment"],
  refund: ["TMF676", "/refund"],
  bucket: ["TMF654", "/bucket"],
  topup: ["TMF654", "/topupBalance"],
  adjust: ["TMF654", "/adjustBalance"],
  accumulated: ["TMF654", "/accumulatedBalance"],
  reserve: ["TMF654", "/reserveBalance"],
  offering: ["TMF620", "/productOffering"],
  pop: ["TMF620", "/productOfferingPrice"],
  product: ["TMF637", "/product"],
  order: ["TMF622", "/productOrder"],
  cancelOrder: ["TMF622", "/cancelProductOrder"],
  paymentMethod: ["TMF670", "/paymentMethod"],
  message: ["TMF681", "/communicationMessage"],
  promotion: ["TMF671", "/promotion"],
} as const satisfies Record<string, readonly [string, string]>;

export function ref(c: readonly [string, string], id: string, name?: string, referredType?: string, extra: Record<string, any> = {}) {
  return { id, href: hrefOf(c[0], c[1], id), ...(name ? { name } : {}), ...(referredType ? { "@referredType": referredType } : {}), ...extra };
}

export type JournalEntry =
  | "BILL_ISSUED" | "PAYMENT" | "PAYMENT_REJECTED" | "ALLOCATION" | "CREDIT_NOTE" | "ADJUSTMENT" | "TOPUP" | "PERIOD_DEBIT" | "DEBIT_REJECTED"
  | "REFUND" | "PAYMENT_REVERSED" | "ACTIVATION" | "OSS_ERROR" | "APPROVAL" | "PERIOD_CLOSE" | "RECONCILIATION" | "ACCESS_RESTRICT" | "ACCESS_RESTORE" | "TARIFF_CHANGE" | "TARIFF_CONNECT" | "PRICE_VERSION" | "ACCOUNT_OPENED" | "CLOCK" | "ORDER" | "INSTALLER_REWARD" | "PAYOUT" | "NOTIFICATION" | "PAYMENT_METHOD" | "AUTOPAY"
  | "ATTENTION" | "ACCESS_MODE" | "DAILY_JOB" | "MODEL_CHANGE" | "TERMINATION" | "COLLECTION" | "SERVICE_PROBLEM" | "STATEMENT" | "CATALOG" | "SETTING"
  | "TECH_READY" | "PREPAY_REQUEST" | "PREPAY_PAID" | "DISMANTLE" | "CUSTOMER_CONFIRM";

/** append to the financial journal (same transaction as the business change) */
export function journal(accountId: string | null, entry: JournalEntry, text: string, opts: { book?: "AR" | "WALLET" | "NONE"; amount?: number; refType?: string; refId?: string } = {}) {
  run("INSERT INTO journal (time, sim_time, account_id, entry, book, amount_minor, ref_type, ref_id, text, actor) VALUES (?,?,?,?,?,?,?,?,?,?)",
    new Date().toISOString(), clock.nowIso(), accountId, entry, opts.book ?? "NONE", opts.amount ?? 0, opts.refType ?? null, opts.refId ?? null, text, actor().id);
}

export const RU_REASON: Record<string, string> = {
  overdue: "Просроченная задолженность",
  insufficient_funds: "Недостаточно средств на предоплатном балансе",
};
