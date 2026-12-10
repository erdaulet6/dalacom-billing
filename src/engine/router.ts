/**
 * Express routes generated from every path/operation of the official specs (TMF630 behaviour):
 * list with filtering/fields/sort/pagination + X-Total-Count/X-Result-Count, get, create (schema validation
 * of the *_Create definition), PATCH merge-patch / json-patch with patchable-attribute checks, delete,
 * hub/listener, 405 + Allow, TMF Error bodies. Every write runs in one serialized SQLite transaction;
 * POST supports idempotency keys.
 */
import express, { type Request, type Response, type NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { tx } from "../db.ts";
import { bus } from "./events.ts";
import { idemCheck, idemStore } from "./idempotency.ts";
import { parseQuery, matches, selectFields, sortDocs, jsonPatch } from "./query.ts";
import { collMeta, repo, TmfError } from "./repo.ts";
import { ATTRIBUTE_EXTENSIONS, loadSpecs, schemaProps, type ApiSpec, type Route } from "./specs.ts";
import { store } from "./store.ts";
import { validate } from "./validate.ts";

export const traffic: { t: string; method: string; url: string; status: number; ms: number; api?: string }[] = [];

const toExpress = (p: string) => p.replace(/\{([^}]+)\}/g, (_, n) => ":" + n.replace(/[^A-Za-z0-9_]/g, "_"));
const paramName = (n: string) => n.replace(/[^A-Za-z0-9_]/g, "_");

interface Out { status: number; body?: any; headers?: Record<string, string> }

function send(res: Response, o: Out) {
  for (const [k, v] of Object.entries(o.headers ?? {})) res.setHeader(k, v);
  res.status(o.status);
  if (o.body === undefined) return res.end();
  res.type("application/json; charset=utf-8").send(JSON.stringify(o.body));
}
const rawQuery = (req: Request) => { const i = req.originalUrl.indexOf("?"); return i < 0 ? "" : req.originalUrl.slice(i + 1); };

/** Idempotency key of a POST: header, or TMF676 correlatorId (a Refund). A Payment repeat by channel + correlatorId is
 *  not replayed here: spec v1.2.1 D-07 refuses it (409) and records it for reconciliation (domain/payments.ts claimPaymentKey) */
export function idemKey(req: Request, body: any, useCorrelator = true): string | undefined {
  const h = req.header("Idempotency-Key") ?? req.header("X-Idempotency-Key");
  if (h) return String(h);
  if (!useCorrelator) return undefined;
  if (body && typeof body.correlatorId === "string" && body.correlatorId) return `correlatorId:${body.correlatorId}`;
}

