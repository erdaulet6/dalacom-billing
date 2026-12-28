/** /dalacom/v1/stand/* — the demo stand with real phones (src/domain/showroom.ts). Public like the stand page itself: the proof is the
 *  secret of the stand (X-Stand-Key), of the QR code or of the linked phone (X-Show-Key). */
import type { Request, Router } from "express";
import { TmfError } from "../engine/repo.ts";
import type { AppSession } from "../appAuth.ts";
import { accountEvents, insideView } from "../domain/inside.ts";
import { answerInvite, inviteShow, joinShow, leaveShow, myInvite, openShow, pushShow, showAccount, showState, unlinkShow } from "../domain/showroom.ts";

export function showroomRoutes(r: Router, h: (fn: (req: Request) => any) => any, sessionOf: (req: Request) => AppSession | undefined) {
  const id = (req: Request) => String(req.params.id), key = (req: Request) => String(req.header("x-stand-key") ?? ""), client = (req: Request) => String(req.ip ?? "").slice(0, 64);
  const app = (req: Request) => { const a = sessionOf(req); if (!a) throw new TmfError(401, "Войдите по номеру телефона", "Unauthorized", "AUTH_REQUIRED"); return a; };
  r.post("/stand/session", h((req) => openShow(client(req))));
  r.get("/stand/session/:id/state", h((req) => showState(id(req), key(req), { sub: Number(req.query.sub) || 0, inst: Number(req.query.inst) || 0 })));
  r.get("/stand/session/:id/inside", h((req) => insideView(showAccount(id(req), key(req)))));
  r.get("/stand/session/:id/events", h((req) => accountEvents(showAccount(id(req), key(req)), Math.max(0, Number(req.query.after ?? 0) || 0))));
  r.post("/stand/session/:id/invite", h((req) => inviteShow(id(req), key(req), req.body?.side, req.body?.phone)));
  r.post("/stand/session/:id/unlink", h((req) => unlinkShow(id(req), key(req), req.body?.side)));
  r.post("/stand/join", h((req) => joinShow(String(req.body?.token ?? ""), client(req))));
  r.post("/stand/push", h((req) => pushShow(String(req.header("x-show-key") ?? ""), req.body, req.header("x-app-token") || undefined)));
  r.post("/stand/leave", h((req) => leaveShow(String(req.header("x-show-key") ?? ""))));
  r.get("/app/stand-invite", h((req) => myInvite(app(req))));
  r.post("/app/stand-invite", h((req) => answerInvite(app(req), req.body?.id, req.body?.accept === true)));
}
