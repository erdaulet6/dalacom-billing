/**
 * WFM adapter, mode «tech» (config WFM.mode). Business package OSS/WFM, WFM brief §«Связь с другими доменами»:
 *   CRM → WFM   the exact visit time and the booking                      TMF646 searchTimeSlot, appointment
 *   OSS → WFM   the work order of the service order (ORD-…), cancellation   TMF697 workOrder, cancelWorkOrder
 *   WFM → CRM   visit confirmed, installer assigned, «в пути», delay, done  TMF646 / TMF697 events → TMF681 to the subscriber
 *   the installer's steps go through WFM (the mobile workplace of the brief): /api/integration/wfm/… of the tech module.
 * Billing keeps TMF697 / TMF646 MIRRORS of the WFM records with the same ids (WO-04xx, APT-04xx): the subscriber tracker, the
 * cabinet and «Что происходит внутри» read them as before. Nothing about the network or the assignment is decided here.
 *  - the visit time: WFM's exact times (start, end = start + the norm of the work, the installer of that time);
 *  - the order: the tech module gets its service order (ORD-…, the order module's channel) → TMF697 workOrder (auto-assigned by
 *    WFM's score) → TMF646 appointment at the time the subscriber chose, confirmed (the subscriber confirmed it in CRM);
 *  - no visit, 3 failed autotests (OSS brief §10 «Без выезда»): OSS publishes visit_required → CRM tells the subscriber about
 *    the delay (TMF681) and offers WFM's times in the cabinet → POST /api/integration/visit-appointments.
 * Mode «own» does not touch this module.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OSS, PUBLIC_URL, ROOT, WFM } from "../config.ts";
import { addDays, clock, isoWithOffset, localDate } from "../clock.ts";
import { getSetting, setSetting, tx } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { C, journal, ref } from "./common.ts";
import { addressById } from "./coverage.ts";
import { addressRef } from "./places.ts";
import { customerRef, installerRef, installerView } from "./parties.ts";
import { charOf, getAccount } from "./accounts.ts";
import { notify } from "./notify.ts";
import { channelState } from "./access.ts";
import { AP } from "./appointments.ts";
import { attachOnt, productOfWO, WO } from "./workorders.ts";

/** the demo seed builds its history on the simulators (channelState.forceSimulator) — WFM of the tech module is not asked then */
export const wfmTech = () => WFM.mode === "tech" && !channelState.forceSimulator;
const OPEN = ["acknowledged", "pending", "held", "inProgress"];
export const wfmState = { lastPoll: "", lastError: null as string | null, mirrored: 0 };

/* ───── HTTP to the tech module ───── */
async function call(method: string, path: string, body?: unknown, token = OSS.techToken): Promise<any> {
  let r: Response;
  try {
    r = await fetch(`${OSS.techUrl}${path}`, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  } catch (e: any) {
    throw new TmfError(503, `WFM техучёта недоступен (${OSS.techUrl}): ${e?.cause?.code ?? e?.message ?? e}`, "Service Unavailable", "WFM_UNAVAILABLE");
  }
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j?.ok === false) {
    const err = j?.error ?? j ?? {};
    const status = r.status === 404 ? 404 : r.status === 409 ? 409 : r.status >= 500 ? 502 : 422;
    throw new TmfError(status, `WFM: ${err.message ?? r.statusText}`, status === 404 ? "Not Found" : status === 409 ? "Conflict" : status === 502 ? "Bad Gateway" : "Unprocessable Entity", String(err.code ?? "WFM_ERROR"));
  }
  return j;
}
const get = (p: string) => call("GET", p);
const post = (p: string, b: unknown, token?: string) => call("POST", p, b, token);
const local = (iso?: string | null) => (iso ? isoWithOffset(new Date(iso)) : undefined);

/* ───── address: billing TMF673 (MNS-…) → the tech module's directory ─────
 * TECH_ADDRESS_MAP first; otherwise the tech module's own TMF673 search by street and house number, accepted only when it finds
 * exactly one building. An address it does not know is refused (the directories are not reconciled — open question). */
