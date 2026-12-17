/**
 * «Конструктор сети» (15.12): инженер сети сам заводит населённый пункт и строит его сеть с нуля — без изменения кода.
 * Адреса → OLT (модель, PON) → узлы, опоры, колодцы, муфты → сплиттеры → ОРК (порты) → участки кабеля (маршрут по карте), волокна →
 * абонентские линии (длина и маршрут) → зоны покрытия. Сервер: /api/oss/net-edit/* (src/core/netedit.ts), права — инженер сети и администратор.
 * Карта справа: клик ставит точку, для трассы и зоны — добавляет вершины.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Icon } from './icons.tsx';
import type { Lang } from './i18n.ts';
import type { Route, Snap } from './useLive.ts';
import './netoverview.css';
import './atlasmap.css';
import './netedit.css';

type H = (title: string, sub: ReactNode, right?: ReactNode) => ReactNode;
type Mode = 'point' | 'path' | 'polygon' | null;
type Tab = 'addr' | 'olt' | 'route' | 'spl' | 'box' | 'cable' | 'line' | 'zone';
const KEY_LOC = 'dalacom-netedit-loc';
async function api(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (j.ok === false) throw new Error(j.error?.message ?? 'Ошибка'); return j;
}
const KIND_RU: Record<string, [string, string]> = { site: ['Узел связи', 'Байланыс торабы'], pole: ['Опора', 'Тірек'], manhole: ['Колодец', 'Құдық'], closure: ['Муфта', 'Муфта'] };

export function NetEditPage({ lang, snap, header, go, id }: { lang: Lang; snap: Snap; header: H; go: (r: Route) => void; id?: string }) {
  const kk = lang === 'kk'; const tr = (ru: string, kz: string) => (kk ? kz : ru);
  const [loc, setLoc] = useState(() => localStorage.getItem(KEY_LOC) || localStorage.getItem('dalacom-net-terr') || '');
  const [lists, setLists] = useState<any>(null);
  const [view, setView] = useState<any>(null);
  const [tab, setTab] = useState<Tab>(() => (id?.startsWith('line:') ? 'line' : id?.startsWith('box:') ? 'box' : id?.startsWith('cable:') ? 'cable' : id?.startsWith('olt:') ? 'olt' : 'addr'));
  const [mode, setMode] = useState<Mode>(null);
  const [pt, setPt] = useState<[number, number] | null>(null);
  const [path, setPath] = useState<number[][]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [me, setMe] = useState<any>(null);
  useEffect(() => { fetch('/api/auth/me').then((r) => r.json()).then(setMe).catch(() => setMe(null)); }, []);
  const canEdit = ['admin', 'engineer'].includes(me?.user?.role_id ?? '');
  // ответ для другого пункта (пользователь уже переключился или только что создал новый) отбрасывается — иначе улицы и дома попадут не туда
  const locRef = useRef(loc); locRef.current = loc;
  const reload = useCallback(() => {
    const want = loc;
    api('GET', `/api/oss/net-edit/lists${want ? `?locality=${encodeURIComponent(want)}` : ''}`).then((j) => { if (locRef.current === want) setLists(j); }).catch((e) => setMsg({ ok: false, text: e.message }));
    if (want) api('GET', `/api/oss/atlas?territory=${encodeURIComponent(want)}`).then((j) => { if (locRef.current === want) setView(j); }).catch(() => setView(null)); else setView(null);
  }, [loc]);
  useEffect(() => { setLists((l: any) => (l ? { ...l, streets: [], addresses: [] } : l)); setView(null); }, [loc]);
  useEffect(() => { reload(); }, [reload, snap.version]);
  useEffect(() => { if (loc) localStorage.setItem(KEY_LOC, loc); }, [loc]);
  useEffect(() => { if (lists && !loc && lists.localities[0]) setLoc(lists.localities[0].id); }, [lists, loc]);
  const save = async (method: 'POST' | 'DELETE', url: string, body?: unknown, after?: (j: any) => void) => {
    setMsg(null);
    try { const j = await api(method, url, body); setMsg({ ok: true, text: j.message ?? tr('Сохранено', 'Сақталды') }); setPt(null); setPath([]); setMode(null); reload(); after?.(j); return j; }
    catch (e: any) { setMsg({ ok: false, text: e.message }); return null; }
  };
  const locObj = lists?.localities.find((l: any) => l.id === loc);
  const head = header(tr('Конструктор сети', 'Желі конструкторы'), tr('Населённый пункт, адреса и сеть — от OLT до абонентской линии. Все изменения — в журнале и шине событий.', 'Елді мекен, мекенжайлар және желі — OLT-ден абоненттік желіге дейін.'), (
    <span className="ne-head">
      <label className="no-terr"><Icon name="pin" /><select value={loc} onChange={(e) => setLoc(e.target.value)} aria-label={tr('Населённый пункт', 'Елді мекен')}>
        {!loc && <option value="">{tr('— выберите —', '— таңдаңыз —')}</option>}
        {(lists?.localities ?? []).map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      {loc && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => go({ page: 'atlas', id: `t:${loc}` })}><Icon name="map" />{tr('Открыть в атласе', 'Атласта ашу')}</button>}
    </span>));
  if (!lists) return <>{head}<div className="fd-sk fd-sk--sm"><i /><i /><i /></div></>;
  const TABS: Array<[Tab, string, string]> = [['addr', 'Адреса', 'Мекенжайлар'], ['olt', 'OLT и PON', 'OLT және PON'], ['route', 'Трасса', 'Трасса'], ['spl', 'Сплиттеры', 'Сплиттерлер'],
    ['box', 'ОРК', 'ОРК'], ['cable', 'Кабели и волокна', 'Кабельдер мен талшықтар'], ['line', 'Абонентские линии', 'Абоненттік желілер'], ['zone', 'Зоны покрытия', 'Қамту аймақтары']];
  const P = { lists, view, loc, kk, tr, pt, setPt, path, setPath, mode, setMode, save, canEdit, initial: id };
  return (
    <div className="ne">
      {head}
      {!canEdit && me && <p className="no-down" style={{ marginBottom: 12 }}><Icon name="lock" /><span><b>{tr('Только просмотр', 'Тек қарау')}</b><small>{tr('Заводить и править сеть может инженер сети или администратор.', 'Желіні желі инженері немесе әкімші өңдейді.')}</small></span></p>}
      <div className="ne-tabs" role="tablist">{TABS.map(([k, ru, kz]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setMode(null); setPt(null); setPath([]); setMsg(null); }}>{kk ? kz : ru}</button>)}</div>
      <div className="ne-work">
        <section className="ne-form" aria-label={tr('Форма', 'Пішін')}>
          {msg && <p className={msg.ok ? 'ne-ok' : 'fd-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
          {tab === 'addr' && <AddrTab {...P} locObj={locObj} setLoc={setLoc} />}
          {tab === 'olt' && <OltTab {...P} />}
          {tab === 'route' && <RouteTab {...P} />}
          {tab === 'spl' && <SplTab {...P} />}
          {tab === 'box' && <BoxTab {...P} />}
          {tab === 'cable' && <CableTab {...P} />}
          {tab === 'line' && <LineTab {...P} />}
          {tab === 'zone' && <ZoneTab {...P} />}
        </section>
        <PickMap view={view} lists={lists} locObj={locObj} mode={mode} pt={pt} path={path} kk={kk}
          onClick={(ll) => { if (mode === 'point') { setPt(ll); setMode(null); } else if (mode === 'path' || mode === 'polygon') setPath((p) => [...p, ll]); }} />
      </div>
    </div>
  );
}

type Props = { lists: any; view: any; loc: string; kk: boolean; tr: (ru: string, kz: string) => string; pt: [number, number] | null; setPt: (p: [number, number] | null) => void;
  path: number[][]; setPath: (p: number[][]) => void; mode: Mode; setMode: (m: Mode) => void; save: (m: 'POST' | 'DELETE', url: string, body?: unknown, after?: (j: any) => void) => Promise<any>; canEdit: boolean; initial?: string };

/* ───── поля ───── */
const F = ({ l, children, hint }: { l: string; children: ReactNode; hint?: string }) => <label className="ne-f"><span>{l}</span>{children}{hint && <small>{hint}</small>}</label>;
function PointField({ p }: { p: Props }) {
  return <div className="ne-pt"><span>{p.pt ? `${p.pt[0].toFixed(6)}, ${p.pt[1].toFixed(6)}` : p.tr('Точка не задана', 'Нүкте жоқ')}</span>
    <button type="button" className={`a-btn a-btn--ghost a-btn--sm ${p.mode === 'point' ? 'on' : ''}`} onClick={() => p.setMode(p.mode === 'point' ? null : 'point')}><Icon name="pin" />{p.mode === 'point' ? p.tr('Кликните на карте…', 'Картаны басыңыз…') : p.tr('Указать на карте', 'Картада көрсету')}</button></div>;
}
function PathField({ p, polygon }: { p: Props; polygon?: boolean }) {
  const m: Mode = polygon ? 'polygon' : 'path';
  return <div className="ne-pt"><span>{p.path.length ? `${p.path.length} ${p.tr('точ.', 'нүкте')}` : polygon ? p.tr('Вершины не заданы', 'Төбелер жоқ') : p.tr('Промежуточных точек нет — прямая между концами', 'Аралық нүкте жоқ — түзу')}</span>
    <button type="button" className={`a-btn a-btn--ghost a-btn--sm ${p.mode === m ? 'on' : ''}`} onClick={() => p.setMode(p.mode === m ? null : m)}><Icon name="route" />{p.mode === m ? p.tr('Готово', 'Дайын') : polygon ? p.tr('Рисовать зону', 'Аймақ салу') : p.tr('Рисовать трассу', 'Трасса салу')}</button>
    {p.path.length > 0 && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => p.setPath(p.path.slice(0, -1))}>{p.tr('Убрать точку', 'Нүктені алу')}</button>}</div>;
}
const Btn = ({ p, children, onClick }: { p: Props; children: ReactNode; onClick: () => void }) => <button type="button" className="a-btn a-btn--primary" disabled={!p.canEdit} onClick={onClick}>{children}</button>;
const List = ({ items, onPick, empty }: { items: Array<{ id: string; t: string; s?: string }>; onPick?: (id: string) => void; empty: string }) =>
  items.length ? <ul className="ne-list">{items.map((x) => <li key={x.id}><button type="button" onClick={() => onPick?.(x.id)} disabled={!onPick}><b>{x.t}</b>{x.s && <small>{x.s}</small>}</button></li>)}</ul> : <p className="at2-muted">{empty}</p>;

