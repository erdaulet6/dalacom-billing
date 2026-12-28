/**
 * Reading the event bus of the tech module (GET /api/bus/{topic}) without losing messages (28.12).
 * The bus remembers for a group the last offset it was told about. Before, one request both read and committed, so a restart, a lost
 * answer or an error of one handler at that second lost the news for ever. Now: read → handle each message → commit what is done.
 * A message may therefore come twice (the commit itself was lost): a handler must bear a repeat.
 */
import { OSS } from "../config.ts";

type Handler = (m: any) => Promise<unknown> | unknown;
/** a message whose handler keeps failing must not hold the whole topic: skipped (and written to the log) after this many attempts */
const MAX_TRIES = 10;
const tries = new Map<string, number>();
/** handled in this process while the commit has not reached the bus yet */
const done = new Map<string, number>();

async function bus(path: string) {
  const r = await fetch(`${OSS.techUrl}${path}`, { headers: { Authorization: `Bearer ${OSS.techToken}` }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`шина техучёта: HTTP ${r.status}`);
  const j: any = await r.json();
  return (j?.messages ?? j?.data?.messages ?? []) as any[];
}

/** handles the new messages of a topic in their order; returns how many. Throws when the bus does not answer. */
export async function readBus(topic: string, group: string, handle: Handler, limit = 100): Promise<number> {
  const messages = await bus(`/api/bus/${topic}?group=${group}&limit=${limit}`);
  if (!messages.length) return 0;
  const lane = `${group}|${topic}`, from = Number(messages[0].offset) - 1;
  let n = 0, stop: unknown;
  for (const m of messages) {
    const key = `${lane}|${m.offset}`;
    if (Number(m.offset) > (done.get(lane) ?? 0)) {
      try { await handle(m); }
      catch (e: any) {
        const k = (tries.get(key) ?? 0) + 1;
        if (k < MAX_TRIES) { tries.set(key, k); stop = e; break; }   // the next round starts with it again
        console.error(`шина техучёта: ${topic} #${m.offset} (${m.event?.title ?? "?"}) пропущено после ${k} попыток: ${e?.message ?? e}`);
      }
      tries.delete(key); done.set(lane, Number(m.offset));
    }
    n++;
  }
  // the bus commits the last message of the answer: the same start and exactly the handled ones
  if (n) { await bus(`/api/bus/${topic}?group=${group}&commit=true&from=${from}&limit=${n}`); done.delete(lane); }
  if (stop) throw stop;
  return n;
}
