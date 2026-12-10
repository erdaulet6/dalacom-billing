/**
 * One portal: the billing server (this one) also serves the DALACOM tech-accounting module (OSS + УТО, TELCO IN A DAY)
 * from the same origin, so the console shows it in its own menu and the module's session cookie works in the frame.
 *   /oss/*            → TECH_URL/*      (the module's built web app, opened as /oss/?embed=1#/<page>)
 *   /api/*            → TECH_URL/api/*  (its REST, SSE /api/stream; billing itself has no /api routes)
 *   /brand/*, /fonts/* that billing does not have → the module (its intro and icons)
 * Raw streams both ways (mounted before express.json): bodies, Set-Cookie and SSE pass unchanged.
 * Access: the module checks its own session (HttpOnly dl_session) and TMF672 rights; billing opens that session at
 * sign-in through POST /api/auth/sso with its system token (see ossSignIn) — passwords never cross systems.
 */
import http from "node:http";
import https from "node:https";
import type { NextFunction, Request, Response } from "express";
import { OSS } from "./config.ts";

const target = () => new URL(OSS.techUrl);

function forward(req: Request, res: Response, path: string) {
  const t = target();
  const lib = t.protocol === "https:" ? https : http;
  const headers = { ...req.headers, host: t.host };
  delete headers["accept-encoding"];        // keep SSE and JSON plain through the proxy
  const up = lib.request({ protocol: t.protocol, hostname: t.hostname, port: t.port, method: req.method, path, headers }, (r) => {
    res.status(r.statusCode ?? 502);
    for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && k !== "transfer-encoding" && k !== "connection") res.setHeader(k, v as any);
    if (String(r.headers["content-type"] ?? "").startsWith("text/event-stream")) res.flushHeaders();
    r.pipe(res);
  });
  up.on("error", () => {
    if (res.headersSent) return res.end();
    res.status(502).type("html").send(`<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;padding:32px;color:#334">
      <b>Техучёт и УТО недоступны</b><p>Модуль техучёта DALACOM (${OSS.techUrl}) не отвечает. Запустите его: <code>npm start</code> в папке dalacom-tech-accounting.</p>`);
  });
  req.on("aborted", () => up.destroy());
  res.on("close", () => up.destroy());
  req.pipe(up);
}

export function techProxy() {
  return (req: Request, res: Response, next: NextFunction) => {
    const url = req.originalUrl;
    if (url === "/oss") return res.redirect(301, "/oss/?embed=1");
    if (url.startsWith("/oss/")) return forward(req, res, url.slice(4));
    if (url === "/api" || url.startsWith("/api/") || url.startsWith("/api?")) return forward(req, res, url);
    next();
  };
}

/** after billing's own static files: brand and font files only the module has */
export function techAssets() {
  return (req: Request, res: Response, next: NextFunction) => {
    if ((req.method === "GET" || req.method === "HEAD") && /^\/(brand|fonts)\//.test(req.path)) return forward(req, res, req.originalUrl);
    next();
  };
}

/**
 * Open a module session for a billing employee: POST {TECH_URL}/api/auth/sso with billing's system token.
 * Returns the module's Set-Cookie header (to hand to the browser), or null when the module is down / has no such employee.
 */
export async function ossSignIn(techLogin: string): Promise<{ cookie: string; user: any } | null> {
  try {
    const r = await fetch(`${OSS.techUrl}/api/auth/sso`, {
      method: "POST", signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${OSS.techToken}` },
      body: JSON.stringify({ login: techLogin }),
    });
    if (!r.ok) return null;
    const cookie = r.headers.get("set-cookie");
    const j: any = await r.json();
    return cookie ? { cookie, user: j.user } : null;
  } catch { return null; }
}

/** is the module session in this browser's cookie still valid (and whose is it)? null: no session or module down */
export async function ossSession(cookieHeader: string | undefined): Promise<string | null> {
  if (!cookieHeader || !/(^|;\s*)dl_session=[^;]/.test(cookieHeader)) return null;
  try {
    const r = await fetch(`${OSS.techUrl}/api/auth/me`, { headers: { cookie: cookieHeader }, signal: AbortSignal.timeout(2000) });
    if (!r.ok) return null;
    const j: any = await r.json();
    return j?.user?.login ?? null;
  } catch { return null; }
}

/** close the module session that rides along in the browser's cookie */
export async function ossSignOut(cookieHeader: string | undefined) {
  if (!cookieHeader) return;
  try { await fetch(`${OSS.techUrl}/api/auth/logout`, { method: "POST", headers: { cookie: cookieHeader }, signal: AbortSignal.timeout(2000) }); } catch { /* module down: its session expires by itself */ }
}