const addrCache = new Map<string, string>();
export async function techPlaceOf(placeId: string): Promise<string> {
  if (WFM.addressMap[placeId]) return WFM.addressMap[placeId];
  if (/^(ADDR|LOC)-/.test(placeId)) return placeId;                     // already an address of the tech module (e.g. from its event)
  if (addrCache.has(placeId)) return addrCache.get(placeId)!;
  const a = addressById(placeId);
  if (!a) throw new TmfError(422, `Адрес ${placeId} не найден`, "Unprocessable Entity", "ADDRESS_NOT_FOUND");
  const q = `${a.street ?? ""} ${a.number ?? ""}`.replace(/ё/g, "е").replace(/Ё/g, "Е").trim();
  let found: any[] = [];
  if (a.street && a.number) {
    const r = await call("GET", `/tmf-api/geographicAddressManagement/v4/geographicAddress?q=${encodeURIComponent(q)}`).catch(() => []);
    found = (Array.isArray(r) ? r : []).filter((x: any) => /^LOC-B-/.test(String(x.id)));
  }
  if (found.length !== 1) throw new TmfError(422, `Адрес «${a.name}» не сопоставлен со справочником техучёта (${found.length ? "несколько совпадений" : "не найден"}): время визита даёт WFM техучёта — нужна строка в TECH_ADDRESS_MAP`, "Unprocessable Entity", "TECH_ADDRESS_UNKNOWN");
  addrCache.set(placeId, found[0].id);
  return found[0].id;
}

/* ───── TMF646 searchTimeSlot: WFM's exact times ─────
 * WFM answers the nearest free times from a moment (TMF646 requestedTimeSlot.startDateTime). The app asks a month (which days
 * have a time) or one day (all its times): a month — the first answer of each day; a day — walking the day answer by answer. */
async function slotsFrom(place: string, spec: string, fromIso: string) {
  const r = await post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: { id: place, "@referredType": "GeographicAddress" },
    relatedEntity: [{ id: spec, "@referredType": "WorkSpecification" }], requestedTimeSlot: [{ validFor: { startDateTime: fromIso } }] });
  return (r.availableTimeSlot ?? []) as any[];
}
export async function techSearchTimeSlot(doc: any) {
  const placeId = String(doc.relatedPlace?.id ?? "");
  const spec = String((doc.relatedEntity ?? []).find((e: any) => e?.["@referredType"] === "WorkSpecification")?.id ?? WFM.installSpec);
  const place = await techPlaceOf(placeId);
  const wanted = (doc.requestedTimeSlot ?? []).map((t: any) => t.validFor).filter(Boolean);
  const now = Date.now();
  const day0 = localDate(new Date(now));
  const since = wanted.map((w: any) => String(w.startDateTime ?? "").slice(0, 10)).filter(Boolean).sort()[0];
  const until = wanted.map((w: any) => String(w.endDateTime ?? "").slice(0, 10)).filter(Boolean).sort().at(-1);
  const out = new Map<string, any>();
  const keep = (s: any, date?: string) => {
    const start = local(s.validFor?.startDateTime)!;
    if (date && start.slice(0, 10) !== date) return false;
    if (!out.has(start)) out.set(start, { validFor: { startDateTime: start, endDateTime: local(s.validFor?.endDateTime) }, relatedParty: (s.relatedParty ?? []).map((p: any) => ({ ...p })) });
    return true;
  };
  const dayStart = (d: string) => Math.max(now, Date.parse(`${d}T00:00:00${isoWithOffset(new Date(`${d}T12:00:00Z`)).slice(-6)}`));
  if (!since) for (const s of await slotsFrom(place, spec, new Date(now).toISOString())) keep(s);
  else {
    const first = since < day0 ? day0 : since, last = until && until >= first ? until : first;
    const days: string[] = [];
    for (let d = first; d <= last && days.length < 62; d = addDays(d, 1)) days.push(d);
    if (days.length === 1) {
      // one day: walk it answer by answer (each answer starts from the last time + one step)
      let from = dayStart(days[0]);
      for (let k = 0; k < 24; k++) {
        const got = await slotsFrom(place, spec, new Date(from).toISOString());
        const mine = got.filter((s) => keep(s, days[0]));
        if (!mine.length) break;
        from = Math.max(...mine.map((s) => Date.parse(s.validFor.startDateTime))) + 60_000;
      }
    } else {
      for (const d of days) { const got = await slotsFrom(place, spec, new Date(dayStart(d)).toISOString()); for (const s of got) if (keep(s, d)) break; }
    }
  }
  const slots = [...out.values()].sort((a, b) => a.validFor.startDateTime.localeCompare(b.validFor.startDateTime));
  Object.assign(doc, { status: "done", searchDate: new Date(now).toISOString(), searchResult: slots.length ? "success" : "fail",
    relatedEntity: [{ id: spec, "@referredType": "WorkSpecification", role: "work" }],
    availableTimeSlot: slots.map((s, i) => ({ id: String(i + 1), ...s })) });
}

