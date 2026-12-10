/**
 * TMF630 notifications. Events are written to event_log inside the business transaction (so they are
 * persisted atomically with the change) and delivered to /hub subscribers and the console SSE stream
 * only after COMMIT.
 */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { afterCommit, db } from "../db.ts";
import { clock } from "../clock.ts";
import { store } from "./store.ts";
import { lcFirst } from "./specs.ts";
import { matches, parseQuery } from "./query.ts";

export const bus = new EventEmitter();
bus.setMaxListeners(200);

export interface TmfEvent {
  eventId: string; eventTime: string; eventType: string; correlationId?: string; domain?: string; title?: string;
  description?: string; priority?: string; timeOcurred?: string; fieldPath?: string; "@type"?: string;
  event: Record<string, any>;
}

export function publish(api: string, type: string, kind: string, resource: any, extra: Partial<TmfEvent> = {}) {
  const eventType = `${type}${kind}Event`;
  const now = clock.nowIso();
  const ev: TmfEvent = {
    eventId: randomUUID(), eventTime: now, timeOcurred: now, eventType, "@type": eventType,
    domain: api, title: `${type} ${kind}`, priority: "normal", event: { [lcFirst(type)]: resource }, ...extra,
  };
  db.prepare("INSERT INTO event_log (api, event_type, resource_id, time, sim_time, body) VALUES (?,?,?,?,?,?)")
    .run(api, eventType, resource?.id ?? null, new Date().toISOString(), now, JSON.stringify(ev));
  afterCommit(() => {
    bus.emit("event", { api, ...ev });
    deliver(api, ev);
  });
  return ev;
}

function deliver(api: string, ev: TmfEvent) {
  for (const sub of store.list(api, "/hub")) {
    if (!subscriptionMatches(sub.query, ev)) continue;
    let url = String(sub.callback ?? "");
    if (!url) continue;
    if (!/\/listener(\/|$)/.test(url)) url = url.replace(/\/$/, "") + "/listener/" + lcFirst(ev.eventType);
    const log = (status: number, err: string | null) =>
      db.prepare("INSERT INTO delivery_log (sub_id, url, event_id, status, time, error) VALUES (?,?,?,?,?,?)").run(sub.id, url, ev.eventId, status, new Date().toISOString(), err);
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ev), signal: AbortSignal.timeout(5000) })
      .then((r) => log(r.status, null), (e) => log(0, String(e?.message ?? e)));
  }
}

export function subscriptionMatches(query: string | undefined, ev: TmfEvent): boolean {
  if (!query) return true;
  const q = parseQuery(String(query).replace(/^\?/, ""));
  return q.filters.every((f) => matches(ev, f));
}

export function recentEvents(limit = 100, api?: string): any[] {
  const rows = api
    ? db.prepare("SELECT seq, api, sim_time, body FROM event_log WHERE api=? ORDER BY seq DESC LIMIT ?").all(api, limit)
    : db.prepare("SELECT seq, api, sim_time, body FROM event_log ORDER BY seq DESC LIMIT ?").all(limit);
  return (rows as any[]).map((r) => ({ seq: r.seq, api: r.api, ...JSON.parse(r.body) }));
}
