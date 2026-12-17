/**
 * The public offer opened inside the app: a full screen over the current step (it slides in from the right),
 * a back arrow at the top, and the phone's own "back" closes it too (a history entry is pushed while it is open).
 * The text is the operator's PDF (web/app/offertext.ts, loaded only when the screen opens); the PDF itself can be downloaded.
 * «Принимаю условия» at the bottom ticks the consent box on the step the subscriber came from.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons.tsx";
import type { OfferBlock } from "./offertext.ts";
import { OFFER_URL } from "./shared.tsx";

export const OFFER_PDF = OFFER_URL;

export function OfferScreen({ onClose, onAccept }: { onClose: () => void; onAccept?: () => void }) {
  const [blocks, setBlocks] = useState<OfferBlock[] | null>(null);
  const [out, setOut] = useState(false);
  const closing = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const backBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => { let on = true; import("./offertext.ts").then((m) => on && setBlocks(m.OFFER)); return () => { on = false; }; }, []);

  // slide out, then unmount; `fromHistory` = the phone's back already removed our history entry
  const close = (fromHistory = false, then?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    if (!fromHistory && history.state?.dcOffer) history.back();
    setOut(true);
    setTimeout(() => { then?.(); onClose(); }, 260);
  };
  useEffect(() => {
    history.pushState({ ...(history.state ?? {}), dcOffer: 1 }, "");
    const pop = () => close(true);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    addEventListener("popstate", pop); addEventListener("keydown", key);
    backBtn.current?.focus({ preventScroll: true });
    return () => { removeEventListener("popstate", pop); removeEventListener("keydown", key); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const host = document.querySelector(".phone") ?? document.body;
  return createPortal(
    <div className={`ofr ${out ? "ofr--out" : ""}`} role="dialog" aria-modal="true" aria-labelledby="ofr-t" onClick={(e) => e.stopPropagation()}>
      <header className="ofr__h">
        <button ref={backBtn} type="button" className="cxh__b" onClick={() => close()} aria-label="Назад"><Icon name="back" /></button>
        <b id="ofr-t" className="ofr__t">Договор-оферта</b>
        <a className="ofr__pdf" href={OFFER_PDF} download="Публичный договор Dalacom.pdf" aria-label="Скачать договор в PDF"><Icon name="docs" /><span>PDF</span></a>
      </header>
      <div className="ofr__b" ref={body} translate="no">
        {!blocks ? <div className="ofr__load" aria-busy="true"><i /><i /><i /><i /></div> : blocks.map((b, i) => <Block key={i} b={b} />)}
      </div>
      {onAccept && <footer className="ofr__f">
        <button type="button" className="b" onClick={() => close(false, onAccept)}>Принимаю условия</button>
      </footer>}
    </div>, host);
}

function Block({ b }: { b: OfferBlock }) {
  switch (b.t) {
    case "title": return <h1 className="ofr__h1">{b.x}</h1>;
    case "sub": return <p className="ofr__sub">{b.x}</p>;
    case "app": return <div className="ofr__app"><b>{b.x}</b>{b.sub && <small>{b.sub}</small>}</div>;
    case "h": return <h2 className="ofr__h2">{b.x}</h2>;
    case "h2": return <h3 className="ofr__h3">{b.x}</h3>;
    case "line": return <p className="ofr__line">{b.x}</p>;
    case "field": return <div className="ofr__field">{b.x}<i /></div>;
    case "table": return <div className="ofr__tbl"><b>{b.x}</b><small>{b.cols}</small></div>;
    case "sign": return <p className="ofr__sign">{b.x.split(" · ").map((s) => <span key={s}>{s}<i /></span>)}</p>;
    default: {
      // «12. …» / «3) …» — the clause number stands out, the rest is the clause text
      const m = /^(\d{1,2}[.)])\s(.*)$/.exec(b.x);
      return m ? <p className={`ofr__p ${m[1].endsWith(")") ? "ofr__p--sub" : ""}`}><span className="ofr__n">{m[1]}</span>{m[2]}</p> : <p className="ofr__p">{b.x}</p>;
    }
  }
}
