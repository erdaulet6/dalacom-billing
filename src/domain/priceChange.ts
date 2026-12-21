/**
 * H2 (PO 15.12.2026, правила 21.12.2026): перевод действующих абонентов тарифа на новую цену. docs/PRODUCT_CATALOG.md 9.5а, раздел 16.
 *
 * [TMF] Документ перевода — заказ TMF622 ProductOrder (category "priceChange"): по позиции action "modify" на каждую подписку
 *   TMF637: item.product — подписка, item.itemPrice[].productOfferingPrice — новая версия цены (TMF620 POP), дата перевода этой
 *   подписки — характеристика продукта priceChangeDate (объявлена в ProductSpecification, как остальные характеристики).
 * [Dalacom] Маршрут — то же расширение approvalStatus / approval[], что у тарифа и цены (6.3), подкласс DalacomProductOrder:
 *   продакт создаёт (POST /dalacom/v1/tariffs/{id}/price-changes) → визы финансов и юриста (в любом порядке) → руководитель
 *   коммерческого блока утверждает. Визы — PATCH /productOrder/{id} { "approval": [...журнал, { role, decision, comment }] }.
 *   Автор не согласует; один человек — одна виза (E2). Отказ любой визы — заказ rejected, цены абонентов не меняются.
 * Правила PO 21.12:
 *   - срок уведомления — настройка price_notice_days (по умолчанию 30 дней; значение подтверждает юрист, F2);
 *   - новая цена у каждого абонента — с его расчётного дня (аванс: день списания; постоплата: начало расчётного месяца), первого
 *     не раньше «сегодня + срок уведомления» и даты из заказа: месяц не дробится;
 *   - подписка на договоре 12/24/36 мес до конца договора не переводится (F1): видна в списке с датой, с которой можно.
 * Утверждение: у подписки появляется характеристика priceHistory [{ from, productOfferingPrice, previous, productOrder }] —
 *   биллинг считает по прежней цене до from и по новой с from (catalog.ts versionsFor); абоненту — уведомление TMF681.
 *   В день перевода ежедневная задача переставляет ссылку productPrice на новую версию и закрывает позицию заказа.
 */
import { actor, can, requirePermission, type Operator } from "../actor.ts";
import { addDays, clock, localDateTime } from "../clock.ts";
import { getSetting, seqId, setSetting } from "../db.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { fmt, toMinor, withVat } from "../money.ts";
import { dateOf, getAccount, getCustomer, lastChargedDate, setChars } from "./accounts.ts";
import { cycleAt, postAnchorDate } from "./billing.ts";
import { contractOf, priceVersions, productPriceOn } from "./catalog.ts";
import { C, journal, ref } from "./common.ts";
import { cycleOf, nextAnchored } from "./cycle.ts";
import { notify } from "./notify.ts";
import { APPROVAL_ROLES } from "./offeringLifecycle.ts";

export const CATEGORY = "priceChange";
/** F2: дней уведомления до перевода; значение подтверждает юрист (решение PO 21.12 — по умолчанию 30) */
export const noticeDays = () => { const n = Number(getSetting("price_notice_days") ?? "30"); return Number.isFinite(n) && n >= 0 ? n : 30; };
export function setNoticeDays(days: unknown) {
  requirePermission("catalogApproveLegal", "Срок уведомления о новой цене (F2)");
  const n = Number(days);
  if (!Number.isInteger(n) || n < 0 || n > 365) throw new TmfError(422, "Срок уведомления — целое число дней от 0 до 365", "Unprocessable Entity", "INVALID_VALUE");
  setSetting("price_notice_days", String(n));
  journal(null, "SETTING", `Срок уведомления абонента о новой цене: ${n} дн. (F2) — ${actor().name}`);
  return { noticeDays: n };
}

/** визы каждого этапа: финансы и юрист в любом порядке, затем руководитель */
const STAGE: Record<string, string[]> = { pendingReview: ["finance", "legal"], pendingFinal: ["head"] };
export const PRICE_CHANGE_LABEL: Record<string, string> = { pendingReview: "Ждёт финансы и юриста", pendingFinal: "Ждёт руководителя", approved: "Утверждён", rejected: "Отклонён" };
const WORKFLOW = new Set(["approval", "approvalStatus", "state", "productOrderItem", "note", "completionDate", "lastUpdate", "statusReason"]);

