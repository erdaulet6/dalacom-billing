/**
 * One Skeleton Loading for the subscriber's and the installer's app (the user, 14.12): every screen that waits for data
 * shows the silhouette of what comes — no «Загрузка…» text and no page spinners. One shimmer (2 s, left → right, light grey
 * with a lavender tone, skeleton.css tokens), the loaded content fades in (380 ms). Reduced motion: no shimmer, no fade.
 *
 * Rules the screens follow:
 *  - the skeleton only where the data is missing (a partial load keeps the rest of the screen);
 *  - data once loaded stays on a background refresh and on a tab change (useKept below);
 *  - no zero values before the answer (a balance, a count) — a bar of that size instead;
 *  - a failed load says so in plain words with «Повторить» (LoadError);
 *  - operations (pay, send the order) keep their indicator inside the button — not here.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import "./skeleton.css";

type Size = number | string;
const px = (v?: Size) => (typeof v === "number" ? `${v}px` : v);
/** one clock for every shimmer: a block mounted later starts mid-wave, in step with the others */
const phase = () => ({ "--skel-d": `-${Math.round(performance.now() % 2000)}ms` }) as CSSProperties;

/** the base block: a rounded bar (text), a rectangle (image), a circle (avatar) */
export function Skeleton({ w, h = 14, r, round, className = "", style }: { w?: Size; h?: Size; r?: Size; round?: boolean; className?: string; style?: CSSProperties }) {
  return <span className={`skel ${round ? "skel--round" : ""} ${className}`} aria-hidden="true"
    style={{ ...phase(), width: px(w), height: px(h), borderRadius: round ? "50%" : px(r), ...style }} />;
}

/** text: rounded bars of different length, the last one shorter */
const WIDTHS = ["92%", "78%", "86%", "64%", "72%"];
export function SkeletonText({ lines = 2, h = 12, gap = 9, widths, className = "" }: { lines?: number; h?: number; gap?: number; widths?: Size[]; className?: string }) {
  return <span className={`skel-text ${className}`} style={{ gap }} aria-hidden="true">
    {Array.from({ length: lines }, (_, i) => <Skeleton key={i} h={h} w={widths?.[i] ?? (i === lines - 1 && lines > 1 ? "52%" : WIDTHS[i % WIDTHS.length])} />)}
  </span>;
}

export function SkeletonAvatar({ size = 44 }: { size?: number }) {
  return <Skeleton w={size} h={size} round className="skel-ava" />;
}

/** a card silhouette: optional image or avatar, a title bar and text bars (a tariff card, an order, a notification) */
export function SkeletonCard({ media, avatar, lines = 2, title = true, action, className = "" }: { media?: number; avatar?: boolean; lines?: number; title?: boolean; action?: boolean; className?: string }) {
  return <div className={`skel-card ${className}`} aria-hidden="true">
    {media ? <Skeleton h={media} r={14} /> : null}
    <div className="skel-card__row">
      {avatar && <SkeletonAvatar />}
      <div className="skel-card__txt">
        {title && <Skeleton h={18} w="58%" r={8} />}
        {lines > 0 && <SkeletonText lines={lines} />}
      </div>
    </div>
    {action && <Skeleton h={48} r={14} />}
  </div>;
}

/** several cards: lists of orders, payments, notifications, jobs */
export function SkeletonList({ count = 3, avatar, lines = 2, className = "" }: { count?: number; avatar?: boolean; lines?: number; className?: string }) {
  return <div className={`skel-list ${className}`} aria-hidden="true">
    {Array.from({ length: count }, (_, i) => <SkeletonCard key={i} avatar={avatar} lines={lines} />)}
  </div>;
}

/** the village map while its data come (dmap.tsx): the same top view — the real street axes of the ВПТС scheme (map units of
 *  manshuk-geo.json, the village fitted like the map's first view) and quiet building silhouettes along them; no real
 *  house is implied — the silhouettes are only a rhythm. Light palette of the map, one very soft shimmer (2.5 s). */
const SK_STREETS: [number, number, number, number, number][] = [[1, 329, 433, 786, 353], [0, 559, 392, 638, 662], [0, 467, 420, 536, 788], [0, 286, 332, 374, 785], [0, 385, 382, 463, 801],
  [0, 800, 331, 845, 591], [0, 880, 316, 914, 511], [1, 362, 724, 897, 604], [0, 698, 358, 717, 686], [0, 528, 742, 623, 725]];