/* ───── 1. адреса ───── */
function AddrTab(p: Props & { locObj: any; setLoc: (id: string) => void }) {
  const { tr } = p;
  const [nl, setNl] = useState({ region_id: p.lists.regions[0]?.id ?? '', region_name: '', name: '', kind: 'село' });
  const [street, setStreet] = useState(''); const [b, setB] = useState({ street_id: '', number: '', entrances: 0, floors: 1, per_floor: 1, preinstalled: false });
  const [sb, setSb] = useState({ address_id: '', box_id: '' });
  return <>
    <h3>{tr('Новый населённый пункт', 'Жаңа елді мекен')}</h3>
    <div className="ne-g2">
      <F l={tr('Область', 'Облыс')}><select value={nl.region_id} onChange={(e) => setNl({ ...nl, region_id: e.target.value })}><option value="">{tr('— новая —', '— жаңа —')}</option>{p.lists.regions.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></F>
      {!nl.region_id && <F l={tr('Название новой области', 'Жаңа облыс атауы')}><input value={nl.region_name} onChange={(e) => setNl({ ...nl, region_name: e.target.value })} /></F>}
      <F l={tr('Название', 'Атауы')}><input value={nl.name} onChange={(e) => setNl({ ...nl, name: e.target.value })} placeholder={tr('например, Жаңажол', 'мысалы, Жаңажол')} /></F>
      <F l={tr('Тип', 'Түрі')}><select value={nl.kind} onChange={(e) => setNl({ ...nl, kind: e.target.value })}><option value="село">{tr('село', 'ауыл')}</option><option value="город">{tr('город', 'қала')}</option></select></F>
    </div>
    <PointField p={p} />
    <Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/locality', { ...nl, region_id: nl.region_id || undefined, lat: p.pt?.[0], lon: p.pt?.[1] }, (j) => p.setLoc(j.id))}>{tr('Добавить населённый пункт', 'Елді мекенді қосу')}</Btn>
    <p className="at2-muted">{tr('Уровня «район» в справочнике адресов пока нет — пункт привязывается к области.', 'Анықтамалықта «аудан» деңгейі әзірге жоқ.')}</p>
    {p.loc && <>
      <h3>{tr('Улица', 'Көше')} · {p.locObj?.name}</h3>
      <div className="ne-row"><input value={street} onChange={(e) => setStreet(e.target.value)} placeholder={tr('Название улицы', 'Көше атауы')} aria-label={tr('Название улицы', 'Көше атауы')} />
        <Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/street', { locality_id: p.loc, name: street }, () => setStreet(''))}>{tr('Добавить', 'Қосу')}</Btn></div>
      <h3>{tr('Дом', 'Үй')}</h3>
      <div className="ne-g2">
        <F l={tr('Улица', 'Көше')}><select value={b.street_id} onChange={(e) => setB({ ...b, street_id: e.target.value })}><option value="">—</option>{p.lists.streets.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></F>
        <F l={tr('Номер дома', 'Үй нөмірі')}><input value={b.number} onChange={(e) => setB({ ...b, number: e.target.value })} /></F>
        <F l={tr('Подъездов (0 — частный дом)', 'Кіреберіс (0 — жеке үй)')}><input inputMode="numeric" value={b.entrances} onChange={(e) => setB({ ...b, entrances: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></F>
        {b.entrances > 0 && <><F l={tr('Этажей', 'Қабат')}><input inputMode="numeric" value={b.floors} onChange={(e) => setB({ ...b, floors: Number(e.target.value.replace(/\D/g, '')) || 1 })} /></F>
          <F l={tr('Квартир на этаже', 'Қабаттағы пәтер')}><input inputMode="numeric" value={b.per_floor} onChange={(e) => setB({ ...b, per_floor: Number(e.target.value.replace(/\D/g, '')) || 1 })} /></F></>}
      </div>
      <label className="ne-chk"><input type="checkbox" checked={b.preinstalled} onChange={(e) => setB({ ...b, preinstalled: e.target.checked })} />{tr('ONT в каждой квартире (модель застройщика)', 'Әр пәтерде ONT (құрылыс салушы моделі)')}</label>
      <PointField p={p} />
      <Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/building', { ...b, lat: p.pt?.[0], lon: p.pt?.[1] }, () => setB({ ...b, number: '' }))}>{tr('Добавить дом', 'Үйді қосу')}</Btn>
      <h3>{tr('Обслуживающая ОРК адреса (результат обследования)', 'Мекенжайға қызмет көрсететін ОРК')}</h3>
      <div className="ne-g2">
        <F l={tr('Адрес', 'Мекенжай')}><select value={sb.address_id} onChange={(e) => setSb({ ...sb, address_id: e.target.value })}><option value="">—</option>{p.lists.addresses.map((a: any) => <option key={a.id} value={a.id}>{a.name}{a.serving_box_id ? ` · ${a.serving_box_id}` : ''}</option>)}</select></F>
        <F l="ОРК"><select value={sb.box_id} onChange={(e) => setSb({ ...sb, box_id: e.target.value })}><option value="">{tr('— снять —', '— алу —')}</option>{p.lists.boxes.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
      </div>
      <Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/serving-box', { address_id: sb.address_id, box_id: sb.box_id || null })}>{tr('Сохранить', 'Сақтау')}</Btn>
    </>}
  </>;
}

/* ───── 2. OLT и PON ───── */
function OltTab(p: Props) {
  const { tr } = p;
  const blank = { id: '', name: '', vendor: '', model: '', serial_no: '', site: '', pon_capacity: 16, pon_ports: 0 };
  const [o, setO] = useState<any>(() => { const i = p.initial?.startsWith('olt:') ? p.lists.olts.find((x: any) => x.id === p.initial!.slice(4)) : null; return i ? { ...blank, ...i } : blank; });
  const [pon, setPon] = useState({ id: '', slot: 1, number: 1, name: '' });
  const pick = (id: string) => { const x = p.lists.olts.find((y: any) => y.id === id); if (x) { setO({ ...blank, ...x }); if (x.lat != null) p.setPt([x.lat, x.lon]); } };
  const pons = p.lists.pons.filter((x: any) => x.olt_id === o.id);
  return <>
    <h3>{o.id ? `${tr('OLT', 'OLT')} ${o.name}` : tr('Новый OLT', 'Жаңа OLT')}</h3>
    <div className="ne-g2">
      <F l={tr('Название', 'Атауы')}><input value={o.name} onChange={(e) => setO({ ...o, name: e.target.value })} /></F>
      <F l={tr('Производитель', 'Өндіруші')}><input value={o.vendor ?? ''} onChange={(e) => setO({ ...o, vendor: e.target.value })} /></F>
      <F l={tr('Модель', 'Моделі')}><input value={o.model ?? ''} onChange={(e) => setO({ ...o, model: e.target.value })} /></F>
      <F l={tr('Серийный номер', 'Сериялық нөмір')}><input value={o.serial_no ?? ''} onChange={(e) => setO({ ...o, serial_no: e.target.value })} /></F>
      <F l={tr('Узел связи (место)', 'Байланыс торабы')}><input value={o.site ?? ''} onChange={(e) => setO({ ...o, site: e.target.value })} /></F>
      <F l={tr('Ёмкость, PON-портов', 'Сыйымдылық, PON')}><input inputMode="numeric" value={o.pon_capacity} onChange={(e) => setO({ ...o, pon_capacity: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></F>
      {!o.id && <F l={tr('Сразу завести PON-портов', 'Бірден PON-порт енгізу')}><input inputMode="numeric" value={o.pon_ports} onChange={(e) => setO({ ...o, pon_ports: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></F>}
    </div>
    <PointField p={p} />
    <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/olt', { ...o, id: o.id || undefined, lat: p.pt?.[0], lon: p.pt?.[1] }, (j) => setO({ ...o, id: j.id }))}>{tr('Сохранить OLT', 'OLT сақтау')}</Btn>
      {o.id && <button type="button" className="a-btn a-btn--ghost" onClick={() => { setO(blank); p.setPt(null); }}>{tr('Новый', 'Жаңа')}</button>}</div>
    {o.id && <>
      <h3>{tr('PON-порты', 'PON-порттар')} · {pons.length} / {o.pon_capacity}</h3>
      <List items={pons.map((x: any) => ({ id: x.id, t: x.name, s: `${tr('слот', 'слот')} ${x.slot} · ${tr('порт', 'порт')} ${x.number}` }))} onPick={(id) => { const x = pons.find((y: any) => y.id === id); setPon({ id: x.id, slot: x.slot, number: x.number, name: x.name }); }} empty={tr('PON-портов нет', 'PON-порт жоқ')} />
      <div className="ne-g3">
        <F l={tr('Слот', 'Слот')}><input inputMode="numeric" value={pon.slot} onChange={(e) => setPon({ ...pon, slot: Number(e.target.value.replace(/\D/g, '')) || 1 })} /></F>
        <F l={tr('Порт', 'Порт')}><input inputMode="numeric" value={pon.number} onChange={(e) => setPon({ ...pon, number: Number(e.target.value.replace(/\D/g, '')) || 1 })} /></F>
        <F l={tr('Название', 'Атауы')}><input value={pon.name} onChange={(e) => setPon({ ...pon, name: e.target.value })} placeholder="PON 0/1/1" /></F>
      </div>
      <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/pon', { ...pon, id: pon.id || undefined, olt_id: o.id }, () => setPon({ id: '', slot: pon.slot, number: pon.number + 1, name: '' }))}>{pon.id ? tr('Сохранить порт', 'Портты сақтау') : tr('Добавить PON-порт', 'PON-порт қосу')}</Btn>
        {pon.id && <button type="button" className="a-btn a-btn--ghost" onClick={() => setPon({ id: '', slot: 1, number: pons.length + 1, name: '' })}>{tr('Новый', 'Жаңа')}</button>}</div>
    </>}
    <h3>{tr('Все OLT', 'Барлық OLT')}</h3>
    <List items={p.lists.olts.map((x: any) => ({ id: x.id, t: x.name, s: [x.vendor, x.model, x.site].filter(Boolean).join(' · ') || tr('модель не указана', 'моделі жоқ') }))} onPick={pick} empty="—" />
  </>;
}

/* ───── 3. трасса: узлы связи, опоры, колодцы, муфты ───── */
function RouteTab(p: Props) {
  const { tr } = p;
  const blank = { id: '', kind: 'pole', name: '', parent_id: '', spec_id: '' };
  const [s, setS] = useState<any>(blank);
  const pick = (id: string) => { const x = p.lists.structures.find((y: any) => y.id === id); if (x) { setS({ ...blank, ...x, parent_id: x.parent_id ?? '' }); if (x.lat != null) p.setPt([x.lat, x.lon]); } };
  return <>
    <h3>{s.id ? s.name : tr('Новый объект трассы', 'Жаңа трасса нысаны')}</h3>
    <div className="ne-g2">
      <F l={tr('Тип', 'Түрі')}><select value={s.kind} disabled={!!s.id} onChange={(e) => setS({ ...s, kind: e.target.value })}>{Object.entries(KIND_RU).map(([k, v]) => <option key={k} value={k}>{p.kk ? v[1] : v[0]}</option>)}</select></F>
      <F l={tr('Номер / название', 'Нөмір / атауы')}><input value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} placeholder={s.kind === 'pole' ? 'Опора 1/001' : s.kind === 'closure' ? 'ОМСп №1' : ''} /></F>
      {s.kind === 'closure' && <><F l={tr('В колодце', 'Құдықта')}><select value={s.parent_id} onChange={(e) => setS({ ...s, parent_id: e.target.value })}><option value="">—</option>{p.lists.structures.filter((x: any) => x.kind === 'manhole').map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
        <F l={tr('Тип узла (каталог)', 'Торап түрі (каталог)')}><select value={s.spec_id ?? ''} onChange={(e) => setS({ ...s, spec_id: e.target.value })}><option value="">{tr('муфта без типа', 'түрсіз муфта')}</option><option value="OMSP">ОМСп</option><option value="OPSP">ОПСп</option></select></F></>}
    </div>
    <PointField p={p} />
    <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/structure', { ...s, id: s.id || undefined, parent_id: s.parent_id || null, spec_id: s.spec_id || null, locality_id: p.loc, lat: p.pt?.[0], lon: p.pt?.[1] }, (j) => setS({ ...s, id: j.id }))}>{tr('Сохранить', 'Сақтау')}</Btn>
      {s.id && <button type="button" className="a-btn a-btn--ghost" onClick={() => { setS({ ...blank, kind: s.kind }); p.setPt(null); }}>{tr('Новый', 'Жаңа')}</button>}</div>
    <h3>{tr('Объекты трассы пункта', 'Трасса нысандары')}</h3>
    <List items={p.lists.structures.map((x: any) => ({ id: x.id, t: x.name, s: `${(KIND_RU[x.kind] ?? [x.kind, x.kind])[p.kk ? 1 : 0]}${x.lat == null ? ` · ${tr('нет точки', 'нүкте жоқ')}` : ''}` }))} onPick={pick} empty={tr('Пока пусто', 'Әзірге бос')} />
  </>;
}

/* ───── 4. сплиттеры ───── */
function SplTab(p: Props) {
  const { tr } = p;
  const blank = { id: '', name: '', ratio: '1x8', olt_port_id: '', parent_splitter_id: '', parent_output: '', closure_id: '', location: '' };
  const [s, setS] = useState<any>(blank);
  return <>
    <h3>{s.id ? s.name : tr('Новый сплиттер', 'Жаңа сплиттер')}</h3>
    <div className="ne-g2">
      <F l={tr('Название', 'Атауы')}><input value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></F>
      <F l={tr('Деление', 'Бөлу')}><select value={s.ratio} onChange={(e) => setS({ ...s, ratio: e.target.value })}>{[2, 4, 8, 16, 32, 64].map((n) => <option key={n} value={`1x${n}`}>1×{n}</option>)}</select></F>
      <F l={tr('PON-порт', 'PON-порт')}><select value={s.olt_port_id} onChange={(e) => setS({ ...s, olt_port_id: e.target.value })}><option value="">—</option>{p.lists.pons.map((x: any) => <option key={x.id} value={x.id}>{p.lists.olts.find((o: any) => o.id === x.olt_id)?.name} · {x.name}</option>)}</select></F>
      <F l={tr('Питается от сплиттера (каскад)', 'Сплиттерден қоректенеді')}><select value={s.parent_splitter_id} onChange={(e) => setS({ ...s, parent_splitter_id: e.target.value })}><option value="">{tr('прямо от PON-порта', 'тікелей PON-порттан')}</option>{p.lists.splitters.filter((x: any) => x.id !== s.id).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
      {s.parent_splitter_id && <F l={tr('Выход вышестоящего', 'Жоғарғы шығыс')}><input inputMode="numeric" value={s.parent_output} onChange={(e) => setS({ ...s, parent_output: e.target.value.replace(/\D/g, '') })} /></F>}
      <F l={tr('В муфте', 'Муфтада')}><select value={s.closure_id} onChange={(e) => setS({ ...s, closure_id: e.target.value })}><option value="">{tr('нет (в ОРК / щите)', 'жоқ (ОРК / қалқанда)')}</option>{p.lists.structures.filter((x: any) => x.kind === 'closure').map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
      <F l={tr('Место', 'Орны')}><input value={s.location ?? ''} onChange={(e) => setS({ ...s, location: e.target.value })} /></F>
    </div>
    <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/splitter', { ...s, id: s.id || undefined, parent_splitter_id: s.parent_splitter_id || null, parent_output: s.parent_output ? Number(s.parent_output) : null, closure_id: s.closure_id || null }, (j) => setS({ ...s, id: j.id }))}>{tr('Сохранить', 'Сақтау')}</Btn>
      {s.id && <button type="button" className="a-btn a-btn--ghost" onClick={() => setS(blank)}>{tr('Новый', 'Жаңа')}</button>}</div>
    <h3>{tr('Сплиттеры', 'Сплиттерлер')}</h3>
    <List items={p.lists.splitters.map((x: any) => ({ id: x.id, t: x.name, s: `${x.ratio || '—'} · ${x.olt_port_id}${x.parent_splitter_id ? ` ← ${x.parent_splitter_id}` : ''}` }))}
      onPick={(id) => { const x = p.lists.splitters.find((y: any) => y.id === id); setS({ ...blank, ...x, parent_splitter_id: x.parent_splitter_id ?? '', parent_output: x.parent_output ?? '', closure_id: x.closure_id ?? '', location: x.location ?? '' }); }} empty="—" />
  </>;
}

/* ───── 5. ОРК и порты ───── */
function BoxTab(p: Props) {
  const { tr } = p;
  const blank = { id: '', name: '', capacity: 8, spec_id: '', splitter_id: '', location: '' };
  const [b, setB] = useState<any>(blank); const [ports, setPorts] = useState<any[]>([]);
  const loadPorts = (id: string) => api('GET', `/api/oss/atlas/object/box/${encodeURIComponent(id)}`).then((j) => setPorts(j.object.ports)).catch(() => setPorts([]));
  const pick = (id: string) => { const x = p.lists.boxes.find((y: any) => y.id === id); if (x) { setB({ ...blank, ...x, splitter_id: x.splitter_id ?? '', location: x.location ?? '' }); if (x.lat != null) p.setPt([x.lat, x.lon]); loadPorts(x.id); } };
  useEffect(() => { if (p.initial?.startsWith('box:')) pick(p.initial.slice(4)); }, []);
  return <>
    <h3>{b.id ? b.name : tr('Новая ОРК', 'Жаңа ОРК')}</h3>
    <div className="ne-g2">
      <F l={tr('Номер / название', 'Нөмір / атауы')}><input value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} /></F>
      <F l={tr('Портов', 'Порт')}><input inputMode="numeric" value={b.capacity} onChange={(e) => setB({ ...b, capacity: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></F>
      <F l={tr('Тип (каталог)', 'Түрі (каталог)')}><select value={b.spec_id ?? ''} onChange={(e) => setB({ ...b, spec_id: e.target.value })}><option value="">{tr('по сплиттеру', 'сплиттер бойынша')}</option>{p.lists.box_specs.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
      <F l={tr('Сплиттер в ОРК', 'ОРК-дағы сплиттер')}><select value={b.splitter_id} onChange={(e) => setB({ ...b, splitter_id: e.target.value })}><option value="">{tr('нет (прямое волокно)', 'жоқ (тікелей талшық)')}</option>{p.lists.splitters.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
      <F l={tr('Место установки', 'Орнату орны')} hint={tr('для опоры: «опора 1/001» — по этой записи ОРК привязывается к трассе', '«тірек 1/001» — трассаға байланыстыру')}><input value={b.location ?? ''} onChange={(e) => setB({ ...b, location: e.target.value })} /></F>
    </div>
    <PointField p={p} />
    <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/box', { ...b, id: b.id || undefined, splitter_id: b.splitter_id || null, spec_id: b.spec_id || undefined, lat: p.pt?.[0], lon: p.pt?.[1] }, (j) => { setB({ ...b, id: j.id }); loadPorts(j.id); })}>{tr('Сохранить ОРК', 'ОРК сақтау')}</Btn>
      {b.id && <button type="button" className="a-btn a-btn--ghost" onClick={() => { setB(blank); setPorts([]); p.setPt(null); }}>{tr('Новая', 'Жаңа')}</button>}</div>
    {b.id && ports.length > 0 && <>
      <h3>{tr('Физические порты', 'Физикалық порттар')}</h3>
      <p className="at2-muted">{tr('Неисправность и заведение в линию — здесь; занятость меняется только заказами.', 'Ақау мен желіге қосу — осында; бос емес — тек тапсырыс арқылы.')}</p>
      <ul className="ne-ports">{ports.map((x: any) => <li key={x.id}><b>{x.number}</b><span>{x.cls_label}</span>
        <label><input type="checkbox" checked={x.cls === 'faulty'} disabled={!p.canEdit} onChange={(e) => p.save('POST', '/api/oss/net-edit/port', { id: x.id, condition: e.target.checked ? 'faulty' : 'ok' }, () => loadPorts(b.id))} />{tr('неиспр.', 'ақаулы')}</label>
        <label><input type="checkbox" checked={x.splitter_output != null} disabled={!p.canEdit} onChange={(e) => p.save('POST', '/api/oss/net-edit/port', { id: x.id, splitter_output: e.target.checked ? x.number : null }, () => loadPorts(b.id))} />{tr('в линии', 'желіде')}</label></li>)}</ul>
    </>}
    <h3>{tr('ОРК', 'ОРК')}</h3>
    <List items={p.lists.boxes.map((x: any) => ({ id: x.id, t: x.name, s: `${x.capacity} ${tr('порт.', 'порт')}${x.splitter_id ? ` · ${x.splitter_id}` : ''}${x.lat == null ? ` · ${tr('нет точки', 'нүкте жоқ')}` : ''}` }))} onPick={pick} empty="—" />
  </>;
}

/* ───── 6. кабели и волокна ───── */
function CableTab(p: Props) {
  const { tr } = p;
  const blank = { id: '', cable_name: '', fibers: 8, from_id: '', to_id: '', length_m: '', note: '' };
  const [c, setC] = useState<any>(() => { const i = p.initial?.startsWith('cable:') ? p.lists.cables.find((x: any) => x.id === p.initial!.slice(6)) : null; return i ? { ...blank, ...i, length_m: i.length_m ?? '' } : blank; });
  const [fb, setFb] = useState<any>(null);
  const ends = [...p.lists.structures.map((x: any) => ({ id: x.id, n: `${(KIND_RU[x.kind] ?? [x.kind])[0]}: ${x.name}` })), ...p.lists.boxes.map((x: any) => ({ id: x.id, n: `ОРК: ${x.name}` }))];
  const loadFb = (name: string) => api('GET', `/api/oss/net-edit/fibers/${encodeURIComponent(name)}`).then(setFb).catch(() => setFb(null));
  useEffect(() => { if (c.id && c.cable_name) loadFb(c.cable_name); else setFb(null); }, [c.id]);
  return <>
    <h3>{c.id ? `${tr('Участок', 'Учаске')} ${c.id}` : tr('Новый участок кабеля', 'Жаңа кабель учаскесі')}</h3>
    <div className="ne-g2">
      <F l={tr('Марка / название кабеля', 'Кабель маркасы / атауы')} hint={tr('участки одного кабеля — с одинаковым названием', 'бір кабель учаскелері — бірдей атаумен')}><input value={c.cable_name} onChange={(e) => setC({ ...c, cable_name: e.target.value })} placeholder="PON50/05 ОК24" /></F>
      <F l={tr('Волокон', 'Талшық')}><input inputMode="numeric" value={c.fibers} onChange={(e) => setC({ ...c, fibers: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></F>
      <F l={tr('Начало участка', 'Учаске басы')}><select value={c.from_id} onChange={(e) => setC({ ...c, from_id: e.target.value })}><option value="">—</option>{ends.map((x) => <option key={x.id} value={x.id}>{x.n}</option>)}</select></F>
      <F l={tr('Конец участка', 'Учаске соңы')}><select value={c.to_id} onChange={(e) => setC({ ...c, to_id: e.target.value })}><option value="">—</option>{ends.map((x) => <option key={x.id} value={x.id}>{x.n}</option>)}</select></F>
      <F l={tr('Длина по исполнительной, м', 'Ұзындығы, м')} hint={tr('пусто — не подписана', 'бос — жоқ')}><input inputMode="decimal" value={c.length_m} onChange={(e) => setC({ ...c, length_m: e.target.value.replace(/[^\d.]/g, '') })} /></F>
      <F l={tr('Примечание', 'Ескерту')}><input value={c.note ?? ''} onChange={(e) => setC({ ...c, note: e.target.value })} /></F>
    </div>
    <PathField p={p} />
    <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/cable', { ...c, id: c.id || undefined, length_m: c.length_m === '' ? null : Number(c.length_m), path: p.path, locality_id: p.loc }, (j) => setC({ ...c, id: j.id }))}>{tr('Сохранить участок', 'Учаскені сақтау')}</Btn>
      {c.id && <><button type="button" className="a-btn a-btn--ghost" onClick={() => setC(blank)}>{tr('Новый', 'Жаңа')}</button>
        <button type="button" className="a-btn a-btn--ghost ne-del" disabled={!p.canEdit} onClick={() => { if (confirm(tr('Удалить участок кабеля?', 'Учаскені жою?'))) p.save('DELETE', `/api/oss/net-edit/cable/${encodeURIComponent(c.id)}`, undefined, () => setC(blank)); }}>{tr('Удалить', 'Жою')}</button></>}</div>
    {fb && fb.fibers > 0 && <>
      <h3>{tr('Волокна кабеля', 'Кабель талшықтары')} {fb.cable} · {fb.fibers}</h3>
      <p className="at2-muted">{tr('Учтено', 'Есепте')} {fb.recorded}: {tr('занято', 'бос емес')} {fb.used}, {tr('свободно', 'бос')} {fb.free}, {tr('резерв', 'резерв')} {fb.reserved}, {tr('повреждено', 'зақым')} {fb.damaged}</p>
      <ul className="ne-fibers">{fb.list.map((f: any) => <li key={f.fiber}><b>{f.fiber}</b>
        <select value={f.state ?? ''} disabled={!p.canEdit} onChange={(e) => p.save('POST', '/api/oss/net-edit/fibers', { cable: fb.cable, items: [{ fiber: f.fiber, state: e.target.value || null, purpose: f.purpose }] }, () => loadFb(fb.cable))} aria-label={`${tr('Волокно', 'Талшық')} ${f.fiber}`}>
          <option value="">{tr('не учтено', 'есепте жоқ')}</option>{p.lists.fiber_states.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></li>)}</ul>
    </>}
    <h3>{tr('Участки кабеля пункта', 'Кабель учаскелері')}</h3>
    <List items={p.lists.cables.map((x: any) => ({ id: x.id, t: x.cable_name, s: `${x.from_id} → ${x.to_id} · ОК-${x.fibers}${x.length_m != null ? ` · ${x.length_m} м` : ''}` }))} onPick={(id) => { const x = p.lists.cables.find((y: any) => y.id === id); setC({ ...blank, ...x, length_m: x.length_m ?? '' }); }} empty={tr('Пока пусто', 'Әзірге бос')} />
  </>;
}

/* ───── 7. абонентские линии ───── */
function LineTab(p: Props) {
  const { tr } = p;
  const [box, setBox] = useState(''); const [ports, setPorts] = useState<any[]>([]); const [port, setPort] = useState(''); const [len, setLen] = useState(''); const [note, setNote] = useState('');
  const loadPorts = (id: string) => api('GET', `/api/oss/atlas/object/box/${encodeURIComponent(id)}`).then((j) => setPorts(j.object.ports.filter((x: any) => x.ont_serial || x.order_id))).catch(() => setPorts([]));
  useEffect(() => { if (p.initial?.startsWith('line:')) { const pid = p.initial.slice(5); const bid = pid.replace(/-P\d+$/, ''); setBox(bid); loadPorts(bid); setPort(pid); } }, []);
  const cur = p.view?.lines?.find((l: any) => l.port_id === port);
  return <>
    <h3>{tr('Абонентская линия ОРК → дом', 'Абоненттік желі ОРК → үй')}</h3>
    <p className="at2-muted">{tr('Линия появляется автоматически при подтверждении монтажа; длина — по расходу дроп-кабеля в наряде. Здесь записывается фактический маршрут и длина.', 'Желі монтаж расталғанда автоматты пайда болады; ұзындығы — нарядтағы дроп-кабель шығыны бойынша.')}</p>
    <div className="ne-g2">
      <F l="ОРК"><select value={box} onChange={(e) => { setBox(e.target.value); setPort(''); loadPorts(e.target.value); }}><option value="">—</option>{p.lists.boxes.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></F>
      <F l={tr('Порт (с ONT или заказом)', 'Порт (ONT немесе тапсырыспен)')}><select value={port} onChange={(e) => setPort(e.target.value)}><option value="">—</option>{ports.map((x: any) => <option key={x.id} value={x.id}>{x.number} · {x.place ?? x.ont_serial ?? x.order_id}</option>)}</select></F>
      <F l={tr('Фактическая длина, м', 'Нақты ұзындық, м')}><input inputMode="decimal" value={len} onChange={(e) => setLen(e.target.value.replace(/[^\d.]/g, ''))} placeholder={cur?.length_m != null ? String(cur.length_m) : ''} /></F>
      <F l={tr('Примечание', 'Ескерту')}><input value={note} onChange={(e) => setNote(e.target.value)} /></F>
    </div>
    {port && <p className="at2-muted">{cur ? `${tr('В учёте', 'Есепте')}: ${cur.length_m != null ? `${cur.length_m} м` : tr('длина не указана', 'ұзындық жоқ')}, ${cur.logical ? tr('маршрут не записан', 'бағыт жоқ') : tr('маршрут записан', 'бағыт жазылған')} (${cur.source === 'install' ? tr('по монтажу', 'монтаж бойынша') : tr('вручную', 'қолмен')})` : tr('Линии в учёте нет — будет создана', 'Желі жоқ — жасалады')}</p>}
    <PathField p={p} />
    <Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/line', { port_id: port, length_m: len === '' ? null : Number(len), path: p.path.length >= 2 ? p.path : null, note: note || null })}>{tr('Сохранить линию', 'Желіні сақтау')}</Btn>
    <h3>{tr('Линии пункта', 'Желілер')}</h3>
    <List items={(p.view?.lines ?? []).map((l: any) => ({ id: l.port_id, t: l.port_id, s: `${l.length_m != null ? `${l.length_m} м` : tr('без длины', 'ұзындықсыз')} · ${l.logical ? tr('логическая связь', 'логикалық байланыс') : tr('маршрут', 'бағыт')}` }))}
      onPick={(pid) => { const bid = pid.replace(/-P\d+$/, ''); setBox(bid); loadPorts(bid); setPort(pid); }} empty={tr('Линий пока нет — появятся после монтажа', 'Әзірге жоқ — монтаждан кейін пайда болады')} />
  </>;
}

/* ───── 8. зоны покрытия ───── */
function ZoneTab(p: Props) {
  const { tr } = p;
  const [z, setZ] = useState({ id: '', name: '', note: '' });
  const zones = p.lists.zones.filter((x: any) => x.locality_id === p.loc);
  return <>
    <h3>{z.id ? z.name : tr('Новая зона покрытия', 'Жаңа қамту аймағы')}</h3>
    <div className="ne-g2"><F l={tr('Название', 'Атауы')}><input value={z.name} onChange={(e) => setZ({ ...z, name: e.target.value })} /></F><F l={tr('Примечание', 'Ескерту')}><input value={z.note} onChange={(e) => setZ({ ...z, note: e.target.value })} /></F></div>
    <PathField p={p} polygon />
    <div className="ne-row"><Btn p={p} onClick={() => p.save('POST', '/api/oss/net-edit/zone', { ...z, id: z.id || undefined, locality_id: p.loc, polygon: p.path }, () => setZ({ id: '', name: '', note: '' }))}>{tr('Сохранить зону', 'Аймақты сақтау')}</Btn></div>
    <h3>{tr('Зоны пункта', 'Аймақтар')}</h3>
    <ul className="ne-list">{zones.length ? zones.map((x: any) => <li key={x.id}><button type="button" onClick={() => { setZ({ id: x.id, name: x.name, note: '' }); p.setPath(JSON.parse(x.geometry).map(([lo, la]: number[]) => [la, lo])); }}><b>{x.name}</b></button>
      <button type="button" className="a-btn a-btn--ghost a-btn--sm ne-del" disabled={!p.canEdit} onClick={() => p.save('DELETE', `/api/oss/net-edit/zone/${encodeURIComponent(x.id)}`)}>{tr('Удалить', 'Жою')}</button></li>) : <li className="at2-muted">{tr('Зон нет', 'Аймақ жоқ')}</li>}</ul>
  </>;
}

/* ───── карта выбора: объекты пункта + черновик (точка, трасса, зона) ───── */
function PickMap({ view, lists, locObj, mode, pt, path, kk, onClick }: { view: any; lists: any; locObj: any; mode: Mode; pt: [number, number] | null; path: number[][]; kk: boolean; onClick: (ll: [number, number]) => void }) {
  const el = useRef<HTMLDivElement>(null); const map = useRef<L.Map | null>(null); const base = useRef<L.LayerGroup | null>(null); const draft = useRef<L.LayerGroup | null>(null);
  const clickRef = useRef(onClick); clickRef.current = onClick;
  const modeRef = useRef(mode); modeRef.current = mode;
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true }).setView([50.7424, 70.8451], 15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© участники OpenStreetMap', className: 'at2-tiles' }).addTo(m);
    base.current = L.layerGroup().addTo(m); draft.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => { if (modeRef.current) clickRef.current([Math.round(e.latlng.lat * 1e6) / 1e6, Math.round(e.latlng.lng * 1e6) / 1e6]); });
    map.current = m; (window as any).__dlNetEdit = m;
    return () => { m.remove(); map.current = null; };
  }, []);
  useEffect(() => { el.current?.classList.toggle('is-pick', !!mode); }, [mode]);
  const fitted = useRef('');
  useEffect(() => {
    const g = base.current, m = map.current; if (!g || !m) return; g.clearLayers();
    // в режиме выбора клик по существующему объекту ставит точку в его координаты (узел связи рядом с OLT, муфта в колодце)
    const snapTo = (layer: L.Layer, lat: number, lon: number) => { layer.on('click', (e: L.LeafletMouseEvent) => { if (modeRef.current) { L.DomEvent.stopPropagation(e); clickRef.current([lat, lon]); } }); return layer; };
    const pts: Array<[number, number]> = [];
    for (const c of view?.cables ?? []) { if (c.simulated) continue; g.addLayer(L.polyline(c.path, { color: c.kind === 'trunk' ? '#3F23A8' : '#7B5CE6', weight: 2.5, opacity: 0.85 }).bindTooltip(c.name, { sticky: true })); }
    for (const z of view?.zones ?? []) g.addLayer(L.polygon(z.path, { color: '#6745D3', weight: 1, fillOpacity: 0.06 }).bindTooltip(z.name));
    for (const l of view?.lines ?? []) g.addLayer(L.polyline(l.path, { color: '#2563EB', weight: 1.5, dashArray: l.logical ? '2 5' : undefined }));
    for (const s of lists.structures) if (s.lat != null) { pts.push([s.lat, s.lon]); g.addLayer(snapTo(L.circleMarker([s.lat, s.lon], { radius: s.kind === 'closure' ? 7 : 4, color: s.kind === 'closure' ? '#6745D3' : '#fff', weight: 2, fillColor: s.kind === 'pole' ? '#374151' : '#fff', fillOpacity: 1 }).bindTooltip(s.name), s.lat, s.lon)); }
    for (const b of lists.boxes) if (b.lat != null && (!view || view.boxes.some((x: any) => x.id === b.id))) { pts.push([b.lat, b.lon]); g.addLayer(snapTo(L.marker([b.lat, b.lon], { icon: L.divIcon({ className: '', iconSize: [16, 16], iconAnchor: [8, 8], html: '<span class="at2-mk at2-mk--box"></span>' }) }).bindTooltip(b.name), b.lat, b.lon)); }
    for (const o of lists.olts) if (o.lat != null) g.addLayer(snapTo(L.marker([o.lat, o.lon], { icon: L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [10, 10], html: '<span class="at2-mk at2-mk--olt"></span>' }) }).bindTooltip(o.name), o.lat, o.lon));
    for (const b of view?.buildings ?? []) if (b.lat != null) { pts.push([b.lat, b.lon]); g.addLayer(snapTo(L.circleMarker([b.lat, b.lon], { radius: b.mdu ? 6 : 3.5, color: '#fff', weight: 1, fillColor: '#9CA3AF', fillOpacity: 1 }).bindTooltip(b.name), b.lat, b.lon)); }
    const key = locObj?.id ?? '';
    if (fitted.current !== key) {
      fitted.current = key;
      if (pts.length) m.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 17 }); else if (locObj?.lat != null) m.setView([locObj.lat, locObj.lon], 15);
    }
  }, [view, lists, locObj]);
  useEffect(() => {
    const g = draft.current; if (!g) return; g.clearLayers();
    if (pt) g.addLayer(L.marker(pt, { icon: L.divIcon({ className: '', iconSize: [30, 30], iconAnchor: [15, 15], html: '<span class="mk mk--pending">+</span>' }) }));
    if (path.length) { g.addLayer(mode === 'polygon' || (path.length > 2 && !mode && false) ? L.polygon(path as any, { color: '#EA7A0C', weight: 2, fillOpacity: 0.1 }) : L.polyline(path as any, { color: '#EA7A0C', weight: 3, dashArray: '6 4' })); for (const q of path) g.addLayer(L.circleMarker(q as any, { radius: 4, color: '#EA7A0C', fillColor: '#fff', fillOpacity: 1, weight: 2 })); }
  }, [pt, path, mode]);
  return <div className="ne-map"><div ref={el} className="ne-map__c" />
    {mode && <div className="ne-hint">{mode === 'point' ? (kk ? 'Картаны басып, нүктені қойыңыз' : 'Кликните на карте, чтобы поставить точку') : mode === 'polygon' ? (kk ? 'Аймақ төбелерін басыңыз' : 'Кликайте вершины зоны') : (kk ? 'Трасса нүктелерін басыңыз' : 'Кликайте точки трассы по порядку')}</div>}</div>;
}
