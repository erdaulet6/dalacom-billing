/**
 * DALACOM Liquid Glass — the moving optical lens (GlassLens) for every segmented control of the app:
 * the tab bar, ҚАЗ / РУС, the installer's status, the month / day pickers, the tariff options.
 *
 * One rule everywhere: the lens sits under the active item of a host (class "on", aria-checked / -pressed / -selected / -current)
 * and follows it with a spring (stiffness/damping below, ≈ 400 ms), stretching along the motion and settling back.
 * A finger can hold the lens and drag it; on release the nearest item is pressed with its own click — the app's logic
 * (routing, the language, the WFM status…) is never touched, the lens only presses the same button the finger would.
 *
 * Optics: Chromium renders the lens with a real refraction of what is under it — an SVG displacement map of a convex capsule
 * (strong bend at the rim, a slight magnification inside) applied per colour channel with different strength (chromatic
 * aberration at the edges), as backdrop-filter: url(#…). Safari has no SVG backdrop filters: there the same lens is drawn
 * with CSS only (backdrop blur + saturation, the specular top light, the lower reflection, the coloured rim on the curves).
 * prefers-reduced-motion: the lens moves without the spring and without the stretch.
 */

type Host = { el: HTMLElement; lens: HTMLElement; body: HTMLElement; fid: string | null; size: string;
  x: number; y: number; w: number; h: number; vx: number; vy: number; tx: number; ty: number; tw: number; th: number;
  raf: number; live: number; back?: number; drag: null | { id: number; x0: number; moved: boolean; dx: number }; ready: boolean; mo: MutationObserver; ro: ResizeObserver };

/** where the lens goes: the hosts and how their items are found */
const HOSTS: Array<{ sel: string; item: string; pad?: number; out?: number; frame?: boolean }> = [
  { sel: ".tabbar", item: ":scope > button", pad: 0, out: 0 },   // the lens sits inside the bar with the same gap on every side (its padding), so its capsule follows the bar's capsule
  { sel: ".ins__tabs", item: ":scope > button, :scope > a", pad: 0, out: 0 },
  { sel: ".lsw", item: ":scope > button", pad: 0, out: 0 },
  { sel: ".wst__seg", item: ":scope > button", pad: 0, out: 2 },
  { sel: ".pm__seg, .tabs2, .ins__flt", item: ":scope > button", pad: 0, out: 2 },
  /* option cards (contract term, SIM, TV…): the lens is a glass frame that glides to the choice */
  { sel: ".seg3, .seg4", item: ":scope > button", pad: 0, out: 0, frame: true },
];
const ACTIVE = (b: Element) => b.classList.contains("on") || b.classList.contains("is-on") || b.classList.contains("active")
  || ["aria-checked", "aria-pressed", "aria-selected"].some((a) => b.getAttribute(a) === "true") || (b.getAttribute("aria-current") ?? "false") !== "false";

const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** real refraction only where backdrop-filter takes an SVG filter (Chromium); WebKit draws the CSS lens */
const SVG_OK = typeof navigator !== "undefined" && /Chrome|Chromium|Edg\//.test(navigator.userAgent) && !/Mobile Safari\/(?!.*Chrome)/.test(navigator.userAgent);

const K = 420, C = 31;   // spring: stiffness, damping (critical ≈ 2√K = 41 → a soft, slightly lively settle)

let seq = 0;
const maps = new Map<string, string>();
/** displacement map of a convex capsule w×h: R/G = x/y shift (128 = none). The rim bends the light inward (refraction),
 *  the inside magnifies a little (sampling towards the centre). */
