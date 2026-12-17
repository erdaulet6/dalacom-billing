/**
 * «Сеть → Атлас сети» (15.12): карта — главный элемент, справа — панель. Данные — /api/oss/atlas (src/core/atlas.ts):
 * тот же расчёт портов, что «Обзор сети» и техвозможность; трасса — по участкам кабеля исполнительной схемы, разрывы учёта видны.
 * Проваливание: сеть → узел → ОРК → физический порт; дом → подъезд → этаж → квартира → ONT → порт ОРК.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import L from 'leaflet';
import { createPortal } from 'react-dom';
import 'leaflet/dist/leaflet.css';
import { Icon } from './icons.tsx';
import { canDo } from './handbook.tsx';
import type { Lang } from './i18n.ts';
import type { Route, Snap } from './useLive.ts';
import './netoverview.css';
import './atlasmap.css';

type H = (title: string, sub: ReactNode, right?: ReactNode) => ReactNode;
type Sel = { kind: string; id: string };
const KEY_TERR = 'dalacom-net-terr';
const KEY_LAYERS = 'dalacom-atlas-layers';

/* цвета: порты (разд. 7 брифа) и полоса узла (разд. 17) */
const PORT_COLOR: Record<string, string> = { free: '#22A559', service: '#2563EB', ont_idle: '#7DD3FC', reserved: '#F59E0B', faulty: '#DC2626' };
const portColor = (sub: string) => PORT_COLOR[sub] ?? '#A3A8B8';
const BAR: Array<[string, string, string, string]> = [
  ['service', '#1E3A8A', 'Активная услуга', 'Белсенді қызмет'], ['ont_idle', '#7DD3FC', 'ONT без услуги', 'Қызметсіз ONT'], ['reserved', '#FACC15', 'Резерв', 'Резерв'],
  ['free', '#22A559', 'Свободен', 'Бос'], ['not_wired', '#CBD5E1', 'Не заведён в линию', 'Желіге қосылмаған'], ['faulty', '#DC2626', 'Неисправен', 'Ақаулы'],
];
const UNIT_STATE: Record<string, [string, string, string]> = {
  connected: ['#2563EB', 'Подключена', 'Қосылған'], ont_idle: ['#7DD3FC', 'ONT без услуги', 'Қызметсіз ONT'], available: ['#22A559', 'Доступно подключение', 'Қосылуға болады'],
  install: ['#F59E0B', 'Требуется монтаж', 'Монтаж қажет'], survey: ['#A3A8B8', 'Требуется обследование', 'Тексеру қажет'], no_capacity: ['#DC2626', 'Нет технической возможности', 'Техмүмкіндік жоқ'],
};
const LAYERS: Array<[string, string, string]> = [
  ['olt', 'OLT и узлы связи', 'OLT және байланыс тораптары'], ['trunk', 'Магистральные кабели', 'Магистральдық кабельдер'], ['dist', 'Распределительные кабели', 'Тарату кабельдері'],
  ['drop', 'Абонентские линии', 'Абоненттік желілер'], ['closures', 'Оптические муфты и узлы', 'Оптикалық муфталар мен тораптар'], ['splitters', 'Сплиттеры', 'Сплиттерлер'], ['boxes', 'ОРК', 'ОРК'],
  ['poles', 'Опоры', 'Тіректер'], ['manholes', 'Колодцы', 'Құдықтар'], ['private', 'Частные дома', 'Жеке үйлер'], ['mdu', 'Многоквартирные дома', 'Көппәтерлі үйлер'],
  ['coverage', 'Зоны покрытия', 'Қамту аймақтары'], ['sim', 'Смоделированные участки (SIMULATED)', 'Модельденген учаскелер (SIMULATED)'], ['load', 'Загрузка портов', 'Порттар жүктемесі'], ['faults', 'Аварии', 'Апаттар'], ['planned', 'Проектируемая инфраструктура', 'Жобаланатын инфрақұрылым'],
];
const DEFAULT_LAYERS: Record<string, boolean> = { sim: true, olt: true, trunk: true, dist: true, drop: true, closures: true, splitters: true, boxes: true, poles: true, manholes: true, private: true, mdu: true, coverage: false, load: true, faults: true, planned: true };
const KIND_RU: Record<string, [string, string]> = { olt: ['OLT', 'OLT'], olt_port: ['PON-порт', 'PON-порт'], splitter: ['Сплиттер', 'Сплиттер'], odf: ['Кросс', 'Кросс'], node: ['Узел', 'Торап'], box: ['ОРК', 'ОРК'], port: ['Порт ОРК', 'ОРК порты'], building: ['Дом', 'Үй'], unit: ['Квартира', 'Пәтер'],
  cable: ['Кабель', 'Кабель'], sim: ['SIMULATED', 'SIMULATED'], line: ['Абонентская линия', 'Абоненттік желі'], pole: ['Опора', 'Тірек'], manhole: ['Колодец', 'Құдық'], closure: ['Муфта', 'Муфта'], site: ['Узел связи', 'Байланыс торабы'], street: ['Улица', 'Көше'], ont: ['ONT', 'ONT'], order: ['Заказ', 'Тапсырыс'] };
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const parseSel = (id?: string): Sel | null => { if (!id || id.startsWith('t:')) return null; const i = id.indexOf(':'); return i > 0 ? { kind: id.slice(0, i), id: id.slice(i + 1) } : null; };

async function getJ(url: string) { const r = await fetch(url); const j = await r.json(); if (j.ok === false) throw new Error(j.error?.message ?? 'Ошибка'); return j; }

