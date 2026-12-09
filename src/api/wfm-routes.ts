/**
 * WFM: наряды инсталляторов. Права — TMF672 сотрудника:
 *   Инсталлятор (wfm_execute)                    видит и выполняет только свои наряды: этапы, сканы, фото, подпись, материалы, закрытие.
 *   Руководитель полевой службы (wfm_dispatch)  доска: назначить, переназначить, отложить, вернуть в автоназначение.
 *   Кладовщик (issue_materials)                выдаёт расходники инсталлятору.
 *   Руководитель, ЦУС, инженер — доску видят, ничего не меняют.
 * Для соседних систем — TMF697 v4 WorkOrder и TMF646 v4 Appointment / SearchTimeSlot (только чтение и поиск времени).
 */
import type { Express, Request, Response, NextFunction } from 'express';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { createService, Ctx } from '../core/service.ts';
import { fail } from '../core/errors.ts';
import { ROOT } from '../core/db.ts';
import { ROLES } from '../core/roles.ts';
import * as acc from '../core/access.ts';

type Svc = ReturnType<typeof createService>;
const FILES = resolve(ROOT, 'data', 'wfm');
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export function registerWfm(app: Express, svc: Svc, whoOf: (req: Request) => acc.Employee) {
  const w = svc.wfm;
  const ctxOf = (e: acc.Employee, tool: string): Ctx => ({ channel: 'staff', tool, actor: `${ROLES[e.role].name} ${e.givenName} ${e.familyName} (${e.login})` });
  const ok = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => {
    try { res.json({ ok: true, ...(fn(req) as object) }); } catch (err) { next(err); }
  };
  /** Инсталлятор ограничен своими нарядами; администратор может действовать за любого (installer_id не проверяется). */
  const installerScope = (e: acc.Employee) => (e.role === 'installer' ? (e.installerId ?? fail('FORBIDDEN', 'У учётной записи нет карточки инсталлятора.')) : null);

  app.get('/api/wfm/my', ok((req) => {
    const e = whoOf(req);
    const inst = e.installerId ?? (e.role === 'admin' ? String(req.query.installer ?? 'INST-01') : fail('FORBIDDEN', 'Экран «Мой день» — для инсталлятора.'));
    return w.myDay(inst);
  }));
  app.get('/api/wfm/board', ok((req) => { whoOf(req); return w.board(); }));
  app.get('/api/wfm/wo/:id', ok((req) => {
    const e = whoOf(req);
    const v = w.view(String(req.params.id));
    if (e.role === 'installer' && v.assignment?.installer_id !== e.installerId) fail('FORBIDDEN', `Наряд ${v.id} назначен не вам.`);
    return { work_order: v };
  }));
  app.post('/api/wfm/wo/:id/act', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    const b = req.body ?? {};
    if (b.action === 'complete') return w.complete(ctxOf(e, 'wfm_complete'), String(req.params.id), installerScope(e));
    if (b.action === 'install_ready' || b.action === 'retest') return w.installReady(ctxOf(e, `wfm_${b.action}`), String(req.params.id), installerScope(e), b.action === 'retest');
    return w.act(ctxOf(e, `wfm_${String(b.action)}`), String(req.params.id), installerScope(e), b);
  }));
  app.post('/api/wfm/wo/:id/lead', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_dispatch');
    return w.lead(ctxOf(e, 'wfm_dispatch'), String(req.params.id), req.body ?? {});
  }));
  /** Смена инсталлятора: «Начать смену», «Не выйду», «Не могу продолжить». */
  app.post('/api/wfm/my/shift', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    const inst = e.installerId ?? (e.role === 'admin' ? String(req.body?.installer_id ?? 'INST-01') : fail('FORBIDDEN', 'Смена — у инсталлятора.'));
    return w.shiftAct(ctxOf(e, `wfm_shift_${String(req.body?.action)}`), inst, req.body ?? {});
  }));
  /** Руководитель полевой службы: «Внести отсутствие», «Подтвердить невыход» / «Опаздывает», «Снять с линии», решение по «Не выйду». */
  app.post('/api/wfm/crew/:id', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_dispatch');
    return w.crewAct(ctxOf(e, `wfm_crew_${String(req.body?.action)}`), String(req.params.id), req.body ?? {});
  }));
  app.post('/api/wfm/materials/issue', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'issue_materials');
    const b = req.body ?? {};
    return w.issueMaterials(ctxOf(e, 'issue_materials'), String(b.installer_id ?? ''), b.items ?? {});
  }));
  app.get('/api/wfm/materials/:inst', ok((req) => { whoOf(req); return w.materialsOf(String(req.params.inst)); }));

  /** Фото и подпись: data URL (JPEG/PNG/WebP, до 6 МБ) → файл data/wfm/<наряд>/…; в наряде хранится ссылка. */
  app.post('/api/wfm/upload', ok((req) => {
    const e = whoOf(req);
    acc.requireFunction(e.role, 'wfm_execute');
    const b = req.body ?? {};
    const v = w.view(String(b.work_order ?? ''));
    if (e.role === 'installer' && v.assignment?.installer_id !== e.installerId) fail('FORBIDDEN', `Наряд ${v.id} назначен не вам.`);
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data ?? ''));
    if (!m) fail('VALIDATION_ERROR', 'Нужна картинка JPEG, PNG или WebP.');
    const ext = m![1] === 'jpeg' ? 'jpg' : m![1];
    const buf = Buffer.from(m![2], 'base64');
    if (buf.length > 6 * 1024 * 1024) fail('VALIDATION_ERROR', 'Файл больше 6 МБ.');
    const dir = resolve(FILES, v.id);
    mkdirSync(dir, { recursive: true });
    const name = `${String(b.kind ?? 'photo').replace(/[^a-z_]/g, '')}-${Date.now()}.${ext}`;
    writeFileSync(resolve(dir, name), buf);
    return { url: `/api/wfm/file/${v.id}/${name}` };
  }));
  app.get('/api/wfm/file/:wo/:name', (req, res, next) => {
    try {
      whoOf(req);
      const wo = String(req.params.wo).replace(/[^A-Z0-9-]/gi, '');
      const name = String(req.params.name);
      if (!/^[a-z_]+-\d+\.(jpg|png|webp)$/.test(name)) fail('ELEMENT_NOT_FOUND', 'Файл не найден.');
      const p = resolve(FILES, wo, name);
      if (!existsSync(p)) fail('ELEMENT_NOT_FOUND', 'Файл не найден.');
      res.setHeader('Content-Type', MIME[name.split('.').pop()!] ?? 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.end(readFileSync(p));
    } catch (err) { next(err); }
  });

  /* ── TM Forum: TMF697 v4 Work Order, TMF646 v4 Appointment ── */
  const raw = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { res.json(fn(req)); } catch (err) { next(err); } };
  const pick = (o: Record<string, unknown>, fields?: unknown) => {
    if (!fields) return o;
    const keep = new Set(['id', 'href', '@type', ...String(fields).split(',').map((s) => s.trim())]);
    return Object.fromEntries(Object.entries(o).filter(([k]) => keep.has(k)));
  };
  app.get('/tmf-api/workOrderManagement/v4/workOrder', raw((req) => {
    let list = w.listWorkOrders().map((v) => w.tmfWorkOrder(v.id));
    if (req.query.state) list = list.filter((x) => x.state === String(req.query.state));
    if (req.query.category) list = list.filter((x) => x.category === String(req.query.category));
    return list.map((x) => pick(x as Record<string, unknown>, req.query.fields));
  }));
  app.get('/tmf-api/workOrderManagement/v4/workOrder/:id', raw((req) => pick(w.tmfWorkOrder(String(req.params.id)) as Record<string, unknown>, req.query.fields)));
  app.get('/tmf-api/appointment/v4/appointment', raw((req) => {
    let list = w.listWorkOrders().filter((v) => v.appointment).map((v) => w.tmfAppointment(v.appointment!.id));
    if (req.query.status) list = list.filter((x) => x.status === String(req.query.status));
    return list.map((x) => pick(x as Record<string, unknown>, req.query.fields));
  }));
  app.get('/tmf-api/appointment/v4/appointment/:id', raw((req) => pick(w.tmfAppointment(String(req.params.id)) as Record<string, unknown>, req.query.fields)));
  app.post('/tmf-api/appointment/v4/searchTimeSlot', (req, res, next) => { try { res.status(201).json(w.tmfSearchTimeSlot(req.body ?? {})); } catch (err) { next(err); } });
  app.get('/tmf-api/workManagement/v4/workSpecification', raw(() => w.specs().map((s) => ({
    id: s.id, href: `/tmf-api/workManagement/v4/workSpecification/${s.id}`, '@type': 'WorkSpecification', name: s.name, description: s.description,
    isAppointmentRequired: s.appointment, lifecycleStatus: 'active',
    specCharacteristic: [
      { name: 'standardDuration', valueType: 'integer', value: s.duration_min, unitOfMeasure: 'minutes' },
      { name: 'skillCode', valueType: 'string', value: s.skill },
      ...(s.sla_hours ? [{ name: 'slaHours', valueType: 'number', value: s.sla_hours }] : []),
      { name: 'requiredToClose', valueType: 'array', value: s.required },
      { name: 'materialNorm', valueType: 'object', value: s.norm },
    ],
  }))));
}
