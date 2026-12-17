/**
 * TMF697 Work Order — the installation job.
 *   created by the product order (TMF622) for each installed subscription: order ref, billing account, place (TMF673),
 *   appointment (TMF646), relatedParty Customer + Installer (TMF669 PartyRole), one workOrderItem with the Work
 *   (workType installation, workforceEmployeeAssignment → the installer, relatedEntity → the TMF637 product);
 *   state acknowledged → inProgress (installer assigned) → completed (installer reports the job done) | cancelled.
 * Completion is the installer's fact; it triggers the activation in OSS (simulator) — with the DALACOM tech-accounting
 * module the same fact comes from its bus (installation_confirmed / activation_succeeded).
 * Installer pay is calculated from completed work orders (TMF736/738/737, revshare.ts).
 * Call inside tx().
 */
import { afterCommit, getSetting, one, seqId, setSetting } from "../db.ts";
import { clock, localDate, localDateTime } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { C, journal, ref } from "./common.ts";
import { addressRef } from "./places.ts";
import { openAttention } from "./attention.ts";
import { ontSerialOf } from "./coverage.ts";
import { AP, appointmentDate, patchAppointment } from "./appointments.ts";
import { customerRef, installerRef, installerView, installers, worksOn } from "./parties.ts";

export const WO = ["TMF697", "/workOrder"] as const;
const OPEN = ["acknowledged", "pending", "held", "inProgress"];

export const workOrders = (pred?: (w: any) => boolean) => repo.list(WO[0], WO[1], pred);
export const productOfWO = (w: any) => w?.workOrderItem?.[0]?.relatedEntity?.find((e: any) => e["@referredType"] === "Product")?.id as string | undefined;
export const installerOfWO = (w: any) => { const a = w?.workOrderItem?.[0]?.work?.workforceEmployeeAssignment ?? []; return (a.find((x: any) => x.state !== "rejected") ?? a[0])?.workforceEmployee?.id as string | undefined; };
export const workOrderOfProduct = (productId: string) => workOrders((w) => productOfWO(w) === productId && w.state !== "cancelled")[0];
/** a mirror of a work order of the WFM of the tech module (WFM_MODE=tech, wfmTech.ts): its state follows WFM, billing does not change it */
export const isTechMirror = (w: any) => !!w?.workOrderItem?.[0]?.work?.workCharacteristic?.some((c: any) => c.name === "wfmSystem" && c.value === "tech");

/** WFM (simplified, Uber-like): active installer with the fewest open jobs, then the best rating;
 *  `exclude` — installers who declined this job; `slotStart` — skip those already booked in the same window */
export function pickInstaller(o: { exclude?: string[]; slotStart?: string } = {}): string {
  const month = clock.today().slice(0, 7);
  const load = (id: string) => workOrders((w) => installerOfWO(w) === id && (OPEN.includes(w.state) || String(w.completionDate ?? "").startsWith(month))).length;
  const busy = (id: string) => !!o.slotStart && workOrders((w) => installerOfWO(w) === id && OPEN.includes(w.state) && w.requestedStartDate === o.slotStart).length > 0;
  const day = (o.slotStart ?? clock.today()).slice(0, 10);
  const list = installers().filter((i) => worksOn(i, day) && !(o.exclude ?? []).includes(i.id) && !busy(i.id)).sort((a, b) => load(a.id) - load(b.id) || b.rating - a.rating || a.id.localeCompare(b.id));
  if (!list.length) throw new TmfError(422, "Нет свободного инсталлятора в это окно: все заняты или не на смене (TMF669 PartyRole Installer)", "Unprocessable Entity", "NO_INSTALLER");
  return list[0].id;
}

function assignment(installerId: string, state: string, appointment?: any) {
  const i = installerView(installerId)!;
  return [{ id: "1", description: `Инсталлятор ${i.name}`, skillType: "GPON installation", state,
    workforceEmployee: { id: installerId, href: installerRef(installerId).href, name: i.name, "@referredType": "PartyRole" },
    ...(appointment?.validFor ? { timeSlot: [{ validFor: appointment.validFor }] } : {}) }];
}