/** TMF646 POST appointment (CRM): the time must still be free in WFM; the WFM booking itself follows with the order */
export async function techBookAppointment(doc: any) {
  const start = doc.validFor?.startDateTime;
  if (!start) throw new TmfError(422, "validFor.startDateTime обязателен — точное время визита из searchTimeSlot", "Unprocessable Entity", "INVALID_SLOT");
  const placeId = String(doc.relatedPlace?.id ?? "");
  const performer = (doc.relatedParty ?? []).find((p: any) => /performer/i.test(p.role ?? ""))?.id;
  if (placeId) {
    const got = await slotsFrom(await techPlaceOf(placeId), WFM.installSpec, new Date(start).toISOString());
    const s = got.find((x) => Date.parse(x.validFor.startDateTime) === Date.parse(start) && (!performer || x.relatedParty?.some((p: any) => p.id === performer)));
    if (!s) throw new TmfError(409, `Время ${String(start).slice(0, 16).replace("T", " ")} уже не свободно в WFM — выберите другое`, "Conflict", "SLOT_UNAVAILABLE");
    doc.validFor = { startDateTime: local(s.validFor.startDateTime), endDateTime: local(s.validFor.endDateTime) };
    if (!performer && s.relatedParty?.[0]) doc.relatedParty = [...(doc.relatedParty ?? []), { ...s.relatedParty[0] }];
  }
  doc.status = "initialized";
  doc.category ??= "installation";
  doc.description ??= "Визит инсталлятора: монтаж ONT и подключение GPON (время — WFM)";
}

/* ───── the order: service order in the tech module → TMF697 work order → TMF646 appointment ───── */
/** the tech service order (ORD-…) of a billing order item: registered in the tech module through the order module's channel */
export async function techRegisterOrder(o: { ord: string; placeId: string; customer?: string; tariff?: string }) {
  const unit = await techPlaceOf(o.placeId);
  const r = await post("/api/integration/orders", { order_id: o.ord, ...(unit.startsWith("ADDR-") ? { address_id: unit } : { unit_id: unit }), customer: o.customer ?? null, tariff: o.tariff ?? null }, WFM.ordersToken);
  return { ord: String(r.order_id ?? o.ord).toUpperCase(), addressId: String(r.address_id), status: r.status as string, noTruckRoll: !!r.no_truck_roll };
}

