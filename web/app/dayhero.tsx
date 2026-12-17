/**
 * «Мой день» of the installer: the night-violet hero under the DALACOM bar — the day's title, who, the date, the shift and
 * its status — with slowly flowing light lines on the right (a canvas: a fan of fine curves in the brand violet → sky,
 * drawn additively so they glow where they cross). The lines only decorate: aria-hidden, paused when the hero is off screen
 * or the tab is hidden, and still (one frame) with prefers-reduced-motion.
 */
import { useEffect, useRef } from "react";

export type DayStatus = { tone: "on" | "trip" | "off" | "idle"; text: string };

/** the flowing light lines (also the balance card of the console account page, 15.12) */
export function Lines({ className = "dh__lines" }: { className?: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const g = c.getContext("2d"); if (!g) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, raf = 0, seen = true, t0 = performance.now();
    const size = () => {
      const r = c.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1);
      w = r.width; h = r.height; c.width = Math.round(w * k); c.height = Math.round(h * k); g.setTransform(k, 0, 0, k, 0, 0);
    };
    const N = 26;
    const draw = (t: number) => {
      g.clearRect(0, 0, w, h);
      g.globalCompositeOperation = "lighter";
      // the fan runs from the lower middle of the hero up to the upper right corner and leaves the picture there
      const x0 = w * 0.18, y0 = h * 1.12, x1 = w * 1.12, y1 = -h * 0.05;
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len;
      for (let i = 0; i < N; i++) {
        const f = i / (N - 1);
        const grad = g.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, "rgba(108, 68, 217, 0)");
        const mid = 1 - Math.abs(f - 0.5) * 2;
        grad.addColorStop(0.3, `rgba(150, 113, 246, ${0.22 + 0.30 * mid})`);
        grad.addColorStop(0.62, `rgba(206, 190, 255, ${0.45 + 0.40 * mid})`);
        grad.addColorStop(0.9, `rgba(140, 170, 255, ${0.25 + 0.25 * mid})`);
        grad.addColorStop(1, "rgba(91, 175, 249, 0.05)");
        g.strokeStyle = grad; g.lineWidth = i % 6 === 3 ? 1.8 : 1;
        g.shadowColor = "rgba(170, 140, 255, .9)"; g.shadowBlur = i % 6 === 3 ? 10 : 4;
        g.beginPath();
        for (let s = 0; s <= 1.0001; s += 1 / 48) {
          // the lines spread apart towards the top right and sway — each with its own phase, so the fan breathes
          const spread = (f - 0.5) * (34 + 120 * s * s);
          const sway = Math.sin(s * Math.PI * 1.7 + t * 0.55 + f * 2.2) * (10 + 22 * s) + Math.sin(s * 5.1 - t * 0.35 + f * 4) * 4;
          const o = spread + sway;
          const x = x0 + dx * s + nx * o, y = y0 + dy * s + ny * o;
          s === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
        }
        g.stroke();
      }
      g.globalCompositeOperation = "source-over";
    };
    const loop = (now: number) => { draw((now - t0) / 1000); raf = seen && !document.hidden ? requestAnimationFrame(loop) : 0; };
    const start = () => { if (!raf && !still && seen && !document.hidden) raf = requestAnimationFrame(loop); };
    size(); draw(0.8); start();
    const ro = new ResizeObserver(() => { size(); draw((performance.now() - t0) / 1000); }); ro.observe(c);
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; start(); }); io.observe(c);
    const vis = () => start(); document.addEventListener("visibilitychange", vis);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener("visibilitychange", vis); };
  }, []);
  return <canvas ref={cv} className={className} aria-hidden="true" />;
}

export function DayHero({ name, date, shift, status }: { name: string; date: string; shift: string | null; status: DayStatus }) {
  return (
    <section className="dh">
      <Lines />
      <div className="dh__in">
        <h1 className="dh__t">Мой день</h1>
        <p className="dh__who" translate="no">{name}</p>
        <p className="dh__d">{date}</p>
        {shift && <p className="dh__d">{shift}</p>}
        <p className={`dh__st dh__st--${status.tone}`}><i aria-hidden="true" />{status.text}</p>
      </div>
    </section>
  );
}

/** the empty day: a toolbox with a done badge and a coil of drop cable (line art in the brand violet) */
export function EmptyDayArt() {
  return (
    <svg className="dh__art" viewBox="0 0 220 150" aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="108" cy="132" rx="84" ry="11" fill="#EEEAFB" />
      <g stroke="#6C44D9" strokeWidth="3">
        <path d="M82 40V28a6 6 0 0 1 6-6h40a6 6 0 0 1 6 6v12" />
        <rect x="40" y="40" width="136" height="86" rx="12" fill="#F3F0FD" />
        <path d="M40 72h136" />
        <rect x="68" y="64" width="16" height="16" rx="3" fill="#fff" />
        <rect x="132" y="64" width="16" height="16" rx="3" fill="#fff" />
        <ellipse cx="168" cy="118" rx="26" ry="11" fill="#F7F5FE" />
        <ellipse cx="168" cy="118" rx="18" ry="7" />
        <path d="M194 118c4 0 8-2 10-6l6-2" />
        <rect x="204" y="104" width="12" height="9" rx="2" transform="rotate(-18 210 108)" fill="#fff" />
      </g>
      <g className="dh__ok"><circle cx="176" cy="30" r="15" fill="#fff" stroke="#6C44D9" strokeWidth="3" />
      <path d="m169 30 5 5 9-10" stroke="#6C44D9" strokeWidth="3" /></g>
    </svg>
  );
}