/** installer progress in the field, kept as TMF697 Work.workCharacteristic "fieldStage" + Work.percentageComplete */
export const WO_STAGES = ["assigned", "accepted", "enRoute", "onSite", "done"];
const STAGE_PCT: Record<string, number> = { assigned: 0, accepted: 20, enRoute: 45, onSite: 75, done: 100 };
const STAGE_TEXT: Record<string, string> = { assigned: "Заявка назначена инсталлятору", accepted: "Инсталлятор принял заявку", enRoute: "Инсталлятор выехал к абоненту", onSite: "Инсталлятор на месте", done: "ONT установлен, сигнал в норме" };
const workOf = (w: any) => w?.workOrderItem?.[0]?.work;
export function stageOf(w: any): string {
  if (w?.state === "completed") return "done";
  return workOf(w)?.workCharacteristic?.find((c: any) => c.name === "fieldStage")?.value ?? "assigned";
}
/** installers who declined this job: their assignments stay in the work order with state "rejected" and the reason */
export const rejectedOf = (w: any) => (workOf(w)?.workforceEmployeeAssignment ?? []).filter((x: any) => x.state === "rejected");
const withWork = (w: any, fn: (work: any) => any) => ({ ...w, workOrderItem: (w.workOrderItem ?? []).map((it: any, i: number) => (i === 0 ? { ...it, work: fn(it.work ?? {}) } : it)) });
const stageChars = (work: any, stage: string) => [...(work.workCharacteristic ?? []).filter((c: any) => c.name !== "fieldStage"), { name: "fieldStage", value: stage, valueType: "string" }];

/** the installer reports a step from his app: accepted → enRoute → onSite (done = PATCH state completed) */
export function setFieldStage(woId: string, installerId: string, stage: string) {
  const w = repo.get(WO[0], WO[1], woId);
  if (!w) throw new TmfError(404, `Наряд ${woId} не найден`, "Not Found", "NOT_FOUND");
  if (!OPEN.includes(w.state)) throw new TmfError(409, `Наряд ${woId} уже ${w.state}`, "Conflict", "WORK_ORDER_CLOSED");
  if (installerOfWO(w) !== installerId) throw new TmfError(409, `Наряд ${woId} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
  if (!["accepted", "enRoute", "onSite"].includes(stage)) throw new TmfError(422, `Шаг ${stage}: accepted | enRoute | onSite`, "Unprocessable Entity", "INVALID_STAGE");
  const now = clock.nowUtc();
  repo.upsert(WO[0], WO[1], { ...withWork(w, (work) => ({ ...work, workCharacteristic: stageChars(work, stage), percentageComplete: STAGE_PCT[stage],
    workforceEmployeeAssignment: (work.workforceEmployeeAssignment ?? []).map((x: any) => (x.state === "rejected" ? x : { ...x, state: stage === "accepted" ? "acknowledged" : "inProgress" })) })),
    ...(stage === "onSite" && !w.startDate ? { startDate: now } : {}), note: { author: installerId, date: now, text: STAGE_TEXT[stage] } });
  journal(w.billingAccount?.id ?? null, "ORDER", `Наряд ${woId}: ${STAGE_TEXT[stage].toLowerCase()} (${installerView(installerId)?.name})`, { refType: "WorkOrder", refId: woId });
  return { workOrder: woId, stage };
}

export const DECLINE_REASONS: Record<string, string> = { sick: "заболел", car: "сломалась машина", delayed: "задерживается на другом объекте", family: "семейные обстоятельства", other: "другая причина" };

/** the installer cannot come: his assignment becomes "rejected" with the reason, WFM picks another free installer at once */
export function declineWO(woId: string, installerId: string, reasonCode: string, comment?: string) {
  const w = repo.get(WO[0], WO[1], woId);
  if (!w) throw new TmfError(404, `Наряд ${woId} не найден`, "Not Found", "NOT_FOUND");
  if (!OPEN.includes(w.state)) throw new TmfError(409, `Наряд ${woId} уже ${w.state}`, "Conflict", "WORK_ORDER_CLOSED");
  if (installerOfWO(w) !== installerId) throw new TmfError(409, `Наряд ${woId} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
  const reason = [DECLINE_REASONS[reasonCode] ?? DECLINE_REASONS.other, comment?.trim()].filter(Boolean).join(": ");
  const declined = [...rejectedOf(w).map((x: any) => x.workforceEmployee?.id), installerId];
  const next = pickInstaller({ exclude: declined, slotStart: w.requestedStartDate });
  const from = installerView(installerId)!, to = installerView(next)!;
  const apt = w.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], w.appointment.id) : undefined;
  const now = clock.nowUtc();
  const doc = { ...withWork(w, (work) => {
    const prev = (work.workforceEmployeeAssignment ?? []).map((x: any) => (x.workforceEmployee?.id === installerId && x.state !== "rejected" ? { ...x, state: "rejected", description: `${from.name}: не сможет приехать — ${reason}` } : x));
    const add = assignment(next, "inProgress", apt).map((x) => ({ ...x, id: String(prev.length + 1) }));
    return { ...work, workforceEmployeeAssignment: [...prev, ...add], workCharacteristic: stageChars({ ...work, workCharacteristic: (work.workCharacteristic ?? []).filter((c: any) => !["checklist", "serviceTest"].includes(c.name)) }, "assigned"), percentageComplete: 0 };
  }), relatedParty: [...(w.relatedParty ?? []).filter((p: any) => p.role !== "Installer"), installerRef(next)],
    note: { author: "WFM", date: now, text: `${from.name} не сможет приехать (${reason}). Назначен ${to.name}, рейтинг ${to.rating}` } };
  repo.upsert(WO[0], WO[1], doc);
  if (apt) patchAppointment(apt.id, { relatedParty: [...(apt.relatedParty ?? []).filter((p: any) => p.role !== "Installer"), installerRef(next)] });
  const acc = w.billingAccount?.id ?? null;
  journal(acc, "ORDER", `Наряд ${woId}: ${from.name} отказался (${reason}); WFM назначил ${to.name} (${next}), время визита прежнее`, { refType: "WorkOrder", refId: woId });
  return { workOrder: woId, from: { id: installerId, name: from.name }, to: { id: next, name: to.name, rating: to.rating, phone: to.phone }, reason, account: acc };
}

