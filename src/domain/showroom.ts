/**
 * The demo stand with REAL phones (the user, 25.12.2026): a subscriber and an installer hold their own phones, the stand shows both
 * screens and «Что происходит внутри» live. A phone appears on the stand only after its owner agreed ON THE PHONE:
 *  - by the QR code of the stand (/app/?stand=<token>) — also before the sign-in, so the whole way is seen from the first tap;
 *  - by the number typed on the stand: the app signed in with that number asks «Показать экран на стенде?» with the same check code.
 * What travels is the picture of the app (its markup without scripts; passwords and codes are masked on the phone), not a right to act:
 * the stand cannot press anything. The centre column reads the account only while the phone that owns it is linked.
 * Nothing is stored: it all lives in the memory of the portal and is gone in a few hours or after a restart.
 */
import { randomBytes, randomInt } from "node:crypto";
import { TmfError } from "../engine/repo.ts";
import { appSessionByToken, phoneDigits, type AppSession } from "../appAuth.ts";
import { accountsOfIdentity } from "./identity.ts";
import { installerView } from "./parties.ts";

export type Side = "sub" | "inst";
const SIDES: Side[] = ["sub", "inst"];
type Frame = { html: string; cls: string; lang: string; w: number; h: number };
type Slot = { push: string; seq: number; frameSeq: number; frame: Frame | null; scroll: number; tap: any; events: { seq: number; data: any }[]; account: string | null; who: string | null; at: number };
type Invite = { id: string; side: Side; phone: string; code: string; expires: number; state: "wait" | "no" };
type Session = { id: string; key: string; touched: number; join: Record<Side, string>; slots: Partial<Record<Side, Slot>>; invites: Partial<Record<Side, Invite>> };

const TTL = 4 * 3600_000, MAX = 30, MAX_HTML = 1_500_000, INVITE_MS = 180_000;
const sessions = new Map<string, Session>();
const secret = () => randomBytes(18).toString("base64url");
const no = (status: number, text: string, code: string) => new TmfError(status, text, status === 404 ? "Not Found" : status === 429 ? "Too Many Requests" : "Conflict", code);

const hits = new Map<string, number[]>();
function limit(key: string, n: number, ms: number) {
  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const a = (hits.get(key) ?? []).filter((t) => now - t < ms);
  if (a.length >= n) throw no(429, "Слишком часто. Попробуйте через несколько минут", "TOO_MANY");
  a.push(now); hits.set(key, a);
}
function sweep() { const now = Date.now(); for (const [id, s] of sessions) if (now - s.touched > TTL) sessions.delete(id); }

export function openShow(client: string) {
  sweep(); limit(`open:${client}`, 60, 600_000);
  if (sessions.size >= MAX) { const old = [...sessions.values()].sort((a, b) => a.touched - b.touched)[0]; sessions.delete(old.id); }
  const s: Session = { id: secret(), key: secret(), touched: Date.now(), join: { sub: secret(), inst: secret() }, slots: {}, invites: {} };
  sessions.set(s.id, s);
  return { id: s.id, key: s.key, join: s.join };
}
/** the stand itself: knows the id and the key */
function mine(id: string, key: string): Session {
  const s = sessions.get(id);
  if (!s || s.key !== key) throw no(404, "Показ завершён", "SHOW_NOT_FOUND");
  s.touched = Date.now();
  return s;
}
const sideOf = (x: unknown): Side => { if (!SIDES.includes(x as Side)) throw new TmfError(400, "side: sub | inst", "Bad Request", "INVALID_SIDE"); return x as Side; };

function link(s: Session, side: Side) {
  if (s.slots[side]) throw no(409, "К этому экрану стенда уже подключён телефон", "SCREEN_BUSY");
  s.join[side] = secret();               // a QR code works once
  delete s.invites[side];
  s.slots[side] = { push: secret(), seq: 0, frameSeq: 0, frame: null, scroll: 0, tap: null, events: [], account: null, who: null, at: Date.now() };
  return { side, push: s.slots[side]!.push };
}
export function joinShow(token: string, client: string) {
  limit(`join:${client}`, 40, 600_000);
  for (const s of sessions.values()) for (const side of SIDES) if (token && s.join[side] === token) return link(s, side);
  throw no(404, "Этот QR уже использован или показ завершён. Отсканируйте новый на стенде", "SHOW_NOT_FOUND");
}