export function AtlasPage({ lang, snap, header, go, id }: { lang: Lang; snap: Snap; header: H; go: (r: Route) => void; id?: string }) {
  const kk = lang === 'kk'; const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [terr, setTerr] = useState(() => (id?.startsWith('t:') ? id.slice(2) : localStorage.getItem(KEY_TERR) || 'KZ'));
  const [mode, setMode] = useState<'map' | 'scheme'>('map');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [heavy, setHeavy] = useState<{ buildings: any[]; structures: any[] } | null>(null);
  const [stack, setStack] = useState<Sel[]>(() => { const s = parseSel(id); return s ? [s] : []; });
  const sel = stack[stack.length - 1] ?? null;
  const [panel, setPanel] = useState(true);
  const [tab, setTab] = useState<'nodes' | 'boxes' | 'mdu'>('nodes');
  const [layers, setLayers] = useState<Record<string, boolean>>(() => { try { return { ...DEFAULT_LAYERS, ...JSON.parse(localStorage.getItem(KEY_LAYERS) || '{}') }; } catch { return DEFAULT_LAYERS; } });
  const [trace, setTrace] = useState<any>(null);   // {kind:'up'|'down', segments, gaps, items}
  const [flyTo, setFlyTo] = useState<{ lat: number; lon: number; z?: number } | null>(null);
  const [fitReq, setFitReq] = useState(0);
  const [me, setMe] = useState<any>(null);
  const [sim, setSim] = useState(() => sessionStorage.getItem('dalacom-atlas-sim') === '1');
  useEffect(() => { sessionStorage.setItem('dalacom-atlas-sim', sim ? '1' : '0'); }, [sim]);
  useEffect(() => { fetch('/api/auth/me').then((r) => r.json()).then(setMe).catch(() => setMe(null)); }, []);
  useEffect(() => { localStorage.setItem(KEY_TERR, terr); }, [terr]);
  useEffect(() => { localStorage.setItem(KEY_LAYERS, JSON.stringify(layers)); }, [layers]);
  useEffect(() => { const s = parseSel(id); if (s) setStack((st) => (st[st.length - 1]?.kind === s.kind && st[st.length - 1]?.id === s.id ? st : [...st, s])); if (id?.startsWith('t:')) setTerr(id.slice(2)); }, [id]);

  const load = useCallback(() => {
    getJ(`/api/oss/atlas?territory=${encodeURIComponent(terr)}${sim ? '&sim=1' : ''}`).then((j) => { setData(j); setErr(''); }).catch((e) => setErr(e.message));
  }, [terr, sim]);
  useEffect(() => { load(); }, [load, snap.version]);
  const firstFit = useRef('');
  useEffect(() => { if (data && firstFit.current !== terr) { firstFit.current = terr; setHeavy(null); if (!parseSel(id)) setFitReq((x) => x + 1); } }, [data, terr, id]);

  const pick = useCallback((s: Sel, opts: { fly?: boolean } = {}) => {
    setStack((st) => (st[st.length - 1]?.kind === s.kind && st[st.length - 1]?.id === s.id ? st : [...st, s]));
    setPanel(true); setTrace(null);
    if (opts.fly !== false && data) {
      const g = s.kind === 'box' ? data.boxes.find((b: any) => b.id === s.id) : s.kind === 'olt' ? data.olts.find((o: any) => o.id === s.id)
        : s.kind === 'building' ? (heavy?.buildings ?? data.buildings).find((b: any) => b.id === s.id) : ['pole', 'manhole', 'closure', 'node'].includes(s.kind) ? (heavy?.structures ?? data.structures).find((x: any) => x.id === s.id) ?? data.nodes.find((n: any) => n.id === s.id)?.geo : null;
      if (g?.lat != null) setFlyTo({ lat: g.lat, lon: g.lon, z: s.kind === 'building' ? 18 : 17 });
    }
  }, [data, heavy]);
  const back = () => { setTrace(null); setStack((st) => st.slice(0, -1)); };
  const closeCard = () => { setTrace(null); setStack([]); };

  const terrOptions = useMemo(() => {
    const ts: any[] = data?.territories ?? [{ id: 'KZ', name: 'Весь Казахстан', parent_id: null }];
    const out: Array<{ id: string; label: string }> = [];
    const walk = (pid: string | null, depth: number) => { for (const t of ts.filter((x) => x.parent_id === pid)) { out.push({ id: t.id, label: `${' '.repeat(depth)}${t.id === 'KZ' ? tr('Весь Казахстан', 'Бүкіл Қазақстан') : t.name}` }); walk(t.id, depth + 1); } };
    walk(null, 0); return out;
  }, [data, kk]);

  const head = header(tr('Атлас сети', 'Желі атласы'), null, (
    <span className="at2-head">
      <label className="no-terr at2-terr"><Icon name="pin" /><select value={terr} onChange={(e) => { setTerr(e.target.value); setStack([]); setTrace(null); }} aria-label={tr('Территория', 'Аумақ')}>
        {terrOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
      {(me?.user?.role_id === 'admin' && canDo('demoConsole')) && <SimControl kk={kk} sim={sim} setSim={(v) => { setSim(v); setTrace(null); }} count={data?.sim?.count ?? 0} onChanged={load} />}
      <span className="at2-seg" role="group" aria-label={tr('Вид', 'Түрі')}>
        <button type="button" aria-pressed={mode === 'map'} className={mode === 'map' ? 'on' : ''} onClick={() => setMode('map')}><Icon name="map" />{tr('Карта', 'Карта')}</button>
        <button type="button" aria-pressed={mode === 'scheme'} className={mode === 'scheme' ? 'on' : ''} onClick={() => setMode('scheme')}><Icon name="route" />{tr('Схема', 'Сызба')}</button>
      </span>
    </span>));

  if (!data) return <>{head}{err ? <div className="no-down" role="alert"><Icon name="alert" /><span><b>{tr('Данные сети временно недоступны', 'Желі деректері уақытша қолжетімсіз')}</b><small>{err}</small></span><button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={load}>{tr('Повторить', 'Қайталау')}</button></div>
    : <div className="at2-sk" aria-busy="true"><i className="no-sk" style={{ height: 22, width: 420 }} /><div className="at2-sk__g"><i className="no-sk" /><i className="no-sk" /></div></div>}</>;

  const S = data.stats;
  return (
    <div className="at2">
      {head}
      <div className="at2-stats">
        <span>OLT <b>{S.olt}</b></span><span>ОРК <b>{S.boxes}</b></span><span>{tr('Опоры', 'Тіректер')} <b>{S.poles}</b></span>
        <span>{tr('Свободные порты', 'Бос порттар')} <b className="ok">{S.ports_free}</b> {tr('из', '/')} {S.ports_commissioned}</span>
        {data.faults.problems.length > 0 && <span className="bad"><Icon name="alert" />{tr('Активные аварии', 'Белсенді апаттар')} <b>{data.faults.problems.length}</b></span>}
        {sim && <span className="sim"><i />{tr('Режим симуляции демо-стенда: недостающие участки смоделированы (SIMULATED)', 'Демо-стенд симуляциясы: жетіспейтін учаскелер модельденген (SIMULATED)')}</span>}
        {err && <span className="warn">{tr('Обновление не удалось — показаны последние данные', 'Жаңарту сәтсіз — соңғы деректер')}</span>}
      </div>
      <Work panel={panel} dep={`${sim}|${!!err}|${data.faults.problems.length}`}>
        {mode === 'map'
          ? <MapPane sim={sim} data={data} heavy={heavy} setHeavy={setHeavy} terr={terr} layers={layers} setLayers={setLayers} sel={sel} trace={trace} flyTo={flyTo} fitReq={fitReq} kk={kk}
              onPick={pick} onFit={() => setFitReq((x) => x + 1)} panel={panel} onPanel={() => setPanel(!panel)} />
          : <SchemePane data={data} sel={sel} kk={kk} onPick={(s) => pick(s, { fly: false })} />}
        {panel && <aside className="at2-panel" aria-label={tr('Информационная панель', 'Ақпарат панелі')}>
          {sel ? <Card key={`${sel.kind}:${sel.id}`} sel={sel} kk={kk} canBack={stack.length > 1} onBack={back} onClose={closeCard} onPick={pick} data={data}
              role={me?.user?.role_id ?? ''} trace={trace} setTrace={setTrace} go={go} sim={sim} />
            : <Lists data={data} heavy={heavy} tab={tab} setTab={setTab} kk={kk} onPick={pick} onClose={() => setPanel(false)} />}
        </aside>}
      </Work>
    </div>
  );
}

/** рабочая область — вся высота экрана под шапкой (страница не прокручивается ради карты) */
function Work({ panel, children, dep }: { panel: boolean; children: ReactNode; dep?: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(600);
  useEffect(() => {
    const fit = () => {
      const top = (ref.current?.getBoundingClientRect().top ?? 200) + window.scrollY;
      const want = Math.max(460, Math.round(window.innerHeight - top - 16));
      setH(want);
      // запас снизу у страницы (отступы контейнера) — подрезаем, чтобы страница не прокручивалась
      requestAnimationFrame(() => { const extra = document.documentElement.scrollHeight - window.innerHeight; if (extra > 0) setH(Math.max(460, want - extra)); });
    };
    fit(); addEventListener('resize', fit); const t = setTimeout(fit, 300); return () => { removeEventListener('resize', fit); clearTimeout(t); };
  }, [dep]);   // строка показателей меняет высоту (симуляция, ошибка) — пересчёт
  return <div ref={ref} className={`at2-work ${panel ? '' : 'is-wide'}`} style={{ height: h }}>{children}</div>;
}

/* ═══════════════ карта ═══════════════ */
function MapPane({ sim, data, heavy, setHeavy, terr, layers, setLayers, sel, trace, flyTo, fitReq, kk, onPick, onFit, panel, onPanel }: {
  sim: boolean; data: any; heavy: any; setHeavy: (h: any) => void; terr: string; layers: Record<string, boolean>; setLayers: (l: Record<string, boolean>) => void; sel: Sel | null; trace: any;
  flyTo: { lat: number; lon: number; z?: number } | null; fitReq: number; kk: boolean; onPick: (s: Sel, o?: { fly?: boolean }) => void; onFit: () => void; panel: boolean; onPanel: () => void;
}) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const wrap = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const g = useRef<Record<string, L.LayerGroup>>({});
  const [zoom, setZoom] = useState(16);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [showLayers, setShowLayers] = useState(false);
  const pickRef = useRef(onPick); pickRef.current = onPick;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true, preferCanvas: false }).setView([50.7424, 70.8451], 15);
    // светлая подложка в стиле 2ГИС: серые здания, белые дороги, зелёные территории, подписи улиц и номера домов
    // подложка OpenStreetMap (та же, что на схеме села), осветлена стилем — серые здания, белые дороги, приглушённая зелень
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© участники OpenStreetMap', className: 'at2-tiles' });
    let ok = 0, bad = 0; tiles.on('tileload', () => { ok++; setTilesFailed(false); }); tiles.on('tileerror', () => { bad++; if (!ok && bad >= 4) setTilesFailed(true); });
    tiles.addTo(m);
    L.control.zoom({ position: 'topright' }).addTo(m);
    for (const k of ['cables', 'faultSeg', 'trace', 'struct', 'bld', 'box', 'node', 'olt', 'fault', 'selRing']) g.current[k] = L.layerGroup().addTo(m);
    m.on('zoomend', () => setZoom(m.getZoom()));
    map.current = m; (window as any).__dlAtlas = m;
    return () => { m.remove(); map.current = null; };
  }, []);
  // подгрузка домов и опор в пределах видимой области
  useEffect(() => {
    const m = map.current; if (!m) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const onMove = () => { if (t) clearTimeout(t); t = setTimeout(() => {
      if (m.getZoom() < 15) return;
      const b = m.getBounds(); const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((x) => x.toFixed(5)).join(',');
      fetch(`/api/oss/atlas?territory=${encodeURIComponent(terr)}&bbox=${bbox}${sim ? '&sim=1' : ''}`).then((r) => r.json()).then((j) => { if (j.ok !== false) setHeavy({ buildings: j.buildings, structures: j.structures }); }).catch(() => { /* остаются данные территории */ });
    }, 450); };
    m.on('moveend', onMove); return () => { m.off('moveend', onMove); if (t) clearTimeout(t); };
  }, [terr, setHeavy, sim]);
  useEffect(() => { const m = map.current; if (!m || !data?.bounds) return; m.fitBounds(L.latLngBounds(data.bounds), { padding: [40, 40], maxZoom: 17 }); }, [fitReq]);
  useEffect(() => { if (flyTo && map.current) map.current.flyTo([flyTo.lat, flyTo.lon], Math.max(map.current.getZoom(), flyTo.z ?? 17), { duration: 0.6 }); }, [flyTo]);
  useEffect(() => { setTimeout(() => map.current?.invalidateSize(), 220); }, [panel]);

  const dim = !!trace;
  const traceSegs = useMemo(() => new Set<string>(trace?.segments ?? []), [trace]);
  const faultSegs = useMemo(() => new Set<string>(data.faults.problems.flatMap((p: any) => p.segments)), [data]);
  const faultBoxes = useMemo(() => new Set<string>(data.faults.problems.flatMap((p: any) => p.boxes)), [data]);
  const traceBoxes = useMemo(() => new Set<string>([...(trace?.boxes ?? []), ...(trace?.items ?? []).map((i: any) => i.id)]), [trace]);

  // кабели (фактическая геометрия участков) + трасса + аварийные участки
  useEffect(() => {
    const G = g.current; if (!G.cables) return;
    G.cables.clearLayers(); G.trace.clearLayers(); G.faultSeg.clearLayers();
    for (const c of data.cables) {
      if (c.simulated) {
        if (!layers.sim) continue;
        const on = traceSegs.has(c.id);
        const line = L.polyline(c.path, { color: '#EA7A0C', weight: on ? 5 : 2.5, dashArray: c.kind === 'sim_drop' ? '3 6' : '10 7', opacity: dim && !on ? 0.3 : 0.95 });
        line.bindTooltip(`<b>SIMULATED</b> · ${esc(c.kind === 'sim_drop' ? tr('абонентская линия', 'абоненттік желі') : tr('участок', 'учаске'))}${c.length_m != null ? ` · ≈${c.length_m} м` : ''}`, { sticky: true });
        line.on('click', () => pickRef.current({ kind: 'sim', id: c.id }, { fly: false }));
        G.cables.addLayer(line); continue;
      }
      if (!layers[c.kind]) continue;
      const on = traceSegs.has(c.id);
      const line = L.polyline(c.path, { color: c.kind === 'trunk' ? '#3F23A8' : '#7B5CE6', weight: c.kind === 'trunk' ? 4 : c.fibers >= 8 ? 3 : 2, opacity: dim ? (on ? 0 : 0.22) : 0.9, dashArray: c.length_m == null ? '6 5' : undefined });
      line.bindTooltip(`<b>${esc(c.name)}</b><br>ОК-${c.fibers}${c.length_m != null ? ` · ${c.length_m} м` : ` · ${tr('длина не подписана', 'ұзындығы жоқ')}`}`, { sticky: true });
      line.on('click', () => pickRef.current({ kind: 'cable', id: c.id }, { fly: false }));
      G.cables.addLayer(line);
      if (on) G.trace.addLayer(L.polyline(c.path, { color: '#6D28D9', weight: 6, opacity: 1, className: 'at2-trace' }));
      if (layers.faults && faultSegs.has(c.id)) G.faultSeg.addLayer(L.polyline(c.path, { color: '#DC2626', weight: 6, opacity: 0.85 }));
    }
    if (layers.drop) for (const l of data.lines ?? []) {
      const on = traceSegs.has(l.id);
      const pl = L.polyline(l.path, { color: '#2563EB', weight: on ? 4 : 1.8, dashArray: l.logical ? '2 5' : undefined, opacity: dim && !on ? 0.3 : 0.9 });
      pl.bindTooltip(`${tr('Абонентская линия', 'Абоненттік желі')}${l.length_m != null ? ` · ${l.length_m} м` : ''}${l.logical ? ` · ${tr('логическая связь', 'логикалық байланыс')}` : ''}`, { sticky: true });
      pl.on('click', () => pickRef.current({ kind: 'line', id: l.id }, { fly: false }));
      G.cables.addLayer(pl);
    }
    if (layers.coverage) for (const z of data.zones ?? []) {
      const pg = L.polygon(z.path, { color: '#6745D3', weight: 1.5, fillColor: '#6745D3', fillOpacity: 0.07, dashArray: '4 4' });
      pg.bindTooltip(`${tr('Зона покрытия', 'Қамту аймағы')}: ${esc(z.name)}`, { sticky: true }); G.cables.addLayer(pg);
    }
    for (const gp of trace?.gaps ?? []) {
      if (gp.from?.lat == null || gp.to?.lat == null) continue;
      const pl = L.polyline([[gp.from.lat, gp.from.lon], [gp.to.lat, gp.to.lon]], { color: gp.kind === 'drop' ? '#8A8DA0' : '#DC2626', weight: 2.5, dashArray: gp.kind === 'drop' ? '2 6' : '8 6', opacity: 0.95 });
      pl.bindTooltip(esc(gp.text), { sticky: true }); G.trace.addLayer(pl);
    }
  }, [data, layers, traceSegs, faultSegs, dim, trace, kk]);

  // опоры, колодцы, муфты (мелкие детали — только на крупном масштабе)
  useEffect(() => {
    const G = g.current; if (!G.struct) return; G.struct.clearLayers();
    const list = heavy?.structures ?? data.structures;
    for (const s of list) {
      if (s.lat == null) continue;
      if (s.kind === 'pole' && (!layers.poles || zoom < 17)) continue;
      if (s.kind === 'manhole' && (!layers.manholes || zoom < 16)) continue;
      if (s.kind === 'closure' && !layers.closures) continue;
      const on = sel?.id === s.id || traceBoxes.has(s.id);
      const mk = s.kind === 'closure'
        ? L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], html: `<span class="at2-mk at2-mk--node ${on ? 'is-sel' : ''}"></span>` }), zIndexOffset: 500, opacity: dim && !on ? 0.35 : 1 })
        : L.circleMarker([s.lat, s.lon], { radius: s.kind === 'pole' ? 3.5 : 4.5, color: s.kind === 'manhole' ? '#6B7280' : '#fff', weight: 1.5, fillColor: s.kind === 'pole' ? '#374151' : '#fff', fillOpacity: dim && !on ? 0.3 : 1, opacity: dim && !on ? 0.3 : 1 });
      mk.bindTooltip(`<b>${esc(s.name)}</b>`, { direction: s.kind === 'closure' ? 'right' : 'top', offset: s.kind === 'closure' ? [12, 0] : [0, 0], permanent: s.kind === 'closure' && zoom >= 16, className: s.kind === 'closure' ? 'at2-tip' : '' });
      mk.on('click', () => pickRef.current({ kind: s.kind === 'closure' ? 'node' : s.kind, id: s.id }, { fly: false }));
      G.struct.addLayer(mk);
    }
  }, [data, heavy, layers, zoom, sel, dim, traceBoxes]);

  // дома
  useEffect(() => {
    const G = g.current; if (!G.bld) return; G.bld.clearLayers();
    if (zoom < 15) return;
    for (const b of heavy?.buildings ?? data.buildings) {
      if (b.lat == null || (b.mdu ? !layers.mdu : !layers.private)) continue;
      const on = sel?.id === b.id;
      const col = (UNIT_STATE[b.state] ?? UNIT_STATE.survey)[0];
      const sz = b.mdu ? 22 : 10;
      const mk = L.marker([b.lat, b.lon], { icon: L.divIcon({ className: '', iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2], html: b.mdu ? `<span class="at2-mk at2-mk--mdu ${on ? 'is-sel' : ''}" style="--c:${col}">▦</span>` : `<span class="at2-mk at2-mk--house ${on ? 'is-sel' : ''}" style="--c:${col}"></span>` }),
        zIndexOffset: b.mdu ? 300 : 0, opacity: dim && !on ? 0.3 : 1 });
      mk.bindTooltip(`<b>${esc(b.name)}</b><br>${esc((UNIT_STATE[b.state] ?? UNIT_STATE.survey)[kk ? 2 : 1])}${b.mdu ? ` · ${b.units} ${tr('кв.', 'пәт.')}` : ''}`, { direction: 'top' });
      mk.on('click', () => pickRef.current({ kind: 'building', id: b.id }, { fly: false }));
      G.bld.addLayer(mk);
    }
  }, [data, heavy, layers, zoom, sel, dim, kk]);

  // ОРК: на мелком масштабе группируются, загрузка — цветом
  useEffect(() => {
    const G = g.current, m = map.current; if (!G.box || !m) return; G.box.clearLayers();
    if (!layers.boxes) return;
    const list = data.boxes.filter((b: any) => b.lat != null);
    const mkBox = (b: any) => {
      const on = sel?.kind === 'box' && sel.id === b.id; const bad = layers.faults && faultBoxes.has(b.id); const hl = traceBoxes.has(b.id);
      const fill = layers.load ? (b.state === 'none' ? '#FDE2E1' : b.state === 'low' ? '#FEF3C7' : b.state === 'not_commissioned' ? '#EEF0F4' : '#E7F6EE') : '#fff';
      const mk = L.marker([b.lat, b.lon], { icon: L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: `<span class="at2-mk at2-mk--box ${on ? 'is-sel' : ''} ${bad ? 'is-bad' : ''} ${hl ? 'is-hl' : ''}" style="--f:${fill}"></span>` }),
        zIndexOffset: 600, opacity: dim && !hl && !on ? 0.35 : 1 });
      mk.bindTooltip(`<b>${esc(b.name)}</b><br>${tr('свободно', 'бос')} ${b.free} ${tr('из', '/')} ${b.total}${bad ? `<br><span style="color:#DC2626">${tr('авария', 'апат')}</span>` : ''}`, { direction: 'top' });
      mk.on('click', () => pickRef.current({ kind: 'box', id: b.id }, { fly: false }));
      return mk;
    };
    if (zoom >= 15) { for (const b of list) G.box.addLayer(mkBox(b)); return; }
    // группировка по сетке 64 px
    const cells = new Map<string, any[]>();
    for (const b of list) { const p = m.project([b.lat, b.lon], zoom); const k = `${Math.floor(p.x / 64)}:${Math.floor(p.y / 64)}`; (cells.get(k) ?? cells.set(k, []).get(k)!).push(b); }
    for (const grp of cells.values()) {
      if (grp.length === 1) { G.box.addLayer(mkBox(grp[0])); continue; }
      const lat = grp.reduce((a, b) => a + b.lat, 0) / grp.length, lon = grp.reduce((a, b) => a + b.lon, 0) / grp.length;
      const c = L.marker([lat, lon], { icon: L.divIcon({ className: '', iconSize: [34, 34], iconAnchor: [17, 17], html: `<span class="at2-cl">${grp.length}</span>` }) });
      c.bindTooltip(`${grp.length} ОРК · ${tr('свободно', 'бос')} ${grp.reduce((a, b) => a + b.free, 0)}`);
      c.on('click', () => m.flyToBounds(L.latLngBounds(grp.map((b) => [b.lat, b.lon])), { padding: [60, 60], maxZoom: 17 }));
      G.box.addLayer(c);
    }
  }, [data, layers, zoom, sel, dim, faultBoxes, traceBoxes, kk]);

  // OLT и аварии
  useEffect(() => {
    const G = g.current; if (!G.olt) return; G.olt.clearLayers(); G.fault.clearLayers();
    if (layers.olt) for (const o of data.olts) {
      if (o.lat == null) continue;
      const on = sel?.kind === 'olt' && sel.id === o.id;
      const mk = L.marker([o.lat, o.lon], { icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: `<span class="at2-mk at2-mk--olt ${on ? 'is-sel' : ''} ${o.incident ? 'is-bad' : ''}"></span>` }), zIndexOffset: 900 });
      mk.bindTooltip(esc(o.name), { permanent: true, direction: 'top', offset: [0, -12], className: 'at2-tip at2-tip--olt' });
      mk.on('click', () => pickRef.current({ kind: 'olt', id: o.id }, { fly: false }));
      G.olt.addLayer(mk);
    }
    if (layers.faults) for (const p of data.faults.problems) {
      if (!p.point?.lat) continue;
      const mk = L.marker([p.point.lat, p.point.lon], { icon: L.divIcon({ className: '', iconSize: [28, 28], iconAnchor: [14, 14], html: `<span class="at2-mk at2-mk--fault ${p.confirmed ? '' : 'is-sus'}">!</span>` }), zIndexOffset: 1000 });
      mk.bindTooltip(`<b>${esc(p.id)} · ${esc(p.name)}</b><br>${p.confirmed ? tr('Место повреждения подтверждено', 'Зақым орны расталған') : tr('Предполагаемая зона неисправности', 'Болжамды ақау аймағы')} · ${tr('абонентов', 'абонент')} ${p.affected}`, { direction: 'top' });
      mk.on('click', () => { if (p.boxes[0]) pickRef.current({ kind: 'box', id: p.boxes[0] }, { fly: false }); });
      G.fault.addLayer(mk);
      if (!p.confirmed) for (const bid of p.boxes) { const b = data.boxes.find((x: any) => x.id === bid); if (b?.lat) G.fault.addLayer(L.circle([b.lat, b.lon], { radius: 22, color: '#DC2626', weight: 1.5, dashArray: '4 4', fillOpacity: 0.06 })); }
    }
  }, [data, layers, sel]);

  const avail = LAYERS.filter(([k]) => data.layers[k]);
  const fullscreen = () => { const w = wrap.current; if (!w) return; if (document.fullscreenElement) void document.exitFullscreen(); else void w.requestFullscreen?.(); setTimeout(() => map.current?.invalidateSize(), 300); };
  return (
    <div className="at2-map" ref={wrap}>
      <div ref={el} className="at2-map__c" />
      <MapSearch terr={terr} kk={kk} onPick={async (r) => {
        let t: Sel = { kind: r.kind, id: r.id };
        if (['ont', 'order'].includes(r.kind)) { try { const j = await getJ(`/api/oss/atlas/locate/${r.kind}/${encodeURIComponent(r.id)}`); if (j.target) t = j.target; } catch { /* остаётся как есть */ } }
        if (r.kind === 'street') { if (r.lat != null) map.current?.flyTo([r.lat, r.lon], 17); return; }
        onPick(t, { fly: false });
        if (r.lat != null) map.current?.flyTo([r.lat, r.lon], Math.max(17, map.current.getZoom()), { duration: 0.6 });
      }} />
      <div className="at2-tools">
        <div className="at2-layers">
          <button type="button" className="at2-tool at2-tool--wide" aria-expanded={showLayers} onClick={() => setShowLayers(!showLayers)}><Icon name="layers" />{tr('Слои', 'Қабаттар')}<Icon name="chev" /></button>
          {showLayers && <div className="at2-layers__m" role="menu">
            {avail.map(([k, ru, kz]) => <label key={k}><input type="checkbox" checked={!!layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} />{kk ? kz : ru}</label>)}
            {LAYERS.some(([k]) => !data.layers[k]) && <p>{tr('Нет данных для слоёв', 'Деректер жоқ')}: {LAYERS.filter(([k]) => !data.layers[k]).map(([, ru, kz]) => (kk ? kz : ru)).join(', ')}</p>}
          </div>}
        </div>
      </div>
      <div className="at2-tools at2-tools--r">
        <button type="button" className="at2-tool" onClick={fullscreen} title={tr('Полноэкранный режим', 'Толық экран')} aria-label={tr('Полноэкранный режим', 'Толық экран')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg></button>
        <button type="button" className="at2-tool" onClick={onFit} title={tr('К выбранной территории', 'Таңдалған аумаққа')} aria-label={tr('К выбранной территории', 'Таңдалған аумаққа')}><Icon name="pin" /></button>
        <button type="button" className="at2-tool" onClick={onPanel} title={panel ? tr('Скрыть панель', 'Панельді жасыру') : tr('Показать панель', 'Панельді көрсету')} aria-label={panel ? tr('Скрыть панель', 'Панельді жасыру') : tr('Показать панель', 'Панельді көрсету')}><Icon name={panel ? 'chev' : 'back'} /></button>
      </div>
      <div className="at2-legend">
        <span><i className="l-line" />{tr('Оптика', 'Оптика')}</span><span><i className="l-box" />ОРК</span><span><i className="l-node" />{tr('Узел', 'Торап')}</span>
        <span><i className="l-olt" />OLT</span>{data.faults.problems.length > 0 && <span><i className="l-fault" />{tr('Авария', 'Апат')}</span>}
        {trace && <span><i className="l-gap" />{tr('Разрыв учёта', 'Есеп үзілісі')}</span>}
        {sim && data.sim?.count > 0 && <span><i className="l-sim" />SIMULATED</span>}
        {(data.lines ?? []).length > 0 && <span><i className="l-drop" />{tr('Абон. линия', 'Абон. желі')}</span>}
      </div>
      {tilesFailed && <div className="at2-notile">{tr('Подложка карты не загрузилась (нет интернета) — объекты сети показаны по координатам учёта.', 'Карта астары жүктелмеді — желі нысандары есеп координаттары бойынша.')}</div>}
      {data.no_geo.boxes.length > 0 && <div className="at2-nogeo">{tr('Без координат', 'Координатсыз')}: {data.no_geo.boxes.length} ОРК</div>}
    </div>
  );
}

