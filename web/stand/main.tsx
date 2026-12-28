/**
 * The demo stand for the management (prompt «17_prompt_demo_dlya_makety.md», §2): one wide screen, three columns, from the
 * very first tap to the end — phone 1 (the DALACOM app, the subscriber, later the manager) | «Что происходит внутри» |
 * phone 2 (the same DALACOM app, the installer). Served on its own port by scripts/stand.ts (npm run stand → :8790).
 *
 * The two phones are the real app in two iframes on two origins (localhost and 127.0.0.1): each keeps its own sign-in, so
 * one can be Айгерим or Ержан and the other Нурлан, as on two real phones. Phone 1 shares the origin of this page: the stand
 * reads which account it is signed in to and follows that account. The centre column reads the real records of the account
 * (GET /app/accounts/:id/inside: TMF622 order, TMF697 work order and its service test, the OSS command, charges, the journal)
 * — nothing here is staged; there is no «Далее», everything moves from taps in the phones.
 *
 * 25.12 «Настоящие телефоны»: instead of the two frames, two real phones anywhere — joined by a QR code or by the phone number, each owner
 * agrees on his phone (web/app/showroom.tsx). The stand draws their screens live; the centre follows the account of the linked subscriber.
 */
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/golos-text/400.css";
import "@fontsource/golos-text/500.css";
import "@fontsource/golos-text/600.css";
import "@fontsource/geologica/600.css";
import "@fontsource/geologica/700.css";
import "@fontsource/geologica/800.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./stand.css";
import { Icon, Wordmark } from "../icons.tsx";
import { api, D, QrSvg } from "../app/shared.tsx";
import { live } from "../live.ts";
import { Mirror } from "./mirror.tsx";
import { useShow, type Screen, type Side } from "./show.ts";
import { lang, startI18n } from "../app/i18n.ts";
import { LangSwitch, useLang } from "../app/lang.tsx";

type St = "pending" | "active" | "completed" | "failed";
type Step = { key: string; title: string; state: St; note?: string; pulse?: boolean };
type Lane = { key: string; name: string; steps: Step[] };
type Inside = { account: string; customer: string | null; address: string | null; tariff: string | null; self: boolean; installer: string | null;
  test: { state: string; attempts: number | null; max: number | null; title: string | null; diagnosis: { broken: string; cause: string; check: string } | null } | null;
  lanes: Lane[]; log: Ev[] };
/** the event envelope (GET /app/accounts/:id/events, prompt 13.12 §7) */
type Ev = { id: number; eventId?: string; correlationId?: string; orderId?: string | null; accountId?: string; source?: string; target?: string | null; type?: string;
  prevStatus?: string | null; newStatus?: string | null; time: string; at: string | null; who: string; text: string; result?: "ok" | "error" | "retry"; simulated?: boolean };
/** the real moment of a journal line, as on the stand's clock (the billing's own business date may be simulated) */
const clockOf = (e: { time: string; at: string | null }) => (e.at ? hhmmss(new Date(e.at)) : e.time);

/** the subscriber's way in the app (messages «dalacom:journey» of phone 1): the business process before any record exists */
type SqCheck = { k: string; v: string; s: "ok" | "bad" | "skip" };
type Jr = { step: string; text: string; state: St; at: string; checks?: SqCheck[] };
const JOURNEY: { key: string; title: string; api: string; icon: string }[] = [
  { key: "open", title: "Открыл приложение", api: "DALACOM", icon: "phone" },
  { key: "start", title: "Подключить", api: "CRM", icon: "plus" },
  { key: "house", title: "Выбрал дом", api: "TMF673", icon: "home" },
  { key: "sq", title: "Можно подключить?", api: "TMF645", icon: "net" },
  { key: "tariff", title: "Выбрал тариф", api: "TMF620", icon: "wifi" },
  { key: "slot", title: "Время визита", api: "TMF646", icon: "calendar" },
  { key: "phone", title: "Телефон по SMS", api: "TMF632", icon: "user" },
  { key: "order", title: "Заявка", api: "TMF622", icon: "order" },
];
const JWHO: Record<string, string> = { open: "Абонент", start: "Абонент → CRM", house: "Абонент → CRM", sq: "OSS → абонент", tariff: "Абонент → CRM", slot: "WFM → абонент", phone: "CRM → абонент", order: "Абонент → CRM" };
const KEY = "dalacom-app-account", ME_KEY = "dalacom-app-me";
const LANE = {
  app: { icon: "phone", role: "что делает абонент" },
  crm: { icon: "users", role: "клиенты и заказы" },
  oss: { icon: "network", role: "сеть и услуга" },
  wfm: { icon: "truck", role: "инсталляторы и выезды" },
  pay: { icon: "walletc", role: "счета и платежи" },
  billing: { icon: "coins", role: "тарифы и деньги" },
} as Record<string, { icon: string; role: string }>;
/** which TM Forum contract (or protocol) a step is — shown small under the step: the management sees the standard at work */
const API: Record<string, string> = {
  reg: "TMF632 · TMF629", tariff: "TMF620", order: "TMF622", notify: "TMF681",
  port: "TMF716 · TMF685", inv: "TMF639", test: "TMF653", line: "TMF640", wifi: "TR-069", qr: "TMF639", ont: "TMF639", optic: "TMF653", sms: "TMF681 · TMF697", profile: "TMF640 · TMF641", inet: "TMF653", svc: "TMF638", mounted: "TMF697",
  slot: "TMF646", inst: "TMF697", swap: "TMF697", go: "TMF697", site: "TMF697", held: "TMF697", closed: "TMF697", none: "—",
  zero: "TMF678", bound: "TMF637 · TMF666", charges: "TMF678", invoice: "TMF678", await: "TMF676 · TMF654", paidin: "TMF676",
  "x-req": "TMF622", "x-chk": "TMF622", "x-map": "TMF637 · TMF673", "x-stop": "TMF641 · TMF638", "x-ont": "TMF639 · TR-069", "x-res": "TMF639", "x-wo": "TMF697", "x-off": "TMF697 · TMF639",
  "x-diag": "TMF639", "x-none": "—", "x-final": "TMF666", "x-charge": "TMF678", "x-unbind": "TMF637",
};
const STEP_ICON: Record<string, string> = {
  reg: "user", tariff: "wifi", order: "order", notify: "bell", port: "net", inv: "box", test: "gauge", line: "bolt", wifi: "router", ont: "router", optic: "trend", sms: "chat", profile: "bolt", inet: "globe", svc: "check", mounted: "wrench", qr: "qr",
  slot: "calendar", inst: "wrench", swap: "swap", go: "truck", site: "pin", held: "warn", closed: "clipcheck", none: "home",
  zero: "coins", bound: "link", charges: "bill", invoice: "bill", await: "clock", paidin: "pay",
  "x-req": "order", "x-chk": "clipcheck", "x-map": "map", "x-stop": "lock", "x-ont": "router", "x-res": "net", "x-wo": "wrench", "x-off": "box", "x-diag": "gauge", "x-none": "home",
  "x-final": "wallet", "x-charge": "bill", "x-unbind": "link",
};
/** before the first order: the plan of the lanes (prompt §6), every step still waiting */
// the OSS «Проверка ТВ» before any order: the real TMF645 answer the app got for the chosen house (phone 1 tells it)
const PLAN = (registered: boolean, sq?: Jr, wf?: Wf | null): Lane[] => [
  { key: "crm", name: "CRM", steps: [{ key: "reg", title: "Регистрация", state: registered ? "completed" : "pending" }, { key: "tariff", title: "Выбор тарифа", state: "pending" }, { key: "order", title: "Создание заказа", state: "pending" }, { key: "notify", title: "Уведомление абонента", state: "pending" }] },
  { key: "oss", name: "OSS", steps: [{ key: "sq", title: "Проверка ТВ", state: sq?.state ?? "pending", note: sq && sq.state !== "active" ? sq.text.replace(/ · .*$/, "") : undefined }, { key: "port", title: "Бронь порта", state: "pending" }, { key: "ont", title: "Регистрация ONT", state: "pending" }, { key: "optic", title: "Оптический сигнал", state: "pending" }, { key: "inet", title: "Проверка интернета", state: "pending" }, { key: "profile", title: "Активация тарифа", state: "pending" }, { key: "svc", title: "Услуга активна", state: "pending" }] },
  // 14.12: WFM заполняется вместе с календарём абонента (сообщения «dalacom:wfm» телефона 1) — до заказа, по факту брони в WFM техучёта
  { key: "wfm", name: "WFM", steps: [{ key: "slot", title: "Время визита", state: wf?.phase === "held" ? "completed" : wf ? (wf.phase === "conflict" ? "failed" : "active") : "pending", note: wfNote(wf), pulse: wf?.phase === "date" },
    { key: "inst", title: "Инсталлятор назначен", state: wf?.phase === "held" ? "completed" : wf?.phase === "time" ? "active" : "pending", note: wf?.phase === "held" ? "исполнитель закреплён" : undefined },
    { key: "go", title: "В пути", state: "pending" }, { key: "site", title: "На месте", state: "pending" }, { key: "mounted", title: "Монтаж выполнен", state: "pending" }, { key: "sms", title: "Подтверждение SMS", state: "pending" }, { key: "closed", title: "Наряд закрыт", state: "pending" }] },
  { key: "pay", name: "Оплата", steps: [{ key: "invoice", title: "Выставлен счёт", state: "pending" }, { key: "await", title: "Ожидается оплата", state: "pending" }, { key: "paidin", title: "Оплата поступила", state: "pending" }] },
  { key: "billing", name: "Биллинг", steps: [{ key: "zero", title: "0 ₸ до подключения", state: "completed" }, { key: "bound", title: "Продукт привязан к абоненту", state: "pending" }, { key: "charges", title: "Начисления начаты", state: "pending" }] },
];
/** календарь абонента → WFM (14.12): открыл календарь · выбирает дату · выбрал время (проверка) · забронировано (время + исполнитель атомарно) · конфликт */
type Wf = { phase: "open" | "date" | "time" | "held" | "conflict"; date?: string; time?: string; until?: string; at: string };
const wfNote = (wf?: Wf | null) => !wf ? undefined : wf.phase === "open" ? "абонент открыл календарь" : wf.phase === "date" ? `выбирает время · ${wf.date ?? ""}` : wf.phase === "time" ? `проверка доступности · ${wf.date ?? ""} ${wf.time ?? ""}`
  : wf.phase === "conflict" ? "время заняли — предложены свободные" : `${wf.date ?? ""} ${wf.time ?? ""}`;
