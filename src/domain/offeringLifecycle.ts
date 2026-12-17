/**
 * Lifecycle and approval of a tariff (TMF620 ProductOffering), docs/PRODUCT_CATALOG.md section 6, PO decisions E1–E4.
 *
 * Everything goes through the standard TMF620 PATCH /productOffering/{id} (merge-patch):
 *   - the author sends a draft for approval:        { "approvalStatus": "pendingReview" }
 *   - an approver adds a visa (the full array + one): { "approval": [...current, { "role": "finance", "decision": "approved" }] }
 *   - the head of the commercial unit rejects a draft:  { "lifecycleStatus": "Rejected", "statusReason": "…" }
 *   - retirement of a tariff on sale (решение PO 17.12): the product manager or the head asks
 *       { "approvalStatus": "pendingRetire", "statusReason": "…", "validFor": { "endDateTime": "…" } }
 *     → visas finance and technical (records with action "retire") → the head approves (his own request already counts)
 *     → Retired on that day (or the sale ends on the future date). Until then the tariff stays on sale; a rejection keeps it there.
 *
 * lifecycleStatus [TMF620 User Guide practice]: In study → In design → In test → Launched → Retired → Obsolete; Rejected.
 * approvalStatus and approval[] are Dalacom extensions of ProductOffering (TMF620 v4.1.0 has no approval; TMF_CONFORMANCE.md).
 *   draft → pendingReview (visas finance, technical, legal) → testSale (In test) → pendingFinal → approved (Launched)
 *   any rejection → rejected (In design); the author edits and sends again — a new version, every visa anew.
 * Four eyes (Q3, E2): the author never approves or publishes their own offering, one person gives one visa per version.
 * The billing itself (seed, daily jobs, ACCESS_CONTROL=off without a user) is not bound by the route, as before.
 */
import { actor, can, requirePermission, type Operator } from "../actor.ts";
import { clock, localDate, localDateTime } from "../clock.ts";
import { all } from "../db.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { C, journal } from "./common.ts";

/** visa role → TMF672 function (PermissionSpecification.function) */
export const APPROVAL_ROLES: Record<string, { fn: string; label: string }> = {
  finance: { fn: "catalogApproveFinance", label: "Финансы" },
  technical: { fn: "catalogApproveTechnical", label: "Техника" },
  legal: { fn: "catalogApproveLegal", label: "Юрист" },
  testSale: { fn: "catalogTestSale", label: "Тестовая продажа" },
  head: { fn: "catalogApproveHead", label: "Руководитель коммерческого блока" },
};
/** the visas each approval stage waits for */
const STAGE: Record<string, string[]> = { pendingReview: ["finance", "technical", "legal"], testSale: ["testSale"], pendingFinal: ["head"],
  pendingRetire: ["finance", "technical"], pendingRetireFinal: ["head"] };
/** the stages of a retirement request (решение PO 17.12): the tariff stays on sale while they run */
const RETIRE_STAGES = new Set(["pendingRetire", "pendingRetireFinal"]);
/** what the console shows */
export const APPROVAL_STATUS_LABEL: Record<string, string> = {
  draft: "Черновик", pendingReview: "На согласовании", testSale: "Тестовая продажа", pendingFinal: "Ждёт руководителя", approved: "Утверждён", rejected: "Отклонён",
  pendingRetire: "Снятие с продажи: визы", pendingRetireFinal: "Снятие с продажи: ждёт руководителя",
};
/** fields the route itself manages: changing them is not an edit of the offering's content */
const WORKFLOW = new Set(["approval", "approvalStatus", "lifecycleStatus", "statusReason", "version", "isSellable", "lastUpdate", "statusDate"]);

const is = (s: unknown, v: string) => String(s ?? "").toLowerCase() === v.toLowerCase();
const bad = (status: number, msg: string, code: string) => new TmfError(status, msg, status === 403 ? "Forbidden" : status === 409 ? "Conflict" : "Unprocessable Entity", code);
const today = () => clock.today();

/** the approval status of an offering; offerings from before the route have none: on sale or retired = approved */
export function approvalOf(o: any): string {
  if (o?.approvalStatus) return String(o.approvalStatus);
  return /^(launched|active|retired|obsolete)$/i.test(String(o?.lifecycleStatus ?? "")) ? "approved" : is(o?.lifecycleStatus, "Rejected") ? "rejected" : "draft";
}
/** the content may be edited: a draft or a rejected version, before testing */
const editable = (o: any) => /^(in study|in design)$/i.test(String(o.lifecycleStatus ?? "In study")) && ["draft", "rejected"].includes(approvalOf(o));

