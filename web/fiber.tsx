/** Brand pieces shared by the console and the apps (brand book 15.12.2026).
 *  FiberFan — the live background of the one dark hero card on a page: a fan of thin glowing fibre lines from the lower left corner
 *  that sways slowly, a few soft pulses running along them. Pure SVG + CSS (brand.css / app redesign), no canvas, no timers;
 *  prefers-reduced-motion shows the still fan.
 *  Skel — the loading state: lavender-grey bars with a slow shimmer that appear only after ~380 ms (a fast answer shows no flash). */
const N = 15;
/** one fibre: from the corner (0, 300) out to the right edge, bending up; k = 0…1 spreads the lines over the fan */
const fibre = (k: number) => {
  const endY = -40 + k * 300, c1x = 180 + k * 120, c1y = 300 - k * 40, c2x = 420 + k * 60, c2y = endY + 70 - k * 50;
  return `M0 300C${c1x.toFixed(0)} ${c1y.toFixed(0)} ${c2x.toFixed(0)} ${c2y.toFixed(0)} 640 ${endY.toFixed(0)}`;
};
const LINES = Array.from({ length: N }, (_, i) => fibre(i / (N - 1)));
const PULSES = [2, 6, 9, 12];   // the lines that carry a running light

export function FiberFan({ className }: { className?: string }) {
  return (
    <svg className={`fan ${className ?? ""}`} viewBox="0 0 640 300" preserveAspectRatio="xMinYMax slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="fanG" x1="0" y1="300" x2="640" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#9671F6" stopOpacity=".05" /><stop offset=".45" stopColor="#9671F6" stopOpacity=".55" />
          <stop offset=".8" stopColor="#5BAFF9" stopOpacity=".7" /><stop offset="1" stopColor="#5BAFF9" stopOpacity=".15" />
        </linearGradient>
        <filter id="fanGlow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="2.4" /></filter>
      </defs>
      <g className="fan__sway">
        <g filter="url(#fanGlow)" opacity=".55">{LINES.map((d, i) => <path key={i} d={d} fill="none" stroke="url(#fanG)" strokeWidth="2.2" />)}</g>
        <g>{LINES.map((d, i) => <path key={i} d={d} fill="none" stroke="url(#fanG)" strokeWidth={i % 4 === 0 ? 1.3 : .8} />)}</g>
        <g className="fan__pulses">{PULSES.map((i, n) => <path key={i} d={LINES[i]} pathLength="100" fill="none" stroke="#DDD0FF" strokeWidth="1.6" strokeLinecap="round" style={{ animationDelay: `${n * 1.7}s` }} />)}</g>
      </g>
    </svg>
  );
}

/** loading placeholder: n lines (the first one shorter, like a title) */
export function Skel({ rows = 4, label = "Загружаем данные" }: { rows?: number; label?: string }) {
  return (
    <div className="skel" role="status" aria-live="polite" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => <i key={i} style={{ width: i === 0 ? "38%" : `${92 - ((i * 17) % 30)}%` }} />)}
    </div>
  );
}