function MapSearch({ terr, kk, onPick }: { terr: string; kk: boolean; onPick: (r: any) => void }) {
  const [q, setQ] = useState(''); const [res, setRes] = useState<any[] | null>(null); const [act, setAct] = useState(0);
  const chosen = useRef(false);
  useEffect(() => {
    if (chosen.current) { chosen.current = false; return; }
    if (q.trim().length < 2) { setRes(null); return; }
    const t = setTimeout(() => getJ(`/api/oss/atlas/search?q=${encodeURIComponent(q)}&territory=${encodeURIComponent(terr)}`).then((j) => { setRes(j.results); setAct(0); }).catch(() => setRes([])), 220);
    return () => clearTimeout(t);
  }, [q, terr]);
  const choose = (r: any) => { chosen.current = true; onPick(r); setRes(null); setQ(r.label); };
  return <div className="at2-search">
    <Icon name="search" />
    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={kk ? 'Мекенжай немесе нысанды табу' : 'Найти адрес или объект'} aria-label={kk ? 'Іздеу' : 'Поиск'} role="combobox" aria-expanded={!!res}
      onKeyDown={(e) => { if (!res?.length) return; if (e.key === 'ArrowDown') { e.preventDefault(); setAct((a) => Math.min(res.length - 1, a + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setAct((a) => Math.max(0, a - 1)); } if (e.key === 'Enter') choose(res[act]); if (e.key === 'Escape') setRes(null); }} />
    {q && <button type="button" className="at2-search__x" aria-label="Очистить" onClick={() => { setQ(''); setRes(null); }}><Icon name="close" /></button>}
    {res && <ul className="at2-search__r" role="listbox">{res.length ? res.map((r, i) => <li key={`${r.kind}:${r.id}`} role="option" aria-selected={i === act}><button type="button" className={i === act ? 'on' : ''} onMouseEnter={() => setAct(i)} onClick={() => choose(r)}>
      <em>{(KIND_RU[r.kind] ?? [r.sub, r.sub])[kk ? 1 : 0]}</em><span>{r.label}</span>{r.sub && r.sub !== (KIND_RU[r.kind] ?? [])[0] && <small>{r.sub}</small>}</button></li>)
      : <li className="at2-search__none">{kk ? 'Ештеңе табылмады' : 'Ничего не найдено'}</li>}</ul>}
  </div>;
}

/* ═══════════════ панель без выбора: Узлы / ОРК / МКД ═══════════════ */
function PortBar({ p, kk }: { p: Record<string, number>; kk: boolean }) {
  const total = BAR.reduce((a, [k]) => a + (p[k] ?? 0), 0) + (p.unavailable ?? 0);
  return <div className="at2-bar" role="img" aria-label={BAR.map(([k, , ru, kz]) => `${kk ? kz : ru}: ${p[k] ?? 0}`).join(', ')}>
    {BAR.map(([k, c, ru, kz]) => (p[k] ?? 0) > 0 && <i key={k} style={{ flexGrow: p[k], background: c }} title={`${kk ? kz : ru}: ${p[k]}`} />)}
    {(p.unavailable ?? 0) > 0 && <i style={{ flexGrow: p.unavailable, background: '#9CA3AF' }} title={`${kk ? 'Қолжетімсіз' : 'Недоступен'}: ${p.unavailable}`} />}
    {total === 0 && <i style={{ flexGrow: 1, background: '#EEF0F4' }} />}
  </div>;
}
function Lists({ data, heavy, tab, setTab, kk, onPick, onClose }: { data: any; heavy: any; tab: string; setTab: (t: any) => void; kk: boolean; onPick: (s: Sel) => void; onClose: () => void }) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [q, setQ] = useState(''); const [f, setF] = useState('all');
  const mdu = (data.buildings as any[]).filter((b) => b.mdu);
  const boxes = (data.boxes as any[]).filter((b) => (!q || `${b.name} ${b.address ?? ''}`.toLowerCase().includes(q.toLowerCase())) && (f === 'all' || (f === 'free' ? b.free > 0 : f === 'low' ? ['low', 'none'].includes(b.state) : b.state === 'check')));
  void heavy;
  return <div className="at2-lists">
    <div className="at2-lists__h">
      <div className="at2-tabs" role="tablist">
        {[['nodes', tr('Узлы', 'Тораптар'), data.nodes.length, ''], ['boxes', 'ОРК', data.boxes.length, ''], ['mdu', tr('МКД', 'КПҮ'), mdu.length, tr('Многоквартирные дома', 'Көппәтерлі үйлер')]].map(([k, l, n, full]) =>
          <button key={k as string} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} title={(full as string) || undefined} aria-label={full ? `${full} ${n}` : undefined} onClick={() => setTab(k)}>{l} <small>{n}</small></button>)}
      </div>
      <button type="button" className="fd-ico" aria-label={tr('Скрыть панель', 'Панельді жасыру')} onClick={onClose}><Icon name="close" /></button>
    </div>
    {tab === 'nodes' && <>
      <ul className="at2-list">{data.nodes.map((n: any) => <li key={n.id}><button type="button" onClick={() => onPick({ kind: n.kind === 'node' ? 'node' : n.kind === 'splitter' ? 'node' : 'olt_port', id: n.kind === 'none' || n.kind === 'unknown' ? (n.pon?.id ?? n.boxes[0]) : n.id })}>
        <span className="at2-list__t"><em className={`at2-badge is-${n.kind}`}>{n.badge}</em><b>{n.kind === 'none' ? tr('Без промежуточного узла', 'Аралық торапсыз') : n.name}</b></span>
        <small>{[n.place, n.pon ? n.pon.name : tr('PON не указан', 'PON көрсетілмеген')].filter(Boolean).join(' · ')}</small>
        <span className="at2-list__m"><span>ОРК {n.boxes.length}</span><span>{tr('свободно', 'бос')} <b>{n.ports.free}</b> {tr('из', '/')} {n.ports.total}</span></span>
        <PortBar p={n.ports} kk={kk} />
      </button></li>)}</ul>
      <div className="at2-bleg">{BAR.map(([k, c, ru, kz]) => <span key={k}><i style={{ background: c }} />{kk ? kz : ru}</span>)}</div>
    </>}
    {tab === 'boxes' && <>
      <div className="at2-filter"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Поиск ОРК', 'ОРК іздеу')} aria-label={tr('Поиск ОРК', 'ОРК іздеу')} />
        <div className="no-seg">{[['all', tr('Все', 'Барлығы')], ['free', tr('Есть свободные', 'Бос бар')], ['low', tr('Мало / нет', 'Аз / жоқ')], ['check', tr('Проверка', 'Тексеру')]].map(([k, l]) =>
          <button key={k} type="button" aria-pressed={f === k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}</button>)}</div></div>
      <ul className="at2-list">{boxes.map((b) => <li key={b.id}><button type="button" onClick={() => onPick({ kind: 'box', id: b.id })}>
        <span className="at2-list__t"><b>{b.name}</b><em className={`no-st is-${({ ok: 'ok', low: 'warn', none: 'bad', check: 'info', not_commissioned: 'none' } as Record<string, string>)[b.state]}`}>{b.state_label}</em></span>
        <small>{b.address ?? '—'}</small>
        <span className="at2-list__m"><span>{tr('свободно', 'бос')} <b>{b.free}</b> {tr('из', '/')} {b.total}</span>{b.lat == null && <span className="warn">{tr('нет координат', 'координат жоқ')}</span>}</span>
        <PortBar p={{ service: b.service, ont_idle: b.ont_idle, reserved: b.reserved, free: b.free, not_wired: b.not_wired, faulty: b.faulty, unavailable: b.not_commissioned + b.blocked + b.physically_busy + b.unconfirmed }} kk={kk} />
      </button></li>)}</ul>
    </>}
    {tab === 'mdu' && <ul className="at2-list">{mdu.length ? mdu.map((b) => <li key={b.id}><button type="button" onClick={() => onPick({ kind: 'building', id: b.id })}>
      <span className="at2-list__t"><b>{b.name}</b></span>
      <span className="at2-list__m"><span>{tr('подъездов', 'кіреберіс')} {b.entrances || 1}</span><span>{tr('квартир', 'пәтер')} {b.units}</span></span>
      <span className="at2-list__m"><span>{tr('подключено', 'қосылған')} <b>{b.connected}</b></span><span>{tr('ONT без услуги', 'қызметсіз ONT')} <b>{b.ont_idle}</b></span><span>{tr('доступно', 'қолжетімді')} <b>{b.ont_idle}</b></span></span>
    </button></li>) : <li className="at2-empty">{tr('В выбранной территории нет многоквартирных домов', 'Аумақта көппәтерлі үй жоқ')}</li>}</ul>}
  </div>;
}

