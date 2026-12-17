/**
 * УТО: движение роутеров по рукам — кто принял, кто выдал, кому, кто установил, кто вернул.
 *
 *   Кладовщик   receive_terminals       приход партии на склад по накладной          → «На складе»
 *   Кладовщик   transfer_terminals      перемещение между складами                   → «На складе» (другой склад)
 *   Кладовщик   issue_terminal          выдача инсталлятору под наряд заказа           → «У инсталлятора»
 *   Инсталлятор   confirm_installation    установка у абонента, акт монтажа            → «Установлен»
 *   Кладовщик   confirm_terminal_return приёмка возврата: исправен / неисправен      → «На складе» / «Неисправен»
 *
 * Каждое действие — в одной транзакции сервиса (тот же код, что у MCP-инструментов), права — TMF672 сотрудника,
 * а в историю устройства (terminal_history.actor) и журнал событий пишется конкретный сотрудник: «Имя Фамилия (логин)».
 * В TMF639 это ResourceCreateEvent / ResourceStateChangeEvent / ResourceAttributeValueChangeEvent в топике ресурсов.
 *
 * 14.12, склад (docs/UTO-склад-и-TMF.md): поступление с полями накладной (receive), живая проверка серийного номера (GET check-serial),
 * расходники склада (GET materials, POST materials/receive), выдача ONT + расходников одним документом (issue_bulk), частичный приём /
 * недостача / отказ с причиной → сверка (accept, GET discrepancies, POST discrepancies/:id/resolve), возврат из приложения (request_return →
 * accept_return), списание (write_off). Приложение инсталлятора в биллинге — /api/integration/wfm/installer/:id/uto[/accept|/reject|/return].
 */
import type { Express, Request, Response, NextFunction } from 'express';
import type { createService, Ctx } from '../core/service.ts';
import { fail } from '../core/errors.ts';
import { ROLES } from '../core/roles.ts';
import * as acc from '../core/access.ts';

type Svc = ReturnType<typeof createService>;
type Body = Record<string, any>;

const str = (v: unknown, name: string) => {
  const s = String(v ?? '').trim();
  return s || fail('VALIDATION_ERROR', `Не заполнено поле «${name}».`, { field: name });
};

