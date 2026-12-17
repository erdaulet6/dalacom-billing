/**
 * The map of с. Маншук from the as-built scheme «ВПТС итог.» — the one list of houses for billing and the tech module
 * (the user's decision, 11.12.2026). Data: /map/manshuk-vpts.json (scripts/import-vpts.ts from the tech module's
 * seed-manshuk.json) and the apartment blocks /map/manshuk-mdu.json. Drawn as SVG in metres (x east, y south):
 * houses at their scheme points, street names at their houses (the scheme has no street lines), cable routes, poles,
 * manholes, cabinets (ОРКСПн / ОРК) and the АТС50 node. House colour = TMF645 feasibility + TMF637 subscriptions (no
 * personal data). One finger or the mouse moves the map, two fingers or the wheel zoom; a tap on a house → onHouse.
 * Used by the installer's plan of the house, the tariff step's plan, the public map /map/ and the console «Схема села».
 * The subscriber's «Карта» tab, the address step and the gate pin show the 3D village (map3d.tsx) with the same houses.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from "react";
import "./vmap.css";

export type VHouse = { id: string; loc?: string; code?: string | null; name: string; street: string | null; number: string | null; title?: string | null; kind: string;
  lat: number; lon: number; p: [number, number]; box: string | null; cabinet: string | null; feasibility: "confirmed" | "out_of_zone" | "social" | "unverified";
  dropM?: number | null; pole?: string | null; flats?: number; entrances?: number; floors?: number };
export type Vpts = { origin: { lat: number; lon: number }; bounds: [number, number, number, number]; houses: VHouse[]; streets: { id: string; name: string; short: string }[];
  boxes: { id: string; name: string; short: string; capacity: number; splitter: string | null; p?: [number, number] }[];
  structures: { id: string; kind: string; name: string; p: [number, number] }[]; cables: { id: string; name: string; fibers: number; g: [number, number][] }[];
  site: { id: string; name: string; p: [number, number] } | null; source: any };

const MY = 111320;
const mx = (o: { lat: number }) => MY * Math.cos((o.lat * Math.PI) / 180);
export const toXY = (d: Vpts, lat: number, lon: number): [number, number] => [(lon - d.origin.lon) * mx(d.origin), (d.origin.lat - lat) * MY];
export const toLatLon = (d: Vpts, x: number, y: number) => ({ lat: +(d.origin.lat - y / MY).toFixed(6), lon: +(d.origin.lon + x / mx(d.origin)).toFixed(6) });

let DATA: Promise<Vpts | null> | undefined;
/** the scheme and the apartment blocks, loaded once: a block that is not a scheme house is added at its point */
export const vpts = () => (DATA ??= Promise.all([fetch("/map/manshuk-vpts.json").then((r) => r.json()), fetch("/map/manshuk-mdu.json").then((r) => r.json()).catch(() => ({ blocks: [] }))])
  .then(([d, m]: [Vpts, any]) => {
    for (const b of m.blocks ?? []) {
      const h = d.houses.find((x) => x.id === b.id);
      const box = d.boxes.find((x) => x.id === b.box) ?? (b.network?.boxes ?? []).find((x: any) => x.id === b.box);
      const add = { flats: b.flats, entrances: b.entrances, floors: b.floors, kind: b.kind ?? h?.kind ?? "жилой", name: b.name, street: b.street ?? null, number: b.number ?? null,
        box: b.box ?? null, cabinet: box?.name ?? null, feasibility: (box ? "confirmed" : "unverified") as VHouse["feasibility"] };
      if (h) Object.assign(h, add);
      else if (b.lat != null) d.houses.push({ id: b.id, loc: b.loc, code: null, title: null, lat: b.lat, lon: b.lon, p: toXY(d, b.lat, b.lon), ...add });
    }
    return d;
  }).catch(() => null));

