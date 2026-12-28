/**
 * This phone on the demo stand (the user, 25.12.2026): the owner of the phone agrees — by the stand's QR code (/app/?stand=…) or by the
 * request sent to his number — and the stand shows what is on this screen while a mark «На стенде» stays on top; one tap ends it.
 * The stand gets the markup of the screen without scripts, the scroll, the taps and the steps of the connection. Passwords and codes
 * are masked HERE, before anything is sent. The stand cannot press anything on the phone. Server: src/domain/showroom.ts.
 */
import { useEffect, useState } from "react";
import { Icon } from "../icons.tsx";
import { api, appToken, D, store, type AppRole } from "./shared.tsx";

type Side = "sub" | "inst";
type Link = { side: Side; push: string };
const LINK = "dalacom-show", ACC = "dalacom-app-account";
const framed = parent !== window;            // the stand's own two frames report by postMessage, as before

let link: Link | null = null, listeners: (() => void)[] = [];
let events: any[] = [], tap: any = null, account: string | null = null;
let dirty = false, moved = false, busy = false, last = "", lastFrame = 0, lastPush = 0, iv: any, mo: MutationObserver | null = null;
const tell = () => listeners.forEach((f) => f());

/** a step of the subscriber's way → the stand: the page around the frame, or the stand this phone is linked to */
export function toStand(msg: Record<string, unknown>) {
  if (framed) { parent.postMessage(msg, "*"); return; }
  if (msg.type === "dalacom:account") account = String(msg.account);
  if (link) events.push(msg);
}

const HIDE = "input[type=password], input[autocomplete=new-password], input[autocomplete=current-password], input[autocomplete=one-time-code], input[id*=pass i], input[name*=pass i], input[id*=iin i], .smsc__d";
/** the picture of the screen: the markup with the typed values, without scripts; secrets masked */
function picture(): string {
  const src = document.body, copy = src.cloneNode(true) as HTMLElement;
  const a = Array.from(src.querySelectorAll<HTMLElement>("*")), b = Array.from(copy.querySelectorAll<HTMLElement>("*"));
  const gone: Element[] = [];
  a.forEach((x, i) => {
    const y = b[i]; if (!y) return;
    const t = x.tagName;
    if (t === "SCRIPT" || t === "IFRAME" || t === "VIDEO" || x.hasAttribute("data-nomirror")) { gone.push(y); return; }
    if (x.scrollTop > 0) y.setAttribute("data-sy", String(Math.round(x.scrollTop)));
    if (x.scrollLeft > 0) y.setAttribute("data-sx", String(Math.round(x.scrollLeft)));
    if (x instanceof HTMLInputElement) {
      if (x.type === "checkbox" || x.type === "radio") { if (x.checked) y.setAttribute("checked", ""); else y.removeAttribute("checked"); }
      else if (x.type === "file") y.removeAttribute("value");
      else y.setAttribute("value", x.matches(HIDE) ? "•".repeat(x.value.length) : x.value);
      if (x.type === "password") y.setAttribute("type", "text");
    } else if (x instanceof HTMLTextAreaElement) y.textContent = x.value;
    else if (x instanceof HTMLSelectElement) Array.from((y as HTMLSelectElement).options).forEach((o, k) => (k === x.selectedIndex ? o.setAttribute("selected", "") : o.removeAttribute("selected")));
    else if (x instanceof HTMLCanvasElement) {
      const img = document.createElement("img"); img.className = x.className; img.setAttribute("style", `${x.getAttribute("style") ?? ""};width:${x.clientWidth}px;height:${x.clientHeight}px`);
      const url = shot(x); if (url) img.src = url;
      y.replaceWith(img);
    } else if (x instanceof HTMLImageElement && /^blob:/.test(x.src)) y.removeAttribute("src");
    else if (x.classList.contains("smsb__m")) y.textContent = (x.textContent ?? "").replace(/\d{4,6}/g, "••••");
    if (x.classList.contains("smsb__b")) y.removeAttribute("aria-label");       // the banner says its text, with the code, to a screen reader
  });
  gone.forEach((x) => x.remove());
  return copy.innerHTML;
}
/** a drawn map → a small picture, not more often than once in 1.5 s */
const shots = new WeakMap<HTMLCanvasElement, { at: number; url: string }>();
function shot(c: HTMLCanvasElement): string {
  const was = shots.get(c); if (was && Date.now() - was.at < 1500) return was.url;
  try {
    const k = Math.min(1, 420 / Math.max(1, c.width)), s = document.createElement("canvas"); s.width = Math.round(c.width * k); s.height = Math.round(c.height * k);
    s.getContext("2d")!.drawImage(c, 0, 0, s.width, s.height);
    const url = s.toDataURL("image/jpeg", .6); shots.set(c, { at: Date.now(), url }); return url;
  } catch { return was?.url ?? ""; }
}

