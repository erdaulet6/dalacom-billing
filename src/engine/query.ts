/**
 * TMF630 REST API Design Guidelines (Part 1/2) query features:
 *  - attribute selection:  ?fields=name,state   (id, href, @type always returned; fields=none -> only id/href)
 *  - filtering:            ?state=completed     ?state=completed,failed (OR)   ?productOrderItem.state=failed (dot notation, any array element)
 *  - operators:            ?orderDate.gt=2026-01-01  .gte .lt .lte .eq .ne .regex   and also orderDate>=2026-01-01, orderDate<2026...
 *  - sorting:              ?sort=-orderDate,name
 *  - pagination:           ?offset=0&limit=20   -> X-Total-Count, X-Result-Count headers
 */
export type Filter = { path: string[]; op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "regex"; values: string[] };

const RESERVED = new Set(["fields", "offset", "limit", "sort", "depth", "expand", "filter"]);

export function parseQuery(rawQuery: string): { filters: Filter[]; fields?: string[]; offset: number; limit?: number; sort: string[] } {
  const filters: Filter[] = [];
  let fields: string[] | undefined;
  let offset = 0;
  let limit: number | undefined;
  let sort: string[] = [];
  // clients percent-encode the comparison operators (fetch encodes < and >)
  rawQuery = rawQuery.replace(/%3E/gi, ">").replace(/%3C/gi, "<").replace(/%21=/gi, "!=");
  for (const part of rawQuery.split("&").filter(Boolean)) {
    // support a>=b, a<=b, a>b, a<b, a!=b  besides key=value
    const m = part.match(/^([^=<>!]+?)(>=|<=|!=|=|>|<)(.*)$/);
    if (!m) continue;
    let key = decodeURIComponent(m[1].replace(/\+/g, " "));
    const sym = m[2];
    let value = decodeURIComponent(m[3].replace(/\+/g, " "));
    // an unencoded "+" of a timezone offset arrives as a space: 2026-12-02T10:00:00 05:00
    value = value.replace(/(\d{4}-\d{2}-\d{2}T[\d:.]+) (\d{2}:\d{2})(?=$|,)/g, "$1+$2");
    if (sym === "=" && RESERVED.has(key)) {
      if (key === "fields") fields = value.split(",").map((s) => s.trim()).filter(Boolean);
      else if (key === "offset") offset = Math.max(0, parseInt(value, 10) || 0);
      else if (key === "limit") limit = Math.max(0, parseInt(value, 10) || 0);
      else if (key === "sort") sort = value.split(",").map((s) => s.trim()).filter(Boolean);
      continue;
    }
    let op: Filter["op"] = sym === ">=" ? "gte" : sym === "<=" ? "lte" : sym === ">" ? "gt" : sym === "<" ? "lt" : sym === "!=" ? "ne" : "eq";
    const opm = key.match(/^(.*)\.(gt|gte|lt|lte|eq|ne|regex)$/);
    if (opm && sym === "=") { key = opm[1]; op = opm[2] as Filter["op"]; }
    // also the bracket style: orderDate[gt]=...
    const br = key.match(/^(.*)\[(gt|gte|lt|lte|eq|ne|regex)\]$/);
    if (br) { key = br[1]; op = br[2] as Filter["op"]; }
    filters.push({ path: key.split("."), op, values: op === "regex" ? [value] : value.split(",") });
  }
  return { filters, fields, offset, limit, sort };
}

function collect(obj: any, path: string[]): any[] {
  if (obj == null) return [];
  if (Array.isArray(obj)) return obj.flatMap((o) => collect(o, path));
  if (!path.length) return [obj];
  const [h, ...rest] = path;
  return collect(obj[h], rest);
}

function cmp(a: any, b: string): number {
  if (typeof a === "number") return a - Number(b);
  if (typeof a === "boolean") return String(a) === b ? 0 : 1;
  const sa = String(a);
  // dates / ISO strings compare lexicographically; numbers-as-strings numerically
  if (/^-?\d+(\.\d+)?$/.test(sa) && /^-?\d+(\.\d+)?$/.test(b)) return Number(sa) - Number(b);
  const da = Date.parse(sa), db = Date.parse(b);
  if (!isNaN(da) && !isNaN(db) && /\d{4}-\d{2}-\d{2}/.test(sa)) return da - db;
  return sa < b ? -1 : sa > b ? 1 : 0;
}

