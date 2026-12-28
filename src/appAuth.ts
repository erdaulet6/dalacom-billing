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
import { accountsOfIdentity, customersOfIdentity } from "./domain/identity.ts";

export type AppSession = { kind: "phone" | "installer"; subject: string; identityId: string | null; tokenHash: string };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const phoneDigits = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-10);
export const tokenHashOf = sha;

/** a subscriber session is bound to the permanent id of his TMF720 DigitalIdentity (subject keeps the 10 national digits for the journal) */
export function openAppSession(kind: AppSession["kind"], subject: string, identityId: string | null = null, device?: string) {
  const token = "app_" + randomBytes(32).toString("base64url");
  const now = new Date();
  run("DELETE FROM app_session WHERE expires <= ?", now.toISOString());
  run("INSERT INTO app_session (token_hash, kind, subject, created, expires, identity_id, device, last_seen) VALUES (?,?,?,?,?,?,?,?)", sha(token), kind, subject, now.toISOString(),
    new Date(now.getTime() + ACCESS.sessionHours * 3600_000).toISOString(), identityId, device ? String(device).slice(0, 80) : null, now.toISOString());
  if (identityId) run("UPDATE digital_identity SET last_login=? WHERE id=?", now.toISOString(), identityId);
  return token;
}
export function appSessionByToken(token: string): AppSession | undefined {
  if (!token.startsWith("app_")) return undefined;
  const h = sha(token);
  const s = one<any>("SELECT kind, subject, identity_id, last_seen FROM app_session WHERE token_hash=? AND expires > ?", h, new Date().toISOString());
  if (!s) return undefined;
  // a subscriber session lives only while its identity is active (blocked, released or a changed number ends it)
  if (s.kind === "phone" && s.identity_id && !one("SELECT 1 FROM digital_identity WHERE id=? AND status='active'", s.identity_id)) return undefined;
  if (!s.last_seen || Date.now() - Date.parse(s.last_seen) > 60_000) run("UPDATE app_session SET last_seen=? WHERE token_hash=?", new Date().toISOString(), h);
  return { kind: s.kind, subject: s.subject, identityId: s.identity_id ?? null, tokenHash: h };
}
export const closeAppSession = (token: string) => run("DELETE FROM app_session WHERE token_hash=?", sha(token));
export const sessionsOf = (identityId: string, current?: string) => all<any>("SELECT token_hash, device, created, last_seen, expires FROM app_session WHERE identity_id=? AND expires > ? ORDER BY created DESC", identityId, new Date().toISOString())
  .map((r) => ({ id: r.token_hash.slice(0, 16), device: r.device ?? "Приложение DALACOM", created: r.created, lastSeen: r.last_seen ?? r.created, expires: r.expires, current: r.token_hash === current }));
export function endSessionById(identityId: string, id: string) {
  const r = run("DELETE FROM app_session WHERE identity_id=? AND substr(token_hash,1,16)=?", identityId, String(id ?? "").slice(0, 16));
  if (!r.changes) throw new TmfError(404, "Сеанс не найден", "Not Found", "NOT_FOUND");
  return { id, ended: true };
}

/* ───────── ownership: the billing accounts of the customer of a signed-in identity (SQL, no scan of phones) ───────── */

const phoneOfParty = (doc: any): string => {
  for (const m of doc?.contactMedium ?? []) { const p = phoneDigits(m?.characteristic?.phoneNumber); if (p.length === 10) return p; }
  return "";
};
export const customersOfSession = (s: AppSession) => (s.kind === "phone" ? customersOfIdentity(s.identityId) : []);
const ownsAccount = (s: AppSession, id: unknown) => s.kind === "phone" && accountsOfIdentity(s.identityId).has(String(id ?? ""));

/* ───────── the rules: method + path (+ body) a session may use ───────── */

const D = "/dalacom/v1", T = "/tmf-api";
const deny = (why: string) => new TmfError(403, why, "Forbidden", "APP_FORBIDDEN");

