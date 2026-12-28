/** The show with real phones: opens it on the portal and asks for news several times a second (server: src/domain/showroom.ts). */
import { useCallback, useEffect, useRef, useState } from "react";
import { D } from "../app/shared.tsx";
import type { Frame, Tap } from "./mirror.tsx";

export type Side = "sub" | "inst";
type Linked = { linked: true; link: string; online: boolean; frame: Frame | null; scroll: number; tap: Tap; account: string | null; who: string | null };
type Waiting = { linked: false; join: string; invite: { code: string; state: "wait" | "no" | "late" } | null };
export type Screen = Linked | Waiting;
type Pass = { id: string; key: string };
const KEY = "stand-show";
const saved = (): Pass | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { return null; } };
const keep = (p: Pass | null) => { try { p ? sessionStorage.setItem(KEY, JSON.stringify(p)) : sessionStorage.removeItem(KEY); } catch { /* private mode */ } };

export function useShow(onEvents: (events: any[], first: boolean) => void) {
  const [pass, setPass] = useState<Pass | null>(saved);
  const [on, setOn] = useState<Record<Side, Screen> | null>(null);
  const [err, setErr] = useState<string>();
  const ev = useRef(onEvents); ev.current = onEvents;
  const at = useRef<Record<Side, { link: string; seq: number }>>({ sub: { link: "", seq: 0 }, inst: { link: "", seq: 0 } });
  const call = useCallback(async (p: Pass, method: string, path: string, body?: any) => {
    const r = await fetch(`${D}/stand/session/${p.id}${path}`, { method, headers: { "x-stand-key": p.key, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => undefined);
    if (!r.ok) throw Object.assign(new Error(j?.message ?? `HTTP ${r.status}`), { status: r.status });
    return j;
  }, []);
  const start = useCallback(async () => {
    setErr(undefined);
    try {
      const r = await fetch(`${D}/stand/session`, { method: "POST" }); const j = await r.json(); if (!r.ok) throw new Error(j?.message);
      const p = { id: j.id, key: j.key }; keep(p); setPass(p);
    } catch (e: any) { setErr(e?.message || "Портал не отвечает"); }
  }, []);
  const stop = useCallback(() => {
    if (pass) for (const side of ["sub", "inst"]) call(pass, "POST", "/unlink", { side }).catch(() => undefined);
    keep(null); setPass(null); setOn(null); at.current = { sub: { link: "", seq: 0 }, inst: { link: "", seq: 0 } };
  }, [pass, call]);
  useEffect(() => {
    if (!pass) return;
    let off = false, t: any;
    const ask = async () => {
      let next = 450;
      try {
        const x = await call(pass, "GET", `/state?sub=${at.current.sub.seq}&inst=${at.current.inst.seq}`);
        if (off) return;
        for (const side of ["sub", "inst"] as Side[]) {
          const s = x[side], a = at.current[side];
          if (!s.linked) { at.current[side] = { link: "", seq: 0 }; continue; }
          const first = a.link !== s.link;
          // another phone (or the same one again): ask once more from the beginning, its picture may have been skipped
          if (first && a.seq > 0) { at.current[side] = { link: s.link, seq: 0 }; s.again = true; next = 60; continue; }
          at.current[side] = { link: s.link, seq: s.seq };
          if (side === "sub" && (s.events.length || first)) ev.current(s.events, first);
        }
        setErr(undefined);
        setOn((was) => {
          const nx: any = {};
          for (const side of ["sub", "inst"] as Side[]) { const s = x[side], w: any = was?.[side]; nx[side] = s.linked ? { ...s, frame: s.frame ?? (w?.linked && w.link === s.link ? w.frame : null) } : s; }
          return JSON.stringify(small(nx)) === JSON.stringify(small(was)) && !x.sub.frame && !x.inst.frame ? was : nx;
        });
      } catch (e: any) {
        if (off) return;
        if (e?.status === 404) { keep(null); setPass(null); setOn(null); start(); return; }      // the portal restarted: new QR codes
        next = 1500; setErr("Связь с порталом прервалась — подключаемся снова");
      }
      if (!off) t = setTimeout(ask, next);
    };
    ask(); return () => { off = true; clearTimeout(t); };
  }, [pass, call, start]);
  const get = useCallback((path: string) => (pass ? call(pass, "GET", path) : Promise.reject(new Error("no show"))), [pass, call]);
  const invite = (side: Side, phone: string) => call(pass!, "POST", "/invite", { side, phone });
  const unlink = (side: Side) => call(pass!, "POST", "/unlink", { side }).catch(() => undefined);
  return { active: !!pass, screens: on, err, start, stop, get, invite, unlink };
}
const small = (x: any) => x && Object.fromEntries(Object.entries(x).map(([k, v]: any) => [k, { ...v, frame: undefined, events: undefined, seq: undefined }]));
