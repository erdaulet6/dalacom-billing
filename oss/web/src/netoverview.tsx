/**
 * «Сеть → Обзор» (15.12): технический дашборд OSS для инженера сети. Показатели — агрегат модулей (src/core/netoverview.ts):
 * техучёт (порты, ОРК, инфраструктура), проверка техвозможности TMF645, «Аварии» TMF656/TMF642, ACS/TR-069, ServiceTest TMF653, заказы и WFM.
 * Своих данных не хранит. Обновляется по событиям шины (snap.version) и раз в 30 секунд; при сбое показывает последние данные с пометкой.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons.tsx';
import type { Lang } from './i18n.ts';
import type { Route, Snap } from './useLive.ts';
import { post } from './wfm.tsx';
import { canSee } from './screens.ts';
import './netoverview.css';

type H = (title: string, sub: ReactNode, right?: ReactNode) => ReactNode;
type Tone = 'ok' | 'info' | 'warn' | 'bad' | 'none';

const RU = {
  title: 'Обзор сети', updated: 'Обновлено', refresh: 'Обновить данные', atlas: 'Открыть атлас', terr: 'Территория',
  freePorts: 'Свободные порты ОРК', of: 'из', busy: 'Занято', reserved: 'резерв', load: 'загрузка', noData: 'Нет данных',
  physical: 'Физически', commissioned: 'в эксплуатации', unavailable: 'недоступно',
  openFaults: 'Открытые аварии', degraded: 'Услуги с ухудшением связи', tests: 'Тесты вне нормы', testsSub: 'по последней проверке услуги',
  faultsQ: 'Аварии и качество связи', active: 'Активные', mass: 'Массовые', overdue: 'Просрочены', affected: 'Затронуто абонентов',
  lowRx: 'ONT с низким сигналом', offline: 'ONT вне сети', noFaults: 'Активных аварий нет', openFault: 'Открыть аварию',
  overdueBy: 'Просрочено на', left: 'Осталось', subs: 'абон.', causes: 'Аварии по причинам', optics: 'Оптическая линия', equipment: 'Оборудование', power: 'Электропитание', other: 'Другие причины',
  pMonth: 'текущий месяц', p7: '7 дней', p30: '30 дней', p90: '90 дней',
  cov: 'Покрытие и инфраструктура', covAddr: 'Покрытие адресов', confirmed: 'Техвозможность подтверждена', noCap: 'Нет свободной ёмкости', survey: 'Требуют обследования',
  mdu: 'Дома застройщика', mduLines: (b: number, u: number, l: number, f: number) => `${b} дома · ${u} квартир · линий ${l}, без абонента ${f}`,
  olt: 'OLT', pon: 'PON-порты', boxes: 'ОРК', splitters: 'Сплиттеры', poles: 'Опоры', manholes: 'Колодцы', closures: 'Муфты', cable: 'Кабель, км',
  orkLoad: 'Загруженность ОРК', allOrk: 'Все ОРК', orkName: 'ОРК', addr: 'Адрес', total: 'Всего', occ: 'Занято', res: 'Резерв', free: 'Свободно', unav: 'Недоступно', pct: 'Загрузка', state: 'Состояние',
  expand: 'проверить расширение', onMap: 'Показать на карте', inAcc: 'Открыть в техучёте', ports: 'Порты',
  ont: 'Состояние ONT', ontTotal: 'Установлено в сети', withSvc: 'С активной услугой', withoutSvc: 'Без активной услуги', ready: 'Готовы к самостоятельному подключению',
  ontDsc: 'С расхождением учёта', dismantle: 'ожидают демонтажа', overlap: 'Группы ниже пересекаются и не складываются.',
  checks: 'Требует проверки', noChecks: 'Расхождений учёта нет', action: 'Что сделать', unit: 'Кто', open: 'Открыть',
  orders: 'Заказы на подключение', inWork: 'В работе', failHeld: 'Ошибка или приостановка', jeop: 'Риск нарушения срока', toOrders: 'К заказам',
  down: 'Данные сети временно недоступны', last: 'Последнее обновление', retry: 'Повторить', stale: 'Показаны сохранённые данные — они могут быть устаревшими.',
  settings: 'Пороги загрузки', warnPct: '«Мало свободных портов» — загрузка от', proposal: 'предложение', save: 'Сохранить', cancel: 'Отмена', close: 'Закрыть',
  testsT: 'Тесты услуг вне нормы', testsNone: 'Нарушений нет', metric: 'Показатель', value: 'Значение', norm: 'Норма', order: 'Заказ',
  filter: 'Показать', fAll: 'Все', fFree: 'Есть свободные', fLow: 'Мало или нет свободных', fCheck: 'Требуют проверки',
};
const KK: typeof RU = {
  title: 'Желіге шолу', updated: 'Жаңартылды', refresh: 'Деректерді жаңарту', atlas: 'Атласты ашу', terr: 'Аумақ',
  freePorts: 'ОРК бос порттары', of: '/', busy: 'Бос емес', reserved: 'брондалған', load: 'жүктеме', noData: 'Дерек жоқ',
  physical: 'Физикалық', commissioned: 'пайдалануда', unavailable: 'қолжетімсіз',
  openFaults: 'Ашық апаттар', degraded: 'Байланысы нашарлаған қызметтер', tests: 'Нормадан тыс тесттер', testsSub: 'қызметтің соңғы тексеруі бойынша',
  faultsQ: 'Апаттар және байланыс сапасы', active: 'Белсенді', mass: 'Жаппай', overdue: 'Мерзімі өткен', affected: 'Әсер еткен абоненттер',
  lowRx: 'Сигналы төмен ONT', offline: 'Желіден тыс ONT', noFaults: 'Белсенді апат жоқ', openFault: 'Апатты ашу',
  overdueBy: 'Мерзімі өтті', left: 'Қалды', subs: 'абон.', causes: 'Себептері бойынша апаттар', optics: 'Оптикалық желі', equipment: 'Жабдық', power: 'Электр қуаты', other: 'Басқа себептер',
  pMonth: 'ағымдағы ай', p7: '7 күн', p30: '30 күн', p90: '90 күн',
  cov: 'Қамту және инфрақұрылым', covAddr: 'Мекенжайларды қамту', confirmed: 'Техмүмкіндік расталған', noCap: 'Бос сыйымдылық жоқ', survey: 'Тексеруді қажет етеді',
  mdu: 'Құрылыс салушы үйлері', mduLines: (b: number, u: number, l: number, f: number) => `${b} үй · ${u} пәтер · желілер ${l}, абонентсіз ${f}`,
  olt: 'OLT', pon: 'PON-порттар', boxes: 'ОРК', splitters: 'Сплиттерлер', poles: 'Тіректер', manholes: 'Құдықтар', closures: 'Муфталар', cable: 'Кабель, км',
  orkLoad: 'ОРК жүктемесі', allOrk: 'Барлық ОРК', orkName: 'ОРК', addr: 'Мекенжай', total: 'Барлығы', occ: 'Бос емес', res: 'Бронь', free: 'Бос', unav: 'Қолжетімсіз', pct: 'Жүктеме', state: 'Күйі',
  expand: 'кеңейтуді тексеру', onMap: 'Картада көрсету', inAcc: 'Техесепте ашу', ports: 'Порттар',
  ont: 'ONT күйі', ontTotal: 'Желіде орнатылған', withSvc: 'Белсенді қызметпен', withoutSvc: 'Белсенді қызметсіз', ready: 'Өз бетінше қосылуға дайын',
  ontDsc: 'Есеп сәйкессіздігімен', dismantle: 'бөлшектеуді күтеді', overlap: 'Төмендегі топтар қиылысады және қосылмайды.',
  checks: 'Тексеруді қажет етеді', noChecks: 'Есеп сәйкессіздігі жоқ', action: 'Не істеу керек', unit: 'Кім', open: 'Ашу',
  orders: 'Қосылуға тапсырыстар', inWork: 'Жұмыста', failHeld: 'Қате немесе тоқтатылған', jeop: 'Мерзім бұзылу қаупі', toOrders: 'Тапсырыстарға',
  down: 'Желі деректері уақытша қолжетімсіз', last: 'Соңғы жаңарту', retry: 'Қайталау', stale: 'Сақталған деректер көрсетілген — олар ескірген болуы мүмкін.',
  settings: 'Жүктеме шектері', warnPct: '«Бос порт аз» — жүктеме бастап', proposal: 'ұсыныс', save: 'Сақтау', cancel: 'Болдырмау', close: 'Жабу',
  testsT: 'Нормадан тыс қызмет тесттері', testsNone: 'Бұзушылық жоқ', metric: 'Көрсеткіш', value: 'Мәні', norm: 'Норма', order: 'Тапсырыс',
  filter: 'Көрсету', fAll: 'Барлығы', fFree: 'Бос барлары', fLow: 'Аз немесе жоқ', fCheck: 'Тексеруді қажет етеді',
};
const STATE_KK: Record<string, string> = { ok: 'Бос порттар бар', low: 'Бос порт аз', none: 'Бос порт жоқ', check: 'Тексеру қажет', not_commissioned: 'Пайдалануға енгізілмеген' };
const STATE_TONE: Record<string, Tone> = { ok: 'ok', low: 'warn', none: 'bad', check: 'info', not_commissioned: 'none' };

/** внутри консоли портала переходы в соседние разделы — страницей консоли (меню подсвечивает раздел) */
const EMBED = typeof window !== 'undefined' && (/[?&]embed=1/.test(location.search) || window.top !== window);
const CONSOLE: Partial<Record<Route['page'], string>> = { faults: 'oss-faults', network: 'oss-network', orders: 'oss-orders', uploads: 'oss-uploads' };

