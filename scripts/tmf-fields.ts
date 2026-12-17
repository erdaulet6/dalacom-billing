/**
 * Сверка полей с официальными схемами TM Forum (вопрос PO 15.12.2026 «всё ли по стандарту»).
 * Ajv в conformance проверяет типы, обязательные поля и перечисления, но схемы TM Forum не запрещают лишние поля
 * (additionalProperties не задан), поэтому атрибут, которого нет в стандарте, проходит молча. Здесь каждое поле каждого
 * ресурса сверяется с определением из официального файла (с учётом allOf и $ref): что не нашлось — либо объявленное
 * расширение Dalacom (ATTRIBUTE_EXTENSIONS в src/engine/specs.ts), либо необъявленное поле — его и надо разобрать.
 *   npx tsx scripts/tmf-fields.ts            (данные: сид + сквозной сценарий тарифа, как в tests/catalog-e2e.test.ts)
 */
import { TestServer } from "../tests/helpers.ts";
import { loadSpecs, ATTRIBUTE_EXTENSIONS, SUBCLASSES } from "../src/engine/specs.ts";
import { readFileSync } from "node:fs";
import Ajv from "ajv";
import addFormats from "ajv-formats";

const specs = new Map(loadSpecs().map((x) => [x.id, x.doc]));
const s = new TestServer();

