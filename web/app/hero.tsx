/**
 * The subscriber home ah: the aul panorama, the title, the top speed of the current offer and «Проверить адрес».
 * The intro «оптика приходит в аул» plays once per browser session on the first visit to the subscriber home:
 *   0.0–0.4 s  a small emerald point appears on the far bend of the road;
 *   0.4–1.6 s  the light runs towards the viewer exactly along the road (a short trail, growing width and glow);
 *   1.6–2.2 s  it reaches the foreground and fades, the fibre it laid stays lit along the road; a glint runs over the D in the header.
 * The path is drawn in the panorama's own pixel coordinates (2172 × 724) and the SVG shares the picture's box, so the light
 * stays on the road at any width. Title and button are there from the first frame; prefers-reduced-motion shows the final frame.
 */
import { useEffect, useRef } from "react";
import { Icon } from "../icons.tsx";
import { Skeleton } from "./skeleton.tsx";

/** the road (right lane) from the far bend to the foreground, in panorama pixels */
const ROAD = "M1365 460 C1379 463 1426 470 1450 476 C1474 482 1507 491 1512 498 C1517 505 1498 512 1478 518 C1458 524 1422 531 1395 536 C1368 541 1337 544 1318 550 C1299 556 1288 562 1282 570 C1276 578 1278 587 1281 598 C1284 609 1291 623 1300 638 C1309 653 1324 672 1334 686 C1344 700 1356 718 1360 724";
const KEY = "dalacom-aul-intro-v1";

const easeIn = (t: number) => t * t * (1.2 - 0.2 * t);            // accelerates towards the viewer
const clamp = (t: number) => Math.max(0, Math.min(1, t));

export function Hero({ speed, fee, loading, onCheck }: { speed: number | null; fee: number | null; loading?: boolean; onCheck: () => void }) {
  const road = useRef<SVGPathElement>(null), trail = useRef<SVGPathElement>(null), glow = useRef<SVGPathElement>(null), head = useRef<SVGCircleElement>(null);
  useEffect(() => {
    let seen = false;
    try { seen = sessionStorage.getItem(KEY) === "1" || /[?&]intro=0\b/.test(location.search); sessionStorage.setItem(KEY, "1"); } catch { /* private mode: play */ }
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const r = road.current!, tr = trail.current!, gl = glow.current!, hd = head.current!;
    const L = r.getTotalLength();
    // the final frame (also for a repeat visit and reduced motion): the fibre lies along the whole road, softly lit
    const rest = () => { for (const el of [tr, gl]) { el.style.strokeDasharray = "none"; el.style.strokeDashoffset = "0"; el.style.opacity = "1"; }
      tr.style.strokeWidth = "6"; gl.style.strokeWidth = "18"; hd.style.opacity = "0"; };
    if (seen || still) { rest(); return; }
    let raf = 0; const t0 = performance.now();
    const frame = (now: number) => {
      const t = (now - t0) / 1000;
      const appear = clamp(t / 0.4);                                   // 0–0.4: the point lights up on the far bend
      const run = easeIn(clamp((t - 0.4) / 1.2));                     // 0.4–1.6: it runs along the road and lays the fibre behind it
      const fade = 1 - clamp((t - 1.6) / 0.6);                        // 1.6–2.2: the head dies away, the line stays
      const s = run * L, p = r.getPointAtLength(s);
      hd.setAttribute("cx", String(p.x)); hd.setAttribute("cy", String(p.y));
      hd.setAttribute("r", String(9 + 9 * run)); hd.style.opacity = String(appear * fade);
      for (const el of [tr, gl]) { el.style.strokeDasharray = `${s} ${L * 2}`; el.style.strokeDashoffset = "0"; el.style.opacity = String(appear); }
      tr.style.strokeWidth = String(3 + 3 * run); gl.style.strokeWidth = String(10 + 8 * run);
      if (t >= 1.6 && !document.documentElement.classList.contains("dm-flash")) {
        document.documentElement.classList.add("dm-flash");
        setTimeout(() => document.documentElement.classList.remove("dm-flash"), 900);
      }
      if (t < 2.2) raf = requestAnimationFrame(frame); else rest();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <section className="ah" aria-label="Интернет DALACOM">
      {/* the user's title (10.12): RU «Интернет / для дома», KK «Үйіңізге арналған / интернет» — the word order differs,
          so both are written out and html[lang] shows one; the page translator leaves them alone (translate="no") */}
      <h1 className="ah__t"><span className="ah__ru" lang="ru" translate="no">Интернет<br />для дома</span><span className="ah__kk" lang="kk" translate="no">Үйіңізге арналған<br />интернет</span></h1>
      <div className="ah__img" aria-hidden="true">
        <div className="ah__art">
          <picture><source srcSet="/app/img/aul-1086.webp 1086w, /app/img/aul.webp 2172w" sizes="(max-width: 600px) 900px, 1400px" type="image/webp" /><img src="/app/img/aul.jpg" alt="" width={2172} height={724} decoding="async" fetchPriority="high" /></picture>
          <svg className="ah__light" viewBox="0 0 2172 724" preserveAspectRatio="none">
            <defs><filter id="aulGlow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9" /></filter>
              <radialGradient id="aulHead"><stop offset="0" stopColor="#F6F4FF" /><stop offset=".35" stopColor="#5DA7F0" /><stop offset="1" stopColor="#4A24B2" stopOpacity="0" /></radialGradient></defs>
            <path ref={road} d={ROAD} fill="none" stroke="none" />
            <path ref={glow} d={ROAD} fill="none" stroke="#2B87E3" strokeOpacity=".55" strokeLinecap="round" filter="url(#aulGlow)" style={{ opacity: 0 }} />
            <path ref={trail} d={ROAD} fill="none" stroke="#7CB9F5" strokeLinecap="round" style={{ opacity: 0 }} />
            <circle ref={head} r="9" fill="url(#aulHead)" style={{ opacity: 0 }} />
          </svg>
        </div>
      </div>
      <div className="ah__facts">
        {speed ? <div className="ah__sp skel-in"><small>до</small><b>{speed}</b><small>Мбит/с</small></div> : loading ? <Skeleton w={168} h={52} r={12} className="ah__sk" /> : null}
        <span className="ah__div" aria-hidden="true" />
        <span className="ah__fiber">Оптика<br />до дома</span>
      </div>
      <button className="b ah__go" onClick={onCheck}>Проверить адрес<Icon name="arrow" /></button>
      {fee != null ? <div className="ah__row"><span>Подключение</span><b className="num skel-in">{fee === 0 ? "0 ₸" : `${new Intl.NumberFormat("ru-RU").format(fee / 100)} ₸`}</b></div>
        : loading ? <div className="ah__row" aria-hidden="true"><span>Подключение</span><Skeleton w={64} h={22} /></div> : null}
    </section>
  );
}