/** create the installation work order for a product of a product order */
export function createInstallationWO(o: { product: any; orderId?: string; orderItemId?: string; accountId: string; customerId: string; addressId?: string; appointmentId?: string; installerId?: string; techOrderId?: string }) {
  const id = seqId("WO");
  const apt = o.appointmentId ? repo.get(AP.appointment[0], AP.appointment[1], o.appointmentId) : undefined;
  const installer = o.installerId ?? pickInstaller({ slotStart: apt?.validFor?.startDateTime });
  const state = "inProgress";
  const place = o.addressId ? (({ role, ...r }) => r)(addressRef(o.addressId)) : undefined;
  const doc = {
    id, category: "installation", description: `Монтаж ONT и подключение «${o.product.name}»`, state, stateChangeDate: clock.nowUtc(),
    requestedStartDate: apt?.validFor?.startDateTime ?? (() => { const d = o.product.productCharacteristic?.find((c: any) => c.name === "requestedStartDate")?.value; return d ? localDateTime(d) : undefined; })(),
    ...(o.techOrderId ? { externalId: o.techOrderId } : {}),
    ...(o.orderId ? { order: [{ ...ref(C.order, o.orderId), "@referredType": "ProductOrder" }] } : {}),
    billingAccount: ref(C.account, o.accountId, o.accountId, "BillingAccount"),
    ...(place ? { place } : {}),
    ...(apt ? { appointment: { id: apt.id, href: apt.href, "@referredType": "Appointment" } } : {}),
    relatedParty: [customerRef(o.customerId), installerRef(installer)],
    workOrderItem: [{
      id: "1", action: "add", state,
      ...(o.orderId ? { orderItem: [{ id: o.orderItemId ?? "1", name: `${o.orderId} / позиция ${o.orderItemId ?? "1"}`, "@referredType": "ProductOrderItem" }] } : {}),
      relatedEntity: [{ id: o.product.id, href: o.product.href, name: o.product.name, role: "installedProduct", "@referredType": "Product" }],
      work: {
        name: "Монтаж ONT и подключение GPON", workType: "installation", state,
        ...(apt ? { appointment: { id: apt.id, href: apt.href, "@referredType": "Appointment" }, deliveryTimeSlot: apt.validFor } : {}),
        ...(place ? { place: [addressRef(o.addressId!)] } : {}),
        workforceEmployeeAssignment: assignment(installer, "inProgress", apt),
        "@type": "Work",
      },
    }],
    "@type": "WorkOrder",
  };
  repo.upsert(WO[0], WO[1], doc);
  if (apt) patchAppointment(apt.id, { status: "confirmed", relatedParty: [...(apt.relatedParty ?? []).filter((p: any) => p.role !== "Installer"), installerRef(installer)],
    relatedEntity: [...(apt.relatedEntity ?? []), ...(o.orderId ? [{ ...ref(C.order, o.orderId), role: "productOrder", "@referredType": "ProductOrder" }] : []), { id, href: repo.get(WO[0], WO[1], id).href, role: "workOrder", "@referredType": "WorkOrder" }] });
  const i = installerView(installer)!;
  journal(o.accountId, "ORDER", `Наряд ${id} (TMF697): монтаж «${o.product.name}»${apt ? `, визит ${appointmentDate(apt)} ${apt.validFor.startDateTime.slice(11, 16)}–${apt.validFor.endDateTime.slice(11, 16)}` : ""}. Назначен инсталлятор ${i.name} (${installer}, рейтинг ${i.rating})`, { refType: "WorkOrder", refId: id });
  return id;
}

/** move the work order to completed (installer's fact). Returns the product to activate. */
export function completeWO(w: any, when = clock.nowUtc()) {
  const items = (w.workOrderItem ?? []).map((it: any) => ({ ...it, state: "completed",
    work: it.work ? { ...it.work, state: "completed", completionDate: when, percentageComplete: 100, workCharacteristic: stageChars(it.work, "done"),
      workforceEmployeeAssignment: (it.work.workforceEmployeeAssignment ?? []).map((x: any) => (x.state === "rejected" ? x : { ...x, state: "completed" })) } : it.work }));
  const next = { ...w, state: "completed", completionDate: when, stateChangeDate: when, workOrderItem: items };
  if (w.appointment?.id) patchAppointment(w.appointment.id, { status: "completed" });
  return next;
}