/** who created the offering: the first journal record about it (the same rule as the TMF737 payout report) */
export const creatorOf = (id: string): string | undefined =>
  all<any>("SELECT actor FROM journal WHERE ref_type='ProductOffering' AND ref_id=? ORDER BY id LIMIT 1", id)[0]?.actor;

const partyOf = (a: Operator) => ({ id: String((a as any).principalId ?? a.id), name: a.name, role: a.roleName ?? "", login: a.id, "@referredType": "PartyRole" });
/** the visas of the launch route of a version (retirement records are kept apart: action "retire") */
const visasOf = (o: any, version = String(o.version ?? "1")) => (o.approval ?? []).filter((x: any) => String(x.version ?? "1") === version && x.action !== "retire");
/** the records of the open (last) retirement request: from its request record on */
export function retireRecords(o: any): any[] {
  const all = (o.approval ?? []) as any[];
  const start = all.map((x) => x.action === "retire" && x.decision === "submitted").lastIndexOf(true);
  return start < 0 ? [] : all.slice(start).filter((x) => x.action === "retire");
}
/** the people who wrote or sent this offering: they do not approve it */
const authorsOf = (o: any) => new Set([creatorOf(o.id), ...(o.approval ?? []).filter((x: any) => x.role === "author").map((x: any) => x.party?.login)].filter(Boolean));

function fourEyes(o: any, a: Operator, what: string) {
  if (authorsOf(o).has(a.id)) throw bad(403, `${what}: автор тарифа не согласует и не публикует его сам — нужен другой сотрудник (принцип четырёх глаз)`, "FOUR_EYES");
}

/** the last visa of each role on the current version */
export function visaState(o: any) {
  const out: Record<string, any> = {};
  for (const v of visasOf(o)) if (v.role !== "author") out[v.role] = v;
  return out;
}

/** a test-sale order: TMF622 with channel TEST that orders this offering (section 6.5) */
function testOrder(orderId: string, offeringId: string) {
  const order = repo.get(C.order[0], C.order[1], orderId);
  if (!order) throw bad(422, `Заказ ${orderId} не найден (TMF622)`, "TEST_SALE_ORDER");
  if (!(order.channel ?? []).some((c: any) => isTestChannel(c))) throw bad(422, `Заказ ${orderId} оформлен не через канал TEST — это не тестовая продажа`, "TEST_SALE_ORDER");
  if (!(order.productOrderItem ?? []).some((i: any) => i.productOffering?.id === offeringId)) throw bad(422, `В заказе ${orderId} нет тарифа ${offeringId}`, "TEST_SALE_ORDER");
  return order;
}
export const isTestChannel = (c: any) => /^test$/i.test(String(c?.id ?? c?.name ?? ""));

/* ───────────── POST: a new offering is a draft ───────────── */

function beforeCreate(doc: any) {
  const a = actor();
  if (a.role === "system") return;
  if (doc.lifecycleStatus != null && !/^(in study|in design)$/i.test(String(doc.lifecycleStatus)))
    throw bad(409, `Новый тариф создаётся черновиком (In study / In design); в продажу он попадает только через согласование, а не статусом «${doc.lifecycleStatus}»`, "LIFECYCLE_TRANSITION");
  if (doc.approvalStatus != null && doc.approvalStatus !== "draft") throw bad(422, "approvalStatus нового тарифа — draft; дальше его меняет маршрут согласования", "APPROVAL_STAGE");
  if (doc.approval?.length) throw bad(422, "Визы ставятся согласующими после отправки на согласование, не при создании", "APPROVAL_HISTORY");
  Object.assign(doc, { approvalStatus: "draft", approval: [], isSellable: false, version: String(doc.version ?? "1") });
}
function afterCreate(doc: any) {
  journal(null, "CATALOG", `Тариф «${doc.name}» (${doc.id}) создан: ${doc.lifecycleStatus}, черновик — ${actor().name}`, { refType: "ProductOffering", refId: doc.id });
}

/* ───────────── PATCH: every step of the route ───────────── */