export function matches(doc: any, f: Filter): boolean {
  const vals = collect(doc, f.path);
  const test = (v: any) => {
    switch (f.op) {
      case "eq": return f.values.some((x) => cmp(v, x) === 0);
      case "ne": return f.values.every((x) => cmp(v, x) !== 0);
      case "gt": return cmp(v, f.values[0]) > 0;
      case "gte": return cmp(v, f.values[0]) >= 0;
      case "lt": return cmp(v, f.values[0]) < 0;
      case "lte": return cmp(v, f.values[0]) <= 0;
      case "regex": try { return new RegExp(f.values[0], "i").test(String(v)); } catch { return false; }
    }
  };
  if (f.op === "ne") return vals.every(test);
  return vals.some(test);
}

export function selectFields(doc: any, fields?: string[]): any {
  if (!fields) return doc;
  const out: any = { id: doc.id, href: doc.href };
  if (fields.length === 1 && fields[0] === "none") return out;
  if (doc["@type"]) out["@type"] = doc["@type"];
  for (const f of fields) {
    const path = f.split(".");
    if (path.length === 1) { if (doc[f] !== undefined) out[f] = doc[f]; continue; }
    // nested selection: productOrderItem.state
    const top = path[0];
    if (doc[top] === undefined) continue;
    const pick = (src: any, p: string[]): any => {
      if (src == null) return undefined;
      if (Array.isArray(src)) return src.map((x) => pick(x, p));
      if (!p.length) return src;
      const v = pick(src[p[0]], p.slice(1));
      return v === undefined ? undefined : { [p[0]]: v };
    };
    const picked = pick(doc[top], path.slice(1));
    out[top] = mergeDeep(out[top], picked);
  }
  return out;
}

function mergeDeep(a: any, b: any): any {
  if (a === undefined) return b;
  if (Array.isArray(a) && Array.isArray(b)) return a.map((x, i) => mergeDeep(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") { const o = { ...a }; for (const k of Object.keys(b)) o[k] = mergeDeep(a[k], b[k]); return o; }
  return b;
}

export function sortDocs(docs: any[], sort: string[]): any[] {
  if (!sort.length) return docs;
  return [...docs].sort((x, y) => {
    for (const s of sort) {
      const desc = s.startsWith("-");
      const key = s.replace(/^[-+]/, "").split(".");
      const a = collect(x, key)[0], b = collect(y, key)[0];
      if (a === b) continue;
      if (a === undefined) return 1;
      if (b === undefined) return -1;
      const c = cmp(a, String(b));
      if (c !== 0) return desc ? -c : c;
    }
    return 0;
  });
}

/** RFC 7386 JSON Merge Patch */
export function mergePatch(target: any, patch: any): any {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = target && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

/** RFC 6902 JSON Patch */
export function jsonPatch(doc: any, ops: any[]): any {
  const out = structuredClone(doc);
  const parse = (p: string) => p.split("/").slice(1).map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  const parent = (path: string[]) => { let o = out; for (const k of path.slice(0, -1)) { if (o[k] === undefined) throw new Error(`path not found: /${path.join("/")}`); o = o[k]; } return o; };
  const getAt = (path: string[]) => path.reduce((o, k) => (o == null ? undefined : o[k]), out);
  for (const op of ops) {
    const path = parse(op.path ?? "");
    const last = path[path.length - 1];
    switch (op.op) {
      case "add": { const p = parent(path); if (Array.isArray(p)) last === "-" ? p.push(op.value) : p.splice(Number(last), 0, op.value); else p[last] = op.value; break; }
      case "replace": { const p = parent(path); if (p[last] === undefined) throw new Error(`path not found: ${op.path}`); p[last] = op.value; break; }
      case "remove": { const p = parent(path); if (Array.isArray(p)) p.splice(Number(last), 1); else delete p[last]; break; }
      case "move": case "copy": { const from = parse(op.from); const v = structuredClone(getAt(from)); if (op.op === "move") { const fp = parent(from); Array.isArray(fp) ? fp.splice(Number(from[from.length - 1]), 1) : delete fp[from[from.length - 1]]; } const p = parent(path); Array.isArray(p) ? p.splice(last === "-" ? p.length : Number(last), 0, v) : (p[last] = v); break; }
      case "test": if (JSON.stringify(getAt(path)) !== JSON.stringify(op.value)) throw new Error(`test failed at ${op.path}`); break;
      default: throw new Error(`unsupported op ${op.op}`);
    }
  }
  return out;
}