/** properties of a definition, allOf and $ref resolved (one level of the doc's own definitions) */
function propsOf(doc: any, schema: any, seen = new Set<string>()): Record<string, any> {
  if (!schema) return {};
  if (schema.$ref) {
    const name = schema.$ref.split("/").pop();
    if (seen.has(name)) return {};
    seen.add(name);
    return propsOf(doc, doc.definitions?.[name], seen);
  }
  let out: Record<string, any> = { ...(schema.properties ?? {}) };
  for (const part of [...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) out = { ...propsOf(doc, part, new Set(seen)), ...out };
  return out;
}
const itemSchema = (doc: any, p: any): any => {
  if (!p) return undefined;
  if (p.type === "array" || p.items) return p.items;
  return p;
};

type Finding = { api: string; def: string; path: string; sample: string };
const unknown = new Map<string, Finding>();

/** walks a document against a definition; records fields the definition has no property for */
function walk(api: string, doc: any, defName: string, value: any, path: string, depth = 0) {
  if (depth > 8 || value == null || typeof value !== "object") return;
  if (Array.isArray(value)) { for (const v of value) walk(api, doc, defName, v, path, depth + 1); return; }
  const def = doc.definitions?.[defName];
  if (!def) return;
  const props = propsOf(doc, def);
  for (const [k, v] of Object.entries(value)) {
    const p = props[k];
    if (!p) {
      const key = `${api} ${defName}.${k}`;
      if (!unknown.has(key)) unknown.set(key, { api, def: defName, path: `${path}.${k}`, sample: JSON.stringify(v)?.slice(0, 80) ?? "" });
      continue;
    }
    const it = itemSchema(doc, p);
    const ref = it?.$ref?.split("/").pop();
    if (ref) walk(api, doc, ref, v, `${path}.${k}`, depth + 1);
  }
}

const RES: { api: string; base: string; coll: string; def: string }[] = [
  { api: "TMF620", base: "/tmf-api/productCatalogManagement/v4", coll: "productOffering", def: "ProductOffering" },
  { api: "TMF620", base: "/tmf-api/productCatalogManagement/v4", coll: "productOfferingPrice", def: "ProductOfferingPrice" },
  { api: "TMF620", base: "/tmf-api/productCatalogManagement/v4", coll: "productSpecification", def: "ProductSpecification" },
  { api: "TMF620", base: "/tmf-api/productCatalogManagement/v4", coll: "catalog", def: "Catalog" },
  { api: "TMF620", base: "/tmf-api/productCatalogManagement/v4", coll: "category", def: "Category" },
  { api: "TMF622", base: "/tmf-api/productOrderingManagement/v4", coll: "productOrder", def: "ProductOrder" },
  { api: "TMF637", base: "/tmf-api/productInventory/v4", coll: "product", def: "Product" },
  { api: "TMF671", base: "/tmf-api/promotionManagement/v4", coll: "promotion", def: "Promotion" },
  { api: "TMF697", base: "/tmf-api/workOrderManagement/v4", coll: "workOrder", def: "WorkOrder" },
  { api: "TMF646", base: "/tmf-api/appointment/v4", coll: "appointment", def: "Appointment" },
  { api: "TMF666", base: "/tmf-api/accountManagement/v4", coll: "billingAccount", def: "BillingAccount" },
  { api: "TMF678", base: "/tmf-api/customerBillManagement/v4", coll: "customerBill", def: "CustomerBill" },
  { api: "TMF678", base: "/tmf-api/customerBillManagement/v4", coll: "appliedCustomerBillingRate", def: "AppliedCustomerBillingRate" },
  { api: "TMF654", base: "/tmf-api/prepayBalanceManagement/v4", coll: "bucket", def: "Bucket" },
  { api: "TMF681", base: "/tmf-api/communicationManagement/v4", coll: "communicationMessage", def: "CommunicationMessage" },
  { api: "TMF669", base: "/tmf-api/partyRoleManagement/v4", coll: "partyRole", def: "PartyRole" },
];

async function scenario() {
  // the same path as tests/catalog-e2e.test.ts: a new tariff through visas, a test sale, a price proposal, a subscriber order
  const as = (l: string) => ({ "X-Operator": l });
  const PC = "/tmf-api/productCatalogManagement/v4";
  const today = (await s.get("/dalacom/v1/clock")).body.today;
  await s.post("/dalacom/v1/tariffs", { code: "FLD", name: "Dalacom Поля", priceWithVat: 6500, validFrom: today, speed: 300, terms: [{ months: 0 }, { months: 12 }] }, as("product"));
  const id = "PO-DALFLD";
  const visa = async (who: string, role: string, extra: any = {}) => {
    const cur = (await s.get(`${PC}/productOffering/${id}`)).body;
    await s.patch(`${PC}/productOffering/${id}`, { approval: [...(cur.approval ?? []), { role, decision: "approved", ...extra }] }, as(who));
  };
  await s.patch(`${PC}/productOffering/${id}`, { approvalStatus: "pendingReview" }, as("product"));
  for (const [w, r] of [["fin", "finance"], ["engineer", "technical"], ["lawyer", "legal"]]) await visa(w, r);
  const acc = (await s.get("/dalacom/v1/accounts")).body[0].id;
  const ord = (await s.post("/tmf-api/productOrderingManagement/v4/productOrder", { channel: [{ id: "TEST", name: "TEST" }], billingAccount: { id: acc }, productOrderItem: [{ id: "1", action: "add", productOffering: { id } }] }, as("abon"))).body;
  await visa("abon", "testSale", { productOrder: { id: ord.id } });
  await visa("boss-comm", "head");
  await s.post(`/dalacom/v1/tariffs/PO-DAL100/prices`, { amount: 5172.41, validFrom: "2099-01-01" }, as("product"));
}

await s.start();
await s.reset();
await scenario();
let docs = 0;
for (const r of RES) {
  const doc = specs.get(r.api);
  if (!doc?.definitions?.[r.def]) { console.log(`— ${r.api} ${r.def}: нет определения в официальном файле`); continue; }
  const res = await s.get(`${r.base}/${r.coll}?limit=500`);
  if (res.status !== 200) { console.log(`— ${r.api} ${r.coll}: ${res.status}`); continue; }
  for (const d of res.body) { docs++; walk(r.api, doc, r.def, d, r.def); }
}
// TMF630 sub-classing: a document with Dalacom attributes is @type <sub-class>, @baseType <base>, and its @schemaLocation
// opens and validates it (the remote $ref of the sub-class schema is the pinned official file, read from specs/official/)
const sajv = new (Ajv as any)({ strict: false, allErrors: true, validateSchema: false });
(addFormats as any)(sajv);
for (const f of ["base64", "int32", "int64", "float", "double"]) sajv.addFormat(f, true);
const sources = JSON.parse(readFileSync("specs/sources.json", "utf8")).apis as any[];
for (const a of sources.filter((x) => SUBCLASSES[x.id])) sajv.addSchema({ $id: a.rawUrl, definitions: JSON.parse(readFileSync(a.localPath, "utf8")).definitions });
// every published sub-class schema, as the server serves it (they refer to each other, so all are added before compiling)
const served = new Map<string, any>();
const paths = Object.values(SUBCLASSES).flatMap((x) => Object.values(x)).map((c) => `/schema/dalacom/${c.type}.schema.json`);
for (const p of paths) { const got = await s.get(p); if (got.status === 200) sajv.addSchema(typeof got.body === "string" ? JSON.parse(got.body) : got.body); }
for (const p of paths) { const id = p.split("/").pop()!; if (sajv.getSchema(id)) served.set(p, sajv.getSchema(id)); }
const sub = new Map<string, { n: number; base: number; bad: string[] }>();
for (const r of RES) {
  const cls = SUBCLASSES[r.api]?.["/" + r.coll];
  if (!cls) continue;
  const exts = (ATTRIBUTE_EXTENSIONS[r.api] ?? []).filter((x) => x.coll === "/" + r.coll).map((x) => x.attribute);
  const row = { n: 0, base: 0, bad: [] as string[] };
  for (const d of (await s.get(`${r.base}/${r.coll}?limit=500`)).body as any[]) {
    if (!exts.some((k) => d[k] !== undefined)) { row.base++; if (d["@type"] !== cls.baseType) row.bad.push(`${d.id}: @type ${d["@type"]} без расширений`); continue; }
    row.n++;
    if (d["@type"] !== cls.type || d["@baseType"] !== cls.baseType || !d["@schemaLocation"]) { row.bad.push(`${d.id}: @type ${d["@type"]}, @baseType ${d["@baseType"]}, @schemaLocation ${d["@schemaLocation"]}`); continue; }
    const path = new URL(d["@schemaLocation"]).pathname;
    const v = served.get(path);
    if (!v) { row.bad.push(`${path}: схема не открывается`); continue; }
    if (!v(d)) row.bad.push(`${d.id}: ${sajv.errorsText(v.errors).slice(0, 160)}`);
  }
  sub.set(`${r.api} ${cls.type} (@baseType ${cls.baseType})`, row);
}
console.log("\nПодклассы TMF630 (@type, @baseType, @schemaLocation, проверка по опубликованной схеме):");
for (const [k, r] of sub) console.log(`  ${r.bad.length ? "✖" : "✔"} ${k}: с расширениями ${r.n}, базовый тип ${r.base}${r.bad.length ? "\n      " + r.bad.slice(0, 5).join("\n      ") : ""}`);

// events of the scenario: TMF620 notifications for the new tariff and the new price, each checked against its official definition
const ajv = new (Ajv as any)({ strict: false, allErrors: true, validateSchema: false });
(addFormats as any)(ajv);
for (const f of ["base64", "int32", "int64", "float", "double"]) ajv.addFormat(f, true);
ajv.addSchema({ $id: "spec:TMF620", definitions: specs.get("TMF620").definitions });
const evs = ((await s.get("/dalacom/v1/events?api=TMF620&limit=2000")).body as any[]).map((e: any) => e.body ?? e);
const mine = evs.filter((e: any) => { const r = e.event?.productOffering ?? e.event?.productOfferingPrice; return r && (r.id === "PO-DALFLD" || /^POP-DAL100-V/.test(r.id)); });
const count = new Map<string, { n: number; bad: number; err?: string }>();
for (const e of mine) {
  const t = e.eventType; const c = count.get(t) ?? { n: 0, bad: 0 }; c.n++;
  if (specs.get("TMF620").definitions[t]) { const v = ajv.compile({ $ref: `spec:TMF620#/definitions/${t}` }); if (!v(e)) { c.bad++; c.err = ajv.errorsText(v.errors).slice(0, 140); } } else { c.bad++; c.err = "нет такого события в спецификации"; }
  count.set(t, c);
}
console.log("\nСобытия TMF620 по новому тарифу и новой цене:");
for (const [t, c] of count) console.log(`  ${c.bad ? "✖" : "✔"} ${t} ×${c.n}${c.bad ? ` — ${c.err}` : ""}`);
await s.dispose();

const declared = new Set(Object.entries(ATTRIBUTE_EXTENSIONS).flatMap(([api, xs]) => xs.map((x) => `${api} ${x.coll.replace(/^\//, "").replace(/^./, (c) => c.toUpperCase())}.${x.attribute}`)));
const rows = [...unknown.entries()].sort();
const ext = rows.filter(([k]) => declared.has(k)), und = rows.filter(([k]) => !declared.has(k));
console.log(`\nПроверено документов: ${docs}. Полей вне официальных схем: ${rows.length} (объявленные расширения: ${ext.length}, не объявлены: ${und.length})\n`);
console.log("Объявленные расширения Dalacom:");
for (const [k] of ext) console.log(`  ✔ ${k}`);
console.log("\nНе объявлены (нет в официальной схеме):");
for (const [k, f] of und) console.log(`  ✖ ${k}   например ${f.path} = ${f.sample}`);