function beforePatch(next: any, prev: any, patch: any) {
  const a = actor();
  if (a.role === "system") return;
  patch = patch ?? {};
  const changed = Object.keys({ ...prev, ...next }).filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
  const content = changed.filter((k) => !WORKFLOW.has(k));
  const stage = approvalOf(prev);

  // 1. a visa: the full array with one record more
  if ("approval" in patch) {
    if (content.length || "approvalStatus" in patch || "lifecycleStatus" in patch) throw bad(422, `Виза ставится отдельным запросом, без других изменений (${[...content, ...("lifecycleStatus" in patch ? ["lifecycleStatus"] : [])].join(", ")})`, "APPROVAL_HISTORY");
    return visa(next, prev, a, stage);
  }
  // 2. the author sends the offering for approval
  if ("approvalStatus" in patch && patch.approvalStatus === "pendingRetire") return retireRequest(next, prev, a, stage, content);
  if ("approvalStatus" in patch) {
    if (content.length) throw bad(422, `Отправка на согласование — отдельным запросом, без правки полей (${content.join(", ")})`, "APPROVAL_STAGE");
    if (is(prev.lifecycleStatus, "Rejected")) throw bad(409, `Тариф «${prev.name}» отклонён окончательно (Rejected, решение E4): на согласование не отправляется — заведите новый`, "APPROVAL_STAGE");
    if (patch.approvalStatus !== "pendingReview" || !["draft", "rejected"].includes(stage))
      throw bad(409, `approvalStatus «${patch.approvalStatus}»: автор только отправляет черновик на согласование (draft / rejected → pendingReview); дальше статус меняют визы`, "APPROVAL_STAGE");
    return submit(next, prev, a, stage);
  }
  // 3. a lifecycle step of the head: Rejected, Retired, Obsolete; In study → In design by the author
  if (next.lifecycleStatus !== prev.lifecycleStatus) return lifecycle(next, prev, a, content);
  // 4. an edit of the content
  if (!content.length) return;
  if (editable(prev)) { requirePermission("catalog", "Правка тарифа"); return; }
  if (/^(launched|active)$/i.test(String(prev.lifecycleStatus))) {
    const other = content.filter((k) => !["productOfferingPrice", "validFor"].includes(k));
    if (other.length) throw bad(409, `Тариф «${prev.name}» в продаже: менять его содержание нельзя (${other.join(", ")}). Исправление — новое предложение или новая версия цены`, "OFFERING_LOCKED");
    if (content.includes("validFor")) {
      if (next.validFor?.startDateTime !== prev.validFor?.startDateTime) throw bad(409, "Начало продаж опубликованного тарифа не меняется", "OFFERING_LOCKED");
      throw bad(409, `Тариф «${prev.name}»: дата снятия с продажи задаётся заявкой на снятие (approvalStatus pendingRetire) — её согласуют финансы, техника и руководитель`, "RETIRE_ROUTE");
    }
    if (content.includes("productOfferingPrice")) {
      // E3: a price of a tariff on sale is never added or removed by hand — only a version on the approval route may join it
      const ids = (o: any) => new Set((o.productOfferingPrice ?? []).map((r: any) => r.id));
      const was = ids(prev), now = ids(next);
      const added = [...now].filter((id) => !was.has(id)), removed = [...was].filter((id) => !now.has(id));
      const direct = added.filter((id) => !/^(in study|in design)$/i.test(String(repo.get(C.pop[0], C.pop[1], String(id))?.lifecycleStatus ?? "")));
      if (removed.length || direct.length) throw bad(409, `Тариф «${prev.name}» в продаже: цены не добавляются и не убираются вручную. Новая цена — кнопкой «Новая цена с даты», через согласование финансов и руководителя (решение E3)`, "OFFERING_LOCKED");
      requirePermission("catalog", "Новая версия цены");
    }
    return;
  }
  throw bad(409, `Тариф «${prev.name}» (${prev.lifecycleStatus}, ${APPROVAL_STATUS_LABEL[stage] ?? stage}): содержание менять нельзя — ${stage === "approved" ? "он снят с продажи" : "он на согласовании; после отказа автор правит черновик"}`, "OFFERING_LOCKED");
}

