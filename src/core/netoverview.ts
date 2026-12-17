/**
 * «Сеть → Обзор» (15.12): технический дашборд OSS. Ничего не хранит и не считает «своё» — агрегирует модули:
 *   порты и ОРК — техучёт (box_ports: usageState free | reserved | occupied, operationalState ok | faulty, splitter_output — заведён ли в линию)
 *                 + слой состояний TMF639 (ops_resources: administrativeState / resourceStatus по всей цепочке до OLT — blockedResource);
 *   адреса      — та же проверка техвозможности, что TMF645 check_address (checkAddress), без побочных действий;
 *   аварии      — раздел «Аварии» (TMF656 ServiceProblem + TMF642 Alarm.probableCause);
 *   ONT         — УТО (terminals: только установленные в сети) + ACS/TR-069 (deviceStatus) + расхождения сверки (discrepancies);
 *   тесты       — TMF653 ServiceTest (service_tests), последняя проверка каждой услуги;
 *   заказы      — заказы на подключение (TMF641/TMF622 со стороны OSS) и наряды WFM (TMF697: held/failed, jeopardy).
 * Территория — эталонный справочник адресов (locations): регион → (район, если есть в справочнике) → населённый пункт.
 */
import type { Db } from './db.ts';
import { nowIso } from './db.ts';

type PortRow = { id: string; box_id: string; number: number; splitter_output: number | null; condition: string; state: string; order_id: string | null;
  ont_serial: string | null; unit_id: string | null; reserved_until: string | null; updated_at: string };
type Loc = { id: string; parent_id: string | null; level: string; name: string; full_name: string; build_model: string | null; lat: number | null; lon: number | null };
type Blocked = { id: string; administrativeState: string | null; operationalState: string | null; resourceStatus: string | null } | null;
type Path = { olt: { id: string | null }; olt_port: { id: string | null }; odf: { id: string | null }; splitter: { id: string | null }; parent_splitter: { id: string } | null } | null;

export type NetOverviewDeps = {
  blockedResource: (p: PortRow) => Blocked;
  networkPath: (boxId: string) => Path;
  ontFault: (serial: string | null) => string | null;
  deviceStatus: (serial: string) => { online: boolean; state: string; optics: { rx_dbm: number } | null };
  checkAddress: (id: string) => { feasibility: string; lines?: { total: number; without_subscriber: number } };
  faults: () => { problems: any[]; settings: { massMin: number; singleMin: number } };
  workOrders: () => Array<{ id: string; order_id: string | null; state: string; jeopardy: unknown }>;
  expireDue: () => number;
};

/** Состояние порта для учёта ёмкости — одно на порт, по приоритету (без двойного подсчёта). */
export type PortClass = 'occupied' | 'reserved' | 'not_commissioned' | 'blocked' | 'not_wired' | 'faulty' | 'physically_busy' | 'unconfirmed' | 'free';
export const PORT_CLASS_RU: Record<PortClass, string> = {
  occupied: 'Занят', reserved: 'Зарезервирован', not_commissioned: 'Не введён в эксплуатацию', blocked: 'Заблокирован', not_wired: 'Не разварен',
  faulty: 'Неисправен', physically_busy: 'Физически занят (ONT без брони)', unconfirmed: 'Состояние не подтверждено', free: 'Свободен',
};
/** Пороги загрузки ОРК — предложение (DALACOM не утверждал), правятся администратором в meta «net_overview_settings». */
export const NET_DEFAULTS = { warnPct: 75 };
export const NET_PROPOSAL = ['warnPct'];

