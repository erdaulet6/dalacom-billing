/**
 * Outages for people who are only connecting (the user, 25.12.2026: «при аварии уведомить абонента, пока он подключается, заранее»).
 * OSS names the affected services of an outage (TMF656 affectedService) — a subscriber whose line is not on yet has none, so the
 * event alone never reaches them. Here billing reads the open problems with the addresses behind the failed element
 * (TMF656 affectedLocation) and matches them with:
 *   - the address a visitor is choosing now — the app says it before the order (GET /app/addresses/:id/outage);
 *   - accounts with an order on the way — a TMF681 message at once, and another one when the line is back.
 * It also closes an outage whose «restored» event names nobody (the line went live in the middle of it): no banner stays for ever.
 */
import { OSS } from "../config.ts";
import { all, one, tx } from "../db.ts";
import { repo } from "../engine/repo.ts";
import { charOf, productsOf } from "./accounts.ts";
import { C, journal } from "./common.ts";
import { entranceOf, mduList } from "./coverage.ts";
import { notify } from "./notify.ts";

/** 15.12 (задание пользователя): тексты без технических обозначений (OLT, PON, ONT, порты, коды); время восстановления — только подтверждённое OSS */
export const OUTAGE_TEXT = {
  outage: "По вашему адресу возникли перебои с интернетом. Специалисты уже работают над восстановлением связи.",
  outage_over: "Интернет восстановлен. Спасибо за ожидание. Если интернет не работает — сообщите нам в приложении.",
};
/** the same news for a subscriber whose internet is not on yet: nothing to «restore», the order stays */
export const CONNECTING_TEXT = {
  outage: "По вашему адресу сейчас авария на линии, специалисты уже работают. Ваша заявка в силе, но подключение может задержаться. Сообщим, когда связь восстановят.",
  outage_over: "Авария по вашему адресу устранена. Подключение продолжается по вашей заявке.",
};
/** before the order: the visitor has only chosen a house */
const CHOOSING_TEXT = "По этому адресу сейчас авария на линии, специалисты уже работают. Заявку можно оформить, но подключение может задержаться.";