/** «OSS → Биллинг» → the lanes a message travels between; «→ абонент» goes to phone 1 */
const ROUTE = (who: string): [string, string] | null => {
  const k = (x: string) => (/^Абонент/i.test(x) ? "app" : /^CRM/i.test(x) ? "crm" : /^OSS/i.test(x) ? "oss" : /^WFM/i.test(x) ? "wfm" : /^Биллинг/i.test(x) ? "billing" : /^Оплата/i.test(x) ? "pay" : /абонент/i.test(x) ? "phone" : null);
  const [a, b] = who.split("→").map((x) => x.trim());
  const f = k(a ?? ""), t = b ? k(b) : null;
  return f ? [f, t ?? f] : null;
};
const hhmmss = (d = new Date()) => d.toTimeString().slice(0, 8);
const mmss = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
const otherHost = () => (location.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1");

/* ───── the visual queue (prompt 13.12 §5): the server moves as fast as it moves; the stand shows one step at a time ─────
 * dot highlight → a light pulse along the line → the line fills (1 s) → the next dot scales in with a drawn check → time and result.
 * A step that goes back (disconnection) fades out in reverse order. Many changes at once on first load are applied without a
 * show; «Повторить демонстрацию» starts from an empty plan and plays every step again — no request changes any record. */
/* ───── 15.12: a queue of its own for every lane ─────
 * Inside one lane the steps play one after another; different lanes play at the same time. A step that depends on another
 * system (OSS checks ТВ only after the house is chosen; charges start only after OSS confirmed the service) waits until that
 * step is shown done — only when that step really is done in the data, so nothing can lock. The queue changes the picture only:
 * the records, their real times and the journal are not touched. Timings: the line fills in 1.1 s, the dot pulses on arrival, the
 * check draws in 0.3 s, then 0.25 s of rest before the next step of the same lane. */
const RANK: Record<St, number> = { pending: 0, active: 1, failed: 2, completed: 3 };
const T_LINE = 1100, T_CHECK = 300, T_REST = 250, T_BACK = 650;
type Fx = { id: number; lane: string; step: string; kind: "fwd" | "back"; a: number; b: number; move: boolean; until: number };
type Beam = { id: number; from: string; to: string; label: string };
const reachOf = (ln: Lane) => Math.max(0, ...ln.steps.map((x, i) => (x.state !== "pending" ? i : 0))) / Math.max(1, ln.steps.length - 1);
const blankLane = (l: Lane): Lane => ({ ...l, steps: l.steps.map((x) => ({ ...x, state: "pending" as St })) });
const blank = (ls: Lane[]): Lane[] => ls.map((l) => (l.key === "app" ? l : blankLane(l)));
const alignLane = (cl: Lane | undefined, tl: Lane): Lane => ({ ...tl, steps: tl.steps.map((ts) => ({ ...ts, state: cl?.steps.find((x) => x.key === ts.key)?.state ?? "pending" })) });
/** a step moves forward only after these steps are shown — the order of the business process across systems */
// 14.12: «Время визита» и «Инсталлятор назначен» идут вместе с календарём абонента (до заказа); «Проверка интернета» — после SMS-подтверждения
const DEP_START: Record<string, string[]> = { "oss.sq": ["app.house"], "app.sq": ["oss.sq"], "oss.port": ["crm.order"], "wfm.inst": ["wfm.slot"],
  "billing.bound": ["crm.order"], "crm.notify": ["crm.order"], "oss.ont": ["wfm.site"], "oss.optic": ["wfm.mounted"], "wfm.sms": ["wfm.mounted"], "oss.inet": ["wfm.sms"],
  "pay.invoice": ["oss.inet"], "oss.profile": ["oss.inet"], "billing.charges": ["oss.svc"], "wfm.closed": ["oss.inet"] };
const DEP_DONE: Record<string, string[]> = { "oss.profile": ["pay.paidin"], "oss.svc": ["oss.profile"] };
/** who hands what to whom when a step moves (the exchanges of the architecture: TMF645, TMF716, TMF697, TMF637, TMF641, TMF681) */
const BEAM: Record<string, [string, string, string]> = {
  "app.house": ["app", "crm", "Выбор адреса"], "oss.sq": ["crm", "oss", "Проверка ТВ · TMF645"], "app.sq": ["oss", "app", "Результат ТВ"],
  "oss.port": ["crm", "oss", "Резервирование порта"], "wfm.inst": ["crm", "wfm", "Создание наряда"], "billing.bound": ["crm", "billing", "Привязка продукта"],
  "oss.inet": ["wfm", "oss", "SMS подтверждён → проверка"], "wfm.slot": ["app", "wfm", "Бронь времени · TMF646"], "pay.paidin": ["billing", "oss", "Подтверждение оплаты"], "billing.charges": ["oss", "billing", "Подтверждение активации"],
  "crm.notify": ["crm", "app", "Уведомление"],
};
type Pick = { lane: Lane; fx: Omit<Fx, "id" | "until"> | null; dur: number } | null;
function laneNext(cl: Lane, tl: Lane, ok: (lane: string, step: string, to: St) => boolean): Pick {
  // the sequence changed (disconnection replaces the connection): the old steps fade out one by one from the end, then the new ones play
  const orphans = cl.steps.map((x, i) => ({ x, i })).filter(({ x }) => x.state !== "pending" && !tl.steps.some((y) => y.key === x.key));
  if (orphans.length) {
    const o = orphans[orphans.length - 1], a = reachOf(cl);
    const lane = { ...cl, steps: cl.steps.map((x, i) => (i === o.i ? { ...x, state: "pending" as St } : x)) };
    return { lane, fx: { lane: cl.key, step: o.x.key, kind: "back", a, b: reachOf(lane), move: true }, dur: T_BACK };
  }
  // the target's steps, titles and notes with the states shown so far (a renamed step or a new note takes effect at once)
  const al = alignLane(cl, tl);
  const same = JSON.stringify(al) === JSON.stringify(cl);
  const diffs = al.steps.map((x, i) => ({ i, from: x.state, to: tl.steps[i].state })).filter((d) => d.from !== d.to);
  if (!diffs.length) return same ? null : { lane: al, fx: null, dur: 0 };
  const back = diffs.filter((d) => RANK[d.to] < RANK[d.from]);
  const fwd = diffs.find((d) => RANK[d.to] > RANK[d.from]);
  // forward, in reading order — a step whose other system is not shown yet holds the lane (steps of one lane never overtake each other)
  if (fwd && ok(tl.key, tl.steps[fwd.i].key, fwd.to)) {
    const a = reachOf(al);
    const lane = { ...al, steps: al.steps.map((x, i) => (i === fwd.i ? { ...x, state: fwd.to } : x)) };
    const b = reachOf(lane), move = b > a;
    return { lane, fx: { lane: tl.key, step: tl.steps[fwd.i].key, kind: "fwd", a, b, move }, dur: (move ? T_LINE : 0) + T_CHECK + T_REST };
  }
  if (back.length) {   // a retry (failed → active) or a step undone: from the end, calmly
    const d = back[back.length - 1], a = reachOf(al);
    const lane = { ...al, steps: al.steps.map((x, i) => (i === d.i ? { ...x, state: d.to } : x)) };
    return { lane, fx: { lane: tl.key, step: tl.steps[d.i].key, kind: "back", a, b: reachOf(lane), move: reachOf(lane) < a }, dur: T_BACK };
  }
  return same ? null : { lane: al, fx: null, dur: 0 };
}
function useShown(target: Lane[], key: string, replay: number, carry: boolean) {
  const [shown, setShown] = useState<Lane[]>(target);
  const [fxs, setFxs] = useState<Record<string, Fx>>({});
  const [beams, setBeams] = useState<Beam[]>([]);
  const tgt = useRef(target); tgt.current = target;
  const cur = useRef(shown); cur.current = shown;
  const fxr = useRef(fxs); fxr.current = fxs;
  const busy = useRef<Record<string, number>>({}), seq = useRef(0), since = useRef(Date.now()), live = useRef(false), beamed = useRef(new Set<string>());
  // a new account or a new demonstration: what already happened is shown at once — the queues, the light and the beams start empty
  // carry: the account was just created in phone 1 in this very session — the lanes keep what they show and play on to the order's steps
  const carryR = useRef(carry); carryR.current = carry;
  useEffect(() => {
    if (carryR.current && live.current) { since.current = Date.now(); return; }
    live.current = false; since.current = Date.now(); busy.current = {}; beamed.current = new Set(); setShown(tgt.current); setFxs({}); setBeams([]);
  }, [key]);
  // «Повторить демонстрацию»: the lines run back to the start (the line's own 1.1 s transition), then every lane plays again from its first step
  useEffect(() => {
    if (!replay) return;
    live.current = true; beamed.current = new Set(); setFxs({}); setBeams([]);
    setShown(blank(tgt.current));
    const t0 = Date.now() + T_LINE + 200; for (const l of tgt.current) busy.current[l.key] = t0;
  }, [replay]);
  useEffect(() => {
    const iv = setInterval(() => {
      const now = Date.now(), t = tgt.current;
      if (!live.current) {
        // first load (the account's records arrive within a moment): no show of old steps
        if (now - since.current < 2500) { if (JSON.stringify(t) !== JSON.stringify(cur.current)) setShown(t); return; }
        live.current = true;
      }
      let lanes = t.map((tl) => cur.current.find((x) => x.key === tl.key) ?? blankLane(tl));
      const stateOf = (ls: Lane[], ref: string) => { const [l, s] = ref.split("."); return ls.find((x) => x.key === l)?.steps.find((x) => x.key === s)?.state; };
      // a dependency holds a step only while it is done in the data and not yet on the screen — so nothing can lock
      const ok = (lane: string, step: string, to: St) => [...(DEP_START[`${lane}.${step}`] ?? []), ...(to === "completed" ? DEP_DONE[`${lane}.${step}`] ?? [] : [])]
        .every((ref) => stateOf(t, ref) !== "completed" || stateOf(lanes, ref) === "completed" || stateOf(t, ref) === undefined);
      let changed = false; const nfx = { ...fxr.current }; let fxChanged = false; const nb: Beam[] = [];
      for (const k of Object.keys(nfx)) if (nfx[k].until <= now) { delete nfx[k]; fxChanged = true; }
      lanes = lanes.map((cl, li) => {
        if ((busy.current[cl.key] ?? 0) > now) return cl;
        const r = laneNext(cl, t[li], ok);
        if (!r) return cl;
        changed = true;
        busy.current[cl.key] = now + r.dur;
        if (r.fx) {
          nfx[cl.key] = { ...r.fx, id: ++seq.current, until: now + r.dur }; fxChanged = true;
          const bk = `${r.fx.lane}.${r.fx.step}`, b = BEAM[bk];
          if (b && r.fx.kind === "fwd" && !beamed.current.has(bk)) { beamed.current.add(bk); nb.push({ id: ++seq.current, from: b[0], to: b[1], label: b[2] }); }
        }
        return r.lane;
      });
      if (changed) setShown(lanes);
      if (fxChanged) setFxs(nfx);
      if (nb.length) { setBeams((x) => [...x, ...nb]); setTimeout(() => setBeams((x) => x.filter((y) => !nb.some((z) => z.id === y.id))), 1500); }
    }, 100);
    return () => clearInterval(iv);
  }, []);
  return { shown, fxs, beams };
}
/** what a step means as a running process — for «СЕЙЧАС» when several systems work at once */
const PROC: Record<string, string> = {
  "crm.reg": "регистрация абонента", "crm.tariff": "выбор тарифа", "crm.order": "оформление заказа", "crm.notify": "уведомление абонента",
  "oss.sq": "проверка технической возможности", "oss.port": "резервирование порта", "oss.ont": "регистрация ONT", "oss.optic": "проверка оптического сигнала",
  "oss.profile": "активация тарифа", "oss.inet": "проверка доступа в интернет", "oss.svc": "активация услуги",
  "oss.qr": "регистрация ONT по QR", "oss.wifi": "настройка Wi-Fi",
  "wfm.slot": "подтверждение времени визита", "wfm.inst": "назначение инсталлятора", "wfm.go": "инсталлятор в пути", "wfm.site": "инсталлятор на месте", "wfm.mounted": "монтаж", "wfm.sms": "подтверждение монтажа SMS-кодом",
  "wfm.closed": "закрытие наряда", "pay.invoice": "выставление счёта", "pay.await": "ожидание оплаты", "pay.paidin": "приём оплаты",
  "billing.bound": "привязка продукта", "billing.charges": "запуск начислений",
  // отключение (обратный процесс)
  "crm.x-req": "заявка на отключение", "crm.x-chk": "проверки перед отключением", "crm.x-map": "обновление карты", "oss.x-stop": "остановка коммерческого доступа",
  "oss.x-ont": "перевод ONT", "oss.x-res": "освобождение ресурсов", "wfm.x-wo": "наряд на демонтаж", "wfm.x-off": "снятие ONT инсталлятором", "wfm.x-diag": "склад и диагностика ONT",
  "wfm.x-none": "без выезда", "pay.x-final": "итоговый расчёт", "billing.x-charge": "остановка начислений", "billing.x-unbind": "отвязка продукта",
};
const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "активный процесс" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "активных процесса" : "активных процессов");