/** the installation of a product is confirmed by OSS activation: close its work order if still open (no truck-roll lines have none) */
export function closeWOOnActivation(productId: string, activationDate: string) {
  const w = workOrderOfProduct(productId);
  if (!w || !OPEN.includes(w.state) || isTechMirror(w)) return;   // a WFM work order is closed by the installer in WFM («Выполнено» after the test)
  const when = `${activationDate}T${clock.nowIso().slice(11)}`;
  repo.upsert(WO[0], WO[1], completeWO(w, when));
  journal(w.billingAccount?.id ?? null, "ORDER", `Наряд ${w.id} закрыт: активация подтверждена OSS ${activationDate}`, { refType: "WorkOrder", refId: w.id });
}

export function cancelWO(w: any, reason: string) {
  if (!w || !OPEN.includes(w.state)) return;
  repo.upsert(WO[0], WO[1], { ...w, state: "cancelled", cancellationDate: clock.nowUtc(), cancellationReason: reason, stateChangeDate: clock.nowUtc(),
    workOrderItem: (w.workOrderItem ?? []).map((it: any) => ({ ...it, state: "cancelled", work: it.work ? { ...it.work, state: "cancelled" } : it.work })) });
  if (w.appointment?.id) patchAppointment(w.appointment.id, { status: "cancelled" });
}

/** reassign (tech-accounting tells which installer got the ONT) */
export function assignInstaller(w: any, installerId: string) {
  if (!installerView(installerId) || installerOfWO(w) === installerId) return;
  const apt = w.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], w.appointment.id) : undefined;
  repo.upsert(WO[0], WO[1], { ...w, relatedParty: [...(w.relatedParty ?? []).filter((p: any) => p.role !== "Installer"), installerRef(installerId)],
    workOrderItem: w.workOrderItem.map((it: any) => ({ ...it, work: { ...it.work, workforceEmployeeAssignment: assignment(installerId, it.work?.state ?? "inProgress", apt) } })) });
}

/** TMF697 hooks: the installer (or WFM) reports the job; activation follows */
export function registerWorkOrderHooks(activate: (productId: string, date: string) => Promise<void>) {
  repo.on(WO[0], WO[1], "beforePatch", (next, ctx) => {
    const prev = ctx.prev;
    if (ctx.patch?.state === undefined) return;
    const to = String(ctx.patch.state);
    if (to === prev.state && OPEN.includes(prev.state)) return;
    if (!OPEN.includes(prev.state)) throw new TmfError(409, `Наряд ${prev.id} уже в состоянии ${prev.state}`, "Conflict", "WORK_ORDER_CLOSED");
    if (to === "completed") Object.assign(next, completeWO({ ...prev, ...next, state: prev.state }));
    else if (to === "cancelled") throw new TmfError(422, "Отмена наряда — POST /cancelWorkOrder", "Unprocessable Entity", "USE_CANCEL_WORK_ORDER");
    else if (!["inProgress", "held", "pending", "failed"].includes(to)) throw new TmfError(422, `Недопустимое состояние ${to}`, "Unprocessable Entity", "INVALID_STATE");
  });
  repo.on(WO[0], WO[1], "afterPatch", (doc, ctx) => {
    if (ctx.patch?.state !== "completed") return;
    const pid = productOfWO(doc);
    const date = localDate(new Date(doc.completionDate ?? clock.nowUtc()));
    journal(doc.billingAccount?.id ?? null, "ORDER", `Наряд ${doc.id} выполнен инсталлятором ${installerOfWO(doc)}: ONT установлен, передано в OSS на активацию`, { refType: "WorkOrder", refId: doc.id });
    if (pid) afterCommit(() => { void activate(pid, date); });
  });
  repo.on("TMF697", "/cancelWorkOrder", "beforeCreate", (doc) => {
    const w = repo.get(WO[0], WO[1], String(doc.workOrder?.id ?? ""));
    if (!w) throw new TmfError(422, `Наряд ${doc.workOrder?.id} не найден`, "Unprocessable Entity", "WORK_ORDER_NOT_FOUND");
    doc.id = seqId("CWO");
    if (!OPEN.includes(w.state)) { doc.state = "terminatedWithError"; return; }
    cancelWO(w, String(doc.cancellationReason ?? "отмена"));
    Object.assign(doc, { state: "done", effectiveCancellationDate: clock.nowUtc(), workOrder: { id: w.id, href: w.href, "@referredType": "WorkOrder" } });
  });
}


