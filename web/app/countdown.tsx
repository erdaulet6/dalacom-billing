/** a countdown to a moment (the user, 28.12.2026: «где такие таймеры — обратные отсчёты»): «код уже отправлен, новый через 42 с» was a
 *  frozen number that told nothing a second later. The moment is kept, not the seconds: a phone that slept shows the right rest. */
import { useEffect, useState } from "react";
import { useLang } from "./lang.tsx";

export const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
/** [seconds left, start(seconds)] */
export function useCountdown(from = 0): [number, (sec: number) => void] {
  const [until, setUntil] = useState(() => (from > 0 ? Date.now() + from * 1000 : 0));
  const [now, setNow] = useState(() => Date.now());
  const on = until > now;
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, [on]);
  return [on ? Math.ceil((until - now) / 1000) : 0, (sec) => { const n = Date.now(); setNow(n); setUntil(sec > 0 ? n + sec * 1000 : 0); }];
}
/** how long the server asks to wait before the next code: 0 — the refusal is about something else */
export const waitOf = (e: any): number => Number(e?.details?.resendInSec) || Number(/через (\d+) с(?![а-я])/i.exec(String(e?.message ?? e ?? ""))?.[1]) || 0;
/** no answer in time or no connection: plain words instead of the browser's «signal timed out» / «Failed to fetch» */
export const plain = (e: any): string => (e?.name === "TimeoutError" || e?.name === "AbortError" || e instanceof TypeError
  ? "Нет ответа от сервера. Проверьте интернет и повторите" : String(e?.message ?? e));
/** «Код уже отправлен. Новый — через 0:42»: runs by itself and goes away at zero */
export function CodeWait({ left }: { left: number }) {
  const kk = useLang() === "kk";
  if (left <= 0) return null;
  return <div className="cdw" role="status" translate="no">{kk ? "Код жіберілді. Жаңа кодты сұрауға дейін" : "Код уже отправлен. Новый можно запросить через"} <b className="num">{mmss(left)}</b></div>;
}