async function send() {
  if (!link || busy || document.visibilityState === "hidden") return;
  const now = Date.now(), body: any = {};
  if (dirty && now - lastFrame > 280) {
    dirty = false; lastFrame = now;
    const html = picture(), cls = document.documentElement.className, sig = cls + document.documentElement.lang + innerWidth + "x" + innerHeight + html;
    if (sig !== last) { last = sig; body.frame = { html, cls, lang: document.documentElement.lang, w: innerWidth, h: innerHeight }; }
  }
  if (moved || body.frame) { moved = false; body.scroll = Math.round(scrollY); }
  if (tap) { body.tap = tap; tap = null; }
  const sent = events; if (sent.length) { body.events = sent; events = []; }
  if (!Object.keys(body).length && now - lastPush < 4000) return;
  body.account = account ?? store.get(ACC);
  lastPush = now; busy = true;
  const tok = appToken.get(link.side as AppRole);
  try {
    const r = await fetch(`${D}/stand/push`, { method: "POST", headers: { "content-type": "application/json", "x-show-key": link.push, ...(tok ? { "x-app-token": tok } : {}) }, body: JSON.stringify(body) });
    if (r.status === 404) end();
    else if (!r.ok) { events = [...sent, ...events]; }
  } catch { events = [...sent, ...events]; last = ""; dirty = true; }        // no network for a moment: the steps are not lost
  finally { busy = false; }
}
const own = (n: Node) => !!(n instanceof Element ? n : n.parentElement)?.closest("[data-nomirror]");
const onScroll = (e: Event) => { if (e.target === document) moved = true; else dirty = true; };
const mark = () => { dirty = true; };
const onTap = (e: PointerEvent) => {
  const t = e.target as Element; if (own(t)) return;
  let fixed = false; for (let x: Element | null = t; x && x !== document.body; x = x.parentElement) if (getComputedStyle(x).position === "fixed") { fixed = true; break; }
  const bottom = fixed && e.clientY > innerHeight / 2;
  tap = { x: Math.round(e.clientX), y: Math.round(bottom ? innerHeight - e.clientY : e.clientY), bottom };
};
function begin(l: Link) {
  link = l; store.set(LINK, JSON.stringify(l)); dirty = true; moved = true; last = ""; tell();
  if (mo) return;
  mo = new MutationObserver((m) => { if (m.some((x) => !own(x.target))) dirty = true; });
  mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  document.addEventListener("input", mark, true); addEventListener("resize", mark); document.addEventListener("visibilitychange", mark);
  document.addEventListener("pointerdown", onTap, { capture: true, passive: true });
  iv = setInterval(send, 140);
}
function end() {
  link = null; store.set(LINK, null); events = []; clearInterval(iv); mo?.disconnect(); mo = null;
  document.removeEventListener("scroll", onScroll, { capture: true }); document.removeEventListener("input", mark, true); removeEventListener("resize", mark); document.removeEventListener("visibilitychange", mark);
  document.removeEventListener("pointerdown", onTap, { capture: true }); tell();
}
const leave = () => { const l = link; end(); if (l) fetch(`${D}/stand/leave`, { method: "POST", headers: { "x-show-key": l.push } }).catch(() => undefined); };

