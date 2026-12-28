/**
 * An outage on the line: one card for the signed-in account («Главная», the cabinet, the accepted order) and for a house that is only
 * being chosen in «Подключение» — the person learns about it before the order, not after (the user, 25.12.2026).
 */
import { useEffect, useState } from "react";
import { Icon } from "../icons.tsx";
import { live } from "../live.ts";
import { useLang } from "./lang.tsx";
import { api, D } from "./shared.tsx";

type State = { active: boolean; since?: string; eta?: string | null; text?: string };
const clock = (iso: string, day = false) => { const d = new Date(iso), z = { timeZone: "Asia/Almaty" } as const;
  const t = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", ...z }), on = (x: Date) => x.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", ...z });
  return day && on(d) !== on(new Date()) ? `${on(d)}, ${t}` : t; };

export function OutageBanner({ account, address, flat }: { account?: string; address?: string; flat?: string | number | null }) {
  const lang = useLang();
  const path = account ? `${D}/app/accounts/${account}/outage` : address ? `${D}/app/addresses/${encodeURIComponent(address)}/outage${flat ? `?flat=${encodeURIComponent(String(flat))}` : ""}` : "";
  const [o, setO] = useState<{ path: string; s: State } | null>(null);
  useEffect(() => {
    if (!path) return;
    let stop = false; const load = () => api("GET", path).then((s) => { if (!stop) setO({ path, s }); }, () => undefined);
    load(); const off = live(load, { wait: 400, every: 15_000 });
    // nobody is told about a house without an order, so the stream stays silent: ask by ourselves
    const iv = address ? setInterval(() => { if (document.visibilityState === "visible") load(); }, 10_000) : undefined;
    return () => { stop = true; off(); clearInterval(iv); };
  }, [path]);
  if (!o?.s.active || o.path !== path) return null;
  const { since, eta, text } = o.s, from = since ? clock(since) : null;
  return <div className="outage" role="alert"><span className="outage__ic" aria-hidden="true"><Icon name="warn" /></span>
    <div><b>Авария на линии{from ? <span className="outage__t" translate="no">{lang === "kk" ? ` · ${from}-тен бері` : ` · с ${from}`}</span> : null}</b><p>{text}</p>
      {eta ? <p className="outage__eta"><span>Ориентировочное время восстановления</span><span translate="no"> — {clock(eta, true)}</span></p> : null}</div></div>;
}
