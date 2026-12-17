/**
 * The DALACOM map of с. Маншук (the user, 14.12): one vector map in the manner of 2ГИС for every screen — the subscriber's
 * map tab, the address step, the installer, the console. Top view, buildings with a little volume and flat roofs, white roads,
 * street names along the roads, house numbers on the buildings, the DALACOM status on the roof; 2D / 3D (an oblique view
 * with taller walls); light and dark themes; levels of detail by the scale; layers by the role:
 *   subscriber — houses and the availability of the connection (coverage) only;
 *   installer  — addresses, connection points (ОРК, poles), optical lines, active orders, installed ONT;
 *   staff      — the whole engineering map (CRM / OSS / УТО).
 * Data — only what the system has: the houses, streets and network of the ВПТС scheme (public/map/manshuk-vpts.json,
 * manshuk-geo.json: coordinates, angles, topology are not changed here), statuses — TMF645 feasibility + TMF637 products
 * (vmap.tsx toneOf, one rule for every map). No traffic, transport, trees, cars or other organisations.
 * Plots are schematic: each house's own rectangle cut by its neighbours and by the roads (no cadastral data in the system).
 * Coordinates: ВПТС metres, x east, y south (vmap.tsx p).
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { subsByHouse, toneOf, useVpts, type SubState, type VHouse, type Vpts } from "./vmap.tsx";
import { LoadError, SkeletonMap } from "./skeleton.tsx";
import "./dmap.css";

export type MapRole = "subscriber" | "installer" | "staff";
type Pt = [number, number];
type View = { cx: number; cy: number; span: number };
export type DMapApi = { fly: (x: number, y: number, span?: number) => void; center: () => { x: number; y: number } | null };

/* ─── the geometry of the village, computed once ─── */
type Geo = { streets: { n: string; main: boolean; p: Pt[] }[]; angle: Record<string, number> };
let GEO: Promise<Geo> | null = null;
const CX = 605, CY = 462;   // the map units of manshuk-geo.json: 1 unit = 1 m, the ВПТС origin at (605, 462)
const geo = () => (GEO ??= fetch("/map/manshuk-geo.json").then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }).then((g: any) => ({
  streets: g.streets.map((s: any) => ({ n: s.n, main: !!s.main, p: s.p.map(([x, y]: Pt) => [x - CX, y - CY] as Pt) })),
  angle: Object.fromEntries(g.houses.map((h: any) => [h.id, Number(h.a) || 0])),
})).catch((e) => { GEO = null; throw e; }));

const SOCIAL = ["школа", "админ", "ФАП"];
const sizeOf = (h: VHouse): [number, number, number] => h.flats ? (h.flats > 6 ? [34, 14, 9] : [20, 12, 9])   // length, depth, height (m)
  : SOCIAL.includes(h.kind) ? [22, 15, 6] : h.kind === "прочее" ? [9, 7, 3] : [13, 10, 4];
const rot = ([x, y]: Pt, a: number): Pt => { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
const rect = (cx: number, cy: number, w: number, d: number, a: number): Pt[] =>
  ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as Pt[]).map((p) => { const r = rot(p, a); return [cx + r[0], cy + r[1]] as Pt; });
/** Sutherland–Hodgman: keep the part of the polygon on the side of the line where f(p) <= 0 */
function clip(poly: Pt[], f: (p: Pt) => number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa <= 0) out.push(a);
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}
const ROAD_W = (main: boolean) => (main ? 10 : 7);   // the drawn width of the carriageway, m

