/**
 * The demo stand on its own port (the user, 11.12): http://localhost:8790/ — three columns from the first tap to the end:
 * phone 1 (the DALACOM app, subscriber) | «Что происходит внутри» | phone 2 (the same app, installer). See web/stand/main.tsx.
 *   npm run stand            (the portal must run on :8787 — npm start / npm run start:all)
 * The page is /stand/ of the portal's build; every other request (the app, the APIs, the live stream /dalacom/v1/stream)
 * is passed to the portal as it is. The second phone opens on 127.0.0.1:8790 — another origin, so it keeps its own sign-in.
 * The portal at :8787/app/ stays one phone, as it should be.
 */
import http from "node:http";

const PORT = Number(process.env.STAND_PORT ?? 8790);
const TARGET = Number(process.env.PORT ?? 8787);
http.createServer((req, res) => {
  let path = req.url ?? "/";
  if (path === "/" || path.startsWith("/?")) path = `/stand/${path.slice(1)}`;
  const up = http.request({ host: "localhost", port: TARGET, path, method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Портал DALACOM на порту ${TARGET} не отвечает. Запустите его: npm start`);
  });
  res.on("close", () => { if (!res.writableEnded) up.destroy(); });   // the live stream ends with the page
  req.pipe(up);
}).listen(PORT, () => console.log(`Демо-стенд: http://localhost:${PORT}/ (три экрана; портал :${TARGET})`));
