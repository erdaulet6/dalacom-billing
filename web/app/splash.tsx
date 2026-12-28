/**
 * Launch splash of the subscriber app (the user's brief, 10.12): a photo of the aul at sunrise, the DALACOM logo in the light sky
 * and one short movement of light — a small emerald pulse appears at the far bend of the road by the houses, runs along the
 * asphalt to the viewer leaving a short fading trail, and at the end one soft glint runs along the facet of the D. ≈ 2 s in all.
 *
 *  • Two compositions, chosen by <picture>: the vertical photo of the aul for a portrait screen (a phone, and the phone frame on a
 *    computer), the DALACOM panorama for a landscape phone. AVIF 4:4:4 first, WebP for old browsers (scripts/splash-images.py).
 *  • The photo and the road share one coordinate system: the stage has the photo's own aspect and covers the screen, and the SVG
 *    over it has viewBox = the photo's pixels — they are cropped together, so the light stays on the asphalt at any phone height.
 *  • Only inside the app screen (never the whole monitor), only on the home screen, once per browser session; a tap or a key
 *    skips it at once; with reduced motion the still picture is shown and the app opens.
 */
import { useEffect, useRef, useState } from "react";
import { Wordmark } from "../icons.tsx";

const KEY = "dalacom-splash-v3";
/** the landscape composition: a phone turned sideways (the app is full screen there); a computer shows the portrait phone frame */
export const LANDSCAPE = "(orientation: landscape) and (max-height: 519px)";
type Comp = { w: number; h: number; road: string; wFar: number; wNear: number };
/** roads traced by hand over the asphalt, from the far bend by the houses to the viewer, in the photo's own pixels */
const V: Comp = { w: 911, h: 1727, wFar: 5, wNear: 30,
  road: "M500 1000C509.3 1007 528.3 1033.3 556 1042C583.7 1050.7 617 1072.5 648 1088C679 1103.5 720 1118.8 742 1135C764 1151.2 780.3 1169.2 780 1185C779.7 1200.8 763.3 1225.8 740 1240C716.7 1254.2 677.5 1259.7 640 1270C602.5 1280.3 554.2 1288.3 515 1302C475.8 1315.7 437.2 1332.8 405 1350C372.8 1367.2 343.2 1385 322 1405C300.8 1425 287 1446.7 278 1470C269 1493.3 264.3 1518.3 264 1545C263.7 1571.7 270 1599.7 276 1630C282 1660.3 296 1710.8 300 1727" };
const H: Comp = { w: 2172, h: 724, wFar: 4, wNear: 22,
  road: "M1360 460C1368.3 460.7 1391.7 462 1410 464C1428.3 466 1452.5 469.2 1470 472C1487.5 474.8 1504.3 477.5 1515 481C1525.7 484.5 1535.7 489.7 1534 493C1532.3 496.3 1519 498 1505 501C1491 504 1470.8 506.7 1450 511C1429.2 515.3 1405 522.7 1380 527C1355 531.3 1319.7 532.8 1300 537C1280.3 541.2 1270 545.3 1262 552C1254 558.7 1251.3 567 1252 577C1252.7 587 1258 597.8 1266 612C1274 626.2 1288.5 643.3 1300 662C1311.5 680.7 1329.2 713.7 1335 724" };
const T_IN = 180, D_RUN = 1150, D_TRAIL = 260, T_GLINT = 1360, D_GLINT = 520, T_OUT = 2000, D_OUT = 320;
const SEG = 12;            // pieces of the trail, each a little fainter
const TRAIL = 0.2;         // trail length, a share of the road
let played = false;        // one play per page load, even if the home screen re-mounts

