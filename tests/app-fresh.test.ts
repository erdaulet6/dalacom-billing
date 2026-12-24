/** A page kept in the browser's cache from before an update reloads itself once (web/fresh.js) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const code = readFileSync(new URL("../web/fresh.js", import.meta.url), "utf8");
const page = (js: string, css = "app-1.css") => `<link rel="stylesheet" href="/assets/${css}"><script type="module" src="/assets/${js}"></script>`;

async function open(mine: string, server: string | null, o: { status?: number; seen?: Map<string, string> } = {}) {
  const seen = o.seen ?? new Map<string, string>(); let reloads = 0; const asked: any[] = [];
  runInNewContext(code, {
    document: { documentElement: { innerHTML: mine } },
    location: { pathname: "/app/", reload: () => { reloads++; } },
    sessionStorage: { getItem: (k: string) => seen.get(k) ?? null, setItem: (k: string, v: string) => seen.set(k, v) },
    fetch: async (url: string, init: any) => { asked.push([url, init.cache]); if (server == null) throw new Error("offline"); return { ok: (o.status ?? 200) === 200, text: async () => server }; },
  });
  await new Promise((r) => setTimeout(r, 5));
  return { reloads, asked, seen };
}

test("старая страница из кэша браузера перезагружается один раз", async () => {
  const first = await open(page("app-old.js"), page("app-new.js"));
  assert.equal(first.reloads, 1);
  assert.deepEqual(first.asked, [["/app/", "reload"]], "страница спрошена у сервера мимо кэша");
  assert.equal((await open(page("app-old.js"), page("app-new.js"), { seen: first.seen })).reloads, 0, "без бесконечных перезагрузок");
  assert.equal((await open(page("app-old.js"), page("app-newer.js"), { seen: first.seen })).reloads, 1, "следующее обновление — снова один раз");
  assert.equal((await open(page("app.js", "app-1.css"), page("app.js", "app-2.css"))).reloads, 1, "изменились только стили");
});

test("свежая страница, нет сети, ошибка сервера, режим разработки — без перезагрузки", async () => {
  assert.equal((await open(page("app.js") + '<link href="/assets/lazy-3.css">', page("app.js"))).reloads, 0);
  assert.equal((await open(page("app-old.js"), null)).reloads, 0);
  assert.equal((await open(page("app-old.js"), page("app-new.js"), { status: 502 })).reloads, 0);
  assert.equal((await open(page("app-old.js"), "<h1>заглушка</h1>")).reloads, 0);
  assert.equal((await open('<script type="module" src="/app/main.tsx"></script>', page("app-new.js"))).asked.length, 0);
});
