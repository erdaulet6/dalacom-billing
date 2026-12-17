import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DeviceMgmt, deviceLine } from './tr069.tsx';
import { DICT, PORT_STATE, TERMINAL_STATUS, SERVICE_STATUS, FEASIBILITY, SOURCE, HISTORY_ACTION, eventText, fmt, type Lang } from './i18n.ts';
import { useLiveSnapshot, useRoute, toHash, useDemoFilter, setDemoFilter, type DemoFilter, type Snap, type Route, type Page } from './useLive.ts';
import { Emblem, Icon, Pic3d, Wordmark } from './icons.tsx';
import qrcode from 'qrcode-generator';
import { createPortal } from 'react-dom';
import { LoginScreen, Profile, setPerms, canDo, type User } from './handbook.tsx';
import { DemoPult, openPultFor } from './pult.tsx';
import { MapView } from './mapview.tsx';
import { NetOverviewPage } from './netoverview.tsx';
import { AtlasPage } from './atlasmap.tsx';
import { NetEditPage } from './netedit.tsx';
import { PassportActions, ActorChip, UtoPanel, IssuePage } from './uto.tsx';
import { WorkPage } from './wfm.tsx';
import { FaultsPage, LimitsPage, UploadsPage, OverviewPage, NoAccess, SchemePage } from './oss.tsx';
import { canSee, homeOf, navOf, navLabel, MORE_LABEL, NO_ACCESS } from './screens.ts';
import { useDscAlerts } from './techacc.tsx';

/* ═══════════════ Язык ═══════════════ */

const LANG_KEY = 'dalacom-lang';
function useLang() {
  const [lang, setLangState] = useState<Lang>(() => {
    const q = /[?&]lang=(ru|kk)/.exec(location.search)?.[1]; // портал задаёт язык своих страниц (?embed=1&lang=ru)
    if (q === 'ru' || q === 'kk') return q;
    try { const v = localStorage.getItem(LANG_KEY); if (v === 'ru' || v === 'kk') return v; } catch { /* noop */ }
    return 'kk'; // казахский по умолчанию
  });
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const setLang = (l: Lang) => { setLangState(l); try { localStorage.setItem(LANG_KEY, l); } catch { /* noop */ } };
  const t = (k: string, vars?: Record<string, string | number>) => { const s = DICT[lang][k] ?? k; return vars ? fmt(s, vars) : s; };
  return { lang, setLang, t };
}
type T = ReturnType<typeof useLang>['t'];

/* ═══════════════ Форматирование ═══════════════ */

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();
const hm = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const hms = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dmy = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
/** Короткая отметка для таблиц: сегодня — «14:05», иначе «30.11 14:05». */
const stamp = (iso?: string | null) => (!iso ? '—' : isToday(iso) ? hm(iso) : `${new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${hm(iso)}`);
/** Полная дата для истории: «30.11.2026 14:05». */
const full = (iso?: string | null) => (!iso ? '—' : `${dmy(iso)} ${hm(iso)}`);
const addrShort = (name?: string) => (name ?? '').replace(/^Демо-ауыл,\s*/, '');
/** Компактный адрес для таблиц: «Тестовая 25, под. 1». */
// 17.12: адреса начинаются с населённого пункта («с. Маншук, ул. Целинная, 2, подъезд 2») — убираем пункт, улица и дом остаются: «Целинная, 2, под. 2»
const addrTiny = (name?: string) => addrShort(name).replace(/^(с\.|г\.|пос\.)\s*[^,]+,\s*/, '').replace(/^(ЖК[^,]*),\s*ул\.[^,]*,\s*\d+/, '$1').replace(/^ул\.\s*/, '').replace(', дом ', ' ').replace('подъезд', 'под.');
export const aptLabel = (lang: Lang, apt?: string | null) => (apt ? (lang === 'kk' ? `${apt}-пәтер` : `кв. ${apt}`) : '');
const pad2 = (n: number | string) => String(n).padStart(2, '0');
/** 1 порт, 2 порта, 5 портов */
const ports = (n: number, pre = '') => { const a = n % 10, b = n % 100; return `${n} ${pre}${a === 1 && b !== 11 ? 'порт' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'порта' : 'портов'}`; };

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'mute';
const portTone = (s: string): Tone => ({ free: 'ok', reserved: 'warn', occupied: 'info', not_lit: 'mute', faulty: 'bad' } as Record<string, Tone>)[s] ?? 'mute';
const termTone = (s: string): Tone => ({ in_stock: 'ok', issued: 'warn', installed: 'info', return_pending: 'warn', removed: 'warn', faulty: 'bad' } as Record<string, Tone>)[s] ?? 'mute';
const svcTone = (s: string | null): Tone => (s === 'active' ? 'ok' : s === 'pending_activation' ? 'warn' : s === 'activation_failed' ? 'bad' : 'mute');

/** Этап заказа одной фразой — для реестров. */
function orderStage(lang: Lang, o: any): { label: string; tone: Tone } {
  const kk = lang === 'kk';
  if (o.line) return { label: kk ? 'Роутер желіде жоқ' : 'Роутер не в сети', tone: 'bad' };
  if (o.dsc) return { label: kk ? 'Сәйкессіздік' : 'Расхождение учёта', tone: 'bad' };
  if (o.order_status === 'cancelled') return { label: kk ? 'Жойылды' : 'Отменён', tone: 'mute' };
  if (o.service.status === 'active') return { label: SERVICE_STATUS[lang].active, tone: 'ok' };
  if (o.service.status === 'activation_failed') return { label: SERVICE_STATUS[lang].activation_failed, tone: 'bad' };
  if (o.service.status === 'pending_activation') return { label: SERVICE_STATUS[lang].pending_activation, tone: 'warn' };
  if (o.terminal?.status === 'issued') return { label: kk ? 'ONT берілді' : 'ONT выдан', tone: 'warn' };
  if (o.network?.port_state === 'reserved') return { label: kk ? 'Порт брондалды' : 'Порт зарезервирован', tone: 'warn' };
  if (o.work?.reason === 'address_unverified') return { label: FEASIBILITY[lang].requires_check, tone: 'warn' };
  return { label: kk ? 'Жаңа' : 'Новый', tone: 'mute' };
}
/** Поиск заказа: цифры — по номеру квартиры (сначала точное совпадение), иначе — по номеру заказа/адресу. */
function matchOrder(o: any, q: string): number {
  const v = q.trim().toLowerCase().replace(/^(кв\.?|пәтер)\s*/, '');
  if (!v) return 1;
  if (/^\d+$/.test(v)) {
    const apt = String(o.apartment ?? '');
    if (apt === v) return 3;
    if (apt.startsWith(v)) return 2;
    return String(o.order_id ?? '').toLowerCase().includes(v) ? 1 : 0;
  }
  return `${o.order_id ?? ''} ${o.terminal?.serial ?? ''} ${o.address.name}`.toLowerCase().includes(v) ? 1 : 0;
}
/**
 * Участки: дом целиком или отдельный подъезд. Значение фильтра:
 *   ''          — все участки;
 *   'H:<дом>'   — весь дом (все его подъезды);
 *   'ADDR-…'    — один подъезд / адрес.
 */
type SiteHouse = { key: string; name: string; short: string; checked: boolean; sites: Array<{ id: string; label: string }> };

function siteHouses(lang: Lang, snap: Snap): SiteHouse[] {
  const groups = new Map<string, SiteHouse>();
  for (const a of snap.addresses) {
    const name = String(a.address.name).replace(/,\s*подъезд\s*\d+$/, '').replace(/^Демо-ауыл,\s*/, '');
    if (!groups.has(name)) groups.set(name, { key: `H:${name}`, name, short: name.replace(/^(с\.|г\.|пос\.)\s*[^,]+,\s*/, '') || name, checked: !!a.address.entrance, sites: [] });
    groups.get(name)!.sites.push({
      id: a.address.id,
      label: a.address.entrance ? (lang === 'kk' ? `${a.address.entrance}-кіреберіс` : `Подъезд ${a.address.entrance}`) : (lang === 'kk' ? 'Тексеру қажет' : 'Требует проверки'),
    });
  }
  const list = [...groups.values()];
  for (const h of list) h.sites.sort((x, y) => x.label.localeCompare(y.label, 'ru', { numeric: true }));
  // Непроверенные адреса — в конце
  return list.sort((x, y) => Number(!x.checked) - Number(!y.checked));
}

/** Фильтр заказа по выбранному участку. */
function siteMatch(snap: Snap, site: string) {
  if (!site) return () => true;
  if (site.startsWith('H:')) {
    const ids = new Set(siteHouses('ru', snap).find((h) => h.key === site)?.sites.map((s) => s.id) ?? []);
    return (o: any) => ids.has(o.address.id);
  }
  return (o: any) => o.address.id === site;
}

/**
 * Проблемы линий без договора (модель застройщика: роутер стоит, абонента ещё нет).
 * Заказа нет, но квартира красная в атласе — диспетчер должен это видеть в «Требуют внимания».
 */
function lineAlerts(snap: Snap): any[] {
  return (snap.units ?? []).filter((u: any) => u.line?.ont_serial && !u.line.order_id && u.line.service_status === 'activation_failed').map((u: any) => {
    const a = snap.addresses.map((x: any) => x.address).find((x: any) => x.location_id === u.parent_id);
    const term = snap.terminals.find((x: any) => x.serial === u.line.ont_serial);
    return {
      line: true, order_id: '', key: `LINE-${u.id}`, apartment: u.number,
      address: a ? { id: a.id, name: a.name, entrance: a.entrance } : { id: '', name: u.full_name, entrance: null },
      work: { queue: 'attention', reason: 'line_offline', owner: 'network', next_step: 'check_line' },
      service: { status: 'activation_failed', reason: u.line.service_reason, overlays: [] },
      terminal: { serial: u.line.ont_serial }, network: { port_id: u.line.port_id },
      last_change_at: term?.updated_at ?? null,
    };
  });
}
/** Куда ведёт строка: заказ — в карточку заказа, линия без договора — в атлас к порту квартиры. */
const rowRoute = (o: any): Route => (o.dsc ? { page: 'uploads', id: 'dsc' } : o.line ? { page: 'network', id: o.network.port_id } : { page: 'orders', id: o.order_id });

