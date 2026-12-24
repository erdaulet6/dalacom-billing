/**
 * Loads the official TM Forum Swagger 2.0 (v4) files listed in specs/sources.json and turns every
 * path/operation into a normalized Route. The files are used unmodified (checksums: npm run specs:verify).
 */
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { join } from "node:path";
import { BASE_PATH_FIX, ROOT, SPECS_DIR } from "../config.ts";

export type RouteKind = "list" | "create" | "get" | "patch" | "put" | "delete" | "hubCreate" | "hubDelete" | "hubGet" | "hubList" | "listener" | "action";

export interface Route {
  api: string;
  method: "get" | "post" | "patch" | "put" | "delete";
  path: string;
  kind: RouteKind;
  coll: string;
  scopeParams: string[];
  idParam?: string;
  type: string;
  operationId?: string;
  summary?: string;
  bodyRef?: string;
  resourceRef?: string;
  updateRef?: string;
  successStatus: number;
  /** operation not present in the published spec file (required by the official CTK of the same version) */
  extension?: string;
}

/**
 * Operations that the official TM Forum CTK of the same version tests, but the published spec file lacks.
 * They are served in addition to the spec and listed separately in TMF_CONFORMANCE.md.
 */
export const EXTENSIONS: Record<string, Route[]> = {
  TMF654: [{
    api: "TMF654", method: "post", path: "/bucket", kind: "create", coll: "/bucket", scopeParams: [], type: "Bucket",
    bodyRef: "#/definitions/Bucket", resourceRef: "#/definitions/Bucket", successStatus: 201, operationId: "createBucket",
    extension: "CTK-TMF654-PrepayBalance 4.0.0 вызывает POST /bucket; в TMF654-PrepayBalance-v4.0.0.swagger.json операции нет",
  }],
};

/**
 * Attributes that the official CTK of the same version requires but the published spec file does not define.
 * They are served in addition to the spec (the spec schemas allow additional properties) and listed in TMF_CONFORMANCE.md.
 */
export const ATTRIBUTE_EXTENSIONS: Record<string, { coll: string; attribute: string; why: string }[]> = {
  // Dalacom (docs/PRODUCT_CATALOG.md 5.9, 6.3): in TMF620 v4.1.0 ProductOffering there is no approval and no second language
  TMF620: [
    { coll: "/productOffering", attribute: "approvalStatus", why: "Статус согласования тарифа (draft → pendingReview → testSale → pendingFinal → approved | rejected; снятие с продажи: approved → pendingRetire → pendingRetireFinal → approved), отдельно от lifecycleStatus (PRODUCT_CATALOG.md 6.3, Q1); меняет маршрут согласования" },
    { coll: "/productOffering", attribute: "approval", why: "Журнал виз тарифа: role, decision, party (TMF669 PartyRole), date, version, comment, productOrder, action и retireOn — заявка на снятие с продажи (PRODUCT_CATALOG.md 6.3); в TMF620 v4.1.0 согласования нет" },
    { coll: "/productOffering", attribute: "nameKk", why: "Название тарифа на казахском (Q14, D4); name остаётся русским" },
    { coll: "/productOffering", attribute: "descriptionKk", why: "Описание тарифа на казахском (Q14, D4); description остаётся русским" },
    { coll: "/productOfferingPrice", attribute: "approvalStatus", why: "Статус согласования новой цены опубликованного тарифа (pendingReview → pendingFinal → approved | rejected), решение E3 (PRODUCT_CATALOG.md 7.3)" },
    { coll: "/productOfferingPrice", attribute: "approval", why: "Журнал виз новой цены: автор, финансы, руководитель коммерческого блока (E3); в TMF620 v4.1.0 согласования нет" },
  ],
  // Dalacom (PRODUCT_CATALOG.md 9.5а, H2): перевод действующих абонентов на новую цену — заказ TMF622 с маршрутом согласования
  TMF622: [
    { coll: "/productOrder", attribute: "approvalStatus", why: "Статус согласования перевода абонентов на новую цену (pendingReview → pendingFinal → approved | rejected), решение H2; в TMF622 v4.0.0 согласования нет" },
    { coll: "/productOrder", attribute: "approval", why: "Журнал виз перевода на новую цену: автор, финансы, юрист, руководитель коммерческого блока (H2, правила PO 21.12)" },
  ],
  TMF669: [{ coll: "/partyRole", attribute: "roleType", why: "CTK-TMF669-PartyRole 4.0.0 требует атрибут roleType (объект) в каждом PartyRole и меняет его через PATCH; в TMF669-PartyRole-v4.0.0.swagger.json атрибута нет" }],
};

/**
 * TMF630 sub-classing of the resources that carry the attributes of ATTRIBUTE_EXTENSIONS: a document that has any of them
 * is a sub-class (@type), names its base type (@baseType) and points to the JSON schema of the added attributes
 * (@schemaLocation, served from specs/dalacom/ at /schema/dalacom/). A document without them stays the base type.
 */
