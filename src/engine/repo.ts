/**
 * TMF server-side behaviour shared by the generic router and the domain: id/href/@type generation,
 * timestamps (business clock), initial lifecycle state, domain hooks, Create / AttributeValueChange /
 * StateChange / Delete events.
 */
import { randomUUID } from "node:crypto";
import { PUBLIC_URL } from "../config.ts";
import { clock } from "../clock.ts";
import { TmfError } from "./errors.ts";
import { publish } from "./events.ts";
import { getSpec, schemaProps, deref, ATTRIBUTE_EXTENSIONS, SUBCLASSES, SCHEMA_PATH, type ApiSpec, type Route } from "./specs.ts";
import { store } from "./store.ts";

export { TmfError };

export interface CollMeta {
  api: string; coll: string; type: string; spec: ApiSpec; resourceRef?: string; createRef?: string; updateRef?: string;
  props: Record<string, any>; stateField?: string; stateEnum?: string[];
}

const STATE_FIELDS = ["state", "status", "lifecycleStatus"];
const CREATE_TS = ["creationDate", "lastUpdate", "lastModified", "statusDate", "requestedDate"];
const UPDATE_TS = ["lastUpdate", "lastModified"];

const metaCache = new Map<string, CollMeta>();
export function collMeta(api: string, coll: string): CollMeta {
  const key = `${api}:${coll}`;
  let m = metaCache.get(key);
  if (m) return m;
  const spec = getSpec(api);
  const routes = spec.routes.filter((r) => r.coll === coll);
  const pick = (k: Route["kind"]) => routes.find((r) => r.kind === k);
  const any = pick("get") ?? pick("list") ?? pick("create") ?? routes[0];
  const type = any?.type ?? coll.split("/").filter(Boolean).pop() ?? "Resource";
  const resourceRef = routes.find((r) => r.resourceRef)?.resourceRef;
  const { props } = schemaProps(spec, resourceRef);
  let stateField: string | undefined, stateEnum: string[] | undefined;
  for (const f of STATE_FIELDS) {
    if (!props[f]) continue;
    stateField = f;
    const s = deref(spec.doc, props[f]);
    if (Array.isArray(s?.enum)) stateEnum = s.enum;
    break;
  }
  m = { api, coll, type, spec, resourceRef, createRef: pick("create")?.bodyRef, updateRef: pick("patch")?.updateRef, props, stateField, stateEnum };
  metaCache.set(key, m);
  return m;
}

export function hrefOf(api: string, coll: string, id: string) {
  return `${PUBLIC_URL}${getSpec(api).basePath}${coll}/${id}`;
}

/**
 * TMF630: a document carrying Dalacom attributes is the sub-class of SUBCLASSES (@type, @baseType, @schemaLocation);
 * without them it is the base type again. A @type set by the client to another sub-class is left as it is.
 */
export function applySubclass(api: string, coll: string, doc: any) {
  const sub = SUBCLASSES[api]?.[coll];
  if (!sub) return;
  const t = doc["@type"];
  if (t !== undefined && t !== sub.type && t !== sub.baseType) return;
  const extended = (ATTRIBUTE_EXTENSIONS[api] ?? []).some((x) => x.coll === coll && doc[x.attribute] !== undefined);
  if (extended) Object.assign(doc, { "@type": sub.type, "@baseType": sub.baseType, "@schemaLocation": `${PUBLIC_URL}${SCHEMA_PATH}/${sub.type}.schema.json` });
  else if (t === sub.type) { doc["@type"] = sub.baseType; delete doc["@baseType"]; delete doc["@schemaLocation"]; }
}

type Phase = "beforeCreate" | "afterCreate" | "beforePatch" | "afterPatch" | "beforeDelete";
export interface HookCtx { api: string; coll: string; scope: string; prev?: any; patch?: any; external: boolean; headers?: Record<string, any> }
type Hook = (doc: any, ctx: HookCtx) => any;
const hooks = new Map<string, Hook[]>();

export interface WriteOpts { scope?: string; external?: boolean; silent?: boolean; headers?: Record<string, any>; id?: string }