/** the phones fit the screen height: 390 × 844 scaled down on a laptop, 1:1 on a big screen */
function usePhoneScale() {
  const calc = () => Math.min(1, Math.max(.55, (innerHeight - 150) / 868));
  const [k, setK] = useState(calc);
  useEffect(() => { const on = () => setK(calc()); addEventListener("resize", on); return () => removeEventListener("resize", on); }, []);
  return k;
}

function Phone({ n, role, who, src, frame, k, real }: { n: number; role: string; who?: { pre?: string; name: string } | null; src: string; frame: React.RefObject<HTMLIFrameElement | null>; k: number; real?: ReactNode }) {
  return <div className="ph">
    <div className="ph__cap"><span className="ph__n" translate="no">{n}</span><b>{role}</b>{who ? <span className="ph__who">{who.pre ? <><span>{who.pre}</span>: </> : null}<span translate="no">{who.name}</span></span> : <span className="ph__hint">приложение DALACOM</span>}</div>
    <div className="ph__box" style={{ width: 390 * k + 24, height: 844 * k + 24 }}>
      <div className="ph__in" style={{ transform: `scale(${k})` }}>{real ?? <iframe ref={frame} title={`Телефон ${n}: ${role}`} src={src} />}</div>
    </div>
  </div>;
}