/** throws 403 unless this app session may do this request; returns nothing when allowed */
export function checkApp(s: AppSession, method: string, path: string, body: any): void {
  const m = method.toUpperCase();
  let x: RegExpMatchArray | null;

  // the presenter panel of the demo screen (prompt «демо-стенд», §2): open to any session, the route itself needs DEMO_LOGINS
  if (path === `${D}/app/demo/presenter`) return;
  if (path === `${D}/app/stand-invite` && (m === "GET" || m === "POST")) return;   // «Показать экран на стенде?» — asked and answered for the phone of this session only
  if (s.kind === "installer") {
    // WFM_MODE=tech adds the steps of WFM (act, a photo / signature file), the shift and the materials on hand — his own only
    if ((x = path.match(/^\/dalacom\/v1\/app\/installers\/([^/]+)(\/jobs\/[^/]+\/(stage|decline|checklist|test|cantfix|act|file|demo-issue|confirm-code|confirm-code\/verify)|\/availability|\/shift|\/materials\/return)?$/))) {   // 14.12: «Получил на складе» убран — получение только документом склада (/uto/accept)
      if (x[1] !== s.subject) throw deny("Инсталлятор видит и меняет только свои наряды");
      if (((!x[2] || x[3] === "inside" || x[3] === "outage") && m === "GET") || (x[2] && x[3] !== "inside" && x[3] !== "outage" && m === "POST")) return;
    }
    // 14.12: склад УТО — свои документы выдачи (подтвердить / отклонить), своё оборудование, сдать на склад
    if ((x = path.match(/^\/dalacom\/v1\/app\/installers\/([^/]+)\/uto(\/(?:accept|reject|return))?$/))) {
      if (x[1] !== s.subject) throw deny("Инсталлятор видит и меняет только своё оборудование");
      if ((!x[2] && m === "GET") || (x[2] && m === "POST")) return;
    }
    if (m === "GET" && path === `${D}/app/installers`) return;
    throw deny("Этот раздел недоступен в приложении инсталлятора");
  }

  // subscriber ('phone')
  if (m === "GET" && path === `${D}/app/me`) return;
  // own TMF720 DigitalIdentity: sessions, passkeys, phone change, history — every handler works on the identity of this session only
  if (path.startsWith(`${D}/app/identity`) && (m === "GET" || m === "POST" || m === "DELETE")) return;                          // own profile: TMF629 Customer of the confirmed phone
  if ((x = path.match(/^\/dalacom\/v1\/app\/accounts\/([^/]+)(\/(wifi|inside|outage|upgrade|payment-model|hold|hold\/end|hold\/extend|disconnect|disconnect\/cancel|visit|takeover\/[^/]+))?$/))) {
    if (!ownsAccount(s, x[1])) throw deny("Это не ваш лицевой счёт");
    if (((!x[2] || x[3] === "inside" || x[3] === "outage") && m === "GET") || (x[2] && x[3] !== "inside" && x[3] !== "outage" && m === "POST")) return;
  }
  // QR tenant change: the new tenant's own request (the handler checks that the request is of this phone)
  if (m === "POST" && path === `${D}/app/takeover`) return;
  if ((x = path.match(/^\/dalacom\/v1\/app\/takeover\/[^/]+(\/cancel)?$/)) && ((!x[1] && m === "GET") || (x[1] && m === "POST"))) return;
  if (m === "POST") {
    // a new connection for this phone (TMF632 → TMF629 → TMF646 → TMF622): the contact phone must be the confirmed one
    if (path === `${T}/party/v4/individual` || path === `${T}/customerManagement/v4/customer`) {
      // one sign-in = one customer: a phone that is already a TMF629 Customer orders and pays as that customer, it does not register again
      if (customersOfSession(s).length) throw deny("На этот номер уже есть учётная запись DALACOM — войдите по номеру телефона");
      if (phoneOfParty(body) === s.subject) return;
      throw deny("Телефон в анкете должен совпадать с подтверждённым по SMS");
    }
    if (path === `${T}/appointment/v4/appointment`) return;                    // a visit window; confirmed only by the order below
    // TMF621: a request to support — only on behalf of one's own customer
    if (path === `${T}/troubleTicket/v4/troubleTicket`) {
      const cust = (body?.relatedParty ?? []).find((p: any) => p?.role === "Customer")?.id;
      if (cust && customersOfSession(s).includes(String(cust))) return;
      throw deny("Обращение оформляется только от своего имени");
    }
    if (path === `${T}/productOrderingManagement/v4/productOrder`) {
      if (phoneDigits(body?.notificationContact) !== s.subject) throw deny("Заказ оформляется на подтверждённый телефон");
      const cust = (body?.relatedParty ?? []).find((p: any) => p?.role === "Customer")?.id;
      if (cust && !customersOfSession(s).includes(String(cust))) throw deny("Заказ можно оформить только на себя");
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
    const ids = customersOfSession(s);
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
