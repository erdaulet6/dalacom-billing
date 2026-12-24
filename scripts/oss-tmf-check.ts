/**
 * Сверка ответов техучёта (oss/) с официальными схемами TM Forum (specs/sources.json → ossApis).
 * Поднимает техучёт на временной базе, заводит то, чего нет в начальных данных (заказ на ресурс, плановая работа, авария),
 * и проверяет каждый ресурс /tmf-api/* и уведомления подписчикам двумя способами:
 *   1) Ajv по определению из официального файла: обязательные поля, типы, перечисления;
 *   2) обход полей: поле, которого нет в определении, — «вне схемы» (сами схемы лишние поля не запрещают).
 * В API v5 тип документа задаёт @type, поэтому документ сверяется и с определением ресурса, и с определением своего @type.
 *   npm run check:oss-tmf
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadOssSpecs, loadSpecs, type ApiSpec } from "../src/engine/specs.ts";
import { schemaWarnings, validateDef } from "../src/engine/validate.ts";

const OSS = join(import.meta.dirname, "..", "oss");
const PORT = Number(process.env.OSS_TMF_PORT ?? 4171), BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "dalacom-oss-tmf-"));
const DB = join(dir, "tech.db");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const specs = new Map<string, ApiSpec>([...loadSpecs(), ...loadOssSpecs()].map((s) => [s.id, s]));
const spec = (id: string) => specs.get(id) ?? (() => { throw new Error(`Нет схемы ${id} в specs/sources.json`); })();

/**
 * Пробелы самих официальных файлов: поле есть в примерах файла или в стандарте, на который он ссылается, но не описано в определении.
 * Такие поля отдаются намеренно и расхождением не считаются.
 */
const SPEC_GAPS: Record<string, string> = {
  "TMF634@5.0.0 CharacteristicValueSpecification.value": "в определении v5.0.0 поля value нет, хотя собственные примеры файла передают значение именно в нём",
  "TMF656@5.0.0 Characteristic.value": "в файле v5.0.0 нет типов StringCharacteristic и других с полем value (они есть в TMF638 и TMF639 v5); без value характеристика не несёт значения",
  "TMF675@4.0.0 LineString.type": "у Point поле type обязательно, у LineString пропущено; GeoJSON (RFC 7946) требует type у любой геометрии",
};
const usedGaps = new Set<string>();
/** подкласс TMF630 (Dalacom…): поля сверх стандарта объявлены в specs/dalacom/<тип>.schema.json */
const extProps = new Map<string, Record<string, any>>();
function extensionOf(value: any): Record<string, any> | null {
  const t = value?.["@type"];
  if (typeof t !== "string" || !/^Dalacom/.test(t) || !value["@baseType"] || !String(value["@schemaLocation"] ?? "").endsWith(`/schema/dalacom/${t}.schema.json`)) return null;
  if (!extProps.has(t)) {
    const f = join(import.meta.dirname, "..", "specs", "dalacom", `${t}.schema.json`);
    extProps.set(t, existsSync(f) ? Object.assign({}, ...JSON.parse(readFileSync(f, "utf8")).allOf.map((x: any) => x.properties ?? {})) : {});
  }
  return extProps.get(t)!;
}

