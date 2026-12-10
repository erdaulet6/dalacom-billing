/**
 * Installer pay on TM Forum Revenue Sharing (Open API v5, the only published version):
 *   TMF736 PartyRevSharingAlgorithm — the rates: installation (5 000 ₸ per completed GPON installation work order),
 *                                     bonus (1 000 ₸ when the job is completed on the appointment day), partner fee (500 ₸)
 *                                     — values in actionVariable, the triggering fact in conditionVariable;
 *   TMF738 PartyRevSharingModel     — "Вознаграждение инсталляторам GPON": one partyRevSharingModelItem per installer
 *                                     (TMF669 PartyRole + TMF666 SettlementAccount), involvement → GPON offerings → algorithms;
 *   TMF737 PartyRevSharingReport    — the payout register of a period: one partyRevSharingReportItem per installer with
 *                                     sharingReportItemIDetail per completed work order (TMF697), money, status draft → approved → paid.
 * Assumption (documented): TM Forum designs Revenue Sharing for partners; staff installers are paid by the same model
 * (for payroll TM Forum points to ERP, outside the Open API).
 * Call inside tx().
 */
import { actor, requirePermission } from "../actor.ts";
import { clock, isPeriod, localDate, periodEnd, periodStart, tzOffset } from "../clock.ts";
import { all, seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { fmt } from "../money.ts";
import { C, journal, ref } from "./common.ts";
import { createInstaller, installerView, installers, P } from "./parties.ts";

/** the installer crew (TMF669 PartyRole "Installer"), same ids and names as in the tech-accounting module */
export const CREW: { id: string; name: string; phone: string; kind: "staff" | "partner"; rating: number }[] = [
  { id: "INST-01", name: "Тимур Сапаров", phone: "+7 700 000 00 01", kind: "staff", rating: 4.9 },
  { id: "INST-02", name: "Данияр Ахметов", phone: "+7 700 000 00 02", kind: "staff", rating: 4.8 },
  { id: "INST-03", name: "Арман Нурланов", phone: "+7 700 000 00 03", kind: "staff", rating: 4.8 },
  { id: "INST-04", name: "Ержан Жумабеков", phone: "+7 700 000 00 04", kind: "staff", rating: 4.7 },
  { id: "INST-05", name: "Мади Оспанов", phone: "+7 700 000 00 05", kind: "staff", rating: 4.6 },
  { id: "INST-06", name: "Санжар Касенов", phone: "+7 700 000 00 06", kind: "staff", rating: 4.6 },
  { id: "INST-P01", name: "ИП «Жылдам Монтаж»", phone: "+7 700 000 00 11", kind: "partner", rating: 4.7 },
];
/** existing databases pick up installers added later (and their item in the TMF738 model); call inside tx() */
export function ensureCrew(): string[] {
  if (!installerView("INST-01") || !repo.get(RS.model[0], RS.model[1], MODEL_ID)) return [];
  const added = CREW.filter((c) => !installerView(c.id)).map((c) => createInstaller(c, { silent: true }));
  if (added.length) syncModel();
  return added;
}
import { AP, appointmentDate } from "./appointments.ts";
import { installerOfWO, productOfWO, workOrders } from "./workorders.ts";

export const RS = { algorithm: ["TMF736", "/partyRevSharingAlgorithm"], model: ["TMF738", "/partyRevSharingModel"], report: ["TMF737", "/partyRevSharingReport"] } as const;
export const MODEL_ID = "RSM-GPON-INSTALLERS";
const ALG = { install: "RSA-GPON-INSTALL", bonus: "RSA-GPON-ON-TIME", partner: "RSA-GPON-PARTNER" };
const KZT = (v: number) => ({ unit: "KZT", value: v });
const algRef = (id: string) => { const a = repo.get(RS.algorithm[0], RS.algorithm[1], id); return { id, href: a?.href, name: a?.name, "@type": "PartyRevSharingAlgorithmRef", "@referredType": "PartyRevSharingAlgorithm" }; };

/** seed: algorithms and the model (operator configuration, editable through TMF736/TMF738) */
export function seedRevenueSharing(operator: { id: string; name: string }, gponOfferings: { id: string; name: string }[], opts: { silent?: boolean } = { silent: true }) {
  const alg = (id: string, name: string, description: string, condition: [string, string], amount: number) => repo.upsert(RS.algorithm[0], RS.algorithm[1], {
    id, name, description, "@type": "PartyRevSharingAlgorithm",
    policy: [{ id: "POLICY-INSTALLER-PAY", name: "Оплата монтажа GPON", "@type": "PolicyRef", "@referredType": "Policy" }],
    conditionVariable: [{ id: condition[0], value: condition[1], "@type": "PartyRevSharingPolicyConditionVariable" }],
    actionVariable: [{ id: "amountKZT", value: String(amount), "@type": "PartyRevSharingPolicyActionVariable" }],
  }, opts);
  alg(ALG.install, "Монтаж ONT и подключение GPON", "Фиксированная ставка за выполненный наряд TMF697 (workType=installation, state=completed), KZT", ["workOrderState", "completed"], 5000);
  alg(ALG.bonus, "Бонус: подключение в день визита", "Наряд выполнен не позже даты визита TMF646 Appointment, выбранной абонентом, KZT", ["completedOnAppointmentDay", "true"], 1000);
  alg(ALG.partner, "Надбавка внешнему партнёру", "Для инсталлятора-партнёра (PartyRole characteristic engagement=partner): выезд на своём транспорте, KZT", ["installerEngagement", "partner"], 500);
  syncModel(operator, gponOfferings, opts);
}

/** TMF738 model: an item per installer role */
export function syncModel(operator?: { id: string; name: string }, gponOfferings?: { id: string; name: string }[], opts: { silent?: boolean } = {}) {
  const prev = repo.get(RS.model[0], RS.model[1], MODEL_ID);
  const offers = gponOfferings ?? prev?.partyRevSharingModelItem?.[0]?.sharingModelItemInvolvement?.[0]?.productOffering ?? [];
  const items = installers().map((i) => ({
    id: i.id, name: `Инсталлятор ${i.name}`, "@type": "PartyRevSharingModelItem",
    relatedParty: { role: "Installer", "@type": "RelatedPartyRefOrPartyRoleRef", partyOrPartyRole: { "@type": "PartyRoleRef", id: i.id, href: ref(P.partyRole, i.id).href, name: "Installer", partyId: i.partyId, partyName: i.name, "@referredType": "PartyRole" } },
    ...(i.settlementAccount ? { partyAccount: { id: i.settlementAccount, href: ref(["TMF666", "/settlementAccount"] as const, i.settlementAccount).href, name: `Расчёты ${i.name}`, "@type": "PartyAccountRef", "@referredType": "SettlementAccount" } } : {}),
    sharingModelItemInvolvement: [{
      id: "1", name: "Монтаж GPON", "@type": "PartyRevSharingModelItemInvolvement",
      productOffering: offers.map((o: any) => ({ id: o.id, href: ref(C.offering, o.id).href, name: o.name, "@type": "ProductOfferingRef", "@referredType": "ProductOffering" })),
      offeringPrice: [{ id: "1", name: "За подключение", "@type": "PartyRevSharingModelInvolPrice",
        partyRevSharingAlgorithm: [algRef(ALG.install), algRef(ALG.bonus), ...(i.kind === "partner" ? [algRef(ALG.partner)] : [])] }],
    }],
  }));
  repo.upsert(RS.model[0], RS.model[1], {
    ...(prev ?? {}), id: MODEL_ID, name: "Вознаграждение инсталляторам GPON", "@type": "PartyRevSharingModel",
    description: "Инсталлятор получает вознаграждение по факту выполненного наряда TMF697; расчёт — алгоритмы TMF736, реестр за месяц — отчёт TMF737",
    relatedParty: prev?.relatedParty ?? [{ role: "Operator", "@type": "RelatedPartyRefOrPartyRoleRef", partyOrPartyRole: { "@type": "PartyRef", id: operator!.id, href: ref(P.organization, operator!.id).href, name: operator!.name, "@referredType": "Organization" } }],
    productSpecification: prev?.productSpecification ?? [{ id: "PS-GPON", href: ref(["TMF620", "/productSpecification"] as const, "PS-GPON").href, name: "Спецификация: Интернет GPON", "@type": "ProductSpecificationRef", "@referredType": "ProductSpecification" }],
    partyRevSharingModelItem: items,
  }, opts);
}

const algAmount = (id: string) => Number(repo.get(RS.algorithm[0], RS.algorithm[1], id)?.actionVariable?.[0]?.value ?? 0);
const modelItem = (installerId: string) => repo.get(RS.model[0], RS.model[1], MODEL_ID)?.partyRevSharingModelItem?.find((it: any) => it.id === installerId);

/** apply the algorithms of the installer's model item to one completed work order */
export function shareOfWorkOrder(w: any) {
  const inst = installerOfWO(w);
  const item = inst ? modelItem(inst) : undefined;
  if (!item || w.state !== "completed") return undefined;
  const algs: string[] = item.sharingModelItemInvolvement?.[0]?.offeringPrice?.[0]?.partyRevSharingAlgorithm?.map((a: any) => a.id) ?? [];
  const done = localDate(new Date(w.completionDate));
  const apt = w.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], w.appointment.id) : undefined;
  const planned = apt ? appointmentDate(apt) : (w.requestedStartDate ? String(w.requestedStartDate).slice(0, 10) : undefined);
  const view = installerView(inst!);
  const applied: { id: string; amount: number; why: string }[] = [];
  for (const id of algs) {
    const cond = repo.get(RS.algorithm[0], RS.algorithm[1], id)?.conditionVariable?.[0];
    const ok = cond?.id === "workOrderState" ? true
      : cond?.id === "completedOnAppointmentDay" ? (!!planned && done <= planned)
        : cond?.id === "installerEngagement" ? view?.kind === cond.value
          : false;
    if (ok) applied.push({ id, amount: algAmount(id), why: repo.get(RS.algorithm[0], RS.algorithm[1], id)?.name ?? id });
  }
  return { installer: inst!, workOrder: w.id, product: productOfWO(w), date: done, planned, amount: applied.reduce((a, x) => a + x.amount, 0), applied };
}

