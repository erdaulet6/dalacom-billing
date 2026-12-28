/**
 * Link to the DALACOM tech-accounting module (TELCO IN A DAY, dalacom-tech-accounting).
 *  - health: GET /api/health
 *  - activation results: the module publishes TMF638 ServiceStateChangeEvent (title activation_succeeded / activation_failed)
 *    to topic dalacom.service.inventory; billing reads it as consumer group "billing" (GET /api/bus/{topic}?group=billing&commit=true).
 *    A pending "activate" OSS command for that order is confirmed with the real activation date → charging starts (TMFS005).
 *  - commands to the module are sent by the OSS queue (access.ts, channel "tech").
 */
import { charOf } from "./accounts.ts";
import { OSS } from "../config.ts";
import { eventDate } from "../clock.ts";
import { all, getSetting, one, run, setSetting, tx } from "../db.ts";
import { journal } from "./common.ts";
import { confirm } from "./access.ts";
import { assignInstaller, createInstallationWO, isTechMirror, workOrderOfProduct } from "./workorders.ts";
import { getAccount } from "./accounts.ts";
import { installerView } from "./parties.ts";
import { repo } from "../engine/repo.ts";
import { notifyOutage } from "./tmfoss.ts";
import { C } from "./common.ts";
import { refreshTechLines } from "./techLines.ts";

export const techState = { online: false, checkedAt: "", lastError: "" as string | null, lastPoll: "", received: 0, applied: 0, url: OSS.techUrl };