const bad = (status: number, msg: string, code: string) => new TmfError(status, msg, status === 403 ? "Forbidden" : status === 409 ? "Conflict" : status === 404 ? "Not Found" : "Unprocessable Entity", code);
const partyOf = (a: Operator) => ({ id: String((a as any).principalId ?? a.id), name: a.name, role: a.roleName ?? "", login: a.id, "@referredType": "PartyRole" });
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const live = (p: any, day = clock.today()) => !!p?.startDate && !["terminated", "cancelled"].includes(p.status) && (!p.terminationDate || dateOf(p.terminationDate)! > day);
const charOf = (p: any, name: string) => (p?.productCharacteristic ?? []).find((c: any) => c.name === name)?.value;
export const historyOf = (p: any): any[] => { const h = charOf(p, "priceHistory"); return Array.isArray(h) ? h : []; };

/** конец договора (исключительно): начало подписки + срок, день месяца сохраняется (31 → 28.02) */
function contractEnd(p: any): string | undefined {
  const months = contractOf(p) ?? 0, start = dateOf(p.startDate);
  if (!months || !start) return undefined;
  let d = start;
  for (let i = 0; i < months; i++) d = nextAnchored(d, Number(start.slice(8, 10)));
  return d;
}

/** первый расчётный день подписки не раньше `date`: аванс — день списания, постоплата — начало расчётного месяца */
export function billingDayOnOrAfter(p: any, date: string): string | undefined {
  const acc = getAccount(p.billingAccount?.id);
  if (!acc) return undefined;
  if (acc.payment_type === "prepaid") {
    const c = cycleOf(p.id);
    if (!c) return undefined;
    let d = String(c.next_date);
    while (d < date) d = nextAnchored(d, Number(c.anchor_day));
    return d;
  }
  const anchor = postAnchorDate(acc.id);
  if (!anchor) return undefined;
  const c = cycleAt(anchor, date);
  return c.start === date ? date : addDays(c.end, 1);
}

function targetPop(offeringId: string, popId: string) {
  const o = repo.get(C.offering[0], C.offering[1], offeringId);
  if (!o) throw bad(404, `Тариф ${offeringId} не найден`, "OFFERING_NOT_FOUND");
  if (!(o.productOfferingPrice ?? []).some((r: any) => r.id === popId)) throw bad(422, `Цена ${popId} не относится к тарифу «${o.name}»`, "PRICE_NOT_FOUND");
  const pop = repo.get(C.pop[0], C.pop[1], popId);
  if (!pop || pop.priceType !== "recurring" || !/^(launched|active)$/i.test(String(pop.lifecycleStatus ?? ""))) throw bad(422, `Переводить можно только на утверждённую (Launched) абонентскую плату; ${popId} — ${pop?.lifecycleStatus ?? "нет"}`, "PRICE_NOT_LAUNCHED");
  return { o, pop, from: dateOf(pop.validFor?.startDateTime) ?? "1970-01-01", gross: withVat(toMinor(pop.price?.value ?? 0, "price")) };
}

export interface Candidate {
  productId: string; accountId: string; customer: string | null; paymentType: string | null;
  currentMinor: number | null; newMinor: number; contractMonths: number | null; contractEnd: string | null;
  date: string | null; eligible: boolean; reason: string | null;
}

