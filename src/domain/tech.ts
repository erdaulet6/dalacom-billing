/**
 * Link to the DALACOM tech-accounting module (TELCO IN A DAY, dalacom-tech-accounting).
 *  - health: GET /api/health
 *  - activation results: the module publishes TMF638 ServiceStateChangeEvent (title activation_succeeded / activation_failed)
 *    to topic dalacom.service.inventory; billing reads it as consumer group "billing" (GET /api/bus/{topic}?group=billing&commit=true).
 *    A pending "activate" OSS command for that order is confirmed with the real activation date → charging starts (TMFS005).
 *  - commands to the module are sent by the OSS queue (access.ts, channel "tech").
 */
import { OSS } from "../config.ts";
import { localDate } from "../clock.ts";
import { getSetting, one, run, setSetting, tx } from "../db.ts";
import { journal } from "./common.ts";
import { confirm } from "./access.ts";
import { assignInstaller, createInstallationWO, isTechMirror, workOrderOfProduct } from "./workorders.ts";
import { getAccount } from "./accounts.ts";
import { installerView } from "./parties.ts";
import { repo } from "../engine/repo.ts";
import { C } from "./common.ts";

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

/** read new activation results from the tech module's bus and confirm matching activation commands */
export async function pollTechBus() {
  if (OSS.mode !== "tech") return;
  await techHealth();
  if (!techState.online) return;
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
    }
  } catch { /* resource topic is optional for billing */ }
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
      const date = localDate(new Date(ev.eventTime ?? Date.now()));
      await confirm(cmd.id, `ТЕХУЧЁТ DALACOM: ${ev.description ?? "активация подтверждена"} (событие ${ev.eventId})`, date);
      techState.applied++;
    } else {
      await tx(() => {
        run("UPDATE oss_event SET status='failed', last_error=?, attempts=attempts+1 WHERE id=?", ev.description ?? "активация не удалась", cmd.id);
        journal(cmd.account_id, "OSS_ERROR", `Техучёт сообщил об ошибке активации ${order}: ${ev.description ?? ""}. Начисление не начинается`, { refType: "OssEvent", refId: cmd.id });
      });
    }
  }
}
