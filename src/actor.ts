/**
 * Who performs the current request: a signed-in employee or a system user (src/domain/staff.ts, TMF672),
 * or the billing itself (scheduled rules, seed). Used for the journal and for the permission checks inside business rules.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { TmfError } from "./engine/errors.ts";

export interface Operator {
  id: string; name: string;
  /** "system" only for the billing's own rules; employees and system users are "operator" and act by their TMF672 rights */
  role: "operator" | "system";
  functions?: string[]; roleName?: string;
  /** a subscriber signed in to the app: the permanent id of his TMF720 DigitalIdentity and the confirmed login phone (+7XXXXXXXXXX) */
  identityId?: string | null; loginPhone?: string;
}
const als = new AsyncLocalStorage<Operator>();
const SYSTEM: Operator = { id: "system", name: "Система", role: "system" };

export const runAs = <T>(op: Operator, fn: () => T) => als.run(op, fn);
export const actor = (): Operator => als.getStore() ?? SYSTEM;
/** may the current user change this function (TMF672 PermissionSpecification.function)? The billing itself may everything. */
export const can = (fn: string, a: Operator = actor()) => a.role === "system" || !!a.functions?.includes(fn);
export function requirePermission(fn: string, what: string) {
  const a = actor();
  if (!can(fn, a)) throw new TmfError(403, `${what}: нет права «${fn}» (TMF672). Текущий пользователь — ${a.name}${a.roleName ? ` (${a.roleName})` : ""}`, "Forbidden", "FORBIDDEN");
  return a;
}