function lensMap(w: number, h: number): string {
  const key = `${w}x${h}`;
  const hit = maps.get(key); if (hit) return hit;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d")!; const img = x.createImageData(w, h); const d = img.data;
  const r = h / 2, cx = w / 2, cy = h / 2, rim = Math.max(6, Math.min(h * 0.34, 16));
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const px = i + 0.5, py = j + 0.5;
    // signed distance to the capsule edge and the outward normal
    const qx = Math.max(Math.abs(px - cx) - (w / 2 - r), 0), qy = py - cy;
    const len = Math.hypot(qx, qy) || 1e-6;
    const dist = r - len;                                  // > 0 inside
    let nx = (qx / len) * Math.sign(px - cx || 1), ny = qy / len;
    if (Math.abs(px - cx) <= w / 2 - r) { nx = 0; ny = Math.sign(qy || 1); }
    let dx = 0, dy = 0;
    if (dist > 0 && dist < rim) { const f = 1 - dist / rim, bend = f * f * (3 - 2 * f); dx = -nx * bend; dy = -ny * bend; }
    // gentle magnification: sample closer to the centre
    dx += -((px - cx) / (w / 2)) * 0.10; dy += -((py - cy) / (h / 2)) * 0.10;
    const o = (j * w + i) * 4;
    d[o] = Math.max(0, Math.min(255, 128 + dx * 127)); d[o + 1] = Math.max(0, Math.min(255, 128 + dy * 127)); d[o + 2] = 128; d[o + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const url = c.toDataURL();
  maps.set(key, url);
  return url;
}
let defs: SVGSVGElement | null = null;
function filterFor(h: Host, w: number, hh: number) {
  if (!SVG_OK) return;
  const size = `${w}x${hh}`;
  if (h.size === size && h.fid) return;
  h.size = size;
  if (!defs) {
    defs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    defs.setAttribute("aria-hidden", "true"); defs.setAttribute("width", "0"); defs.setAttribute("height", "0");
    defs.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
    document.body.appendChild(defs);
  }
  const id = h.fid ?? `glens${++seq}`;
  h.fid = id;
  defs.querySelector(`#${id}`)?.remove();
  const ns = "http://www.w3.org/2000/svg";
  const f = document.createElementNS(ns, "filter");
  f.setAttribute("id", id); f.setAttribute("x", "0"); f.setAttribute("y", "0"); f.setAttribute("width", String(w)); f.setAttribute("height", String(hh));
  f.setAttribute("filterUnits", "userSpaceOnUse"); f.setAttribute("color-interpolation-filters", "sRGB");
  const map = lensMap(w, hh);
  const ch = (scale: number, keep: string, res: string) =>
    `<feDisplacementMap in="SourceGraphic" in2="m" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="d${res}"/>` +
    `<feColorMatrix in="d${res}" type="matrix" values="${keep} 0 0 0 1 0" result="${res}"/>`;
  f.innerHTML = `<feImage href="${map}" x="0" y="0" width="${w}" height="${hh}" preserveAspectRatio="none" result="m"/>` +
    ch(22, "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0", "r") + ch(25, "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0", "g") + ch(28, "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0", "b") +
    `<feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen"/>`;
  defs.appendChild(f);
  h.lens.style.setProperty("--glens-f", `url(#${id})`);
}

const hosts = new Map<HTMLElement, Host>();
const cfgOf = (el: HTMLElement) => HOSTS.find((c) => el.matches(c.sel))!;
const itemsOf = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(cfgOf(el).item)).filter((b) => !b.classList.contains("glens") && b.offsetParent !== null);

/** the tab bar is drawn smaller while the page scrolls down (html.nav-min): screen px → the bar's own px */
const scaleOf = (el: HTMLElement, r = el.getBoundingClientRect()) => (el.offsetWidth && r.width ? r.width / el.offsetWidth : 1);

