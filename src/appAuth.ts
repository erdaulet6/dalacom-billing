/**
 * Who uses the DALACOM app and what he may touch (security of the app, audit 09.12).
 * One app for subscribers and installers; nobody gets a shared token any more:
 *  - a subscriber confirms the phone by an SMS code → a 'phone' session: only the billing accounts (TMF666) of customers
 *    (TMF629 → TMF632 contactMedium) with that phone, their payments (TMF676), top-ups (TMF654) and payment methods (TMF670);
 *    the same session places the order of a new connection (TMF632 → TMF629 → TMF646 → TMF622) for that phone;
 *  - an installer confirms his work phone (TMF669 PartyRole Installer contactMedium) → an 'installer' session: only his own
 *    TMF697 work orders in the app.
 * The answer to the sign-in is shaped as TMF691 userinfo (sub, name, phone_number, userAssets = party roles).
 * Anything else with an app token is 403; the console and the systems keep their TMF672 sessions/tokens (gate.ts).
 */
import { createHash, randomBytes } from "node:crypto";
import { all, one, run } from "./db.ts";
import { ACCESS } from "./config.ts";
import { TmfError } from "./engine/errors.ts";
import { repo } from "./engine/repo.ts";

export type AppSession = { kind: "phone" | "installer"; subject: string };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const phoneDigits = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-10);

export function openAppSession(kind: AppSession["kind"], subject: string) {
  const token = "app_" + randomBytes(32).toString("base64url");
  const now = new Date();
  run("DELETE FROM app_session WHERE expires <= ?", now.toISOString());
  run("INSERT INTO app_session (token_hash, kind, subject, created, expires) VALUES (?,?,?,?,?)", sha(token), kind, subject, now.toISOString(),
    new Date(now.getTime() + ACCESS.sessionHours * 3600_000).toISOString());
  return token;
}
export function appSessionByToken(token: string): AppSession | undefined {
  if (!token.startsWith("app_")) return undefined;
  const s = one<any>("SELECT kind, subject FROM app_session WHERE token_hash=? AND expires > ?", sha(token), new Date().toISOString());
  return s ? { kind: s.kind, subject: s.subject } : undefined;
}
export const closeAppSession = (token: string) => run("DELETE FROM app_session WHERE token_hash=?", sha(token));

/* ───────── ownership: which billing accounts belong to a confirmed phone ───────── */

const phoneOfParty = (doc: any): string => {
  for (const m of doc?.contactMedium ?? []) { const p = phoneDigits(m?.characteristic?.phoneNumber); if (p.length === 10) return p; }
  return "";
};
/** customers (TMF629) whose engaged party (TMF632) or own contact has this phone */
export function customersOfPhone(phone: string): string[] {
  if (phone.length !== 10) return [];
  return all<any>("SELECT id, party_id FROM customer").filter((c) => {
    const cust = repo.get("TMF629", "/customer", c.id);
    if (phoneOfParty(cust) === phone) return true;
    const pid = c.party_id ?? cust?.engagedParty?.id;
    return !!pid && (phoneOfParty(repo.get("TMF632", "/individual", pid)) === phone || phoneOfParty(repo.get("TMF632", "/organization", pid)) === phone);
  }).map((c) => c.id);
}
export function accountsOfPhone(phone: string): Set<string> {
  const ids = customersOfPhone(phone);
  if (!ids.length) return new Set();
  return new Set(all<any>(`SELECT id FROM account WHERE customer_id IN (${ids.map(() => "?").join(",")})`, ...ids).map((a) => a.id));
}
const ownsAccount = (s: AppSession, id: unknown) => s.kind === "phone" && accountsOfPhone(s.subject).has(String(id ?? ""));

/* ───────── the rules: method + path (+ body) a session may use ───────── */

const D = "/dalacom/v1", T = "/tmf-api";
const deny = (why: string) => new TmfError(403, why, "Forbidden", "APP_FORBIDDEN");

