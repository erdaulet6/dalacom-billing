/**
 * «Сеть → Атлас сети» (15.12): рабочее место инженера на карте. Единый источник с «Обзором сети» и техвозможностью:
 *   порты и ОРК — тот же расчёт состояний (netoverview: занят / бронь / не введён / не разварен / неисправен …),
 *   логическая цепочка — слой TMF639 техучёта (techacc.chain / descendants: связи connectedTo, isContainedIn — сколько каскадов, столько звеньев),
 *   физическая трасса — участки кабеля исполнительной схемы (cable_segments: from_id → to_id, GeoJSON-геометрия), поиск пути по графу участков,
 *   техвозможность — checkAddress (TMF645), аварии — раздел «Аварии» (TMF656) и активные инциденты сети.
 * Ничего не дорисовывает: нет участка кабеля в учёте — «разрыв учёта» с координатами концов; нет координат — объект в списке без точки.
 */
import type { Db } from './db.ts';

type Ta = {
  chain: (id: string) => { id: string; complete: boolean; cascades: number; node: { kind: string; label: string; id?: string; name?: string; type?: { badge: string; name: string } }; items: Array<{ id: string; name: string; kind: string; holder: { id: string; name: string; kind: string } | null }> };
  descendants: (id: string) => Set<string>;
  nodeTypeOf: (id: string) => { id: string; name: string; badge: string } | null;
};
export type AtlasDeps = {
  ta: Ta;
  net: { compute: (t?: string, p?: string, box?: string | null) => any; box: (id: string) => any; territories: () => any[] };
  checkAddress: (id: string) => any;
  deviceStatus: (serial: string) => any;
  faults: () => { problems: any[] };
  logEvent: (ctx: any, e: { action: string; summary: string; data?: Record<string, unknown>; entity?: Record<string, unknown> }) => void;
  tx: <T>(fn: () => T) => T;
  fibers: (cable: string) => { fibers: number; recorded: number; used: number; free: number; reserved: number; damaged: number };
};
type Pt = { id: string; name: string; lat: number; lon: number };
const PRIV = ['admin', 'noc', 'crm_manager'];   // видят абонента (ФИО из заказа)