/* ═══════════════ карточка выбранного объекта ═══════════════ */
function Card({ sel, kk, canBack, onBack, onClose, onPick, data, role, trace, setTrace, go, sim }: {
  sel: Sel; kk: boolean; canBack: boolean; onBack: () => void; onClose: () => void; onPick: (s: Sel, o?: { fly?: boolean }) => void; data: any; role: string; trace: any; setTrace: (t: any) => void; go: (r: Route) => void; sim: boolean;
}) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [o, setO] = useState<any>(null); const [err, setErr] = useState('');
  const [port, setPort] = useState<string | null>(null);
  const [q, setQ] = useState<any>(null); const [qBusy, setQBusy] = useState(false);
  const [ent, setEnt] = useState(0);
  useEffect(() => {
    const k = sel.kind === 'closure' ? 'node' : sel.kind;
    getJ(`/api/oss/atlas/object/${k}/${encodeURIComponent(sel.id)}`).then((j) => { setO(j.object); setErr(''); }).catch((e) => setErr(e.message));
  }, [sel.kind, sel.id, data]);
  const doTrace = async (id: string, down = false) => {
    if (trace) { setTrace(null); return; }
    try {
      if (down) { const j = await getJ(`/api/oss/atlas/dependents/${encodeURIComponent(id)}${sim ? '?sim=1' : ''}`); setTrace({ kind: 'down', ...j.dependents, items: [] }); }
      else { const j = await getJ(`/api/oss/atlas/trace/${encodeURIComponent(id)}${sim ? '?sim=1' : ''}`); setTrace({ kind: 'up', ...j.trace }); }
    } catch (e: any) { setErr(e.message); }
  };
  const qualify = async (id: string) => { setQBusy(true); try { const j = await getJ(`/api/oss/atlas/qualify/${encodeURIComponent(id)}`); setQ(j.qualification); } catch (e: any) { setQ({ label: e.message }); } setQBusy(false); };
  const head = (title: ReactNode, sub?: ReactNode) => <header className="at2-card__h">
    {canBack && <button type="button" className="at2-back" onClick={onBack}><Icon name="back" />{tr('Назад', 'Артқа')}</button>}
    <div className="at2-card__ht"><small>{(KIND_RU[o?.kind ?? sel.kind] ?? [sel.kind, sel.kind])[kk ? 1 : 0]}{o?.type ? ` · ${o.type}` : ''}</small><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
    <button type="button" className="fd-ico" aria-label={tr('Закрыть', 'Жабу')} onClick={onClose}><Icon name="close" /></button>
  </header>;
  if (err) return <div className="at2-card">{head(sel.id)}<p className="fd-err" role="alert">{err}</p></div>;
  if (!o) return <div className="at2-card">{head(sel.id)}<div className="fd-sk fd-sk--sm"><i /><i /><i /></div></div>;
  const Row = ({ l, v }: { l: string; v: ReactNode }) => <div className="at2-kv"><span>{l}</span><b>{v ?? '—'}</b></div>;
  const Link = ({ s, children }: { s: Sel; children: ReactNode }) => <button type="button" className="at2-a" onClick={() => onPick(s)}>{children}</button>;
  const TraceBtn = ({ id, down }: { id: string; down?: boolean }) => <button type="button" className={`at2-act ${trace ? 'on' : ''}`} onClick={() => doTrace(id, down)}><Icon name="route" />{trace ? tr('Скрыть трассу', 'Трассаны жасыру') : down ? tr('Показать зависимые объекты', 'Тәуелді нысандар') : tr('Показать путь до OLT', 'OLT-ге дейінгі жол')}</button>;
  const TraceInfo = () => trace ? <div className="at2-trace">
    {trace.kind === 'up' && <ol className="at2-chain">{[...trace.items].map((i: any) => <li key={i.id}><b>{(KIND_RU[i.kind] ?? [i.kind, i.kind])[kk ? 1 : 0]}</b><span>{i.name}{i.holder ? ` · ${i.holder.name}` : ''}</span></li>)}</ol>}
    {trace.kind === 'down' && <p>{tr('Зависят', 'Тәуелді')}: ОРК <b>{trace.boxes.length}</b> · {tr('домов', 'үй')} <b>{trace.houses.length}</b> · ONT <b>{trace.onts}</b> · {tr('услуг', 'қызмет')} <b>{trace.services}</b></p>}
    {trace.gaps?.filter((g: any) => g.kind !== 'drop').length > 0 && <div className="at2-gaps"><b>{tr('Разрывы технического учёта', 'Техникалық есеп үзілістері')}</b>{[...new Set(trace.gaps.filter((g: any) => g.kind !== 'drop').map((g: any) => g.text))].slice(0, 6).map((t: any) => <p key={t}>{t}</p>)}</div>}
    {trace.gaps?.some((g: any) => g.kind === 'drop') && <p className="at2-muted">{tr('Абонентская линия от ОРК до дома в исполнительной схеме не нанесена.', 'ОРК-дан үйге дейінгі абоненттік желі сызбада жоқ.')}</p>}
    {trace.simulated > 0 && <p className="at2-simnote"><i />{tr(`В трассе ${trace.simulated} смоделированных участков (SIMULATED) — не подтверждены исполнительной схемой.`, `Трассада ${trace.simulated} модельденген учаске (SIMULATED) — сызбамен расталмаған.`)}</p>}
    {trace.kind === 'up' && !trace.complete && <p className="at2-gaps">{tr('Цепочка до OLT в учёте не замкнута.', 'OLT-ге дейінгі тізбек тұйықталмаған.')}</p>}
  </div> : null;
  const Faults = ({ list }: { list: any[] }) => list.length ? <div className="at2-faults">{list.map((p) => <button type="button" key={p.id} onClick={() => go({ page: 'faults', id: p.id })}><Icon name="alert" /><span><b>{p.id}</b> {p.name}</span><Icon name="arrow" /></button>)}</div> : null;
  const faultsOf = (boxId: string) => data.faults.problems.filter((p: any) => p.boxes.includes(boxId));

  /* ── ОРК ── */
  if (o.kind === 'box') {
    const B = o.box; const cur = o.ports.find((p: any) => p.id === port);
    const cnt = (s: string) => o.ports.filter((p: any) => (s === 'unav' ? !['free', 'service', 'ont_idle', 'reserved', 'faulty'].includes(p.sub) : p.sub === s)).length;
    return <div className="at2-card">{head(B.name, B.address)}
      <div className="at2-big"><span>{tr('Свободные порты', 'Бос порттар')}</span><b>{B.free} <small>{tr('из', '/')} {B.total}</small></b>{B.load_pct != null && <em className={`no-st is-${({ ok: 'ok', low: 'warn', none: 'bad', check: 'info', not_commissioned: 'none' } as Record<string, string>)[B.state]}`}>{B.state_label}</em>}</div>
      <Row l={tr('Тип и ёмкость', 'Түрі мен сыйымдылығы')} v={`${o.spec ?? '—'} · ${o.capacity} ${tr('портов', 'порт')}`} />
      <Row l={tr('Вышестоящий узел', 'Жоғары торап')} v={o.node.holder ? <Link s={{ kind: 'node', id: o.node.holder }}>{o.node.badge} · {o.node.name}</Link> : o.node.kind === 'splitter' ? <Link s={{ kind: 'node', id: o.node.splitter }}>{o.node.name}</Link> : o.node.name} />
      <Row l="PON / OLT" v={o.node.pon ? <><Link s={{ kind: 'olt_port', id: o.node.pon.id }}>{o.node.pon.name}</Link>{o.node.olt && <> · <Link s={{ kind: 'olt', id: o.node.olt.id }}>{o.node.olt.name}</Link></>}</> : o.node.olt ? <Link s={{ kind: 'olt', id: o.node.olt.id }}>{o.node.olt.name}</Link> : tr('не заведено', 'енгізілмеген')} />
      <div className="at2-counts">
        {[['free', tr('Свободны', 'Бос')], ['service', tr('С услугой', 'Қызметпен')], ['ont_idle', tr('ONT без услуги', 'Қызметсіз ONT')], ['reserved', tr('Резерв', 'Резерв')], ['faulty', tr('Неисправны', 'Ақаулы')], ['unav', tr('Недоступны', 'Қолжетімсіз')]].map(([k, l]) =>
          <span key={k}><i style={{ background: k === 'unav' ? '#A3A8B8' : portColor(k) }} />{l} <b>{cnt(k)}</b></span>)}
      </div>
      <h4 className="at2-h4">{tr('Физические порты', 'Физикалық порттар')}</h4>
      <div className="at2-ports" role="grid" aria-label={tr('Порты ОРК', 'ОРК порттары')}>
        {o.ports.map((p: any) => <button key={p.id} type="button" role="gridcell" aria-pressed={port === p.id} className={port === p.id ? 'on' : ''} style={{ '--c': portColor(p.sub) } as any} onClick={() => setPort(port === p.id ? null : p.id)} title={`${p.number}: ${p.cls_label}`}>{p.number}</button>)}
      </div>
      {cur && <PortDetail id={cur.id} kk={kk} onPick={onPick} />}
      <Faults list={faultsOf(B.id)} />
      <div className="at2-acts"><TraceBtn id={B.id} />
        {B.first_port && <button type="button" className="at2-act" onClick={() => go({ page: 'network', id: cur?.id ?? B.first_port })}><Icon name="arrow" />{tr('Открыть в техучёте', 'Техесепте ашу')}</button>}</div>
      <TraceInfo />
    </div>;
  }
  if (o.kind === 'port') return <div className="at2-card">{head(`${o.box.name} · ${tr('порт', 'порт')} ${o.number}`)}<PortDetail id={o.id} kk={kk} onPick={onPick} pre={o} />
    <div className="at2-acts"><TraceBtn id={o.id} /><button type="button" className="at2-act" onClick={() => onPick({ kind: 'box', id: o.box.id })}><Icon name="box" />{tr('Все порты ОРК', 'ОРК барлық порттары')}</button></div><TraceInfo /></div>;

  /* ── OLT, PON ── */
  if (o.kind === 'olt') return <div className="at2-card">{head(o.name, o.site)}
    <Row l={tr('Модель', 'Моделі')} v={o.model ?? tr('нет в учёте — заведите в конструкторе сети', 'есепте жоқ — желі конструкторында енгізіңіз')} />{o.serial_no && <Row l={tr('Серийный номер', 'Сериялық нөмір')} v={o.serial_no} />}<Row l={tr('Состояние', 'Күйі')} v={o.state} />
    <Row l={tr('Координаты', 'Координаттар')} v={o.geo ? `${o.geo.lat.toFixed(6)}, ${o.geo.lon.toFixed(6)}` : tr('нет', 'жоқ')} /><Row l={tr('Связанные ONT', 'Байланысты ONT')} v={o.onts} /><Row l={tr('Активные услуги', 'Белсенді қызметтер')} v={o.services} />
    <h4 className="at2-h4">{tr('PON-порты', 'PON-порттар')} · {o.pons.length} {tr('из', '/')} {o.capacity}</h4>
    <ul className="at2-mini">{o.pons.map((p: any) => <li key={p.id}><button type="button" onClick={() => onPick({ kind: 'olt_port', id: p.id })}><b>{p.name}</b><small>ОРК {p.boxes} · ONT {p.onts}</small><Icon name="chev" /></button></li>)}</ul>
    {o.nodes.length > 0 && <><h4 className="at2-h4">{tr('Подключённые узлы', 'Қосылған тораптар')}</h4><ul className="at2-mini">{o.nodes.map((n: any) => <li key={n.id}><button type="button" onClick={() => onPick({ kind: 'node', id: n.id })}><b>{n.badge} · {n.name}</b><Icon name="chev" /></button></li>)}</ul></>}
    {o.incidents.length > 0 && <p className="at2-gaps">{tr('Активная авария', 'Белсенді апат')}: {o.incidents.map((i: any) => i.element_id).join(', ')}</p>}
    <div className="at2-acts"><TraceBtn id={o.id} down /></div><TraceInfo /></div>;
  if (o.kind === 'olt_port') return <div className="at2-card">{head(o.name, <Link s={{ kind: 'olt', id: o.olt.id }}>{o.olt.name}</Link>)}
    <Row l={tr('Слот / порт', 'Слот / порт')} v={`${o.slot}/${o.number}`} /><Row l="ОРК" v={o.boxes.length} /><Row l={tr('Домов', 'Үйлер')} v={o.houses.length} /><Row l="ONT" v={o.onts} /><Row l={tr('Активные услуги', 'Белсенді қызметтер')} v={o.services} />
    <h4 className="at2-h4">{tr('Зависимые ОРК', 'Тәуелді ОРК')}</h4>
    <ul className="at2-mini">{o.boxes.map((b: string) => { const r = data.boxes.find((x: any) => x.id === b); return <li key={b}><button type="button" onClick={() => onPick({ kind: 'box', id: b })}><b>{r?.name ?? b}</b>{r && <small>{tr('свободно', 'бос')} {r.free}/{r.total}</small>}<Icon name="chev" /></button></li>; })}</ul>
    <div className="at2-acts"><TraceBtn id={o.id} down /></div><TraceInfo /></div>;

  /* ── узел 1-го каскада ── */
  if (o.kind === 'node') return <div className="at2-card">{head(o.name, o.place)}
    <div className="at2-big"><span>{tr('Свободные порты', 'Бос порттар')}</span><b>{o.free} <small>{tr('из', '/')} {o.total}</small></b>{o.total > 0 && <em className="no-st is-ok">{Math.round((o.free / o.total) * 100)}%</em>}</div>
    <Row l="OLT → PON" v={o.pon ? <>{o.olt && <Link s={{ kind: 'olt', id: o.olt.id }}>{o.olt.name}</Link>} → <Link s={{ kind: 'olt_port', id: o.pon.id }}>{o.pon.name}</Link></> : '—'} />
    <Row l={tr('Сплиттер', 'Сплиттер')} v={o.splitters.map((s: any) => `${s.name}${s.ratio ? ` (${String(s.ratio).replace('x', '×')})` : ''}`).join('; ') || '—'} />
    <Row l={tr('Координаты', 'Координаттар')} v={o.geo ? `${o.geo.lat.toFixed(6)}, ${o.geo.lon.toFixed(6)}` : tr('нет в учёте', 'есепте жоқ')} />
    <Row l={tr('Подключено ОРК', 'Қосылған ОРК')} v={o.boxes.length} /><Row l={tr('Активные услуги', 'Белсенді қызметтер')} v={o.services} />
    <h4 className="at2-h4">{tr('Список ОРК', 'ОРК тізімі')}</h4>
    <ul className="at2-mini">{o.boxes.map((b: any) => <li key={b.id}><button type="button" onClick={() => onPick({ kind: 'box', id: b.id })}><b>{b.name}</b><small>{tr('свободно', 'бос')} {b.free}/{b.total}</small><Icon name="chev" /></button></li>)}</ul>
    {o.cables.length > 0 && <><h4 className="at2-h4">{tr('Входящие и исходящие линии', 'Кіріс және шығыс желілер')}</h4><ul className="at2-mini">{o.cables.map((c: any) => <li key={c.id}><button type="button" onClick={() => onPick({ kind: 'cable', id: c.id }, { fly: false })}><b>{c.dir === 'in' ? '→ ' : '← '}{c.name}</b><small>{c.other} · ОК-{c.fibers}</small><Icon name="chev" /></button></li>)}</ul></>}
    <div className="at2-acts"><TraceBtn id={o.splitters[0]?.id ?? o.id} />{!trace && <button type="button" className="at2-act" onClick={() => doTrace(o.id, true)}><Icon name="users" />{tr('Показать зависимые', 'Тәуелділер')}</button>}</div><TraceInfo /></div>;

  /* ── дом ── */
  if (o.kind === 'building' && o.mdu) {
    const E = o.entrances[Math.min(ent, o.entrances.length - 1)];
    return <div className="at2-card">{head(o.name)}
      <div className="at2-counts at2-counts--4"><span>{tr('Квартир', 'Пәтер')} <b>{o.counts.units}</b></span><span>{tr('Подключено', 'Қосылған')} <b>{o.counts.connected}</b></span><span>{tr('ONT без услуги', 'Қызметсіз ONT')} <b>{o.counts.ont_idle}</b></span><span>{tr('Доступно', 'Қолжетімді')} <b>{o.counts.available}</b></span></div>
      {o.entrances.length > 1 && <div className="no-seg at2-ents">{o.entrances.map((e: any, i: number) => <button key={e.id} type="button" aria-pressed={i === ent} className={i === ent ? 'on' : ''} onClick={() => setEnt(i)}>{tr('Подъезд', 'Кіреберіс')} {e.number ?? i + 1}</button>)}</div>}
      {E?.box && <Row l={tr('ОРК подъезда', 'Кіреберіс ОРК')} v={<Link s={{ kind: 'box', id: E.box.id }}>{E.box.name}</Link>} />}
      <div className="at2-floors">{E?.floors.map((f: any) => <div key={f.floor} className="at2-floor"><span>{f.floor ? `${f.floor} ${tr('эт.', 'қаб.')}` : '—'}</span>
        <div>{f.units.map((u: any) => <button key={u.id} type="button" className="at2-flat" style={{ '--c': (UNIT_STATE[u.state] ?? UNIT_STATE.survey)[0] } as any} title={`${tr('Кв.', 'Пәт.')} ${u.number}: ${(UNIT_STATE[u.state] ?? UNIT_STATE.survey)[kk ? 2 : 1]}`} onClick={() => onPick({ kind: 'unit', id: u.id }, { fly: false })}>{u.number}</button>)}</div></div>)}</div>
      <div className="at2-bleg">{Object.entries(UNIT_STATE).map(([k, [c, ru, kz]]) => <span key={k}><i style={{ background: c }} />{kk ? kz : ru}</span>)}</div>
      <div className="at2-acts"><TraceBtn id={E?.box?.id ?? o.id} /></div><TraceInfo /></div>;
  }
  if (o.kind === 'building' || o.kind === 'unit') {
    const isUnit = o.kind === 'unit';
    return <div className="at2-card">{head(isUnit ? `${tr('Кв.', 'Пәт.')} ${o.number}` : o.name, isUnit ? o.full : null)}
      {isUnit && o.state && <p><em className="no-st is-info" style={{ background: '#EEF2FF' }}>{(UNIT_STATE[o.state] ?? UNIT_STATE.survey)[kk ? 2 : 1]}</em></p>}
      <Row l={tr('Техвозможность', 'Техмүмкіндік')} v={o.feasibility?.label} />
      <Row l={tr('Обслуживающая ОРК', 'Қызмет көрсететін ОРК')} v={(o.box ?? (o.port ? { id: o.port.box_id, name: o.port.box } : null)) ? <Link s={{ kind: 'box', id: (o.box?.id ?? o.port.box_id) }}>{o.box?.name ?? o.port.box}</Link> : '—'} />
      <Row l={tr('Порт', 'Порт')} v={o.port ? <Link s={{ kind: 'port', id: o.port.id }}>{o.port.number}</Link> : '—'} />
      <Row l="ONT" v={o.ont} /><Row l={tr('Подключение', 'Қосылым')} v={o.device_state ?? (o.ont ? '—' : tr('ONT не установлен', 'ONT орнатылмаған'))} />
      <Row l={tr('Оптический сигнал', 'Оптикалық сигнал')} v={o.signal ? `${String(o.signal.rx_dbm).replace('.', ',').replace('-', '−')} дБм` : tr('нет данных', 'дерек жоқ')} />
      <Row l={tr('Услуга', 'Қызмет')} v={o.service ? `${o.service.profile_id ?? ''} · ${o.service.status}` : '—'} />
      <Row l={tr('Заказ', 'Тапсырыс')} v={o.order?.id ?? o.order_id} />
      {['admin', 'noc', 'crm_manager'].includes(role) ? <Row l={tr('Абонент', 'Абонент')} v={o.customer ?? '—'} /> : null}
      <Account order={o.order?.id ?? o.order_id} role={role} kk={kk} />
      <Faults list={o.faults ?? []} />
      <div className="at2-acts">
        <button type="button" className="at2-act" disabled={qBusy} onClick={() => qualify(o.id)}><Icon name="check" />{tr('Проверить возможность подключения', 'Қосылу мүмкіндігін тексеру')}</button>
        <TraceBtn id={o.id} />
      </div>
      {q && <div className="at2-q"><b>{q.label}</b><p>{q.reason}</p>{q.box && <small>ОРК {q.box.name}{q.available_port_numbers?.length ? ` · ${tr('свободные порты', 'бос порттар')}: ${q.available_port_numbers.join(', ')}` : ''}</small>}{q.tmf?.appointmentRequired != null && <small>{q.tmf.appointmentRequired ? tr('Нужен выезд', 'Шығу қажет') : tr('Без выезда', 'Шығусыз')}</small>}</div>}
      <TraceInfo /></div>;
  }

  if (o.kind === 'sim') return <div className="at2-card">{head(o.name, o.type)}
    <p className="at2-simnote"><i />{tr('Смоделирован для демонстрации полной трассы. В исполнительной схеме этого участка нет; на реальную сеть не влияет.', 'Толық трассаны көрсету үшін модельденген. Сызбада бұл учаске жоқ.')}</p>
    <Row l={tr('От', 'Бастап')} v={o.from.name} /><Row l={tr('До', 'Дейін')} v={o.to.name} /><Row l={tr('Длина по прямой', 'Түзу бойынша ұзындық')} v={o.length_m != null ? `≈ ${o.length_m} м` : '—'} /><Row l={tr('Причина', 'Себебі')} v={o.reason} /></div>;
  if (o.kind === 'line') return <div className="at2-card">{head(o.name, o.type)}
    <Row l={tr('Порт ОРК', 'ОРК порты')} v={o.port.box_id ? <Link s={{ kind: 'port', id: o.port.id }}>{o.port.box} · {o.port.number}</Link> : o.port.id} />
    <Row l={tr('Адрес', 'Мекенжай')} v={o.place} /><Row l={tr('Длина', 'Ұзындығы')} v={o.length_m != null ? `${o.length_m} м` : tr('не указана', 'көрсетілмеген')} />
    <Row l={tr('Источник', 'Дереккөз')} v={o.source} /><Row l={tr('Наряд', 'Наряд')} v={o.work_order_id} /><Row l={tr('Заказ', 'Тапсырыс')} v={o.order_id} />
    {o.note && <p className="at2-muted">{o.note}</p>}
    {['admin', 'engineer'].includes(role) && <div className="at2-acts"><button type="button" className="at2-act" onClick={() => go({ page: 'netedit', id: `line:${o.port.id}` })}><Icon name="wrench" />{tr('Записать маршрут и длину', 'Бағыт пен ұзындықты жазу')}</button></div>}</div>;

  /* ── кабель, опора, колодец ── */
  if (o.kind === 'cable') return <div className="at2-card">{head(o.name, o.type)}
    <Row l={tr('Марка', 'Маркасы')} v={o.spec} /><Row l={tr('Волокон', 'Талшық')} v={o.fibers} /><Row l={tr('Волокна: занято / свободно / резерв / повреждено', 'Талшық: бос емес / бос / резерв / зақым')} v={o.fibers_info ? `${o.fibers_info.used} / ${o.fibers_info.free} / ${o.fibers_info.reserved} / ${o.fibers_info.damaged} (${tr('учтено', 'есепте')} ${o.fibers_info.recorded} ${tr('из', '/')} ${o.fibers_info.fibers})` : tr('не учтены — заполните в конструкторе сети', 'есепке алынбаған — конструкторда толтырыңыз')} />
    <Row l={tr('Начало', 'Басы')} v={<Link s={{ kind: o.from.kind === 'box' ? 'box' : o.from.kind ?? 'pole', id: o.from.id }}>{o.from.name}</Link>} />
    <Row l={tr('Конец', 'Соңы')} v={<Link s={{ kind: o.to.kind === 'box' ? 'box' : o.to.kind ?? 'pole', id: o.to.id }}>{o.to.name}</Link>} />
    <Row l={tr('Длина участка', 'Учаске ұзындығы')} v={o.length_m != null ? `${o.length_m} м` : tr('не подписана на схеме', 'сызбада жоқ')} />
    <Row l={tr('Весь кабель', 'Бүкіл кабель')} v={`${o.cable_segments} ${tr('участков', 'учаске')}${o.cable_total_m != null ? ` · ${o.cable_total_m} м` : ''}`} />
    <Row l={tr('Муфты', 'Муфталар')} v={o.closures.length ? o.closures.map((c: any) => c.name).join(', ') : '—'} /><Row l={tr('Состояние', 'Күйі')} v={o.state} />
    {o.note && <p className="at2-muted">{o.note}</p>}</div>;
  if (['pole', 'manhole', 'site'].includes(o.kind)) return <div className="at2-card">{head(o.name)}
    <Row l={tr('Координаты', 'Координаттар')} v={o.geo ? `${o.geo.lat.toFixed(6)}, ${o.geo.lon.toFixed(6)}` : tr('нет', 'жоқ')} />
    <h4 className="at2-h4">{tr('Проходящие кабели', 'Өтетін кабельдер')}</h4>
    <ul className="at2-mini">{o.cables.map((c: any) => <li key={c.id}><button type="button" onClick={() => onPick({ kind: 'cable', id: c.id }, { fly: false })}><b>{c.name}</b><small>ОК-{c.fibers}</small><Icon name="chev" /></button></li>)}</ul>
    {o.equipment.length > 0 && <><h4 className="at2-h4">{tr('Установленное оборудование', 'Орнатылған жабдық')}</h4>
      <ul className="at2-mini">{o.equipment.map((e: any) => <li key={e.id}><button type="button" onClick={() => onPick({ kind: e.kind === 'closure' ? 'node' : e.kind === 'splitter' ? 'node' : e.kind, id: e.kind === 'splitter' ? o.id : e.id })}><b>{e.name}</b><Icon name="chev" /></button></li>)}</ul></>}
    {o.note && <p className="at2-muted">{o.note}</p>}</div>;
  return <div className="at2-card">{head(sel.id)}<p className="at2-muted">{tr('Нет карточки для этого объекта.', 'Бұл нысанның картасы жоқ.')}</p></div>;
}

