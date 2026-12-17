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
import { repo } from "../engine/repo.ts";
import { C } from "./common.ts";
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