function SitePicker({ t, lang, snap, value, onChange, testid }: { t: T; lang: Lang; snap: Snap; value: string; onChange: (v: string) => void; testid?: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; width: number; maxH: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const houses = useMemo(() => siteHouses(lang, snap), [lang, snap]);

  // Меню рендерится в body (portal) с fixed-позицией: родительские карточки с overflow:hidden его не обрезают.
  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    // Снизу мало места (кнопка низко на экране) — открываем меню вверх, чтобы оно не уходило за край
    const below = window.innerHeight - r.bottom - 16, above = r.top - 16;
    if (below < 280 && above > below) setPos({ bottom: window.innerHeight - r.top + 6, left: r.left, width: r.width, maxH: above - 6 });
    else setPos({ top: r.bottom + 6, left: r.left, width: r.width, maxH: Math.max(160, below - 6) });
  };
  useEffect(() => {
    if (!open) return;
    place();
    const off = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!ref.current?.contains(n) && !menu.current?.contains(n)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc);
      window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  const count = (v: string) => snap.orders.filter(siteMatch(snap, v)).length;
  const cur = (() => {
    if (!value) return { main: t('all_sites'), sub: '' };
    const h = houses.find((x) => x.key === value || x.sites.some((s) => s.id === value));
    if (!h) return { main: t('all_sites'), sub: '' };
    if (h.key === value) return { main: h.short, sub: lang === 'kk' ? 'бүкіл үй' : 'весь дом' };
    return { main: h.short, sub: h.sites.find((s) => s.id === value)!.label };
  })();
  const pick = (v: string) => { onChange(v); setOpen(false); };
  // Обычная функция, а не компонент: при живом обновлении кнопки не пересоздаются и клик не теряется.
  const item = (v: string, label: string, level: 0 | 1 | 2, sub?: string) => (
    <li key={v || 'all'} role="option" aria-selected={value === v}>
      <button type="button" className={`a-pick__i lv-${level} ${value === v ? 'is-on' : ''}`} onClick={() => pick(v)} data-site={v || 'all'}>
        <span className="a-pick__l"><b>{label}</b>{sub && <small>{sub}</small>}</span>
        <span className="a-pick__n">{count(v)}</span>
        {value === v && <Icon name="check" />}
      </button>
    </li>
  );
  return (
    <div className={`a-pick ${open ? 'is-open' : ''}`} ref={ref} data-testid={testid}>
      <button ref={btn} type="button" className="a-pick__btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="home" />
        <span className="a-pick__cur"><b>{cur.main}</b>{cur.sub && <small>{cur.sub}</small>}</span>
        <i className="a-pick__chev" aria-hidden="true" />
      </button>
      {open && pos && createPortal(
        <ul ref={menu} className="a-pick__menu" role="listbox" aria-label={t('all_sites')} data-testid={testid ? `${testid}-menu` : undefined}
          style={{ top: pos.top, bottom: pos.bottom, left: pos.left, minWidth: pos.width, maxHeight: pos.maxH }}>
          {item('', t('all_sites'), 0)}
          {houses.map((h) => (
            <li key={h.key} className="a-pick__g">
              <ul>
                {h.checked && item(h.key, h.short, 1, `${h.name.split(',').slice(1).join(',').trim()} · ${lang === 'kk' ? 'бүкіл үй' : 'весь дом'}`)}
                {h.sites.map((s) => item(s.id, h.checked ? s.label : h.name, h.checked ? 2 : 1, h.checked ? undefined : s.label))}
              </ul>
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </div>
  );
}

const QUEUE_ORDER: Record<string, number> = { attention: 0, in_progress: 1, done: 2 };
const sortOrders = (a: any, b: any) => (QUEUE_ORDER[a.work.queue] - QUEUE_ORDER[b.work.queue]) || (b.last_change_at ?? '').localeCompare(a.last_change_at ?? '');

/* ═══════════════ Мелкие элементы ═══════════════ */

const Tag = ({ tone, children, big }: { tone: Tone; children: ReactNode; big?: boolean }) => <span className={`w-tag w-tag--${tone} ${big ? 'w-tag--big' : ''}`}>{children}</span>;

/** Идентификатор моноширинным шрифтом + копирование. */
function Id({ v, t, href, strong }: { v: string; t: T; href?: string; strong?: boolean }) {
  const [ok, setOk] = useState(false);
  const copy = async (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    try { await navigator.clipboard.writeText(v); } catch { /* буфер недоступен */ }
    setOk(true); setTimeout(() => setOk(false), 1200);
  };
  return (
    <span className={`w-id ${strong ? 'w-id--strong' : ''}`}>
      {href ? <a className="w-mono" href={href} onClick={(e) => e.stopPropagation()}>{v}</a> : <span className="w-mono">{v}</span>}
      <button type="button" className="w-copy" onClick={copy} aria-label={`${t('copy')} ${v}`} title={ok ? t('copied') : t('copy')}>
        {ok ? <Icon name="check" /> : <svg viewBox="0 0 24 24" className="ico" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></svg>}
      </button>
    </span>
  );
}

function Seg<V extends string>({ items, value, onChange, label }: { items: Array<{ v: V; label: string; n?: number; tone?: Tone }>; value: V; onChange: (v: V) => void; label: string }) {
  return (
    <div className="w-seg" role="group" aria-label={label}>
      {items.map((it) => (
        <button key={it.v} type="button" aria-pressed={value === it.v} className={value === it.v ? 'is-on' : ''} onClick={() => onChange(it.v)} data-q={it.v}>
          {it.label}{it.n !== undefined && <span className={`w-seg__n ${it.tone ? `w-seg__n--${it.tone}` : ''}`}>{it.n}</span>}
        </button>
      ))}
    </div>
  );
}

/** Фирменный баннер раздела в стиле auyltelecom.kz: синий градиент, белый заголовок, голубой акцент. */
function Hero({ title, accent, kicker, sub, right, stats, compact }: { title: ReactNode; accent?: ReactNode; kicker?: ReactNode; sub?: ReactNode; right?: ReactNode; stats?: ReactNode; compact?: boolean }) {
  return (
    <section className={`a-hero ${compact ? 'a-hero--compact' : ''}`}>
      <div className="a-hero__fx" aria-hidden="true"><i /><i /><Emblem className="a-hero__globe" /></div>
      <div className="a-hero__in">
        <div className="a-hero__l">
          {kicker && <div className="a-hero__kicker">{kicker}</div>}
          <h2 className="a-hero__title">{title}{accent && <>{compact ? ', ' : ' '}<span className="a-hero__accent">{accent}</span></>}</h2>
          {sub && <div className="a-hero__sub">{sub}</div>}
        </div>
        {right ? <div className="a-hero__r">{right}</div> : (
          <div className="a-hero__logo" aria-hidden="true">
            <span className="a-hero__plate"><Wordmark className="a-hero__plate-wm" alt="" /></span>
          </div>
        )}
      </div>
      {stats && <div className="a-hero__stats">{stats}</div>}
    </section>
  );
}

/** Крупные цифры в баннере — они же переключатели очереди/фильтра (без дублей ниже). */
function HeroStats({ label, value, onChange, items }: { label: string; value: string; onChange: (v: string) => void; items: Array<{ v: string; n: number; label: string; tone?: Tone }> }) {
  return (
    <div className="a-stats a-stats--tabs" role="group" aria-label={label}>
      {items.map((it) => (
        <button key={it.v || 'all'} type="button" data-q={it.v || 'all'} aria-pressed={value === it.v}
          className={`${value === it.v ? 'is-on' : ''} ${it.tone ? `tone-${it.tone}` : ''}`} onClick={() => onChange(it.v)}>
          <b>{it.n}</b><span>{it.label}</span>
        </button>
      ))}
    </div>
  );
}

const Crumbs = ({ items }: { items: Array<{ label: string; to?: Route }> }) => (
  <nav className="a-crumbs" aria-label="breadcrumbs">
    <a href="#/">DALACOM</a>
    {items.map((it, i) => <span key={i}><i>›</i>{it.to ? <a href={toHash(it.to)}>{it.label}</a> : <b>{it.label}</b>}</span>)}
  </nav>
);

/* ═══════════════ Приложение ═══════════════ */

/** Встроен в портал DALACOM (биллинг :8787 → /oss/?embed=1): без своей шапки и меню — их даёт портал. */
const EMBED = typeof window !== 'undefined' && (/[?&]embed=1/.test(location.search) || window.top !== window);
/** embedded in the portal console and the session is gone (the module restarted, the session expired): the console signs in again and
 *  reloads this frame; no login form here — the employee is already signed in to the portal */
function EmbedReauth({ kk }: { kk: boolean }) {
  useEffect(() => {
    const ask = () => { try { window.parent.postMessage({ type: 'dalacom-tech-reauth' }, location.origin); } catch { /* not in the portal */ } };
    ask(); const t = setInterval(ask, 4000);
    return () => clearInterval(t);
  }, []);
  return <div className="a-empty" style={{ padding: 48, textAlign: 'center' }}>{kk ? 'Техникалық есепке қайта қосылып жатырмыз…' : 'Подключаемся к техучёту заново…'}</div>;
}
// окна (createPortal в body) тоже получают стиль консоли — иначе они вне .is-embed и остаются в старом виде (14.12)
if (EMBED) document.body.classList.add('is-embed', 'is-embed-body');

export function App() {
  const { lang, setLang, t } = useLang();
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const { snap, live } = useLiveSnapshot(!!user);
  const { route, go } = useRoute();
  const [toast, setToast] = useState<{ id: number; ev: any } | null>(null);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const lastEventId = useRef<number | null>(null);
  const prevPorts = useRef<Map<string, string>>(new Map());
  const [site, setSite] = useState<string>('ADDR-MNS-146-1');   // атлас открывается на ЖК ул. Целинная, 2 (18 квартир)
  // Вход в систему: сессия в HttpOnly-cookie, проверяется сервером (/api/auth/me)
  useEffect(() => {
    fetch('/api/auth/me').then((r) => r.json()).then((j) => { if (j.ok) setUser(j.user); }).catch(() => {}).finally(() => setAuthReady(true));
  }, []);
  useEffect(() => { if (user && route.page === 'login') go({ page: homeOf(user.role_id) }); }, [user, route.page]); // eslint-disable-line
  // Стартовый экран — первая вкладка роли (пакет: TABS[роль][0]); «#/» у роли без пульта ведёт туда же
  useEffect(() => { if (user && route.page === 'main' && !canSee(user.role_id, 'main')) go({ page: homeOf(user.role_id) }); }, [user, route.page]); // eslint-disable-line
  const logout = () => { void fetch('/api/auth/logout', { method: 'POST' }).finally(() => { setUser(null); go({ page: 'main' }); }); };

  useEffect(() => {
    if ((window as any).__dlFocusTitle) { (window as any).__dlFocusTitle = false; document.getElementById('module-title')?.focus({ preventScroll: true }); }
  }, []);

  // Живое обновление: уведомление о действии MCP и подсветка изменившихся портов
  useEffect(() => {
    if (!snap) return;
    const changed = new Set<string>();
    for (const b of snap.boxes) for (const p of b.ports) {
      const sig = `${p.state}|${p.order_id}|${p.ont_serial}`;
      const prev = prevPorts.current.get(p.id);
      if (prev !== undefined && prev !== sig) changed.add(p.id);
      prevPorts.current.set(p.id, sig);
    }
    if (changed.size) { setFlash(changed); setTimeout(() => setFlash(new Set()), 1800); }
    const top = snap.events?.[0];
    if (top && lastEventId.current !== null && top.id > lastEventId.current && top.channel !== 'seed') setToast({ id: top.id, ev: top });
    if (top) lastEventId.current = top.id;
  }, [snap]);
  useEffect(() => { if (!toast) return; const h = setTimeout(() => setToast(null), 6000); return () => clearTimeout(h); }, [toast]);

  const counts = useMemo(() => {
    if (!snap) return null;
    return {
      attention: snap.orders.filter((o: any) => o.work.queue === 'attention').length + lineAlerts(snap).length + (snap.oss_counts?.dsc_open ?? 0),
      free: snap.boxes.reduce((n: number, b: any) => n + b.counts.available, 0),
      terminals: snap.terminals.length,
      orders: snap.orders.length,
      events: snap.events.length,
      bus: snap.bus.topics.reduce((n: number, x: any) => n + x.messages, 0),
      pending: snap.bus.outbox.pending,
      faults: snap.oss_counts?.faults_open ?? 0,
      dsc: snap.oss_counts?.dsc_open ?? 0,
      wfm: (snap.work_orders ?? []).filter((w: any) => w.state === 'pending' || w.state === 'held' || w.jeopardy).length,
    };
  }, [snap]);

  // Портал показывает раздел в своём меню: сообщаем ему текущую страницу техучёта
  useEffect(() => {
    if (EMBED && window.parent !== window) window.parent.postMessage({ type: 'dalacom-oss-route', hash: location.hash, page: route.page, id: route.id ?? null, user: user?.login ?? null }, location.origin);
  }, [route.page, route.id, user]);

  const hdr = (title: string, sub: ReactNode, right?: ReactNode) => <Hero title={title} sub={sub} right={right} compact />;
  if (!authReady) return <div className="lg-boot" aria-busy="true"><Emblem className="lg-boot__globe" /></div>;
  setPerms(user);
  // 15.12: inside the portal console the module never asks for a password — it asks the console to sign in again (single sign-on)
  if (!user && EMBED && window.top !== window) return <EmbedReauth kk={lang === 'kk'} />;
  if (!user) return <LoginScreen kk={lang === 'kk'} setLang={setLang} onLogin={(u) => { setUser(u); if (route.page === 'login' || !canSee(u.role_id, route.page)) go({ page: homeOf(u.role_id) }); }} />;

  return (
    <div className={`app${EMBED ? ' is-embed' : ''}`}>
      {!EMBED && <Header t={t} lang={lang} setLang={setLang} live={live} snap={snap}
        onPick={(r) => { if (r.kind === 'address') { setSite(r.id); go({ page: 'network' }); } else go(r.route!); }} />}
      <div className="w-shell">
        {!EMBED && <SideNav t={t} lang={lang} page={route.page} counts={counts} user={user} />}
        <main className="w-page" aria-busy={!snap} data-page={route.page}>
          {!snap ? <div className="w-loading">{t('loading')}</div> : (
            <>
              {!canSee(user.role_id, route.page) ? <NoAccess title={NO_ACCESS.t[lang === 'kk' ? 1 : 0]} text={NO_ACCESS.s[lang === 'kk' ? 1 : 0]} /> : <>
              {(['work', 'myday', 'materials', 'board'] as Page[]).includes(route.page) && <WorkPage lang={lang} snap={snap} user={user} id={route.id} go={go}
                mode={route.page as 'work'} header={(title, sub, right) => <Hero title={title} sub={sub} right={right} compact />} />}
              {route.page === 'faults' && <FaultsPage lang={lang} snap={snap} id={route.id} go={go} header={hdr} />}
              {route.page === 'limits' && <LimitsPage lang={lang} snap={snap} go={go} header={hdr} />}
              {route.page === 'uploads' && <UploadsPage lang={lang} snap={snap} user={user} tab={route.id} go={go} header={hdr} />}
              {route.page === 'overview' && <NetOverviewPage lang={lang} snap={snap} header={hdr} go={go} />}
              {route.page === 'atlas' && <AtlasPage lang={lang} snap={snap} header={hdr} go={go} id={route.id} />}
              {route.page === 'netedit' && <NetEditPage lang={lang} snap={snap} header={hdr} go={go} id={route.id} />}
              {route.page === 'main' && <Dispatch t={t} lang={lang} snap={snap} go={go} />}
              {route.page === 'network' && <Atlas t={t} lang={lang} snap={snap} portId={route.id} site={site} setSite={setSite} go={go} flash={flash} />}
              {route.page === 'equipment' && (route.id
                ? <Passport t={t} lang={lang} snap={snap} serial={route.id} go={go} />
                : <Registry t={t} lang={lang} snap={snap} go={go} />)}
              {route.page === 'issue' && <IssuePage lang={lang} snap={snap} header={hdr} />}
              {route.page === 'orders' && <Orders t={t} lang={lang} snap={snap} orderId={route.id} go={go} />}
              {route.page === 'log' && <Journal t={t} lang={lang} snap={snap} go={go} />}
              {route.page === 'map' && <SchemePage lang={lang} header={hdr} focus={route.id} live={<MapView snap={snap} focus={route.id} />} />}
              {route.page === 'integration' && <Integration t={t} lang={lang} snap={snap} tab={route.id} go={go} />}
              {route.page === 'profile' && user && <Profile snap={snap} user={user} onLogout={logout} section={route.id}
                header={<Hero title={lang === 'kk' ? 'Профиль және анықтамалық' : 'Профиль и справочник'} sub={<span>GPON · MVP · TM Forum · {lang === 'kk' ? 'жоба терминдері' : 'термины проекта'}</span>} />} />}
              </>}
            </>
          )}
        </main>
      </div>
      {toast && <Toast t={t} lang={lang} ev={toast.ev} key={toast.id} onClose={() => setToast(null)} />}
      {canDo('demoConsole') && <DemoPult />}
    </div>
  );
}

/* ═══════════════ Шапка (без изменений: в логотип прилетает глобус интро) ═══════════════ */

type Pick = { kind: 'address' | 'order' | 'ont' | 'port'; id: string; label: string; sub?: string; route?: Route };

function Header({ t, lang, setLang, live, snap, onPick }: { t: T; lang: Lang; setLang: (l: Lang) => void; live: boolean; snap: Snap | null; onPick: (p: Pick) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const results = useMemo<Pick[]>(() => {
    if (!snap || q.trim().length < 1) return [];
    const s = q.trim().toLowerCase();
    const r: Pick[] = [];
    for (const a of snap.addresses) if (`${a.address.id} ${a.address.name}`.toLowerCase().includes(s)) r.push({ kind: 'address', id: a.address.id, label: a.address.id, sub: a.address.name });
    for (const o of snap.orders) if (`${o.order_id} ${o.apartment ?? ''}`.toLowerCase().includes(s)) r.push({ kind: 'order', id: o.order_id, label: o.order_id, sub: `${addrShort(o.address.name)}${o.apartment ? `, ${aptLabel(lang, o.apartment)}` : ''}`, route: { page: 'orders', id: o.order_id } });
    for (const u of snap.units) if (s.length > 5 && (u.rka_id ?? '').toLowerCase().includes(s)) r.push({ kind: 'address', id: snap.addresses.find((a: any) => a.address.location_id === u.parent_id)?.address.id ?? '', label: u.rka_id, sub: u.full_name });
    const qs = s.replace(/^dalacom:ont:/, '');
    for (const tt of snap.terminals) if (tt.serial.toLowerCase().includes(qs)) r.push({ kind: 'ont', id: tt.serial, label: tt.serial, sub: TERMINAL_STATUS[lang][tt.status], route: { page: 'equipment', id: tt.serial } });
    for (const b of snap.boxes) for (const p of b.ports) if (`${p.id} ${b.name}-${p.number}`.toLowerCase().includes(s) && (s.length > 3)) r.push({ kind: 'port', id: p.id, label: `${b.name} · ${p.number}`, sub: PORT_STATE[lang][p.state], route: { page: 'network', id: p.id } });
    return r.slice(0, 8);
  }, [q, snap, lang]);
  const pick = (p?: Pick) => { if (!p) return; onPick(p); setQ(''); setOpen(false); (document.activeElement as HTMLElement)?.blur(); };

  return (
    <header className="header">
      <div className="header__inner">
        <a className="brand" href="#/" aria-label="DALACOM">
          <span id="brand-mark" className="brand__mark"><Wordmark className="brand__wm" alt="" /></span>
        </a>
        <div className="header__title">
          <h1 id="module-title" tabIndex={-1}>{t('module_title')}</h1>
        </div>
        <div className="search" role="search">
          <Icon name="search" />
          <input value={q} placeholder={t('search_ph')} aria-label={t('search_ph')}
            onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }}
            onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, results.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
              if (e.key === 'Enter') pick(results[hi]);
              if (e.key === 'Escape') { setQ(''); setOpen(false); }
            }} />
          {open && q && (
            <ul className="search__list" role="listbox">
              {results.length === 0 && <li className="search__empty">{t('search_empty')}</li>}
              {results.map((r, i) => (
                <li key={r.kind + r.id} role="option" aria-selected={i === hi} className={i === hi ? 'is-hi' : ''} onMouseDown={() => pick(r)}>
                  <span className={`search__kind k-${r.kind}`}>{r.kind === 'ont' ? 'ONT' : r.kind === 'order' ? t('order') : r.kind === 'port' ? t('port') : t('address')}</span>
                  <b>{r.label}</b><span className="search__sub">{r.sub}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="header__status">
          <span className={`live ${live ? 'is-on' : ''}`} title={live ? 'MCP → SSE /api/stream' : ''}><i />{live ? t('live_on') : t('live_off')}</span>
          <span className="mode" title={t('mode_hint')}>{t('mode_sim')}</span>
          <DemoSwitch lang={lang} />
        </div>
        <div className="lang-switch" role="group" aria-label={t('lang_label')}>
          <button type="button" className={`lang-btn ${lang === 'kk' ? 'is-active' : ''}`} aria-pressed={lang === 'kk'} onClick={() => setLang('kk')}>ҚАЗ</button>
          <button type="button" className={`lang-btn ${lang === 'ru' ? 'is-active' : ''}`} aria-pressed={lang === 'ru'} onClick={() => setLang('ru')}>РУС</button>
        </div>
      </div>
    </header>
  );
}

/* ═══════════════ Навигация (белое меню разделов, как на auyltelecom.kz) ═══════════════ */

function SideNav({ t, lang, page, counts, user }: { t: T; lang: Lang; page: Page; counts: any; user: User | null }) {
  // Вкладки и «Ещё» — строго по пакету (screens.ts); счётчики — как BADGE макета: пульт, аварии, расхождения
  const nav = navOf(user?.role_id);
  const badge = (p: Page): { n?: number; alert?: boolean } => {
    if (p === 'main') return { n: counts?.attention, alert: (counts?.attention ?? 0) > 0 };
    if (p === 'faults') return { n: counts?.faults, alert: (counts?.faults ?? 0) > 0 };
    if (p === 'uploads' && user?.role_id !== 'engineer') return counts?.dsc ? { n: counts.dsc, alert: true } : {};
    if (p === 'board') return { n: counts?.wfm, alert: (counts?.wfm ?? 0) > 0 };
    return {};
  };
  const groups: Array<[string | null, typeof nav.tabs]> = [[null, nav.tabs], ...(nav.more.length ? [[navLabel({ label: MORE_LABEL } as any, lang), nav.more] as [string, typeof nav.tabs]] : [])];
  return (
    <nav className="w-nav" aria-label="DALACOM">
      {groups.map(([g, items]) => (
        <div key={g ?? 'tabs'} className="w-nav__g">
          {g && <span className="w-nav__gl">{g}</span>}
          <ul>
            {items.map((it) => {
              const b = badge(it.p);
              return (
                <li key={it.p + it.label[0]}>
                  <a href={toHash({ page: it.p })} className={page === it.p ? 'is-on' : ''} aria-current={page === it.p ? 'page' : undefined} data-nav={it.p}>
                    <Icon name={it.icon} /><span className="w-nav__l">{navLabel(it, lang)}</span>
                    {b.n !== undefined && <span className={`w-nav__n ${b.alert ? 'is-alert' : ''}`}>{b.n}</span>}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div className="w-nav__user">
        {user && (
          <a href={toHash({ page: 'profile' })} className={`w-user ${page === 'profile' ? 'is-on' : ''}`} data-nav="profile" aria-current={page === 'profile' ? 'page' : undefined}>
            <span className="w-user__ava" aria-hidden="true">{user.login.slice(0, 1).toUpperCase()}</span>
            <span className="w-user__txt"><b>{user.login}</b><small>{t('profile_nav')}</small></span>
          </a>
        )}
      </div>
    </nav>
  );
}

/* ═══════════════ 1. Диспетчерская ═══════════════ */

type Queue = 'all' | 'in_progress' | 'attention' | 'done';

function NetStatus({ t, snap, go }: { t: T; snap: Snap; go: (r: Route) => void }) {
  const active = snap.incidents.filter((i: any) => i.status === 'active');
  if (!active.length) return <span className="a-net"><i className="a-pulse a-pulse--ok" />{t('no_incidents')}</span>;
  const affected = snap.orders.filter((o: any) => o.service.overlays?.some((x: any) => x.type === 'network_incident')).length;
  return (
    <span className="a-net a-net--bad" role="status">
      <i className="a-pulse a-pulse--bad" />{t('incident_line', { el: active.map((i: any) => i.element_id).join(', '), n: affected })}
      <button type="button" className="a-btn a-btn--onblue a-btn--sm" onClick={() => go({ page: 'network' })}>{t('open_atlas')} →</button>
    </span>
  );
}

function csvDownload(name: string, rows: string[][]) {
  const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const body = '﻿' + rows.map((r) => r.map((c) => esc(c ?? '')).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Счётчики очередей как путь заказа: Все → В работе → Завершены; «Требуют внимания» — отдельно, красным. */
function FlowStats({ t, value, onChange, n }: { t: T; value: Queue; onChange: (v: Queue) => void; n: (q: Queue) => number }) {
  const card = (v: Queue, tone?: Tone) => (
    <button key={v} type="button" data-q={v} aria-pressed={value === v} className={`${value === v ? 'is-on' : ''} ${tone ? `tone-${tone}` : ''}`} onClick={() => onChange(v)}>
      <b>{n(v)}</b><span>{t(`q_${v}`)}</span>
    </button>
  );
  const arrow = (k: string) => <i key={k} className="a-flow__arrow" aria-hidden="true"><Icon name="arrow" /></i>;
  const att = n('attention');
  return (
    <div className="a-stats a-stats--tabs a-flow" role="group" aria-label={t('ph_main')}>
      {card('all')}{arrow('a1')}{card('in_progress')}{arrow('a2')}{card('done')}
      <span className="a-flow__gap" aria-hidden="true" />
      {card('attention', att ? 'bad' : undefined)}
    </div>
  );
}

/** «Что требует внимания»: дом, квартира, проблема простыми словами и кто решает. */
function AttentionList({ t, lang, orders, go }: { t: T; lang: Lang; orders: any[]; go: (r: Route) => void }) {
  const kk = lang === 'kk';
  const place = (o: any) => {
    const parts = String(o.address.name).replace(/^Демо-ауыл,\s*/, '').split(',').map((x) => x.trim());
    const house = parts[0].startsWith('ЖК') ? parts[0] : parts.slice(0, 2).join(', ');
    const where = [o.address.entrance ? (kk ? `${o.address.entrance}-кіреберіс` : `подъезд ${o.address.entrance}`) : null, o.apartment ? aptLabel(lang, o.apartment) : null].filter(Boolean).join(', ');
    return { house, where };
  };
  const detail = (o: any) => {
    switch (o.work.reason) {
      case 'activation_failed': case 'line_offline': case 'discrepancy': return o.service.reason ?? '';
      case 'return_pending': return kk ? `${o.terminal.serial} инсталляторда, қоймаға қайтарылмаған` : `Роутер ${o.terminal.serial} у инсталлятора, на склад не вернули`;
      case 'address_unverified': return kk ? 'Мекенжай РКА-да жоқ, зерттелмеген — порт брондауға болмайды' : 'Адреса нет в РКА, не обследован — порт зарезервировать нельзя';
      case 'network_incident': return o.service.overlays?.find((x: any) => x.type === 'network_incident')?.note ?? '';
      case 'no_free_ports': return kk ? 'ОРК-да бос порт жоқ' : 'В ОРК подъезда нет свободных портов';
      default: return '';
    }
  };
  return (
    <section className="a-card a-att a-rise" data-testid="attention-list" aria-label={t('att_title')}>
      <h3 className="a-h3"><Icon name="alert" />{t('att_title')}<span className="a-count a-count--bad">{orders.length}</span></h3>
      <ul>
        {orders.map((o) => {
          const pl = place(o); const sev = ['activation_failed', 'network_incident', 'line_offline', 'discrepancy'].includes(o.work.reason) ? 'bad' : 'warn';
          return (
            <li key={o.key ?? o.order_id}>
              <a href={toHash(rowRoute(o))} className={`a-att__row is-${sev}`} data-order={o.order_id || undefined} data-line={o.line ? o.terminal.serial : undefined}
                onClick={(e) => { e.preventDefault(); go(rowRoute(o)); }}>
                <span className="a-att__where"><b>{pl.house}</b><small>{pl.where}</small></span>
                <span className="a-att__what"><b>{t(`reason_${o.work.reason}`)}</b>{detail(o) && <small>{detail(o)}</small>}</span>
                <span className="a-att__who"><small>{t('att_next')}</small><b>{o.work.next_step ? t(`next_${o.work.next_step}`) : '—'}</b><em>{o.work.owner ? t(`owner_${o.work.owner}`) : ''}</em></span>
                <span className="a-att__go"><span className="w-mono">{o.line || o.dsc ? o.terminal.serial : o.order_id}</span><Icon name="arrow" /></span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Dispatch({ t, lang, snap, go }: { t: T; lang: Lang; snap: Snap; go: (r: Route) => void }) {
  const [queue, setQueue] = useState<Queue>(() => (sessionStorage.getItem('dl-queue') as Queue) || 'all');
  const [site, setSite] = useState<string>(() => sessionStorage.getItem('dl-site') || '');
  useEffect(() => { try { sessionStorage.setItem('dl-queue', queue); sessionStorage.setItem('dl-site', site); } catch { /* noop */ } }, [queue, site]);
  const [q, setQ] = useState('');
  const inSite = siteMatch(snap, site);
  const dsc = useDscAlerts(snap, true);   // расхождения учёта — без привязки к дому, видны при выборе «все участки»
  const bySite = [...snap.orders, ...lineAlerts(snap), ...(site ? [] : dsc)].filter((o: any) => inSite(o) && matchOrder(o, q) > 0);
  const n = (q: Queue) => (q === 'all' ? bySite.length : bySite.filter((o: any) => o.work.queue === q).length);
  const rows = bySite.filter((o: any) => queue === 'all' || o.work.queue === queue).sort(sortOrders);

  const exportCsv = () => {
    const head = ['order_id', t('col_address'), t('apt_col'), t('col_stage'), t('reason_l'), t('next_action'), t('col_owner'), 'port_id', 'ont_serial', t('col_updated')];
    csvDownload(`dalacom-orders-${queue}-${new Date().toISOString().slice(0, 10)}.csv`, [head, ...rows.map((o: any) => [
      o.line ? `${t('line_no_contract')} ${o.terminal.serial}` : o.order_id, o.address.name, o.apartment ?? '', orderStage(lang, o).label,
      o.work.reason ? t(`reason_${o.work.reason}`) : '', o.work.next_step ? t(`next_${o.work.next_step}`) : '',
      o.work.owner ? t(`owner_${o.work.owner}`) : '', o.network?.port_id ?? '', o.terminal?.serial ?? '', o.last_change_at ?? '',
    ])]);
  };

  return (
    <>
      <Hero title={t('ph_main')} sub={<NetStatus t={t} snap={snap} go={go} />}
        stats={<FlowStats t={t} value={queue} onChange={setQueue} n={n} />} />
      {queue === 'all' && n('attention') > 0 && <AttentionList t={t} lang={lang} orders={bySite.filter((o: any) => o.work.queue === 'attention').sort(sortOrders)} go={go} />}
      <div className="a-card a-card--table a-rise">
        <div className="a-card__bar">
          <div className="a-card__tools">
            <SitePicker t={t} lang={lang} snap={snap} value={site} onChange={setSite} testid="site-picker" />
            <label className="a-search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('find_apt')} aria-label={t('find_apt')} data-testid="dispatch-search" /></label>
          </div>
          <button type="button" className="a-btn a-btn--ghost" onClick={exportCsv} data-testid="export-csv"><Icon name="download" />{t('export_csv')}</button>
        </div>
        <table className="w-table a-table w-table--orders" data-testid="orders-table">
          <thead><tr>
            <th>{t('order')}</th><th>{t('col_address')}</th><th>{t('col_stage')}</th><th className="w-col-next">{t('col_next')}</th><th>{t('col_owner')}</th><th className="w-num">{t('col_updated')}</th>
          </tr></thead>
          <tbody>
            {rows.map((o: any) => {
              const st = orderStage(lang, o); const w = o.work;
              const sev = w.queue === 'attention' ? (['activation_failed', 'network_incident', 'line_offline', 'discrepancy'].includes(w.reason) ? 'bad' : 'warn') : '';
              return (
                <tr key={o.key ?? o.order_id} className={sev ? `is-${sev}` : ''} data-order={o.order_id || undefined} data-line={o.line ? o.terminal.serial : undefined} data-queue={w.queue} onClick={() => go(rowRoute(o))}>
                  <td>{o.line || o.dsc
                    ? <a className="a-idlink a-linerow" href={toHash(rowRoute(o))} onClick={(e) => e.stopPropagation()}><small>{o.dsc ? t('reason_discrepancy') : t('line_no_contract')}</small><span className="w-mono">{o.terminal.serial}</span></a>
                    : <a className="w-mono a-idlink" href={toHash({ page: 'orders', id: o.order_id })} onClick={(e) => e.stopPropagation()}>{o.order_id}</a>}</td>
                  <td className="w-addr"><span>{addrTiny(o.address.name)}</span>{o.apartment && <b>{aptLabel(lang, o.apartment)}</b>}</td>
                  <td><Tag tone={st.tone}>{st.label}</Tag></td>
                  <td className="w-col-next">
                    {w.reason && <div className={`w-reason w-reason--${sev}`}>{t(`reason_${w.reason}`)}</div>}
                    <div className={w.reason ? 'w-next w-next--sub' : 'w-next'}>{w.next_step ? t(`next_${w.next_step}`) : <span className="w-muted">{t('no_action').split(' — ')[0]}</span>}</div>
                  </td>
                  <td>{w.owner ? <span className="a-owner">{t(`owner_${w.owner}`)}</span> : <span className="w-muted">—</span>}</td>
                  <td className="w-num w-mono w-muted">{stamp(o.last_change_at)}</td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={6} className="w-empty">{t('empty_queue')}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ═══════════════ 2. Атлас сети: дом → подъезды → квартиры → ОРК (из адресного справочника) ═══════════════ */

type AptState = 'on' | 'work' | 'bad' | 'req' | 'free1' | 'none';

/** Состояние квартиры: по заказу, иначе по линии застройщика (ONT стоит, абонента нет). */
function aptState(o: any | undefined, unit?: any): AptState {
  if (o && o.order_status !== 'cancelled') {
    if (o.work.queue === 'attention') return 'bad';
    if (o.service.status === 'active') return 'on';
    if (o.network?.port_id) return 'work';
    return 'req';
  }
  if (unit?.line?.ont_serial) return unit.line.service_status === 'activation_failed' ? 'bad' : 'free1';
  return 'none';
}
const aptTone = (st: AptState): Tone => (st === 'on' ? 'ok' : st === 'bad' ? 'bad' : st === 'none' ? 'mute' : st === 'free1' ? 'warn' : 'info');

/** Геоданные одной строкой: источник, точность, дата. */
function geoText(t: T, g: any) {
  if (!g || g.lat == null) return t('geo_none');
  return `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)} · ${t('geo_src', { src: g.source ?? '—', acc: g.accuracy_m ?? '—', d: g.measured_at ? dmy(g.measured_at) : '—' })}`;
}
/** Сколько осталось до конца резерва. */
function ttlText(t: T, until?: string | null) {
  if (!until) return t('reserved_no_ttl');
  const ms = Date.parse(until) - Date.now();
  if (ms <= 0) return t('reserved_expired');
  return `${full(until)} · ${t('reserved_left', { h: Math.floor(ms / 3_600_000), m: Math.floor((ms % 3_600_000) / 60_000) })}`;
}
const profileText = (t: T, p?: any) => (p ? `${p.name}` : '—');

function useHouses(snap: Snap) {
  return useMemo(() => {
    const locs = new Map<string, any>(snap.locations.map((l: any) => [l.id, l]));
    const buildings = snap.locations.filter((l: any) => l.level === 'building');
    const addrByLoc = new Map<string, any>(snap.addresses.map((a: any) => [a.address.location_id, a]));
    const houses = buildings.map((b: any) => {
      const ents = snap.locations.filter((l: any) => l.parent_id === b.id && l.level === 'entrance')
        .sort((x: any, y: any) => Number(x.number) - Number(y.number))
        .map((e: any) => ({ loc: e, addr: addrByLoc.get(e.id), units: snap.units.filter((u: any) => u.parent_id === e.id) }));
      const street = locs.get(b.parent_id);
      return { b, street, ents, self: addrByLoc.get(b.id), units: ents.reduce((n: number, e: any) => n + e.units.length, 0) };
    });
    return houses;
  }, [snap]);
}

/* ═══════════════ Атлас: «что это за звено» и «почему красное» ═══════════════ */

type ChainKey = 'olt' | 'odf' | 'splitter' | 'box' | 'ont';
const CHAIN_INFO: Record<ChainKey, { title: string; what: string; why: string }> = {
  olt: { title: 'OLT — Optical Line Terminal', what: 'Оборудование оператора на узле связи. С него начинается оптическая сеть абонентов: каждый PON-порт OLT — отдельная ветка, которая через сплиттер обслуживает несколько квартир.',
    why: 'Без OLT нет сигнала. Если PON-порт падает, без связи остаются все квартиры этой ветки — поэтому авария на PON затрагивает сразу весь подъезд.' },
  odf: { title: 'ОРШ — оптический распределительный шкаф', what: 'Шкаф на участке сети, где магистральное волокно от узла соединяется и расходится по направлениям. Внутри стоят сплиттеры.',
    why: 'Нужен, чтобы из одного кабеля от узла завести сигнал в несколько домов и подъездов и обслуживать соединения в одном месте.' },
  splitter: { title: 'Сплиттер — оптический разветвитель', what: 'Пассивное устройство без электропитания: один вход от PON-порта, несколько выходов (1×4, 1×8, 1×16). Каждый выход заведён в отдельный порт ОРК.',
    why: 'Благодаря ему один порт OLT обслуживает несколько абонентов. Сколько выходов — столько портов ОРК можно «завести в линию».' },
  box: { title: 'ОРК — оптическая распределительная коробка', what: 'Коробка в подъезде (обычно на щите этажа) с точками подключения квартир. В нашей ОРК 18 физических портов.',
    why: 'От порта ОРК инсталлятор ведёт кабель в квартиру. Подключить можно только порт, заведённый в линию (соединён с выходом сплиттера) и исправный.' },
  ont: { title: 'ONT — Optical Network Terminal (роутер)', what: 'Оптический терминал в квартире абонента. В него приходит кабель от порта ОРК; от него — Wi-Fi и LAN.',
    why: 'Это то, что учитывает УТО: каждый ONT по серийному номеру — где он, у кого, на каком порту и в какой квартире.' },
};

function ChainInfo({ k, snap, box, port, term, onClose }: { k: ChainKey; snap: Snap; box: any; port: any; term: any; onClose: () => void }) {
  const p = box.path;
  const info = CHAIN_INFO[k];
  const [whyOpen, setWhyOpen] = useState(false);
  useEffect(() => setWhyOpen(false), [k]);
  const sameSplitter = snap.boxes.filter((b: any) => b.path?.splitter?.id === p.splitter.id);
  const sameOdf = snap.boxes.filter((b: any) => b.path?.odf?.id === p.odf.id);
  const sameOlt = snap.boxes.filter((b: any) => b.path?.olt?.id === p.olt.id);
  const inc = (id: string) => (box.incidents ?? []).some((i: any) => i.element_id === id || i.element_id.startsWith(`${id}/`));
  const facts: Array<[string, ReactNode]> = [];
  if (k === 'olt') {
    const pons = [...new Set(sameOlt.map((b: any) => b.path.olt_port.name))].sort();
    facts.push(['Узел', 'Демо-узел связи (на карте — фиолетовая метка)'], ['Ветка этого подъезда', `${p.olt_port.name} → ${p.splitter.name} → ${box.name}`],
      ['Ёмкость', ports(p.olt.capacity, 'PON-')], ['PON-портов в работе', `${pons.length}: ${pons.join(', ')} · свободно ${p.olt.capacity - pons.length}`], ['Подъездов от этого OLT', String(sameOlt.length)],
      ['Состояние', inc(p.olt.id) || inc(p.olt_port.id) ? <b className="a-bad">Авария</b> : <b className="a-ok">Работает</b>]);
  } else if (k === 'odf') {
    const spl = [...new Map(sameOdf.map((b: any) => [b.path.splitter.id, b.path.splitter])).values()] as any[];
    facts.push(['Шкаф', `${p.odf.name} · на ${ports(p.odf.capacity)}`], ['Ветка этого подъезда', `порт ${pad2(p.odf.port)} из ${p.odf.capacity}`], ['Сплиттеров внутри', spl.map((s) => `${s.name} (${String(s.ratio).replace('x', '×')})`).join(', ')],
      ['Обслуживает ОРК', sameOdf.map((b: any) => b.name).join(', ')]);
  } else if (k === 'splitter') {
    const used = sameSplitter.reduce((n: number, b: any) => n + b.ports.filter((x: any) => x.splitter_output != null).length, 0);
    const busy = sameSplitter.reduce((n: number, b: any) => n + b.ports.filter((x: any) => x.splitter_output != null && x.state !== 'free').length, 0);
    facts.push(['Тип', `${p.splitter.name} · ${String(p.splitter.ratio).replace('x', '×')}`], ['Вход', `${p.olt.name} · ${p.olt_port.name}`],
      ['Выходов заведено в ОРК', `${used} из ${p.splitter.outputs}`], ['Из них заняты абонентами', `${busy}, свободно ${used - busy}`],
      ['Ведёт в', sameSplitter.map((b: any) => b.name).join(', ')], ...(port?.splitter_output ? [['Выбранный порт', `выход ${port.splitter_output} → ${box.name}, порт ${port.number}`] as [string, ReactNode]] : []));
  } else if (k === 'box') {
    const c = box.counts;
    facts.push(['Где стоит', box.location ?? '—'], ['Спецификация', box.spec_id], ['Физических портов', String(c.physical)],
      ['Заведено в линию', `${c.lit} (по числу выходов сплиттера)`], ['Свободно / занято / резерв', `${c.available} / ${c.occupied} / ${c.reserved}`], ['Не заведено', `${c.not_lit} — подключить нельзя`]);
  } else if (term) {
    facts.push(['Серийный номер', <Id v={term.serial} t={(s: string) => s} href={toHash({ page: 'equipment', id: term.serial })} />], ['Модель', term.model],
      ['Статус', term.status_label], ['Где', term.location?.text ?? '—']);
  }
  return (
    <section className="a-card a-chaininfo a-rise" data-testid="chain-info" data-chain={k}>
      <button type="button" className="mp-back" onClick={onClose}><Icon name="back" />К квартирам и портам</button>
      <span className="a-kicker">Звено цепочки подключения</span>
      <h3>{info.title}</h3>
      <p className="a-chaininfo__what">{info.what}</p>
      {k === 'ont' && !term && <p className="a-note">Выберите порт ОРК или квартиру — покажу, какой роутер на ней стоит.</p>}
      {facts.length > 0 && <dl className="mp-facts">{facts.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>}
      <div className={`a-cwhy ${whyOpen ? 'is-open' : ''}`}>
        <button type="button" className="a-cwhy__btn" onClick={() => setWhyOpen((x) => !x)} aria-expanded={whyOpen} data-testid="chain-why">
          <span>Зачем стоит {info.title.split(' — ')[0]}</span><i className="a-cwhy__chev" aria-hidden="true" />
        </button>
        {whyOpen && <p className="a-cwhy__txt" data-testid="chain-why-text">{info.why}</p>}
      </div>
      {k === 'olt' && <a className="mp-link" href="#/map">Показать узел на карте →</a>}
      {k === 'ont' && term && <a className="mp-link" href={toHash({ page: 'equipment', id: term.serial })}>Паспорт роутера →</a>}
    </section>
  );
}

/** «Почему красное»: причина, что сделать, кто отвечает; для линии без абонента — повторная проверка через MCP. */
function WhyRed({ t, order, line, devices }: { t: T; order: any; line: any; devices?: Record<string, any> }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<string | null>(null);
  let info: { reason: string; detail?: string | null; next: string; owner: string; ont?: string } | null = null;
  if (order && order.work?.queue === 'attention') {
    info = { reason: t(`reason_${order.work.reason}`), detail: order.work.reason === 'activation_failed' ? order.service.reason : order.service.overlays?.[0]?.note,
      next: order.work.next_step ? t(`next_${order.work.next_step}`) : '—', owner: order.work.owner ? t(`owner_${order.work.owner}`) : '—',
      ont: order.work.reason === 'activation_failed' ? order.terminal?.serial : undefined };
  } else if (!order && line?.service_status === 'activation_failed') {
    info = { reason: 'Роутер не в сети — интернет в квартире не работает', detail: line.service_reason,
      next: 'Проверить питание роутера в квартире и регистрацию ONT на OLT, затем повторить активацию', owner: t('owner_network'), ont: line.ont_serial };
  }
  if (!info) return null;
  const recheck = async () => {
    setBusy(true); setRes(null);
    try {
      const r = await fetch('/api/recheck', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order ? { order_id: order.order_id } : { ont_serial: info!.ont }) });
      const j = await r.json();
      setRes(j.ok ? 'Проверка прошла: роутер зарегистрировался, услуга активна.' : (j.error?.message ?? 'Не удалось'));
    } catch { setRes('Нет связи с сервером'); } finally { setBusy(false); }
  };
  return (
    <div className="a-why" data-testid="why-red">
      <span className="a-why__t"><Icon name="alert" />Почему красное</span>
      <b>{info.reason}</b>
      {info.detail && <p>{info.detail}</p>}
      {(() => { const sn = info.ont ?? order?.terminal?.serial ?? line?.ont_serial; const dl = sn ? deviceLine(devices?.[sn]) : null;
        return dl ? <p className="a-why__dev" data-testid="why-tr069"><a href={toHash({ page: 'equipment', id: sn })}>{dl}</a></p> : null; })()}
      <dl className="mp-facts"><div><dt>Что сделать</dt><dd>{info.next}</dd></div><div><dt>Кто отвечает</dt><dd className="a-owner">{info.owner}</dd></div></dl>
      {info.ont && canDo('simulate_activation') && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={busy} onClick={recheck} data-testid="why-recheck">{busy ? 'Проверяем…' : 'Проверить ещё раз (симулятор)'}</button>}
      {res && <p className="a-why__res">{res}</p>}
    </div>
  );
}

/** 15.12: шкаф адреса известен по исполнительной схеме — обследование подтверждается из консоли (MCP confirm_survey), ожидающим заказам бронируется порт */
function SurveyConfirm({ addressId, kk }: { addressId: string; kk: boolean }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async () => {
    setBusy(true); setRes(null);
    try {
      const r = await fetch('/api/survey/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address_id: addressId }) });
      const j = await r.json();
      if (!r.ok) { setRes({ ok: false, text: j?.error?.message ?? (kk ? 'Орындалмады' : 'Не получилось') }); return; }
      const got = (j.reserved ?? []).filter((x: any) => x.ok), bad = (j.reserved ?? []).filter((x: any) => !x.ok);
      const parts = [kk ? 'Зерттеу расталды.' : 'Обследование подтверждено.'];
      if (got.length) parts.push((kk ? 'Порт брондалды: ' : 'Порт забронирован: ') + got.map((x: any) => `${x.order_id}${x.port ? ` — порт ${x.port}` : ''}`).join(', ') + '.');
      if (bad.length) parts.push((kk ? 'Брондалмады: ' : 'Не забронирован: ') + bad.map((x: any) => `${x.order_id} — ${x.error?.message ?? x.error?.code ?? ''}`).join('; '));
      setRes({ ok: !bad.length, text: parts.join(' ') });
    } catch { setRes({ ok: false, text: kk ? 'Сервер жауап бермеді' : 'Сервер не ответил' }); }
    finally { setBusy(false); }
  };
  return (<>
    <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={busy} onClick={run} data-testid="survey-confirm">
      <Icon name="check" />{busy ? (kk ? 'Растап жатырмыз…' : 'Подтверждаем…') : (kk ? 'Зерттеуді растау және порт брондау' : 'Подтвердить обследование и забронировать порт')}</button>
    {res && <p className={res.ok ? 'a-ok' : 'a-warn'} role="status">{res.text}</p>}
  </>);
}

function Atlas({ t, lang, snap, portId, site, setSite, go, flash }: { t: T; lang: Lang; snap: Snap; portId?: string; site: string; setSite: (s: string) => void; go: (r: Route) => void; flash: Set<string> }) {
  const kk = lang === 'kk';
  const houses = useHouses(snap);
  const [selUnit, setSelUnit] = useState<string | null>(null);
  const [chain, setChain] = useState<ChainKey | null>(null);       // открытое звено цепочки
  const [hlApt, setHlApt] = useState<AptState | null>(null);      // подсветка квартир по состоянию
  const [hlPort, setHlPort] = useState<string | null>(null);      // подсветка портов по состоянию
  useEffect(() => { setChain(null); }, [portId]);
  useEffect(() => { if (portId) setSelUnit(null); }, [portId]);
  const portBox = portId ? snap.boxes.find((b: any) => b.ports.some((p: any) => p.id === portId)) : null;
  // Шкаф улицы обслуживает много домов: адрес порта — по заказу на порту или по помещению линии, иначе обследованный дом этого шкафа
  const portRow = portBox ? portBox.ports.find((p: any) => p.id === portId) : null;
  const portUnit = portRow?.unit_id ? snap.units.find((u: any) => u.id === portRow.unit_id) : null;
  const portAddr = (portRow?.order_id ? snap.orders.find((o: any) => o.order_id === portRow.order_id)?.address?.id : null)
    ?? (portUnit ? snap.addresses.find((a: any) => a.address.location_id === portUnit.parent_id)?.address.id : null)
    ?? (portRow?.unit_id ? snap.addresses.find((a: any) => a.address.location_id === portRow.unit_id)?.address.id : null);
  const addrId = portBox ? (portAddr ?? snap.addresses.find((a: any) => a.serving_box_id === portBox.id && a.feasibility !== 'requires_check')?.address.id
    ?? snap.addresses.find((a: any) => a.serving_box_id === portBox.id)?.address.id ?? site) : site;
  useEffect(() => { if (addrId !== site) setSite(addrId); }, [addrId]); // eslint-disable-line
  const a = snap.addresses.find((x: any) => x.address.id === addrId) ?? snap.addresses[0];
  const house = houses.find((h: any) => h.ents.some((e: any) => e.addr?.address.id === a.address.id) || h.self?.address.id === a.address.id) ?? houses[0];

  // Заказы по квартирам (действующий заказ важнее отменённого)
  const byUnit = new Map<string, any>();
  for (const o of snap.orders) {
    if (!o.unit?.id) continue;
    const prev = byUnit.get(o.unit.id);
    if (!prev || (prev.order_status === 'cancelled' && o.order_status !== 'cancelled')) byUnit.set(o.unit.id, o);
  }
  const pickHouse = (v: string) => {
    setSelUnit(null);
    const h = houses.find((x: any) => x.b.id === v);
    if (!h) return;
    const first = h.ents[0];
    setSite(first?.addr?.address.id ?? h.self?.address.id ?? site); go({ page: 'network' });
  };
  // Многоквартирные дома (с подъездами) — вкладками; частные дома с. Маншук — выпадающим списком, чтобы не ломать вёрстку
  const village = houses.filter((h: any) => !h.ents.length);
  const blocks = houses.filter((h: any) => h.ents.length > 0).sort((x: any, y: any) => y.units - x.units);   // крупный ЖК первым
  // ЖК: «ул. Целинная, д. 2 — 18-квартирный дом» (каз.: «ул. Целинная, 2 — 18 пәтерлі үй»)
  const mduName = (h: any) => (kk ? String(h.b.name).replace(/^(\d+)-квартирный дом$/, '$1 пәтерлі үй') : h.b.name);
  const mduTitle = (h: any) => `${h.street?.name}, ${kk ? '' : 'д. '}${h.b.number}${h.b.name && !String(h.b.name).startsWith('д.') ? ` — ${mduName(h)}` : ''}`;
  const switcher = (
    <div className="a-house-switch">
      <Seg<string> label={t('houses_l')} value={house.b.id} onChange={pickHouse}
        items={blocks.map((h: any) => ({ v: h.b.id, label: mduTitle(h) }))} />
      {village.length > 0 && (
        <select className="a-house-select" aria-label={kk ? 'Мәншүк ауылының үйлері' : 'Дома с. Маншук'} data-testid="house-select-manshuk"
          value={village.some((h: any) => h.b.id === house.b.id) ? house.b.id : ''} onChange={(e) => e.target.value && pickHouse(e.target.value)}>
          <option value="">{kk ? `Мәншүк ауылы — үйді таңдаңыз (${village.length})` : `с. Маншук — выберите дом (${village.length})`}</option>
          {village.map((h: any) => <option key={h.b.id} value={h.b.id}>{h.b.full_name.replace(/^с\. Маншук,\s*/, '')}</option>)}
        </select>
      )}
    </div>
  );
  const meta = (
    <div className="a-house__meta" data-testid="house-meta">
      <span><em>{t('rka_l')}</em>{house.b.rka_id ? <Id v={house.b.rka_id} t={t} /> : <b className="a-warn">{t('rka_none')}</b>}</span>
      <span><em>{t('geo_l')}</em><a className="a-house__geo" href="#/map" title="Показать на карте">{geoText(t, house.b.geo)} →</a></span>
      <span><em>{kk ? 'Дереккөзі' : 'Источник записи'}</em><b>{t(`origin_${house.b.origin}`)}</b></span>
      {house.b.developer && <span><em>{t('developer_l')}</em><b>{house.b.developer}</b></span>}
    </div>
  );

  // Смена дома или подъезда сбрасывает подсветку и открытое звено
  useEffect(() => { setHlApt(null); setHlPort(null); setChain(null); }, [house.b.id, a.serving_box_id]);
  const box0 = snap.boxes.find((b: any) => b.id === a.serving_box_id);
  if (!house.ents.length && (a.feasibility === 'requires_check' || !box0)) {
    const waiting = snap.orders.filter((o: any) => o.address.id === a.address.id);
    return (
      <>
        <Hero title={house.b.full_name} sub={<span>{FEASIBILITY[lang].requires_check}</span>} right={switcher} />
        <section className="a-card a-card--warn a-rise" data-testid="scheme-unavailable">
          <h3 className="a-h3"><Icon name="alert" />{t('scheme_unavailable')}</h3>
          {meta}
          <div className="a-facts a-facts--3">
            <div><span>{t('reason_l')}</span><b>{a.reason}</b></div>
            <div><span>{t('next_action')}</span><b>{t('next_survey_address')}</b></div>
            <div><span>{t('responsible')}</span><b className="a-owner">{t('owner_tech_accounting')}</b></div>
          </div>
          {waiting.length > 0 && (<>
            <h4 className="a-h4">{t('waiting_orders')}</h4>
            <div className="a-chips">{waiting.map((o: any) => (
              <a key={o.order_id} className="a-btn a-btn--ghost a-btn--sm" href={toHash({ page: 'orders', id: o.order_id })}><span className="w-mono">{o.order_id}</span>{aptLabel(lang, o.apartment)}</a>
            ))}</div>
          </>)}
          <div className="a-survey">
            <div><b>Как снять «Требуется проверка»</b><span>Техник выезжает на адрес, ставит точку GPS и подтверждает обследование: какая ОРК и сколько портов. После этого заказ подключается обычным путём.</span></div>
            {a.serving_box_id && canDo('confirm_survey') && <SurveyConfirm addressId={a.address.id} kk={kk} />}
            {a.address.id === 'ADDR-MNS-001' && canDo('demoConsole') && <button type="button" className="a-btn a-btn--primary a-btn--sm a-pultbtn" onClick={() => openPultFor('survey')} data-testid="survey-pult"><Icon name="mcp" />Провести обследование через пульт</button>}
          </div>
        </section>
      </>
    );
  }

  const box = snap.boxes.find((b: any) => b.id === a.serving_box_id);
  const port = portId && box ? box.ports.find((p: any) => p.id === portId) : null;
  const order = port?.order_id ? snap.orders.find((o: any) => o.order_id === port.order_id) : null;
  const term = port?.ont_serial ? snap.terminals.find((x: any) => x.serial === port.ont_serial) : (order?.terminal?.serial ? snap.terminals.find((x: any) => x.serial === order.terminal.serial) : null);
  const curUnit = selUnit ?? port?.unit_id ?? order?.unit?.id ?? null;
  const p = box.path;
  const inc = new Set((box.incidents ?? []).map((i: any) => i.element_id));
  const down = (id: string) => inc.has(id);
  const allUnits = house.ents.flatMap((e: any) => e.units);
  const cnt = (s: AptState) => allUnits.filter((u: any) => aptState(byUnit.get(u.id), u) === s).length;
  const freePorts = house.ents.reduce((n: number, e: any) => n + (e.addr?.available_ports ?? 0), 0);
  const pre = house.b.build_model === 'preinstalled';

  const clickUnit = (e: any, u: any) => {
    setChain(null);
    const o = byUnit.get(u.id);
    const live = o && o.order_status !== 'cancelled' ? o : null;
    const portOf = live?.network?.port_id ?? u.line?.port_id;
    if (portOf) { go({ page: 'network', id: portOf }); setSelUnit(u.id); }
    else { if (e.addr) setSite(e.addr.address.id); setSelUnit(u.id); if (portId) go({ page: 'network' }); }
  };

  return (
    <>
      <Hero title={house.ents.length ? mduTitle(house) : (house.street ? `${house.street.name}, ${house.b.number ?? 'б/н'}` : house.b.full_name)} sub={<span>{house.ents.length ? <>{house.street?.name}, {house.b.number} · {kk ? `${house.ents.length} кіреберіс · ${house.units} пәтер` : `${house.ents.length} ${house.ents.length === 1 ? 'подъезд' : 'подъезда'} · ${house.units} квартир`} · </> : <>{kk ? 'Жеке үй' : 'Частный дом'} · </>}{t(`building_${house.b.build_model}`)}</span>} right={switcher} />

      {house.ents.length > 0 && <section className="a-card a-house a-rise" aria-label={house.b.full_name} data-testid="house" data-model={house.b.build_model}>
        {meta}
        <div className="a-house__sum" role="group" aria-label="Показать квартиры по состоянию">
          {(pre ? ['on', 'work', 'bad', 'free1'] : ['on', 'work', 'bad', 'req', 'none'] as AptState[]).map((k) => (
            <button key={k} type="button" className={`a-sumbtn ${hlApt === k ? 'is-on' : ''}`} aria-pressed={hlApt === k} onClick={() => setHlApt(hlApt === k ? null : k as AptState)} data-hl={k}
              title={hlApt === k ? 'Показать все квартиры' : 'Подсветить только такие квартиры'}>
              <i className={`ap-key ap-${k}`} />{t(`ap_${k}`)}{k !== 'none' && <b>{cnt(k as AptState)}</b>}
            </button>
          ))}
          {!pre && <span className="a-house__free">{t('free_ports_total')}: <b>{freePorts}</b></span>}
        </div>
        <div className={`a-house__grid ${hlApt ? 'has-hl' : ''}`} style={{ ['--ents' as any]: house.ents.length }}>
          {house.ents.map((e: any) => {
            const on = e.addr?.address.id === a.address.id;
            const floors = Math.max(...e.units.map((u: any) => u.floor ?? 1));
            const cov = e.addr?.coverage;
            return (
              <div key={e.loc.id} className={`a-ent ${on ? 'is-on' : ''}`}>
                <button type="button" className="a-ent__h" onClick={() => { setSelUnit(null); if (e.addr) setSite(e.addr.address.id); go({ page: 'network' }); }} aria-pressed={on}>
                  <b>{kk ? `${e.loc.number}-кіреберіс` : `Подъезд ${e.loc.number}`}</b>
                  <span>{e.addr?.box?.name} · {pre ? `${e.addr?.lines?.without_subscriber ?? 0} ${t('ap_free1')}` : t('free_n', { n: e.addr?.available_ports ?? 0 })}</span>
                  {cov && <small title={t('coverage_l')}>{t('coverage_l')}: {cov.apartments} / {cov.lit_ports}</small>}
                </button>
                <div className="a-ent__floors">
                  {Array.from({ length: floors }, (_, i) => floors - i).map((fl) => (
                    <div key={fl} className="a-floor">
                      <span className="a-floor__n">{fl}</span>
                      {e.units.filter((u: any) => u.floor === fl).map((u: any) => {
                        const o = byUnit.get(u.id);
                        const st = aptState(o, u);
                        const sel = curUnit === u.id;
                        return (
                          <button key={u.id} type="button" className={`a-apt ap-${st} ${sel ? 'is-sel' : ''} ${hlApt && hlApt !== st ? 'is-dim' : ''}`} data-apt={u.number} data-state={st} aria-pressed={sel}
                            aria-label={`${aptLabel(lang, u.number)}: ${t(`ap_${st}`)}${o ? `, ${o.order_id}` : ''}`} title={o ? `${o.order_id} · ${orderStage(lang, o).label}` : t(`ap_${st}`)}
                            onClick={() => clickUnit(e, u)}>{u.number}</button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>}

      <div className="w-atlas">
        <section className="a-card a-rise" aria-label={t('faceplate')}>
          <div className="a-card__bar a-card__bar--flat">
            <h3 className="a-h3">{a.address.entrance ? <>{kk ? `${a.address.entrance}-кіреберіс` : `Подъезд ${a.address.entrance}`} · </> : null}{box.name}</h3>
            <span className="w-muted">{t('free_n', { n: box.counts.available })} · {box.counts.lit}/{box.counts.physical} {t('kpi_lit').toLowerCase()} · {box.spec_id}</span>
          </div>
          <ol className="a-path a-path--click" data-testid="scheme">
            {([
              // Формат «ёмкость / номер»: сколько всего портов у звена / через какой идёт эта ветка
              ['olt', down(p.olt.id) || down(p.olt_port.id), false, p.olt.name, `PON ${p.olt.capacity ?? '—'}/${pad2(p.olt_port.number)}`, `${ports(p.olt.capacity, 'PON-')} на OLT, ветка идёт через PON-${pad2(p.olt_port.number)}`],
              ...(p.odf.id ? [['odf', down(p.odf.id), false, p.odf.name, `${p.odf.capacity ?? '—'}/${p.odf.port ? pad2(p.odf.port) : '—'}`, `Шкаф на ${ports(p.odf.capacity)}, ветка в порту ${p.odf.port ?? '—'}`]] : []),
              ['splitter', down(p.splitter.id), !!port?.splitter_output, p.splitter.name, `${String(p.splitter.ratio).replace('x', '×')}${port?.splitter_output ? `/${pad2(port.splitter_output)}` : ''}`, `Делит сигнал на ${p.splitter.outputs}${port?.splitter_output ? `, этот порт — выход ${port.splitter_output}` : ''}`],
              ['box', down(p.box.id), true, box.name, `${box.counts.physical}/${port ? pad2(port.number) : '—'}`, `Коробка на ${ports(box.counts.physical)}${port ? `, выбран порт ${port.number}` : ''}`],
              ['ont', false, !!term, 'ONT', term?.serial ?? '—', term ? `Роутер ${term.serial}` : 'Выберите порт с роутером'],
            ] as Array<[ChainKey, boolean, boolean, string, string, string]>).map(([key, alarm, hot, label, val, tip]) => (
              <li key={key} className={`${alarm ? 'is-alarm' : ''} ${hot ? 'is-hot' : ''} ${chain === key ? 'is-open' : ''}`}>
                <button type="button" onClick={() => setChain(chain === key ? null : key)} aria-pressed={chain === key} data-chain={key} title={`${tip}. Нажмите — что это и зачем стоит`}>
                  <span>{label}</span><b className={key === 'ont' ? 'w-mono' : ''}>{val}</b><i className="a-path__q">?</i>
                </button>
              </li>
            ))}
          </ol>
          <div className="a-ports" data-testid="ports">
            {box.ports.map((x: any) => (
              <button key={x.id} type="button" className={`w-jack st-${x.state} ${port?.number === x.number ? 'is-sel' : ''} ${flash.has(x.id) ? 'is-flash' : ''} ${x.state === 'occupied' && !x.order_id ? 'is-line' : ''} ${hlPort && hlPort !== (x.state === 'occupied' && !x.order_id ? 'line' : x.state) ? 'is-dim' : ''}`}
                data-port={x.number} data-state={x.state} aria-pressed={port?.number === x.number}
                aria-label={`${t('port')} ${pad2(x.number)}: ${PORT_STATE[lang][x.state]}${x.apartment ? `, ${aptLabel(lang, x.apartment)}` : ''}`}
                title={PORT_STATE[lang][x.state]} onClick={() => { setChain(null); go({ page: 'network', id: x.id }); }}>
                <span className="w-jack__n">{pad2(x.number)}</span>
                <span className="w-jack__s">{x.apartment ? aptLabel(lang, x.apartment) : x.splitter_output ? `S${x.splitter_output}` : '—'}</span>
              </button>
            ))}
          </div>
          <ul className="w-legend w-legend--click">
            {[...['free', 'reserved', 'occupied', 'not_lit', 'faulty'], ...(pre ? ['line'] : [])].map((k) => (
              <li key={k}><button type="button" className={hlPort === k ? 'is-on' : ''} aria-pressed={hlPort === k} onClick={() => setHlPort(hlPort === k ? null : k)} data-hl-port={k}>
                <span className={`w-key st-${k}`} />{k === 'line' ? t('ap_free1_hint') : PORT_STATE[lang][k]}<b>{box.ports.filter((x: any) => (x.state === 'occupied' && !x.order_id ? 'line' : x.state) === k).length}</b>
              </button></li>
            ))}
          </ul>
        </section>

        {chain ? <ChainInfo k={chain} snap={snap} box={box} port={port} term={term} onClose={() => setChain(null)} /> : port ? (
          <section className={`a-card a-portcard tone-${portTone(port.state)} a-rise`} aria-live="polite" data-testid="port-card">
            <div className="a-portcard__head">
              <span className="a-kicker">{t('port_conn')}</span>
              <div className="a-portcard__id"><span className="w-mono">{box.name} · {pad2(port.number)}</span><Tag tone={portTone(port.state)} big>{PORT_STATE[lang][port.state]}</Tag></div>
            </div>
            <div className="a-facts">
              <div><span>{t('spl_output_l')}</span><b className="w-mono">{port.splitter_output ? `${p.splitter.name} · ${port.splitter_output}` : '—'}</b></div>
              {port.line_id && <div><span>{t('line_id_l')}</span><b><Id v={port.line_id} t={t} /></b></div>}
              {port.state === 'reserved' && <div><span>{t('reserved_until')}</span><b data-testid="port-ttl">{ttlText(t, port.reserved_until)}</b></div>}
              {port.state === 'free' && <div><span>{t('can_reserve')}</span><b className="a-ok">{port.available ? t('yes') : t('no')}</b></div>}
              {port.apartment && <div><span>{t('apt_col')}</span><b>{aptLabel(lang, port.apartment)}</b></div>}
              {(order || port.ont_serial) && <>
                {order && <div><span>{t('order')}</span><b><Id v={order.order_id} t={t} href={toHash({ page: 'orders', id: order.order_id })} /></b></div>}
                <div><span>ONT</span><b>{term ? <Id v={term.serial} t={t} href={toHash({ page: 'equipment', id: term.serial })} /> : <span className="w-muted">{t('no_ont')}</span>}</b></div>
                {order && <div><span>{t('service_l')}</span><b>{order.service.status ? <Tag tone={svcTone(order.service.status)}>{SERVICE_STATUS[lang][order.service.status]}</Tag> : <span className="w-muted">{t('service_none')}</span>}</b></div>}
              </>}
            </div>
            <WhyRed t={t} devices={snap.devices} order={order} line={port.unit_id ? allUnits.find((u: any) => u.id === port.unit_id)?.line : null} />
            {port.state === 'free' && <p className="a-note">{t('reserve_via')}</p>}
            {port.state === 'occupied' && !port.order_id && allUnits.find((u: any) => u.id === port.unit_id)?.line?.service_status === 'active' && <p className="a-note">{t('line_free_text')}</p>}
            {port.state === 'occupied' && !port.order_id && port.unit_id && allUnits.find((u: any) => u.id === port.unit_id)?.line?.service_status === 'active' && canDo('demoConsole') && (
              <button type="button" className="a-btn a-btn--primary a-btn--sm a-pultbtn" onClick={() => openPultFor('developer', port.unit_id)} data-testid="port-pult"><Icon name="mcp" />Подключить жильца через пульт</button>
            )}
            {port.state === 'not_lit' && <p className="a-note"><b>{t('can_reserve')}: {t('no')}.</b> {t('not_lit_text')}</p>}
            {port.state === 'faulty' && <p className="a-note"><b>{t('can_reserve')}: {t('no')}.</b> {t('faulty_text')}</p>}
            {order && <a className="a-btn a-btn--primary a-btn--sm" href={toHash({ page: 'orders', id: order.order_id })}>{t('open_order')} →</a>}
          </section>
        ) : (
          <AptCard t={t} lang={lang} unit={curUnit ? allUnits.find((u: any) => u.id === curUnit) : null} order={curUnit ? byUnit.get(curUnit) : null} box={box} pre={pre} />
        )}
      </div>
    </>
  );
}

function AptCard({ t, lang, unit, order, box, pre }: { t: T; lang: Lang; unit: any; order: any; box: any; pre: boolean }) {
  if (!unit) return (
    <section className="a-card a-aptcard a-rise" data-testid="apt-card">
      <span className="a-kicker">{t('apt_col')}</span>
      <p className="a-aptcard__hint">{t('pick_apt')}</p>
    </section>
  );
  const live = order && order.order_status !== 'cancelled' ? order : null;
  const st = aptState(order, unit);
  const line = unit.line;
  return (
    <section className={`a-card a-aptcard ap-card-${st} a-rise`} data-testid="apt-card" data-unit={unit.id}>
      <span className="a-kicker">{unit.full_name.split(',').slice(0, -1).join(',')}</span>
      <div className="a-portcard__id"><span className="a-aptcard__n">{aptLabel(lang, unit.number)}</span><Tag tone={aptTone(st)} big>{t(`ap_${st}`)}</Tag></div>
      <div className="a-facts">
        <div><span>{t('rka_l')}</span><b>{unit.rka_id ? <Id v={unit.rka_id} t={t} /> : t('rka_none')}</b></div>
        <div><span>{t('floor_l')}</span><b>{unit.floor ?? '—'}</b></div>
        {line?.ont_serial && <>
          <div><span>ONT</span><b><Id v={line.ont_serial} t={t} href={toHash({ page: 'equipment', id: line.ont_serial })} /></b></div>
          <div><span>{t('profile_l')}</span><b>{profileText(t, line.profile)}</b></div>
          {line.line_id && <div><span>{t('line_id_l')}</span><b><Id v={line.line_id} t={t} /></b></div>}
        </>}
        {live && <>
          <div><span>{t('order')}</span><b><Id v={live.order_id} t={t} href={toHash({ page: 'orders', id: live.order_id })} /></b></div>
          <div><span>{t('next_action')}</span><b>{live.work.next_step ? t(`next_${live.work.next_step}`) : '—'}</b></div>
        </>}
        {!live && !line && !pre && <div><span>{t('free_ports_box', { box: box.name })}</span><b className={box.counts.available ? 'a-ok' : ''}>{box.counts.available}</b></div>}
      </div>
      {live && <a className="a-btn a-btn--primary a-btn--sm" href={toHash({ page: 'orders', id: live.order_id })}>{t('open_order')} →</a>}
      {!live && line?.ont_serial && <p className="a-note">{t('line_free_text')} <code>{t('line_register_via')}</code></p>}
      {!live && !line && <p className="a-note">{order ? t('cancelled_l') + '. ' : ''}{box.counts.available ? t('apt_can_connect') : t('apt_no_ports')}</p>}
      {!pre && !line && (!order || order.order_status === 'new' || order.order_status === 'cancelled') && box.counts.available > 0 && canDo('demoConsole') && (
        <button type="button" className="a-btn a-btn--primary a-btn--sm a-pultbtn" onClick={() => openPultFor('classic', unit.id)} data-testid="apt-pult"><Icon name="mcp" />Подключить через пульт</button>
      )}
      {pre && !live && line?.ont_serial && line.service_status === 'active' && canDo('demoConsole') && (
        <button type="button" className="a-btn a-btn--primary a-btn--sm a-pultbtn" onClick={() => openPultFor('developer', unit.id)} data-testid="apt-pult"><Icon name="mcp" />Подключить через пульт</button>
      )}
    </section>
  );
}

function ChainNode({ k, v, s, alarm, hot, mono }: { k: string; v: string; s?: string; alarm?: boolean; hot?: boolean; mono?: boolean }) {
  return (
    <li className={`a-cn ${alarm ? 'is-alarm' : ''} ${hot ? 'is-hot' : ''}`}>
      <span className="a-cn__k">{k}</span>
      <b className={`a-cn__v ${mono ? 'w-mono' : ''}`}>{v}</b>
      {s && <span className="a-cn__s">{s}</span>}
    </li>
  );
}

/* ═══════════════ 3. УТО: реестр и паспорт ═══════════════ */

function locationOf(t: T, lang: Lang, tt: any, snap: Snap): { main: string; note?: string } {
  const loc = tt.location;
  if (!loc) return { main: '—' };
  if (loc.kind === 'warehouse') {
    const ret = [...tt.history].reverse().find((h: any) => h.action === 'returned');
    return { main: t('at_wh', { wh: t('warehouse') }), note: ret ? t('accepted_on', { d: full(ret.at) }) : undefined };
  }
  if (loc.kind === 'installer') {
    const who = (snap.installers.find((i: any) => i.id === loc.id)?.name ?? loc.id).replace(/^Инсталлятор\s+/, '');
    return { main: t('at_inst', { who }), note: tt.status === 'issued' ? undefined : t('not_accepted') };
  }
  return { main: `${addrShort(tt.address?.name)}${tt.apartment ? `, ${aptLabel(lang, tt.apartment)}` : ''}`, note: `${tt.box?.name ?? ''} · ${t('port')} ${pad2(tt.port?.number ?? '')}` };
}


/** 14.12: «Склад и оборудование» — экран по макету: заголовок, склады, показатели, вкладки, плашки неподтверждённых документов, таблица
 *  с поиском, фильтрами и страницами (web/src/uto.tsx UtoPanel). Прежние баннер, схема «по рукам» и реестр свёрнуты в него. */
function Registry({ lang, snap }: { t: T; lang: Lang; snap: Snap; go: (r: Route) => void }) {
  return <UtoPanel lang={lang} snap={snap} />;
}

function Passport({ t, lang, snap, serial }: { t: T; lang: Lang; snap: Snap; serial: string; go: (r: Route) => void }) {
  const tt = snap.terminals.find((x: any) => x.serial.toLowerCase() === serial.toLowerCase());
  const back = <a className="a-btn a-btn--onblue" href={toHash({ page: 'equipment' })}><Icon name="back" />{t('back_registry')}</a>;
  if (!tt) return (<><Hero title={t('ph_equipment')} right={back} /><div className="a-card w-empty">{t('not_found')}: <span className="w-mono">{serial}</span></div></>);
  const loc = locationOf(t, lang, tt, snap);
  const order = tt.order_id ? snap.orders.find((o: any) => o.order_id === tt.order_id) : null;
  const pending = tt.status === 'removed' || tt.status === 'return_pending';
  return (
    <>
      <Crumbs items={[{ label: t('nav_equipment'), to: { page: 'equipment' } }, { label: tt.serial }]} />
      <Hero kicker={`${t(`kind_${tt.kind}`)} · ${tt.model}`} title={<span className="w-mono a-hero__serial">{tt.serial}</span>} right={<><PassportActions lang={lang} snap={snap} tt={tt} />{back}</>}
        stats={<div className="a-hero__status"><Tag tone={termTone(tt.status)} big>{TERMINAL_STATUS[lang][tt.status]}</Tag></div>} />
      <section className="a-card a-loc a-rise" data-testid="terminal-card" data-serial={tt.serial}>
        <span className={`a-loc__ico ${pending ? 'is-warn' : ''}`}><Icon name={tt.location?.kind === 'warehouse' ? 'box' : tt.location?.kind === 'installer' ? 'user' : 'home'} /></span>
        <div className="a-loc__txt">
          <span className="a-kicker">{t('location_now')}</span>
          <b data-testid="passport-location">{loc.main}</b>
          {loc.note && <span className={pending ? 'a-warn' : 'w-muted'}>{loc.note}</span>}
        </div>
        <div className="a-facts a-facts--4">
          {tt.location?.kind !== 'installer' && <div><span>{t('installer')}</span><b>{tt.installer?.name ? tt.installer.name.replace(/^Инсталлятор\s+/, '') : '—'}</b></div>}
          <div><span>{t('order')}</span><b>{tt.order_id ? <Id v={tt.order_id} t={t} href={toHash({ page: 'orders', id: tt.order_id })} /> : '—'}</b></div>
          <div><span>{t('box')} / {t('port')}</span><b>{tt.port ? <a className="w-mono" href={toHash({ page: 'network', id: tt.port.id })}>{tt.box?.name} · {pad2(tt.port.number)}</a> : '—'}</b></div>
          <div><span>{t('service_l')}</span><b>{order?.service.status ? <Tag tone={svcTone(order.service.status)}>{SERVICE_STATUS[lang][order.service.status]}</Tag> : '—'}</b></div>
        </div>
      </section>
      {tt.status === 'installed' && <DeviceMgmt dev={snap.devices?.[tt.serial]} />}
      <section className="a-card a-passport a-rise" data-testid="passport-spec">
        <div className="a-facts a-facts--4">
          <div><span>{t('spec_l')}</span><b>{tt.spec ? <>{tt.spec.name}<small className="w-sub w-mono">{tt.spec.id}</small></> : '—'}</b></div>
          {tt.spec?.attrs?.max_speed_mbps && <div><span>{t('profile_l')}</span><b>до {tt.spec.attrs.max_speed_mbps} {t('mbps')} · {tt.spec.attrs.wifi}</b></div>}
          <div><span>{t('ownership_l')}</span><b>{t(`own_${tt.ownership}`)}</b></div>
          {tt.unit && <div><span>{t('rka_l')}</span><b>{tt.unit.rka_id ? <Id v={tt.unit.rka_id} t={t} /> : '—'}</b></div>}
          {tt.unit?.floor && <div><span>{t('floor_l')}</span><b>{tt.unit.floor}</b></div>}
          {tt.line_id && <div><span>{t('line_id_l')}</span><b><Id v={tt.line_id} t={t} /></b></div>}
        </div>
        {tt.qr_payload && (
          <figure className="a-qrbox" data-testid="ont-qr">
            <QrCode value={tt.qr_payload} />
            <figcaption><b>{t('qr_l')}</b><span className="w-mono">{tt.qr_payload}</span><small>{t('qr_hint')}</small></figcaption>
          </figure>
        )}
      </section>
      <section className="a-card a-rise">
        <h3 className="a-h3">{t('history_l')}</h3>
        <ol className="a-tl" data-testid="history">
          {tt.history.map((h: any, i: number) => (
            <li key={i} className={`a-tl__i a-${h.action} ${i === tt.history.length - 1 ? 'is-last' : ''}`}>
              <time className="w-mono">{full(h.at)}</time>
              <span className="a-tl__dot" />
              <div className="a-tl__body">
                <b>{HISTORY_ACTION[lang][h.action] ?? h.action}</b>
                <div className="a-tl__d">
                  {h.order_id && <a className="w-mono" href={toHash({ page: 'orders', id: h.order_id })}>{h.order_id}</a>}
                  {h.box_name && <span>{h.box_name} · {t('port')} {pad2(h.port_number)}</span>}
                  {(h.action === 'received' || h.action === 'returned') && <span>{h.warehouse_name ?? t('warehouse')}</span>}
                  {h.installer_name && h.action !== 'returned' && h.action !== 'received' && <span>{h.installer_name}</span>}
                  {h.document_ref && <span title={t('doc_l')}>{h.document_ref}</span>}
                  {h.note && h.action === 'transferred' && <span>{h.note}</span>}
                  <ActorChip actor={h.actor} />
                </div>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/* ═══════════════ 4. Заказы: ход подключения ═══════════════ */

function Orders({ t, lang, snap, orderId, go }: { t: T; lang: Lang; snap: Snap; orderId?: string; go: (r: Route) => void }) {
  const sorted = [...snap.orders].sort(sortOrders);
  const o = orderId ? snap.orders.find((x: any) => x.order_id.toLowerCase() === orderId.toLowerCase()) : sorted[0];
  const [site, setSite] = useState<string>(() => o?.address.id ?? '');
  useEffect(() => { if (o && site && !siteMatch(snap, site)(o)) setSite(o.address.id); }, [o?.order_id]); // eslint-disable-line
  const scope = sorted.filter(siteMatch(snap, site));
  return (
    <>
      <OrderFinder t={t} lang={lang} snap={snap} site={site} setSite={setSite} scope={scope} current={o} go={go} />
      {o ? <div className="w-odetail"><OrderDetail t={t} lang={lang} o={o} snap={snap} go={go} /></div>
        : <div className="a-card w-empty">{t('not_found')}: <span className="w-mono">{orderId}</span></div>}
    </>
  );
}

function OrderFinder({ t, lang, snap, site, setSite, scope, current, go }: { t: T; lang: Lang; snap: Snap; site: string; setSite: (s: string) => void; scope: any[]; current: any; go: (r: Route) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const results = useMemo(() => !q.trim() ? [] : scope.map((x: any) => [matchOrder(x, q), x] as [number, any]).filter(([m]) => m > 0)
    .sort((a, b) => b[0] - a[0] || (parseInt(a[1].apartment ?? '0', 10) - parseInt(b[1].apartment ?? '0', 10))).slice(0, 8).map(([, x]) => x), [q, scope]);
  const pick = (x?: any) => { if (!x) return; go({ page: 'orders', id: x.order_id }); setQ(''); setOpen(false); };
  const idx = current ? scope.findIndex((x: any) => x.order_id === current.order_id) : -1;
  const prev = idx > 0 ? scope[idx - 1] : null;
  const next = idx >= 0 && idx < scope.length - 1 ? scope[idx + 1] : null;
  return (
    <div className="a-finder" data-testid="order-finder">
      <SitePicker t={t} lang={lang} snap={snap} value={site} testid="order-site"
        onChange={(v) => { setSite(v); const first = snap.orders.filter(siteMatch(snap, v)).sort(sortOrders)[0]; if (first) go({ page: 'orders', id: first.order_id }); }} />
      <div className="a-finder__q">
        <label className="a-search"><Icon name="search" />
          <input value={q} placeholder={t('find_apt')} aria-label={t('find_apt')} data-testid="order-search" role="combobox" aria-expanded={open && !!q} aria-controls="order-results"
            onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, results.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
              if (e.key === 'Enter') pick(results[hi]);
              if (e.key === 'Escape') { setQ(''); setOpen(false); }
            }} />
        </label>
        {open && q && (
          <ul className="a-finder__list" id="order-results" role="listbox">
            {!results.length && <li className="a-finder__empty">{t('search_empty')}</li>}
            {results.map((x: any, i: number) => {
              const st = orderStage(lang, x);
              return (
                <li key={x.order_id} role="option" aria-selected={i === hi} className={i === hi ? 'is-hi' : ''} onMouseDown={() => pick(x)} onMouseEnter={() => setHi(i)}>
                  <b>{aptLabel(lang, x.apartment) || '—'}</b><span className="w-mono">{x.order_id}</span><span className="a-finder__addr">{addrTiny(x.address.name)}</span><Tag tone={st.tone}>{st.label}</Tag>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="a-pager" role="group" aria-label={t('orders_list')}>
        {prev ? <a className="a-pager__btn" href={toHash({ page: 'orders', id: prev.order_id })} title={`${prev.order_id} · ${aptLabel(lang, prev.apartment)}`}><Icon name="back" /></a> : <span className="a-pager__btn is-off"><Icon name="back" /></span>}
        <span className="a-pager__n"><b>{idx + 1}</b> / {scope.length}</span>
        {next ? <a className="a-pager__btn a-pager__btn--next" href={toHash({ page: 'orders', id: next.order_id })} title={`${next.order_id} · ${aptLabel(lang, next.apartment)}`}><Icon name="back" /></a> : <span className="a-pager__btn a-pager__btn--next is-off"><Icon name="back" /></span>}
      </div>
    </div>
  );
}

function OrderDetail({ t, lang, o, snap }: { t: T; lang: Lang; o: any; snap: Snap; go: (r: Route) => void }) {
  const w = o.work; const n = o.network; const te = o.terminal; const s = o.service;
  const st = orderStage(lang, o);
  const sev = w.queue === 'attention' ? (w.reason === 'activation_failed' || w.reason === 'network_incident' ? 'bad' : 'warn') : w.queue === 'done' ? 'ok' : 'info';
  const term = te.serial ? snap.terminals.find((x: any) => x.serial === te.serial) : null;
  const installer = te.installer_id ? (snap.installers.find((i: any) => i.id === te.installer_id)?.name ?? '').replace(/^Инсталлятор\s+/, '') : null;
  const events = snap.events.filter((e: any) => e.order_id === o.order_id).sort((a: any, b: any) => b.at.localeCompare(a.at) || b.id - a.id);
  // Готовая линия застройщика: вместо «резерв / выдача / монтаж» — «линия готова / ONT в квартире / договор».
  const ntr = o.no_truck_roll;
  const steps: Array<[string, boolean]> = [['j_checked', o.journey.address_checked && w.reason !== 'address_unverified'], [ntr ? 'j_line' : 'j_reserved', o.journey.port_reserved], [ntr ? 'j_ont_home' : 'j_issued', o.journey.terminal_issued], [ntr ? 'j_contract' : 'j_installed', o.journey.installed], ['j_activated', o.journey.activated]];
  const doneN = steps.filter(([, d]) => d).length;
  const addr = addrShort(o.address.name);
  return (
    <>
      <Crumbs items={[{ label: t('nav_orders'), to: { page: 'orders' } }, { label: o.order_id }]} />
      <Hero compact kicker={<><span className="w-mono">{o.order_id}</span>{o.customer ? ` · ${o.customer}` : ''}{o.tariff ? ` · ${o.tariff}` : ''}</>}
        title={addr} accent={o.apartment ? aptLabel(lang, o.apartment) : undefined}
        right={<><a className="a-btn a-btn--onblue" href={toHash({ page: 'main' })}><Icon name="back" />{t('nav_main')}</a></>}
        stats={<div className="a-hero__status"><Tag tone={st.tone} big>{st.label}</Tag>{o.no_truck_roll && <span title={t('no_truck_roll_hint')} data-testid="no-truck-roll"><Tag tone="info" big>{t('no_truck_roll')}</Tag></span>}{o.unit?.rka_id && <span className="a-hero__rka">{t('rka_l')} <span className="w-mono">{o.unit.rka_id}</span></span>}</div>} />

      <section className={`a-card a-decide sev-${sev} a-rise`} data-testid="order-card" data-order={o.order_id}>
        {w.reason && (
          <div className={`a-decide__reason is-${sev}`} data-testid="order-reason">
            <span className="a-decide__ico"><Icon name="alert" /><i className="a-halo" /></span>
            <div><span className="a-kicker">{t('reason_l')}</span><b>{t(`reason_${w.reason}`)}</b>{w.reason === 'activation_failed' && s.reason && <p>{s.reason}</p>}</div>
          </div>
        )}
        <div className="a-decide__row">
          <div className="a-decide__next">
            <span className="a-kicker">{t('next_action')}</span>
            <b className="a-shine-text" data-testid="order-next">{w.next_step ? t(`next_${w.next_step}`) : t('no_action')}</b>
          </div>
          <div className="a-decide__owner">
            <span className="a-kicker">{w.reason ? t('hand_to') : t('responsible')}</span>
            <b data-testid="order-owner">{w.owner ? t(`owner_${w.owner}`) : '—'}</b>
          </div>
        </div>
        <div className="a-progress" aria-label={t('progress')}>
          <div className="a-progress__track"><i style={{ width: `${(Math.max(doneN - 1, 0) / 4) * 100}%` }} className={s.status === 'activation_failed' ? 'is-bad' : ''} /></div>
          <ol>
            {steps.map(([k, ok], i) => {
              const cur = !ok && steps.slice(0, i).every(([, d]) => d);
              const bad = i === 4 && s.status === 'activation_failed';
              return <li key={k} className={bad ? 'is-bad' : ok ? 'is-done' : cur ? 'is-cur' : ''}><i>{bad ? '!' : ok ? <Icon name="check" /> : i + 1}</i><span>{bad ? t('s5_title') : t(k)}</span></li>;
            })}
          </ol>
        </div>
      </section>

      <div className="a-res3">
        <section className={`a-card a-res tone-${n.port_state ? portTone(n.port_state) : 'mute'} a-rise`} data-row="port">
          <div className="a-res__h"><span className="a-res__ico a-res__ico--pic"><Pic3d name="connector" /></span><h3>{t('res_port')}</h3><Tag tone={n.port_state ? portTone(n.port_state) : 'mute'}>{n.port_state ? PORT_STATE[lang][n.port_state] : (o.order_status === 'cancelled' ? t('cancelled_l') : t('not_reserved'))}</Tag></div>
          {n.port_id ? <>
            <a className="a-res__big w-mono" href={toHash({ page: 'network', id: n.port_id })}>{n.box_name} · {pad2(n.port_number)}</a>
            <div className="a-facts">
              <div><span>{t('spl_output_l')}</span><b className="w-mono">{n.splitter_output}</b></div>
              {n.port_state === 'reserved' && <div><span>{t('reserved_until')}</span><b data-testid="order-ttl">{ttlText(t, n.reserved_until)}</b></div>}
              {n.line_id && <div><span>{t('line_id_l')}</span><b><Id v={n.line_id} t={t} /></b></div>}
              {o.installed_at && <div><span>{t('install_done')}</span><b className="w-mono">{full(o.installed_at)}</b></div>}
            </div>
          </> : <p className="a-res__empty">—</p>}
        </section>
        <section className={`a-card a-res tone-${te.status ? termTone(te.status) : 'mute'} a-rise`} data-row="ont">
          <div className="a-res__h"><span className="a-res__ico a-res__ico--pic"><Pic3d name="ont" /></span><h3>{t('res_equipment')}</h3><Tag tone={te.status ? termTone(te.status) : 'mute'}>{te.status ? TERMINAL_STATUS[lang][te.status] : t('no_ont')}</Tag></div>
          {te.serial ? <>
            <span className="a-res__big"><Id v={te.serial} t={t} href={toHash({ page: 'equipment', id: te.serial })} /></span>
            <div className="a-facts"><div><span>{t('installer')}</span><b>{o.no_truck_roll ? t('no_truck_roll') : (installer || '—')}</b></div><div><span>{t('model_l')}</span><b>{term?.model ?? '—'}</b></div>{te.ownership && <div><span>{t('ownership_l')}</span><b>{t(`own_${te.ownership}`)}</b></div>}</div>
          </> : <p className="a-res__empty">—</p>}
        </section>
        <section className={`a-card a-res tone-${svcTone(s.status)} a-rise`} data-row="service">
          <div className="a-res__h"><span className="a-res__ico a-res__ico--pic"><Pic3d name="drop" /></span><h3>{t('res_service')}</h3><Tag tone={svcTone(s.status)}>{s.status ? SERVICE_STATUS[lang][s.status] : SERVICE_STATUS[lang].none}</Tag></div>
          {s.status ? <>
            <span className="a-res__big">{s.source ? <span data-testid="service-source">{SOURCE[lang][s.source]}</span> : '—'}</span>
            <div className="a-facts">
              {s.profile && <div><span>{t('profile_l')}</span><b data-testid="service-profile">{s.profile.name}</b></div>}
              <div><span>{t('when_l')}</span><b className="w-mono">{full(s.updated_at)}</b></div>
              {s.event_id && <div><span>{t('col_event')}</span><b><Id v={s.event_id} t={t} /></b></div>}
            </div>
            {s.overlays?.map((x: any) => <p key={x.type} className="a-note a-warn">{x.type === 'network_incident' ? t('overlay_incident') : t('overlay_block')} — {t('overlay_note')}</p>)}
          </> : <p className="a-res__empty">{t('service_none')}</p>}
        </section>
      </div>

      <section className="a-card a-rise">
        <h3 className="a-h3">{t('order_events')}<span className="a-count">{events.length}</span></h3>
        <ol className="a-tl a-tl--compact">
          {events.map((e: any, i: number) => (
            <li key={e.id} className={`a-tl__i a-${e.action} ${i === 0 ? 'is-last' : ''}`}>
              <time className="w-mono">{stamp(e.at)}</time>
              <span className="a-tl__dot" />
              <div className="a-tl__body"><b>{eventText(lang, e)}</b><div className="a-tl__d"><span>{e.source ? SOURCE[lang][e.source] ?? e.source : t(`ch_${e.channel}`)}</span>{e.tool && e.channel !== 'seed' && <code>{e.tool}</code>}</div></div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/* ═══════════════ QR-наклейка ONT ═══════════════ */

function QrCode({ value, size = 132 }: { value: string; size?: number }) {
  const path = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value); qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c},${r}h1v1h-1z`;
    return { d, n };
  }, [value]);
  return (
    <svg className="a-qr" width={size} height={size} viewBox={`-2 -2 ${path.n + 4} ${path.n + 4}`} role="img" aria-label={value} shapeRendering="crispEdges">
      <rect x="-2" y="-2" width={path.n + 4} height={path.n + 4} fill="#fff" />
      <path d={path.d} fill="#0A1F44" />
    </svg>
  );
}

/* ═══════════════ 6. Интеграция: шина событий, каталог, адресный справочник ═══════════════ */

const TOPIC_API: Record<string, string> = {
  'dalacom.resource.reservation': 'TMF685', 'dalacom.resource.inventory': 'TMF639', 'dalacom.service.inventory': 'TMF638', 'dalacom.resource.alarm': 'TMF642',
};

function Integration({ t, lang, snap, tab, go }: { t: T; lang: Lang; snap: Snap; tab?: string; go: (r: Route) => void }) {
  const cur = tab === 'catalog' || tab === 'locations' ? tab : 'bus';
  const bus = snap.bus;
  const total = bus.topics.reduce((n: number, x: any) => n + x.messages, 0);
  return (
    <>
      <Hero title={t('ph_integration')} sub={<span>TM Forum ODA · TMF673 · TMF634 · TMF639 · TMF685 · TMF638 · TMF642</span>}
        stats={<HeroStats label={t('ph_integration')} value={cur} onChange={(v) => go({ page: 'integration', id: v })} items={[
          { v: 'bus', n: total, label: t('tab_bus') },
          { v: 'catalog', n: snap.catalog.resource_specifications.length, label: t('tab_catalog') },
          { v: 'locations', n: snap.units.length, label: t('tab_locations') },
        ]} />} />
      {cur === 'bus' && <BusView t={t} lang={lang} bus={bus} />}
      {cur === 'catalog' && <CatalogView t={t} snap={snap} />}
      {cur === 'locations' && <LocationsView t={t} lang={lang} snap={snap} go={go} />}
    </>
  );
}

function BusView({ t, lang, bus }: { t: T; lang: Lang; bus: any }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <section className="a-card a-rise" data-testid="bus">
        <div className="a-card__bar a-card__bar--flat">
          <h3 className="a-h3">{t('bus_title')}</h3>
          <span className="w-muted">{t('bus_published')}: <b>{bus.outbox.published}</b> · {t('bus_pending')}: <b className={bus.outbox.pending ? 'a-warn' : ''}>{bus.outbox.pending}</b></span>
        </div>
        <p className="a-note">{t('bus_sub')}</p>
        <div className="a-topics">
          {bus.topics.map((x: any) => (
            <div key={x.topic} className="a-topic" data-topic={x.topic}>
              <span className="a-kicker">{TOPIC_API[x.topic]}</span>
              <b className="w-mono">{x.topic.replace('dalacom.', '')}</b>
              <span><b>{x.messages}</b> {t('bus_messages')} · offset {x.last_offset}</span>
            </div>
          ))}
        </div>
      </section>
      <div className="w-split">
        <section className="a-card a-card--table a-rise">
          <h3 className="a-h3 a-h3--pad">{t('bus_consumers')}</h3>
          <table className="w-table a-table" data-testid="consumers">
            <thead><tr><th>group</th><th>{t('topic_l')}</th><th className="w-num">offset</th><th className="w-num">{t('bus_lag')}</th></tr></thead>
            <tbody>{bus.consumers.map((c: any) => (
              <tr key={c.group_id + c.topic}><td className="w-mono">{c.group_id}</td><td className="w-mono w-muted">{c.topic.replace('dalacom.', '')}</td>
                <td className="w-num w-mono">{c.committed}</td><td className="w-num"><Tag tone={c.lag ? 'warn' : 'ok'}>{c.lag}</Tag></td></tr>
            ))}</tbody>
          </table>
        </section>
        <section className="a-card a-card--table a-rise">
          <h3 className="a-h3 a-h3--pad">{t('bus_recent')}<span className="a-count">{bus.recent.length}</span></h3>
          <table className="w-table a-table w-table--bus" data-testid="bus-recent">
            <thead><tr><th className="w-num">{t('col_time')}</th><th>{t('type_l')}</th><th>{t('key_l')}</th><th className="w-num">offset</th></tr></thead>
            <tbody>{bus.recent.map((m: any) => {
              const k = `${m.topic}:${m.offset}`;
              return [
                <tr key={k} onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k}>
                  <td className="w-num w-mono w-muted">{stamp(m.published_at)}</td>
                  <td><b className="w-mono">{m.event_type}</b><small className="w-sub">{eventText(lang, { action: m.event.title, order_id: m.event.event[Object.keys(m.event.event)[0]]?.order_id, ont_serial: m.event.event[Object.keys(m.event.event)[0]]?.ont_serial, data: m.event.event[Object.keys(m.event.event)[0]], summary: m.event.description })}</small></td>
                  <td className="w-mono">{m.key ?? '—'}</td>
                  <td className="w-num w-mono">{m.topic.split('.').pop()}:{m.offset}</td>
                </tr>,
                open === k && <tr key={`${k}-p`} className="w-payload"><td colSpan={4}><pre>{JSON.stringify(m.event, null, 2)}</pre></td></tr>,
              ];
            })}
            {!bus.recent.length && <tr><td colSpan={4} className="w-empty"><b>{t('no_events')}</b><br /><span className="w-muted">{t('bus_empty_hint')}</span></td></tr>}</tbody>
          </table>
        </section>
      </div>
    </>
  );
}

function CatalogView({ t, snap }: { t: T; snap: Snap }) {
  const c = snap.catalog;
  return (
    <div className="w-split">
      <section className="a-card a-card--table a-rise" data-testid="catalog">
        <h3 className="a-h3 a-h3--pad">{t('catalog_title')}</h3>
        <table className="w-table a-table">
          <thead><tr><th>ID</th><th>{t('spec_l')}</th><th>{t('kind_l')}</th><th className="w-num">{t('instances_l')}</th></tr></thead>
          <tbody>{c.resource_specifications.map((s: any) => (
            <tr key={s.id}><td className="w-mono">{s.id}</td>
              <td>{s.name}<small className="w-sub">{Object.entries(s.attrs).map(([k, v]) => `${k}: ${v}`).join(' · ')}</small></td>
              <td className="w-mono w-muted">{s.category}</td><td className="w-num"><b>{s.instances}</b></td></tr>
          ))}</tbody>
        </table>
      </section>
      <section className="a-card a-card--table a-rise">
        <h3 className="a-h3 a-h3--pad">{t('catalog_profiles')}</h3>
        <table className="w-table a-table">
          <thead><tr><th>ID</th><th>{t('profile_l')}</th><th className="w-num">↓ / ↑ {t('mbps')}</th></tr></thead>
          <tbody>{c.service_profiles.map((p: any) => (
            <tr key={p.id}><td className="w-mono">{p.id}</td><td>{p.name} <Tag tone={p.kind === 'welcome' ? 'warn' : 'info'}>{p.kind === 'welcome' ? t('welcome_l') : t('tariff_l')}</Tag></td>
              <td className="w-num w-mono">{p.down_mbps} / {p.up_mbps}</td></tr>
          ))}</tbody>
        </table>
      </section>
    </div>
  );
}

function LocationsView({ t, lang, snap, go }: { t: T; lang: Lang; snap: Snap; go: (r: Route) => void }) {
  const kids = (id: string | null) => snap.locations.filter((l: any) => l.parent_id === id);
  const unitsOf = (id: string) => snap.units.filter((u: any) => u.parent_id === id).length;
  const addrOf = (id: string) => snap.addresses.find((a: any) => a.address.location_id === id);
  const Node = ({ l, depth }: { l: any; depth: number }): ReactNode => {
    const a = addrOf(l.id);
    return (
      <>
        <tr data-level={l.level}>
          <td style={{ paddingLeft: `${12 + depth * 18}px` }}><span className="a-lvl">{l.level}</span> <b>{l.name}</b></td>
          <td className="w-mono">{l.rka_id ?? <span className="w-muted">—</span>}</td>
          <td>{t(`origin_${l.origin}`)}</td>
          <td className="w-muted">{l.level === 'building' ? geoText(t, l.geo) : l.level === 'entrance' ? t('units_n', { n: unitsOf(l.id) }) : ''}</td>
          <td>{a ? <a className="w-mono" href="#/network" onClick={(e) => { e.preventDefault(); go({ page: 'network' }); }}>{a.address.id}</a> : <span className="w-muted">—</span>}</td>
        </tr>
        {kids(l.id).map((c: any) => <Node key={c.id} l={c} depth={depth + 1} />)}
      </>
    );
  };
  return (
    <section className="a-card a-card--table a-rise" data-testid="locations">
      <h3 className="a-h3 a-h3--pad">{t('loc_title')}</h3>
      <p className="a-note a-note--pad">{t('loc_sub')}</p>
      <table className="w-table a-table w-table--tree">
        <thead><tr><th>{lang === 'kk' ? 'Деңгей' : 'Уровень'}</th><th>{t('rka_l')}</th><th>{lang === 'kk' ? 'Дереккөзі' : 'Источник'}</th><th>{t('geo_l')}</th><th>{lang === 'kk' ? 'Қызмет нүктесі' : 'Точка обслуживания'}</th></tr></thead>
        <tbody>{kids(null).map((l: any) => <Node key={l.id} l={l} depth={0} />)}</tbody>
      </table>
    </section>
  );
}

/* ═══════════════ 5. Журнал ═══════════════ */

function Journal({ t, lang, snap }: { t: T; lang: Lang; snap: Snap; go: (r: Route) => void }) {
  const [ch, setCh] = useState('');
  const [q, setQ] = useState('');
  const s = q.trim().toLowerCase();
  const cnt = (c: string) => snap.events.filter((e: any) => !c || e.channel === c).length;
  const list = snap.events.filter((e: any) => (!ch || e.channel === ch) && (!s || `${e.order_id ?? ''} ${e.ont_serial ?? ''} ${e.port_id ?? ''}`.toLowerCase().includes(s)))
    .sort((a: any, b: any) => b.at.localeCompare(a.at) || b.id - a.id);
  let lastDay = '';
  return (
    <>
      <Hero title={t('ph_log')}
        stats={<HeroStats label={t('col_source')} value={ch} onChange={setCh} items={[
          { v: 'mcp', n: cnt('mcp'), label: t('ev_mcp') },
          { v: 'integration', n: cnt('integration'), label: t('ch_integration') },
          { v: 'system', n: cnt('system'), label: t('ch_system') },
          { v: 'seed', n: cnt('seed'), label: t('ch_seed') },
          { v: '', n: cnt(''), label: t('q_all') },
        ]} />} />
      <div className="a-card a-card--table a-rise">
        <div className="a-card__bar">
          <label className="a-search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('search_log')} aria-label={t('search_log')} /></label>
          <span className="w-muted">{t('events_n', { n: list.length })}</span>
        </div>
        <div className="w-table-wrap--log">
          <table className="w-table a-table w-table--log" data-testid="event-log">
            <thead><tr><th className="w-num">{t('col_time')}</th><th>{t('col_action')}</th><th>{t('col_source')}</th><th>{t('order')}</th><th>{t('col_device')}</th><th>{t('col_event')}</th></tr></thead>
            <tbody>
              {list.map((e: any) => {
                const day = dmy(e.at);
                const head = day !== lastDay; lastDay = day;
                const evId = e.data?.event_id;
                return [
                  head && <tr key={`d-${day}`} className="w-day"><td colSpan={6}>{day}</td></tr>,
                  <tr key={e.id} className={`a-${e.action}`}>
                    <td className="w-num w-mono w-muted">{hms(e.at)}</td>
                    <td className="w-act">{eventText(lang, e)}</td>
                    <td><span className="w-src">{t(`ch_${e.channel}`)}{e.tool && e.channel !== 'seed' ? <code>{e.tool}</code> : null}</span>{(e.source || e.actor) && <small className="w-sub">{[e.source ? (SOURCE[lang][e.source] ?? e.source) : null, e.actor && e.channel !== 'seed' ? e.actor : null].filter(Boolean).join(' · ')}</small>}</td>
                    <td>{e.order_id ? <Id v={e.order_id} t={t} href={toHash({ page: 'orders', id: e.order_id })} /> : <span className="w-muted">—</span>}</td>
                    <td>{e.ont_serial ? <Id v={e.ont_serial} t={t} href={toHash({ page: 'equipment', id: e.ont_serial })} /> : e.port_id ? <a className="w-mono" href={toHash({ page: 'network', id: e.port_id })}>{e.port_id}</a> : <span className="w-muted">—</span>}</td>
                    <td>{evId ? <Id v={evId} t={t} /> : <span className="w-muted">—</span>}</td>
                  </tr>,
                ];
              })}
              {!list.length && <tr><td colSpan={6} className="w-empty">{t('no_events')}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ═══════════════ Уведомление о действии ═══════════════ */

function Toast({ t, lang, ev, onClose }: { t: T; lang: Lang; ev: any; onClose: () => void }) {
  return (
    <div className={`toast a-${ev.action}`} role="status" aria-live="polite" onClick={onClose}>
      <span className="toast__ico"><Icon name={ev.channel === 'mcp' ? 'mcp' : ev.channel === 'staff' ? 'user' : 'plug'} /></span>
      <div>
        <div className="toast__top"><b>{ev.channel === 'mcp' ? 'MCP' : ev.channel === 'staff' && ev.actor ? String(ev.actor).replace(/\s*\([^)]*\)$/, '') : t('ch_integration')}</b>{ev.tool && <code>{ev.tool}</code>}{ev.source && <span className={`src src--${ev.source}`}>{SOURCE[lang][ev.source] ?? ev.source}</span>}</div>
        <p>{eventText(lang, ev)}</p>
      </div>
    </div>
  );
}

/** 14.12: «Все / Рабочие / Демонстрационные» — заявки и наряды; оборудование, сеть и склад не фильтруются */
function DemoSwitch({ lang }: { lang: Lang }) {
  const v = useDemoFilter();
  const kk = lang === 'kk';
  const items: Array<[DemoFilter, string, string]> = [['all', kk ? 'Барлығы' : 'Все', kk ? 'Барлық өтінімдер мен нарядтар' : 'Все заявки и наряды'], ['work', kk ? 'Жұмыс' : 'Рабочие', kk ? 'Демонстрацияда жасалған өтінімдер ғана' : 'Только заявки, созданные на демонстрации'], ['demo', kk ? 'Демо' : 'Демонстрационные', kk ? 'Сақталған демо-сценарийлер' : 'Сохранённые демонстрационные сценарии']];
  return <span className="demo-sw" role="group" aria-label={kk ? 'Өтінімдер сүзгісі' : 'Фильтр заявок'}>{items.map(([k, label, hint]) => <button key={k} type="button" className={v === k ? 'is-active' : ''} aria-pressed={v === k} title={hint} onClick={() => setDemoFilter(k)}>{label}</button>)}</span>;
}
