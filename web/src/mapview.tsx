import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Icon } from './icons.tsx';
import { canDo } from './handbook.tsx';
import type { Snap } from './useLive.ts';

type Geo = { lat: number; lon: number; source: string | null; source_label: string | null; accuracy_m: number | null; measured_at: string | null } | null;
type Obj = { type: 'olt' | 'switch' | 'building' | 'box'; id: string; name: string; sub: string; status: 'ok' | 'warn' | 'bad' | 'none'; geo: Geo; facts: string[][]; ports?: Array<{ number: number; connected_to: string }>; link: string | null };
type Pending = { lat: number; lon: number; source: 'map' | 'gps'; accuracy_m?: number };
type Structure = { id: string; kind: 'pole' | 'manhole' | 'closure' | 'site'; kind_label: string; name: string; lat: number; lon: number; note: string | null;
  source_label: string | null; accuracy_m: number | null; splitters: Array<{ id: string; name: string; ratio: string }> };
type Cable = { id: string; cable_name: string; fibers: number; from_id: string; to_id: string; length_m: number | null; note: string | null; path: Array<[number, number]> };

/** Цвет и толщина кабеля по ёмкости (как на карте Маншука). */
const CABLE_STYLE: Record<number, { color: string; weight: number }> = {
  24: { color: '#7c3aed', weight: 5 }, 12: { color: '#2563eb', weight: 4 }, 8: { color: '#0b8aa6', weight: 3.2 }, 4: { color: '#0f9466', weight: 2.6 }, 2: { color: '#4b5563', weight: 2 },
};
const cableStyle = (f: number) => CABLE_STYLE[f] ?? { color: '#4b5563', weight: 2 };
const isManshuk = (o: { id: string }) => o.id.includes('MNS');
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const TYPE_RU: Record<Obj['type'], string> = { olt: 'Узел · OLT', switch: 'Коммутатор', building: 'Дом', box: 'ОРК' };
const GLYPH: Record<Obj['type'], string> = { olt: 'O', switch: 'S', building: 'Д', box: 'К' };
const LAYERS: Array<{ k: string; label: string; types: Obj['type'][] }> = [
  { k: 'building', label: 'Дома', types: ['building'] }, { k: 'box', label: 'ОРК', types: ['box'] }, { k: 'node', label: 'Узел связи', types: ['olt', 'switch'] },
];
const dt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: iso.length > 10 ? '2-digit' : undefined, minute: iso.length > 10 ? '2-digit' : undefined }) : '—');
const keyOf = (o: { type: string; id: string }) => `${o.type}:${o.id}`;

/**
 * Карта сети (Leaflet + OpenStreetMap). Точку объекта можно поставить кликом по карте или GPS телефона/ноутбука —
 * сохраняет MCP-инструмент set_geo_location (через API), с источником, точностью и историей.
 */