/** throws 403 unless this app session may do this request; returns nothing when allowed */
export function checkApp(s: AppSession, method: string, path: string, body: any): void {
  const m = method.toUpperCase();
  let x: RegExpMatchArray | null;

  // the presenter panel of the demo screen (prompt «демо-стенд», §2): open to any session, the route itself needs DEMO_LOGINS
  if (path === `${D}/app/demo/presenter`) return;
  if (s.kind === "installer") {
    // WFM_MODE=tech adds the steps of WFM (act, a photo / signature file), the shift and the materials on hand — his own only
    if ((x = path.match(/^\/dalacom\/v1\/app\/installers\/([^/]+)(\/jobs\/[^/]+\/(stage|decline|checklist|test|cantfix|act|file)|\/availability|\/shift|\/materials\/(?:receive|return))?$/))) {
      if (x[1] !== s.subject) throw deny("Инсталлятор видит и меняет только свои наряды");
      if (((!x[2] || x[3] === "inside") && m === "GET") || (x[2] && x[3] !== "inside" && m === "POST")) return;
    }
    if (m === "GET" && path === `${D}/app/installers`) return;
    throw deny("Этот раздел недоступен в приложении инсталлятора");
  }

  // subscriber ('phone')
  if (m === "GET" && path === `${D}/app/me`) return;                          // own profile: TMF629 Customer of the confirmed phone
  if ((x = path.match(/^\/dalacom\/v1\/app\/accounts\/([^/]+)(\/(wifi|inside|upgrade|payment-model|hold|hold\/end|hold\/extend|disconnect|disconnect\/cancel|visit|takeover\/[^/]+))?$/))) {
    if (!ownsAccount(s, x[1])) throw deny("Это не ваш лицевой счёт");
    if (((!x[2] || x[3] === "inside") && m === "GET") || (x[2] && x[3] !== "inside" && m === "POST")) return;
  }
  // QR tenant change: the new tenant's own request (the handler checks that the request is of this phone)
  if (m === "POST" && path === `${D}/app/takeover`) return;
  if ((x = path.match(/^\/dalacom\/v1\/app\/takeover\/[^/]+(\/cancel)?$/)) && ((!x[1] && m === "GET") || (x[1] && m === "POST"))) return;
  if (m === "POST") {
    // a new connection for this phone (TMF632 → TMF629 → TMF646 → TMF622): the contact phone must be the confirmed one
    if (path === `${T}/party/v4/individual` || path === `${T}/customerManagement/v4/customer`) {
      // one sign-in = one customer: a phone that is already a TMF629 Customer orders and pays as that customer, it does not register again
      if (customersOfPhone(s.subject).length) throw deny("На этот номер уже есть учётная запись DALACOM — войдите по номеру телефона");
      if (phoneOfParty(body) === s.subject) return;
      throw deny("Телефон в анкете должен совпадать с подтверждённым по SMS");
    }
    if (path === `${T}/appointment/v4/appointment`) return;                    // a visit window; confirmed only by the order below
    // TMF621: a request to support — only on behalf of one's own customer
    if (path === `${T}/troubleTicket/v4/troubleTicket`) {
      const cust = (body?.relatedParty ?? []).find((p: any) => p?.role === "Customer")?.id;
      if (cust && customersOfPhone(s.subject).includes(String(cust))) return;
      throw deny("Обращение оформляется только от своего имени");
    }
    if (path === `${T}/productOrderingManagement/v4/productOrder`) {
      if (phoneDigits(body?.notificationContact) !== s.subject) throw deny("Заказ оформляется на подтверждённый телефон");
      const cust = (body?.relatedParty ?? []).find((p: any) => p?.role === "Customer")?.id;
      if (cust && !customersOfPhone(s.subject).includes(String(cust))) throw deny("Заказ можно оформить только на себя");
      return;
    }
    // money arrives from the payment channels (TMF676 by SYS-bank); the app may post test payments only in the demo
    if ((path === `${T}/prepayBalanceManagement/v4/topupBalance` || path === `${T}/paymentManagement/v4/payment`) && !ACCESS.demoPayments)
      throw deny("Оплата проходит через Kaspi или банк — в приложении тестовые платежи выключены");
    if (path === `${T}/prepayBalanceManagement/v4/topupBalance` && ownsAccount(s, body?.partyAccount?.id)) return;
    if (path === `${T}/paymentManagement/v4/payment` && ownsAccount(s, body?.account?.id)) return;
    if (path === `${T}/paymentMethod/v4/paymentMethod` && (body?.account ?? []).length && (body.account as any[]).every((a) => ownsAccount(s, a?.id))) return;
  }
  // own profile: TMF629 Customer (saved places, notification preferences, contacts) and its TMF632 Individual (name, e-mail);
  // the confirmed phone stays — it is the sign-in
  if (m === "PATCH" && (x = path.match(/^\/tmf-api\/(customerManagement\/v4\/customer|party\/v4\/individual)\/([^/]+)$/))) {
    const ids = customersOfPhone(s.subject);
    const mine = x[1].startsWith("customer") ? ids.includes(x[2]) : ids.some((c) => repo.get("TMF629", "/customer", c)?.engagedParty?.id === x![2]);
    const allowed = x[1].startsWith("customer") ? ["characteristic", "contactMedium"] : ["givenName", "familyName", "fullName", "contactMedium"];
    if (!mine) throw deny("Это не ваш профиль");
    const bad = Object.keys(body ?? {}).filter((k) => !allowed.includes(k));
    if (bad.length) throw deny(`В приложении меняются только: ${allowed.join(", ")}`);
    if (body?.contactMedium && phoneOfParty(body) !== s.subject) throw deny("Телефон входа меняется только через поддержку");
    return;
  }
  if (m === "PATCH" && (x = path.match(/^\/tmf-api\/paymentMethod\/v4\/paymentMethod\/([^/]+)$/))) {
    const pm = repo.get("TMF670", "/paymentMethod", x[1]);
    if (pm && (pm.account ?? []).length && (pm.account as any[]).every((a: any) => ownsAccount(s, a?.id))) return;
  }
  throw deny("Это действие недоступно в приложении абонента");
}