function measure(h: Host, to?: HTMLElement) {
  const items = itemsOf(h.el);
  const on = to ?? items.find(ACTIVE);
  h.el.classList.toggle("has-glens", !!on);
  if (!on) { h.lens.style.opacity = "0"; return false; }
  const cfg = cfgOf(h.el), out = cfg.out ?? 0;
  const hb = h.el.getBoundingClientRect(), b = on.getBoundingClientRect();
  const k = scaleOf(h.el, hb);
  const bar = h.el.matches(".tabbar");
  const w = bar ? on.offsetWidth : Math.round(b.width / k), hh = bar ? on.offsetHeight + out * 2 : Math.round(b.height / k + out * 2);
  h.tx = (b.left - hb.left) / k - h.el.clientLeft; h.ty = (b.top - hb.top) / k - h.el.clientTop - out; h.tw = w; h.th = hh;
  // the icons of the tab bar grow under the lens: their layout boxes, not the grown ones, say where it goes
  if (h.el.matches(".tabbar")) { h.tx = on.offsetLeft; h.ty = on.offsetTop - out; h.tw = on.offsetWidth; h.th = on.offsetHeight + out * 2; }
  h.lens.style.width = `${w}px`; h.lens.style.height = `${hh}px`;
  if (!cfgOf(h.el).frame) filterFor(h, w, hh);
  if (!h.ready) { h.x = h.tx; h.y = h.ty; h.ready = true; h.lens.style.opacity = ""; paint(h, 0, 0); }
  return true;
}
function paint(h: Host, vx: number, vy: number) {
  const v = Math.hypot(vx, vy);
  const st = reduce() ? 0 : Math.min(0.32, v / 2600);          // stretch along the motion
  const ang = v > 1 ? Math.atan2(vy, vx) : 0;
  const bar = h.el.matches(".tabbar"), L = bar && !reduce() ? h.live : 0;
  const pressed = !bar && h.drag?.moved ? 1.08 : 1;
  h.lens.style.transform = `translate3d(${h.x.toFixed(2)}px, ${h.y.toFixed(2)}px, 0)`;
  h.body.style.transform = `rotate(${ang}rad) scale(${(1 + st) * pressed}, ${(1 - st * 0.55) * pressed}) rotate(${-ang}rad) scale(${1 + 0.16 * L}, ${1 + 0.3 * L})`;
  if (bar) drop(h, L);
}
/** the tab bar's lens in motion is a clear drop larger than the bar: it magnifies the icons it passes over and splits the light
 *  at its edge (an icon half under the rim gets a red / blue fringe). Works in Safari too: only scale and filter of the icons. */
function drop(h: Host, L: number) {
  h.lens.style.setProperty("--live", L.toFixed(3));
  const c = h.x + h.tw / 2;
  for (const b of itemsOf(h.el)) {
    const o = Math.max(0, 1 - Math.abs(b.offsetLeft + b.offsetWidth / 2 - c) / h.tw);   // 1 — right under the lens, 0 — outside
    const m = L * o, edge = L * Math.max(0, 1 - Math.abs(o - 0.45) / 0.35);
    b.style.scale = m > 0.01 ? (1 + 0.17 * m).toFixed(3) : "";
    b.style.filter = edge > 0.05 ? `drop-shadow(${edge.toFixed(2)}px 0 rgba(255, 40, 90, .55)) drop-shadow(${(-edge).toFixed(2)}px 0 rgba(0, 170, 255, .6))` : "";
  }
}
function run(h: Host) {
  if (h.raf) return;
  let last = performance.now(), prev = last;
  const step = (t: number) => {
    // real elapsed time in small fixed steps: after a busy main thread (a heavy screen mounting) the lens is where the spring
    // would be by now — it never lags behind the tab or flies past it
    let dt = Math.min(0.6, Math.max(0, (t - last) / 1000)); last = t;
    if (reduce() && !h.drag) { h.live = 0; h.x = h.tx; h.y = h.ty; h.vx = h.vy = 0; paint(h, 0, 0); h.raf = 0; return; }
    while (dt > 0) {
      const s = Math.min(dt, 1 / 240); dt -= s;
      const ax = K * (h.tx - h.x) - C * h.vx, ay = K * (h.ty - h.y) - C * h.vy;
      h.vx += ax * s; h.vy += ay * s; h.x += h.vx * s; h.y += h.vy * s;
    }
    const live = h.drag || Math.abs(h.tx - h.x) > 6 || Math.abs(h.vx) > 60 ? 1 : 0;   // held or on its way — the drop; at rest — the pill
    h.live += (live - h.live) * (1 - Math.exp(-Math.min(0.1, (t - prev) / 1000) * 16)); prev = t;
    if (!live && h.live < 0.01) h.live = 0;
    paint(h, h.vx, h.vy);
    if (!h.drag && !h.live && Math.abs(h.tx - h.x) < 0.3 && Math.abs(h.ty - h.y) < 0.3 && Math.hypot(h.vx, h.vy) < 4) {
      h.x = h.tx; h.y = h.ty; h.vx = h.vy = 0; paint(h, 0, 0); h.raf = 0; return;
    }
    h.raf = requestAnimationFrame(step);
  };
  h.raf = requestAnimationFrame(step);
}
/** while the finger leads the lens, a change of the bar (a class, a re-render) must not call it back to the active item */
const update = (h: Host) => { if (h.drag?.moved) return; if (measure(h)) run(h); };

