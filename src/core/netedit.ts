/**
 * Конструктор сети (15.12): инженер сети через интерфейс техучёта заводит и правит сеть — без изменения кода.
 * Населённый пункт → улицы и дома (справочник адресов, TMF673/675) → OLT с моделью и PON-портами → узлы связи, опоры, колодцы,
 * муфты → сплиттеры → ОРК с портами → участки кабеля с фактической геометрией, волокна и их состояние → абонентские линии → зоны покрытия.
 * Всё — ресурсы TMF639 в существующих таблицах учёта (olts, olt_ports, structures, splitters, boxes, box_ports, cable_segments) и
 * расширения DALACOM (cable_fibers, subscriber_lines, coverage_zones). Каждое изменение — событие в журнале и шине.
 * Исполнительная схема не перезаписывается молча: правка существующего участка пишет «было → стало» в событие.
 */
import type { Db } from './db.ts';
import { nowIso } from './db.ts';
import { fail } from './errors.ts';
import type { Ctx } from './service.ts';

type LogInput = { action: string; summary: string; order_id?: string | null; ont_serial?: string | null; port_id?: string | null; data?: Record<string, unknown>; entity?: Record<string, unknown> };
type Deps = { logEvent: (ctx: Ctx, e: LogInput) => void; tx: <T>(fn: () => T) => T };
const num = (v: unknown) => (v === '' || v == null ? null : Number(v));
const inKz = (lat: number | null, lon: number | null) => lat == null || lon == null || (lat >= 40.5 && lat <= 55.5 && lon >= 46 && lon <= 87.5);
const TR: Record<string, string> = { а: 'A', ә: 'A', б: 'B', в: 'V', г: 'G', ғ: 'G', д: 'D', е: 'E', ё: 'E', ж: 'ZH', з: 'Z', и: 'I', і: 'I', й: 'Y', к: 'K', қ: 'K', л: 'L', м: 'M', н: 'N', ң: 'N', о: 'O', ө: 'O', п: 'P', р: 'R', с: 'S', т: 'T', у: 'U', ұ: 'U', ү: 'U', ф: 'F', х: 'H', һ: 'H', ц: 'TS', ч: 'CH', ш: 'SH', щ: 'SCH', ъ: '', ы: 'Y', ь: '', э: 'E', ю: 'YU', я: 'YA' };
const slug = (s: string) => s.toLowerCase().replace(/^(с\.|г\.|пос\.|ул\.)\s*/, '').split('').map((c) => TR[c] ?? (/[a-z0-9]/.test(c) ? c.toUpperCase() : '-')).join('').replace(/-+/g, '-').replace(/^-|-$/g, '').replace(/^(OLT|ORK|ORKSPN|SPL|CBL|ZONE)-/, '').slice(0, 24) || 'X';

export const FIBER_STATES = ['free', 'used', 'reserved', 'damaged'] as const;
export const FIBER_RU: Record<string, string> = { free: 'Свободно', used: 'Занято', reserved: 'Резерв', damaged: 'Повреждено' };

