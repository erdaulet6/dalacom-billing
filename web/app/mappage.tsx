/**
 * The network map of с. Маншук on a full page: the public /map/ (site, the installer's «Открыть дом на карте») and the console
 * «Схема села». Built from the ВПТС as-built scheme (vmap.tsx). A tap on a house (or /map/#ADDR-MNS-048) → its card:
 * TMF645 says whether DALACOM can connect it, the cabinet and drop from the scheme → «Подключить этот дом» opens the app
 * on the tariff step with that address chosen (/app/?addr=…).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons.tsx";
import { TA } from "./shared.tsx";
import { VMap, VLegend, houseLabel, useSubs, useVpts, type VHouse, type VMapApi } from "./vmap.tsx";

const SERVICE = { id: "CFS_InternetAccess_GPON", name: "Домашний интернет GPON", "@referredType": "ServiceSpecification" };
const charOf = (svc: any, n: string) => svc?.serviceCharacteristic?.find((c: any) => c.name === n)?.value;
async function check(h: VHouse) {
  const r = await fetch(TA.sq, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instantSyncQualification: true, provideUnavailabilityReason: true,
    serviceQualificationItem: [{ id: "1", service: { serviceSpecification: SERVICE, place: [{ id: h.id, role: "installationAddress", "@referredType": "GeographicAddress" }] } }] }) });
  if (!r.ok) throw new Error(String(r.status));
  const it = (await r.json()).serviceQualificationItem[0];
  return { ok: it.qualificationResult === "qualified", why: it.eligibilityUnavailabilityReason?.[0] as { code: string; label: string } | undefined,
    cabinet: it.service?.supportingResource?.[0]?.name as string | undefined, drop: charOf(it.service, "dropLength") as number | undefined, pole: charOf(it.service, "dropPole") as string | undefined,
    flats: Number(charOf(it.service, "flatCount") ?? 0) || undefined };
}
const KIND: Record<string, string> = { жилой: "Жилой дом", прочее: "Строение", школа: "Школа", админ: "Административное здание", ФАП: "ФАП" };

export function MapPage({ embedded, onConnect }: { embedded?: boolean; onConnect?: (id: string) => void }) {
  const data = useVpts();
  const subs = useSubs();
  const map = useRef<VMapApi>(null);
  const [sel, setSel] = useState<VHouse | null>(null);
  const [v, setV] = useState<Awaited<ReturnType<typeof check>> | null | "err">(null);
  const [q, setQ] = useState("");
  const ask = useRef(0);
  const pick = useCallback((h: VHouse | null) => {
    const n = ++ask.current; setSel(h); setV(null);
    if (!embedded) history.replaceState(null, "", h ? `#${h.id}` : location.pathname + location.search);
    if (h) check(h).then((x) => n === ask.current && setV(x), () => n === ask.current && setV("err"));
  }, [embedded]);
  useEffect(() => { const id = decodeURIComponent(location.hash.slice(1)); if (data && id) { const h = data.houses.find((x) => x.id === id); if (h) pick(h); } }, [data]);
  const norm = (x: string) => x.toLowerCase().replace(/ё/g, "е").replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  const found = useMemo(() => (q.trim() && data ? data.houses.filter((h) => norm(`${houseLabel(h)} ${h.name} ${h.code ?? ""} ${h.cabinet ?? ""}`).includes(norm(q))).slice(0, 7) : []), [q, data]);
  const stats = useMemo(() => {
    if (!data) return null;
    const c = (f: string) => data.houses.filter((h) => h.feasibility === f).length;
    return { houses: data.houses.length, can: c("confirmed"), far: c("out_of_zone"), subs: Object.values(subs).filter((s) => s !== "pending").length };
  }, [data, subs]);
  const go = (id: string) => (onConnect ? onConnect(id) : window.open(`/app/?addr=${encodeURIComponent(id)}`, "_blank", "noopener"));
  const ok = v && v !== "err" ? v : null;
  return (
    <div className={`mp ${embedded ? "mp--in" : ""}`}>
      <div className="mp__map">{data ? <VMap ref={map} data={data} subs={subs} selected={sel?.id} onHouse={pick} network="full" /> : <div className="vm" aria-busy="true" />}</div>
      <header className="mp__top">
        {!embedded && <a className="mp__brand" href="/site/" aria-label="DALACOM"><img src="/brand/icon-32.png" alt="" width={24} height={24} /><b>DALACOM</b></a>}
        <div className="mp__q">
          <label><Icon name="search" /><input type="search" value={q} placeholder="Адрес, номер дома, шкаф" aria-label="Поиск по карте" onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && found[0]) { pick(found[0]); setQ(""); } if (e.key === "Escape") setQ(""); }} /></label>
          {found.length > 0 && <ul aria-label="Найдено">{found.map((h) => <li key={h.id}><button type="button" onClick={() => { pick(h); setQ(""); }}><Icon name="pin" /><span><b translate="no">{houseLabel(h)}</b><small translate="no">{h.code ?? h.id}{h.cabinet ? ` · ${h.cabinet}` : ""}</small></span></button></li>)}</ul>}
        </div>
        {stats && <div className="mp__stats"><span><b translate="no">{stats.houses}</b> домов</span><span><b translate="no">{stats.can}</b> у шкафа</span><span><b translate="no">{stats.subs}</b> абонентов</span></div>}
      </header>
      <div className="mp__leg"><VLegend network /><small>Исполнительная схема ВПТС, точность ±20 м</small></div>
      {sel && <section className="mp__card" aria-live="polite" aria-label="Дом">
        <button type="button" className="mp__x" aria-label="Закрыть" onClick={() => pick(null)}><Icon name="close" /></button>
        <h2 translate="no">{sel.title ?? houseLabel(sel)}</h2>
        <p className="mp__s">{KIND[sel.kind] ?? sel.kind}{sel.flats ? ` · ${sel.flats} квартир` : ""} · с. Маншук <span translate="no">· {sel.code ?? sel.id}</span></p>
        <p className={`mp__st mp__st--${v === "err" ? "warn" : !v ? "wait" : ok!.ok ? "ok" : ok!.why?.code === "ALREADY_CONNECTED" ? "on" : "warn"}`}><i aria-hidden="true" />
          {v === "err" ? "Не удалось проверить дом" : !v ? "Проверяем подключение…" : ok!.ok ? (ok!.flats ? "ONT уже стоит в каждой квартире" : "Подключение доступно") : ok!.why?.label ?? "Подключение недоступно"}</p>
        {(sel.cabinet || sel.dropM != null) && <dl className="mp__dl">
          {sel.cabinet && <><dt>Шкаф</dt><dd translate="no">{sel.cabinet}</dd></>}
          {sel.dropM != null && <><dt>Ввод</dt><dd translate="no">{Math.round(sel.dropM)} м{sel.pole ? ` · опора ${sel.pole}` : ""}</dd></>}
        </dl>}
        {ok?.ok ? <button type="button" className="mp__go" onClick={() => go(sel.id)}>Подключить этот дом<Icon name="arrow" /></button>
          : ok && ["OUT_OF_COVERAGE", "SURVEY_REQUIRED", "NO_FREE_PORT"].includes(ok.why?.code ?? "") ? <button type="button" className="mp__go mp__go--soft" onClick={() => go(sel.id)}>Оставить заявку<Icon name="arrow" /></button> : null}
      </section>}
    </div>
  );
}
