/**
 * The demo SMS as on a real phone: a notification banner slides down from the top of the screen,
 * stays a few seconds and slides back up. Tap = the code goes into the field (like the iOS code suggestion),
 * a swipe up hides it. On a wide screen the app is drawn inside a phone frame, so the banner sits at the top of that frame.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons.tsx";

const SHOW_MS = 7000;

export function SmsBanner({ text, onCode, from = "Сообщения" }: { text: string; onCode?: (code: string) => void; from?: string }) {
  const [state, setState] = useState<"in" | "out" | "gone">("in");
  const [dy, setDy] = useState(0);
  const y0 = useRef<number | null>(null);
  const code = /\b(\d{4,6})\b/.exec(text)?.[1];

  useEffect(() => { setState("in"); setDy(0); const t = setTimeout(() => setState("out"), SHOW_MS); return () => clearTimeout(t); }, [text]);
  useEffect(() => { if (state !== "out") return; const t = setTimeout(() => setState("gone"), 400); return () => clearTimeout(t); }, [state]);
  if (state === "gone") return null;

  const host = document.querySelector(".phone") ?? document.body;
  return createPortal(
    <div className={`smsb ${state === "out" ? "smsb--out" : ""}`} role="status" aria-live="polite"
      style={dy ? { transform: `translateY(${dy}px)`, transition: "none" } : undefined}
      onTouchStart={(e) => { y0.current = e.touches[0].clientY; }}
      onTouchMove={(e) => { if (y0.current == null) return; const d = e.touches[0].clientY - y0.current; setDy(d < 0 ? d : d / 4); }}
      onTouchEnd={() => { const d = dy; y0.current = null; setDy(0); if (d < -30) setState("out"); }}>
      <button type="button" className="smsb__b" onClick={() => { if (code) onCode?.(code); setState("out"); }}
        aria-label={code && onCode ? `${text} Нажмите, чтобы вставить код` : text}>
        <span className="smsb__ic" aria-hidden="true"><Icon name="phone" /></span>
        <span className="smsb__t"><span className="smsb__h"><b>{from}</b><small>сейчас</small></span><span className="smsb__m">{text}</span></span>
      </button>
    </div>, host);
}