/* ───── «Подтверждение системы» of an installation (handoff OSS/WFM 08.12, change 3; TMF653 ServiceTest) ─────
 * The work order is done only when OSS confirms «услуга работает». The checks and their norms are those of the brief:
 * ONT registered on the OLT; optical level −27…−8 dBm; speed ≥ 90 % of the tariff. The result is the OSS activation
 * command of the product (oss_event, action activate): its state, attempts, the OSS answer.
 *  - channel tech / tmf: the confirmation of the DALACOM tech module (it runs the test itself, up to 3 attempts) — shown as it came;
 *  - channel simulator (demo): no network, so the measured values are produced by the simulator here and marked as such. */
export const TEST_NORMS = { rxMinDbm: -27, rxMaxDbm: -8, speedPct: 90 };
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
export function serviceTestOf(productId: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  if (!p) return null;
  const w = workOrderOfProduct(productId);
  const e = one<any>("SELECT * FROM oss_event WHERE product_id=? AND action='activate' AND command='activate' ORDER BY created DESC, id DESC LIMIT 1", productId);
  const source = e?.channel ?? null;
  const sourceLabel = source === "tech" ? "техучёт DALACOM (OSS)" : source === "tmf" ? "OSS DALACOM (TMF641/TMF638)" : source === "simulator" ? "симулятор OSS (демо)" : null;
  const speed = Number(/^BB-(\d+)$/.exec(String(p.productCharacteristic?.find((c: any) => c.name === "bandwidthProfile")?.value ?? ""))?.[1] ?? NaN);
  const base = { workOrder: w?.id ?? null, workOrderState: w?.state ?? null, command: e?.id ?? null, source, sourceLabel, attempts: Number(e?.attempts ?? 0), norms: TEST_NORMS };
  if (!e) return { ...base, state: w && w.state !== "completed" ? "waiting" : "none", title: w && w.state !== "completed" ? "Ждёт монтажа" : "Команды активации нет", checks: [] };
  if (e.status === "confirmed") {
    const checks: { name: string; value: string; norm: string; ok: boolean }[] = [];
    let generated = false;
    if (source === "simulator") {
      generated = true;
      const h = hash(productId);
      const rx = -(14 + (h % 90) / 10);                                     // −14,0 … −22,9 dBm: inside the norm
      checks.push({ name: "ONT зарегистрирован на OLT", value: "да", norm: "ONT в сети", ok: true });
      checks.push({ name: "Оптический уровень Rx", value: `${rx.toFixed(1).replace(".", ",").replace("-", "−")} дБм`, norm: `${String(TEST_NORMS.rxMinDbm).replace("-", "−")}…${String(TEST_NORMS.rxMaxDbm).replace("-", "−")} дБм`, ok: rx >= TEST_NORMS.rxMinDbm && rx <= TEST_NORMS.rxMaxDbm });
      if (Number.isFinite(speed)) { const pct = 92 + (h >> 7) % 8; checks.push({ name: "Скорость", value: `${Math.round(speed * pct / 100)} из ${speed} Мбит/с (${pct} %)`, norm: `не ниже ${TEST_NORMS.speedPct} % тарифа`, ok: pct >= TEST_NORMS.speedPct }); }
    } else checks.push({ name: "Услуга работает", value: "подтверждено OSS", norm: "ONT в сети, оптика и скорость в норме", ok: true });
    return { ...base, state: "passed", title: "Система подтвердила: услуга работает", at: e.confirmed, response: e.oss_response, checks, generated };
  }
  if (e.status === "failed") return { ...base, state: "failed", title: "Проверка не прошла", error: e.last_error, checks: [] };
  return { ...base, state: w && w.state !== "completed" ? "waiting" : "checking", title: w && w.state !== "completed" ? "Ждёт монтажа" : "Идёт проверка услуги", error: e.last_error ?? null, nextAttempt: e.next_attempt ?? null, checks: [] };
}


/* ───── the visit on site (prompt «демо-стенд», step 3; handoff OSS/WFM 08.12, change 3) ─────
 * onSite → the checklist (6 marks by the installer; the 7th «Система подтвердила: услуга работает» is set by the system) →
 * «Монтаж готов — проверить услугу»: the service test (TMF653 ServiceTest, up to 3 attempts) → passed → «Выполнено» closes the
 * work order → OSS switches the line on → billing starts. The installer cannot close the job before the test has passed.
 * Simulator channel: the test is simulated here; the demo switch «проверка не пройдёт» (default on, as in the prompt) makes the
 * first round fail 3 times with a diagnosis; «Исправил — повторить тест» runs a new round, which passes.
 * Tech / TMF channel: the DALACOM tech module tests the line itself when the job is closed — the installer app shows that. */
// 14.12 (решение пользователя): QR порта и подпись убраны во всех версиях — порт из брони, монтаж подтверждает абонент SMS-кодом
export const CHECKLIST: [string, string][] = [["ontQr", "Скан QR модема (ONT)"], ["photoBefore", "Фото до монтажа"],
  ["photoAfter", "Фото после монтажа"], ["materials", "Материалы списаны"], ["customerSms", "Абонент подтвердил монтаж SMS-кодом"]];
