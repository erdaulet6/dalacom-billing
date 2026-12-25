import { useState } from "react";

/** The DALACOM mark (one source for the headers, the side menu, the splash and the language picker), drawn after the user's logo
 *  (10.12; colours 12.12: lavender-purple top band, blue lower band): a ribbon folded into a D — the top band with a diagonal fold on the left, the lower band sweeping under it, the
 *  dark side of the band showing at the right. Square 468-unit box. .dm__glint / .dm__sheen run along the top edge of the band
 *  (drawn on a 48-unit grid inside, so the splash and the header flash keep their dash numbers). */
const SIL = "M18 18H262C370 18 453 110 453 235C453 340 400 420 305 441C220 450 70 455 18 473V346C50 318 110 306 165 303L18 135Z";
const HOLE = "M178 157L215 160C300 165 352 196 384 239C350 270 300 296 200 302L178 302Z";
let markSeq = 0;
export function Mark({ className, title }: { className?: string; title?: string }) {
  const [id] = useState(() => `dm${++markSeq}`);
  return (
    <svg className={`dm ${className ?? ""}`} viewBox="1 11 468 468" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <radialGradient id={`${id}t`} cx="130" cy="30" r="400" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#B58CFA" /><stop offset=".35" stopColor="#9168F5" /><stop offset=".65" stopColor="#6C44E6" /><stop offset=".85" stopColor="#4A42D6" /><stop offset="1" stopColor="#2E48C4" /></radialGradient>
        <linearGradient id={`${id}f`} x1="30" y1="40" x2="178" y2="260" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#7A5CC8" /><stop offset=".55" stopColor="#5E40A6" /><stop offset="1" stopColor="#4B2E83" /></linearGradient>
        <radialGradient id={`${id}l`} cx="200" cy="320" r="270" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#2DB2FB" /><stop offset=".4" stopColor="#1C92F2" /><stop offset=".75" stopColor="#1475E2" /><stop offset="1" stopColor="#0B4FB2" /></radialGradient>
        <clipPath id={`${id}c`}><path clipRule="evenodd" d={SIL + HOLE} /></clipPath>
      </defs>
      <path fill="#1B3A9E" fillRule="evenodd" d={SIL + HOLE} />
      <path fill={`url(#${id}t)`} d="M18 18H262C370 18 453 110 453 235L384 239C352 196 300 165 215 160L178 157Z" />
      <path fill={`url(#${id}f)`} d="M18 18L178 157V302L165 303L18 135Z" />
      <path fill={`url(#${id}l)`} d="M18 346C50 318 110 306 200 302C300 296 350 270 384 239C405 265 416 300 412 340C409 370 400 388 388 400C360 425 330 437 305 441C220 450 70 455 18 473Z" />
      <g clipPath={`url(#${id}c)`}><g transform="scale(9.75)">
        <path className="dm__sheen" d="M3 3.4H26.9C37 3.4 44.9 12 44.9 24" fill="none" stroke="#fff" strokeOpacity="0" strokeWidth="4.5" strokeLinecap="round" />
        <path className="dm__glint" d="M3 3.4H26.9C37 3.4 44.9 12 44.9 24" fill="none" stroke="#fff" strokeOpacity="0" strokeWidth="1.6" strokeLinecap="round" />
      </g></g>
    </svg>
  );
}
/** the mark alone (kept name: used by the installer app, the portal and the language picker) */
export function Emblem({ className }: { className?: string }) { return <Mark className={className} />; }
/** the full logo: the mark + DALACOM set in the display face */
export function Wordmark({ className, alt = "DALACOM" }: { className?: string; alt?: string }) {
  return <span className={`wm ${className ?? ""}`} role="img" aria-label={alt}><Mark /><b className="wm__t" aria-hidden="true">DALACOM</b></span>;
}

