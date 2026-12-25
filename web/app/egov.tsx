/**
 * «Подтвердить через eGov»: на компьютере — QR, который сканируют в eGov Mobile, на телефоне — кнопка сразу в eGov Mobile (QR — по ссылке).
 * Сервер отдаёт имя и 4 цифры ИИН; пока подпись на сервере не проверяется (src/domain/egov.ts), результат не сохраняется и прав не даёт.
 */
import { useEffect, useState } from "react";
import { api, ApiError, D, QrSvg } from "./shared.tsx";

type Start = { id: string; qr: string; deeplink: string; expiresInSec: number };
const END: Record<string, string> = { expired: "Время вышло. Получите новый QR.", rejected: "Запрос отклонён в eGov Mobile." };

export function EgovCheck() {
  const [s, setS] = useState<(Start & { till: number }) | null>(null);
  const [st, setSt] = useState("pending");
  const [res, setRes] = useState<{ name: string; iinMasked: string } | null>(null);
  const [msg, setMsg] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);
  const phone = matchMedia("(pointer: coarse)").matches;
  const [qr, setQr] = useState(!phone);

  const start = async () => {
    setBusy(true); setMsg(undefined); setRes(null); setSt("pending");
    try { const a = await api<Start>("POST", `${D}/app/identity/egov`, {}); setLeft(a.expiresInSec); setS({ ...a, till: Date.now() + a.expiresInSec * 1000 }); }
    catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!s) return;
    let stop = false, t: any;
    const finish = (m?: string) => { stop = true; setS(null); setMsg(m); };
    // one question at a time; back from eGov Mobile — ask at once, the timers of a hidden page sleep
    const poll = async () => {
      clearTimeout(t);
      try {
        const a = await api("GET", `${D}/app/identity/egov/${s.id}`);
        if (stop) return;
        if (a.status === "completed") { setRes(a.result); finish(); return; }
        if (END[a.status]) { finish(END[a.status]); return; }
        setSt(a.status);
      } catch (e: any) { if (stop) return; if (e instanceof ApiError && e.status < 500) { finish(e.message); return; } }   // 5xx or no network: ask again
      if (!stop) t = setTimeout(poll, 2000);
    };
    t = setTimeout(poll, 2000);
    const tick = setInterval(() => { const l = Math.max(0, Math.round((s.till - Date.now()) / 1000)); setLeft(l); if (!l) finish(END.expired); }, 1000);
    return () => { stop = true; clearTimeout(t); clearInterval(tick); };
  }, [s]);

  return (
    <div className="egov">
      <h3 className="pm-h">Личность</h3>
      {res ? <div className="egov__ok" role="status"><b>Данные из eGov получены</b><span translate="no">{res.name}</span><span className="muted small">ИИН <span translate="no">{res.iinMasked}</span></span>
          <span className="muted small">Проверочный режим: данные не сохранены.</span></div>
        : !s && <p className="muted small">Подтвердите, что кабинет ваш, ключом ЭЦП в приложении eGov Mobile. Ключ остаётся в телефоне.</p>}
      {s && <div className="egov__q">
        {phone && <a className="b" href={s.deeplink}>Открыть eGov Mobile</a>}
        {qr ? <><QrSvg text={s.qr} size={208} /><p className="muted small">Откройте eGov Mobile на телефоне → «eGov QR» и наведите камеру.</p></>
          : <button type="button" className="lg__link lg__link--sm" onClick={() => setQr(true)}>Показать QR для другого телефона</button>}
        <p className="egov__st" role="status">{st === "scanned" ? "QR отсканирован. Подтвердите в eGov Mobile." : "Ждём подтверждения…"}</p>
        <span className="muted small mono" translate="no" aria-hidden="true">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span>
        <button type="button" className="lg__link lg__link--sm" onClick={() => setS(null)}>Отмена</button>
      </div>}
      {msg && <div className="err" role="alert">{msg}</div>}
      {!s && <button type="button" className="b b--soft" disabled={busy} onClick={start}>{busy ? "Готовим QR…" : res ? "Проверить ещё раз" : "Подтвердить через eGov"}</button>}
    </div>
  );
}