/* ── сверка ── */
type Row = { docs: number; bad: Map<string, string>; badDocs: number };
const rows = new Map<string, Row>();
const defName = (ref?: string) => ref?.split("/").pop();
function propsOf(doc: any, schema: any, seen = new Set<string>()): Record<string, any> {
  if (!schema) return {};
  if (schema.$ref) { const n = defName(schema.$ref)!; return seen.has(n) ? {} : propsOf(doc, doc.definitions?.[n], new Set([...seen, n])); }
  let out: Record<string, any> = { ...(schema.properties ?? {}) };
  for (const part of [...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) out = { ...propsOf(doc, part, seen), ...out };
  return out;
}
/** поля вне определения; value["@type"], если такое определение есть, уточняет тип */
function unknownFields(api: string, name: string, value: any, path: string, out: Map<string, string>, depth = 0) {
  const doc = spec(api).doc;
  if (depth > 10 || value == null || typeof value !== "object") return;
  if (Array.isArray(value)) { for (const v of value) unknownFields(api, name, v, path, out, depth + 1); return; }
  const own = typeof value["@type"] === "string" && doc.definitions?.[value["@type"]] ? value["@type"] : null;
  const props = { ...propsOf(doc, doc.definitions?.[name]), ...(own ? propsOf(doc, doc.definitions[own]) : {}), ...(extensionOf(value) ?? {}) };
  if (!Object.keys(props).length) return;   // свободный объект (Any)
  for (const [k, v] of Object.entries(value)) {
    const p = props[k];
    const gap = `${api} ${name}.${k}`;
    if (!p && SPEC_GAPS[gap]) { usedGaps.add(gap); continue; }
    if (!p) { out.set(`${path}.${k} — нет в ${own ?? name}`, JSON.stringify(v)?.slice(0, 70) ?? ""); continue; }
    const ref = defName((p.items ?? p).$ref);
    if (ref) unknownFields(api, ref, v, `${path}.${k}`, out, depth + 1);
  }
}
function check(api: string, def: string, value: any) {
  const s = spec(api), key = `${api} ${def}`;
  if (!s.doc.definitions?.[def]) throw new Error(`В ${s.file} нет определения ${def}`);
  if (!rows.has(key)) rows.set(key, { docs: 0, bad: new Map(), badDocs: 0 });
  const row = rows.get(key)!, found = new Map<string, string>();
  const own = value?.["@type"];
  for (const d of new Set([def, ...(own && s.doc.definitions[own] ? [own] : [])])) for (const e of validateDef(s, d, value)) found.set(e.replace(/\/\d+(?=\/|:|\s|$)/g, "/*"), String(value?.id ?? ""));
  if (own && /@5/.test(api) && !s.doc.definitions[own]) found.set(`@type ${own} — такого типа в схеме нет`, String(value.id ?? ""));
  unknownFields(api, def, value, def, found);
  row.docs++; if (found.size) row.badDocs++;
  for (const [k, v] of found) if (!row.bad.has(k)) row.bad.set(k, v);
}

/* ── техучёт на временной базе ── */
const env: NodeJS.ProcessEnv = { ...process.env, DALACOM_DB: DB, PORT: String(PORT), NODE_NO_WARNINGS: "1", DALACOM_WFM_SWEEP_MS: "0", DALACOM_TEST_STEP_MS: "300" };
const tech = spawn(process.execPath, ["--import", "tsx", "src/api/server.ts"], { cwd: OSS, env, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; tech.stdout!.on("data", (d) => (log += d)); tech.stderr!.on("data", (d) => (log += d));
const events: any[] = [];
const listener = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)).on("end", () => { try { events.push({ url: req.url, body: JSON.parse(b) }); } catch { /* не JSON */ } res.writeHead(201).end("{}"); }); });
let failed = 0;
try {
  const t0 = Date.now();
  while (!(await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false))) { if (Date.now() - t0 > 60_000 || tech.exitCode != null) throw new Error("Техучёт не стартовал:\n" + log.slice(-1500)); await sleep(300); }
  const sys = { "content-type": "application/json", authorization: "Bearer demo-billing-token" };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = sys) => {
    const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const j: any = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j)?.slice(0, 300)}`);
    return j;
  };
  const get = (path: string) => call("GET", path);
  const lr = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login: "admin", password: "admin" }) });
  const staff = { "content-type": "application/json", cookie: (lr.headers.get("set-cookie") ?? "").split(";")[0] };
  const db = new DatabaseSync(DB, { readOnly: true });
  const ids = (sql: string) => (db.prepare(sql).all() as { id: string }[]).map((r) => r.id);

  /* подписка на уведомления TMF641 / TMF638 / TMF656 */
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  const callback = `http://127.0.0.1:${(listener.address() as any).port}`;
  for (const api of ["serviceOrdering/v4", "serviceInventory/v5", "serviceProblemManagement/v5"]) {
    const hub = await call("POST", `/tmf-api/${api}/hub`, { callback });
    if (hub.callback !== callback) throw new Error(`hub ${api}: ${JSON.stringify(hub)}`);
  }

  /* данные, которых нет в начальных: ограничение услуги (TMF641), заказ на ресурс (TMF652), плановая работа (TMF655), авария (TMF656, TMF642) */
  const svcId = ids("SELECT id FROM services WHERE status = 'active' AND order_id IS NOT NULL ORDER BY id LIMIT 1")[0];
  if (svcId) await call("POST", "/tmf-api/serviceOrdering/v4/serviceOrder", { externalId: "OSS-TMF-1", category: "restriction", description: "Ограничение",
    serviceOrderItem: [{ id: "1", action: "modify", service: { id: svcId, serviceCharacteristic: [{ name: "accessMode", valueType: "string", value: "limited" }] } }] });
  const busyBox = ids("SELECT p.box_id AS id FROM services s JOIN box_ports p ON p.id = s.port_id JOIN orders o ON o.id = s.order_id WHERE s.status = 'active' GROUP BY p.box_id ORDER BY count(*) DESC LIMIT 1")[0];
  await call("POST", "/api/ops/resource-orders", { order_type: "firmware", name: "Сверка схем", description: "Обновление прошивки", items: [{ action: "modify", resource_id: "OLT-MNS", version: "2" }] }, staff).catch((e) => console.log("  (заказ на ресурс не создан: " + e.message + ")"));
  await call("POST", "/api/ops/change-requests", { description: "Сверка схем", impact: "noOutage", targets: [busyBox], planned_start: new Date(Date.now() + 3_600_000).toISOString(), planned_end: new Date(Date.now() + 7_200_000).toISOString() }, staff).catch((e) => console.log("  (плановая работа не создана: " + e.message + ")"));
  // массовая авария на ОРК: авария с алармами и затронутыми услугами, уведомление CRM; выезд — наряд с исполнителем
  await call("POST", "/api/oss/problems/simulate", { scenario: "distribution", target: busyBox }, staff);
  const last = db.prepare("SELECT id FROM service_problems ORDER BY creation_date DESC LIMIT 1").get() as { id: string };
  await call("POST", `/api/oss/problem/${last.id}/act`, { action: "accept" }, staff);
  await call("POST", `/api/oss/problem/${last.id}/act`, { action: "call_out" }, staff).catch((e) => console.log("  (выезд по аварии не создан: " + e.message + ")"));
  await sleep(4000);

  /* ресурсы */
  const all = async (api: string, def: string, path: string) => { const l = await get(path); for (const x of l) check(api, def, x); if (l[0]?.href) check(api, def, await get(new URL(l[0].href, BASE).pathname)); return l; };
  await all("TMF634@5.0.0", "ResourceSpecification", "/tmf-api/resourceCatalog/v5/resourceSpecification");
  await all("TMF638@5.0.0", "Service", "/tmf-api/serviceInventory/v5/service");
  await all("TMF641@4.2.0", "ServiceOrder", "/tmf-api/serviceOrdering/v4/serviceOrder");
  await all("TMF652@4.0.0", "ResourceOrder", "/tmf-api/resourceOrdering/v4/resourceOrder");
  await all("TMF655@4.0.0", "ChangeRequest", "/tmf-api/changeManagement/v4/changeRequest");
  await all("TMF656@5.0.0", "ServiceProblem", "/tmf-api/serviceProblemManagement/v5/serviceProblem");
  await all("TMF642@5.0.1", "Alarm", "/tmf-api/alarmManagement/v5/alarm");
  await all("TMF697", "WorkOrder", "/tmf-api/workOrderManagement/v4/workOrder");
  await all("TMF646", "Appointment", "/tmf-api/appointment/v4/appointment");
  check("TMF646", "SearchTimeSlot", await call("POST", "/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: { id: "ADDR-MNS-040", role: "installationAddress", "@referredType": "GeographicAddress" } }));
  // TMF639 v5 — сеть и оборудование, все виды элементов
  const RES = ["terminals:serial", "ports:id", "olts:id", "olt_ports:id", "switches:id", "splitters:id", "boxes:id", "structures:id", "closures:id", "cable_segments:id"];
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
  for (const [t, c] of RES.map((x) => x.split(":"))) if (tables.has(t)) for (const id of ids(`SELECT ${c} AS id FROM ${t} ORDER BY ${c} LIMIT 60`)) check("TMF639@5.0.0", "Resource", await get(`/tmf-api/resourceInventoryManagement/v5/resource/${encodeURIComponent(id)}`));
  // TMF639 v4 — слой техучёта и политика ограниченного доступа
  for (const id of ["LR-LIMITED-ACCESS-POLICY", ...ids("SELECT id FROM ops_resources ORDER BY id LIMIT 80")]) check("TMF639@4.0.0", "Resource", await get(`/tmf-api/resourceInventoryManagement/v4/resource/${encodeURIComponent(id)}`));
  // TMF673 адреса и TMF675 их координаты
  for (const id of ids("SELECT id FROM locations ORDER BY id LIMIT 200")) {
    const a = await get(`/tmf-api/geographicAddressManagement/v4/geographicAddress/${encodeURIComponent(id)}`);
    check("TMF673", "GeographicAddress", a);
    if (a.geographicLocation?.href) check("TMF675@4.0.0", "GeographicLocation", await get(a.geographicLocation.href));
  }
  if (tables.has("cable_segments")) for (const id of ids("SELECT id FROM cable_segments ORDER BY id LIMIT 5")) check("TMF675@4.0.0", "GeographicLocation", await get(`/tmf-api/geographicLocation/v4/geographicLocation/GEO-${encodeURIComponent(id)}`));
  // TMF645 — дом, доступный к подключению, и дом, которому нужно обследование
  for (const place of ["ADDR-MNS-040", "ADDR-MNS-001"]) check("TMF645@5.0.0", "CheckServiceQualification", await call("POST", "/tmf-api/serviceQualificationManagement/v5/checkServiceQualification", { "@type": "CheckServiceQualification",
    serviceQualificationItem: [{ "@type": "CheckServiceQualificationItem", id: "1", service: { "@type": "Service", place: [{ "@type": "RelatedPlaceRefOrValue", role: "installationAddress", place: { "@type": "PlaceRef", id: place, "@referredType": "GeographicAddress" } }] } }] }));
  // уведомления подписчикам
  const EV: [RegExp, string][] = [[/^ServiceOrder/, "TMF641@4.2.0"], [/^ServiceProblem/, "TMF656@5.0.0"], [/^Service/, "TMF638@5.0.0"]];
  for (const e of events) { const type = String(e.body?.eventType), api = EV.find(([re]) => re.test(type))?.[1]; if (api) check(api, type, e.body); }
  db.close();
} catch (e: any) { failed = 1; console.log(`✖ ${e.message}`); } finally { tech.kill(); listener.close(); }

console.log("\nОтветы техучёта и официальные схемы TM Forum:");
for (const [k, r] of [...rows].sort((a, b) => a[0].localeCompare(b[0]))) {
  console.log(`${r.bad.size ? "✖" : "✔"} ${k}: документов ${r.docs}${r.bad.size ? `, с расхождениями ${r.badDocs}` : ""}`);
  for (const [m, sample] of r.bad) console.log(`    ${m}   [${sample}]`);
  if (r.bad.size) failed = 1;
}
const NEED = ["TMF634@5.0.0", "TMF638@5.0.0", "TMF639@5.0.0", "TMF639@4.0.0", "TMF641@4.2.0", "TMF642@5.0.1", "TMF645@5.0.0", "TMF652@4.0.0", "TMF655@4.0.0", "TMF656@5.0.0", "TMF675@4.0.0"];
for (const id of NEED) if (![...rows.keys()].some((k) => k.startsWith(id + " "))) { failed = 1; console.log(`✖ ${id}: ни одного документа для проверки`); }
if (![...rows.keys()].some((k) => /ServiceProblem\w*Event$/.test(k))) { failed = 1; console.log("✖ TMF656: нет ни одного уведомления об аварии"); }
if (usedGaps.size) console.log("\nПробелы официальных файлов (поле отдаётся намеренно):");
for (const g of usedGaps) console.log(`  ${g} — ${SPEC_GAPS[g]}`);
for (const w of schemaWarnings) { failed = 1; console.log(`✖ схема не собралась: ${w}`); }
console.log(failed ? "Есть расхождения" : "Все ответы соответствуют официальным схемам, полей вне схем нет");
await sleep(300);
try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows держит файл базы — временная папка */ }
process.exit(failed);
