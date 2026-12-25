/**
 * Bottom sheets follow the finger and spring back, the same everywhere in the app:
 *  - the house sheet on the village map (.hsheet) and every modal sheet (.sheet__p);
 *  - a sheet moves with resistance (rubber band) and never further than ~1/3 of a short distance;
 *  - let go → it returns to its place with the drawer curve;
 *  - a modal sheet (or the map sheet with a house chosen) pulled down far enough or flicked down closes.
 * One listener on the document, touch only (a mouse never drags a sheet).
 */
const SHEETS = ".hsheet, .sheet__p";
const LIMIT = 140;                       // px the sheet can travel at most
const rubber = (d: number) => Math.sign(d) * LIMIT * (1 - 1 / (Math.abs(d) / LIMIT * 0.9 + 1));

export function startSheetDrag() {
  let el: HTMLElement | null = null, y0 = 0, x0 = 0, t0 = 0, dy = 0, on = false, scroller: HTMLElement | null = null;

  const scrollParent = (n: HTMLElement | null, stop: HTMLElement) => {
    for (let e = n; e && e !== stop.parentElement; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e;
    return null;
  };
  const set = (s: HTMLElement | null, px: number, anim: boolean) => {
    if (!s) return;
    s.style.transition = anim ? "transform .42s cubic-bezier(.32,.72,0,1)" : "none";
    s.style.transform = px ? `translateY(${px}px)` : "";
  };

  document.addEventListener("touchstart", (e) => {
    const t = e.target as HTMLElement;
    const s = t.closest<HTMLElement>(SHEETS);
    if (!s || e.touches.length !== 1 || t.closest("input, textarea, select, [data-nodrag]")) { el = null; return; }
    el = s; on = false; dy = 0; y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; t0 = performance.now();
    scroller = scrollParent(t, s);
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!el) return;
    const d = e.touches[0].clientY - y0, dx = e.touches[0].clientX - x0;
    if (!on) {
      if (Math.abs(d) < 6 || Math.abs(dx) > Math.abs(d)) return;
      // inside a scrolled list the list scrolls first; the sheet moves only from its top edge pulling down
      if (scroller && (d < 0 || scroller.scrollTop > 0)) { el = null; return; }
      on = true; y0 = e.touches[0].clientY;
      // the entrance animation would fight the finger. Only for a real drag: switching it off and on again on a plain tap replayed it,
      // the sheet jumped down under the finger and the click missed the ✕
      el.style.animation = "none";
    }
    e.preventDefault();
    dy = e.touches[0].clientY - y0;
    set(el, rubber(dy), false);
  }, { passive: false });

  const end = () => {
    if (!el) return;
    const s = el, fast = dy > 0 && dy / Math.max(1, performance.now() - t0) > 0.6;
    el = null;
    if (!on) return;
    on = false;
    const closeBtn = s.classList.contains("hsheet") ? s.querySelector<HTMLElement>(".hsheet__x") : null;
    const backdrop = s.classList.contains("sheet__p") ? s.parentElement : null;
    if (dy > 110 || (fast && dy > 40)) {
      if (closeBtn) { set(s, 0, true); closeBtn.click(); return; }
      if (backdrop?.classList.contains("sheet")) { s.style.transition = "transform .26s cubic-bezier(.32,.72,0,1)"; s.style.transform = "translateY(100%)"; setTimeout(() => backdrop.click(), 180); return; }
    }
    set(s, 0, true);                     // back to its place
  };
  document.addEventListener("touchend", end, { passive: true });
  document.addEventListener("touchcancel", end, { passive: true });
}
