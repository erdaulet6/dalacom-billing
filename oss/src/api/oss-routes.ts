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
import { accountOfOrder } from '../core/billing-client.ts';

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
  // 15.12: рабочее место диспетчера аварий — смотрят оператор (диспетчер), инженер сети, контакт-центр (CRM) и руководство; действия — по ролям, проверка на сервере
  const SEE: RoleId[] = ['noc', 'viewer', 'engineer', 'crm_manager'];
  app.get('/api/oss/faults', ok((req) => { see(req, SEE, 'Аварии'); return a.faults(); }));
  app.get('/api/oss/problem/:id', ok((req) => { see(req, SEE, 'Аварии'); return { problem: a.problemView(String(req.params.id)) }; }));
  app.get('/api/oss/problem/:id/history', ok((req) => { see(req, SEE, 'Аварии'); return { history: a.problemHistory(String(req.params.id)) }; }));
  const DISPATCH = ['accept', 'dispatch', 'assign', 'set_eta', 'cancel', 'hold', 'resume', 'confirm_close', 'reopen', 'confirm_cause'];
  const TECH = ['diagnose', 'remote_fix', 'to_verify', 'verify'];
  app.post('/api/oss/problem/:id/desk', ok((req) => {
    const e = whoOf(req);
    const b = req.body ?? {};
    const act = String(b.action ?? '');
    const allowed = e.role === 'admin' || (e.role === 'noc' && (DISPATCH.includes(act) || TECH.includes(act))) || (e.role === 'engineer' && TECH.includes(act));
    if (!allowed) fail('FORBIDDEN', `Действие «${act}» не входит в права роли «${ROLES[e.role].name}». Приём, выезд и закрытие — диспетчер (оператор центра управления); диагностика и проверка — также инженер сети.`);
    return a.deskAct(ctxOf(e, `problem_${act}`), String(req.params.id), b);
  }));
  app.post('/api/oss/problems', ok((req) => { const e = see(req, ['noc'], 'Создание аварии'); return a.createProblem(ctxOf(e, 'problem_create'), req.body ?? {}); }));
  app.get('/api/oss/problem-targets', ok((req) => { see(req, ['noc', 'engineer'], 'Аварии'); return a.problemTargets(); }));
  app.post('/api/oss/problems/simulate', ok((req) => {
    const e = whoOf(req);
    if (e.role !== 'admin') fail('FORBIDDEN', 'Симуляция аварий — только администратор демо-стенда.');
    return a.simulate({ ...ctxOf(e, 'problem_simulate'), channel: 'staff' }, String(req.body?.scenario ?? ''), String(req.body?.target ?? ''));
  }));
  app.get('/api/oss/problem-settings', ok((req) => { see(req, SEE, 'Аварии'); return { settings: a.problemSettings(), proposal: ['warnPct', 'massThreshold', 'corrWindowMin'] }; }));
  app.post('/api/oss/problem-settings', ok((req) => {
    const e = whoOf(req);
    if (e.role !== 'admin') fail('FORBIDDEN', 'Нормативы аварий меняет только администратор.');
    return a.saveProblemSettings(ctxOf(e, 'problem_settings'), req.body ?? {});
  }));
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
  // 15.12: «Сеть → Обзор» — технический дашборд: руководство, инженер сети, диспетчер (оператор), администратор
  const NET: RoleId[] = ['viewer', 'engineer', 'noc'];
  app.get('/api/oss/net-overview', ok((req) => { see(req, NET, 'Обзор сети'); return svc.netOverview.compute(String(req.query.territory ?? 'KZ'), String(req.query.period ?? 'month')); }));
  app.get('/api/oss/net-overview/box/:id', ok((req) => {
    see(req, NET, 'Обзор сети');
    return svc.netOverview.box(String(req.params.id)) ?? fail('ELEMENT_NOT_FOUND', `ОРК ${req.params.id} не найдена в учёте.`);
  }));
  // 15.12: «Атлас сети» — те, кто видит техучёт сети (оператор, инженер, руководство) и администратор; ФИО абонента — по роли (в модуле)
  const ATL: RoleId[] = ['noc', 'engineer', 'viewer'];
  const bboxOf = (v: unknown) => { const a = String(v ?? '').split(',').map(Number); return a.length === 4 && a.every(Number.isFinite) ? a : null; };
  const simOf = (req: Request) => req.query.sim === '1';
  app.get('/api/oss/atlas', ok((req) => { see(req, ATL, 'Атлас сети'); return svc.atlas.view(String(req.query.territory ?? 'KZ'), bboxOf(req.query.bbox), simOf(req)); }));
  app.get('/api/oss/atlas/search', ok((req) => { const e = see(req, ATL, 'Атлас сети'); return { results: svc.atlas.search(String(req.query.q ?? ''), String(req.query.territory ?? 'KZ'), e.role) }; }));
  app.get('/api/oss/atlas/locate/:kind/:id', ok((req) => { see(req, ATL, 'Атлас сети'); return { target: svc.atlas.locate(String(req.params.kind), String(req.params.id)) }; }));
  app.get('/api/oss/atlas/object/:kind/:id', ok((req) => {
    const e = see(req, ATL, 'Атлас сети');
    return { object: svc.atlas.object(String(req.params.kind), String(req.params.id), e.role) ?? fail('ELEMENT_NOT_FOUND', `Объект ${req.params.id} не найден в учёте.`) };
  }));
  app.get('/api/oss/atlas/trace/:id', ok((req) => { see(req, ATL, 'Атлас сети'); return { trace: svc.atlas.trace(String(req.params.id), simOf(req)) }; }));
  app.get('/api/oss/atlas/dependents/:id', ok((req) => { see(req, ATL, 'Атлас сети'); return { dependents: svc.atlas.dependents(String(req.params.id), simOf(req)) }; }));
  // демо-стенд: смоделированные участки (SIMULATED) — строит и убирает только администратор; исполнительная схема не меняется
  app.post('/api/oss/atlas/simulation', ok((req) => { const e = whoOf(req); if (e.role !== 'admin') fail('FORBIDDEN', 'Симуляцию участков включает администратор демо-стенда.'); return svc.atlas.simulate(ctxOf(e, 'atlas_simulation')); }));
  app.delete('/api/oss/atlas/simulation', ok((req) => { const e = whoOf(req); if (e.role !== 'admin') fail('FORBIDDEN', 'Симуляцию участков убирает администратор демо-стенда.'); return svc.atlas.clearSim(ctxOf(e, 'atlas_simulation')); }));
  // лицевой счёт услуги — из биллинга по запросу (база счетов в OSS не дублируется); видят роли с доступом к данным абонента
  app.get('/api/oss/atlas/account/:order', async (req, res, next) => {
    try {
      const e = whoOf(req);
      if (!['admin', 'noc', 'crm_manager'].includes(e.role)) fail('FORBIDDEN', 'Лицевой счёт абонента не входит в права роли.');
      res.json({ ok: true, billing: await accountOfOrder(String(req.params.order)) });
    } catch (err) { next(err); }
  });

  /* 15.12: конструктор сети — заводит и правит сеть инженер сети (и администратор); смотрят инженер, оператор, руководство */
  const ED = (req: Request) => { const e = whoOf(req); if (!['admin', 'engineer'].includes(e.role)) fail('FORBIDDEN', 'Конструктор сети — права инженера сети.'); return ctxOf(e, 'network_constructor'); };
  const N = svc.netEdit; const B = (req: Request) => (req.body ?? {}) as any;
  app.get('/api/oss/net-edit/lists', ok((req) => { see(req, ['engineer', 'noc', 'viewer'], 'Конструктор сети'); return N.lists(req.query.locality ? String(req.query.locality) : undefined); }));
  app.get('/api/oss/net-edit/fibers/:cable', ok((req) => { see(req, ['engineer', 'noc', 'viewer'], 'Конструктор сети'); return N.fibers(String(req.params.cable)); }));
  app.post('/api/oss/net-edit/locality', ok((req) => N.createLocality(ED(req), B(req))));
  app.post('/api/oss/net-edit/street', ok((req) => N.createStreet(ED(req), B(req))));
  app.post('/api/oss/net-edit/building', ok((req) => N.createBuilding(ED(req), B(req))));
  app.post('/api/oss/net-edit/serving-box', ok((req) => N.setServingBox(ED(req), B(req))));
  app.post('/api/oss/net-edit/olt', ok((req) => N.saveOlt(ED(req), B(req))));
  app.post('/api/oss/net-edit/pon', ok((req) => N.savePon(ED(req), B(req))));
  app.post('/api/oss/net-edit/structure', ok((req) => N.saveStructure(ED(req), B(req))));
  app.post('/api/oss/net-edit/splitter', ok((req) => N.saveSplitter(ED(req), B(req))));
  app.post('/api/oss/net-edit/box', ok((req) => N.saveBox(ED(req), B(req))));
  app.post('/api/oss/net-edit/port', ok((req) => N.setPort(ED(req), B(req))));
  app.post('/api/oss/net-edit/cable', ok((req) => N.saveCable(ED(req), B(req))));
  app.delete('/api/oss/net-edit/cable/:id', ok((req) => N.deleteCable(ED(req), String(req.params.id))));
  app.post('/api/oss/net-edit/fibers', ok((req) => N.setFibers(ED(req), B(req))));
  app.post('/api/oss/net-edit/line', ok((req) => N.recordLine(ED(req), { ...B(req), source: 'manual' })));
  app.post('/api/oss/net-edit/zone', ok((req) => N.saveZone(ED(req), B(req))));
  app.delete('/api/oss/net-edit/zone/:id', ok((req) => N.deleteZone(ED(req), String(req.params.id))));
  app.get('/api/oss/atlas/qualify/:id', ok((req) => { see(req, ATL, 'Атлас сети'); return { qualification: svc.atlas.qualify(String(req.params.id)) }; }));
  app.post('/api/oss/net-overview/settings', ok((req) => {
    const e = whoOf(req);
    if (e.role !== 'admin') fail('FORBIDDEN', 'Пороги загрузки ОРК меняет администратор.');
    try { return { settings: svc.netOverview.saveSettings(req.body ?? {}) }; } catch (err) { fail('VALIDATION_ERROR', (err as Error).message); }
  }));

  /* ── TM Forum ── */
  const raw = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { res.json(fn(req)); } catch (err) { next(err); } };
  app.get('/tmf-api/serviceProblemManagement/v5/serviceProblem', raw((req) => {
    // TMF630: несколько значений через запятую — «или»; отбор до сборки, список открытых биллинг читает раз в 5 секунд
    let list = a.listProblemIds(req.query.status ? String(req.query.status).split(',') : undefined).map((id) => a.tmfProblem(id));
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