function PortDetail({ id, kk, onPick, pre }: { id: string; kk: boolean; onPick: (s: Sel) => void; pre?: any }) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [p, setP] = useState<any>(pre ?? null);
  useEffect(() => { if (!pre) getJ(`/api/oss/atlas/object/port/${encodeURIComponent(id)}`).then((j) => setP(j.object)).catch(() => setP(null)); }, [id, pre]);
  if (!p) return <div className="fd-sk fd-sk--sm"><i /></div>;
  const kv = (l: string, v: ReactNode) => <div className="at2-kv"><span>{l}</span><b>{v ?? '—'}</b></div>;
  return <div className="at2-port">
    <div className="at2-port__h"><i style={{ background: portColor(p.sub) }} /><b>{tr('Порт', 'Порт')} {p.number}</b><span>{p.cls_label}{p.expired ? tr(' · срок брони истёк', ' · брондау мерзімі өтті') : ''}</span></div>
    {kv(tr('Адрес', 'Мекенжай'), p.place)}{kv('ONT', p.ont_serial)}{kv(tr('Заказ', 'Тапсырыс'), p.order_id)}
    {p.customer != null && kv(tr('Абонент', 'Абонент'), p.customer)}
    {kv(tr('Услуга', 'Қызмет'), p.service ? `${p.service} · ${p.service_status}` : null)}
    {p.order_id && <Account order={p.order_id} role={roleNow()} kk={kk} />}
    {p.reserved_until && kv(tr('Бронь до', 'Брондау дейін'), new Date(p.reserved_until).toLocaleString(kk ? 'kk-KZ' : 'ru-RU'))}
    {p.blocked_by && kv(tr('Блокирует', 'Бұғаттайды'), p.blocked_by)}
    {p.splitter_output == null && kv(tr('Выход сплиттера', 'Сплиттер шығысы'), tr('не заведён в линию', 'желіге қосылмаған'))}
    {(p.history?.length ?? 0) > 0 && <><h4 className="at2-h4">{tr('История', 'Тарих')}</h4><ul className="at2-hist">{p.history.map((h: any, i: number) => <li key={i}><time>{new Date(h.at).toLocaleString(kk ? 'kk-KZ' : 'ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</time><span>{h.summary}</span></li>)}</ul></>}
    {pre === undefined && <button type="button" className="at2-a" onClick={() => onPick({ kind: 'port', id })}>{tr('Открыть карточку порта', 'Порт картасын ашу')} →</button>}
  </div>;
}

/* ═══════════════ схема: OLT → PON → узлы → ОРК → порты → ONT ═══════════════ */
function SchemePane({ data, sel, kk, onPick }: { data: any; sel: Sel | null; kk: boolean; onPick: (s: Sel) => void }) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const boxOfSel = sel?.kind === 'box' ? data.boxes.find((b: any) => b.id === sel.id) : null;
  const [olt, setOlt] = useState<string | null>(boxOfSel?.olt?.id ?? data.olts[0]?.id ?? null);
  const [pon, setPon] = useState<string | null>(boxOfSel?.pon?.id ?? null);
  const [node, setNode] = useState<string | null>(boxOfSel?.node ?? null);
  const [box, setBox] = useState<string | null>(boxOfSel?.id ?? null);
  const [ports, setPorts] = useState<any[] | null>(null);
  useEffect(() => { if (boxOfSel) { setOlt(boxOfSel.olt?.id ?? null); setPon(boxOfSel.pon?.id ?? null); setNode(boxOfSel.node); setBox(boxOfSel.id); } }, [sel?.id]);
  useEffect(() => { setPorts(null); if (box) getJ(`/api/oss/atlas/object/box/${encodeURIComponent(box)}`).then((j) => setPorts(j.object.ports)).catch(() => setPorts([])); }, [box]);
  const boxesAll: any[] = data.boxes;
  const pons = [...new Map(boxesAll.filter((b) => (b.olt?.id ?? null) === olt).map((b) => [b.pon?.id ?? 'none', b.pon ?? { id: 'none', name: tr('PON не указан', 'PON көрсетілмеген') }])).values()];
  const nodes = (data.nodes as any[]).filter((n) => (n.pon?.id ?? 'none') === (pon ?? '') || (pon === 'none' && !n.pon));
  const boxes = node ? boxesAll.filter((b) => b.node === node) : [];
  const Col = ({ title, children }: { title: string; children: ReactNode }) => <div className="at2-col"><h4>{title}</h4><ul>{children}</ul></div>;
  const It = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => <li><button type="button" className={on ? 'on' : ''} onClick={onClick}>{children}<Icon name="chev" /></button></li>;
  return <div className="at2-scheme">
    <Col title="OLT">{data.olts.map((o: any) => <It key={o.id} on={olt === o.id} onClick={() => { setOlt(o.id); setPon(null); setNode(null); setBox(null); onPick({ kind: 'olt', id: o.id }); }}><b>{o.name}</b><small>{o.site}</small></It>)}</Col>
    <Col title="PON">{pons.map((p: any) => <It key={p.id} on={pon === p.id} onClick={() => { setPon(p.id); setNode(null); setBox(null); if (p.id !== 'none') onPick({ kind: 'olt_port', id: p.id }); }}><b>{p.name}</b></It>)}</Col>
    <Col title={tr('Узлы', 'Тораптар')}>{nodes.map((n: any) => <It key={n.id} on={node === n.id} onClick={() => { setNode(n.id); setBox(null); if (n.kind === 'node' || n.kind === 'splitter') onPick({ kind: 'node', id: n.id }); }}><em className={`at2-badge is-${n.kind}`}>{n.badge}</em><b>{n.kind === 'none' ? tr('Без узла', 'Торапсыз') : n.name}</b><PortBar p={n.ports} kk={kk} /></It>)}</Col>
    <Col title="ОРК">{boxes.map((b: any) => <It key={b.id} on={box === b.id} onClick={() => { setBox(b.id); onPick({ kind: 'box', id: b.id }); }}><b>{b.name}</b><small>{tr('свободно', 'бос')} {b.free}/{b.total}</small></It>)}</Col>
    <Col title={tr('Порты → ONT', 'Порттар → ONT')}>{box && !ports ? <li className="fd-sk fd-sk--sm"><i /><i /></li> : (ports ?? []).map((p: any) => <It key={p.id} on={sel?.kind === 'port' && sel.id === p.id} onClick={() => onPick({ kind: 'port', id: p.id })}><i className="at2-dot" style={{ background: portColor(p.sub) }} /><b>{p.number}</b><small>{p.ont_serial ? `ONT ${p.ont_serial}` : p.cls_label}</small></It>)}</Col>
  </div>;
}

/** роль текущего сотрудника — для ФИО и лицевого счёта в карточке порта (сервер всё равно проверяет права) */
let ROLE_CACHE = '';
const roleNow = () => ROLE_CACHE;
fetch('/api/auth/me').then((r) => r.json()).then((j) => { ROLE_CACHE = j?.user?.role_id ?? ''; }).catch(() => { /* без сессии — пусто */ });

/** лицевой счёт услуги — запрос в биллинг через OSS (не хранится в техучёте); только ролям с доступом к данным абонента */
function Account({ order, role, kk }: { order: string | null | undefined; role: string; kk: boolean }) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [a, setA] = useState<any>(null);
  const allowed = ['admin', 'noc', 'crm_manager'].includes(role);
  useEffect(() => { setA(null); if (order && allowed) getJ(`/api/oss/atlas/account/${encodeURIComponent(order)}`).then((j) => setA(j.billing)).catch((e) => setA({ ok: false, reason: e.message })); }, [order, allowed]);
  const v = !order ? '—' : !allowed ? tr('нет прав на данные абонента', 'абонент деректеріне құқық жоқ') : !a ? '…' : a.ok ? `${a.account.id}${a.account.state ? ` · ${a.account.state}` : ''}` : a.reason;
  return <div className="at2-kv"><span>{tr('Лицевой счёт (биллинг)', 'Дербес шот (биллинг)')}</span><b>{v}</b></div>;
}

/** демо-стенд: включить показ смоделированных участков, построить или убрать их (только администратор) */
function SimControl({ kk, sim, setSim, count, onChanged }: { kk: boolean; sim: boolean; setSim: (v: boolean) => void; count: number; onChanged: () => void }) {
  const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  const btn = useRef<HTMLButtonElement>(null); const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  useEffect(() => { if (!open) return; const place = () => { const r = btn.current?.getBoundingClientRect(); if (r) setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) }); }; place(); addEventListener('resize', place); addEventListener('scroll', place, true); return () => { removeEventListener('resize', place); removeEventListener('scroll', place, true); }; }, [open]);
  const call = async (method: 'POST' | 'DELETE') => {
    setBusy(true); setMsg('');
    try { const r = await fetch('/api/oss/atlas/simulation', { method }); const j = await r.json(); if (j.ok === false) throw new Error(j.error?.message ?? 'Ошибка'); setMsg(j.message); if (method === 'POST') setSim(true); onChanged(); } catch (e: any) { setMsg(e.message); }
    setBusy(false);
  };
  return <span className="at2-simc">
    <button ref={btn} type="button" className={`at2-simbtn ${sim ? 'on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><i />{tr('Симуляция', 'Симуляция')}{sim ? ' · вкл' : ''}</button>
    {open && pos && createPortal(<div className="at2-simm" style={{ position: 'fixed', top: pos.top, right: pos.right }} role="dialog" aria-label={tr('Симуляция участков', 'Учаскелер симуляциясы')}>
      <p>{tr('Демо-стенд: недостающие в исполнительной схеме участки (и абонентские линии) моделируются по прямой с признаком SIMULATED, чтобы показать полную трассу от OLT до ONT. Исходная схема не меняется.', 'Демо-стенд: сызбада жоқ учаскелер SIMULATED белгісімен түзу бойынша модельденеді. Бастапқы сызба өзгермейді.')}</p>
      <label><input type="checkbox" checked={sim} onChange={(e) => setSim(e.target.checked)} />{tr('Показывать смоделированные участки', 'Модельденген учаскелерді көрсету')} ({count})</label>
      <div><button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={busy} onClick={() => call('POST')}>{count ? tr('Пересчитать', 'Қайта есептеу') : tr('Смоделировать недостающие участки', 'Жетіспейтін учаскелерді модельдеу')}</button>
        {count > 0 && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={busy} onClick={() => call('DELETE')}>{tr('Убрать', 'Алып тастау')}</button>}</div>
      {msg && <p className="at2-muted">{msg}</p>}
    </div>, document.body)}
  </span>;
}
