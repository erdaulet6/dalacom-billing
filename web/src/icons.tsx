import { useState } from 'react';

/** Знак DALACOM — лента, сложенная в букву D (фирменный стиль 12.12: верхняя полоса лавандово-фиолетовая, нижняя — синяя).
 *  Тот же рисунок, что Mark в биллинге (web/icons.tsx), квадрат 468 единиц. */
const SIL = 'M18 18H262C370 18 453 110 453 235C453 340 400 420 305 441C220 450 70 455 18 473V346C50 318 110 306 165 303L18 135Z';
const HOLE = 'M178 157L215 160C300 165 352 196 384 239C350 270 300 296 200 302L178 302Z';
let markSeq = 0;
export function Mark({ className, title }: { className?: string; title?: string }) {
  const [id] = useState(() => `dm${++markSeq}`);
  return (
    <svg className={`dm ${className ?? ''}`} viewBox="1 11 468 468" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <radialGradient id={`${id}t`} cx="130" cy="30" r="400" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#B58CFA" /><stop offset=".35" stopColor="#9168F5" /><stop offset=".65" stopColor="#6C44E6" /><stop offset=".85" stopColor="#4A42D6" /><stop offset="1" stopColor="#2E48C4" /></radialGradient>
        <linearGradient id={`${id}f`} x1="30" y1="40" x2="178" y2="260" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#7A5CC8" /><stop offset=".55" stopColor="#5E40A6" /><stop offset="1" stopColor="#4B2E83" /></linearGradient>
        <radialGradient id={`${id}l`} cx="200" cy="320" r="270" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#2DB2FB" /><stop offset=".4" stopColor="#1C92F2" /><stop offset=".75" stopColor="#1475E2" /><stop offset="1" stopColor="#0B4FB2" /></radialGradient>
      </defs>
      <path fill="#1B3A9E" fillRule="evenodd" d={SIL + HOLE} />
      <path fill={`url(#${id}t)`} d="M18 18H262C370 18 453 110 453 235L384 239C352 196 300 165 215 160L178 157Z" />
      <path fill={`url(#${id}f)`} d="M18 18L178 157V302L165 303L18 135Z" />
      <path fill={`url(#${id}l)`} d="M18 346C50 318 110 306 200 302C300 296 350 270 384 239C405 265 416 300 412 340C409 370 400 388 388 400C360 425 330 437 305 441C220 450 70 455 18 473Z" />
    </svg>
  );
}

/** Фирменная эмблема DALACOM — только знак. */
export function Emblem({ className }: { className?: string }) { return <Mark className={className} />; }

/** Полное название DALACOM: знак + слово, набранное фирменным шрифтом. */
export function Wordmark({ className, alt = 'DALACOM' }: { className?: string; alt?: string }) {
  return <span className={`wm ${className ?? ''}`} role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}><Mark /><b className="wm__t" aria-hidden="true">DALACOM</b></span>;
}

const P: Record<string, string> = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4.2-4.2',
  route: 'M5 6h4v4H5zM15 14h4v4h-4zM9 8h4a2 2 0 0 1 2 2v4',
  box: 'M4 7l8-4 8 4v10l-8 4-8-4V7Zm0 0 8 4 8-4M12 11v10',
  order: 'M7 3h10v18H7zM10 8h4M10 12h4M10 16h2',
  log: 'M5 5h14M5 10h14M5 15h9M5 20h6',
  /* 15.12 (образец пользователя): роутер — скруглённый корпус, три индикатора, две антенны */
  ont: 'M4.5 11.5h15a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17v-3a2.5 2.5 0 0 1 2.5-2.5zM8 15.5h.01M12 15.5h.01M16 15.5h.01M7 11.5L5.5 4.5M17 11.5l1.5-7',
  sim: 'M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  alert: 'M12 3 2 20h20L12 3Zm0 6v5m0 3h.01',
  olt: 'M3 5h18v5H3zM3 14h18v5H3zM7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6',
  odf: 'M5 3h14v18H5zM9 7h6M9 11h6M9 15h6',
  splitter: 'M3 12h6M9 12l6-6M9 12l6-2M9 12l6 2M9 12l6 6M15 6h5M15 10h5M15 14h5M15 18h5',
  home: 'M3 11 12 4l9 7v9H3v-9ZM9 20v-6h6v6',
  signal: 'M4 18h2v2H4zM9 14h2v6H9zM14 10h2v10h-2zM19 5h2v15h-2z',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M5 19h14',
  back: 'M15 6l-6 6 6 6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 8v5m0-8.5h.01',
  mcp: 'M4 12h4l2-5 4 10 2-5h4',
  plug: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8ZM12 16v5',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 15v2',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  eyeOff: 'M3 3l18 18M10.6 6.1A9.7 9.7 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3.2 3.9M6.6 7.5C4 9.2 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  arrow: 'M5 12h14m0 0-5-5m5 5-5 5',
  /* 15.12: рабочее место аварий — тонкие контурные значки на той же сетке 24 */
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3 2',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14M15 6v14',
  filter: 'M4 5h16l-6 7.5V19l-4 1v-7.5L4 5Z',
  plus: 'M12 5v14M5 12h14',
  wrench: 'M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.4 2.4-2.6-.6-.6-2.6 2.6-2.2Z',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14a6 6 0 0 1 3.5 6',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4M12 8v4.5l3 1.5',
  sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4',
  chev: 'M9 6l6 6-6 6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  play: 'M7 5v14l11-7L7 5Z',
  bolt: 'M13 3 5 13h6l-1 8 8-10h-6l1-8Z',
  refresh: 'M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4',
  pin: 'M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21ZM12 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  layers: 'M12 3 2 8l10 5 10-5-10-5ZM2 13l10 5 10-5M2 17.5l10 5 10-5',
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name] ?? P.box} />
    </svg>
  );
}

/** the 3D pictures of the line materials and the ONT (the user's set, 12.12: web/public/mat) — for the things themselves
 *  (port, equipment, service, materials on hands), not for the headers; anything without its own picture gets the box */
export const MAT_PIC: Record<string, string> = { 'MAT-CLAMP': 'clamp', 'MAT-CONN': 'connector', 'MAT-DROP': 'drop', 'MAT-PATCH': 'patch', 'MAT-ROSETTE': 'rosette', ONT: 'ont' };
export function Pic3d({ name, size = 36 }: { name: string; size?: number }) {
  return <img className="pic3d" src={`./mat/${name}.png`} alt="" aria-hidden="true" width={size} height={size} loading="lazy" decoding="async" />;
}