export function createNetEdit(db: Db, d: Deps) {
  const one = <T>(sql: string, ...a: Array<string | number | null>) => db.prepare(sql).get(...a) as unknown as T | undefined;
  const all = <T>(sql: string, ...a: Array<string | number | null>) => db.prepare(sql).all(...a) as unknown as T[];
  const run = (sql: string, ...a: Array<string | number | null>) => db.prepare(sql).run(...a);
  const uniq = (base: string, exists: (id: string) => boolean) => { let id = base, n = 2; while (exists(id)) id = `${base}-${n++}`; return id; };
  const has = (table: string, col = 'id') => (id: string) => !!one(`SELECT 1 FROM ${table} WHERE ${col} = ?`, id);
  const need = (v: unknown, msg: string) => { if (v == null || String(v).trim() === '') fail('VALIDATION_ERROR', msg); return String(v).trim(); };
  const geoCheck = (lat: number | null, lon: number | null) => { if ((lat == null) !== (lon == null) || !inKz(lat, lon)) fail('VALIDATION_ERROR', 'Координаты: широта и долгота вместе, в пределах Казахстана.'); };
  const ev = (ctx: Ctx, action: string, summary: string, data: Record<string, unknown>, entity: Record<string, unknown>) => d.logEvent(ctx, { action, summary, data, entity });
  const setGeo = (ctx: Ctx, type: 'box' | 'olt', id: string, lat: number | null, lon: number | null) => {
    if (lat == null) return;
    const at = nowIso();
    run(`INSERT INTO geo_points(object_type, object_id, lat, lon, source, accuracy_m, measured_at, actor) VALUES(?,?,?,?, 'map', 5, ?, ?) ON CONFLICT(object_type, object_id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, source = 'map', measured_at = excluded.measured_at, actor = excluded.actor`, type, id, lat, lon!, at, ctx.actor ?? null);
    run(`INSERT INTO geo_history(object_type, object_id, lat, lon, source, accuracy_m, at, actor) VALUES(?,?,?,?, 'map', 5, ?, ?)`, type, id, lat, lon!, at, ctx.actor ?? null);
  };
  const localityOf = (locId: string | null): string | null => {
    let cur = locId ? one<{ id: string; parent_id: string | null; level: string }>('SELECT id, parent_id, level FROM locations WHERE id = ?', locId) : undefined; let n = 0;
    while (cur && n++ < 12) { if (cur.level === 'locality') return cur.id; cur = cur.parent_id ? one('SELECT id, parent_id, level FROM locations WHERE id = ?', cur.parent_id) : undefined; }
    return null;
  };

  /* ───── справочник адресов: область → населённый пункт → улица → дом (→ подъезд → квартира) ───── */
  function createLocality(ctx: Ctx, i: { region_id?: string; region_name?: string; name: string; kind?: 'село' | 'город'; lat?: number; lon?: number }) {
    return d.tx(() => {
      const raw = need(i.name, 'Название населённого пункта обязательно.');
      const name = /^(с\.|г\.|пос\.)\s/.test(raw) ? raw : `${i.kind === 'город' ? 'г.' : 'с.'} ${raw}`;
      const lat = num(i.lat), lon = num(i.lon); geoCheck(lat, lon);
      let region = i.region_id ? one<{ id: string; name: string }>(`SELECT id, name FROM locations WHERE id = ? AND level = 'region'`, i.region_id) : undefined;
      if (!region) {
        const rn = need(i.region_name, 'Выберите область или укажите название новой.');
        region = one(`SELECT id, name FROM locations WHERE level = 'region' AND name = ?`, rn);
        if (!region) { const id = uniq(`LOC-R-${slug(rn)}`, has('locations')); run(`INSERT INTO locations(id, parent_id, level, name, full_name, origin, updated_at) VALUES(?, NULL, 'region', ?, ?, 'manual', ?)`, id, rn, rn, nowIso()); region = { id, name: rn }; }
      }
      if (one(`SELECT 1 FROM locations WHERE parent_id = ? AND level = 'locality' AND name = ?`, region.id, name)) fail('VALIDATION_ERROR', `${name} уже есть в «${region.name}».`);
      const id = uniq(`LOC-L-${slug(name)}`, has('locations'));
      run(`INSERT INTO locations(id, parent_id, level, name, full_name, origin, lat, lon, geo_source, updated_at) VALUES(?, ?, 'locality', ?, ?, 'manual', ?, ?, ?, ?)`, id, region.id, name, name, lat, lon, lat != null ? 'map' : null, nowIso());
      ev(ctx, 'network_location_created', `Населённый пункт ${name} (${region.name}) добавлен в справочник адресов.`, { location: id, region: region.id }, { geographicAddress: { id, '@type': 'GeographicAddress', city: name, stateOrProvince: region.name } });
      return { id, name, region_id: region.id, message: `${name} добавлен.` };
    });
  }
  function createStreet(ctx: Ctx, i: { locality_id: string; name: string }) {
    return d.tx(() => {
      const loc = one<{ id: string; name: string }>(`SELECT id, name FROM locations WHERE id = ? AND level = 'locality'`, need(i.locality_id, 'Выберите населённый пункт.')) ?? fail('VALIDATION_ERROR', 'Населённый пункт не найден.');
      const raw = need(i.name, 'Название улицы обязательно.'); const name = /^(ул\.|пр\.|мкр\.|пер\.)/.test(raw) ? raw : `ул. ${raw}`;
      const ex = one<{ id: string }>(`SELECT id FROM locations WHERE parent_id = ? AND level = 'street' AND name = ?`, loc.id, name);
      if (ex) return { id: ex.id, idempotent: true, message: `${name} уже есть.` };
      const id = uniq(`${loc.id.replace('LOC-L-', 'LOC-S-')}-${slug(name)}`, has('locations'));
      run(`INSERT INTO locations(id, parent_id, level, name, full_name, origin, updated_at) VALUES(?, ?, 'street', ?, ?, 'manual', ?)`, id, loc.id, name, `${loc.name}, ${name}`, nowIso());
      ev(ctx, 'network_location_created', `Улица ${name} (${loc.name}) добавлена.`, { location: id }, { geographicAddress: { id, '@type': 'GeographicAddress', streetName: name, city: loc.name } });
      return { id, name, message: `${name} добавлена.` };
    });
  }
  /** Дом: частный (одна точка обслуживания) или многоквартирный (подъезды × этажи × квартир на этаже → квартиры, точка обслуживания на подъезд). */
  function createBuilding(ctx: Ctx, i: { street_id: string; number: string; lat: number; lon: number; entrances?: number; floors?: number; per_floor?: number; preinstalled?: boolean }) {
    return d.tx(() => {
      const st = one<{ id: string; full_name: string; parent_id: string }>(`SELECT id, full_name, parent_id FROM locations WHERE id = ? AND level = 'street'`, need(i.street_id, 'Выберите улицу.')) ?? fail('VALIDATION_ERROR', 'Улица не найдена.');
      const no = need(i.number, 'Номер дома обязателен.'); const lat = num(i.lat), lon = num(i.lon); geoCheck(lat, lon);
      if (lat == null) fail('VALIDATION_ERROR', 'Поставьте точку дома на карте.');
      const full = `${st.full_name}, ${no}`;
      if (one(`SELECT 1 FROM locations WHERE parent_id = ? AND level = 'building' AND number = ?`, st.id, no)) fail('VALIDATION_ERROR', `${full} уже есть.`);
      const ents = Math.max(0, Math.min(20, Number(i.entrances ?? 0) || 0)), floors = Math.max(1, Math.min(40, Number(i.floors ?? 1) || 1)), per = Math.max(1, Math.min(20, Number(i.per_floor ?? 1) || 1));
      const id = uniq(`${st.id.replace('LOC-S-', 'LOC-B-')}-${slug(no)}`, has('locations')); const at = nowIso();
      run(`INSERT INTO locations(id, parent_id, level, name, full_name, origin, number, lat, lon, geo_source, geo_status, build_model, updated_at) VALUES(?, ?, 'building', ?, ?, 'manual', ?, ?, ?, 'map', 'confirmed', ?, ?)`,
        id, st.id, no, full, no, lat, lon, i.preinstalled ? 'preinstalled' : 'classic', at);
      const addrs: string[] = []; let units = 0;
      const addAddr = (locId: string, name: string, entrance: string | null) => { const aid = uniq(`ADDR-${slug(st.full_name.split(',').pop() ?? '').slice(0, 14)}-${slug(no)}${entrance ? `-${entrance}` : ''}`, has('addresses')); run(`INSERT INTO addresses(id, location_id, name, house, entrance, lat, lon, serving_box_id, feasibility, note) VALUES(?,?,?,?,?,?,?, NULL, 'unverified', 'Заведён в конструкторе сети: обслуживающая ОРК не указана')`, aid, locId, name, no, entrance, lat, lon); addrs.push(aid); };
      if (ents > 0) {
        let flat = 1;
        for (let e = 1; e <= ents; e++) {
          const eid = `${id}-E${e}`;
          run(`INSERT INTO locations(id, parent_id, level, name, full_name, origin, number, lat, lon, updated_at) VALUES(?, ?, 'entrance', ?, ?, 'manual', ?, ?, ?, ?)`, eid, id, `Подъезд ${e}`, `${full}, подъезд ${e}`, String(e), lat, lon, at);
          for (let f = 1; f <= floors; f++) for (let k = 0; k < per; k++, flat++) { run(`INSERT INTO locations(id, parent_id, level, name, full_name, origin, floor, number, lat, lon, updated_at) VALUES(?, ?, 'unit', ?, ?, 'manual', ?, ?, ?, ?, ?)`, `${id}-${String(flat).padStart(3, '0')}`, eid, `кв. ${flat}`, `${full}, кв. ${flat}`, f, String(flat), lat, lon, at); units++; }
          addAddr(eid, `${full}, подъезд ${e}`, String(e));
        }
      } else addAddr(id, full, null);
      ev(ctx, 'network_location_created', `Дом ${full} добавлен${ents ? `: ${ents} подъезд., ${units} кв.` : ''}.`, { location: id, addresses: addrs }, { geographicAddress: { id, '@type': 'GeographicAddress', streetNr: no, streetName: st.full_name } });
      return { id, full_name: full, addresses: addrs, units, message: `${full} добавлен.` };
    });
  }
  /** Точка обслуживания → обслуживающая ОРК (результат обследования): техвозможность подтверждена. */
  function setServingBox(ctx: Ctx, i: { address_id: string; box_id: string | null }) {
    return d.tx(() => {
      const a = one<{ id: string; name: string; serving_box_id: string | null }>('SELECT id, name, serving_box_id FROM addresses WHERE id = ?', need(i.address_id, 'Адрес обязателен.')) ?? fail('ADDRESS_NOT_FOUND', 'Адрес не найден.');
      if (i.box_id && !has('boxes')(i.box_id)) fail('VALIDATION_ERROR', 'ОРК не найдена.');
      run(`UPDATE addresses SET serving_box_id = ?, feasibility = ? WHERE id = ?`, i.box_id ?? null, i.box_id ? 'confirmed' : 'unverified', a.id);
      ev(ctx, 'network_resource_updated', `${a.name}: обслуживающая ОРК ${i.box_id ?? '— снята'} (было ${a.serving_box_id ?? '—'}).`, { address: a.id, box: i.box_id, before: a.serving_box_id }, { resource: { id: a.id, '@type': 'ServicePoint' } });
      return { address_id: a.id, box_id: i.box_id, message: 'Обслуживающая ОРК сохранена.' };
    });
  }

  /* ───── OLT и PON-порты ───── */
  function saveOlt(ctx: Ctx, i: { id?: string; name: string; model?: string; vendor?: string; serial_no?: string; site?: string; pon_capacity?: number; pon_ports?: number; lat?: number; lon?: number }) {
    return d.tx(() => {
      const name = need(i.name, 'Название OLT обязательно.'); const lat = num(i.lat), lon = num(i.lon); geoCheck(lat, lon);
      const cap = Number(i.pon_capacity ?? 16); if (!Number.isInteger(cap) || cap < 1 || cap > 128) fail('VALIDATION_ERROR', 'Ёмкость: 1–128 PON-портов.');
      const ex = i.id ? one<any>('SELECT * FROM olts WHERE id = ?', i.id) : undefined;
      if (i.id && !ex) fail('ELEMENT_NOT_FOUND', `OLT ${i.id} не найден.`);
      const id = ex?.id ?? uniq(`OLT-${slug(name)}`, has('olts'));
      if (ex) {
        const used = one<{ n: number }>('SELECT count(*) n FROM olt_ports WHERE olt_id = ?', id)!.n; if (cap < used) fail('VALIDATION_ERROR', `Заведено ${used} PON-портов — ёмкость не может быть меньше.`);
        run('UPDATE olts SET name = ?, site = ?, pon_capacity = ?, model = ?, vendor = ?, serial_no = ? WHERE id = ?', name, i.site ?? ex.site, cap, i.model ?? null, i.vendor ?? null, i.serial_no ?? null, id);
      } else {
        run('INSERT INTO olts(id, name, site, pon_capacity, model, vendor, serial_no) VALUES(?,?,?,?,?,?,?)', id, name, i.site ?? null, cap, i.model ?? null, i.vendor ?? null, i.serial_no ?? null);
        const n = Math.max(0, Math.min(cap, Number(i.pon_ports ?? 0) || 0));
        for (let k = 1; k <= n; k++) { const pid = `${id}/PON-${String(k).padStart(2, '0')}`; run('INSERT INTO olt_ports(id, olt_id, name, slot, number) VALUES(?,?,?,?,?)', pid, id, `PON 0/1/${k}`, 1, k);
          run(`INSERT OR IGNORE INTO ops_relationships(resource_id, related_id, relationship_type, source, created_at) VALUES(?,?, 'isContainedIn', 'Конструктор сети', ?)`, pid, id, nowIso()); }
      }
      setGeo(ctx, 'olt', id, lat, lon);
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${ex ? 'Изменён' : 'Заведён'} OLT ${name}${i.model ? ` (${i.vendor ? `${i.vendor} ` : ''}${i.model})` : ''}.`, { olt: id, before: ex ?? null }, { resource: { id, '@type': 'Equipment', category: 'OLT', name, resourceSpecification: i.model ? { name: i.model } : undefined } });
      return { id, message: `OLT ${name} сохранён.` };
    });
  }
  function savePon(ctx: Ctx, i: { id?: string; olt_id: string; slot?: number; number: number; name?: string }) {
    return d.tx(() => {
      const olt = one<{ id: string; name: string; pon_capacity: number }>('SELECT id, name, pon_capacity FROM olts WHERE id = ?', need(i.olt_id, 'Выберите OLT.')) ?? fail('ELEMENT_NOT_FOUND', 'OLT не найден.');
      const slot = Number(i.slot ?? 1), no = Number(i.number); if (!Number.isInteger(no) || no < 1) fail('VALIDATION_ERROR', 'Номер порта — целое число от 1.');
      const ex = i.id ? one<any>('SELECT * FROM olt_ports WHERE id = ?', i.id) : undefined;
      const dup = one<{ id: string }>('SELECT id FROM olt_ports WHERE olt_id = ? AND slot = ? AND number = ?', olt.id, slot, no);
      if (dup && dup.id !== ex?.id) fail('VALIDATION_ERROR', `Порт ${slot}/${no} уже заведён на ${olt.name}.`);
      if (!ex && one<{ n: number }>('SELECT count(*) n FROM olt_ports WHERE olt_id = ?', olt.id)!.n >= olt.pon_capacity) fail('VALIDATION_ERROR', `${olt.name}: все ${olt.pon_capacity} PON-портов заведены.`);
      const id = ex?.id ?? uniq(`${olt.id}/PON-${slot}-${no}`, has('olt_ports')); const name = i.name?.trim() || `PON 0/${slot}/${no}`;
      if (ex) run('UPDATE olt_ports SET name = ?, slot = ?, number = ? WHERE id = ?', name, slot, no, id); else run('INSERT INTO olt_ports(id, olt_id, name, slot, number) VALUES(?,?,?,?,?)', id, olt.id, name, slot, no);
      run(`INSERT OR IGNORE INTO ops_relationships(resource_id, related_id, relationship_type, source, created_at) VALUES(?,?, 'isContainedIn', 'Конструктор сети', ?)`, id, olt.id, nowIso());
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${olt.name}: PON-порт ${name} ${ex ? 'изменён' : 'заведён'}.`, { olt_port: id, before: ex ?? null }, { resource: { id, '@type': 'LogicalResource', category: 'PON port' } });
      return { id, message: `PON-порт ${name} сохранён.` };
    });
  }

  /* ───── узлы связи, опоры, колодцы, муфты ───── */
  const KIND_PREFIX: Record<string, string> = { site: 'SITE', pole: 'POLE', manhole: 'MH', closure: 'CL' };
  function saveStructure(ctx: Ctx, i: { id?: string; kind: 'site' | 'pole' | 'manhole' | 'closure'; name: string; lat?: number; lon?: number; locality_id?: string; parent_id?: string | null; spec_id?: string | null; note?: string }) {
    return d.tx(() => {
      if (!KIND_PREFIX[i.kind]) fail('VALIDATION_ERROR', 'Тип: узел связи, опора, колодец или муфта.');
      const name = need(i.name, 'Название обязательно.'); const lat = num(i.lat), lon = num(i.lon); geoCheck(lat, lon);
      const ex = i.id ? one<any>('SELECT * FROM structures WHERE id = ?', i.id) : undefined;
      const loc = i.locality_id ? localityOf(i.locality_id) ?? i.locality_id : ex?.locality_id ?? null;
      const id = ex?.id ?? uniq(`${KIND_PREFIX[i.kind]}-${slug(name)}`, has('structures'));
      const spec = i.spec_id ?? ({ pole: 'POLE', manhole: 'MANHOLE-KKS' } as Record<string, string>)[i.kind] ?? null;
      if (ex) run('UPDATE structures SET name = ?, lat = ?, lon = ?, locality_id = ?, parent_id = ?, spec_id = ?, note = ?, geo_source = ?, geo_measured_at = ? WHERE id = ?', name, lat ?? ex.lat, lon ?? ex.lon, loc, i.parent_id ?? ex.parent_id, spec ?? ex.spec_id, i.note ?? ex.note, lat != null ? 'map' : ex.geo_source, lat != null ? nowIso() : ex.geo_measured_at, id);
      else run('INSERT INTO structures(id, kind, name, spec_id, locality_id, parent_id, lat, lon, geo_source, geo_accuracy_m, geo_measured_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, i.kind, name, spec, loc, i.parent_id ?? null, lat, lon, lat != null ? 'map' : null, lat != null ? 5 : null, lat != null ? nowIso() : null, i.note ?? null);
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${ex ? 'Изменён' : 'Заведён'} объект трассы: ${name}.`, { structure: id, kind: i.kind, before: ex ?? null }, { resource: { id, '@type': 'PhysicalResource', category: i.kind, name } });
      return { id, message: `${name} сохранён.` };
    });
  }

  /* ───── сплиттер ───── */
  function saveSplitter(ctx: Ctx, i: { id?: string; name: string; ratio: string; olt_port_id: string; parent_splitter_id?: string | null; parent_output?: number | null; closure_id?: string | null; location?: string }) {
    return d.tx(() => {
      const name = need(i.name, 'Название сплиттера обязательно.');
      const m = /^1x(\d+)$/i.exec(String(i.ratio ?? '').replace('×', 'x')); if (!m) fail('VALIDATION_ERROR', 'Коэффициент деления: 1x2 … 1x64.');
      const outputs = Number(m![1]); if (outputs < 2 || outputs > 64) fail('VALIDATION_ERROR', 'Коэффициент деления: 1x2 … 1x64.');
      if (!has('olt_ports')(need(i.olt_port_id, 'Укажите PON-порт.'))) fail('VALIDATION_ERROR', 'PON-порт не найден.');
      if (i.parent_splitter_id && !has('splitters')(i.parent_splitter_id)) fail('VALIDATION_ERROR', 'Вышестоящий сплиттер не найден.');
      if (i.closure_id && !one(`SELECT 1 FROM structures WHERE id = ? AND kind = 'closure'`, i.closure_id)) fail('VALIDATION_ERROR', 'Муфта не найдена.');
      const ex = i.id ? one<any>('SELECT * FROM splitters WHERE id = ?', i.id) : undefined;
      if (ex && i.parent_splitter_id === ex.id) fail('VALIDATION_ERROR', 'Сплиттер не может питаться сам от себя.');
      const id = ex?.id ?? uniq(`SPL-${slug(name)}`, has('splitters')); const spec = one<{ id: string }>(`SELECT id FROM resource_specs WHERE id = ?`, `SPL-1x${outputs}`)?.id ?? null;
      if (ex) {
        const used = one<{ n: number }>('SELECT max(bp.splitter_output) n FROM box_ports bp JOIN boxes b ON b.id = bp.box_id WHERE b.splitter_id = ?', id)?.n ?? 0;
        if (used > outputs) fail('VALIDATION_ERROR', `На сплиттере занят выход ${used} — коэффициент меньше нельзя.`);
        run('UPDATE splitters SET name = ?, ratio = ?, outputs = ?, olt_port_id = ?, parent_splitter_id = ?, parent_output = ?, closure_id = ?, location = ?, spec_id = ? WHERE id = ?', name, `1x${outputs}`, outputs, i.olt_port_id, i.parent_splitter_id ?? null, i.parent_output ?? null, i.closure_id ?? null, i.location ?? ex.location, spec, id);
      } else run('INSERT INTO splitters(id, name, ratio, outputs, olt_port_id, spec_id, parent_splitter_id, parent_output, location, closure_id) VALUES(?,?,?,?,?,?,?,?,?,?)', id, name, `1x${outputs}`, outputs, i.olt_port_id, spec, i.parent_splitter_id ?? null, i.parent_output ?? null, i.location ?? null, i.closure_id ?? null);
      // связи слоя TMF639 (цепочка до OLT строится по ним)
      run(`DELETE FROM ops_relationships WHERE resource_id = ? AND relationship_type IN ('connectedTo','isContainedIn')`, id);
      const now = nowIso();
      run(`INSERT OR IGNORE INTO ops_relationships(resource_id, related_id, relationship_type, source, created_at) VALUES(?,?, 'connectedTo', 'Конструктор сети', ?)`, id, i.parent_splitter_id ?? i.olt_port_id, now);
      if (i.closure_id) run(`INSERT OR IGNORE INTO ops_relationships(resource_id, related_id, relationship_type, source, created_at) VALUES(?,?, 'isContainedIn', 'Конструктор сети', ?)`, id, i.closure_id, now);
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${ex ? 'Изменён' : 'Заведён'} сплиттер ${name} (1×${outputs}).`, { splitter: id, before: ex ?? null }, { resource: { id, '@type': 'PhysicalResource', category: 'splitter', name } });
      return { id, message: `Сплиттер ${name} сохранён.` };
    });
  }

  /* ───── ОРК и её порты ───── */
  function saveBox(ctx: Ctx, i: { id?: string; name: string; spec_id?: string; capacity?: number; splitter_id?: string | null; location?: string; location_id?: string | null; lat?: number; lon?: number }) {
    return d.tx(() => {
      const name = need(i.name, 'Номер / название ОРК обязательно.'); const lat = num(i.lat), lon = num(i.lon); geoCheck(lat, lon);
      const cap = Number(i.capacity ?? 8); if (!Number.isInteger(cap) || cap < 1 || cap > 18) fail('VALIDATION_ERROR', 'Ёмкость ОРК: 1–18 портов.');
      const spl = i.splitter_id ? one<{ id: string; outputs: number }>('SELECT id, outputs FROM splitters WHERE id = ?', i.splitter_id) ?? fail('VALIDATION_ERROR', 'Сплиттер не найден.') : null;
      const spec = i.spec_id && one(`SELECT 1 FROM resource_specs WHERE id = ? AND category = 'box'`, i.spec_id) ? i.spec_id : spl ? 'ORKSPN-1x8' : 'ORK-1x8';
      const ex = i.id ? one<any>('SELECT * FROM boxes WHERE id = ?', i.id) : undefined;
      const id = ex?.id ?? uniq(`ORK-${slug(name)}`, has('boxes')); const now = nowIso();
      if (ex) {
        const busy = one<{ n: number }>(`SELECT max(number) n FROM box_ports WHERE box_id = ? AND (state <> 'free' OR ont_serial IS NOT NULL)`, id)?.n ?? 0;
        if (cap < busy) fail('VALIDATION_ERROR', `Порт ${busy} занят — ёмкость меньше нельзя.`);
        run('UPDATE boxes SET name = ?, spec_id = ?, capacity = ?, splitter_id = ?, location_id = ?, location = ? WHERE id = ?', name, spec, cap, spl?.id ?? null, i.location_id ?? ex.location_id, i.location ?? ex.location, id);
        const have = one<{ n: number }>('SELECT count(*) n FROM box_ports WHERE box_id = ?', id)!.n;
        for (let n = have + 1; n <= cap; n++) run(`INSERT INTO box_ports(id, box_id, number, splitter_output, condition, state, updated_at) VALUES(?,?,?,?, 'ok', 'free', ?)`, `${id}-P${String(n).padStart(2, '0')}`, id, n, spl && n <= spl.outputs ? n : null, now);
        if (cap < have) run(`DELETE FROM box_ports WHERE box_id = ? AND number > ? AND state = 'free' AND ont_serial IS NULL`, id, cap);
      } else {
        run('INSERT INTO boxes(id, name, spec_id, capacity, splitter_id, location_id, location) VALUES(?,?,?,?,?,?,?)', id, name, spec, cap, spl?.id ?? null, i.location_id ?? null, i.location ?? null);
        for (let n = 1; n <= cap; n++) run(`INSERT INTO box_ports(id, box_id, number, splitter_output, condition, state, updated_at) VALUES(?,?,?,?, 'ok', 'free', ?)`, `${id}-P${String(n).padStart(2, '0')}`, id, n, spl && n <= spl.outputs ? n : null, now);
      }
      run(`DELETE FROM ops_relationships WHERE resource_id = ? AND relationship_type = 'connectedTo'`, id);
      if (spl) run(`INSERT OR IGNORE INTO ops_relationships(resource_id, related_id, relationship_type, source, created_at) VALUES(?,?, 'connectedTo', 'Конструктор сети', ?)`, id, spl.id, now);
      setGeo(ctx, 'box', id, lat, lon);
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${ex ? 'Изменена' : 'Заведена'} ОРК ${name}: ${cap} портов${spl ? `, сплиттер ${spl.id}` : ', без сплиттера'}.`, { box: id, before: ex ?? null }, { resource: { id, '@type': 'PhysicalResource', category: 'box', name } });
      return { id, message: `ОРК ${name} сохранена.` };
    });
  }
  /** Состояние физического порта ОРК: неисправен / исправен, заведён в линию (выход сплиттера). Занятость — только через заказы. */
  function setPort(ctx: Ctx, i: { id: string; condition?: 'ok' | 'faulty'; splitter_output?: number | null }) {
    return d.tx(() => {
      const p = one<any>('SELECT * FROM box_ports WHERE id = ?', need(i.id, 'Порт обязателен.')) ?? fail('ELEMENT_NOT_FOUND', 'Порт не найден.');
      const cond = i.condition ?? p.condition; if (!['ok', 'faulty'].includes(cond)) fail('VALIDATION_ERROR', 'Состояние: исправен или неисправен.');
      const out = i.splitter_output === undefined ? p.splitter_output : i.splitter_output;
      run('UPDATE box_ports SET condition = ?, splitter_output = ?, updated_at = ? WHERE id = ?', cond, out, nowIso(), p.id);
      ev(ctx, 'network_resource_updated', `Порт ${p.id}: ${cond === 'faulty' ? 'неисправен' : 'исправен'}, выход сплиттера ${out ?? '—'}.`, { port: p.id, before: { condition: p.condition, splitter_output: p.splitter_output } }, { resource: { id: p.id, '@type': 'PhysicalResource', category: 'port', operationalState: cond === 'faulty' ? 'disable' : 'enable' } });
      return { id: p.id, message: 'Порт сохранён.' };
    });
  }

  /* ───── участки кабеля, волокна ───── */
  const endPoint = (id: string): [number, number] | null => {
    const s = one<{ lat: number | null; lon: number | null }>('SELECT lat, lon FROM structures WHERE id = ?', id); if (s?.lat != null) return [s.lon!, s.lat];
    const g = one<{ lat: number; lon: number }>(`SELECT lat, lon FROM geo_points WHERE object_type = 'box' AND object_id = ?`, id); if (g) return [g.lon, g.lat];
    return null;
  };
  const meters = (path: number[][]) => { let m = 0; for (let k = 1; k < path.length; k++) { const [lo1, la1] = path[k - 1], [lo2, la2] = path[k]; const R = 6371000, dl = (la2 - la1) * Math.PI / 180, dn = (lo2 - lo1) * Math.PI / 180; const a = Math.sin(dl / 2) ** 2 + Math.cos(la1 * Math.PI / 180) * Math.cos(la2 * Math.PI / 180) * Math.sin(dn / 2) ** 2; m += 2 * R * Math.asin(Math.sqrt(a)); } return Math.round(m); };
  function saveCable(ctx: Ctx, i: { id?: string; cable_name: string; fibers: number; from_id: string; to_id: string; length_m?: number | null; path?: number[][]; locality_id?: string | null; note?: string; spec_id?: string | null }) {
    return d.tx(() => {
      const name = need(i.cable_name, 'Марка / название кабеля обязательно.'); const fibers = Number(i.fibers); if (!Number.isInteger(fibers) || fibers < 1 || fibers > 288) fail('VALIDATION_ERROR', 'Волокон: 1–288.');
      const from = need(i.from_id, 'Начало участка обязательно.'), to = need(i.to_id, 'Конец участка обязателен.'); if (from === to) fail('VALIDATION_ERROR', 'Начало и конец участка совпадают.');
      for (const x of [from, to]) if (!has('structures')(x) && !has('boxes')(x)) fail('VALIDATION_ERROR', `${x}: конец участка — опора, колодец, муфта, узел связи или ОРК из учёта.`);
      // геометрия: точки трассы с карты [lat, lon]; концы — из учёта. Нет точек — прямая между концами (видно, что трасса не уточнена).
      const a = endPoint(from), b = endPoint(to);
      const mid = (i.path ?? []).filter((p) => Array.isArray(p) && p.length === 2 && inKz(p[0], p[1])).map(([la, lo]) => [lo, la]);
      const geom = [...(a ? [a] : []), ...mid, ...(b ? [b] : [])];
      if (geom.length < 2) fail('VALIDATION_ERROR', 'У концов участка нет координат — поставьте их точки на карте.');
      const len = i.length_m != null && String(i.length_m) !== '' ? Number(i.length_m) : null;
      const ex = i.id ? one<any>('SELECT * FROM cable_segments WHERE id = ?', i.id) : undefined;
      const id = ex?.id ?? uniq(`CBL-${slug(name)}`, has('cable_segments'));
      const spec = i.spec_id ?? one<{ id: string }>(`SELECT id FROM resource_specs WHERE id = ?`, `CABLE-OK${fibers}`)?.id ?? null;
      const loc = i.locality_id ? localityOf(i.locality_id) ?? i.locality_id : ex?.locality_id ?? null;
      if (ex) run('UPDATE cable_segments SET cable_name = ?, spec_id = ?, fibers = ?, from_id = ?, to_id = ?, length_m = ?, geometry = ?, locality_id = ?, note = ? WHERE id = ?', name, spec, fibers, from, to, len, JSON.stringify(geom), loc, i.note ?? ex.note, id);
      else run('INSERT INTO cable_segments(id, cable_name, spec_id, fibers, from_id, to_id, length_m, geometry, locality_id, note) VALUES(?,?,?,?,?,?,?,?,?,?)', id, name, spec, fibers, from, to, len, JSON.stringify(geom), loc, i.note ?? (mid.length ? null : 'трасса не уточнена (прямая между концами)'));
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${ex ? 'Изменён' : 'Заведён'} участок кабеля ${name}: ${from} → ${to}${len != null ? `, ${len} м` : ''} (по карте ≈ ${meters(geom)} м).`,
        { cable_segment: id, before: ex ? { from_id: ex.from_id, to_id: ex.to_id, length_m: ex.length_m, fibers: ex.fibers } : null }, { resource: { id, '@type': 'PhysicalResource', category: 'cable', name } });
      return { id, map_length_m: meters(geom), message: `Участок ${name} сохранён.` };
    });
  }
  function deleteCable(ctx: Ctx, id: string) {
    return d.tx(() => {
      const ex = one<any>('SELECT * FROM cable_segments WHERE id = ?', id) ?? fail('ELEMENT_NOT_FOUND', 'Участок не найден.');
      run('DELETE FROM cable_segments WHERE id = ?', id);
      ev(ctx, 'network_resource_deleted', `Удалён участок кабеля ${ex.cable_name}: ${ex.from_id} → ${ex.to_id}.`, { cable_segment: id, before: ex }, { resource: { id, '@type': 'PhysicalResource', category: 'cable' } });
      return { id, message: 'Участок удалён.' };
    });
  }
  function fibers(cable: string) {
    const segs = all<{ fibers: number }>('SELECT fibers FROM cable_segments WHERE cable_name = ?', cable);
    const n = segs.length ? Math.max(...segs.map((s) => s.fibers)) : 0;
    const rows = new Map(all<{ fiber: number; state: string; purpose: string | null; note: string | null }>('SELECT fiber, state, purpose, note FROM cable_fibers WHERE cable = ?', cable).map((r) => [r.fiber, r]));
    const list = Array.from({ length: n }, (_, k) => ({ fiber: k + 1, state: rows.get(k + 1)?.state ?? null, purpose: rows.get(k + 1)?.purpose ?? null, note: rows.get(k + 1)?.note ?? null }));
    const known = list.filter((f) => f.state);
    return { cable, fibers: n, recorded: known.length, used: known.filter((f) => f.state === 'used').length, free: known.filter((f) => f.state === 'free').length,
      reserved: known.filter((f) => f.state === 'reserved').length, damaged: known.filter((f) => f.state === 'damaged').length, list };
  }
  function setFibers(ctx: Ctx, i: { cable: string; fibers?: number; items: Array<{ fiber: number; state: string | null; purpose?: string | null; note?: string | null }> }) {
    return d.tx(() => {
      const cable = need(i.cable, 'Кабель обязателен.');
      if (!one('SELECT 1 FROM cable_segments WHERE cable_name = ?', cable)) fail('ELEMENT_NOT_FOUND', `Кабель ${cable} не найден.`);
      if (i.fibers != null) { const n = Number(i.fibers); if (!Number.isInteger(n) || n < 1 || n > 288) fail('VALIDATION_ERROR', 'Волокон: 1–288.'); run('UPDATE cable_segments SET fibers = ? WHERE cable_name = ?', n, cable); run('DELETE FROM cable_fibers WHERE cable = ? AND fiber > ?', cable, n); }
      const max = fibers(cable).fibers;
      for (const f of i.items ?? []) {
        if (!Number.isInteger(f.fiber) || f.fiber < 1 || f.fiber > max) fail('VALIDATION_ERROR', `Волокно ${f.fiber}: в кабеле ${max} волокон.`);
        if (f.state == null) { run('DELETE FROM cable_fibers WHERE cable = ? AND fiber = ?', cable, f.fiber); continue; }
        if (!(FIBER_STATES as readonly string[]).includes(f.state)) fail('VALIDATION_ERROR', 'Состояние волокна: свободно, занято, резерв, повреждено.');
        run(`INSERT INTO cable_fibers(cable, fiber, state, purpose, note, updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(cable, fiber) DO UPDATE SET state = excluded.state, purpose = excluded.purpose, note = excluded.note, updated_at = excluded.updated_at`, cable, f.fiber, f.state, f.purpose ?? null, f.note ?? null, nowIso());
      }
      const s = fibers(cable);
      ev(ctx, 'network_resource_updated', `Кабель ${cable}: волокон ${s.fibers}, учтено ${s.recorded} (занято ${s.used}, свободно ${s.free}, резерв ${s.reserved}, повреждено ${s.damaged}).`, { ...s, list: undefined, cable }, { resource: { id: cable, '@type': 'PhysicalResource', category: 'cable' } });
      return { ...s, message: 'Волокна сохранены.' };
    });
  }

  /* ───── абонентские линии ───── */
  function lineOf(portId: string) { return one<any>('SELECT * FROM subscriber_lines WHERE port_id = ? ORDER BY created_at DESC LIMIT 1', portId) ?? null; }
  /** Линия ОРК → дом: создаётся по факту монтажа (логическая связь); длина — по расходу дроп-кабеля наряда или вручную; маршрут — точками с карты. */
  function recordLine(ctx: Ctx, i: { port_id: string; order_id?: string | null; length_m?: number | null; path?: number[][] | null; source: 'install' | 'manual'; work_order_id?: string | null; note?: string | null }) {
    return d.tx(() => recordLineIn(ctx, i));
  }
  function recordLineIn(ctx: Ctx, i: { port_id: string; order_id?: string | null; length_m?: number | null; path?: number[][] | null; source: 'install' | 'manual'; work_order_id?: string | null; note?: string | null }) {
    const p = one<any>('SELECT * FROM box_ports WHERE id = ?', i.port_id); if (!p) fail('ELEMENT_NOT_FOUND', 'Порт не найден.');
    const order = i.order_id ?? p.order_id ?? null;
    const addr = order ? one<{ address_id: string; unit_id: string | null }>('SELECT address_id, unit_id FROM orders WHERE id = ?', order) : undefined;
    const unit = p.unit_id ?? addr?.unit_id ?? null;
    const geom = i.path && i.path.length >= 2 ? JSON.stringify(i.path.map(([la, lo]) => [lo, la])) : null;
    const len = i.length_m != null && String(i.length_m) !== '' ? Number(i.length_m) : null;
    if (len != null && (!(len > 0) || len > 5000)) fail('VALIDATION_ERROR', 'Длина абонентской линии: 1–5000 м.');
    const ex = lineOf(p.id); const now = nowIso();
    const id = ex?.id ?? uniq(`LINE-${p.id}`, has('subscriber_lines'));
    if (ex) run('UPDATE subscriber_lines SET order_id = ?, unit_id = ?, address_id = ?, length_m = COALESCE(?, length_m), geometry = COALESCE(?, geometry), source = ?, work_order_id = COALESCE(?, work_order_id), note = COALESCE(?, note), updated_at = ? WHERE id = ?',
      order, unit, addr?.address_id ?? ex.address_id, len, geom, i.source === 'manual' ? 'manual' : ex.source, i.work_order_id ?? null, i.note ?? null, now, id);
    else run('INSERT INTO subscriber_lines(id, port_id, order_id, unit_id, address_id, length_m, geometry, source, work_order_id, note, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, p.id, order, unit, addr?.address_id ?? null, len, geom, i.source, i.work_order_id ?? null, i.note ?? null, now, now);
    d.logEvent(ctx, { action: 'subscriber_line_recorded', port_id: p.id, order_id: order, summary: `Абонентская линия ${p.id} → ${unit ?? addr?.address_id ?? 'адрес'}${len != null ? `, ${len} м` : ''}${geom ? ', маршрут записан' : ', логическая связь'} (${i.source === 'install' ? 'по монтажу' : 'вручную'}).`,
      data: { line: id, port: p.id, length_m: len, has_route: !!geom, source: i.source }, entity: { resource: { id, '@type': 'PhysicalResource', category: 'drop cable' } } });
    return { id, message: 'Абонентская линия сохранена.' };
  }
  /** Наряд выполнен: длина линии — фактический расход дроп-кабеля (MAT-DROP), маршрут — если приложение инсталлятора его прислало (drop_route). */
  function lineFromWorkOrder(ctx: Ctx, woId: string) {
    const wo = one<{ id: string; order_id: string | null }>('SELECT id, order_id FROM wfm_work_orders WHERE id = ?', woId); if (!wo?.order_id) return null;
    const port = one<{ id: string }>('SELECT id FROM box_ports WHERE order_id = ?', wo.order_id); if (!port) return null;
    let drop: number | null = null; let route: number[][] | null = null;
    for (const w of all<{ characteristic: string | null }>('SELECT characteristic FROM wfm_works WHERE work_order_id = ?', woId)) {
      try { const ch = JSON.parse(w.characteristic ?? '{}'); const q = Number(ch?.materials?.items?.['MAT-DROP']); if (q > 0) drop = (drop ?? 0) + q; if (Array.isArray(ch?.drop_route) && ch.drop_route.length >= 2) route = ch.drop_route; } catch { /* нет данных наряда */ }
    }
    if (drop == null && !route && lineOf(port.id)) return null;
    return recordLine(ctx, { port_id: port.id, order_id: wo.order_id, length_m: drop, path: route, source: 'install', work_order_id: woId, note: drop != null ? 'длина — по расходу дроп-кабеля в наряде' : null });
  }

  /* ───── зоны покрытия ───── */
  function saveZone(ctx: Ctx, i: { id?: string; locality_id: string; name: string; polygon: number[][]; note?: string }) {
    return d.tx(() => {
      const name = need(i.name, 'Название зоны обязательно.'); const loc = localityOf(need(i.locality_id, 'Выберите населённый пункт.')) ?? fail('VALIDATION_ERROR', 'Населённый пункт не найден.');
      const pts = (i.polygon ?? []).filter((p) => Array.isArray(p) && p.length === 2 && inKz(p[0], p[1]));
      if (pts.length < 3) fail('VALIDATION_ERROR', 'Зона — минимум три точки на карте.');
      const ex = i.id ? one<any>('SELECT * FROM coverage_zones WHERE id = ?', i.id) : undefined;
      const id = ex?.id ?? uniq(`ZONE-${slug(name)}`, has('coverage_zones')); const now = nowIso();
      const geom = JSON.stringify(pts.map(([la, lo]) => [lo, la]));
      if (ex) run('UPDATE coverage_zones SET name = ?, locality_id = ?, geometry = ?, note = ?, updated_at = ? WHERE id = ?', name, loc, geom, i.note ?? ex.note, now, id);
      else run('INSERT INTO coverage_zones(id, locality_id, name, geometry, source, note, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)', id, loc, name, geom, 'manual', i.note ?? null, now, now);
      ev(ctx, ex ? 'network_resource_updated' : 'network_resource_created', `${ex ? 'Изменена' : 'Заведена'} зона покрытия ${name}.`, { zone: id }, { resource: { id, '@type': 'LogicalResource', category: 'coverage zone', name } });
      return { id, message: `Зона ${name} сохранена.` };
    });
  }
  function deleteZone(ctx: Ctx, id: string) {
    return d.tx(() => {
      const ex = one<any>('SELECT * FROM coverage_zones WHERE id = ?', id) ?? fail('ELEMENT_NOT_FOUND', 'Зона не найдена.');
      run('DELETE FROM coverage_zones WHERE id = ?', id);
      ev(ctx, 'network_resource_deleted', `Удалена зона покрытия ${ex.name}.`, { zone: id }, { resource: { id, '@type': 'LogicalResource', category: 'coverage zone' } });
      return { id, message: 'Зона удалена.' };
    });
  }

  /** Справочники для форм конструктора. */
  function lists(localityId?: string) {
    return {
      regions: all('SELECT id, name FROM locations WHERE level = ? ORDER BY name', 'region'),
      localities: all(`SELECT id, name, parent_id, lat, lon FROM locations WHERE level = 'locality' ORDER BY name`),
      streets: localityId ? all(`SELECT id, name FROM locations WHERE level = 'street' AND parent_id = ? ORDER BY name`, localityId) : [],
      addresses: localityId ? all<any>(`SELECT a.id, a.name, a.serving_box_id, a.feasibility FROM addresses a ORDER BY a.name`).filter((a) => localityOf(one<{ location_id: string }>('SELECT location_id FROM addresses WHERE id = ?', a.id)?.location_id ?? null) === localityId) : [],
      olts: all('SELECT o.id, o.name, o.site, o.pon_capacity, o.model, o.vendor, o.serial_no, g.lat, g.lon FROM olts o LEFT JOIN geo_points g ON g.object_type = \'olt\' AND g.object_id = o.id ORDER BY o.name'),
      pons: all('SELECT id, olt_id, name, slot, number FROM olt_ports ORDER BY olt_id, slot, number'),
      structures: all<any>('SELECT id, kind, name, lat, lon, locality_id, parent_id FROM structures ORDER BY kind, name').filter((s) => !localityId || s.locality_id === localityId || s.locality_id == null),
      splitters: all('SELECT id, name, ratio, outputs, olt_port_id, parent_splitter_id, parent_output, closure_id, location FROM splitters ORDER BY name'),
      boxes: all('SELECT b.id, b.name, b.capacity, b.splitter_id, b.location, b.spec_id, g.lat, g.lon FROM boxes b LEFT JOIN geo_points g ON g.object_type = \'box\' AND g.object_id = b.id ORDER BY b.name'),
      box_specs: all(`SELECT id, name, port_count FROM resource_specs WHERE category = 'box'`),
      cables: all<any>('SELECT id, cable_name, fibers, from_id, to_id, length_m, locality_id FROM cable_segments ORDER BY cable_name, id').filter((c) => !localityId || c.locality_id === localityId || c.locality_id == null),
      zones: all('SELECT id, name, locality_id, geometry FROM coverage_zones ORDER BY name'),
      fiber_states: FIBER_STATES.map((s) => ({ id: s, name: FIBER_RU[s] })),
    };
  }

  return { createLocality, createStreet, createBuilding, setServingBox, saveOlt, savePon, saveStructure, saveSplitter, saveBox, setPort, saveCable, deleteCable,
    fibers, setFibers, recordLine, lineOf, lineFromWorkOrder, saveZone, deleteZone, lists };
}
export type NetEdit = ReturnType<typeof createNetEdit>;