export function registerUto(app: Express, svc: Svc, whoOf: (req: Request) => acc.Employee, billingOf?: (req: Request) => unknown) {
  const ctxOf = (e: acc.Employee, tool: string): Ctx => ({
    channel: 'staff', tool, actor: `${ROLES[e.role].name} ${e.givenName} ${e.familyName} (${e.login})`,
  });

  const ACTIONS: Record<string, { fn: string; run: (ctx: Ctx, b: Body, e: acc.Employee) => unknown }> = {
    receive: {
      fn: 'receive_terminals',
      run: (ctx, b) => {
        const serials = Array.isArray(b.serials) ? b.serials.map(String).filter(Boolean) : [];
        // 14.12: форма «+ Оприходовать оборудование» — производитель, MAC, накладная, дата поступления, состояние, ответственный
        const o = (k: string) => (b[k] != null && String(b[k]).trim() ? String(b[k]).trim() : null);
        return svc.receiveTerminals(ctx, {
          warehouse_id: str(b.warehouse_id, 'Склад'), spec_id: str(b.spec_id, 'Модель'), document_ref: b.document_ref ? String(b.document_ref) : undefined,
          ...(serials.length ? { serials } : { count: Number(b.count) }),
          kind: o('kind'), vendor: o('vendor'), mac: o('mac'), invoice_no: o('invoice_no'), received_on: o('received_on'), condition: o('condition'), responsible: o('responsible'),
        });
      },
    },
    transfer: {
      fn: 'transfer_terminals',
      run: (ctx, b) => svc.transferTerminals(ctx, {
        serials: Array.isArray(b.serials) ? b.serials.map(String) : [str(b.ont_serial, 'Серийный номер')],
        to_warehouse_id: str(b.to_warehouse_id, 'Склад'), document_ref: b.document_ref ? String(b.document_ref) : undefined,
      }),
    },
    issue: {
      fn: 'issue_terminal',
      run: (ctx, b) => svc.issueTerminal(ctx, str(b.ont_serial, 'Серийный номер'), str(b.order_id, 'Заказ'), str(b.installer_id, 'Инсталлятор'),
        b.document_ref ? String(b.document_ref) : undefined),
    },
    install: {
      fn: 'confirm_installation',
      run: (ctx, b, e) => {
        const serial = str(b.ont_serial, 'Серийный номер');
        const t = svc.getTerminal(serial);
        // Инсталлятор ставит только то, что выдано ему лично: чужой роутер — не его ответственность.
        if (e.installerId && t.installer?.id !== e.installerId) {
          fail('FORBIDDEN', `${t.serial} выдан не вам${t.installer?.name ? ` (${t.installer.name})` : ''}. Установить может тот, кому его выдали.`,
            { ont_serial: t.serial, installer_id: t.installer?.id ?? null });
        }
        const orderId = str(b.order_id || t.order_id, 'Заказ');
        const port = svc.getOrderStatus(orderId).network.port_id ?? fail('VALIDATION_ERROR', `По заказу ${orderId} не зарезервирован порт.`, { order_id: orderId });
        return svc.confirmInstallation(ctx, orderId, port, t.serial, b.document_ref ? String(b.document_ref) : undefined);
      },
    },
    return: {
      fn: 'confirm_terminal_return',
      run: (ctx, b) => {
        const serial = str(b.ont_serial, 'Серийный номер');
        // 13.12: снятый после отключения ONT (заказа уже нет) — приёмка от инсталлятора → «Ожидает диагностики»
        const cur = svc.getTerminal(serial);
        if (cur.status === 'removed' && !cur.order_id && !b.order_id) return svc.receiveDismantled(ctx, { ont_serial: serial, warehouse_id: b.warehouse_id ? String(b.warehouse_id) : null });
        // Заказ, за которым числится устройство, известен реестру — кладовщику его вводить не нужно.
        const orderId = str(b.order_id || svc.getTerminal(serial).order_id, 'Заказ');
        return svc.confirmTerminalReturn(ctx, serial, orderId, b.condition === 'faulty' ? 'faulty' : 'ok', b.warehouse_id ? String(b.warehouse_id) : undefined);
      },
    },
    /* 13.12: снятый после отключения ONT — приёмка от инсталлятора и диагностика перед повторной установкой (право склада) */
    receive_back: { fn: 'confirm_terminal_return', run: (ctx, b) => svc.receiveDismantled(ctx, { ont_serial: str(b.ont_serial, 'Серийный номер'), warehouse_id: b.warehouse_id ? String(b.warehouse_id) : null }) },
    diagnose: {
      fn: 'confirm_terminal_return',
      run: (ctx, b) => svc.diagnoseTerminal(ctx, { ont_serial: str(b.ont_serial, 'Серийный номер'), result: (['ok', 'faulty', 'repair', 'write_off'].includes(String(b.result)) ? String(b.result) : 'faulty') as 'ok',
        checks: (b.checks ?? {}) as Record<string, boolean>, note: b.note ? String(b.note) : null }),
    },
    /* 14.12: списание по решению диагностики (право склада); повторное списание — отказ */
    write_off: { fn: 'confirm_terminal_return', run: (ctx, b) => svc.writeOffTerminal(ctx, { ont_serial: str(b.ont_serial, 'Серийный номер'), reason: str(b.reason, 'Причина списания') }) },
  };

  /* ── 14.12: партии, массовая выдача, личный склад, документы передачи, панель ── */
  const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
  const guard = (req: Request, fn: string) => { const e = whoOf(req); acc.requireFunction(e.role, fn); return e; };
  const read = (fn: (req: Request) => unknown) => (req: Request, res: Response, next: NextFunction) => { try { whoOf(req); res.json(fn(req)); } catch (err) { next(err); } };
  app.get('/api/uto/template.xlsx', (req, res, next) => {
    try { whoOf(req); res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('Шаблон поступления оборудования.xlsx')}`); res.send(svc.importTemplate()); } catch (err) { next(err); }
  });
  app.get('/api/uto/batches', read(() => ({ batches: svc.batches() })));
  app.get('/api/uto/dashboard', read(() => svc.utoDashboard()));
  app.get('/api/uto/list', read((req) => svc.utoList({ bucket: req.query.bucket ? String(req.query.bucket) : undefined, warehouse_id: req.query.warehouse_id ? String(req.query.warehouse_id) : undefined,
    installer_id: req.query.installer_id ? String(req.query.installer_id) : undefined, q: req.query.q ? String(req.query.q) : undefined, limit: Number(req.query.limit ?? 100), offset: Number(req.query.offset ?? 0),
    kind: req.query.kind ? String(req.query.kind) : undefined, status: req.query.status ? String(req.query.status) : undefined })));
  const qs = (req: Request, k: string) => (req.query[k] != null && String(req.query[k]).trim() ? String(req.query[k]).trim() : undefined);
  app.get('/api/uto/moves', read((req) => ({ moves: svc.movesList({ installer_id: qs(req, 'installer_id'), warehouse_id: qs(req, 'warehouse_id'), serial: qs(req, 'serial'), kind: qs(req, 'kind'), state: qs(req, 'state'),
    direction: qs(req, 'direction') as 'to_warehouse' | 'to_installer' | undefined, limit: Number(req.query.limit ?? 100) }) })));
  /* 14.12: склад — живая проверка серийного номера при скане, расходники склада, записи сверки, поступления, состояния */
  app.get('/api/uto/check-serial', read((req) => svc.checkSerial(String(req.query.serial ?? ''))));
  app.get('/api/uto/materials', read((req) => svc.warehouseMaterials(qs(req, 'warehouse_id') ?? null)));
  app.get('/api/uto/discrepancies', read((req) => ({ discrepancies: svc.discrepancies({ state: (qs(req, 'state') ?? 'open') as 'open' }) })));
  app.get('/api/uto/receipts', read(() => ({ receipts: svc.stockOverview().receipts, batches: svc.batches() })));
  app.get('/api/uto/conditions', read(() => ({ conditions: svc.receiptConditions() })));
  /* 14.12: справочник характеристик оборудования (TMF634 resourceSpecCharacteristic) — значения только из каталога */
  app.get('/api/uto/characteristics', read(() => svc.specCharacteristics()));
  app.post('/api/uto/discrepancies/:id/resolve', (req, res, next) => {
    try { const e = whoOf(req); if (!['confirm_terminal_return', 'issue_terminal'].some((f) => { try { acc.requireFunction(e.role, f); return true; } catch { return false; } })) acc.requireFunction(e.role, 'wfm_dispatch');
      res.json({ ...svc.wfm.resolveException(ctxOf(e, 'uto_reconcile'), String(req.params.id), req.body?.note ? String(req.body.note) : undefined) }); } catch (err) { next(err); }
  });
  // личный склад: инсталлятор видит только свой, склад и руководители — любой
  app.get('/api/uto/stock/:installer', (req, res, next) => {
    try { const e = whoOf(req); const id = String(req.params.installer);
      if (e.role === 'installer' && e.installerId !== id) fail('FORBIDDEN', 'Можно смотреть только свой склад.');
      res.json(svc.personalStock(id)); } catch (err) { next(err); }
  });
  const BULK: Record<string, { fn: string; run: (ctx: Ctx, b: Body, e: acc.Employee) => unknown }> = {
    'import/preview': { fn: 'receive_terminals', run: (ctx, b) => svc.importPreview(ctx, { file_name: str(b.file_name, 'Файл'), content_base64: b.content_base64 ? String(b.content_base64) : undefined, content: b.content ? String(b.content) : undefined }) },
    'import/confirm': { fn: 'receive_terminals', run: (ctx, b) => svc.importConfirm(ctx, { preview_id: str(b.preview_id, 'Предпросмотр'), offset: Number(b.offset ?? 0), limit: b.limit != null ? Number(b.limit) : undefined, only_valid: !!b.only_valid }) },
    issue_bulk: { fn: 'issue_terminal', run: (ctx, b) => svc.issueBulk(ctx, { installer_id: str(b.installer_id, 'Инсталлятор'), warehouse_id: str(b.warehouse_id, 'Склад'), spec_id: b.spec_id ? String(b.spec_id) : null,
      count: b.count != null && b.count !== '' ? Number(b.count) : undefined, kind: b.kind ? String(b.kind) : undefined, serials: list(b.serials), work_order_id: b.work_order_id ? String(b.work_order_id) : null, basis: b.basis ? String(b.basis) : null,
      materials: Array.isArray(b.materials) ? b.materials : undefined }) },
    'materials/receive': { fn: 'receive_terminals', run: (ctx, b) => svc.receiveStockMaterials(ctx, { warehouse_id: str(b.warehouse_id, 'Склад'), items: b.items, invoice_no: b.invoice_no ? String(b.invoice_no) : null, supplier: b.supplier ? String(b.supplier) : null }) },
    // возврат, сданный инсталлятором из приложения: склад принимает (снятое → диагностика) или отклоняет
    accept_return: { fn: 'confirm_terminal_return', run: (ctx, b) => svc.acceptMove(ctx, { document: str(b.document, 'Документ'), accept: b.accept !== false, reason: b.reason ? String(b.reason) : null,
      accept_serials: Array.isArray(b.accept_serials) ? b.accept_serials.map(String) : null }) },
    return_stock: { fn: 'confirm_terminal_return', run: (ctx, b) => svc.returnToWarehouse(ctx, { installer_id: str(b.installer_id, 'Инсталлятор'), warehouse_id: str(b.warehouse_id, 'Склад'), serials: list(b.serials), basis: b.basis ? String(b.basis) : null }) },
    move_warehouse: { fn: 'transfer_terminals', run: (ctx, b) => svc.moveWarehouse(ctx, { serials: list(b.serials), to_warehouse_id: str(b.to_warehouse_id, 'Склад'), basis: b.basis ? String(b.basis) : null }) },
  };
  for (const [path, a] of Object.entries(BULK)) app.post(`/api/uto/${path}`, (req, res, next) => {
    try { const e = guard(req, a.fn); res.json({ ok: true, ...(a.run(ctxOf(e, a.fn), (req.body ?? {}) as Body, e) as object) }); } catch (err) { next(err); }
  });
  // инсталлятор: подтвердить / отклонить приём своего документа, передать коллеге из своего запаса (склад может за него)
  app.post('/api/uto/accept', (req, res, next) => {
    try { const e = whoOf(req); const b = (req.body ?? {}) as Body;
      if (e.role !== 'installer') acc.requireFunction(e.role, 'issue_terminal');
      res.json({ ok: true, ...svc.acceptMove(ctxOf(e, 'uto_accept'), { document: str(b.document, 'Документ'), accept: b.accept !== false, by_installer: e.role === 'installer' ? e.installerId ?? null : null, reason: b.reason ? String(b.reason) : null,
        accept_serials: Array.isArray(b.accept_serials) ? b.accept_serials.map(String) : null, materials: Array.isArray(b.materials) ? b.materials : undefined }) });
    } catch (err) { next(err); }
  });
  // инсталлятор сдаёт на склад: документ ждёт приёма склада
  app.post('/api/uto/request_return', (req, res, next) => {
    try { const e = whoOf(req); const b = (req.body ?? {}) as Body;
      const inst = e.role === 'installer' ? e.installerId ?? fail('FORBIDDEN', 'Нет привязки к инсталлятору.') : (acc.requireFunction(e.role, 'confirm_terminal_return'), str(b.installer_id, 'Инсталлятор'));
      res.json({ ok: true, ...svc.requestReturn(ctxOf(e, 'uto_request_return'), { installer_id: inst, warehouse_id: str(b.warehouse_id, 'Склад'), serials: list(b.serials), basis: b.basis ? String(b.basis) : null }) });
    } catch (err) { next(err); }
  });

  /* ── 14.12: приложение инсталлятора в биллинге (токен системы billing, как /api/integration/wfm/… в wfm-routes.ts):
   *    «Материалы» — документы выдачи на подтверждение, частичный приём, недостача, отказ с причиной; «Моё оборудование»; сдать на склад ── */
  if (billingOf) {
    const I = '/api/integration/wfm/installer/:id/uto';
    const ictx = (tool: string, inst: string): Ctx => ({ channel: 'integration', tool, actor: `integration:billing (${inst})` });
    const integ = (fn: (req: Request, inst: string, b: Body) => unknown) => (req: Request, res: Response, next: NextFunction) => {
      try { billingOf(req); const inst = String(req.params.id); res.json({ ok: true, ...(fn(req, inst, (req.body ?? {}) as Body) as object) }); } catch (err) { next(err); }
    };
    app.get(I, integ((_req, inst) => ({ stock: svc.personalStock(inst), materials: svc.wfm.materialsOf(inst) })));
    app.post(`${I}/accept`, integ((_req, inst, b) => svc.acceptMove(ictx('uto_accept', inst), { document: str(b.document, 'Документ'), accept: true, by_installer: inst, reason: b.reason ? String(b.reason) : null,
      accept_serials: Array.isArray(b.accept_serials) ? b.accept_serials.map(String) : null, materials: Array.isArray(b.materials) ? b.materials : undefined })));
    app.post(`${I}/reject`, integ((_req, inst, b) => svc.acceptMove(ictx('uto_reject', inst), { document: str(b.document, 'Документ'), accept: false, by_installer: inst, reason: str(b.reason, 'Причина') })));
    app.post(`${I}/return`, integ((_req, inst, b) => svc.requestReturn(ictx('uto_request_return', inst), { installer_id: inst, warehouse_id: str(b.warehouse_id, 'Склад'), serials: list(b.serials), basis: b.basis ? String(b.basis) : null })));
  }
  app.post('/api/uto/transfer_installer', (req, res, next) => {
    try { const e = whoOf(req); const b = (req.body ?? {}) as Body;
      const from = e.role === 'installer' ? e.installerId ?? fail('FORBIDDEN', 'Нет привязки к инсталлятору.') : (acc.requireFunction(e.role, 'issue_terminal'), str(b.from_installer, 'Отправитель'));
      res.json({ ok: true, ...svc.transferToInstaller(ctxOf(e, 'uto_transfer'), { from_installer: from, to_installer: str(b.to_installer, 'Получатель'), serials: list(b.serials), basis: b.basis ? String(b.basis) : null }) });
    } catch (err) { next(err); }
  });

  app.post('/api/uto/:action', (req: Request, res: Response, next: NextFunction) => {
    try {
      const a = ACTIONS[String(req.params.action)] ?? fail('VALIDATION_ERROR', `Неизвестное действие УТО: ${req.params.action}.`);
      const e = whoOf(req);
      acc.requireFunction(e.role, a.fn);
      res.json({ ok: true, ...(a.run(ctxOf(e, a.fn), (req.body ?? {}) as Body, e) as object) });
    } catch (err) { next(err); }
  });
}