const inReport = () => {
  const s = new Set<string>();
  for (const r of repo.list(RS.report[0], RS.report[1])) for (const it of r.partyRevSharingReportItem ?? []) if (it.status !== "rejected") for (const d of it.sharingReportItemIDetail ?? []) if (d.id) s.add(d.id);
  return s;
};

/** completed work orders of a period not yet in any report (= accrued, not yet registered) */
export function accrued(period?: string) {
  const taken = inReport();
  return workOrders((w) => w.state === "completed" && w.category === "installation").map(shareOfWorkOrder).filter((x): x is NonNullable<typeof x> => !!x && (!period || x.date.startsWith(period)) && !taken.has(x.workOrder));
}

/** TMF737 POST partyRevSharingReport: the period comes in partyRevSharingReportItem[0].billPeriod; items are calculated */
export function buildReport(doc: any) {
  const bp = doc.partyRevSharingReportItem?.[0]?.billPeriod;
  const period = bp?.startDateTime ? String(bp.startDateTime).slice(0, 7) : undefined;
  if (!period || !isPeriod(period)) throw new TmfError(422, "Укажите период отчёта: partyRevSharingReportItem[0].billPeriod.startDateTime (ГГГГ-ММ-ДД)", "Unprocessable Entity", "PERIOD_REQUIRED");
  const modelId = doc.partyRevSharingModel?.id ?? MODEL_ID;
  const model = repo.get(RS.model[0], RS.model[1], modelId);
  if (!model) throw new TmfError(422, `Модель ${modelId} не найдена (TMF738)`, "Unprocessable Entity", "MODEL_NOT_FOUND");
  const shares = accrued(period);
  if (!shares.length) throw new TmfError(422, `За ${period} нет выполненных нарядов вне отчётов`, "Unprocessable Entity", "NOTHING_TO_REPORT");
  const off = tzOffset(new Date(`${periodStart(period)}T12:00:00Z`));
  const billPeriod = { startDateTime: `${periodStart(period)}T00:00:00${off}`, endDateTime: `${periodEnd(period)}T23:59:59${off}` };
  const now = clock.nowUtc();
  const by = new Map<string, typeof shares>();
  for (const s of shares) by.set(s.installer, [...(by.get(s.installer) ?? []), s]);
  const items = [...by.entries()].map(([inst, list], n) => {
    const mi = model.partyRevSharingModelItem.find((x: any) => x.id === inst);
    const sum = list.reduce((a, s) => a + s.amount, 0);
    return {
      id: String(n + 1), "@type": "PartyRevSharingReportItem", status: "draft", createDate: now, lastUpdate: now, billPeriod,
      partyRevSharingModelItem: { revenueSharingModelId: modelId, revenueSharingModelName: model.name, revenueSharingModelHref: model.href, itemId: inst, "@referredType": "PartyRevSharingModelItem" },
      relatedParty: mi?.relatedParty, ...(mi?.partyAccount ? { partyAccount: mi.partyAccount } : {}),
      money: KZT(sum),
      sharingReportItemIDetail: list.map((s) => {
        const p = s.product ? repo.get(C.product[0], C.product[1], s.product) : undefined;
        return { id: s.workOrder, "@type": "PartyRevSharingReportItemDetail", status: "calculated", createDate: now, money: KZT(s.amount),
          ...(p ? { product: [{ id: p.id, href: p.href, name: p.name, "@type": "ProductRef", "@referredType": "Product" }], productOffering: { ...p.productOffering, "@type": "ProductOfferingRef" } } : {}),
          partyRevSharingAlgorithm: s.applied.map((a) => algRef(a.id)) };
      }),
    };
  });
  const total = items.reduce((a, it) => a + it.money.value, 0);
  Object.assign(doc, { id: seqId("RSR", 4), "@type": "PartyRevSharingReport", createDate: now, lastUpdate: now, money: KZT(total),
    partyRevSharingModel: { id: modelId, href: model.href, name: model.name, "@type": "PartyRevSharingModelRef", "@referredType": "PartyRevSharingModel" }, partyRevSharingReportItem: items });
  journal(null, "PAYOUT", `Отчёт TMF737 ${doc.id} (реестр выплат инсталляторам) за ${period}: ${shares.length} нарядов, ${fmt(Math.round(total * 100))} — сформировал ${actor().id}, ждёт согласования руководителя`, { refType: "PartyRevSharingReport", refId: doc.id, amount: Math.round(total * 100) });
}

