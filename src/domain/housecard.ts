/**
 * The full house card of the CRM map (prompt 13.12 §4) — for staff only (read right «account»); the public map never calls it.
 * Everything is read from the records that exist; a field nobody has is returned as null (the UI says «нет данных»), never guessed:
 *   общая информация  — TMF673 address of the village directory (id, scheme code, WGS 84, kind) + TMF645 feasibility;
 *   абоненты          — TMF637 products at the address (one per flat in a block), TMF629 customer, TMF666 account;
 *   тариф и биллинг   — the product's offering and profile, TMF671 promotion, balances, the next debit / bill;
 *   ONT               — TMF639 resource of the tech module (model, serial, states, ownership) when OSS is the tech module;
 *   инфраструктура    — the ONT's port → ORK → splitter → OLT line from TMF639 relationships, the cabinet and drop of the scheme;
 *   история           — the last TMF622 order, TMF697 work order and installer, open outages (TMF656 → TMF681), the journal.
 */
import { all, one } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { clock, addDays } from "../clock.ts";
import { OSS } from "../config.ts";
import { balances, charOf, getAccount, getCustomer } from "./accounts.ts";
import { C } from "./common.ts";
import { cycleOf, monthlyOf, promoState } from "./cycle.ts";
import { dueDateOf, postCycleOf } from "./billing.ts";
import { addressById, entranceOf, mduList } from "./coverage.ts";
import { qualify } from "./places.ts";
import { ordersOf } from "./orders.ts";
import { installerOfWO, workOrderOfProduct } from "./workorders.ts";
import { installerView } from "./parties.ts";
import { productPriceOn } from "./catalog.ts";
import { appointmentDate, AP } from "./appointments.ts";

const KIND: Record<string, string> = { жилой: "Жилой дом", прочее: "Строение", школа: "Школа", админ: "Административное здание", ФАП: "ФАП" };
const FEAS: Record<string, string> = { confirmed: "У шкафа — подключение доступно", unverified: "Требуется обследование", out_of_zone: "Далеко от оптики", social: "Социальный объект — подключает оператор" };