function submit(next: any, prev: any, a: Operator, stage: string) {
  requirePermission("catalog", "Отправка тарифа на согласование");
  if (!(prev.productOfferingPrice ?? []).length) throw bad(422, `У тарифа «${prev.name}» нет цены (productOfferingPrice) — согласовывать нечего`, "NO_PRICE");
  const version = stage === "rejected" ? String(Number(prev.version ?? "1") + 1) : String(prev.version ?? "1");
  Object.assign(next, {
    approvalStatus: "pendingReview", lifecycleStatus: "In design", version, isSellable: false,
    approval: [...(prev.approval ?? []), { role: "author", decision: "submitted", party: partyOf(a), date: clock.nowUtc(), version }],
  });
  delete next.statusReason;
  journal(null, "CATALOG", `Тариф «${prev.name}» v${version} отправлен на согласование (финансы, техника, юрист) — ${a.name}`, { refType: "ProductOffering", refId: prev.id });
}

function visa(next: any, prev: any, a: Operator, stage: string) {
  const before = prev.approval ?? [], after = Array.isArray(next.approval) ? next.approval : [];
  if (after.length !== before.length + 1 || JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before))
    throw bad(422, "approval: передайте весь журнал виз и одну новую запись в конце; прежние записи не меняются", "APPROVAL_HISTORY");
  const e = after[after.length - 1] ?? {};
  if (RETIRE_STAGES.has(stage)) return retireVisa(next, prev, a, stage, e);
  const role = String(e.role ?? ""), decision = String(e.decision ?? "");
  const r = APPROVAL_ROLES[role];
  if (!r) throw bad(422, `Роль визы «${role}»: ${Object.keys(APPROVAL_ROLES).join(", ")}`, "APPROVAL_ROLE");
  if (!["approved", "rejected"].includes(decision)) throw bad(422, "decision: approved | rejected", "APPROVAL_DECISION");
  if (!STAGE[stage]?.includes(role))
    throw bad(409, `Тариф «${prev.name}» — ${APPROVAL_STATUS_LABEL[stage] ?? stage}: ${STAGE[stage] ? `сейчас ждёт визы: ${STAGE[stage].map((x) => APPROVAL_ROLES[x].label).join(", ")}` : "визы сейчас не ставятся"}`, "APPROVAL_STAGE");
  requirePermission(r.fn, `Виза «${r.label}»`);
  fourEyes(prev, a, `Виза «${r.label}»`);
  const version = String(prev.version ?? "1");
  const mine = visasOf(prev, version).find((x: any) => x.role !== "author" && x.party?.login === a.id);
  if (mine) throw bad(403, `${a.name} уже поставил визу «${APPROVAL_ROLES[mine.role]?.label ?? mine.role}» на версию ${version}: одна версия — разные люди на каждую визу (решение E2)`, "FOUR_EYES");
  if (visasOf(prev, version).some((x: any) => x.role === role && x.decision === "approved")) throw bad(409, `Виза «${r.label}» на версию ${version} уже есть`, "APPROVAL_DONE");
  const comment = String(e.comment ?? "").trim();
  if (decision === "rejected" && !comment) throw bad(422, "Отказ — с комментарием: что исправить", "COMMENT_REQUIRED");
  let order: any;
  if (role === "testSale" && decision === "approved") {
    if (!e.productOrder?.id) throw bad(422, "Виза тестовой продажи — со ссылкой на заказ TMF622 канала TEST (productOrder.id)", "TEST_SALE_ORDER");
    order = testOrder(String(e.productOrder.id), prev.id);
  }
  const record: any = { role, decision, party: partyOf(a), date: clock.nowUtc(), version, ...(comment ? { comment } : {}),
    ...(order ? { productOrder: { id: order.id, href: order.href, "@referredType": "ProductOrder" } } : {}) };
  next.approval = [...before, record];
  if (decision === "rejected") {
    Object.assign(next, { approvalStatus: "rejected", lifecycleStatus: "In design", isSellable: false, statusReason: `${r.label}: ${comment}` });
    journal(null, "APPROVAL", `Тариф «${prev.name}» v${version}: отказ — ${r.label} (${a.name}): ${comment}. Вернулся автору`, { refType: "ProductOffering", refId: prev.id });
    return;
  }
  journal(null, "APPROVAL", `Тариф «${prev.name}» v${version}: виза «${r.label}» — ${a.name}${order ? `, заказ ${order.id}` : ""}`, { refType: "ProductOffering", refId: prev.id });
  const got = new Set(visasOf(next, version).filter((x: any) => x.decision === "approved").map((x: any) => x.role));
  if (stage === "pendingReview" && STAGE.pendingReview.every((x) => got.has(x))) Object.assign(next, { approvalStatus: "testSale", lifecycleStatus: "In test" });
  else if (stage === "testSale") next.approvalStatus = "pendingFinal";
  else if (stage === "pendingFinal") {
    Object.assign(next, { approvalStatus: "approved", lifecycleStatus: "Launched", isSellable: true });
    delete next.statusReason;
  }
}

