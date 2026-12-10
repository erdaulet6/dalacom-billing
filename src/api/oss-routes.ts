/**
 * Экраны 5, 6, 7, 10 пакета OSS/WFM. Кто что видит — «Матрица доступа» README пакета:
 *   7 Аварии         — Оператор центра управления (действия), Руководство (только чтение).
 *   5 Ограничения    — Оператор (правит белый список), Руководство (только чтение).
 *   6 Загрузки       — Инженер сети (загружает), Оператор (разбирает расхождения).
 *   10 Обзор         — Руководство.
 * Наружу — TMF656 v5 ServiceProblem, TMF642 v5 Alarm и белый список как LogicalResource TMF639.
 */
import type { Express, Request, Response, NextFunction } from 'express';
import type { createService, Ctx } from '../core/service.ts';
import { fail } from '../core/errors.ts';
import { ROLES, type RoleId } from '../core/roles.ts';
import * as acc from '../core/access.ts';
import { settingsView } from '../core/settings.ts';

type Svc = ReturnType<typeof createService>;

export function registerOss(app: Express, svc: Svc, whoOf: (req: Request) => acc.Employee) {
  const a = svc.assurance;
  const ctxOf = (e: acc.Employee, tool: string): Ctx => ({ channel: 'staff', tool, actor: `${ROLES[e.role].name} ${e.givenName} ${e.familyName} (${e.login})` });
  const ok = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    try { res.json({ ok: true, ...(fn(req) as object) }); } catch (err) { next(err); }
  };
  const see = (req: Request, roles: RoleId[], what: string) => {
    const e = whoOf(req);
    if (e.role !== 'admin' && !roles.includes(e.role)) fail('FORBIDDEN', `Раздел «${what}» не входит в права роли «${ROLES[e.role].name}».`);
    return e;
  };

  /* 7. Аварии */
  app.get('/api/oss/faults', ok((req) => { see(req, ['noc', 'viewer'], 'Аварии'); return a.faults(); }));
  app.get('/api/oss/problem/:id', ok((req) => { see(req, ['noc', 'viewer'], 'Аварии'); return { problem: a.problemView(String(req.params.id)) }; }));
  app.post('/api/oss/problem/:id/act', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'problem_manage');
    const b = req.body ?? {};
    return a.problemAct(ctxOf(e, `problem_${String(b.action)}`), String(req.params.id), b);
  }));

  /* 5. Ограничения и белый список */
  app.get('/api/oss/limits', ok((req) => { see(req, ['noc', 'viewer'], 'Ограничения'); return a.limits(); }));
  app.post('/api/oss/whitelist', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'whitelist_manage');
    const b = req.body ?? {};
    return a.setWhitelist(ctxOf(e, 'whitelist_manage'), Array.isArray(b.entries) ? b.entries : [], b.note);
  }));

  /* 6. Загрузки и расхождения */
  app.get('/api/oss/uploads', ok((req) => { see(req, ['noc', 'engineer'], 'Загрузки'); return a.uploads(); }));
  app.post('/api/oss/uploads', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'upload_document');
    const b = req.body ?? {};
    if (String(b.content ?? '').length > 2 * 1024 * 1024) fail('VALIDATION_ERROR', 'Файл больше 2 МБ.');
    return a.upload(ctxOf(e, 'upload_document'), { doc_type: String(b.doc_type ?? ''), file_name: String(b.file_name ?? ''), content: String(b.content ?? ''), title: b.title });
  }));
  app.get('/api/oss/template/:type', (req, res, next) => {
    try {
      see(req, ['noc', 'engineer'], 'Загрузки');
      const t = a.TEMPLATES[String(req.params.type)] ?? fail('ELEMENT_NOT_FOUND', 'Шаблона нет.');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="template-${String(req.params.type)}.csv"`);
      res.end('﻿' + [t.columns.join(';'), ...t.example].join('\r\n') + '\r\n');
    } catch (err) { next(err); }
  });
  app.post('/api/oss/discrepancy/:id', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'discrepancy_resolve');
    const d = String(req.body?.decision ?? '');
    if (!['fix_account', 'fix_network', 'accept'].includes(d)) fail('VALIDATION_ERROR', 'decision: fix_account | fix_network | accept.');
    return a.resolveDiscrepancy(ctxOf(e, 'discrepancy_resolve'), String(req.params.id), d as 'fix_account');
  }));

  /* Подключение: спрос без покрытия (бриф OSS, «Что хотят видеть»), запросы визита после автотеста, настраиваемые значения пакета */
  app.get('/api/oss/demand', ok((req) => { see(req, ['noc', 'engineer', 'viewer'], 'Спрос без покрытия'); return svc.demandWithoutCoverage(); }));
  app.get('/api/oss/visit-requests', ok((req) => { see(req, ['noc', 'viewer'], 'Заказы'); return svc.visitRequests({ state: req.query.state as string | undefined, order_id: req.query.order_id as string | undefined }); }));
  app.get('/api/oss/settings', ok((req) => { whoOf(req); return { settings: settingsView() }; }));

  /* 10. Обзор */
  app.get('/api/oss/overview', ok((req) => { see(req, ['viewer'], 'Обзор'); return a.overview(); }));

  /* ── TM Forum ── */
  const raw = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { res.json(fn(req)); } catch (err) { next(err); } };
  app.get('/tmf-api/serviceProblemManagement/v5/serviceProblem', raw((req) => {
    let list = a.listProblemIds().map((id) => a.tmfProblem(id));
    if (req.query.status) list = list.filter((x) => x.status === String(req.query.status));
    if (req.query.priority) list = list.filter((x) => String(x.priority) === String(req.query.priority));
    return list;
  }));
  app.get('/tmf-api/serviceProblemManagement/v5/serviceProblem/:id', raw((req) => a.tmfProblem(String(req.params.id))));
  app.get('/tmf-api/alarmManagement/v5/alarm', raw((req) => {
    let list = a.listAlarmIds().map((id) => a.tmfAlarm(id));
    if (req.query.state) list = list.filter((x) => x.state === String(req.query.state));
    return list;
  }));
  app.get('/tmf-api/alarmManagement/v5/alarm/:id', raw((req) => a.tmfAlarm(String(req.params.id))));
  app.get('/tmf-api/resourceInventoryManagement/v4/resource/LR-LIMITED-ACCESS-POLICY', raw(() => a.tmfPolicy()));
}