/** the number typed on the stand: the answer never tells whether such a subscriber exists */
export function inviteShow(id: string, key: string, sideRaw: unknown, phoneRaw: unknown) {
  const s = mine(id, key), side = sideOf(sideRaw), phone = phoneDigits(phoneRaw);
  if (phone.length !== 10) throw new TmfError(400, "Введите номер полностью: +7 и 10 цифр", "Bad Request", "INVALID_PHONE");
  if (s.slots[side]) throw no(409, "К этому экрану стенда уже подключён телефон", "SCREEN_BUSY");
  limit(`inv:${s.id}`, 12, 600_000); limit(`invp:${phone}`, 6, 600_000);
  const code = String(randomInt(10, 100));
  s.invites[side] = { id: secret(), side, phone, code, expires: Date.now() + INVITE_MS, state: "wait" };
  return { code, expiresInSec: INVITE_MS / 1000 };
}
const phoneOf = (a: AppSession) => (a.kind === "installer" ? phoneDigits(installerView(a.subject)?.phone) : a.subject);
const sideFor = (a: AppSession): Side => (a.kind === "installer" ? "inst" : "sub");
function inviteFor(a: AppSession) {
  const phone = phoneOf(a), side = sideFor(a), now = Date.now();
  if (phone) for (const s of sessions.values()) { const v = s.invites[side]; if (v && v.state === "wait" && v.phone === phone && v.expires > now) return { s, v }; }
  return null;
}
export const myInvite = (a: AppSession) => { const x = inviteFor(a); return { invite: x ? { id: x.v.id, code: x.v.code, side: x.v.side } : null }; };
export function answerInvite(a: AppSession, id: unknown, accept: boolean) {
  const x = inviteFor(a);
  if (!x || x.v.id !== id) throw no(404, "Запрос стенда уже не действует", "SHOW_NOT_FOUND");
  if (!accept) { x.v.state = "no"; return { ok: true }; }
  return link(x.s, x.v.side);
}

function slotByPush(push: string): { s: Session; side: Side; slot: Slot } {
  for (const s of sessions.values()) for (const side of SIDES) if (push && s.slots[side]?.push === push) return { s, side, slot: s.slots[side]! };
  throw no(404, "Показ на стенде завершён", "SHOW_NOT_FOUND");
}
const EVENTS = new Set(["dalacom:journey", "dalacom:wfm", "dalacom:account"]);
/** a phone sends what changed: its picture, scroll, tap, steps; an empty body = «still here» */
export function pushShow(push: string, body: any, appToken?: string) {
  const { s, slot, side } = slotByPush(push);
  slot.at = s.touched = Date.now(); slot.seq++;
  const f = body?.frame;
  if (f && typeof f.html === "string") {
    if (f.html.length > MAX_HTML) throw new TmfError(413, "Экран слишком большой", "Payload Too Large", "TOO_LARGE");
    slot.frame = { html: f.html, cls: String(f.cls ?? "").slice(0, 300), lang: f.lang === "ru" ? "ru" : "kk", w: Math.min(900, Math.max(240, Number(f.w) || 390)), h: Math.min(1600, Math.max(300, Number(f.h) || 844)) };
    slot.frameSeq = slot.seq;
  }
  if (Number.isFinite(body?.scroll)) slot.scroll = Math.max(0, Number(body.scroll));
  if (body?.tap && Number.isFinite(body.tap.x) && Number.isFinite(body.tap.y)) slot.tap = { n: slot.seq, x: Number(body.tap.x), y: Number(body.tap.y), bottom: !!body.tap.bottom };
  for (const e of Array.isArray(body?.events) ? body.events.slice(0, 30) : []) if (EVENTS.has(e?.type) && JSON.stringify(e).length < 4000) slot.events.push({ seq: slot.seq, data: e });
  if (slot.events.length > 200) slot.events.splice(0, slot.events.length - 200);
  // whose phone it is — only from its own signed-in session, never from the words of the page
  const a = appToken ? appSessionByToken(appToken) : undefined;
  const own = a?.kind === "phone" && side === "sub" ? accountsOfIdentity(a.identityId) : null;
  slot.account = own?.has(String(body?.account ?? "")) ? String(body.account) : own?.has(slot.account ?? "") ? slot.account : null;
  slot.who = a?.kind === "installer" ? installerView(a.subject)?.name ?? null : null;
  return { ok: true };
}
export function leaveShow(push: string) { const { s, side } = slotByPush(push); delete s.slots[side]; return { ok: true }; }

/** what the stand asks several times a second: only what is newer than it has */
export function showState(id: string, key: string, have: Record<Side, number>) {
  const s = mine(id, key), now = Date.now();
  const one = (side: Side) => {
    const x = s.slots[side], v = s.invites[side], after = have[side] || 0;
    const invite = v ? { code: v.code, state: v.state === "no" ? "no" : v.expires > now ? "wait" : "late" } : null;
    if (!x) return { linked: false as const, join: s.join[side], invite };
    return { linked: true as const, link: x.push.slice(0, 6), online: now - x.at < 12_000, seq: x.seq, frame: x.frameSeq > after ? x.frame : undefined, scroll: x.scroll, tap: x.tap, events: x.events.filter((e) => e.seq > after).map((e) => e.data), account: x.account, who: x.who };
  };
  return { sub: one("sub"), inst: one("inst") };
}
export function unlinkShow(id: string, key: string, side: unknown) { const s = mine(id, key); delete s.slots[sideOf(side)]; return { ok: true }; }
/** the account on the stand's centre: of the linked subscriber's phone only */
export function showAccount(id: string, key: string): string {
  const a = mine(id, key).slots.sub?.account;
  if (!a) throw no(404, "Абонент ещё не вошёл", "NO_ACCOUNT");
  return a;
}
