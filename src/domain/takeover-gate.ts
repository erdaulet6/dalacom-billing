/**
 * QR tenant change (doc S5): the new tenant's onboarding on an ONT freed by the change — only the tenant who asked,
 * and their order completes the request. Kept apart from hold.ts so that the order flow does not import the OSS hooks.
 */
import { clock } from "../clock.ts";
import { one, run } from "../db.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { C } from "./common.ts";

const digits = (s: string) => String(s ?? "").replace(/\D/g, "").slice(-10);

/** onboarding on an ONT freed by a tenant change: only the tenant who asked; their order completes the request */
export function takeoverGate(serial: string, phone: string | null | undefined): void {
  const t = one<any>("SELECT * FROM takeover WHERE ont_serial=? AND status='approved' ORDER BY decided DESC LIMIT 1", serial);
  if (t && phone != null && digits(t.new_phone) !== digits(phone)) throw new TmfError(409, "ONT закреплён за новым жильцом по запросу смены жильца", "Conflict", "ONT_RESERVED");
}
export function takeoverCompleted(serial: string, newOrderId: string) {
  const t = one<any>("SELECT * FROM takeover WHERE ont_serial=? AND status='approved' ORDER BY decided DESC LIMIT 1", serial);
  if (!t) return;
  run("UPDATE takeover SET status='completed' WHERE id=?", t.id);
  const o = repo.get(C.order[0], C.order[1], t.order_id);
  if (o) repo.upsert(C.order[0], C.order[1], { ...o, state: "completed", completionDate: clock.nowIso(), productOrderRelationship: [{ id: newOrderId, href: hrefOf(C.order[0], C.order[1], newOrderId), relationshipType: "isFulfilledBy", "@referredType": "ProductOrder" }] });
}
