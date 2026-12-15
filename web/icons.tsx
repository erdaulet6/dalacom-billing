import { useState } from "react";

/** The DALACOM mark (one source for the console, the apps, the splash and the language picker): the ribbon folded into a D —
 *  the top band violet, the lower band blue (brand book 15.12.2026). Shapes and gradients are taken 1:1 from the logo file
 *  DALACOM.pdf (also public/brand/dalacom-mark.svg); only the scale changes. .dm__glint / .dm__sheen run along the top edge
 *  of the band (invisible until the splash animates them). */
const FOLD = "M0 0L65.25 0L116.699 99L116.699 208.5L0 89.625Z";
const TOP = "M0 0L161.25 0C250.5 0 317.25 66.75 317.25 156.75C317.25 210 294.75 252 263.25 279.75L236.25 180.75L262.949 153.75C246.75 135.75 214.5 118.5 173.25 112.5C150.75 109.5 130.5 107.25 116.699 102.75C86.25 78.75 37.5 36 0 0Z";
const LOW = "M0 333.75L0 250.5C0 228 33 210.75 87 208.125C154.5 204.75 219.75 205.5 262.949 153.75C294 183.75 293.25 244.5 270.75 273C242.25 300.75 206.25 315.75 165.75 315.375C109.5 314.25 51.75 312 0 333.75Z";
/** the letters DALACOM of the logo (black bold grotesque), in the logo's own coordinates */
const WORD = "M365.625 89.25L422.25 89.25C463.5 89.25 491.625 117 491.625 157.5C491.625 198 463.5 225.375 422.25 225.375L365.625 225.375ZM396.375 115.875L396.375 198.75L420.75 198.75C444.75 198.75 460.5 182.25 460.5 157.5C460.5 132.75 444.75 115.875 420.75 115.875ZM483.375 225.375L541.875 89.25L569.25 89.25L628.125 225.375L595.875 225.375L582 192.148L529.273 192.148L515.852 225.375ZM538.5 166.875L572.852 166.875L555.602 121.125ZM635.25 89.25L665.25 89.25L665.25 196.273L721.5 196.273L721.5 225.375L635.25 225.375ZM726.75 225.375L785.25 89.25L812.25 89.25L871.125 225.375L838.5 225.375L825.148 192.148L772.273 192.148L759 225.375ZM781.5 166.875L815.852 166.875L798.602 121.125ZM984.75 112.5L964.727 131.699C956.25 120.75 945.75 115.125 932.25 115.125C910.5 115.125 894.75 132.375 894.75 157.5C894.75 182.25 910.5 199.273 932.25 199.273C945.75 199.273 956.25 193.5 964.727 182.102L985.273 201.227C972.75 218.625 954.75 227.398 931.875 227.398C891.75 227.398 863.773 197.852 863.773 157.5C863.773 117 891.75 87.375 932.25 87.375C954.75 87.375 972.75 96 984.75 112.5ZM1060.727 87.375C1100.852 87.375 1129.727 117.227 1129.727 157.5C1129.727 197.773 1100.852 227.398 1060.727 227.398C1020.602 227.398 991.727 197.852 991.727 157.5C991.727 117.148 1020.602 87.375 1060.727 87.375ZM1060.727 115.125C1038.75 115.125 1022.625 132.75 1022.625 157.5C1022.625 182.25 1038.75 199.352 1060.727 199.352C1082.699 199.352 1098.75 182.25 1098.75 157.5C1098.75 132.75 1082.699 115.125 1060.727 115.125ZM1141.5 225.375L1141.5 89.25L1170.523 89.25L1212.977 162.676L1255.352 89.25L1285.125 89.25L1285.125 225.375L1254.75 225.375L1254.75 142.125L1214.25 209.625L1212 209.625L1171.352 142.125L1171.352 225.375Z";
let markSeq = 0;
export function Mark({ className, title }: { className?: string; title?: string }) {
  const [id] = useState(() => `dm${++markSeq}`);
  return (
    <svg className={`dm ${className ?? ""}`} viewBox="-8 0 334 334" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <linearGradient id={`${id}f`} gradientUnits="userSpaceOnUse" x1="31" y1="149" x2="126" y2="55" gradientTransform="matrix(.75 0 0 .75 -21.75 -12.75)"><stop offset="0" stopColor="#6042B4" /><stop offset=".7" stopColor="#422C84" /><stop offset="1" stopColor="#7150C2" /></linearGradient>
        <radialGradient id={`${id}t`} gradientUnits="userSpaceOnUse" cx="155" cy="10" r="435" gradientTransform="matrix(.75 0 0 .66 -21.75 -12.75)"><stop offset="0" stopColor="#C08BFC" /><stop offset=".31" stopColor="#A369F7" /><stop offset=".6" stopColor="#6741EF" /><stop offset=".83" stopColor="#3031BB" /><stop offset="1" stopColor="#003E9E" /></radialGradient>
        <radialGradient id={`${id}b`} gradientUnits="userSpaceOnUse" cx="204" cy="310" r="285" gradientTransform="matrix(.75 .165 -.12 .585 15.75 5.25)"><stop offset="0" stopColor="#27B7FE" /><stop offset=".33" stopColor="#179EF9" /><stop offset=".72" stopColor="#007FF2" /><stop offset="1" stopColor="#004099" /></radialGradient>
        <linearGradient id={`${id}s`} gradientUnits="userSpaceOnUse" x1="356" y1="222" x2="348" y2="343" gradientTransform="matrix(.75 0 0 .75 -21.75 -12.75)"><stop offset="0" stopColor="#0052CB" stopOpacity=".75" /><stop offset="1" stopColor="#0052CB" stopOpacity="0" /></linearGradient>
        <clipPath id={`${id}c`}><path d={TOP} /></clipPath>
      </defs>
      <path fill={`url(#${id}f)`} d={FOLD} />
      <path fill={`url(#${id}t)`} d={TOP} />
      <path fill={`url(#${id}b)`} d={LOW} />
      <path fill={`url(#${id}s)`} d={LOW} />
      <g clipPath={`url(#${id}c)`}>
        <path className="dm__sheen" d="M8 10H160C246 10 308 74 308 157" fill="none" stroke="#fff" strokeOpacity="0" strokeWidth="44" strokeLinecap="round" pathLength="48" />
        <path className="dm__glint" d="M8 10H160C246 10 308 74 308 157" fill="none" stroke="#fff" strokeOpacity="0" strokeWidth="16" strokeLinecap="round" pathLength="48" />
      </g>
    </svg>
  );
}
/** the mark alone (kept name: used by the installer app, the portal and the language picker) */
export function Emblem({ className }: { className?: string }) { return <Mark className={className} />; }
/** the full logo: the mark + the letters DALACOM of the logo (currentColor: near-black on light, white on the dark hero) */
export function Wordmark({ className, alt = "DALACOM" }: { className?: string; alt?: string }) {
  return <span className={`wm ${className ?? ""}`} role="img" aria-label={alt}><Mark /><svg className="wm__t" viewBox="360 85 930 146" aria-hidden="true" focusable="false"><path fill="currentColor" d={WORD} /></svg></span>;
}

const P: Record<string, string> = {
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
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name] ?? P.dash} />
    </svg>
  );
}