function attach(el: HTMLElement) {
  if (hosts.has(el)) return;
  const lens = document.createElement("span");
  lens.className = "glens"; lens.setAttribute("aria-hidden", "true");
  const body = document.createElement("span"); body.className = "glens__b";
  body.innerHTML = `<i class="glens__glass"></i><i class="glens__hl"></i><i class="glens__rim"></i><i class="glens__chr"></i>`;
  lens.appendChild(body);
  el.insertBefore(lens, el.firstChild);
  el.classList.add("g-host");
  if (getComputedStyle(el).position === "static") el.style.position = "relative";
  const h: Host = { el, lens, body, fid: null, size: "", x: 0, y: 0, w: 0, h: 0, vx: 0, vy: 0, live: 0, tx: 0, ty: 0, tw: 0, th: 0, raf: 0, drag: null, ready: false,
    mo: new MutationObserver(() => update(h)), ro: new ResizeObserver(() => update(h)) };
  if (!SVG_OK) lens.classList.add("glens--css");
  if (cfgOf(el).frame) lens.classList.add("glens--frame");
  h.mo.observe(el, { subtree: true, attributes: true, attributeFilter: ["class", "aria-checked", "aria-pressed", "aria-selected", "aria-current"], childList: true });
  h.ro.observe(el);
  hosts.set(el, h);
  // the finger holds and drags the lens; release presses the nearest item (its own click → the app's own logic)
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !h.ready) return;
    const items = itemsOf(el); const on = items.find(ACTIVE);
    // a tap on another item: the lens leaves at once, before the app renders the new screen (a heavy one — the map — would
    // otherwise hold it in place); if the tap does not become a click, the lens goes back to the active item
    const hit = items.find((b) => b.contains(e.target as Node));
    if (hit && hit !== on && !(hit as HTMLButtonElement).disabled) {
      if (measure(h, hit)) run(h);
      clearTimeout(h.back); h.back = window.setTimeout(() => update(h), 900);
      // the tab bar: the finger may land on any tab and slide on — the lens comes under it and follows
      if (el.matches(".tabbar")) h.drag = { id: e.pointerId, x0: e.clientX, moved: false, dx: h.tw / 2 };
      return;
    }
    if (!on || !on.contains(e.target as Node)) return;           // a drag starts on the lens (the active item)
    h.drag = { id: e.pointerId, x0: e.clientX, moved: false, dx: (e.clientX - el.getBoundingClientRect().left) / scaleOf(el) - h.x };
    if (el.matches(".tabbar")) run(h);                           // the drop swells as soon as the finger holds it
  });
  el.addEventListener("pointermove", (e) => {
    const g = h.drag; if (!g || g.id !== e.pointerId) return;
    if (!g.moved && Math.abs(e.clientX - g.x0) < 6) return;
    if (!g.moved) { g.moved = true; try { el.setPointerCapture(e.pointerId); } catch { /* */ } h.lens.classList.add("glens--held"); }
    const hb = el.getBoundingClientRect(), k = scaleOf(el, hb), px = (e.clientX - hb.left) / k;
    h.tx = Math.max(0, Math.min(el.offsetWidth - h.tw, px - g.dx));
    h.lens.style.setProperty("--gx", `${Math.max(0, Math.min(100, ((px - h.tx) / h.tw) * 100))}%`);
    run(h);
  });
  const end = (e: PointerEvent) => {
    const g = h.drag; if (!g || g.id !== e.pointerId) return;
    h.drag = null; h.lens.classList.remove("glens--held"); h.lens.style.removeProperty("--gx");
    if (!g.moved) return;
    if (e.type === "pointercancel" && !el.matches(".tabbar")) { update(h); return; }   // the page took the gesture for its scroll: nothing is chosen
    // where the finger has led the lens (h.tx), not where the spring has got to (h.x): a quick swipe is released before it arrives
    const hb = el.getBoundingClientRect(), mid = hb.left + (h.tx + h.tw / 2) * scaleOf(el, hb);
    const items = itemsOf(el);
    const near = items.reduce((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return Math.abs(rb.left + rb.width / 2 - mid) < Math.abs(ra.left + ra.width / 2 - mid) ? b : a; }, items[0]);
    // the browser's click that follows the drag must not also press the item under the finger. A touch screen sends no such
    // click, so only a trusted one is stopped — our own near.click() below must get through
    const stop = (ev: Event) => { if (!ev.isTrusted) return; ev.stopPropagation(); ev.preventDefault(); };
    el.addEventListener("click", stop, { capture: true });
    setTimeout(() => el.removeEventListener("click", stop, { capture: true }), 60);
    if (near && !ACTIVE(near) && !(near as HTMLButtonElement).disabled) {
      if (measure(h, near)) run(h);
      clearTimeout(h.back); h.back = window.setTimeout(() => update(h), 900);
      setTimeout(() => near.click(), 0);
    } else update(h);
  };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
  update(h);
}
function detach(el: HTMLElement) {
  const h = hosts.get(el); if (!h) return;
  h.mo.disconnect(); h.ro.disconnect(); cancelAnimationFrame(h.raf);
  if (h.fid) defs?.querySelector(`#${h.fid}`)?.remove();
  hosts.delete(el);
}
function scan() {
  const sel = HOSTS.map((c) => c.sel).join(", ");
  document.querySelectorAll<HTMLElement>(sel).forEach(attach);
  for (const el of Array.from(hosts.keys())) if (!el.isConnected) detach(el);
}