export function createAtlas(db: Db, d: AtlasDeps) {
  const all = <T>(sql: string, ...a: Array<string | number | null>) => db.prepare(sql).all(...a) as unknown as T[];
  const one = <T>(sql: string, ...a: Array<string | number | null>) => db.prepare(sql).get(...a) as unknown as T | undefined;
  const J = <T>(s: string | null | undefined, f: T): T => { try { return s ? JSON.parse(s) as T : f; } catch { return f; } };

  /* ───── кэш на последнее событие журнала (любое изменение сети пишет событие) ───── */
  let cacheKey = ''; const cache = new Map<string, unknown>();
  const memo = <T>(k: string, fn: () => T): T => {
    const key = `${one<{ n: number }>('SELECT max(id) n FROM events')?.n ?? 0}|${Math.floor(Date.now() / 60_000)}`;
    if (key !== cacheKey) { cache.clear(); cacheKey = key; }
    if (!cache.has(k)) cache.set(k, fn());
    return cache.get(k) as T;
  };

  /* ───── геометрия ───── */
  const structs = () => memo('structs', () => new Map(all<{ id: string; kind: string; name: string; lat: number | null; lon: number | null; parent_id: string | null; locality_id: string | null; note: string | null }>('SELECT id, kind, name, lat, lon, parent_id, locality_id, note FROM structures').map((s) => [s.id, s])));
  const boxGeo = () => memo('boxgeo', () => new Map(all<{ object_id: string; lat: number; lon: number }>(`SELECT object_id, lat, lon FROM geo_points WHERE object_type = 'box'`).map((g) => [g.object_id, g])));
  const oltGeo = () => memo('oltgeo', () => new Map(all<{ object_id: string; lat: number; lon: number }>(`SELECT object_id, lat, lon FROM geo_points WHERE object_type = 'olt'`).map((g) => [g.object_id, g])));
  const segs = () => memo('segs', () => all<{ id: string; cable_name: string; spec_id: string | null; fibers: number; from_id: string; to_id: string; length_m: number | null; geometry: string; locality_id: string | null; note: string | null }>('SELECT * FROM cable_segments ORDER BY id'));
  /** Режим симуляции демо-стенда: смоделированные участки (sim_cable_segments, признак SIMULATED) подключаются к графу трассы. Исполнительная схема не меняется. */
  let SIM = false;
  const simSegs = () => memo('simsegs', () => all<{ id: string; kind: string; from_id: string; to_id: string; geometry: string; length_m: number | null; reason: string }>('SELECT * FROM sim_cable_segments ORDER BY id'));
  const withSim = <T>(sim: boolean, fn: () => T): T => { const prev = SIM; SIM = sim; try { return fn(); } finally { SIM = prev; } };
  const graph = () => memo(`graph:${SIM}`, () => {
    const g = new Map<string, Array<{ to: string; seg: string }>>();
    if (SIM) for (const s of simSegs()) if (s.kind === 'link') { (g.get(s.from_id) ?? g.set(s.from_id, []).get(s.from_id)!).push({ to: s.to_id, seg: s.id }); (g.get(s.to_id) ?? g.set(s.to_id, []).get(s.to_id)!).push({ to: s.from_id, seg: s.id }); }
    for (const s of segs()) { (g.get(s.from_id) ?? g.set(s.from_id, []).get(s.from_id)!).push({ to: s.to_id, seg: s.id }); (g.get(s.to_id) ?? g.set(s.to_id, []).get(s.to_id)!).push({ to: s.from_id, seg: s.id }); }
    return g;
  });
  const boxRow = (id: string) => one<{ id: string; name: string; location: string | null; location_id: string | null; splitter_id: string | null; capacity: number; spec_id: string }>('SELECT * FROM boxes WHERE id = ?', id);
  const nameOf = (id: string): string => one<{ name: string }>(`SELECT name FROM olts WHERE id = ? UNION ALL SELECT name FROM olt_ports WHERE id = ? UNION ALL SELECT name FROM splitters WHERE id = ? UNION ALL SELECT name FROM boxes WHERE id = ? UNION ALL SELECT name FROM structures WHERE id = ? UNION ALL SELECT full_name FROM locations WHERE id = ?`, id, id, id, id, id, id)?.name ?? id;
  /** Где объект на карте: точка учёта (geo_points / structures / locations). Нет точки — null. */
  function geoOf(id: string): Pt | null {
    const st = structs().get(id); if (st?.lat != null) return { id, name: st.name, lat: st.lat, lon: st.lon! };
    const b = boxGeo().get(id); if (b) return { id, name: nameOf(id), lat: b.lat, lon: b.lon };
    const o = oltGeo().get(id); if (o) return { id, name: nameOf(id), lat: o.lat, lon: o.lon };
    const l = one<{ full_name: string; lat: number | null; lon: number | null }>('SELECT full_name, lat, lon FROM locations WHERE id = ?', id); if (l?.lat != null) return { id, name: l.full_name, lat: l.lat, lon: l.lon! };
    return null;
  }
  /** Узел графа кабелей, к которому физически относится элемент. Только по данным учёта:
   *  ОРК — сама (если на неё заведён участок) или её опора из записи места установки («опора 50/004»);
   *  сплиттер — муфта (её колодец) или ОРК, в которой он стоит; OLT и PON — узел связи с теми же координатами, что OLT. */
  function anchorOf(id: string): string | null {
    const g = graph();
    if (g.has(id)) return id;
    const st = structs().get(id);
    if (st) return st.parent_id && g.has(st.parent_id) ? st.parent_id : null;
    const b = boxRow(id);
    if (b) {
      const m = /опора\s*№?\s*([\d/]+)/i.exec(b.location ?? '');
      if (m) { for (const s of structs().values()) if (s.kind === 'pole' && s.name.replace(/\s/g, '').endsWith(m[1]) && g.has(s.id)) return s.id; }
      return null;
    }
    const sp = one<{ closure_id: string | null; olt_port_id: string }>('SELECT closure_id, olt_port_id FROM splitters WHERE id = ?', id);
    if (sp) {
      if (sp.closure_id) return anchorOf(sp.closure_id);
      const inBox = one<{ id: string }>('SELECT id FROM boxes WHERE splitter_id = ? LIMIT 1', id);   // сплиттер стоит в своей ОРК (любой каскад) — точка трассы та же, что у ОРК
      return inBox ? anchorOf(inBox.id) : null;
    }
    const op = one<{ olt_id: string }>('SELECT olt_id FROM olt_ports WHERE id = ?', id);
    const oltId = op?.olt_id ?? (one('SELECT 1 FROM olts WHERE id = ?', id) ? id : null);
    if (oltId) {
      const o = oltGeo().get(oltId); if (!o) return null;
      for (const s of structs().values()) if (s.kind === 'site' && s.lat === o.lat && s.lon === o.lon && g.has(s.id)) return s.id;
      for (const s of structs().values()) if (s.kind === 'site' && s.lat === o.lat && s.lon === o.lon) return s.id;
    }
    return null;
  }
  function bfs(a: string, b: string): string[] | null {
    if (a === b) return [];
    const g = graph(); if (!g.has(a) || !g.has(b)) return null;
    const prev = new Map<string, { from: string; seg: string }>(); const q = [a]; const seen = new Set([a]);
    while (q.length) {
      const cur = q.shift()!;
      if (cur === b) break;
      for (const e of g.get(cur) ?? []) if (!seen.has(e.to)) { seen.add(e.to); prev.set(e.to, { from: cur, seg: e.seg }); q.push(e.to); }
    }
    if (!prev.has(b)) return null;
    const out: string[] = []; let cur = b;
    while (cur !== a) { const p = prev.get(cur)!; out.push(p.seg); cur = p.from; }
    return out.reverse();
  }
  const cableKind = (s: { cable_name: string; from_id: string; to_id: string }) => {
    const ext = [s.from_id, s.to_id].some((x) => { const st = structs().get(x); return st?.kind === 'site' && st.lat == null; });
    return ext || /^СЛ/i.test(s.cable_name) ? 'trunk' : 'dist';
  };

  /* ───── территория ───── */
  const locById = () => memo('locs', () => new Map(all<{ id: string; parent_id: string | null; level: string; name: string; full_name: string; lat: number | null; lon: number | null; build_model: string | null; floor: number | null; number: string | null }>('SELECT id, parent_id, level, name, full_name, lat, lon, build_model, floor, number FROM locations').map((l) => [l.id, l])));
  const inTerr = (loc: string | null | undefined, t: string) => {
    if (t === 'KZ') return true;
    let cur = loc ? locById().get(loc) : undefined; let n = 0;
    while (cur && n++ < 12) { if (cur.id === t) return true; cur = cur.parent_id ? locById().get(cur.parent_id) : undefined; }
    return false;
  };
  const buildingOf = (id: string | null | undefined) => { let cur = id ? locById().get(id) : undefined; let n = 0; while (cur && n++ < 12) { if (cur.level === 'building') return cur; cur = cur.parent_id ? locById().get(cur.parent_id) : undefined; } return undefined; };

  /* ───── узел 1-го каскада ОРК (из цепочки учёта; «без узла» — ОРК прямо от порта OLT, искусственный узел не создаётся) ───── */
  function nodeOfBox(boxId: string) {
    return memo(`node:${boxId}`, () => {
      let ch: ReturnType<Ta['chain']> | null = null; try { ch = d.ta.chain(boxId); } catch { ch = null; }
      const pon = ch?.items.find((x) => x.kind === 'olt_port') ?? null;
      const olt = ch?.items.find((x) => x.kind === 'olt') ?? null;
      const firstSpl = ch ? ch.items.find((x) => x.kind === 'splitter') : undefined;
      const isFirstCascade = !!firstSpl && !!one('SELECT 1 FROM splitters WHERE id = ? AND parent_splitter_id IS NULL', firstSpl.id) && ch!.cascades > 1;
      let key: string, name: string, badge: string, kind: string, holder: string | null = null;
      if (ch?.node.kind === 'node' && ch.node.id) { key = ch.node.id; name = ch.node.name ?? ch.node.id; badge = ch.node.label; kind = 'node'; holder = ch.node.id; }
      else if (isFirstCascade) {
        const sp = one<{ name: string; location: string | null }>('SELECT name, location FROM splitters WHERE id = ?', firstSpl!.id)!;
        key = firstSpl!.id; name = sp.location ? sp.location.split(';')[0] : sp.name; badge = 'Сплиттер'; kind = 'splitter';
      } else if (ch?.complete) { key = `none:${pon?.id ?? '-'}`; name = 'ОРК прямо от OLT'; badge = 'Без узла'; kind = 'none'; }
      else { key = 'unknown'; name = 'Связь с OLT не заведена'; badge = '—'; kind = 'unknown'; }
      return { key, name, badge, kind, holder, splitter: firstSpl?.id ?? null, pon: pon ? { id: pon.id, name: pon.name } : null, olt: olt ? { id: olt.id, name: olt.name } : null, complete: !!ch?.complete, cascades: ch?.cascades ?? 0 };
    });
  }

  /* ───── аварии на карте ───── */
  function faultsOverlay(boxIds: Set<string>) {
    const incidents = all<{ id: string; element_id: string; started_at: string; note: string | null }>(`SELECT id, element_id, started_at, note FROM incidents WHERE status = 'active'`);
    let ps: any[] = []; try { ps = d.faults().problems.filter((p) => p.active); } catch { ps = []; }
    const portBox = (pid: string | null) => (pid ? one<{ box_id: string }>('SELECT box_id FROM box_ports WHERE id = ?', pid)?.box_id ?? null : null);
    const boxesOfRes = (r: string): string[] => {
      if (boxRow(r)) return [r];
      const pb = portBox(r); if (pb) return [pb];
      const t = one<{ port_id: string | null }>('SELECT port_id FROM terminals WHERE serial = ?', r); if (t?.port_id) { const b = portBox(t.port_id); if (b) return [b]; }
      const s = one<{ port_id: string | null }>('SELECT port_id FROM services WHERE id = ?', r); if (s?.port_id) { const b = portBox(s.port_id); if (b) return [b]; }
      try { return [...d.ta.descendants(r)].filter((x) => !!boxRow(x)); } catch { return []; }
    };
    const out = ps.map((p) => {
      const res = [...(p.affected ?? []).flatMap((s: any) => [s.id, s.ont].filter(Boolean))];
      const boxes = [...new Set([...res, p.root_cause_resource].filter(Boolean).flatMap((r: string) => boxesOfRes(r)))];
      const root = p.root_cause_resource && !boxRow(p.root_cause_resource) && !portBox(p.root_cause_resource) && !one('SELECT 1 FROM terminals WHERE serial = ?', p.root_cause_resource) ? p.root_cause_resource : null;
      const rootA = root ? anchorOf(root) : null;
      const seg = new Set<string>();
      if (rootA) for (const b of boxes) { const a = anchorOf(b); const path = a ? bfs(a, rootA) : null; for (const x of path ?? []) seg.add(x); }
      const where = root ? geoOf(rootA ?? root) : boxes.length === 1 ? geoOf(boxes[0]) : null;
      return { id: p.id, name: p.name, mass: !!p.mass, affected: p.affected_number ?? 0, stage_label: p.stage_label, overdue: !!p.sla?.overdue,
        confirmed: !p.suspected && !!p.root_cause_resource, root, root_name: root ? nameOf(root) : null, boxes, segments: [...seg], point: where };
    }).filter((f) => !boxIds.size || f.boxes.some((b: string) => boxIds.has(b)) || (!f.boxes.length));
    return { problems: out, incidents: incidents.map((i) => ({ ...i, name: nameOf(i.element_id), point: geoOf(anchorOf(i.element_id) ?? i.element_id) })) };
  }

  /* ───── главный вид: объекты территории (тяжёлые слои — в пределах видимой области) ───── */
  function view(territory = 'KZ', bbox: number[] | null = null, sim = false) {
    const nv = d.net.compute(territory);
    const terr = nv.territory;
    const boxes = (nv.boxes as any[]).map((b) => { const g = boxGeo().get(b.id); const n = nodeOfBox(b.id); return { ...b, lat: g?.lat ?? null, lon: g?.lon ?? null, node: n.key, pon: n.pon, olt: n.olt }; });
    const boxIds = new Set(boxes.map((b) => b.id));
    const inBox = (lat: number | null, lon: number | null) => lat != null && lon != null && (!bbox || (lat >= bbox[0] && lat <= bbox[2] && lon >= bbox[1] && lon <= bbox[3]));
    // узлы 1-го каскада и группа «без узла»
    const nodes = new Map<string, any>();
    for (const b of boxes) {
      const n = nodeOfBox(b.id);
      const cur = nodes.get(n.key) ?? { id: n.key, name: n.name, badge: n.badge, kind: n.kind, holder: n.holder, splitter: n.splitter, pon: n.pon, olt: n.olt, boxes: [] as string[],
        ports: { service: 0, ont_idle: 0, reserved: 0, free: 0, not_wired: 0, faulty: 0, unavailable: 0, total: 0 }, geo: n.holder ? geoOf(n.holder) : null,
        place: n.holder ? (() => { const h = structs().get(n.holder!); return h?.parent_id ? nameOf(h.parent_id) : h?.note ?? null; })() : n.splitter ? one<{ location: string | null }>('SELECT location FROM splitters WHERE id = ?', n.splitter)?.location ?? null : null };
      cur.boxes.push(b.id);
      const P = cur.ports; P.service += b.service; P.ont_idle += b.ont_idle; P.reserved += b.reserved; P.free += b.free; P.not_wired += b.not_wired; P.faulty += b.faulty;
      P.unavailable += b.not_commissioned + b.blocked + b.physically_busy + b.unconfirmed; P.total += b.total;
      nodes.set(n.key, cur);
    }
    const olts = all<{ id: string; name: string; site: string | null }>('SELECT id, name, site FROM olts').filter((o) => territory === 'KZ' || boxes.some((b) => b.olt?.id === o.id))
      .map((o) => ({ ...o, lat: oltGeo().get(o.id)?.lat ?? null, lon: oltGeo().get(o.id)?.lon ?? null, pons: (one<{ n: number }>('SELECT count(*) n FROM olt_ports WHERE olt_id = ?', o.id)?.n ?? 0),
        incident: !!one(`SELECT 1 FROM incidents WHERE status = 'active' AND (element_id = ? OR element_id LIKE ?)`, o.id, `${o.id}/%`) }));
    // дома: частные и многоквартирные, состояние — та же проверка техвозможности
    const buildings = memo(`bld:${territory}`, () => [...locById().values()].filter((l) => l.level === 'building' && inTerr(l.id, territory)).map((l) => {
      const ents = [...locById().values()].filter((x) => x.parent_id === l.id && x.level === 'entrance');
      const units = [...locById().values()].filter((x) => x.level === 'unit' && (x.parent_id === l.id || ents.some((e) => e.id === x.parent_id)));
      const mdu = l.build_model === 'preinstalled' || ents.length > 0 || units.length > 1;
      const addr = all<{ id: string }>('SELECT id FROM addresses WHERE location_id = ? OR location_id IN (SELECT id FROM locations WHERE parent_id = ?) ORDER BY id', l.id, l.id);
      let state = 'survey';
      if (!mdu && addr[0]) { try { state = ({ already_connected: 'connected', available: 'available', no_free_ports: 'no_capacity', requires_check: 'survey' } as Record<string, string>)[d.checkAddress(addr[0].id).feasibility] ?? 'survey'; } catch { state = 'survey'; } }
      let connected = 0, idle = 0;
      if (mdu) for (const u of units) { const p = one<{ order_id: string | null; ont_serial: string | null }>('SELECT order_id, ont_serial FROM box_ports WHERE unit_id = ?', u.id); if (p?.order_id) connected++; else if (p?.ont_serial) idle++; }
      if (mdu) state = connected ? 'connected' : idle ? 'ont_idle' : 'survey';
      return { id: l.id, name: l.full_name.replace(/^[^,]+,\s*/, ''), full: l.full_name, lat: l.lat, lon: l.lon, mdu, entrances: ents.length, units: units.length, connected, ont_idle: idle, state, address_id: addr[0]?.id ?? null };
    }));
    const st = [...structs().values()].filter((s) => ['pole', 'manhole', 'closure'].includes(s.kind) && inTerr(s.locality_id, territory));
    const cables = segs().filter((s) => inTerr(s.locality_id, territory) || territory === 'KZ').map((s) => ({ id: s.id, name: s.cable_name, fibers: s.fibers, kind: cableKind(s), length_m: s.length_m, from: s.from_id, to: s.to_id,
      path: J<number[][]>(s.geometry, []).map(([lon, lat]) => [lat, lon]), simulated: false })).filter((c) => c.path.length > 1);
    // смоделированные участки демо-стенда — только в режиме симуляции, с признаком SIMULATED
    if (sim) for (const x of simSegs()) cables.push({ id: x.id, name: `SIMULATED · ${x.kind === 'drop' ? 'абонентская линия' : 'участок'}`, fibers: 0, kind: x.kind === 'drop' ? 'sim_drop' : 'sim', length_m: x.length_m, from: x.from_id, to: x.to_id,
      path: J<number[][]>(x.geometry, []).map(([lon, lat]) => [lat, lon]), simulated: true });
    // абонентские линии из учёта: маршрут — если записан, иначе логическая связь ОРК → дом
    const lines = all<{ id: string; port_id: string; unit_id: string | null; address_id: string | null; length_m: number | null; geometry: string | null; source: string }>('SELECT id, port_id, unit_id, address_id, length_m, geometry, source FROM subscriber_lines').map((l) => {
      const box = one<{ box_id: string }>('SELECT box_id FROM box_ports WHERE id = ?', l.port_id)?.box_id ?? null;
      if (!box || !boxIds.has(box)) return null;
      const a = l.address_id ? one<{ location_id: string }>('SELECT location_id FROM addresses WHERE id = ?', l.address_id) : undefined;
      const house = buildingOf(l.unit_id) ?? buildingOf(a?.location_id);
      const bp = boxGeo().get(box), hp = house?.lat != null ? { lat: house.lat, lon: house.lon! } : null;
      const path = l.geometry ? J<number[][]>(l.geometry, []).map(([lon, lat]) => [lat, lon]) : bp && hp ? [[bp.lat, bp.lon], [hp.lat, hp.lon]] : [];
      return path.length > 1 ? { id: `LINE:${l.id}`, port_id: l.port_id, box, house: house?.id ?? null, length_m: l.length_m, logical: !l.geometry, source: l.source, path } : null;
    }).filter(Boolean);
    const zones = all<{ id: string; name: string; locality_id: string | null; geometry: string }>('SELECT id, name, locality_id, geometry FROM coverage_zones').filter((z) => inTerr(z.locality_id, territory))
      .map((z) => ({ id: z.id, name: z.name, path: J<number[][]>(z.geometry, []).map(([lon, lat]) => [lat, lon]) }));
    // границы территории — по объектам с координатами
    const pts = [...boxes.filter((b) => b.lat != null).map((b) => [b.lat, b.lon]), ...olts.filter((o) => o.lat != null).map((o) => [o.lat, o.lon]), ...buildings.filter((b) => b.lat != null).map((b) => [b.lat, b.lon])] as number[][];
    const bounds = pts.length ? [[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]] : null;
    const fo = faultsOverlay(boxIds);
    const layers = {
      olt: olts.some((o) => o.lat != null), trunk: cables.some((c) => c.kind === 'trunk'), dist: cables.some((c) => c.kind === 'dist'), drop: lines.length > 0,
      closures: st.some((s) => s.kind === 'closure'), splitters: false, sim: sim && simSegs().length > 0, boxes: boxes.some((b) => b.lat != null), poles: st.some((s) => s.kind === 'pole'), manholes: st.some((s) => s.kind === 'manhole'),
      private: buildings.some((b) => !b.mdu && b.lat != null), mdu: buildings.some((b) => b.mdu && b.lat != null), coverage: zones.length > 0, load: boxes.length > 0, faults: true,
      planned: !!one(`SELECT 1 FROM ops_resources WHERE lifecycle = 'planned'`),
    };
    return {
      generated_at: nv.generated_at, territory: terr, territories: nv.territories, bounds,
      stats: { olt: nv.infra.olt, boxes: nv.infra.boxes, poles: nv.infra.poles, ports_free: nv.ports.available, ports_commissioned: nv.ports.commissioned },
      olts, nodes: [...nodes.values()].sort((a, b) => (a.kind === 'node' ? 0 : a.kind === 'splitter' ? 1 : 2) - (b.kind === 'node' ? 0 : b.kind === 'splitter' ? 1 : 2) || a.name.localeCompare(b.name, 'ru', { numeric: true })),
      boxes, buildings: buildings.filter((b) => !bbox || inBox(b.lat, b.lon)), no_geo: { boxes: boxes.filter((b) => b.lat == null).map((b) => b.id), buildings: buildings.filter((b) => b.lat == null).length },
      structures: st.filter((s) => !bbox || inBox(s.lat, s.lon)).map((s) => ({ id: s.id, kind: s.kind, name: s.name, lat: s.lat, lon: s.lon })),
      cables, lines, zones, faults: fo, layers, sim: { on: sim, count: simSegs().length },
    };
  }

  /* ───── трассировка до OLT ───── */
  function resolveStart(id: string): { start: string; house: string | null } {
    const loc = locById().get(id);
    if (loc?.level === 'unit') { const p = one<{ id: string }>('SELECT id FROM box_ports WHERE unit_id = ?', id); return { start: p?.id ?? id, house: id }; }
    const addrId = loc ? one<{ id: string }>('SELECT id FROM addresses WHERE location_id = ? OR location_id IN (SELECT id FROM locations WHERE parent_id = ?) ORDER BY id LIMIT 1', id, id)?.id : id.startsWith('ADDR-') ? id : undefined;
    if (addrId) {
      const o = one<{ port: string }>(`SELECT bp.id port FROM orders o JOIN box_ports bp ON bp.order_id = o.id WHERE o.address_id = ? AND o.status NOT IN ('cancelled','terminated') LIMIT 1`, addrId);
      const a = one<{ serving_box_id: string | null; location_id: string | null }>('SELECT serving_box_id, location_id FROM addresses WHERE id = ?', addrId);
      return { start: o?.port ?? a?.serving_box_id ?? id, house: buildingOf(a?.location_id)?.id ?? (loc ? id : null) };
    }
    const t = one<{ serial: string; unit_id: string | null; address_id: string | null }>('SELECT serial, unit_id, address_id FROM terminals WHERE serial = ?', id.toUpperCase());
    if (t) { const a = t.address_id ? one<{ location_id: string }>('SELECT location_id FROM addresses WHERE id = ?', t.address_id) : undefined; return { start: t.serial, house: t.unit_id ?? buildingOf(a?.location_id)?.id ?? null }; }
    return { start: id, house: null };
  }
  function trace(id: string, sim = false): any {
    return withSim(sim, () => memo(`trace:${id}:${SIM}`, () => {
      const { start, house } = resolveStart(id);
      let ch: ReturnType<Ta['chain']>;
      try { ch = d.ta.chain(start); } catch (e) { return { ok: false, error: (e as Error).message, items: [], segments: [], gaps: [], points: [] }; }
      const items = ch.items.map((x) => ({ id: x.id, kind: x.kind, name: x.name, holder: x.holder ? { id: x.holder.id, name: x.holder.name } : null }));
      // звенья снизу вверх с привязкой к графу кабелей
      const up = [...ch.items].reverse();
      const anchors: Array<{ id: string; a: string | null; name: string }> = [];
      for (const x of up) {
        if (x.kind === 'ont' || x.kind === 'port') continue;
        const a = anchorOf(x.kind === 'splitter' && x.holder ? x.holder.id : x.id) ?? anchorOf(x.id);
        if (SIM && a == null && !geoOf(x.id)) continue;   // в симуляции звено без точки на карте — только логическое
        if (!anchors.length || anchors[anchors.length - 1].a !== a || a == null) anchors.push({ id: x.id, a, name: x.holder ? `${x.name} (${x.holder.name})` : x.name });
      }
      const segments: string[] = []; const gaps: any[] = [];
      for (let i = 0; i + 1 < anchors.length; i++) {
        const A = anchors[i], B = anchors[i + 1];
        if (A.a && B.a && A.a === B.a) continue;
        const path = A.a && B.a ? bfs(A.a, B.a) : null;
        if (path) segments.push(...path);
        else gaps.push({ from: { id: A.id, name: A.name, ...(geoOf(A.a ?? A.id) ?? {}) }, to: { id: B.id, name: B.name, ...(geoOf(B.a ?? B.id) ?? {}) },
          text: !A.a || !B.a ? `${!A.a ? A.name : B.name}: нет привязки к трассе (участок кабеля в исполнительной схеме не заведён)` : `Между «${A.name}» и «${B.name}» нет участка кабеля в учёте` });
      }
      const boxItem = up.find((x) => x.kind === 'box');
      const housePt = house ? geoOf(buildingOf(house)?.id ?? house) : null;
      const realLine = boxItem ? one<{ id: string; geometry: string | null }>(`SELECT l.id, l.geometry FROM subscriber_lines l JOIN box_ports p ON p.id = l.port_id WHERE p.box_id = ? AND (l.unit_id = ? OR l.address_id IN (SELECT id FROM addresses WHERE location_id = ? OR location_id IN (SELECT id FROM locations WHERE parent_id = ?))) ORDER BY l.updated_at DESC LIMIT 1`, boxItem.id, house ?? '', buildingOf(house)?.id ?? house ?? '', buildingOf(house)?.id ?? house ?? '') : undefined;
      const simDrop = SIM && boxItem && house ? simSegs().find((x) => x.kind === 'drop' && x.from_id === boxItem.id && (x.to_id === house || x.to_id === buildingOf(house)?.id)) : undefined;
      if (realLine?.geometry) segments.unshift(`LINE:${realLine.id}`);
      else if (simDrop) segments.unshift(simDrop.id);
      else if (housePt && boxItem) gaps.unshift({ kind: 'drop', logical: !!realLine, from: { id: house, name: housePt.name, lat: housePt.lat, lon: housePt.lon }, to: { id: boxItem.id, name: boxItem.name, ...(geoOf(anchorOf(boxItem.id) ?? boxItem.id) ?? {}) }, text: realLine ? 'Абонентская линия есть в учёте (по монтажу), маршрут не записан — показана логическая связь' : 'Абонентская линия от ОРК до дома в исполнительной схеме не нанесена' });
      return { ok: true, start, house, complete: ch.complete, cascades: ch.cascades, node: ch.node, items, segments: [...new Set(segments)], gaps,
        simulated: new Set(segments.filter((x) => x.startsWith('SIM-'))).size,
        points: [...new Set([...anchors.map((x) => x.a).filter(Boolean) as string[], ...items.map((x) => x.id)])] };
    }));
  }
  /** Обратная трассировка: всё, что зависит от OLT / PON / узла / сплиттера по связям учёта. */
  function dependents(id: string, sim = false): any {
    return withSim(sim, () => memo(`dep:${id}:${SIM}`, () => {
      const st = structs().get(id);
      const roots = st?.kind === 'closure' ? all<{ id: string }>('SELECT id FROM splitters WHERE closure_id = ?', id).map((r) => r.id) : [id];
      const set = new Set<string>(); for (const r of roots) { try { for (const x of d.ta.descendants(r)) set.add(x); } catch { /* нет в учёте */ } }
      const boxes = [...set].filter((x) => !!boxRow(x));
      const rootA = anchorOf(id) ?? (roots[0] ? anchorOf(roots[0]) : null);
      const seg = new Set<string>(); const gaps: any[] = [];
      // зависимое дерево — прямые трассы каждой ОРК до корня (там, где участки кабеля заведены в учёт)
      for (const b of boxes) {
        const a = anchorOf(b); const direct = a && rootA ? bfs(a, rootA) : null;
        if (direct) { direct.forEach((x) => seg.add(x)); continue; }
        const tr = trace(b, SIM) as any; (tr.segments ?? []).forEach((x: string) => seg.add(x));
        for (const g of (tr.gaps ?? []).filter((g: any) => g.kind !== 'drop')) gaps.push({ box: b, name: nameOf(b), text: g.text });
      }
      void rootA;
      const ports = boxes.length ? all<{ id: string; ont_serial: string | null; order_id: string | null; unit_id: string | null }>(`SELECT id, ont_serial, order_id, unit_id FROM box_ports WHERE box_id IN (${boxes.map(() => '?').join(',')})`, ...boxes) : [];
      const houses = new Set<string>();
      for (const b of boxes) for (const a of all<{ location_id: string | null }>('SELECT location_id FROM addresses WHERE serving_box_id = ?', b)) { const bl = buildingOf(a.location_id); if (bl) houses.add(bl.id); }
      for (const p of ports) if (p.unit_id) { const bl = buildingOf(p.unit_id); if (bl) houses.add(bl.id); }
      const services = boxes.length ? (one<{ n: number }>(`SELECT count(*) n FROM services s JOIN box_ports bp ON bp.id = s.port_id WHERE s.status = 'active' AND s.order_id IS NOT NULL AND bp.box_id IN (${boxes.map(() => '?').join(',')})`, ...boxes)?.n ?? 0) : 0;
      return { id, boxes, houses: [...houses], onts: ports.filter((p) => p.ont_serial).length, services, segments: [...seg], gaps };
    }));
  }

  /* ───── симуляция недостающих участков (демо-стенд) ───── */
  const hav = (a: number[], b: number[]) => { const R = 6371000, dl = (b[1] - a[1]) * Math.PI / 180, dn = (b[0] - a[0]) * Math.PI / 180; const x = Math.sin(dl / 2) ** 2 + Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.sin(dn / 2) ** 2; return Math.round(2 * R * Math.asin(Math.sqrt(x))); };
  /** Строит смоделированные участки там, где в учёте нет кабеля между звеньями цепочки, и абонентские линии ОРК → дом. Прямые линии, признак SIMULATED. */
  function simulate(ctx: any) {
    return d.tx(() => withSim(false, () => {
      db.prepare('DELETE FROM sim_cable_segments').run();
      const at = new Date().toISOString(); let links = 0, drops = 0; const seen = new Set<string>();
      const add = (kind: 'link' | 'drop', a: string, b: string, pa: Pt, pb: Pt, reason: string) => {
        const key = [kind, ...[a, b].sort()].join('|'); if (seen.has(key)) return; seen.add(key);
        const id = `SIM-${kind === 'drop' ? 'D' : 'L'}-${seen.size}`;
        const geom = [[pa.lon, pa.lat], [pb.lon, pb.lat]];
        db.prepare('INSERT INTO sim_cable_segments(id, kind, from_id, to_id, geometry, length_m, reason, created_at) VALUES(?,?,?,?,?,?,?,?)').run(id, kind, a, b, JSON.stringify(geom), hav(geom[0], geom[1]), reason, at);
        if (kind === 'link') links++; else drops++;
      };
      for (const b of all<{ id: string }>('SELECT id FROM boxes ORDER BY id')) {
        let ch: ReturnType<Ta['chain']>; try { ch = d.ta.chain(b.id); } catch { continue; }
        const nodes: Array<{ node: string; name: string; p: Pt }> = [];
        for (const x of [...ch.items].reverse()) {
          if (x.kind === 'ont' || x.kind === 'port') continue;
          const node = anchorOf(x.kind === 'splitter' && x.holder ? x.holder.id : x.id) ?? anchorOf(x.id) ?? (geoOf(x.id) ? x.id : null);
          const p = node ? geoOf(node) : null; if (!node || !p) continue;
          if (!nodes.length || nodes[nodes.length - 1].node !== node) nodes.push({ node, name: x.holder ? x.holder.name : x.name, p });
        }
        for (let k = 0; k + 1 < nodes.length; k++) { const A = nodes[k], B = nodes[k + 1]; if (!bfs(A.node, B.node)) add('link', A.node, B.node, A.p, B.p, `нет участка кабеля «${A.name}» → «${B.name}» в исполнительной схеме`); }
        // абонентские линии: порт с ONT → дом (квартира — её дом)
        const bp = geoOf(b.id); if (!bp) continue;
        for (const p of all<{ id: string; unit_id: string | null; order_id: string | null; ont_serial: string | null }>('SELECT id, unit_id, order_id, ont_serial FROM box_ports WHERE box_id = ? AND ont_serial IS NOT NULL', b.id)) {
          if (one('SELECT 1 FROM subscriber_lines WHERE port_id = ? AND geometry IS NOT NULL', p.id)) continue;
          const a = p.order_id ? one<{ location_id: string }>('SELECT ad.location_id FROM orders o JOIN addresses ad ON ad.id = o.address_id WHERE o.id = ?', p.order_id) : undefined;
          const house = buildingOf(p.unit_id) ?? buildingOf(a?.location_id); if (!house) continue;
          const hp = geoOf(house.id); if (!hp || (Math.abs(hp.lat - bp.lat) < 1e-7 && Math.abs(hp.lon - bp.lon) < 1e-7)) continue;
          add('drop', b.id, house.id, bp, hp, 'абонентская линия ОРК → дом не нанесена: смоделирована по прямой');
        }
      }
      d.logEvent(ctx, { action: 'atlas_simulation_changed', summary: `Демо-стенд: смоделировано ${links} участков сети и ${drops} абонентских линий (признак SIMULATED, исполнительная схема не изменена).`,
        data: { links, drops }, entity: { resource: { id: 'sim_cable_segments', '@type': 'LogicalResource', category: 'simulation' } } });
      return { links, drops, message: `Смоделировано: участков ${links}, абонентских линий ${drops}.` };
    }));
  }
  function clearSim(ctx: any) {
    return d.tx(() => {
      const n = (one<{ n: number }>('SELECT count(*) n FROM sim_cable_segments')?.n ?? 0);
      db.prepare('DELETE FROM sim_cable_segments').run();
      d.logEvent(ctx, { action: 'atlas_simulation_changed', summary: `Демо-стенд: смоделированные участки удалены (${n}).`, data: { removed: n }, entity: { resource: { id: 'sim_cable_segments', '@type': 'LogicalResource', category: 'simulation' } } });
      return { removed: n, message: `Удалено смоделированных участков: ${n}.` };
    });
  }

  /* ───── карточки объектов ───── */
  const portHistory = (portId: string) => all<{ at: string; action: string; summary: string; actor: string | null }>('SELECT at, action, summary, actor FROM events WHERE port_id = ? ORDER BY id DESC LIMIT 12', portId);
  const customerOf = (orderId: string | null, role: string) => (orderId && PRIV.includes(role) ? one<{ customer: string | null }>('SELECT customer FROM orders WHERE id = ?', orderId)?.customer ?? null : null);
  function unitView(unitId: string, role: string) {
    const u = locById().get(unitId); if (!u) return null;
    const p = one<any>('SELECT * FROM box_ports WHERE unit_id = ?', unitId);
    const svc = p ? one<any>(`SELECT id, status, profile_id, order_id FROM services WHERE port_id = ? AND status <> 'terminated' ORDER BY updated_at DESC LIMIT 1`, p.id) : null;
    let dev: any = null; try { dev = p?.ont_serial ? d.deviceStatus(p.ont_serial) : null; } catch { dev = null; }
    let q: any = null; try { q = d.checkAddress(unitId); } catch { q = null; }
    const state = p?.order_id ? 'connected' : p?.ont_serial ? 'ont_idle' : q?.feasibility === 'available' ? 'available' : q?.feasibility === 'no_free_ports' ? 'no_capacity' : q?.feasibility === 'requires_check' ? 'survey' : p ? 'install' : 'survey';
    return { id: u.id, name: u.name, full: u.full_name, floor: u.floor, number: u.number, state, port: p ? { id: p.id, box_id: p.box_id, box: nameOf(p.box_id), number: p.number, state: p.state } : null,
      ont: p?.ont_serial ?? null, order_id: p?.order_id ?? null, customer: customerOf(p?.order_id ?? null, role), service: svc, signal: dev?.optics ?? null, online: dev ? dev.online : null, device_state: dev?.state_label ?? null,
      feasibility: q ? { code: q.feasibility, label: q.label, reason: q.reason } : null };
  }
  function object(kind: string, id: string, role = '') {
    if (kind === 'box') {
      const b = d.net.box(id); if (!b) return null;
      const n = nodeOfBox(id); const row = boxRow(id)!;
      return { kind, ...b, node: n, spec: row.spec_id, capacity: row.capacity, geo: geoOf(id), anchor: anchorOf(id),
        ports: b.ports.map((p: any) => ({ ...p, customer: customerOf(p.order_id, role) })) };
    }
    if (kind === 'port') {
      const p = one<any>('SELECT * FROM box_ports WHERE id = ?', id); if (!p) return null;
      const b = d.net.box(p.box_id); const pv = b?.ports.find((x: any) => x.id === id);
      const addr = p.order_id ? one<{ name: string }>('SELECT a.name FROM orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?', p.order_id)?.name : null;
      return { kind, id, box: { id: p.box_id, name: nameOf(p.box_id) }, number: p.number, ...(pv ?? {}), place: pv?.place ?? (p.unit_id ? locById().get(p.unit_id)?.full_name : addr) ?? null,
        customer: customerOf(p.order_id, role), reserved_until: p.reserved_until, history: portHistory(id),
        terminal_history: all<{ at: string; action: string; serial: string; note: string | null }>('SELECT at, action, serial, note FROM terminal_history WHERE port_id = ? ORDER BY id DESC LIMIT 8', id) };
    }
    if (kind === 'olt') {
      const o = one<any>('SELECT * FROM olts WHERE id = ?', id); if (!o) return null;
      const pons = all<{ id: string; name: string; slot: number; number: number }>('SELECT id, name, slot, number FROM olt_ports WHERE olt_id = ? ORDER BY slot, number', id).map((p) => {
        const dep = dependents(p.id); return { ...p, boxes: dep.boxes.length, onts: dep.onts, services: dep.services };
      });
      const dep = dependents(id);
      const nodes = [...new Set((dep.boxes as string[]).map((b) => nodeOfBox(b)).filter((n) => n.kind !== 'none').map((n) => `${n.key}|${n.name}|${n.badge}`))].map((s: string) => { const [key, name, badge] = s.split('|'); return { id: key, name, badge }; });
      const inc = all<any>(`SELECT id, element_id, started_at FROM incidents WHERE status = 'active' AND (element_id = ? OR element_id LIKE ?)`, id, `${id}/%`);
      return { kind, id, name: o.name, site: o.site, model: o.model ? `${o.vendor ? `${o.vendor} ` : ''}${o.model}` : null, serial_no: o.serial_no ?? null, capacity: o.pon_capacity, geo: geoOf(id), state: inc.length ? 'Авария' : 'В работе', pons, nodes, onts: dep.onts, services: dep.services, incidents: inc };
    }
    if (kind === 'olt_port') {
      const p = one<any>('SELECT * FROM olt_ports WHERE id = ?', id); if (!p) return null;
      const dep = dependents(id);
      return { ...dep, kind, id, name: p.name, olt: { id: p.olt_id, name: nameOf(p.olt_id) }, slot: p.slot, number: p.number };
    }
    if (kind === 'node') {
      const st = structs().get(id);
      const spl = st ? all<any>('SELECT * FROM splitters WHERE closure_id = ?', id) : all<any>('SELECT * FROM splitters WHERE id = ?', id);
      if (!st && !spl.length) return null;
      const dep = dependents(id);
      const nv = d.net.compute('KZ');
      const rows = (nv.boxes as any[]).filter((b) => dep.boxes.includes(b.id));
      const a = st ? anchorOf(id) : spl[0] ? anchorOf(spl[0].id) : null;
      const cables = a ? segs().filter((s) => s.from_id === a || s.to_id === a).map((s) => ({ id: s.id, name: s.cable_name, fibers: s.fibers, dir: s.to_id === a ? 'in' : 'out', other: nameOf(s.to_id === a ? s.from_id : s.to_id) })) : [];
      const first = spl[0];
      return { kind, id, name: st?.name ?? first?.name, type: d.ta.nodeTypeOf(id)?.badge ?? (st ? 'Муфта' : 'Сплиттер'), place: st ? (st.parent_id ? `${nameOf(st.parent_id)}` : null) : first?.location ?? null,
        geo: geoOf(st ? id : a ?? id), pon: first ? { id: first.olt_port_id, name: nameOf(first.olt_port_id) } : null, olt: first ? (() => { const op = one<{ olt_id: string }>('SELECT olt_id FROM olt_ports WHERE id = ?', first.olt_port_id); return op ? { id: op.olt_id, name: nameOf(op.olt_id) } : null; })() : null,
        splitters: spl.map((s) => ({ id: s.id, name: s.name, ratio: s.ratio || null, outputs: s.outputs || null })),
        boxes: rows, free: rows.reduce((x, b) => x + b.free, 0), busy: rows.reduce((x, b) => x + b.occupied + b.reserved, 0), total: rows.reduce((x, b) => x + b.total, 0), cables, services: dep.services };
    }
    if (kind === 'building') {
      const l = locById().get(id); if (!l) return null;
      const ents = [...locById().values()].filter((x) => x.parent_id === id && x.level === 'entrance').sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0));
      const unitsOf = (pid: string) => [...locById().values()].filter((x) => x.level === 'unit' && x.parent_id === pid);
      const direct = unitsOf(id);
      const mdu = l.build_model === 'preinstalled' || ents.length > 0 || direct.length > 1;
      const addr = one<{ id: string }>('SELECT id FROM addresses WHERE location_id = ? OR location_id IN (SELECT id FROM locations WHERE parent_id = ?) ORDER BY id LIMIT 1', id, id)?.id ?? null;
      if (mdu) {
        const groups = (ents.length ? ents : [{ id, name: 'Дом', number: '1' } as any]).map((e: any) => {
          const units = (ents.length ? unitsOf(e.id) : direct).map((u) => unitView(u.id, role)!).filter(Boolean);
          const floors = [...new Set(units.map((u) => u.floor ?? 0))].sort((a, b) => b - a).map((f) => ({ floor: f, units: units.filter((u) => (u.floor ?? 0) === f).sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0)) }));
          const box = units.find((u) => u.port)?.port;
          return { id: e.id, name: e.name, number: e.number, box: box ? { id: box.box_id, name: box.box } : null, floors };
        });
        const us = groups.flatMap((g) => g.floors.flatMap((f) => f.units));
        return { kind, id, mdu: true, name: l.full_name, model: l.build_model, geo: geoOf(id), address_id: addr, entrances: groups,
          counts: { units: us.length, connected: us.filter((u) => u.state === 'connected').length, ont_idle: us.filter((u) => u.state === 'ont_idle').length, available: us.filter((u) => ['available', 'ont_idle'].includes(u.state)).length } };
      }
      // частный дом
      let q: any = null; try { q = addr ? d.checkAddress(addr) : null; } catch { q = null; }
      const ord = addr ? one<any>(`SELECT o.id, o.status, bp.id port_id, bp.box_id, bp.number, bp.ont_serial FROM orders o LEFT JOIN box_ports bp ON bp.order_id = o.id WHERE o.address_id = ? AND o.status NOT IN ('cancelled','terminated') ORDER BY o.created_at DESC LIMIT 1`, addr) : null;
      const ont = ord?.ont_serial ?? (ord ? one<{ serial: string }>(`SELECT serial FROM terminals WHERE order_id = ? AND status = 'installed'`, ord.id)?.serial : null) ?? null;
      let dev: any = null; try { dev = ont ? d.deviceStatus(ont) : null; } catch { dev = null; }
      const svc = ord ? one<any>('SELECT id, status, profile_id FROM services WHERE order_id = ?', ord.id) : null;
      const sbox = addr ? one<{ serving_box_id: string | null }>('SELECT serving_box_id FROM addresses WHERE id = ?', addr)?.serving_box_id : null;
      const boxId = ord?.box_id ?? sbox ?? null;
      let fl: any[] = []; try { fl = faultsOverlay(new Set()).problems.filter((p) => boxId && p.boxes.includes(boxId)); } catch { fl = []; }
      return { kind, id, mdu: false, name: l.full_name, geo: geoOf(id), address_id: addr, feasibility: q ? { code: q.feasibility, label: q.label, reason: q.reason } : null,
        box: boxId ? { id: boxId, name: nameOf(boxId) } : null, port: ord?.port_id ? { id: ord.port_id, number: ord.number } : null, ont, order: ord ? { id: ord.id, status: ord.status } : null,
        customer: customerOf(ord?.id ?? null, role), service: svc, signal: dev?.optics ?? null, online: dev ? dev.online : null, device_state: dev?.state_label ?? null, faults: fl.map((p) => ({ id: p.id, name: p.name })) };
    }
    if (kind === 'unit') return unitView(id, role) ? { kind, ...unitView(id, role)! } : null;
    if (kind === 'cable') {
      const s = segs().find((x) => x.id === id); if (!s) return null;
      const same = segs().filter((x) => x.cable_name === s.cable_name);
      const ends = [s.from_id, s.to_id].map((x) => ({ id: x, name: nameOf(x), kind: structs().get(x)?.kind ?? (boxRow(x) ? 'box' : null) }));
      const closures = [s.from_id, s.to_id].flatMap((x) => [...structs().values()].filter((c) => c.kind === 'closure' && (c.id === x || c.parent_id === x)).map((c) => ({ id: c.id, name: c.name })));
      const inc = one(`SELECT 1 FROM incidents WHERE status = 'active' AND element_id = ?`, id);
      const fb = d.fibers(s.cable_name);
      return { kind, id, name: s.cable_name, spec: s.spec_id, type: cableKind(s) === 'trunk' ? 'Магистральный' : 'Распределительный', fibers: s.fibers, fibers_info: fb.recorded ? fb : null, length_m: s.length_m,
        cable_total_m: same.every((x) => x.length_m != null) ? same.reduce((a, x) => a + (x.length_m ?? 0), 0) : null, cable_segments: same.length, from: ends[0], to: ends[1], closures, note: s.note, state: inc ? 'Авария' : 'В работе' };
    }
    if (kind === 'sim') {
      const x = simSegs().find((y) => y.id === id); if (!x) return null;
      return { kind, id, name: 'SIMULATED', type: x.kind === 'drop' ? 'Смоделированная абонентская линия' : 'Смоделированный участок', simulated: true, from: { id: x.from_id, name: nameOf(x.from_id) }, to: { id: x.to_id, name: nameOf(x.to_id) }, length_m: x.length_m, reason: x.reason };
    }
    if (kind === 'line') {
      const l = one<any>('SELECT * FROM subscriber_lines WHERE id = ?', id.replace(/^LINE:/, '')); if (!l) return null;
      const box = one<{ box_id: string; number: number }>('SELECT box_id, number FROM box_ports WHERE id = ?', l.port_id);
      return { kind, id: l.id, name: `Абонентская линия ${l.port_id}`, type: l.geometry ? 'Маршрут записан' : 'Логическая связь (маршрут не записан)', port: { id: l.port_id, number: box?.number ?? null, box_id: box?.box_id ?? null, box: box ? nameOf(box.box_id) : null },
        place: l.unit_id ? locById().get(l.unit_id)?.full_name : l.address_id ? one<{ name: string }>('SELECT name FROM addresses WHERE id = ?', l.address_id)?.name : null, order_id: l.order_id, length_m: l.length_m, source: l.source === 'install' ? 'По монтажу' : 'Вручную', work_order_id: l.work_order_id, note: l.note, updated_at: l.updated_at };
    }
    if (['pole', 'manhole', 'closure', 'site'].includes(kind)) {
      const st = structs().get(id); if (!st) return null;
      const touch = segs().filter((s) => s.from_id === id || s.to_id === id || (st.kind === 'closure' && st.parent_id && (s.from_id === st.parent_id || s.to_id === st.parent_id)));
      const boxesHere = all<{ id: string; name: string; location: string | null }>('SELECT id, name, location FROM boxes').filter((b) => anchorOf(b.id) === id && !graph().has(b.id)).map((b) => ({ id: b.id, name: b.name }));
      const inside = [...structs().values()].filter((c) => c.parent_id === id).map((c) => ({ id: c.id, name: c.name, kind: c.kind }));
      const spl = all<{ id: string; name: string; ratio: string }>('SELECT id, name, ratio FROM splitters WHERE closure_id = ?', id);
      return { kind, id, name: st.name, type: ({ pole: 'Опора', manhole: 'Колодец ККС', closure: 'Оптическая муфта', site: 'Узел связи' } as Record<string, string>)[st.kind], geo: st.lat != null ? { lat: st.lat, lon: st.lon } : null,
        parent: st.parent_id ? { id: st.parent_id, name: nameOf(st.parent_id) } : null, cables: [...new Map(touch.map((s) => [s.cable_name, { id: s.id, name: s.cable_name, fibers: s.fibers }])).values()],
        equipment: [...boxesHere.map((b) => ({ ...b, kind: 'box' })), ...inside, ...spl.map((s) => ({ id: s.id, name: s.name, kind: 'splitter' }))], note: st.note };
    }
    return null;
  }

  /* ───── поиск ───── */
  function search(qRaw: string, territory = 'KZ', role = '') {
    const q = qRaw.trim(); if (q.length < 2) return [];
    const like = `%${q}%`; const out: Array<{ kind: string; id: string; label: string; sub: string; lat: number | null; lon: number | null }> = [];
    const push = (kind: string, id: string, label: string, sub: string) => { if (out.length < 24 && !out.some((x) => x.kind === kind && x.id === id)) { const g = geoOf(kind === 'unit' ? buildingOf(id)?.id ?? id : id); out.push({ kind, id, label, sub, lat: g?.lat ?? null, lon: g?.lon ?? null }); } };
    const norm = (x: string) => x.toLowerCase().replace(/ё/g, 'е').replace(/[.,]/g, ' ').replace(/\b(ул|с|д|г|кв|квартира|дом)\b/g, ' ').split(/\s+/).filter(Boolean);
    const has = (full: string, query: string) => { const f = ` ${norm(full).join(' ')} `; return norm(query).every((t) => f.includes(` ${t} `) || f.includes(` ${t}`)); };
    // квартира: «кв 5», «Целинная 2 кв 5»
    const flat = /(?:кв\.?|квартира)\s*(\d+)/i.exec(q);
    const base = q.replace(/(?:,?\s*(?:кв\.?|квартира)\s*\d+)/i, '').trim();
    for (const u of [...locById().values()].filter((l) => l.level === 'unit' && inTerr(l.id, territory) && (flat ? l.number === flat[1] && (!base || has(l.full_name, base)) : has(l.full_name, q))).slice(0, 8)) push('unit', u.id, u.full_name, 'Квартира');
    for (const l of [...locById().values()].filter((l) => ['building', 'street'].includes(l.level) && inTerr(l.id, territory) && has(l.full_name, base || q)).slice(0, 10))
      push(l.level === 'street' ? 'street' : 'building', l.id, l.full_name, l.level === 'street' ? 'Улица' : 'Дом');
    for (const r of all<{ id: string; name: string }>('SELECT id, name FROM olts WHERE id LIKE ? OR name LIKE ?', like, like)) push('olt', r.id, r.name, 'OLT');
    for (const r of all<{ id: string; name: string; olt_id: string }>('SELECT id, name, olt_id FROM olt_ports WHERE id LIKE ? OR name LIKE ?', like, like)) push('olt_port', r.id, `${nameOf(r.olt_id)} · ${r.name}`, 'PON-порт');
    for (const r of all<{ id: string; name: string }>('SELECT id, name FROM boxes WHERE id LIKE ? OR name LIKE ?', like, like)) push('box', r.id, r.name, 'ОРК');
    for (const r of all<{ id: string; name: string; kind: string }>(`SELECT id, name, kind FROM structures WHERE (id LIKE ? OR name LIKE ?) AND kind IN ('pole','manhole','closure','site')`, like, like)) push(r.kind === 'closure' ? 'node' : r.kind, r.id, r.name, ({ pole: 'Опора', manhole: 'Колодец', closure: 'Муфта / узел', site: 'Узел связи' } as Record<string, string>)[r.kind]);
    for (const r of all<{ serial: string; port_id: string | null }>(`SELECT serial, port_id FROM terminals WHERE kind = 'ONT' AND serial LIKE ? AND status IN ('installed','awaiting_dismantle') LIMIT 6`, like.toUpperCase())) push('ont', r.serial, `ONT ${r.serial}`, r.port_id ? `Порт ${r.port_id}` : 'Без порта');
    for (const r of all<{ id: string; address_id: string; customer: string | null }>(`SELECT id, address_id, customer FROM orders WHERE id LIKE ?${PRIV.includes(role) ? ' OR customer LIKE ?' : ''} LIMIT 6`, like, ...(PRIV.includes(role) ? [like] : []))) push('order', r.id, r.id, PRIV.includes(role) && r.customer ? r.customer : 'Заказ');
    return out;
  }
  /** Куда ведёт результат поиска: ONT и заказ — на их порт / дом. */
  function locate(kind: string, id: string) {
    if (kind === 'ont') { const t = one<{ port_id: string | null; unit_id: string | null }>('SELECT port_id, unit_id FROM terminals WHERE serial = ?', id); const lvl = t?.unit_id ? locById().get(t.unit_id)?.level : null;   // у частного дома unit_id — сам дом
      return t?.unit_id ? { kind: lvl === 'unit' ? 'unit' : 'building', id: t.unit_id } : t?.port_id ? { kind: 'port', id: t.port_id } : null; }
    if (kind === 'order') { const p = one<{ id: string; unit_id: string | null }>('SELECT id, unit_id FROM box_ports WHERE order_id = ?', id); const o = one<{ address_id: string }>('SELECT address_id FROM orders WHERE id = ?', id);
      if (p?.unit_id) return { kind: locById().get(p.unit_id)?.level === 'unit' ? 'unit' : 'building', id: p.unit_id }; const a = o ? one<{ location_id: string }>('SELECT location_id FROM addresses WHERE id = ?', o.address_id) : undefined; const b = buildingOf(a?.location_id); return b ? { kind: 'building', id: b.id } : p ? { kind: 'port', id: p.id } : null; }
    return { kind, id };
  }
  function qualify(id: string) {
    const loc = locById().get(id);
    const target = loc?.level === 'unit' ? id : loc ? one<{ id: string }>('SELECT id FROM addresses WHERE location_id = ? OR location_id IN (SELECT id FROM locations WHERE parent_id = ?) ORDER BY id LIMIT 1', id, id)?.id ?? id : id;
    return d.checkAddress(target);
  }

  return { view, trace, dependents, object, search, locate, qualify, simulate, clearSim };
}
export type Atlas = ReturnType<typeof createAtlas>;
