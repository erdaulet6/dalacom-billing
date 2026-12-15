/**
 * E3 (PO 15.12.2026): a new price of a tariff on sale — approval route «финансы → руководитель коммерческого блока»
 * (docs/PRODUCT_CATALOG.md 6.3, 7.3, 9.5). The staff member creates the version with «Новая цена с даты»
 * (POST /dalacom/v1/tariffs/{id}/prices → catalog.ts proposePriceVersion): a TMF620 ProductOfferingPrice In design,
 * approvalStatus pendingReview, the author's record in approval[].
 *
 * Visas go through the standard TMF620 PATCH /productOfferingPrice/{id} (merge-patch), the same way as for an offering:
 *   { "approval": [...current, { "role": "finance" | "head", "decision": "approved" | "rejected", "comment": "…" }] }
 *   pendingReview (finance) → pendingFinal (head) → approved: lifecycleStatus Launched, the previous version closes the day
 *   before, bundles made of this tariff get their new prices (catalog.ts launchPriceVersion).
 *   any rejection → rejected (lifecycleStatus Rejected) with the reason; the author proposes a new version.
 * Four eyes (E2, E3): the author does not approve, one person gives one visa. Running products keep their price (F1).
 * [Dalacom] approvalStatus / approval[] on ProductOfferingPrice — the extension of 6.3; TMF620 v4.1.0 has no approval.
 */
import { actor, requirePermission, type Operator } from "../actor.ts";
import { clock, localDate } from "../clock.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { fmt, toMinor, withVat } from "../money.ts";
import { launchPriceVersion } from "./catalog.ts";
import { C, journal } from "./common.ts";
import { APPROVAL_ROLES } from "./offeringLifecycle.ts";

/** the visas each stage of a price version waits for */
const STAGE: Record<string, string> = { pendingReview: "finance", pendingFinal: "head" };
export const PRICE_STATUS_LABEL: Record<string, string> = {
  pendingReview: "Ждёт финансы", pendingFinal: "Ждёт руководителя", approved: "Утверждена", rejected: "Отклонена",
};
/** fields the route manages: anything else of a POP on the route or launched by it does not change */
const WORKFLOW = new Set(["approval", "approvalStatus", "lifecycleStatus", "statusReason", "lastUpdate"]);

const bad = (status: number, msg: string, code: string) => new TmfError(status, msg, status === 403 ? "Forbidden" : status === 409 ? "Conflict" : "Unprocessable Entity", code);
const partyOf = (a: Operator) => ({ id: String((a as any).principalId ?? a.id), name: a.name, role: a.roleName ?? "", login: a.id, "@referredType": "PartyRole" });
const fromOf = (p: any) => (p?.validFor?.startDateTime ? localDate(new Date(p.validFor.startDateTime)) : "");
const label = (p: any) => `Новая цена v${p.version ?? "?"} ${fmt(withVat(toMinor(p.price?.value ?? 0, "price")))} с ${fromOf(p)}`;
/** the offering a price belongs to (for the journal of that tariff) */
const holderOf = (popId: string) => repo.list(C.offering[0], C.offering[1], (x) => (x.productOfferingPrice ?? []).some((r: any) => r.id === popId))[0];