/** GlassHeader: the header gets its glass once the page scrolls under it */
function onScroll(e: Event) {
  const t = e.target as Element | Document;
  const y = t === document ? scrollY : (t as Element).scrollTop ?? 0;
  document.documentElement.classList.toggle("g-scrolled", y > 6);
  navOnScroll(t, y);
}

/** the tab bar shrinks while the page is read downwards and comes back on the way up. Only the screen itself counts
 *  (not a list inside a sheet); small jitters of the finger and the bounce at the ends of the page do not */
const navMin = (on: boolean) => document.documentElement.classList.toggle("nav-min", on);
let navAt: Element | Document | null = null, navY = 0;     // the scroller and the turning point of the finger
function navOnScroll(t: Element | Document, y: number) {
  if (t !== document && !(t as Element).matches?.(".view, .screen, .ins, .ins__body")) return;
  const s = t === document ? document.documentElement : t as Element;
  const max = s.scrollHeight - s.clientHeight, at = Math.max(0, Math.min(max, y));
  if (t !== navAt) { navAt = t; navY = 0; }
  if (at < 24 || max < 80) { navY = at; navMin(false); return; }
  const min = document.documentElement.classList.contains("nav-min");
  if (min ? at > navY : at < navY) navY = at;               // still going the same way: move the turning point along
  else if (Math.abs(at - navY) > (min ? 10 : 16)) { navY = at; navMin(!min); }
}

let started = false;
export function startGlass() {
  if (started || typeof document === "undefined") return;
  started = true;
  document.documentElement.classList.add(SVG_OK ? "g-svg" : "g-css");
  let pend = 0;
  new MutationObserver(() => { if (!pend) pend = requestAnimationFrame(() => { pend = 0; scan(); }); }).observe(document.body, { childList: true, subtree: true });
  addEventListener("resize", () => hosts.forEach((h) => { h.ready = false; update(h); }));
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  // a click or the keyboard focus on the small bar opens it to full size. Not the focus of a press: the bar would grow
  // between the press and the release, the finger would leave the button and the click would be lost
  const open = (e: Event) => { if ((e.target as Element)?.closest?.(".tabbar")) navMin(false); };
  document.addEventListener("click", open, true); document.addEventListener("focusin", (e) => { if ((e.target as Element)?.matches?.(":focus-visible")) open(e); });
  // the light follows the finger: the highlight of pressed glass leans to the touch point
  document.addEventListener("pointerdown", (e) => {
    const g = (e.target as Element)?.closest?.<HTMLElement>(".b, .card, .gtap");
    if (!g) return;
    const r = g.getBoundingClientRect();
    g.style.setProperty("--px", `${((e.clientX - r.left) / r.width) * 100}%`);
    g.style.setProperty("--py", `${((e.clientY - r.top) / r.height) * 100}%`);
  }, { passive: true });
  scan();
  // fonts change the widths of the items once loaded
  document.fonts?.ready.then(() => hosts.forEach((h) => update(h)));
}