/** подписки тарифа и что с каждой будет при переводе на popId не раньше notBefore (экран 9.5а, шаг 1) */
export function candidates(offeringId: string, popId: string, notBefore?: string) {
  const t = targetPop(offeringId, popId);
  const today = clock.today(), minDay = addDays(today, noticeDays());
  const from = [notBefore && isDate(notBefore) ? notBefore : minDay, minDay, t.from].sort().pop()!;
  const pending = new Set(openOrders().flatMap((x) => (x.productOrderItem ?? []).filter((i: any) => !["completed", "cancelled", "rejected"].includes(i.state)).map((i: any) => i.product?.id)));
  const rows: Candidate[] = repo.list(C.product[0], C.product[1], (p) => p.productOffering?.id === offeringId && live(p, today)).map((p) => {
    const acc = getAccount(p.billingAccount?.id);
    const cur = productPriceOn(p, offeringId, today);
    const cEnd = contractEnd(p);
    const base = { productId: p.id, accountId: p.billingAccount?.id, customer: acc ? getCustomer(acc.customer_id)?.name ?? null : null, paymentType: acc?.payment_type ?? null,
      currentMinor: cur?.amountMinor ?? null, newMinor: t.gross, contractMonths: contractOf(p) ?? null, contractEnd: cEnd ?? null };
    const day = billingDayOnOrAfter(p, cEnd && cEnd > from ? cEnd : from) ?? null;
    const no = (reason: string) => ({ ...base, date: day, eligible: false, reason });
    if (cur?.popId === popId) return no("уже на этой цене");
    if (pending.has(p.id)) return no("уже в другом переводе на согласовании");
    if (historyOf(p).some((h) => h.from > today)) return no("перевод на другую цену уже назначен");
    if (!priceVersions(offeringId, contractOf(p)).some((v) => v.popId === popId)) return no(contractOf(p) === 0 ? "цена для договора со сроком, а абонент без договора" : "цена без договора, а у абонента договор");
    if (!day) return no("нет расчётного дня (подписка ещё не списывалась)");
    if (cEnd && cEnd > from) return no(`договор до ${addDays(cEnd, -1)}: перевод не раньше ${day} (F1)`);
    if (dateOf(p.terminationDate) && day >= dateOf(p.terminationDate)!) return no("подписка закрывается раньше даты перевода");
    return { ...base, date: day, eligible: true, reason: null };
  });
  const ok = rows.filter((r) => r.eligible);
  return { offeringId, offeringName: t.o.name, popId, version: String(t.pop.version ?? ""), newMinor: t.gross, priceFrom: t.from, noticeDays: noticeDays(), notBefore: from,
    rows, eligible: ok.length, deltaMinor: ok.reduce((a, r) => a + (r.newMinor - (r.currentMinor ?? 0)), 0) };
}

const openOrders = () => repo.list(C.order[0], C.order[1], (x) => x.category === CATEGORY && ["held", "inProgress"].includes(x.state));

/** продакт создаёт перевод: заказ TMF622 на согласовании (экран 9.5а, шаг 3) */
export function createPriceChange(offeringId: string, body: any) {
  requirePermission("catalog", "Перевод абонентов на новую цену (H2)");
  const a = actor();
  const popId = String(body?.popId ?? "");
  const notBefore = body?.notBefore ? String(body.notBefore) : undefined;
  if (notBefore && !isDate(notBefore)) throw bad(422, "notBefore — дата ГГГГ-ММ-ДД", "INVALID_DATE");
  const minDay = addDays(clock.today(), noticeDays());
  if (notBefore && notBefore < minDay) throw bad(422, `Перевод не раньше ${minDay}: абонента уведомляют за ${noticeDays()} дн. (F2)`, "NOTICE_PERIOD");
  const c = candidates(offeringId, popId, notBefore);
  const want: string[] | undefined = Array.isArray(body?.productIds) ? body.productIds.map(String) : undefined;
  const picked = want ? want.map((id) => c.rows.find((r) => r.productId === id) ?? ({ productId: id, eligible: false, reason: "не подписка этого тарифа" } as any)) : c.rows.filter((r) => r.eligible);
  const no = picked.filter((r: any) => !r.eligible);
  if (no.length) throw bad(422, `Не переводятся: ${no.map((r: any) => `${r.productId} — ${r.reason}`).join("; ")}`, "NOT_ELIGIBLE");
  if (!picked.length) throw bad(422, `На тарифе «${c.offeringName}» некого переводить на ${fmt(c.newMinor)}`, "NOTHING_TO_CHANGE");
  const id = seqId("SO");
  const popRef = { id: popId, href: hrefOf(C.pop[0], C.pop[1], popId), name: `v${c.version}`, "@referredType": "ProductOfferingPrice" };
  const delta = picked.reduce((s: number, r: Candidate) => s + (r.newMinor - (r.currentMinor ?? 0)), 0);
  repo.upsert(C.order[0], C.order[1], {
    id, category: CATEGORY, priority: "4",
    description: `Перевод на новую цену: «${c.offeringName}» v${c.version} ${fmt(c.newMinor)}/мес, ${picked.length} подписок, с расчётного дня не раньше ${c.notBefore}; выручка ${delta >= 0 ? "+" : ""}${fmt(delta)}/мес`,
    state: "held", orderDate: clock.nowIso(), requestedStartDate: localDateTime(c.notBefore),
    channel: [{ id: "BILLING", name: "billing", "@referredType": "SalesChannel" }],
    note: [{ author: a.name, date: clock.nowUtc(), text: String(body?.reason ?? "").trim() || "Перевод действующих абонентов на новую цену (H2)" }],
    approvalStatus: "pendingReview",
    approval: [{ role: "author", decision: "submitted", party: partyOf(a), date: clock.nowUtc(), version: "1" }],
    productOrderItem: picked.map((r: Candidate, i: number) => {
      const p = repo.get(C.product[0], C.product[1], r.productId);
      return { id: String(i + 1), action: "modify", state: "held",
        billingAccount: { id: r.accountId, href: hrefOf(C.account[0], C.account[1], r.accountId), "@referredType": "BillingAccount" },
        productOffering: ref(C.offering, offeringId, c.offeringName),
        product: { id: p.id, href: p.href, name: p.name, productCharacteristic: [{ name: "priceChangeDate", valueType: "date", value: r.date }], "@referredType": "Product" },
        itemPrice: [{ priceType: "recurring", recurringChargePeriod: "month", name: `было ${r.currentMinor == null ? "—" : fmt(r.currentMinor)}`,
          price: { taxIncludedAmount: { unit: "KZT", value: r.newMinor / 100 } }, productOfferingPrice: popRef }] };
    }),
  });
  journal(null, "APPROVAL", `Тариф «${c.offeringName}»: перевод ${picked.length} подписок на ${fmt(c.newMinor)} (заказ ${id}) отправлен на согласование — финансы и юрист, затем руководитель — ${a.name}`, { refType: "ProductOffering", refId: offeringId });
  return repo.get(C.order[0], C.order[1], id);
}

