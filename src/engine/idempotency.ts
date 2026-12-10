/**
 * Idempotent POST. A client repeats a request with the same key (HTTP header "Idempotency-Key", or the TMF676
 * correlatorId of a Payment/Refund):
 *   - same key + same body  -> the stored response is returned again, nothing is posted twice
 *   - same key + other body -> 409 Conflict (IDEMPOTENCY_KEY_REUSED)
 * Must be called inside tx(): lookup and store happen in the same transaction as the money movement.
 */
import { createHash } from "node:crypto";
import { db } from "../db.ts";
import { TmfError } from "./errors.ts";

export function canonicalJson(v: any): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const requestHash = (body: any) => createHash("sha256").update(canonicalJson(body ?? null)).digest("hex");

export interface Replay { status: number; body: any; resourceId?: string }

export function idemCheck(scope: string, key: string | undefined, body: any): Replay | undefined {
  if (!key) return;
  if (key.length > 200) throw new TmfError(400, "Idempotency key is too long (max 200)", "Bad Request", "INVALID_IDEMPOTENCY_KEY");
  const row = db.prepare("SELECT request_hash, status, response, resource_id FROM idempotency WHERE scope=? AND key=?").get(scope, key) as any;
  if (!row) return;
  if (row.request_hash !== requestHash(body))
    throw new TmfError(409, `Idempotency key '${key}' was already used for a different request (resource ${row.resource_id ?? "—"}). Use a new key for a new operation.`, "Conflict", "IDEMPOTENCY_KEY_REUSED", { originalResourceId: row.resource_id });
  return { status: row.status, body: JSON.parse(row.response), resourceId: row.resource_id ?? undefined };
}

export function idemStore(scope: string, key: string | undefined, body: any, status: number, response: any, resourceId?: string) {
  if (!key) return;
  db.prepare("INSERT INTO idempotency(scope,key,request_hash,resource_id,status,response,created) VALUES (?,?,?,?,?,?,?)")
    .run(scope, key, requestHash(body), resourceId ?? null, status, JSON.stringify(response), new Date().toISOString());
}
