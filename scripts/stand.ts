/**
 * The demo stand on its own port (the user, 11.12): http://localhost:8790/ — three columns from the first tap to the end:
 * phone 1 (the DALACOM app, subscriber) | «Что происходит внутри» | phone 2 (the same app, installer). See web/stand/main.tsx.
 *   npm run stand            (the portal must run on :8787 — npm start / npm run start:all)
 * The page is /stand/ of the portal's build; every other request (the app, the APIs, the live stream /dalacom/v1/stream)
 * is passed to the portal as it is. The second phone opens on 127.0.0.1:8790 — another origin, so it keeps its own sign-in.
 * The portal at :8787/app/ stays one phone, as it should be.
 *
 * 17.12 — the stand on its own subdomain (Plesk): two settings, nothing else changes locally.
 *   STAND_TARGET  — where the portal is, e.g. https://crm.example.kz (default http://localhost:<PORT or 8787>).
 *                   With it set, the stand listens on PORT (Plesk / Passenger give it), the Host header becomes the portal's host.
 *   STAND_PHONE2  — the origin of phone 2, e.g. https://crm.example.kz (another origin than the stand → its own sign-in).
 *                   Without it, the local trick localhost ↔ 127.0.0.1 stays. The page reads it from /stand-config.json.
 *
 * 24.12 — the same proxy gives the one-phone app its own address (the user: a subdomain with only the app, to add it to
 * the home screen of a phone): STAND_HOME=/app/ — «/» leads to the app instead of the three columns.
 *   locally: npm run start:all → http://localhost:8791 · on the server: deploy/plesk/mobile.mjs
 */
import http from "node:http";
import https from "node:https";

const TARGET_URL = process.env.STAND_TARGET ? new URL(process.env.STAND_TARGET) : null;
const PORT = Number(process.env.STAND_PORT ?? (TARGET_URL ? process.env.PORT ?? 8790 : 8790));
const TARGET = TARGET_URL ?? new URL(`http://localhost:${Number(process.env.PORT ?? 8787)}`);
const PHONE2 = (process.env.STAND_PHONE2 ?? "").replace(/\/+$/, "") || null;
const APP = (process.env.STAND_APP ?? "").replace(/\/+$/, "") || null;   // the address of the app for real phones (QR codes of the stand), e.g. https://my.example.kz
const lib = TARGET.protocol === "https:" ? https : http;
const HOME = process.env.STAND_HOME ?? "";   // "/app/" — one phone, no stand

http.createServer((req, res) => {
  let path = req.url ?? "/";
  if (path === "/stand-config.json") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ phone2: PHONE2, app: APP }));
    return;
  }
  if (HOME && (path === "/" || path.startsWith("/?"))) {
    // a redirect, not a rewrite: the app lives under /app/ (its manifest scope), so «Add to Home Screen» keeps that address
    res.writeHead(302, { location: `${HOME}${path.slice(1)}`, "cache-control": "no-store" });
    res.end();
    return;
  }
  if (path === "/" || path.startsWith("/?")) path = `/stand/${path.slice(1)}`;
  const headers = { ...req.headers, host: TARGET.host };
  const up = lib.request({ protocol: TARGET.protocol, hostname: TARGET.hostname, port: TARGET.port || (TARGET.protocol === "https:" ? 443 : 80), path, method: req.method, headers }, (r) => {
    const head = { ...r.headers };
    // the live stream: nginx in front of the portal eats «X-Accel-Buffering: no», so the nginx in front of THIS address kept the events
    // back and no phone got them (found 25.12.2026) — say it again and send the headers at once
    const live = String(head["content-type"] ?? "").startsWith("text/event-stream");
    if (live) head["x-accel-buffering"] = "no";
    res.writeHead(r.statusCode ?? 502, head);
    if (live) res.flushHeaders();
    r.pipe(res);
  });
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Портал DALACOM (${TARGET.origin}) не отвечает. Запустите его: npm start`);
  });
  res.on("close", () => { if (!res.writableEnded) up.destroy(); });   // the live stream ends with the page
  req.pipe(up);
}).listen(PORT, () => console.log(HOME ? `Приложение DALACOM (один телефон): порт ${PORT} → ${HOME} (портал ${TARGET.origin})`
  : `Демо-стенд: порт ${PORT} (три экрана; портал ${TARGET.origin}${PHONE2 ? `; второй телефон — ${PHONE2}` : ""})`));