const itemDate = (i: any) => String((i.product?.productCharacteristic ?? []).find((c: any) => c.name === "priceChangeDate")?.value ?? "");
const itemPop = (i: any) => String(i.itemPrice?.[0]?.productOfferingPrice?.id ?? "");
const itemMinor = (i: any) => Math.round(Number(i.itemPrice?.[0]?.price?.taxIncludedAmount?.value ?? 0) * 100);
const withDate = (i: any, d: string) => ({ ...i, product: { ...i.product, productCharacteristic: [{ name: "priceChangeDate", valueType: "date", value: d }] } });

/* ───────────── визы: PATCH /productOrder/{id} ───────────── */

function beforePatch(next: any, prev: any, patch: any) {
  if (prev?.category !== CATEGORY) return;
  const a = actor();
  if (a.role === "system") return;
  patch = patch ?? {};
  const changed = Object.keys({ ...prev, ...next }).filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
  if (!("approval" in patch)) {
    if (!changed.length) return;
    throw bad(409, `Перевод на новую цену ${prev.id} меняется только визами (approval); другой состав — новым переводом`, "ORDER_MANAGED");
  }
  const content = changed.filter((k) => !WORKFLOW.has(k));
  if (content.length || Object.keys(patch).some((k) => k !== "approval")) throw bad(422, `Виза ставится отдельным запросом, без других изменений (${[...content, ...Object.keys(patch).filter((k) => k !== "approval")].join(", ")})`, "APPROVAL_HISTORY");
  const stage = String(prev.approvalStatus ?? "");
  const before = prev.approval ?? [], after = Array.isArray(next.approval) ? next.approval : [];
  if (after.length !== before.length + 1 || JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before))
    throw bad(422, "approval: передайте весь журнал виз и одну новую запись в конце; прежние записи не меняются", "APPROVAL_HISTORY");
  const e = after[after.length - 1] ?? {};
  const role = String(e.role ?? ""), decision = String(e.decision ?? "");
  if (!["finance", "legal", "head"].includes(role)) throw bad(422, "Роль визы перевода на новую цену: finance, legal, head (решение PO 21.12)", "APPROVAL_ROLE");
  if (!["approved", "rejected"].includes(decision)) throw bad(422, "decision: approved | rejected", "APPROVAL_DECISION");
  if (!STAGE[stage]?.includes(role))
    throw bad(409, `Перевод ${prev.id} — ${PRICE_CHANGE_LABEL[stage] ?? stage}: ${STAGE[stage] ? `сейчас ждёт визы: ${STAGE[stage].map((x) => APPROVAL_ROLES[x].label).join(", ")}` : "визы больше не ставятся"}`, "APPROVAL_STAGE");
  const r = APPROVAL_ROLES[role];
  requirePermission(r.fn, `Виза «${r.label}» на перевод абонентов на новую цену`);
  if (before.some((x: any) => x.role === "author" && x.party?.login === a.id)) throw bad(403, `Виза «${r.label}»: автор перевода его не согласует — нужен другой сотрудник (принцип четырёх глаз)`, "FOUR_EYES");
  if (before.some((x: any) => x.role !== "author" && x.party?.login === a.id)) throw bad(403, `${a.name} уже поставил визу на этот перевод: каждую визу ставит другой человек (решение E2)`, "FOUR_EYES");
  if (before.some((x: any) => x.role === role && x.decision === "approved")) throw bad(409, `Виза «${r.label}» на этот перевод уже есть`, "APPROVAL_DONE");
  const comment = String(e.comment ?? "").trim();
  if (decision === "rejected" && !comment) throw bad(422, "Отказ — с комментарием: почему переводить нельзя", "COMMENT_REQUIRED");
  next.approval = [...before, { role, decision, party: partyOf(a), date: clock.nowUtc(), version: "1", ...(comment ? { comment } : {}) }];
  const items = prev.productOrderItem ?? [];
  if (decision === "rejected") {
    Object.assign(next, { approvalStatus: "rejected", state: "rejected", completionDate: clock.nowIso(), productOrderItem: items.map((i: any) => ({ ...i, state: "rejected" })),
      note: [...(prev.note ?? []), { author: a.name, date: clock.nowUtc(), text: `Отказ — ${r.label}: ${comment}` }] });
    journal(null, "APPROVAL", `Перевод на новую цену ${prev.id} отклонён — ${r.label} (${a.name}): ${comment}. Цены абонентов не меняются`, { refType: "ProductOrder", refId: prev.id });
    return;
  }
  const got = new Set([...before, next.approval[next.approval.length - 1]].filter((x: any) => x.decision === "approved").map((x: any) => x.role));
  if (stage === "pendingReview") {
    if (STAGE.pendingReview.every((x) => got.has(x))) next.approvalStatus = "pendingFinal";
    journal(null, "APPROVAL", `Перевод на новую цену ${prev.id}: виза «${r.label}» — ${a.name}${next.approvalStatus === "pendingFinal" ? ", ждёт руководителя" : ""}`, { refType: "ProductOrder", refId: prev.id });
    return;
  }
  // руководитель утвердил: уведомление уходит сегодня — дата каждой подписки не раньше «сегодня + срок уведомления» и её расчётный день
  const today = clock.today(), minDay = addDays(today, noticeDays());
  const notes: any[] = [];
  next.productOrderItem = items.map((i: any) => {
    const p = repo.get(C.product[0], C.product[1], String(i.product?.id ?? ""));
    const skip = (why: string) => { notes.push({ author: "billing", date: clock.nowUtc(), text: `Позиция ${i.id} (${i.product?.id}): пропущена — ${why}` }); return { ...i, state: "cancelled" }; };
    if (!p || !live(p, today)) return skip("подписка закрыта");
    if (p.productOffering?.id !== i.productOffering?.id) return skip("тариф подписки сменился");
    if (historyOf(p).some((h) => h.from > today)) return skip("перевод на другую цену уже назначен");
    const cEnd = contractEnd(p);
    let d = itemDate(i);
    const floor = [d, minDay, cEnd ?? ""].sort().pop()!;
    if (floor > d) d = billingDayOnOrAfter(p, floor) ?? floor;
    const charged = lastChargedDate(p.id);
    if (charged && d <= charged) { const n = billingDayOnOrAfter(p, addDays(charged, 1)); if (!n) return skip(`период по ${charged} уже начислен`); d = n; }
    return { ...withDate(i, d), state: "inProgress" };
  });
  const going = next.productOrderItem.filter((i: any) => i.state === "inProgress");
  Object.assign(next, { approvalStatus: "approved", state: going.length ? "inProgress" : "failed", note: [...(prev.note ?? []), ...notes], ...(going.length ? {} : { completionDate: clock.nowIso() }) });
}