const P: Record<string, string> = {
  /* console side menu (14.12): outline icons after Lucide (lucide.dev, ISC licence © Lucide Contributors), one 24-unit grid, drawn with the same stroke */
  "lc-house": "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  "lc-users": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  "lc-clipboard": "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01",
  "lc-card": "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM2 10h20",
  "lc-network": "M17 16h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM3 16h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM10 2h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8",
  "lc-truck": "M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14M19 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0M9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  "lc-package": "M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73zM12 22V12M3.3 7l7.703 4.734a2 2 0 0 0 1.994 0L20.7 7M7.5 4.27l9 5.15",
  "lc-settings": "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  "lc-chev": "M9 18l6-6-6-6",
  "lc-collapse": "M11 17l-5-5 5-5M18 17l-5-5 5-5",
  "lc-menu": "M4 6h16M4 12h16M4 18h16",
  "lc-x": "M18 6 6 18M6 6l12 12",
  "lc-search": "M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0M21 21l-4.3-4.3",
  dash: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
  users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-6 9a6 6 0 0 1 12 0M16 4a4 4 0 0 1 0 7M18 14a6 6 0 0 1 3 6",
  catalog: "M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z",
  order: "M7 3h10v18H7zM10 8h4M10 12h4M10 16h2",
  bill: "M6 3h12v18l-3-2-3 2-3-2-3 2V3ZM9 8h6M9 12h6M9 16h3",
  route: "M5 6h4v4H5zM15 14h4v4h-4zM9 8h4a2 2 0 0 1 2 2v4",
  bolt: "M13 3 5 13h6l-1 8 8-10h-6l1-8Z",
  api: "M8 6 3 12l5 6M16 6l5 6-5 6M14 4l-4 16",
  docs: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4.2-4.2",
  reset: "M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4",
  arrow: "M5 12h14m0 0-5-5m5 5-5 5",
  chev: "m9 5 7 7-7 7",
  pay: "M3 7h18v10H3zM3 10h18M7 14h3",
  wallet: "M4 7h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4zM4 7l10-3 2 3M16 13h2",
  plus: "M12 5v14M5 12h14",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2",
  play: "M7 5l12 7-12 7V5Z",
  back: "M15 6l-6 6 6 6",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 3 2 20h20L12 3Zm0 6v5m0 3h.01",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  unlock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2",
  edit: "M4 20h4L19 9l-4-4L4 16v4ZM13 7l4 4",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 8v5m0-8.5h.01",
  net: "M12 4v5M12 9 5 15m7-6 7 6M12 9v6M3 15h4v4H3zM10 15h4v4h-4zM17 15h4v4h-4zM10 2h4v3h-4z",
  wifi: "M2 8.5a15 15 0 0 1 20 0M5 12a10.5 10.5 0 0 1 14 0M8.5 15.5a5.5 5.5 0 0 1 7 0M12 19h.01",
  router: "M3 13h18v6H3zM7 16h.01M11 16h.01M15 16h3M7 13l-2-6M17 13l2-6",
  tv: "M3 7h18v11H3zM8 21h8M8 3l4 4 4-4",
  map: "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v14m6-12v14",
  log: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7",
  swap: "M4 8h14l-4-4M20 16H6l4 4",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18h2v2M18 18h2v2h-2",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
  phone: "M6 3h3l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3Z",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z",
  pin: "M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Zm0-14a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  home: "M4 11.5 12 4l8 7.5V20h-5.5v-6h-5v6H4z",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-2.6 7a2.6 2.6 0 1 1 3.7 2.4c-.7.3-1.1.9-1.1 1.6v.6M12 17.2h.01",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8.5c.8-3.6 3.6-5.3 7-5.3s6.2 1.7 7 5.3",
  logout: "M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 16l4-4-4-4M19 12H9",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z",
  chat: "M4 5h16v11H9l-5 4V5Zm4 5h.01M12 10h.01M16 10h.01",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2Zm4 4a2 2 0 0 0 4 0",
  // the console side menu after the user's picture (10.12); shapes after Lucide (ISC), one 24 px stroke style with the rest
  trend: "M5 20v-4M10 20v-7M15 20v-5M20 20v-9M4 11l5-4 4 3 7-6M16 4h4v4",
  link: "M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.5 1.5M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5",
  mappin: "M3 6l6-2 5 1.7M21 13v5l-6 2-6-2-6 2V6M9 4v14M15 10v10M18 2.5a2.8 2.8 0 0 1 2.8 2.8C20.8 7.4 18 10 18 10s-2.8-2.6-2.8-4.7A2.8 2.8 0 0 1 18 2.5ZM18 5.3h.01",
  terminal: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM7 10l3 2-3 2M12 15h5",
  walletc: "M3 7a2 2 0 0 1 2-2h12v2M3 7v11a2 2 0 0 0 2 2h15V7H3ZM16 13.5h.01",
  chart: "M4 20h16M7 20v-8M12 20V5M17 20v-5",
  layers: "M12 3 2 8l10 5 10-5-10-5ZM2 12.5l10 5 10-5M2 17l10 5 10-5",
  coins: "M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM18.1 10.4a6 6 0 1 1-7.7 7.6M7 6h1v4M16.7 13.9l.7.7-2.8 2.8",
  wrench: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9l-3.8 3.8Z",
  network: "M16 16h6v6h-6zM2 16h6v6H2zM9 2h6v6H9zM5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8",
  warn: "m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3ZM12 9v4M12 17h.01",
  clipcheck: "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1ZM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 14l2 2 4-4",
  box: "M11 21.7a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7ZM12 22V12M3.3 7 12 12l8.7-5M7.5 4.3l9 5.1",
  upload: "M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
  gauge: "m12 14 4-4M3.3 19a10 10 0 1 1 17.4 0",
  shieldu: "M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1ZM6.4 18.9a6 6 0 0 1 11.2 0M15 11a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  truck: "M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  filter: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  navigate: "M3 11.5 21 3l-8.5 18-2.2-7.3z",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  sim: "M8 3h7l4 4v13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM10 12h4.5v5H10z",
  /* 15.12: Hold sheet — pause (circle with two bars) and a suitcase (the reason), drawn on the same 24-unit grid */
  pausec: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M10 9v6M14 9v6",
  /* 15.12: disconnect sheet — Wi-Fi off and a router */
  wifioff: "M3 3l18 18M8.5 16.4a5 5 0 0 1 6.9-.6M5 12.9a10 10 0 0 1 4.3-2.5M12.6 9.7A10 10 0 0 1 19 12.9M1.5 9.3a15 15 0 0 1 4.2-2.7M10 6.1A15 15 0 0 1 22.5 9.3M12 20h.01",
  routerc: "M4.5 11.5h15a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17v-3a2.5 2.5 0 0 1 2.5-2.5zM8 15.5h.01M12 15.5h.01M16 15.5h.01M7 11.5L5.5 4.5M17 11.5l1.5-7",
  suitcase: "M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M4 7h16v12H4zM8 7v12M16 7v12",
  /* 22.12: show / hide a password */
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  eyeoff: "M3 3l18 18M10.6 5.1A9.7 9.7 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2",
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name] ?? P.dash} />
    </svg>
  );
}

