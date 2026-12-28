/**
 * Live updates of every screen (console, app, stand): the event stream /dalacom/v1/stream, and when it does not get through
 * (a proxy keeps it back, the phone woke up, the server restarted) — a quiet refresh every few seconds, so a screen never stands still.
 */
const URL_ = "/dalacom/v1/stream";
export function live(onChange: () => void, o: { wait?: number; every?: number; onLink?: (on: boolean) => void } = {}): () => void {
  const wait = o.wait ?? 250, every = o.every ?? 4000;
  let es: EventSource | null = null, t: any, open = false, off = false, seen = 0;
  const fire = () => { clearTimeout(t); t = setTimeout(() => { if (!off) onChange(); }, wait); };
  const start = () => {
    es?.close(); open = false; seen = Date.now();
    es = new EventSource(URL_);
    es.onopen = () => { const back = !open; open = true; o.onLink?.(true); if (back) fire(); };
    es.onmessage = () => { open = true; fire(); };
    es.onerror = () => { open = false; o.onLink?.(false); };
  };
  start();
  const iv = setInterval(() => {
    if (document.visibilityState === "hidden") return;
    if (open) return;
    fire();                                                        // no stream: ask by ourselves
    if (es?.readyState === 2 && Date.now() - seen > 10_000) start();   // the browser gave up: connect again
  }, every);
  const wake = () => { if (document.visibilityState === "visible") { fire(); if (es?.readyState === 2) start(); } };
  document.addEventListener("visibilitychange", wake); addEventListener("online", wake); addEventListener("pageshow", wake);
  return () => { off = true; es?.close(); clearInterval(iv); clearTimeout(t); document.removeEventListener("visibilitychange", wake); removeEventListener("online", wake); removeEventListener("pageshow", wake); };
}
