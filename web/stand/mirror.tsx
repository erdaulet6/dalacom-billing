/**
 * The screen of a REAL phone on the stand (web/app/showroom.tsx sends it): the markup of the app drawn in a closed frame with the
 * app's own styles. The frame runs no scripts and takes no taps; markup that could load or open something else is dropped.
 * A new picture is laid over the old one node by node, so screens and sheets move as on the phone instead of blinking.
 */
import { useEffect, useRef, useState } from "react";

export type Frame = { html: string; cls: string; lang: string; w: number; h: number };
export type Tap = { n: number; x: number; y: number; bottom: boolean } | null;
const W = 390, H = 844;

let css: Promise<string> | null = null;
/** the style sheets of the app's own page */
const appCss = () => (css ??= fetch("/app/").then((r) => r.text()).then((t) => {
  const links = Array.from(new DOMParser().parseFromString(t, "text/html").querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")).map((l) => l.getAttribute("href") ?? "").filter((x) => /^\/assets\/[\w.-]+\.css$/.test(x));
  if (!links.length) throw new Error("no styles");
  return links.map((x) => `<link rel="stylesheet" href="${x}">`).join("");
}).catch((e) => { css = null; throw e; }));

const DROP = "script, iframe, object, embed, link, meta, base, frame, frameset, template";
function clean(html: string): HTMLElement {
  const b = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
  b.querySelectorAll(DROP).forEach((x) => x.remove());
  b.querySelectorAll("*").forEach((x) => { for (const a of Array.from(x.attributes)) if (/^on/i.test(a.name) || (/^(href|action|formaction|xlink:href)$/i.test(a.name) && !/^#/.test(a.value))) x.removeAttribute(a.name); });
  return b;
}
function lay(to: Element, from: Element) {
  for (const a of Array.from(to.attributes)) if (!from.hasAttribute(a.name)) to.removeAttribute(a.name);
  for (const a of Array.from(from.attributes)) if (to.getAttribute(a.name) !== a.value) to.setAttribute(a.name, a.value);
  if (to instanceof (to.ownerDocument.defaultView as any).HTMLInputElement) { (to as HTMLInputElement).value = from.getAttribute("value") ?? ""; (to as HTMLInputElement).checked = from.hasAttribute("checked"); }
  const doc = to.ownerDocument, next = Array.from(from.childNodes);
  next.forEach((n, i) => {
    const o = to.childNodes[i];
    if (!o) to.appendChild(doc.importNode(n, true));
    else if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName || (n.nodeType === 1 && (o as Element).classList[0] !== (n as Element).classList[0])) to.replaceChild(doc.importNode(n, true), o);
    else if (n.nodeType === 1) lay(o as Element, n as Element);
    else if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
  });
  while (to.childNodes.length > next.length) to.lastChild!.remove();
}

export function Mirror({ frame, scroll, tap, title }: { frame: Frame | null; scroll: number; tap: Tap; title: string }) {
  const el = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<string>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let off = false, t: any;
    const go = () => appCss().then((links) => { if (!off) setDoc(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:"><base href="/app/">${links}<style>*{caret-color:transparent!important}</style></head><body></body></html>`); }, () => { t = setTimeout(go, 1500); });
    go(); return () => { off = true; clearTimeout(t); };
  }, []);
  // the phone's own width, so its layout is the same; the height fills the stand's frame
  const w = frame?.w ?? W, k = W / w, h = Math.round(H / k);
  useEffect(() => {
    const d = el.current?.contentDocument; if (!ready || !frame || !d?.body) return;
    d.documentElement.className = frame.cls; d.documentElement.lang = frame.lang;
    lay(d.body, clean(frame.html));
    d.querySelectorAll("[data-sy], [data-sx]").forEach((x) => { x.scrollTop = Number(x.getAttribute("data-sy") ?? 0); x.scrollLeft = Number(x.getAttribute("data-sx") ?? 0); });
    d.defaultView!.scrollTo(0, scroll);
  }, [frame, ready]);
  useEffect(() => { if (ready) el.current?.contentWindow?.scrollTo({ top: scroll, behavior: "smooth" }); }, [scroll, ready]);
  return <div className="mir">
    {doc && <iframe ref={el} title={title} sandbox="allow-same-origin" srcDoc={doc} tabIndex={-1} onLoad={() => setReady(true)} style={{ width: w, height: h, transform: `scale(${k})` }} />}
    {tap && <i key={tap.n} className="mir__tap" style={{ left: tap.x * k, top: (tap.bottom ? h - tap.y : tap.y) * k }} aria-hidden="true" />}
    {(!frame || !ready) && <div className="mir__w">Ждём экран телефона…</div>}
  </div>;
}
