import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const api = `http://localhost:${process.env.PORT ?? 8787}`;
/** every page checks once that it is not an old copy from the browser's cache (web/fresh.js) */
const fresh = (): Plugin => ({ name: "dalacom-fresh", apply: "build",
  transformIndexHtml: () => [{ tag: "script", children: readFileSync("web/fresh.js", "utf8").replace(/^\/\*[\s\S]*?\*\/\s*/, ""), injectTo: "body" }] });
export default defineConfig({
  root: "web",
  publicDir: "../public",
  plugins: [react(), fresh()],
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 700 /* the intro carries three.js; it loads only when the intro plays */, rollupOptions: {
    input: { main: "web/index.html", app: "web/app/index.html", map: "web/map/index.html", stand: "web/stand/index.html", intro: "web/intro/intro.ts" },
    // the brand intro keeps a stable address: the static site (/site/) loads it too, via /brand/intro-boot.js
    output: { entryFileNames: (c) => (c.name === "intro" ? "brand/intro.js" : "assets/[name]-[hash].js") },
  } },
  server: { port: 5173, proxy: { "/tmf-api": api, "/dalacom": api, "/swagger-ui": api } },
});