async function handle(spec: ApiSpec, route: Route, req: Request): Promise<Out> {
  const scope = route.scopeParams.map((p) => String(req.params[paramName(p)])).join("/");
  const id = route.idParam ? String(req.params[paramName(route.idParam)]) : undefined;
  const headers = req.headers as Record<string, any>;
  switch (route.kind) {
    case "list": {
      const q = parseQuery(rawQuery(req));
      let docs = repo.list(spec.id, route.coll, undefined, scope).filter((d) => q.filters.every((f) => matches(d, f)));
      docs = sortDocs(docs, q.sort);
      const page = docs.slice(q.offset, q.limit !== undefined ? q.offset + q.limit : undefined);
      return { status: 200, body: page.map((d) => selectFields(d, q.fields)), headers: { "X-Total-Count": String(docs.length), "X-Result-Count": String(page.length) } };
    }
    case "get": case "hubGet": {
      const doc = repo.must(spec.id, route.coll, id, scope);
      return { status: 200, body: selectFields(doc, parseQuery(rawQuery(req)).fields) };
    }
    case "hubList": return { status: 200, body: repo.list(spec.id, route.coll, undefined, scope) };
    case "create": {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new TmfError(400, "Request body must be a JSON object", "Bad Request", "INVALID_BODY");
      const errs = validate(spec, route.bodyRef, body);
      if (errs.length) throw new TmfError(400, `Invalid ${route.type}: ${errs.join("; ")}`, "Bad Request", "SCHEMA_VALIDATION", { errors: errs });
      return tx(async () => {
        const key = idemKey(req, body, !(spec.id === "TMF676" && route.coll === "/payment"));
        const idScope = `${spec.id}:${route.coll}`;
        const replay = idemCheck(idScope, key, body);
        if (replay) return { status: replay.status, body: replay.body, headers: { "Idempotent-Replayed": "true", ...(replay.body?.href ? { Location: replay.body.href } : {}) } };
        const doc = await repo.create(spec.id, route.coll, body, { scope, external: true, headers });
        idemStore(idScope, key, body, 201, doc, doc.id);
        return { status: 201, body: doc, headers: { Location: doc.href } };
      });
    }
    case "patch": case "put": {
      const ct = String(req.headers["content-type"] ?? "application/merge-patch+json");
      const meta = collMeta(spec.id, route.coll);
      if (/json-patch-query/.test(ct)) throw new TmfError(415, "application/json-patch-query+json is not supported, use merge-patch+json or json-patch+json");
      let changes: any;
      let apply: ((prev: any) => any) | undefined;
      if (/json-patch\+json/.test(ct)) {
        if (!Array.isArray(req.body)) throw new TmfError(400, "JSON Patch body must be an array of operations");
        const ops = req.body;
        checkPatchable(meta.spec, route.updateRef, ops.map((op: any) => String(op.path ?? "").split("/")[1]));
        apply = (prev) => { try { return jsonPatch(prev, ops); } catch (e: any) { throw new TmfError(400, e.message); } };
      } else {
        if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new TmfError(400, "Merge patch body must be a JSON object");
        changes = req.body;
        checkPatchable(meta.spec, route.updateRef, Object.keys(changes).filter((k) => !(ATTRIBUTE_EXTENSIONS[spec.id] ?? []).some((x) => x.coll === route.coll && x.attribute === k)));
        const errs = validate(spec, route.updateRef, changes).filter((e) => !/must have required property/.test(e));
        if (errs.length) throw new TmfError(400, `Invalid patch: ${errs.join("; ")}`, "Bad Request", "SCHEMA_VALIDATION");
      }
      const doc = await tx(() => repo.patch(spec.id, route.coll, id!, changes, { scope, external: true, apply, replace: route.kind === "put", headers }));
      return { status: 200, body: selectFields(doc, parseQuery(rawQuery(req)).fields) };
    }
    case "delete":
      await tx(() => repo.delete(spec.id, route.coll, id!, { scope, external: true, headers }));
      return { status: 204 };
    case "hubDelete":
      return tx(() => {
        if (!store.delete(spec.id, route.coll, scope, id!)) throw new TmfError(404, `EventSubscription '${id}' not found`);
        return { status: 204 };
      });
    case "hubCreate": {
      const b = req.body ?? {};
      if (!b.callback) throw new TmfError(400, "Missing mandatory attribute 'callback'");
      const doc = { id: randomUUID(), callback: String(b.callback), query: b.query ?? "", ...(b["@type"] ? { "@type": b["@type"] } : {}) };
      await tx(() => store.insert(spec.id, route.coll, scope, doc.id, doc));
      return { status: 201, body: doc, headers: { Location: `${req.baseUrl}${req.path.replace(/\/$/, "")}/${doc.id}` } };
    }
    case "listener":
      bus.emit("listener", { api: spec.id, path: route.path, event: req.body ?? {} });
      return { status: 201 };
    default:
      throw new TmfError(501, `Operation ${route.method.toUpperCase()} ${route.path} is not implemented`, "Not Implemented", "NOT_IMPLEMENTED");
  }
}

function checkPatchable(spec: ApiSpec, updateRef: string | undefined, keys: string[]) {
  for (const k of keys) if (k === "id" || k === "href") throw new TmfError(400, `Attribute '${k}' is not patchable`, "Bad Request", "NOT_PATCHABLE");
  if (!updateRef) return;
  const { props } = schemaProps(spec, updateRef);
  if (!Object.keys(props).length) return;
  const bad = keys.filter((k) => k && !(k in props));
  if (bad.length) throw new TmfError(400, `Attribute(s) not patchable: ${bad.join(", ")}`, "Bad Request", "NOT_PATCHABLE");
}

export function tmfRouter() {
  const router = express.Router();
  for (const spec of loadSpecs()) {
    const r = express.Router({ mergeParams: true });
    const byPath = new Map<string, Route[]>();
    for (const route of spec.routes) byPath.set(route.path, [...(byPath.get(route.path) ?? []), route]);
    for (const [p, routes] of byPath) {
      const ep = toExpress(p);
      for (const route of routes) (r as any)[route.method](ep, wrap(spec, route));
      const allow = routes.map((x) => x.method.toUpperCase()).join(", ");
      r.all(ep, (_req, res) => send(res, { status: 405, headers: { Allow: allow }, body: new TmfError(405, `Method not allowed. Allowed: ${allow}`).toJSON() }));
    }
    router.use(spec.basePath, r);
  }
  return router;
}

function wrap(spec: ApiSpec, route: Route) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const t0 = performance.now();
    res.on("finish", () => {
      traffic.unshift({ t: new Date().toISOString(), method: req.method, url: req.originalUrl, status: res.statusCode, ms: Math.round(performance.now() - t0), api: spec.id });
      if (traffic.length > 300) traffic.length = 300;
    });
    try { send(res, await handle(spec, route, req)); } catch (e) { next(e); }
  };
}

export function tmfErrorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof TmfError) return send(res, { status: err.status, body: err.toJSON() });
  if (err?.type === "entity.parse.failed") return send(res, { status: 400, body: new TmfError(400, "Malformed JSON body", "Bad Request", "MALFORMED_JSON").toJSON() });
  if (/UNIQUE constraint failed/.test(String(err?.message))) return send(res, { status: 409, body: new TmfError(409, `Duplicate operation rejected by the ledger: ${err.message}`, "Conflict", "DUPLICATE").toJSON() });
  console.error(err);
  return send(res, { status: 500, body: new TmfError(500, String(err?.message ?? err)).toJSON() });
}