const creatorOf = (id: string) => all<any>("SELECT actor FROM journal WHERE ref_type='PartyRevSharingReport' AND ref_id=? ORDER BY id LIMIT 1", id)[0]?.actor;

/** TMF737 PATCH: item status draft → approved (supervisor, not the author) → paid; amounts are not editable */
export function patchReport(next: any, prev: any, patch: any) {
  const allowed = ["partyRevSharingReportItem", "@type", "@baseType", "@schemaLocation"];
  const bad = Object.keys(patch ?? {}).filter((k) => !allowed.includes(k));
  if (bad.length) throw new TmfError(422, `Отчёт рассчитывается по нарядам; изменить можно только status позиций (${bad.join(", ")})`, "Unprocessable Entity", "REPORT_COMPUTED");
  const before = new Map<string, any>((prev.partyRevSharingReportItem ?? []).map((i: any) => [i.id, i]));
  const items = (next.partyRevSharingReportItem ?? []).map((it: any) => {
    const old = before.get(it.id);
    if (!old) throw new TmfError(422, `Позиции ${it.id} нет в отчёте`, "Unprocessable Entity", "ITEM_NOT_FOUND");
    if (it.status === old.status) return old;
    const order = ["draft", "approved", "paid"];
    if (!(it.status === "rejected" && old.status === "draft") && order.indexOf(it.status) !== order.indexOf(old.status) + 1)
      throw new TmfError(409, `Позиция ${it.id}: переход ${old.status} → ${it.status} недопустим (draft → approved → paid)`, "Conflict", "REPORT_ITEM_STATE");
    if (it.status === "paid") requirePermission("installerPayout", "Отметка о выплате инсталлятору");
    if (it.status === "approved" || it.status === "rejected") {
      const sup = requirePermission("installerPayoutApprove", "Согласование выплат инсталляторам");
      if (creatorOf(prev.id) === sup.id) throw new TmfError(403, "Отчёт согласует другой сотрудник, не тот, кто его сформировал (принцип четырёх глаз)", "Forbidden", "FOUR_EYES");
    }
    journal(null, "PAYOUT", `Отчёт ${prev.id}, позиция ${it.id} (${old.relatedParty?.partyOrPartyRole?.partyName ?? ""}, ${fmt(Math.round(old.money.value * 100))}): ${old.status} → ${it.status} (${actor().name})`, { refType: "PartyRevSharingReport", refId: prev.id });
    return { ...old, status: it.status, lastUpdate: clock.nowUtc() };
  });
  if (items.length !== before.size) throw new TmfError(422, "Позиции отчёта нельзя добавлять или удалять", "Unprocessable Entity", "REPORT_COMPUTED");
  next.partyRevSharingReportItem = items;
  next.lastUpdate = clock.nowUtc();
}

