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

export function registerUto(app: Express, svc: Svc, whoOf: (req: Request) => acc.Employee) {
  const ctxOf = (e: acc.Employee, tool: string): Ctx => ({
    channel: 'staff', tool, actor: `${ROLES[e.role].name} ${e.givenName} ${e.familyName} (${e.login})`,
  });

  const ACTIONS: Record<string, { fn: string; run: (ctx: Ctx, b: Body, e: acc.Employee) => unknown }> = {
    receive: {
      fn: 'receive_terminals',
      run: (ctx, b) => {
        const serials = Array.isArray(b.serials) ? b.serials.map(String).filter(Boolean) : [];
        return svc.receiveTerminals(ctx, {
          warehouse_id: str(b.warehouse_id, 'Склад'), spec_id: str(b.spec_id, 'Модель'), document_ref: str(b.document_ref, 'Накладная'),
          ...(serials.length ? { serials } : { count: Number(b.count) }),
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
        // Заказ, за которым числится устройство, известен реестру — кладовщику его вводить не нужно.
        const orderId = str(b.order_id || svc.getTerminal(serial).order_id, 'Заказ');
        return svc.confirmTerminalReturn(ctx, serial, orderId, b.condition === 'faulty' ? 'faulty' : 'ok', b.warehouse_id ? String(b.warehouse_id) : undefined);
      },
    },
  };

  app.post('/api/uto/:action', (req: Request, res: Response, next: NextFunction) => {
    try {
      const a = ACTIONS[String(req.params.action)] ?? fail('VALIDATION_ERROR', `Неизвестное действие УТО: ${req.params.action}.`);
      const e = whoOf(req);
      acc.requireFunction(e.role, a.fn);
      res.json({ ok: true, ...(a.run(ctxOf(e, a.fn), (req.body ?? {}) as Body, e) as object) });
    } catch (err) { next(err); }
  });
}