const fmtTime = (iso: string | null, lang: Lang) => (iso ? new Date(iso).toLocaleString(lang === 'kk' ? 'kk-KZ' : 'ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const fmtDur = (m: number, kk: boolean) => (m < 60 ? `${m} ${kk ? 'мин' : 'мин'}` : m < 2880 ? `${Math.floor(m / 60)} ${kk ? 'сағ' : 'ч'}${m % 60 ? ` ${m % 60} ${kk ? 'мин' : 'мин'}` : ''}` : `${Math.floor(m / 1440)} ${kk ? 'күн' : 'д'} ${Math.floor((m % 1440) / 60)} ${kk ? 'сағ' : 'ч'}`);
const n0 = (x: number | null | undefined, L: typeof RU) => (x == null ? L.noData : String(x));

export function NetOverviewPage({ lang, snap, header, go }: { lang: Lang; snap: Snap; header: H; go: (r: Route) => void }) {
  const kk = lang === 'kk'; const L = kk ? KK : RU;
  const [terr, setTerr] = useState(() => localStorage.getItem('dalacom-net-terr') || 'KZ');
  const [period, setPeriod] = useState('month');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastOk, setLastOk] = useState<string | null>(null);
  const [me, setMe] = useState<any>(null);
  const [dlg, setDlg] = useState<null | { k: 'ork'; f: string } | { k: 'box'; id: string } | { k: 'tests' } | { k: 'settings' }>(null);
  const seq = useRef(0);
  const load = useCallback(() => {
    const my = ++seq.current; setBusy(true);
    fetch(`/api/oss/net-overview?territory=${encodeURIComponent(terr)}&period=${period}`).then((r) => r.json()).then((j) => {
      if (my !== seq.current) return;
      if (j.ok === false) { setErr(j.error?.message ?? L.down); return; }
      setData(j); setErr(''); setLastOk(j.generated_at);
    }).catch(() => { if (my === seq.current) setErr(L.down); }).finally(() => { if (my === seq.current) setBusy(false); });
  }, [terr, period, L.down]);
  useEffect(() => { load(); }, [load, snap.version]);
  useEffect(() => { const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { fetch('/api/auth/me').then((r) => r.json()).then(setMe).catch(() => setMe(null)); }, []);
  useEffect(() => { localStorage.setItem('dalacom-net-terr', terr); }, [terr]);
  const role = me?.user?.role_id ?? '';

  const can = (r: Route) => !!role && canSee(role, r.page);
  const open = (r: Route) => {
    if (!can(r)) return;
    const cp = CONSOLE[r.page];
    if (EMBED && cp) {
      try { if (window.top && window.top !== window && window.top.location.origin === location.origin) { window.top.location.hash = `#/${cp}${r.id ? `/${encodeURIComponent(r.id)}` : ''}`; return; } } catch { /* другой источник — переходим внутри модуля */ }
    }
    go(r);
  };
  const toMap = (focus: string) => go({ page: 'atlas', id: focus });   // 15.12: «Атлас сети» — карта с фокусом на территории или ОРК

  const terrs: any[] = data?.territories ?? [{ id: 'KZ', name: 'Весь Казахстан', level: 'country', parent_id: null }];
  const terrOptions = useMemo(() => {
    const out: Array<{ id: string; label: string }> = [];
    const walk = (pid: string | null, depth: number) => { for (const t of terrs.filter((x) => x.parent_id === pid)) { out.push({ id: t.id, label: `${' '.repeat(depth)}${t.id === 'KZ' ? (kk ? 'Бүкіл Қазақстан' : t.name) : t.name}` }); walk(t.id, depth + 1); } };
    walk(null, 0);
    return out;
  }, [terrs, kk]);

  const right = (
    <span className="no-actions">
      <label className="no-terr"><Icon name="pin" /><span className="sr-only">{L.terr}</span>
        <select value={terr} onChange={(e) => setTerr(e.target.value)} aria-label={L.terr}>{terrOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
      <span className="no-upd" aria-live="polite">{L.updated} {lastOk ? new Date(lastOk).toLocaleTimeString(kk ? 'kk-KZ' : 'ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—'}</span>
      <button type="button" className={`no-ico ${busy ? 'is-busy' : ''}`} onClick={load} aria-label={L.refresh} title={L.refresh}><Icon name="refresh" /></button>
      {role === 'admin' && <button type="button" className="no-ico" onClick={() => setDlg({ k: 'settings' })} aria-label={L.settings} title={L.settings}><Icon name="sliders" /></button>}
      <button type="button" className="a-btn a-btn--ghost a-btn--sm no-atlas" onClick={() => toMap(`t:${terr}`)}><Icon name="map" />{L.atlas}</button>
    </span>
  );
  const head = header(L.title, null, right);

  if (!data) return <>{head}{err ? <Down L={L} lang={lang} last={lastOk} onRetry={load} /> : <Skeleton />}</>;
  const d = data, P = d.ports, F = d.faults, C = d.coverage, I = d.infra, O = d.ont;
  const tone = (n: number | null, bad: Tone = 'bad'): Tone => (n == null ? 'none' : n > 0 ? bad : 'ok');
  const faultTone: Tone = F.active == null ? 'none' : F.active === 0 ? 'ok' : F.overdue || F.mass ? 'bad' : 'warn';

  return (
    <div className="no">
      {head}
      {err && <Down L={L} lang={lang} last={lastOk} onRetry={load} stale />}

      {/* ── главная строка: свободные порты + состояние сети ── */}
      <div className="no-top">
        <button type="button" className="no-hero" onClick={() => setDlg({ k: 'ork', f: 'free' })} aria-label={`${L.freePorts}: ${P.available} ${L.of} ${P.commissioned}`}>
          <Fibers />
          <span className="no-hero__k">{L.freePorts}</span>
          <span className="no-hero__n">{P.commissioned ? <>{P.available} <small>{L.of} {P.commissioned}</small></> : L.noData}</span>
          <span className="no-hero__s">{L.busy} {P.occupied} · {L.reserved} {P.reserved}{P.load_pct != null ? ` · ${L.load} ${P.load_pct}%` : ''}</span>
          <span className="no-hero__f">{L.physical} {P.physical} · {L.commissioned} {P.commissioned} · {L.unavailable} {P.faulty + P.blocked + P.physically_busy + P.unconfirmed + P.not_commissioned}</span>
        </button>
        <div className="no-kpis" role="group" aria-label={kk ? 'Желі күйі' : 'Состояние сети'}>
          <Kpi label={L.openFaults} n={n0(d.health.open_faults, L)} tone={faultTone} onClick={() => open({ page: 'faults', id: 'kpi:active' })} />
          <Kpi label={L.degraded} n={n0(d.health.degraded_services, L)} tone={tone(d.health.degraded_services, 'warn')} onClick={() => open({ page: 'faults', id: 'kpi:affected' })} />
          <Kpi label={L.tests} n={n0(d.health.test_violations, L)} sub={L.testsSub} tone={tone(d.health.test_violations, 'warn')} onClick={() => setDlg({ k: 'tests' })} />
        </div>
      </div>

      {/* ── аварии | покрытие ── */}
      <div className="no-2">
        <section className="no-card" aria-labelledby="no-f">
          <h3 id="no-f">{L.faultsQ}</h3>
          <div className="no-mini">
            <Mini l={L.active} n={F.active} tone={F.active ? 'bad' : 'ok'} onClick={() => open({ page: 'faults', id: 'kpi:active' })} />
            <Mini l={L.mass} n={F.mass} tone={F.mass ? 'bad' : 'ok'} onClick={() => open({ page: 'faults', id: 'kpi:mass' })} />
            <Mini l={L.overdue} n={F.overdue} tone={F.overdue ? 'bad' : 'ok'} onClick={() => open({ page: 'faults', id: 'kpi:overdue' })} />
            <Mini l={L.affected} n={F.affected} tone={F.affected ? 'info' : 'ok'} onClick={() => open({ page: 'faults', id: 'kpi:affected' })} />
          </div>
          {F.top.length ? <ul className="no-flist">{F.top.map((p: any) => (
            <li key={p.id}><button type="button" onClick={() => open({ page: 'faults', id: p.id })}>
              <span className="no-flist__h"><b>{p.id}</b><em className={`no-st is-${p.stage === 'awaiting' ? 'ok' : 'info'}`}>{p.stage_label}</em>{p.mass && <em className="no-st is-bad">{L.mass}</em>}</span>
              <span className="no-flist__t">{p.name}</span>
              <span className="no-flist__p"><Icon name="pin" />{p.place ?? '—'}</span>
              <span className="no-flist__m"><span><Icon name="users" />{p.affected} {L.subs}</span>
                {p.overdue ? <span className="is-bad"><Icon name="clock" />{L.overdueBy} {fmtDur(p.overdue_min, kk)}</span> : p.left_min != null ? <span className={p.warn ? 'is-warn' : ''}><Icon name="clock" />{L.left} {fmtDur(p.left_min, kk)}</span> : null}
                <span className="no-link">{L.openFault}<Icon name="arrow" /></span></span>
            </button></li>))}</ul>
            : <p className="no-empty"><Icon name="check" />{L.noFaults}</p>}
          <div className="no-q">
            <Row l={L.lowRx} v={n0(d.quality.ont_low_signal, L)} tone={tone(d.quality.ont_low_signal, 'warn')} />
            <Row l={L.offline} v={n0(d.quality.ont_offline, L)} tone={tone(d.quality.ont_offline, 'warn')} />
            <Row l={L.degraded} v={n0(d.quality.degraded_services, L)} tone={tone(d.quality.degraded_services, 'warn')} />
          </div>
          <div className="no-causes">
            <div className="no-causes__h"><span>{L.causes}</span>
              <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label={kk ? 'Кезең' : 'Период'}>
                <option value="month">{L.pMonth}</option><option value="7d">{L.p7}</option><option value="30d">{L.p30}</option><option value="90d">{L.p90}</option></select></div>
            <Row l={L.optics} v={String(F.causes.optics)} /><Row l={L.equipment} v={String(F.causes.equipment)} /><Row l={L.power} v={String(F.causes.power)} /><Row l={L.other} v={String(F.causes.other)} />
          </div>
        </section>

        <div className="no-col">
          <section className="no-card" aria-labelledby="no-c">
            <h3 id="no-c">{L.cov}</h3>
            <div className="no-cov">
              <div className="no-cov__h"><span>{L.covAddr}</span><b>{C.addresses ? `${C.confirmed} ${L.of} ${C.addresses} · ${C.pct}%` : L.noData}</b></div>
              <div className="no-bar" role="img" aria-label={`${L.covAddr}: ${C.pct ?? 0}%`}><i style={{ width: `${C.pct ?? 0}%` }} /></div>
              <div className="no-cov__3">
                <span><b>{C.with_capability}</b>{L.confirmed}</span>
                <span className={C.no_capacity ? 'is-warn' : ''}><b>{C.no_capacity}</b>{L.noCap}</span>
                <span className={C.survey ? 'is-warn' : ''}><b>{C.survey}</b>{L.survey}</span>
              </div>
              {C.mdu.buildings > 0 && <p className="no-cov__mdu"><b>{L.mdu}:</b> {L.mduLines(C.mdu.buildings, C.mdu.units, C.mdu.lines, C.mdu.free_lines)}</p>}
            </div>
            <div className="no-infra">
              <Infra l={L.olt} n={I.olt} onClick={() => open({ page: 'network' })} />
              <Infra l={L.pon} n={I.pon_ports} onClick={() => open({ page: 'network' })} />
              <Infra l={L.boxes} n={I.boxes} onClick={() => setDlg({ k: 'ork', f: 'all' })} />
              <Infra l={L.splitters} n={I.splitters} onClick={() => open({ page: 'network' })} />
              <Infra l={L.poles} n={I.poles} onClick={() => toMap(`t:${terr}`)} />
              <Infra l={L.manholes} n={I.manholes} onClick={() => toMap(`t:${terr}`)} />
              <Infra l={L.closures} n={I.closures} onClick={() => toMap(`t:${terr}`)} />
              <Infra l={L.cable} n={I.cable_segments ? String(I.cable_km).replace('.', ',') : '0'} onClick={() => toMap(`t:${terr}`)} />
            </div>
          </section>
          <section className="no-card" aria-labelledby="no-n">
            <h3 id="no-n">{L.ont}</h3>
            <div className="no-ont">
              <div className="no-ont__t"><span>{L.ontTotal}</span><b>{O.total}</b></div>
              <div className="no-split" role="img" aria-label={`${L.withSvc} ${O.with_service}, ${L.withoutSvc} ${O.without_service}`}>
                <i className="a" style={{ flexGrow: O.with_service }} /><i className="b" style={{ flexGrow: O.without_service }} /></div>
              <Row l={L.withSvc} v={String(O.with_service)} dot="a" />
              <Row l={L.withoutSvc} v={`${O.without_service}${O.awaiting_dismantle ? ` · ${O.awaiting_dismantle} ${L.dismantle}` : ''}`} dot="b" />
              <p className="no-note">{L.overlap}</p>
              <Row l={L.ready} v={String(O.ready_self)} tone={O.ready_self ? 'info' : 'none'} />
              <Row l={L.offline} v={n0(O.offline, L)} tone={tone(O.offline, 'warn')} />
              <Row l={L.lowRx} v={n0(O.low_signal, L)} tone={tone(O.low_signal, 'warn')} />
              <Row l={L.ontDsc} v={String(O.discrepancy)} tone={tone(O.discrepancy, 'warn')} />
            </div>
          </section>
        </div>
      </div>

      {/* ── загруженность ОРК ── */}
      <section className="no-card" aria-labelledby="no-o">
        <div className="no-card__h"><h3 id="no-o">{L.orkLoad}</h3><button type="button" className="no-link" onClick={() => setDlg({ k: 'ork', f: 'all' })}>{L.allOrk} · {d.boxes.length}<Icon name="arrow" /></button></div>
        <OrkTable rows={d.boxes.slice(0, 5)} L={L} kk={kk} onPick={(id) => setDlg({ k: 'box', id })} />
      </section>

      {/* ── требует проверки ── */}
      <section className="no-card" aria-labelledby="no-k">
        <h3 id="no-k">{L.checks}{d.checks.length ? <em className="no-count">{d.checks.length}</em> : null}</h3>
        {d.checks.length ? <ul className="no-checks">{d.checks.map((c: any, i: number) => (
          <li key={i}>
            <span className="no-checks__t"><b>{c.type}</b><small>{c.object}</small></span>
            <span className="no-checks__a"><small>{L.action}</small>{c.action}</span>
            <span className="no-checks__u"><small>{L.unit}</small>{c.unit}</span>
            {c.link && can(c.link) ? <button type="button" className="no-link" onClick={() => open(c.link)}>{L.open}<Icon name="arrow" /></button> : <span />}
          </li>))}</ul> : <p className="no-empty"><Icon name="check" />{L.noChecks}</p>}
      </section>

      {/* ── заказы на подключение ── */}
      <section className="no-orders" aria-label={L.orders}>
        <h3>{L.orders}</h3>
        <span><small>{L.inWork}</small><b>{d.orders.in_progress}</b></span>
        <span><small>{L.failHeld}</small><b className={d.orders.failed_held ? 'is-bad' : ''}>{d.orders.failed_held}</b></span>
        <span><small>{L.jeop}</small><b className={d.orders.jeopardy ? 'is-warn' : ''}>{d.orders.jeopardy}</b></span>
        {can({ page: 'orders' }) ? <button type="button" className="no-link" onClick={() => open({ page: 'orders' })}>{L.toOrders}<Icon name="arrow" /></button> : <span />}
      </section>

      {dlg?.k === 'ork' && <OrkDialog rows={d.boxes} L={L} kk={kk} initial={dlg.f} onClose={() => setDlg(null)} onPick={(id) => setDlg({ k: 'box', id })} />}
      {dlg?.k === 'box' && <BoxDialog id={dlg.id} L={L} kk={kk} onClose={() => setDlg(null)} onMap={(id) => { setDlg(null); toMap(`box:${id}`); }} onAcc={(port) => { setDlg(null); open({ page: 'network', id: port }); }} />}
      {dlg?.k === 'tests' && <TestsDialog tests={d.tests} L={L} lang={lang} onClose={() => setDlg(null)} onOrder={(id) => { setDlg(null); open({ page: 'orders', id }); }} />}
      {dlg?.k === 'settings' && <SettingsDialog s={d.settings} L={L} onClose={() => setDlg(null)} onDone={() => { setDlg(null); load(); }} />}
    </div>
  );
}

/* ───────── части ───────── */
function Kpi({ label, n, sub, tone, onClick }: { label: string; n: string; sub?: string; tone: Tone; onClick: () => void }) {
  return <button type="button" className={`no-kpi is-${tone}`} onClick={onClick}><span>{label}</span><b>{n}</b>{sub && <small>{sub}</small>}</button>;
}
function Mini({ l, n, tone, onClick }: { l: string; n: number; tone: Tone; onClick: () => void }) {
  return <button type="button" className={`no-mini__i is-${tone}`} onClick={onClick}><b>{n}</b><span>{l}</span></button>;
}
function Row({ l, v, tone, dot }: { l: string; v: string; tone?: Tone; dot?: string }) {
  return <div className="no-row">{dot && <i className={`no-dot ${dot}`} />}<span>{l}</span><b className={tone ? `is-${tone}` : ''}>{v}</b></div>;
}
function Infra({ l, n, onClick }: { l: string; n: number | string; onClick: () => void }) {
  return <button type="button" className="no-infra__i" onClick={onClick}><span>{l}</span><b>{n}</b></button>;
}
function OrkTable({ rows, L, kk, onPick }: { rows: any[]; L: typeof RU; kk: boolean; onPick: (id: string) => void }) {
  return <div className="no-tw"><table className="no-t">
    <thead><tr><th>{L.orkName}</th><th>{L.addr}</th><th className="r">{L.total}</th><th className="r">{L.occ}</th><th className="r">{L.res}</th><th className="r">{L.free}</th><th className="r">{L.unav}</th><th className="r">{L.pct}</th><th>{L.state}</th></tr></thead>
    <tbody>{rows.map((b) => (
      <tr key={b.id} onClick={() => onPick(b.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(b.id); } }} aria-label={`${b.name}: ${b.state_label}`}>
        <td className="b">{b.name}</td><td className="m">{b.address ?? '—'}</td><td className="r">{b.total}</td><td className="r">{b.occupied}</td><td className="r">{b.reserved}</td>
        <td className="r b">{b.free}</td><td className="r">{b.unavailable}</td>
        <td className="r">{b.load_pct == null ? '—' : <span className="no-load"><i><s style={{ width: `${Math.min(100, b.load_pct)}%` }} className={`is-${STATE_TONE[b.state]}`} /></i>{b.load_pct}%</span>}</td>
        <td><em className={`no-st is-${STATE_TONE[b.state]}`}>{kk ? STATE_KK[b.state] : b.state_label}</em>{b.expansion && <small className="no-exp">{L.expand}</small>}{b.state_note && <small className="no-exp">{b.state_note}</small>}</td>
      </tr>))}</tbody>
  </table></div>;
}

function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  return <div className="fd-ov" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className={`fd-dlg ${wide ? 'no-dlg--wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
    <header><h3>{title}</h3><button type="button" className="fd-ico" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button></header><div className="no-dlg">{children}</div></div></div>;
}
function OrkDialog({ rows, L, kk, initial, onClose, onPick }: { rows: any[]; L: typeof RU; kk: boolean; initial: string; onClose: () => void; onPick: (id: string) => void }) {
  const [f, setF] = useState(initial);
  const list = rows.filter((b) => f === 'all' || (f === 'free' ? b.free > 0 : f === 'low' ? ['low', 'none'].includes(b.state) : b.state === 'check'));
  return <Modal title={L.allOrk} onClose={onClose} wide>
    <div className="no-seg" role="group" aria-label={L.filter}>{[['all', L.fAll], ['free', L.fFree], ['low', L.fLow], ['check', L.fCheck]].map(([k, l]) =>
      <button key={k} type="button" aria-pressed={f === k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}</button>)}</div>
    {list.length ? <OrkTable rows={list} L={L} kk={kk} onPick={onPick} /> : <p className="no-empty">{L.noData}</p>}
  </Modal>;
}
function BoxDialog({ id, L, kk, onClose, onMap, onAcc }: { id: string; L: typeof RU; kk: boolean; onClose: () => void; onMap: (id: string) => void; onAcc: (port: string) => void }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState('');
  useEffect(() => { fetch(`/api/oss/net-overview/box/${encodeURIComponent(id)}`).then((r) => r.json()).then((j) => (j.ok === false ? setErr(j.error?.message ?? L.down) : setD(j))).catch(() => setErr(L.down)); }, [id, L.down]);
  const b = d?.box;
  return <Modal title={b ? b.name : L.orkName} onClose={onClose} wide>
    {err ? <p className="fd-err" role="alert">{err}</p> : !b ? <div className="fd-sk fd-sk--sm"><i /><i /><i /></div> : <>
      <p className="no-muted">{b.address ?? '—'}</p>
      <div className="no-boxsum"><em className={`no-st is-${STATE_TONE[b.state]}`}>{kk ? STATE_KK[b.state] : b.state_label}</em>
        <span>{L.total} <b>{b.total}</b></span><span>{L.occ} <b>{b.occupied}</b></span><span>{L.res} <b>{b.reserved}</b></span><span>{L.free} <b>{b.free}</b></span><span>{L.unav} <b>{b.unavailable}</b></span>
        {b.load_pct != null && <span>{L.pct} <b>{b.load_pct}%</b></span>}</div>
      {b.expansion && <p className="no-warnline"><Icon name="alert" />{kk ? 'Бос порт жоқ — желіні кеңейту мүмкіндігін тексеру керек. Өтінім автоматты түрде жасалмайды.' : 'Свободных портов нет — нужна проверка возможности расширения сети. Заявка автоматически не создаётся.'}</p>}
      <ul className="no-ports">{d.ports.map((p: any) => (
        <li key={p.id} className={`is-${p.cls}`}><b>{p.number}</b><span><em>{p.cls_label}{p.expired ? (kk ? ' · мерзімі өтті' : ' · срок истёк') : ''}</em>
          <small>{[p.place, p.ont_serial && `ONT ${p.ont_serial}`, p.order_id, p.blocked_by && `${kk ? 'бұғатталған' : 'блок'}: ${p.blocked_by}`].filter(Boolean).join(' · ') || '—'}</small></span></li>))}</ul>
      <footer className="no-dlg__f"><button type="button" className="a-btn a-btn--ghost" onClick={() => onMap(b.id)}><Icon name="map" />{L.onMap}</button>
        {b.first_port && <button type="button" className="a-btn a-btn--primary" onClick={() => onAcc(b.first_port)}>{L.inAcc}</button>}</footer>
    </>}
  </Modal>;
}
function TestsDialog({ tests, L, lang, onClose, onOrder }: { tests: any; L: typeof RU; lang: Lang; onClose: () => void; onOrder: (id: string) => void }) {
  return <Modal title={L.testsT} onClose={onClose} wide>
    {tests.list.length ? <div className="no-tw"><table className="no-t"><thead><tr><th>{L.order}</th><th>{L.metric}</th><th>{L.value}</th><th>{L.norm}</th><th>{L.updated}</th></tr></thead>
      <tbody>{tests.list.map((x: any) => <tr key={x.id} onClick={() => x.order_id && onOrder(x.order_id)} tabIndex={x.order_id ? 0 : -1}>
        <td className="b">{x.order_id ?? x.service_id}</td><td>{x.metric ?? '—'}</td><td>{x.value ?? '—'}</td><td>{x.norm ?? '—'}</td><td className="m">{fmtTime(x.at, lang)}</td></tr>)}</tbody></table></div>
      : <p className="no-empty"><Icon name="check" />{L.testsNone}</p>}
  </Modal>;
}
function SettingsDialog({ s, L, onClose, onDone }: { s: any; L: typeof RU; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState(String(s.warnPct)); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const send = async () => { setBusy(true); setErr(''); try { await post('/api/oss/net-overview/settings', { warnPct: Number(v) }); onDone(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return <Modal title={L.settings} onClose={onClose}>
    <label className="fd-field fd-field--row"><span>{L.warnPct} <em className="fd-prop">{L.proposal}</em></span>
      <span className="fd-num"><input inputMode="numeric" value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))} /><small>%</small></span></label>
    {err && <p className="fd-err" role="alert">{err}</p>}
    <footer className="no-dlg__f"><button type="button" className="a-btn a-btn--ghost" onClick={onClose}>{L.cancel}</button><button type="button" className="a-btn a-btn--primary" disabled={busy} onClick={send}>{L.save}</button></footer>
  </Modal>;
}
function Down({ L, lang, last, onRetry, stale }: { L: typeof RU; lang: Lang; last: string | null; onRetry: () => void; stale?: boolean }) {
  return <div className="no-down" role="alert"><Icon name="alert" /><span><b>{L.down}</b><small>{L.last}: {fmtTime(last, lang)}{stale ? ` · ${L.stale}` : ''}</small></span>
    <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={onRetry}>{L.retry}</button></div>;
}
function Skeleton() {
  return <div className="no" aria-busy="true" aria-label="Загружаем обзор сети"><div className="no-top"><i className="no-sk no-sk--hero" /><i className="no-sk no-sk--kpi" /></div>
    <div className="no-2"><i className="no-sk no-sk--card" /><i className="no-sk no-sk--card" /></div></div>;
}
/** светящийся веер оптоволокна — тот же, что в приложении инсталлятора («Мой день», web/app/dayhero.tsx биллинга): линии колышутся каждая со своей фазой */
function Fibers() {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const g = c.getContext('2d'); if (!g) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0, h = 0, raf = 0, seen = true; const t0 = performance.now();
    const size = () => { const r = c.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1); w = r.width; h = r.height; c.width = Math.round(w * k); c.height = Math.round(h * k); g.setTransform(k, 0, 0, k, 0, 0); };
    const N = 26;
    const draw = (t: number) => {
      g.clearRect(0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      // веер идёт из нижней середины карточки в правый верхний угол и уходит за край
      const x0 = w * 0.6, y0 = h * 1.25, x1 = w * 1.08, y1 = -h * 0.15;
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len;
      for (let i = 0; i < N; i++) {
        const f = i / (N - 1), mid = 1 - Math.abs(f - 0.5) * 2;
        const grad = g.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, 'rgba(108, 68, 217, 0)');
        grad.addColorStop(0.3, `rgba(150, 113, 246, ${0.22 + 0.30 * mid})`);
        grad.addColorStop(0.62, `rgba(206, 190, 255, ${0.45 + 0.40 * mid})`);
        grad.addColorStop(0.9, `rgba(140, 170, 255, ${0.25 + 0.25 * mid})`);
        grad.addColorStop(1, 'rgba(91, 175, 249, 0.05)');
        g.strokeStyle = grad; g.lineWidth = i % 6 === 3 ? 1.8 : 1;
        g.shadowColor = 'rgba(170, 140, 255, .9)'; g.shadowBlur = i % 6 === 3 ? 10 : 4;
        g.beginPath();
        for (let s = 0; s <= 1.0001; s += 1 / 48) {
          const spread = (f - 0.5) * (26 + 90 * s * s);
          const sway = Math.sin(s * Math.PI * 1.7 + t * 0.55 + f * 2.2) * (8 + 16 * s) + Math.sin(s * 5.1 - t * 0.35 + f * 4) * 3;
          const o = spread + sway;
          const x = x0 + dx * s + nx * o, y = y0 + dy * s + ny * o;
          if (s === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      }
      g.globalCompositeOperation = 'source-over';
    };
    const loop = (now: number) => { draw((now - t0) / 1000); raf = seen && !document.hidden ? requestAnimationFrame(loop) : 0; };
    const start = () => { if (!raf && !still && seen && !document.hidden) raf = requestAnimationFrame(loop); };
    size(); draw(0.8); start();
    const ro = new ResizeObserver(() => { size(); draw((performance.now() - t0) / 1000); }); ro.observe(c);
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; start(); }); io.observe(c);
    const vis = () => start(); document.addEventListener('visibilitychange', vis);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return <canvas ref={cv} className="no-fib" aria-hidden="true" />;
}