export function MapView({ snap, focus }: { snap: Snap; focus?: string }) {
  const objects: Obj[] = snap.map?.objects ?? [];
  const history: Array<Record<string, any>> = snap.map?.history ?? [];
  const structures: Structure[] = snap.map?.plant?.structures ?? [];
  const cables: Cable[] = snap.map?.plant?.cables ?? [];
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const plantLayer = useRef<L.LayerGroup | null>(null);
  const pendingLayer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);
  const [sel, setSel] = useState<string | null>(null);
  const [layers, setLayers] = useState<Record<string, boolean>>({ building: true, box: true, node: true, cable: true, plant: true });
  const [pick, setPick] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pickRef = useRef(pick); pickRef.current = pick;

  const visible = useMemo(() => objects.filter((o) => LAYERS.some((l) => layers[l.k] && l.types.includes(o.type))), [objects, layers]);
  const cur = objects.find((o) => keyOf(o) === sel) ?? null;
  const noGeo = objects.filter((o) => !o.geo);

  // Карта создаётся один раз
  useEffect(() => {
    if (!el.current || map.current) return;
    // Старт — с. Маншук (Целиноградский р-н)
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([50.7424, 70.8451], 16);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© участники OpenStreetMap' });
    let ok = 0, bad = 0;
    tiles.on('tileload', () => { ok++; setTilesFailed(false); });
    tiles.on('tileerror', () => { bad++; if (!ok && bad >= 3) setTilesFailed(true); });
    tiles.addTo(m);
    plantLayer.current = L.layerGroup().addTo(m);
    layer.current = L.layerGroup().addTo(m);
    pendingLayer.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => {
      if (!pickRef.current) return;
      setPending({ lat: Math.round(e.latlng.lat * 1e6) / 1e6, lon: Math.round(e.latlng.lng * 1e6) / 1e6, source: 'map' });
      setPick(false);
    });
    map.current = m;
    (window as any).__dlMap = m; // для UI-проверок
    return () => { m.remove(); map.current = null; };
  }, []);

  // Метки
  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const o of visible) {
      if (!o.geo) continue;
      // Частные дома Маншука — мелкие точки, чтобы не закрывать трассу; ОРК, OLT и коммутатор — крупные метки
      const dot = o.type === 'building' && isManshuk(o);
      const sz = dot ? 14 : 34;
      const icon = L.divIcon({ className: '', iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2],
        html: `<span class="mk mk--${o.type} mk--${o.status} ${dot ? 'mk--dot' : ''} ${keyOf(o) === sel ? 'is-sel' : ''}" data-obj="${keyOf(o)}">${GLYPH[o.type]}</span>` });
      const mk = L.marker([o.geo.lat, o.geo.lon], { icon, title: `${TYPE_RU[o.type]}: ${o.name}`, riseOnHover: true, zIndexOffset: o.type === 'building' ? 0 : o.type === 'box' ? 200 : 400 });
      mk.on('click', () => { setSel(keyOf(o)); setPending(null); setMsg(null); });
      mk.bindTooltip(`<b>${o.name}</b><br>${TYPE_RU[o.type]}`, { direction: 'top', offset: [0, -14] });
      g.addLayer(mk);
    }
    if (!fitted.current) {
      // Сначала показываем реальную сеть Маншука; если её нет — все объекты
      const geo = objects.filter((o) => o.geo);
      const main = geo.some(isManshuk) ? geo.filter(isManshuk) : geo;
      const pts = main.map((o) => [o.geo!.lat, o.geo!.lon] as [number, number]);
      if (pts.length) { m.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 17 }); fitted.current = true; }
    }
  }, [visible, sel, objects]);

  // Линейная часть: кабели (цвет и толщина — ёмкость), опоры, колодцы, муфты
  useEffect(() => {
    const g = plantLayer.current; if (!g) return;
    g.clearLayers();
    if (layers.cable) {
      for (const c of cables) {
        const st = cableStyle(c.fibers);
        const line = L.polyline(c.path, { color: st.color, weight: st.weight, opacity: 0.9, dashArray: c.length_m == null ? '6 5' : undefined, lineCap: 'round' });
        line.bindTooltip(`<b>${esc(c.cable_name)}</b><br>${c.length_m != null ? `${c.length_m.toLocaleString('ru-RU')} м` : 'длина не подписана'} · ОК-${c.fibers}`, { sticky: true });
        line.bindPopup(`<b>${esc(c.cable_name)}</b><br>Участок: ${esc(c.from_id)} → ${esc(c.to_id)}<br>Длина: ${c.length_m != null ? `${c.length_m.toLocaleString('ru-RU')} м` : '<b>уточнить</b>'}<br>Волокон: ${c.fibers}${c.note ? `<br><small>${esc(c.note)}</small>` : ''}<br><small class="w-mono">${esc(c.id)}</small>`);
        g.addLayer(line);
      }
    }
    if (layers.plant) {
      for (const s of structures) {
        if (s.kind === 'site') continue; // узел связи показан меткой OLT / коммутатора
        const mk = s.kind === 'pole'
          ? L.circleMarker([s.lat, s.lon], { radius: 4, color: '#fff', weight: 1.5, fillColor: '#1f2937', fillOpacity: 1 })
          : s.kind === 'manhole'
            ? L.circleMarker([s.lat, s.lon], { radius: 5, color: '#d13c3c', weight: 2, fillColor: '#fff', fillOpacity: 1 })
            : L.circleMarker([s.lat, s.lon], { radius: 7, color: '#8b3fd9', weight: 2.5, fillColor: '#f3e8ff', fillOpacity: 1 });
        mk.bindTooltip(`<b>${esc(s.name)}</b><br>${esc(s.kind_label)}`, { direction: 'top', offset: [0, -4] });
        mk.bindPopup(`<b>${esc(s.name)}</b><br>${esc(s.kind_label)}${s.splitters.length ? `<br>${s.splitters.map((x) => `${esc(x.name)} (${esc(x.ratio).replace('x', '×')})`).join('<br>')}` : ''}${s.note ? `<br><small>${esc(s.note)}</small>` : ''}<br><small>${s.lat.toFixed(6)}, ${s.lon.toFixed(6)} · ${esc(s.source_label)}${s.accuracy_m != null ? `, ±${s.accuracy_m} м` : ''}</small><br><small class="w-mono">${esc(s.id)}</small>`);
        g.addLayer(mk);
      }
    }
  }, [cables, structures, layers.cable, layers.plant]);

  // Предпросмотр новой точки + круг точности
  useEffect(() => {
    const g = pendingLayer.current; if (!g) return;
    g.clearLayers();
    if (!pending) return;
    if (pending.accuracy_m) g.addLayer(L.circle([pending.lat, pending.lon], { radius: pending.accuracy_m, color: '#6C44D9', weight: 1, fillOpacity: 0.08 }));
    g.addLayer(L.marker([pending.lat, pending.lon], { icon: L.divIcon({ className: '', iconSize: [36, 36], iconAnchor: [18, 18], html: '<span class="mk mk--pending">+</span>' }) }));
    map.current?.panTo([pending.lat, pending.lon]);
  }, [pending]);

  useEffect(() => { el.current?.classList.toggle('is-pick', pick); }, [pick]);

  const fly = (types: Obj['type'][], filter?: (o: Obj) => boolean) => {
    const pts = objects.filter((o) => o.geo && types.includes(o.type) && (!filter || filter(o))).map((o) => [o.geo!.lat, o.geo!.lon] as [number, number]);
    if (pts.length) map.current?.flyToBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 17, duration: 0.6 });
  };
  const focusOn = (o: Obj) => { setSel(keyOf(o)); setPending(null); setMsg(null); if (o.geo) map.current?.flyTo([o.geo.lat, o.geo.lon], 17, { duration: 0.6 }); };
  // 15.12: переход из «Обзора сети»: box:<ОРК> — выделить и приблизить; t:<территория> — показать ОРК этой территории
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!focus || focused.current === focus || !map.current || !objects.length) return;
    const [kind, key] = [focus.slice(0, focus.indexOf(':')), focus.slice(focus.indexOf(':') + 1)];
    if (kind === 'box' || kind === 'building' || kind === 'olt') {
      const o = objects.find((x) => x.type === kind && x.id === key);
      if (o) { focused.current = focus; fitted.current = true; setTimeout(() => focusOn(o), 50); }
      return;
    }
    if (kind === 't') {
      focused.current = focus;
      fetch(`/api/oss/net-overview?territory=${encodeURIComponent(key)}`).then((r) => r.json()).then((j) => {
        const pts = (j?.map?.boxes ?? []).map((b: { lat: number; lon: number }) => [b.lat, b.lon] as [number, number]);
        if (pts.length) { fitted.current = true; map.current?.flyToBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 17, duration: 0.6 }); }
      }).catch(() => { /* карта остаётся на всей сети */ });
    }
  }, [focus, objects]);

  const useGps = () => {
    setMsg(null);
    if (!('geolocation' in navigator)) { setMsg({ ok: false, text: 'Браузер не умеет определять местоположение.' }); return; }
    if (!window.isSecureContext) { setMsg({ ok: false, text: 'GPS доступен только по https или на этом компьютере (localhost). С телефона по Wi-Fi нужен https.' }); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setBusy(false); setPending({ lat: Math.round(p.coords.latitude * 1e6) / 1e6, lon: Math.round(p.coords.longitude * 1e6) / 1e6, source: 'gps', accuracy_m: Math.round(p.coords.accuracy) }); },
      (e) => { setBusy(false); setMsg({ ok: false, text: e.code === 1 ? 'Доступ к местоположению запрещён в браузере.' : 'Не удалось получить координаты. Попробуйте ещё раз или поставьте точку на карте.' }); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };
  const save = async () => {
    if (!cur || !pending) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch('/api/geo', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ object_type: cur.type, object_id: cur.id, lat: pending.lat, lon: pending.lon, source: pending.source, ...(pending.accuracy_m != null ? { accuracy_m: pending.accuracy_m } : {}) }) });
      const j = await r.json();
      if (!j.ok) setMsg({ ok: false, text: j.error?.message ?? 'Не удалось сохранить' });
      else { setMsg({ ok: true, text: j.message }); setPending(null); }
    } catch { setMsg({ ok: false, text: 'Нет связи с сервером' }); } finally { setBusy(false); }
  };

  const hist = cur ? history.filter((h) => h.object_type === cur.type && String(h.object_id) === cur.id) : [];

  return (
    <div className="mp" data-testid="map-page">
      <div className="mp-map">
        <div ref={el} className="mp-canvas" data-testid="map" />
        <div className="mp-bar">
          {LAYERS.map((l) => (
            <button key={l.k} type="button" className={`mp-chip ${layers[l.k] ? 'is-on' : ''}`} aria-pressed={layers[l.k]} onClick={() => setLayers((x) => ({ ...x, [l.k]: !x[l.k] }))} data-layer={l.k}>
              <i className={`mp-dot mp-dot--${l.k}`} />{l.label}
            </button>
          ))}
          {[{ k: 'cable', label: 'Кабели' }, { k: 'plant', label: 'Опоры и колодцы' }].map((l) => (
            <button key={l.k} type="button" className={`mp-chip ${layers[l.k] ? 'is-on' : ''}`} aria-pressed={layers[l.k]} onClick={() => setLayers((x) => ({ ...x, [l.k]: !x[l.k] }))} data-layer={l.k}>
              <i className={`mp-dot mp-dot--${l.k}`} />{l.label}
            </button>
          ))}
          <span className="mp-sep" />
          <button type="button" className="mp-chip" onClick={() => fly(['olt', 'switch', 'building', 'box'], isManshuk)} data-testid="map-manshuk">с. Маншук</button>
          <button type="button" className="mp-chip" onClick={() => fly(['olt', 'switch'], isManshuk)}>АТС50 (OLT)</button>
        </div>
        {pick && <div className="mp-hint" role="status"><Icon name="info" />Кликните на карте, где стоит «{cur?.name}». <button type="button" onClick={() => setPick(false)}>Отмена</button></div>}
        {tilesFailed && <div className="mp-offline" role="status" data-testid="map-offline"><Icon name="alert" />Подложка карты не загрузилась — нет интернета. Точки и координаты показаны, но без улиц.</div>}
        <ul className="mp-legend">
          <li><i className="mp-dot mp-dot--ok" />Всё в порядке / есть свободные порты</li>
          <li><i className="mp-dot mp-dot--warn" />Нет свободных портов / требует проверки</li>
          <li><i className="mp-dot mp-dot--bad" />Авария</li>
          {cables.length > 0 && <li className="mp-legend__cables">
            {[24, 12, 8, 4, 2].map((f) => <span key={f}><i style={{ background: cableStyle(f).color, height: Math.max(2, cableStyle(f).weight - 1) }} />ОК{f}</span>)}
          </li>}
        </ul>
      </div>

      <aside className="mp-side">
        {!cur ? (
          <div className="mp-card">
            <span className="a-kicker">Карта сети</span>
            <h3>Выберите объект на карте</h3>
            <p className="w-muted">Дом, ОРК, OLT или коммутатор — откроется карточка с координатами, источником и историей. Точку можно поставить кликом по карте или GPS.</p>
            <ul className="mp-list">
              {objects.map((o) => (
                <li key={keyOf(o)}><button type="button" onClick={() => focusOn(o)} data-pick={keyOf(o)}>
                  <span className={`mk mk--${o.type} mk--${o.status} mk--sm`}>{GLYPH[o.type]}</span>
                  <span><b>{o.name}</b><small>{TYPE_RU[o.type]}{o.geo ? '' : ' · нет координат'}</small></span>
                </button></li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="mp-card" data-testid="map-card" data-obj={keyOf(cur)}>
            <button type="button" className="mp-back" onClick={() => { setSel(null); setPending(null); setPick(false); setMsg(null); }}><Icon name="back" />Все объекты</button>
            <span className="a-kicker">{TYPE_RU[cur.type]}</span>
            <h3>{cur.name}</h3>
            {cur.sub && <p className="mp-sub">{cur.sub}</p>}
            <dl className="mp-facts">{cur.facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            {cur.ports && cur.ports.length > 0 && (
              <div className="mp-ports"><span>Что подключено</span>{cur.ports.map((p) => <div key={p.number}><b>порт {p.number}</b>{p.connected_to}</div>)}</div>
            )}

            <div className="mp-geo">
              <span className="mp-geo__t"><Icon name="route" />Координаты</span>
              {cur.geo ? (
                <>
                  <b className="w-mono" data-testid="map-coords">{cur.geo.lat.toFixed(6)}, {cur.geo.lon.toFixed(6)}</b>
                  <small>{cur.geo.source_label}{cur.geo.accuracy_m != null ? ` · точность ±${cur.geo.accuracy_m} м` : ''} · {dt(cur.geo.measured_at)}</small>
                </>
              ) : <b className="a-warn">Не указаны — поставьте точку</b>}
            </div>

            {pending ? (
              <div className="mp-confirm" data-testid="map-pending">
                <span>Новая точка ({pending.source === 'gps' ? `GPS, ±${pending.accuracy_m} м` : 'с карты'}):</span>
                <b className="w-mono">{pending.lat.toFixed(6)}, {pending.lon.toFixed(6)}</b>
                <div>
                  <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={busy} onClick={save} data-testid="map-save">Сохранить точку</button>
                  <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setPending(null)}>Отмена</button>
                </div>
              </div>
            ) : canDo('set_geo_location') && (
              <div className="mp-actions">
                <button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => { setPick(true); setMsg(null); }} data-testid="map-pick"><Icon name="route" />Указать на карте</button>
                <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={busy} onClick={useGps} data-testid="map-gps"><Icon name="user" />Моё местоположение</button>
              </div>
            )}
            {msg && <div className={`mp-msg ${msg.ok ? 'is-ok' : 'is-bad'}`} role="status" data-testid="map-msg">{msg.text}</div>}
            {cur.link && <a className="mp-link" href={cur.link}>Открыть в атласе →</a>}

            <div className="mp-hist">
              <span>История точки</span>
              {!hist.length && <p className="w-muted">Пока нет записей.</p>}
              <ol>{hist.map((h) => (
                <li key={h.id}>
                  <b className="w-mono">{Number(h.lat).toFixed(5)}, {Number(h.lon).toFixed(5)}</b>
                  <small>{h.source_label}{h.accuracy_m != null ? ` · ±${h.accuracy_m} м` : ''} · {dt(h.at)}{h.actor && !String(h.actor).startsWith('system:seed') ? ` · ${h.actor}` : ''}</small>
                </li>
              ))}</ol>
            </div>
          </div>
        )}
        {!cur && noGeo.length > 0 && (
          <div className="mp-card mp-card--warn">
            <b>Без координат: {noGeo.length}</b>
            <p className="w-muted">{noGeo.map((o) => o.name).join(', ')} — выберите и поставьте точку.</p>
          </div>
        )}
      </aside>
    </div>
  );
}
