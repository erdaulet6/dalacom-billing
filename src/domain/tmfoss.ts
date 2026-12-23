/**
 * OSS over TM Forum only (OSS_MODE=tmf): the contract agreed with the DALACOM tech-accounting session.
 *
 * Billing → OSS: TMF641 Service Ordering v4 — POST {TECH_URL}/tmf-api/serviceOrdering/v4/serviceOrder (Bearer TECH_TOKEN)
 *   restriction  → serviceOrderItem modify, serviceCharacteristic accessMode = limited
 *   restoration  → accessMode = full
 *   profileChange → speedProfile = BB-100 | BB-300 | BB-500 | WELCOME-1M
 *   externalId = the billing command (OSS-…), so a resend never doubles the order on the OSS side.
 * OSS → billing: events on POST /tmf-api/ossListener/v4/listener/{eventType} (Bearer OSS_EVENT_TOKEN), hubs subscribed at start:
 *   ServiceOrderStateChangeEvent (TMF641)       — order completed / failed;
 *   ServiceOperatingStatusChangeEvent (TMF638)  — operatingStatus limited | running: the network FACT.
 * The 201 of the order is not a fact. A restriction is confirmed by operatingStatus=limited, a restoration by running,
 * a speed change by the order's completed state. Events can be lost, so pending orders are also polled
 * (GET serviceOrder/{id}, GET serviceInventory/v5/service/{id}).
 * A new line is confirmed when OSS reports a running service carrying orderId = the product's techOrderId
 * (or relatedEntity = the billing product): billing links the service and starts charging.
 */
import { logServiceProblem } from "./lifecycle.ts";
import { notify } from "./notify.ts";
import { OSS, PUBLIC_URL } from "../config.ts";
import { clock, eventDate, localDate } from "../clock.ts";
import { getSetting, one, setSetting, tx } from "../db.ts";
import { repo } from "../engine/repo.ts";
import { C, journal } from "./common.ts";
import { charOf } from "./accounts.ts";

export const tmfState = {
  callback: `${PUBLIC_URL}/tmf-api/ossListener/v4`,
  hubs: { serviceOrdering: "" as string, serviceInventory: "" as string, serviceProblem: "" as string },
  lastError: null as string | null, received: 0, lastEvent: "",
};

/** facts seen from OSS (events and polls): order states and service operating statuses */
const orderState = new Map<string, string>();
const orderError = new Map<string, string>();
const serviceFact = new Map<string, { operatingStatus?: string; speedProfile?: string; at: number }>();
const polled = new Map<string, number>();

const base = () => `${OSS.techUrl}/tmf-api`;
const auth = () => ({ "content-type": "application/json", Authorization: `Bearer ${OSS.techToken}` });
export const serviceOf = (p: any): string | undefined => p?.realizingService?.[0]?.id;

/** TMF637: link products of known tech orders to the OSS service that realizes them (Product.realizingService) */
export function linkServices(): number {
  let n = 0;
  for (const p of repo.list(C.product[0], C.product[1], () => true)) {
    const svc = OSS.serviceMap[String(charOf(p, "techOrderId") ?? "").toUpperCase()];
    if (!svc || serviceOf(p) === svc) continue;
    repo.upsert(C.product[0], C.product[1], { ...p, realizingService: [{ id: svc, href: `${base()}/serviceInventory/v5/service/${svc}`, "@referredType": "Service" }] });
    n++;
  }
  return n;
}

type Item = { product: string; service: string; order?: string };
type Sent = { items: Item[]; category: string };
const sentOf = (id: string): Sent | undefined => { const s = getSetting(`tmf.so.${id}`); return s ? JSON.parse(s) : undefined; };

