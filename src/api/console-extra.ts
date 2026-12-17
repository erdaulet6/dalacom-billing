/**
 * Console additions (handoff OSS/WFM 08.12 + the user's list of 10.12):
 *  GET  /atlas                     — «Атлас сети» (screen 3): nodes, ОРК, ports, houses (src/domain/atlas.ts)       read: techNetwork
 *  GET  /accounts/by-tech-order/:id — 15.12: лицевой счёт по заказу техучёта (продукт TMF637 с techOrderId → billingAccount TMF666); для OSS (SYS-oss) и сотрудников с правом «Лицевые счета» — база счетов в OSS не копируется
 *  GET  /orders/:id/service-test   — «Подтверждение системы» of the installation: the autotest result (TMF653)     read: order
 *  GET  /tariffs/plan-options      — what a new plan may use: contract terms, OSS speed profiles                   public, like /tariffs
 *  POST /tariffs                   — a new internet plan: TMF620 ProductOffering per term + ProductOfferingPrice    function: catalog
 * Mounted under INTERNAL_BASE next to dalacomRouter; rights are checked by gate.ts.
 */
import { actor } from "../actor.ts";
import { addOption, createOption, MODES, optionsCatalog, PROFILE_FIELDS, profiles, publishOption, retryOption, saveProfile, stopOption, updateOption } from "../domain/fulfilment.ts";
import { createPromotion, internetOfferings, optionsView, PROMO_SEGMENTS, promotionsView, setOptionTariffs, updatePromotion } from "../domain/promoAdmin.ts";
import express, { type Request, type Response } from "express";
import { tx } from "../db.ts";
import { idemCheck, idemStore } from "../engine/idempotency.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { C } from "../domain/common.ts";
import { atlasView } from "../domain/atlas.ts";
import { serviceTestOf } from "../domain/workorders.ts";
import { charOf, getAccount } from "../domain/accounts.ts";
import { createPlan, PLAN_TERMS, speedProfiles } from "../domain/catalog.ts";

const h = (fn: (req: Request, res: Response) => any) => async (req: Request, res: Response, next: any) => {
  try { const out = await fn(req, res); if (!res.headersSent) res.json(out); } catch (e) { next(e); }
};

export function consoleRouter() {
  const r = express.Router();
  r.get("/atlas", h(() => atlasView()));
  r.get("/accounts/by-tech-order/:id", h((req) => {
    const id = String(req.params.id).toUpperCase();
    const prods = repo.list(C.product[0], C.product[1], (p: any) => String(charOf(p, "techOrderId") ?? "").toUpperCase() === id);
    if (!prods.length) throw new TmfError(404, `Заказ техучёта ${id} не связан с лицевым счётом в биллинге`, "Not Found", "NOT_FOUND");
    const p = prods.find((x: any) => !["terminated", "cancelled"].includes(x.status)) ?? prods[0];
    const a = p.billingAccount?.id ? getAccount(p.billingAccount.id) : null;
    return { tech_order_id: id, account: { id: p.billingAccount?.id ?? null, name: p.billingAccount?.name ?? null, state: (a as any)?.state ?? (a as any)?.status ?? null },
      product: { id: p.id, name: p.name ?? null, status: p.status } };
  }));
  r.get("/orders/:id/service-test", h((req) => {
    const o = repo.get(C.order[0], C.order[1], String(req.params.id));
    if (!o) throw new TmfError(404, `Заказ ${req.params.id} не найден`, "Not Found", "NOT_FOUND");
    const pid = (o.productOrderItem ?? []).map((i: any) => i.product?.id).find(Boolean);
    return pid ? serviceTestOf(pid) : null;
  }));
  /* 15.12: акции (TMF671) и опции — правка из консоли, право «Каталог» (gate.ts) */
  r.get("/promotions/editor", h(() => ({ promotions: promotionsView(), offerings: internetOfferings(), options: optionsView(), segments: PROMO_SEGMENTS })));
  r.post("/promotions", h(async (_req, res) => { const out = await tx(() => createPromotion(_req.body ?? {})); res.status(201).json(out); }));
  r.post("/promotions/:id", h((req) => tx(() => updatePromotion(String(req.params.id), req.body ?? {}))));
  r.post("/options/:id/tariffs", h((req) => tx(() => setOptionTariffs(String(req.params.id), req.body ?? {}))));
  /* 15.12: «Новая опция» в едином каталоге (TMF620) и способ предоставления; профили активации; опции абонента (подключить, отключить, повторить) */
  r.get("/options/catalog", h(() => ({ options: optionsCatalog(), profiles: profiles(), modes: MODES, fields: PROFILE_FIELDS, offerings: internetOfferings() })));
  r.post("/options", h(async (req, res) => { const out = await tx(() => createOption(req.body ?? {})); res.status(201).json(out); }));
  r.post("/options/:id", h((req) => tx(() => updateOption(String(req.params.id), req.body ?? {}))));
  r.post("/options/:id/publish", h((req) => tx(() => publishOption(String(req.params.id), req.body?.on !== false))));
  r.get("/activation-profiles", h(() => ({ profiles: profiles(), modes: MODES, fields: PROFILE_FIELDS })));
  r.post("/activation-profiles", h(async (req, res) => { const out = await tx(() => saveProfile(req.body ?? {})); res.status(201).json(out); }));
  r.post("/activation-profiles/:id", h((req) => tx(() => saveProfile(req.body ?? {}, String(req.params.id)))));
  const who = (_req: any) => actor().name || "сотрудник";
  r.post("/products/:id/options", h((req) => tx(() => addOption(String(req.params.id), String(req.body?.offeringId ?? ""), Number(req.body?.quantity ?? 1), who(req)))));
  r.post("/products/:id/option-off", h((req) => tx(() => stopOption(String(req.params.id), who(req)))));
  r.post("/products/:id/option-retry", h((req) => tx(() => retryOption(String(req.params.id), who(req)))));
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
