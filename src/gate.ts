/**
 * Every change goes through this gate: who is calling (console session, system token, or — only with
 * ACCESS_CONTROL=off — X-Operator: <login>) and which TMF672 function the change needs.
 * Reading is checked too: each console section is a TMF672 PermissionSpecification with action "read"; a user sees only
 * the sections of its PermissionSet, and IIN / phone / e-mail are masked unless it holds personalData (read).
 * A change without a user is 401 (ACCESS_CONTROL=on), a change outside the user's rights is 403 with a hint who does it. Public look-ups that change nothing (address check, coverage, free visit slots) need no user.
 */
import type express from "express";
import { ACCESS, INTERNAL_BASE } from "./config.ts";
import { runAs } from "./actor.ts";
import { loadSpecs } from "./engine/specs.ts";
import { TmfError } from "./engine/errors.ts";
import { FUNCTIONS, READS, principalByLogin, principalByToken, whoCan, type Principal } from "./domain/staff.ts";
import { appSessionByToken, checkApp } from "./appAuth.ts";
import { repo } from "./engine/repo.ts";
import { publicOffering } from "./domain/offeringLifecycle.ts";
import { visitHold } from "./visitHold.ts";

/** TMF API → function of its changes */
const API_FUNCTION: Record<string, string> = {
  TMF620: "catalog", TMF671: "catalog", TMF622: "order", TMF629: "customer", TMF632: "customer", TMF637: "order", TMF645: "order", TMF646: "order",
  TMF654: "prepayBalance", TMF666: "account", TMF669: "access", TMF670: "account", TMF672: "access", TMF673: "order",
  TMF676: "payment", TMF678: "bill", TMF681: "notification", TMF697: "order", TMF736: "installerPayout", TMF737: "installerPayout", TMF738: "installerPayout",
  TMF621: "customer", TMF651: "customer",   // обращения клиентов и договоры — работа с клиентом
};
/** look-ups shaped as POST that change nothing: anyone may ask */
const PUBLIC_QUERY: Record<string, RegExp> = {
  TMF645: /^\/(checkServiceQualification|queryServiceQualification)\/?$/,
  TMF646: /^\/searchTimeSlot\/?$/,
  TMF673: /^\/geographicAddressValidation\/?$/,
};
/** internal operations (/dalacom/v1) → function */
const INTERNAL: [RegExp, string | null][] = [
  [/^\/auth\//, null],
  // the app signs a person in by an SMS code: these three are public (the code is the proof); everything else in /app needs an app session
  [/^\/app\/(otp|otp\/verify|otp\/step-up|otp\/step-up\/options|login|session\/demo-installer|demo\/presenter)$/, null],   // demo/presenter: only with DEMO_LOGINS (checked in the route)
  // TMF720 identity before a session: quick sign-in with a passkey; a recycled number and a recovery request (the SMS code is the proof, access comes only after a check)
  [/^\/app\/(passkey\/login-options|passkey\/login|identity\/recycled|identity\/recovery)$/, null],
  [/^\/stand\/(session|session\/[^/]+\/(invite|unlink)|join|push|leave)$/, null],   // the stand with real phones: the proof is its own secret (showroom.ts)
  [/^\/identity\/migrate$/, "access"],
  [/^\/(identity|identities)(\/.*)?$/, "account"],    // reviews of identities, block / unblock a cabinet: the customer desk
  [/^\/(clock|tick|demo\/load|reset)$/, "simulation"],
  [/^\/accounts(\/[^/]+\/products)?$/, "account"],
  [/^\/accounts\/[^/]+\/(payment-model|termination|nonpayment-decision)$/, "account"],
  [/^\/settings\/postpaid-auto-close$/, "access"],
  [/^\/staff(\/.*)?$/, "access"],                     // 21.12.2026: add / remove employees, temporary passwords, rights, Excel import     // automatic termination for debt: administrator only, with basis + approval (13.12.2026)
  [/^\/payments\/[^/]+\/relink$/, "payment"],
  [/^\/installers\/[^/]+\/availability$/, "order"],     // the office: who works (TMF669 PartyRole characteristic "availability")
  [/^\/attention\/[^/]+\/resolve$/, "unidentifiedPayment"],
  [/^\/oss\/service-problem$/, "ossCommand"],
  [/^\/products\/[^/]+\/tariff-change$/, "account"],
  [/^\/tariffs\/[^/]+\/prices$/, "catalog"],
  [/^\/tariffs\/[^/]+\/price-changes$/, "catalog"],    // H2: перевод действующих абонентов на новую цену (заказ TMF622 на согласовании)
  [/^\/price-notice$/, "catalogApproveLegal"],          // F2: срок уведомления о новой цене задаёт юрист
  [/^\/tariffs$/, "catalog"],                           // a new plan from the console (TMF620 productOffering + price)
  [/^\/promotions(\/[^/]+)?$/, "catalog"],               // 15.12: акции из консоли (TMF671 + скидочные цены TMF620)
  [/^\/options\/[^/]+\/tariffs$/, "catalog"],            // 15.12: на каких тарифах доступна опция
  [/^\/options(\/[^/]+(\/publish)?)?$/, "catalog"],        // 15.12: новая опция, правка, публикация
  [/^\/activation-profiles(\/[^/]+)?$/, "catalog"],        // 15.12: профили активации опций
  [/^\/products\/[^/]+\/(options|option-off|option-retry)$/, "account"],   // 15.12: опции абонента
  [/^\/billing-runs$/, "billingRun"],
  [/^\/periods\/[^/]+\/close$/, "periodClose"],
  [/^\/payments\/[^/]+\/reversal$/, "payment"],
  [/^\/payments\/[^/]+\/assign$/, "unidentifiedPayment"],
  [/^\/reconciliations(\/.*)?$/, "reconciliation"],
  [/^\/(oss-commands\/[^/]+\/retry|oss\/sync|oss\/simulator|oss\/demo-test)$/, "ossCommand"],
];

/* ───────────── reading: every section is a TMF672 PermissionSpecification with action "read" ───────────── */

/** TMF API → section its reads belong to */
const API_READ: Record<string, string> = {
  TMF620: "catalog", TMF671: "catalog", TMF622: "order", TMF629: "account", TMF632: "account", TMF637: "account", TMF645: "order", TMF646: "order",
  TMF654: "prepayBalance", TMF666: "account", TMF669: "order", TMF670: "account", TMF672: "access", TMF673: "order",
  TMF676: "payment", TMF678: "bill", TMF681: "notification", TMF697: "order", TMF736: "order", TMF737: "order", TMF738: "order",
  TMF621: "account", TMF651: "account",
};
/** internal reads (/dalacom/v1) → section; null = public (health, clock, tariffs, sign-in, the live event stream) */
const INTERNAL_READ: [RegExp, string | null][] = [
  [/^\/tariffs\/[^/]+\/price-changes?$/, "catalog"],   // H2: кого и с какой даты переведёт перевод; переводы тарифа
  [/^\/price-notice$/, "catalog"],
  [/^\/(health|config|clock|tariffs|quote|stream|spec)$/, null],
  [/^\/tariffs\/plan-options$/, null],
  [/^\/promotions\/editor$/, "catalog"],
  [/^\/(options\/catalog|activation-profiles)$/, "catalog"],   // 15.12: редактор акций и опций — сотрудники с правом «Каталог»
  [/^\/atlas$/, "techNetwork"],
  [/^\/auth\//, null],
  // before sign-in the app reads: the QR code of an ONT (address and flat only) and the installer list (names; work phones only in the demo)
  [/^\/app\/(ont\/[^/]+|installers|addresses\/[^/]+\/(?:flats|outage)|demo\/presenter)$/, null],
  [/^\/stand\/session\/[^/]+\/(state|inside|events)$/, null],   // the stand with real phones: only with the secret of that stand (showroom.ts)
  [/^\/app\//, "account"],
  [/^\/(identity|identities)(\/.*)?$/, "account"],
  [/^\/(overview|dashboard|journal|events|traffic|attention|reports\/long-minimal-access|spec\/invariants)$/, "dashboard"],
  [/^\/(accounts|subscriptions|debt-by-iin)(\/.*)?$/, "account"],
  [/^\/houses\/[^/]+\/card$/, "account"],   // the CRM map house card: subscribers, money, equipment — staff only
  [/^\/(bills|charges|billing-runs|periods)(\/.*)?$/, "bill"],
  [/^\/(payments|reconciliations|reports\/reconciliation)(\/.*)?$/, "payment"],
  [/^\/(prepaid|reports\/prepaid-revenue)(\/.*)?$/, "prepayBalance"],
  [/^\/(orders|installers|installer-rewards)(\/.*)?$/, "order"],
  [/^\/messages(\/.*)?$/, "notification"],
  [/^\/(oss-events|oss)(\/.*)?$/, "ossCommand"],
  [/^\/staff(\/.*)?$/, "access"],
  [/^\/(apis|conformance)(\/.*)?$/, "integration"],
];
/** TMF reads open to everyone: the catalog (site, app storefront), the TMF672 model itself is not one of them */
const PUBLIC_READ = new Set(["TMF620", "TMF671", "TMF673"]);   // TMF671: promotions on sale are a public offer, like the catalog; TMF673: the address directory of the village (the public network map), no personal data

/** the section a read belongs to; null = public; undefined = not a read */
export function readAreaFor(method: string, path: string, query: Record<string, any> = {}): string | null | undefined {
  if (!["GET", "HEAD"].includes(method)) return undefined;
  if (path.startsWith(INTERNAL_BASE + "/")) {
    const rest = path.slice(INTERNAL_BASE.length);
    for (const [re, area] of INTERNAL_READ) if (re.test(rest)) return area;
    return "dashboard";
  }
  if (!path.startsWith("/tmf-api/")) return null;                       // console, app, site, map, swagger: static files
  const spec = loadSpecs().find((s) => path === s.basePath || path.startsWith(s.basePath + "/"));
  if (!spec) return null;
  if (PUBLIC_READ.has(spec.id)) return null;
  // the coverage map paints houses: product status and place only, no personal data
  if (spec.id === "TMF637" && /^\/product\/?$/.test(path.slice(spec.basePath.length)) && String(query.fields ?? "").split(",").every((f) => ["status", "place", "id"].includes(f.trim())) && query.fields) return null;
  return API_READ[spec.id] ?? "integration";
}

/* ───────────── personal data: masked unless the user holds personalData (read) ───────────── */

const PII_KEY = /^(iin|phone|phoneNumber|email|emailAddress|mobile)$/;
const PII_CHAR = /^(iin|phone|phoneNumber|email|emailAddress)$/;
const PII_FILTER = /(^|\.)(iin|phone|phoneNumber|email|emailAddress|mobile|identificationId)(\.|$)/i;
export function maskValue(key: string, v: unknown): unknown {
  if (typeof v !== "string" || !v) return v;
  const k = key.toLowerCase();
  if (k === "iin") return v.length > 4 ? "••••••••" + v.slice(-4) : "••••";
  if (k.includes("mail")) { const [u, dom] = v.split("@"); return dom ? `${u.slice(0, 1)}•••@${dom}` : "•••"; }
  const digits = v.replace(/\D/g, "");
  return digits.length > 4 ? `+${digits.slice(0, 1)} ••• ••• ${digits.slice(-4, -2)} ${digits.slice(-2)}` : "•••";
}
/** a copy of a JSON answer with IIN, phone and e-mail masked (plain fields and TMF characteristic {name, value}) */
export function maskPersonal(x: any): any {
  if (Array.isArray(x)) return x.map(maskPersonal);
  if (!x || typeof x !== "object") return x;
  const out: any = {};
  for (const [k, v] of Object.entries(x)) out[k] = PII_KEY.test(k) ? maskValue(k, v) : maskPersonal(v);
  // TMF632 individualIdentification / organizationIdentification: the IIN / BIN sits in identificationId
  if (typeof out.identificationId === "string" && /^(iin|bin|иин|бин)$/i.test(String(out.identificationType ?? ""))) out.identificationId = maskValue("iin", out.identificationId);
  if (typeof out.name === "string" && PII_CHAR.test(out.name) && "value" in out) out.value = maskValue(out.name, out.value);
  return out;
}
function maskResponses(res: express.Response) {
  const json = res.json.bind(res);
  res.json = ((body: any) => json(maskPersonal(body))) as any;
  const send = res.send.bind(res);
  res.send = ((body: any) => {
    if (typeof body === "string" && /json/.test(String(res.getHeader("content-type") ?? "")) && /"(iin|phone|phoneNumber|email|emailAddress|mobile)"/.test(body)) {
      try { return send(JSON.stringify(maskPersonal(JSON.parse(body)))); } catch { /* not JSON */ }
    }
    return send(body);
  }) as any;
}

/* ───────────── TMF620 drafts: the public sees tariffs on sale and retired ones only (PRODUCT_CATALOG.md 6.6) ───────────── */

const OFFERING_READ = /^\/tmf-api\/productCatalogManagement\/v4\/productOffering(\/[^/]+)?\/?$/;
/** a draft, a tariff on approval or in its test sale is seen by the staff with the catalog read right only */
export const seesDrafts = (p?: { kind?: string; reads?: string[] }) => !ACCESS.enforced && !p ? true : p?.kind === "staff" && !!p.reads?.includes("catalog");
function hideDrafts(res: express.Response) {
  const visible = (o: any) => publicOffering(o?.lifecycleStatus !== undefined ? o : repo.get("TMF620", "/productOffering", String(o?.id ?? "")) ?? o);
  const send = res.send.bind(res);
  res.send = ((body: any) => {
    if (typeof body === "string" && res.statusCode === 200) {
      try {
        const x = JSON.parse(body);
        if (Array.isArray(x)) { const kept = x.filter(visible); if (kept.length !== x.length) res.setHeader("X-Result-Count", String(kept.length)); return send(JSON.stringify(kept)); }
        if (x && typeof x === "object" && x.id && !visible(x)) { res.status(404); return send(JSON.stringify(new TmfError(404, `ProductOffering with id ${x.id} not found`, "Not Found", "NOT_FOUND").toJSON())); }
      } catch { /* not JSON */ }
    }
    return send(body);
  }) as any;
}

/** the function a request changes; null = nothing to check (a read, a public look-up, sign-in); "signedIn" = any user */
export function functionFor(method: string, path: string): string | null {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return null;
  if (path.startsWith("/tmf-api/ossListener/")) return "ossEvent";
  if (path.startsWith(INTERNAL_BASE + "/")) {
    const rest = path.slice(INTERNAL_BASE.length);
    for (const [re, fn] of INTERNAL) if (re.test(rest)) return fn;
    return "signedIn";                               // any other change needs a user (default deny; the app has its own rules in appAuth.ts)
  }
  if (!path.startsWith("/tmf-api/")) return null;
  const spec = loadSpecs().find((s) => path === s.basePath || path.startsWith(s.basePath + "/"));
  if (!spec) return null;
  const rest = path.slice(spec.basePath.length);
  if (/^\/(hub|listener)(\/|$)/.test(rest)) return "integration";
  if (PUBLIC_QUERY[spec.id]?.test(rest)) return null;
  if (spec.id === "TMF672" && /^\/checkPermission\/?$/.test(rest)) return "signedIn";
  // a payout report is prepared and paid by the accountant, approved by the head: the rule inside checks the step (revshare.ts)
  if (spec.id === "TMF737" && method === "PATCH") return "installerPayout|installerPayoutApprove";
  // a tariff goes through the approval route: the author, the approvers and the head each act by their own right (lifecycle.ts)
  // H2: визы перевода на новую цену (заказ TMF622 category priceChange) — финансы, юрист, руководитель; правило этапа — в priceChange.ts
  if (spec.id === "TMF622" && method === "PATCH" && /^\/productOrder\/[^/]+\/?$/.test(rest)
    && repo.get("TMF622", "/productOrder", decodeURIComponent(rest.split("/")[2] ?? ""))?.category === "priceChange") return "catalogApproveFinance|catalogApproveLegal|catalogApproveHead";
  if (spec.id === "TMF620" && method === "PATCH" && /^\/productOfferingPrice\/[^/]+\/?$/.test(rest)) return "catalog|catalogApproveFinance|catalogApproveHead";   // E3: visas on a new price
  if (spec.id === "TMF620" && method === "PATCH" && /^\/productOffering\/[^/]+\/?$/.test(rest)) return "catalog|catalogApproveFinance|catalogApproveTechnical|catalogApproveLegal|catalogTestSale|catalogApproveHead";
  return API_FUNCTION[spec.id] ?? "access";
}

export function gate(): express.RequestHandler {
  return (req, res, next) => {
    let p: Principal | undefined;
    // the visit time held before the order (TMF646 initialized, no work order): open without sign-in, rate-limited, released only by its key
    const vh = visitHold(req, res);
    if (vh instanceof TmfError) return next(vh);
    if (vh) {
      const sys = principalByLogin("SYS-app");
      return sys ? runAs({ ...sys, name: vh === "hold" ? "Приложение: бронь времени визита" : "Приложение: снятие брони времени визита" }, () => next()) : next();
    }
    const auth = req.header("authorization");
    const bearer = auth && /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "").trim() : "";
    // the app: a subscriber or an installer signed in by SMS code — only what appAuth.ts allows for that person
    const app = bearer ? appSessionByToken(bearer) : undefined;
    if (app) {
      const isPublic = readAreaFor(req.method, req.path, req.query as any) == null && functionFor(req.method, req.path) == null;
      if (req.method === "GET" && OFFERING_READ.test(req.path)) hideDrafts(res);
      if (isPublic) return next();
      try { checkApp(app, req.method, req.path, req.body); } catch (e) { return next(e); }
      const sys = principalByLogin("SYS-app");
      if (!sys) return next(new TmfError(500, "Нет системного пользователя приложения (SYS-app)", "Internal Server Error", "NO_APP_PRINCIPAL"));
      return runAs({ ...sys, name: app.kind === "installer" ? `Приложение: инсталлятор ${app.subject}` : `Приложение: абонент +7 ${app.subject.slice(0, 3)} ***-**-${app.subject.slice(-2)}`,
        ...(app.kind === "phone" ? { identityId: app.identityId, loginPhone: `+7${app.subject}` } : {}) }, () => next());
    }
    if (bearer) {
      p = principalByToken(bearer);
      // ACCESS_CONTROL=off: a foreign token (e.g. the one an official CTK sends) is ignored; on: a stale session must sign in again
      // sign-in / sign-out / the SSO check under /auth: a stale token simply means "not signed in" (no 401 after a logout)
      if (!p && ACCESS.enforced && !req.path.startsWith(INTERNAL_BASE + "/auth/")) return next(new TmfError(401, "Сессия истекла или токен неверный — войдите заново", "Unauthorized", "INVALID_TOKEN"));
    } else if (!ACCESS.enforced && req.header("X-Operator")) {
      p = principalByLogin(String(req.header("X-Operator")));
      if (!p) return next(new TmfError(401, `Неизвестный пользователь '${req.header("X-Operator")}'`, "Unauthorized", "UNKNOWN_OPERATOR"));
    }
    // a temporary password (issued by the administrator) must be changed first: until then only /auth (change it, sign out)
    if (p?.mustChange && !req.path.startsWith(INTERNAL_BASE + "/auth/")) return next(new TmfError(403, "Смените временный пароль — после этого откроется консоль", "Forbidden", "PASSWORD_CHANGE_REQUIRED"));
    // reading: a signed-in user or a system sees only the sections of its TMF672 PermissionSet; without a user only public reads
    const area = readAreaFor(req.method, req.path, req.query as any);
    if (area) {
      if (!p && ACCESS.enforced) return next(new TmfError(401, "Раздел доступен после входа: войдите в консоль биллинга (или передайте токен системы)", "Unauthorized", "AUTH_REQUIRED"));
      if (p && !p.reads.includes(area)) {
        const who = whoCan(area, "read");
        return next(new TmfError(403, `${p.name} (${p.roleName || p.login}): нет права «просмотр: ${READS[area] ?? area}» (TMF672 ${p.permissionSet || "PermissionSet нет"}). ${who.length ? `Этот раздел видят: ${who.join(", ")}` : ""}`.trim(), "Forbidden", "FORBIDDEN"));
      }
    }
    if (req.method === "GET" && OFFERING_READ.test(req.path) && !seesDrafts(p)) hideDrafts(res);
    if (p && !p.reads.includes("personalData")) {
      maskResponses(res);
      // no searching by IIN / phone / e-mail without the right to see them (the filter would reveal the masked value)
      if (Object.keys(req.query ?? {}).some((k) => PII_FILTER.test(k))) return next(new TmfError(403, `${p.name}: поиск по ИИН, телефону или e-mail — только с правом «персональные данные» (TMF672)`, "Forbidden", "PERSONAL_DATA_FILTER"));
    }
    const fn = functionFor(req.method, req.path);
    if (fn) {
      if (!p && ACCESS.enforced) return next(new TmfError(401, "Изменения доступны после входа: войдите в консоль биллинга (или передайте токен системы)", "Unauthorized", "AUTH_REQUIRED"));
      if (p && fn !== "signedIn" && !fn.split("|").some((f) => p!.functions.includes(f))) {
        const who = [...new Set(fn.split("|").flatMap((f) => whoCan(f)))];
        return next(new TmfError(403, `${p.name} (${p.roleName || p.login}): нет права «${fn.split("|").map((f) => FUNCTIONS[f] ?? f).join("» или «")}» (TMF672 ${p.permissionSet || "PermissionSet нет"}). ${who.length ? `Это делает: ${who.join(", ")}` : ""}`.trim(), "Forbidden", "FORBIDDEN"));
      }
    }
    if (p) return runAs(p, () => next());
    next();
  };
}