const SK_BLDS = (() => {
  const out: string[] = [];
  for (const [main, x0, y0, x1, y1] of SK_STREETS) {
    const L = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / L, uy = (y1 - y0) / L, a = (Math.atan2(uy, ux) * 180) / Math.PI;
    for (let t = 22; t < L - 18; t += main ? 34 : 26) for (const side of [-1, 1]) {
      const off = (main ? 19 : 16) * side, cx = x0 + ux * t - uy * off, cy = y0 + uy * t + ux * off;
      out.push(`<rect x="${(cx - 6.5).toFixed(1)}" y="${(cy - 5).toFixed(1)}" width="13" height="10" rx="1.2" transform="rotate(${a.toFixed(1)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`);
    }
  }
  return out.join("");
})();
export function SkeletonMap({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <div className={`skel-map ${className}`} style={{ ...phase(), ...style }} aria-hidden="true">
    <svg viewBox="270 146 670 634" preserveAspectRatio="xMidYMid meet">
      <g className="skel-map__roads">{SK_STREETS.map(([m, x0, y0, x1, y1], i) => <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} strokeWidth={m ? 10 : 7} />)}</g>
      <g className="skel-map__blds" dangerouslySetInnerHTML={{ __html: SK_BLDS }} />
    </svg>
  </div>;
}

/** a calendar grid with date silhouettes (and the weekday row kept as text by the caller) */
export function SkeletonCalendar({ rows = 5, head = true }: { rows?: number; head?: boolean }) {
  return <div className="skel-cal" aria-hidden="true">
    {head && <div className="skel-cal__m"><Skeleton w={34} h={34} r={12} /><Skeleton w="40%" h={16} /><Skeleton w={34} h={34} r={12} /></div>}
    <div className="skel-cal__g">{Array.from({ length: rows * 7 }, (_, i) => <Skeleton key={i} h={38} r={12} />)}</div>
  </div>;
}

/** visit times: rows the size of the time slots */
export function SkeletonSlots({ count = 4 }: { count?: number }) {
  return <div className="skel-list skel-list--slots" aria-hidden="true">{Array.from({ length: count }, (_, i) => <Skeleton key={i} h={54} r={14} />)}</div>;
}

/** the busy region: screen readers hear one short status; the eye sees only the silhouette */
export function SkeletonBlock({ label = "Загрузка", children, className = "" }: { label?: string; children: ReactNode; className?: string }) {
  return <div className={`skel-block ${className}`} role="status" aria-busy="true" aria-live="polite">
    <span className="sr-only">{label}</span>{children}
  </div>;
}

/** loaded content enters softly (380 ms opacity) — once, when it replaces the skeleton */
export function Appear({ children, className = "", as: Tag = "div" }: { children: ReactNode; className?: string; as?: "div" | "section" | "span" }) {
  return <Tag className={`skel-in ${className}`}>{children}</Tag>;
}

/** a failed load: plain words and «Повторить» */
export function LoadError({ text = "Не удалось загрузить данные. Проверьте связь и попробуйте ещё раз.", onRetry, busy }: { text?: string; onRetry?: () => void; busy?: boolean }) {
  return <div className="skel-err" role="alert">
    <p>{text}</p>
    {onRetry && <button type="button" className="b b--soft skel-err__b" disabled={busy} onClick={onRetry}>{busy ? <span className="spin skel-err__spin" aria-hidden="true" /> : null}Повторить</button>}
  </div>;
}

/**
 * The data kept between tab changes and background refreshes: the last answer for a key lives in memory for the session,
 * a screen opened again shows it at once and refreshes quietly; an error on a refresh keeps the data (only the first load
 * without data shows LoadError).
 */
const KEPT = new Map<string, unknown>();
export function kept<T>(key: string): T | undefined { return KEPT.get(key) as T | undefined; }
export function keep<T>(key: string, v: T) { KEPT.set(key, v); return v; }
/** sign-out: nothing of the previous person stays in memory (the tariffs are public and stay) */
export function forgetKept() { for (const k of [...KEPT.keys()]) if (k !== "tariffs") KEPT.delete(k); }
export function useKept<T>(key: string | null, load: () => Promise<T>) {
  const [data, setData] = useState<T | undefined>(() => (key ? kept<T>(key) : undefined));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const live = useRef(key);
  live.current = key;
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { setData(key ? kept<T>(key) : undefined); setError(undefined); }, [key]);
  const reload = useCallback(async () => {
    const k = live.current; if (!k) return;
    setBusy(true);
    try { const v = await loadRef.current(); if (live.current === k) { keep(k, v); setData(v); setError(undefined); } }
    catch (e: any) { if (live.current === k) setError(e?.message ?? "error"); }
    finally { if (live.current === k) setBusy(false); }
  }, []);
  return { data, error, busy, reload, setData };
}