export function createNetOverview(db: Db, d: NetOverviewDeps) {
  const all = <T>(sql: string, ...a: Array<string | number | null>) => db.prepare(sql).all(...a) as unknown as T[];
  const one = <T>(sql: string, ...a: Array<string | number | null>) => db.prepare(sql).get(...a) as unknown as T | undefined;
  const J = <T>(s: string | null | undefined, f: T): T => { try { return s ? JSON.parse(s) as T : f; } catch { return f; } };

  function settings() {
    const raw = one<{ value: string }>(`SELECT value FROM meta WHERE key = 'net_overview_settings'`)?.value;
    return { ...NET_DEFAULTS, ...J<Partial<typeof NET_DEFAULTS>>(raw, {}) };
  }
  function saveSettings(patch: Partial<typeof NET_DEFAULTS>) {
    const w = Math.round(Number(patch.warnPct));
    if (!Number.isFinite(w) || w < 1 || w > 99) throw Object.assign(new Error('Порог «мало свободных» — от 1 до 99 % загрузки.'), { code: 'VALIDATION_ERROR' });
    const next = { ...settings(), warnPct: w };
    db.prepare(`INSERT INTO meta(key, value) VALUES('net_overview_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(next));
    return next;
  }

  /* ───── территория ───── */
  function territories() {
    const locs = all<Loc>(`SELECT id, parent_id, level, name, full_name, build_model, lat, lon FROM locations WHERE level IN ('region','district','locality')`);
    const kind = (l: Loc) => (l.level === 'locality' ? (/^г\.\s/.test(l.name) ? 'город' : /^(с\.|пос\.|ауыл)/.test(l.name) ? 'село' : 'населённый пункт') : l.level === 'region' ? 'область' : 'район');
    return [{ id: 'KZ', parent_id: null, level: 'country', name: 'Весь Казахстан', kind: 'страна' },
      ...locs.sort((a, b) => a.level.localeCompare(b.level) || a.name.localeCompare(b.name, 'ru')).map((l) => ({ id: l.id, parent_id: l.parent_id ?? 'KZ', level: l.level, name: l.name, kind: kind(l) }))];
  }

  /** Кэш: любое изменение сети пишет событие в журнал (events) — ключ «последнее событие + минута» (сроки SLA и TTL брони идут по времени). */
  const cache = new Map<string, unknown>();
  function compute(territoryId = 'KZ', period = 'month', boxId: string | null = null): ReturnType<typeof computeNow> {
    const last = one<{ n: number | null }>('SELECT max(id) n FROM events')?.n ?? 0;
    const key = `${territoryId}|${period}|${boxId ?? ''}|${last}|${Math.floor(Date.now() / 60_000)}`;
    const hit = cache.get(key) as ReturnType<typeof computeNow> | undefined;
    if (hit) return hit;
    const r = computeNow(territoryId, period, boxId);
    if (cache.size > 40) cache.clear();
    // после расчёта (expireDue мог записать событие) — ключ по фактическому последнему событию
    const after = one<{ n: number | null }>('SELECT max(id) n FROM events')?.n ?? 0;
    cache.set(`${territoryId}|${period}|${boxId ?? ''}|${after}|${Math.floor(Date.now() / 60_000)}`, r);
    return r;
  }
  function computeNow(territoryId = 'KZ', period = 'month', boxId: string | null = null) {
    d.expireDue();   // истёкшие брони освобождаются той же логикой, что и при бронировании
    const now = Date.now();
    const locById = new Map(all<Loc>('SELECT id, parent_id, level, name, full_name, build_model, lat, lon FROM locations').map((l) => [l.id, l]));
    const localityOf = (id: string | null | undefined): string | null => {
      let cur = id ? locById.get(id) : undefined; let guard = 0;
      while (cur && guard++ < 12) { if (cur.level === 'locality') return cur.id; cur = cur.parent_id ? locById.get(cur.parent_id) : undefined; }
      return null;
    };
    const buildingOf = (id: string | null | undefined): Loc | null => {
      let cur = id ? locById.get(id) : undefined; let guard = 0;
      while (cur && guard++ < 12) { if (cur.level === 'building') return cur; cur = cur.parent_id ? locById.get(cur.parent_id) : undefined; }
      return null;
    };
    const terr = territories();
    const t = terr.find((x) => x.id === territoryId) ?? terr[0];
    // населённые пункты в выбранной территории (страна — все, включая объекты без привязки к пункту)
    const inScope = (loc: string | null) => {
      if (t.id === 'KZ') return true;
      let cur = loc ? locById.get(loc) : undefined; let guard = 0;
      while (cur && guard++ < 12) { if (cur.id === t.id) return true; cur = cur.parent_id ? locById.get(cur.parent_id) : undefined; }
      return false;
    };

    /* ОРК и их населённый пункт: место установки → иначе адреса, которые ОРК обслуживает → иначе опора/колодец трассы */
    const boxesAll = all<{ id: string; name: string; location_id: string | null; location: string | null; capacity: number; splitter_id: string | null }>('SELECT id, name, location_id, location, capacity, splitter_id FROM boxes ORDER BY id');
    const addrs = all<{ id: string; name: string; location_id: string | null; serving_box_id: string | null; feasibility: string }>('SELECT id, name, location_id, serving_box_id, feasibility FROM addresses ORDER BY id');
    const boxLoc = new Map<string, string | null>();
    for (const b of boxesAll) {
      let l = localityOf(b.location_id);
      if (!l) { const a = addrs.find((x) => x.serving_box_id === b.id && localityOf(x.location_id)); l = a ? localityOf(a.location_id) : null; }
      boxLoc.set(b.id, l);
    }
    const boxes = boxesAll.filter((b) => inScope(boxLoc.get(b.id) ?? null));
    const boxIds = new Set(boxes.map((b) => b.id));

    /* ───── порты: одно состояние на порт ───── */
    const ontOnPort = new Map(all<{ port_id: string; serial: string }>(`SELECT port_id, serial FROM terminals WHERE kind = 'ONT' AND port_id IS NOT NULL AND status IN ('installed','awaiting_dismantle')`).map((r) => [r.port_id, r.serial]));
    const svcOnPort = new Set(all<{ port_id: string }>(`SELECT port_id FROM services WHERE port_id IS NOT NULL AND status <> 'terminated'`).map((r) => r.port_id));
    // занятый порт: с услугой абонента (заказ) или ONT без услуги (линия застройщика / Welcome) — для атласа и сетки портов
    const subPort = new Set(all<{ port_id: string }>(`SELECT port_id FROM services WHERE port_id IS NOT NULL AND status IN ('active','pending_activation','activation_failed') AND order_id IS NOT NULL`).map((r) => r.port_id));
    const unknownRes = new Set(all<{ id: string }>(`SELECT id FROM ops_resources WHERE resource_status = 'unknown'`).map((r) => r.id));
    const classify = (p: PortRow): { cls: PortClass; blocked: Blocked; expired: boolean } => {
      const expired = p.state === 'reserved' && !!p.reserved_until && Date.parse(p.reserved_until) <= now;
      if (p.state === 'occupied') return { cls: 'occupied', blocked: null, expired };
      if (p.state === 'reserved') return { cls: 'reserved', blocked: null, expired };
      const b = d.blockedResource(p);
      if (b) return { cls: b.administrativeState === 'locked' && b.resourceStatus === 'standby' ? 'not_commissioned' : 'blocked', blocked: b, expired };
      if (p.splitter_output == null) return { cls: 'not_wired', blocked: null, expired };
      if (p.condition === 'faulty') return { cls: 'faulty', blocked: null, expired };
      if (p.ont_serial || ontOnPort.has(p.id) || svcOnPort.has(p.id)) return { cls: 'physically_busy', blocked: null, expired };
      if (unknownRes.has(p.id) || unknownRes.has(p.box_id)) return { cls: 'unconfirmed', blocked: null, expired };
      return { cls: 'free', blocked: null, expired };
    };
    const zero = (): Record<PortClass, number> => ({ occupied: 0, reserved: 0, not_commissioned: 0, blocked: 0, not_wired: 0, faulty: 0, physically_busy: 0, unconfirmed: 0, free: 0 });
    const tot = zero(); let physical = 0; let expiredRes = 0;
    const openDsc = all<{ id: string; kind: string; resource_id: string; source: string; in_account: string; in_source: string; payload: string; created_at: string }>(`SELECT id, kind, resource_id, source, in_account, in_source, payload, created_at FROM discrepancies WHERE state = 'open' ORDER BY created_at DESC`);
    const dscRes = new Set(openDsc.flatMap((x) => { const pl = J<Record<string, string>>(x.payload, {}); return [x.resource_id, pl.port_id, pl.account_port].filter(Boolean) as string[]; }));
    const set = settings();
    const portsOf = new Map<string, Array<PortRow & { cls: PortClass; cls_label: string; blocked_by: string | null; expired: boolean }>>();
    const boxRows = boxes.map((b) => {
      const ps = all<PortRow>('SELECT * FROM box_ports WHERE box_id = ? ORDER BY number', b.id);
      const c = zero();
      const view = ps.map((p) => { const r = classify(p); c[r.cls]++; if (r.expired) expiredRes++; return { ...p, cls: r.cls, cls_label: PORT_CLASS_RU[r.cls], blocked_by: r.blocked?.id ?? null, expired: r.expired }; });
      portsOf.set(b.id, view);
      physical += ps.length;
      for (const k of Object.keys(c) as PortClass[]) tot[k] += c[k];
      const service = view.filter((p) => p.cls === 'occupied' && (subPort.has(p.id) || !!p.order_id)).length;
      const commissioned = ps.length - c.not_commissioned - c.not_wired;
      const unavailable = c.not_commissioned + c.blocked + c.not_wired + c.faulty + c.physically_busy + c.unconfirmed;
      const load = commissioned > 0 ? Math.round(((c.occupied + c.reserved) / commissioned) * 100) : null;
      const check = c.faulty + c.physically_busy + c.unconfirmed + c.blocked > 0 || ps.some((p) => dscRes.has(p.id) || (p.ont_serial && dscRes.has(p.ont_serial)));
      const state = ps.length && commissioned <= 0 ? 'not_commissioned' : check ? 'check' : c.free === 0 ? 'none' : load != null && load >= set.warnPct ? 'low' : 'ok';
      const loc = b.location_id ? locById.get(b.location_id)?.full_name ?? null : null;
      return { id: b.id, name: b.name, address: loc ?? b.location ?? null, total: ps.length, commissioned, occupied: c.occupied, reserved: c.reserved, free: c.free, unavailable, load_pct: load,
        state, state_label: ({ ok: 'Есть свободные порты', low: 'Мало свободных портов', none: 'Свободных портов нет', check: 'Требуется проверка', not_commissioned: 'Не введена в эксплуатацию' } as Record<string, string>)[state],
        state_note: commissioned <= 0 ? (c.not_wired === ps.length ? 'порты не заведены в линию' : 'принята, не введена') : null,
        service, ont_idle: c.occupied - service, faulty: c.faulty, not_wired: c.not_wired, not_commissioned: c.not_commissioned, blocked: c.blocked, physically_busy: c.physically_busy, unconfirmed: c.unconfirmed,
        expansion: c.free === 0 && state !== 'not_commissioned', first_port: ps[0]?.id ?? null, locality_id: boxLoc.get(b.id) ?? null };
    });
    const RANK: Record<string, number> = { none: 0, low: 1, check: 2, ok: 3, not_commissioned: 4 };   // сначала ОРК, где заканчиваются свободные порты
    boxRows.sort((a, b) => RANK[a.state] - RANK[b.state] || (b.load_pct ?? -1) - (a.load_pct ?? -1) || a.free - b.free || a.name.localeCompare(b.name, 'ru', { numeric: true }));
    const commissionedAll = physical - tot.not_commissioned - tot.not_wired;
    const ports = {
      physical, commissioned: commissionedAll, available: tot.free, occupied: tot.occupied, reserved: tot.reserved, reserved_expired: expiredRes,
      faulty: tot.faulty, blocked: tot.blocked, not_commissioned: tot.not_commissioned, not_wired: tot.not_wired, physically_busy: tot.physically_busy, unconfirmed: tot.unconfirmed,
      load_pct: commissionedAll > 0 ? Math.round(((tot.occupied + tot.reserved) / commissionedAll) * 100) : null,
    };

    /* ───── сеть выше ОРК: OLT, PON-порты, сплиттеры, кроссы — по цепочкам ОРК территории ───── */
    const olts = new Set<string>(), pons = new Set<string>(), splitters = new Set<string>(), odfs = new Set<string>();
    const boxesOfElement = new Map<string, Set<string>>();
    const addEl = (el: string | null | undefined, box: string) => { if (!el) return; if (!boxesOfElement.has(el)) boxesOfElement.set(el, new Set()); boxesOfElement.get(el)!.add(box); };
    for (const b of boxesAll) {
      const p = d.networkPath(b.id);
      const mine = boxIds.has(b.id);
      if (p) {
        for (const el of [p.olt.id, p.olt_port.id, p.splitter.id, p.parent_splitter?.id, p.odf.id]) addEl(el, b.id);
        if (mine) { if (p.olt.id) olts.add(p.olt.id); if (p.olt_port.id) pons.add(p.olt_port.id); if (p.splitter.id) splitters.add(p.splitter.id); if (p.parent_splitter?.id) splitters.add(p.parent_splitter.id); if (p.odf.id) odfs.add(p.odf.id); }
      }
    }
    if (t.id === 'KZ') { // вся сеть: и узлы, к которым ещё не подключена ни одна ОРК
      for (const r of all<{ id: string }>('SELECT id FROM olts')) olts.add(r.id);
      for (const r of all<{ id: string }>('SELECT id FROM olt_ports')) pons.add(r.id);
      for (const r of all<{ id: string }>('SELECT id FROM splitters')) splitters.add(r.id);
      for (const r of all<{ id: string }>('SELECT id FROM odfs')) odfs.add(r.id);
    }
    const struct = all<{ kind: string; locality_id: string | null }>('SELECT kind, locality_id FROM structures').filter((s) => inScope(s.locality_id));
    const cables = all<{ length_m: number | null; locality_id: string | null }>('SELECT length_m, locality_id FROM cable_segments').filter((c) => inScope(c.locality_id));
    const infra = {
      olt: olts.size, pon_ports: pons.size, odf: odfs.size, splitters: splitters.size, boxes: boxes.length,
      poles: struct.filter((s) => s.kind === 'pole').length, manholes: struct.filter((s) => s.kind === 'manhole').length, closures: struct.filter((s) => s.kind === 'closure').length,
      cable_segments: cables.length, cable_km: Math.round(cables.reduce((a, c) => a + (c.length_m ?? 0), 0) / 100) / 10, cable_unmeasured: cables.filter((c) => c.length_m == null).length,
    };

    /* ───── покрытие: та же проверка техвозможности (TMF645), что при подключении ───── */
    const addrIn = addrs.filter((a) => inScope(localityOf(a.location_id)));
    const cov = { addresses: addrIn.length, confirmed: 0, no_capacity: 0, survey: 0, connected: 0, available: 0, pct: 0 as number | null,
      mdu: { buildings: 0, units: 0, lines: 0, free_lines: 0 } };
    const mduSeen = new Set<string>();
    for (const a of addrIn) {
      let f = 'requires_check'; let lines: { total: number; without_subscriber: number } | undefined;
      try { const r = d.checkAddress(a.id); f = r.feasibility; lines = r.lines; } catch { f = 'requires_check'; }
      if (f === 'requires_check') cov.survey++;
      else if (f === 'no_free_ports') { cov.confirmed++; cov.no_capacity++; }
      else { cov.confirmed++; if (f === 'already_connected') cov.connected++; else cov.available++; }
      const bld = buildingOf(a.location_id);
      if (bld && bld.build_model === 'preinstalled' && !mduSeen.has(bld.id)) {
        mduSeen.add(bld.id); cov.mdu.buildings++;
        cov.mdu.units += (one<{ n: number }>(`SELECT count(*) n FROM locations WHERE level = 'unit' AND (parent_id = ? OR parent_id IN (SELECT id FROM locations WHERE parent_id = ?))`, bld.id, bld.id)?.n ?? 0);
      }
      if (lines) { cov.mdu.lines += lines.total; cov.mdu.free_lines += lines.without_subscriber; }
    }
    cov.pct = cov.addresses ? Math.round((cov.confirmed / cov.addresses) * 100) : null;
    const coverage = { ...cov, with_capability: cov.confirmed - cov.no_capacity };

    /* ───── ONT в сети (склад и инсталляторы — в разделе «Склад») ───── */
    const onts = all<{ serial: string; status: string; port_id: string | null; unit_id: string | null; address_id: string | null }>(
      `SELECT serial, status, port_id, unit_id, address_id FROM terminals WHERE kind = 'ONT' AND status IN ('installed','awaiting_dismantle') ORDER BY serial`);
    const portRow = (id: string | null) => (id ? one<PortRow>('SELECT * FROM box_ports WHERE id = ?', id) : undefined);
    const ontIn = onts.filter((o) => { const p = portRow(o.port_id); return p ? boxIds.has(p.box_id) : t.id === 'KZ'; });
    let devOk = true;
    const ontV = ontIn.map((o) => {
      const p = portRow(o.port_id);
      const svcSub = one<{ id: string; status: string }>(`SELECT id, status FROM services WHERE ont_serial = ? AND status = 'active' AND order_id IS NOT NULL LIMIT 1`, o.serial);
      const freeLine = one<{ id: string }>(`SELECT id FROM services WHERE ont_serial = ? AND status = 'active' AND order_id IS NULL LIMIT 1`, o.serial);
      let dev: ReturnType<NetOverviewDeps['deviceStatus']> | null = null;
      try { dev = o.status === 'installed' ? d.deviceStatus(o.serial) : null; } catch { devOk = false; }
      const fault = d.ontFault(o.serial);
      const dsc = dscRes.has(o.serial) || (!!p && dscRes.has(p.id)) || !p || p.ont_serial !== o.serial;
      const bld = buildingOf(o.unit_id ?? p?.unit_id ?? null);
      const incident = p ? (one<{ n: number }>(`SELECT count(*) n FROM incidents WHERE status = 'active'`)?.n ?? 0) > 0 && !!all<{ element_id: string }>(`SELECT element_id FROM incidents WHERE status = 'active'`).some((i) => boxesOfElement.get(i.element_id)?.has(p.box_id) || i.element_id === p.box_id) : false;
      // готов к самостоятельному подключению (модель застройщика, правило resolve_qr → register_order): все проверки, не «любой ONT без услуги»
      const ready = !svcSub && o.status === 'installed' && !!p && p.ont_serial === o.serial && !!(o.unit_id ?? p.unit_id) && bld?.build_model === 'preinstalled' && !!freeLine
        && !fault && !!dev?.online && dev.state === 'online' && !dsc && !incident && !p.order_id;
      return { serial: o.serial, with_service: !!svcSub, offline: dev ? !dev.online : o.status === 'installed' ? null : null, low: dev?.state === 'weak_signal', discrepancy: dsc || !!fault, ready, fault, port_id: p?.id ?? null, box_id: p?.box_id ?? null };
    });
    const ont = {
      total: ontV.length, with_service: ontV.filter((x) => x.with_service).length, without_service: ontV.filter((x) => !x.with_service).length,
      ready_self: ontV.filter((x) => x.ready).length, offline: devOk ? ontV.filter((x) => x.offline === true).length : null,
      low_signal: devOk ? ontV.filter((x) => x.low).length : null, discrepancy: ontV.filter((x) => x.discrepancy).length,
      awaiting_dismantle: ontIn.filter((o) => o.status === 'awaiting_dismantle').length,
    };

    /* ───── аварии: из раздела «Аварии» ───── */
    const boxOfRes = (r: string): string[] => {
      if (boxIds.has(r) || boxesAll.some((b) => b.id === r)) return [r];
      const p = portRow(r); if (p) return [p.box_id];
      const term = one<{ port_id: string | null }>('SELECT port_id FROM terminals WHERE serial = ?', r); if (term?.port_id) { const pp = portRow(term.port_id); if (pp) return [pp.box_id]; }
      const s = one<{ port_id: string | null }>('SELECT port_id FROM services WHERE id = ?', r); if (s?.port_id) { const pp = portRow(s.port_id); if (pp) return [pp.box_id]; }
      return [...(boxesOfElement.get(r) ?? [])];
    };
    const f = d.faults();
    const locName = t.id === 'KZ' ? null : t.name;
    const problemIn = (p: any) => {
      if (t.id === 'KZ') return true;
      const bx = [...(p.affected ?? []).flatMap((s: any) => [s.id, s.ont].filter(Boolean)), p.root_cause_resource].filter(Boolean).flatMap((r: string) => boxOfRes(r));
      if (bx.length) return bx.some((b: string) => boxIds.has(b));
      return !!locName && String(p.affected_location ?? p.territory ?? '').includes(locName.replace(/^(с\.|г\.)\s*/, ''));
    };
    const ps = f.problems.filter(problemIn);
    const act = ps.filter((p) => p.active);
    const affected = new Set(act.flatMap((p) => (p.affected ?? []).map((s: any) => s.id)));
    const rank = (p: any) => (p.sla?.overdue ? 0 : 1) * 1e6 + (p.mass ? 0 : 1) * 1e5 + (p.priority ?? 5) * 1e4 - Math.min(9999, p.affected_number ?? 0);
    const top = [...act].sort((a, b) => rank(a) - rank(b) || (a.sla?.left_min ?? 1e9) - (b.sla?.left_min ?? 1e9)).slice(0, 3).map((p) => ({
      id: p.id, name: p.name, place: p.root_name && p.mass ? p.root_name : p.affected_location ?? p.root_name ?? null, stage_label: p.stage_label, stage: p.stage, mass: p.mass,
      affected: p.affected_number, overdue: !!p.sla?.overdue, overdue_min: p.sla?.overdue_min ?? null, left_min: p.sla?.left_min ?? null, warn: !!p.sla?.warn }));
    const p0 = period === '7d' ? now - 7 * 864e5 : period === '30d' ? now - 30 * 864e5 : period === '90d' ? now - 90 * 864e5 : new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const inPeriod = ps.filter((p) => Date.parse(p.creation_date) >= p0 && p.stage !== 'cancelled');
    const isPower = (p: any) => (p.alarms ?? []).some((a: any) => a.cause === 'powerProblem');
    const causes = {
      optics: inPeriod.filter((p) => p.category === 'optics' && !isPower(p)).length,
      equipment: inPeriod.filter((p) => p.category === 'equipment' && !isPower(p)).length,
      power: inPeriod.filter(isPower).length,
      other: inPeriod.filter((p) => !['optics', 'equipment'].includes(p.category) && !isPower(p)).length,
    };

    /* ───── качество: услуги с ухудшением и тесты вне порогов ───── */
    const svcIn = (id: string) => { const s = one<{ port_id: string | null }>('SELECT port_id FROM services WHERE id = ?', id); const p = portRow(s?.port_id ?? null); return p ? boxIds.has(p.box_id) : t.id === 'KZ'; };
    const degraded = new Set<string>();
    for (const id of affected) if (one(`SELECT 1 FROM services WHERE id = ? AND status = 'active'`, id) && svcIn(id)) degraded.add(id);
    for (const o of ontV) if (o.low) { const s = one<{ id: string }>(`SELECT id FROM services WHERE ont_serial = ? AND status = 'active' LIMIT 1`, o.serial); if (s) degraded.add(s.id); }
    const lastTests = all<{ id: string; service_id: string; order_id: string | null; result: string | null; violation: string | null; completed_at: string | null; started_at: string }>(
      `SELECT st.* FROM service_tests st WHERE st.rowid = (SELECT x.rowid FROM service_tests x WHERE x.service_id = st.service_id ORDER BY x.started_at DESC, x.cycle DESC, x.attempt DESC LIMIT 1)`)
      .filter((x) => one(`SELECT 1 FROM services WHERE id = ? AND status <> 'terminated'`, x.service_id) && svcIn(x.service_id));
    const viol = lastTests.filter((x) => x.result === 'failed' || x.violation);
    const tests = { services: viol.length, list: viol.slice(0, 50).map((x) => { const v = J<Record<string, string>>(x.violation, {}); return { id: x.id, service_id: x.service_id, order_id: x.order_id, at: x.completed_at ?? x.started_at, metric: v.metric ?? null, value: v.value ?? null, norm: v.norm ?? null }; }) };

    /* ───── требует проверки: реальные расхождения ───── */
    const DSC_RU: Record<string, string> = { ont_port: 'ONT зарегистрирован на другом порту', port_line: 'Порт не совпадает с исполнительной схемой', unknown_ont: 'На OLT найден ONT, которого нет в учёте', serial: 'Серийный номер не совпадает' };
    const checks: Array<{ type: string; object: string; action: string; unit: string; link: { page: string; id?: string } | null; count?: number }> = [];
    for (const x of openDsc) {
      const bx = boxOfRes(x.resource_id); if (t.id !== 'KZ' && bx.length && !bx.some((b) => boxIds.has(b))) continue;
      checks.push({ type: DSC_RU[x.kind] ?? 'Расхождение сверки', object: `${x.resource_id} · ${x.in_account} / ${x.in_source}`, action: 'Решить расхождение: исправить учёт или сеть', unit: 'Оператор центра управления', link: { page: 'uploads', id: 'dsc' } });
    }
    for (const [bid, list] of portsOf) for (const p of list) {
      if (p.cls === 'physically_busy') checks.push({ type: 'Порт числится свободным, но фактически занят', object: `${boxes.find((b) => b.id === bid)?.name ?? bid}, порт ${p.number}`, action: 'Сверить ONT на порту и привязать к заказу или снять', unit: 'Сетевой инженер', link: { page: 'network', id: p.id } });
      if (p.state === 'reserved' && !p.order_id) checks.push({ type: 'Бронь без заказа', object: `${boxes.find((b) => b.id === bid)?.name ?? bid}, порт ${p.number}`, action: 'Снять бронь или привязать заказ', unit: 'Оператор центра управления', link: { page: 'network', id: p.id } });
      if (p.expired) checks.push({ type: 'Истёкшая бронь', object: `${boxes.find((b) => b.id === bid)?.name ?? bid}, порт ${p.number}`, action: 'Дождаться автоматического снятия или снять вручную', unit: 'Оператор центра управления', link: { page: 'network', id: p.id } });
      if (p.cls === 'unconfirmed') checks.push({ type: 'Состояние порта не подтверждено', object: `${boxes.find((b) => b.id === bid)?.name ?? bid}, порт ${p.number}`, action: 'Подтвердить состояние обследованием', unit: 'Сетевой инженер', link: { page: 'network', id: p.id } });
    }
    for (const o of ontV) if (o.fault) checks.push({ type: 'Оборудование есть в учёте, но не видно на OLT', object: `ONT ${o.serial}`, action: 'Проверить регистрацию ONT на OLT', unit: 'Сетевой инженер', link: o.port_id ? { page: 'network', id: o.port_id } : null });
    const unbound = all<{ id: string; order_id: string | null; port_id: string | null; ont_serial: string | null }>(`SELECT id, order_id, port_id, ont_serial FROM services WHERE status = 'active'`)
      .filter((s) => { const p = portRow(s.port_id); if (t.id !== 'KZ' && (!p || !boxIds.has(p.box_id))) return false; return !p || !s.ont_serial || p.state !== 'occupied' || (p.ont_serial != null && p.ont_serial !== s.ont_serial); });
    for (const s of unbound) checks.push({ type: 'Активная услуга без надлежащей привязки к ресурсу', object: `${s.id}${s.order_id ? ` · ${s.order_id}` : ''}`, action: 'Привязать услугу к порту и ONT', unit: 'Сетевой инженер', link: s.port_id ? { page: 'network', id: s.port_id } : null });
    if (coverage.survey) checks.push({ type: 'Адреса требуют обследования', object: `${coverage.survey} адресов без подтверждённой обслуживающей ОРК`, action: 'Запланировать обследование (наряд «Обследование адреса»)', unit: 'Сетевой инженер', link: null, count: coverage.survey });

    /* ───── заказы на подключение (только предоставление ресурса и услуги) ───── */
    const conn = all<{ id: string; address_id: string | null; svc: string | null }>(`SELECT o.id, o.address_id, s.status svc FROM orders o LEFT JOIN services s ON s.order_id = o.id
      WHERE o.status IN ('new','port_reserved','installed') AND NOT (o.status = 'installed' AND s.status = 'active')`)
      .filter((o) => { const a = addrs.find((x) => x.id === o.address_id); return inScope(a ? localityOf(a.location_id) : null); });
    let wos: ReturnType<NetOverviewDeps['workOrders']> = []; try { wos = d.workOrders(); } catch { wos = []; }
    const failedHeld = conn.filter((o) => o.svc === 'activation_failed' || wos.some((w) => w.order_id === o.id && ['held', 'failed'].includes(w.state)));
    const jeop = conn.filter((o) => wos.some((w) => w.order_id === o.id && w.jeopardy && ['acknowledged', 'pending', 'inProgress', 'held'].includes(w.state)));
    const orders = { in_progress: conn.length - failedHeld.length, failed_held: failedHeld.length, jeopardy: jeop.length };

    // карта: объекты территории для фокуса
    const geo = all<{ object_type: string; object_id: string; lat: number; lon: number }>(`SELECT object_type, object_id, lat, lon FROM geo_points WHERE lat IS NOT NULL`).filter((g) => g.object_type === 'box' && boxIds.has(g.object_id));

    return {
      generated_at: nowIso(),
      territory: { id: t.id, name: t.name, level: t.level }, territories: terr, period,
      settings: set, proposal: NET_PROPOSAL,
      ports, boxes: boxRows,
      health: { open_faults: act.length, degraded_services: degraded.size, test_violations: tests.services },
      faults: { active: act.length, mass: act.filter((p) => p.mass).length, overdue: act.filter((p) => p.sla?.overdue).length, affected: affected.size, top, causes, period_from: new Date(p0).toISOString() },
      quality: { ont_low_signal: ont.low_signal, ont_offline: ont.offline, degraded_services: degraded.size },
      coverage, infra, ont, tests, checks, orders,
      map: { boxes: geo.map((g) => ({ id: g.object_id, lat: g.lat, lon: g.lon })) },
      ...(boxId ? { box_ports: (portsOf.get(boxId) ?? []).map((p) => {
        const s = p.order_id ? one<{ id: string; status: string }>('SELECT id, status FROM services WHERE order_id = ?', p.order_id) : one<{ id: string; status: string }>(`SELECT id, status FROM services WHERE port_id = ? AND status <> 'terminated' LIMIT 1`, p.id);
        const unit = p.unit_id ? locById.get(p.unit_id)?.full_name ?? null : null;
        const addr = p.order_id ? one<{ name: string }>('SELECT a.name FROM orders o JOIN addresses a ON a.id = o.address_id WHERE o.id = ?', p.order_id)?.name ?? null : null;
        const sub = p.cls === 'occupied' ? (subPort.has(p.id) || !!p.order_id ? 'service' : 'ont_idle') : p.cls;
        return { id: p.id, number: p.number, cls: p.cls, sub, cls_label: p.cls === 'occupied' ? (sub === 'service' ? 'Подключена услуга' : 'ONT без услуги') : p.cls_label, order_id: p.order_id, ont_serial: p.ont_serial ?? ontOnPort.get(p.id) ?? null, service: s?.id ?? null, service_status: s?.status ?? null,
          place: unit ?? addr, reserved_until: p.reserved_until, expired: p.expired, blocked_by: p.blocked_by, splitter_output: p.splitter_output };
      }) } : {}),
    };
  }

  /** Карточка ОРК для обзора: каждый порт с его состоянием (тот же расчёт, что и сводка). */
  function box(id: string, territoryId = 'KZ') {
    const r = compute(territoryId, 'month', id);
    const b = r.boxes.find((x) => x.id === id);
    return b ? { box: b, ports: r.box_ports ?? [], settings: r.settings } : null;
  }

  return { compute, fresh: computeNow, territories, settings, saveSettings, box };
}
export type NetOverview = ReturnType<typeof createNetOverview>;
