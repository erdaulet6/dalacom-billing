/**
 * «Атлас сети» — screen 3 of the OSS/WFM handoff mockup, as a console page:
 * village → OLT → 1st-cascade node → ОРК 1×8 → 8 ports (the port card shows the chain OLT → node → ОРК → ONT) → house → flats.
 * Data: GET /dalacom/v1/atlas (src/domain/atlas.ts). Routes: #/atlas, #/atlas/node:<id>, #/atlas/ork:<id>, #/atlas/house:<id>.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { D, get } from "./api.ts";
import { Icon } from "./icons.tsx";
import "./atlas.css";

type Port = { n: number; state: string; address?: string | null; addressId?: string | null; ont?: string | null; service?: string | null; status?: string | null; product?: string | null; account?: string | null; order?: string | null; flat?: number | null };
type Ork = { id: string; short: string; where: string; pole?: string | null; ports: Port[]; house?: string | null; source: string };
type Group = { id: string; type: string; name: string; place: string; pon: string; building?: boolean; alarm?: boolean; ork: Ork[] };

const PORT_LABEL: Record<string, string> = { free: "Свободен", res: "Бронь", occ: "Услуга", ont: "ONT без услуги", off: "Не заведён в линию", bad: "Неисправен" };
const PORT_SHORT: Record<string, string> = { free: "свободен", res: "бронь", occ: "услуга", ont: "WELCOME", off: "—", bad: "неиспр." };
const PORT_ORDER = ["occ", "ont", "res", "bad", "free", "off"];
const FLAT: Record<string, [string, string]> = { c: ["occ", "Подключена"], w: ["res", "В работе"], a: ["bad", "Требует внимания"], z: ["free", "Заявка"], n: ["ont", "ONT без услуги"] };
const STATUS_RU: Record<string, string> = { active: "активна", suspended: "приостановлена", pendingActive: "ждёт подключения", created: "оформлена", pendingTerminate: "отключается" };
const pad = (n: number) => String(n).padStart(2, "0");
const go = (id?: string) => { location.hash = `#/atlas${id ? `/${encodeURIComponent(id)}` : ""}`; };

function Mbar({ ports }: { ports: Port[] }) {
  const n = ports.length || 1;
  return <div className="at-mbar" aria-hidden="true">{PORT_ORDER.map((k) => { const c = ports.filter((p) => p.state === k).length; return c ? <i key={k} className={`p-${k}`} style={{ width: `${(c / n) * 100}%` }} /> : null; })}</div>;
}
function Legend({ kinds }: { kinds: [string, string][] }) {
  return <div className="at-legend">{kinds.map(([cls, l]) => <span key={cls + l}><i className={`p-${cls}`} />{l}</span>)}</div>;
}
const portLegend = () => <Legend kinds={PORT_ORDER.filter((k) => k !== "bad").concat("bad").map((k) => [k, PORT_LABEL[k]])} />;
function Badge({ t, alarm, home }: { t: any; alarm?: boolean; home?: boolean }) {
  return <span className={`at-badge ${alarm ? "is-bad" : ""}`} style={alarm ? undefined : { background: `${t.color}1f`, color: t.color }}>{home ? <Icon name="home" /> : t.badge}</span>;
}
function Row({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button className="at-row" onClick={onClick}>{children}<Icon name="chev" /></button>;
}
const free = (ports: Port[]) => ports.filter((p) => p.state === "free").length;

/** the village scheme from the Visio layer of the ВПТС «Маншук» scheme (no map underlay) */
function Scheme({ net }: { net: any }) {
  // the drawing is cropped to what is on it (lines, poles, ОРК), with a small margin
  const xs = [...net.segs.flatMap((g: number[]) => [g[0], g[2]]), ...net.orks.map((k: any) => k.x), ...net.dots.map((d: number[]) => d[0])];
  const ys = [...net.segs.flatMap((g: number[]) => [g[1], g[3]]), ...net.orks.map((k: any) => k.y), ...net.dots.map((d: number[]) => d[1])];
  const X0 = Math.min(...xs) - 0.6, X1 = Math.max(...xs) + 0.6, Y0 = Math.min(...ys) - 0.6, Y1 = Math.max(...ys) + 0.6;
  const X = (x: number) => (x - X0).toFixed(2), Y = (y: number) => (Y1 - y).toFixed(2);
  const col = (id: string) => (id.includes("(2)") ? "#B86E1E" : id.startsWith("50/0/") ? "#0E8C96" : "#0B5E3E");
  return (
    <svg className="at-scheme" viewBox={`0 0 ${(X1 - X0).toFixed(2)} ${(Y1 - Y0).toFixed(2)}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Схема сети села: трассы, опоры, узлы и ОРК">
      {net.segs.map((g: number[], i: number) => <line key={`s${i}`} x1={X(g[0])} y1={Y(g[1])} x2={X(g[2])} y2={Y(g[3])} stroke="#9CC9A6" strokeWidth={0.09} strokeLinecap="round" />)}
      {net.dots.map((d: number[], i: number) => <circle key={`d${i}`} cx={X(d[0])} cy={Y(d[1])} r={0.07} fill="#fff" stroke="#7D8B86" strokeWidth={0.03} />)}
      {net.kk.map((d: number[], i: number) => <rect key={`k${i}`} x={(d[0] - X0 - 0.06).toFixed(2)} y={(Y1 - d[1] - 0.06).toFixed(2)} width={0.12} height={0.12} fill="#E0A042" />)}
      {net.marks.filter((m: any) => m.t === "АТС50").map((m: any) => <g key="ats"><circle cx={X(m.x)} cy={Y(m.y)} r={0.22} fill="#06452F" /><text x={(m.x - X0 + 0.3).toFixed(2)} y={(Y1 - m.y - 0.25).toFixed(2)} fontSize={0.42} fontWeight={600} fill="#0A2E33">АТС50 · OLT50</text></g>)}
      {net.nodes.map((n: any) => <path key={n.id} d={`M${X(n.x)} ${(Y1 - n.y - 0.26).toFixed(2)} l0.26 0.26 l-0.26 0.26 l-0.26 -0.26z`} fill={n.id.includes("2") ? "#B86E1E" : "#0B5E3E"} stroke="#fff" strokeWidth={0.05} />)}
      {net.orks.map((k: any) => <rect key={k.id} x={(k.x - X0 - 0.18).toFixed(2)} y={(Y1 - k.y - 0.18).toFixed(2)} width={0.36} height={0.36} rx={0.08} fill={col(k.id)} stroke="#fff" strokeWidth={0.05} />)}
    </svg>
  );
}

/** the port card: line id, address, ONT, service, the chain OLT → node → ОРК → ONT */
function PortCard({ v, g, k, p, types, flat, onClose }: { v: any; g: Group; k: Ork; p: Port; types: any; flat?: [number, string]; onClose: () => void }) {
  const t = types[g.type] ?? types.none;
  const chain: [string, string, string][] = [["OLT", `${v.olt} · PON ${g.pon}`, String(v.node ?? "").split(" · ")[0]]];
  if (g.type !== "none") chain.push([t.badge, g.id, `${t.name} · ${g.name}`]);
  chain.push(["ОРК", `${k.id} · ${pad(p.n)}`, `2-й каскад · ${k.where}`]);
  if (["occ", "ont"].includes(p.state) || p.ont) chain.push(["ONT", p.ont ?? "серийный номер не передан", p.address ?? "у абонента"]);
  return (
    <div className="card at-port" aria-live="polite">
      <div className="at-port__h"><div><div className="at-k">Карточка порта</div><h3>{k.id} · {pad(p.n)}</h3></div><span className={`at-tag p-${p.state}`}>{PORT_LABEL[p.state]}</span>
        <button className="icon-btn" onClick={onClose} aria-label="Закрыть карточку порта"><Icon name="close" /></button></div>
      <dl className="kv">
        <dt>Выход</dt><dd><span className="mono">{p.n} / {k.ports.length}</span> <span className="muted">сплиттера</span></dd>
        <dt>Линия</dt><dd className="mono small">{p.state === "off" ? "—" : `${v.olt} xpon ${g.pon}:${p.n}`}</dd>
        <dt>Адрес</dt><dd>{p.address ?? "—"}</dd>
        {flat && <><dt>Квартира</dt><dd><span className={`at-tag p-${FLAT[flat[1]][0]}`}>{FLAT[flat[1]][1]}</span></dd></>}
        <dt>ONT</dt><dd className="mono">{p.ont ?? "—"}</dd>
        <dt>Услуга</dt><dd>{p.service ? <>{p.service}{p.status ? <span className="muted"> · {STATUS_RU[p.status] ?? p.status}</span> : null}</> : p.state === "res" ? "бронь по заказу" : "—"}</dd>
        {(p.order || p.account) && <><dt>Заказ · ЛС</dt><dd>{p.order ? <a className="mono" href="#/orders">{p.order}</a> : "—"}{p.account ? <> · <a className="mono" href={`#/accounts/${p.account}`}>{p.account}</a></> : null}</dd></>}
      </dl>
      {p.state === "free" && <div className="at-note ok"><Icon name="check" />Порт свободен — под новое подключение.</div>}
      {flat?.[1] === "a" && <div className="at-note bad"><Icon name="alert" />Квартира требует внимания: ONT не в сети — проверить питание и регистрацию на OLT (строка в «Требует внимания» Диспетчерской).</div>}
      {p.state === "ont" && flat?.[1] !== "a" && <div className="at-note info"><Icon name="wifi" />ONT стоит, услуги нет: работает 1 Мбит/с (WELCOME-1M), абонент подключается по QR без выезда.</div>}
      {p.state === "off" && <div className="at-note warn"><Icon name="info" />Выход физически не подключён к сплиттеру — под заказы не отдаётся.</div>}
      {p.state === "bad" && <div className="at-note bad"><Icon name="alert" />Порт неисправен.</div>}
      <h4 className="at-h4">Цепочка</h4>
      <ol className="at-chain">{chain.map((c, i) => <li key={i} className={i === chain.length - 1 ? "is-me" : ""}><b>{c[0]}</b><div><div className="at-chain__t">{c[1]}</div><div className="at-chain__s">{c[2]}</div></div></li>)}</ol>
    </div>
  );
}

export function Atlas({ id, tick }: { id?: string; tick: number }) {
  const [data, setData] = useState<any>();
  const [err, setErr] = useState<string>();
  const [vid, setVid] = useState("manshuk");
  const [port, setPort] = useState<{ ork: string; n: number }>();
  useEffect(() => { get(`${D}/atlas`).then((x) => { setData(x); setErr(undefined); }, (e) => setErr(e.message)); }, [tick]);
  useEffect(() => setPort(undefined), [id]);
  const [kind, key] = id ? [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)] : ["", ""];
  const find = useMemo(() => (orkId: string) => {
    for (const v of data?.villages ?? []) for (const g of v.groups as Group[]) for (const k of g.ork) if (k.id === orkId) return { v, g, k };
    return undefined;
  }, [data]);
  if (err) return <div className="page"><div className="card"><p className="bad-t">{err}</p></div></div>;
  if (!data) return <div className="page"><div className="card"><p className="muted">Загрузка атласа…</p></div></div>;
  const types = data.nodeTypes;
  const head = (title: ReactNode, sub: ReactNode, crumb?: ReactNode) => (
    <div className="top"><div className="top__t">{crumb && <a className="back" href="#/atlas" onClick={(e) => { e.preventDefault(); history.length > 1 ? history.back() : go(); }}><Icon name="back" />{crumb}</a>}<h1>{title}</h1><div className="sub">{sub}</div></div></div>
  );
  const portPanel = (orkId: string, flat?: [number, string]) => {
    if (!port || port.ork !== orkId) return null;
    const f = find(orkId); const p = f?.k.ports.find((x) => x.n === port.n);
    return f && p ? <PortCard v={f.v} g={f.g} k={f.k} p={p} types={types} flat={flat} onClose={() => setPort(undefined)} /> : null;
  };

  /* ───── house: entrances and flats ───── */
  if (kind === "house") {
    const h = data.houses.find((x: any) => x.id === key);
    if (!h) return <div className="page"><div className="card">Дом не найден</div></div>;
    const flats = h.entr.flatMap((e: any) => e.flats);
    return <>
      {head(h.addr, <>РКА <span className="mono">{h.rka}</span> · дом «ONT в квартирах установлены» · TMF674 GeographicSite</>, "Атлас сети")}
      <div className="page at">
        <div className="at-chips">{Object.entries(FLAT).map(([c, [cls, l]]) => <span key={c} className="at-chip"><i className={`p-${cls}`} />{l}<b>{flats.filter((f: any) => f[1] === c).length}</b></span>)}</div>
        <div className="at-split">
          <div className="at-col">{h.entr.map((e: any) => <div key={e.n} className="card">
            <div className="at-between"><h3>Подъезд {e.n}</h3><button className="btn sm" onClick={() => go(`ork:${e.ork}`)}>{e.ork}<Icon name="chev" /></button></div>
            <div className="at-flats">{e.flats.map((f: any) => { const [cls, l] = FLAT[f[1]]; const on = port?.ork === e.ork && port?.n === ((f[0] - 1) % 8) + 1;
              return <button key={f[0]} className={`at-flat p-${cls} ${on ? "is-on" : ""}`} aria-pressed={on} aria-label={`Квартира ${f[0]}: ${l}`} onClick={() => setPort({ ork: e.ork, n: ((f[0] - 1) % 8) + 1 })}>{f[0]}</button>; })}</div>
          </div>)}
            <Legend kinds={Object.values(FLAT).map(([cls, l]) => [cls, l])} /></div>
          <div className="at-side">{(port && portPanel(port.ork, flats.find((f: any) => ((f[0] - 1) % 8) + 1 === port.n))) || <div className="card at-hint"><Icon name="home" /><p>Нажмите на квартиру — откроется порт ОРК и вся цепочка до ONT.</p></div>}</div>
        </div>
      </div>
    </>;
  }

  /* ───── ОРК: 8 ports, the house, the chain ───── */
  if (kind === "ork") {
    const f = find(key);
    if (!f) return <div className="page"><div className="card">ОРК не найден</div></div>;
    const { v, g, k } = f; const t = types[g.type] ?? types.none;
    const house = k.house ? data.houses.find((x: any) => x.id === k.house) : null;
    return <>
      {head(k.id, <>{k.where} · сплиттер 1×{k.ports.length} · свободно {free(k.ports)} из {k.ports.length}</>, `${g.id} · ${t.name}`)}
      <div className="page at">
        <div className="at-split">
          <div className="at-col">
            <div className="card">
              <h3><Icon name="network" />Порты ОРК</h3>
              <div className="at-ports">{k.ports.map((p) => { const on = port?.ork === k.id && port?.n === p.n;
                return <button key={p.n} className={`at-pt p-${p.state} ${on ? "is-on" : ""}`} aria-pressed={on} aria-label={`Порт ${p.n}: ${PORT_LABEL[p.state]}${p.address ? `, ${p.address}` : ""}`} onClick={() => setPort({ ork: k.id, n: p.n })}><b>{pad(p.n)}</b><small>{PORT_SHORT[p.state]}</small></button>; })}</div>
              {portLegend()}
            </div>
            {house && <Row onClick={() => go(`house:${house.id}`)}><Badge t={types.none} home /><span className="at-row__m"><b>{house.addr}</b><small>По квартирам дома</small></span></Row>}
            <div className="card"><h3><Icon name="route" />Цепочка</h3>
              <ol className="at-chain">{[["OLT", `${v.olt} · PON ${g.pon}`, String(v.node).split(" · ")[0]], ...(g.type !== "none" ? [[t.badge, g.id, `${t.name} · ${g.name}`]] : []), ["ОРК", k.id, `2-й каскад · ${k.where}`]].map((c, i, a) =>
                <li key={i} className={i === a.length - 1 ? "is-me" : ""}><b>{c[0]}</b><div><div className="at-chain__t">{c[1]}</div><div className="at-chain__s">{c[2]}</div></div></li>)}</ol></div>
          </div>
          <div className="at-side">{portPanel(k.id) ?? <div className="card at-hint"><Icon name="router" /><p>Нажмите на порт — откроется карточка: линия, адрес, ONT, услуга и цепочка OLT → узел → ОРК → ONT.</p></div>}</div>
        </div>
      </div>
    </>;
  }

  /* ───── 1st-cascade node: its ОРК ───── */
  if (kind === "node") {
    const v = data.villages.find((x: any) => x.groups.some((g: Group) => g.id === key));
    const g: Group | undefined = v?.groups.find((x: Group) => x.id === key);
    if (!v || !g) return <div className="page"><div className="card">Узел не найден</div></div>;
    const t = types[g.type] ?? types.none;
    return <>
      {head(<>{g.id} · {g.name}</>, <>{g.place} · PON {g.pon}</>, `Атлас сети · ${v.name}`)}
      <div className="page at">
        <div className="card at-type"><Badge t={t} home={g.building} /><div><div className="at-k">Тип узла · TMF634 ResourceSpecification</div><b>{t.name}</b><div className="small muted">{t.desc}</div></div></div>
        <div className="card at-list"><h3><Icon name="network" />ОРК узла<span className="grow" /><span className="small muted">{g.ork.length}</span></h3>
          {g.ork.map((k) => <Row key={k.id} onClick={() => go(`ork:${k.id}`)}><span className="at-row__m"><b>{k.id}</b><small>{k.where} · 1×{k.ports.length} · свободно {free(k.ports)}</small><Mbar ports={k.ports} /></span></Row>)}
          {portLegend()}</div>
      </div>
    </>;
  }

  /* ───── the village ───── */
  const v = data.villages.find((x: any) => x.id === vid) ?? data.villages[0];
  const groups: Group[] = v.groups;
  return <>
    <div className="top"><div className="top__t"><h1>Атлас сети</h1><div className="sub">Село → OLT → узел 1-го каскада → ОРК → порт → дом · TMF639 ресурсы, TMF634 типы узлов, TMF674 дома</div></div></div>
    <div className="page at">
      <div className="seg" role="tablist" aria-label="Село">{data.villages.map((x: any) => <button key={x.id} role="tab" aria-selected={x.id === v.id} className={x.id === v.id ? "on" : ""} onClick={() => setVid(x.id)}>{x.name}</button>)}</div>
      <div className="at-vh"><div className="at-k">{v.region}</div><h2>{v.name}</h2><div className="small muted">{v.node} · {v.source}</div></div>
      {v.demo && <div className="at-note warn"><Icon name="info" />Пример другой топологии со шкафами ОРШ: данные вымышлены, модель та же — тип узла берётся из каталога.</div>}
      <div className="at-top">
        {v.scheme ? <a className="card at-mini" href="#/oss-scheme" onClick={(e) => { if (!document.querySelector("a[href='#/oss-scheme']")) { e.preventDefault(); open("/map/manshuk/", "_blank", "noopener"); } }}>
          <div className="at-mini__s"><Scheme net={data.scheme} /></div>
          <div className="at-between at-mini__f"><span><b>Схема села</b><small>{v.stats.poles} опоры · {v.stats.ork} ОРК · реальные трассы</small></span><Icon name="chev" /></div></a>
          : <div className="card at-hint"><Icon name="net" /><p>Исполнительная схема этого села ещё не загружена.</p></div>}
        <div className="at-stats">
          <div className="card kpi"><div className="l"><Icon name="network" />ОРК 1×8</div><div className="v">{v.stats.ork}</div></div>
          <div className="card kpi"><div className="l"><Icon name="pin" />Опоры</div><div className="v">{v.stats.poles ?? "—"}</div></div>
          <div className="card kpi kpi--ok"><div className="l"><Icon name="check" />Свободные порты</div><div className="v">{v.stats.free}</div><div className="s">из {v.stats.ports} · услуга {v.stats.occ} · бронь {v.stats.res} · ONT без услуги {v.stats.ont}</div></div>
          {v.trunk && <div className="card at-trunk"><div className="at-k">Магистраль</div>{String(v.trunk).replace(/^Магистраль\s*/, "")}</div>}
        </div>
      </div>
      <div className="at-split at-split--even">
        <div className="card at-list"><h3><Icon name="route" />Узлы 1-го каскада<span className="grow" /><span className="small muted">{groups.filter((g) => !g.building).length}</span></h3>
          {groups.map((g) => { const t = types[g.type] ?? types.none; const ports = g.ork.flatMap((k) => k.ports);
            return <Row key={g.id} onClick={() => go(`node:${g.id}`)}><Badge t={t} alarm={g.alarm} home={g.building} /><span className="at-row__m"><b>{g.id} · {g.name}</b>
              <small><em style={{ color: t.color }}>{t.name}</em> · {g.ork.length} ОРК · портов свободно {free(ports)} из {ports.length} · PON {g.pon}</small><Mbar ports={ports} /></span></Row>; })}
          {portLegend()}</div>
        {data.houses.length > 0 && v.id === "manshuk" && <div className="card at-list"><h3><Icon name="home" />Многоквартирные дома<span className="grow" /><span className="small muted">{data.houses.length}</span></h3>
          {data.houses.map((h: any) => { const fl = h.entr.flatMap((e: any) => e.flats);
            return <Row key={h.id} onClick={() => go(`house:${h.id}`)}><Badge t={types.none} home /><span className="at-row__m"><b>{h.addr}</b><small>{h.entr.length} подъезда · {fl.length} квартир · ONT без услуги: {fl.filter((f: any) => f[1] === "n").length}</small></span></Row>; })}</div>}
      </div>
    </div>
  </>;
}
