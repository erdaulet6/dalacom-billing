  /**
 * 17.12.2026: перенос каталога на работающий биллинг по решениям PO 15.12 (docs/PRODUCT_CATALOG.md, R1–R6, D1–D5).
 * Новый каталог (Dalacom 100/300/500 со сроками, пилотный тариф, SIM, ТВ+, пакет) раньше заводился только при создании базы с нуля.
 * Перенос — один раз, при запуске (признак: в каталоге есть PO-DAL100):
 *  - недостающие документы TMF620/TMF651 заводятся из определений каталога (seedCatalog);
 *  - уже существующие документы остаются такими, как их довели в консоли (опции, привязки, версии цен), — меняется только
 *    статус по решениям PO: что в новом каталоге Retired (Welcome NET-1, старые сетки), снимается с продажи;
 *  - прежние сетки и Welcome (R1, R2) — Retired по дате окончания продаж из каталога (retireOfferings, как при посеве демо);
 *  - старая сетка «тариф × срок» PO-DAL100/200/500-NONE/12M/24M/36M — Retired (R3, R6, D1: одно предложение на скорость);
 *  - категории и витринный каталог: прежние ссылки + новые (предложения, заведённые в консоли, не теряются).
 * Ничего не удаляется: действующие продукты TMF637 остаются на своём предложении и своей цене (F1, Q8).
 */
import { clock, localDateTime } from "../clock.ts";
import { all } from "../db.ts";
import { repo } from "../engine/repo.ts";
import { store } from "../engine/store.ts";
import { C, ref } from "./common.ts";
import { catalogDefinition, retireOfferings, seedCatalog } from "./seed.ts";

const OLD_GRID = /^PO-DAL(100|200|500)-(NONE|12M|24M|36M)$/;
const COLLS: Array<[string, string]> = [[C.offering[0], C.offering[1]], [C.pop[0], C.pop[1]], ["TMF620", "/category"], ["TMF620", "/catalog"], ["TMF620", "/productSpecification"], ["TMF651", "/agreementSpecification"]];

export function migrateCatalogPO() {
  if (repo.get(C.offering[0], C.offering[1], "PO-DAL100")) return null;          // уже перенесено (или база создана по новому каталогу)
  const existing = repo.list(C.offering[0], C.offering[1]);
  if (!existing.length) return null;                                             // пустая база: каталог заведёт посев демо / стенда
  const before = new Map<string, any>();
  for (const [api, coll] of COLLS) for (const d of repo.list(api, coll)) before.set(`${api}${coll}|${d.id}`, d);
  seedCatalog();
  const now = clock.nowUtc();
  const def = new Map(catalogDefinition().map((t) => [t.id, t]));
  const added: string[] = [], retired: string[] = [];
  for (const t of def.values()) if (!before.has(`${C.offering[0]}${C.offering[1]}|${t.id}`)) added.push(t.id);
  // прежние документы — как были; у предложений — статус по решениям PO
  for (const [key, old] of before) {
    const [path] = key.split("|");
    const api = path.slice(0, 6), coll = path.slice(6);
    let doc = old;
    if (api === C.offering[0] && coll === C.offering[1]) {
      const d = def.get(old.id);
      const fresh = repo.get(api, coll, old.id);
      if (d && d.status === "Retired" && old.lifecycleStatus !== "Retired") {
        doc = { ...old, lifecycleStatus: "Retired", isSellable: false, validFor: { ...old.validFor, endDateTime: fresh?.validFor?.endDateTime ?? localDateTime(clock.today()) }, lastUpdate: now };
        retired.push(old.id);
      }
    }
    if (coll === "/category" || coll === "/catalog") {
      const fresh = repo.get(api, coll, old.id);
      const field = coll === "/category" ? "productOffering" : "category";
      const union = new Map<string, any>();
      for (const r of [...(old[field] ?? []), ...(fresh?.[field] ?? [])]) if (!OLD_GRID.test(r.id)) union.set(r.id, r);
      doc = { ...(fresh ?? old), ...old, [field]: [...union.values()], lastUpdate: now };
    }
    repo.upsert(api, coll, doc, { silent: true });
  }
  // R1, R2: прежние сетки и Welcome NET-1 — Retired по дате окончания продаж из каталога (как при посеве демо: retireOfferings)
  const sale = new Set(repo.list(C.offering[0], C.offering[1], (x: any) => x.lifecycleStatus !== "Retired").map((x: any) => x.id));
  retireOfferings(clock.today());
  for (const id of sale) if (repo.get(C.offering[0], C.offering[1], id)?.lifecycleStatus === "Retired" && !retired.includes(id)) retired.push(id);
  // старая сетка «тариф × срок» — снята с продажи (одно предложение на скорость, срок фиксирует цену)
  for (const o of repo.list(C.offering[0], C.offering[1], (x: any) => OLD_GRID.test(x.id) && x.lifecycleStatus !== "Retired")) {
    repo.upsert(C.offering[0], C.offering[1], { ...o, lifecycleStatus: "Retired", isSellable: false, validFor: { ...o.validFor, endDateTime: localDateTime(clock.today()) }, lastUpdate: now }, { silent: true });
    retired.push(o.id);
  }
  return { added, retired };
}

/** concepts that were never on sale: removed from the definitions, «In design» in a working database */
const OLD_DRAFTS = new Set(["MOB-START", "MOB-SMART", "MOB-PRO", "MOB-FAMILY"]);