/** subscriptions of the village by house: TMF637 product status and place only (public, no personal data) */
export type SubState = "active" | "pending" | "restricted";
export async function subsByHouse(): Promise<Record<string, SubState>> {
  const ps: any[] = await fetch("/tmf-api/productInventory/v4/product?fields=status,place").then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const out: Record<string, SubState> = {};
  for (const p of ps) {
    if (["terminated", "cancelled"].includes(p.status)) continue;
    for (const pl of p.place ?? []) {
      const st: SubState = p.status === "suspended" ? "restricted" : p.status === "active" ? "active" : "pending";
      if (!out[pl.id] || st === "active") out[pl.id] = st;
    }
  }
  return out;
}
/** the colour class of a house: connected / ordered / can be connected / far from the fibre / social / needs a survey */
export const toneOf = (h: VHouse, sub?: SubState) => (sub === "active" || sub === "restricted") && !h.flats ? "on" : sub === "pending" && !h.flats ? "wait"
  : h.feasibility === "confirmed" ? "can" : h.feasibility === "social" ? "soc" : h.feasibility === "unverified" ? "srv" : "none";
export const houseLabel = (h: VHouse) => h.title ?? `${h.street ? `${h.street}, ` : ""}${h.number ?? "б/н"}`;

type View = { cx: number; cy: number; span: number };
export type VMapApi = { fly: (x: number, y: number, span?: number) => void; center: () => { x: number; y: number } | null };
type Props = {
  data: Vpts; subs?: Record<string, SubState>; selected?: string | null; onHouse?: (h: VHouse) => void;
  /** the start: a house in the middle (span metres wide), else the whole village */
  focus?: string | null; span?: number;
  /** network layers (cables, poles, cabinets): on by default; the subscriber map shows them lighter */
  network?: "full" | "light" | "none";
  interactive?: boolean; onMove?: (c: { x: number; y: number; moving: boolean }) => void;
  /** a marked point (the gate) and an accuracy ring around the selected house, metres */
  point?: { x: number; y: number } | null; accuracyM?: number | null; className?: string; label?: string; children?: ReactNode;
};