export const etaText = (iso?: string | null) => { if (!iso) return ""; const d = new Date(iso); if (!Number.isFinite(d.getTime())) return "";
  const t = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Almaty", hour: "2-digit", minute: "2-digit", day: "numeric", month: "long" }).format(d); return ` Ориентировочное время восстановления — ${t}.`; };

type Open = { id: string; since: string | null; eta: string | null; places: Set<string> };
let open: Open[] = [];
let readAt = 0;
/** an answer older than this says nothing about now: OSS is down, the app shows no banner rather than an old one */
const FRESH_MS = 120_000;

const livesOf = (acc: string) => productsOf(acc).filter((p: any) => !["terminated", "cancelled"].includes(p.status));
/** an order on the way: there are services and none of them has started yet */
export const connecting = (acc: string) => { const l = livesOf(acc); return l.length > 0 && l.every((p: any) => !p.startDate); };

/** a block whose entrances are separate addresses in OSS: the entrance of the flat, or every entrance while the flat is unknown */
function techIds(addressId: string, flat?: unknown): string[] {
  const m = mduList().find((x) => x.id === addressId && x.techAddressPerEntrance);
  if (!m) return [addressId];
  const e = flat ? entranceOf(m, String(flat)) : null;
  return e ? [`${addressId}-${e}`] : Array.from({ length: m.entrances ?? 1 }, (_, i) => `${addressId}-${i + 1}`);
}
const covering = (addressId: string, flat?: unknown) => { const ids = techIds(addressId, flat); return open.find((o) => ids.some((id) => o.places.has(id))); };
const ofAccount = (acc: string) => { for (const p of livesOf(acc) as any[]) for (const pl of p.place ?? []) { const o = covering(String(pl.id), charOf(p, "flat")); if (o) return o; } return undefined; };

/** the last outage news of an account; the dedup key is «outage:<problem>:<kind>:<eta>:<account>» */
const lastNews = (acc: string) => one<any>("SELECT kind, created, dedup_key FROM notification WHERE account_id=? AND kind IN ('outage','outage_over') ORDER BY created DESC, rowid DESC LIMIT 1", acc);
const problemOf = (key: string) => String(key).split(":")[1] ?? "";
export const newsKey = (problem: string, kind: string, eta: string | null, acc: string) => `outage:${problem}:${kind}:${eta ?? ""}:${acc}`;

/** the address chosen in the app, before any order */
export function outageAtAddress(addressId: string, flat?: string) {
  const o = Date.now() - readAt < FRESH_MS ? covering(addressId, flat) : undefined;
  return o ? { active: true, since: o.since, eta: o.eta, text: CHOOSING_TEXT } : { active: false };
}
/** the banner of an account: by the last message it got */
export function outageOfAccount(acc: string) {
  const last = lastNews(acc);
  if (last?.kind !== "outage" || !livesOf(acc).length) return { active: false };
  const wait = connecting(acc), o = open.find((x) => x.id === problemOf(last.dedup_key));
  // the start is OSS's own: the message carries the billing clock, which may be simulated
  return { active: true, connecting: wait, since: o?.since ?? last.created, eta: o?.eta ?? null, text: (wait ? CONNECTING_TEXT : OUTAGE_TEXT).outage };
}

let busy = false, missed = new Set<string>();
/** read the open problems of OSS and bring the messages in line with them */
export async function refreshOutages() {
  if (busy) return;
  busy = true;
  try {
    const r = await fetch(`${OSS.techUrl}/tmf-api/serviceProblemManagement/v5/serviceProblem?status=acknowledged,inProgress,held,pending`,
      { headers: { Authorization: `Bearer ${OSS.techToken}` }, signal: AbortSignal.timeout(4000) });
    const list: any = r.ok ? await r.json() : null;
    if (!Array.isArray(list)) return;
    open = list.map((p: any) => ({ id: String(p.id), since: p.creationDate ?? null,
      eta: (p.characteristic ?? []).find((c: any) => c.name === "estimatedRestoration")?.value || null,
      places: new Set<string>((p.affectedLocation ?? []).map((l: any) => l?.id).filter(Boolean).map(String)) }));
    readAt = Date.now();
    await reconcile();
  } catch { /* OSS is not answering: the next round */ } finally { busy = false; }
}

async function reconcile() {
  const told = all<any>(`SELECT account_id, dedup_key FROM notification n WHERE kind='outage' AND account_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM notification x WHERE x.account_id=n.account_id AND x.kind IN ('outage','outage_over') AND x.rowid>n.rowid)`);
  const hit = open.some((o) => o.places.size);
  if (!told.length && !hit) { missed = new Set(); return; }
  const waiting = hit ? [...new Set<string>(repo.list(C.product[0], C.product[1], (p: any) => !p.startDate && !["terminated", "cancelled"].includes(p.status) && !!p.billingAccount?.id)
    .map((p: any) => String(p.billingAccount.id)))].filter(connecting) : [];
  /** a message already sent for the same problem (it was reopened) must not swallow the new one */
  const again = (key: string) => { const n = one<any>("SELECT COUNT(*) n FROM notification WHERE dedup_key=? OR substr(dedup_key,1,?)=?", key, key.length + 1, `${key}#`)?.n ?? 0; return n ? `${key}#${n}` : key; };
  const out: [string, "outage" | "outage_over", string, string][] = [];
  for (const acc of waiting) {
    const o = ofAccount(acc);
    if (!o) continue;
    const key = newsKey(o.id, "outage", o.eta, acc), last = lastNews(acc);
    if (last?.kind === "outage" && (last.dedup_key === key || String(last.dedup_key).startsWith(`${key}#`))) continue;
    out.push([acc, "outage", again(key), CONNECTING_TEXT.outage + etaText(o.eta)]);
  }
  const now = new Set<string>();
  for (const t of told) {
    const id = problemOf(t.dedup_key);
    if (open.some((o) => o.id === id) || !livesOf(t.account_id).length || ofAccount(t.account_id)) continue;
    // twice in a row: the event of a new problem may have come after the list was read
    if (!missed.has(t.account_id)) { now.add(t.account_id); continue; }
    out.push([t.account_id, "outage_over", again(newsKey(id, "outage_over", null, t.account_id)), (connecting(t.account_id) ? CONNECTING_TEXT : OUTAGE_TEXT).outage_over]);
  }
  missed = now;
  if (!out.length) return;
  await tx(() => {
    for (const [acc, kind, key, text] of out) notify(acc, kind, key, text, { priority: kind === "outage" ? "high" : "normal" });
    for (const kind of ["outage", "outage_over"] as const) { const n = out.filter((x) => x[1] === kind).length;
      if (n) journal(null, "SERVICE_PROBLEM", kind === "outage" ? `TMF656: об аварии сообщено абонентам, которые ещё подключаются — лицевых счетов ${n}` : `TMF656: сообщено о восстановлении связи — лицевых счетов ${n}`); }
  });
}