/** «Модем DALACOM уже дома?» — the DALACOM QR mark: three violet finder squares, blue data modules and the sky scan line
 *  (the line sweeps once when the card is pressed — .qrs--go, app/glass.css) */
export function QrScanMark({ className }: { className?: string }) {
  return (
    <svg className={`qrs ${className ?? ""}`} viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="qrs-v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8B5CF6" /><stop offset="1" stopColor="#5B2FC9" /></linearGradient>
        <linearGradient id="qrs-b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#5BAFF9" /><stop offset="1" stopColor="#1579E6" /></linearGradient>
      </defs>
      <g fill="none" stroke="url(#qrs-v)" strokeWidth="4.2">
        <rect x="5" y="5" width="15" height="15" rx="4" /><rect x="28" y="5" width="15" height="15" rx="4" /><rect x="5" y="28" width="15" height="15" rx="4" />
      </g>
      <g fill="url(#qrs-b)"><rect x="28" y="28" width="6.5" height="6.5" rx="1.8" /><rect x="36.5" y="28" width="6.5" height="6.5" rx="1.8" /><rect x="28" y="36.5" width="6.5" height="6.5" rx="1.8" /><rect x="36.5" y="36.5" width="6.5" height="6.5" rx="1.8" /></g>
      <g className="qrs__line"><line x1="3" y1="24" x2="45" y2="24" stroke="#38BDF8" strokeWidth="1.8" strokeLinecap="round" /><circle cx="2.6" cy="24" r="2.3" fill="#38BDF8" /><circle cx="45.4" cy="24" r="2.3" fill="#38BDF8" /></g>
    </svg>
  );
}