export const VMap = forwardRef<VMapApi, Props>(function VMap({ data, subs = {}, selected, onHouse, focus, span: spanProp, network = "full", interactive = true, onMove, point, accuracyM, className, label, children }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const span = spanProp ?? 260;
  const start = (): View => {
    const f = focus ? data.houses.find((h) => h.id === focus) : undefined;
    if (f) return { cx: f.p[0], cy: f.p[1], span };
    const [x0, y0, x1, y1] = data.bounds;
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, span: (x1 - x0) * 1.08 };
  };
  const [view, setView] = useState<View>(start);
  const vref = useRef(view); vref.current = view;
  const sizeRef = useRef(size); sizeRef.current = size;
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 390, h: el.clientHeight || 600 }));
    ro.observe(el); setSize({ w: el.clientWidth || 390, h: el.clientHeight || 600 });
    return () => ro.disconnect();
  }, []);
  // fit the whole village in a tall phone frame too: the start span covers the height as well
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || !size.w) return; fitted.current = true;
    // a house in the middle: about 0.42 m per pixel (houses readable, the street around visible) unless the caller set the span
    if (focus) { if (spanProp == null) setView((v) => ({ ...v, span: Math.max(160, size.w * 0.42) })); return; }
    const [x0, y0, x1, y1] = data.bounds;
    setView((v) => ({ ...v, span: Math.max((x1 - x0) * 1.08, (y1 - y0) * 1.08 * size.w / size.h) }));
  }, [size.w, size.h]);
  const anim = useRef(0);
  const fly = (x: number, y: number, s?: number) => {
    cancelAnimationFrame(anim.current);
    const a = vref.current, b = { cx: x, cy: y, span: s ?? Math.min(a.span, Math.max(160, sizeRef.current.w * 0.42)) };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setView(b); return; }
    const t0 = performance.now(), ease = (t: number) => 1 - Math.pow(1 - t, 3);
    const step = (now: number) => { const t = Math.min(1, (now - t0) / 420), k = ease(t);
      setView({ cx: a.cx + (b.cx - a.cx) * k, cy: a.cy + (b.cy - a.cy) * k, span: a.span * Math.pow(b.span / a.span, k) }); if (t < 1) anim.current = requestAnimationFrame(step); };
    anim.current = requestAnimationFrame(step);
  };
  useImperativeHandle(ref, () => ({ fly, center: () => ({ x: vref.current.cx, y: vref.current.cy }) }), []);
  useEffect(() => { if (selected && interactive) { const h = data.houses.find((x) => x.id === selected); if (h) fly(h.p[0], h.p[1]); } }, [selected]);

  const k = view.span / Math.max(1, size.w);            // metres per screen pixel
  const W = view.span, H = W * size.h / Math.max(1, size.w);
  const vb = `${view.cx - W / 2} ${view.cy - H / 2} ${W} ${H}`;

  // pointers: one moves, two pinch; a short tap without movement picks the nearest house
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const gest = useRef<{ x: number; y: number; t: number; moved: boolean; d?: number; v?: View } | null>(null);
  const toMap = (cx: number, cy: number) => { const r = box.current!.getBoundingClientRect(); return { x: vref.current.cx + (cx - r.left - r.width / 2) * k, y: vref.current.cy + (cy - r.top - r.height / 2) * k }; };
  const clamp = (v: View): View => { const [x0, y0, x1, y1] = data.bounds; return { span: Math.min(1500, Math.max(50, v.span)), cx: Math.min(x1 + 150, Math.max(x0 - 150, v.cx)), cy: Math.min(y1 + 150, Math.max(y0 - 150, v.cy)) }; };
  const moved = (moving: boolean) => onMove?.({ x: vref.current.cx, y: vref.current.cy, moving });
  const down = (e: React.PointerEvent) => {
    if (!interactive) return;
    cancelAnimationFrame(anim.current);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...ptrs.current.values()];
    gest.current = ps.length === 1 ? { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, v: vref.current }
      : { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2, t: 0, moved: true, d: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), v: vref.current };
  };
  const move = (e: React.PointerEvent) => {
    const g = gest.current; if (!g || !ptrs.current.has(e.pointerId)) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...ptrs.current.values()], v0 = g.v!, kk = v0.span / Math.max(1, size.w);
    if (ps.length >= 2 && g.d) {
      const d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), mxp = (ps[0].x + ps[1].x) / 2, myp = (ps[0].y + ps[1].y) / 2;
      setView(clamp({ span: v0.span * g.d / Math.max(1, d), cx: v0.cx - (mxp - g.x) * kk, cy: v0.cy - (myp - g.y) * kk })); moved(true);
    } else {
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.moved && Math.hypot(dx, dy) < 6) return;
      g.moved = true; setView(clamp({ ...v0, cx: v0.cx - dx * kk, cy: v0.cy - dy * kk })); moved(true);
    }
  };
  const up = (e: React.PointerEvent) => {
    const g = gest.current; const had = ptrs.current.delete(e.pointerId);
    if (!had) return;
    if (ptrs.current.size === 1) { const [p] = [...ptrs.current.values()]; gest.current = { x: p.x, y: p.y, t: 0, moved: true, v: vref.current }; return; }
    gest.current = null;
    if (g && !g.moved && performance.now() - g.t < 500 && onHouse) {
      const m = toMap(e.clientX, e.clientY), lim = Math.max(9, 16 * k);
      let best: VHouse | undefined, bd = Infinity;
      for (const h of data.houses) { const d = Math.hypot(h.p[0] - m.x, h.p[1] - m.y); if (d < bd) { bd = d; best = h; } }
      if (best && bd < lim) onHouse(best);
    }
    if (g?.moved) moved(false);
  };
  const wheel = (e: React.WheelEvent) => {
    if (!interactive) return;
    const m = toMap(e.clientX, e.clientY), f = Math.exp(e.deltaY * 0.0015), v = vref.current;
    const s = Math.min(1500, Math.max(50, v.span * f)), r = s / v.span;
    setView(clamp({ span: s, cx: m.x + (v.cx - m.x) * r, cy: m.y + (v.cy - m.y) * r })); moved(false);
  };
  useEffect(() => { const el = box.current; if (!el || !interactive) return; const stop = (e: WheelEvent) => e.preventDefault(); el.addEventListener("wheel", stop, { passive: false }); return () => el.removeEventListener("wheel", stop); }, [interactive]);
  const zoom = (f: number) => fly(vref.current.cx, vref.current.cy, Math.min(1500, Math.max(50, vref.current.span * f)));

  // street names: at the middle of the street's houses, along the line they make (principal axis), read left to right
  const streets = useMemo(() => data.streets.map((s) => {
    const hs = data.houses.filter((h) => h.street === s.short && !h.flats);
    if (!hs.length) return null;
    const mxv = hs.reduce((a, h) => a + h.p[0], 0) / hs.length, myv = hs.reduce((a, h) => a + h.p[1], 0) / hs.length;
    let sxx = 0, syy = 0, sxy = 0; for (const h of hs) { const dx = h.p[0] - mxv, dy = h.p[1] - myv; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    let ang = hs.length > 1 ? (Math.atan2(2 * sxy, sxx - syy) / 2) * 180 / Math.PI : 0;
    if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
    return { id: s.id, name: s.short, x: mxv, y: myv, ang };
  }).filter(Boolean) as { id: string; name: string; x: number; y: number; ang: number }[], [data]);

  const sel = selected ? data.houses.find((h) => h.id === selected) : undefined;
  const fs = 12 * k;                                     // 12 px text at any zoom
  const near = k < 0.55, mid = k < 1.3;
  const cableW = (f: number) => (f >= 12 ? 3 : f >= 8 ? 2.2 : f >= 4 ? 1.6 : 1.1);
  return (
    <div ref={box} className={`vm ${interactive ? "" : "vm--static"} vm--net-${network} ${className ?? ""}`} role="img" aria-label={label ?? "Карта села Маншук по исполнительной схеме"}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}>
      <svg viewBox={vb} preserveAspectRatio="xMidYMid meet" aria-hidden="true" {...({ translate: "no" } as object)}>
        <rect x={view.cx - W} y={view.cy - H} width={W * 2} height={H * 2} className="vm__bg" />
        {network !== "none" && <g className="vm__net">
          {data.cables.map((c) => <polyline key={c.id} points={c.g.map((p) => p.join(",")).join(" ")} className={`vm__cb vm__cb--${c.fibers >= 12 ? "trunk" : c.fibers >= 4 ? "dist" : "drop"}`} style={{ strokeWidth: cableW(c.fibers) }} />)}
          {mid && data.structures.filter((s) => s.kind === "pole").map((s) => <circle key={s.id} cx={s.p[0]} cy={s.p[1]} r={(near ? 2.6 : 1.9) * k} className="vm__pole" />)}
          {near && data.structures.filter((s) => s.kind === "manhole").map((s) => <rect key={s.id} x={s.p[0] - 2.4 * k} y={s.p[1] - 2.4 * k} width={4.8 * k} height={4.8 * k} className="vm__mh" />)}
        </g>}
        <g className="vm__houses">
          {data.houses.map((h) => {
            const big = h.flats ? (h.flats > 6 ? [26, 13] : [15, 11]) : ["школа", "админ", "ФАП"].includes(h.kind) ? [17, 13] : [10, 8];
            const w = Math.max(big[0], 7 * k), hh = Math.max(big[1], 5.5 * k);
            return <rect key={h.id} x={h.p[0] - w / 2} y={h.p[1] - hh / 2} width={w} height={hh} rx={Math.min(1.4, w / 6)}
              className={`vm__h vm__h--${toneOf(h, subs[h.id])} ${h.id === selected ? "vm__h--sel" : ""}`} />;
          })}
        </g>
        {network !== "none" && <g className="vm__cabs">
          {data.boxes.filter((b) => b.p).map((b) => <g key={b.id} transform={`translate(${b.p![0]} ${b.p![1]}) scale(${k})`}>
            <rect x={-5} y={-5} width={10} height={10} rx={2.5} className={`vm__cab ${b.splitter ? "" : "vm__cab--ork"}`} />
            {mid && network === "full" && <text y={-9} className="vm__cabl">{b.short.replace(/^50\/001/, "")}</text>}
          </g>)}
          {data.site && <g transform={`translate(${data.site.p[0]} ${data.site.p[1]}) scale(${k})`}><rect x={-8} y={-8} width={16} height={16} rx={4} className="vm__site" /><text y={3.6} className="vm__sitel">АТС</text></g>}
        </g>}
        <g className="vm__lbls">
          {size.w >= 160 && streets.map((s) => <text key={s.id} transform={`translate(${s.x} ${s.y}) rotate(${s.ang})`} className="vm__st" style={{ fontSize: fs }}>{s.name}</text>)}
          {near && data.houses.filter((h) => h.number || h.title).map((h) => <text key={h.id} x={h.p[0]} y={h.p[1] + (h.flats ? 10 : 6) + fs * 0.9} className="vm__no" style={{ fontSize: fs * 0.85 }}>{h.title ?? h.number}</text>)}
        </g>
        {sel && accuracyM ? <circle cx={sel.p[0]} cy={sel.p[1]} r={Math.min(120, Math.max(8, accuracyM))} className="vm__acc" /> : null}
        {point && <g className="vm__pt"><circle cx={point.x} cy={point.y} r={7 * k} /><circle cx={point.x} cy={point.y} r={3 * k} /></g>}
        {sel && <g transform={`translate(${sel.p[0]} ${sel.p[1] - 4}) scale(${k * Math.min(1, Math.max(.5, size.w / 220))})`} className="vm__pin"><g className="vm__drop">
          <path d="M0 0C-3 -6 -11 -12 -11 -20a11 11 0 0 1 22 0C11 -12 3 -6 0 0Z" /><circle cy={-20} r={4} /></g></g>}
      </svg>
      {interactive && <div className="vm__zoom"><button type="button" aria-label="Приблизить" onClick={() => zoom(0.6)}>+</button><button type="button" aria-label="Отдалить" onClick={() => zoom(1 / 0.6)}>−</button></div>}
      {children}
    </div>
  );
});

/** the legend of the house colours (one rule for every map) */
export function VLegend({ network }: { network?: boolean }) {
  return <ul className="vleg" aria-label="Цвет дома">
    <li><i className="vm__h--on" />Подключён</li><li><i className="vm__h--can" />Можно подключить</li><li><i className="vm__h--none" />Далеко от оптики</li>
    <li><i className="vm__h--srv" />Нужно обследование</li><li><i className="vm__h--soc" />Соц. объект</li>
    {network && <><li><i className="vleg__cab" />Шкаф ОРК</li><li><i className="vleg__cb" />Оптика</li></>}
  </ul>;
}

/** the loaded scheme (or null while loading / when it failed) */
export function useVpts() {
  const [d, setD] = useState<Vpts | null | undefined>();
  useEffect(() => { let on = true; vpts().then((x) => on && setD(x)); return () => { on = false; }; }, []);
  return d;
}
export function useSubs(every = 15000) {
  const [s, setS] = useState<Record<string, SubState>>({});
  useEffect(() => { let on = true; const load = () => subsByHouse().then((x) => on && setS(x)); load(); const t = setInterval(load, every); return () => { on = false; clearInterval(t); }; }, [every]);
  return s;
}