/** one screen of the stand in the show with real phones: how to join, then the live screen */
function RealScreen({ side, x, app, onInvite, onUnlink }: { side: Side; x: Screen | undefined; app: string; onInvite: (phone: string) => Promise<any>; onUnlink: () => void }) {
  const [phone, setPhone] = useState(""), [err, setErr] = useState<string>(), [busy, setBusy] = useState(false);
  if (!x) return <div className="rl"><p className="rl__w">Готовим показ…</p></div>;
  if (x.linked) return <><Mirror frame={x.frame} scroll={x.scroll} tap={x.tap} title={side === "sub" ? "Экран телефона абонента" : "Экран телефона инсталлятора"} />
    {!x.online && <p className="rl__off" role="status">Телефон заблокирован или без связи. Ждём</p>}
    <button type="button" className="rl__x" onClick={onUnlink}>Отключить телефон</button></>;
  const send = async () => { setErr(undefined); setBusy(true); try { await onInvite(phone); } catch (e: any) { setErr(e?.message ?? "Не получилось"); } finally { setBusy(false); } };
  const v = x.invite;
  return <div className="rl">
    <h2>{side === "sub" ? "Телефон абонента" : "Телефон инсталлятора"}</h2>
    <p>Наведите камеру телефона на код и нажмите «Показать»</p>
    <QrSvg text={`${app}/app/?stand=${x.join}`} size={236} />
    <p className="rl__or"><span>или по номеру, если он уже вошёл в приложение</span></p>
    <form className="rl__f" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="off" placeholder="+7 700 000 00 00" aria-label="Номер телефона" />
      <button type="submit" disabled={busy || phone.replace(/\D/g, "").length < 10}>Запросить</button>
    </form>
    {err ? <p className="rl__e" role="alert">{err}</p>
      : v?.state === "wait" ? <p className="rl__c" role="status"><b translate="no">{v.code}</b><span>Запрос отправлен. Откройте приложение на телефоне: там появится это число, нажмите «Показать»</span></p>
      : v?.state === "no" ? <p className="rl__e" role="status">На телефоне отказались</p> : v?.state === "late" ? <p className="rl__e" role="status">Не ответили за 3 минуты. Запросите ещё раз</p> : null}
  </div>;
}