/** TMF697 workOrder (WFM auto-assigns by score) + TMF646 appointment at the chosen time; billing mirrors both. Call inside tx(). */
export async function techCreateWorkOrder(o: { ord: string; addressId: string; product: any; orderId: string; orderItemId: string; accountId: string; customerId: string; customerName: string;
  phone?: string; placeId: string; apt?: any }) {
  const start = o.apt?.validFor?.startDateTime ? new Date(o.apt.validFor.startDateTime).toISOString() : undefined;
  const wo = await post("/tmf-api/workOrderManagement/v4/workOrder", {
    externalId: `${o.orderId}/${o.orderItemId}`, description: `Подключение с монтажом ONT: «${o.product.name}»`,
    place: [{ id: o.addressId, "@referredType": "GeographicAddress" }],
    workOrderItem: [{ id: "1", action: "add", work: { workSpecification: { id: WFM.installSpec, "@referredType": "WorkSpecification" } } }],
    relatedEntity: [{ id: o.ord, "@referredType": "ServiceOrder", role: "origin" }],
    relatedParty: [{ id: o.customerId, name: o.customerName, role: "customer", "@referredType": "Individual" }],
    ...(o.phone ? { notificationContact: o.phone } : {}), ...(start ? { requestedStartDate: start } : {}),
  });
  if (start) {
    const performer = (o.apt.relatedParty ?? []).find((p: any) => /performer/i.test(p.role ?? ""))?.id;
    await post("/tmf-api/appointment/v4/appointment", { validFor: { startDateTime: start }, status: "confirmed",
      relatedEntity: [{ id: wo.id, "@referredType": "WorkOrder" }], ...(performer ? { relatedParty: [{ id: performer, role: "performer", "@referredType": "Individual" }] } : {}),
      ...(o.phone ? { contactMedium: [{ mediumType: "phone", characteristic: { phoneNumber: o.phone } }] } : {}) });
  }
  const v = (await get(`/api/integration/wfm/workOrder/${encodeURIComponent(wo.id)}`)).work_order;
  const ids = mirror(v, { productId: o.product.id, orderId: o.orderId, accountId: o.accountId, customerId: o.customerId, placeId: o.placeId });
  // the CRM booking was a hold of the time; the visit itself is now WFM's appointment (same id in billing)
  if (o.apt?.id && ids.appointment && o.apt.id !== ids.appointment && repo.get(AP.appointment[0], AP.appointment[1], o.apt.id)) await repo.delete(AP.appointment[0], AP.appointment[1], o.apt.id);
  const inst = v.assignment ? installerView(v.assignment.installer_id) : undefined;
  journal(o.accountId, "ORDER", `WFM техучёта: наряд ${v.id} (TMF697) по заказу ${o.ord} — ${v.assignment ? `назначен ${inst?.name ?? v.assignment.installer_name} автоматически по баллам` : "назначить некого, ждёт руководителя полевой службы"}${v.appointment ? `, визит ${v.appointment.id} ${local(v.appointment.start)?.slice(0, 16).replace("T", " ")} (${v.appointment.status})` : ""}`, { refType: "WorkOrder", refId: v.id });
  return { workOrder: v.id, appointment: ids.appointment ? repo.get(AP.appointment[0], AP.appointment[1], ids.appointment) : undefined };
}

/** cancel the WFM work order (order cancelled in CRM) — after the billing commit */
export async function techCancelWorkOrder(woId: string, reason: string) {
  try { await post("/tmf-api/workOrderManagement/v4/cancelWorkOrder", { workOrder: { id: woId }, cancellationReason: reason }); await refreshWorkOrder(woId); }
  catch (e: any) { wfmState.lastError = `отмена ${woId}: ${e.message}`; }
}

/* ───── mirrors ───── */
const STAGE_OF = (st: any): string => (st?.onsite || st?.started ? "onSite" : st?.enroute ? "enRoute" : st?.accepted ? "accepted" : "assigned");
/** tech close items → the billing checklist keys (CHECKLIST of workorders.ts) */
const CK: Record<string, string> = { scan_port: "portQr", scan_ont: "ontQr", photo_before: "photoBefore", photo_after: "photoAfter", signature: "signature", materials: "materials" };
export const productByTechOrder = (ord?: string | null) => ord ? repo.list(C.product[0], C.product[1], (p) => String(charOf(p, "techOrderId") ?? "").toUpperCase() === String(ord).toUpperCase() && p.status !== "cancelled").at(-1) : undefined;

