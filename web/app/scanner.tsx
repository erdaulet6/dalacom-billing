/** Камера + чтение QR (BarcodeDetector). Общая для приложения абонента (наклейка ONT) и инсталлятора (скан серийного номера). */
import { useEffect, useRef, useState } from "react";
import { Emblem, Icon } from "../icons.tsx";

export function Scanner({ onCode, onClose, hint = "Наведите камеру на QR-код на наклейке модема", noReader = "Этот браузер не читает QR-коды. Откройте обычную камеру телефона и наведите на наклейку — ссылка откроет DALACOM." }: { onCode: (text: string) => void; onClose: () => void; hint?: string; noReader?: string }) {
  const v = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string>();
  const [live, setLive] = useState(false);   // the camera shows the picture: the D steps aside, the scan line runs
  useEffect(() => {
    let stream: MediaStream | undefined, timer: any, stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stop) return;
        v.current!.srcObject = stream; await v.current!.play(); setLive(true);
        // the camera works, but this browser cannot read QR codes (Safari on iPhone, desktop Edge): say so, not «no camera access» —
        // the sticker's QR is a link, the phone's own camera opens it in DALACOM
        if (!("BarcodeDetector" in window)) { setErr(noReader); return; }
        const det = new (window as any).BarcodeDetector({ formats: ["qr_code"] });
        const loop = async () => { if (stop) return; try { const r = await det.detect(v.current); if (r[0]?.rawValue) { onCode(r[0].rawValue); return; } } catch { /* next frame */ } timer = setTimeout(loop, 250); };
        loop();
      } catch { setErr("Нет доступа к камере. Разрешите доступ к камере в настройках телефона."); }
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return <div className={`scanner ${live ? "scanner--live" : ""}`}><video ref={v} muted playsInline /><span className="scanner__frame" aria-hidden="true"><i /><i /><i /><i /><Emblem className="scanner__d" /><b className="scanner__line" /></span><p className="scanner__hint">{hint}</p>{err && <div className="err">{err}</div>}<button className="ib ib--light scanner__x" onClick={onClose} aria-label="Закрыть камеру"><Icon name="close" /></button></div>;
}