function Stand() {
  const l = useLang();
  const k = usePhoneScale();
  const left = useRef<HTMLIFrameElement>(null), right = useRef<HTMLIFrameElement>(null);
  const [nonce, setNonce] = useState(0);
  const [acc, setAcc] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const [jr, setJr] = useState<Record<string, Jr>>({});
  const [wf, setWf] = useState<Wf | null>(null);
  const [d, setD] = useState<Inside | null>(null);
  const [fails, setFails] = useState<boolean | null>(null);
  // панель ведущего — только там, где сервер её разрешает (DEMO_LOGINS не off); на рабочем сервере её нет (решение 23.12.2026)
  const [presenter, setPresenter] = useState(false);
  const [busy, setBusy] = useState(false);
  const [t0, setT0] = useState(() => Date.now());
  const [now, setNow] = useState(Date.now());
  const seen = useRef(new Map<string, string>());   // step → the moment it changed on this stand (hh:mm:ss)
  const src1 = useMemo(() => `/app/?intro=0&embed=1&lang=${lang()}&n=${nonce}`, [nonce]);
  // phone 2 opens on the sign-in screen (prompt §5, step 1): the presenter signs in as an installer there
  // 17.12: на своём субдомене второй телефон открывается с адреса CRM (настройка стенда STAND_PHONE2) — другой адрес, свой вход;
  // локально — прежний приём localhost ↔ 127.0.0.1
  const [phone2, setPhone2] = useState<string | null | undefined>(undefined);
  // the address real phones open: the setting STAND_APP, else my.<domain> next to stand.<domain>, else this address
  const [appUrl, setAppUrl] = useState(() => (/^stand\./.test(location.hostname) ? `${location.protocol}//${location.host.replace(/^stand\./, "my.")}` : location.origin));
  useEffect(() => { fetch("/stand-config.json").then((r) => (r.ok ? r.json() : {})).then((j: any) => { setPhone2(j?.phone2 ?? null); if (j?.app) setAppUrl(j.app); }).catch(() => setPhone2(null)); }, []);
  const src2 = useMemo(() => phone2 === undefined ? "about:blank"
    : `${phone2 ?? `${location.protocol}//${otherHost()}:${location.port}`}/app/?intro=0&embed=1&login=1&lang=${lang()}&n=${nonce}`, [nonce, phone2]);

  // phone 1 shares this origin: which account (or registered phone without a connection) it is signed in to
  useEffect(() => {
    const iv = setInterval(() => {
      if (showOn.current) { setNow(Date.now()); return; }          // real phones: the account comes from the linked phone
      try { const signed = localStorage.getItem("dalacom-app-token:sub") ? localStorage.getItem(KEY) : null; setAcc(signed ?? (localStorage.getItem("dalacom-app-token:sub") ? fresh.current : null)); setRegistered(!!localStorage.getItem(ME_KEY) || !!localStorage.getItem(KEY)); } catch { /* private mode */ }
      setNow(Date.now());
    }, 700);
    return () => clearInterval(iv);
  }, []);
  // a fresh order in phone 1: the app names its account at once (before «Перейти в личный кабинет» stores it)
  const fresh = useRef<string | null>(null);
  const showOn = useRef(false);
  const onApp = useCallback((e: { data: any }) => {
      if (e.data?.type === "dalacom:account") { fresh.current = String(e.data.account); setAcc(fresh.current); setJr((m) => ({ ...m, order: { step: "order", text: `Заявка оформлена · ${fresh.current}`, state: "completed", at: new Date().toISOString() } })); }
      // 14.12: календарь абонента → WFM: фазы брони времени (открыл, дата, время/проверка, забронировано, конфликт, снято)
      if (e.data?.type === "dalacom:wfm") {
        const ph = String(e.data.phase ?? "");
        if (ph === "released" || ph === "left") { setWf((w) => (w?.phase === "held" && ph === "left" ? w : null)); return; }
        if (["open", "date", "time", "held", "conflict"].includes(ph)) setWf((w) => ({ phase: ph as Wf["phase"], date: e.data.date ?? (ph === "open" ? undefined : w?.date), time: e.data.time ?? (ph === "date" || ph === "open" ? undefined : w?.time), until: e.data.until, at: new Date().toISOString() }));
        return;
      }
      if (e.data?.type === "dalacom:journey" && JOURNEY.some((j) => j.key === e.data.step)) {
        // 14.12: «wait» — абонент ушёл с экрана, не завершив шаг: шаг снова предстоящий (без галочки, линия до него не доходит)
        if (e.data.state === "wait") { setJr((m) => { if (m[e.data.step]?.state !== "active") return m; const nx = { ...m }; delete nx[e.data.step]; return nx; }); return; }
        // приложение говорит done / run / bad — на стенде это completed / active / failed
        const APP_ST: Record<string, St> = { done: "completed", run: "active", bad: "failed" };
        const x: Jr = { step: e.data.step, text: String(e.data.text ?? ""), state: APP_ST[e.data.state] ?? "completed", at: String(e.data.at ?? new Date().toISOString()), ...(Array.isArray(e.data.checks) ? { checks: e.data.checks as SqCheck[] } : {}) };
        setJr((m) => {
          const nx = { ...m, [x.step]: x };
          // a new house = a new way from there on: what came after it is not done any more
          if (x.step === "house") { for (const k of ["sq", "tariff", "slot", "phone", "order"]) delete nx[k]; setWf(null); }
          if (x.step === "open") return { open: x };
          return nx;
        });
      }
  }, []);
  useEffect(() => {
    const on = (e: MessageEvent) => { if (left.current && e.source === left.current.contentWindow) onApp(e); };
    addEventListener("message", on); return () => removeEventListener("message", on);
  }, [onApp]);
  /* the show with real phones */
  const wipe = () => { seen.current.clear(); fresh.current = null; setJr({}); setWf(null); setD(null); setAcc(null); setRegistered(false); setT0(Date.now()); };
  const show = useShow((events, first) => { if (first) wipe(); for (const data of events) onApp({ data }); });
  showOn.current = show.active;
  const sub = show.screens?.sub, inst = show.screens?.inst;
  const realAcc = sub?.linked ? sub.account : null;
  useEffect(() => { if (!show.active) return; if (realAcc) { setAcc(realAcc); setRegistered(true); } else if (!sub?.linked) setAcc(null); }, [show.active, realAcc, sub?.linked]);
  const toggleShow = () => { wipe(); setNonce((x) => x + 1); if (show.active) show.stop(); else show.start(); };
  // the language of the stand follows to phone 2 (another origin); phone 1 follows by itself (same origin, storage event)
  useEffect(() => { right.current?.contentWindow?.postMessage({ type: "dalacom:lang", lang: l }, "*"); }, [l]);
  useEffect(() => { api("GET", `${D}/app/demo/presenter`).then((x) => { setPresenter(true); setFails(!!x.failsFirst); }, () => { setPresenter(false); setFails(null); }); }, []);

  // the events of THIS account only, by id: a reconnect asks for ?after=<last id> — nothing is lost, nothing comes twice (§7)
  const [evs, setEvs] = useState<Ev[]>([]);
  const lastId = useRef(0);
  const [link, setLink] = useState<"on" | "lost">("on");
  useEffect(() => { lastId.current = 0; setEvs([]); }, [acc]);
  const pull = useCallback(() => {
    if (!acc) return;
    const forAcc = acc;
    (showOn.current ? show.get(`/events?after=${lastId.current}`) : api("GET", `${D}/app/accounts/${forAcc}/events?after=${lastId.current}`)).then((r: any) => {
      if (forAcc !== acc || r.accountId !== forAcc || !r.events?.length) return;
      setEvs((m) => { const seen = new Set(m.map((e) => e.id)); const add = (r.events as Ev[]).filter((e) => !seen.has(e.id)); if (!add.length) return m;
        lastId.current = Math.max(lastId.current, ...add.map((e) => e.id)); return [...m, ...add].sort((x, y) => x.id - y.id); });
    }, () => undefined);
  }, [acc, show.get]);
  const load = useCallback(() => { if (acc) { (showOn.current ? show.get("/inside") : api("GET", `${D}/app/accounts/${acc}/inside`)).then((x: any) => { if (x?.account === acc) setD(x); }, () => undefined); pull(); } else setD(null); }, [acc, pull, show.get]);
  useEffect(() => {
    load();
    const off = live(load, { wait: 120, onLink: (x) => setLink(x ? "on" : "lost") });   // reconnected: catch up from the last id
    const iv = setInterval(load, 1200);   // the attempts of a service test change by time, not by events
    return () => { off(); clearInterval(iv); };
  }, [load]);

  // заявка уже оформлена (стенд открыт заново) — шаги до неё абонент прошёл, линия не идёт поверх серых шагов
  const newWay = Object.keys(jr).some((k) => k !== "open" && k !== "order");
  const orderDone = jr.order ? jr.order.state === "completed" : !!acc && !newWay;
  const appLane: Lane = { key: "app", name: "Абонент", steps: JOURNEY.map((j) => ({ key: j.key, title: j.title, state: jr[j.key]?.state ?? (orderDone ? "completed" : "pending"), note: jr[j.key]?.text })) };
  const lanes = [appLane, ...(d?.lanes ?? PLAN(registered, jr.sq, wf))];
  const [replay, setReplay] = useState(0);
  const { shown, fxs, beams } = useShown(lanes, `${acc ?? ""}:${nonce}`, replay, !!acc && fresh.current === acc);
  for (const ln of lanes) for (const s of ln.steps) { const key = `${acc}:${ln.key}:${s.key}:${s.state}`; if (s.state !== "pending" && !seen.current.has(key)) seen.current.set(key, hhmmss()); }
  // the subscriber's steps carry their own moment (from the phone); the systems' steps — the moment the stand saw them change
  const stamp = (ln: string, s: Step) => (ln === "app" ? (jr[s.key] && s.state !== "pending" ? hhmmss(new Date(jr[s.key].at)) : undefined) : seen.current.get(`${acc}:${ln}:${s.key}:${s.state}`));
  const total = shown.reduce((a, x) => a + x.steps.length, 0), done = shown.reduce((a, x) => a + x.steps.filter((s) => s.state === "completed").length, 0);

  const restart = async () => {
    setBusy(true);
    try {
      await api("POST", `${D}/app/demo/presenter`, { restart: true });
      try { for (const x of Object.keys(localStorage)) if (x.startsWith("dalacom-") && x !== "dalacom-lang") localStorage.removeItem(x); } catch { /* private mode */ }
      right.current?.contentWindow?.postMessage({ type: "dalacom:reset", lang: lang() }, "*");
      seen.current.clear(); fresh.current = null; setJr({}); setWf(null); setD(null); setAcc(null); setT0(Date.now()); setNonce((x) => x + 1);
    } finally { setBusy(false); }
  };
  // «Новая демонстрация»: only the picture starts over — phones signed out, the centre empty; no record is deleted or created
  const fresh2 = () => {
    try { for (const x of Object.keys(localStorage)) if (x.startsWith("dalacom-") && x !== "dalacom-lang") localStorage.removeItem(x); } catch { /* private mode */ }
    right.current?.contentWindow?.postMessage({ type: "dalacom:reset", lang: lang() }, "*");
    seen.current.clear(); fresh.current = null; setJr({}); setWf(null); setD(null); setAcc(null); setT0(Date.now()); setNonce((x) => x + 1);
  };
  const setF = (on: boolean) => api("POST", `${D}/app/demo/presenter`, { failsFirst: on }).then((x) => setF2(!!x.failsFirst), () => undefined);
  const setF2 = setFails;

  return <div className="st">
    <header className="st__top">
      <div className="st__brand"><Wordmark className="st__wm" /><span className="st__div" aria-hidden="true" /><span className="st__tt"><span>Демо-стенд</span> <span translate="no">· с. Маншук</span></span></div>
      {presenter ? <div className="st__pp" role="group" aria-label="Панель ведущего">
        <span className="st__ppt">Панель ведущего</span>
        <LangSwitch />
        {fails !== null && <label className="sw"><input type="checkbox" checked={fails} onChange={(e) => setF(e.target.checked)} /><i aria-hidden="true" /><span>Проверка не пройдёт</span></label>}
        <button type="button" className="st__re st__re--soft" disabled={!d} onClick={() => setReplay((x) => x + 1)} title="Проиграть шаги этого заказа ещё раз — без новых операций в биллинге и сети"><Icon name="play" />Повторить демонстрацию</button>
        <button type="button" className="st__re st__re--soft" onClick={fresh2} title="Очистить экран стенда — данные систем не удаляются"><Icon name="plus" />Новая демонстрация</button>
        <button type="button" className="st__re" disabled={busy} onClick={restart} title="Пересоздать демо-данные стенда"><Icon name="reset" />{busy ? "Сбрасываем…" : "Сбросить демо-данные"}</button>
      </div> : <div className="st__pp st__pp--lang"><LangSwitch /></div>}
      <button type="button" className={`st__re st__re--soft st__real${show.active ? " is-on" : ""}`} aria-pressed={show.active} onClick={toggleShow}><Icon name="phone" />{show.active ? "Закончить показ" : "Настоящие телефоны"}</button>
      <div className="st__live"><i aria-hidden="true" /><span>в эфире</span><b translate="no">{mmss(now - t0)}</b></div>
    </header>
    {show.err && <p className="st__err" role="alert">{show.err}</p>}
    <main className="st__grid">
      <Phone n={1} role="Абонент" who={d?.customer ? { name: d.customer } : null} src={src1} frame={left} k={k}
        real={show.active ? <RealScreen side="sub" x={sub} app={appUrl} onInvite={(p) => show.invite("sub", p)} onUnlink={() => show.unlink("sub")} /> : undefined} />
      <Centre wf={wf} d={d} lanes={shown} fxs={fxs} beams={beams} evs={evs} replay={replay} link={link} jr={jr} stamp={stamp} done={done} total={total} registered={registered} />
      <Phone n={2} role="Инсталлятор" who={d?.installer ? { pre: "назначен", name: d.installer } : inst?.linked && inst.who ? { name: inst.who } : null} src={src2} frame={right} k={k}
        real={show.active ? <RealScreen side="inst" x={inst} app={appUrl} onInvite={(p) => show.invite("inst", p)} onUnlink={() => show.unlink("inst")} /> : undefined} />
    </main>
  </div>;
}

/** под дорожкой WFM — выбранные дата и время визита: до заказа из брони календаря, после — из визита заказа (TMF646) */
const visitLine = (d: Inside | null, wf: Wf | null) => {
  const slot = d?.lanes?.find((l) => l.key === "wfm")?.steps.find((x) => x.key === "slot");
  if (d && slot?.note) return `Визит: ${slot.note}`;
  if (!wf || wf.phase === "open") return null;
  if (wf.phase === "conflict") return `Время ${wf.date ?? ""} ${wf.time ?? ""} заняли — абоненту предложены свободные интервалы`;
  return `Визит: ${wf.date ?? ""}${wf.time ? `, ${wf.time}` : ""}${wf.phase === "held" ? ` · бронь${wf.until ? ` до ${wf.until}` : ""}` : wf.phase === "time" ? " · проверяем доступность" : ""}`;
};
/** «Что происходит внутри»: the moment («Сейчас»), four lanes with their steps, the message travelling between systems, the log */
function Centre({ wf, d, lanes, fxs, beams, evs, replay, link, jr, stamp, done, total, registered }: { wf: Wf | null; d: Inside | null; lanes: Lane[]; fxs: Record<string, Fx>; beams: Beam[]; evs: Ev[]; replay: number; link: "on" | "lost"; jr: Record<string, Jr>; stamp: (ln: string, s: Step) => string | undefined; done: number; total: number; registered: boolean }) {
  // replay: the journal lines come back one by one (300 ms each), the times stay the real ones
  const [cut, setCut] = useState<number | null>(null);
  useEffect(() => {
    if (!replay) return;
    let k = 0; setCut(0);
    const iv = setInterval(() => { k++; if (k >= evs.length) { clearInterval(iv); setCut(null); } else setCut(k); }, 650);
    return () => clearInterval(iv);
  }, [replay]);
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const last = useRef<number | null>(null);
  // the journal: the subscriber's steps in the app (local) + the records of the systems (server), newest first
  const log = useMemo(() => {
    const mine = Object.values(jr).map((j, i) => ({ id: 1e9 + Date.parse(j.at) % 1e8 + i, time: hhmmss(new Date(j.at)), at: j.at, who: j.state === "active" ? "Абонент" : JWHO[j.step] ?? "Абонент", text: j.state === "active" ? `Абонент ${j.text}` : j.text, app: true }));
    const src = (evs.length ? evs : (d?.log ?? []).slice().reverse());
    const sys = (cut === null ? src : src.slice(0, cut)).map((e) => ({ ...e, app: false }));
    return [...mine, ...sys].sort((a, b) => (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0));
  }, [jr, d?.log, evs, cut]);
  // a new line of the journal lights up for a moment (the beams between systems come from the lane queues, not from the log)
  useEffect(() => {
    if (!log.length) { last.current = null; return; }
    const top = Date.parse(log[0].at ?? "") || 0;
    if (last.current === null) { last.current = top; return; }
    const news = log.filter((e) => (Date.parse(e.at ?? "") || 0) > last.current!).slice(0, 4);
    last.current = Math.max(last.current, top);
    if (!news.length) return;
    setFresh(new Set(news.map((e) => e.id)));
    const t = setTimeout(() => setFresh(new Set()), 1900);
    return () => clearTimeout(t);
  }, [log[0]?.id, log[0]?.at]);

  // «СЕЙЧАС» (15.12): every process running at this moment — the subscriber's current screen, the steps in progress and the steps a lane
  // is playing right now; several at once are shown together. Nothing running — the last event of the journal.
  const runApp = Object.values(jr).filter((j) => j.state === "active").sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const procs: { lane: string; who: string; text: string; bad?: boolean }[] = [];
  if (runApp) procs.push({ lane: "app", who: "Абонент", text: runApp.text });
  for (const l of lanes) {
    if (l.key === "app") continue;
    const run = l.steps.find((x) => x.state === "active"), bad = l.steps.find((x) => x.state === "failed"), f = fxs[l.key];
    const play = f && f.kind === "fwd" ? l.steps.find((x) => x.key === f.step) : undefined;
    const st = bad ?? run ?? play;
    if (st) procs.push({ lane: l.key, who: l.name, text: bad ? `${st.title}: не пройдено` : PROC[`${l.key}.${st.key}`] ?? st.title, bad: !!bad });
  }
  const lastEv = log[0];
  const one1 = procs.length === 1 ? procs[0] : null;
  const now = one1 ? { id: -1, who: one1.who, text: one1.lane === "app" ? one1.text : `${one1.text[0].toUpperCase()}${one1.text.slice(1)}`, time: hhmmss(), at: runApp && one1.lane === "app" ? runApp.at : new Date().toISOString() } : !procs.length ? lastEv : null;
  const nowLane = procs.length > 1 ? "multi" : one1 ? (one1.bad ? "bad" : one1.lane) : now ? ROUTE(now.who)?.[0] ?? "crm" : null;
  const procKey = procs.map((x) => `${x.lane}:${x.text}`).join("|");
  const yOf = (k: string) => { const b = box.current?.getBoundingClientRect(), r = rows.current.get(k)?.getBoundingClientRect(); return r && b ? r.top - b.top + r.height / 2 : null; };
  const sq = jr.sq;
  const ossSq = lanes.find((l) => l.key === "oss")?.steps.find((x) => x.key === "sq")?.state;
  const showSq = !!sq?.checks?.length && !d;
  const t = d?.test;
  return <section className="cz" aria-label="Что происходит внутри">
    <div className="cz__h">
      <div><h1>Что происходит внутри</h1><p>Живые данные систем DALACOM по стандартам TM Forum — без «Далее», всё от нажатий в телефонах</p></div>
      <div className="cz__prog" aria-label={`Готово шагов: ${done} из ${total}`}><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.5" /><circle cx="18" cy="18" r="15.5" className="on" style={{ strokeDasharray: `${(done / Math.max(1, total)) * 97.4} 97.4` }} /></svg><b translate="no">{done}/{total}</b><span>шагов</span></div>
    </div>

    <div className={`cz__who ${d ? "" : "cz__who--idle"}`}>
      {d ? <><span className="cz__chip"><Icon name="user" /><b translate="no">{d.customer ?? "Абонент"}</b></span>
        {d.address && <span className="cz__chip"><Icon name="pin" /><span translate="no">{d.address.replace(/^с\.\s*Маншук,\s*/, "")}</span></span>}
        {d.tariff && <span className="cz__chip"><Icon name="wifi" /><span translate="no">{d.tariff}</span></span>}
        <span className="cz__chip cz__chip--k"><span translate="no">{d.account}</span></span>
        <span className="cz__chip cz__chip--k">{d.self ? "без выезда — модем уже дома" : "с монтажом"}</span></>
        : <span className="cz__idle">{Object.keys(jr).length > 1 ? "Абонент в приложении — следим за каждым шагом" : registered ? "Абонент зарегистрирован — ждём заявку на подключение" : "Ждём первое нажатие в телефоне абонента"}</span>}
    </div>

    <div className={`cz__now cz__now--${nowLane ?? "idle"}`} aria-live="polite">
      <span className="cz__nowk">Сейчас</span>
      {procs.length > 1 ? <div className="cz__many" key={procKey}><b>{procs.length} {plural(procs.length)}</b>
          <span className="cz__pl">{procs.map((x) => <span key={x.lane} className={`cz__pi cz__pi--${x.lane}${x.bad ? " cz__pi--bad" : ""}`}><i aria-hidden="true" /><b translate="no">{x.who}</b> — {x.text}</span>)}</span></div>
        : now ? <p key={`${now.who}:${now.text}`}><b>{now.who}</b>{now.text}</p> : <p><b>DALACOM</b>{d ? "Заявка принята — системы начинают работу" : "Откройте приложение в телефоне 1"}</p>}
      {now && procs.length <= 1 && <time translate="no">{clockOf(now)}</time>}
    </div>

    <div className="cz__lanes" ref={box}>
      {lanes.map((ln) => {
        const n = ln.steps.length, k = ln.steps.filter((s) => s.state === "completed").length;
        const reach = Math.max(-1, ...ln.steps.map((s, i) => (s.state !== "pending" ? i : -1)));
        const fx = fxs[ln.key];
        const active = ln.steps.some((s) => s.state === "active") || !!fx || procs.some((x) => x.lane === ln.key);
        return <div key={ln.key} className={`ln ln--${ln.key} ${active ? "ln--act" : ""}`} ref={(el) => { if (el) rows.current.set(ln.key, el); }}>
          {ln.key !== "app" && <div className="ln__h"><span className="ln__ic"><Icon name={LANE[ln.key]?.icon ?? "dash"} /></span><><span><b translate="no">{ln.name}</b><small>{LANE[ln.key]?.role}</small></span><em translate="no">{k}/{n}</em></></div>}
          <ol className={`ln__s${n >= 7 ? " ln__s--dense" : ""}`} lang="ru" style={{ ["--n" as any]: n, ["--reach" as any]: reach < 0 ? 0 : reach / Math.max(1, n - 1) }}>
            {fx && fx.move && <i key={fx.id} className={`ln__pulse ln__pulse--${fx.kind}`} style={{ ["--a" as any]: fx.a, ["--b" as any]: fx.b }} aria-hidden="true" />}
            {ln.steps.map((s) => <li key={s.key} className={`sp sp--${s.state}${s.pulse ? " sp--pick" : ""}${fx && fx.step === s.key ? (fx.kind === "back" ? " sp--undo" : fx.move ? " sp--now" : " sp--here") : ""}`} title={s.note ?? undefined}>
              <span className="sp__d">{s.state === "completed" ? <Icon name="check" /> : s.state === "failed" ? <Icon name="warn" /> : <Icon name={(ln.key === "app" ? JOURNEY.find((j) => j.key === s.key)?.icon : STEP_ICON[s.key]) ?? "dash"} />}</span>
              <span className="sp__t">{s.title}</span>
              {ln.key === "app" && s.note && s.state !== "active" && ["house", "sq", "tariff", "slot", "order"].includes(s.key) ? <span className="sp__n" translate="no">{s.note.replace(/^(Выбрал дом|Тариф|Визит): /, "")}</span> : null}
              {ln.key !== "app" && s.note && (s.state !== "pending" || s.key === "profile") && s.key !== "zero" ? <span className="sp__n" translate="no">{s.note}</span> : null}
              <span className="sp__m" translate="no">{ln.key === "app" ? JOURNEY.find((j) => j.key === s.key)?.api : API[s.key] ?? ""}{stamp(ln.key, s) ? ` · ${stamp(ln.key, s)}` : ""}</span>
            </li>)}
          </ol>
          {ln.key === "wfm" && (() => { const v = visitLine(d, wf); return v ? <p className="ln__visit" translate="no"><Icon name="calendar" />{v}</p> : null; })()}
        </div>;
      })}
      {beams.map((b) => { const y0 = yOf(b.from), y1 = yOf(b.to); return y0 == null || y1 == null ? null
        : <span key={b.id} className={`beam beam--${b.from}`} style={{ ["--y0" as any]: `${y0}px`, ["--y1" as any]: `${y1}px` }} aria-hidden="true"><i /><em>{b.label}</em></span>; })}
    </div>

    {showSq && <div className={`cz__test cz__sq cz__test--${ossSq === "failed" ? "failed" : ossSq === "completed" ? "passed" : "running"}`} aria-live="polite">
      <span className="cz__tk">{ossSq === "failed" ? <i className="cz__dot" aria-hidden="true" /> : <Icon name="net" />}<span>{ossSq === "completed" ? "OSS — техническая возможность подтверждена" : ossSq === "failed" ? "OSS — техническая возможность не подтверждена" : "OSS проверяет техническую возможность"}</span><span translate="no"> · TMF645</span></span>
      <ul className="cz__sqc">{(ossSq === "pending" ? [] : sq!.checks!).map((c, i) => <li key={c.k} className={`sqc sqc--${c.s}`} style={{ ["--i" as any]: i }}><i aria-hidden="true" /><span>{c.k}</span><b translate="no">{c.v}</b></li>)}</ul>
      <span className="cz__td">Ответ TMF645 — по сетевым ресурсам техучёта, которые приходят в биллинг через шину; состояние оборудования в него пока не входит. Порт по выбору дома не резервируется — только при оформлении заказа.</span>
    </div>}
    {t && <div className={`cz__test cz__test--${t.state}`} aria-live="polite">
      <span className="cz__tk">{t.state === "failed" ? <i className="cz__dot" aria-hidden="true" /> : <Icon name="gauge" />}<span>{t.state === "failed" ? "OSS — Проверка связи не пройдена" : t.state === "running" ? "OSS проверяет связь" : "OSS — проверка связи пройдена"}</span><span translate="no"> · TMF653</span></span>
      <span className="cz__att" aria-label="Попытки">{Array.from({ length: t.max ?? 3 }, (_, i) => {
        const n = i + 1, a = t.attempts ?? 0;
        const st = t.state === "passed" ? (n < a ? "bad" : n === a ? "done" : "skip") : t.state === "failed" ? (n <= a ? "bad" : "skip") : n < a ? "bad" : n === a ? "run" : "wait";
        return <i key={n} className={`att att--${st}`} translate="no">{n}/{t.max ?? 3}</i>;
      })}</span>
      <span className="cz__tt">{t.state === "passed" ? "Услуга работает — инсталлятору можно уходить" : t.state === "failed" ? (t.diagnosis?.broken ?? t.title) : t.title}{(t as any).generated ? <i className="cz__sim">симулятор</i> : null}</span>
      {t.state === "failed" && t.diagnosis && <span className="cz__td"><span>Причина</span>: <span>{t.diagnosis.cause}</span> · <span>Что проверить</span>: <span>{t.diagnosis.check}</span></span>}
    </div>}

    <div className="cz__log">
      <h2><span>Журнал событий</span> <span translate="no">{log.length ? `· ${log.length}` : ""}</span>
        {link === "lost" && <em className="cz__lost">связь потеряна — догоним события после переподключения</em>}</h2>
      {log.length ? <><div className="cz__lh" aria-hidden="true"><span>Время</span><span>Система</span><span>Действие</span></div>
        <ul>{log.map((e: any) => { const r = ROUTE(e.who); return <li key={e.id} className={`${fresh.has(e.id) ? "new" : ""}${e.result && e.result !== "ok" ? ` is-${e.result}` : ""}`}>
        <time translate="no">{clockOf(e)}</time><b className={`tag tag--${r?.[0] ?? "crm"}`}>{e.who}</b><span>{e.result === "retry" ? <i className="cz__x">повтор</i> : e.result === "error" ? <i className="cz__x">ошибка</i> : null}{e.simulated ? <i className="cz__sim">симулятор</i> : null}{e.text}</span></li>; })}</ul></>
        : <p className="cz__empty">События появятся здесь с первого нажатия в телефоне абонента.</p>}
    </div>
  </section>;
}

startI18n();
createRoot(document.getElementById("root")!).render(<StrictMode><Stand /></StrictMode>);