/** после утверждения: история цены на подписке (биллинг считает по ней) и уведомление TMF681 абоненту */
function afterPatch(doc: any, prev: any) {
  if (doc?.category !== CATEGORY || prev?.approvalStatus === "approved" || doc.approvalStatus !== "approved") return;
  const who = actor().name;
  let n = 0;
  for (const i of doc.productOrderItem ?? []) {
    if (i.state !== "inProgress") continue;
    const p = repo.get(C.product[0], C.product[1], String(i.product.id));
    const from = itemDate(i), popId = itemPop(i), was = productPriceOn(p, p.productOffering.id, addDays(from, -1));
    const entry = { from, productOfferingPrice: popId, previous: was?.popId ?? null, productOrder: doc.id };
    repo.upsert(C.product[0], C.product[1], { ...p, productCharacteristic: setChars(p.productCharacteristic, { priceHistory: [...historyOf(p), entry] }) }, { silent: true });
    const d = `${from.slice(8, 10)}.${from.slice(5, 7)}.${from.slice(0, 4)}`;
    notify(String(i.billingAccount?.id ?? p.billingAccount.id), "price_change", `pricechange:${doc.id}:${p.id}`,
      `С ${d} абонентская плата по тарифу «${p.name}» — ${fmt(itemMinor(i))} в месяц (сейчас ${was ? fmt(was.amountMinor) : "—"}). Вопросы — в поддержку в приложении.`,
      { subject: "Изменение абонентской платы", priority: "high" });
    n++;
  }
  journal(null, "PRICE_VERSION", `Перевод на новую цену ${doc.id} утверждён (${who}): ${n} подписок, уведомления отправлены; цена меняется с расчётного дня каждого абонента`, { refType: "ProductOrder", refId: doc.id });
}