export function registerRevenueSharingHooks() {
  repo.on(RS.report[0], RS.report[1], "beforeCreate", (doc) => buildReport(doc));
  repo.on(RS.report[0], RS.report[1], "beforePatch", (next, ctx) => patchReport(next, ctx.prev, ctx.patch));
  repo.on(RS.report[0], RS.report[1], "beforeDelete", (doc) => {
    if ((doc.partyRevSharingReportItem ?? []).some((i: any) => i.status !== "draft")) throw new TmfError(409, `Отчёт ${doc.id} уже согласован — не удаляется`, "Conflict", "REPORT_APPROVED");
  });
}

/** helper for the operator UI and seed: report of a month through the same TMF737 path */
export const reportRequest = (period: string) => ({ "@type": "PartyRevSharingReport", money: KZT(0), partyRevSharingModel: { id: MODEL_ID, "@type": "PartyRevSharingModelRef" },
  partyRevSharingReportItem: [{ "@type": "PartyRevSharingReportItem", billPeriod: { startDateTime: `${period}-01T00:00:00${tzOffset(new Date(`${period}-01T12:00:00Z`))}` } }] });


/* ───────── read-only views for the console (computed from TMF697 / TMF669 / TMF737 / TMF736) ───────── */

function reportStatusOf() {
  const m = new Map<string, { report: string; status: string }>();
  for (const r of repo.list(RS.report[0], RS.report[1])) for (const it of r.partyRevSharingReportItem ?? []) for (const d of it.sharingReportItemIDetail ?? []) m.set(d.id, { report: r.id, status: it.status });
  return m;
}
/** every completed installation work order with its calculated share and where it stands (accrued / in a report: draft, approved, paid) */
export function sharesView(f: { installer?: string; period?: string; account?: string } = {}) {
  const st = reportStatusOf();
  return workOrders((w) => w.state === "completed" && w.category === "installation").map((w) => {
    const s = shareOfWorkOrder(w);
    if (!s) return undefined;
    const iv = installerView(s.installer)!;
    const inR = st.get(w.id);
    return { workOrder: w.id, installer: { id: s.installer, name: iv?.name, kind: iv?.kind }, account: w.billingAccount?.id, product: s.product,
      order: w.order?.[0]?.id ?? null, techOrderId: w.externalId ?? null, completed: s.date, appointmentDate: s.planned ?? null, amount: s.amount,
      algorithms: s.applied.map((a) => ({ id: a.id, name: a.why, amount: a.amount })), status: inR ? inR.status : "accrued", report: inR?.report ?? null };
  }).filter((x): x is NonNullable<typeof x> => !!x && (!f.installer || x.installer.id === f.installer) && (!f.period || x.completed.startsWith(f.period)) && (!f.account || x.account === f.account))
    .sort((a, b) => b.completed.localeCompare(a.completed));
}
export function installersSummary() {
  const shares = sharesView();
  const sum = (id: string, pred: (s: any) => boolean) => shares.filter((s) => s.installer.id === id && pred(s)).reduce((a, s) => a + s.amount, 0);
  return installers().map((i) => ({
    ...i,
    openJobs: workOrders((w) => installerOfWO(w) === i.id && ["acknowledged", "pending", "held", "inProgress"].includes(w.state)).length,
    completed: shares.filter((s) => s.installer.id === i.id).length,
    onTime: shares.filter((s) => s.installer.id === i.id && s.algorithms.some((a) => a.id === ALG.bonus)).length,
    accrued: sum(i.id, (s) => s.status === "accrued"), inReport: sum(i.id, (s) => ["draft", "approved"].includes(s.status)), paid: sum(i.id, (s) => s.status === "paid"),
  }));
}
export const algorithmsView = () => repo.list(RS.algorithm[0], RS.algorithm[1]).map((a) => ({ id: a.id, name: a.name, description: a.description, amount: Number(a.actionVariable?.[0]?.value ?? 0), condition: a.conditionVariable?.[0] }));