function lifecycle(next: any, prev: any, a: Operator, content: string[]) {
  const from = String(prev.lifecycleStatus ?? "In study"), to = String(next.lifecycleStatus ?? "");
  const step = `${from} → ${to}`;
  const extra = content.filter((k) => !(k === "validFor" && /^(launched|active)$/i.test(from) && is(to, "Retired")));
  if (extra.length && !(is(from, "In study") && is(to, "In design"))) throw bad(422, `Смена статуса ${step} — отдельным запросом, без правки полей (${extra.join(", ")})`, "LIFECYCLE_TRANSITION");
  if (is(from, "In study") && is(to, "In design")) {
    if (content.length && !editable(prev)) throw bad(409, "Тариф заблокирован", "OFFERING_LOCKED");
    requirePermission("catalog", "Работа над тарифом");
    return;
  }
  if (/^(in study|in design)$/i.test(from) && is(to, "Rejected")) {
    requirePermission(APPROVAL_ROLES.head.fn, "Отклонение тарифа (решение E4)");
    if (!String(next.statusReason ?? "").trim()) throw bad(422, "Отклонение — с причиной в statusReason", "COMMENT_REQUIRED");
    Object.assign(next, { approvalStatus: "rejected", isSellable: false });
    journal(null, "CATALOG", `Тариф «${prev.name}» отклонён окончательно — ${a.name}: ${next.statusReason}`, { refType: "ProductOffering", refId: prev.id });
    return;
  }
  if (/^(launched|active)$/i.test(from) && is(to, "Retired"))
    throw bad(409, `Тариф «${prev.name}» снимается с продажи по заявке (approvalStatus pendingRetire): визы финансов и техники, затем руководитель коммерческого блока (решение PO 17.12)`, "RETIRE_ROUTE");
  if (is(from, "Retired") && is(to, "Obsolete")) {
    requirePermission(APPROVAL_ROLES.head.fn, "Архивация тарифа");
    const live = repo.list(C.product[0], C.product[1], (p) => p.productOffering?.id === prev.id && !["terminated", "cancelled"].includes(p.status));
    if (live.length) throw bad(409, `На тарифе «${prev.name}» ещё ${live.length} действующих подписок — в архив (Obsolete) нельзя`, "OFFERING_IN_USE");
    journal(null, "CATALOG", `Тариф «${prev.name}» переведён в архив (Obsolete) — ${a.name}`, { refType: "ProductOffering", refId: prev.id });
    return;
  }
  const hint = /^(in test|launched)$/i.test(to) ? "в тестовую продажу и в продажу тариф переводят визы согласования" : "допустимо: In study → In design; In study / In design → Rejected; Launched → Retired; Retired → Obsolete";
  throw bad(409, `Переход ${step} недопустим: ${hint}`, "LIFECYCLE_TRANSITION");
}

/* ───────────── retirement of a tariff on sale (решение PO 17.12) ───────────── */

