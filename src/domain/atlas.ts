/**
 * «Атлас сети» (handoff OSS/WFM, screen 3): village → OLT → 1st-cascade node → ОРК 1×8 → ports → house / flats.
 * TM Forum: node and ОРК — Resource (TMF639) of a ResourceSpecification (TMF634: муфта ОМСп/ОПСп, шкаф ОРШ, «без узла»),
 * the house — GeographicSite (TMF674), the service on a port — the TMF637 product of the billing.
 *
 * Sources, in this order:
 *  - Маншук, ОРК on poles: the GPON network map of the village (public/map/manshuk, coverage.ts) — 14 cabinets 1/1…2/6 and the
 *    houses each one serves; the port of a house is taken by its live subscription (TMF637 product with place = the house):
 *    active / suspended → «занят», ordered (not yet active) → «бронь», ONT preinstalled without a subscription → «ONT без услуги».
 *    Ports are numbered in the order the houses were connected (the map does not keep port numbers). A cabinet without a splitter
 *    on the map has its free outputs «не заведён».
 *  - pole numbers, the 1st-cascade nodes and the scheme geometry: the ВПТС «Маншук» scheme (via the handoff mockup);
 *  - ОРК inside buildings, the apartment houses and the second (fictional) village: the handoff mockup as it is (ATLAS_MOCK).
 */
import { repo } from "../engine/repo.ts";
import { ATLAS_MOCK as M } from "../api/atlas-data.ts";
import { C } from "./common.ts";
import { charOf } from "./accounts.ts";
import { manshuk, ontSerialOf, MANSHUK_ONT } from "./coverage.ts";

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
  const { map, addresses } = manshuk();
  if (!map) return [];
  const prods = repo.list(C.product[0], C.product[1], (p) => LIVE.includes(p.status));
  const byPlace = new Map<string, any[]>();
  for (const p of prods) for (const pl of p.place ?? []) byPlace.set(pl.id, [...(byPlace.get(pl.id) ?? []), p]);
  const orders = orderOfProduct();
  const addrOf = new Map(addresses.map((a) => [a.id, a]));
  const poleOf = new Map<string, string>((M.scheme.orks as any[]).map((k) => [k.id, k.pole]));
  const groups = new Map<string, Group>();
  for (const cab of map.cabinets as any[]) {
    const [node, nr] = String(cab.id).split("/");
    const nd = NODE_OF[node];
    if (!nd) continue;
    const g = groups.get(node) ?? { ...nd, ork: [] };
    groups.set(node, g);
    const schemeId = `50/001(${node})/${nr}`;
    const houses = (map.buildings as any[]).filter((b) => b.cabinet_id === cab.id);
    const taken: Port[] = [];
    for (const b of houses) {
      const id = `MNS-${b.id}`;
      const a = addrOf.get(id);
      const name = (a?.name ?? `${b.street ?? "улица уточняется"}, ${b.number ?? "б/н"}`).replace(/^Маншук,\s*/, "");
      const ps = (byPlace.get(id) ?? []).sort((x, y) => String(x.startDate ?? x.creationDate ?? "").localeCompare(String(y.startDate ?? y.creationDate ?? "")));
      const p = ps.find((x) => !["option"].includes(x.productOffering?.category ?? "")) ?? ps[0];
      if (p) {
        const st = p.status === "active" || p.status === "suspended" || p.status === "pendingTerminate" ? "occ" : "res";
        taken.push({ n: 0, state: st, address: name, addressId: id, ont: charOf(p, "ontSerial") ?? (MANSHUK_ONT.includes(id) ? ontSerialOf(id) : null), service: p.name, status: p.status, product: p.id, account: p.billingAccount?.id ?? null, order: orders.get(p.id) ?? null });
      } else if (MANSHUK_ONT.includes(id)) taken.push({ n: 0, state: "ont", address: name, addressId: id, ont: ontSerialOf(id), service: "WELCOME-1M · ONT без услуги" });
    }
    const ports: Port[] = Array.from({ length: Number(cab.ports ?? 8) }, (_, i) => taken[i] ? { ...taken[i], n: i + 1 } : { n: i + 1, state: cab.splitter === false ? "off" : "free" });
    const streets = [...new Set(houses.map((b) => b.street).filter(Boolean))];
    g.ork.push({ id: `ОРК ${schemeId}`, short: cab.id, pole: poleOf.get(schemeId) ?? null, source: "map",
      where: `${poleOf.get(schemeId) ? `опора № ${poleOf.get(schemeId)}` : "опора уточняется"}${streets.length ? ` · ${streets.slice(0, 3).join(", ")}` : ""}${cab.splitter === false ? " · сплиттер не установлен" : ""}`, ports });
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
    scheme: M.scheme, source: { map: "public/map/manshuk (карта сети GPON)", scheme: "исполнительная схема ВПТС «Маншук»" },
  };
}
