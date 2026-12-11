/**
 * «Атлас сети» (handoff OSS/WFM, screen 3): village → OLT → 1st-cascade node → ОРК 1×8 → ports → house / flats.
 * TM Forum: node and ОРК — Resource (TMF639) of a ResourceSpecification (TMF634: муфта ОМСп/ОПСп, шкаф ОРШ, «без узла»),
 * the house — GeographicSite (TMF674), the service on a port — the TMF637 product of the billing.
 *
 * Sources, in this order:
 *  - Маншук, ОРК on poles: the ВПТС as-built scheme (public/map/manshuk-vpts.json, coverage.ts) — 14 cabinets 50/001(1)/1…(2)/6,
 *    their poles and the houses each one serves; the port of a house is taken by its live subscription (TMF637 product with
 *    place = the house): active / suspended → «занят», ordered (not yet active) → «бронь».
 *    Ports are numbered in the order the houses were connected (the scheme does not give port numbers).
 *  - pole numbers, the 1st-cascade nodes and the scheme geometry: the ВПТС «Маншук» scheme (via the handoff mockup);
 *  - ОРК inside buildings, the apartment houses and the second (fictional) village: the handoff mockup as it is (ATLAS_MOCK).
 */
import { repo } from "../engine/repo.ts";
import { ATLAS_MOCK as M } from "../api/atlas-data.ts";
import { C } from "./common.ts";
import { charOf } from "./accounts.ts";
import { manshuk } from "./coverage.ts";

type Port = { n: number; state: "free" | "res" | "occ" | "ont" | "off" | "bad"; address?: string | null; addressId?: string | null; ont?: string | null;
  service?: string | null; status?: string | null; product?: string | null; account?: string | null; order?: string | null; flat?: number | null };
type Ork = { id: string; short: string; where: string; pole?: string | null; ports: Port[]; house?: string | null; source: "map" | "mock" };
type Group = { id: string; type: string; name: string; place: string; pon: string; building?: boolean; alarm?: boolean; ork: Ork[] };

const addr = (st: string, nr: string | number, flat?: number) => `${M.streets[st] ?? st}, ${nr}${flat ? `, кв. ${flat}` : ""}`;
const LIVE = ["active", "suspended", "pendingActive", "created", "pendingTerminate"];

/** 1st-cascade node of a map cabinet «1/3» → ОМСп №1, «2/x» → ОПСп №2 (the scheme: ОРК 50/001(1)/… and 50/001(2)/…) */
const NODE_OF: Record<string, { id: string; type: string; name: string; place: string; pon: string }> = {
  "1": { id: "ОМСп №1", type: "omsp", name: "ККС у акимата", place: "1-й каскад · кабели PON50/05 · север и восток села", pon: "0/1/1" },
  "2": { id: "ОПСп №2", type: "opsp", name: "ККС у ФАП", place: "1-й каскад · кабели PON50/06 · запад и юг села", pon: "0/1/2" },
};

function orderOfProduct(): Map<string, string> {
  const m = new Map<string, string>();
  for (const o of repo.list(C.order[0], C.order[1])) for (const i of o.productOrderItem ?? []) if (i.product?.id && !m.has(i.product.id)) m.set(i.product.id, o.id);
  return m;
}

