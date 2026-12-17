/**
 * Бронь времени визита до заказа (промпт 14.12, §1): абонент выбрал время в календаре — WFM сразу закрепляет инсталлятора
 * (TMF646 POST appointment без WorkOrder → status initialized). Новый абонент на этом шаге ещё не вошёл (телефон он подтвердит
 * SMS-кодом позже), поэтому такая бронь открыта без входа — только она:
 *   · POST /tmf-api/appointment/v4/appointment с relatedPlace, без relatedEntity WorkOrder/ServiceOrder, с заголовком X-Visit-Hold: 1;
 *   · не больше HOLD_LIMIT броней с одного адреса за HOLD_WINDOW_MS;
 *   · ответ несёт X-Hold-Key — только с ним бронь можно снять (PATCH status=cancelled): чужую бронь по номеру снять нельзя.
 * Наряд (TMF697) появляется только из заказа (TMF622), бронь его не создаёт. Не оформленная в заказ бронь истекает в WFM сама.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type express from "express";
import { TmfError } from "./engine/errors.ts";

const PATH = "/tmf-api/appointment/v4/appointment";
const HOLD_LIMIT = Number(process.env.VISIT_HOLD_LIMIT ?? 30);
const HOLD_WINDOW_MS = Number(process.env.VISIT_HOLD_WINDOW_MS ?? 10 * 60_000);
const KEY_TTL_MS = 2 * 60 * 60_000;

const keys = new Map<string, { key: string; until: number }>();
const hits = new Map<string, number[]>();

const refOf = (b: any, t: string) => (Array.isArray(b?.relatedEntity) ? b.relatedEntity : []).some((e: any) => e?.["@referredType"] === t);
const sameKey = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function sweep(now: number) {
  for (const [id, k] of keys) if (k.until < now) keys.delete(id);
  for (const [ip, ts] of hits) { const live = ts.filter((t) => now - t < HOLD_WINDOW_MS); live.length ? hits.set(ip, live) : hits.delete(ip); }
}

/** "hold" / "release" — запрос брони, который пропускается без входа; TmfError — отказ; null — обычный путь через gate */
export function visitHold(req: express.Request, res: express.Response): "hold" | "release" | TmfError | null {
  if (req.method === "POST" && req.path === PATH && req.header("x-visit-hold") === "1") {
    const b = req.body ?? {};
    if (refOf(b, "WorkOrder") || refOf(b, "ServiceOrder") || (b.status && b.status !== "initialized") || !(b.relatedPlace?.id || b.relatedPlace?.[0]?.id)) return null;
    const now = Date.now(); sweep(now);
    const ip = String(req.ip ?? req.socket.remoteAddress ?? "");
    const ts = hits.get(ip) ?? [];
    if (ts.length >= HOLD_LIMIT) return new TmfError(429, "Слишком много броней времени подряд — подождите несколько минут", "Too Many Requests", "HOLD_TOO_OFTEN");
    hits.set(ip, [...ts, now]);
    // ключ снятия — в заголовке ответа (тело остаётся TMF646 Appointment)
    // the TMF router answers with res.send(JSON string) — the id is read from it before the headers go out
    const send = res.send.bind(res);
    res.send = ((body: any) => {
      if (res.statusCode < 300 && !res.headersSent) {
        let id: unknown;
        try { id = (typeof body === "string" ? JSON.parse(body) : body)?.id; } catch { /* not JSON */ }
        if (id) { const key = randomBytes(16).toString("hex"); keys.set(String(id), { key, until: Date.now() + KEY_TTL_MS }); res.setHeader("X-Hold-Key", key); }
      }
      return send(body);
    }) as any;
    return "hold";
  }
  const m = req.method === "PATCH" ? req.path.match(/^\/tmf-api\/appointment\/v4\/appointment\/([^/]+)$/) : null;
  const given = req.header("x-hold-key");
  if (m && given) {
    const k = keys.get(m[1]);
    const body = req.body ?? {};
    if (!k || k.until < Date.now() || !sameKey(k.key, given)) return new TmfError(403, "Ключ брони не подходит — бронь снимает только тот, кто её сделал", "Forbidden", "HOLD_KEY");
    if (Object.keys(body).some((x) => x !== "status") || body.status !== "cancelled") return new TmfError(403, "По ключу брони её можно только снять (status: cancelled)", "Forbidden", "HOLD_KEY");
    keys.delete(m[1]);
    return "release";
  }
  return null;
}