/** the product manager or the head asks to retire a tariff on sale: the date (today or later) and the reason; the tariff keeps selling */
function retireRequest(next: any, prev: any, a: Operator, stage: string, content: string[]) {
  if (!can("catalog") && !can(APPROVAL_ROLES.head.fn)) requirePermission(APPROVAL_ROLES.head.fn, "Заявка на снятие тарифа с продажи");
  if (!/^(launched|active)$/i.test(String(prev.lifecycleStatus))) throw bad(409, `Тариф «${prev.name}» (${prev.lifecycleStatus}) не в продаже — снимать нечего`, "APPROVAL_STAGE");
  if (RETIRE_STAGES.has(stage)) throw bad(409, `По тарифу «${prev.name}» уже есть заявка на снятие — ${APPROVAL_STATUS_LABEL[stage]}`, "APPROVAL_STAGE");
  if (stage !== "approved") throw bad(409, `Тариф «${prev.name}» — ${APPROVAL_STATUS_LABEL[stage] ?? stage}: снять с продажи можно только утверждённый тариф`, "APPROVAL_STAGE");
  const extra = content.filter((k) => k !== "validFor");
  if (extra.length) throw bad(422, `Заявка на снятие — отдельным запросом: дата (validFor.endDateTime) и причина (statusReason), без правки полей (${extra.join(", ")})`, "APPROVAL_STAGE");
  if (next.validFor?.startDateTime !== prev.validFor?.startDateTime) throw bad(409, "Начало продаж опубликованного тарифа не меняется", "OFFERING_LOCKED");
  const reason = String(next.statusReason ?? "").trim();
  if (!reason) throw bad(422, "Заявка на снятие — с причиной в statusReason", "COMMENT_REQUIRED");
  const asked = next.validFor?.endDateTime && next.validFor.endDateTime !== prev.validFor?.endDateTime ? localDate(new Date(next.validFor.endDateTime)) : undefined;
  if (asked && asked < today()) throw bad(422, `Дата снятия с продажи ${asked} уже прошла`, "INVALID_DATE");
  const on = asked ?? today();
  const head = can(APPROVAL_ROLES.head.fn, a);
  const version = String(prev.version ?? "1");
  // until the head approves, the sale dates do not change: the requested day lives in the request record
  Object.assign(next, { approvalStatus: "pendingRetire", validFor: prev.validFor, statusReason: reason,
    approval: [...(prev.approval ?? []), { role: head ? "head" : "author", decision: "submitted", action: "retire", retireOn: on, party: partyOf(a), date: clock.nowUtc(), version, comment: reason }] });
  journal(null, "APPROVAL", `Тариф «${prev.name}»: заявка на снятие с продажи с ${on} — ${a.name}: ${reason}. Ждёт визы финансов и техники${head ? "" : ", затем руководителя"}`, { refType: "ProductOffering", refId: prev.id });
}

function retireVisa(next: any, prev: any, a: Operator, stage: string, e: any) {
  const role = String(e.role ?? ""), decision = String(e.decision ?? "");
  const r = APPROVAL_ROLES[role];
  if (!r) throw bad(422, `Роль визы «${role}»: ${Object.keys(APPROVAL_ROLES).join(", ")}`, "APPROVAL_ROLE");
  if (!["approved", "rejected"].includes(decision)) throw bad(422, "decision: approved | rejected", "APPROVAL_DECISION");
  if (!STAGE[stage].includes(role))
    throw bad(409, `Тариф «${prev.name}» — ${APPROVAL_STATUS_LABEL[stage]}: сейчас ждёт визы: ${STAGE[stage].map((x) => APPROVAL_ROLES[x].label).join(", ")}`, "APPROVAL_STAGE");
  requirePermission(r.fn, `Виза «${r.label}» на снятие с продажи`);
  const recs = retireRecords(prev), req = recs[0];
  if (req?.party?.login === a.id) throw bad(403, `Виза «${r.label}»: заявку на снятие подали вы — согласует другой сотрудник (принцип четырёх глаз)`, "FOUR_EYES");
  const mine = recs.find((x: any) => x.decision !== "submitted" && x.party?.login === a.id);
  if (mine) throw bad(403, `${a.name} уже поставил визу «${APPROVAL_ROLES[mine.role]?.label ?? mine.role}» на эту заявку: каждую визу ставит другой человек (решение E2)`, "FOUR_EYES");
  if (recs.some((x: any) => x.role === role && x.decision === "approved")) throw bad(409, `Виза «${r.label}» на эту заявку уже есть`, "APPROVAL_DONE");
  const comment = String(e.comment ?? "").trim();
  if (decision === "rejected" && !comment) throw bad(422, "Отказ — с комментарием: почему тариф остаётся в продаже", "COMMENT_REQUIRED");
  const version = String(prev.version ?? "1");
  next.approval = [...(prev.approval ?? []), { role, decision, action: "retire", party: partyOf(a), date: clock.nowUtc(), version, ...(comment ? { comment } : {}) }];
  if (decision === "rejected") {
    Object.assign(next, { approvalStatus: "approved", statusReason: `Снятие отклонено — ${r.label}: ${comment}` });
    journal(null, "APPROVAL", `Тариф «${prev.name}»: снятие с продажи отклонено — ${r.label} (${a.name}): ${comment}. Тариф остаётся в продаже`, { refType: "ProductOffering", refId: prev.id });
    return;
  }
  journal(null, "APPROVAL", `Тариф «${prev.name}»: виза «${r.label}» на снятие с продажи — ${a.name}`, { refType: "ProductOffering", refId: prev.id });
  const got = new Set(retireRecords(next).filter((x: any) => x.decision === "approved").map((x: any) => x.role));
  const headAsked = req?.role === "head";
  if (stage === "pendingRetire" && STAGE.pendingRetire.every((x) => got.has(x))) {
    if (headAsked) retire(next, prev, req, req.party?.name ?? a.name);
    else next.approvalStatus = "pendingRetireFinal";
  } else if (stage === "pendingRetireFinal") retire(next, prev, req, a.name);
}