/** should the splash play on this load? decided once, before anything renders (the home hero then skips its own intro) */
export function splashWanted(): boolean {
  const q = new URLSearchParams(location.search);
  if (window.self !== window.top || ["installer", "wifi", "embed", "stand", "addr", "ont", "login"].some((k) => q.has(k)) || /(^|&)intro=0\b/.test(location.search.slice(1))) return false;
  try {
    if (sessionStorage.getItem(KEY) === "1") return false;
    sessionStorage.setItem(KEY, "1");
    sessionStorage.setItem("dalacom-aul-intro-v1", "1");   // one opening per visit: the hero shows its finished picture
  } catch { /* private mode: play */ }
  return true;
}

export function Splash() {
  const [on, setOn] = useState(!played);
  const [out, setOut] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const leave = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!on) return;
    const el = root.current!;
    const land = matchMedia(LANDSCAPE).matches;
    const comp = land ? H : V;
    const svg = el.querySelector<SVGSVGElement>(land ? ".sp__svg--h" : ".sp__svg--v")!;
    const guide = svg.querySelector<SVGPathElement>(".sp__guide")!;
    const L = guide.getTotalLength();
    const pieces = [...svg.querySelectorAll<SVGPathElement>(".sp__t")];
    const glows = [...svg.querySelectorAll<SVGPathElement>(".sp__tg")];
    const head = svg.querySelector<SVGGElement>(".sp__head")!;
    // the glint: a short bright dash that runs along the top facet of the D (the mark's .dm__glint line), with a soft halo
    const facet = [...el.querySelectorAll<SVGPathElement>(".sp__wm .dm__glint, .sp__wm .dm__sheen")];
    const glint = (g: number) => facet.forEach((f) => {
      const peak = f.classList.contains("dm__sheen") ? 0.35 : 0.85;
      f.style.strokeDasharray = "14 60"; f.style.strokeDashoffset = String(14 - 48 * (1 - Math.pow(1 - g, 2)));
      f.style.strokeOpacity = String(g <= 0 || g >= 1 ? 0 : peak * Math.min(1, g / 0.3) * Math.min(1, (1 - g) / 0.45));
    });
    const width = (s: number) => comp.wFar + (comp.wNear - comp.wFar) * Math.pow(Math.max(0, Math.min(1, s / L)), 1.6);   // perspective: thin far, wide near
    const tl = L * TRAIL;
    /** s — where the pulse is along the road; fade — 1 while it runs, then the trail dies away */
    const draw = (s: number, fade: number) => {
      for (let i = 0; i < SEG; i++) {
        const b = s - (tl * i) / SEG, a = Math.max(0, s - (tl * (i + 1)) / SEG), vis = Math.max(0, Math.min(b, L) - a);
        const k = Math.pow(1 - i / SEG, 1.7) * fade, w = width((a + b) / 2) * (1 - (i / SEG) * 0.45);
        // one dash from a to a + vis (offset, not a leading zero-length dash: a round cap would leave a dot at the start)
        pieces[i].style.strokeDasharray = glows[i].style.strokeDasharray = `${vis} ${L * 3}`;
        pieces[i].style.strokeDashoffset = glows[i].style.strokeDashoffset = String(-a);
        pieces[i].style.strokeWidth = String(w); glows[i].style.strokeWidth = String(w * 2.6);
        pieces[i].style.opacity = String(vis > 0.5 ? k : 0); glows[i].style.opacity = String(vis > 0.5 ? k * 0.55 : 0);
      }
      const pt = guide.getPointAtLength(Math.min(s, L));
      head.setAttribute("transform", `translate(${pt.x} ${pt.y}) scale(${width(s) / comp.wNear})`);
      head.style.opacity = String(s > 0 && s < L ? fade : 0);
    };
    // no page scroll under the splash (on a computer the phone frame can be taller than the window)
    const html = document.documentElement, prev = html.style.overflow; html.style.overflow = "hidden"; window.scrollTo(0, 0);
    const timers: number[] = [];
    let raf = 0, done = false, started = false;
    const finish = () => {
      if (done) return; done = true; played = true; cancelAnimationFrame(raf); timers.forEach(clearTimeout);
      setOut(true); html.style.overflow = prev; timers.push(window.setTimeout(() => setOn(false), D_OUT));
    };
    leave.current = finish;
    el.focus({ preventScroll: true });
    draw(0, 0);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.classList.add("sp--ready");
      timers.push(window.setTimeout(finish, 1200));
      return () => { timers.forEach(clearTimeout); html.style.overflow = prev; };
    }
    const ease = (t: number) => 0.35 * (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2) + 0.65 * t * t;   // gathers speed as it comes closer
    const start = () => {
      if (done || started) return;
      started = true;
      el.classList.add("sp--ready", "sp--run");
      const t0 = performance.now();
      const tick = (now: number) => {
        const t = now - t0;
        const p = Math.min(1, Math.max(0, (t - T_IN) / D_RUN));
        const s = (L + tl) * ease(p);                                  // runs on until the trail has left the picture too
        const fade = t < T_IN + D_RUN ? 1 : Math.max(0, 1 - (t - T_IN - D_RUN) / D_TRAIL);
        draw(s, fade);
        glint((t - T_GLINT) / D_GLINT);
        if (t >= T_OUT) { finish(); return; }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    // the timeline starts with the picture on screen (decoded), never over an empty sky; a slow network starts it anyway
    const img = el.querySelector("img")!;
    (img.decode ? img.decode() : Promise.resolve()).then(start, start);
    timers.push(window.setTimeout(start, 2500));
    return () => { cancelAnimationFrame(raf); timers.forEach(clearTimeout); html.style.overflow = prev; };
  }, [on]);
  if (!on) return null;
  const road = (c: Comp, cls: string) => (
    <svg className={`sp__svg ${cls}`} viewBox={`0 0 ${c.w} ${c.h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs><radialGradient id={`sp-head-${cls}`}><stop offset="0" stopColor="#FFFFFF" /><stop offset=".28" stopColor="#E1D9FF" /><stop offset=".6" stopColor="#348AE0" stopOpacity=".55" /><stop offset="1" stopColor="#4A24B2" stopOpacity="0" /></radialGradient>
        <filter id={`sp-blur-${cls}`} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation={c.wNear * 0.3} /></filter></defs>
      <path className="sp__guide" d={c.road} fill="none" stroke="none" />
      <g className="sp__glow" filter={`url(#sp-blur-${cls})`}>{Array.from({ length: SEG }, (_, i) => <path key={i} className="sp__tg" d={c.road} fill="none" strokeLinecap="round" style={{ opacity: 0 }} />)}</g>
      <g>{Array.from({ length: SEG }, (_, i) => <path key={i} className="sp__t" d={c.road} fill="none" strokeLinecap="round" style={{ opacity: 0 }} />)}</g>
      <g className="sp__head" style={{ opacity: 0 }}><circle r={c.wNear * 1.5} fill={`url(#sp-head-${cls})`} /><circle r={c.wNear * 0.22} fill="#fff" /></g>
    </svg>
  );
  return (
    <div ref={root} className={`sp ${out ? "sp--out" : ""}`} role="presentation" tabIndex={-1}
      onPointerDown={() => leave.current()} onKeyDown={() => leave.current()}>
      <div className="sp__stage">
        <picture>
          <source media={LANDSCAPE} type="image/avif" srcSet="/app/img/splash-h.avif" />
          <source media={LANDSCAPE} type="image/webp" srcSet="/app/img/splash-h.webp" />
          <source type="image/avif" srcSet="/app/img/splash-v.avif" />
          <img className="sp__img" src="/app/img/splash-v.webp" alt="" width={V.w} height={V.h} fetchPriority="high" decoding="async" />
        </picture>
        {road(V, "sp__svg--v")}
        {road(H, "sp__svg--h")}
      </div>
      <div className="sp__brand">
        <Wordmark className="sp__wm" />
        <p>Интернет для каждого дома</p>
      </div>
    </div>
  );
}