function orderBody(e: any, p: any, many: boolean) {
  // Hold = the line goes to the Welcome 1 Mbit/s profile (doc F-08: not cut), its end = the tariff profile again — both profileChange;
  // disconnection = TMF641 delete of the customer-facing service (the ONT stays on Welcome for the next tenant, FR-T-*)
  const category = e.action === "restrict" ? "restriction" : e.action === "restore" ? "restoration" : e.action === "release" ? "termination" : "profileChange";
  const characteristic = category === "restriction" ? { name: "accessMode", valueType: "string", value: "limited" }
    : category === "restoration" ? { name: "accessMode", valueType: "string", value: "full" }
    : { name: "speedProfile", valueType: "string", value: e.profile ?? charOf(p, "bandwidthProfile") };
  return {
    category,
    body: {
      "@type": "ServiceOrder", externalId: many ? `${e.id}-${p.id}` : e.id, category,
      description: `${e.reason} (${e.account_id}, ${p.id})`,
      serviceOrderItem: [{ id: "1", action: category === "termination" ? "delete" : "modify", "@type": "ServiceOrderItem",
        service: { id: serviceOf(p), "@type": "Service", ...(category === "termination" ? {} : { serviceCharacteristic: [characteristic] }) } }],
    },
  };
}

async function getJson(url: string) {
  const r = await fetch(url, { headers: auth(), signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json() as Promise<any>;
}

const opStatusOf = (s: any) => s?.operatingStatus;
const noteError = (so: any) => { const m = (so?.errorMessage ?? [])[0]; if (so?.id && m) orderError.set(so.id, [m.code, m.reason, m.message].filter(Boolean).join(': ')); };
const charValue = (s: any, name: string) => (s?.serviceCharacteristic ?? []).find((c: any) => c.name === name)?.value;

/** refresh the facts of one sent command from OSS (at most every pollMs) */
async function poll(id: string, sent: Sent) {
  if (Date.now() - (polled.get(id) ?? 0) < OSS.pollMs) return;
  polled.set(id, Date.now());
  for (const it of sent.items) {
    if (it.order) { const so = await getJson(`${base()}/serviceOrdering/v4/serviceOrder/${it.order}`); orderState.set(it.order, so.state); noteError(so); }
    const s = await getJson(`${base()}/serviceInventory/v5/service/${it.service}`);
    serviceFact.set(it.service, { operatingStatus: opStatusOf(s), speedProfile: charValue(s, "speedProfile"), at: Date.now() });
  }
}

export type TmfOutcome = { ok: true; response: string } | { ok: false; retry: boolean; error: string } | "waiting";

/** one queue step of a command on the tmf channel: send the TMF641 orders once, then wait for the facts */
export async function tmfAttempt(e: any): Promise<TmfOutcome> {
  const prods = (JSON.parse(e.products) as string[]).map((id) => repo.get(C.product[0], C.product[1], id)).filter(Boolean);
  const linked = prods.filter(serviceOf);
  if (e.action === "activate" && e.command === "activate") return "waiting";   // confirmed by a running service event (onServiceStatus)
  if (e.action === "activate" && (charOf(prods[0], "requestedStartDate") ?? clock.today()) > clock.today()) return "waiting";
  let sent = sentOf(e.id);
  if (!sent && !linked.length) return { ok: false, retry: false, error: "подписка не связана с услугой OSS (TMF637 realizingService пуст)" };
  if (!sent) {
    const items: Item[] = [];
    let category = "";
    for (const p of linked) {
      const o = orderBody(e, p, linked.length > 1);
      category = o.category;
      let r: Response;
      try {
        r = await fetch(`${base()}/serviceOrdering/v4/serviceOrder`, { method: "POST", headers: auth(), body: JSON.stringify(o.body), signal: AbortSignal.timeout(5000) });
      } catch (err: any) {
        return { ok: false, retry: true, error: `OSS недоступна (${OSS.techUrl}): ${err?.cause?.code ?? err?.message ?? err}` };
      }
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, retry: r.status >= 500 || r.status === 429, error: `TMF641 ${serviceOf(p)}: HTTP ${r.status} ${j?.code ?? ""} ${j?.reason ?? j?.message ?? ""}`.trim() };
      if (j.id) orderState.set(j.id, j.state ?? "acknowledged");
      items.push({ product: p.id, service: serviceOf(p)!, order: j.id });
    }
    sent = { items, category };
    await tx(() => {
      setSetting(`tmf.so.${e.id}`, JSON.stringify(sent));
      journal(e.account_id, "OSS_ERROR", `OSS ${e.id}: отправлен TMF641 ServiceOrder ${items.map((i) => `${i.order} (${i.service})`).join(", ")}, категория ${category}; ждём факт от OSS`, { refType: "OssEvent", refId: e.id });
    });
  }
  try { await poll(e.id, sent); } catch { /* facts may still come as events */ }
  const failed = sent.items.find((i) => i.order && ["failed", "partial"].includes(orderState.get(i.order) ?? ""));
  if (failed) return { ok: false, retry: false, error: `OSS отклонила заказ ${failed.order} (${failed.service}): ${orderError.get(failed.order!) ?? "state=failed"}` };
  const want = sent.category === "restriction" ? "limited" : sent.category === "restoration" ? "running" : null;
  const done = sent.items.every((i) => want ? serviceFact.get(i.service)?.operatingStatus === want : i.order ? orderState.get(i.order) === "completed" : true);
  if (!done) return "waiting";
  const facts = sent.items.map((i) => `${i.order ?? "—"} → ${i.service}: ${want ? `operatingStatus=${want}` : `заказ completed, speedProfile=${serviceFact.get(i.service)?.speedProfile ?? e.profile}`}`).join("; ");
  return { ok: true, response: `OSS DALACOM (TMF641/TMF638): ${facts}` };
}

/* ───────────── events from OSS ───────────── */

let wake: () => void = () => undefined;
export function onTmfFacts(fn: () => void) { wake = fn; }

/** a running service that names a billing order/product → confirm that product's pending activation */
async function onServiceStatus(s: any, confirm: (id: string, text: string, date?: string) => Promise<void>, eventTime?: string) {
  if (!s?.id) return;
  serviceFact.set(s.id, { operatingStatus: opStatusOf(s), speedProfile: charValue(s, "speedProfile"), at: Date.now() });
  if (opStatusOf(s) !== "running") return;
  const techOrder = String(charValue(s, "orderId") ?? charValue(s, "techOrderId") ?? "").toUpperCase();
  const productRef = (s.relatedEntity ?? []).map((r: any) => r.entity?.id ?? r.id).find((id: any) => /^PRD-/.test(String(id)));
  const cmd = one<any>(`SELECT * FROM oss_event WHERE action='activate' AND command='activate' AND status='sent'
    AND ((? <> '' AND upper(tech_order_id)=?) OR product_id=?) ORDER BY created LIMIT 1`, techOrder, techOrder, productRef ?? "");
  if (!cmd) return;
  const p = repo.get(C.product[0], C.product[1], cmd.product_id);
  if (p && serviceOf(p) !== s.id) await tx(() => { repo.upsert(C.product[0], C.product[1], { ...p, realizingService: [{ id: s.id, href: `${base()}/serviceInventory/v5/service/${s.id}`, "@referredType": "Service" }] }); });
  await confirm(cmd.id, `OSS DALACOM (TMF638): услуга ${s.id} operatingStatus=running${techOrder ? `, заказ ${techOrder}` : ""}`, eventTime ? eventDate(eventTime) : undefined);
}

export async function handleTmfEvent(eventType: string, body: any, confirm: (id: string, text: string, date?: string) => Promise<void>) {
  tmfState.received++;
  tmfState.lastEvent = `${eventType} ${new Date().toISOString()}`;
  const ev = body?.event ?? {};
  if (/serviceOrder/i.test(eventType) && ev.serviceOrder?.id) { orderState.set(ev.serviceOrder.id, ev.serviceOrder.state); noteError(ev.serviceOrder); }
  if (/service(Operating|State|Attribute)/i.test(eventType) && ev.service) await onServiceStatus(ev.service, confirm, body?.eventTime);
  // TMF656 ServiceProblem (outage with the affected services): logged only — the compensation threshold is OPEN (№38, question №19)
  if (/serviceProblem/i.test(eventType)) await tx(() => { logServiceProblem(body); });
  if (/serviceProblem/i.test(eventType) && ev.serviceProblem) await notifyOutage(ev.serviceProblem);
  wake();
}

/** the subscribers whose lines are on the failed branch — and only them (the network knows who is behind the element; neighbours on
 *  another branch keep working and are not disturbed). OSS names the affected services (TMF638 ids); CRM finds whose they are:
 *  the service's order (our TMF641 order to OSS) → the account. One message per problem and kind (dedup), high priority. */
/** 15.12 (задание пользователя): тексты без технических обозначений (OLT, PON, ONT, порты, коды); время восстановления — только подтверждённое OSS */
export const OUTAGE_TEXT = {
  outage: "По вашему адресу возникли перебои с интернетом. Специалисты уже работают над восстановлением связи.",
  outage_over: "Интернет восстановлен. Спасибо за ожидание. Если интернет не работает — сообщите нам в приложении.",
};
const etaText = (iso?: string | null) => { if (!iso) return ""; const d = new Date(iso); if (!Number.isFinite(d.getTime())) return "";
  const t = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Almaty", hour: "2-digit", minute: "2-digit", day: "numeric", month: "long" }).format(d); return ` Ориентировочное время восстановления — ${t}.`; };
export async function notifyOutage(sp: any) {
  const kind = (sp.characteristic ?? []).find((c: any) => c.name === "customerNotification")?.value;
  if (kind !== "outage" && kind !== "restored") return;
  const accounts = new Set<string>();
  for (const ref of sp.affectedService ?? []) {
    const sid = String(ref?.id ?? ""); if (!sid) continue;
    let order = "";
    try {
      const r = await fetch(`${base()}/serviceInventory/v5/service/${encodeURIComponent(sid)}`, { headers: auth(), signal: AbortSignal.timeout(4000) });
      if (r.ok) { const s: any = await r.json(); order = String(charValue(s, "orderId") ?? "").toUpperCase(); }
    } catch { /* OSS not answering: the product link below may still find the account */ }
    const byOrder = order ? one<any>("SELECT account_id FROM oss_event WHERE upper(tech_order_id)=? AND account_id IS NOT NULL ORDER BY created DESC LIMIT 1", order) : null;
    const byProduct = byOrder ? null : repo.list(C.product[0], C.product[1], (p: any) => (p.realizingService ?? []).some((x: any) => x.id === sid))[0];
    const acc = byOrder?.account_id ?? byProduct?.billingAccount?.id;
    if (acc) accounts.add(acc);
  }
  const k = kind === "outage" ? "outage" : "outage_over";
  const eta = k === "outage" ? (sp.characteristic ?? []).find((c: any) => c.name === "estimatedRestoration")?.value ?? null : null;
  await tx(() => {
    // the dedup key carries the ETA: a confirmed restoration time is a new message, a repeat of the same one is not
    for (const acc of accounts) notify(acc, k, `outage:${sp.id}:${k}:${eta ?? ""}:${acc}`, OUTAGE_TEXT[k] + etaText(eta), { priority: k === "outage" ? "high" : "normal" });
    if (accounts.size) journal(null, "SERVICE_PROBLEM", `TMF656 ${sp.id}: ${k === "outage" ? "абонентам сообщено об аварии" : "абонентам сообщено о восстановлении связи"} — лицевых счетов ${accounts.size}`, { refType: "ServiceProblem", refId: sp.id });
  });
}

/** subscribe billing's listener to both OSS hubs (retried until OSS answers) */
export async function subscribeHubs() {
  const hubs: [keyof typeof tmfState.hubs, string, string][] = [
    ["serviceOrdering", "serviceOrdering/v4/hub", "eventType=ServiceOrderStateChangeEvent"],
    ["serviceInventory", "serviceInventory/v5/hub", "eventType=ServiceOperatingStatusChangeEvent"],
    // TMF656: OSS asks CRM to tell the subscribers of a mass outage (and later that the line is back)
    ["serviceProblem", "serviceProblemManagement/v5/hub", "eventType=ServiceProblemAttributeValueChangeEvent"],
  ];
  for (const [k, path, query] of hubs) {
    if (tmfState.hubs[k]) continue;
    try {
      const r = await fetch(`${base()}/${path}`, { method: "POST", headers: auth(), body: JSON.stringify({ callback: tmfState.callback, query }), signal: AbortSignal.timeout(4000) });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`HTTP ${r.status} ${j?.reason ?? ""}`);
      tmfState.hubs[k] = j.id ?? "subscribed";
      tmfState.lastError = null;
    } catch (err: any) {
      tmfState.lastError = `${path}: ${err?.cause?.code ?? err?.message ?? err}`;
    }
  }
  return tmfState;
}