/** the approved request takes effect: Retired today, or the sale ends on the requested future day (validFor.endDateTime) */
function retire(next: any, prev: any, req: any, who: string) {
  const on = String(req?.retireOn ?? today()), reason = String(req?.comment ?? prev.statusReason ?? "");
  const end = on < today() ? today() : on;
  Object.assign(next, { approvalStatus: "approved", statusReason: reason, validFor: { ...prev.validFor, endDateTime: localDateTime(end) } });
  if (end <= today()) Object.assign(next, { lifecycleStatus: "Retired", isSellable: false });
  journal(null, "CATALOG", `Тариф «${prev.name}» ${end <= today() ? `снят с продажи с ${end}` : `снимается с продажи с ${end}`} — утвердил ${who}${reason ? `: ${reason}` : ""}. Действующие подписки остаются на своём тарифе и цене`, { refType: "ProductOffering", refId: prev.id });
}

/** after publication: the offering joins its category and, an internet plan, the convergent bundle (PO-BNDL-CONV) */
function afterPatch(doc: any, prev: any) {
  if (!prev || is(prev.lifecycleStatus, "Launched") || !is(doc.lifecycleStatus, "Launched")) return;
  const offRef = { id: doc.id, href: hrefOf("TMF620", "/productOffering", doc.id), name: doc.name, "@referredType": "ProductOffering" };
  for (const c of doc.category ?? []) {
    const cat = c?.id ? repo.get("TMF620", "/category", String(c.id)) : undefined;
    if (cat && !(cat.productOffering ?? []).some((x: any) => x.id === doc.id))
      repo.upsert("TMF620", "/category", { ...cat, productOffering: [...(cat.productOffering ?? []), offRef], lastUpdate: clock.nowUtc() }, { silent: true });
  }
  const bundle = repo.get(C.offering[0], C.offering[1], "PO-BNDL-CONV");
  if (bundle && /^PO-DAL[A-Z0-9]+$/.test(doc.id) && !(bundle.bundledProductOffering ?? []).some((x: any) => x.id === doc.id))
    repo.upsert(C.offering[0], C.offering[1], { ...bundle, bundledProductOffering: [...(bundle.bundledProductOffering ?? []), { id: offRef.id, href: offRef.href, name: offRef.name,   // TMF620 BundledProductOffering has no @referredType
      bundledProductOfferingOption: { numberRelOfferLowerLimit: 0, numberRelOfferUpperLimit: 1, numberRelOfferDefault: 0 } }], lastUpdate: clock.nowUtc() });
  journal(null, "CATALOG", `Тариф «${doc.name}» v${doc.version ?? "1"} утверждён и опубликован (Launched) — ${actor().name}`, { refType: "ProductOffering", refId: doc.id });
}

/** offerings the public (site, app storefront, a caller without the catalog read right) may see in TMF620 */
export const publicOffering = (o: any) => /^(launched|active|retired|obsolete)$/i.test(String(o?.lifecycleStatus ?? ""));

/** may the current user act on the approval route at all (console hints) */
export const canApprove = () => Object.values(APPROVAL_ROLES).some((r) => can(r.fn)) || can("catalog");

export function registerOfferingLifecycleHooks() {
  repo.on(C.offering[0], C.offering[1], "beforeCreate", (doc) => beforeCreate(doc));
  repo.on(C.offering[0], C.offering[1], "afterCreate", (doc) => { if (actor().role !== "system") afterCreate(doc); });
  repo.on(C.offering[0], C.offering[1], "beforePatch", (next, ctx) => beforePatch(next, ctx.prev, ctx.patch));
  repo.on(C.offering[0], C.offering[1], "afterPatch", (doc, ctx) => afterPatch(doc, ctx.prev));
}
