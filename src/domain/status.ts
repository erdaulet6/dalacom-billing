/**
 * Independent states of a subscriber (ТЗ биллинга 13.12, этап 6) and the one staff label derived from them.
 *
 * The states are kept apart and each has its own TM Forum source:
 *   account   — TMF666 BillingAccount.state            (account.state / status OPEN|CLOSED)
 *   product   — TMF637 Product.status                  (created | pendingActive | active | suspended | pendingTerminate | terminated | cancelled)
 *   service   — TMF638 Service.state, as OSS confirmed  (activation = the last «activate» command of the OSS bus)
 *   finance   — DALACOM: balance / debt (TMF666 + TMF654 + TMF678 figures, no TMF status of its own)
 *   network   — DALACOM: what the line really gives    (full | limited 1 Mbit/s | none) — only after OSS confirmation
 *   order     — TMF622 ProductOrder.state, TMF697 WorkOrder.state (the installation)
 *
 * The staff labels («Ожидает подключения» …) are DALACOM user names, NOT TM Forum statuses; their mapping is the table below.
 * The rule that fixes LS-100006: «Полный доступ» is never shown before OSS confirmed the activation of a product.
 */
import { clock } from "../clock.ts";
import { one } from "../db.ts";
import { balances, getAccount, productsOf } from "./accounts.ts";
import { confirmedAccess } from "./access.ts";
import { holdOf } from "./hold.ts";
import { orderTracker, ordersOf } from "./orders.ts";

export type ServiceCode = "awaitingConnection" | "installScheduled" | "installInProgress" | "needsRepair" | "awaitingPayment"
  | "active" | "suspended" | "financialRestriction" | "disconnected";

/** staff label (RU / KK) and the TM Forum facts it is derived from */
export const SERVICE_LABEL: Record<ServiceCode, { ru: string; kk: string; tone: "ok" | "warn" | "bad" | "info" | "muted"; tmf: string }> = {
  awaitingConnection:   { ru: "Ожидает подключения", kk: "Қосылуды күтуде", tone: "info", tmf: "TMF622 acknowledged/inProgress · TMF637 pendingActive" },
  installScheduled:     { ru: "Назначен монтаж", kk: "Монтаж тағайындалды", tone: "info", tmf: "TMF697 WorkOrder acknowledged · TMF646 Appointment confirmed · TMF637 pendingActive" },
  installInProgress:    { ru: "Монтаж выполняется", kk: "Монтаж жүріп жатыр", tone: "info", tmf: "TMF697 WorkOrder inProgress · TMF637 pendingActive" },
  needsRepair:          { ru: "Требуется устранение неисправности", kk: "Ақауды жою қажет", tone: "bad", tmf: "TMF640/TMF641 activation failed · TMF637 pendingActive" },
  awaitingPayment:      { ru: "Ожидает оплаты", kk: "Төлемді күтуде", tone: "warn", tmf: "TMF697 completed · TMF637 pendingActive · TMF654 balance below the first debit" },
  active:               { ru: "Активен", kk: "Белсенді", tone: "ok", tmf: "TMF637 active · TMF638 active (OSS confirmed)" },
  suspended:            { ru: "Временно приостановлен", kk: "Уақытша тоқтатылған", tone: "warn", tmf: "TMF637 suspended (voluntary hold, DALACOM extension) · TMF638 active, profile WELCOME-1M" },
  financialRestriction: { ru: "Финансовое ограничение", kk: "Қаржылық шектеу", tone: "bad", tmf: "TMF637 active · TMF638 accessMode limited (OSS confirmed)" },
  disconnected:         { ru: "Отключён", kk: "Ажыратылған", tone: "muted", tmf: "TMF666 closed · TMF637 terminated" },
};

export function serviceStatus(accountId: string) {
  const acc = getAccount(accountId);
  const all = productsOf(accountId);
  const live = all.filter((p) => !["terminated", "cancelled"].includes(p.status));
  const activated = live.filter((p) => p.status === "active" || p.status === "suspended");
  const lastActivate = one<any>("SELECT id, status, last_error FROM oss_event WHERE account_id=? AND action='activate' ORDER BY created DESC, id DESC LIMIT 1", accountId);
  const fact = confirmedAccess(accountId).state;
  const h = holdOf(accountId);
  const hold = h && h.start_date <= clock.today() ? h : null;   // a scheduled hold has not started yet
  const b = balances(accountId);
  const finance = b.overdue > 0 ? "overdue" : b.debt > 0 ? "debt" : "ok";
  let code: ServiceCode;
  let order: { id: string; state: string; stage?: string; workOrder?: string } | null = null;
  if (!acc || (acc as any).status === "CLOSED" || (all.length && !live.length)) code = "disconnected";
  else if (hold && activated.length) code = "suspended";
  else if (activated.length) code = fact === "restricted" ? "financialRestriction" : "active";
  else {
    const o = ordersOf(accountId).find((x: any) => !["cancelled", "rejected"].includes(x.state));
    let t: any = null;
    try { t = o ? orderTracker(o.id) : null; } catch { t = null; }
    order = o ? { id: o.id, state: o.state, stage: t?.stage, workOrder: t?.workOrder?.id } : null;
    const testFailed = t?.test?.state === "failed";
    if (lastActivate?.status === "failed" || testFailed) code = "needsRepair";
    else if (t?.workOrder?.state === "completed" && t?.steps?.some((s: any) => s.key === "paid" && !s.done)) code = "awaitingPayment";
    else if (t?.workOrder && ["onSite", "enRoute"].includes(String(t.stage)) || t?.workOrder?.state === "inProgress") code = "installInProgress";
    else if (t?.workOrder || t?.appointment) code = "installScheduled";
    else code = "awaitingConnection";
  }
  // what the line really gives — only from OSS facts; before the first confirmed activation it is «none», never «full»
  const network = !activated.length ? "none" : hold || fact === "restricted" ? "limited" : "full";
  const L = SERVICE_LABEL[code];
  return {
    code, label: L.ru, labelKk: L.kk, tone: L.tone, tmf: L.tmf,
    network, finance,
    states: {
      account: acc ? { state: (acc as any).status ?? acc.state, paymentType: acc.payment_type } : null,
      products: live.map((p) => ({ id: p.id, name: p.name, status: p.status })),
      activation: lastActivate ? { command: lastActivate.id, status: lastActivate.status, error: lastActivate.last_error ?? null } : null,
      accessFact: fact, hold: hold ? { id: hold.id, until: hold.end_date } : null, order,
    },
  };
}
