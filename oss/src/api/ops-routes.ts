/**
 * Техучёт OSS: каталог (TMF634), цепочка «подключён к» и ресурсы (TMF639), заказы на ресурс (TMF652), плановые работы (TMF655),
 * обращения абонентов из CRM (события TMF621), «Требует внимания» — расхождения учёта.
 * Права — TMF672 сотрудника: инженер сети — каталог, заказы на ресурс, плановые работы; чтение — оператору и руководству.
 */
import type { Express, Request, Response, NextFunction } from 'express';
import type { createService, Ctx } from '../core/service.ts';
import { fail } from '../core/errors.ts';
import { ROLES, type RoleId } from '../core/roles.ts';
import * as acc from '../core/access.ts';
import { RO_TYPES, EXIT_REASONS, ACCEPTANCE_RULE } from '../core/techacc.ts';

type Svc = ReturnType<typeof createService>;

export function registerOps(app: Express, svc: Svc, whoOf: (req: Request) => acc.Employee, systemOf: (req: Request, allowed: 'orders') => string) {
  const a = svc.assurance;
  const ta = a.ta;
  const ctxOf = (e: acc.Employee, tool: string): Ctx => ({ channel: 'staff', tool, actor: `${ROLES[e.role].name} ${e.givenName} ${e.familyName} (${e.login})` });
  const ok = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { res.json({ ok: true, ...(fn(req) as object) }); } catch (err) { next(err); } };
  const raw = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { res.json(fn(req)); } catch (err) { next(err); } };
  const see = (req: Request, roles: RoleId[], what: string) => {
    const e = whoOf(req);
    if (e.role !== 'admin' && !roles.includes(e.role)) fail('FORBIDDEN', `Раздел «${what}» не входит в права роли «${ROLES[e.role].name}».`);
    return e;
  };
  const write = (req: Request, fn: string) => { const e = whoOf(req); acc.requireFunction(e.role, fn); return ctxOf(e, fn); };
  const READERS: RoleId[] = ['noc', 'engineer', 'viewer'];

  /* Каталог ресурсов (TMF634) и цепочка */
  app.get('/api/ops/catalog', ok((req) => { see(req, READERS, 'Каталог'); return ta.catalog(); }));
  app.post('/api/ops/catalog', ok((req) => ta.createSpec(write(req, 'catalog_manage'), req.body ?? {})));
  app.post('/api/ops/catalog/:id/lifecycle', ok((req) => ta.setSpecLifecycle(write(req, 'catalog_manage'), String(req.params.id), String(req.body?.status ?? ''))));
  app.get('/api/ops/chain/:id', ok((req) => { whoOf(req); return { chain: ta.chain(String(req.params.id)) }; }));
  app.get('/api/ops/resources', ok((req) => { see(req, READERS, 'Ресурсы'); return { resources: ta.resources() }; }));
  app.get('/api/ops/resource/:id', ok((req) => { see(req, READERS, 'Ресурсы'); return { resource: ta.resourceView(String(req.params.id)) }; }));
  // Приёмочные измерения — шаг ввода по заказу на ресурс (TMF653, BPMN 12)
  app.post('/api/ops/resource/:id/measure', ok((req) => ta.measure(write(req, 'resource_order_manage'), String(req.params.id), req.body?.value)));

  /* Заказы на ресурс (TMF652) */
  app.get('/api/ops/resource-orders', ok((req) => { see(req, READERS, 'Заказы на ресурс'); return { orders: ta.resourceOrders(), types: RO_TYPES, exit_reasons: EXIT_REASONS, acceptance_rule: ACCEPTANCE_RULE }; }));
  app.post('/api/ops/resource-orders', ok((req) => ta.createResourceOrder(write(req, 'resource_order_manage'), req.body ?? {})));
  app.post('/api/ops/resource-orders/:id/act', ok((req) => ta.roAct(write(req, 'resource_order_manage'), String(req.params.id), req.body ?? {})));

  /* Плановые работы (TMF655) */
  app.get('/api/ops/change-requests', ok((req) => { see(req, READERS, 'Плановые работы'); return { change_requests: ta.changeRequests() }; }));
  app.post('/api/ops/change-requests', ok((req) => ta.createChangeRequest(write(req, 'change_request_manage'), req.body ?? {})));
  app.post('/api/ops/change-requests/:id/act', ok((req) => ta.crAct(write(req, 'change_request_manage'), String(req.params.id), req.body ?? {})));

  /* Диспетчерская: «Требует внимания» — расхождения учёта (правило 35, макет DSC-017) */
  app.get('/api/oss/attention', ok((req) => { see(req, ['noc'], 'Диспетчерская'); return { discrepancies: a.attention() }; }));

  /* Обращение абонента из CRM: события TMF621 TroubleTicket (CRM — токен модуля заказов) */
  app.post('/api/integration/trouble-ticket-events', ok((req) => {
    const sys = systemOf(req, 'orders');
    return a.troubleTicketEvent({ channel: 'integration', tool: 'POST /trouble-ticket-events', actor: `integration:${sys}` }, req.body ?? {});
  }));

  /* ── TM Forum REST ── */
  app.get('/tmf-api/resourceCatalog/v5/resourceSpecification', raw(() => ta.tmfSpecs()));
  app.get('/tmf-api/resourceCatalog/v5/resourceSpecification/:id', raw((req) => ta.tmfSpec(String(req.params.id))));
  app.get('/tmf-api/resourceOrdering/v4/resourceOrder', raw((req) => {
    let list = ta.resourceOrders().map((o) => ta.tmfResourceOrder(o.id));
    if (req.query.state) list = list.filter((x) => x.state === String(req.query.state));
    return list;
  }));
  app.get('/tmf-api/resourceOrdering/v4/resourceOrder/:id', raw((req) => ta.tmfResourceOrder(String(req.params.id))));
  app.get('/tmf-api/changeManagement/v4/changeRequest', raw((req) => {
    let list = ta.changeRequests().map((c) => ta.tmfChangeRequest(c.id));
    if (req.query.status) list = list.filter((x) => x.status === String(req.query.status));
    return list;
  }));
  app.get('/tmf-api/changeManagement/v4/changeRequest/:id', raw((req) => ta.tmfChangeRequest(String(req.params.id))));
  app.get('/tmf-api/resourceInventoryManagement/v4/resource/:id', (req, res, next) => {
    try { if (!ta.element(String(req.params.id))) return next(); res.json(ta.tmfResource(String(req.params.id))); } catch (err) { next(err); }
  });
}