function beforePatch(next: any, prev: any, patch: any) {
  const a = actor();
  if (a.role === "system" || !prev?.approvalStatus) return;          // prices outside the route: as before
  patch = patch ?? {};
  const changed = Object.keys({ ...prev, ...next }).filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
  const content = changed.filter((k) => !WORKFLOW.has(k));
  if (!("approval" in patch)) {
    if (!changed.length) return;
    throw bad(409, `${label(prev)}: версия цены меняется только визами согласования (approval). Другую цену — новой версией`, "PRICE_LOCKED");
  }
  if (content.length || "approvalStatus" in patch || "lifecycleStatus" in patch)
    throw bad(422, `Виза ставится отдельным запросом, без других изменений (${content.join(", ") || "approvalStatus / lifecycleStatus"})`, "APPROVAL_HISTORY");
  const stage = String(prev.approvalStatus);
  const before = prev.approval ?? [], after = Array.isArray(next.approval) ? next.approval : [];
  if (after.length !== before.length + 1 || JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before))
    throw bad(422, "approval: передайте весь журнал виз и одну новую запись в конце; прежние записи не меняются", "APPROVAL_HISTORY");
  const e = after[after.length - 1] ?? {};
  const role = String(e.role ?? ""), decision = String(e.decision ?? "");
  if (!["finance", "head"].includes(role)) throw bad(422, `Роль визы новой цены: finance, head (решение E3)`, "APPROVAL_ROLE");
  if (!["approved", "rejected"].includes(decision)) throw bad(422, "decision: approved | rejected", "APPROVAL_DECISION");
  if (STAGE[stage] !== role)
    throw bad(409, `${label(prev)} — ${PRICE_STATUS_LABEL[stage] ?? stage}: ${STAGE[stage] ? `сейчас ждёт визу «${APPROVAL_ROLES[STAGE[stage]].label}»` : "визы больше не ставятся"}`, "APPROVAL_STAGE");
  const r = APPROVAL_ROLES[role];
  requirePermission(r.fn, `Виза «${r.label}» на новую цену`);
  const authors = new Set(before.filter((x: any) => x.role === "author").map((x: any) => x.party?.login));
  if (authors.has(a.id)) throw bad(403, `Виза «${r.label}»: автор новой цены её не согласует — нужен другой сотрудник (принцип четырёх глаз)`, "FOUR_EYES");
  if (before.some((x: any) => x.role !== "author" && x.party?.login === a.id)) throw bad(403, `${a.name} уже поставил визу на эту цену: каждую визу ставит другой человек (решение E2)`, "FOUR_EYES");
  const comment = String(e.comment ?? "").trim();
  if (decision === "rejected" && !comment) throw bad(422, "Отказ — с комментарием: почему цена не подходит", "COMMENT_REQUIRED");
  // the head launches the price: it must still start in the future, so no day already charged changes
  if (role === "head" && decision === "approved" && !(fromOf(prev) > clock.today()))
    throw bad(409, `${label(prev)}: дата начала уже наступила — утвердить задним числом нельзя. Отклоните её; автор предложит цену с новой датой`, "PRICE_DATE_PASSED");
  next.approval = [...before, { role, decision, party: partyOf(a), date: clock.nowUtc(), version: String(prev.version ?? "1"), ...(comment ? { comment } : {}) }];
  const o = holderOf(prev.id);
  if (decision === "rejected") {
    Object.assign(next, { approvalStatus: "rejected", lifecycleStatus: "Rejected", statusReason: `${r.label}: ${comment}` });
    journal(null, "APPROVAL", `Тариф «${o?.name ?? "?"}»: ${label(prev)} отклонена — ${r.label} (${a.name}): ${comment}`, { refType: "ProductOffering", refId: o?.id ?? prev.id });
  } else if (role === "finance") {
    next.approvalStatus = "pendingFinal";
    journal(null, "APPROVAL", `Тариф «${o?.name ?? "?"}»: ${label(prev)} — виза «${r.label}» (${a.name}), ждёт руководителя`, { refType: "ProductOffering", refId: o?.id ?? prev.id });
  } else {
    Object.assign(next, { approvalStatus: "approved", lifecycleStatus: "Launched" });
    delete next.statusReason;
  }
}

function afterPatch(doc: any, prev: any) {
  if (!prev || prev.approvalStatus === "approved" || doc.approvalStatus !== "approved") return;
  const bundles = launchPriceVersion(doc.id);
  const o = holderOf(doc.id);
  journal(null, "PRICE_VERSION", `Тариф «${o?.name ?? "?"}»: ${label(doc)} утверждена (${actor().name}) — для новых подключений с ${fromOf(doc)}; действующие абоненты остаются на своей цене (F1)${bundles.length ? `; пакеты пересчитаны: ${bundles.length}` : ""}`, { refType: "ProductOffering", refId: o?.id ?? doc.id });
}

export function registerPriceApprovalHooks() {
  repo.on(C.pop[0], C.pop[1], "beforePatch", (next, ctx) => beforePatch(next, ctx.prev, ctx.patch));
  repo.on(C.pop[0], C.pop[1], "afterPatch", (doc, ctx) => afterPatch(doc, ctx.prev));
}