export const repo = {
  on(api: string, coll: string, phase: Phase, fn: Hook) {
    const k = `${api}:${coll}:${phase}`;
    hooks.set(k, [...(hooks.get(k) ?? []), fn]);
  },
  hasHook(api: string, coll: string, phase: Phase) { return (hooks.get(`${api}:${coll}:${phase}`) ?? []).length > 0; },
  async run(phase: Phase, api: string, coll: string, doc: any, ctx: HookCtx) {
    for (const h of hooks.get(`${api}:${coll}:${phase}`) ?? []) await h(doc, ctx);
  },
  get(api: string, coll: string, id: string, scope = ""): any | undefined { return store.get(api, coll, scope, id); },
  must(api: string, coll: string, id: string | undefined, scope = ""): any {
    const d = id ? store.get(api, coll, scope, id) : undefined;
    if (!d) throw new TmfError(404, `${collMeta(api, coll).type} with id '${id}' not found`, "Not Found", "NOT_FOUND");
    return d;
  },
  list(api: string, coll: string, pred?: (d: any) => boolean, scope = ""): any[] {
    const all = store.list(api, coll, scope);
    return pred ? all.filter(pred) : all;
  },
  /** documents whose billingAccount.id is this account (indexed; same result as list() with that predicate) */
  listByAccount(api: string, coll: string, accountId: string, pred?: (d: any) => boolean, scope = ""): any[] {
    const all = store.listByAccount(api, coll, accountId, scope);
    return pred ? all.filter(pred) : all;
  },

  async create(api: string, coll: string, body: any, opts: WriteOpts = {}): Promise<any> {
    const scope = opts.scope ?? "";
    const m = collMeta(api, coll);
    const doc: any = structuredClone(body ?? {});
    delete doc.id; delete doc.href;
    doc.id = opts.id ?? randomUUID();
    const now = clock.nowUtc();
    for (const f of CREATE_TS) if (m.props[f] && doc[f] === undefined) doc[f] = now;
    if (m.stateField && doc[m.stateField] === undefined && m.stateEnum?.length) doc[m.stateField] = m.stateEnum[0];
    // TMF620: catalog entities start their lifecycle "In study" unless the client sets it
    if (m.stateField === "lifecycleStatus" && doc.lifecycleStatus === undefined) doc.lifecycleStatus = "In study";
    if (doc["@type"] === undefined) doc["@type"] = m.type;
    const ctx: HookCtx = { api, coll, scope, external: !!opts.external, headers: opts.headers };
    await repo.run("beforeCreate", api, coll, doc, ctx);
    applySubclass(api, coll, doc);
    if (store.get(api, coll, scope, doc.id)) throw new TmfError(409, `${m.type} with id '${doc.id}' already exists`, "Conflict", "ALREADY_EXISTS");
    doc.href = hrefOf(api, coll, doc.id);
    store.insert(api, coll, scope, doc.id, reorder(doc));
    if (!opts.silent) publish(api, m.type, "Create", doc);
    await repo.run("afterCreate", api, coll, doc, ctx);
    return store.get(api, coll, scope, doc.id) ?? doc;
  },

  async patch(api: string, coll: string, id: string, changes: any, opts: WriteOpts & { replace?: boolean; apply?: (prev: any) => any } = {}): Promise<any> {
    const scope = opts.scope ?? "";
    const m = collMeta(api, coll);
    const prev = repo.must(api, coll, id, scope);
    const next = opts.apply ? opts.apply(structuredClone(prev)) : opts.replace ? { ...changes } : mergePatch(prev, changes);
    next.id = prev.id;
    next.href = prev.href;
    if (next["@type"] === undefined) next["@type"] = prev["@type"];
    const ctx: HookCtx = { api, coll, scope, prev, patch: changes, external: !!opts.external, headers: opts.headers };
    await repo.run("beforePatch", api, coll, next, ctx);
    applySubclass(api, coll, next);
    const changed = Object.keys({ ...prev, ...next }).filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]) && !UPDATE_TS.includes(k));
    if (!changed.length) return prev;
    const now = clock.nowUtc();
    for (const f of UPDATE_TS) if (m.props[f]) next[f] = now;
    if (m.props.statusDate && m.stateField && prev[m.stateField] !== next[m.stateField]) next.statusDate = now;
    store.update(api, coll, scope, id, reorder(next));
    if (!opts.silent) {
      publish(api, m.type, "AttributeValueChange", next, { fieldPath: changed.join(",") });
      if (m.stateField && prev[m.stateField] !== next[m.stateField]) publish(api, m.type, m.stateField === "status" ? "StatusChange" : "StateChange", next, { fieldPath: m.stateField });
    }
    await repo.run("afterPatch", api, coll, next, ctx);
    return next;
  },

  async delete(api: string, coll: string, id: string, opts: WriteOpts = {}) {
    const scope = opts.scope ?? "";
    const m = collMeta(api, coll);
    const prev = repo.must(api, coll, id, scope);
    await repo.run("beforeDelete", api, coll, prev, { api, coll, scope, external: !!opts.external, headers: opts.headers });
    store.delete(api, coll, scope, id);
    if (!opts.silent) publish(api, m.type, "Delete", prev);
  },

  /** write a projection document (create or replace) with the appropriate events */
  upsert(api: string, coll: string, doc: any, opts: { silent?: boolean } = {}) {
    const m = collMeta(api, coll);
    doc.href = hrefOf(api, coll, doc.id);
    if (doc["@type"] === undefined) doc["@type"] = m.type;
    applySubclass(api, coll, doc);
    const prev = store.get(api, coll, "", doc.id);
    const next = reorder(doc);
    if (!prev) {
      store.insert(api, coll, "", doc.id, next);
      if (!opts.silent) publish(api, m.type, "Create", next);
      return next;
    }
    const changed = Object.keys({ ...prev, ...next }).filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]) && !UPDATE_TS.includes(k));
    if (!changed.length) return prev;
    store.update(api, coll, "", doc.id, next);
    if (!opts.silent) {
      publish(api, m.type, "AttributeValueChange", next, { fieldPath: changed.join(",") });
      if (m.stateField && prev[m.stateField] !== next[m.stateField]) publish(api, m.type, m.stateField === "status" ? "StatusChange" : "StateChange", next, { fieldPath: m.stateField });
    }
    return next;
  },
};

export function mergePatch(target: any, patch: any): any {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = target && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete out[k]; else out[k] = mergePatch(out[k], v); }
  return out;
}

/** id, href first; @-meta last — like the TMF examples */
export function reorder(doc: any) {
  const { id, href, ...rest } = doc;
  const meta: any = {};
  for (const k of ["@baseType", "@schemaLocation", "@type"]) if (k in rest) { meta[k] = rest[k]; delete rest[k]; }
  return { id, href, ...rest, ...meta };
}