/** ежедневно (00:00): в день перевода ссылка productPrice подписки — на новую версию цены, позиция заказа исполнена */
export function applyDuePriceChanges(today = clock.today()) {
  let applied = 0;
  for (const o of repo.list(C.order[0], C.order[1], (x) => x.category === CATEGORY && x.state === "inProgress")) {
    const notes: any[] = [];
    const items = (o.productOrderItem ?? []).map((i: any) => {
      if (i.state !== "inProgress" || itemDate(i) > today) return i;
      const p = repo.get(C.product[0], C.product[1], String(i.product?.id ?? ""));
      if (!p || !live(p, itemDate(i)) || !historyOf(p).some((h) => h.productOrder === o.id)) {
        notes.push({ author: "billing", date: clock.nowUtc(), text: `Позиция ${i.id} (${i.product?.id}): не исполнена — подписка закрыта до даты перевода` });
        return { ...i, state: "cancelled" };
      }
      const pp = (p.productPrice ?? []).map((x: any) => x.priceType === "recurring"
        ? { ...x, price: { ...(x.price ?? {}), taxIncludedAmount: { unit: "KZT", value: itemMinor(i) / 100 } }, productOfferingPrice: i.itemPrice[0].productOfferingPrice } : x);
      repo.upsert(C.product[0], C.product[1], { ...p, productPrice: pp }, { silent: true });
      journal(p.billingAccount?.id ?? null, "PRICE_VERSION", `«${p.name}»: с ${itemDate(i)} абонентская плата ${fmt(itemMinor(i))}/мес (перевод ${o.id}, H2)`, { refType: "Product", refId: p.id });
      applied++;
      return { ...i, state: "completed" };
    });
    const open = items.some((i: any) => i.state === "inProgress");
    const anyDone = items.some((i: any) => i.state === "completed");
    repo.upsert(C.order[0], C.order[1], { ...o, productOrderItem: items, note: [...(o.note ?? []), ...notes],
      ...(open ? {} : { state: items.every((i: any) => ["completed"].includes(i.state)) ? "completed" : anyDone ? "partial" : "failed", completionDate: clock.nowIso() }) }, { silent: true });
  }
  return applied;
}

/** для консоли: переводы тарифа */
export const priceChangesOf = (offeringId: string) => repo.list(C.order[0], C.order[1], (x) => x.category === CATEGORY && (x.productOrderItem ?? []).some((i: any) => i.productOffering?.id === offeringId))
  .sort((a, b) => String(b.orderDate).localeCompare(String(a.orderDate)) || String(b.id).localeCompare(String(a.id))).slice(0, 5).map((x) => {
    const items = x.productOrderItem ?? [];
    const first = items[0];
    return { id: x.id, state: x.state, approvalStatus: x.approvalStatus, approval: x.approval ?? [], notBefore: dateOf(x.requestedStartDate) ?? null, description: x.description,
      popId: first ? itemPop(first) : null, newMinor: first ? itemMinor(first) : null, note: x.note ?? [],
      items: items.map((i: any) => ({ productId: i.product?.id, accountId: i.billingAccount?.id, date: itemDate(i), state: i.state, was: i.itemPrice?.[0]?.name ?? null })) };
  });

export const canSeePriceChanges = () => can("catalog") || Object.values(APPROVAL_ROLES).some((r) => can(r.fn));

export function registerPriceChangeHooks() {
  repo.on(C.order[0], C.order[1], "beforePatch", (next, ctx) => beforePatch(next, ctx.prev, ctx.patch));
  repo.on(C.order[0], C.order[1], "afterPatch", (doc, ctx) => afterPatch(doc, ctx.prev));
}
