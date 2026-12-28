import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DB_FILE, ROOT } from "./config.ts";

/** The number of the update archive on the server (obnovlenie-NN.zip) and when this process started: GET /dalacom/v1/health shows both,
 *  so that after an upload it is seen from outside which SERVER code works, not only which pages. Raise it with every archive. */
export const RELEASE = "19";
export const STARTED = new Date().toISOString();

/** The archive carries the list of all server files with their sums (deploy/plesk/release.json, scripts/plesk-update.py). A file that did
 *  not reach the server is named here: on 24.12 one file of the tech module was left behind and the visit calendar ended two months later.
 *  No list (development) — nothing to compare with. */
export function staleFiles(root = ROOT): string[] | null {
  const list = join(root, "deploy", "plesk", "release.json");
  if (!existsSync(list)) return null;
  const { files } = JSON.parse(readFileSync(list, "utf8")) as { files: Record<string, string> };
  return Object.entries(files).filter(([f, sum]) => {
    try { return createHash("sha256").update(readFileSync(join(root, f))).digest("hex") !== sum; } catch { return true; }
  }).map(([f]) => f);
}
let stale: string[] | null | undefined;
export const codeState = () => {
  if (stale === undefined) { try { stale = staleFiles(); } catch { stale = ["deploy/plesk/release.json"]; } }
  return stale === null ? "no list" : stale.length ? { stale } : "complete";
};

/** Why the previous process ended (28.12: the application on the server restarted by itself, the reason was unknown). A small file next to the
 *  base keeps the last minute of the process and how it ended; the next process shows it in /health: "signal SIGTERM" — stopped by the
 *  hosting or by hand, "error …" — a fault of the program, "killed" — nothing was said: the hosting cut it off (often the memory limit). */
type Life = { pid: number; started: string; seen: string; memoryMb: number; ended?: string };
let before: Life | null = null, me: Life | null = null;
export const previousRun = () => before && { started: before.started, ended: before.seen, how: before.ended ?? "killed", memoryMb: before.memoryMb };
export const memoryMb = () => Math.round(process.memoryUsage().rss / 1048576);
export function keepLife(file = join(dirname(DB_FILE), "last-run.json"), everyMs = 60_000) {
  try { before = JSON.parse(readFileSync(file, "utf8")); } catch { before = null; }
  me = { pid: process.pid, started: STARTED, seen: STARTED, memoryMb: memoryMb() };
  const save = (ended?: string) => {
    me = { ...me!, seen: new Date().toISOString(), memoryMb: memoryMb(), ...(ended && !me!.ended ? { ended } : {}) };
    try { writeFileSync(file, JSON.stringify(me)); } catch { /* the diary must not stop the billing */ }
  };
  save();
  setInterval(() => save(), everyMs).unref();
  process.on("uncaughtExceptionMonitor", (e) => save(`error ${String((e as Error)?.message ?? e).slice(0, 200)}`));
  // only a note: who stops the process (crm.mjs, the default action) decides as before
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) if (process.listenerCount(s)) process.prependListener(s, () => save(`signal ${s}`));
  process.on("exit", (code) => save(`exit ${code}`));
}

/** The hosting (Passenger) stops an application nobody visits, and with it the charging, the outages and the shifts: the billing visits its
 *  own public address. Only for a public https address; KEEP_AWAKE=off switches it off. */
export function keepAwake(url: string, everyMs = Number(process.env.KEEP_AWAKE_MS ?? 120_000)) {
  if (process.env.KEEP_AWAKE === "off" || !/^https:\/\//.test(url) && process.env.KEEP_AWAKE !== "on") return false;
  setInterval(() => { fetch(`${url}/dalacom/v1/health`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.arrayBuffer()).catch(() => { /* the next visit is in two minutes */ }); }, everyMs).unref();
  return true;
}