async function tmf639(id: string): Promise<any | null> {
  if (OSS.mode !== "tech") return null;
  try {
    const r = await fetch(`${OSS.techUrl}/tmf-api/resourceInventoryManagement/v5/resource/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${OSS.techToken}` }, signal: AbortSignal.timeout(2500) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
const rc = (r: any, n: string) => r?.resourceCharacteristic?.find((c: any) => c.name === n)?.value ?? null;
const rel = (r: any, t: string) => (r?.resourceRelationship ?? []).filter((x: any) => x.relationshipType === t).map((x: any) => x.resource?.id as string);

/** ONT and the line up to the OLT, as the tech module's inventory has them */
async function ontAndLine(serial: string | null) {
  if (!serial) return { ont: null, infra: null, source: null };
  const ont = await tmf639(serial);
  if (!ont) return { ont: { serial, vendor: null, model: null, mac: null, status: null, ownership: null, optical: null, lastSeen: null, link: null }, infra: null, source: OSS.mode === "tech" ? "нет ответа OSS" : "симулятор OSS: инвентаря нет" };
  const portId = rel(ont, "connectsTo")[0] ?? null;
  const port = portId ? await tmf639(portId) : null;
  const orkId = port ? rel(port, "isContainedIn")[0] ?? null : null;
  const ork = orkId ? await tmf639(orkId) : null;
  const line = rc(port, "lineId") as string | null;            // «OLT50 xpon 0/1/4:3»
  const model = /не указана/.test(String(ont.name ?? "")) ? null : (rc(ont, "model") ?? ont.name ?? null);
  return {
    source: "техучёт DALACOM (TMF639)",
    ont: { serial, vendor: rc(ont, "vendor"), model, mac: rc(ont, "mac") ?? rc(ont, "macAddress"), status: [ont.lifecycleState, ont.operationalState, ont.usageState].filter(Boolean).join(" · ") || null,
      ownership: rc(ont, "ownership"), installedAt: rc(ont, "installedAt"), optical: rc(ont, "opticalRxDbm"), lastSeen: rc(ont, "lastInform"), link: ont.operationalState === "enabled" ? "есть" : ont.operationalState ? "нет" : null },
    infra: { olt: line ? line.split(" ")[0] : null, ponPort: line ? line.replace(/^\S+\s*/, "") : null, ork: ork?.name ?? orkId, orkPort: rc(port, "portNumber"),
      splitter: ork ? rel(ork, "isFedBy")[0] ?? null : null, path: rc(ork, "networkPath") },
  };
}

export async function houseCard(addressId: string) {
  const q = qualify(addressId);
  const a = q.address ?? addressById(addressId);
  if (!a) throw new TmfError(404, `Адрес ${addressId} не найден`, "Not Found", "NOT_FOUND");
  const mdu = mduList().find((m) => m.id === a.id);
  const today = clock.today();
  const prods = repo.list(C.product[0], C.product[1], (p: any) => p.place?.[0]?.id === a.id && !["cancelled"].includes(p.status));
  const mains = prods.filter((p: any) => !p.productRelationship?.length);
  const subscribers = await Promise.all(mains.map(async (p: any) => {
    const accId = p.billingAccount?.id as string, acc = getAccount(accId), cust = acc ? getCustomer(acc.customer_id) : undefined;
    const b = acc ? balances(accId) : null;
    const prepaid = acc?.payment_type === "prepaid";
    const gross = p.productOffering?.id ? productPriceOn(p, p.productOffering.id, today)?.amountMinor ?? null : null;
    const promo = gross ? promoState(p, gross, !prepaid) : null;
    const optN = new Map<string, number>();
    for (const x of prods) if ((x.productRelationship ?? []).some((r: any) => r.product?.id === p.id)) optN.set(x.name, (optN.get(x.name) ?? 0) + 1);
    const opts = [...optN].map(([nm, k]) => (k > 1 ? `${nm} × ${k}` : nm));
    const cyc = !prepaid && p.startDate ? postCycleOf(accId) : null;
    const next = prepaid ? (cycleOf(p.id)?.next_date ? { kind: "debit", date: cycleOf(p.id).next_date, amountMinor: monthlyOf(p, cycleOf(p.id).next_date) } : null)
      : cyc ? { kind: "bill", date: addDays(cyc.end, 1), dueDate: dueDateOf(addDays(cyc.end, 1)) } : null;
    const serial = (charOf(p, "ontSerial") as string | undefined) ?? null;
    const { ont, infra, source } = await ontAndLine(serial);
    const w = workOrderOfProduct(p.id);
    const inst = w ? installerView(installerOfWO(w) ?? "") : undefined;
    const apt = w?.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], w.appointment.id) : undefined;
    const o = accId ? ordersOf(accId)[0] : undefined;
    return {
      flat: charOf(p, "flat") ?? null, entrance: mdu && charOf(p, "flat") ? entranceOf(mdu, charOf(p, "flat")) ?? null : null,
      subscriber: { name: cust?.name ?? null, phone: cust?.phone ?? null, customerId: acc?.customer_id ?? null, account: accId ?? null, contract: p.id, contractDate: String(p.orderDate ?? p.startDate ?? o?.orderDate ?? "").slice(0, 10) || null,
        status: p.status, accountStatus: acc?.status ?? null },
      billing: { tariff: p.name, profile: charOf(p, "bandwidthProfile") ?? null, termMonths: charOf(p, "contractTermMonths") ?? null, paymentType: acc?.payment_type ?? null,
        feeMinor: gross, promo: promo ? { percentage: promo.percentage, month: promo.month, months: promo.months, priceMinor: promo.priceMinor } : null, options: opts,
        balanceMinor: b ? b.available : null, debtMinor: b ? b.outstanding : null, overdueMinor: b ? b.overdue : null, next },
      ont, infra, inventorySource: source,
      history: {
        order: o ? { id: o.id, state: o.state, date: String(o.orderDate ?? "").slice(0, 10) } : null,
        workOrder: w ? { id: w.id, state: w.state, completed: String(w.completionDate ?? "").slice(0, 10) || null, visit: apt ? appointmentDate(apt) : null } : null,
        installer: inst ? { id: inst.id, name: inst.name, phone: inst.phone ?? null } : null,
        outage: one<any>("SELECT kind, created FROM notification WHERE account_id=? AND kind IN ('outage','outage_over') ORDER BY created DESC, rowid DESC LIMIT 1", accId)?.kind === "outage",
        events: all<any>("SELECT sim_time, entry, text FROM journal WHERE account_id=? AND entry IN ('ACTIVATION','TECH_READY','TERMINATION','ACCESS_RESTRICT','ACCESS_RESTORE','TARIFF_CHANGE') ORDER BY id DESC LIMIT 8", accId)
          .map((e) => ({ at: String(e.sim_time).slice(0, 16).replace("T", " "), type: e.entry, text: String(e.text).slice(0, 140) })),
      },
    };
  }));
  const flats = mdu ? Array.from({ length: mdu.flats }, (_, i) => {
    const n = String(i + 1), s = subscribers.find((x) => String(x.flat) === n);
    return { flat: n, entrance: entranceOf(mdu, n) ?? null, taken: !!s, status: s?.subscriber.status ?? null, account: s?.subscriber.account ?? null };
  }) : null;
  return {
    general: { id: a.id, address: a.name, region: "с. Маншук, Целиноградский р-н, Акмолинская обл. (КАТО 116658100 — по схеме ВПТС техучёта)", rka: a.code ?? null, buildingId: a.buildingId ?? null, lat: a.lat ?? null, lon: a.lon ?? null,
      kind: KIND[a.kind ?? ""] ?? a.kind ?? null, flatsTotal: mdu?.flats ?? a.flats ?? null, entrances: mdu?.entrances ?? null, floors: mdu?.floors ?? null,
      status: subscribers.some((s) => s.subscriber.status === "active") ? "Есть абонент" : "Без абонента", tech: FEAS[a.feasibility] ?? a.feasibility,
      qualification: q.result, reason: q.reason ?? null },
    route: a.route ? { cabinet: a.route.cabinetName ?? a.route.cabinet, cabinetId: a.route.cabinet, dropM: a.route.dropM, routeM: a.route.routeM, pole: a.route.via ?? null } : null,
    flats, subscribers,
  };
}
