/**
 * A message the person cannot see is no message (the user, 25.12.2026): the app writes errors and confirmations in their place on the
 * screen, and on a long page that place is often scrolled away. This watches those places: when a message appears out of sight
 * (above, below, under the keyboard or a sheet), the same text slides down at the top of the phone. A message already in sight is not repeated.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons.tsx";

const BAD = ".err, .hc__err, .st--bad[role=alert], .cst--warn[role=alert]", GOOD = ".hint[role=status]", ALL = `${BAD}, ${GOOD}`;
type Note = { n: number; text: string; hint?: string; bad: boolean; top: number; left: number; width: number };
/** show a message at once, for a moment, whatever screen is open: it belongs to the press, not to the page. hint — what to do next */
export const say = (text: string | undefined, o: { bad?: boolean; hint?: string } = {}) => { if (text) dispatchEvent(new CustomEvent("dalacom:say", { detail: { text, ...o } })); };

function inSight(el: Element) {
  const r = el.getBoundingClientRect(), v = window.visualViewport;
  const top = v?.offsetTop ?? 0, bottom = top + (v?.height ?? innerHeight), x = r.left + r.width / 2;
  if (r.top < top || Math.min(r.bottom, r.top + 60) > bottom) return false;
  const at = document.elementFromPoint(x, r.top + Math.min(r.height, 60) / 2);
  return !!at && (el.contains(at) || at.contains(el));
}
const textOf = (el: Element) => ((el.matches(".st--bad, .cst--warn") ? el.querySelector<HTMLElement>("b") : null) ?? (el as HTMLElement)).innerText?.replace(/\s+/g, " ").trim() ?? "";

export function Notices() {
  const [note, setNote] = useState<Note | null>(null);
  const [out, setOut] = useState(false);
  const n = useRef(0);
  useEffect(() => {
    const wait = new Map<Element, number>(), said = new WeakMap<Element, string>();
    const put = (text: string, bad: boolean, hint?: string) => {
      const p = document.querySelector(".phone")?.getBoundingClientRect(), v = window.visualViewport;
      const sms = document.querySelector(".smsb:not(.smsb--out)")?.getBoundingClientRect();
      setOut(false);
      setNote({ n: ++n.current, text, hint, bad, left: Math.max(0, p?.left ?? 0) + 10, width: Math.min(p?.width ?? innerWidth, innerWidth) - 20,
        top: Math.max(v?.offsetTop ?? 0, p?.top ?? 0, sms?.bottom ?? 0) + 8 });
    };
    const onSay = (e: Event) => { const d = (e as CustomEvent).detail; put(d.text, !!d.bad, d.hint); };
    addEventListener("dalacom:say", onSay);
    const look = (el: Element) => {
      wait.delete(el);
      const text = textOf(el), key = text.replace(/\d+/g, "#");           // a countdown inside a message is not a new message
      if (!el.isConnected || !text || said.get(el) === key || !el.getBoundingClientRect().height) return;
      said.set(el, key);
      if (!inSight(el)) put(text, el.matches(BAD));
    };
    // the app translates its texts in place and lays the screen out first
    const queue = (el?: Element | null) => { if (!el || el.closest(".ntc")) return; clearTimeout(wait.get(el)); wait.set(el, window.setTimeout(() => look(el), 120)); };
    const mo = new MutationObserver((ms) => { for (const m of ms) {
      if (m.type === "characterData") { queue(m.target.parentElement?.closest(ALL)); continue; }
      m.addedNodes.forEach((x) => { if (x instanceof Element) { if (x.matches(ALL)) queue(x); x.querySelectorAll(ALL).forEach(queue); } else queue(x.parentElement?.closest(ALL)); });
    } });
    mo.observe(document.body, { childList: true, characterData: true, subtree: true });
    return () => { removeEventListener("dalacom:say", onSay); mo.disconnect(); wait.forEach((t) => clearTimeout(t)); };
  }, []);
  // the time to read starts when the message has slid in (a slow phone draws it late), at the latest in 2 s
  const [seen, setSeen] = useState(0);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setSeen(note.n), 2000); return () => clearTimeout(t); }, [note]);
  useEffect(() => { if (!note || seen !== note.n) return; const t = setTimeout(() => setOut(true), note.bad ? 6000 + (note.text + (note.hint ?? "")).length * 25 : 3500); return () => clearTimeout(t); }, [note, seen]);
  useEffect(() => { if (!out) return; const t = setTimeout(() => setNote(null), 260); return () => clearTimeout(t); }, [out]);
  if (!note) return null;
  return <button key={note.n} type="button" className={`ntc ${note.bad ? "ntc--bad" : "ntc--ok"} ${out ? "ntc--out" : ""}`} role={note.bad ? "alert" : "status"}
    style={{ top: `max(${note.top}px, env(safe-area-inset-top))`, left: note.left, width: note.width }} onAnimationEnd={() => setSeen(note.n)} onClick={() => setOut(true)}>
    <span className="ntc__ic" aria-hidden="true"><Icon name={note.bad ? "alert" : "check"} /></span><span className="ntc__t">{note.text}{note.hint ? <small>{note.hint}</small> : null}</span><Icon name="close" /></button>;
}
