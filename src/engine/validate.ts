import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { ApiSpec } from "./specs.ts";

const ajv = new (Ajv as any).default({ strict: false, allErrors: true, logger: false, validateSchema: false }) as import("ajv").default;
(addFormats as any).default(ajv);
// formats used by TMF specs that ajv-formats doesn't know
for (const f of ["int32", "int64", "float", "double", "byte", "binary", "password", "base64", "date-time-local", "duration-iso8601"]) {
  if (!ajv.formats[f]) ajv.addFormat(f, true);
}

const added = new Set<string>();
const cache = new Map<string, ValidateFunction | null>();
export const schemaWarnings: string[] = [];

function ensure(spec: ApiSpec) {
  if (added.has(spec.id)) return;
  // OAS polymorphism (oneOf + discriminator) is validated as anyOf: minimal payloads legitimately match several branches
  const relax = (x: any): any => Array.isArray(x) ? x.map(relax) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k === "oneOf" ? "anyOf" : k, relax(v)])) : x;
  const root = { $id: `tmf:${spec.id}`, definitions: relax(spec.doc.definitions ?? {}) };
  ajv.addSchema(root);
  added.add(spec.id);
}

export function validator(spec: ApiSpec, ref: string | undefined): ValidateFunction | null {
  if (!ref) return null;
  const key = `${spec.id}${ref}`;
  if (cache.has(key)) return cache.get(key)!;
  ensure(spec);
  let fn: ValidateFunction | null = null;
  try {
    fn = ajv.compile({ $ref: `tmf:${spec.id}${ref}` });
  } catch (e: any) {
    schemaWarnings.push(`${spec.id} ${ref}: ${e.message}`);
  }
  cache.set(key, fn);
  return fn;
}

/** validate data against #/definitions/<name> of an official spec */
export function validateDef(spec: ApiSpec, name: string, data: unknown): string[] { return validate(spec, `#/definitions/${name}`, data); }

export function validate(spec: ApiSpec, ref: string | undefined, data: unknown): string[] {
  const fn = validator(spec, ref);
  if (!fn) return [];
  if (fn(data)) return [];
  return (fn.errors ?? []).slice(0, 10).map((e) => `${e.instancePath || "/"} ${e.message}${(e.params as any)?.allowedValues ? ": " + (e.params as any).allowedValues.join(", ") : ""}`);
}
