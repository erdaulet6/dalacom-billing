/** HTTP client for the console: TMF APIs + internal /dalacom/v1. Errors carry the TMF Error message. */
export const T = {
  account: "/tmf-api/accountManagement/v4",
  bill: "/tmf-api/customerBillManagement/v4",
  payment: "/tmf-api/paymentManagement/v4",
  prepay: "/tmf-api/prepayBalanceManagement/v4",
  catalog: "/tmf-api/productCatalogManagement/v4",
  inventory: "/tmf-api/productInventory/v4",
};
export const D = "/dalacom/v1";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export function newKey() {
  return (crypto as any).randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * The signed-in employee (TMF672 rights). The session token goes as Authorization: Bearer …; the server checks every
 * change, the console only hides what the user may not do. A 401 brings the sign-in screen back.
 */
export const SESSION_KEY = "dalacom-session";
let session = (() => { try { return localStorage.getItem(SESSION_KEY) || ""; } catch { return ""; } })();
export const getSession = () => session;
export function setSession(t: string) { session = t; try { if (t) localStorage.setItem(SESSION_KEY, t); else localStorage.removeItem(SESSION_KEY); } catch { /* private mode */ } }

type Perm = { function: string; name: string; permissionSpecification: string };
export interface Me { login: string; name: string; role: string; kind: string; principal: string; permissionSet: string; can: string[]; reads: string[]; permissions: Perm[]; readPermissions: Perm[]; oss?: string | null; temporaryCredential?: boolean }
/** user = null and enforced = false: development mode without sign-in (the server acts as the system, everything allowed) */
export const auth = { user: null as Me | null, enforced: true, ready: false };
const listeners = new Set<() => void>();
export const onAuth = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const authChanged = () => listeners.forEach((f) => f());
/** may the current user change this function? (TMF672 PermissionSpecification.function) */
export const can = (fn: string) => (auth.user ? auth.user.can.includes(fn) : !auth.enforced);
/** may the current user see this section? (TMF672 PermissionSpecification.function, action "read") */
export const canSee = (area: string) => (auth.user ? auth.user.reads.includes(area) : !auth.enforced);

export async function call<X = any>(method: string, path: string, body?: any, key?: string): Promise<X & { __replayed?: boolean }> {
  const r = await fetch(path, {
    method,
    headers: { "content-type": method === "PATCH" ? "application/merge-patch+json" : "application/json", ...(session ? { Authorization: `Bearer ${session}` } : {}), ...(key ? { "Idempotency-Key": key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
  if (r.status === 401 && ["INVALID_TOKEN", "AUTH_REQUIRED"].includes(json?.code)) { setSession(""); auth.user = null; authChanged(); }
  if (!r.ok) throw new ApiError(r.status, json?.message ?? `HTTP ${r.status}`, json?.code);
  if (json && typeof json === "object" && r.headers.get("Idempotent-Replayed")) Object.defineProperty(json, "__replayed", { value: true });
  return json;
}
export const get = <X = any>(p: string) => call<X>("GET", p);
export const post = <X = any>(p: string, b?: any, key?: string) => call<X>("POST", p, b ?? {}, key);

const nf = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** minor units (tiyn) -> "6 000,00 ₸" */
export const kzt = (minor?: number | null) => (minor == null ? "—" : `${minor < 0 ? "−" : ""}${nf.format(Math.abs(minor) / 100).replace(/ /g, " ")} ₸`);
/** TMF Money/Quantity value (tenge) -> "6 000,00 ₸" */
export const kztV = (v?: number | null) => (v == null ? "—" : kzt(Math.round(v * 100)));
export const d = (s?: string | null) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : "—");
export const dt = (s?: string | null) => (s ? `${d(s.slice(0, 10))} ${s.slice(11, 16)}` : "—");
export const month = (p?: string | null) => {
  if (!p || !/^\d{4}-\d{2}$/.test(p)) return p ?? "—";
  const m = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"][Number(p.slice(5)) - 1];
  return `${m} ${p.slice(0, 4)}`;
};