/** пункты, которые ставит сама система, а не инсталлятор */
export const SYSTEM_ITEMS = ["customerSms"];
export const SYSTEM_CHECK = "Система подтвердила: услуга работает";
const ATTEMPT_MS = 1500, MAX_ATTEMPTS = 3;
const charV = (w: any, name: string) => workOf(w)?.workCharacteristic?.find((c: any) => c.name === name)?.value;
const setChar = (w: any, name: string, value: any, valueType: string) => withWork(w, (work) => ({ ...work,
  workCharacteristic: [...(work.workCharacteristic ?? []).filter((c: any) => c.name !== name), { name, value, valueType }] }));
export const checklistOf = (w: any): string[] => (Array.isArray(charV(w, "checklist")) ? charV(w, "checklist") : []);
/** demo switch of the presenter: the first test round fails (stored, survives a restart) */
export const testFailsFirst = () => (getSetting("demo_test_fails") ?? "1") === "1";
export const setTestFailsFirst = (on: boolean) => setSetting("demo_test_fails", on ? "1" : "0");

function mine(woId: string, installerId: string) {
  const w = repo.get(WO[0], WO[1], woId);
  if (!w) throw new TmfError(404, `Наряд ${woId} не найден`, "Not Found", "NOT_FOUND");
  if (!OPEN.includes(w.state)) throw new TmfError(409, `Наряд ${woId} уже ${w.state}`, "Conflict", "WORK_ORDER_CLOSED");
  if (installerOfWO(w) !== installerId) throw new TmfError(409, `Наряд ${woId} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
  return w;
}

/** the installer marks one point of the checklist (on site only) */
export function markChecklist(woId: string, installerId: string, item: string, done = true) {
  const w = mine(woId, installerId);
  if (stageOf(w) !== "onSite") throw new TmfError(409, "Чек-лист заполняется на месте: сначала «На месте»", "Conflict", "NOT_ON_SITE");
  if (SYSTEM_ITEMS.includes(item)) throw new TmfError(403, "Монтаж подтверждается только SMS-кодом абонента: «Отправить SMS-код»", "Forbidden", "USE_SMS_CODE");
  if (!CHECKLIST.some(([k]) => k === item)) throw new TmfError(422, `Пункт ${item}: ${CHECKLIST.map(([k]) => k).join(" | ")}`, "Unprocessable Entity", "INVALID_ITEM");
  if (testView(w)?.state === "running" || testView(w)?.state === "passed") throw new TmfError(409, "Проверка услуги уже идёт", "Conflict", "TEST_STARTED");
  const list = checklistOf(w).filter((k) => k !== item).concat(done ? [item] : []);
  let next = setChar(w, "checklist", CHECKLIST.map(([k]) => k).filter((k) => list.includes(k)), "array");
  // the QR of the ONT: its serial (demo rule of the preinstalled ONTs: DLCM + the house number) goes to the job, then to the product
  if (item === "ontQr") next = setChar(next, "ontSerial", done && w.place?.id ? ontSerialOf(w.place.id) : null, "string");
  repo.upsert(WO[0], WO[1], next);
  return { workOrder: woId, checklist: list };
}

/** own WFM: the code was right — the system marks «Абонент подтвердил монтаж SMS-кодом» (the code itself is not stored on the job) */
export function markCustomerSms(woId: string, installerId: string) {
  const w = mine(woId, installerId);
  const list = [...new Set([...checklistOf(w), "customerSms"])];
  repo.upsert(WO[0], WO[1], setChar(w, "checklist", CHECKLIST.map(([k]) => k).filter((k) => list.includes(k)), "array"));
}
/** own WFM: what is still missing before the code can be sent (everything but the SMS itself) */
export function ownMissingForCode(woId: string, installerId: string) {
  const w = mine(woId, installerId);
  if (stageOf(w) !== "onSite") throw new TmfError(409, "Код — на месте, после монтажа", "Conflict", "NOT_ON_SITE");
  return { w, missing: CHECKLIST.filter(([k]) => !SYSTEM_ITEMS.includes(k) && !checklistOf(w).includes(k)).map(([, n]) => n), confirmed: checklistOf(w).includes("customerSms") };
}

/** «Не могу исправить» (handoff2: WFM brief §1 p.5, OSS brief §10): the cause is on the network side — the job goes held
 *  («ждёт сети»), the order stays in work (no service, no charges, the ONT stays reserved), the operator of the control centre
 *  gets it in «Требует внимания». The installer stays on the job; «Выполнено» stays closed. */
export function cantFixWO(woId: string, installerId: string, reason: string) {
  const w = mine(woId, installerId);
  if (testView(w)?.state !== "failed") throw new TmfError(409, "«Не могу исправить» — после того как 3 попытки проверки не прошли", "Conflict", "TEST_NOT_FAILED");
  const why = String(reason ?? "").trim();
  if (!why) throw new TmfError(422, "Укажите причину", "Unprocessable Entity", "REASON_REQUIRED");
  const now = clock.nowUtc();
  repo.upsert(WO[0], WO[1], { ...w, state: "held", stateChangeDate: now, note: { author: installerId, date: now, text: `Не могу исправить: ${why}. Ждёт сети — разбирает оператор центра управления` } });
  const att = openAttention(w.billingAccount?.id ?? null, "INSTALL_CANNOT_FIX", woId, `Наряд ${woId}, ${w.place?.name ?? ""}: ${why}`);
  journal(w.billingAccount?.id ?? null, "ORDER", `Наряд ${woId}: инсталлятор — «Не могу исправить» (${why}); работа на паузе «ждёт сети», разбирает оператор центра управления (${att})`, { refType: "WorkOrder", refId: woId });
  return { workOrder: woId, state: "held", reason: why, attention: att };
}

/** «Выполнено»: the ONT scanned on site is written on the TMF637 product (its Wi-Fi is then managed in the app) */
export function attachOnt(w: any) {
  const serial = charV(w, "ontSerial"), pid = productOfWO(w);
  const p = pid ? repo.get(C.product[0], C.product[1], pid) : undefined;
  if (!serial || !p) return;
  repo.upsert(C.product[0], C.product[1], { ...p, productCharacteristic: [...(p.productCharacteristic ?? []).filter((c: any) => c.name !== "ontSerial"), { name: "ontSerial", value: serial, valueType: "string" }] });
}

/** the channel the line is switched on by: the simulator tests here, the tech module / OSS tests by itself */
function channelOf(w: any) {
  const pid = productOfWO(w);
  return one<any>("SELECT channel FROM oss_event WHERE product_id=? AND action='activate' AND command='activate' ORDER BY created DESC, id DESC LIMIT 1", pid ?? "")?.channel ?? "simulator";
}

/** «Монтаж готов — проверить услугу» / «Исправил — повторить тест»: a new test round */
export function startServiceTest(woId: string, installerId: string) {
  const w = mine(woId, installerId);
  if (stageOf(w) !== "onSite") throw new TmfError(409, "Проверка — после «На месте»", "Conflict", "NOT_ON_SITE");
  const left = CHECKLIST.filter(([k]) => !checklistOf(w).includes(k));
  if (left.length) throw new TmfError(409, `Чек-лист не заполнен: ${left.map(([, n]) => n).join(", ")}`, "Conflict", "CHECKLIST_INCOMPLETE");
  const cur = testView(w);
  if (cur?.state === "running") throw new TmfError(409, "Проверка уже идёт", "Conflict", "TEST_RUNNING");
  if (cur?.state === "passed") return { workOrder: woId, test: cur };
  const round = Number(charV(w, "serviceTest")?.round ?? 0) + 1;
  const channel = channelOf(w);
  const outcome = channel !== "simulator" ? "oss" : round === 1 && testFailsFirst() ? "fail" : "pass";
  const next = setChar(w, "serviceTest", { round, startedAt: new Date().toISOString(), outcome, channel }, "object");
  repo.upsert(WO[0], WO[1], { ...next, note: { author: installerId, date: clock.nowUtc(), text: round === 1 ? "Монтаж готов — запрошена проверка услуги" : `Исправил — повторная проверка услуги (раунд ${round})` } });
  journal(w.billingAccount?.id ?? null, "ORDER", `Наряд ${woId}: ${round === 1 ? "монтаж готов, система проверяет услугу" : `повторная проверка услуги, раунд ${round}`} (TMF653, до ${MAX_ATTEMPTS} попыток)`, { refType: "WorkOrder", refId: woId });
  return { workOrder: woId, test: testView(repo.get(WO[0], WO[1], woId)) };
}

/** the test as the installer sees it now: attempts appear one by one (the simulated network answers in ~1,5 s each) */
export function testView(w: any) {
  const t = charV(w, "serviceTest");
  if (!t) return null;
  const pid = productOfWO(w);
  const p = pid ? repo.get(C.product[0], C.product[1], pid) : undefined;
  const speed = Number(/^BB-(\d+)$/.exec(String(p?.productCharacteristic?.find((c: any) => c.name === "bandwidthProfile")?.value ?? ""))?.[1] ?? NaN);
  const norm = `${String(TEST_NORMS.rxMinDbm).replace("-", "−")}…${String(TEST_NORMS.rxMaxDbm).replace("-", "−")} дБм`;
  const base = { round: t.round, channel: t.channel, maxAttempts: MAX_ATTEMPTS, norms: TEST_NORMS };
  // WFM of the tech module (WFM_MODE=tech): the check runs in OSS after «Монтаж готов», WFM keeps its course in the work —
  // attempt N of 3, «услуга работает» or the diagnosis (metric, value and norm, cause, what to check) — shown as it came
  if (t.outcome === "wfm") {
    const c = t.check ?? null, ok = t.ok ?? null;
    if (ok) return { ...base, state: "passed", attempts: Number(c?.attempt ?? 1), wfm: true, title: "Услуга работает — можно уходить", checks: ok.measures ? [{ name: "OSS", value: String(ok.measures), norm: "услуга работает", ok: true }] : [] };
    if (c?.state === "fail" || c?.state === "cant_fix") {
      const d = c.diagnosis ?? {};
      return { ...base, state: "failed", attempts: Number(c.attempt ?? MAX_ATTEMPTS), failedAttempts: Number(c.attempt ?? MAX_ATTEMPTS), wfm: true, title: `Требуется устранить неисправность · ${c.attempt ?? MAX_ATTEMPTS} попытки проверки не прошли`,
        diagnosis: { broken: d.metric ? `${d.metric}: ${d.value ?? "—"}, норма ${d.norm ?? "—"}` : "OSS не подтвердила услугу", cause: d.cause ?? "—", check: d.check ?? "—" }, checks: [] };
    }
    const n = Number(c?.attempt ?? 1);
    return { ...base, state: "running", attempts: n, failedAttempts: n - 1, wfm: true, title: `Система проверяет услугу · попытка ${n} из ${MAX_ATTEMPTS}` };
  }
  // tech / TMF channel (handoff2, WFM brief §1 «Подтверждение системы перед уходом»): «Выполнено» opens only after the OSS event
  // «услуга работает» — the activation command of the product confirmed; a failure of OSS is shown as it came
  if (t.outcome === "oss") {
    const e = pid ? one<any>("SELECT status, attempts, last_error, oss_response FROM oss_event WHERE product_id=? AND action='activate' AND command='activate' ORDER BY created DESC, id DESC LIMIT 1", pid) : null;
    if (e?.status === "confirmed") return { ...base, state: "passed", attempts: Number(e.attempts ?? 1), oss: true, title: "Услуга работает — можно уходить", checks: [{ name: "OSS", value: String(e.oss_response ?? "услуга работает"), norm: "услуга active", ok: true }] };
    if (e?.status === "failed") return { ...base, state: "failed", attempts: Number(e.attempts ?? 0), failedAttempts: Number(e.attempts ?? 0), oss: true, title: `Требуется устранить неисправность · ${e.attempts ?? 0} попытки проверки не прошли`,
      diagnosis: { broken: String(e.last_error ?? "OSS не подтвердила услугу"), cause: "по ответу OSS", check: "по диагностике OSS" }, checks: [] };
    return { ...base, state: "running", attempts: Math.max(1, Number(e?.attempts ?? 0) + 1), failedAttempts: Number(e?.attempts ?? 0), oss: true, title: "Система проверяет услугу (OSS)" };
  }
  const el = Date.now() - Date.parse(t.startedAt);
  if (t.outcome === "fail") {
    const n = Math.min(MAX_ATTEMPTS, Math.floor(el / ATTEMPT_MS) + 1);
    if (el < MAX_ATTEMPTS * ATTEMPT_MS) return { ...base, state: "running", attempts: n, failedAttempts: n - 1, title: `Система проверяет услугу · попытка ${n} из ${MAX_ATTEMPTS}` };
    return { ...base, state: "failed", attempts: MAX_ATTEMPTS, failedAttempts: MAX_ATTEMPTS, title: `Требуется устранить неисправность · ${MAX_ATTEMPTS} попытки проверки не прошли`, generated: true,
      diagnosis: { broken: `Оптический уровень ниже −27 дБм: на ONT −29,4 дБм, норма ${norm}`, cause: "Грязный или повреждённый коннектор, перегиб или обрыв дропа", check: "Коннекторы на ОРК и в розетке, дроп-кабель, при необходимости замена патч-корда" },
      checks: [{ name: "Оптический уровень Rx", value: "−29,4 дБм", norm, ok: false }] };
  }
  if (el < ATTEMPT_MS) return { ...base, state: "running", attempts: 1, failedAttempts: 0, title: `Система проверяет услугу · попытка 1 из ${MAX_ATTEMPTS}` };
  const got = Number.isFinite(speed) ? Math.round(speed * 0.98) : null;
  return { ...base, state: "passed", attempts: 1, title: "Услуга работает — можно уходить", generated: true,
    checks: [{ name: "ONT зарегистрирован на OLT", value: "да", norm: "ONT в сети", ok: true }, { name: "Оптический уровень Rx", value: "−21,6 дБм", norm, ok: true },
      ...(got ? [{ name: "Скорость", value: `${got} Мбит/с`, norm: `не ниже ${TEST_NORMS.speedPct} % тарифа`, ok: true }] : [])] };
}
