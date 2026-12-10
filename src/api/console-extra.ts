/**
 * Console additions (handoff OSS/WFM 08.12 + the user's list of 10.12):
 *  GET  /atlas                     — «Атлас сети» (screen 3): nodes, ОРК, ports, houses (src/domain/atlas.ts)       read: techNetwork
 *  GET  /orders/:id/service-test   — «Подтверждение системы» of the installation: the autotest result (TMF653)     read: order
 *  GET  /tariffs/plan-options      — what a new plan may use: contract terms, OSS speed profiles                   public, like /tariffs
 *  POST /tariffs                   — a new internet plan: TMF620 ProductOffering per term + ProductOfferingPrice    function: catalog
 * Mounted under INTERNAL_BASE next to dalacomRouter; rights are checked by gate.ts.
 */
import express, { type Request, type Response } from "express";
import { tx } from "../db.ts";
import { idemCheck, idemStore } from "../engine/idempotency.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { C } from "../domain/common.ts";
import { atlasView } from "../domain/atlas.ts";
import { serviceTestOf } from "../domain/workorders.ts";
import { createPlan, PLAN_TERMS, speedProfiles } from "../domain/catalog.ts";

const h = (fn: (req: Request, res: Response) => any) => async (req: Request, res: Response, next: any) => {
  try { const out = await fn(req, res); if (!res.headersSent) res.json(out); } catch (e) { next(e); }
};

export function consoleRouter() {
  const r = express.Router();
  r.get("/atlas", h(() => atlasView()));
  r.get("/orders/:id/service-test", h((req) => {
    const o = repo.get(C.order[0], C.order[1], String(req.params.id));
    if (!o) throw new TmfError(404, `Заказ ${req.params.id} не найден`, "Not Found", "NOT_FOUND");
    const pid = (o.productOrderItem ?? []).map((i: any) => i.product?.id).find(Boolean);
    return pid ? serviceTestOf(pid) : null;
  }));
  r.get("/tariffs/plan-options", h(() => ({ terms: PLAN_TERMS.map(([months, suffix, label]) => ({ months, suffix, label })), profiles: speedProfiles() })));
  r.post("/tariffs", h(async (req, res) => {
    const key = req.header("Idempotency-Key") ?? undefined;
    const body = { body: req.body ?? {} };
    const out = await tx(() => {
      const replay = idemCheck("dalacom:plan", key, body);
      if (replay) return { replay: true, body: replay.body };
      const result = createPlan(req.body ?? {});
      idemStore("dalacom:plan", key, body, 201, result, result.popId);
      return { replay: false, body: result };
    });
    if (out.replay) res.setHeader("Idempotent-Replayed", "true");
    res.status(201).json(out.body);
  }));
  return r;
}