function manshukGroups(): Group[] {
  const { scheme, addresses } = manshuk();
  if (!scheme) return [];
  const prods = repo.list(C.product[0], C.product[1], (p) => LIVE.includes(p.status));
  const byPlace = new Map<string, any[]>();
  for (const p of prods) for (const pl of p.place ?? []) byPlace.set(pl.id, [...(byPlace.get(pl.id) ?? []), p]);
  const orders = orderOfProduct();
  const groups = new Map<string, Group>();
  // the ОРКСПн on poles of the ВПТС scheme: 50/001(1)/… under ОМСп №1, 50/001(2)/… under ОПСп №2
  for (const cab of scheme.boxes as any[]) {
    const m = /\((\d)\)\/(\d+)/.exec(String(cab.name));
    const nd = m && NODE_OF[m[1]];
    if (!m || !nd) continue;
    const g = groups.get(m[1]) ?? { ...nd, ork: [] };
    groups.set(m[1], g);
    const houses = addresses.filter((a) => a.boxId === cab.id && !a.flats);
    const taken: Port[] = [];
    for (const a of houses) {
      const name = a.name.replace(/^с\.\s*Маншук,\s*/, "");
      const ps = (byPlace.get(a.id) ?? []).sort((x, y) => String(x.startDate ?? x.creationDate ?? "").localeCompare(String(y.startDate ?? y.creationDate ?? "")));
      const p = ps.find((x) => !["option"].includes(x.productOffering?.category ?? "")) ?? ps[0];
      if (p) {
        const st = p.status === "active" || p.status === "suspended" || p.status === "pendingTerminate" ? "occ" : "res";
        taken.push({ n: 0, state: st, address: name, addressId: a.id, ont: charOf(p, "ontSerial") ?? null, service: p.name, status: p.status, product: p.id, account: p.billingAccount?.id ?? null, order: orders.get(p.id) ?? null });
      }
    }
    const ports: Port[] = Array.from({ length: Number(cab.capacity || 8) }, (_, i) => taken[i] ? { ...taken[i], n: i + 1 } : { n: i + 1, state: cab.splitter ? "free" : "off" });
    const streets = [...new Set(houses.map((a) => a.street).filter(Boolean))];
    const pole = cab.pole ? String(cab.pole).replace(/^MNS-POLE-/, "").replace("-", "/") : null;
    g.ork.push({ id: cab.name.replace(/^ОРКСПн/, "ОРК"), short: `${m[1]}/${m[2]}`, pole, source: "map",
      where: `${pole ? `опора № ${pole}` : "опора уточняется"}${streets.length ? ` · ${streets.slice(0, 3).join(", ")}` : ""}${cab.splitter ? "" : " · сплиттер не установлен"}`, ports });
  }
  const out = [...groups.values()].map((g) => ({ ...g, ork: g.ork.sort((a, b) => a.short.localeCompare(b.short, "ru", { numeric: true })) }));
  // ОРК inside buildings: from the mockup (the network map has only the pole cabinets)
  const bg = M.buildingGroup;
  out.push({ id: bg.id, type: bg.type, name: bg.name, place: bg.place, pon: bg.pon, building: true, ork: bg.ork.map((k: any) => mockOrk(k)) });
  return out;
}

function mockOrk(k: any): Ork {
  return { id: k.id, short: k.id.replace(/^ОРК\s*/, ""), where: k.where, source: "mock", house: k.house ?? null,
    ports: (k.ports as string[]).map((s, i) => {
      const h = k.houses?.[i];
      const hs = k.house ? M.houses[k.house] : null;
      return { n: i + 1, state: s as Port["state"], address: h ? addr(h[0], h[1]) : hs ? `${hs.addr}, кв. ${i + 1}` : null, flat: hs ? i + 1 : null };
    }) };
}

export function atlasView() {
  const manshukG = manshukGroups();
  const demoG: Group[] = M.demoGroups.map((g: any) => ({ id: g.id, type: g.type, name: g.name, place: g.place, pon: g.pon, building: !!g.building, ork: g.ork.map(mockOrk) }));
  const villages = [
    { id: "manshuk", ...M.villages.manshuk, trunk: M.village.trunk, groups: manshukG },
    { id: "demo", ...M.villages.demo, groups: demoG },
  ].map((v) => {
    const all = v.groups.flatMap((g: Group) => g.ork.flatMap((k) => k.ports));
    const count = (s: string) => all.filter((p: Port) => p.state === s).length;
    return { ...v, stats: { ork: v.groups.reduce((a: number, g: Group) => a + g.ork.length, 0), poles: v.poles || null, ports: all.length, free: count("free"), occ: count("occ"), res: count("res"), ont: count("ont"), off: count("off"), bad: count("bad") } };
  });
  return {
    villages, nodeTypes: M.nodeTypes, houses: Object.values(M.houses).map((h: any) => ({ id: h.id, addr: h.addr, rka: h.rka, entr: h.entr })),
    scheme: M.scheme, source: { map: "исполнительная схема ВПТС «Маншук» (public/map/manshuk-vpts.json)", scheme: "исполнительная схема ВПТС «Маншук»" },
  };
}