/** write the billing TMF697 (and TMF646) mirror of a WFM work order view; returns undefined when no billing product is behind it */
export function mirror(v: any, links: { productId?: string; orderId?: string; accountId?: string; customerId?: string; placeId?: string } = {}) {
  const prev = repo.get(WO[0], WO[1], v.id);
  const pid = links.productId ?? productOfWO(prev) ?? productByTechOrder(v.order_id)?.id;
  const p = pid ? repo.get(C.product[0], C.product[1], pid) : undefined;
  if (!p) return {};
  const accountId = links.accountId ?? prev?.billingAccount?.id ?? p.billingAccount?.id;
  const acc = accountId ? getAccount(accountId) : undefined;
  const customerId = links.customerId ?? prev?.relatedParty?.find((x: any) => x.role === "Customer")?.id ?? acc?.customer_id;
  const orderId = links.orderId ?? prev?.order?.[0]?.id ?? p.productOrderItem?.[0]?.productOrderId;
  const placeId = links.placeId ?? prev?.place?.id ?? p.place?.[0]?.id;
  const inst = v.assignment?.installer_id && installerView(v.assignment.installer_id) ? v.assignment.installer_id as string : undefined;
  const ch = v.characteristic ?? {};
  const apt = v.appointment;
  const slot = apt ? { startDateTime: local(apt.start), endDateTime: local(apt.end) } : v.assignment ? { startDateTime: local(v.assignment.start), endDateTime: local(v.assignment.end) } : undefined;
  const aptRef = apt ? { id: apt.id, href: ref(AP.appointment, apt.id).href, "@referredType": "Appointment" } : undefined;
  const chars = [
    { name: "wfmSystem", value: "tech", valueType: "string" },
    { name: "workSpecification", value: v.spec?.id, valueType: "string" },
    { name: "fieldStage", value: v.state === "completed" ? "done" : STAGE_OF(ch.stages), valueType: "string" },
    { name: "checklist", value: Object.entries(CK).filter(([k]) => (v.required ?? []).some((r: any) => r.key === k && r.done)).map(([, b]) => b), valueType: "array" },
    ...(ch.scan_ont?.value ? [{ name: "ontSerial", value: ch.scan_ont.value, valueType: "string" }] : []),
    ...(ch.service_check || ch.service_ok ? [{ name: "serviceTest", value: { round: ch.service_check?.cycle ?? 1, outcome: "wfm", channel: "tech", check: ch.service_check ?? null, ok: ch.service_ok ?? null }, valueType: "object" }] : []),
    { name: "wfmRequired", value: (v.required ?? []).map((r: any) => ({ key: r.key, label: r.label, done: r.done })), valueType: "array" },
  ];
  const state = v.state;
  const asg = v.assignment ? [{ id: v.assignment.id, description: `${v.spec?.name}: ${v.assignment.installer_name}`, skillType: v.spec?.skill, state: v.assignment.state,
    workforceEmployee: { id: v.assignment.installer_id, ...(inst ? { href: installerRef(inst).href } : {}), name: inst ? installerView(inst)!.name : v.assignment.installer_name, "@referredType": "PartyRole" },
    ...(slot ? { timeSlot: [{ validFor: slot }] } : {}), characteristic: [{ name: "method", value: v.assignment.method }, ...(v.assignment.reason ? [{ name: "reason", value: v.assignment.reason }] : [])] }] : [];
  const doc = {
    ...(prev ?? {}), id: v.id, category: "installation", description: v.description ?? v.spec?.name, state, stateChangeDate: prev?.state === state ? prev.stateChangeDate : clock.nowUtc(),
    externalId: v.order_id ?? undefined, requestedStartDate: slot?.startDateTime ?? local(v.requested_start_date),
    ...(v.completion_date ? { completionDate: local(v.completion_date) } : {}), ...(v.cancellation_reason ? { cancellationReason: v.cancellation_reason } : {}),
    ...(orderId ? { order: [{ ...ref(C.order, orderId), "@referredType": "ProductOrder" }] } : {}),
    ...(accountId ? { billingAccount: ref(C.account, accountId, accountId, "BillingAccount") } : {}),
    ...(placeId ? { place: (({ role, ...r }) => r)(addressRef(placeId)) } : {}),
    ...(aptRef ? { appointment: aptRef } : {}),
    relatedParty: [...(customerId ? [customerRef(customerId)] : []), ...(inst ? [installerRef(inst)] : [])],
    note: v.state_reason ? { author: "WFM", date: clock.nowUtc(), text: v.state_reason } : prev?.note,
    workOrderItem: [{ id: "1", action: "add", state, ...(orderId ? { orderItem: [{ id: "1", name: `${orderId} / позиция 1`, "@referredType": "ProductOrderItem" }] } : {}),
      relatedEntity: [{ id: p.id, href: p.href, name: p.name, role: "installedProduct", "@referredType": "Product" }, ...(v.order_id ? [{ id: v.order_id, role: "serviceOrder", "@referredType": "ServiceOrder" }] : [])],
      work: { id: v.work?.id, name: v.spec?.name ?? "Работа", workType: "installation", state: v.work?.state ?? state, workSpecification: v.spec ? { id: v.spec.id, name: v.spec.name, "@referredType": "WorkSpecification" } : undefined,
        percentageComplete: v.work?.percentage_complete ?? 0, ...(aptRef ? { appointment: aptRef } : {}), ...(slot ? { deliveryTimeSlot: slot } : {}), ...(placeId ? { place: [addressRef(placeId)] } : {}),
        workforceEmployeeAssignment: asg, workCharacteristic: chars, "@type": "Work" } }],
    "@type": "WorkOrder",
  };
  repo.upsert(WO[0], WO[1], doc);
  if (apt) {
    const a0 = repo.get(AP.appointment[0], AP.appointment[1], apt.id);
    repo.upsert(AP.appointment[0], AP.appointment[1], { ...(a0 ?? {}), id: apt.id, href: ref(AP.appointment, apt.id).href, category: "installation", description: v.description, status: apt.status,
      validFor: { startDateTime: local(apt.start), endDateTime: local(apt.end) }, externalId: v.order_id ?? undefined,
      ...(placeId ? { relatedPlace: addressRef(placeId) } : {}),
      relatedParty: [...(customerId ? [customerRef(customerId)] : []), ...(inst ? [installerRef(inst)] : [])],
      relatedEntity: [...(orderId ? [{ ...ref(C.order, orderId), role: "productOrder", "@referredType": "ProductOrder" }] : []), { id: v.id, href: ref(WO, v.id).href, role: "workOrder", "@referredType": "WorkOrder" }],
      ...(apt.note ? { note: [{ text: apt.note }] } : {}), creationDate: a0?.creationDate ?? clock.nowUtc(), lastUpdate: clock.nowUtc(), "@type": "Appointment" });
  }
  wfmState.mirrored++;
  // WFM → CRM: the subscriber hears about the steps of the visit (TMF681 by CRM; the wording is CRM's)
  if (accountId) {
    const prevInst = prev ? prev.relatedParty?.find((x: any) => x.role === "Installer")?.id : undefined;
    if (prev && inst && prevInst && prevInst !== inst) notify(accountId, "order_accepted", `wfm:${v.id}:asg:${inst}`, `Инсталлятор сменился: к вам приедет ${installerView(inst)!.name}${slot ? ` ${slot.startDateTime!.slice(8, 10)}.${slot.startDateTime!.slice(5, 7)} в ${slot.startDateTime!.slice(11, 16)}` : ""}.`, { subject: "Инсталлятор сменился" });
    if (ch.stages?.enroute && inst) notify(accountId, "order_accepted", `wfm:${v.id}:enroute`, `Инсталлятор ${installerView(inst)!.name} выехал к вам.`, { subject: "Инсталлятор в пути" });
    if (v.jeopardy && inst) notify(accountId, "order_accepted", `wfm:${v.id}:jeopardy:${v.jeopardy.code ?? "late"}`, `Инсталлятор может задержаться. Мы держим вас в курсе — время визита ${slot?.startDateTime?.slice(11, 16) ?? ""}.`, { subject: "Задержка визита" });
    if (apt?.status === "failed") notify(accountId, "order_accepted", `wfm:${apt.id}:failed`, `Визит не состоялся${apt.note ? `: ${apt.note}` : ""}. Мы свяжемся с вами, чтобы выбрать новое время.`, { subject: "Визит не состоялся" });
  }
  if (state === "completed" && prev?.state !== "completed") {
    attachOnt(repo.get(WO[0], WO[1], v.id));
    journal(accountId ?? null, "ORDER", `Наряд ${v.id} выполнен инсталлятором ${inst ?? ""} (WFM техучёта)${ch.service_ok ? ": система подтвердила — услуга работает" : ""}`, { refType: "WorkOrder", refId: v.id });
  }
  return { workOrder: v.id, appointment: apt?.id as string | undefined, product: p.id, account: accountId, completed: state === "completed" && prev?.state !== "completed" };
}