if (!framed) try { const l = JSON.parse(store.get(LINK) ?? "null"); if (l?.push) begin(l); } catch { /* a broken record */ }

/** the question, and the mark while the screen is shown */
export function Showroom() {
  const [, again] = useState(0);
  const [token, setToken] = useState<string | null>(() => (framed ? null : new URLSearchParams(location.search).get("stand")));
  const [inv, setInv] = useState<{ id: string; code: string; side: Side } | null>(null);
  const [err, setErr] = useState<string>(), [wait, setWait] = useState(false);
  useEffect(() => { const f = () => again((x) => x + 1); listeners.push(f); return () => { listeners = listeners.filter((x) => x !== f); }; }, []);
  // the number was typed on the stand: only a signed-in phone asks, only while it is open
  useEffect(() => {
    if (framed) return;
    let stop = false;
    const ask = async () => {
      if (stop || link || document.visibilityState === "hidden") return;
      const t = appToken.get();                                       // the role on screen: a subscriber or an installer
      if (!t) { setInv(null); return; }
      try { const r = await fetch(`${D}/app/stand-invite`, { headers: { Authorization: `Bearer ${t}` } }); if (r.ok && !stop) { const i = (await r.json()).invite; setInv((was) => (was?.id === i?.id ? was : i)); } } catch { /* no network: next time */ }
    };
    ask(); const t = setInterval(ask, 4000); return () => { stop = true; clearInterval(t); };
  }, []);
  if (framed) return null;
  const clean = () => { const q = new URLSearchParams(location.search); q.delete("stand"); history.replaceState(null, "", `/app/${q.size ? `?${q}` : ""}`); setToken(null); };
  const agree = async () => {
    setWait(true); setErr(undefined);
    try {
      const l: Link = token ? await fetch(`${D}/stand/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j?.message); return j; })
        : await api("POST", `${D}/app/stand-invite`, { id: inv!.id, accept: true });
      if (link) leave();
      begin(l); setInv(null);
      toStand({ type: "dalacom:journey", step: "open", text: "Открыл приложение DALACOM", state: "done", at: new Date().toISOString() });
      if (token) { if (l.side === "inst" && !appToken.get("inst")) location.replace("/app/?login=1&intro=0"); else clean(); }
    } catch (e: any) { setErr(e?.message || "Не получилось подключиться к стенду"); }
    finally { setWait(false); }
  };
  const refuse = () => { if (token) clean(); if (inv) { api("POST", `${D}/app/stand-invite`, { id: inv.id, accept: false }).catch(() => undefined); setInv(null); } setErr(undefined); };
  if (token || (inv && !link)) return <div className="sheet show__q" data-nomirror="" data-nodrag="" role="dialog" aria-modal="true" aria-label="Показ на стенде">
    <div className="sheet__p">
      <span className="show__ic" aria-hidden="true"><Icon name="phone" /></span>
      <h2>Показать этот экран на стенде?</h2>
      <p>На большом экране будет видно всё, что вы делаете в приложении DALACOM. Пароли и коды скрыты. Нажимать за вас стенд не может, остановить показ можно в любой момент.</p>
      {inv && !token ? <p className="show__code"><span>Проверьте число на стенде</span> <b translate="no">{inv.code}</b></p> : null}
      {err ? <p className="err" role="alert">{err}</p> : null}
      <button type="button" className="b" disabled={wait} onClick={agree}>{wait ? "Подключаем…" : "Показать"}</button>
      <button type="button" className="b b--soft" onClick={refuse}>Не показывать</button>
    </div>
  </div>;
  return link ? <button type="button" className="show__on" data-nomirror="" aria-label="На стенде" onClick={() => { if (confirm(document.documentElement.lang === "kk" ? "Стендте көрсетуді тоқтату керек пе?" : "Остановить показ на стенде?")) leave(); }}><i aria-hidden="true" /><span>Стенд</span><Icon name="close" /></button> : null;
}
