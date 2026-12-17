/**
 * The one list of houses and streets of с. Маншук for billing AND the tech module (the user's decision, 11.12.2026):
 * the as-built scheme «ВПТС итог.» that the tech module loads (dalacom-tech-accounting/db/seed-manshuk.json).
 * This script copies what billing needs from it, nothing added:
 *   public/map/manshuk-vpts.json — addresses (TMF673, id = the tech ADDR-MNS-… id), the serving cabinet (TMF645 feasibility),
 *   cabinets, poles, manholes, cable routes and the street names, for src/domain/coverage.ts and for the app map (web/app/vmap.tsx).
 *
 *   npm run vpts:import                   (VPTS_SRC=<path to seed-manshuk.json>; default: TECH_DIR/db, else oss/db)
 *
 * Feasibility of a house — the same rule coverage.ts used for the old illustrated map:
 *   a school / ФАП / admin building → «social» (connected by the operator through its ОРК);
 *   the scheme names a serving cabinet → «confirmed»; no cabinet («не в зоне шкафа») → «out_of_zone».
 * The scheme's own «mdu» block (a house on «ул. Восточная, 11») is NOT imported: the real places of the two apartment blocks
 * come from the user later — they are added in one place, MDU in src/domain/coverage.ts.
 * Coordinates are the scheme's (bound to OpenStreetMap streets, about ±20 m). Street lines are not on the scheme:
 * a street is shown by its name at its houses.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const TECH_DIR = process.env.TECH_DIR ?? join(process.env.USERPROFILE ?? process.env.HOME ?? "", "OneDrive - AUYLTELECOM LLP", "Рабочий стол", "DALACOM", "dalacom-tech-accounting");
const SRC = process.env.VPTS_SRC ?? [join(TECH_DIR, "db", "seed-manshuk.json"), join(ROOT, "oss", "db", "seed-manshuk.json")].find((f) => existsSync(f));
if (!SRC || !existsSync(SRC)) { console.log("Схема ВПТС не найдена: укажите VPTS_SRC=<путь к seed-manshuk.json>"); process.exit(2); }
const OUT = join(ROOT, "public", "map", "manshuk-vpts.json");
const s = JSON.parse(readFileSync(SRC, "utf8"));
const need = ["locality", "streets", "buildings", "addresses", "boxes", "structures", "cable_segments"];
for (const k of need) if (!s[k]) { console.error(`✖ в схеме нет раздела «${k}»`); process.exit(1); }

const SOCIAL = ["школа", "ФАП", "админ"];
// local plane in metres around the middle of the houses: x to the east, y to the south (as on a screen)
const lats = s.buildings.map((b: any) => b.lat), lons = s.buildings.map((b: any) => b.lon);
const O = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2 };
const MY = 111320, MX = 111320 * Math.cos((O.lat * Math.PI) / 180);
const r1 = (v: number) => Math.round(v * 10) / 10;
const xy = (lat: number, lon: number) => [r1((lon - O.lon) * MX), r1((O.lat - lat) * MY)];

const bld = new Map<string, any>(s.buildings.map((b: any) => [b.id, b]));
const box = new Map<string, any>(s.boxes.map((b: any) => [b.id, b]));
const streetOf = (name: string) => /ул\.\s*([^,]+),/.exec(name)?.[1]?.trim() ?? null;
const houses = s.addresses.map((a: any) => {
  const b = bld.get(a.location_id) ?? {};
  const c = a.serving_box_id ? box.get(a.serving_box_id) : undefined;
  // «… ввод 28.3 м до опоры 50/006 …» — the drop the scheme gives for the house
  const drop = /ввод\s+([\d.]+)\s*м\s+до\s+опоры\s+([\d/]+)/.exec(a.note ?? "");
  const kind = b.kind ?? "жилой";
  return {
    id: a.id, loc: a.location_id, code: b.code ?? null, name: a.name, street: streetOf(a.name), number: a.house ?? b.number ?? null,
    title: b.title ?? null, kind, lat: a.lat, lon: a.lon, p: xy(a.lat, a.lon),
    box: c ? c.id : null, cabinet: c ? c.name.replace(/^ОРКСПн\s*|^ОРК\s*/, "") : null,
    feasibility: SOCIAL.includes(kind) ? "social" : c ? "confirmed" : "out_of_zone",
    dropM: drop ? Number(drop[1]) : null, pole: drop ? drop[2] : null,
  };
});
const boxes = s.boxes.map((b: any) => ({
  id: b.id, name: b.name, short: b.name.replace(/^ОРКСПн\s*|^ОРК\s*/, ""), spec: b.spec, capacity: b.capacity ?? 0, splitter: b.splitter_id ?? null,
  lit: Object.keys(b.lit_ports ?? {}).length, where: b.location ?? null, pole: b.pole ?? null,
  ...(b.lat != null ? { lat: b.lat, lon: b.lon, p: xy(b.lat, b.lon) } : {}),
}));
const structures = s.structures.filter((x: any) => x.lat != null).map((x: any) => ({ id: x.id, kind: x.kind, name: x.name, p: xy(x.lat, x.lon) }));
const cables = s.cable_segments.filter((c: any) => (c.geometry ?? []).length > 1).map((c: any) => ({
  id: c.id, name: c.cable_name, fibers: c.fibers, lengthM: c.length_m ?? null, g: c.geometry.map(([lon, lat]: number[]) => xy(lat, lon)),
}));
// a street is the set of its houses on the scheme: its name is written at them (no line is drawn — the scheme has none)
const streets = s.streets.map((st: any) => {
  const name = String(st.name).replace(/^ул\.\s*/, "");
  const hs = houses.filter((h: any) => h.street === name);
  return { id: st.id, name: st.name, short: name, houses: hs.length };
});
const site = s.site?.lat != null ? { id: s.site.id, name: s.olt?.site ?? "АТС50", p: xy(s.site.lat, s.site.lon) } : null;
const all = [...houses.map((h: any) => h.p), ...boxes.filter((b: any) => b.p).map((b: any) => b.p), ...structures.map((x: any) => x.p)];
const bounds = [Math.min(...all.map((p: number[]) => p[0])), Math.min(...all.map((p: number[]) => p[1])), Math.max(...all.map((p: number[]) => p[0])), Math.max(...all.map((p: number[]) => p[1]))];

const out = {
  source: { scheme: "исполнительная схема «ВПТС итог.», стр. 9–10", file: "dalacom-tech-accounting/db/seed-manshuk.json", accuracyM: s.geo?.accuracy_m ?? null,
    note: s._comment ?? null, todo: s.todo ?? [] },
  locality: { id: s.locality.id, name: s.locality.name, kato: s.locality.kato ?? null, district: s.locality.district ?? null },
  origin: O, bounds, streets, houses, boxes, structures, cables, site,
};
writeFileSync(OUT, JSON.stringify(out) + "\n");
const n = (f: string) => houses.filter((h: any) => h.feasibility === f).length;
console.log(`✔ ВПТС «${out.locality.name}»: ${houses.length} адресов (у шкафа ${n("confirmed")}, вне зоны ${n("out_of_zone")}, соц. объекты ${n("social")}), ${streets.length} улиц, ${boxes.length} шкафов, ${structures.length} опор/колодцев, ${cables.length} участков кабеля → ${OUT}\n  источник: ${SRC}`);