export const SUBCLASSES: Record<string, Record<string, { type: string; baseType: string }>> = {
  TMF620: {
    "/productOffering": { type: "DalacomProductOffering", baseType: "ProductOffering" },
    "/productOfferingPrice": { type: "DalacomProductOfferingPrice", baseType: "ProductOfferingPrice" },
  },
  TMF622: { "/productOrder": { type: "DalacomProductOrder", baseType: "ProductOrder" } },
  TMF669: { "/partyRole": { type: "DalacomPartyRole", baseType: "PartyRole" } },
};
export const SCHEMA_PATH = "/schema/dalacom";

export interface ApiSpec {
  id: string; title: string; version: string; basePath: string; specBasePath: string;
  /** Swagger-2-shaped view used by the engine (for OpenAPI 3 files it is built in memory, the file itself is untouched) */
  doc: any;
  /** the official document as published (Swagger 2.0 JSON or OpenAPI 3 YAML) */
  source: any; format: "swagger2" | "oas3";
  file: string; repo: string; commit: string; sha256: string;
  routes: Route[]; eventTypes: string[];
}

const METHODS = ["get", "post", "patch", "put", "delete"] as const;
export const ucFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const lcFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function resolvePointer(doc: any, ref: string): any {
  if (!ref?.startsWith("#/")) return undefined;
  return ref.slice(2).split("/").reduce((o, k) => (o == null ? o : o[k.replace(/~1/g, "/").replace(/~0/g, "~")]), doc);
}
export function deref(doc: any, node: any, depth = 0): any {
  while (node && node.$ref && depth++ < 20) node = resolvePointer(doc, node.$ref);
  return node;
}
function schemaRefOf(doc: any, schema: any, depth = 0): string | undefined {
  if (!schema || depth > 6) return;
  if (schema.$ref) return schema.$ref;
  if (schema.items) return schemaRefOf(doc, schema.items, depth + 1);
  for (const k of ["oneOf", "anyOf", "allOf"]) if (Array.isArray(schema[k])) for (const s of schema[k]) { const r = schemaRefOf(doc, s, depth + 1); if (r) return r; }
}

function buildRoutes(api: string, doc: any): Route[] {
  const routes: Route[] = [];
  const defs = doc.definitions ?? {};
  for (const [p, ops] of Object.entries<any>(doc.paths ?? {})) {
    const segs = p.split("/").filter(Boolean);
    const last = segs[segs.length - 1] ?? "";
    const isItem = /^\{.+\}$/.test(last);
    const literalSegs = segs.filter((s) => !/^\{.+\}$/.test(s));
    const collSegs = isItem ? segs.slice(0, -1) : segs;
    const coll = "/" + collSegs.map((s) => (/^\{.+\}$/.test(s) ? "{}" : s)).join("/");
    const scopeParams = collSegs.filter((s) => /^\{.+\}$/.test(s)).map((s) => s.slice(1, -1));
    const idParam = isItem ? last.slice(1, -1) : undefined;
    const resName = literalSegs[literalSegs.length - 1] ?? "";
    for (const m of METHODS) {
      const op = ops[m];
      if (!op) continue;
      let kind: RouteKind;
      const isHub = resName === "hub";
      if (literalSegs[0] === "listener") kind = "listener";
      else if (isHub) kind = m === "post" ? "hubCreate" : m === "delete" ? "hubDelete" : isItem ? "hubGet" : "hubList";
      else if (isItem) kind = m === "get" ? "get" : m === "patch" ? "patch" : m === "put" ? "put" : m === "delete" ? "delete" : "action";
      else kind = m === "get" ? "list" : m === "post" ? "create" : "action";
      const bodyRef = schemaRefOf(doc, (op.parameters ?? []).find((x: any) => x.in === "body")?.schema);
      const okCode = Object.keys(op.responses ?? {}).find((c) => /^20[01]$/.test(c));
      const resourceRef = okCode ? schemaRefOf(doc, op.responses[okCode].schema) : undefined;
      let type = resourceRef ? resourceRef.split("/").pop()! : ucFirst(resName);
      if (isHub) type = "EventSubscription";
      type = type.replace(/_(Create|Update|FVO|MVO)$/, "");
      let updateRef: string | undefined;
      if (kind === "patch" || kind === "put") updateRef = bodyRef ?? (defs[`${type}_Update`] ? `#/definitions/${type}_Update` : defs[`${type}_MVO`] ? `#/definitions/${type}_MVO` : undefined);
      const successStatus = kind === "create" || kind === "hubCreate" || kind === "listener" ? 201 : kind === "delete" || kind === "hubDelete" ? 204 : 200;
      routes.push({ api, method: m, path: p, kind, coll, scopeParams, idParam, type, operationId: op.operationId, summary: op.summary, bodyRef, resourceRef: resourceRef ?? (defs[type] ? `#/definitions/${type}` : undefined), updateRef, successStatus });
    }
  }
  return routes;
}

