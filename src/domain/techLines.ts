/**
 * 14.12: which addresses already have a line tied to an order in the tech module (OSS is the source of truth for the line).
 * The map and TMF645 answer synchronously inside a transaction, so they cannot ask the module over the network; billing keeps
 * this list and refreshes it with the tech poll (GET /api/integration/connected-addresses). Only in OSS_MODE=tech; when the module
 * is offline the last known list stays (it is never invented — an empty list means «nothing known»).
 */
import { OSS } from "../config.ts";

const byAddress = new Map<string, string>();   // address id → order id holding the line
export const techLines = { at: "", count: 0, lastError: null as string | null };

export const techOrderAt = (addressId: string) => (OSS.mode === "tech" ? byAddress.get(addressId) : undefined);

export async function refreshTechLines() {
  if (OSS.mode !== "tech") return;
  try {
    const r = await fetch(`${OSS.techUrl}/api/integration/connected-addresses`, { headers: { Authorization: `Bearer ${OSS.techToken}` }, signal: AbortSignal.timeout(3000) });
    if (!r.ok) { techLines.lastError = `HTTP ${r.status}`; return; }
    const j = await r.json() as { items: { address_id: string; order_id: string }[] };
    byAddress.clear();
    for (const x of j.items ?? []) byAddress.set(x.address_id, x.order_id);
    Object.assign(techLines, { at: new Date().toISOString(), count: byAddress.size, lastError: null });
  } catch (e: any) { techLines.lastError = e?.cause?.code ?? e?.message ?? String(e); }
}