type Bld = { h: VHouse; foot: Pt[]; plot: Pt[] | null; c: Pt; hM: number; a: number; social: boolean };
function build(d: Vpts, g: Geo): { blds: Bld[]; cover: { c: Pt; r: number }[] } {
  const blds: Bld[] = d.houses.map((h) => {
    const [w, dep, hM] = sizeOf(h), a = ((g.angle[h.id] ?? 0) * Math.PI) / 180;
    return { h, foot: rect(h.p[0], h.p[1], w, dep, a), plot: null, c: h.p, hM, a, social: SOCIAL.includes(h.kind) };
  });
  // schematic plots: the house's own rectangle, cut by the half-way lines to its neighbours and kept off the roads
  for (const b of blds) {
    if (b.h.flats || b.h.kind === "прочее") continue;
    let poly = rect(b.c[0], b.c[1], 26, 34, b.a);
    for (const o of blds) {
      if (o === b) continue;
      const dx = o.c[0] - b.c[0], dy = o.c[1] - b.c[1], dd = Math.hypot(dx, dy);
      if (dd > 60 || dd < 0.1) continue;
      const mx = (b.c[0] + o.c[0]) / 2, my = (b.c[1] + o.c[1]) / 2;
      poly = clip(poly, (p) => (p[0] - mx) * dx + (p[1] - my) * dy + 0.6 * dd);   // a 0.6 m gap between plots
      if (poly.length < 3) break;
    }
    for (const s of g.streets) {
      const [p0, p1] = s.p, vx = p1[0] - p0[0], vy = p1[1] - p0[1], L = Math.hypot(vx, vy), nx = -vy / L, ny = vx / L;
      const side = Math.sign((b.c[0] - p0[0]) * nx + (b.c[1] - p0[1]) * ny) || 1, off = ROAD_W(s.main) / 2 + 1.5;
      const t = ((b.c[0] - p0[0]) * vx + (b.c[1] - p0[1]) * vy) / (L * L);
      if (t < -0.15 || t > 1.15 || Math.abs((b.c[0] - p0[0]) * nx + (b.c[1] - p0[1]) * ny) > 45) continue;
      poly = clip(poly, (p) => off - side * ((p[0] - p0[0]) * nx + (p[1] - p0[1]) * ny));
      if (poly.length < 3) break;
    }
    b.plot = poly.length >= 3 ? poly : null;
  }
  // GPON coverage: around each ОРК, the circle that holds the houses the scheme serves from it (no invented radius)
  const cover = d.boxes.filter((x) => x.p).map((x) => {
    const hs = d.houses.filter((h) => h.box === x.id);
    const r = hs.length ? Math.max(...hs.map((h) => Math.hypot(h.p[0] - x.p![0], h.p[1] - x.p![1]))) + 14 : 26;
    return { c: x.p as Pt, r: Math.min(r, 160) };
  });
  return { blds, cover };
}

/* ─── layers ─── */
type LayerId = "houses" | "cover" | "cables" | "cabs" | "poles" | "ont" | "orders" | "installers" | "alarms";
const LAYERS: { id: LayerId; title: string; roles: MapRole[]; off?: string }[] = [
  { id: "houses", title: "Дома и адреса", roles: ["subscriber", "installer", "staff"] },
  { id: "cover", title: "Покрытие GPON", roles: ["subscriber", "installer", "staff"] },
  { id: "cables", title: "Оптические линии", roles: ["installer", "staff"] },
  { id: "cabs", title: "ОРК и шкафы", roles: ["installer", "staff"] },
  { id: "poles", title: "Опоры", roles: ["installer", "staff"] },
  { id: "ont", title: "Установленные ONT", roles: ["installer", "staff"] },
  { id: "orders", title: "Активные заявки", roles: ["installer", "staff"] },
  { id: "installers", title: "Инсталляторы", roles: ["staff"], off: "местоположение инсталляторов в систему не передаётся" },
  { id: "alarms", title: "Аварии", roles: ["staff"], off: "аварии ведёт консоль техучёта — на карту не выведены" },
];
const DEFAULT_ON: Record<MapRole, LayerId[]> = {
  subscriber: ["houses"],
  installer: ["houses", "cabs", "poles", "orders"],
  staff: ["houses", "cover", "cables", "cabs", "poles", "ont", "orders"],
};
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private */ } } };

/* ─── level of detail: a smooth 0…1 by metres per pixel (k): 1 below `full`, 0 above `none` ─── */
const lod = (k: number, full: number, none: number) => Math.max(0, Math.min(1, (none - k) / (none - full)));

type Props = {
  role?: MapRole; selected?: string | null; onHouse?: (h: VHouse) => void;
  start?: { x: number; y: number; span?: number } | null;
  onMove?: (c: { x: number; y: number; moving: boolean }) => void;
  point?: { x: number; y: number } | null; still?: boolean; label: string;
  /** jobs of the installer: their houses get a marker */
  jobs?: string[]; children?: ReactNode; className?: string;
  /** screen pixels covered by the page's own header and bottom sheet: the fit and the centring on a house use the band between them */
  pad?: { top?: number; bottom?: number };
};