/**
 * Open API v5 files are OpenAPI 3: schemas live in components/schemas, bodies in requestBody/content.
 * The engine works on a Swagger-2-shaped VIEW of the same document: refs #/components/schemas/X → #/definitions/X,
 * requestBody → body parameter, response content → schema. Nothing is added or removed from the schemas.
 */
function oas3View(src: any): any {
  const comp = src.components ?? {};
  const pick = (ref: string, bucket: string) => comp[bucket]?.[ref.split("/").pop()!];
  const deRef = (node: any, bucket: string) => { let n = node; for (let i = 0; i < 5 && n?.$ref?.startsWith(`#/components/${bucket}/`); i++) n = pick(n.$ref, bucket); return n; };
  const jsonSchema = (content: any) => content?.["application/json"]?.schema ?? content?.["application/merge-patch+json"]?.schema ?? Object.values(content ?? {})[0]?.["schema"];
  const paths: any = {};
  for (const [p, ops] of Object.entries<any>(src.paths ?? {})) {
    paths[p] = {};
    for (const [m, op] of Object.entries<any>(ops)) {
      if (!["get", "post", "patch", "put", "delete"].includes(m)) continue;
      const parameters = (op.parameters ?? []).map((x: any) => deRef(x, "parameters"));
      const rb = deRef(op.requestBody, "requestBodies");
      if (rb) parameters.push({ in: "body", name: "body", required: !!rb.required, schema: jsonSchema(rb.content) });
      const responses: any = {};
      for (const [code, r] of Object.entries<any>(op.responses ?? {})) { const rr = deRef(r, "responses"); responses[code] = { description: rr?.description, ...(jsonSchema(rr?.content) ? { schema: jsonSchema(rr.content) } : {}) }; }
      paths[p][m] = { ...op, parameters, responses };
    }
  }
  const view = { swagger: "2.0", info: src.info, basePath: "/", paths, definitions: comp.schemas ?? {} };
  return JSON.parse(JSON.stringify(view).replace(/"#\/components\/schemas\//g, '"#/definitions/'));
}

const readSources = () => JSON.parse(readFileSync(join(SPECS_DIR, "sources.json"), "utf8"));
/** one entry of specs/sources.json → the parsed official file (id: to tell apart two versions of the same API) */
function toSpec(e: any, id: string = e.id): ApiSpec {
  const text = readFileSync(join(ROOT, e.localPath), "utf8");
  const source = e.localPath.endsWith(".yaml") ? parseYaml(text) : JSON.parse(text);
  const format = source.openapi ? "oas3" as const : "swagger2" as const;
  const doc = format === "oas3" ? oas3View(source) : source;
  const defs = doc.definitions ?? {};
  const eventTypes = Object.keys(defs).filter((d) => /[a-z]Event$/.test(d) && !/^(Event|EventSubscription|Hub|Listener)/.test(d));
  const specBasePath = String(doc.basePath ?? "/").replace(/\/+$/, "");
  return {
    id, title: doc.info?.title ?? e.id, version: doc.info?.version ?? "", specBasePath,
    basePath: BASE_PATH_FIX[e.id] ?? specBasePath, doc, source, format, file: e.file, repo: e.repo, commit: e.commit, sha256: e.sha256,
    routes: [...buildRoutes(e.id, doc), ...(EXTENSIONS[e.id] ?? [])], eventTypes: [...new Set(eventTypes)].sort(),
  };
}

let cache: ApiSpec[] | undefined;
export function loadSpecs(): ApiSpec[] {
  return cache ??= (readSources().apis as any[]).map((e) => toSpec(e)).sort((a, b) => a.id.localeCompare(b.id));
}
/** the standards of the tech accounting (oss/): checked by scripts/oss-tmf-check.ts, not served by billing; id = "TMF639@5.0.0" */
export const loadOssSpecs = (): ApiSpec[] => (readSources().ossApis as any[]).map((e) => toSpec(e, `${e.id}@${e.version}`));

export function getSpec(api: string): ApiSpec {
  const s = loadSpecs().find((x) => x.id === api);
  if (!s) throw new Error(`Unknown API ${api}`);
  return s;
}

export function schemaProps(spec: ApiSpec, ref: string | undefined, depth = 0): { props: Record<string, any>; required: string[] } {
  const out = { props: {} as Record<string, any>, required: [] as string[] };
  if (!ref || depth > 8) return out;
  const s = deref(spec.doc, resolvePointer(spec.doc, ref));
  if (!s) return out;
  const merge = (node: any) => {
    node = deref(spec.doc, node);
    if (!node) return;
    if (node.allOf) for (const a of node.allOf) { if (a.$ref) { const r = schemaProps(spec, a.$ref, depth + 1); Object.assign(out.props, r.props); out.required.push(...r.required); } else merge(a); }
    Object.assign(out.props, node.properties ?? {});
    out.required.push(...(node.required ?? []));
  };
  merge(s);
  return out;
}
