import { useEffect, useRef, useState } from 'react';

export type Snap = any;

/* 14.12: «Все / Рабочие / Демонстрационные» — одним нажатием скрыть сохранённые демо-сценарии и показать только заявки, созданные на демонстрации */
export type DemoFilter = 'all' | 'work' | 'demo';
const DF_KEY = 'dalacom-demo-filter';
export const getDemoFilter = (): DemoFilter => { try { const v = localStorage.getItem(DF_KEY); return v === 'work' || v === 'demo' ? v : 'all'; } catch { return 'all'; } };
export const setDemoFilter = (v: DemoFilter) => { try { localStorage.setItem(DF_KEY, v); } catch { /* приватный режим */ } window.dispatchEvent(new Event('dalacom-demo-filter')); };
export function useDemoFilter(): DemoFilter {
  const [v, setV] = useState<DemoFilter>(getDemoFilter);
  useEffect(() => { const on = () => setV(getDemoFilter()); window.addEventListener('dalacom-demo-filter', on); window.addEventListener('storage', on);
    return () => { window.removeEventListener('dalacom-demo-filter', on); window.removeEventListener('storage', on); }; }, []);
  return v;
}
const applyDemo = (s: Snap | null, f: DemoFilter): Snap | null => {
  if (!s || f === 'all') return s;
  const keep = (x: any) => (f === 'demo' ? !!x.demo : !x.demo);
  return { ...s, orders: (s.orders ?? []).filter(keep), work_orders: (s.work_orders ?? []).filter(keep) };
};

/** Снимок состояния + живые обновления по SSE. Изменения из процесса MCP приходят без перезагрузки страницы. */
export function useLiveSnapshot(enabled = true) {
  const [snap, setSnap] = useState<Snap | null>(null);
  const [live, setLive] = useState(false);
  const versionRef = useRef<number>(-1);
  const inflight = useRef<Promise<void> | null>(null);
  const again = useRef(false);

  useEffect(() => {
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    if (!enabled) { setSnap(null); return; }

    const load = (): Promise<void> => {
      if (inflight.current) { again.current = true; return inflight.current; }
      inflight.current = fetch('/api/snapshot', { cache: 'no-store' })
        .then((r) => r.json())
        .then((s) => { if (!closed && s?.ok) { versionRef.current = s.version; setSnap(s); } })
        .catch(() => setLive(false))
        .finally(() => { inflight.current = null; if (again.current) { again.current = false; void load(); } });
      return inflight.current;
    };

    const connect = () => {
      es = new EventSource('/api/stream');
      es.addEventListener('open', () => setLive(true));
      es.addEventListener('version', (ev) => {
        setLive(true);
        const { version } = JSON.parse((ev as MessageEvent).data);
        if (version !== versionRef.current) void load();
      });
      es.addEventListener('error', () => setLive(false));
    };

    void load();
    connect();
    // Страховка: если SSE недоступен (прокси), опрашиваем раз в 3 с.
    poll = setInterval(() => { if (es?.readyState !== 1) void load(); }, 3000);
    return () => { closed = true; es?.close(); if (poll) clearInterval(poll); };
  }, [enabled]);

  const demo = useDemoFilter();
  return { snap: applyDemo(snap, demo), live };
}

export type Page = 'main' | 'network' | 'map' | 'equipment' | 'orders' | 'log' | 'integration' | 'login' | 'profile' | 'work'
  | 'myday' | 'materials' | 'board' | 'faults' | 'limits' | 'uploads' | 'overview' | 'atlas' | 'netedit' | 'issue';
export const PAGES: Page[] = ['main', 'network', 'equipment', 'orders', 'log', 'integration'];
/** Маршрут = раздел + (необязательно) выбранный объект. Старые URL сохранены. */
export type Route = { page: Page; id?: string };

export function parseHash(h: string): Route {
  const [a, b] = h.replace(/^#\/?/, '').split('/');
  const id = b ? decodeURIComponent(b) : undefined;
  switch (a) {
    case 'work': return id ? { page: 'work', id } : { page: 'board' };
    case 'wo': return { page: 'work', id };
    case 'myday': return { page: 'myday' };
    case 'materials': return { page: 'materials' };
    case 'board': return { page: 'board' };
    case 'faults': return id ? { page: 'faults', id } : { page: 'faults' };   // из консоли портала: #/faults/<id> (номер или kpi:…)
    case 'problem': return { page: 'faults', id };
    case 'limits': return { page: 'limits' };
    case 'uploads': return { page: 'uploads', id };
    case 'overview': return { page: 'overview' };
    case 'atlas': return id ? { page: 'atlas', id } : { page: 'atlas' };
    case 'netedit': return id ? { page: 'netedit', id } : { page: 'netedit' };   // 15.12 «Конструктор сети»
    case 'issue': return { page: 'issue' };   // 17.12 «Склад → Выдать инсталлятору»   // #/atlas/box:<ОРК> | building:<дом> | t:<территория>
    case 'scheme': return id ? { page: 'map', id } : { page: 'map' };   // #/scheme/box:<ОРК> или t:<территория> — карта с фокусом
    case 'network': return id ? { page: 'network', id } : { page: 'network' };
    case 'port': return { page: 'network', id };
    case 'equipment': return id ? { page: 'equipment', id } : { page: 'equipment' };
    case 'ont': return { page: 'equipment', id };
    case 'orders': return { page: 'orders' };
    case 'order': return { page: 'orders', id };
    case 'log': return { page: 'log' };
    case 'integration': return { page: 'integration', id };
    case 'login': return { page: 'login' };
    case 'map': return id ? { page: 'map', id } : { page: 'map' };
    case 'profile': return { page: 'profile', id };
    default: return { page: 'main' };
  }
}
export function toHash(r: Route): string {
  const e = (x: string) => encodeURIComponent(x);
  switch (r.page) {
    case 'work': return r.id ? `#/wo/${e(r.id)}` : '#/board';
    case 'myday': return '#/myday';
    case 'materials': return '#/materials';
    case 'board': return '#/board';
    case 'faults': return r.id ? `#/problem/${e(r.id)}` : '#/faults';
    case 'limits': return '#/limits';
    case 'uploads': return r.id ? `#/uploads/${e(r.id)}` : '#/uploads';
    case 'overview': return '#/overview';
    case 'atlas': return r.id ? `#/atlas/${e(r.id)}` : '#/atlas';
    case 'netedit': return r.id ? `#/netedit/${e(r.id)}` : '#/netedit';
    case 'issue': return '#/issue';
    case 'network': return r.id ? `#/port/${e(r.id)}` : '#/network';
    case 'equipment': return r.id ? `#/ont/${e(r.id)}` : '#/equipment';
    case 'orders': return r.id ? `#/order/${e(r.id)}` : '#/orders';
    case 'log': return '#/log';
    case 'integration': return r.id ? `#/integration/${e(r.id)}` : '#/integration';
    case 'login': return '#/login';
    case 'map': return r.id ? `#/scheme/${e(r.id)}` : '#/scheme';
    case 'profile': return r.id ? `#/profile/${e(r.id)}` : '#/profile';
    default: return '#/';
  }
}

export function useRoute() {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = (r: Route) => {
    const h = toHash(r);
    if (location.hash === h) return;
    if (r.page !== route.page) window.scrollTo({ top: 0 });
    location.hash = h;
  };
  return { route, go };
}