/** read the WFM view again and mirror it (after an installer action, on a bus event, on the poll) */
export async function refreshWorkOrder(id: string) {
  const v = (await get(`/api/integration/wfm/workOrder/${encodeURIComponent(id)}`)).work_order;
  const r = await tx(() => mirror(v));
  if ((r as any).completed && (r as any).product) await afterInstall((r as any).product, v);
  return v;
}
/** the line goes live: with OSS channel «tech» the activation comes from its bus (activation_succeeded); the simulator activates here */
let activateHook: ((productId: string, date: string) => Promise<void>) | undefined;
export const onWfmCompleted = (fn: (productId: string, date: string) => Promise<void>) => { activateHook = fn; };
async function afterInstall(productId: string, v: any) { await activateHook?.(productId, localDate(new Date(v.completion_date ?? Date.now()))); }

/* ───── the installer's mobile workplace (installer session of the app; installer_id = the session's installer) ───── */
export async function installerDay(installerId: string) {
  const d = await get(`/api/integration/wfm/installer/${encodeURIComponent(installerId)}/day`);
  for (const v of [...(d.today ?? []), ...(d.upcoming ?? [])]) await tx(() => mirror(v));
  return d;
}
export async function installerAct(installerId: string, woId: string, body: any) {
  const r = await post(`/api/integration/wfm/workOrder/${encodeURIComponent(woId)}/act`, { ...body, installer_id: installerId });
  await refreshWorkOrder(woId).catch(() => undefined);
  return r;
}
export const installerShift = (installerId: string, body: any) => post(`/api/integration/wfm/installer/${encodeURIComponent(installerId)}/shift`, body ?? {});
export const installerMaterials = (installerId: string, kind: "receive" | "return", items: any) => post(`/api/integration/wfm/installer/${encodeURIComponent(installerId)}/materials/${kind}`, { items });
export const wfmView = async (woId: string) => (await get(`/api/integration/wfm/workOrder/${encodeURIComponent(woId)}`)).work_order;