export const DMap = forwardRef<DMapApi, Props>(function DMap({ role = "subscriber", selected, onHouse, start, onMove, point, still, label, jobs, children, className, pad }, ref) {
  const data = useVpts();
  const [g, setG] = useState<Geo | null>(null);
  const [gErr, setGErr] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => { let on = true; setGErr(false); geo().then((x) => on && setG(x), () => on && setGErr(true)); return () => { on = false; }; }, [round]);
  const [subs, setSubs] = useState<Record<string, SubState>>({});
  useEffect(() => { let on = true; const load = () => subsByHouse().then((x) => on && setSubs(x)); load(); const t = setInterval(load, 15000); return () => { on = false; clearInterval(t); }; }, []);
  const world = useMemo(() => (data && g ? build(data, g) : null), [data, g]);
  const ready = !!world;

  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 390, h: el.clientHeight || 600 }));
    ro.observe(el); setSize({ w: el.clientWidth || 390, h: el.clientHeight || 600 });
    return () => ro.disconnect();
  }, []);
  const [view, setView] = useState<View>(() => start ? { cx: start.x, cy: start.y, span: start.span ?? 260 } : { cx: 0, cy: 0, span: 700 });
  const vref = useRef(view); vref.current = view;
  const sref = useRef(size); sref.current = size;
  const padT = pad?.top ?? 0, padB = pad?.bottom ?? 0;
  /** the map y to put in the frame centre so that the point y sits in the middle of the free band */
  const shiftY = (y: number, span: number, sq: number) => y - (((padT - padB) / 2) * span) / Math.max(1, sref.current.w) / sq;
  // the whole village fits the frame at the start (unless a start point is given)
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || !size.w || !data) return; fitted.current = true;
    if (start) return;
    const f = selected ? data.houses.find((h) => h.id === selected) : undefined;   // a chosen house: it is in the middle from the start
    const sq = 1 - 0.42 * (store.get("dalacom-map-3d") === "1" ? 1 : 0);
    if (f) { const sp = Math.max(140, size.w * 0.45); setView({ cx: f.p[0], cy: shiftY(f.p[1], sp, sq), span: sp }); return; }
    const [x0, y0, x1, y1] = data.bounds, free = Math.max(160, size.h - padT - padB);
    const sp = Math.max((x1 - x0) * 1.05, ((y1 - y0) * 1.05 * sq * size.w) / free);
    setView({ cx: (x0 + x1) / 2, cy: shiftY((y0 + y1) / 2, sp, sq), span: sp });
  }, [size.w, size.h, data]);

  /* 2D / 3D: s = the vertical squash of the ground (1 = straight down), ex = how tall the walls look */
  const [mode3d, setMode3d] = useState(() => store.get("dalacom-map-3d") === "1");
  const [tilt, setTilt] = useState(mode3d ? 1 : 0);
  useEffect(() => {
    store.set("dalacom-map-3d", mode3d ? "1" : "0");
    const to = mode3d ? 1 : 0, from = tilt;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setTilt(to); return; }
    const t0 = performance.now(); let raf = 0;
    const step = (now: number) => { const t = Math.min(1, (now - t0) / 480), e = 1 - Math.pow(1 - t, 3); setTilt(from + (to - from) * e); if (t < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf);
  }, [mode3d]);
  const s = 1 - 0.42 * tilt, ex = 0.32 + 0.95 * tilt;
  const [theme, setTheme] = useState<"light" | "dark">(() => (store.get("dalacom-map-theme") === "dark" ? "dark" : "light"));
  useEffect(() => store.set("dalacom-map-theme", theme), [theme]);
  const [on, setOn] = useState<Set<LayerId>>(() => {
    const saved = store.get(`dalacom-map-layers:${role}`);
    const allowed = LAYERS.filter((l) => l.roles.includes(role) && !l.off).map((l) => l.id);
    return new Set((saved ? (saved.split(",") as LayerId[]) : DEFAULT_ON[role]).filter((x) => allowed.includes(x)));
  });
  useEffect(() => store.set(`dalacom-map-layers:${role}`, [...on].join(",")), [on, role]);
  const [panel, setPanel] = useState(false);

  /* camera moves */
  const anim = useRef(0);
  const clamp = (v: View): View => {
    if (!data) return v;
    const [x0, y0, x1, y1] = data.bounds;
    return { span: Math.min(1600, Math.max(40, v.span)), cx: Math.min(x1 + 160, Math.max(x0 - 160, v.cx)), cy: Math.min(y1 + 160, Math.max(y0 - 160, v.cy)) };
  };
  const fly = (x: number, y: number, sp?: number, ms = 520, centre = false) => {
    cancelAnimationFrame(anim.current);
    const a = vref.current, span = sp ?? Math.min(a.span, Math.max(150, sref.current.w * 0.4));
    const b = clamp({ cx: x, cy: centre ? shiftY(y, span, s) : y, span });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setView(b); return; }
    const t0 = performance.now(), ease = (t: number) => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = (now: number) => { const t = Math.min(1, (now - t0) / ms), q = ease(t);
      setView({ cx: a.cx + (b.cx - a.cx) * q, cy: a.cy + (b.cy - a.cy) * q, span: a.span * Math.pow(b.span / a.span, q) }); if (t < 1) anim.current = requestAnimationFrame(step); };
    anim.current = requestAnimationFrame(step);
  };
  useImperativeHandle(ref, () => ({ fly: (x, y, sp) => fly(x, y, sp), center: () => ({ x: vref.current.cx, y: vref.current.cy }) }), [data]);
  useEffect(() => { if (!selected || still || !data) return; const h = data.houses.find((x) => x.id === selected); if (h) fly(h.p[0], h.p[1], undefined, 520, true); }, [selected, data]);

  const k = view.span / Math.max(1, size.w);   // metres per screen pixel
  const toMap = (cx: number, cy: number) => { const r = box.current!.getBoundingClientRect(); return { x: vref.current.cx + (cx - r.left - r.width / 2) * k, y: vref.current.cy + (cy - r.top - r.height / 2) * k / s }; };
  const scr = (x: number, y: number): Pt => [(x - view.cx) / k + size.w / 2, ((y - view.cy) * s) / k + size.h / 2];

  /* pointers: drag with inertia, two-finger pinch, tap, double tap */
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const gest = useRef<{ x: number; y: number; t: number; moved: boolean; d?: number; v: View; trail: { t: number; x: number; y: number }[] } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const moved = (moving: boolean) => onMove?.({ x: vref.current.cx, y: vref.current.cy, moving });
  const interactive = !still;
  const down = (e: React.PointerEvent) => {
    if (!interactive || (e.target as Element).closest(".dm__ui")) return;
    cancelAnimationFrame(anim.current);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...ptrs.current.values()], now = performance.now();
    gest.current = ps.length === 1 ? { x: e.clientX, y: e.clientY, t: now, moved: false, v: vref.current, trail: [{ t: now, x: e.clientX, y: e.clientY }] }
      : { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2, t: 0, moved: true, d: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), v: vref.current, trail: [] };
  };
  const move = (e: React.PointerEvent) => {
    const gs = gest.current; if (!gs || !ptrs.current.has(e.pointerId)) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...ptrs.current.values()], v0 = gs.v, kk = v0.span / Math.max(1, size.w);
    if (ps.length >= 2 && gs.d) {
      const d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), mx = (ps[0].x + ps[1].x) / 2, my = (ps[0].y + ps[1].y) / 2;
      setView(clamp({ span: v0.span * gs.d / Math.max(1, d), cx: v0.cx - (mx - gs.x) * kk, cy: v0.cy - ((my - gs.y) * kk) / s })); moved(true);
    } else {
      const dx = e.clientX - gs.x, dy = e.clientY - gs.y;
      if (!gs.moved && Math.hypot(dx, dy) < 6) return;
      gs.moved = true; const now = performance.now();
      gs.trail.push({ t: now, x: e.clientX, y: e.clientY }); while (gs.trail.length > 2 && now - gs.trail[0].t > 100) gs.trail.shift();
      setView(clamp({ ...v0, cx: v0.cx - dx * kk, cy: v0.cy - (dy * kk) / s })); moved(true);
    }
  };
  const up = (e: React.PointerEvent) => {
    const gs = gest.current; if (!ptrs.current.delete(e.pointerId)) return;
    if (ptrs.current.size === 1) { const [p] = [...ptrs.current.values()]; gest.current = { x: p.x, y: p.y, t: 0, moved: true, v: vref.current, trail: [] }; return; }
    gest.current = null;
    if (!gs) return;
    if (!gs.moved && performance.now() - gs.t < 500) {
      const now = performance.now(), lt = lastTap.current;
      if (lt && now - lt.t < 320 && Math.hypot(lt.x - e.clientX, lt.y - e.clientY) < 30) {   // double tap: closer, to the tapped point
        lastTap.current = null; const m = toMap(e.clientX, e.clientY); fly(m.x, m.y, vref.current.span * 0.5, 360); return;
      }
      lastTap.current = { t: now, x: e.clientX, y: e.clientY };
      if (onHouse && data) {
        const m = toMap(e.clientX, e.clientY), lim = Math.max(10, 18 * k);
        let best: VHouse | undefined, bd = Infinity;
        for (const h of data.houses) { const d = Math.hypot(h.p[0] - m.x, h.p[1] - m.y); if (d < bd) { bd = d; best = h; } }
        if (best && bd < lim) onHouse(best);
      }
      return;
    }
    // inertia: the map keeps the speed of the last 100 ms and slows down
    const tr = gs.trail;
    if (tr.length >= 2 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const a = tr[0], b = tr[tr.length - 1], dt = Math.max(16, b.t - a.t);
      let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
      if (Math.hypot(vx, vy) > 0.25) {
        let last = performance.now();
        const step = (now: number) => {
          const d = now - last; last = now; const kk = vref.current.span / Math.max(1, sref.current.w);
          setView((v) => clamp({ ...v, cx: v.cx - vx * d * kk, cy: v.cy - (vy * d * kk) / s }));
          const f = Math.pow(0.93, d / 16); vx *= f; vy *= f;
          if (Math.hypot(vx, vy) > 0.02) anim.current = requestAnimationFrame(step); else moved(false);
        };
        anim.current = requestAnimationFrame(step); return;
      }
    }
    moved(false);
  };
  const wheel = (e: React.WheelEvent) => {
    if (!interactive) return;
    const m = toMap(e.clientX, e.clientY), f = Math.exp(e.deltaY * 0.0016), v = vref.current;
    const sp = Math.min(1600, Math.max(40, v.span * f)), r = sp / v.span;
    setView(clamp({ span: sp, cx: m.x + (v.cx - m.x) * r, cy: m.y + (v.cy - m.y) * r })); moved(false);
  };
  useEffect(() => { const el = box.current; if (!el || !interactive) return; const stop = (e: WheelEvent) => e.preventDefault(); el.addEventListener("wheel", stop, { passive: false }); return () => el.removeEventListener("wheel", stop); }, [interactive]);
  const zoom = (f: number) => fly(vref.current.cx, vref.current.cy, vref.current.span * f, 320);

  /* ─── what is drawn at this scale ─── */
  const L = (id: LayerId) => on.has(id);
  const oPlots = lod(k, 0.42, 0.7), oNums = lod(k, 0.36, 0.5), oStreets = lod(k, 1.3, 1.9), oPoles = lod(k, 0.7, 1.1), oCabLbl = lod(k, 0.5, 0.8);
  const oCover = role === "subscriber" ? 0.55 + 0.45 * (1 - lod(k, 0.5, 1.6)) : 0.6;
  const sel = selected && data ? data.houses.find((h) => h.id === selected) : undefined;

  // labels: placed by priority in screen pixels; one that would overlap a placed label is not drawn (no collisions)
  const labels = useMemo(() => {
    if (!world || !g || !size.w) return [] as { key: string; x: number; y: number; a: number; text: string; cls: string; o: number }[];
    const placed: [number, number, number, number][] = [];
    const out: { key: string; x: number; y: number; a: number; text: string; cls: string; o: number }[] = [];
    const fits = (x: number, y: number, w: number, h: number, a: number) => {
      const c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a)), bw = w * c + h * sn, bh = w * sn + h * c;
      const r: [number, number, number, number] = [x - bw / 2, y - bh / 2, x + bw / 2, y + bh / 2];
      if (r[2] < -40 || r[0] > size.w + 40 || r[3] < -20 || r[1] > size.h + 20) return false;
      if (placed.some((q) => !(r[2] < q[0] || r[0] > q[2] || r[3] < q[1] || r[1] > q[3]))) return false;
      placed.push(r); return true;
    };
    const tw = (t: string, px: number) => t.length * px * 0.56 + 8;
    if (sel && L("houses")) {   // the selected house: its address over the pin
      const [x, y] = scr(sel.p[0], sel.p[1]);
      const t = sel.title ?? `${sel.street ? `${sel.street}, ` : ""}${sel.number ?? ""}`.trim();
      if (t && fits(x, y - 52, tw(t, 13), 22, 0)) out.push({ key: "sel", x, y: y - 52, a: 0, text: t, cls: "dm__lb dm__lb--sel", o: 1 });
    }
    // street names along the roads (main streets first), tried at the middle, then at a third and two thirds
    if (oStreets > 0) for (const st of [...g.streets].sort((a, b) => Number(b.main) - Number(a.main))) {
      const [p0, p1] = st.p.map(([x, y]) => scr(x, y));
      let a = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]); if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
      const px = st.main ? 13 : 12, w = tw(st.n, px);
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < w + 30) continue;
      for (const t of [0.5, 0.32, 0.68, 0.2, 0.8]) {
        const x = p0[0] + (p1[0] - p0[0]) * t, y = p0[1] + (p1[1] - p0[1]) * t;
        if (fits(x, y, w, px + 6, a)) { out.push({ key: `st-${st.n}`, x, y, a: (a * 180) / Math.PI, text: st.n, cls: `dm__lb dm__lb--st ${st.main ? "dm__lb--main" : ""}`, o: st.main ? 1 : oStreets }); break; }
      }
    }
    // social objects by name, then house numbers on the roofs
    if (L("houses")) for (const b of world.blds) {
      if (!b.social || !b.h.title || k > 1.25) continue;
      const [x, y] = scr(b.c[0], b.c[1]);
      if (fits(x, y + 4, tw(b.h.title, 11), 16, 0)) out.push({ key: `so-${b.h.id}`, x, y: y + 4, a: 0, text: b.h.title, cls: "dm__lb dm__lb--soc", o: lod(k, 0.9, 1.25) });
    }
    if (L("houses") && oNums > 0) for (const b of world.blds) {
      if (!b.h.number || b.h.id === selected || (b.social && b.h.title)) continue;
      const [x, y0] = scr(b.c[0], b.c[1]), y = y0 - (b.hM * ex) / k;   // on the roof
      if (fits(x, y, tw(b.h.number, 11), 14, 0)) out.push({ key: `no-${b.h.id}`, x, y, a: 0, text: b.h.number, cls: "dm__lb dm__lb--no", o: oNums });
    }
    return out;
  }, [world, g, view, size, tilt, selected, on, role]);

  // ground → screen: one transform for the ground layers; the walls and roofs of a building are offset upwards on the screen
  const gT = `translate(${size.w / 2} ${size.h / 2}) scale(${1 / k} ${s / k}) translate(${-view.cx} ${-view.cy})`;
  const P = (pts: Pt[]) => pts.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(" ");
  const lift = (pts: Pt[], hM: number): Pt[] => { const dy = (hM * ex) / s; return pts.map(([x, y]) => [x, y - dy]); };
  const visible = (b: Bld) => { const [x, y] = scr(b.c[0], b.c[1]); return x > -60 && x < size.w + 60 && y > -80 && y < size.h + 60; };
  const blds = world ? world.blds.filter(visible).sort((a, b) => a.c[1] - b.c[1]) : [];
  const jobSet = new Set(jobs ?? []);
  const roles = LAYERS.filter((l) => l.roles.includes(role));

  return (
    <div ref={box} className={`dmap dmap--${theme} ${still ? "dmap--still" : ""} ${ready ? "dmap--ready" : ""} ${className ?? ""}`} role="application" aria-label={label}
      style={{ "--dm-pt": `${padT}px`, "--dm-pb": `${padB}px` } as CSSProperties} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}>
      {world && size.w > 0 && <svg className="dm__svg" width={size.w} height={size.h} aria-hidden="true" {...({ translate: "no" } as object)}>
        <rect width={size.w} height={size.h} className="dm__bg" />
        <g transform={gT}>
          {L("cover") && <g className="dm__cover" style={{ opacity: oCover }}>{world.cover.map((c, i) => <circle key={i} cx={c.c[0]} cy={c.c[1]} r={c.r} />)}</g>}
          {oPlots > 0 && L("houses") && <g className="dm__plots" style={{ opacity: oPlots }}>{world.blds.map((b) => b.plot && <polygon key={b.h.id} points={P(b.plot)} />)}</g>}
          <g className="dm__roads">
            {g!.streets.map((st) => <polyline key={`c${st.n}`} points={P(st.p)} className="dm__road-c" style={{ strokeWidth: ROAD_W(st.main) + 2.4 }} />)}
            {g!.streets.map((st) => <polyline key={`r${st.n}`} points={P(st.p)} className="dm__road" style={{ strokeWidth: ROAD_W(st.main) }} />)}
          </g>
          {L("cables") && <g className="dm__cables">{data!.cables.map((c) => <polyline key={c.id} points={P(c.g)} className={`dm__cb dm__cb--${c.fibers >= 12 ? "trunk" : c.fibers >= 4 ? "dist" : "drop"}`} />)}</g>}
          {L("poles") && oPoles > 0 && <g className="dm__poles" style={{ opacity: oPoles }}>{data!.structures.filter((x) => x.kind !== "site").map((x) => <circle key={x.id} cx={x.p[0]} cy={x.p[1]} r={1.6 * Math.max(1, k * 1.4)} className={`dm__pole dm__pole--${x.kind}`} />)}</g>}
          {/* buildings: the shadow, the walls (the four sides from the ground to the roof), the flat roof in the status colour */}
          {L("houses") && <g className="dm__blds">{blds.map((b) => {
            const tone = b.h.id === selected ? "sel" : toneOf(b.h, subs[b.h.id]), roof = lift(b.foot, b.hM);
            const walls = b.foot.map((p, i) => { const q = b.foot[(i + 1) % 4]; return `M${p[0]},${p[1]}L${q[0]},${q[1]}L${roof[(i + 1) % 4][0]},${roof[(i + 1) % 4][1]}L${roof[i][0]},${roof[i][1]}Z`; }).join("");
            return <g key={b.h.id} className={`dm__b dm__b--${tone} ${b.social ? "dm__b--soc" : ""}`}>
              <polygon points={P(b.foot.map(([x, y]) => [x + 0.9 * b.hM * ex * 0.35, y + 0.6]))} className="dm__shadow" />
              <path d={walls} className="dm__wall" />
              <polygon points={P(roof)} className="dm__roof" />
              {(L("ont") && (subs[b.h.id] === "active" || subs[b.h.id] === "restricted" || b.h.flats)) && <circle cx={roof[1][0]} cy={roof[1][1]} r={Math.max(1.8, 3 * k)} className="dm__ont" />}
              {(L("orders") && subs[b.h.id] === "pending") && <circle cx={roof[0][0]} cy={roof[0][1]} r={Math.max(2, 3.4 * k)} className="dm__order" />}
              {jobSet.has(b.h.id) && <circle cx={b.c[0]} cy={b.c[1] - (b.hM * ex) / s} r={Math.max(6, 9 * k)} className="dm__job" />}
            </g>;
          })}</g>}
          {L("cabs") && <g className="dm__cabs">{data!.boxes.filter((x) => x.p).map((x) => <rect key={x.id} x={x.p![0] - 3.2 * Math.max(1, k)} y={x.p![1] - 3.2 * Math.max(1, k)} width={6.4 * Math.max(1, k)} height={6.4 * Math.max(1, k)} rx={1.4 * Math.max(1, k)} className={`dm__cab ${x.splitter ? "" : "dm__cab--ork"}`} />)}
            {data!.site && <rect x={data!.site.p[0] - 5 * Math.max(1, k)} y={data!.site.p[1] - 5 * Math.max(1, k)} width={10 * Math.max(1, k)} height={10 * Math.max(1, k)} rx={2.4 * Math.max(1, k)} className="dm__site" />}</g>}
        </g>
        {/* screen-space marks: the gate point, the pin of the selected house, the labels */}
        {point && (() => { const [x, y] = scr(point.x, point.y); return <g className="dm__pt"><circle cx={x} cy={y} r={8} /><circle cx={x} cy={y} r={3.5} /></g>; })()}
        {sel && L("houses") && (() => { const [x, y0] = scr(sel.p[0], sel.p[1]), y = y0 - (sizeOf(sel)[2] * ex) / k;
          return <g className="dm__pin" transform={`translate(${x} ${y})`}><ellipse cx={0} cy={2} rx={7} ry={2.6} className="dm__pin-sh" /><path d="M0 0C-3 -7 -12 -13 -12 -22a12 12 0 0 1 24 0C12 -13 3 -7 0 0Z" /><circle cy={-22} r={4.4} /></g>; })()}
        <g className="dm__lbls">
          {labels.map((l) => <text key={l.key} transform={`translate(${l.x.toFixed(1)} ${l.y.toFixed(1)}) rotate(${l.a.toFixed(1)})`} className={l.cls} style={{ opacity: l.o }}>{l.text}</text>)}
          {L("cabs") && oCabLbl > 0 && data!.boxes.filter((x) => x.p).map((x) => { const [px, py] = scr(x.p![0], x.p![1]); return <text key={x.id} x={px} y={py - 10} className="dm__lb dm__lb--cab" style={{ opacity: oCabLbl }}>{x.short.replace(/^50\/001/, "")}</text>; })}
        </g>
      </svg>}
      {/* the skeleton of the same geometry while the data come; it dissolves when the map is drawn */}
      <div className={`dm__skel ${ready ? "dm__skel--off" : ""}`} aria-hidden={ready}>
        <SkeletonMap />
        {(gErr || data === null) && <div className="dm__err"><LoadError text="Карта не загрузилась. Проверьте связь и попробуйте ещё раз." onRetry={() => { setRound((r) => r + 1); }} /></div>}
      </div>
      {interactive && ready && <div className="dm__ui">
        <div className="dm__grp">
          <button type="button" className={`dm__btn ${panel ? "on" : ""}`} aria-label="Слои карты" aria-expanded={panel} onClick={() => setPanel(!panel)}><LayersIcon /></button>
        </div>
        <div className="dm__grp">
          <button type="button" className="dm__btn" aria-label="Приблизить" onClick={() => zoom(0.55)}>+</button>
          <button type="button" className="dm__btn" aria-label="Отдалить" onClick={() => zoom(1 / 0.55)}>−</button>
        </div>
        <div className="dm__grp">
          <button type="button" className="dm__btn dm__btn--t" aria-pressed={mode3d} aria-label={mode3d ? "Вид сверху (2D)" : "Объёмный вид (3D)"} onClick={() => setMode3d(!mode3d)}>{mode3d ? "2D" : "3D"}</button>
        </div>
      </div>}
      {panel && interactive && <div className="dm__panel dm__ui" role="dialog" aria-label="Слои карты">
        <div className="dm__ph"><b>Слои</b><button type="button" className="dm__x" aria-label="Закрыть" onClick={() => setPanel(false)}>×</button></div>
        <ul>{roles.map((l) => <li key={l.id} className={l.off ? "off" : ""}>
          <label><input type="checkbox" disabled={!!l.off} checked={!l.off && on.has(l.id)} onChange={() => setOn((x) => { const n = new Set(x); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n; })} />
            <span>{l.title}{l.off && <small>{l.off}</small>}</span></label></li>)}</ul>
        <div className="dm__seg" role="radiogroup" aria-label="Тема карты">
          {(["light", "dark"] as const).map((t) => <button key={t} type="button" role="radio" aria-checked={theme === t} className={theme === t ? "on" : ""} onClick={() => setTheme(t)}>{t === "light" ? "Светлая" : "Тёмная"}</button>)}
        </div>
      </div>}
      {children}
    </div>
  );
});

function LayersIcon() {
  return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3 2.5 8 12 13l9.5-5L12 3Z" fill="currentColor" opacity=".9" /><path d="m4.4 11.6-1.9 1L12 17.6l9.5-5-1.9-1L12 15.6l-7.6-4Z" fill="currentColor" opacity=".55" /></svg>;
}