/**
 * 22.12.2026 (решение пользователя): прежние сетки удалены из каталога совсем. В рабочей базе при запуске удаляются снятые с продажи
 * предложения TMF620, которых нет в определениях каталога и на которые не ссылается ни один документ вне каталога (подписка TMF637,
 * заказ TMF622, счёт, договор…), вместе с их ценами (productOfferingPrice) и спецификациями, на которые больше никто не ссылается;
 * ссылки на них убираются из категорий, витринного каталога и пакетов. Предложение с подпиской остаётся (F1, Q8). Повтор ничего не меняет.
 * Концепты мобильной связи DALA Start / Smart / Pro / Family+ в продажу не выходили и стоят «In design», а не Retired — они удаляются
 * по списку кодов; остальные черновики (их заводит продакт в консоли) не трогаются.
 */
export function purgeRetiredOfferings() {
  const keep = new Set(catalogDefinition().map((t) => t.id));
  const offers = repo.list(C.offering[0], C.offering[1]);
  const candidates = offers.filter((o: any) => !keep.has(o.id) && (o.lifecycleStatus === "Retired" || (o.lifecycleStatus === "In design" && OLD_DRAFTS.has(o.id))));
  if (!candidates.length) return null;
  const CATALOG = new Set(["TMF620/productOffering", "TMF620/productOfferingPrice", "TMF620/productSpecification", "TMF620/category", "TMF620/catalog", "TMF651/agreementSpecification", "TMF671/promotion", "TMF738/partyRevSharingModel"]);
  // every document outside the catalogue, as text: a reference anywhere keeps the offering (and its prices)
  const outside = (all<any>("SELECT api, coll, body FROM res") as any[]).filter((r) => !CATALOG.has(`${r.api}${r.coll}`)).map((r) => r.body as string).join("\n");
  const used = (id: string) => outside.includes(`"${id}"`);
  const gone = new Set<string>(), prices = new Set<string>();
  for (const o of candidates) {
    const pops = (o.productOfferingPrice ?? []).map((p: any) => p.id).filter(Boolean);
    if (used(o.id) || pops.some(used)) continue;
    gone.add(o.id);
    for (const p of pops) prices.add(p);
  }
  if (!gone.size) return null;
  // prices of the offerings removed (and of their promotion discounts) — when no remaining offering lists them
  for (const p of repo.list(C.pop[0], C.pop[1])) if (JSON.stringify(p).match(/"id":"([^"]+)"/g)?.some((m) => gone.has(m.slice(6, -1))) && !used(p.id)) prices.add(p.id);
  const left = offers.filter((o: any) => !gone.has(o.id));
  for (const o of left) for (const p of o.productOfferingPrice ?? []) prices.delete(p.id);
  for (const id of gone) store.delete(C.offering[0], C.offering[1], "", id);
  for (const id of prices) store.delete(C.pop[0], C.pop[1], "", id);
  // specifications nobody points to any more
  const specsUsed = new Set(left.map((o: any) => o.productSpecification?.id).filter(Boolean));
  const specs: string[] = [];
  for (const s of repo.list("TMF620", "/productSpecification")) if (!specsUsed.has(s.id) && !used(s.id) && candidates.some((o: any) => o.productSpecification?.id === s.id)) { store.delete("TMF620", "/productSpecification", "", s.id); specs.push(s.id); }
  // references from what stays: categories, the storefront catalogue, bundles, promotions
  const now = clock.nowUtc();
  const strip = (arr: any[] | undefined) => (arr ?? []).filter((r: any) => !gone.has(r?.id) && !prices.has(r?.id) && !gone.has(r?.productOffering?.id));
  for (const c of repo.list("TMF620", "/category")) if ((c.productOffering ?? []).some((r: any) => gone.has(r.id))) repo.upsert("TMF620", "/category", { ...c, productOffering: strip(c.productOffering), lastUpdate: now }, { silent: true });
  for (const o of left) if ((o.bundledProductOffering ?? []).some((r: any) => gone.has(r.id))) repo.upsert(C.offering[0], C.offering[1], { ...o, bundledProductOffering: strip(o.bundledProductOffering), lastUpdate: now }, { silent: true });
  // promotions (TMF671) and the installers' reward models (TMF738): array items that point to a removed offering or price go
  for (const [api, coll] of [["TMF671", "/promotion"], ["TMF738", "/partyRevSharingModel"]]) for (const pr of repo.list(api, coll)) {
    const s = JSON.stringify(pr);
    if (![...gone, ...prices].some((id) => s.includes(`"${id}"`))) continue;
    const hit = (x: any) => x && typeof x === "object" && [x.id, x.productOffering?.id, x.productOfferingPrice?.id].some((id) => gone.has(id) || prices.has(id));
    const clean = JSON.parse(s, (_k, v) => (Array.isArray(v) ? v.filter((x) => !hit(x)) : v));
    // the installers' work is the same on the current grid: the model lists the internet offerings on sale instead of the removed ones
    if (api === "TMF738") for (const it of clean.partyRevSharingModelItem ?? []) for (const inv of it.sharingModelItemInvolvement ?? []) {
      const have = new Set((inv.productOffering ?? []).map((r: any) => r.id));
      for (const o of left) if (o.isSellable && (o.category ?? []).some((c: any) => c.id === "CAT-INTERNET") && !o.isBundle && !have.has(o.id))
        (inv.productOffering ??= []).push({ ...ref(C.offering, o.id, o.name), "@type": "ProductOfferingRef", "@referredType": "ProductOffering" });
    }
    repo.upsert(api, coll, { ...clean, ...(pr.lastUpdate !== undefined ? { lastUpdate: now } : {}) }, { silent: true });
  }
  return { offerings: [...gone], prices: prices.size, specs };
}