/** a photo or the subscriber's signature from the app: kept by billing, WFM gets its link (the brief: «ссылки на файлы») */
export function saveFile(woId: string, kind: string, dataUrl: string) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? ""));
  if (!m) throw new TmfError(422, "Нужна картинка (PNG / JPEG / WebP) в data URL", "Unprocessable Entity", "INVALID_FILE");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 3_000_000) throw new TmfError(422, "Файл больше 3 МБ", "Unprocessable Entity", "FILE_TOO_LARGE");
  if (!/^WO-[A-Z0-9-]+$/i.test(woId) || !/^[a-z_]+$/.test(kind)) throw new TmfError(422, "Неверный наряд или вид файла", "Unprocessable Entity", "INVALID_FILE");
  const dir = join(ROOT, "data", "wfm-files", woId);
  mkdirSync(dir, { recursive: true });
  const name = `${kind}-${Date.now()}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
  writeFileSync(join(dir, name), buf);
  return { url: `${PUBLIC_URL}/dalacom/v1/wfm-files/${woId}/${name}` };
}
export const fileDir = (woId: string) => join(ROOT, "data", "wfm-files", woId);

/* ───── no visit, 3 failed autotests: visit_required (OSS brief §10 «Без выезда») ───── */
export type VisitRequest = { order: string; product: string; account: string; visitRequest: string; diagnosis: any; at: string; state: "requested" | "scheduled"; workOrder?: string; start?: string;
  /** the place of the visit: the billing address of the subscription, else the tech module's (from its event) */
  place?: string | null; spec: string };
const vrKey = (ord: string) => `wfm.visit.${ord.toUpperCase()}`;
export const visitRequestOf = (ord?: string | null): VisitRequest | null => { if (!ord) return null; const s = getSetting(vrKey(ord)); return s ? JSON.parse(s) : null; };
export function visitRequestOfAccount(accountId: string): VisitRequest | null {
  for (const p of repo.list(C.product[0], C.product[1], (x) => x.billingAccount?.id === accountId && !!charOf(x, "techOrderId") && x.status !== "cancelled")) {
    const v = visitRequestOf(charOf(p, "techOrderId"));
    if (v) return v;
  }
  return null;
}
function onVisitRequired(ev: any) {
  const body = ev?.event ? Object.values(ev.event)[0] as any : {};
  const ord = String(body?.order_id ?? body?.id ?? "").toUpperCase();
  const p = productByTechOrder(ord);
  if (!p) return;
  const prev = visitRequestOf(ord);
  if (prev?.state === "requested") return;
  const d = body?.diagnosis ?? body?.jeopardyAlert?.[0] ?? {};
  const vr: VisitRequest = { order: ord, product: p.id, account: p.billingAccount.id, visitRequest: String(body?.visit_request ?? body?.jeopardyAlert?.[0]?.id ?? ""), diagnosis: body?.diagnosis ?? null,
    at: ev.eventTime ?? new Date().toISOString(), state: "requested", place: p.place?.[0]?.id ?? body?.place?.id ?? null, spec: String(body?.work_specification?.id ?? WFM.fixSpec) };
  setSetting(vrKey(ord), JSON.stringify(vr));
  journal(vr.account, "ORDER", `OSS: автотест по ${ord} не прошёл 3 раза${d.metric ? ` (${d.metric})` : ""} — нужен визит инсталлятора. CRM предлагает абоненту время визита (TMF646) и сообщает о задержке (TMF681)`, { refType: "Product", refId: p.id });
  notify(vr.account, "order_accepted", `wfm:visit:${vr.visitRequest || ord}`, `Подключение задерживается: автоматическая проверка линии не прошла${d.metric ? ` (${String(d.metric).toLowerCase()})` : ""}. Нужен визит инсталлятора — выберите удобное время в приложении DALACOM.`, { subject: "Нужен визит инсталлятора", priority: "high" });
}
/** the subscriber chose the time in the cabinet: CRM sends the agreed visit (TMF646) to OSS, which orders the work in WFM */
export async function bookFixVisit(accountId: string, body: any) {
  const vr = visitRequestOfAccount(accountId);
  if (!vr || vr.state !== "requested") throw new TmfError(409, "Визит не требуется: OSS не запрашивала выезд по этому подключению", "Conflict", "NO_VISIT_REQUEST");
  const start = body?.validFor?.startDateTime;
  if (!start || Number.isNaN(Date.parse(start))) throw new TmfError(422, "validFor.startDateTime — точное время визита из searchTimeSlot", "Unprocessable Entity", "INVALID_SLOT");
  const r = await post("/api/integration/visit-appointments", { validFor: { startDateTime: new Date(start).toISOString(), ...(body.validFor.endDateTime ? { endDateTime: new Date(body.validFor.endDateTime).toISOString() } : {}) },
    relatedEntity: [{ id: vr.order, "@referredType": "ServiceOrder" }], status: "confirmed" });
  await tx(() => setSetting(vrKey(vr.order), JSON.stringify({ ...vr, state: "scheduled", workOrder: r.work_order_id, start: local(r.start ?? start) })));
  const v = await refreshWorkOrder(String(r.work_order_id));
  await tx(() => journal(accountId, "ORDER", `CRM: абонент выбрал время визита ${local(r.start ?? start)?.slice(0, 16).replace("T", " ")} — OSS заказала наряд ${r.work_order_id} «${v?.spec?.name ?? "Устранение неисправности при подключении"}»${v?.assignment ? `, назначен ${v.assignment.installer_name}` : ""}`, { refType: "WorkOrder", refId: String(r.work_order_id) }));
  return { workOrder: r.work_order_id, start: local(r.start ?? start), installer: v?.assignment ? { id: v.assignment.installer_id, name: v.assignment.installer_name } : null, message: r.message };
}

/* ───── poll: the WFM topic (work orders) and the OSS topic (visit_required) as consumer group «billing-wfm» ───── */
async function feed(topic: string) {
  const j = await get(`/api/bus/${topic}?group=billing-wfm&commit=true&limit=200`);
  return (j.messages ?? j.data?.messages ?? []) as any[];
}
export async function pollWfm() {
  if (!wfmTech()) return;
  try {
    const ids = new Set<string>();
    for (const m of await feed("dalacom.workforce.workorder")) {
      const body = m.event?.event ? Object.values(m.event.event)[0] as any : {};
      const wo = String(body?.work_order ?? (/^WO-/.test(String(body?.id ?? "")) ? body.id : "") ?? "");
      if (wo && (repo.get(WO[0], WO[1], wo) || productByTechOrder(body?.order_id))) ids.add(wo);
    }
    for (const m of await feed("dalacom.service.inventory")) {
      const kind = m.event?.title;
      if (kind === "visit_required") await tx(() => onVisitRequired(m.event));
      const body = m.event?.event ? Object.values(m.event.event)[0] as any : {};
      if (kind === "connect_fix_created" && body?.work_order) ids.add(String(body.work_order));
    }
    // open mirrors are read again every poll: the service check runs on WFM's side between bus events
    for (const w of repo.list(WO[0], WO[1], (x) => OPEN.includes(x.state) && x.workOrderItem?.[0]?.work?.workCharacteristic?.some((c: any) => c.name === "wfmSystem" && c.value === "tech"))) ids.add(w.id);
    for (const id of ids) await refreshWorkOrder(id).catch((e) => { wfmState.lastError = `${id}: ${e.message}`; });
    wfmState.lastPoll = new Date().toISOString();
  } catch (e: any) { wfmState.lastError = e?.message ?? String(e); }
}
export const wfmInfo = () => ({ mode: WFM.mode, url: OSS.techUrl, ...wfmState });