export async function techHealth() {
  try {
    const r = await fetch(`${OSS.techUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
    techState.online = r.ok;
    techState.lastError = r.ok ? null : `HTTP ${r.status}`;
  } catch (e: any) {
    techState.online = false;
    techState.lastError = e?.cause?.code ?? e?.message ?? String(e);
  }
  techState.checkedAt = new Date().toISOString();
  return techState;
}

/** 15.12: one poll at a time — a slow answer must not let the next round read later offsets and apply them out of order */
let polling = false;
export async function pollTechBus() {
  if (polling) return;
  polling = true;
  try { await pollTechBusOnce(); } finally { polling = false; }
}
/** 25.12: the bus counts a message as delivered the moment it is read — a restart of billing in that second loses «услуга включена», and the
 *  order waits for ever. So the activations still open are compared with the FACT in OSS (TMF638 Service.state) every 15 seconds.
 *  confirm() ignores what is confirmed already. */
let factsAt = 0;
export async function catchUpActivations() {
  if (Date.now() - factsAt < Number(process.env.TECH_FACTS_MS ?? 15_000)) return;
  factsAt = Date.now();
  const live = (id: string | null) => { const p = id ? repo.get(C.product[0], C.product[1], id) : undefined; return p && !p.startDate && !["cancelled", "terminated"].includes(p.status) ? p : undefined; };
  const open = all<any>("SELECT * FROM oss_event WHERE action='activate' AND command='activate' AND channel='tech' AND status IN ('sent','failed') ORDER BY created")
    .map((e) => ({ e, order: String(e.tech_order_id ?? charOf(live(e.product_id), "techOrderId") ?? "").toUpperCase() })).filter((x) => x.order && live(x.e.product_id));
  if (!open.length) return;
  const r = await fetch(`${OSS.techUrl}/tmf-api/serviceInventory/v5/service?state=active`, { headers: { Authorization: `Bearer ${OSS.techToken}` }, signal: AbortSignal.timeout(4000) });
  const list: any = r.ok ? await r.json() : null;
  if (!Array.isArray(list)) return;
  const byOrder = new Map<string, any>(list.map((s: any) => [String((s.serviceCharacteristic ?? []).find((c: any) => c.name === "orderId")?.value ?? "").toUpperCase(), s]));
  for (const { e, order } of open) {
    const s = byOrder.get(order);
    if (!s) continue;
    await confirm(e.id, `ТЕХУЧЁТ DALACOM: услуга по ${order} работает (сверка с TMF638 ${s.id}: сообщение шины не дошло)`, s.startDate ? eventDate(s.startDate) : undefined);
    techState.applied++;
  }
}
/** read new activation results from the tech module's bus and confirm matching activation commands */
async function pollTechBusOnce() {
  if (OSS.mode !== "tech") return;
  await techHealth();
  if (!techState.online) return;
  await refreshTechLines();   // the lines OSS holds for orders — the map must not offer an address that is already connected
  let feed: any;
  try {
    const r = await fetch(`${OSS.techUrl}/api/bus/dalacom.service.inventory?group=billing&commit=true&limit=100`, { signal: AbortSignal.timeout(4000) });
    feed = await r.json();
  } catch (e: any) { techState.lastError = String(e?.message ?? e); return; }
  techState.lastPoll = new Date().toISOString();
  // WFM facts: terminal_issued on dalacom.resource.inventory says which installer got the ONT for the order (BP-13)
  try {
    const rr = await fetch(`${OSS.techUrl}/api/bus/dalacom.resource.inventory?group=billing&commit=true&limit=200`, { signal: AbortSignal.timeout(4000) });
    const rf: any = await rr.json();
    for (const m of rf?.messages ?? rf?.data?.messages ?? []) {
      const ev = m.event ?? {};
      const res = ev.event?.resource ?? {};
      if (ev.title === "terminal_issued" && res.order_id && res.installer) await tx(() => setSetting(`tech.installer.${String(res.order_id).toUpperCase()}`, String(res.installer)));
      // 13.12: the ONT of a disconnected subscriber — dismantle work order, removed by the installer, received, diagnosed (the stand and CRM see it)
      if (["dismantle_requested", "terminal_dismantled", "terminal_received_back", "terminal_diagnosed"].includes(ev.title)) {
        const serial = String(res.id ?? res.ont_serial ?? "").toUpperCase();
        const p = serial ? repo.list(C.product[0], C.product[1], (x: any) => String(charOf(x, "ontSerial") ?? "").toUpperCase() === serial).at(-1) : undefined;
        if (p?.billingAccount?.id) await tx(() => journal(p.billingAccount.id, "DISMANTLE", `ТЕХУЧЁТ DALACOM: ${ev.description ?? ev.title}`, { refType: "Product", refId: p.id }));
      }
    }
  } catch { /* resource topic is optional for billing */ }
  // a mass outage (TMF656 on dalacom.service.problem): OSS asks CRM to tell the subscribers behind the failed element — and later that it is over
  try {
    const pr = await fetch(`${OSS.techUrl}/api/bus/dalacom.service.problem?group=billing&commit=true&limit=100`, { signal: AbortSignal.timeout(4000) });
    const pf: any = await pr.json();
    for (const m of pf?.messages ?? pf?.data?.messages ?? []) {
      const ev = m.event ?? {};
      if (ev.title !== "problem_customer_notice") continue;
      const sp = ev.event?.serviceProblem?.serviceProblem ?? ev.event?.serviceProblem;
      if (sp?.id) await notifyOutage(sp);
    }
  } catch { /* the problem topic is optional: no outage news this round */ }
  const messages = feed?.messages ?? feed?.data?.messages ?? [];
  for (const m of messages) {
    techState.received++;
    const ev = m.event ?? {};
    const kind = ev.title as string;
    const order = ev.event?.service?.order_id ?? m.key;
    if (!order || !["activation_succeeded", "activation_failed"].includes(kind)) continue;
    // a failed attempt of the acceptance test does not close the activation: OSS retries, the installer fixes and retests
    // (handoff2: «до 3 попыток», «Исправил — повторить тест») — a later activation_succeeded still confirms it
    const cmd = one<any>("SELECT * FROM oss_event WHERE action='activate' AND command='activate' AND status IN ('sent','failed') AND upper(tech_order_id)=upper(?) ORDER BY created LIMIT 1", order);
    if (!cmd || (cmd.status === "failed" && ["cancelled", "terminated"].includes(repo.get(C.product[0], C.product[1], cmd.product_id ?? "")?.status))) continue;
    if (kind === "activation_succeeded") {
      // WFM fact from the tech module (terminal_issued: ONT issued to INST-xx): the installer of the TMF697 work order
      const inst = getSetting(`tech.installer.${String(order).toUpperCase()}`);
      const p = cmd.product_id ? repo.get(C.product[0], C.product[1], cmd.product_id) : undefined;
      if (inst && p && installerView(inst)) await tx(() => {
        const w = workOrderOfProduct(p.id);
        if (w) { if (!isTechMirror(w)) assignInstaller(w, inst); }   // a WFM work order already names its installer
        else createInstallationWO({ product: p, accountId: p.billingAccount.id, customerId: getAccount(p.billingAccount.id)!.customer_id, installerId: inst, techOrderId: String(order).toUpperCase() });
      });
      const date = eventDate(ev.eventTime);
      await confirm(cmd.id, `ТЕХУЧЁТ DALACOM: ${ev.description ?? "активация подтверждена"} (событие ${ev.eventId})`, date);
      techState.applied++;
    } else {
      await tx(() => {
        run("UPDATE oss_event SET status='failed', last_error=?, attempts=attempts+1 WHERE id=?", ev.description ?? "активация не удалась", cmd.id);
        journal(cmd.account_id, "OSS_ERROR", `Техучёт сообщил об ошибке активации ${order}: ${ev.description ?? ""}. Начисление не начинается`, { refType: "OssEvent", refId: cmd.id });
      });
    }
  }
  await catchUpActivations().catch((e) => { techState.lastError = String(e?.message ?? e); });
}
