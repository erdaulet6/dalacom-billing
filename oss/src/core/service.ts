import { createHash, randomUUID } from 'node:crypto';
import { type Db, tx, nowIso, stateVersion } from './db.ts';
import { DomainError, fail } from './errors.ts';
import { profileForTariff, targetProfileOf } from './seed.ts';
import { createWfm, WFM_EVENTS, type Diagnosis } from './wfm.ts';
import { createAssurance, type Assurance } from './assurance.ts';
import { createNetOverview } from './netoverview.ts';
import { createAtlas } from './atlas.ts';
import { createNetEdit } from './netedit.ts';
import { SETTINGS } from './settings.ts';
import { seedSpecCharDefs } from './migrations.ts';
import { readXlsx, writeXlsx } from './xlsx.ts';
import { isDemoOrder, isDemoWorkOrder } from './demo-clean.ts';

/* ═══════════════════════════ Типы ═══════════════════════════ */

export type PortState = 'free' | 'reserved' | 'occupied';
export type PortDisplayState = PortState | 'not_lit' | 'faulty';
export type TerminalStatus = 'in_stock' | 'issued' | 'installed' | 'return_pending' | 'removed' | 'faulty'
  | 'awaiting_dismantle' | 'awaiting_diagnosis' | 'ready_for_reuse' | 'in_repair' | 'written_off' | 'in_transit';   // 13.12: расширения DALACOM жизненного цикла ONT
export type ServiceStatus = 'pending_activation' | 'active' | 'activation_failed' | 'terminated';
export type Feasibility = 'available' | 'requires_check' | 'no_free_ports' | 'already_connected';
export type ActivationSource = 'simulator' | 'stand';

export interface Ctx {
  channel: 'mcp' | 'integration' | 'seed' | 'system' | 'staff';
  tool?: string;
  /** Кто выполнил действие: mcp:<клиент>, integration:<система>, system:<процесс>, сотрудник «Роль Имя Фамилия (логин)». Пишется в журнал и историю ONT. */
  actor?: string;
  /** Внутренний вызов из цикла проверки услуги (повторы ведёт сам цикл). */
  driven?: boolean;
}

interface PortRow {
  id: string; box_id: string; number: number; splitter_output: number | null; condition: 'ok' | 'faulty'; state: PortState;
  order_id: string | null; ont_serial: string | null; unit_id: string | null; reserved_until: string | null; updated_at: string;
}
interface OrderRow {
  id: string; address_id: string; unit_id: string | null; customer: string | null; apartment: string | null; tariff: string | null;
  status: 'new' | 'port_reserved' | 'installed' | 'cancelled' | 'terminated'; created_at: string; installed_at: string | null; cancelled_at: string | null;
  no_truck_roll: number; terminated_at: string | null; termination_reason: TerminationReason | null;
}
interface ServiceRow {
  id: string; order_id: string | null; unit_id: string | null; port_id: string | null; ont_serial: string | null; profile_id: string | null;
  status: ServiceStatus; source: ActivationSource | null; reason: string | null; event_id: string | null; updated_at: string;
  activated_at: string | null; baseline_at: string; commercial_block: number; commercial_block_at: string | null;
  wifi_config_state: WifiConfigState;
}
/** Причина отключения (документ «Hold и Отключение», атрибут Product.terminationReason). */
export const TERMINATION_REASONS = ['CUSTOMER_REQUEST', 'NON_PAYMENT', 'TENANT_CHANGE', 'HOLD_EXPIRED', 'RELOCATION'] as const;
export type TerminationReason = typeof TERMINATION_REASONS[number];
type WifiConfigState = 'DEFAULT' | 'CUSTOMER' | 'RESET_PENDING';
interface TerminalRow {
  serial: string; kind: 'ONT' | 'WIFI_ROUTER' | 'MESH'; model: string; spec_id: string | null; status: TerminalStatus;
  warehouse_id: string | null; installer_id: string | null; order_id: string | null; port_id: string | null; address_id: string | null;
  unit_id: string | null; qr_payload: string | null; ownership: 'operator' | 'installment' | 'subscriber'; updated_at: string;
  vendor?: string | null; mac?: string | null; inventory_no?: string | null; batch_id?: string | null; received_on?: string | null; pending_to?: string | null; reserved_wo?: string | null;
  condition?: string | null; responsible?: string | null; invoice_no?: string | null;   // 14.12: поступление (миграция 2026-12-14-11)
}
interface AddressRow {
  id: string; location_id: string | null; name: string; house: string | null; entrance: string | null; lat: number | null; lon: number | null;
  serving_box_id: string | null; feasibility: 'confirmed' | 'unverified'; note: string | null;
}
interface LocationRow {
  id: string; parent_id: string | null; level: 'region' | 'locality' | 'street' | 'building' | 'entrance' | 'unit'; name: string; full_name: string;
  rka_id: string | null; origin: 'rka' | 'survey' | 'manual'; floor: number | null; number: string | null; lat: number | null; lon: number | null;
  geo_source: string | null; geo_accuracy_m: number | null; geo_measured_at: string | null; geo_status: 'confirmed' | 'unconfirmed' | null;
  developer: string | null; build_model: 'classic' | 'preinstalled' | null; updated_at: string;
}
interface ProfileRow { id: string; name: string; kind: 'welcome' | 'tariff'; down_mbps: number; up_mbps: number }

/* ═══════════════════════════ Подписи (RU — для агента и журнала) ═══════════════════════════ */

export const LABEL_RU = {
  port: { free: 'Свободен', reserved: 'Зарезервирован', occupied: 'Занят', not_lit: 'Не заведён в линию', faulty: 'Неисправен' },
  terminal: {
    in_stock: 'На складе', issued: 'Выдан инсталлятору', installed: 'Установлен у абонента',
    return_pending: 'Ожидает возврата на склад', removed: 'Снят инсталлятором', faulty: 'Неисправен',
    awaiting_dismantle: 'Ожидает демонтажа', awaiting_diagnosis: 'Ожидает диагностики', ready_for_reuse: 'Готов к повторной установке', in_repair: 'В ремонте', written_off: 'Списан', in_transit: 'Ожидает приёма',
  },
  service: { pending_activation: 'Ожидает активации', active: 'Активна', activation_failed: 'Не прошла проверку (3 попытки)', terminated: 'Отключена' },
  termination: { CUSTOMER_REQUEST: 'по заявке абонента', NON_PAYMENT: 'за неуплату', TENANT_CHANGE: 'смена жильца', HOLD_EXPIRED: 'истёк Hold', RELOCATION: 'переезд' },
  wifi: { DEFAULT: 'Wi-Fi с наклейки ONT', CUSTOMER: 'Wi-Fi абонента', RESET_PENDING: 'Ждёт сброса Wi-Fi (ONT не на связи)' },
  feasibility: { available: 'Техническая возможность есть', requires_check: 'Требуется проверка', no_free_ports: 'Нет свободных портов', already_connected: 'Адрес уже подключён' },
  source: { simulator: 'Симулятор', stand: 'Стенд' },
  ownership: { operator: 'Собственность оператора', installment: 'Рассрочка 12 мес.', subscriber: 'Выкуплен абонентом' },
  origin: { rka: 'Импорт из РКА', survey: 'Полевое обследование', manual: 'Создан вручную' },
} as const;

export type WorkQueue = 'attention' | 'in_progress' | 'done';
export type WorkOwner = 'tech_accounting' | 'warehouse' | 'installer' | 'network' | 'billing' | 'operator';
export type NextStep = 'survey_address' | 'add_capacity' | 'reserve_port' | 'issue_ont' | 'install_ont' | 'await_activation' | 'check_registration'
  | 'resolve_incident' | 'confirm_return' | 'await_payment'
  | 'visit_and_fix' | 'check_network' | 'analyze_cause' | 'fix_on_site' | 'check_system_answer' | 'replace_ont';
export type AttentionReason = 'address_unverified' | 'no_free_ports' | 'activation_failed' | 'network_incident' | 'return_pending'
  | 'test_failed_visit' | 'test_failed_network' | 'cant_fix' | 'no_system_answer';

export const WORK_RU = {
  owner: { tech_accounting: 'Техучёт сети', warehouse: 'Склад (УТО)', installer: 'Инсталлятор', network: 'Сетевой блок', billing: 'Биллинг', operator: 'Оператор центра управления' },
  next: {
    survey_address: 'Обследовать адрес и подтвердить обслуживающую ОРК', add_capacity: 'Завести в линию дополнительный порт ОРК',
    reserve_port: 'Зарезервировать порт ОРК', issue_ont: 'Выдать ONT инсталлятору', install_ont: 'Смонтировать ONT и подтвердить монтаж',
    await_activation: 'Дождаться результата активации', check_registration: 'Проверить регистрацию ONT на OLT и повторить активацию',
    resolve_incident: 'Устранить аварию на участке', confirm_return: 'Принять ONT на склад',
    await_payment: 'Дождаться оплаты: биллинг переключит профиль скорости',
    // Бриф OSS, «Что хотят видеть» → «Требует внимания»; разд. 10
    visit_and_fix: 'Визит через CRM и наряд «Устранение неисправности при подключении»', check_network: 'Проверить сеть',
    analyze_cause: 'Разобрать причину', fix_on_site: 'Исправить по диагностике и повторить тест — инсталлятор на месте',
    check_system_answer: 'Проверить активацию и тест: ответа системы нет', replace_ont: 'Заменить ONT: наряд «Замена ONT» в WFM',
  },
  reason: {
    address_unverified: 'Требуется проверка адреса: техническая возможность не подтверждена', no_free_ports: 'Нет свободных портов в ОРК',
    activation_failed: 'Автотест не пройден 3 раза', network_incident: 'Авария на участке сети', return_pending: 'Заказ отменён, ONT не возвращён на склад',
    test_failed_visit: 'Автотест не пройден 3 раза — нужен выезд', test_failed_network: 'Автотест не пройден 3 раза: причина на стороне сети',
    cant_fix: 'Инсталлятор нажал «Не могу исправить»', no_system_answer: 'Нет ответа системы дольше 10 минут',
  },
} as const;

/** Бронь (TMF716 reservationPeriod) в ветке «ONT нет» — 7 дней (settings.ts, правило OSS 8). Ветка «ONT есть» — на время выполнения заказа. */
export const reservationTtlMin = () => Math.round(SETTINGS.reservationDaysInstall * 24 * 60);
/** @deprecated значение на момент загрузки модуля; используйте reservationTtlMin(). */
export const DEFAULT_RESERVATION_TTL_MIN = reservationTtlMin();

/* ═══════════════════════════ Шина событий: соответствие TMF ═══════════════════════════ */

export const TOPICS = {
  reservation: 'dalacom.resource.reservation',
  resource: 'dalacom.resource.inventory',
  service: 'dalacom.service.inventory',
  alarm: 'dalacom.resource.alarm',
  workforce: 'dalacom.workforce.workorder',
  problem: 'dalacom.service.problem',
} as const;

/** Действие журнала → тип события TMF и топик. Входящие события (order_registered) наружу не публикуются. */
const EVENT_MAP: Record<string, { type: string; topic: string; api: string; entity: string }> = {
  port_reserved: { type: 'ResourceReservationCreateEvent', topic: TOPICS.reservation, api: 'TMF716', entity: 'resourceReservation' },
  reservation_released: { type: 'ResourceReservationStateChangeEvent', topic: TOPICS.reservation, api: 'TMF716', entity: 'resourceReservation' },
  reservation_expired: { type: 'ResourceReservationStateChangeEvent', topic: TOPICS.reservation, api: 'TMF716', entity: 'resourceReservation' },
  terminal_issued: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  installation_confirmed: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminal_returned: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  dismantle_requested: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  batch_posted: { type: 'ResourceCreateEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  stock_moved: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  // 14.12 (склад УТО): списание, поступление расходников на склад, расхождение при приёме выдачи
  terminal_written_off: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  stock_materials_received: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  stock_discrepancy: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  ont_replenishment: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminal_dismantled: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminal_received_back: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminal_diagnosed: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminal_replaced: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  line_assigned: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  activation_succeeded: { type: 'ServiceStateChangeEvent', topic: TOPICS.service, api: 'TMF638', entity: 'service' },
  activation_failed: { type: 'ServiceStateChangeEvent', topic: TOPICS.service, api: 'TMF638', entity: 'service' },
  service_profile_changed: { type: 'ServiceAttributeValueChangeEvent', topic: TOPICS.service, api: 'TMF638', entity: 'service' },
  commercial_block: { type: 'ServiceOperatingStatusChangeEvent', topic: TOPICS.service, api: 'TMF638', entity: 'service' },
  commercial_unblock: { type: 'ServiceOperatingStatusChangeEvent', topic: TOPICS.service, api: 'TMF638', entity: 'service' },
  service_terminated: { type: 'ServiceStateChangeEvent', topic: TOPICS.service, api: 'TMF638', entity: 'service' },
  wifi_reset: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  wifi_configured: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  incident_started: { type: 'AlarmCreateEvent', topic: TOPICS.alarm, api: 'TMF642', entity: 'alarm' },
  incident_cleared: { type: 'AlarmStateChangeEvent', topic: TOPICS.alarm, api: 'TMF642', entity: 'alarm' },
  geo_updated: { type: 'GeographicLocationAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF675', entity: 'geographicLocation' },
  survey_confirmed: { type: 'ResourceCreateEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminals_received: { type: 'ResourceCreateEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  terminals_transferred: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  inventory_counted: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  olt_added: { type: 'ResourceCreateEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  // 15.12: конструктор сети и атлас (TMF639 ресурсы, TMF673 адреса); смоделированные участки демо-стенда — отдельно, с признаком SIMULATED
  network_resource_created: { type: 'ResourceCreateEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  network_resource_updated: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  network_resource_deleted: { type: 'ResourceDeleteEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  network_location_created: { type: 'GeographicAddressCreateEvent', topic: TOPICS.resource, api: 'TMF673', entity: 'geographicAddress' },
  subscriber_line_recorded: { type: 'ResourceCreateEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  atlas_simulation_changed: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  device_ping: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  device_rebooted: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  device_inform: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  problem_created: { type: 'ServiceProblemCreateEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_state_changed: { type: 'ServiceProblemStateChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  // 15.12: рабочее место диспетчера — этап, диагностика, устранение, проверка восстановления, ответственный, расчётное время, эскалация, демо-сценарий
  problem_stage: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_diagnosed: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_remote_fix: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_verified: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_verify_failed: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_verify_unavailable: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_assigned: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_eta: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_cause_confirmed: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_escalated: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_simulated: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  problem_settings_changed: { type: 'ServiceProblemAttributeValueChangeEvent', topic: TOPICS.problem, api: 'TMF656', entity: 'serviceProblem' },
  alarm_correlated: { type: 'AlarmAttributeValueChangeEvent', topic: TOPICS.alarm, api: 'TMF642', entity: 'alarm' },
  alarm_cleared: { type: 'AlarmStateChangeEvent', topic: TOPICS.alarm, api: 'TMF642', entity: 'alarm' },
  whitelist_changed: { type: 'ResourceAttributeValueChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  wo_created: { type: 'WorkOrderCreateEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  wo_state_changed: { type: 'WorkOrderStateChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  wo_assigned: { type: 'WorkOrderAttributeValueChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  wo_stage: { type: 'WorkOrderAttributeValueChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  wo_info_required: { type: 'WorkOrderInformationRequiredEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  wo_exception: { type: 'WorkOrderAttributeValueChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  appointment_created: { type: 'AppointmentCreateEvent', topic: TOPICS.workforce, api: 'TMF646', entity: 'appointment' },
  // Проверка услуги при подключении (TMF653 ServiceTest) и выезд после автотеста
  service_test_started: { type: 'ServiceTestCreateEvent', topic: TOPICS.service, api: 'TMF653', entity: 'serviceTest' },
  service_test_attempt: { type: 'ServiceTestAttributeValueChangeEvent', topic: TOPICS.service, api: 'TMF653', entity: 'serviceTest' },
  service_test_network: { type: 'ServiceTestAttributeValueChangeEvent', topic: TOPICS.service, api: 'TMF653', entity: 'serviceTest' },
  service_test_cant_fix: { type: 'WorkOrderAttributeValueChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  visit_required: { type: 'ServiceOrderJeopardyAlertEvent', topic: TOPICS.service, api: 'TMF641', entity: 'serviceOrder' },
  service_test_retry: { type: 'ServiceTestCreateEvent', topic: TOPICS.service, api: 'TMF653', entity: 'serviceTest' },
  service_test_no_answer: { type: 'ServiceTestAttributeValueChangeEvent', topic: TOPICS.service, api: 'TMF653', entity: 'serviceTest' },
  visit_appointment_received: { type: 'AppointmentCreateEvent', topic: TOPICS.workforce, api: 'TMF646', entity: 'appointment' },
  ont_reserved: { type: 'ResourceReservationCreateEvent', topic: TOPICS.reservation, api: 'TMF716', entity: 'resourceReservation' },
  ont_fault_found: { type: 'ResourceStateChangeEvent', topic: TOPICS.resource, api: 'TMF639', entity: 'resource' },
  qualification_unqualified: { type: 'CheckServiceQualificationStateChangeEvent', topic: TOPICS.service, api: 'TMF645', entity: 'checkServiceQualification' },
  survey_requested: { type: 'WorkOrderCreateEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  connect_fix_created: { type: 'WorkOrderCreateEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  wo_service_check: { type: 'WorkOrderAttributeValueChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
  // Смена и отсутствия инсталлятора (расширение: SID WorkSchedule / Calendar), переназначения (TMF713 WorkforceEmployeeAssignment)
  wfm_shift_started: { type: 'WorkforceScheduleChangeEvent', topic: TOPICS.workforce, api: 'TMF713', entity: 'workSchedule' },
  wfm_absence_requested: { type: 'WorkforceScheduleChangeEvent', topic: TOPICS.workforce, api: 'TMF713', entity: 'workSchedule' },
  wfm_absence_rejected: { type: 'WorkforceScheduleChangeEvent', topic: TOPICS.workforce, api: 'TMF713', entity: 'workSchedule' },
  wfm_late: { type: 'WorkforceScheduleChangeEvent', topic: TOPICS.workforce, api: 'TMF713', entity: 'workSchedule' },
  wfm_reassigned: { type: 'WorkOrderAttributeValueChangeEvent', topic: TOPICS.workforce, api: 'TMF697', entity: 'workOrder' },
};

/* ═══════════════════════════ Нормализация входа ═══════════════════════════ */

const up = (s: string) => String(s ?? '').trim().toUpperCase();
const CYR: Record<string, string> = { 'О': 'O', 'Р': 'R', 'К': 'K', 'А': 'A', 'Е': 'E', 'Т': 'T', 'Н': 'H', 'С': 'C', 'М': 'M', 'В': 'B', 'Д': 'D' };

/** Принимает ORK-01-P03, ОРК-01:3, ORK-01/3 → ORK-01-P03; ORKSPN-MNS-1-3:3 → ORKSPN-MNS-1-3-P03 */
export function normalizePortId(raw: string): string {
  const s = up(raw).replace(/[ОРКАЕТНСМВД]/g, (c) => CYR[c] ?? c);
  const m = s.match(/^ORK-?(\d+)\s*[-:/ ]\s*(?:P|PORT|ПОРТ)?\s*0*(\d+)$/);
  if (m) return `ORK-${m[1].padStart(2, '0')}-P${m[2].padStart(2, '0')}`;
  // Любой шкаф: ORKSPN-MNS-1-3:3, ORKSPN-MNS-1-3/3, ORKSPN-MNS-1-3-P3 → ORKSPN-MNS-1-3-P03
  const g = s.match(/^([A-Z][A-Z0-9-]*[A-Z0-9])\s*(?:[:/]\s*(?:P|PORT)?|-P)\s*0*(\d+)$/);
  if (g) return `${g[1]}-P${g[2].padStart(2, '0')}`;
  return s;
}

/** QR на наклейке ONT: «DALACOM:ONT:<серийный номер>». Принимается и просто серийный номер. */
export function serialFromQr(raw: string): string {
  const s = up(raw);
  const m = s.match(/^DALACOM:ONT:(.+)$/);
  return m ? m[1] : s;
}

const fingerprint = (o: unknown) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
const addMin = (iso: string, m: number) => new Date(Date.parse(iso) + m * 60_000).toISOString();

function displayState(p: PortRow): PortDisplayState {
  if (p.splitter_output == null) return 'not_lit';
  if (p.condition === 'faulty') return 'faulty';
  return p.state;
}
const isAvailable = (p: PortRow) => p.splitter_output != null && p.condition === 'ok' && p.state === 'free';

/* ═══════════════════════════ Сервис ═══════════════════════════ */

export function createService(db: Db) {
  const q = {
    order: (id: string) => db.prepare('SELECT * FROM orders WHERE id = ?').get(up(id)) as OrderRow | undefined,
    address: (id: string) => db.prepare('SELECT * FROM addresses WHERE id = ?').get(up(id)) as AddressRow | undefined,
    addressOfLocation: (locId: string) => db.prepare('SELECT * FROM addresses WHERE location_id = ?').get(locId) as AddressRow | undefined,
    terminal: (serial: string) => db.prepare('SELECT * FROM terminals WHERE serial = ?').get(up(serial)) as TerminalRow | undefined,
    installer: (id: string) => db.prepare('SELECT * FROM installers WHERE id = ?').get(up(id)) as { id: string; name: string } | undefined,
    warehouse: (id: string) => db.prepare('SELECT * FROM warehouses WHERE id = ?').get(up(id)) as { id: string; name: string } | undefined,
    port: (id: string) => db.prepare('SELECT * FROM box_ports WHERE id = ?').get(normalizePortId(id)) as PortRow | undefined,
    portOfOrder: (orderId: string) => db.prepare('SELECT * FROM box_ports WHERE order_id = ?').get(orderId) as PortRow | undefined,
    portOfUnit: (unitId: string) => db.prepare('SELECT * FROM box_ports WHERE unit_id = ?').get(unitId) as PortRow | undefined,
    activeOntOfOrder: (orderId: string) =>
      db.prepare(`SELECT * FROM terminals WHERE order_id = ? AND kind = 'ONT' AND status IN ('issued','installed')`).get(orderId) as TerminalRow | undefined,
    ports: (boxId: string) => db.prepare('SELECT * FROM box_ports WHERE box_id = ? ORDER BY number').all(boxId) as unknown as PortRow[],
    box: (id: string) => db.prepare('SELECT * FROM boxes WHERE id = ?').get(id) as
      { id: string; name: string; spec_id: string; capacity: number; splitter_id: string | null; location_id: string | null; location: string | null } | undefined,
    serviceOfOrder: (orderId: string) => db.prepare('SELECT * FROM services WHERE order_id = ?').get(orderId) as ServiceRow | undefined,
    serviceOfOnt: (serial: string) => db.prepare(`SELECT * FROM services WHERE ont_serial = ? AND status <> 'terminated'`).get(serial) as ServiceRow | undefined,
    serviceOfUnit: (unitId: string) => db.prepare(`SELECT * FROM services WHERE unit_id = ? AND status <> 'terminated'`).get(unitId) as ServiceRow | undefined,
    profile: (id: string | null) => (id ? db.prepare('SELECT * FROM service_profiles WHERE id = ?').get(up(id)) as ProfileRow | undefined : undefined),
    spec: (id: string | null) => (id ? db.prepare('SELECT * FROM resource_specs WHERE id = ?').get(id) as { id: string; category: string; name: string; port_count: number | null; attrs: string } | undefined : undefined),
    loc: (id: string | null) => (id ? db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as LocationRow | undefined : undefined),
    locByRka: (rka: string) => db.prepare('SELECT * FROM locations WHERE rka_id = ?').get(String(rka).trim()) as LocationRow | undefined,
    children: (id: string) => db.prepare('SELECT * FROM locations WHERE parent_id = ? ORDER BY level, CAST(number AS INTEGER), name').all(id) as unknown as LocationRow[],
  };

  /* ───────────── Журнал + transactional outbox ───────────── */

  function logEvent(ctx: Ctx, e: {
    action: string; order_id?: string | null; ont_serial?: string | null; port_id?: string | null;
    source?: string | null; summary: string; data?: Record<string, unknown>; at?: string; entity?: Record<string, unknown>;
  }) {
    const at = e.at ?? nowIso();
    db.prepare(
      `INSERT INTO events(at, action, order_id, ont_serial, port_id, channel, tool, source, actor, summary, data)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(at, e.action, e.order_id ?? null, e.ont_serial ?? null, e.port_id ?? null,
      ctx.channel, ctx.tool ?? null, e.source ?? null, ctx.actor ?? null, e.summary, e.data ? JSON.stringify(e.data) : null);
    // Оповещение абонентов о массовой аварии / восстановлении — CRM (биллинг) получает его по своей подписке TMF656 (hub).
    // Событие слоя OSS (techacc OPS_EVENTS): в шину его пишет techacc.publish, здесь — только подписчикам TMF656, до выхода ниже.
    if (e.action === 'problem_customer_notice' && e.entity?.serviceProblem) queueTmf('serviceProblemManagement', 'ServiceProblemAttributeValueChangeEvent', 'serviceProblem', e.entity.serviceProblem, at);
    const m = EVENT_MAP[e.action] ?? WFM_EVENTS[e.action];   // события WFM (TMF646 визит, угроза срыва, материалы) — в wfm.ts
    if (!m) return;
    // Событие пишется в той же транзакции, что и изменение состояния: либо оба, либо ничего.
    const eventId = `EVT-${randomUUID()}`;
    const payload = {
      eventId, eventTime: at, eventType: m.type, '@type': m.type, correlationId: e.order_id ?? e.ont_serial ?? e.port_id ?? null,
      domain: 'DALACOM.TechnicalInventory', title: e.action, description: e.summary, priority: e.action.startsWith('incident') ? 'high' : 'normal',
      reportingSystem: { id: 'dalacom-tech-accounting', name: 'DALACOM · Техучёт GPON и УТО' },
      source: { channel: ctx.channel, tool: ctx.tool ?? null, actor: ctx.actor ?? null, origin: e.source ?? null },
      api: m.api,
      event: { [m.entity]: { order_id: e.order_id ?? null, ont_serial: e.ont_serial ?? null, port_id: e.port_id ?? null, ...(e.entity ?? {}), ...(e.data ?? {}) } },
    };
    db.prepare(`INSERT INTO outbox(event_id, event_type, topic, msg_key, payload, created_at) VALUES(?,?,?,?,?,?)`)
      .run(eventId, m.type, m.topic, e.order_id ?? e.ont_serial ?? e.port_id ?? null, JSON.stringify(payload), at);
  }

  function addHistory(ctx: Ctx, h: {
    serial: string; action: string; from_status: string | null; to_status: string; order_id?: string | null;
    installer_id?: string | null; warehouse_id?: string | null; address_id?: string | null; box_id?: string | null;
    port_id?: string | null; note?: string | null; at?: string; document_ref?: string | null;
  }) {
    db.prepare(
      `INSERT INTO terminal_history(serial, at, action, from_status, to_status, order_id, installer_id, warehouse_id, address_id, box_id, port_id, actor, document_ref, note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(h.serial, h.at ?? nowIso(), h.action, h.from_status, h.to_status, h.order_id ?? null, h.installer_id ?? null,
      h.warehouse_id ?? null, h.address_id ?? null, h.box_id ?? null, h.port_id ?? null, ctx.actor ?? null, h.document_ref ?? null, h.note ?? null);
  }

  let netEditRef: ReturnType<typeof createNetEdit> | null = null;   // 15.12: абонентская линия по факту монтажа (конструктор сети создаётся ниже)
  /* ───────────── WFM: наряды, визиты, назначение (TMF697 / TMF713 / TMF646) ───────────── */
  const wfm = createWfm(db, {
    logEvent, tx: <T>(fn: () => T) => tx(db, fn), normalizePortId, serialFromQr,
    confirmInstallation: (c, o, p, s, d) => confirmInstallation(c, o, p, s, d),
    confirmSurvey: (c, i) => confirmSurvey(c, i),
    reservePort: (c, o, a, p) => reservePort(c, o, a, undefined, p),
    onCompleted: (c, id) => { assurance.workOrderCompleted(c, id); dismantleCompleted(c, id); try { netEditRef?.lineFromWorkOrder(c, id); } catch { /* линия — дополнение, наряд закрывается */ } },
    startServiceTest: (c, orderId) => startServiceTest(c, orderId),
    cantFix: (c, orderId, reason) => onCantFix(c, orderId, reason),
  });
  /* ───────────── Аварии (TMF656/642), ограничения, загрузки и сверка, обзор ───────────── */
  const assurance: Assurance = createAssurance(db, {
    logEvent, tx: <T>(fn: () => T) => tx(db, fn), wfm: () => wfm, affectedByElement, receiveTerminals, normalizePortId,
    // 15.12: рабочее место диспетчера аварий — роутеры (симулятор ACS / TR-069), аварии на элементах сети, топология линии
    device: {
      status: (serial: string) => deviceStatus(serial),
      markOnline: (serial: string, note: string) => { const at = nowIso(); markOnline(serial, at, note); db.prepare('UPDATE device_mgmt SET rx_override = NULL WHERE serial = ?').run(serial); },
      markOffline: (serial: string, note: string) => {
        const at = nowIso();
        db.prepare(`INSERT INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at) VALUES(?,0,?,NULL,?,?)
          ON CONFLICT(serial) DO UPDATE SET online = 0, note = excluded.note, updated_at = excluded.updated_at`).run(serial, new Date(Date.now() - 60_000).toISOString(), note, at);
      },
      setRx: (serial: string, rx: number | null) => {
        const at = nowIso();
        db.prepare(`INSERT INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at, rx_override) VALUES(?,1,?,NULL,?,?,?)
          ON CONFLICT(serial) DO UPDATE SET online = 1, rx_override = excluded.rx_override, updated_at = excluded.updated_at`).run(serial, at, rx == null ? 'Уровень сигнала в норме' : 'Низкий оптический сигнал', at, rx);
      },
    },
    incident: (c: Ctx, elementId: string, action: 'start' | 'clear', note?: string) => simulateNetworkIncident(c, elementId, action, note),
    activeIncident: (elementId: string) => db.prepare(`SELECT * FROM incidents WHERE element_id = ? AND status = 'active'`).get(elementId) as { id: string; element_id: string; started_at: string } | undefined,
    pathOfOnt: (serial: string) => { const port = db.prepare('SELECT box_id FROM box_ports WHERE ont_serial = ?').get(serial) as { box_id: string } | undefined; return port ? networkPath(port.box_id) : null; },
  });

  /* ───────────── Резерв со сроком: истечение (TTL) ───────────── */

  const TTL_CTX: Ctx = { channel: 'system', tool: 'reservation-ttl', actor: 'system:reservation-ttl' };

  /** Освобождает просроченные резервы. Вызывается внутри уже открытой транзакции. */
  function expireDueIn(now = nowIso()) {
    const due = db.prepare(`SELECT * FROM box_ports WHERE state = 'reserved' AND reserved_until IS NOT NULL AND reserved_until <= ?`).all(now) as unknown as PortRow[];
    for (const p of due) {
      const box = q.box(p.box_id)!;
      db.prepare(`UPDATE box_ports SET state = 'free', order_id = NULL, reserved_until = NULL, updated_at = ? WHERE id = ?`).run(now, p.id);
      if (p.order_id) db.prepare(`UPDATE orders SET status = 'new' WHERE id = ? AND status = 'port_reserved'`).run(p.order_id);
      if (p.order_id) wfm.hooks.orderCancelled(TTL_CTX, p.order_id, 'Срок резерва порта истёк');
      logEvent(TTL_CTX, {
        action: 'reservation_expired', order_id: p.order_id, port_id: p.id, at: now,
        summary: `Срок резерва истёк: ${box.name}, порт ${p.number} освобождён. Заказ ${p.order_id} вернулся в очередь на резерв.`,
        data: { box: box.name, port: p.number, reserved_until: p.reserved_until },
        entity: { '@type': 'ResourceReservation', state: 'cancelled', stateChangeReason: 'истёк reservationPeriod', reservationPeriod: { endDateTime: p.reserved_until } },
      });
    }
    return due.length;
  }
  /** Самостоятельный вызов (таймер API/MCP-сервера): открывает транзакцию, только если есть что освобождать. */
  function expireDue() {
    const any = db.prepare(`SELECT 1 FROM box_ports WHERE state = 'reserved' AND reserved_until IS NOT NULL AND reserved_until <= ? LIMIT 1`).get(nowIso());
    const n = any ? tx(db, () => expireDueIn()) : 0;
    // Тот же фоновый тик ведёт повторы автотеста и ожидание ответа системы (бриф OSS, разд. 10)
    try { const held = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wfm_slot_holds'").get() && db.prepare("SELECT 1 FROM wfm_slot_holds WHERE status = 'held' AND expires_at <= ? LIMIT 1").get(nowIso()); if (held) tx(db, () => wfm.expireHolds()); } catch (e) { if (!/database is (locked|not open)|not open/i.test(String((e as Error)?.message))) throw e; }
    try { runDueTests(); } catch (e) { if (!/database is (locked|not open)|not open/i.test(String((e as Error)?.message))) throw e; }
    return n;
  }

  /* ───────────── Адресный справочник ───────────── */

  function pathOf(id: string | null): LocationRow[] {
    const out: LocationRow[] = [];
    let cur = q.loc(id);
    while (cur) { out.unshift(cur); cur = q.loc(cur.parent_id); }
    return out;
  }
  const buildingOf = (locId: string | null) => pathOf(locId).find((l) => l.level === 'building');

  function locView(l: LocationRow) {
    return {
      id: l.id, level: l.level, name: l.name, full_name: l.full_name, rka_id: l.rka_id, origin: l.origin, origin_label: LABEL_RU.origin[l.origin],
      number: l.number, floor: l.floor,
      geo: l.lat != null
        ? { lat: l.lat, lon: l.lon, source: l.geo_source, accuracy_m: l.geo_accuracy_m, measured_at: l.geo_measured_at, status: l.geo_status }
        : { lat: null, lon: null, status: l.geo_status ?? 'unconfirmed' },
      ...(l.level === 'building' ? { developer: l.developer, build_model: l.build_model } : {}),
    };
  }

  /** Состояние линии квартиры: порт, ONT, услуга. */
  function unitLine(unitId: string) {
    const port = q.portOfUnit(unitId);
    const svc = q.serviceOfUnit(unitId);
    if (!port && !svc) return null;
    const box = port ? q.box(port.box_id) : undefined;
    const prof = q.profile(svc?.profile_id ?? null);
    return {
      port_id: port?.id ?? null, port_number: port?.number ?? null, box_id: box?.id ?? null, box_name: box?.name ?? null,
      ont_serial: port?.ont_serial ?? svc?.ont_serial ?? null, order_id: svc?.order_id ?? port?.order_id ?? null,
      service_id: svc?.id ?? null, service_status: svc?.status ?? null, service_status_label: svc ? LABEL_RU.service[svc.status] : null, service_reason: svc?.reason ?? null, service_source: svc?.source ?? null,
      profile: prof ? { id: prof.id, name: prof.name, kind: prof.kind, down_mbps: prof.down_mbps, up_mbps: prof.up_mbps } : null,
      line_id: port ? lineIdOf(port) : null,
      wifi_config_state: svc?.wifi_config_state ?? null, wifi_config_state_label: svc ? LABEL_RU.wifi[svc.wifi_config_state] : null,
    };
  }

  /** Поиск в эталонном справочнике: по ID, коду РКА или тексту адреса. */
  function findLocation(input: { query?: string; rka_id?: string; location_id?: string; limit?: number }) {
    let rows: LocationRow[] = [];
    if (input.location_id) { const l = q.loc(up(input.location_id)); if (l) rows = [l]; }
    else if (input.rka_id) { const l = q.locByRka(input.rka_id); if (l) rows = [l]; }
    else if (input.query) {
      const s = String(input.query).trim();
      const exact = q.loc(up(s)) ?? q.locByRka(s);
      if (exact) rows = [exact];
      else {
        const tokens = s.toLowerCase().replace(/[«»"',.]/g, ' ').replace(/\bкв\b/g, 'кв.').split(/\s+/).filter(Boolean);
        const all = db.prepare(`SELECT * FROM locations ORDER BY CASE level WHEN 'building' THEN 0 WHEN 'entrance' THEN 1 WHEN 'unit' THEN 2 ELSE 3 END, id`).all() as unknown as LocationRow[];
        rows = all.filter((l) => {
          const hay = l.full_name.toLowerCase().replace(/[«»"',]/g, ' ');
          const words = hay.split(/\s+/).map((w) => w.replace(/\.$/, ''));
          // Числа (дом, квартира) сравниваются целым словом: «кв 7» не находит кв. 17 и 27.
          return tokens.every((t) => (/^\d+$/.test(t) ? words.includes(t) : hay.includes(t.replace(/\.$/, ''))));
        });
      }
    } else fail('VALIDATION_ERROR', 'Укажите query, rka_id или location_id.');
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 50);
    return {
      total: rows.length,
      results: rows.slice(0, limit).map((l) => {
        const path = pathOf(l.id);
        const ent = path.find((p) => p.level === 'entrance');
        const bld = path.find((p) => p.level === 'building');
        const sp = (ent && q.addressOfLocation(ent.id)) ?? (bld && q.addressOfLocation(bld.id));
        return {
          ...locView(l),
          path: path.map((p) => ({ id: p.id, level: p.level, name: p.name, rka_id: p.rka_id })),
          service_point: sp ? { address_id: sp.id, serving_box_id: sp.serving_box_id, feasibility: sp.feasibility } : null,
          build_model: bld?.build_model ?? null,
          ...(l.level === 'unit' ? { line: unitLine(l.id) } : {}),
          ...(l.level === 'entrance' || l.level === 'building' ? { units: db.prepare(`SELECT count(*) n FROM locations WHERE level = 'unit' AND (parent_id = ? OR parent_id IN (SELECT id FROM locations WHERE parent_id = ?))`).get(l.id, l.id) as { n: number } } : {}),
        };
      }),
    };
  }

  /* ───────────── Схема подключения, line-id и счётчики ───────────── */

  /** Полный снимок спрашивает путь и состояние вышестоящего оборудования для каждого порта: на время снимка — один раз на шкаф. */
  let snap: { path: Map<string, ReturnType<typeof readPath>>; node: Map<string, { bad: Blocked | null; up: string[] }> } | null = null;
  type Blocked = { id: string; administrativeState: string | null; operationalState: string | null; resourceStatus: string | null };
  function networkPath(boxId: string) {
    if (!snap) return readPath(boxId);
    if (!snap.path.has(boxId)) snap.path.set(boxId, readPath(boxId));
    return snap.path.get(boxId)!;
  }
  function readPath(boxId: string) {
    const r = db.prepare(
      `SELECT b.id box_id, b.name box_name, s.id splitter_id, s.name splitter_name, s.ratio, s.outputs,
              s.odf_port, o.id odf_id, o.name odf_name, o.capacity odf_capacity, op.id olt_port_id, op.name olt_port_name, op.slot, op.number pon_number,
              ol.id olt_id, ol.name olt_name, ol.pon_capacity,
              ps.id parent_id, ps.name parent_name, nullif(ps.ratio, '') parent_ratio, s.parent_output, ps.location parent_location
         FROM boxes b
         LEFT JOIN splitters s ON s.id = b.splitter_id
         LEFT JOIN splitters ps ON ps.id = s.parent_splitter_id
         LEFT JOIN odfs o ON o.id = s.odf_id
         LEFT JOIN olt_ports op ON op.id = s.olt_port_id
         LEFT JOIN olts ol ON ol.id = op.olt_id
        WHERE b.id = ?`,
    ).get(boxId) as Record<string, string | number | null> | undefined;
    if (!r) return null;
    return {
      olt: { id: r.olt_id, name: r.olt_name, capacity: r.pon_capacity },
      olt_port: { id: r.olt_port_id, name: r.olt_port_name, slot: r.slot, number: r.pon_number },
      odf: { id: r.odf_id, name: r.odf_name, capacity: r.odf_capacity, port: r.odf_port },
      splitter: { id: r.splitter_id, name: r.splitter_name, ratio: r.ratio, outputs: r.outputs },
      box: { id: r.box_id, name: r.box_name },
      // Каскад: сплиттер 1-го каскада (в муфте) → выход → сплиттер 2-го каскада (в шкафу)
      parent_splitter: r.parent_id ? { id: r.parent_id, name: r.parent_name, ratio: r.parent_ratio, output: r.parent_output, location: r.parent_location } : null,
      text: r.splitter_id == null
        ? `${r.box_name}: без сплиттера (прямое волокно)`
        : [`${r.olt_name} ${r.olt_port_name}`, r.odf_name, r.parent_id ? `${r.parent_name}${r.parent_ratio ? ` (${String(r.parent_ratio).replace('x', '×')})` : ''}, выход ${r.parent_output}` : null,
            `${r.splitter_name} (${String(r.ratio).replace('x', '×')})`, r.box_name].filter(Boolean).join(' → '),
    };
  }

  /**
   * Идентификатор линии для BNG (circuit-id / «idport»): OLT, frame/slot/port, номер ONU на PON.
   * Формат как у Option 82 / PPPoE IA; точный шаблон согласуется с владельцем BNG.
   */
  function lineIdOf(p: PortRow) {
    if (p.splitter_output == null) return null;
    const path = networkPath(p.box_id);
    if (!path?.olt.name) return null;
    return `${path.olt.name} xpon 0/${path.olt_port.slot}/${path.olt_port.number}:${p.splitter_output}`;
  }

  /** Состояние оборудования перед бронью (OSS, акт. сценарий 17): порт, его ОРК и всё выше по сети — сплиттеры, кросс, порт OLT, OLT.
   *  Состояния — TMF639 v4: administrativeState locked | shutdown, operationalState disable, resourceStatus standby | suspended
   *  (принято, но не введено; выводится; отключено; приостановлено). Такое оборудование не бронируется. Записи состояний — слой техучёта (ops_resources). */
  let opsReady = false;
  function opsNode(id: string): { bad: Blocked | null; up: string[] } {
    const kept = snap?.node.get(id); if (kept) return kept;
    const r = db.prepare('SELECT id, administrative_state, operational_state, resource_status FROM ops_resources WHERE id = ?').get(id) as
      { id: string; administrative_state: string | null; operational_state: string | null; resource_status: string | null } | undefined;
    const bad = r && (['locked', 'shutdown'].includes(r.administrative_state ?? '') || r.operational_state === 'disable' || ['standby', 'suspended'].includes(r.resource_status ?? ''))
      ? { id: r.id, administrativeState: r.administrative_state, operationalState: r.operational_state, resourceStatus: r.resource_status } : null;
    const n = { bad, up: bad ? [] : (db.prepare(`SELECT related_id FROM ops_relationships WHERE resource_id = ? AND relationship_type IN ('connectedTo', 'isContainedIn')`).all(id) as Array<{ related_id: string }>).map((u) => u.related_id) };
    snap?.node.set(id, n);
    return n;
  }
  function blockedResource(p: PortRow): { id: string; administrativeState: string | null; operationalState: string | null; resourceStatus: string | null } | null {
    if (!opsReady) opsReady = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ops_resources'`).get();
    if (!opsReady) return null;
    const path = networkPath(p.box_id);
    const ids: string[] = [p.id, p.box_id, ...(path ? [path.parent_splitter?.id, path.splitter.id, path.odf.id, path.olt_port.id, path.olt.id] : [])]
      .filter((x): x is string => typeof x === 'string' && !!x);
    const seen = new Set<string>();
    const queue = [...ids];
    while (queue.length && seen.size < 64) {
      const cur = queue.shift()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const n = opsNode(cur);
      if (n.bad) return n.bad;
      queue.push(...n.up);
    }
    return null;
  }
  const bookable = (p: PortRow) => isAvailable(p) && !blockedResource(p);
  const blockText = (b: NonNullable<ReturnType<typeof blockedResource>>) =>
    `${b.id}: ${b.administrativeState === 'shutdown' ? 'выводится из эксплуатации' : b.administrativeState === 'locked' ? 'заблокирован (принят, но не введён)' : b.operationalState === 'disable' ? 'отключён' : 'не в работе'} (${[b.administrativeState, b.operationalState, b.resourceStatus].filter(Boolean).join(', ')})`;

  function boxCounts(ports: PortRow[]) {
    const c = { physical: ports.length, lit: 0, available: 0, reserved: 0, occupied: 0, not_lit: 0, faulty: 0 };
    for (const p of ports) {
      if (p.splitter_output != null) c.lit++;
      const d = displayState(p);
      if (d === 'not_lit') c.not_lit++;
      else if (d === 'faulty') c.faulty++;
      else if (d === 'reserved') c.reserved++;
      else if (d === 'occupied') c.occupied++;
      if (bookable(p)) c.available++;
    }
    return c;
  }

  function activeIncidentsFor(boxId: string) {
    const path = networkPath(boxId);
    if (!path) return [];
    const ids = [path.olt.id, path.olt_port.id, path.odf.id, path.splitter.id, path.box.id].filter(Boolean);
    return db.prepare(`SELECT * FROM incidents WHERE status = 'active' AND element_id IN (${ids.map(() => '?').join(',')})`)
      .all(...(ids as string[])) as Array<{ id: string; element_id: string; started_at: string; note: string | null; source: string }>;
  }

  /* ───────────── check_address (TMF645 Service Qualification) ───────────── */

  /** Принимает ID точки обслуживания (ADDR-MNS-…), ID из справочника (LOC-…) или код РКА. */
  function resolveAddressInput(raw: string): { a: AddressRow; unit: LocationRow | null } {
    const s = String(raw ?? '').trim();
    const direct = q.address(s);
    if (direct) return { a: direct, unit: null };
    const l = q.loc(up(s)) ?? q.locByRka(s);
    if (!l) fail('ADDRESS_NOT_FOUND', `Адрес ${raw} не найден ни в техучёте, ни в адресном справочнике (ID / РКА).`, { address_id: raw });
    const path = pathOf(l!.id);
    for (const p of [...path].reverse()) {
      const a = q.addressOfLocation(p.id);
      if (a) return { a, unit: l!.level === 'unit' ? l! : null };
    }
    return fail('ADDRESS_NOT_FOUND', `${l!.full_name} есть в справочнике, но точка обслуживания (подъезд/дом) ещё не заведена в техучёт.`, { location_id: l!.id });
  }

  /** заказ, за которым закреплена линия помещения (порт или живая услуга), — то же условие, что UNIT_OCCUPIED в registerOrder */
  function connectedOrderOf(unitId: string): string | null {
    const port = q.portOfUnit(unitId), svc = q.serviceOfUnit(unitId);
    return port?.order_id ?? svc?.order_id ?? null;
  }
  /** адреса (точки обслуживания), у которых помещение-дом уже на линии с заказом: для карты биллинга (GET /api/integration/connected-addresses) */
  function connectedAddresses() {
    const rows = db.prepare(`SELECT a.id address_id, COALESCE(p.order_id, s.order_id) order_id FROM addresses a
      LEFT JOIN box_ports p ON p.unit_id = a.location_id AND p.order_id IS NOT NULL
      LEFT JOIN services s ON s.unit_id = a.location_id AND s.status <> 'terminated' AND s.order_id IS NOT NULL
      WHERE COALESCE(p.order_id, s.order_id) IS NOT NULL`).all() as { address_id: string; order_id: string }[];
    return { items: rows, count: rows.length, at: nowIso() };
  }
  function checkAddress(addressInput: string) {
    expireDue();
    const { a, unit } = resolveAddressInput(addressInput);
    const loc = q.loc(a.location_id);
    const bld = buildingOf(a.location_id);
    const address = {
      id: a.id, name: a.name, house: a.house, entrance: a.entrance, location_id: a.location_id, rka_id: bld?.rka_id ?? null,
      origin: loc?.origin ?? null, ...(a.lat != null ? { lat: a.lat, lon: a.lon } : {}),
    };
    const unitInfo = unit ? { ...locView(unit), line: unitLine(unit.id) } : null;
    /**
     * Ответ TMF645 v5.0.0 (serviceQualificationItem): appointmentRequired — нужен ли выезд; alternateServiceProposal.alternateServiceAvailabilityDate —
     * срок появления ёмкости (не известен — null, не выдумываем); eligibilityResultReason — причина отказа.
     */
    const tmf = (f: Feasibility, appointmentRequired: boolean | null, reason?: { code: string; label: string }) => ({
      qualificationResult: f === 'available' ? 'qualified' : 'unqualified',
      expirationDate: addMin(nowIso(), 24 * 60), appointmentRequired,
      eligibilityResultReason: f === 'available' ? [] : [{ '@type': 'EligibilityResultReason', code: reason?.code ?? f, label: reason?.label ?? LABEL_RU.feasibility[f] }],
      alternateServiceProposal: f === 'no_free_ports' ? [{ '@type': 'AlternateServiceProposal', alternateServiceAvailabilityDate: null }] : [],
    });
    // 14.12: помещение (частный дом или квартира) уже на линии с заказом — подключать нечего, и так же ответит registerOrder (UNIT_OCCUPIED);
    // свободные порты шкафа здесь ни при чём. Дом застройщика отвечает своей веткой ниже (линия квартиры).
    const dwelling = unit ?? (loc && isDwelling(loc) && loc.level === 'building' ? loc : null);
    const busyOrder = dwelling && bld?.build_model !== 'preinstalled' ? connectedOrderOf(dwelling.id) : null;
    if (busyOrder) {
      return {
        address, unit: unitInfo, feasibility: 'already_connected' as Feasibility, label: LABEL_RU.feasibility.already_connected,
        available_ports: 0, reason: `${dwelling!.full_name}: линия уже закреплена за заказом ${busyOrder} — адрес подключён к DALACOM.`, order_id: busyOrder,
        box: null, path: null, connection_mode: null, tmf: tmf('already_connected', null, { code: 'alreadyConnected', label: 'Адрес уже подключён' }),
      };
    }
    if (a.feasibility !== 'confirmed' || !a.serving_box_id) {
      return {
        address, unit: unitInfo, feasibility: 'requires_check' as Feasibility, label: LABEL_RU.feasibility.requires_check,
        available_ports: 0, reason: a.note ?? 'Нет подтверждённых данных об обслуживающей ОРК.', box: null, path: null,
        connection_mode: null, tmf: tmf('requires_check', null, { code: 'surveyRequired', label: 'Требуется обследование' }),
      };
    }
    const ports = q.ports(a.serving_box_id);
    const counts = boxCounts(ports);
    const path = networkPath(a.serving_box_id)!;
    const availableNumbers = ports.filter(bookable).map((p) => p.number);
    const incidents = activeIncidentsFor(a.serving_box_id);
    const apartments = loc?.level === 'entrance' ? (db.prepare(`SELECT count(*) n FROM locations WHERE parent_id = ? AND level = 'unit'`).get(loc.id) as { n: number }).n : null;
    const coverage = apartments ? { apartments, lit_ports: counts.lit, physical_ports: counts.physical, ratio: Math.round((counts.lit / apartments) * 100) / 100 } : null;
    const warning = incidents.length ? { warning: `Активная авария на участке: ${incidents.map((i) => i.element_id).join(', ')}` } : {};

    // Модель застройщика: линия в каждую квартиру уже проложена, ONT установлен.
    if (bld?.build_model === 'preinstalled') {
      const lines = ports.filter((p) => p.unit_id);
      // линии через оборудование не в работе (TMF639) не предлагаются
      const lineBlk = lines.map((p) => blockedResource(p)).find(Boolean) ?? null;
      const freeLines = lines.filter((p) => !p.order_id && !blockedResource(p)).length;
      const unitLineInfo = unit ? unitLine(unit.id) : null;
      const unitPort = unitLineInfo?.port_id ? ports.find((p) => p.id === unitLineInfo.port_id) : undefined;
      const unitBlk = unitPort ? blockedResource(unitPort) : null;
      const unitFree = unitLineInfo ? !unitLineInfo.order_id && !unitBlk : null;
      const feasibility: Feasibility = unit ? (unitLineInfo ? (unitFree ? 'available' : 'no_free_ports') : 'requires_check') : (freeLines > 0 ? 'available' : 'no_free_ports');
      // Ветка «ONT есть»: ONT квартиры неисправен или не виден на OLT — qualified с выездом на замену ONT (бриф OSS, разд. 2)
      const fault = unit && unitFree ? ontFault(unitLineInfo!.ont_serial) : null;
      const reason = unit
        ? (unitLineInfo
          ? (unitFree
            ? (fault
              ? `${unit.full_name}: ${fault}. Подключение возможно с выездом на замену ONT; в учёте — расхождение.`
              : `${unit.full_name}: ONT ${unitLineInfo.ont_serial} уже установлен (${unitLineInfo.box_name}, порт ${unitLineInfo.port_number}), работает Free 1 Мбит/с. Подключение — регистрацией договора, без выезда инсталлятора.`)
            : unitBlk ? `${unit.full_name}: оборудование на линии не в работе — ${blockText(unitBlk)}.` : `${unit.full_name}: линия уже закреплена за заказом ${unitLineInfo.order_id}.`)
          : `${unit.full_name}: линия в квартиру не найдена — требуется обследование.`)
        : lineBlk && !freeLines ? `Дом сдан застройщиком с ONT в каждой квартире, но оборудование на линии не в работе — ${blockText(lineBlk)}. Подключение после ввода в эксплуатацию.`
          : `Дом сдан застройщиком с ONT в каждой квартире. В подъезде ${lines.length} линий (${path.box.name}), без абонента — ${freeLines}: работают на Free 1 Мбит/с.`;
      const blkP = unit ? unitBlk : (!freeLines ? lineBlk : null);
      return {
        address, unit: unitInfo, feasibility, label: LABEL_RU.feasibility[feasibility], available_ports: unit ? (unitFree ? 1 : 0) : freeLines, reason,
        box: { id: path.box.id, name: path.box.name }, path: path.text, counts, available_port_numbers: availableNumbers,
        connection_mode: 'preinstalled_line', lines: { total: lines.length, without_subscriber: freeLines }, coverage, ...warning,
        ...(fault ? { ont_fault: fault } : {}),
        ...(blkP ? { blocked_by: { resource_id: blkP.id, administrative_state: blkP.administrativeState, operational_state: blkP.operationalState, resource_status: blkP.resourceStatus } } : {}),
        tmf: tmf(feasibility, feasibility === 'available' ? !!fault : null, feasibility === 'requires_check' ? { code: 'surveyRequired', label: 'Требуется обследование' }
          : feasibility === 'no_free_ports' ? (blkP ? { code: 'resourceNotAvailable', label: 'Оборудование не в работе' } : { code: 'noCapacity', label: 'Нет ёмкости' }) : undefined),
      };
    }

    const feasibility: Feasibility = counts.available > 0 ? 'available' : 'no_free_ports';
    // свободные порты есть, но оборудование на пути не в работе (TMF639) — это не «нет ёмкости», а «оборудование не введено/выводится»
    const blk = feasibility === 'no_free_ports' ? ports.filter(isAvailable).map((p) => blockedResource(p)).find(Boolean) ?? null : null;
    const reason = feasibility === 'available'
      ? `Подъезд обслуживается ${path.box.name}. Доступно ${counts.available} из ${counts.lit} портов, заведённых в линию (физически ${counts.physical}). Свободные порты: ${availableNumbers.join(', ')}.`
      : blk ? `Подъезд обслуживается ${path.box.name}, но оборудование на линии не в работе — ${blockText(blk)}. Порты не бронируются до ввода в эксплуатацию.`
        : `Подъезд обслуживается ${path.box.name}, но все ${counts.lit} портов, заведённых в линию, заняты или зарезервированы. Порты, не заведённые в линию (${counts.not_lit}), для подключения не используются.`;
    return {
      address, unit: unitInfo, feasibility, label: LABEL_RU.feasibility[feasibility], available_ports: counts.available, reason,
      box: { id: path.box.id, name: path.box.name }, path: path.text, counts, available_port_numbers: availableNumbers,
      connection_mode: 'new_port', coverage, ...warning, ...(blk ? { blocked_by: { resource_id: blk.id, administrative_state: blk.administrativeState, operational_state: blk.operationalState, resource_status: blk.resourceStatus } } : {}),
      // eligibilityUnavailabilityReason (TMF645) — code/label задаёт оператор: resourceNotAvailable — значение DALACOM
      tmf: tmf(feasibility, feasibility === 'available' ? true : null, feasibility === 'no_free_ports' ? (blk ? { code: 'resourceNotAvailable', label: 'Оборудование не в работе' } : { code: 'noCapacity', label: 'Нет ёмкости' }) : undefined),
    };
  }

  /** ONT квартиры в учёте, но неисправен или не зарегистрирован на OLT (бриф OSS, разд. 2; правило OSS 2). Авария сети — не неисправность ONT. */
  function ontFault(serial: string | null): string | null {
    if (!serial) return null;
    const t = q.terminal(serial);
    if (!t) return null;
    if (t.status === 'faulty') return `ONT ${t.serial} неисправен`;
    const port = db.prepare('SELECT box_id FROM box_ports WHERE ont_serial = ?').get(t.serial) as { box_id: string } | undefined;
    if (port && activeIncidentsFor(port.box_id).length) return null;
    const svc = q.serviceOfOnt(t.serial);
    if (svc?.status === 'activation_failed') return `ONT ${t.serial} не виден на OLT${svc.reason ? ` (${svc.reason})` : ''}`;
    return null;
  }

  /**
   * Проверка техвозможности по запросу CRM (TMF645 POST): тот же расчёт, что check_address, плюс следствия из правил OSS:
   * unqualified — адрес в список «спрос без покрытия» (бриф OSS, разд. 2; правило 3); адрес не обследован — наряд «Обследование адреса» в WFM (правило 4).
   */
  function qualify(ctx: Ctx, addressInput: string) {
    const r = checkAddress(addressInput);
    if (r.tmf.qualificationResult === 'qualified') return r;
    return tx(db, () => {
      recordDemand(ctx, r);
      const survey = r.feasibility === 'requires_check' ? requestSurvey(ctx, r.address.id, null) : null;
      return { ...r, ...(survey ? { survey_work_order: survey } : {}) };
    });
  }
  /** Спрос без покрытия: адреса, по которым проверка дала unqualified (eTOM 1.5.4.1.1 — для планирования сети). */
  function recordDemand(ctx: Ctx, r: ReturnType<typeof checkAddress>, orderId: string | null = null) {
    const at = nowIso();
    const key = (r.unit?.id as string | undefined) ?? r.address.id;
    const reason = r.tmf.eligibilityResultReason[0] ?? { code: r.feasibility, label: r.label };
    const ex = db.prepare('SELECT id, requests FROM oss_demand WHERE place_id = ?').get(key) as { id: number; requests: number } | undefined;
    if (ex) {
      db.prepare('UPDATE oss_demand SET requests = requests + 1, last_at = ?, reason_code = ?, reason = ?, order_id = coalesce(?, order_id) WHERE id = ?')
        .run(at, reason.code, reason.label, orderId, ex.id);
    } else {
      db.prepare(`INSERT INTO oss_demand(place_id, address_id, location_id, rka_id, name, reason_code, reason, requests, first_at, last_at, order_id, channel)
                  VALUES(?,?,?,?,?,?,?, 1, ?,?,?,?)`)
        .run(key, r.address.id, (r.unit?.id as string | undefined) ?? r.address.location_id, r.address.rka_id, (r.unit?.full_name as string | undefined) ?? r.address.name,
          reason.code, reason.label, at, at, orderId, ctx.channel);
    }
    logEvent(ctx, { action: 'qualification_unqualified', order_id: orderId, summary: `${(r.unit?.full_name as string | undefined) ?? r.address.name}: unqualified — ${reason.label}. Адрес в списке «спрос без покрытия».`,
      data: { place: key, address: r.address.id, reason: reason.code },
      entity: { '@type': 'CheckServiceQualification', state: 'done', qualificationResult: 'unqualified', eligibilityResultReason: [reason] } });
  }
  function demandWithoutCoverage() {
    const rows = db.prepare('SELECT * FROM oss_demand ORDER BY last_at DESC').all() as Array<Record<string, unknown>>;
    return { total: rows.length, requests: rows.reduce((s, x) => s + Number(x.requests ?? 0), 0), items: rows };
  }
  /** Наряд «Обследование адреса» в WFM — один на адрес, пока не выполнен. */
  function requestSurvey(ctx: Ctx, addressId: string, orderId: string | null) {
    const cur = db.prepare(`SELECT o.id FROM wfm_work_orders o JOIN wfm_works w ON w.work_order_id = o.id
      WHERE o.address_id = ? AND w.spec_id = 'WS-SURVEY' AND o.state IN ('acknowledged','pending','held','inProgress') LIMIT 1`).get(addressId) as { id: string } | undefined;
    if (cur) return cur.id;
    const a = q.address(addressId);
    const wo = wfm.createWorkOrder(ctx, { spec_id: 'WS-SURVEY', order_id: orderId, address_id: addressId,
      description: `Обследование адреса: ${a?.name ?? addressId} — найти ОРК и свободный порт, подтвердить техвозможность`,
      related: orderId ? [{ id: orderId, '@referredType': 'ServiceOrder', role: 'origin' }] : [] });
    logEvent(ctx, { action: 'survey_requested', order_id: orderId, summary: `${a?.name ?? addressId}: адрес не обследован — OSS заказала в WFM наряд ${wo.id} «Обследование адреса».`,
      data: { work_order: wo.id, address: addressId } });
    return wo.id;
  }

  /**
   * Дома исполнительной схемы ВПТС считаются обследованными (решение PO 23.12.2026): шкаф назван схемой и у него есть порты в линии —
   * то же правило, по которому биллинг предлагает дом в приложении (src/domain/coverage.ts). Иначе заказ принимается, а порт не бронируется.
   * Вызывается при запуске сервера, повтор ничего не меняет. Дома без шкафа и шкафы без портов в линии остаются «требуется проверка».
   * Заказы, которые ждали обследования, получают порт. skip — адреса, где обследование показывают нарочно (сценарий пульта демо).
   */
  function confirmScheme(ctx: Ctx, skip: string[] = []) {
    const rows = (db.prepare(`SELECT a.id, EXISTS (SELECT 1 FROM orders o WHERE o.address_id = a.id) ordered FROM addresses a
      WHERE a.feasibility = 'unverified' AND a.serving_box_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM box_ports p WHERE p.box_id = a.serving_box_id AND p.splitter_output IS NOT NULL) ORDER BY a.id`)
      .all() as Array<{ id: string; ordered: number }>).filter((a) => !skip.includes(a.id));
    const note = 'Дом исполнительной схемы: шкаф подтверждён по схеме (решение 23.12.2026)';
    const quiet = rows.filter((a) => !a.ordered);
    if (quiet.length) tx(db, () => {
      const up = db.prepare(`UPDATE addresses SET feasibility = 'confirmed', note = ? WHERE id = ?`);
      for (const a of quiet) up.run(note, a.id);
      logEvent(ctx, { action: 'survey_confirmed', summary: `Дома исполнительной схемы считаются обследованными: ${quiet.length}. Подключение — от шкафа, указанного на схеме.`,
        data: { from_scheme: true, addresses: quiet.map((a) => a.id) } });
    });
    const reserved: string[] = [], failed: Array<{ order_id: string; error: string }> = [];
    for (const a of rows.filter((x) => x.ordered)) {
      confirmSurvey(ctx, { address_id: a.id, note });
      const waiting = db.prepare(`SELECT o.id FROM orders o WHERE o.address_id = ? AND o.status = 'new'
        AND NOT EXISTS (SELECT 1 FROM box_ports p WHERE p.order_id = o.id) ORDER BY o.created_at`).all(a.id) as Array<{ id: string }>;
      for (const o of waiting) {
        try { reservePort(ctx, o.id, a.id); reserved.push(o.id); } catch (e) { failed.push({ order_id: o.id, error: (e as Error).message }); }
      }
    }
    return { confirmed: rows.length, reserved, failed };
  }

  /* ───────────── reserve_port: бронь ресурса (TMF716 ResourceReservation; ветка «ONT нет» — reservationPeriod 7 дней) ───────────── */

  function reservePort(ctx: Ctx, orderId: string, addressId: string, ttlMinutes?: number, portId?: string) {
    return tx(db, () => {
      expireDueIn();
      const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
      const a = q.address(addressId) ?? fail('ADDRESS_NOT_FOUND', `Адрес ${addressId} не найден.`, { address_id: addressId });
      if (o.address_id !== a.id) {
        fail('ORDER_ADDRESS_MISMATCH', `Заказ ${o.id} оформлен на адрес ${o.address_id}, а запрошен резерв на ${a.id}.`,
          { order_id: o.id, order_address_id: o.address_id, requested_address_id: a.id });
      }
      if (o.status === 'cancelled') fail('ORDER_CANCELLED', `Заказ ${o.id} отменён — резерв невозможен.`, { order_id: o.id });

      const existing = q.portOfOrder(o.id);
      if (existing) {
        const box = q.box(existing.box_id)!;
        return {
          idempotent: true, order_id: o.id, port_id: existing.id, port_number: existing.number, box_id: box.id, box_name: box.name,
          port_state: existing.state, port_state_label: LABEL_RU.port[existing.state], reserved_until: existing.reserved_until,
          available_ports: boxCounts(q.ports(box.id)).available,
          message: `Повторный запрос: за заказом ${o.id} уже закреплён ${box.name}, порт ${existing.number}. Второй резерв не создан.`,
        };
      }
      if (a.feasibility !== 'confirmed' || !a.serving_box_id) {
        fail('REQUIRES_CHECK', `По адресу ${a.id} техническая возможность не подтверждена — требуется проверка.`, { address_id: a.id });
      }
      if (o.unit_id && q.portOfUnit(o.unit_id)) {
        const p = q.portOfUnit(o.unit_id)!;
        fail('LINE_ALREADY_INSTALLED', `В квартиру уже проложена линия (${p.id}, ONT ${p.ont_serial}). Резерв не нужен: подключение выполняется регистрацией заказа на готовую линию.`,
          { unit_id: o.unit_id, port_id: p.id, ont_serial: p.ont_serial });
      }
      const ttl = ttlMinutes ?? reservationTtlMin();
      if (!Number.isFinite(ttl) || ttl < 1 || ttl > 30 * 24 * 60) fail('VALIDATION_ERROR', 'ttl_minutes: от 1 минуты до 30 суток.', { ttl_minutes: ttlMinutes });
      // Детерминированный выбор: свободный, исправный, заведённый в линию порт с наименьшим номером.
      // Порт, отсканированный инсталлятором на месте (portId), — только он; иначе детерминированный выбор.
      const free = db.prepare(
        `SELECT * FROM box_ports WHERE box_id = ? AND state = 'free' AND condition = 'ok' AND splitter_output IS NOT NULL ${portId ? 'AND id = ?' : ''}
         ORDER BY number`,
      ).all(...(portId ? [a.serving_box_id!, portId] : [a.serving_box_id!])) as unknown as PortRow[];
      const box = q.box(a.serving_box_id!)!;
      // оборудование, которое заблокировано, выводится или отключено, не бронируется (OSS, акт. сценарий 17)
      const blocked = free.map((p) => blockedResource(p)).find(Boolean);
      const candidate = free.find((p) => !blockedResource(p));
      if (!candidate && blocked) fail('RESOURCE_NOT_AVAILABLE', `Бронь невозможна: ${blockText(blocked)}. Порт ${box.name} не выдаётся, пока оборудование не введено в эксплуатацию.`,
        { box_id: box.id, address_id: a.id, resource_id: blocked.id, administrative_state: blocked.administrativeState, operational_state: blocked.operationalState, resource_status: blocked.resourceStatus });
      if (!candidate && portId) fail('VALIDATION_ERROR', `Порт ${portId} нельзя занять под ${o.id}: нужен свободный исправный порт ${box.name}, заведённый в линию.`, { port_id: portId, box_id: box.id });
      if (!candidate) fail('NO_FREE_PORTS', `В ${box.name} нет свободных портов, заведённых в линию.`, { box_id: box.id, address_id: a.id });
      const at = nowIso();
      const until = addMin(at, ttl);
      const res = db.prepare(`UPDATE box_ports SET state = 'reserved', order_id = ?, reserved_until = ?, updated_at = ? WHERE id = ? AND state = 'free'`)
        .run(o.id, until, at, candidate!.id);
      if (res.changes !== 1) fail('NO_FREE_PORTS', 'Порт занят параллельным запросом. Повторите резерв.', { port_id: candidate!.id });
      db.prepare(`UPDATE orders SET status = 'port_reserved' WHERE id = ?`).run(o.id);
      const available = boxCounts(q.ports(box.id)).available;
      logEvent(ctx, {
        action: 'port_reserved', order_id: o.id, port_id: candidate!.id,
        summary: `${box.name}, порт ${candidate!.number} зарезервирован под ${o.id} до ${until.slice(0, 16).replace('T', ' ')} UTC. Доступно портов: ${available}.`,
        data: { box: box.name, port: candidate!.number, available, reserved_until: until },
        entity: { '@type': 'ResourceReservation', state: 'completed', reservationPeriod: { startDateTime: at, endDateTime: until },
          relatedEntity: [{ id: o.id, '@referredType': 'ServiceOrder', role: 'reservedFor' }],
          reservationItem: [{ id: '1', action: 'add', state: 'completed', reservationPeriod: { startDateTime: at, endDateTime: until }, resource: { id: candidate!.id, '@referredType': 'PhysicalPort' } }] },
      });
      wfm.hooks.portReserved(ctx, o.id);   // WFM: наряд «Подключение с монтажом ONT» + визит + автоназначение
      return {
        idempotent: false, order_id: o.id, port_id: candidate!.id, port_number: candidate!.number, box_id: box.id, box_name: box.name,
        splitter_output: candidate!.splitter_output, port_state: 'reserved', port_state_label: LABEL_RU.port.reserved,
        reserved_until: until, ttl_minutes: ttl, available_ports: available,
        message: `${box.name}, порт ${candidate!.number} зарезервирован под заказ ${o.id}. Резерв действует до ${until} — затем порт освободится автоматически, если ONT не выдан.`,
      };
    });
  }

  /* ───────────── release_reservation ───────────── */

  function releaseReservation(ctx: Ctx, orderId: string, reason?: string) {
    return tx(db, () => {
      expireDueIn();
      const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
      if (o.status === 'installed') {
        const p = q.portOfOrder(o.id);
        fail('INSTALLATION_CONFIRMED',
          `Монтаж по заказу ${o.id} уже подтверждён (порт ${p?.id ?? '—'} занят). Снять резерв нельзя: освобождение установленного подключения выполняется через демонтаж/расторжение, а не отменой резерва.`,
          { order_id: o.id, port_id: p?.id });
      }
      const port = q.portOfOrder(o.id);
      const ont = q.activeOntOfOrder(o.id);
      if (!port) {
        if (o.status === 'cancelled') {
          return { idempotent: true, order_id: o.id, released: false, message: `Заказ ${o.id} уже отменён, резерв был снят ранее.` };
        }
        fail('NO_RESERVATION', `За заказом ${o.id} нет зарезервированного порта.`, { order_id: o.id });
      }
      const at = nowIso();
      db.prepare(`UPDATE box_ports SET state = 'free', order_id = NULL, reserved_until = NULL, updated_at = ? WHERE id = ?`).run(at, port!.id);
      db.prepare(`UPDATE orders SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(at, o.id);
      if (ont && ont.status === 'issued') {
        db.prepare(`UPDATE terminals SET status = 'return_pending', updated_at = ? WHERE serial = ?`).run(at, ont.serial);
        addHistory(ctx, { serial: ont.serial, action: 'return_pending', from_status: 'issued', to_status: 'return_pending',
          order_id: o.id, installer_id: ont.installer_id, note: 'Заказ отменён до монтажа. Ожидается фактический возврат на склад.', at });
      }
      const box = q.box(port!.box_id)!;
      const available = boxCounts(q.ports(box.id)).available;
      logEvent(ctx, {
        action: 'reservation_released', order_id: o.id, port_id: port!.id, ont_serial: ont?.serial,
        summary: `Резерв ${box.name}, порт ${port!.number} снят: заказ ${o.id} отменён до монтажа.${ont ? ` ONT ${ont.serial} ожидает возврата.` : ''}`,
        data: { box: box.name, port: port!.number, available, ont: ont?.serial ?? null, reason: reason ?? null },
        entity: { '@type': 'ResourceReservation', state: 'cancelled', cancellationDate: at, cancellationReason: reason ?? 'Заказ отменён до монтажа' },
      });
      wfm.hooks.orderCancelled(ctx, o.id, reason ?? 'Заказ отменён до монтажа');   // WFM: cancelWorkOrder
      return {
        idempotent: false, order_id: o.id, released: true, port_id: port!.id, port_number: port!.number, available_ports: available,
        order_status: 'cancelled',
        ...(ont ? { terminal: { serial: ont.serial, status: 'return_pending', status_label: LABEL_RU.terminal.return_pending,
          next_step: `Подтвердите фактический возврат: confirm_terminal_return("${ont.serial}", "${o.id}")` } } : {}),
        message: `Резерв снят, порт ${port!.number} снова свободен.`,
      };
    });
  }

  /**
   * Отмена заказа клиентом из CRM — один каскад (OSS №25; №10 «ONT у инсталлятора при отмене»; BPMN 02 P0_T_rb).
   * Что будет с ONT, решает модель оборудования, а не кнопка:
   *  - до монтажа: бронь порта снимается (если была), заказ cancelled, ONT, выданный инсталлятору, — «ожидает возврата на склад»
   *    (в списке склада, пока не принят), наряд и визит WFM отменяются;
   *  - линия уже закреплена за заказом — ONT застройщика в квартире или монтаж подтверждён: ONT остаётся по адресу
   *    (тех. учёт №15, №22; OSS №38), линия возвращается на WELCOME-1M как при отключении, без выезда и без возврата на склад.
   * Идемпотентно: повтор по отменённому заказу ничего не меняет.
   */
  function cancelOrder(ctx: Ctx, orderId: string, reason?: string | null) {
    const why = String(reason ?? '').trim() || 'Отмена клиентом в CRM';
    const o0 = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
    if (o0.status === 'cancelled' || o0.status === 'terminated') {
      return { idempotent: true, order_id: o0.id, order_status: o0.status, message: `Заказ ${o0.id} уже ${o0.status === 'cancelled' ? 'отменён' : 'закрыт'} — повтор ничего не изменил.` };
    }
    const svc = q.serviceOfOrder(o0.id);
    if (o0.status === 'installed' && svc && svc.status !== 'terminated') {
      return tx(db, () => {
        // 15.12: сначала снять открытые наряды заказа, потом закрыть линию — иначе отмена снимала и только что созданный
        // наряд «Демонтаж и возврат оборудования» (ONT DALACOM частного дома), и порт не освобождался никогда
        wfm.hooks.orderCancelled(ctx, o0.id, why);
        terminateLine(ctx, svc, { reason: 'CUSTOMER_REQUEST', source: 'crm', ref: `Отмена заказа ${o0.id}` });
        const t = svc.ont_serial ? q.terminal(svc.ont_serial) : undefined;
        const dismantle = t?.status === 'awaiting_dismantle';
        return { idempotent: false, order_id: o0.id, order_status: 'terminated', ont_serial: svc.ont_serial, ont_stays: !dismantle, dismantle,
          message: dismantle
            ? `Заказ ${o0.id} отменён: линия возвращена в Welcome 1 Мбит/с, ONT ${svc.ont_serial} DALACOM ожидает демонтажа — наряд создан; порт освободится после снятия ONT.`
            : `Заказ ${o0.id} отменён: линия возвращена в Welcome 1 Мбит/с, ONT ${svc.ont_serial ?? ''} остаётся по адресу.`.replace(' ,', ',') };
      });
    }
    if (q.portOfOrder(o0.id)) return { ...releaseReservation(ctx, o0.id, why), ont_stays: false };
    // брони порта нет (истекла или не было), но заказ открыт: закрыть заказ, ONT инсталлятора — на возврат, наряд WFM — отменить
    return tx(db, () => {
      const at = nowIso();
      const ont = q.activeOntOfOrder(o0.id);
      db.prepare(`UPDATE orders SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(at, o0.id);
      if (ont && ont.status === 'issued') {
        db.prepare(`UPDATE terminals SET status = 'return_pending', updated_at = ? WHERE serial = ?`).run(at, ont.serial);
        addHistory(ctx, { serial: ont.serial, action: 'return_pending', from_status: 'issued', to_status: 'return_pending',
          order_id: o0.id, installer_id: ont.installer_id, note: 'Заказ отменён до монтажа. Ожидается фактический возврат на склад.', at });
      }
      logEvent(ctx, { action: 'reservation_released', order_id: o0.id, ont_serial: ont?.serial,
        summary: `Заказ ${o0.id} отменён до монтажа (брони порта не было).${ont && ont.status === 'issued' ? ` ONT ${ont.serial} ожидает возврата.` : ''}`,
        data: { ont: ont?.serial ?? null, reason: why },
        entity: { '@type': 'ResourceReservation', state: 'cancelled', cancellationDate: at, cancellationReason: why } });
      wfm.hooks.orderCancelled(ctx, o0.id, why);
      return { idempotent: false, order_id: o0.id, released: false, order_status: 'cancelled', ont_stays: false,
        ...(ont && ont.status === 'issued' ? { terminal: { serial: ont.serial, status: 'return_pending', status_label: LABEL_RU.terminal.return_pending } } : {}),
        message: `Заказ ${o0.id} отменён.` };
    });
  }

  /* ───────────── issue_terminal ───────────── */

  /**
   * Основание движения ONT — электронный документ системы, без бумаг (заказчик, 12.12): наряд WFM по заказу (TMF697 WorkOrder),
   * а если наряда нет — сам заказ (TMF641 ServiceOrder). Пишется в историю устройства и в событие TMF639 (note ресурса).
   */
  function basisOf(orderId: string | null, specs: string[] = ['WS-INSTALL-ONT', 'WS-MOVE']) {
    if (!orderId) return { ref: 'Операция склада', note: 'Операция склада' };
    const wo = db.prepare(`SELECT o.id FROM wfm_work_orders o JOIN wfm_works w ON w.work_order_id = o.id WHERE o.order_id = ? AND w.spec_id IN (${specs.map(() => '?').join(',')}) AND o.state <> 'cancelled' ORDER BY o.order_date DESC LIMIT 1`)
      .get(orderId, ...specs) as { id: string } | undefined;
    const ref = wo ? `Наряд ${wo.id} (TMF697)` : `Заказ ${orderId} (TMF641)`;
    return { ref, note: `Основание: ${ref}` };
  }
  /** Номер электронной операции склада (приход, перемещение) — присваивает система: ПРХ-20261212-1, ПМ-20261212-2. */
  function stockOpId(prefix: string, action: string) {
    const day = nowIso().slice(0, 10);
    const n = (db.prepare(`SELECT count(DISTINCT document_ref) n FROM terminal_history WHERE action = ? AND document_ref LIKE ?`).get(action, `${prefix}-${day.replace(/-/g, '')}-%`) as { n: number }).n;
    return `${prefix}-${day.replace(/-/g, '')}-${n + 1}`;
  }

  function issueTerminal(ctx: Ctx, serial: string, orderId: string, installerId: string, documentRef?: string) {
    return tx(db, () => {
      expireDueIn();
      const t = q.terminal(serial) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${serial} отсутствует в реестре УТО.`, { ont_serial: serial });
      const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
      const inst = q.installer(installerId) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${installerId} не найден.`, { installer_id: installerId });
      if (t.kind !== 'ONT') fail('TERMINAL_KIND_NOT_SUPPORTED', `${t.serial} — ${t.kind}. В первом релизе выдача под подключение поддерживается только для ONT.`, { kind: t.kind });

      if (t.order_id === o.id && (t.status === 'issued' || t.status === 'installed')) {
        if (t.installer_id !== inst.id) {
          fail('TERMINAL_UNAVAILABLE', `ONT ${t.serial} уже выдан под ${o.id} другому инсталлятору (${t.installer_id}). Несовпадающие данные — повтор отклонён.`,
            { ont_serial: t.serial, order_id: o.id, installer_id: t.installer_id, requested_installer_id: inst.id });
        }
        return { idempotent: true, ont_serial: t.serial, order_id: o.id, installer_id: inst.id, status: t.status,
          status_label: LABEL_RU.terminal[t.status], message: `Повторный запрос: ONT ${t.serial} уже выдан под ${o.id}. Вторая выдача не создана.` };
      }
      if (o.status === 'cancelled') fail('ORDER_CANCELLED', `Заказ ${o.id} отменён — выдача невозможна.`, { order_id: o.id });
      if (o.status === 'installed') fail('INSTALLATION_CONFIRMED', `По заказу ${o.id} монтаж уже подтверждён. Для замены устройства используйте replace_terminal.`, { order_id: o.id });
      // 13.12: снятый, проверенный ONT («Готов к повторной установке») выдаётся как новый; с рук инсталлятора — только если DALACOM включила правило
      const reuse = t.status === 'ready_for_reuse';
      if (reuse && !t.warehouse_id && (!SETTINGS.ontDirectReuse || t.installer_id !== inst.id))
        fail('TERMINAL_UNAVAILABLE', `ONT ${t.serial} проверен, но на руках у инсталлятора ${t.installer_id ?? '—'}: повторная установка без склада ${SETTINGS.ontDirectReuse ? '— только тем же инсталлятором' : 'выключена правилом DALACOM — сдайте ONT на склад'}.`,
          { ont_serial: t.serial, status: t.status, installer_id: t.installer_id });
      if (t.status !== 'in_stock' && !reuse) {
        fail('TERMINAL_UNAVAILABLE',
          `ONT ${t.serial} недоступен для выдачи: статус «${LABEL_RU.terminal[t.status]}»${t.order_id ? `, закреплён за ${t.order_id}` : ''}.`,
          { ont_serial: t.serial, status: t.status, bound_order_id: t.order_id });
      }
      const other = q.activeOntOfOrder(o.id);
      if (other) fail('ORDER_HAS_OTHER_TERMINAL', `Под заказ ${o.id} уже выдан ONT ${other.serial}.`, { order_id: o.id, ont_serial: other.serial });

      // ONT уезжает под заказ, а порт ещё не закреплён (заказ пришёл из биллинга сразу с нарядом): OSS бронирует порт ОРК
      // по адресу заказа (TMF716) — инсталлятор сверит его сканом QR. Нет техвозможности или свободных портов — выдача без брони.
      if (!q.portOfOrder(o.id)) {
        try { reservePort(ctx, o.id, o.address_id); }
        catch (e) { if (!(e instanceof DomainError) || !['REQUIRES_CHECK', 'NO_FREE_PORTS', 'RESOURCE_NOT_AVAILABLE', 'LINE_ALREADY_INSTALLED'].includes(e.code)) throw e; }
      }
      const at = nowIso();
      db.prepare(`UPDATE terminals SET status = 'issued', installer_id = ?, order_id = ?, warehouse_id = NULL, updated_at = ? WHERE serial = ?`)
        .run(inst.id, o.id, at, t.serial);
      // Инсталлятор выехал с устройством — резерв больше не истекает по сроку.
      db.prepare(`UPDATE box_ports SET reserved_until = NULL WHERE order_id = ? AND state = 'reserved'`).run(o.id);
      addHistory(ctx, { serial: t.serial, action: 'issued', from_status: t.status, to_status: 'issued', order_id: o.id,
        installer_id: inst.id, warehouse_id: t.warehouse_id, note: reuse ? `Повторная установка после демонтажа и диагностики: ${t.warehouse_id ? 'со склада' : 'с рук инсталлятора'} — ${inst.name}` : `Выдан со склада: ${inst.name}`, at, document_ref: documentRef || basisOf(o.id).ref });
      logEvent(ctx, { action: 'terminal_issued', order_id: o.id, ont_serial: t.serial,
        summary: `ONT ${t.serial} выдан инсталлятору ${inst.id} под заказ ${o.id}.`, data: { installer: inst.id, installer_name: inst.name },
        entity: { resource: { id: t.serial, '@type': 'PhysicalResource', resourceStatus: 'reserved', usageState: 'active', note: [{ '@type': 'Note', text: basisOf(o.id).note }] } } });
      return { idempotent: false, ont_serial: t.serial, order_id: o.id, installer_id: inst.id, installer_name: inst.name,
        status: 'issued', status_label: LABEL_RU.terminal.issued, message: `ONT ${t.serial} выдан инсталлятору ${inst.name.replace(/^Инсталлятор\s+/, '')} под ${o.id}.` };
    });
  }

  /* ───────────── confirm_installation ───────────── */

  function confirmInstallation(ctx: Ctx, orderId: string, portIdRaw: string, serial: string, documentRef?: string, opts: { installer_id?: string | null } = {}) {
    return tx(db, () => {
      expireDueIn();
      const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
      const portId = normalizePortId(portIdRaw);
      const sn = up(serial);
      if (o.status === 'cancelled') fail('ORDER_CANCELLED', `Заказ ${o.id} отменён.`, { order_id: o.id });
      if (o.status === 'installed') {
        const p = q.portOfOrder(o.id);
        if (p && p.id === portId && p.ont_serial === sn) {
          return { idempotent: true, order_id: o.id, port_id: p.id, ont_serial: sn, service_status: q.serviceOfOrder(o.id)?.status ?? null,
            message: `Повторный запрос: монтаж по ${o.id} уже подтверждён. Вторая запись не создана.` };
        }
        fail('INSTALLATION_CONFLICT',
          `Монтаж по ${o.id} уже подтверждён с другими данными: порт ${p?.id}, ONT ${p?.ont_serial}. Получено: порт ${portId}, ONT ${sn}.`,
          { order_id: o.id, confirmed_port_id: p?.id, confirmed_ont_serial: p?.ont_serial, requested_port_id: portId, requested_ont_serial: sn });
      }
      const port = q.port(portId) ?? fail('PORT_NOT_FOUND', `Порт ${portIdRaw} не найден в техучёте.`, { port_id: portIdRaw });
      if (port.state !== 'reserved' || port.order_id !== o.id) {
        const own = q.portOfOrder(o.id);
        fail('PORT_NOT_RESERVED_FOR_ORDER',
          `Порт ${port.id} не зарезервирован за ${o.id} (состояние «${LABEL_RU.port[displayState(port)]}»${port.order_id ? `, заказ ${port.order_id}` : ''}).${own ? ` За заказом закреплён ${own.id}.` : ' Сначала выполните reserve_port.'}`,
          { port_id: port.id, port_state: displayState(port), port_order_id: port.order_id, order_port_id: own?.id ?? null });
      }
      const t = q.terminal(sn) ?? fail('TERMINAL_NOT_FOUND', `Серийный номер ${sn} не принадлежит устройству из реестра УТО.`, { ont_serial: sn });
      // 14.12: из личного запаса — свободный ONT на руках у инсталлятора (не под другим заказом и не зарезервирован под чужой наряд) привязывается к заказу сейчас
      const resWo = t.reserved_wo ? db.prepare('SELECT order_id FROM wfm_work_orders WHERE id = ?').get(t.reserved_wo) as { order_id: string | null } | undefined : undefined;
      const fromStock = t.status === 'issued' && !t.order_id && !!t.installer_id && (!t.reserved_wo || resWo?.order_id === o.id);
      if (opts.installer_id && t.installer_id !== opts.installer_id) fail('TERMINAL_NOT_OWNED', `ONT ${t.serial} числится не за вами (${t.installer_id ? q.installer(t.installer_id)?.name ?? t.installer_id : LABEL_RU.terminal[t.status]}). Установить можно только своё.`, { ont_serial: t.serial, holder: t.installer_id });
      if (t.status !== 'issued' || (t.order_id !== o.id && !fromStock)) {
        fail('TERMINAL_ORDER_MISMATCH',
          `ONT ${t.serial} не выдан под ${o.id}: статус «${LABEL_RU.terminal[t.status]}»${t.order_id ? `, заказ ${t.order_id}` : ''}.`,
          { ont_serial: t.serial, status: t.status, terminal_order_id: t.order_id, order_id: o.id });
      }
      // совместимость: профиль скорости заказа не выше возможностей модели ONT (каталог TMF634)
      { const sp = t.spec_id ? q.spec(t.spec_id) : undefined; const max = sp ? Number(JSON.parse(sp.attrs).max_speed_mbps ?? 0) : 0; const pr = q.profile(targetProfileOf(o.tariff));
        if (max && pr && pr.down_mbps > max) fail('PROFILE_EXCEEDS_ONT', `ONT ${t.serial} (${sp!.name}: до ${max} Мбит/с) не подходит к тарифу заказа ${o.id} (${pr.down_mbps} Мбит/с). Возьмите другую модель.`, { ont_serial: t.serial, ont_max_mbps: max, profile_id: pr.id }); }
      if (o.unit_id) {
        const other = q.portOfUnit(o.unit_id);
        if (other && other.id !== port.id) fail('UNIT_HAS_LINE', `В квартиру уже проложена линия ${other.id}.`, { unit_id: o.unit_id, port_id: other.id });
      }
      const box = q.box(port.box_id)!;
      const at = nowIso();
      // 25.12: под заказ был выдан один ONT, а инсталлятор поставил другой — свободный из своего запаса (скан его принимает). За заказом —
      // только установленный: прежний отвязывается и остаётся на руках свободным, иначе «UNIQUE constraint failed: terminals.order_id»
      const spare = q.activeOntOfOrder(o.id);
      if (spare && spare.serial !== t.serial) {
        if (spare.status !== 'issued') fail('ORDER_HAS_OTHER_TERMINAL', `По заказу ${o.id} уже установлен ONT ${spare.serial}. Для замены используйте замену ONT.`, { order_id: o.id, ont_serial: spare.serial });
        db.prepare('UPDATE terminals SET order_id = NULL, reserved_wo = NULL, updated_at = ? WHERE serial = ?').run(at, spare.serial);
        addHistory(ctx, { serial: spare.serial, action: 'order_released', from_status: 'issued', to_status: 'issued', order_id: o.id, installer_id: spare.installer_id,
          note: `Под заказ ${o.id} установлен другой ONT — ${t.serial}; этот остался у инсталлятора свободным`, at, document_ref: documentRef || basisOf(o.id).ref });
        logEvent(ctx, { action: 'terminal_order_released', order_id: o.id, ont_serial: spare.serial,
          summary: `ONT ${spare.serial} был выдан под ${o.id}, но установлен ${t.serial}: ${spare.serial} — снова свободный остаток инсталлятора ${spare.installer_id ?? '—'}.`, data: { installed: t.serial, installer: spare.installer_id } });
      }
      // Одна транзакция: техучёт + УТО + услуга + журнал + событие в outbox.
      db.prepare(`UPDATE box_ports SET state = 'occupied', ont_serial = ?, unit_id = ?, reserved_until = NULL, updated_at = ? WHERE id = ?`).run(t.serial, o.unit_id, at, port.id);
      db.prepare(`UPDATE terminals SET status = 'installed', order_id = ?, reserved_wo = NULL, port_id = ?, address_id = ?, unit_id = ?, updated_at = ? WHERE serial = ?`)
        .run(o.id, port.id, o.address_id, o.unit_id, at, t.serial);
      db.prepare(`UPDATE orders SET status = 'installed', installed_at = ? WHERE id = ?`).run(at, o.id);
      if (t.installer_id) {   // 14.12: документ передачи «инсталлятор → абонент», личный остаток уменьшился, минимум — заявка на пополнение
        recordMove(ctx, { kind: 'installer_subscriber', from_kind: 'installer', from_id: t.installer_id, to_kind: 'subscriber', to_id: o.id, basis: `Установка по заказу ${o.id}${fromStock ? ' из личного запаса' : ''}`, state: 'done', serials: [t.serial], at });
        checkOntReplenish(ctx, t.installer_id);
      }
      const svcId = `SVC-${o.id}`;
      db.prepare(`INSERT INTO services(id, order_id, unit_id, port_id, ont_serial, profile_id, status, updated_at, baseline_at)
                  VALUES(?,?,?,?,?,?, 'pending_activation', ?, ?)
                  ON CONFLICT(id) DO UPDATE SET port_id = excluded.port_id, ont_serial = excluded.ont_serial, status = 'pending_activation',
                    source = NULL, reason = NULL, event_id = NULL, updated_at = excluded.updated_at, baseline_at = excluded.baseline_at`)
        .run(svcId, o.id, o.unit_id, port.id, t.serial, profileForTariff(o.tariff), at, at);
      addHistory(ctx, { serial: t.serial, action: 'installed', from_status: 'issued', to_status: 'installed', order_id: o.id,
        installer_id: t.installer_id, address_id: o.address_id, box_id: box.id, port_id: port.id,
        note: `Установлен: ${box.name}, порт ${port.number}`, at, document_ref: documentRef || basisOf(o.id).ref });
      logEvent(ctx, { action: 'installation_confirmed', order_id: o.id, ont_serial: t.serial, port_id: port.id,
        summary: `Монтаж подтверждён: ONT ${t.serial} → ${box.name}, порт ${port.number}. Услуга ожидает активации.`,
        data: { box: box.name, port: port.number, line_id: lineIdOf({ ...port, ont_serial: t.serial }) },
        entity: { resource: { id: t.serial, '@type': 'PhysicalResource', resourceStatus: 'installed', usageState: 'active',
          resourceRelationship: [{ relationshipType: 'connectsTo', resource: { id: port.id, '@referredType': 'PhysicalPort' } }] } } });
      // 15.12: абонентская линия ОРК → дом появляется в учёте по факту монтажа (логическая связь; длина и маршрут — из наряда или вручную)
      netEditRef?.recordLine(ctx, { port_id: port.id, order_id: o.id, source: 'install' });
      wfm.hooks.installed(ctx, o.id);   // WFM: наряд выполнен, материалы списаны
      return {
        idempotent: false, order_id: o.id, port_id: port.id, port_number: port.number, box_name: box.name, ont_serial: t.serial,
        confirmations: { network_inventory: true, terminal_registry: true }, service_id: svcId,
        port_state: 'occupied', port_state_label: LABEL_RU.port.occupied,
        terminal_status: 'installed', terminal_status_label: LABEL_RU.terminal.installed,
        service_status: 'pending_activation', service_status_label: LABEL_RU.service.pending_activation,
        line_id: lineIdOf(port),
        message: `Монтаж подтверждён. ${box.name}, порт ${port.number} — «Занят», ONT ${t.serial} — «Установлен».`,
      };
    });
  }

  /* ───────────── confirm_terminal_return ───────────── */

  function confirmTerminalReturn(ctx: Ctx, serial: string, orderId: string, condition: 'ok' | 'faulty' = 'ok', warehouseId?: string) {
    return tx(db, () => {
      const t = q.terminal(serial) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${serial} отсутствует в реестре УТО.`, { ont_serial: serial });
      const oid = up(orderId);
      if (t.status === 'in_stock' || t.status === 'faulty') {
        const last = db.prepare(`SELECT * FROM terminal_history WHERE serial = ? ORDER BY id DESC LIMIT 1`).get(t.serial) as { action: string; order_id: string } | undefined;
        if (last?.action === 'returned' && last.order_id === oid) {
          return { idempotent: true, ont_serial: t.serial, status: t.status, status_label: LABEL_RU.terminal[t.status],
            message: `Повторный запрос: возврат ${t.serial} по ${oid} уже подтверждён.` };
        }
        fail('RETURN_CONFLICT', `${t.serial} уже на складе и не числится за ${oid}.`, { ont_serial: t.serial, status: t.status });
      }
      if (t.status === 'installed') {
        fail('TERMINAL_INSTALLED', `${t.serial} установлен (${t.port_id}). Возврат установленного устройства — только через замену/демонтаж.`, { ont_serial: t.serial, port_id: t.port_id });
      }
      if (t.order_id !== oid) {
        fail('RETURN_CONFLICT', `${t.serial} числится за заказом ${t.order_id}, а не за ${oid}.`, { ont_serial: t.serial, terminal_order_id: t.order_id, order_id: oid });
      }
      // Склад приёмки: указанный или тот, с которого устройство выдавалось.
      const lastWh = (db.prepare(`SELECT warehouse_id FROM terminal_history WHERE serial = ? AND warehouse_id IS NOT NULL ORDER BY id DESC LIMIT 1`).get(t.serial) as { warehouse_id: string } | undefined)?.warehouse_id;
      const wh = warehouseId ? (q.warehouse(warehouseId) ?? fail('VALIDATION_ERROR', `Склад ${warehouseId} не найден.`, { warehouse_id: warehouseId })).id : (lastWh ?? 'WH-TEST');
      const at = nowIso();
      const to: TerminalStatus = condition === 'faulty' ? 'faulty' : 'in_stock';
      db.prepare(`UPDATE terminals SET status = ?, warehouse_id = ?, installer_id = NULL, order_id = NULL, port_id = NULL, address_id = NULL, unit_id = NULL, updated_at = ? WHERE serial = ?`)
        .run(to, wh, at, t.serial);
      addHistory(ctx, { serial: t.serial, action: 'returned', from_status: t.status, to_status: to, order_id: oid, installer_id: t.installer_id,
        warehouse_id: wh, note: condition === 'faulty' ? 'Фактическая приёмка на склад: неисправен, не выдаётся' : 'Фактическая приёмка на склад: исправен, доступен для выдачи', at,
        document_ref: basisOf(oid).ref });
      logEvent(ctx, { action: 'terminal_returned', order_id: oid, ont_serial: t.serial,
        summary: `Возврат ${t.serial} на склад подтверждён (${condition === 'faulty' ? 'неисправен' : 'доступен для выдачи'}).`, data: { condition, warehouse: wh },
        entity: { resource: { id: t.serial, '@type': 'PhysicalResource', resourceStatus: to === 'faulty' ? 'unknown' : 'available', usageState: 'idle' } } });
      return { idempotent: false, ont_serial: t.serial, order_id: oid, status: to, status_label: LABEL_RU.terminal[to], warehouse_id: wh,
        available_for_issue: to === 'in_stock', message: `${t.serial} принят на склад: «${LABEL_RU.terminal[to]}».` };
    });
  }

  /* ───────────── Активация (события сетевого блока) ───────────── */

  interface ActivationEvent {
    event_id: string; order_id?: string | null; ont_serial?: string | null; status: 'active' | 'failed'; source: ActivationSource;
    occurred_at: string; reason?: string | null;
  }

  /* ───────────── Проверка услуги при подключении (TMF653 ServiceTest): до 3 попыток, диагностика, ветки «с инсталлятором» / «без выезда» ─────────────
   * Число попыток, пауза и ожидание ответа — settings.ts (бриф OSS, разд. 10; README пакета «Что изменилось 08.12» п. 3).
   * Попытка в service_tests: acknowledged — повтор назначен на started_at; inProgress — активация отправлена, ждём результат;
   * completed / failed — результат. Повторы ведёт сама OSS по таймеру (runDueTests): в режиме стенда она снова отправляет
   * активацию (TMF702) и ждёт ответа сетевого блока; в демо отвечает симулятор. */
  type TestRow = { id: string; order_id: string | null; service_id: string; cycle: number; attempt: number; state: string; result: string | null; violation: string | null;
    event_id: string | null; started_at: string; completed_at: string | null };
  const lastTest = (serviceId: string) => db.prepare(`SELECT * FROM service_tests WHERE service_id = ? ORDER BY started_at DESC, cycle DESC, attempt DESC LIMIT 1`).get(serviceId) as TestRow | undefined;
  const testById = (id: string) => db.prepare('SELECT * FROM service_tests WHERE id = ?').get(id) as TestRow | undefined;
  /** Последняя неудачная попытка с диагностикой. */
  const lastFailedDiag = (serviceId: string) => {
    const r = db.prepare(`SELECT violation FROM service_tests WHERE service_id = ? AND result = 'failed' AND violation IS NOT NULL ORDER BY completed_at DESC LIMIT 1`).get(serviceId) as { violation: string } | undefined;
    try { return r ? JSON.parse(r.violation) as Diagnosis : null; } catch { return null; }
  };
  const pauseText = (sim = false) => {
    const ms = sim ? SETTINGS.simPauseMs : SETTINGS.testPauseMs;
    return ms >= 60_000 ? `${Math.round(ms / 60_000)} мин` : `${Math.max(1, Math.round(ms / 1000))} с (демо; по правилу ${SETTINGS.testPauseMin} мин)`;
  };
  /** Таймер в процессе: повтор или ответ симулятора — не ждать фоновый тик. Фоновый тик (expireDue) подхватит то же после перезапуска. */
  function kickTests(ms: number) {
    const h = setTimeout(() => { try { runDueTests(); } catch { /* база закрыта или пересоздана — повторит фоновый тик */ } }, Math.max(0, ms) + 5);
    (h as { unref?: () => void }).unref?.();
  }
  /** Диагностика для инсталлятора (бриф OSS, разд. 10): что нарушено, вероятная причина, что проверить. Сеть — инсталлятор не исправит. */
  function diagnose(reason: string | null, portId: string | null): Diagnosis {
    const r = String(reason ?? '');
    const port = portId ? q.port(portId) : undefined;
    const box = port ? q.box(port.box_id) : undefined;
    const where = box ? `${box.name} · порт ${String(port!.number).padStart(2, '0')}` : 'ОРК';
    const inc = port ? (affectedByPort(port.id).length > 0) : false;
    if (inc || /BNG|профил|авари/i.test(r)) return { metric: inc ? 'На ветке PON авария' : 'BNG не применил профиль', value: r || 'сеть', norm: '—', cause: 'Причина на стороне сети', check: 'Инсталлятор не исправит: «Не могу исправить», разбирает оператор центра управления', network: true };
    const db_ = /([−-]\s?\d+[.,]?\d*)\s*дБм/.exec(r)?.[1]?.replace('−', '-').replace(',', '.').replace(/\s/g, '');
    const v = db_ != null ? Number(db_) : null;
    if ((v != null && v < -27) || /ниже|низк|затух/i.test(r)) return { metric: 'Оптический уровень ниже −27 дБм', value: v != null ? `${String(v).replace('.', ',').replace('-', '−')} дБм` : 'низкий', norm: '−27…−8 дБм',
      cause: 'Грязный или повреждённый коннектор, перегиб или обрыв дропа', check: `Коннекторы на ${where} и в розетке, дроп-кабель; при необходимости замена патч-корда`, network: false };
    if ((v != null && v > -8) || /выше|высок/i.test(r)) return { metric: 'Оптический уровень выше −8 дБм', value: v != null ? `${v} дБм` : 'высокий', norm: '−27…−8 дБм',
      cause: 'Нет затухания (ошибка подключения)', check: `Порт ${where} и сплиттер по схеме`, network: false };
    if (/скорост/i.test(r)) return { metric: 'Скорость ниже 90% тарифа', value: r, norm: '≥ 90% тарифа', cause: 'Неисправен ONT или кабель в квартире', check: 'Перезагрузка ONT, кабель до роутера, замена ONT', network: false };
    return { metric: 'ONT не зарегистрирован на OLT', value: r || 'нет регистрации', norm: 'ONT в сети', cause: 'ONT не подключён к порту ОРК или серийный номер не совпадает с отсканированным',
      check: `Подключение к ${where}, повторный скан серийного номера`, network: false };
  }
  function affectedByPort(portId: string) {
    const p = q.port(portId); if (!p) return [];
    const box = q.box(p.box_id); if (!box) return [];
    const ids = [box.id, box.splitter_id, ...(box.splitter_id ? [((db.prepare('SELECT olt_port_id FROM splitters WHERE id = ?').get(box.splitter_id) as { olt_port_id?: string } | undefined)?.olt_port_id ?? '')] : [])].filter(Boolean) as string[];
    return ids.length ? db.prepare(`SELECT id FROM incidents WHERE status = 'active' AND element_id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
  }
  /** Запись попытки: текущая открытая попытка закрывается результатом; если открытой нет (прямое событие сети) — создаётся. */
  function recordAttempt(ctx: Ctx, s: ServiceRow, norm: { event_id: string; status: string; reason: string | null; occurred_at: string; source?: string | null }) {
    const N = SETTINGS.testAttempts;
    let t = lastTest(s.id);
    if (!t || !['inProgress', 'acknowledged'].includes(t.state)) {
      const cycle = t ? (t.state === 'failed' && t.attempt < N ? t.cycle : t.cycle + 1) : 1;
      const attempt = t && t.cycle === cycle ? t.attempt + 1 : 1;
      const id = `ST-${s.order_id ?? s.id}-${cycle}-${attempt}`;
      db.prepare(`INSERT OR REPLACE INTO service_tests(id, order_id, service_id, cycle, attempt, state, reason, started_at) VALUES(?,?,?,?,?, 'inProgress', 'приёмка при подключении', ?)`).run(id, s.order_id, s.id, cycle, attempt, norm.occurred_at);
      t = testById(id)!;
    }
    const ok = norm.status === 'active';
    const diag = ok ? null : diagnose(norm.reason, s.port_id);
    db.prepare(`UPDATE service_tests SET state = ?, result = ?, violation = ?, event_id = ?, completed_at = ? WHERE id = ?`)
      .run(ok ? 'completed' : 'failed', ok ? 'passed' : 'failed', diag ? JSON.stringify(diag) : null, norm.event_id, nowIso(), t.id);
    if (!ok && t.attempt < N) {
      // Следующая попытка — через паузу; её запустит сама OSS (runDueTests)
      const pause = norm.source === 'simulator' ? SETTINGS.simPauseMs : SETTINGS.testPauseMs;   // демо-симулятор — секунды, сеть — 2 мин
      const due = new Date(Math.max(Date.parse(norm.occurred_at), Date.now()) + pause).toISOString();
      db.prepare(`INSERT OR REPLACE INTO service_tests(id, order_id, service_id, cycle, attempt, state, reason, started_at) VALUES(?,?,?,?,?, 'acknowledged', 'приёмка при подключении', ?)`)
        .run(`ST-${s.order_id ?? s.id}-${t.cycle}-${t.attempt + 1}`, s.order_id, s.id, t.cycle, t.attempt + 1, due);
      kickTests(pause);
    }
    return { ...t, diag };
  }
  /** Что именно подтвердила проверка — без выдуманных цифр: профиль на линии (до оплаты аванса — технический WELCOME-1M) и кто отвечал.
   *  Измерений оптики и скорости у симулятора нет, поэтому их здесь нет; реальная сеть передаст их в результате TMF653. */
  const measuresOf = (s: ServiceRow) => `${s.source === 'simulator' || !s.source ? 'Симулятор сети (демо): ' : ''}профиль ${s.profile_id ?? '—'} на линии, ONT ${s.ont_serial ?? '—'} на связи`;
  /** Итог цикла: «услуга работает» в наряд; 3 неудачи — диагностика инсталлятору на месте, «проверить сеть» оператору или запрос визита в CRM. */
  function afterTest(ctx: Ctx, s: ServiceRow, t: TestRow & { diag: Diagnosis | null }, ok: boolean, norm: { reason: string | null }) {
    if (!s.order_id) return;
    const N = SETTINGS.testAttempts;
    if (ok) {
      wfm.hooks.serviceTest(ctx, s.order_id, { state: 'ok', cycle: t.cycle, attempt: t.attempt, test_id: t.id, measures: measuresOf(s) });
      db.prepare(`UPDATE oss_visit_requests SET state = 'completed', closed_at = ? WHERE order_id = ? AND state IN ('requested','scheduled')`).run(nowIso(), s.order_id);
      return;
    }
    const d = t.diag ?? diagnose(norm.reason, s.port_id);
    // С выездом: инсталлятор на месте получает диагностику в наряд; строку оператору не поднимаем (бриф OSS, разд. 10)
    if (wfm.hooks.serviceTest(ctx, s.order_id, { state: 'fail', cycle: t.cycle, attempt: t.attempt, test_id: t.id, diagnosis: d })) return;
    const o = q.order(s.order_id);
    if (!o) return;
    if (d.network) {
      const sp = problemForOrder(o.id);
      logEvent(ctx, { action: 'service_test_network', order_id: o.id,
        summary: `${o.id}: автотест не пройден ${N} раза, причина на стороне сети (${d.metric}) — инсталлятора не отправляем, «проверить сеть» у оператора центра управления${sp ? `; связано с проблемой ${sp.id}` : ''}.`,
        data: { diagnosis: d, service_problem: sp?.id ?? null } });
      return;
    }
    requestVisit(ctx, o, t, d);
  }

  /* ───────────── Выезд после автотеста без выезда: событие в CRM «нужен визит» → визит (TMF646) → наряд (TMF697) ─────────────
   * OSS не создаёт наряд сразу: CRM согласует с абонентом точное время и сообщает о задержке (TMF681), присылает визит —
   * только тогда OSS заказывает в WFM «Устранение неисправности при подключении» с диагностикой и ссылкой на визит (правило OSS 19). */
  type VisitRow = { id: string; order_id: string; test_id: string | null; diagnosis: string; state: 'requested' | 'scheduled' | 'completed' | 'cancelled';
    requested_at: string; appointment_id: string | null; start_at: string | null; end_at: string | null; work_order_id: string | null; scheduled_at: string | null; closed_at: string | null };
  const openVisit = (orderId: string) => db.prepare(`SELECT * FROM oss_visit_requests WHERE order_id = ? AND state IN ('requested','scheduled') ORDER BY requested_at DESC LIMIT 1`).get(orderId) as VisitRow | undefined;
  function requestVisit(ctx: Ctx, o: OrderRow, t: TestRow, d: Diagnosis) {
    if (openVisit(o.id)) return;
    const n = (db.prepare('SELECT count(*) n FROM oss_visit_requests WHERE order_id = ?').get(o.id) as { n: number }).n;
    const id = `VR-${o.id}${n ? `-${n + 1}` : ''}`;
    const at = nowIso();
    db.prepare(`INSERT INTO oss_visit_requests(id, order_id, test_id, diagnosis, state, requested_at) VALUES(?,?,?,?, 'requested', ?)`).run(id, o.id, t.id, JSON.stringify(d), at);
    const a = q.address(o.address_id);
    logEvent(ctx, { action: 'visit_required', order_id: o.id,
      summary: `${o.id}: автотест не пройден ${SETTINGS.testAttempts} раза (${d.metric}) — событие в CRM «нужен визит». CRM согласует с абонентом время визита и сообщает о задержке подключения; наряд OSS закажет, когда придёт визит.`,
      data: { visit_request: id, diagnosis: d, test: t.id, work_specification: { id: 'WS-CONNECT-FIX', name: 'Устранение неисправности при подключении' },
        place: { id: o.address_id, name: a?.name ?? null, apartment: o.apartment }, customer: o.customer, appointment_required: true, notify_delay: true },
      entity: { id: o.id, '@type': 'ServiceOrder', state: 'inProgress',
        jeopardyAlert: [{ id, name: 'нужен визит', jeopardyType: 'visitRequired', alertDate: at,
          message: `Автотест не пройден ${SETTINGS.testAttempts} раза: ${d.metric}. Нужен визит инсталлятора (TMF646) и уведомление абонента о задержке (TMF681).` }] } });
  }
  /**
   * CRM прислала согласованный визит (TMF646 Appointment: relatedEntity → ServiceOrder, validFor) — OSS создаёт наряд в WFM
   * «Устранение неисправности при подключении» с диагностикой (TMF697 note, relatedEntity → ServiceTest) и ссылкой на визит.
   */
  function receiveVisitAppointment(ctx: Ctx, body: Record<string, any>) {
    const rel: Array<Record<string, any>> = Array.isArray(body?.relatedEntity) ? body.relatedEntity : [];
    const orderId = up(body?.order_id ?? rel.find((r) => r?.['@referredType'] === 'ServiceOrder')?.id ?? '');
    const start = String(body?.start ?? body?.validFor?.startDateTime ?? '');
    const end = body?.end ?? body?.validFor?.endDateTime ?? null;
    const aptId = body?.appointment_id ?? body?.id ?? null;
    if (!orderId) fail('VALIDATION_ERROR', 'Нужен заказ: order_id или relatedEntity[] с @referredType = ServiceOrder.');
    if (!start || Number.isNaN(Date.parse(start))) fail('VALIDATION_ERROR', 'Нужно время визита: start или validFor.startDateTime (ISO-8601).');
    return tx(db, () => {
      const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
      const vr = openVisit(o.id) ?? fail('NO_VISIT_REQUEST', `По заказу ${o.id} OSS не запрашивала визит: автотест не проваливался 3 раза или выезд уже не нужен.`, { order_id: o.id });
      const startIso = new Date(start).toISOString();
      if (vr.state === 'scheduled') {
        if (vr.start_at === startIso && (vr.appointment_id ?? null) === (aptId ?? null)) {
          return { idempotent: true, order_id: o.id, visit_request: vr.id, work_order_id: vr.work_order_id, message: `Повтор: визит по ${o.id} уже получен, наряд ${vr.work_order_id}.` };
        }
        fail('VISIT_ALREADY_SCHEDULED', `По ${o.id} визит уже согласован (${vr.start_at}), наряд ${vr.work_order_id}. Перенос визита ведёт WFM.`, { order_id: o.id, work_order_id: vr.work_order_id });
      }
      const d = JSON.parse(vr.diagnosis) as Diagnosis;
      const wo = wfm.createWorkOrder(ctx, { spec_id: 'WS-CONNECT-FIX', order_id: o.id, address_id: o.address_id, unit_id: o.unit_id, customer: o.customer,
        description: `Устранение неисправности при подключении${o.apartment ? `, кв. ${o.apartment}` : ''}: ${d.metric}`, start: startIso,
        related: [{ id: o.id, '@referredType': 'ServiceOrder', role: 'origin' },
          ...(vr.test_id ? [{ id: vr.test_id, '@referredType': 'ServiceTest', role: 'diagnosis' }] : []),
          ...(aptId ? [{ id: String(aptId), '@referredType': 'Appointment', role: 'crmAppointment' }] : [])] });
      // Диагностика в наряд: TMF697 PATCH (note, relatedEntity → ServiceTest); на месте — то же правило «уходит после подтверждения системы»
      const work = db.prepare('SELECT id, characteristic FROM wfm_works WHERE work_order_id = ? ORDER BY id LIMIT 1').get(wo.id) as { id: string; characteristic: string } | undefined;
      if (work) {
        let ch: Record<string, unknown> = {};
        try { ch = JSON.parse(work.characteristic || '{}'); } catch { /* пустая характеристика */ }
        ch.service_check = { state: 'fail', cycle: 1, attempt: SETTINGS.testAttempts, started_at: nowIso(), diagnosis: d };
        db.prepare('UPDATE wfm_works SET characteristic = ? WHERE id = ?').run(JSON.stringify(ch), work.id);
      }
      db.prepare('UPDATE wfm_work_orders SET note = ? WHERE id = ?').run(JSON.stringify([{ text: `Диагностика OSS: ${d.metric} (${d.value}, норма ${d.norm}). Вероятная причина: ${d.cause}. Что проверить: ${d.check}`, date: nowIso(), author: 'OSS' }]), wo.id);
      const at = nowIso();
      db.prepare(`UPDATE oss_visit_requests SET state = 'scheduled', appointment_id = ?, start_at = ?, end_at = ?, work_order_id = ?, scheduled_at = ? WHERE id = ?`)
        .run(aptId ? String(aptId) : null, startIso, end ? new Date(end).toISOString() : null, wo.id, at, vr.id);
      logEvent(ctx, { action: 'visit_appointment_received', order_id: o.id, summary: `${o.id}: CRM согласовала визит на ${startIso.slice(0, 16).replace('T', ' ')} UTC${aptId ? ` (${aptId})` : ''}.`,
        data: { visit_request: vr.id, appointment: aptId, start: startIso, end }, entity: { id: aptId ?? vr.id, '@type': 'Appointment', status: 'confirmed', validFor: { startDateTime: startIso, endDateTime: end } } });
      logEvent(ctx, { action: 'connect_fix_created', order_id: o.id, summary: `${o.id}: наряд ${wo.id} «Устранение неисправности при подключении» с диагностикой и ссылкой на визит.`,
        data: { work_order: wo.id, visit_request: vr.id, appointment: aptId } });
      return { idempotent: false, order_id: o.id, visit_request: vr.id, work_order_id: wo.id, state: wo.state, start: startIso,
        message: `Визит получен. Наряд ${wo.id} «Устранение неисправности при подключении» создан с диагностикой: ${d.metric}.` };
    });
  }
  function visitRequests(filter: { state?: string; order_id?: string } = {}) {
    const rows = db.prepare('SELECT * FROM oss_visit_requests ORDER BY requested_at DESC').all() as unknown as VisitRow[];
    return { visit_requests: rows.filter((r) => (!filter.state || r.state === filter.state) && (!filter.order_id || r.order_id === up(filter.order_id)))
      .map((r) => ({ ...r, diagnosis: (() => { try { return JSON.parse(r.diagnosis); } catch { return null; } })() })) };
  }

  /** Открытая проблема услуги (TMF656) на той же ветке, что и заказ: по затронутой услуге или ресурсу (ОРК, сплиттеры, порт PON, OLT). */
  function problemForOrder(orderId: string) {
    const port = q.portOfOrder(orderId);
    const box = port ? q.box(port.box_id) : undefined;
    const path = box ? networkPath(box.id) : null;
    const ids = [port?.id, box?.id, path?.splitter.id, path?.parent_splitter?.id, path?.olt_port.id, path?.olt.id].filter(Boolean).map(String);
    const open = db.prepare(`SELECT id, name, status, priority, affected_service, affected_resource, root_cause_resource, incident_id FROM service_problems
      WHERE status IN ('acknowledged','inProgress','held','pending') ORDER BY priority, creation_date DESC`).all() as Array<Record<string, string | number | null>>;
    const hit = open.find((p) => String(p.affected_service ?? '').includes(`"${orderId}"`)
      || ids.some((id) => String(p.affected_resource ?? '').includes(`"${id}"`) || p.root_cause_resource === id || p.incident_id === id));
    return hit ? { id: String(hit.id), name: String(hit.name), status: String(hit.status), priority: Number(hit.priority) } : null;
  }
  /** «Не могу исправить» у инсталлятора → строка оператору центра управления; при открытой аварии на ветке — связь с проблемой услуги. */
  function onCantFix(ctx: Ctx, orderId: string, reason: string) {
    const sp = problemForOrder(orderId);
    logEvent(ctx, { action: 'service_test_cant_fix', order_id: orderId,
      summary: `${orderId}: инсталлятор не может исправить — «${reason}». Заказ в работе, услуга не включена; разбирает оператор центра управления${sp ? `, связано с проблемой ${sp.id}` : ''}.`,
      data: { reason, service_problem: sp?.id ?? null }, entity: sp ? { relatedEntity: [{ id: sp.id, '@referredType': 'ServiceProblem', role: 'cause' }] } : undefined });
  }

  /** Что ответит симулятор сети. Причина не устранена — тот же результат. Учебный сбой первой проверки (низкий уровень, как в макете) —
   *  только с DALACOM_SIM_FIRST_FAIL=1 (автотесты): исправный монтаж проходит проверку с первого раза (решение пользователя 25.12.2026). */
  function simOutcome(t: TestRow): { status: 'active' | 'failed'; reason: string | null } {
    if (t.attempt > 1) {
      const prev = db.prepare(`SELECT st.result, ae.reason FROM service_tests st LEFT JOIN activation_events ae ON ae.event_id = st.event_id
        WHERE st.service_id = ? AND st.cycle = ? AND st.attempt = ?`).get(t.service_id, t.cycle, t.attempt - 1) as { result: string | null; reason: string | null } | undefined;
      return prev?.result === 'failed' ? { status: 'failed', reason: prev.reason ?? 'Причина не указана' } : { status: 'active', reason: null };
    }
    return t.cycle === 1 && SETTINGS.simFirstFail ? { status: 'failed', reason: 'Оптический уровень на ONT −29,4 дБм' } : { status: 'active', reason: null };
  }
  const TEST_CTX: Ctx = { channel: 'system', tool: 'service-test', actor: 'system:service-test' };
  /**
   * Таймер OSS (фоновый тик и kickTests): 1) подошла пауза — OSS сама повторяет активацию (TMF702) и тест (TMF653);
   * 2) демо — ответ симулятора; 3) нет ответа системы дольше 10 минут — событие (исключение руководителю полевой службы и оператору).
   */
  function runDueTests() {
    const now = nowIso();
    const simCut = new Date(Date.now() - SETTINGS.simAnswerMs).toISOString();
    const answerCut = new Date(Date.now() - SETTINGS.testAnswerMin * 60_000).toISOString();
    const SIM = `t.state = 'inProgress' AND t.result IS NULL AND coalesce(s.source, 'simulator') <> 'stand' AND t.started_at <= ?`;
    const LATE = `t.state = 'inProgress' AND t.result IS NULL AND t.started_at <= ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.action = 'service_test_no_answer' AND e.data LIKE '%"' || t.id || '"%')`;
    const any = db.prepare(`SELECT 1 FROM service_tests t JOIN services s ON s.id = t.service_id
      WHERE (t.state = 'acknowledged' AND t.started_at <= ?) OR (${SIM}) OR (${LATE}) LIMIT 1`).get(now, simCut, answerCut);
    if (!any) return 0;
    return tx(db, () => {
      let n = 0;
      const svcOf = (id: string) => db.prepare('SELECT * FROM services WHERE id = ?').get(id) as ServiceRow | undefined;
      for (const t of db.prepare(`SELECT * FROM service_tests WHERE state = 'acknowledged' AND started_at <= ? ORDER BY started_at`).all(now) as unknown as TestRow[]) {
        const s = svcOf(t.service_id);
        if (!s || s.status === 'terminated' || s.status === 'active') { db.prepare(`UPDATE service_tests SET state = 'cancelled' WHERE id = ?`).run(t.id); continue; }
        const at = nowIso();
        db.prepare(`UPDATE service_tests SET state = 'inProgress', started_at = ? WHERE id = ?`).run(at, t.id);
        logEvent(TEST_CTX, { action: 'service_test_retry', order_id: s.order_id, ont_serial: s.ont_serial, at,
          summary: `${s.order_id ?? s.id}: OSS повторяет активацию (TMF702) и тест (TMF653) — попытка ${t.attempt} из ${SETTINGS.testAttempts}.`,
          data: { test: t.id, cycle: t.cycle, attempt: t.attempt },
          entity: { id: t.id, '@type': 'ServiceTest', state: 'inProgress', mode: 'ONDEMAND', relatedService: { id: s.id },
            characteristic: [{ name: 'причина запуска', value: 'приёмка при подключении' }, { name: 'номер попытки', value: t.attempt }] } });
        if (s.order_id) wfm.hooks.serviceTest(TEST_CTX, s.order_id, { state: 'checking', cycle: t.cycle, attempt: t.attempt, test_id: t.id });
        if (s.source !== 'stand') kickTests(SETTINGS.simAnswerMs);
        n++;
      }
      for (const t of db.prepare(`SELECT t.* FROM service_tests t JOIN services s ON s.id = t.service_id WHERE ${SIM}`).all(simCut) as unknown as TestRow[]) {
        const s = svcOf(t.service_id);
        const o = s?.order_id ? q.order(s.order_id) : undefined;
        if (!s?.ont_serial || (s.order_id && o?.status !== 'installed')) { db.prepare(`UPDATE service_tests SET state = 'cancelled' WHERE id = ?`).run(t.id); continue; }
        const r = simOutcome(t);
        try {
          applyActivation({ ...TEST_CTX, tool: 'simulator', actor: 'system:network-simulator', driven: true }, { event_id: `SIM-${t.id}-${randomUUID().slice(0, 6)}`, order_id: s.order_id,
            ont_serial: s.ont_serial, status: r.status, source: 'simulator', occurred_at: nowIso(), reason: r.reason });
        } catch { db.prepare(`UPDATE service_tests SET state = 'cancelled' WHERE id = ?`).run(t.id); }
        n++;
      }
      for (const t of db.prepare(`SELECT t.* FROM service_tests t JOIN services s ON s.id = t.service_id WHERE ${LATE}`).all(answerCut) as unknown as TestRow[]) {
        const s = svcOf(t.service_id);
        logEvent(TEST_CTX, { action: 'service_test_no_answer', order_id: s?.order_id ?? null, ont_serial: s?.ont_serial ?? null,
          summary: `${s?.order_id ?? t.service_id}: нет ответа системы на активацию и тест дольше ${SETTINGS.testAnswerMin} мин — исключение руководителю полевой службы и оператору центра управления.`,
          data: { test: t.id, started_at: t.started_at } });
        n++;
      }
      return n;
    });
  }
  /**
   * «Монтаж готов» / «Исправил — повторить тест»: новый цикл до 3 попыток (TMF702 + TMF653). Повторы ведёт runDueTests.
   * В демо (симулятор) результат приходит сам: первый цикл не проходит (низкий оптический уровень — как в макете), после «Исправил» — проходит.
   */
  function startServiceTest(ctx: Ctx, orderId: string) {
    const s = q.serviceOfOrder(orderId) ?? fail('NOT_INSTALLED', `По ${orderId} монтаж не подтверждён — проверять нечего.`);
    const cycle = ((db.prepare('SELECT max(cycle) c FROM service_tests WHERE service_id = ?').get(s.id) as { c: number | null }).c ?? 0) + 1;
    const at = nowIso();
    tx(db, () => {
      db.prepare(`UPDATE service_tests SET state = 'cancelled' WHERE service_id = ? AND state IN ('inProgress','acknowledged')`).run(s.id);
      db.prepare(`INSERT INTO service_tests(id, order_id, service_id, cycle, attempt, state, reason, started_at) VALUES(?,?,?,?,1, 'inProgress', 'приёмка при подключении', ?)`).run(`ST-${orderId}-${cycle}-1`, orderId, s.id, cycle, at);
      db.prepare(`UPDATE services SET status = 'pending_activation', reason = NULL, updated_at = ? WHERE id = ?`).run(at, s.id);
      wfm.hooks.serviceTest(ctx, orderId, { state: 'checking', cycle, attempt: 1, test_id: `ST-${orderId}-${cycle}-1` });
      logEvent(ctx, { action: 'service_test_started', order_id: orderId, ont_serial: s.ont_serial,
        summary: `${orderId}: OSS включает и проверяет услугу (TMF702 + TMF653), цикл ${cycle}, до ${SETTINGS.testAttempts} попыток, пауза ${pauseText(s.source !== 'stand')}.`, data: { cycle } });
    });
    if (s.source !== 'stand') kickTests(SETTINGS.simAnswerMs);
    return { ok: true, cycle };
  }

  function submitActivationResult(ctx: Ctx, ev: ActivationEvent) {
    return tx(db, () => applyActivation(ctx, ev));
  }

  /**
   * Правила приёма (по итогам аудита):
   *  - событие обязано указать ONT (ont_serial); ONT должен совпадать с установленным на линии;
   *  - событие раньше монтажа / замены ONT отклоняется (EVENT_BEFORE_INSTALLATION);
   *  - событие старее уже применённого сохраняется, но не применяется (stale).
   */
  function applyActivation(ctx: Ctx, ev: ActivationEvent) {
    if (!ev.event_id) fail('VALIDATION_ERROR', 'event_id обязателен.');
    if (!['active', 'failed'].includes(ev.status)) fail('VALIDATION_ERROR', 'status должен быть active или failed.', { status: ev.status });
    if (!['simulator', 'stand'].includes(ev.source)) fail('VALIDATION_ERROR', 'source должен быть simulator или stand.', { source: ev.source });
    if (!ev.ont_serial) fail('VALIDATION_ERROR', 'ont_serial обязателен: результат активации относится к конкретному ONT.', { event_id: ev.event_id });
    if (Number.isNaN(Date.parse(ev.occurred_at))) fail('VALIDATION_ERROR', 'occurred_at должен быть датой ISO-8601.', { occurred_at: ev.occurred_at });
    const norm = { event_id: ev.event_id, order_id: ev.order_id ? up(ev.order_id) : null, ont_serial: up(ev.ont_serial!), status: ev.status, source: ev.source,
      occurred_at: new Date(ev.occurred_at).toISOString(), reason: ev.reason ?? null };
    const fp = fingerprint(norm);
    const dup = db.prepare('SELECT * FROM activation_events WHERE event_id = ?').get(norm.event_id) as { fingerprint: string; applied: number; service_id: string } | undefined;
    if (dup) {
      if (dup.fingerprint !== fp) fail('EVENT_CONFLICT', `Событие ${norm.event_id} уже получено с другими данными.`, { event_id: norm.event_id });
      const s = db.prepare('SELECT * FROM services WHERE id = ?').get(dup.service_id) as ServiceRow | undefined;
      return { duplicate: true, applied: false, event_id: norm.event_id, order_id: s?.order_id ?? norm.order_id, service_status: s?.status ?? null,
        service_status_label: s ? LABEL_RU.service[s.status] : null, message: `Повтор события ${norm.event_id}: состояние не изменено.` };
    }
    let s: ServiceRow | undefined;
    if (norm.order_id) {
      const o = q.order(norm.order_id) ?? fail('ORDER_NOT_FOUND', `Заказ ${norm.order_id} не найден.`, { order_id: norm.order_id });
      if (o.status !== 'installed') fail('NOT_INSTALLED', `По заказу ${o.id} монтаж не подтверждён — результат активации не принимается.`, { order_id: o.id, order_status: o.status });
      s = q.serviceOfOrder(o.id);
    } else {
      s = q.serviceOfOnt(norm.ont_serial);
    }
    if (!s) fail('NOT_INSTALLED', `ONT ${norm.ont_serial} не установлен ни на одной линии — результат активации не принимается.`, { ont_serial: norm.ont_serial });
    if (s!.ont_serial !== norm.ont_serial) {
      fail('ONT_MISMATCH', `Событие относится к ONT ${norm.ont_serial}, а на линии ${s!.order_id ?? s!.id} установлен ${s!.ont_serial}. Вероятно, событие отправлено до замены устройства.`,
        { event_id: norm.event_id, event_ont_serial: norm.ont_serial, installed_ont_serial: s!.ont_serial, order_id: s!.order_id });
    }
    if (norm.occurred_at < s!.baseline_at) {
      fail('EVENT_BEFORE_INSTALLATION', `Событие от ${norm.occurred_at} раньше монтажа/замены ONT (${s!.baseline_at}) — к текущему подключению не относится.`,
        { event_id: norm.event_id, occurred_at: norm.occurred_at, baseline_at: s!.baseline_at });
    }
    let applied = true;
    if (s!.event_id) {
      const last = db.prepare('SELECT occurred_at FROM activation_events WHERE event_id = ?').get(s!.event_id) as { occurred_at: string } | undefined;
      if (last && last.occurred_at > norm.occurred_at) applied = false;
    }
    const at = nowIso();
    db.prepare(`INSERT INTO activation_events(event_id, order_id, service_id, ont_serial, status, source, occurred_at, reason, received_at, applied, fingerprint)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(norm.event_id, s!.order_id, s!.id, norm.ont_serial, norm.status, norm.source, norm.occurred_at, norm.reason, at, applied ? 1 : 0, fp);
    if (!applied) {
      return { duplicate: false, applied: false, stale: true, event_id: norm.event_id, order_id: s!.order_id, service_status: s!.status,
        message: 'Событие старее уже применённого — сохранено в истории, статус не изменён.' };
    }
    // Попытка проверки (TMF653 ServiceTest): до 3 подряд; заказ failed — только по решению оператора (бриф OSS, разд. 10)
    const N = SETTINGS.testAttempts;
    const t = recordAttempt(ctx, s!, norm);
    if (norm.status === 'failed' && t.attempt < N) {
      db.prepare(`UPDATE services SET status = 'pending_activation', source = ?, reason = ?, event_id = ?, updated_at = ? WHERE id = ?`).run(norm.source, norm.reason, norm.event_id, norm.occurred_at, s!.id);
      logEvent(ctx, { action: 'service_test_attempt', order_id: s!.order_id, ont_serial: norm.ont_serial, source: norm.source,
        summary: `Проверка услуги по ${s!.order_id ?? s!.id}: попытка ${t.attempt} из ${N} не прошла (${norm.reason ?? 'без причины'}). OSS повторит активацию и тест через ${pauseText(norm.source === 'simulator')}.`,
        data: { test: t.id, cycle: t.cycle, attempt: t.attempt } });
      if (s!.order_id) wfm.hooks.serviceTest(ctx, s!.order_id, { state: 'checking', cycle: t.cycle, attempt: t.attempt + 1, test_id: t.id });
      // Повтор ведёт сама OSS по таймеру (runDueTests): и для симулятора, и для стенда
      return { duplicate: false, applied: true, event_id: norm.event_id, order_id: s!.order_id, service_id: s!.id, ont_serial: norm.ont_serial, attempt: t.attempt, attempts: N,
        next_attempt_in: pauseText(norm.source === 'simulator'),
        service_status: 'pending_activation' as ServiceStatus, service_status_label: `Проверка: попытка ${t.attempt} из ${N} не прошла, повтор через ${pauseText(norm.source === 'simulator')}`, reason: norm.reason };
    }
    const newStatus: ServiceStatus = norm.status === 'active' ? 'active' : 'activation_failed';
    const reason = newStatus === 'activation_failed' ? (norm.reason ?? 'Причина не указана') : null;
    db.prepare(`UPDATE services SET status = ?, source = ?, reason = ?, event_id = ?, updated_at = ?, activated_at = CASE WHEN ? = 'active' THEN ? ELSE activated_at END WHERE id = ?`)
      .run(newStatus, norm.source, reason, norm.event_id, norm.occurred_at, newStatus, norm.occurred_at, s!.id);
    const port = s!.port_id ? q.port(s!.port_id) : undefined;
    const who = s!.order_id ?? `линии ${s!.id}`;
    logEvent(ctx, {
      action: newStatus === 'active' ? 'activation_succeeded' : 'activation_failed', order_id: s!.order_id, ont_serial: norm.ont_serial, port_id: port?.id,
      source: norm.source,
      summary: newStatus === 'active'
        ? `Услуга по ${who} активна. Подтверждение получено: ${LABEL_RU.source[norm.source]}.`
        : `Ошибка активации по ${who}: ${reason}. Порт остаётся занятым, ONT — установленным. Источник: ${LABEL_RU.source[norm.source]}.`,
      data: { event_id: norm.event_id, reason },
      entity: { service: { id: s!.id, state: newStatus === 'active' ? 'active' : 'reserved', operatingStatus: newStatus === 'active' ? 'running' : 'failed', '@type': 'Service' } },
    });
    queueTmf('serviceInventory', 'ServiceStateChangeEvent', 'service', tmfService(s!.id), at);
    queueTmf('serviceInventory', 'ServiceOperatingStatusChangeEvent', 'service', tmfService(s!.id), at);
    afterTest(ctx, s!, t, newStatus === 'active', norm);
    return {
      duplicate: false, applied: true, event_id: norm.event_id, order_id: s!.order_id, service_id: s!.id, ont_serial: norm.ont_serial,
      service_status: newStatus, service_status_label: LABEL_RU.service[newStatus],
      source: norm.source, source_label: LABEL_RU.source[norm.source], reason,
      port_state: port ? LABEL_RU.port[displayState(port)] : null,
      terminal_status: LABEL_RU.terminal[q.terminal(norm.ont_serial)!.status],
    };
  }

  let simSeq = 0;
  function simulateActivation(ctx: Ctx, target: { order_id?: string | null; ont_serial?: string | null }, outcome: 'success' | 'failure', reason?: string) {
    const s = target.order_id ? q.serviceOfOrder(up(target.order_id)) : target.ont_serial ? q.serviceOfOnt(up(target.ont_serial)) : undefined;
    if (target.order_id && !q.order(target.order_id)) fail('ORDER_NOT_FOUND', `Заказ ${target.order_id} не найден.`, { order_id: target.order_id });
    if (!s) fail('NOT_INSTALLED', `По ${target.order_id ?? target.ont_serial} монтаж не подтверждён — активировать нечего.`, { ...target });
    const ev: ActivationEvent = {
      event_id: `SIM-${up(target.order_id ?? s!.id)}-${Date.now().toString(36)}-${(++simSeq).toString(36)}-${randomUUID().slice(0, 4)}`,
      order_id: s!.order_id, ont_serial: s!.ont_serial, status: outcome === 'success' ? 'active' : 'failed', source: 'simulator', occurred_at: nowIso(),
      reason: outcome === 'failure' ? (reason ?? 'ONT не зарегистрировался на OLT: таймаут авторизации (симуляция)') : null,
    };
    const result = submitActivationResult({ ...ctx }, ev);
    return { simulator_event: ev, ...result, note: 'Демо-режим: команды на оборудование не отправлялись. Результат сформирован симулятором.' };
  }

  /* ───────────── Заказ (интеграция с модулем заказов) ───────────── */

  /** Помещение, в котором стоит ONT: квартира МКД или частный дом (дом без подъездов в справочнике). */
  function isDwelling(l: LocationRow) {
    return l.level === 'unit' || (l.level === 'building' && !db.prepare(`SELECT 1 FROM locations WHERE parent_id = ? AND level = 'entrance' LIMIT 1`).get(l.id));
  }

  function registerOrder(ctx: Ctx, input: {
    order_id: string; address_id?: string | null; unit_id?: string | null; rka_id?: string | null;
    customer?: string | null; apartment?: string | null; tariff?: string | null;
  }) {
    return tx(db, () => {
      expireDueIn();
      const id = up(input.order_id);
      if (!id) fail('VALIDATION_ERROR', 'order_id обязателен.');
      // Квартира: по ID справочника, коду РКА или по номеру квартиры в подъезде.
      let unit: LocationRow | undefined;
      if (input.unit_id) unit = q.loc(up(input.unit_id)) ?? fail('ADDRESS_NOT_FOUND', `Квартира ${input.unit_id} не найдена в адресном справочнике.`, { unit_id: input.unit_id });
      else if (input.rka_id) unit = q.locByRka(input.rka_id) ?? fail('ADDRESS_NOT_FOUND', `Код РКА ${input.rka_id} не найден в адресном справочнике.`, { rka_id: input.rka_id });
      if (unit && !isDwelling(unit)) fail('VALIDATION_ERROR', `${unit.id} — это не квартира и не частный дом (${unit.level}).`, { location_id: unit.id });
      let a: AddressRow | undefined;
      if (input.address_id) a = q.address(input.address_id) ?? fail('ADDRESS_NOT_FOUND', `Адрес ${input.address_id} не найден.`, { address_id: input.address_id });
      if (unit) {
        const sp = resolveAddressInput(unit.id).a;
        if (a && a.id !== sp.id) fail('ORDER_ADDRESS_MISMATCH', `Квартира ${unit.id} относится к ${sp.id}, а не к ${a.id}.`, { unit_id: unit.id, address_id: a.id, expected_address_id: sp.id });
        a = sp;
      }
      if (!a) fail('VALIDATION_ERROR', 'Укажите address_id, unit_id или rka_id.');
      const apartment = input.apartment ?? unit?.number ?? null;
      if (!unit && apartment && a!.location_id) {
        unit = db.prepare(`SELECT * FROM locations WHERE parent_id = ? AND level = 'unit' AND number = ?`).get(a!.location_id, String(apartment)) as LocationRow | undefined;
      }
      // Частный дом — одно помещение: линия и ONT закрепляются за домом целиком.
      if (!unit && a!.location_id) { const l = q.loc(a!.location_id); if (l && isDwelling(l) && l.level === 'building') unit = l; }
      const ex = q.order(id);
      if (ex) {
        if (ex.address_id === a!.id) return { idempotent: true, order_id: id, address_id: a!.id, unit_id: ex.unit_id, status: ex.status, message: `Заказ ${id} уже зарегистрирован.` };
        fail('ORDER_ALREADY_EXISTS', `Заказ ${id} уже зарегистрирован на другой адрес (${ex.address_id}).`, { order_id: id, address_id: ex.address_id });
      }
      const at = nowIso();
      const line = unit ? q.portOfUnit(unit.id) : undefined;
      const lineSvc = unit ? q.serviceOfUnit(unit.id) : undefined;
      if (line && (line.order_id || lineSvc?.order_id)) {
        fail('UNIT_OCCUPIED', `${unit!.full_name}: линия уже закреплена за заказом ${line.order_id ?? lineSvc?.order_id}.`, { unit_id: unit!.id, order_id: line.order_id ?? lineSvc?.order_id });
      }
      if (lineSvc?.wifi_config_state === 'RESET_PENDING') {
        fail('WIFI_RESET_PENDING', `${unit!.full_name}: после отключения прежнего жильца Wi-Fi ONT ${lineSvc.ont_serial} ещё не сброшен — ONT не на связи. Подключение станет доступно, когда ONT выйдет на связь (Inform).`,
          { unit_id: unit!.id, ont_serial: lineSvc.ont_serial });
      }
      // линия застройщика идёт через оборудование, которое не в работе (TMF639: locked/shutdown/disable) — договор на неё не регистрируется
      const lineBlk = line ? blockedResource(line) : null;
      if (lineBlk) fail('RESOURCE_NOT_AVAILABLE', `${unit!.full_name}: подключение невозможно — ${blockText(lineBlk)}. Линия заработает после ввода оборудования в эксплуатацию.`,
        { unit_id: unit!.id, resource_id: lineBlk.id, administrative_state: lineBlk.administrativeState, operational_state: lineBlk.operationalState, resource_status: lineBlk.resourceStatus });
      db.prepare(`INSERT INTO orders(id, address_id, unit_id, customer, apartment, tariff, status, created_at) VALUES(?,?,?,?,?,?, 'new', ?)`)
        .run(id, a!.id, unit?.id ?? null, input.customer ?? null, apartment, input.tariff ?? null, at);
      logEvent(ctx, { action: 'order_registered', order_id: id, summary: `Заказ ${id} получен от модуля заказов: ${a!.id}${apartment ? `, кв. ${apartment}` : ''}.`, data: { address: a!.id, unit: unit?.id ?? null } });

      // Готовая линия застройщика: ONT уже стоит в квартире — подключение без выезда инсталлятора.
      if (line && line.ont_serial && lineSvc) {
        const t = q.terminal(line.ont_serial)!;
        const box = q.box(line.box_id)!;
        db.prepare(`UPDATE orders SET status = 'installed', installed_at = ?, no_truck_roll = 1 WHERE id = ?`).run(at, id);
        db.prepare(`UPDATE box_ports SET order_id = ?, updated_at = ? WHERE id = ?`).run(id, at, line.id);
        db.prepare(`UPDATE terminals SET order_id = ?, updated_at = ? WHERE serial = ?`).run(id, at, t.serial);
        db.prepare(`UPDATE services SET order_id = ?, updated_at = ? WHERE id = ?`).run(id, at, lineSvc.id);
        addHistory(ctx, { serial: t.serial, action: 'assigned', from_status: 'installed', to_status: 'installed', order_id: id, address_id: a!.id,
          box_id: box.id, port_id: line.id, note: `Закреплён за абонентом по заказу ${id} (без выезда инсталлятора)`, at, document_ref: `Договор по заказу ${id}` });
        logEvent(ctx, { action: 'line_assigned', order_id: id, ont_serial: t.serial, port_id: line.id,
          summary: `${id}: абонент оформлен на готовую линию ${unit!.name} (${box.name}, порт ${line.number}). Выезд инсталлятора не нужен. Сейчас Free 1 Мбит/с, скорость тарифа — после оплаты.`,
          data: { unit: unit!.id, apartment, port: line.number, profile: lineSvc.profile_id, line_id: lineIdOf(line) },
          entity: { resource: { id: t.serial, '@type': 'PhysicalResource' } } });
        // Бронь ONT квартиры (TMF716): на время выполнения заказа, без срока (правило OSS 7)
        logEvent(ctx, { action: 'ont_reserved', order_id: id, ont_serial: t.serial, port_id: line.id,
          summary: `${id}: ONT ${t.serial} квартиры забронирован под заказ на время его выполнения.`,
          data: { reservation_period: 'на время выполнения заказа' },
          entity: { '@type': 'ResourceReservation', state: 'completed', reservationPeriod: { startDateTime: at },
            relatedEntity: [{ id, '@referredType': 'ServiceOrder', role: 'reservedFor' }],
            reservationItem: [{ id: '1', action: 'add', state: 'completed', resource: { id: t.serial, '@referredType': 'PhysicalResource' } },
              { id: '2', action: 'add', state: 'completed', resource: { id: line.id, '@referredType': 'PhysicalPort' } }] } });
        // ONT в учёте, но неисправен или не виден на OLT: наряд на замену ONT в WFM и расхождение учёта (бриф OSS, разд. 2; правило OSS 2)
        const fault = ontFault(t.serial);
        let replaceWo: string | null = null; let dsc: string | null = null;
        if (fault) {
          const cur = db.prepare(`SELECT o.id FROM wfm_work_orders o JOIN wfm_works w ON w.work_order_id = o.id WHERE o.order_id = ? AND w.spec_id = 'WS-REPLACE-ONT' AND o.state IN ('acknowledged','pending','held','inProgress') LIMIT 1`).get(id) as { id: string } | undefined;
          replaceWo = cur?.id ?? wfm.createWorkOrder(ctx, { spec_id: 'WS-REPLACE-ONT', order_id: id, address_id: a!.id, unit_id: unit!.id, customer: input.customer ?? null,
            description: `Замена ONT ${t.serial}, ${unit!.name}: ${fault}`,
            related: [{ id, '@referredType': 'ServiceOrder', role: 'origin' }, { id: t.serial, '@referredType': 'PhysicalResource', role: 'faultyResource' }] }).id;
          const open = db.prepare(`SELECT id FROM discrepancies WHERE kind = 'ont_state' AND resource_id = ? AND state = 'open'`).get(t.serial) as { id: string } | undefined;
          dsc = open?.id ?? (() => {
            const max = (db.prepare('SELECT id FROM discrepancies').all() as Array<{ id: string }>).map((r) => Number(/(\d+)$/.exec(r.id)?.[1] ?? 0)).reduce((x, y) => Math.max(x, y), 0);
            const did = `DSC-${String(max + 1).padStart(4, '0')}`;
            db.prepare(`INSERT INTO discrepancies(id, kind, resource_id, source, upload_id, in_account, in_source, payload, state, work_order_id, created_at) VALUES(?, 'ont_state', ?, ?, NULL, ?, ?, ?, 'open', ?, ?)`)
              .run(did, t.serial, `заказ ${id}`, `ONT ${t.serial} в ${unit!.name}: исправен, без услуги`, fault, JSON.stringify({ port_id: line.id, order_id: id, unit_id: unit!.id }), replaceWo, at);
            return did;
          })();
          logEvent(ctx, { action: 'ont_fault_found', order_id: id, ont_serial: t.serial, port_id: line.id,
            summary: `${id}: ${fault}. Наряд ${replaceWo} «Замена ONT» в WFM, расхождение учёта ${dsc}.`, data: { fault, work_order: replaceWo, discrepancy: dsc },
            entity: { resource: { id: t.serial, '@type': 'PhysicalResource', operationalState: 'disable', resourceStatus: 'alarm' } } });
        }
        return {
          idempotent: false, order_id: id, address_id: a!.id, unit_id: unit!.id, status: 'installed', connection_mode: 'preinstalled_line', no_truck_roll: !fault,
          line: unitLine(unit!.id),
          ...(fault ? { ont_fault: fault, work_order_id: replaceWo, discrepancy_id: dsc } : {}),
          next_step: fault ? `Наряд ${replaceWo} «Замена ONT»: инсталлятор меняет ONT (replace_terminal), затем включение по оплате.`
            : 'Биллинг после оплаты присылает submit_service_event(type=profile_change, profile_id=BB-…) — скорость переключится без визита.',
          message: fault ? `Заказ ${id} закреплён за линией ${box.name}, порт ${line.number}, но ${fault}: нужен выезд на замену ONT.`
            : `Заказ ${id} подключён к готовой линии: ONT ${t.serial}, ${box.name}, порт ${line.number}. Монтаж не требуется.`,
        };
      }
      // Адрес не обследован или его нет в РКА: OSS сама заказывает в WFM «Обследование адреса» (правило OSS 4)
      const survey = a!.feasibility !== 'confirmed' || !a!.serving_box_id ? requestSurvey(ctx, a!.id, id) : null;
      return { idempotent: false, order_id: id, address_id: a!.id, unit_id: unit?.id ?? null, status: 'new', connection_mode: 'new_port',
        ...(survey ? { survey_work_order: survey } : {}),
        message: survey ? `Заказ ${id} зарегистрирован. Адрес не обследован — наряд ${survey} «Обследование адреса» в WFM.` : `Заказ ${id} зарегистрирован в техучёте.` };
    });
  }

  /* ───────────── QR на ONT ───────────── */

  function resolveQr(raw: string) {
    const serial = serialFromQr(raw);
    const t = q.terminal(serial) ?? fail('TERMINAL_NOT_FOUND', `QR не относится к устройству из реестра УТО: ${raw}.`, { qr: raw, ont_serial: serial });
    const unit = q.loc(t.unit_id);
    const line = unit ? unitLine(unit.id) : null;
    const address = t.address_id ? q.address(t.address_id) : undefined;
    const spec = q.spec(t.spec_id);
    const lineFree = !!line && !line.order_id && line.wifi_config_state !== 'RESET_PENDING';
    return {
      ont_serial: t.serial, qr_payload: t.qr_payload, model: t.model, spec: spec ? { id: spec.id, name: spec.name, attrs: JSON.parse(spec.attrs) } : null,
      status: t.status, status_label: LABEL_RU.terminal[t.status], ownership: t.ownership, ownership_label: LABEL_RU.ownership[t.ownership],
      unit: unit ? { ...locView(unit), path: pathOf(unit.id).map((p) => ({ id: p.id, level: p.level, name: p.name, rka_id: p.rka_id })) } : null,
      address: address ? { id: address.id, name: address.name } : null,
      line,
      can_register: lineFree,
      next_step: lineFree
        ? `Оформить абонента: register_order(order_id, unit_id="${unit!.id}") — линия закрепится за заказом, профиль останется Free 1 Мбит/с до оплаты.`
        : line?.order_id ? `Линия закреплена за ${line.order_id}: см. get_order_status.`
        : line?.wifi_config_state === 'RESET_PENDING' ? 'Прежний жилец отключён, но ONT не на связи: Wi-Fi ещё не сброшен. Подключение — после выхода ONT на связь.'
        : 'Устройство не установлено в квартире.',
    };
  }

  /* ───────────── Чтение: заказ, терминал ───────────── */

  function terminalHistory(serial: string) {
    return db.prepare(`SELECT h.*, b.name box_name, bp.number port_number, i.name installer_name, w.name warehouse_name
                         FROM terminal_history h
                         LEFT JOIN boxes b ON b.id = h.box_id
                         LEFT JOIN box_ports bp ON bp.id = h.port_id
                         LEFT JOIN installers i ON i.id = h.installer_id
                         LEFT JOIN warehouses w ON w.id = h.warehouse_id
                        WHERE h.serial = ? ORDER BY h.id`).all(serial) as Array<Record<string, unknown>>;
  }

  function locationOf(t: TerminalRow) {
    switch (t.status) {
      case 'in_stock': case 'faulty': {
        const w = t.warehouse_id ? q.warehouse(t.warehouse_id) : undefined;
        return { kind: 'warehouse', id: t.warehouse_id, text: w?.name ?? `Склад ${t.warehouse_id ?? ''}`.trim() };
      }
      case 'issued': case 'return_pending': case 'removed': return { kind: 'installer', id: t.installer_id, text: `У инсталлятора ${t.installer_id}` };
      case 'installed': {
        const p = t.port_id ? q.port(t.port_id) : undefined; const b = p ? q.box(p.box_id) : undefined;
        const u = q.loc(t.unit_id);
        return { kind: 'port', id: t.port_id, text: `${t.address_id}${u ? `, ${u.name}` : ''}, ${b?.name ?? ''}, порт ${p?.number ?? ''}` };
      }
      // 13.12–14.12: передача ждёт приёма, демонтаж, диагностика, повторная выдача, списание
      case 'in_transit': {   // 14.12: возврат на склад из приложения — pending_to = склад
        const w = t.pending_to ? q.warehouse(t.pending_to) : undefined;
        return w ? { kind: 'warehouse', id: w.id, text: `Сдан на ${w.name}, ждёт приёма склада` } : { kind: 'installer', id: t.pending_to ?? null, text: `Передан, ждёт приёма: ${t.pending_to ?? '—'}` };
      }
      case 'awaiting_dismantle': return { kind: 'port', id: t.port_id, text: `${t.address_id ?? ''}: ждёт демонтажа` };
      default: {
        if (t.installer_id) return { kind: 'installer', id: t.installer_id, text: `У инсталлятора ${t.installer_id}` };
        const w = t.warehouse_id ? q.warehouse(t.warehouse_id) : undefined;
        return { kind: 'warehouse', id: t.warehouse_id, text: w?.name ?? `Склад ${t.warehouse_id ?? ''}`.trim() };
      }
    }
  }

  function getTerminal(serial: string) {
    const t = q.terminal(serial) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${serial} не найдено в реестре УТО.`, { ont_serial: serial });
    const inst = t.installer_id ? q.installer(t.installer_id) : undefined;
    const port = t.port_id ? q.port(t.port_id) : undefined;
    const box = port ? q.box(port.box_id) : undefined;
    const addr = t.address_id ? q.address(t.address_id) : undefined;
    const unit = q.loc(t.unit_id);
    const spec = q.spec(t.spec_id);
    return {
      serial: t.serial, kind: t.kind, model: t.model, status: t.status, status_label: LABEL_RU.terminal[t.status],
      spec: spec ? { id: spec.id, name: spec.name, attrs: JSON.parse(spec.attrs) } : null,
      qr_payload: t.qr_payload, ownership: t.ownership, ownership_label: LABEL_RU.ownership[t.ownership],
      location: locationOf(t),
      order_id: t.order_id, installer: inst ? { id: inst.id, name: inst.name } : null,
      address: addr ? { id: addr.id, name: addr.name } : null,
      unit: unit ? { id: unit.id, name: unit.name, rka_id: unit.rka_id, floor: unit.floor } : null,
      apartment: unit?.number ?? (t.order_id ? (q.order(t.order_id)?.apartment ?? null) : null),
      box: box ? { id: box.id, name: box.name } : null, port: port ? { id: port.id, number: port.number } : null,
      line_id: port ? lineIdOf(port) : null,
      updated_at: t.updated_at,
      history: terminalHistory(t.serial).map((h) => ({
        at: h.at, action: h.action, from_status: h.from_status, to_status: h.to_status,
        to_status_label: LABEL_RU.terminal[h.to_status as TerminalStatus], order_id: h.order_id, installer_id: h.installer_id,
        installer_name: h.installer_name, warehouse_id: h.warehouse_id, warehouse_name: h.warehouse_name, address_id: h.address_id, box_name: h.box_name,
        port_id: h.port_id, port_number: h.port_number, actor: h.actor, document_ref: h.document_ref, note: h.note,
      })),
    };
  }

  function journeyOf(o: OrderRow, port: PortRow | undefined, ont: TerminalRow | undefined, svc: ServiceRow | undefined) {
    const issuedHist = db.prepare(`SELECT 1 FROM terminal_history WHERE order_id = ? AND action = 'issued' LIMIT 1`).get(o.id);
    const line = !!o.no_truck_roll;
    return {
      address_checked: true,
      port_reserved: line || !!port || o.status === 'installed',
      terminal_issued: line || !!issuedHist || !!ont,
      installed: o.status === 'installed',
      activated: svc?.status === 'active',
    };
  }

  /**
   * Рабочая очередь диспетчера: что делать с заказом и кто отвечает.
   * Правило выводится из состояния порта, ONT, услуги и адреса — без ручных статусов.
   */
  function workOf(o: OrderRow, a: AddressRow, port: PortRow | undefined, ont: TerminalRow | undefined, svc: ServiceRow | undefined, overlays: Array<{ type: string }>) {
    const W = (queue: WorkQueue, owner: WorkOwner | null, next: NextStep | null, reason: AttentionReason | null,
      related?: { service_problem?: { id: string; name: string; status: string; priority: number } | null; work_order?: string | null; visit_request?: string | null; diagnosis?: Diagnosis | null }) => ({
      queue, owner, next_step: next, reason,
      owner_label: owner ? WORK_RU.owner[owner] : null, next_step_label: next ? WORK_RU.next[next] : null,
      reason_label: reason ? WORK_RU.reason[reason] : null,
      ...(related ? { related } : {}),
    });
    if (o.status === 'terminated') return W('done', null, null, null);
    if (o.status === 'cancelled') {
      return ont && ont.status === 'return_pending' && ont.order_id === o.id
        ? W('attention', 'warehouse', 'confirm_return', 'return_pending')
        : W('done', null, null, null);
    }
    if (o.status === 'installed') {
      // Автотест при подключении (бриф OSS, разд. 10 и «Что хотят видеть» → «Требует внимания»)
      const f = fieldOf(o.id);
      const vr = openVisit(o.id);
      const t = svc ? lastTest(svc.id) : undefined;
      const diag = svc ? lastFailedDiag(svc.id) : null;
      if (f.wo && f.check?.state === 'cant_fix') return W('attention', 'operator', 'analyze_cause', 'cant_fix', { service_problem: problemForOrder(o.id), work_order: f.wo, diagnosis: f.check.diagnosis ?? diag });
      if (t?.state === 'inProgress' && !t.result && Date.now() - Date.parse(t.started_at) > SETTINGS.testAnswerMin * 60_000) {
        return W('attention', 'operator', 'check_system_answer', 'no_system_answer', { work_order: f.wo });
      }
      if (vr && f.check?.state !== 'checking') return W('attention', 'installer', 'visit_and_fix', 'test_failed_visit', { visit_request: vr.id, work_order: vr.work_order_id, diagnosis: diag });
      // Инсталлятор на месте: диагностика у него, строку оператору не поднимаем
      if (f.wo && f.check && (f.check.state === 'fail' || f.check.state === 'checking')) return W('in_progress', 'installer', 'fix_on_site', null, { work_order: f.wo, diagnosis: f.check.diagnosis ?? null });
      if (svc?.status === 'activation_failed' && diag?.network) return W('attention', 'operator', 'check_network', 'test_failed_network', { service_problem: problemForOrder(o.id), diagnosis: diag });
      if (f.wo && f.spec === 'WS-REPLACE-ONT') return W('in_progress', 'installer', 'replace_ont', null, { work_order: f.wo });
      if (svc?.status === 'activation_failed') return W('attention', 'network', 'check_registration', 'activation_failed');
      if (overlays.some((x) => x.type === 'network_incident')) return W('attention', 'network', 'resolve_incident', 'network_incident');
      if (svc?.status === 'pending_activation') return W('in_progress', 'network', 'await_activation', null);
      if (o.no_truck_roll && svc?.profile_id === 'WELCOME-1M') {
        const changed = db.prepare(`SELECT 1 FROM service_events WHERE order_id = ? AND type = 'profile_change' LIMIT 1`).get(o.id);
        if (!changed) return W('in_progress', 'billing', 'await_payment', null);
      }
      return W('done', null, null, null);
    }
    if (!port) {
      if (a.feasibility !== 'confirmed' || !a.serving_box_id) return W('attention', 'tech_accounting', 'survey_address', 'address_unverified');
      const free = q.ports(a.serving_box_id).some(bookable);
      return free ? W('in_progress', 'tech_accounting', 'reserve_port', null) : W('attention', 'tech_accounting', 'add_capacity', 'no_free_ports');
    }
    if (ont && ont.status === 'issued' && ont.order_id === o.id) return W('in_progress', 'installer', 'install_ont', null);
    return W('in_progress', 'warehouse', 'issue_ont', null);
  }

  /** Наряд WFM по заказу (активный) и ход проверки услуги в нём (характеристика работы service_check). */
  function fieldOf(orderId: string) {
    const wo = db.prepare(`SELECT id, state FROM wfm_work_orders WHERE order_id = ? AND state IN ('acknowledged','pending','held','inProgress') ORDER BY order_date DESC LIMIT 1`).get(orderId) as { id: string; state: string } | undefined;
    const work = wo ? db.prepare('SELECT spec_id, characteristic FROM wfm_works WHERE work_order_id = ? ORDER BY id LIMIT 1').get(wo.id) as { spec_id: string; characteristic: string } | undefined : undefined;
    let check: { state: string; diagnosis?: Diagnosis | null } | null = null;
    try { check = work ? (JSON.parse(work.characteristic || '{}').service_check ?? null) : null; } catch { /* пустая характеристика */ }
    return { wo: wo?.id ?? null, spec: work?.spec_id ?? null, check };
  }

  function profileView(id: string | null) {
    const p = q.profile(id);
    return p ? { id: p.id, name: p.name, kind: p.kind, down_mbps: p.down_mbps, up_mbps: p.up_mbps } : null;
  }

  function getOrderStatus(orderId: string) {
    const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
    const a = q.address(o.address_id)!;
    const port = q.portOfOrder(o.id);
    const box = port ? q.box(port.box_id) : undefined;
    const svc = q.serviceOfOrder(o.id);
    const ont = (port?.ont_serial ? q.terminal(port.ont_serial) : undefined) ??
      (db.prepare(`SELECT * FROM terminals WHERE order_id = ? AND kind = 'ONT' ORDER BY updated_at DESC LIMIT 1`).get(o.id) as TerminalRow | undefined);
    const incidents = box ? activeIncidentsFor(box.id) : [];
    const overlays: Array<{ type: string; label: string; since: string | null; note: string }> = [];
    if (o.status === 'installed' && incidents.length) {
      overlays.push({ type: 'network_incident', label: 'Сетевая авария (имитация)', since: incidents[0].started_at,
        note: `Авария на ${incidents.map((i) => i.element_id).join(', ')}. Физическая привязка порта и ONT сохранена.` });
    }
    if (svc?.commercial_block) {
      overlays.push({ type: 'commercial_block', label: 'Коммерческая блокировка (биллинг)', since: svc.commercial_block_at,
        note: 'Блокировка из модуля биллинга. Порт и ONT остаются закреплёнными за абонентом.' });
    }
    const install = o.status === 'installed';
    const work = workOf(o, a, port, ont, svc, overlays);
    const lastChange = (db.prepare('SELECT max(at) at FROM events WHERE order_id = ?').get(o.id) as { at: string | null }).at ?? o.created_at;
    const unit = q.loc(o.unit_id);
    const bld = buildingOf(a.location_id);
    return {
      order_id: o.id, order_status: o.status, customer: o.customer, apartment: o.apartment, tariff: o.tariff, created_at: o.created_at,
      installed_at: o.installed_at, cancelled_at: o.cancelled_at, no_truck_roll: !!o.no_truck_roll,
      terminated_at: o.terminated_at, termination_reason: o.termination_reason, termination_reason_label: o.termination_reason ? LABEL_RU.termination[o.termination_reason] : null,
      address: { id: a.id, name: a.name, entrance: a.entrance, location_id: a.location_id, rka_id: bld?.rka_id ?? null, build_model: bld?.build_model ?? 'classic' },
      unit: unit ? { id: unit.id, name: unit.name, rka_id: unit.rka_id, floor: unit.floor } : null,
      network: port
        ? { box_id: box!.id, box_name: box!.name, port_id: port.id, port_number: port.number, splitter_output: port.splitter_output,
            port_state: displayState(port), port_state_label: LABEL_RU.port[displayState(port)], path: networkPath(box!.id)?.text,
            reserved_until: port.state === 'reserved' ? port.reserved_until : null, line_id: lineIdOf(port) }
        : { port_state: null, port_state_label: o.status === 'cancelled' ? 'Резерв снят (заказ отменён)' : o.status === 'terminated' ? 'Договор закрыт: линия на Welcome 1 Мбит/с для следующего жильца' : 'Порт не зарезервирован', reserved_until: null, line_id: null },
      terminal: ont
        ? { serial: ont.serial, model: ont.model, status: ont.status, status_label: LABEL_RU.terminal[ont.status], installer_id: ont.installer_id, location: locationOf(ont),
            ownership: ont.ownership, ownership_label: LABEL_RU.ownership[ont.ownership], qr_payload: ont.qr_payload }
        : { serial: null, status: null, status_label: 'ONT не выдан' },
      installation: { confirmed: install, network_inventory_confirmed: install, terminal_registry_confirmed: install && ont?.status === 'installed' },
      service: {
        id: svc?.id ?? null,
        status: svc?.status ?? null, status_label: svc ? LABEL_RU.service[svc.status] : 'Нет данных: монтаж не подтверждён',
        source: svc?.source ?? null, source_label: svc?.source ? LABEL_RU.source[svc.source] : null,
        reason: svc?.reason ?? null, event_id: svc?.event_id ?? null, updated_at: svc?.updated_at ?? null, activated_at: svc?.activated_at ?? null,
        profile: profileView(svc?.profile_id ?? null), overlays,
      },
      journey: journeyOf(o, port, ont, svc),
      work, last_change_at: lastChange,
    };
  }

  function listTerminals(filter: { status?: TerminalStatus; kind?: string } = {}) {
    const rows = db.prepare('SELECT * FROM terminals ORDER BY kind, serial').all() as unknown as TerminalRow[];
    return rows.filter((t) => (!filter.status || t.status === filter.status) && (!filter.kind || t.kind === up(filter.kind)))
      .map((t) => ({ serial: t.serial, kind: t.kind, model: t.model, status: t.status, status_label: LABEL_RU.terminal[t.status],
        order_id: t.order_id, installer_id: t.installer_id, port_id: t.port_id, unit_id: t.unit_id, location: locationOf(t)?.text }));
  }

  /* ───────────── P1: замена ONT ───────────── */

  function replaceTerminal(ctx: Ctx, orderId: string, oldSerial: string, newSerial: string, installerId: string) {
    return tx(db, () => {
      const o = q.order(orderId) ?? fail('ORDER_NOT_FOUND', `Заказ ${orderId} не найден.`, { order_id: orderId });
      if (o.status !== 'installed') fail('NOT_INSTALLED', `По ${o.id} нет подтверждённого монтажа — заменять нечего.`, { order_id: o.id });
      const port = q.portOfOrder(o.id)!;
      const oldT = q.terminal(oldSerial) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${oldSerial} не найдено.`, { ont_serial: oldSerial });
      const newT = q.terminal(newSerial) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${newSerial} не найдено.`, { ont_serial: newSerial });
      const inst = q.installer(installerId) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${installerId} не найден.`, { installer_id: installerId });
      if (port.ont_serial === newT.serial && oldT.status === 'removed' && oldT.order_id === o.id) {
        return { idempotent: true, order_id: o.id, port_id: port.id, new_serial: newT.serial, old_serial: oldT.serial,
          message: 'Повторный запрос: замена уже выполнена.' };
      }
      if (port.ont_serial !== oldT.serial) fail('TERMINAL_ORDER_MISMATCH', `На порту ${port.id} установлен ${port.ont_serial}, а не ${oldT.serial}.`, { port_id: port.id, installed: port.ont_serial });
      if (newT.kind !== 'ONT') fail('TERMINAL_KIND_NOT_SUPPORTED', `${newT.serial} не является ONT.`);
      if (newT.status !== 'in_stock') fail('TERMINAL_UNAVAILABLE', `${newT.serial} недоступен: «${LABEL_RU.terminal[newT.status]}».`, { ont_serial: newT.serial, status: newT.status });
      const box = q.box(port.box_id)!;
      const at = nowIso();
      db.prepare(`UPDATE terminals SET status = 'removed', port_id = NULL, address_id = NULL, unit_id = NULL, installer_id = ?, updated_at = ? WHERE serial = ?`).run(inst.id, at, oldT.serial);
      addHistory(ctx, { serial: oldT.serial, action: 'removed', from_status: 'installed', to_status: 'removed', order_id: o.id, installer_id: inst.id,
        box_id: box.id, port_id: port.id, note: `Снят при замене на ${newT.serial}. Ожидает фактической приёмки на склад.`, at, document_ref: basisOf(o.id, ['WS-REPLACE-ONT']).ref });
      db.prepare(`UPDATE terminals SET status = 'installed', order_id = ?, installer_id = ?, port_id = ?, address_id = ?, unit_id = ?, warehouse_id = NULL, updated_at = ? WHERE serial = ?`)
        .run(o.id, inst.id, port.id, o.address_id, port.unit_id, at, newT.serial);
      addHistory(ctx, { serial: newT.serial, action: 'issued', from_status: 'in_stock', to_status: 'issued', order_id: o.id, installer_id: inst.id,
        warehouse_id: newT.warehouse_id, note: `Выдан для замены ${oldT.serial}`, at, document_ref: basisOf(o.id, ['WS-REPLACE-ONT']).ref });
      addHistory(ctx, { serial: newT.serial, action: 'replaced_in', from_status: 'issued', to_status: 'installed', order_id: o.id, installer_id: inst.id,
        address_id: o.address_id, box_id: box.id, port_id: port.id, note: `Установлен вместо ${oldT.serial}: ${box.name}, порт ${port.number} (линия сохранена)`, at,
        document_ref: basisOf(o.id, ['WS-REPLACE-ONT']).ref });
      db.prepare(`UPDATE box_ports SET ont_serial = ?, updated_at = ? WHERE id = ?`).run(newT.serial, at, port.id);
      // Новая нижняя граница: события активации, отправленные до замены, к новому ONT не применяются.
      db.prepare(`UPDATE services SET ont_serial = ?, status = 'pending_activation', source = NULL, reason = NULL, event_id = NULL, updated_at = ?, baseline_at = ? WHERE order_id = ?`)
        .run(newT.serial, at, at, o.id);
      logEvent(ctx, { action: 'terminal_replaced', order_id: o.id, ont_serial: newT.serial, port_id: port.id,
        summary: `Замена ONT по ${o.id}: ${oldT.serial} → ${newT.serial}. ${box.name}, порт ${port.number} сохранён. Требуется повторная активация.`,
        data: { old: oldT.serial, new: newT.serial, box: box.name, port: port.number } });
      return { idempotent: false, order_id: o.id, port_id: port.id, port_number: port.number, old_serial: oldT.serial,
        old_status_label: LABEL_RU.terminal.removed, new_serial: newT.serial, new_status_label: LABEL_RU.terminal.installed,
        service_status: 'pending_activation', next_step: `confirm_terminal_return("${oldT.serial}", "${o.id}", "ok"|"faulty")` };
    });
  }

  /* ───────────── P1: «Simulate a year» ───────────── */

  function affectedByElement(elementId: string) {
    const rows = db.prepare(
      `SELECT bp.*, b.name box_name FROM box_ports bp
         JOIN boxes b ON b.id = bp.box_id
         LEFT JOIN splitters s ON s.id = b.splitter_id
         LEFT JOIN olt_ports op ON op.id = s.olt_port_id
        WHERE (b.id = ? OR s.id = ? OR s.parent_splitter_id = ? OR s.odf_id = ? OR op.id = ? OR op.olt_id = ?) AND bp.state = 'occupied'`,
    ).all(elementId, elementId, elementId, elementId, elementId, elementId) as unknown as Array<PortRow & { box_name: string }>;
    return rows.map((r) => ({ order_id: r.order_id, port_id: r.id, port_number: r.number, box: r.box_name, ont_serial: r.ont_serial, unit_id: r.unit_id,
      port_state_label: LABEL_RU.port.occupied }));
  }

  function knownElement(id: string) {
    return ['olts', 'olt_ports', 'odfs', 'splitters', 'boxes'].some((t) => db.prepare(`SELECT 1 FROM ${t} WHERE id = ?`).get(id));
  }

  function simulateNetworkIncident(ctx: Ctx, elementIdRaw: string, action: 'start' | 'clear', note?: string) {
    return tx(db, () => {
      let elementId = up(elementIdRaw).replace(/^ОРК/, 'ORK').replace(/^ОРШ/, 'ORSH');
      // «PON-1» → PON-порт единственного OLT узла (OLT-MNS/PON-1)
      const pon = elementId.match(/^PON-0*(\d+)$/);
      if (pon) elementId = (db.prepare('SELECT id FROM olt_ports WHERE number = ? ORDER BY olt_id LIMIT 1').get(Number(pon[1])) as { id: string } | undefined)?.id ?? elementId;
      if (!knownElement(elementId)) fail('ELEMENT_NOT_FOUND', `Элемент сети ${elementIdRaw} не найден.`, { element_id: elementIdRaw });
      const active = db.prepare(`SELECT * FROM incidents WHERE element_id = ? AND status = 'active'`).get(elementId) as { id: string } | undefined;
      const affected = affectedByElement(elementId);
      const at = nowIso();
      if (action === 'start') {
        if (active) return { idempotent: true, incident_id: active.id, element_id: elementId, affected, message: 'Авария уже активна.' };
        const id = `INC-${Date.now().toString(36).toUpperCase()}`;
        db.prepare(`INSERT INTO incidents(id, element_id, status, source, started_at, note) VALUES(?,?, 'active', 'simulator', ?, ?)`).run(id, elementId, at, note ?? null);
        logEvent(ctx, { action: 'incident_started', source: 'simulator', summary: `Имитация аварии на ${elementId}: затронуто подключений — ${affected.length}. Физическая привязка портов и ONT сохранена.`,
          data: { element: elementId, affected: affected.length, incident_id: id },
          entity: { alarm: { id, alarmedObject: { id: elementId }, perceivedSeverity: 'major', state: 'raised', affectedService: affected.map((x) => ({ id: x.order_id ?? x.unit_id })) } } });
        const problemId = assurance.incidentStarted(ctx, id, elementId);
        return { idempotent: false, incident_id: id, problem_id: problemId, element_id: elementId, status: 'active', affected,
          message: `Авария на ${elementId}. Затронуто ${affected.length} подключений; порты остаются «Занят», ONT — «Установлен».` };
      }
      if (!active) return { idempotent: true, element_id: elementId, affected, message: 'Активной аварии на элементе нет.' };
      db.prepare(`UPDATE incidents SET status = 'cleared', cleared_at = ? WHERE id = ?`).run(at, active.id);
      assurance.incidentCleared(ctx, active.id);
      logEvent(ctx, { action: 'incident_cleared', source: 'simulator', summary: `Авария на ${elementId} устранена (имитация). Подключений восстановлено: ${affected.length}.`,
        data: { element: elementId, affected: affected.length, incident_id: active.id },
        entity: { alarm: { id: active.id, alarmedObject: { id: elementId }, state: 'cleared' } } });
      return { idempotent: false, incident_id: active.id, element_id: elementId, status: 'cleared', affected };
    });
  }

  /**
   * Отключение (документ «Hold и Отключение», S4 / FR-T-01…FR-T-10): логическое, без выезда и без возврата ONT.
   *  - услуга абонента (CFS) → terminated, история сохраняется; заказ → terminated с причиной;
   *  - линия (RFS) остаётся рабочей на Welcome 1 Мбит/с: новая строка услуги без абонента на том же порту и ONT;
   *    порт НЕ освобождается в пул — ONT стоит в помещении, связь ONT ↔ адрес не меняется;
   *  - Wi-Fi сбрасывается на наклейку ONT через ACS (SetParameterValues, не FactoryReset). ONT не на связи → RESET_PENDING:
   *    сброс при следующем Inform, новый онбординг на этом ONT до сброса запрещён (FR-T-07).
   * Вызывать внутри tx.
   */
  /** ONT DALACOM, поставленный инсталлятором (не застройщиком, не собственность абонента), после отключения снимается (13.12). */
  function needsDismantle(serial: string | null) {
    if (!serial) return false;
    const t = q.terminal(serial);
    if (!t || t.ownership !== 'operator' || t.status !== 'installed') return false;
    const pre = db.prepare(`SELECT 1 FROM terminal_history WHERE serial = ? AND action = 'preinstalled' LIMIT 1`).get(serial);
    // 15.12: ONT застройщика — в квартире (локация уровня unit); у частного дома unit_id — сам дом (уровень building), такой ONT ставил инсталлятор
    const flat = t.unit_id ? (db.prepare(`SELECT level FROM locations WHERE id = ?`).get(t.unit_id) as { level: string } | undefined)?.level === 'unit' : false;
    return !pre && !flat;
  }
  function terminateLine(ctx: Ctx, s: ServiceRow, opts: { reason: TerminationReason; source: string; ref: string; event_id?: string | null; customer?: string | null; contact?: string | null; account?: string | null }) {
    if (needsDismantle(s.ont_serial)) return dismantleLine(ctx, s, opts);
    const at = nowIso();
    const o = s.order_id ? q.order(s.order_id) : undefined;
    const port = s.port_id ? q.port(s.port_id) : undefined;
    const online = s.ont_serial ? deviceStatus(s.ont_serial).online : false;
    const wifi: WifiConfigState = online ? 'DEFAULT' : 'RESET_PENDING';
    db.prepare(`UPDATE services SET status = 'terminated', reason = ?, commercial_block = 0, commercial_block_at = NULL, updated_at = ? WHERE id = ?`)
      .run(`Отключение: ${LABEL_RU.termination[opts.reason]} (${opts.ref})`, at, s.id);
    let vacantId: string | null = null;
    if (port || s.ont_serial) {
      const n = (db.prepare('SELECT count(*) n FROM services WHERE port_id IS ? AND ont_serial IS ?').get(s.port_id, s.ont_serial) as { n: number }).n;
      vacantId = `SVC-VAC-${(s.port_id ?? s.ont_serial)!}-${n}`;
      db.prepare(`INSERT INTO services(id, order_id, unit_id, port_id, ont_serial, profile_id, status, source, reason, event_id, updated_at, activated_at, baseline_at, wifi_config_state)
                  VALUES(?, NULL, ?, ?, ?, 'WELCOME-1M', 'active', ?, NULL, ?, ?, ?, ?, ?)`)
        .run(vacantId, s.unit_id, s.port_id, s.ont_serial, s.source ?? 'simulator', opts.event_id ?? null, at, at, at, wifi);
    }
    if (port) db.prepare('UPDATE box_ports SET order_id = NULL, updated_at = ? WHERE id = ?').run(at, port.id);
    if (o) db.prepare(`UPDATE orders SET status = 'terminated', terminated_at = ?, termination_reason = ? WHERE id = ?`).run(at, opts.reason, o.id);
    const t = s.ont_serial ? q.terminal(s.ont_serial) : undefined;
    if (t && t.order_id) {
      db.prepare('UPDATE terminals SET order_id = NULL, updated_at = ? WHERE serial = ?').run(at, t.serial);
      addHistory(ctx, { serial: t.serial, action: 'unassigned', from_status: t.status, to_status: t.status, order_id: o?.id ?? null, address_id: t.address_id,
        box_id: port?.box_id ?? null, port_id: port?.id ?? null, at, document_ref: opts.ref,
        note: `Отвязан от абонента (${LABEL_RU.termination[opts.reason]}): ONT остаётся в помещении на Welcome 1 Мбит/с, свободен для нового QR-онбординга` });
    }
    const line = port ? lineIdOf(port) : null;
    logEvent(ctx, { action: 'service_terminated', order_id: o?.id ?? null, ont_serial: s.ont_serial, port_id: s.port_id, source: opts.source,
      summary: `${o?.id ?? s.id}: договор закрыт (${LABEL_RU.termination[opts.reason]}). Линия ${line ?? '—'} возвращена в Welcome 1 Мбит/с для следующего жильца; `
        + `порт ${port?.number ?? '—'} и ONT ${s.ont_serial ?? '—'} остаются на месте. ${online ? 'Wi-Fi сброшен на наклейку ONT.' : 'ONT не на связи — Wi-Fi сбросится при следующем Inform.'}`,
      data: { reason: opts.reason, ref: opts.ref, event_id: opts.event_id ?? null, vacant_service: vacantId, wifi_config_state: wifi, line_id: line },
      entity: { service: { id: s.id, state: 'terminated', operatingStatus: 'stopped' } } });
    if (online && s.ont_serial) logWifiReset(ctx, s.ont_serial, opts.ref, at);
    queueTmf('serviceInventory', 'ServiceStateChangeEvent', 'service', tmfService(s.id), at);
    return { order_id: o?.id ?? null, service_id: s.id, service_state: 'terminated', termination_reason: opts.reason, termination_reason_label: LABEL_RU.termination[opts.reason],
      vacant_service_id: vacantId, profile: profileView('WELCOME-1M'), line_id: line, port_id: port?.id ?? null, port_released: false, ont_serial: s.ont_serial,
      wifi_config_state: wifi, wifi_config_state_label: LABEL_RU.wifi[wifi], ready_for_new_onboarding: wifi === 'DEFAULT',
      message: `Договор закрыт. ONT ${s.ont_serial ?? '—'} на Welcome 1 Мбит/с, ${wifi === 'DEFAULT' ? 'Wi-Fi сброшен — можно подключать нового жильца по QR' : 'Wi-Fi сбросится, когда ONT выйдет на связь; до этого новый онбординг на нём недоступен'}.` };
  }
  /* ───────────── Отключение с демонтажом и повторная установка ONT (13.12, расширения DALACOM поверх TMF639/TMF697) ─────────────
   * ONT DALACOM частного дома: услуга закрыта, коммерческий доступ снят; ONT — «Ожидает демонтажа», наряд «Демонтаж и возврат
   * оборудования» с автоназначением. Инсталлятор снимает ONT, сверяет серийный номер, комплект и состояние, подписывает акт →
   * ONT «Снят инсталлятором» у него в «Материалах», порт освобождается. Склад принимает → «Ожидает диагностики» → проверка
   * (сброс, Wi-Fi, отвязка, тест, комплект) → «Готов к повторной установке» или «Неисправен». Серийный номер и id ресурса — навсегда,
   * вся история — в УТО по серийному номеру. Штрафы автоматически не начисляются; исключения (нет дома, отказ, утерян, повреждён,
   * нет блока питания) — в наряде и истории ONT, решение за сотрудником. */
  function dismantleLine(ctx: Ctx, s: ServiceRow, opts: { reason: TerminationReason; source: string; ref: string; event_id?: string | null; customer?: string | null; contact?: string | null; account?: string | null }) {
    const at = nowIso();
    const o = s.order_id ? q.order(s.order_id) : undefined;
    const port = s.port_id ? q.port(s.port_id) : undefined;
    const t = q.terminal(s.ont_serial!)!;
    db.prepare(`UPDATE services SET status = 'terminated', reason = ?, commercial_block = 0, commercial_block_at = NULL, updated_at = ? WHERE id = ?`)
      .run(`Отключение: ${LABEL_RU.termination[opts.reason]} (${opts.ref}) — ONT к демонтажу`, at, s.id);
    if (o) db.prepare(`UPDATE orders SET status = 'terminated', terminated_at = ?, termination_reason = ? WHERE id = ?`).run(at, opts.reason, o.id);
    db.prepare(`UPDATE terminals SET status = 'awaiting_dismantle', updated_at = ? WHERE serial = ?`).run(at, t.serial);
    addHistory(ctx, { serial: t.serial, action: 'dismantle_requested', from_status: t.status, to_status: 'awaiting_dismantle', order_id: o?.id ?? null, address_id: t.address_id,
      box_id: port?.box_id ?? null, port_id: port?.id ?? null, at, document_ref: opts.ref, note: `Абонент отключён (${LABEL_RU.termination[opts.reason]}): ONT DALACOM ждёт демонтажа` });
    const addr = o ? q.address(o.address_id) : t.address_id ? q.address(t.address_id) : undefined;
    const spec = t.spec_id ? q.spec(t.spec_id) : undefined;
    const wo = wfm.createWorkOrder(ctx, { spec_id: 'WS-DISMANTLE', order_id: o?.id ?? null, address_id: (o?.address_id ?? t.address_id)!, customer: opts.customer ?? o?.customer ?? null, contact: opts.contact ?? null,
      description: `Демонтаж и возврат оборудования: ONT ${t.model}${spec ? ` (${spec.name})` : ''}, s/n ${t.serial}${opts.account ? `, ЛС ${opts.account}` : ''} — ${addr?.name ?? ''}. Комплект: ONT, блок питания, патч-корд.`,
      related: [{ id: t.serial, '@referredType': 'PhysicalResource', role: 'dismantle' }], at });
    // 14.12 (решение 6): срок демонтажа — SETTINGS.dismantleSlaDays календарных дней (ПРЕДВАРИТЕЛЬНО 3, решение 14.12) → requestedCompletionDate
    // наряда (TMF697); просрочку показывает WFM («Просрочен срок по SLA») и УТО (dismantle.overdue). Обычное отключение (книга №15) сюда не попадает.
    const dueAt = new Date(Date.parse(at) + SETTINGS.dismantleSlaDays * 86_400_000).toISOString();
    db.prepare('UPDATE wfm_work_orders SET requested_completion_date = ? WHERE id = ?').run(dueAt, wo.id);
    logEvent(ctx, { action: 'dismantle_requested', order_id: o?.id ?? null, ont_serial: t.serial, port_id: port?.id ?? null, source: opts.source,
      summary: `${o?.id ?? s.id}: договор закрыт (${LABEL_RU.termination[opts.reason]}). Коммерческий доступ снят. ONT DALACOM ${t.serial} — «Ожидает демонтажа», наряд ${wo.id} «Демонтаж и возврат оборудования».`,
      data: { reason: opts.reason, ref: opts.ref, work_order: wo.id }, entity: { resource: { id: t.serial, '@type': 'PhysicalResource', resourceStatus: 'reserved', usageState: 'active', resourceCharacteristic: [{ name: 'inventoryStatus', value: 'awaiting_dismantle' }] } } });
    queueTmf('serviceInventory', 'ServiceStateChangeEvent', 'service', tmfService(s.id), at);
    return { order_id: o?.id ?? null, service_id: s.id, service_state: 'terminated', termination_reason: opts.reason, termination_reason_label: LABEL_RU.termination[opts.reason],
      ont_serial: t.serial, ont_action: 'dismantle', terminal_status: 'awaiting_dismantle', terminal_status_label: LABEL_RU.terminal.awaiting_dismantle, dismantle_work_order: wo.id, dismantle_due: dueAt, dismantle_sla_days: SETTINGS.dismantleSlaDays,
      port_id: port?.id ?? null, port_released: false, ready_for_new_onboarding: false,
      message: `Договор закрыт. ONT ${t.serial} — собственность DALACOM: создан наряд ${wo.id} на демонтаж, инсталлятор назначен автоматически.` };
  }
  /** Наряд «Демонтаж» закрыт: ONT у инсталлятора («Снят инсталлятором»), порт свободен, привязка к адресу закрыта, история сохранена. */
  function dismantleCompleted(ctx: Ctx, woId: string) {
    const wo = db.prepare('SELECT * FROM wfm_work_orders WHERE id = ?').get(woId) as { id: string; order_id: string | null; related_entity: string | null } | undefined;
    const rel = wo?.related_entity ? (JSON.parse(wo.related_entity) as Array<{ id: string; role: string }>).find((x) => x.role === 'dismantle') : undefined;
    if (!wo || !rel) return;
    const work = db.prepare(`SELECT characteristic FROM wfm_works WHERE work_order_id = ?`).get(woId) as { characteristic: string } | undefined;
    const ch = work ? JSON.parse(work.characteristic || '{}') : {};
    const asg = db.prepare(`SELECT a.installer_id FROM wfm_assignments a JOIN wfm_works w ON w.id = a.work_id WHERE w.work_order_id = ? AND a.state = 'completed' ORDER BY a.rowid DESC LIMIT 1`).get(woId) as { installer_id: string } | undefined;
    const t = q.terminal(rel.id);
    if (!t || t.status !== 'awaiting_dismantle') return;
    const at = nowIso();
    const port = t.port_id ? q.port(t.port_id) : undefined;
    if (port) db.prepare(`UPDATE box_ports SET state = 'free', order_id = NULL, ont_serial = NULL, unit_id = NULL, reserved_until = NULL, updated_at = ? WHERE id = ?`).run(at, port.id);
    db.prepare(`UPDATE terminals SET status = 'removed', installer_id = ?, warehouse_id = NULL, order_id = NULL, port_id = NULL, address_id = NULL, unit_id = NULL, updated_at = ? WHERE serial = ?`)
      .run(asg?.installer_id ?? null, at, t.serial);
    const d = ch.dismantle ?? {};
    addHistory(ctx, { serial: t.serial, action: 'dismantled', from_status: 'awaiting_dismantle', to_status: 'removed', order_id: wo.order_id, installer_id: asg?.installer_id ?? null,
      address_id: t.address_id, box_id: port?.box_id ?? null, port_id: port?.id ?? null, at, document_ref: `Акт демонтажа ${wo.id}`,
      note: `Снят инсталлятором: комплект — ${d.kit_label ?? '—'}, состояние — ${d.condition_label ?? '—'}; акт подписан. Порт ${port?.number ?? '—'} освобождён.` });
    logEvent(ctx, { action: 'terminal_dismantled', order_id: wo.order_id, ont_serial: t.serial, port_id: port?.id ?? null,
      summary: `ONT ${t.serial} снят по наряду ${wo.id} (${d.kit_label ?? 'комплект не указан'}, ${d.condition_label ?? 'состояние не указано'}): у инсталлятора ${asg?.installer_id ?? '—'}, порт ${port?.id ?? '—'} свободен.`,
      data: { work_order: wo.id, installer: asg?.installer_id ?? null, kit: d.kit ?? null, condition: d.condition ?? null },
      entity: { resource: { id: t.serial, '@type': 'PhysicalResource', resourceStatus: 'available', usageState: 'idle', resourceCharacteristic: [{ name: 'inventoryStatus', value: 'removed' }] } } });
  }
  /** Склад принял снятый ONT от инсталлятора → «Ожидает диагностики». */
  function receiveDismantled(ctx: Ctx, input: { ont_serial: string; warehouse_id?: string | null }) {
    return tx(db, () => {
      const t = q.terminal(serialFromQr(input.ont_serial)) ?? fail('TERMINAL_NOT_FOUND', `ONT ${input.ont_serial} нет в реестре УТО.`);
      if (t.status !== 'removed') fail('TERMINAL_UNAVAILABLE', `ONT ${t.serial} — «${LABEL_RU.terminal[t.status]}»: принять как снятый нельзя.`, { status: t.status });
      const wh = input.warehouse_id ?? (db.prepare('SELECT id FROM warehouses ORDER BY id LIMIT 1').get() as { id: string } | undefined)?.id ?? null;
      const at = nowIso();
      db.prepare(`UPDATE terminals SET status = 'awaiting_diagnosis', warehouse_id = ?, installer_id = NULL, updated_at = ? WHERE serial = ?`).run(wh, at, t.serial);
      addHistory(ctx, { serial: t.serial, action: 'received_back', from_status: 'removed', to_status: 'awaiting_diagnosis', installer_id: t.installer_id, warehouse_id: wh, at, note: `Принят на склад от инсталлятора ${t.installer_id ?? '—'} — ждёт диагностики` });
      logEvent(ctx, { action: 'terminal_received_back', ont_serial: t.serial, summary: `ONT ${t.serial} принят на склад ${wh ?? '—'} от инсталлятора ${t.installer_id ?? '—'}: ждёт диагностики.`, data: { warehouse: wh, from: t.installer_id },
        entity: { resource: { id: t.serial, '@type': 'PhysicalResource', resourceCharacteristic: [{ name: 'inventoryStatus', value: 'awaiting_diagnosis' }] } } });
      return { ont_serial: t.serial, status: 'awaiting_diagnosis', status_label: LABEL_RU.terminal.awaiting_diagnosis, warehouse_id: wh };
    });
  }
  /** Диагностика перед повторной установкой: сброс настроек, сброс Wi-Fi, отвязка от прежнего абонента, тест, комплект → результат. */
  const DIAG_CHECKS = ['factory_reset', 'wifi_reset', 'unbound', 'test_ok', 'kit_complete'] as const;
  const DIAG_RU: Record<string, string> = { factory_reset: 'сброс настроек', wifi_reset: 'сброс Wi-Fi', unbound: 'отвязка от прежнего абонента', test_ok: 'тест пройден', kit_complete: 'комплект полный' };
  function diagnoseTerminal(ctx: Ctx, input: { ont_serial: string; result: 'ok' | 'faulty' | 'repair' | 'write_off'; checks?: Partial<Record<typeof DIAG_CHECKS[number], boolean>>; note?: string | null }) {
    return tx(db, () => {
      const t = q.terminal(serialFromQr(input.ont_serial)) ?? fail('TERMINAL_NOT_FOUND', `ONT ${input.ont_serial} нет в реестре УТО.`);
      const direct = t.status === 'removed' && SETTINGS.ontDirectReuse;   // решение 14.12: снятый ONT проверяется без возврата на склад
      if (t.status !== 'awaiting_diagnosis' && t.status !== 'in_repair' && !direct)
        fail('TERMINAL_UNAVAILABLE', `ONT ${t.serial} — «${LABEL_RU.terminal[t.status]}»: диагностика — после приёмки на склад${SETTINGS.ontDirectReuse ? '' : ' (повторная выдача через мобильный склад выключена настройкой DALACOM_ONT_DIRECT_REUSE=0)'}.`, { status: t.status });
      const checks = input.checks ?? {};
      const missing = DIAG_CHECKS.filter((k) => !checks[k]);
      if (input.result === 'ok' && missing.length) fail('VALIDATION_ERROR', `Для «Готов к повторной установке» не пройдено: ${missing.map((k) => DIAG_RU[k]).join(', ')}.`, { missing });
      // Решение пользователя 14.12: исправный ONT после диагностики выдаётся через мобильный склад инсталлятора — ТОЛЬКО электронным
      // документом перемещения ДП («Диагностика → повторная выдача», ждёт приёма). Инсталлятор принимает его как обычную выдачу; до приёма —
      // «Ожидает приёма» (in_transit), в доступный остаток не входит. Отказ — ONT возвращается отправителю в прежнем статусе, запись сверки.
      const toInstaller = direct && input.result === 'ok' && !!t.installer_id;
      const to: TerminalStatus = toInstaller ? 'in_transit' : input.result === 'ok' ? 'ready_for_reuse' : input.result === 'repair' ? 'in_repair' : input.result === 'write_off' ? 'written_off' : 'faulty';
      const at = nowIso();
      db.prepare(`UPDATE terminals SET status = ?, pending_to = CASE WHEN ? THEN installer_id ELSE pending_to END, order_id = CASE WHEN ? THEN NULL ELSE order_id END,
        reserved_wo = CASE WHEN ? THEN NULL ELSE reserved_wo END, updated_at = ? WHERE serial = ?`).run(to, toInstaller ? 1 : 0, toInstaller ? 1 : 0, toInstaller ? 1 : 0, at, t.serial);
      const done = DIAG_CHECKS.filter((k) => checks[k]).map((k) => DIAG_RU[k]);
      addHistory(ctx, { serial: t.serial, action: 'diagnosed', from_status: t.status, to_status: to, installer_id: t.installer_id, warehouse_id: t.warehouse_id, at,
        note: `Диагностика: ${toInstaller ? 'исправен, разрешена повторная установка — документ перемещения инсталлятору, ждёт приёма' : LABEL_RU.terminal[to]}${done.length ? ` (${done.join(', ')})` : ''}${input.note ? ` — ${input.note}` : ''}` });
      const document = toInstaller ? recordMove(ctx, { kind: 'diagnosis_reissue', from_kind: 'installer', from_id: t.installer_id, to_kind: 'installer', to_id: t.installer_id,
        basis: 'Диагностика: исправен, повторная выдача через мобильный склад', state: 'pending', serials: [t.serial], at, from_status: { [t.serial]: t.status } }) : null;
      logEvent(ctx, { action: 'terminal_diagnosed', ont_serial: t.serial, summary: `ONT ${t.serial}: диагностика — «${LABEL_RU.terminal[to]}»${done.length ? ` (${done.join(', ')})` : ''}${document ? `, документ ${document}` : ''}.`, data: { result: input.result, checks, to, document },
        entity: { resource: { id: t.serial, '@type': 'PhysicalResource', ...tmfStatesOf({ ...t, status: to, condition: t.condition }), resourceCharacteristic: [{ name: 'inventoryStatus', value: to }] } } });
      return { ont_serial: t.serial, status: to, status_label: LABEL_RU.terminal[to], checks: done, ...(document ? { document, message: `ONT ${t.serial} исправен: документ ${document} отправлен инсталлятору — после приёма ONT в его личном запасе.` } : {}) };
    });
  }

  /** Отложенный сброс Wi-Fi после отключения (FR-T-07): задание ACS выполняется, когда ONT выходит на связь (Inform). */
  function applyPendingWifi(ctx: Ctx, serial: string, at: string) {
    const pending = db.prepare(`SELECT id FROM services WHERE ont_serial = ? AND status <> 'terminated' AND wifi_config_state = 'RESET_PENDING'`).all(serial) as Array<{ id: string }>;
    for (const p of pending) db.prepare(`UPDATE services SET wifi_config_state = 'DEFAULT', updated_at = ? WHERE id = ?`).run(at, p.id);
    if (pending.length) logWifiReset(ctx, serial, 'отложенное задание ACS при Inform', at);
    return pending.length > 0;
  }
  /** ACS: SetParameterValues SSID/пароль → значения с наклейки ONT; проброс портов, DMZ, родительский контроль удалены (FR-T-05/06). */
  function logWifiReset(ctx: Ctx, serial: string, ref: string, at: string) {
    logEvent(ctx, { action: 'wifi_reset', ont_serial: serial, source: 'acs-simulator',
      summary: `ACS: Wi-Fi ${serial} сброшен на наклейку (SSID и пароль с наклейки ONT), проброс портов, DMZ и родительский контроль удалены — SetParameterValues, без FactoryReset (${ref}).`,
      data: { rpc: 'SetParameterValues', ref, at }, entity: { resource: { id: serial, '@type': 'PhysicalResource', resourceCharacteristic: [{ name: 'wifiConfigState', value: 'DEFAULT' }] } } });
  }

  /** Биллинг: блокировка/разблокировка, смена профиля скорости (Free 1 Мбит при окончании предоплаты, Hold) и отключение (service_terminate). */
  function submitServiceEvent(ctx: Ctx, ev: { event_id: string; order_id: string; type: 'commercial_block' | 'commercial_unblock' | 'profile_change' | 'service_terminate' | 'wifi_config'; profile_id?: string | null;
    reason?: string | null; source?: string | null; occurred_at?: string | null; ssid?: string | null; password?: string | null; customer?: string | null; contact?: string | null; account?: string | null }) {
    if (ev.type === 'wifi_config') return wifiConfig(ctx, ev);
    return tx(db, () => {
      if (!['commercial_block', 'commercial_unblock', 'profile_change', 'service_terminate'].includes(ev.type)) fail('VALIDATION_ERROR', 'type: commercial_block | commercial_unblock | profile_change | service_terminate | wifi_config.', { type: ev.type });
      const terminate = ev.type === 'service_terminate';
      const reason = terminate ? (ev.reason ? String(ev.reason).toUpperCase() : 'CUSTOMER_REQUEST') : null;
      if (reason && !(TERMINATION_REASONS as readonly string[]).includes(reason)) fail('VALIDATION_ERROR', `reason: ${TERMINATION_REASONS.join(' | ')}.`, { reason: ev.reason });
      const norm = { event_id: ev.event_id, order_id: up(ev.order_id), type: ev.type, profile_id: ev.profile_id ? up(ev.profile_id) : null, ...(terminate ? { reason } : {}),
        source: ev.source ?? 'billing-simulator', occurred_at: ev.occurred_at ? new Date(ev.occurred_at).toISOString() : null };
      const fp = fingerprint({ ...norm, occurred_at: undefined });
      const dup = db.prepare('SELECT fingerprint FROM service_events WHERE event_id = ?').get(norm.event_id) as { fingerprint: string } | undefined;
      if (dup) {
        if (dup.fingerprint !== fp) fail('EVENT_CONFLICT', `Событие ${norm.event_id} уже получено с другими данными.`);
        return { duplicate: true, applied: false, event_id: norm.event_id, message: 'Повтор события: состояние не изменено.' };
      }
      const o = q.order(norm.order_id) ?? fail('ORDER_NOT_FOUND', `Заказ ${norm.order_id} не найден.`, { order_id: norm.order_id });
      const svc = q.serviceOfOrder(o.id);
      if (terminate) {
        const at0 = nowIso();
        if (o.status === 'terminated') {
          db.prepare(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint, reason) VALUES(?,?,?,?,?,?,?,?,?)`)
            .run(norm.event_id, o.id, norm.type, null, norm.source, norm.occurred_at ?? at0, at0, fp, reason);
          return { duplicate: false, applied: false, order_id: o.id, order_status: o.status, termination_reason: o.termination_reason,
            message: `Договор по ${o.id} уже закрыт${o.terminated_at ? ` ${o.terminated_at}` : ''}: линия на Welcome 1 Мбит/с.` };
        }
        if (o.status !== 'installed' || !svc || svc.status === 'terminated') fail('NOT_INSTALLED', `По ${o.id} нет подключения — отключать нечего. До монтажа заказ отменяется через release_reservation.`, { order_id: o.id });
        db.prepare(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint, reason) VALUES(?,?,?,?,?,?,?,?,?)`)
          .run(norm.event_id, o.id, norm.type, null, norm.source, norm.occurred_at ?? at0, at0, fp, reason);
        return { duplicate: false, applied: true, ...terminateLine(ctx, svc!, { reason: reason as TerminationReason, source: norm.source, ref: norm.event_id, event_id: norm.event_id,
          customer: ev.customer ?? null, contact: ev.contact ?? null, account: ev.account ?? null }) };
      }
      if (o.status !== 'installed' || !svc) fail('NOT_INSTALLED', `По ${o.id} нет подтверждённого подключения.`, { order_id: o.id });
      const port = q.portOfOrder(o.id)!;
      const at = nowIso();

      if (norm.type === 'profile_change') {
        const prof = q.profile(norm.profile_id) ?? fail('VALIDATION_ERROR', `Профиль ${norm.profile_id ?? '—'} не найден в каталоге.`, { profile_id: norm.profile_id });
        const t = q.terminal(svc!.ont_serial!);
        const spec = q.spec(t?.spec_id ?? null);
        const max = spec ? Number(JSON.parse(spec.attrs).max_speed_mbps ?? 0) : 0;
        if (max && prof.down_mbps > max) {
          fail('PROFILE_EXCEEDS_ONT', `Профиль ${prof.id} (${prof.down_mbps} Мбит/с) превышает возможности ONT ${t!.serial} (${spec!.name}: до ${max} Мбит/с). Нужна замена ONT.`,
            { profile_id: prof.id, ont_serial: t!.serial, ont_max_mbps: max });
        }
        const from = svc!.profile_id;
        db.prepare(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint) VALUES(?,?,?,?,?,?,?,?)`)
          .run(norm.event_id, o.id, norm.type, prof.id, norm.source, norm.occurred_at ?? at, at, fp);
        if (from === prof.id) return { duplicate: false, applied: false, order_id: o.id, profile: profileView(prof.id), message: `Профиль ${prof.id} уже действует.` };
        db.prepare(`UPDATE services SET profile_id = ?, updated_at = ? WHERE id = ?`).run(prof.id, at, svc!.id);
        const fromP = q.profile(from);
        logEvent(ctx, { action: 'service_profile_changed', order_id: o.id, ont_serial: port.ont_serial, port_id: port.id, source: norm.source,
          summary: `Профиль ${o.id}: ${fromP?.name ?? '—'} → ${prof.name}. Команда на BNG по линии ${lineIdOf(port)} (симуляция). Физическая привязка не менялась.`,
          data: { from, to: prof.id, down_mbps: prof.down_mbps, line_id: lineIdOf(port), event_id: norm.event_id },
          entity: { service: { id: svc!.id, serviceCharacteristic: [{ name: 'bandwidthProfile', value: prof.id }, { name: 'downstreamMbps', value: prof.down_mbps }] } } });
        return { duplicate: false, applied: true, order_id: o.id, service_id: svc!.id, profile_from: profileView(from), profile: profileView(prof.id), line_id: lineIdOf(port),
          message: `Скорость переключена: ${fromP?.name ?? '—'} → ${prof.name}. Выезд не требуется.` };
      }

      db.prepare(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint) VALUES(?,?,?,?,?,?,?,?)`)
        .run(norm.event_id, o.id, norm.type, null, norm.source, norm.occurred_at ?? at, at, fp);
      const block = norm.type === 'commercial_block';
      db.prepare(`UPDATE services SET commercial_block = ?, commercial_block_at = ? WHERE id = ?`).run(block ? 1 : 0, block ? at : null, svc!.id);
      logEvent(ctx, { action: block ? 'commercial_block' : 'commercial_unblock', order_id: o.id, ont_serial: port.ont_serial, port_id: port.id, source: norm.source,
        summary: block ? `Коммерческая блокировка ${o.id} (из биллинга). Порт ${port.number} и ONT ${port.ont_serial} остаются закреплены.`
          : `Блокировка ${o.id} снята (оплата поступила). Физическая привязка не менялась.`, data: { event_id: norm.event_id },
        entity: { service: { id: svc!.id, state: 'active', operatingStatus: block ? 'limited' : 'running' } } });
      queueTmf('serviceInventory', 'ServiceOperatingStatusChangeEvent', 'service', tmfService(svc!.id), at);
      return { duplicate: false, applied: true, order_id: o.id, commercial_block: block, port_id: port.id, port_state_label: LABEL_RU.port.occupied,
        ont_serial: port.ont_serial, terminal_status_label: LABEL_RU.terminal.installed };
    });
  }

  /** Абонент задал свою сеть Wi-Fi в приложении: биллинг передаёт имя и пароль, ACS (TR-069 SetParameterValues) применяет их на ONT.
   *  Пароль не хранится ни в базе, ни в журнале, ни в событиях — только факт и время. ONT не на связи — ошибка, а не «успех». */
  function wifiConfig(ctx: Ctx, ev: { event_id: string; order_id: string; ssid?: string | null; password?: string | null; source?: string | null }) {
    return tx(db, () => {
      const ssid = String(ev.ssid ?? '').trim(), pw = String(ev.password ?? '');
      if (!ssid || ssid.length > 32) fail('VALIDATION_ERROR', 'Имя сети Wi-Fi: от 1 до 32 символов.', { ssid });
      if (pw.length < 8 || pw.length > 63) fail('VALIDATION_ERROR', 'Пароль Wi-Fi: от 8 до 63 символов.');
      const fp = fingerprint({ event_id: ev.event_id, order_id: up(ev.order_id), type: 'wifi_config', ssid, pw: createHash('sha256').update(pw).digest('hex') });
      const dup = db.prepare('SELECT fingerprint FROM service_events WHERE event_id = ?').get(ev.event_id) as { fingerprint: string } | undefined;
      if (dup) {
        if (dup.fingerprint !== fp) fail('EVENT_CONFLICT', `Событие ${ev.event_id} уже получено с другими данными.`);
        return { duplicate: true, applied: true, event_id: ev.event_id, ssid, wifi_config_state: 'CUSTOMER', message: 'Повтор: настройки Wi-Fi уже применены.' };
      }
      const o = q.order(up(ev.order_id)) ?? fail('ORDER_NOT_FOUND', `Заказ ${ev.order_id} не найден.`, { order_id: ev.order_id });
      const svc0 = q.serviceOfOrder(o.id);
      if (o.status !== 'installed' || !svc0 || svc0.status === 'terminated' || !svc0.ont_serial) fail('NOT_INSTALLED', `По ${o.id} нет подключённого ONT — Wi-Fi настраивать негде.`, { order_id: o.id });
      const svc = svc0!;
      const port = q.portOfOrder(o.id);
      const incident = port ? activeIncidentsFor(port.box_id)[0] : undefined;
      const dev = db.prepare('SELECT online, note FROM device_mgmt WHERE serial = ?').get(svc.ont_serial) as { online: number; note: string | null } | undefined;
      if (incident || (dev && !dev.online)) fail('ONT_OFFLINE', `ONT ${svc.ont_serial} сейчас не на связи с ACS${incident ? ` (авария на ${incident.element_id})` : dev?.note ? ` (${dev.note})` : ''} — настройки не применены. Попробуйте, когда ONT выйдет на связь.`, { ont_serial: svc.ont_serial });
      const at = nowIso();
      db.prepare(`INSERT INTO service_events(event_id, order_id, type, profile_id, source, occurred_at, received_at, fingerprint) VALUES(?,?,?,?,?,?,?,?)`)
        .run(ev.event_id, o.id, 'wifi_config', null, ev.source ?? 'billing', at, at, fp);
      db.prepare(`UPDATE services SET wifi_config_state = 'CUSTOMER', updated_at = ? WHERE id = ?`).run(at, svc.id);
      logEvent(ctx, { action: 'wifi_configured', order_id: o.id, ont_serial: svc.ont_serial, port_id: port?.id ?? null, source: 'acs-simulator',
        summary: `Wi-Fi «${ssid}» применён на ONT ${svc.ont_serial} (TR-069 SetParameterValues, ACS подтвердил). Пароль не хранится.`,
        data: { rpc: 'SetParameterValues', ssid, event_id: ev.event_id, at },
        entity: { resource: { id: svc.ont_serial, '@type': 'PhysicalResource', resourceCharacteristic: [{ name: 'wifiConfigState', value: 'CUSTOMER' }, { name: 'wifiSsid', value: ssid }] } } });
      return { duplicate: false, applied: true, order_id: o.id, ont_serial: svc.ont_serial, ssid, wifi_config_state: 'CUSTOMER', confirmed_at: at, source: 'acs-simulator',
        message: `Wi-Fi «${ssid}» применён на ONT ${svc.ont_serial}. Устройства нужно подключить заново.` };
    });
  }

  /* ───────────── Стык с Биллингом строго по TM Forum ─────────────
   * Биллинг решает (ограничить за неуплату, снять, сменить скорость) → TMF641 v4.2.0 ServiceOrder (action = modify,
   * serviceCharacteristic accessMode = limited | full, speedProfile = BB-…). OSS применяет на линии и сообщает:
   *   TMF641 ServiceOrderStateChangeEvent (event.serviceOrder) и TMF638 v5.0.0 ServiceOperatingStatusChangeEvent /
   *   ServiceAttributeValueChangeEvent (event.service). Подписка — POST /hub {callback}, уведомление — POST {callback}/listener/<event>.
   * При неуплате услуга остаётся state = active, operatingStatus = limited (TMF638 v5; 1 Мбит/с и белый список на BNG). */

  const TMF_SO = '/tmf-api/serviceOrdering/v4';
  const TMF_SI = '/tmf-api/serviceInventory/v5';
  const SO_STATES = ['acknowledged', 'rejected', 'pending', 'held', 'inProgress', 'cancelled', 'completed', 'failed', 'partial', 'assessingCancellation', 'pendingCancellation'];
  type SoRow = { id: string; external_id: string | null; category: string | null; description: string | null; state: string; requester: string; body: string; items: string;
    error_message: string | null; order_date: string; start_date: string | null; completion_date: string | null };
  type SoItem = { id: string; action: string; state: string; service: { id: string; '@type'?: string; serviceCharacteristic?: Array<{ name: string; value: unknown; valueType?: string }> } };

  /** TMF638 v5.0.0: состояние услуги по учёту OSS. */
  function serviceStateOf(s: ServiceRow) {
    const state = s.status === 'active' ? 'active' : s.status === 'terminated' ? 'terminated' : 'reserved';   // до подтверждения теста — reserved (бриф OSS, разд. 10)
    const operatingStatus = s.status === 'active' ? (s.commercial_block ? 'limited' : 'running')
      : s.status === 'activation_failed' ? 'failed' : s.status === 'terminated' ? 'stopped' : 'pending';
    return { state, operatingStatus };
  }

  function tmfService(idRaw: string) {
    const id = up(idRaw);
    const s = db.prepare('SELECT * FROM services WHERE id = ?').get(id) as unknown as ServiceRow | undefined ?? fail('ELEMENT_NOT_FOUND', `Услуга ${idRaw} не найдена.`, { id: idRaw });
    const { state, operatingStatus } = serviceStateOf(s);
    const port = s.port_id ? q.port(s.port_id) : undefined;
    const ch = (name: string, value: string | number | null | undefined) => value == null ? [] : [{
      '@type': typeof value === 'number' ? 'IntegerCharacteristic' : 'StringCharacteristic', name, valueType: typeof value === 'number' ? 'integer' : 'string', value }];
    const rref = (rid: string | null | undefined) => rid ? [{ '@type': 'ResourceRef', id: rid, href: `/tmf-api/resourceInventoryManagement/v5/resource/${encodeURIComponent(rid)}`, '@referredType': 'PhysicalResource' }] : [];
    const placeId = s.unit_id ?? (s.order_id ? q.order(s.order_id)?.address_id : null) ?? null;
    return {
      id: s.id, href: `${TMF_SI}/service/${encodeURIComponent(s.id)}`, '@type': 'Service', name: 'Доступ в интернет GPON',
      state, operatingStatus, isServiceEnabled: state === 'active',
      ...(s.activated_at ? { startDate: s.activated_at } : {}),
      serviceCharacteristic: [...ch('accessMode', s.commercial_block ? 'limited' : 'full'), ...ch('speedProfile', s.profile_id), ...ch('wifiConfigState', s.wifi_config_state),
        ...ch('lineId', port ? lineIdOf(port) : null), ...ch('orderId', s.order_id)],
      supportingResource: [...rref(s.port_id), ...rref(s.ont_serial)],
      ...(placeId ? { place: [{ '@type': 'RelatedPlaceRefOrValue', role: 'installationAddress',
        place: { '@type': 'PlaceRef', id: placeId, href: `/tmf-api/geographicAddressManagement/v4/geographicAddress/${encodeURIComponent(placeId)}`, '@referredType': 'GeographicAddress' } }] } : {}),
      ...(s.order_id ? { externalIdentifier: [{ '@type': 'ExternalIdentifier', owner: 'DALACOM OSS', externalIdentifierType: 'serviceOrder', id: s.order_id }] } : {}),
    };
  }
  function listTmfServices(filter: { state?: string; operatingStatus?: string }) {
    const ids = (db.prepare('SELECT id FROM services ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
    return ids.map(tmfService).filter((x) => (!filter.state || x.state === filter.state) && (!filter.operatingStatus || x.operatingStatus === filter.operatingStatus));
  }

  /** Уведомление всем подписчикам API: в той же транзакции, доставка — ретранслятором (deliverTmf). */
  function queueTmf(api: 'serviceOrdering' | 'serviceInventory' | 'serviceProblemManagement', eventType: string, entityKey: 'serviceOrder' | 'service' | 'serviceProblem', entity: unknown, at: string) {
    const hubs = db.prepare('SELECT * FROM tmf_hubs WHERE api = ?').all(api) as Array<{ id: string; callback: string; query: string | null }>;
    for (const h of hubs) {
      if (h.query && !new URLSearchParams(h.query).getAll('eventType').every(Boolean)) continue;
      const wanted = h.query ? new URLSearchParams(h.query).get('eventType') : null;
      if (wanted && !wanted.split(',').includes(eventType)) continue;
      const payload = { '@type': eventType, eventId: `EVT-${randomUUID()}`, eventTime: at, eventType, domain: 'DALACOM.OSS',
        title: eventType, priority: 'normal', reportingSystem: { id: 'dalacom-tech-accounting', name: 'DALACOM OSS · техучёт' }, event: { [entityKey]: entity } };
      const listener = eventType.charAt(0).toLowerCase() + eventType.slice(1);
      db.prepare('INSERT INTO tmf_deliveries(hub_id, url, event_type, payload, next_try_at, created_at) VALUES(?,?,?,?,?,?)')
        .run(h.id, `${h.callback.replace(/\/+$/, '')}/listener/${listener}`, eventType, JSON.stringify(payload), at, at);
    }
  }

  function registerHub(api: 'serviceOrdering' | 'serviceInventory' | 'serviceProblemManagement', input: { callback?: unknown; query?: unknown }) {
    const callback = typeof input?.callback === 'string' ? input.callback.trim() : '';
    if (!/^https?:\/\/\S+$/.test(callback)) fail('VALIDATION_ERROR', 'callback обязателен: URL слушателя (http/https).', { callback: input?.callback ?? null });
    return tx(db, () => {
      const existing = db.prepare('SELECT * FROM tmf_hubs WHERE api = ? AND callback = ? AND coalesce(query, \'\') = ?').get(api, callback, typeof input.query === 'string' ? input.query : '') as { id: string } | undefined;
      const id = existing?.id ?? `HUB-${randomUUID().slice(0, 8)}`;
      if (!existing) db.prepare('INSERT INTO tmf_hubs VALUES(?,?,?,?,?)').run(id, api, callback, typeof input.query === 'string' ? input.query : null, nowIso());
      return { id, callback, ...(typeof input.query === 'string' ? { query: input.query } : {}) };
    });
  }
  function deleteHub(api: string, id: string) {
    return tx(db, () => {
      const r = db.prepare('DELETE FROM tmf_hubs WHERE id = ? AND api = ?').run(id, api);
      if (!r.changes) fail('ELEMENT_NOT_FOUND', `Подписка ${id} не найдена.`, { id });
      return { deleted: id };
    });
  }

  function tmfServiceOrder(r: SoRow) {
    const items = JSON.parse(r.items) as SoItem[];
    return {
      id: r.id, href: `${TMF_SO}/serviceOrder/${r.id}`, '@type': 'ServiceOrder',
      ...(r.external_id ? { externalId: r.external_id } : {}), ...(r.category ? { category: r.category } : {}), ...(r.description ? { description: r.description } : {}),
      state: r.state, orderDate: r.order_date, ...(r.start_date ? { startDate: r.start_date } : {}), ...(r.completion_date ? { completionDate: r.completion_date } : {}),
      serviceOrderItem: items.map((i) => ({ '@type': 'ServiceOrderItem', id: i.id, action: i.action, state: i.state,
        service: { ...i.service, href: `${TMF_SI}/service/${encodeURIComponent(i.service.id)}` } })),
      ...(r.error_message ? { errorMessage: JSON.parse(r.error_message) } : {}),
    };
  }
  const soRow = (id: string) => db.prepare('SELECT * FROM service_orders WHERE id = ?').get(id) as unknown as SoRow | undefined;
  function getServiceOrder(id: string) { return tmfServiceOrder(soRow(id) ?? fail('ORDER_NOT_FOUND', `Заказ ${id} не найден.`, { id })); }
  function listServiceOrders(filter: { externalId?: string; state?: string }) {
    const rows = db.prepare('SELECT * FROM service_orders ORDER BY order_date DESC LIMIT 200').all() as unknown as SoRow[];
    return rows.filter((r) => (!filter.externalId || r.external_id === filter.externalId) && (!filter.state || r.state === filter.state)).map(tmfServiceOrder);
  }

  /** TMF641 POST /serviceOrder: проверка по ServiceOrder_Create (serviceOrderItem обязателен; у пункта обязательны id, action, service). */
  function createServiceOrder(ctx: Ctx, body: any) {
    if (!body || typeof body !== 'object') fail('VALIDATION_ERROR', 'Тело запроса — ServiceOrder_Create (JSON).');
    if (!Array.isArray(body.serviceOrderItem) || !body.serviceOrderItem.length) fail('VALIDATION_ERROR', 'serviceOrderItem обязателен (TMF641 ServiceOrder_Create).');
    const items: SoItem[] = body.serviceOrderItem.map((it: any, n: number) => {
      if (!it || it.id == null || !it.action || !it.service) fail('VALIDATION_ERROR', `serviceOrderItem[${n}]: обязательны id, action, service (TMF641 ServiceOrderItem).`, { index: n });
      if (!['add', 'modify', 'delete', 'noChange', 'other'].includes(it.action)) fail('VALIDATION_ERROR', `serviceOrderItem[${n}].action: add | modify | delete | noChange | other.`, { action: it.action });
      if (!it.service.id) fail('VALIDATION_ERROR', `serviceOrderItem[${n}].service.id обязателен для action = ${it.action}.`, { index: n });
      for (const c of it.service.serviceCharacteristic ?? []) if (!c || !c.name || !('value' in c)) fail('VALIDATION_ERROR', `serviceOrderItem[${n}]: у Characteristic обязательны name и value.`, { index: n });
      return { id: String(it.id), action: it.action, state: 'acknowledged', service: { id: up(String(it.service.id)), '@type': it.service['@type'] ?? 'Service',
        ...(it.service.serviceCharacteristic ? { serviceCharacteristic: it.service.serviceCharacteristic.map((c: any) => ({ name: c.name, valueType: c.valueType ?? typeof c.value, value: c.value })) } : {}) } };
    });
    return tx(db, () => {
      const ext = body.externalId != null ? String(body.externalId) : null;
      if (ext) {
        const dup = db.prepare('SELECT * FROM service_orders WHERE external_id = ?').get(ext) as unknown as SoRow | undefined;
        if (dup) {
          const same = JSON.stringify(JSON.parse(dup.items).map((i: SoItem) => ({ ...i, state: undefined }))) === JSON.stringify(items.map((i) => ({ ...i, state: undefined })));
          if (!same) fail('EVENT_CONFLICT', `Заказ с externalId ${ext} уже получен с другими данными (${dup.id}).`, { externalId: ext, id: dup.id });
          return { created: false, order: tmfServiceOrder(dup) };
        }
      }
      const n = ((db.prepare(`SELECT count(*) n FROM service_orders`).get() as { n: number }).n ?? 0) + 1;
      const id = `SO-${String(n).padStart(6, '0')}`;
      const at = nowIso();
      db.prepare(`INSERT INTO service_orders(id, external_id, category, description, state, requester, body, items, order_date) VALUES(?,?,?,?, 'acknowledged', ?,?,?,?)`)
        .run(id, ext, body.category ?? null, body.description ?? null, ctx.actor ?? 'unknown', JSON.stringify(body), JSON.stringify(items), at);
      const order = tmfServiceOrder(soRow(id)!);
      queueTmf('serviceOrdering', 'ServiceOrderCreateEvent', 'serviceOrder', order, at);
      logEvent(ctx, { action: 'service_order_received', summary: `${id}: заказ на изменение услуги от ${ctx.actor ?? 'системы'} (${items.map((i) => `${i.action} ${i.service.id}`).join(', ')}).`, data: { id, externalId: ext } });
      return { created: true, order };
    });
  }

  /** Применение одного пункта к учёту услуги: accessMode (limited | full) и speedProfile. Ошибка — исключение DomainError. */
  function applyItem(ctx: Ctx, so: SoRow, it: SoItem) {
    if (it.action !== 'modify' && it.action !== 'delete') fail('VALIDATION_ERROR', `Действие ${it.action} для услуги из биллинга не поддерживается: modify (ограничение, снятие, смена профиля) или delete (отключение).`);
    const s = db.prepare('SELECT * FROM services WHERE id = ?').get(it.service.id) as unknown as ServiceRow | undefined ?? fail('ELEMENT_NOT_FOUND', `Услуга ${it.service.id} не найдена в учёте OSS.`);
    if (it.action === 'delete') {
      // Отключение (S4): услуга абонента → terminated, линия — Welcome 1 Мбит/с; повтор по уже отключённой услуге ничего не меняет
      if (s.status === 'terminated') return;
      if (!s.order_id) fail('VALIDATION_ERROR', `Услуга ${s.id} — линия без абонента (Welcome 1 Мбит/с): отключать нечего.`);
      const r = String((it.service.serviceCharacteristic ?? []).find((c) => c.name === 'terminationReason')?.value ?? 'CUSTOMER_REQUEST').toUpperCase();
      if (!(TERMINATION_REASONS as readonly string[]).includes(r)) fail('VALIDATION_ERROR', `terminationReason: ${TERMINATION_REASONS.join(' | ')}.`);
      terminateLine(ctx, s, { reason: r as TerminationReason, source: 'billing', ref: so.external_id ?? so.id });
      return;
    }
    if (s.status !== 'active') fail('NOT_INSTALLED', `Услуга ${s.id} не активна (state ${serviceStateOf(s).state}): ограничение и смену профиля применить нельзя.`);
    const chars = it.service.serviceCharacteristic ?? [];
    const known = ['accessMode', 'speedProfile'];
    const unknown = chars.filter((c) => !known.includes(c.name)).map((c) => c.name);
    if (unknown.length) fail('VALIDATION_ERROR', `Характеристики не поддерживаются: ${unknown.join(', ')}. Поддерживаются: accessMode, speedProfile.`);
    if (!chars.length) fail('VALIDATION_ERROR', 'Нет serviceCharacteristic: укажите accessMode (limited | full) или speedProfile.');
    const before = serviceStateOf(s);
    const at = nowIso();
    for (const c of chars) {
      if (c.name === 'accessMode') {
        if (c.value !== 'limited' && c.value !== 'full') fail('VALIDATION_ERROR', 'accessMode: limited | full.');
        const block = c.value === 'limited' ? 1 : 0;
        if (s.commercial_block !== block) {
          db.prepare('UPDATE services SET commercial_block = ?, commercial_block_at = ?, updated_at = ? WHERE id = ?').run(block, block ? at : null, at, s.id);
          const port = s.port_id ? q.port(s.port_id) : undefined;
          logEvent(ctx, { action: block ? 'commercial_block' : 'commercial_unblock', order_id: s.order_id, ont_serial: s.ont_serial, port_id: s.port_id, source: 'billing',
            summary: block ? `Ограничение за неуплату по ${so.id}: ${s.id} — 1 Мбит/с и белый список на BNG по линии ${port ? lineIdOf(port) : '—'} (симуляция). Порт и ONT остаются закреплены.`
              : `Ограничение снято по ${so.id}: ${s.id} — тарифный профиль ${s.profile_id ?? '—'} восстановлен (симуляция BNG).`,
            data: { serviceOrder: so.id, externalId: so.external_id }, entity: { service: { id: s.id, state: 'active', operatingStatus: block ? 'limited' : 'running' } } });
        }
      } else {
        const prof = q.profile(up(String(c.value))) ?? fail('VALIDATION_ERROR', `Профиль ${String(c.value)} не найден в каталоге.`);
        const t = s.ont_serial ? q.terminal(s.ont_serial) : undefined;
        const spec = q.spec(t?.spec_id ?? null);
        const max = spec ? Number(JSON.parse(spec.attrs).max_speed_mbps ?? 0) : 0;
        if (max && prof.down_mbps > max) fail('PROFILE_EXCEEDS_ONT', `Профиль ${prof.id} (${prof.down_mbps} Мбит/с) выше возможностей ONT ${t!.serial} (до ${max} Мбит/с).`);
        if (s.profile_id !== prof.id) {
          db.prepare('UPDATE services SET profile_id = ?, updated_at = ? WHERE id = ?').run(prof.id, at, s.id);
          logEvent(ctx, { action: 'service_profile_changed', order_id: s.order_id, ont_serial: s.ont_serial, port_id: s.port_id, source: 'billing',
            summary: `Профиль ${s.id} по ${so.id}: ${s.profile_id ?? '—'} → ${prof.id} (симуляция BNG).`, data: { serviceOrder: so.id, from: s.profile_id, to: prof.id },
            entity: { service: { id: s.id, serviceCharacteristic: [{ name: 'speedProfile', value: prof.id }] } } });
        }
      }
    }
    const after = db.prepare('SELECT * FROM services WHERE id = ?').get(s.id) as unknown as ServiceRow;
    const svcNow = tmfService(s.id);
    if (serviceStateOf(after).operatingStatus !== before.operatingStatus) queueTmf('serviceInventory', 'ServiceOperatingStatusChangeEvent', 'service', svcNow, at);
    if (after.profile_id !== s.profile_id || after.commercial_block !== s.commercial_block) queueTmf('serviceInventory', 'ServiceAttributeValueChangeEvent', 'service', svcNow, at);
  }

  /** Обработка принятых заказов: acknowledged → inProgress → completed | failed | partial (TMF641 ServiceOrderStateType). */
  function processServiceOrders(limit = 20) {
    const ids = (db.prepare(`SELECT id FROM service_orders WHERE state = 'acknowledged' ORDER BY order_date LIMIT ?`).all(limit) as Array<{ id: string }>).map((r) => r.id);
    for (const id of ids) {
      const ctx: Ctx = { channel: 'integration', tool: 'TMF641 serviceOrder', actor: 'system:oss-order-processor' };
      tx(db, () => {
        const so = soRow(id)!; if (so.state !== 'acknowledged') return;
        const at = nowIso();
        db.prepare(`UPDATE service_orders SET state = 'inProgress', start_date = ? WHERE id = ?`).run(at, id);
        queueTmf('serviceOrdering', 'ServiceOrderStateChangeEvent', 'serviceOrder', tmfServiceOrder(soRow(id)!), at);
      });
      const so = soRow(id)!;
      const items = JSON.parse(so.items) as SoItem[];
      const errors: Array<Record<string, unknown>> = [];
      for (const it of items) {
        try { tx(db, () => applyItem(ctx, so, it)); it.state = 'completed'; }
        catch (e) {
          it.state = 'failed';
          errors.push({ '@type': 'ServiceOrderErrorMessage', code: e instanceof DomainError ? e.code : 'INTERNAL', reason: e instanceof DomainError ? e.code : 'internal error',
            message: e instanceof Error ? e.message : String(e), status: 'failed', timestamp: nowIso(), serviceOrderItem: [{ itemId: it.id, serviceOrderId: id }] });
        }
      }
      tx(db, () => {
        const at = nowIso();
        const done = items.filter((i) => i.state === 'completed').length;
        const state = done === items.length ? 'completed' : done === 0 ? 'failed' : 'partial';
        db.prepare('UPDATE service_orders SET state = ?, items = ?, error_message = ?, completion_date = ? WHERE id = ?')
          .run(state, JSON.stringify(items), errors.length ? JSON.stringify(errors) : null, at, id);
        queueTmf('serviceOrdering', 'ServiceOrderStateChangeEvent', 'serviceOrder', tmfServiceOrder(soRow(id)!), at);
        logEvent(ctx, { action: 'service_order_' + state, summary: `${id}: ${state === 'completed' ? 'выполнен' : state === 'failed' ? 'не выполнен' : 'выполнен частично'}${errors.length ? ` — ${errors.map((x) => x.message).join('; ')}` : ''}.`, data: { id } });
      });
    }
    return ids.length;
  }

  /** Ретранслятор уведомлений слушателям (повторы с паузой; после 8 попыток — failed). Вызывается сервером по таймеру. */
  async function deliverTmf(limit = 20, tokenFor?: (url: string) => string | undefined) {
    const rows = db.prepare(`SELECT * FROM tmf_deliveries WHERE status = 'pending' AND next_try_at <= ? ORDER BY id LIMIT ?`).all(nowIso(), limit) as Array<{ id: number; url: string; payload: string; attempts: number }>;
    let ok = 0;
    for (const r of rows) {
      let err: string | null = null;
      try {
        const token = tokenFor?.(r.url);
        const res = await fetch(r.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: r.payload, signal: AbortSignal.timeout(5000) });
        if (!res.ok) err = `HTTP ${res.status}`;
        // 4xx (кроме 429) — слушатель не принимает это событие: повтор не поможет
        if (!res.ok && res.status >= 400 && res.status < 500 && res.status !== 429) {
          db.prepare(`UPDATE tmf_deliveries SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?`).run(err, r.id); continue;
        }
      } catch (e) { err = e instanceof Error ? e.message : String(e); }
      const at = nowIso();
      if (!err) { db.prepare(`UPDATE tmf_deliveries SET status = 'delivered', attempts = attempts + 1, delivered_at = ?, last_error = NULL WHERE id = ?`).run(at, r.id); ok++; }
      else {
        const attempts = r.attempts + 1;
        const next = new Date(Date.now() + Math.min(60_000, 2 ** attempts * 1000)).toISOString();
        db.prepare(`UPDATE tmf_deliveries SET status = ?, attempts = ?, next_try_at = ?, last_error = ? WHERE id = ?`).run(attempts >= 8 ? 'failed' : 'pending', attempts, next, err, r.id);
      }
    }
    return ok;
  }
  function tmfDeliveryStats() {
    return { hubs: db.prepare('SELECT * FROM tmf_hubs ORDER BY created_at').all(),
      deliveries: db.prepare(`SELECT status, count(*) n FROM tmf_deliveries GROUP BY status`).all(),
      recent: db.prepare(`SELECT id, url, event_type, status, attempts, last_error, created_at, delivered_at FROM tmf_deliveries ORDER BY id DESC LIMIT 20`).all() };
  }

  /* ───────────── Шина событий: ретранслятор outbox и чтение топиков ───────────── */

  /** Переносит опубликованные события из outbox в топики (offset — как в Kafka). Идемпотентно по event_id. */
  function publishOutbox(limit = 200) {
    const pending = db.prepare(`SELECT 1 FROM outbox WHERE status = 'pending' LIMIT 1`).get();
    if (!pending) return 0;
    return tx(db, () => {
      const rows = db.prepare(`SELECT * FROM outbox WHERE status = 'pending' ORDER BY id LIMIT ?`).all(limit) as Array<{ id: number; event_id: string; event_type: string; topic: string; msg_key: string | null; payload: string }>;
      const at = nowIso();
      for (const r of rows) {
        const next = ((db.prepare('SELECT max(offset) m FROM bus_messages WHERE topic = ?').get(r.topic) as { m: number | null }).m ?? 0) + 1;
        db.prepare(`INSERT OR IGNORE INTO bus_messages(topic, offset, event_id, event_type, msg_key, payload, published_at) VALUES(?,?,?,?,?,?,?)`)
          .run(r.topic, next, r.event_id, r.event_type, r.msg_key, r.payload, at);
        db.prepare(`UPDATE outbox SET status = 'published', attempts = attempts + 1, published_at = ? WHERE id = ?`).run(at, r.id);
      }
      return rows.length;
    });
  }

  /** Чтение топика подписчиком (pull, как Kafka consumer). С group_id и commit=true фиксирует offset группы. */
  function getEventFeed(input: { topic?: string; from_offset?: number; limit?: number; group_id?: string; commit?: boolean }) {
    const topics = Object.values(TOPICS) as string[];
    if (input.topic && !topics.includes(input.topic)) fail('VALIDATION_ERROR', `Топик ${input.topic} не найден. Доступны: ${topics.join(', ')}.`, { topic: input.topic });
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 200);
    let from = input.from_offset ?? 0;
    if (input.group_id && input.topic && input.from_offset == null) {
      from = ((db.prepare('SELECT committed FROM bus_consumers WHERE group_id = ? AND topic = ?').get(input.group_id, input.topic) as { committed: number } | undefined)?.committed ?? 0);
    }
    const rows = (input.topic
      ? db.prepare('SELECT * FROM bus_messages WHERE topic = ? AND offset > ? ORDER BY offset LIMIT ?').all(input.topic, from, limit)
      : db.prepare('SELECT * FROM bus_messages ORDER BY published_at DESC, offset DESC LIMIT ?').all(limit)) as Array<{ topic: string; offset: number; event_id: string; event_type: string; msg_key: string; payload: string; published_at: string }>;
    const messages = rows.map((r) => ({ topic: r.topic, offset: r.offset, key: r.msg_key, event_type: r.event_type, published_at: r.published_at, event: JSON.parse(r.payload) }));
    let committed: number | null = null;
    if (input.group_id && input.topic && input.commit && messages.length) {
      committed = messages.at(-1)!.offset;
      tx(db, () => db.prepare(`INSERT INTO bus_consumers(group_id, topic, committed, updated_at) VALUES(?,?,?,?)
        ON CONFLICT(group_id, topic) DO UPDATE SET committed = max(committed, excluded.committed), updated_at = excluded.updated_at`).run(input.group_id!, input.topic!, committed, nowIso()));
    }
    return { topic: input.topic ?? null, from_offset: from, count: messages.length, committed, messages };
  }

  function busStats() {
    const topics = (Object.values(TOPICS) as string[]).map((t) => {
      const r = db.prepare('SELECT count(*) n, max(offset) last FROM bus_messages WHERE topic = ?').get(t) as { n: number; last: number | null };
      return { topic: t, messages: r.n, last_offset: r.last ?? 0 };
    });
    const last = new Map(topics.map((t) => [t.topic, t.last_offset]));
    const consumers = (db.prepare('SELECT * FROM bus_consumers ORDER BY group_id, topic').all() as Array<{ group_id: string; topic: string; committed: number; updated_at: string }>)
      .map((c) => ({ group_id: c.group_id, topic: c.topic, committed: c.committed, lag: Math.max(0, (last.get(c.topic) ?? 0) - c.committed), updated_at: c.updated_at }));
    const outbox = db.prepare(`SELECT sum(status = 'pending') pending, sum(status = 'published') published, sum(status = 'failed') failed FROM outbox`).get() as { pending: number | null; published: number | null; failed: number | null };
    const recent = (db.prepare('SELECT * FROM bus_messages ORDER BY published_at DESC, rowid DESC LIMIT 40').all() as Array<{ topic: string; offset: number; event_type: string; msg_key: string; payload: string; published_at: string }>)
      .map((r) => ({ topic: r.topic, offset: r.offset, key: r.msg_key, event_type: r.event_type, published_at: r.published_at, event: JSON.parse(r.payload) }));
    return { topics, consumers, outbox: { pending: outbox.pending ?? 0, published: outbox.published ?? 0, failed: outbox.failed ?? 0 }, recent };
  }

  /* ───────────── Каталог (TMF634) ───────────── */

  function getCatalog() {
    const specs = (db.prepare('SELECT * FROM resource_specs ORDER BY category, id').all() as Array<{ id: string; category: string; name: string; version: number; port_count: number | null; attrs: string }>)
      .map((s) => ({ ...s, attrs: JSON.parse(s.attrs),
        instances: s.category === 'box' ? (db.prepare('SELECT count(*) n FROM boxes WHERE spec_id = ?').get(s.id) as { n: number }).n
          : s.category === 'splitter' ? (db.prepare('SELECT count(*) n FROM splitters WHERE spec_id = ?').get(s.id) as { n: number }).n
            : (db.prepare('SELECT count(*) n FROM terminals WHERE spec_id = ?').get(s.id) as { n: number }).n }));
    const profiles = db.prepare('SELECT * FROM service_profiles ORDER BY down_mbps').all();
    return { resource_specifications: specs, service_profiles: profiles };
  }

  /* ───────────── TMF-представления для внешних систем (REST) ─────────────
   * Строго по схемам TM Forum Open API:
   *   TMF639 Resource Inventory v5.0.0, TMF673 Geographic Address v4.0.1, TMF675 Geographic Location v4.0.0.
   * Только поля из схем. Party (TMF632) модуль не ведёт: relatedParty заполняется, только когда есть id из Party Management.
   */

  const TMF_ROOT = '/tmf-api';
  const HREF = {
    resource: (id: string) => `${TMF_ROOT}/resourceInventoryManagement/v5/resource/${encodeURIComponent(id)}`,
    spec: (id: string) => `${TMF_ROOT}/resourceCatalog/v5/resourceSpecification/${encodeURIComponent(id)}`,
    address: (id: string) => `${TMF_ROOT}/geographicAddressManagement/v4/geographicAddress/${encodeURIComponent(id)}`,
    location: (id: string) => `${TMF_ROOT}/geographicLocation/v4/geographicLocation/${encodeURIComponent(id)}`,
  };
  /** Characteristic (TMF639 v5): @type по типу значения — StringCharacteristic, IntegerCharacteristic … */
  const tmfChars = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v != null).map(([name, value]) => ({
    '@type': typeof value === 'boolean' ? 'BooleanCharacteristic'
      : typeof value === 'number' ? (Number.isInteger(value) ? 'IntegerCharacteristic' : 'NumberCharacteristic')
        : Array.isArray(value) ? (value.every((x) => typeof x === 'string') ? 'StringArrayCharacteristic' : 'ObjectArrayCharacteristic')
          : typeof value === 'object' ? 'ObjectCharacteristic' : 'StringCharacteristic',
    name, value,
  }));
  /** ResourceRelationship → ResourceRef */
  const tmfRel = (relationshipType: string, id: string | null | undefined) => id
    ? [{ '@type': 'ResourceRelationship', relationshipType, resource: { '@type': 'ResourceRef', id, href: HREF.resource(id), '@referredType': 'PhysicalResource' } }] : [];
  const tmfSpec = (id: string | null | undefined) => id ? { '@type': 'ResourceSpecificationRef', id, href: HREF.spec(id), '@referredType': 'ResourceSpecification' } : undefined;
  /** RelatedPlaceRef → PlaceRef (GeographicAddress TMF673 / GeographicLocation TMF675 / GeographicSite TMF674) */
  const tmfPlace = (role: string, id: string | null | undefined, referred: 'GeographicAddress' | 'GeographicLocation' | 'GeographicSite') => id
    ? [{ '@type': 'RelatedPlaceRef', role, place: { '@type': 'PlaceRef', id,
      ...(referred === 'GeographicAddress' ? { href: HREF.address(id) } : referred === 'GeographicLocation' ? { href: HREF.location(id) } : {}), '@referredType': referred } }] : [];
  const geoLocId = (id: string) => `GEO-${id}`;
  const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))) as T;
  const physical = (id: string, name: string, rest: Record<string, unknown>) =>
    clean({ id, href: HREF.resource(id), '@type': 'PhysicalResource', name, ...rest });

  /* TMF673 v4.0.1 GeographicAddress */
  function tmfGeographicAddress(idOrRka: string) {
    const l = q.loc(up(idOrRka)) ?? q.locByRka(idOrRka) ?? fail('ADDRESS_NOT_FOUND', `Адрес ${idOrRka} не найден.`, { id: idOrRka });
    const path = pathOf(l.id);
    const by = (lv: string) => path.find((p) => p.level === lv);
    const building = by('building');
    const sub = [
      ...(by('entrance') ? [{ '@type': 'GeographicSubAddress', subUnitType: 'ENTRANCE', subUnitNumber: by('entrance')!.number }] : []),
      ...(by('unit') ? [clean({ '@type': 'GeographicSubAddress', subUnitType: 'FLAT', subUnitNumber: by('unit')!.number ?? undefined,
        levelNumber: by('unit')!.floor != null ? String(by('unit')!.floor) : undefined })] : []),
    ];
    return clean({
      id: l.id, href: HREF.address(l.id), '@type': 'GeographicAddress', name: l.full_name,
      country: 'Казахстан', stateOrProvince: by('region')?.name, city: by('locality')?.name, streetName: by('street')?.name,
      streetNr: building?.number ?? undefined, geographicSubAddress: sub,
      geographicLocation: l.lat != null ? { '@type': 'GeoJsonPoint', id: geoLocId(l.id), href: HREF.location(geoLocId(l.id)), '@referredType': 'GeographicLocation' } : undefined,
    });
  }

  /* TMF675 v4.0.0 GeographicLocation: точка (GeoJsonPoint) или линия кабеля (GeoJsonLineString) */
  function tmfGeographicLocation(idRaw: string) {
    const id = String(idRaw);
    const objId = id.startsWith('GEO-') ? id.slice(4) : fail('ELEMENT_NOT_FOUND', `Геоточка ${idRaw} не найдена.`, { id: idRaw });
    const point = (lon: number, lat: number) => ({ id, href: HREF.location(id), '@type': 'GeoJsonPoint', geoJson: { type: 'Point', coordinates: [lon, lat] } });
    const loc = q.loc(objId);
    if (loc?.lat != null) return point(loc.lon!, loc.lat);
    for (const type of ['box', 'olt', 'switch']) { const g = geoOf(type, objId); if (g) return point(g.lon, g.lat); }
    const st = db.prepare('SELECT lat, lon FROM structures WHERE id = ?').get(objId) as { lat: number | null; lon: number | null } | undefined;
    if (st?.lat != null) return point(st.lon!, st.lat);
    const seg = db.prepare('SELECT geometry FROM cable_segments WHERE id = ?').get(objId) as { geometry: string } | undefined;
    if (seg) return { id, href: HREF.location(id), '@type': 'GeoJsonLineString', geoJson: { type: 'LineString', coordinates: JSON.parse(seg.geometry) } };
    return fail('ELEMENT_NOT_FOUND', `Геоточка ${idRaw} не найдена.`, { id: idRaw });
  }
  const hasGeo = (objId: string) => { try { tmfGeographicLocation(geoLocId(objId)); return true; } catch { return false; } };
  const geoPlace = (objId: string) => hasGeo(objId) ? tmfPlace('location', geoLocId(objId), 'GeographicLocation') : [];

  /* TMF639 v5.0.0 Resource: ONT/роутер, порт ОРК и сетевые элементы */
  function tmfResource(idRaw: string) {
    const id = up(idRaw);
    const t = q.terminal(id);
    if (t) {
      return physical(t.serial, t.model, {
        serialNumber: t.serial, resourceSpecification: tmfSpec(t.spec_id),
        // 14.12: состояния — стандартные поля TMF639 v5 (tmfStatesOf); измерения DALACOM (состояние при поступлении, работоспособность,
        // использование, местонахождение) — характеристиками ресурса (расширение, docs/Расширения-DALACOM-УТО.md)
        ...tmfStatesOf(t),
        resourceCharacteristic: tmfChars({ kind: t.kind, inventoryStatus: t.status, ownership: t.ownership, ...(() => { const d = dimensionsOf(t);
          return { ...(d.condition.code ? { condition: d.condition.code } : {}), health: d.health.code, usage: d.usage.code, locationKind: d.location.kind }; })() }),
        place: t.unit_id ? tmfPlace('installationAddress', t.unit_id, 'GeographicAddress') : tmfPlace('storage', t.warehouse_id, 'GeographicSite'),
        resourceRelationship: tmfRel('connectsTo', t.port_id),
      });
    }
    const p = q.port(id);
    if (p) {
      const box = q.box(p.box_id)!;
      return physical(p.id, `${box.name}, порт ${p.number}`, {
        resourceSpecification: tmfSpec(box.spec_id),
        administrativeState: p.splitter_output == null ? 'locked' : 'unlocked',
        operationalState: p.condition === 'ok' ? 'enabled' : 'disabled',
        usageState: p.state === 'occupied' ? 'active' : 'idle',
        allocationStatus: p.state === 'reserved' ? 'reserved' : undefined,
        resourceCharacteristic: tmfChars({ portNumber: p.number, splitterOutput: p.splitter_output, lineId: lineIdOf(p), reservedUntil: p.reserved_until }),
        resourceRelationship: [...tmfRel('isContainedIn', box.id), ...tmfRel('connectsTo', p.ont_serial)],
        place: tmfPlace('installationAddress', p.unit_id ?? box.location_id, 'GeographicAddress'),
      });
    }
    return tmfNetworkResource(id) ?? fail('PORT_NOT_FOUND', `Ресурс ${idRaw} не найден.`, { id: idRaw });
  }

  /** OLT, PON-порт, коммутатор, сплиттер, ОРК, опора, колодец, муфта, узел связи, участок кабеля. */
  function tmfNetworkResource(id: string) {
    const olt = db.prepare('SELECT * FROM olts WHERE id = ?').get(id) as { id: string; name: string; site: string | null; pon_capacity: number } | undefined;
    if (olt) {
      return physical(id, olt.name, {
        resourceCharacteristic: tmfChars({ site: olt.site, ponCapacity: olt.pon_capacity }),
        resourceRelationship: (db.prepare('SELECT id FROM olt_ports WHERE olt_id = ?').all(id) as Array<{ id: string }>).flatMap((p) => tmfRel('contains', p.id)),
        place: geoPlace(id),
      });
    }
    const op = db.prepare('SELECT * FROM olt_ports WHERE id = ?').get(id) as { id: string; olt_id: string; name: string; slot: number; number: number } | undefined;
    if (op) {
      return physical(id, op.name, {
        resourceCharacteristic: tmfChars({ slot: op.slot, portNumber: op.number }),
        resourceRelationship: [...tmfRel('isContainedIn', op.olt_id),
          ...(db.prepare('SELECT id FROM splitters WHERE olt_port_id = ? AND parent_splitter_id IS NULL').all(id) as Array<{ id: string }>).flatMap((s) => tmfRel('feeds', s.id))],
      });
    }
    const sw = db.prepare('SELECT * FROM switches WHERE id = ?').get(id) as { id: string; name: string; spec_id: string | null; model: string; serial: string; port_count: number; site: string | null; status: string } | undefined;
    if (sw) {
      const ports = db.prepare('SELECT * FROM switch_ports WHERE switch_id = ? ORDER BY number').all(id) as Array<{ number: number; state: string; connected_to: string | null }>;
      return physical(id, sw.name, {
        serialNumber: sw.serial, resourceSpecification: tmfSpec(sw.spec_id),
        lifecycleState: sw.status === 'installed' ? 'installed' : undefined,
        operationalState: sw.status === 'faulty' ? 'disabled' : 'enabled',
        resourceCharacteristic: tmfChars({ model: sw.model, site: sw.site, portCount: sw.port_count, portsOccupied: ports.filter((p) => p.state === 'occupied').length,
          connections: ports.filter((p) => p.connected_to).map((p) => ({ port: p.number, connectedTo: p.connected_to })) }),
        place: geoPlace(id),
      });
    }
    const spl = db.prepare('SELECT * FROM splitters WHERE id = ?').get(id) as { id: string; name: string; ratio: string; outputs: number; olt_port_id: string; spec_id: string | null;
      parent_splitter_id: string | null; parent_output: number | null; location: string | null; closure_id: string | null } | undefined;
    if (spl) {
      const children = db.prepare('SELECT id FROM splitters WHERE parent_splitter_id = ? ORDER BY parent_output').all(id) as Array<{ id: string }>;
      const box = db.prepare('SELECT id FROM boxes WHERE splitter_id = ?').get(id) as { id: string } | undefined;
      return physical(id, spl.name, {
        resourceSpecification: tmfSpec(spl.spec_id),
        // Коэффициент деления 1-го каскада на схеме Маншука не указан — характеристика не заполняется
        resourceCharacteristic: tmfChars({ ratio: spl.ratio || null, outputs: spl.ratio ? spl.outputs : null, cascade: spl.parent_splitter_id ? 2 : 1, parentOutput: spl.parent_output, location: spl.location }),
        resourceRelationship: [...(spl.parent_splitter_id ? tmfRel('isFedBy', spl.parent_splitter_id) : tmfRel('isFedBy', spl.olt_port_id)),
          ...children.flatMap((c) => tmfRel('feeds', c.id)), ...tmfRel('isContainedIn', spl.closure_id ?? box?.id)],
      });
    }
    const bx = q.box(id);
    if (bx) {
      const c = boxCounts(q.ports(id));
      return physical(id, bx.name, {
        resourceSpecification: tmfSpec(bx.spec_id),
        resourceCharacteristic: tmfChars({ capacity: bx.capacity, portsLit: c.lit, portsAvailable: c.available, portsReserved: c.reserved, portsOccupied: c.occupied,
          location: bx.location, networkPath: networkPath(id)?.text }),
        resourceRelationship: [...tmfRel('isFedBy', bx.splitter_id), ...q.ports(id).flatMap((p) => tmfRel('contains', p.id))],
        place: [...tmfPlace('installationAddress', bx.location_id, 'GeographicAddress'), ...geoPlace(id)],
      });
    }
    const st = db.prepare('SELECT * FROM structures WHERE id = ?').get(id) as StructureRow | undefined;
    if (st) {
      const segs = db.prepare('SELECT id FROM cable_segments WHERE from_id = ? OR to_id = ?').all(id, id) as Array<{ id: string }>;
      return physical(id, st.name, {
        resourceSpecification: tmfSpec(st.spec_id),
        resourceCharacteristic: tmfChars({ structureType: st.kind, note: st.note }),
        resourceRelationship: [...tmfRel('isContainedIn', st.parent_id), ...segs.flatMap((s) => tmfRel('connectsTo', s.id)),
          ...(db.prepare('SELECT id FROM splitters WHERE closure_id = ?').all(id) as Array<{ id: string }>).flatMap((s) => tmfRel('contains', s.id))],
        place: [...tmfPlace('locality', st.locality_id, 'GeographicAddress'), ...geoPlace(id)],
      });
    }
    const seg = db.prepare('SELECT * FROM cable_segments WHERE id = ?').get(id) as SegmentRow | undefined;
    if (seg) {
      return physical(id, seg.cable_name, {
        resourceSpecification: tmfSpec(seg.spec_id),
        resourceCharacteristic: tmfChars({ fiberCount: seg.fibers, length: seg.length_m, lengthUnit: seg.length_m != null ? 'm' : undefined, note: seg.note }),
        resourceRelationship: [...tmfRel('connectsTo', seg.from_id), ...tmfRel('connectsTo', seg.to_id)],
        place: geoPlace(id),
      });
    }
    return null;
  }

  /* ───────────── Карта: геоточки домов и оборудования (TMF675) ───────────── */

  type GeoRow = { object_type: string; object_id: string; lat: number; lon: number; source: string; accuracy_m: number | null; measured_at: string; actor: string | null };
  const geoOf = (type: string, id: string) => db.prepare('SELECT * FROM geo_points WHERE object_type = ? AND object_id = ?').get(type, id) as GeoRow | undefined;
  const GEO_SOURCE_RU: Record<string, string> = { map: 'Карта (вручную)', gps: 'GPS телефона', survey: 'Обследование', '2GIS': '2GIS', OSM: 'OpenStreetMap', seed: 'Демо-данные',
    scheme: 'Исполнительная схема, привязка к OSM' };
  type StructureRow = { id: string; kind: string; name: string; spec_id: string | null; locality_id: string | null; parent_id: string | null; lat: number | null; lon: number | null;
    geo_source: string | null; geo_accuracy_m: number | null; geo_measured_at: string | null; note: string | null };
  type SegmentRow = { id: string; cable_name: string; spec_id: string | null; fibers: number; from_id: string; to_id: string; length_m: number | null; geometry: string; locality_id: string | null; note: string | null };
  const STRUCT_RU: Record<string, string> = { pole: 'Опора', manhole: 'Колодец ККС', closure: 'Муфта', site: 'Узел связи' };

  /** Линейная часть для карты: опоры, колодцы, муфты, узлы и участки кабеля. */
  function plantObjects() {
    const structures = (db.prepare('SELECT * FROM structures ORDER BY id').all() as unknown as StructureRow[])
      .filter((s) => s.lat != null)
      .map((s) => ({ id: s.id, kind: s.kind, kind_label: STRUCT_RU[s.kind] ?? s.kind, name: s.name, lat: s.lat, lon: s.lon, note: s.note,
        source_label: GEO_SOURCE_RU[s.geo_source ?? ''] ?? s.geo_source, accuracy_m: s.geo_accuracy_m,
        splitters: (db.prepare(`SELECT id, name, coalesce(nullif(ratio, ''), 'коэффициент не указан на схеме') ratio, nullif(outputs, 0) outputs FROM splitters WHERE closure_id = ?`).all(s.id) as Array<Record<string, unknown>>) }));
    const cables = (db.prepare('SELECT * FROM cable_segments ORDER BY id').all() as unknown as SegmentRow[])
      .map((c) => ({ id: c.id, cable_name: c.cable_name, fibers: c.fibers, from_id: c.from_id, to_id: c.to_id, length_m: c.length_m, note: c.note,
        path: (JSON.parse(c.geometry) as number[][]).map(([lon, lat]) => [lat, lon]) }));
    return { structures, cables };
  }

  function mapObjects() {
    const out: Array<Record<string, unknown>> = [];
    const geo = (g: { lat: number | null; lon: number | null; source?: string | null; accuracy_m?: number | null; measured_at?: string | null }) =>
      g.lat == null ? null : { lat: g.lat, lon: g.lon, source: g.source ?? null, source_label: GEO_SOURCE_RU[g.source ?? ''] ?? g.source, accuracy_m: g.accuracy_m ?? null, measured_at: g.measured_at ?? null };
    // Узел связи: OLT
    for (const o of db.prepare('SELECT * FROM olts').all() as Array<{ id: string; name: string; site: string | null }>) {
      const g = geoOf('olt', o.id);
      const pons = (db.prepare('SELECT count(*) n FROM olt_ports WHERE olt_id = ?').get(o.id) as { n: number }).n;
      const inc = db.prepare(`SELECT count(*) n FROM incidents WHERE status = 'active' AND (element_id = ? OR element_id LIKE ?)`).get(o.id, `${o.id}/%`) as { n: number };
      out.push({ type: 'olt', id: o.id, name: o.name, sub: o.site ?? 'Узел связи', status: inc.n ? 'bad' : 'ok', geo: g ? geo(g) : null,
        facts: [['PON-портов в работе', String(pons)], ['Аварий', String(inc.n)]], link: null });
    }
    // Коммутаторы
    for (const s of db.prepare('SELECT * FROM switches').all() as Array<{ id: string; name: string; model: string; serial: string; port_count: number; site: string | null; cabinet: string | null; locks: number; status: string }>) {
      const g = geoOf('switch', s.id);
      const ports = db.prepare('SELECT * FROM switch_ports WHERE switch_id = ? ORDER BY number').all(s.id) as Array<{ number: number; state: string; connected_to: string | null }>;
      const busy = ports.filter((p) => p.state === 'occupied');
      out.push({ type: 'switch', id: s.id, name: s.name, sub: s.site ?? '', status: s.status === 'installed' ? 'ok' : 'bad', geo: g ? geo(g) : null,
        facts: [['Модель', s.model], ['Серийный номер', s.serial], ['Портов', `${s.port_count} · занято ${busy.length}, свободно ${s.port_count - busy.length}`],
          ['Шкаф', s.cabinet ?? '—'], ['Замков на шкафу', String(s.locks)]],
        ports: busy.map((p) => ({ number: p.number, connected_to: p.connected_to })), link: null });
    }
    // Дома
    for (const b of db.prepare(`SELECT * FROM locations WHERE level = 'building' ORDER BY id`).all() as unknown as LocationRow[]) {
      const addrs = db.prepare(`SELECT a.id FROM addresses a JOIN locations l ON l.id = a.location_id WHERE l.id = ? OR l.parent_id = ?`).all(b.id, b.id) as Array<{ id: string }>;
      const units = (db.prepare(`SELECT count(*) n FROM locations WHERE level = 'unit' AND parent_id IN (SELECT id FROM locations WHERE parent_id = ?)`).get(b.id) as { n: number }).n;
      const orders = db.prepare(`SELECT count(*) n FROM orders WHERE address_id IN (${addrs.map(() => '?').join(',') || "''"}) AND status <> 'cancelled'`).get(...addrs.map((a) => a.id)) as { n: number };
      const firstBox = db.prepare(`SELECT serving_box_id FROM addresses WHERE serving_box_id IS NOT NULL AND id IN (${addrs.map(() => '?').join(',') || "''"}) ORDER BY id LIMIT 1`).get(...addrs.map((a) => a.id)) as { serving_box_id: string } | undefined;
      out.push({ type: 'building', id: b.id, name: b.full_name.split(',')[0].startsWith('ЖК') ? b.full_name.split(',')[0] : b.full_name.replace(/^[^,]+,\s*/, ''), sub: b.full_name,
        status: b.lat == null ? 'none' : (b.origin === 'manual' ? 'warn' : 'ok'),
        geo: geo({ lat: b.lat, lon: b.lon, source: b.geo_source, accuracy_m: b.geo_accuracy_m, measured_at: b.geo_measured_at }),
        facts: [['Код РКА', b.rka_id ?? 'нет в РКА'], ...(units ? [['Квартир', String(units)]] : []), ['Заказов', String(orders.n)],
          ['Модель', b.build_model === 'preinstalled' ? 'ONT в каждой квартире' : 'ONT ставит инсталлятор при подключении'],
          ...(firstBox ? [['Шкаф (ОРК)', q.box(firstBox.serving_box_id)?.name ?? firstBox.serving_box_id]] : [])],
        link: firstBox ? `#/port/${firstBox.serving_box_id}-P01` : '#/network' });
    }
    // ОРК
    for (const bx of db.prepare('SELECT * FROM boxes ORDER BY id').all() as Array<{ id: string; name: string; location: string | null }>) {
      const g = geoOf('box', bx.id);
      const c = boxCounts(q.ports(bx.id));
      const inc = activeIncidentsFor(bx.id).length;
      out.push({ type: 'box', id: bx.id, name: bx.name, sub: bx.location ?? '', status: inc ? 'bad' : c.available ? 'ok' : 'warn', geo: g ? geo(g) : null,
        facts: [['Свободно портов', `${c.available} из ${c.lit} в линии (всего ${c.physical})`], ['Занято', String(c.occupied)], ['Трасса', networkPath(bx.id)?.text ?? '—']],
        link: `#/port/${bx.id}-P01` });
    }
    const history = (db.prepare('SELECT * FROM geo_history ORDER BY id DESC LIMIT 200').all() as Array<Record<string, unknown>>)
      .map((h) => ({ ...h, source_label: GEO_SOURCE_RU[String(h.source)] ?? h.source }));
    return { objects: out, history, plant: plantObjects() };
  }

  /** Поставить / поправить точку объекта: кликом по карте (map), GPS телефона (gps) или по обследованию (survey). */
  function setGeoLocation(ctx: Ctx, input: { object_type: string; object_id: string; lat: number; lon: number; source?: string; accuracy_m?: number | null }) {
    return tx(db, () => {
      const type = String(input.object_type);
      const id = up(input.object_id);
      const lat = Number(input.lat), lon = Number(input.lon);
      const source = input.source ?? 'map';
      if (!['building', 'box', 'olt', 'switch'].includes(type)) fail('VALIDATION_ERROR', 'object_type: building | box | olt | switch.', { object_type: type });
      if (!['map', 'gps', 'survey'].includes(source)) fail('VALIDATION_ERROR', 'source: map | gps | survey.', { source });
      // Грубая проверка: точка в пределах Казахстана — защищает от перепутанных широты и долготы.
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 40.5 || lat > 55.5 || lon < 46 || lon > 87.5) {
        fail('VALIDATION_ERROR', `Координаты ${lat}, ${lon} вне Казахстана — проверьте, не перепутаны ли широта и долгота.`, { lat, lon });
      }
      const acc = input.accuracy_m != null ? Math.round(Number(input.accuracy_m) * 10) / 10 : (source === 'map' ? 10 : null);
      const at = nowIso();
      let prev: { lat: number | null; lon: number | null } | undefined;
      let name = id;
      if (type === 'building') {
        const b = db.prepare(`SELECT * FROM locations WHERE id = ? AND level = 'building'`).get(id) as LocationRow | undefined
          ?? fail('ADDRESS_NOT_FOUND', `Дом ${input.object_id} не найден в адресном справочнике.`, { object_id: input.object_id });
        prev = { lat: b.lat, lon: b.lon }; name = b.full_name;
        // Дом, его подъезды и квартиры — одна точка; точки обслуживания тоже обновляются.
        db.prepare(`UPDATE locations SET lat = ?, lon = ?, geo_source = ?, geo_accuracy_m = ?, geo_measured_at = ?, geo_status = 'confirmed', updated_at = ?
                    WHERE id = ? OR parent_id = ? OR parent_id IN (SELECT id FROM locations WHERE parent_id = ?)`).run(lat, lon, source, acc, at.slice(0, 10), at, id, id, id);
        db.prepare(`UPDATE addresses SET lat = ?, lon = ? WHERE location_id IN (SELECT id FROM locations WHERE id = ? OR parent_id = ?)`).run(lat, lon, id, id);
      } else {
        const table = type === 'box' ? 'boxes' : type === 'olt' ? 'olts' : 'switches';
        const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as { name: string } | undefined
          ?? fail('ELEMENT_NOT_FOUND', `Объект ${input.object_id} не найден.`, { object_type: type, object_id: input.object_id });
        name = row.name;
        const g = geoOf(type, id); prev = g ? { lat: g.lat, lon: g.lon } : undefined;
        db.prepare(`INSERT INTO geo_points VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(object_type, object_id) DO UPDATE SET
                    lat = excluded.lat, lon = excluded.lon, source = excluded.source, accuracy_m = excluded.accuracy_m, measured_at = excluded.measured_at, actor = excluded.actor`)
          .run(type, id, lat, lon, source, acc, at, ctx.actor ?? null);
      }
      db.prepare(`INSERT INTO geo_history(object_type, object_id, lat, lon, prev_lat, prev_lon, source, accuracy_m, at, actor) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(type, id, lat, lon, prev?.lat ?? null, prev?.lon ?? null, source, acc, at, ctx.actor ?? null);
      const moved = prev?.lat != null ? Math.round(Math.hypot((lat - prev.lat!) * 111_320, (lon - prev.lon!) * 111_320 * Math.cos(lat * Math.PI / 180))) : null;
      logEvent(ctx, { action: 'geo_updated', summary: `Координаты ${name}: ${lat.toFixed(5)}, ${lon.toFixed(5)} (${GEO_SOURCE_RU[source]}${acc != null ? `, ±${acc} м` : ''})${moved != null ? ` — сдвиг на ${moved} м` : ''}.`,
        data: { object_type: type, object_id: id, name, lat, lon, source, accuracy_m: acc, moved_m: moved },
        entity: { geographicLocation: { id: `${type}:${id}`, '@type': 'GeoJsonPoint', geometry: { type: 'Point', coordinates: [lon, lat] } } } });
      return { object_type: type, object_id: id, name, lat, lon, source, source_label: GEO_SOURCE_RU[source], accuracy_m: acc, moved_m: moved,
        message: `Точка сохранена: ${name}${moved != null ? `, сдвиг ${moved} м` : ''}.` };
    });
  }

  /* ───────────── Склад и сеть: приход, перемещение, остатки, инвентаризация, новый OLT ───────────── */

  const SERIAL_RE = /^[A-Z0-9][A-Z0-9-]{3,39}$/;
  const kindOfSpec = (s: { id: string; category: string }): TerminalRow['kind'] =>
    s.category === 'ont' ? 'ONT' : /MESH/.test(s.id) ? 'MESH' : 'WIFI_ROUTER';
  /** Состояние при поступлении (14.12). Перечень — предложение DALACOM к согласованию (ТЗ: «Новое/…»), бизнес-правил от него не зависит. */
  const RECEIPT_CONDITIONS: Record<string, string> = { new: 'Новое', used: 'Б/у, исправное', refurbished: 'Восстановленное' };

  /* ── 14.12 (решение 5): четыре независимых измерения устройства. Учётный статус terminals.status остаётся одним полем —
   *  измерения выводятся из него и из полей строки, чтобы не было двух источников правды.
   *  Стандарт TMF639 v5.0.0 (схема Resource): administrativeState locked|unlocked|shuttingDown, operationalState enabled|disabled,
   *  usageState idle|active|busy, lifecycleState planned|installed|pendingRemoval, availabilityStatus (failed, inTest, notInstalled …),
   *  alarmStatus (underRepair …), unknownStatus. resourceStatus — поле TMF639 v4, в v5 его нет (API модуля — v5).
   *  Соответствие статусов этим полям — правило DALACOM (docs/Расширения-DALACOM-УТО.md). */
  const HEALTH_RU: Record<string, string> = { ok: 'Исправно', faulty: 'Неисправно', diagnosis: 'На диагностике', unchecked: 'Не проверено после снятия' };
  const USAGE_RU: Record<string, string> = { free: 'Свободно', reserved: 'Зарезервировано', installed: 'Установлено', pending_removal: 'Ожидает демонтажа', returning: 'Возвращается', out_of_use: 'Не используется', written_off: 'Списано' };
  const LOC_RU: Record<string, string> = { warehouse: 'Склад', installer: 'Инсталлятор', address: 'Адрес абонента', in_transit: 'В пути' };
  function dimensionsOf(t: TerminalRow) {
    const s = t.status;
    const health = s === 'faulty' || s === 'written_off' ? 'faulty' : s === 'awaiting_diagnosis' || s === 'in_repair' ? 'diagnosis' : s === 'removed' || s === 'return_pending' || s === 'awaiting_dismantle' ? 'unchecked' : 'ok';
    const usage = s === 'written_off' ? 'written_off' : s === 'installed' ? 'installed' : s === 'awaiting_dismantle' ? 'pending_removal' : s === 'removed' || s === 'return_pending' ? 'returning'
      : s === 'faulty' || s === 'in_repair' || s === 'awaiting_diagnosis' ? 'out_of_use' : (t.order_id || t.reserved_wo) ? 'reserved' : 'free';
    const loc = s === 'in_transit' ? { kind: 'in_transit', id: t.pending_to ?? null, name: `→ ${t.pending_to ? whoName(q.warehouse(t.pending_to) ? 'warehouse' : 'installer', t.pending_to) : '—'}` }
      : (s === 'installed' || s === 'awaiting_dismantle') ? { kind: 'address', id: t.address_id ?? null, name: t.address_id ? (q.address(t.address_id)?.name ?? t.address_id) : '—' }
      : t.installer_id ? { kind: 'installer', id: t.installer_id, name: whoName('installer', t.installer_id) }
      : { kind: 'warehouse', id: t.warehouse_id ?? null, name: t.warehouse_id ? whoName('warehouse', t.warehouse_id) : '—' };
    return {
      condition: { code: t.condition ?? null, label: t.condition ? RECEIPT_CONDITIONS[t.condition] ?? t.condition : 'Не указано' },
      health: { code: health, label: HEALTH_RU[health] },
      usage: { code: usage, label: USAGE_RU[usage] },
      location: { kind: loc.kind, id: loc.id, name: loc.name, label: LOC_RU[loc.kind] },
    };
  }
  /** 14.12: справочник характеристик — определения (resource_spec_char_defs) и значения моделей ONT/CPE только из каталога (resource_specs.attrs). */
  function specCharacteristics() {
    seedSpecCharDefs(db);
    const defs = db.prepare('SELECT * FROM resource_spec_char_defs ORDER BY sort').all() as Array<{ name: string; label: string; label_kk: string; value_type: string; unit: string | null; source: string }>;
    const specs = db.prepare(`SELECT id, category, name, attrs FROM resource_specs WHERE category IN ('ont','cpe') ORDER BY category, id`).all() as Array<{ id: string; category: string; name: string; attrs: string }>;
    return { definitions: defs, specs: specs.map((sp) => { const a = JSON.parse(sp.attrs || '{}') as Record<string, unknown>;
      return { spec_id: sp.id, name: sp.name, category: sp.category,
        characteristics: defs.filter((d) => d.source === 'catalog' && a[d.name] != null).map((d) => ({ name: d.name, label: d.label, label_kk: d.label_kk, value: a[d.name], unit: d.unit, valueType: d.value_type })) }; }) };
  }
  /** Стандартные поля состояния TMF639 v5.0.0 для ONT/роутера (значения — только из перечислений схемы). */
  function tmfStatesOf(t: Pick<TerminalRow, 'status'> & Partial<TerminalRow>) {
    const s = t.status;
    const notInstalled = !['installed', 'awaiting_dismantle'].includes(s);
    return {
      administrativeState: (['faulty', 'in_repair', 'awaiting_diagnosis', 'written_off'].includes(s) ? 'locked' : 'unlocked') as 'locked' | 'unlocked',
      operationalState: (s === 'faulty' || s === 'written_off' ? 'disabled' : 'enabled') as 'enabled' | 'disabled',
      usageState: (notInstalled ? 'idle' : 'active') as 'idle' | 'active',
      ...(s === 'installed' ? { lifecycleState: 'installed' } : s === 'awaiting_dismantle' ? { lifecycleState: 'pendingRemoval' } : {}),
      ...(s === 'faulty' ? { availabilityStatus: 'failed' } : s === 'awaiting_diagnosis' || s === 'in_repair' ? { availabilityStatus: 'inTest' } : notInstalled ? { availabilityStatus: 'notInstalled' } : {}),
      ...(s === 'in_repair' ? { alarmStatus: ['underRepair'] } : {}),
      ...(s === 'removed' || s === 'return_pending' ? { unknownStatus: true } : {}),
    };
  }

  /** Живая проверка серийного номера при сканировании (форма поступления): есть ли уже в учёте и где. Ничего не меняет. */
  function checkSerial(raw: string) {
    const serial = up(serialFromQr(String(raw ?? '')));
    if (!serial) fail('VALIDATION_ERROR', 'Пустой серийный номер.');
    const valid = SERIAL_RE.test(serial);
    const t = q.terminal(serial);
    return { serial, valid, exists: !!t, status: t?.status ?? null, status_label: t ? LABEL_RU.terminal[t.status] : null, kind: t?.kind ?? null, model: t?.model ?? null,
      warehouse_id: t?.warehouse_id ?? null, installer_id: t?.installer_id ?? null, pending: !!t?.pending_to, reserved_wo: t?.reserved_wo ?? null,
      holder: t ? (t.installer_id ? whoName('installer', t.installer_id) : t.pending_to ? `→ ${whoName(t.pending_to.startsWith('WH-') ? 'warehouse' : 'installer', t.pending_to)}` : t.warehouse_id ? whoName('warehouse', t.warehouse_id) : null) : null,
      message: !valid ? `«${serial}» — латинские буквы, цифры и дефис, 4–40 знаков.` : t ? `${serial} уже есть в учёте: «${LABEL_RU.terminal[t.status]}». Повторное оприходование запрещено.` : `${serial} — новый, можно оприходовать.` };
  }

  /* ── 14.12: расходники на складе (коннекторы, дроп-кабель, патч-корды, розетки — каталог wfm_materials). Количество — расширение DALACOM:
   *    в TMF639 v4 количества нет, TMF687 Stock Management (stock level / adjust) — ближайший стандарт; таблицы uto_material_stock / uto_material_moves. ── */
  const matOf = (id: string) => db.prepare('SELECT * FROM wfm_materials WHERE id = ?').get(String(id ?? '').trim().toUpperCase()) as { id: string; name: string; unit: string } | undefined;
  const whStock = (wh: string, mat: string) => (db.prepare('SELECT quantity FROM uto_material_stock WHERE warehouse_id = ? AND material_id = ?').get(wh, mat) as { quantity: number } | undefined)?.quantity ?? 0;
  function addWhStock(ctx: Ctx, wh: string, mat: string, delta: number, document: string | null, note: string, at: string) {
    db.prepare('INSERT INTO uto_material_stock(warehouse_id, material_id, quantity) VALUES(?,?,0) ON CONFLICT DO NOTHING').run(wh, mat);
    db.prepare('UPDATE uto_material_stock SET quantity = quantity + ? WHERE warehouse_id = ? AND material_id = ?').run(delta, wh, mat);
    db.prepare('INSERT INTO uto_material_moves(at, warehouse_id, material_id, delta, document, actor, note) VALUES(?,?,?,?,?,?,?)').run(at, wh, mat, delta, document, ctx.actor ?? null, note);
  }
  /** Разбор строк расходников [{material_id|code, qty}] → проверенный список; количество > 0, материал из каталога, без повторов. */
  function matLines(items: unknown, allowZero = false) {
    if (items == null) return [] as Array<{ material_id: string; name: string; unit: string; qty: number }>;
    if (!Array.isArray(items)) fail('VALIDATION_ERROR', 'Расходники: список строк { material_id, qty }.');
    const out = new Map<string, { material_id: string; name: string; unit: string; qty: number }>();
    for (const it of items as Array<Record<string, unknown>>) {
      const m = matOf(String(it?.material_id ?? it?.code ?? '')) ?? fail('VALIDATION_ERROR', `Материала ${String(it?.material_id ?? it?.code ?? '')} нет в каталоге материалов.`, { material_id: it?.material_id ?? it?.code });
      const qty = Number(it?.qty);
      if (!Number.isFinite(qty) || qty < 0 || (!allowZero && qty === 0)) fail('VALIDATION_ERROR', `${m.name}: количество — число больше 0.`, { material_id: m.id, qty: it?.qty });
      if (out.has(m.id)) fail('VALIDATION_ERROR', `${m.name} указан дважды.`, { material_id: m.id });
      out.set(m.id, { material_id: m.id, name: m.name, unit: m.unit, qty });
    }
    return [...out.values()];
  }
  /** Поступление расходников на склад по накладной (номер операции ПРМ-… присваивает система, если накладной нет). */
  function receiveStockMaterials(ctx: Ctx, input: { warehouse_id: string; items: unknown; invoice_no?: string | null; supplier?: string | null }) {
    return tx(db, () => {
      const wh = q.warehouse(input.warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.warehouse_id} не найден.`, { warehouse_id: input.warehouse_id });
      const lines = matLines(input.items);
      if (!lines.length) fail('VALIDATION_ERROR', 'Укажите материалы и количество.');
      const day = nowIso().slice(0, 10).replace(/-/g, '');
      const n = (db.prepare(`SELECT count(DISTINCT document) n FROM uto_material_moves WHERE document LIKE ?`).get(`ПРМ-${day}-%`) as { n: number }).n;
      const doc = String(input.invoice_no ?? '').trim() || `ПРМ-${day}-${n + 1}`;
      const at = nowIso();
      for (const l of lines) addWhStock(ctx, wh.id, l.material_id, l.qty, doc, `Поступление на ${wh.name}${input.supplier ? `, поставщик ${input.supplier}` : ''}`, at);
      const text = lines.map((l) => `${l.name} ${l.qty} ${l.unit}`).join(', ');
      logEvent(ctx, { action: 'stock_materials_received', summary: `Поступление расходников на ${wh.name} (${doc}): ${text}.`, data: { warehouse: wh.id, document: doc, items: lines.map((l) => ({ material: l.material_id, qty: l.qty })) } });
      return { document: doc, warehouse_id: wh.id, items: lines, message: `Оприходовано на ${wh.name}: ${text}.` };
    });
  }
  /** Остатки расходников по складам и последние движения. */
  function warehouseMaterials(warehouseId?: string | null) {
    const mats = db.prepare('SELECT id, name, unit FROM wfm_materials ORDER BY id').all() as Array<{ id: string; name: string; unit: string }>;
    const whs = (warehouseId ? [q.warehouse(warehouseId) ?? fail('VALIDATION_ERROR', `Склад ${warehouseId} не найден.`)] : db.prepare('SELECT id, name FROM warehouses ORDER BY id').all()) as Array<{ id: string; name: string }>;
    const onHands = db.prepare('SELECT material_id, sum(quantity) q FROM wfm_material_stock GROUP BY material_id').all() as Array<{ material_id: string; q: number }>;
    const pending = db.prepare(`SELECT l.material_id, sum(l.qty_sent) q FROM uto_move_lines l JOIN uto_moves m ON m.id = l.move_id WHERE m.state = 'pending' GROUP BY l.material_id`).all() as Array<{ material_id: string; q: number }>;
    return {
      catalog: mats,
      warehouses: whs.map((w) => ({ id: w.id, name: w.name, items: mats.map((m) => ({ ...m, qty: whStock(w.id, m.id) })) })),
      totals: mats.map((m) => ({ ...m, warehouse: whs.reduce((a, w) => a + whStock(w.id, m.id), 0), pending: pending.find((x) => x.material_id === m.id)?.q ?? 0, installers: onHands.find((x) => x.material_id === m.id)?.q ?? 0 })),
      moves: (db.prepare(`SELECT mm.*, m.name, m.unit FROM uto_material_moves mm JOIN wfm_materials m ON m.id = mm.material_id ${warehouseId ? 'WHERE mm.warehouse_id = ?' : ''} ORDER BY mm.id DESC LIMIT 50`).all(...(warehouseId ? [warehouseId] : [])) as Array<Record<string, unknown>>)
        .map((r) => ({ ...r, warehouse_name: q.warehouse(String(r.warehouse_id))?.name ?? r.warehouse_id })),
    };
  }
  /** Списание (решение по диагностике): из «Неисправен», «В ремонте», «Ожидает диагностики». Повторное списание — отказ. */
  function writeOffTerminal(ctx: Ctx, input: { ont_serial: string; reason: string }) {
    return tx(db, () => {
      const t = q.terminal(serialFromQr(input.ont_serial)) ?? fail('TERMINAL_NOT_FOUND', `${input.ont_serial} нет в реестре УТО.`);
      const reason = String(input.reason ?? '').trim();
      if (!reason) fail('VALIDATION_ERROR', 'Укажите причину списания.');
      if (t.status === 'written_off') fail('TERMINAL_UNAVAILABLE', `${t.serial} уже списан — повторное списание не выполняется.`, { status: t.status });
      if (!['faulty', 'in_repair', 'awaiting_diagnosis'].includes(t.status)) fail('TERMINAL_UNAVAILABLE', `${t.serial} — «${LABEL_RU.terminal[t.status]}»: списать можно только после диагностики (неисправен, в ремонте, ожидает диагностики).`, { status: t.status });
      const at = nowIso();
      const day = at.slice(0, 10).replace(/-/g, '');
      const n = (db.prepare(`SELECT count(*) n FROM terminal_history WHERE action = 'written_off' AND document_ref LIKE ?`).get(`АСП-${day}-%`) as { n: number }).n;
      const doc = `АСП-${day}-${n + 1}`;
      db.prepare(`UPDATE terminals SET status = 'written_off', updated_at = ? WHERE serial = ?`).run(at, t.serial);
      addHistory(ctx, { serial: t.serial, action: 'written_off', from_status: t.status, to_status: 'written_off', warehouse_id: t.warehouse_id, installer_id: t.installer_id, at, document_ref: doc, note: `Списан: ${reason}` });
      logEvent(ctx, { action: 'terminal_written_off', ont_serial: t.serial, summary: `${t.serial} списан (${doc}): ${reason}.`, data: { document: doc, reason, from: t.status },
        entity: { resource: { id: t.serial, '@type': 'PhysicalResource', administrativeState: 'locked', operationalState: 'disable', usageState: 'idle', resourceCharacteristic: [{ name: 'inventoryStatus', value: 'written_off' }] } } });
      return { ont_serial: t.serial, status: 'written_off', status_label: LABEL_RU.terminal.written_off, document: doc, message: `${t.serial} списан (${doc}).` };
    });
  }

  /** Приход партии на склад по накладной: серийные номера списком или count — тогда номера выдаются по порядку. Всё или ничего. */
  function receiveTerminals(ctx: Ctx, input: { warehouse_id: string; spec_id: string; serials?: string[]; count?: number; document_ref?: string;
    kind?: string | null; vendor?: string | null; mac?: string | null; invoice_no?: string | null; received_on?: string | null; condition?: string | null; responsible?: string | null }) {
    return tx(db, () => {
      const wh = q.warehouse(input.warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.warehouse_id} не найден.`, { warehouse_id: input.warehouse_id });
      const spec = q.spec(input.spec_id);
      if (!spec || !['ont', 'cpe'].includes(spec.category)) fail('VALIDATION_ERROR', `Модель ${input.spec_id} не найдена в каталоге (нужна ONT или CPE).`, { spec_id: input.spec_id });
      // без бумаг: номер электронной операции прихода присваивает система (номер документа поставщика, если есть, можно передать)
      const invoice = String(input.invoice_no ?? '').trim() || null;
      const doc = String(input.document_ref ?? '').trim() || invoice || stockOpId('ПРХ', 'received');
      const kind = kindOfSpec(spec!);
      // 14.12: поля ручного поступления (форма «+ Оприходовать оборудование»): тип должен совпасть с моделью каталога TMF634, MAC — уникален, дата — не в будущем
      if (input.kind && KIND_OF[String(input.kind).toUpperCase()] !== kind) fail('VALIDATION_ERROR', `«${spec!.name}» — это не ${input.kind}. Тип оборудования должен совпадать с моделью каталога.`, { kind: input.kind, spec_id: spec!.id });
      const cond = input.condition ? String(input.condition) : null;
      if (cond && !RECEIPT_CONDITIONS[cond]) fail('VALIDATION_ERROR', `Состояние «${cond}»: ожидается ${Object.keys(RECEIPT_CONDITIONS).join(' | ')}.`, { condition: cond });
      let mac: string | null = null;
      if (input.mac && String(input.mac).trim()) {
        mac = String(input.mac).trim().toUpperCase().replace(/-/g, ':');
        if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) fail('VALIDATION_ERROR', `MAC «${input.mac}» — формат 00:11:22:33:44:55.`, { mac: input.mac });
        if (db.prepare('SELECT 1 FROM terminals WHERE mac = ?').get(mac)) fail('TERMINAL_EXISTS', `MAC ${mac} уже есть в учёте.`, { mac });
      }
      const recOn = input.received_on ? dateOfCell(String(input.received_on)) : null;
      if (input.received_on && !recOn) fail('VALIDATION_ERROR', `Дата поступления «${input.received_on}» — формат ДД.ММ.ГГГГ или ГГГГ-ММ-ДД.`, { received_on: input.received_on });
      if (recOn && recOn > new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date())) fail('VALIDATION_ERROR', `Дата поступления ${recOn} — в будущем.`, { received_on: recOn });
      const vendor = String(input.vendor ?? '').trim() || null, responsible = String(input.responsible ?? '').trim() || null;
      let serials = (input.serials ?? []).map((s) => up(s)).filter(Boolean);
      if (!serials.length) {
        const n = input.count ?? 0;
        if (!Number.isInteger(n) || n < 1 || n > 500) fail('VALIDATION_ERROR', 'Укажите serials или count от 1 до 500.', { count: input.count });
        const prefix = kind === 'ONT' ? 'DAL-ONT-' : kind === 'MESH' ? 'DAL-MESH-' : 'DAL-WR-';
        const max = (db.prepare(`SELECT serial FROM terminals WHERE serial LIKE ?`).all(`${prefix}%`) as Array<{ serial: string }>)
          .map((r) => Number(/^.*-(\d+)$/.exec(r.serial)?.[1] ?? 0)).reduce((a, b) => Math.max(a, b), 0);
        serials = Array.from({ length: n }, (_, i) => `${prefix}${String(max + i + 1).padStart(3, '0')}`);
      }
      const bad = serials.filter((s) => !SERIAL_RE.test(s));
      if (bad.length) fail('VALIDATION_ERROR', `Неверный формат серийного номера: ${bad.slice(0, 5).join(', ')}.`, { bad });
      const dup = serials.filter((s, i) => serials.indexOf(s) !== i);
      if (dup.length) fail('VALIDATION_ERROR', `Повтор в накладной: ${[...new Set(dup)].join(', ')}.`, { duplicates: [...new Set(dup)] });
      const exists = serials.filter((s) => q.terminal(s));
      if (exists.length) {
        // Повтор той же накладной — не дубль, а идемпотентный ответ
        // повтор того же прихода (те же серийные номера на этот склад) — не дубль, а идемпотентный ответ
        const same = exists.length === serials.length && serials.every((s) => db.prepare(`SELECT 1 FROM terminal_history WHERE serial = ? AND action = 'received' AND warehouse_id = ?`).get(s, wh.id));
        if (same) return { idempotent: true, warehouse_id: wh.id, received: 0, serials, message: `Эти устройства уже оприходованы на ${wh.name} — повтор ничего не изменил.` };
        fail('TERMINAL_EXISTS', `Уже есть в реестре: ${exists.slice(0, 5).join(', ')}${exists.length > 5 ? ` и ещё ${exists.length - 5}` : ''}. Приход не выполнен.`, { exists });
      }
      if (mac && serials.length !== 1) fail('VALIDATION_ERROR', 'MAC указывается для одного устройства — для партии используйте импорт Excel.', { count: serials.length });
      const at = nowIso();
      const extra = [vendor && `производитель ${vendor}`, invoice && `накладная ${invoice}`, recOn && `поступление ${recOn}`, cond && `состояние «${RECEIPT_CONDITIONS[cond]}»`, responsible && `ответственный ${responsible}`].filter(Boolean).join(', ');
      for (const s of serials) {
        db.prepare(`INSERT INTO terminals(serial, kind, model, spec_id, status, warehouse_id, qr_payload, updated_at, vendor, mac, received_on, condition, responsible, invoice_no) VALUES(?,?,?,?, 'in_stock', ?, ?, ?, ?,?,?,?,?,?)`)
          .run(s, kind, spec!.name, spec!.id, wh.id, kind === 'ONT' ? `DALACOM:ONT:${s}` : null, at, vendor, mac, recOn ?? at.slice(0, 10), cond, responsible, invoice);
        addHistory(ctx, { serial: s, action: 'received', from_status: null, to_status: 'in_stock', warehouse_id: wh.id, note: `Приход на склад: ${wh.name}${extra ? ` (${extra})` : ''}`, at, document_ref: doc });
      }
      logEvent(ctx, { action: 'terminals_received', summary: `Приход ${serials.length} шт. «${spec!.name}» на ${wh.name} по накладной ${doc}.`,
        data: { warehouse: wh.id, spec: spec!.id, count: serials.length, document: doc, first: serials[0], last: serials.at(-1), vendor, invoice, received_on: recOn, condition: cond, responsible } });
      return { idempotent: false, warehouse_id: wh.id, warehouse_name: wh.name, spec_id: spec!.id, received: serials.length, serials, document_ref: doc,
        message: `Оприходовано ${serials.length} шт. «${spec!.name}» на ${wh.name}: ${serials[0]}${serials.length > 1 ? ` … ${serials.at(-1)}` : ''}.` };
    });
  }

  /** Перемещение между складами (только то, что лежит на складе: «На складе» или «Неисправен»). */
  function transferTerminals(ctx: Ctx, input: { serials: string[]; to_warehouse_id: string; document_ref?: string }) {
    return tx(db, () => {
      const to = q.warehouse(input.to_warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.to_warehouse_id} не найден.`, { warehouse_id: input.to_warehouse_id });
      const serials = (input.serials ?? []).map((s) => up(s));
      if (!serials.length) fail('VALIDATION_ERROR', 'Укажите серийные номера.');
      const rows = serials.map((s) => q.terminal(s) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${s} отсутствует в реестре УТО.`, { ont_serial: s }));
      const notStock = rows.filter((t) => t.status !== 'in_stock' && t.status !== 'faulty');
      if (notStock.length) fail('TERMINAL_UNAVAILABLE', `Перемещать можно только то, что на складе: ${notStock.map((t) => `${t.serial} — «${LABEL_RU.terminal[t.status]}»`).join(', ')}.`, { serials: notStock.map((t) => t.serial) });
      const moving = rows.filter((t) => t.warehouse_id !== to.id);
      if (!moving.length) return { idempotent: true, moved: 0, to_warehouse_id: to.id, message: `Все устройства уже на ${to.name}.` };
      const at = nowIso();
      const doc = input.document_ref || stockOpId('ПМ', 'transferred');
      for (const t of moving) {
        db.prepare(`UPDATE terminals SET warehouse_id = ?, updated_at = ? WHERE serial = ?`).run(to.id, at, t.serial);
        const from = q.warehouse(t.warehouse_id ?? '');
        addHistory(ctx, { serial: t.serial, action: 'transferred', from_status: t.status, to_status: t.status, warehouse_id: to.id,
          note: `Перемещён: ${from?.name ?? t.warehouse_id} → ${to.name}`, at, document_ref: doc });
      }
      logEvent(ctx, { action: 'terminals_transferred', summary: `Перемещено ${moving.length} шт. на ${to.name} (${doc}).`, data: { to: to.id, count: moving.length, serials: moving.map((t) => t.serial), document: doc } });
      return { idempotent: false, moved: moving.length, to_warehouse_id: to.id, to_warehouse_name: to.name, serials: moving.map((t) => t.serial), document_ref: doc,
        message: `Перемещено ${moving.length} шт. на ${to.name}.` };
    });
  }

  /** Что на руках у инсталляторов: выданные под заказ, ожидающие возврата, снятые при замене. */
  function installerStock(installerId?: string) {
    const list = (installerId ? [q.installer(installerId) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${installerId} не найден.`, { installer_id: installerId })]
      : db.prepare('SELECT id, name FROM installers ORDER BY id').all() as Array<{ id: string; name: string }>);
    const now = Date.now();
    return {
      installers: list.map((i) => {
        const items = (db.prepare(`SELECT * FROM terminals WHERE installer_id = ? AND status IN ('issued','return_pending','removed') ORDER BY updated_at`).all(i.id) as unknown as TerminalRow[]).map((t) => {
          const since = (db.prepare(`SELECT at FROM terminal_history WHERE serial = ? ORDER BY id DESC LIMIT 1`).get(t.serial) as { at: string } | undefined)?.at ?? t.updated_at;
          const order = t.order_id ? q.order(t.order_id) : undefined;
          return { serial: t.serial, model: t.model, status: t.status, status_label: LABEL_RU.terminal[t.status], order_id: t.order_id,
            apartment: order?.apartment ?? null, address: order ? q.address(order.address_id)?.name ?? null : null, since, days: Math.floor((now - Date.parse(since)) / 86_400_000),
            must: t.status === 'issued' ? 'Установить по заказу' : 'Вернуть на склад' };
        });
        const installed = (db.prepare(`SELECT count(*) n FROM terminal_history WHERE installer_id = ? AND action IN ('installed','replaced_in')`).get(i.id) as { n: number }).n;
        return { id: i.id, name: i.name, on_hand: items.length, to_install: items.filter((x) => x.status === 'issued').length,
          to_return: items.filter((x) => x.status !== 'issued').length, installed_total: installed, items };
      }),
    };
  }

  /** Инвентаризация склада: сверка «по системе» и «по факту» (список отсканированных серийных номеров). Ничего не меняет — только отчёт и запись в журнал. */
  function inventoryCount(ctx: Ctx, input: { warehouse_id: string; serials_found: string[] }) {
    return tx(db, () => {
      const wh = q.warehouse(input.warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.warehouse_id} не найден.`, { warehouse_id: input.warehouse_id });
      const found = [...new Set((input.serials_found ?? []).map((s) => up(s)).filter(Boolean))];
      const expected = (db.prepare(`SELECT serial, model, status FROM terminals WHERE warehouse_id = ? AND status IN ('in_stock','faulty') ORDER BY serial`).all(wh.id) as Array<{ serial: string; model: string; status: TerminalStatus }>);
      const exp = new Set(expected.map((e) => e.serial));
      const missing = expected.filter((e) => !found.includes(e.serial)).map((e) => ({ serial: e.serial, model: e.model, status_label: LABEL_RU.terminal[e.status] }));
      const extra = found.filter((s) => !exp.has(s)).map((s) => {
        const t = q.terminal(s);
        return { serial: s, in_system: t ? `${LABEL_RU.terminal[t.status]} · ${locationOf(t)?.text ?? ''}` : 'Нет в реестре' };
      });
      const matched = expected.length - missing.length;
      logEvent(ctx, { action: 'inventory_counted', summary: `Инвентаризация ${wh.name}: по системе ${expected.length}, по факту ${found.length}; совпало ${matched}, не найдено ${missing.length}, лишних ${extra.length}.`,
        data: { warehouse: wh.id, expected: expected.length, found: found.length, matched, missing: missing.map((m) => m.serial), extra: extra.map((e) => e.serial) } });
      return { warehouse_id: wh.id, warehouse_name: wh.name, expected: expected.length, found: found.length, matched, missing, extra,
        ok: !missing.length && !extra.length,
        message: !missing.length && !extra.length ? `${wh.name}: всё сошлось (${matched} шт.).` : `${wh.name}: расхождения — не найдено ${missing.length}, лишних ${extra.length}.` };
    });
  }

  /** Новый OLT на узле связи: PON-порты, место на карте. */
  function addOlt(ctx: Ctx, input: { olt_id: string; name?: string; site?: string; pon_ports: number; lat?: number; lon?: number }) {
    return tx(db, () => {
      const id = up(input.olt_id);
      if (!/^OLT-\d{2,3}$/.test(id)) fail('VALIDATION_ERROR', 'olt_id в формате OLT-02.', { olt_id: input.olt_id });
      const n = input.pon_ports;
      if (!Number.isInteger(n) || n < 1 || n > 64) fail('VALIDATION_ERROR', 'pon_ports: от 1 до 64.', { pon_ports: n });
      if (input.lat != null && (input.lat < 40.5 || input.lat > 55.5 || input.lon == null || input.lon < 46 || input.lon > 87.5)) fail('VALIDATION_ERROR', 'Координаты вне Казахстана.');
      const ex = db.prepare('SELECT * FROM olts WHERE id = ?').get(id) as { id: string; name: string } | undefined;
      if (ex) {
        const have = (db.prepare('SELECT count(*) c FROM olt_ports WHERE olt_id = ?').get(id) as { c: number }).c;
        if (have === n) return { idempotent: true, olt_id: id, pon_ports: n, message: `${id} уже заведён (${n} PON-портов).` };
        fail('VALIDATION_ERROR', `${id} уже есть с ${have} PON-портами.`, { olt_id: id, pon_ports: have });
      }
      const at = nowIso();
      db.prepare('INSERT INTO olts(id, name, site, pon_capacity) VALUES(?,?,?,?)').run(id, input.name ?? id, input.site ?? 'Узел связи', n);
      for (let k = 1; k <= n; k++) db.prepare('INSERT INTO olt_ports VALUES(?,?,?,?,?)').run(`${id}/PON-${String(k).padStart(2, '0')}`, id, `PON-${String(k).padStart(2, '0')}`, 1, k);
      if (input.lat != null) {
        db.prepare('INSERT INTO geo_points VALUES(?,?,?,?,?,?,?,?)').run('olt', id, input.lat, input.lon!, 'survey', 5, at, ctx.actor ?? null);
        db.prepare(`INSERT INTO geo_history(object_type, object_id, lat, lon, source, accuracy_m, at, actor) VALUES('olt',?,?,?, 'survey', 5, ?, ?)`).run(id, input.lat, input.lon!, at, ctx.actor ?? null);
      }
      logEvent(ctx, { action: 'olt_added', summary: `Заведён ${id} (${input.name ?? id}): ${n} PON-портов, ${input.site ?? 'узел связи'}.`, data: { olt: id, pon_ports: n, site: input.site ?? null },
        entity: { resource: { id, '@type': 'Equipment', category: 'OLT' } } });
      return { idempotent: false, olt_id: id, name: input.name ?? id, pon_ports: n, message: `${id} заведён: ${n} PON-портов.` };
    });
  }

  /** Склады: что лежит по моделям, последние поступления. */
  function stockOverview() {
    const warehouses = (db.prepare('SELECT * FROM warehouses ORDER BY id').all() as Array<{ id: string; name: string }>).map((w) => {
      const by = db.prepare(`SELECT coalesce(spec_id, model) spec, model, status, count(*) n FROM terminals WHERE warehouse_id = ? AND status IN ('in_stock','faulty') GROUP BY spec, status ORDER BY spec`).all(w.id) as Array<{ spec: string; model: string; status: string; n: number }>;
      return { id: w.id, name: w.name, total: by.reduce((a, b) => a + b.n, 0), faulty: by.filter((b) => b.status === 'faulty').reduce((a, b) => a + b.n, 0),
        by_model: by.filter((b) => b.status === 'in_stock').map((b) => ({ spec_id: b.spec, model: b.model, count: b.n })) };
    });
    const receipts = (db.prepare(`SELECT document_ref doc, warehouse_id wh, min(at) at, count(*) n, max(actor) actor FROM terminal_history WHERE action = 'received' AND document_ref IS NOT NULL GROUP BY document_ref, warehouse_id ORDER BY at DESC LIMIT 12`).all() as Array<{ doc: string; wh: string; at: string; n: number; actor: string | null }>)
      .map((r) => ({ ...r, warehouse_name: q.warehouse(r.wh)?.name ?? r.wh }));
    return { warehouses, receipts };
  }


  /* ═════════════ УТО 14.12: партии, личный запас инсталлятора, документы передачи (бизнес-расширения DALACOM поверх TMF639/TMF634) ═════════════
   * Главный принцип: устройство сначала закрепляется за материально ответственным (склад или инсталлятор), к абоненту, адресу,
   * порту и заказу — только в момент установки. Каждое серийное устройство — отдельный ресурс TMF639 с постоянным id (серийный номер);
   * склад, ответственность и документы передачи — расширения DALACOM. Количество на руках технически не ограничено (бизнес-правила нет). */
  const IMPORT_COLS: Array<[string, string, boolean]> = [
    ['type', 'Тип оборудования', true], ['vendor', 'Производитель', true], ['model', 'Модель', true], ['serial', 'Серийный номер', true],
    ['mac', 'MAC-адрес', false], ['inventory_no', 'Инвентарный номер', false], ['invoice', 'Номер накладной', true], ['supplier', 'Поставщик', false],
    ['warehouse', 'Склад', true], ['received', 'Дата поступления', true],
  ];
  const IMPORT_EXAMPLE = ['ONT', 'Huawei', 'HG8245H', 'HWTC000001', '00:11:22:33:44:55', 'INV-000001', 'НК-2026-001', 'Поставщик №1', 'Центральный склад', '14.12.2026'];
  /** «Скачать шаблон Excel»: заголовки и строка-пример (из постановки 14.12); модель должна быть в каталоге TMF634 */
  function importTemplate() {
    // пример — модель, которая есть в каталоге (TMF634): строка из шаблона должна проходить проверку как есть
    const ont = db.prepare(`SELECT id FROM resource_specs WHERE category = 'ont' ORDER BY id LIMIT 1`).get() as { id: string } | undefined;
    const ex = [...IMPORT_EXAMPLE]; if (ont) ex[2] = ont.id;
    return writeXlsx([IMPORT_COLS.map((c) => c[1]), ex], 'Поступление');
  }
  const KIND_OF: Record<string, TerminalRow['kind']> = { ONT: 'ONT', WIFI_ROUTER: 'WIFI_ROUTER', 'WI-FI РОУТЕР': 'WIFI_ROUTER', 'WIFI РОУТЕР': 'WIFI_ROUTER', 'РОУТЕР': 'WIFI_ROUTER', MESH: 'MESH', 'MESH-МОДУЛЬ': 'MESH' };
  const normM = (x: string) => x.toUpperCase().replace(/[^A-Z0-9А-ЯЁ]/g, '');
  function specOfModel(model: string) {
    const all = db.prepare(`SELECT * FROM resource_specs WHERE category IN ('ont','cpe')`).all() as Array<{ id: string; name: string; category: string; attrs: string }>;
    const m = normM(model);
    return all.find((x) => normM(x.id) === m || normM(x.name) === m) ?? null;
  }
  function dateOfCell(v: string): string | null {
    const s0 = String(v ?? '').trim();
    if (/^\d{5}(\.\d+)?$/.test(s0)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s0)) * 86_400_000).toISOString().slice(0, 10);   // число Excel
    let m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s0);
    if (m) { const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; const d = new Date(`${iso}T00:00:00Z`); return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso; }
    m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s0);
    return m && !Number.isNaN(Date.parse(s0)) ? s0 : null;
  }
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  type ImpRow = { n: number; type: TerminalRow['kind']; vendor: string; model: string; spec_id: string; serial: string; mac: string | null; inventory_no: string | null;
    invoice: string; supplier: string | null; warehouse_id: string; received: string };
  /** Проверка файла (Excel или CSV) → предпросмотр: каждая ошибка — с номером строки и полем; ничего не меняет в учёте. */
  function importPreview(ctx: Ctx, input: { file_name: string; content_base64?: string; content?: string }) {
    const name = String(input.file_name ?? '').trim();
    if (!/\.(xlsx|csv|txt)$/i.test(name)) fail('VALIDATION_ERROR', 'Загрузите файл Excel (.xlsx) или CSV.');
    const raw = input.content_base64 ? Buffer.from(String(input.content_base64).replace(/^data:[^,]*,/, ''), 'base64') : Buffer.from(String(input.content ?? ''), 'utf8');
    if (!raw.length) fail('VALIDATION_ERROR', 'Файл пустой.');
    let grid: string[][];
    if (/\.xlsx$/i.test(name)) grid = readXlsx(raw);
    else {
      const text = raw.toString('utf8').replace(/^﻿/, '');
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      const sep = (lines[0] ?? '').includes(';') ? ';' : ',';
      grid = lines.map((l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1')));
    }
    if (grid.length < 2) fail('VALIDATION_ERROR', 'В файле нет строк с оборудованием (первая строка — заголовки шаблона).');
    const head = grid[0].map((h) => String(h).trim().toLowerCase());
    const idx: Record<string, number> = {};
    for (const [key, label] of IMPORT_COLS) { const i = head.findIndex((h) => h === label.toLowerCase() || h === key); if (i >= 0) idx[key] = i; }
    const missingCols = IMPORT_COLS.filter(([k, , req]) => req && idx[k] == null).map(([, l]) => l);
    if (missingCols.length) fail('VALIDATION_ERROR', `В файле нет колонок шаблона: ${missingCols.join(', ')}. Скачайте шаблон Excel.`, { missing: missingCols });
    const hash = sha(raw);
    const posted = db.prepare(`SELECT id FROM uto_batches WHERE file_hash = ? LIMIT 1`).get(hash) as { id: string } | undefined;
    if (posted) fail('BATCH_ALREADY_POSTED', `Этот файл уже оприходован партией ${posted.id} — повторный приход не выполняется.`, { batch_id: posted.id });
    const whs = db.prepare('SELECT id, name FROM warehouses').all() as Array<{ id: string; name: string }>;
    const errors: Array<{ row: number; field: string; message: string }> = [];
    const ok: ImpRow[] = [];
    const seen = { serial: new Map<string, number>(), mac: new Map<string, number>(), inv: new Map<string, number>() };
    const hasSerial = db.prepare('SELECT 1 FROM terminals WHERE serial = ?'), hasMac = db.prepare('SELECT 1 FROM terminals WHERE mac = ?'), hasInv = db.prepare('SELECT 1 FROM terminals WHERE inventory_no = ?');
    const postedInvoices = new Map<string, string>();
    for (const b of db.prepare(`SELECT invoice_no, warehouse_id, id FROM uto_batches WHERE invoice_no IS NOT NULL`).all() as Array<{ invoice_no: string; warehouse_id: string | null; id: string }>)
      for (const inv of b.invoice_no.split(', ')) postedInvoices.set(`${inv}|${b.warehouse_id ?? ''}`, b.id);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());   // местная дата: поступление не может быть «завтра»
    for (let i = 1; i < grid.length; i++) {
      const n = i + 1, cell = (k: string) => (idx[k] != null ? String(grid[i][idx[k]] ?? '').trim() : '');
      if (IMPORT_COLS.every(([k]) => !cell(k))) continue;
      const before = errors.length;
      const err = (field: string, message: string) => { errors.push({ row: n, field, message }); };
      for (const [k, label, req] of IMPORT_COLS) if (req && !cell(k)) err(label, 'обязательное поле не заполнено');
      const type = KIND_OF[cell('type').toUpperCase()];
      if (cell('type') && !type) err('Тип оборудования', `«${cell('type')}» — ожидается ONT, Wi-Fi роутер или Mesh`);
      const spec = cell('model') ? specOfModel(cell('model')) : null;
      if (cell('model') && !spec) err('Модель', `«${cell('model')}» нет в каталоге моделей (TMF634) — заведите модель или укажите модель каталога`);
      if (spec && type && kindOfSpec(spec as any) !== type) err('Модель', `«${spec.name}» — это не ${cell('type')}`);
      const serial = up(cell('serial'));
      if (serial && !SERIAL_RE.test(serial)) err('Серийный номер', `«${serial}» — латинские буквы, цифры и дефис, 4–40 знаков`);
      if (serial && seen.serial.has(serial)) err('Серийный номер', `${serial} повторяется в файле (строка ${seen.serial.get(serial)})`);
      if (serial && hasSerial.get(serial)) err('Серийный номер', `${serial} уже есть в учёте — повторное оприходование запрещено`);
      let mac: string | null = null;
      if (cell('mac')) {
        const m0 = cell('mac').toUpperCase().replace(/-/g, ':');
        if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(m0)) err('MAC-адрес', `«${cell('mac')}» — формат 00:11:22:33:44:55`);
        else { mac = m0; if (seen.mac.has(mac)) err('MAC-адрес', `${mac} повторяется в файле (строка ${seen.mac.get(mac)})`); if (hasMac.get(mac)) err('MAC-адрес', `${mac} уже есть в учёте`); }
      }
      const inv = cell('inventory_no') || null;
      if (inv && seen.inv.has(inv)) err('Инвентарный номер', `${inv} повторяется в файле (строка ${seen.inv.get(inv)})`);
      if (inv && hasInv.get(inv)) err('Инвентарный номер', `${inv} уже есть в учёте`);
      const wh = cell('warehouse') ? whs.find((w) => w.id.toUpperCase() === cell('warehouse').toUpperCase() || w.name.toLowerCase() === cell('warehouse').toLowerCase()) : undefined;
      if (cell('warehouse') && !wh) err('Склад', `склада «${cell('warehouse')}» нет в справочнике складов`);
      const received = cell('received') ? dateOfCell(cell('received')) : null;
      if (cell('received') && !received) err('Дата поступления', `«${cell('received')}» — формат ДД.ММ.ГГГГ`);
      if (received && received > today) err('Дата поступления', `${received} — дата в будущем`);
      const pk = wh ? `${cell('invoice')}|${wh.id}` : '';
      if (wh && cell('invoice') && postedInvoices.has(pk)) err('Номер накладной', `накладная ${cell('invoice')} на ${wh.name} уже оприходована партией ${postedInvoices.get(pk)}`);
      if (serial) seen.serial.set(serial, n);
      if (mac) seen.mac.set(mac, n);
      if (inv) seen.inv.set(inv, n);
      if (errors.length === before) ok.push({ n, type: type!, vendor: cell('vendor'), model: spec!.name, spec_id: spec!.id, serial, mac, inventory_no: inv, invoice: cell('invoice'), supplier: cell('supplier') || null, warehouse_id: wh!.id, received: received! });
    }
    const id = `PRV-${hash.slice(0, 10)}-${Date.now().toString(36)}`;
    const badRows = new Set(errors.map((e) => e.row)).size;
    db.prepare(`INSERT INTO uto_import_previews(id, file_name, file_hash, rows_json, errors, created_at, actor) VALUES(?,?,?,?,?,?,?)`).run(id, name, hash, JSON.stringify(ok), errors.length, nowIso(), ctx.actor ?? null);
    const groups = new Map<string, { model: string; warehouse: string; invoice: string; count: number }>();
    for (const r of ok) { const k = `${r.spec_id}|${r.warehouse_id}|${r.invoice}`; const g = groups.get(k) ?? { model: r.model, warehouse: whs.find((w) => w.id === r.warehouse_id)?.name ?? r.warehouse_id, invoice: r.invoice, count: 0 }; g.count++; groups.set(k, g); }
    const total = ok.length + badRows;
    return { preview_id: id, file_name: name, rows_total: total, rows_ok: ok.length, rows_with_errors: badRows, errors, summary: [...groups.values()],
      sample: ok.slice(0, 20), can_post: ok.length > 0 && errors.length === 0, can_post_valid: ok.length > 0,
      message: errors.length ? `Проверено ${total} строк: готовы ${ok.length}, с ошибками ${badRows}. Исправьте файл или оприходуйте только готовые строки.` : `Проверено ${total} строк: все готовы к приходу.` };
  }
  /** Подтверждение импорта порциями (прогресс): первая порция создаёт партию, последняя — проводит её. Повтор той же порции ничего не дублирует. */
  function importConfirm(ctx: Ctx, input: { preview_id: string; offset?: number; limit?: number; only_valid?: boolean }) {
    return tx(db, () => {
      const pv = db.prepare('SELECT * FROM uto_import_previews WHERE id = ?').get(input.preview_id) as { id: string; file_name: string; file_hash: string; rows_json: string; errors: number; batch_id: string | null } | undefined;
      if (!pv) fail('VALIDATION_ERROR', `Предпросмотр ${input.preview_id} не найден — загрузите файл заново.`);
      if (pv!.errors && !input.only_valid) fail('VALIDATION_ERROR', 'В файле есть ошибки: исправьте их или подтвердите приход только готовых строк.');
      const rows = JSON.parse(pv!.rows_json) as ImpRow[];
      if (!rows.length) fail('VALIDATION_ERROR', 'Нет строк для прихода.');
      let batchId = pv!.batch_id;
      if (!batchId) {
        const other = db.prepare(`SELECT id FROM uto_batches WHERE file_hash = ?`).get(pv!.file_hash) as { id: string } | undefined;
        if (other) fail('BATCH_ALREADY_POSTED', `Этот файл уже оприходован партией ${other.id}.`, { batch_id: other.id });
        const n = (db.prepare('SELECT count(*) n FROM uto_batches').get() as { n: number }).n;
        batchId = `ПРТ-${String(n + 1).padStart(4, '0')}`;
        const invs = [...new Set(rows.map((r) => r.invoice))], sup = [...new Set(rows.map((r) => r.supplier).filter(Boolean))], whs = [...new Set(rows.map((r) => r.warehouse_id))];
        db.prepare(`INSERT INTO uto_batches(id, file_name, file_hash, invoice_no, supplier, warehouse_id, rows_total, rows_posted, state, created_at, actor) VALUES(?,?,?,?,?,?,?,0,'posting',?,?)`)
          .run(batchId, pv!.file_name, pv!.file_hash, invs.join(', '), sup.join(', ') || null, whs.length === 1 ? whs[0] : null, rows.length, nowIso(), ctx.actor ?? null);
        db.prepare('UPDATE uto_import_previews SET batch_id = ? WHERE id = ?').run(batchId, pv!.id);
      }
      const off = Math.max(0, Math.floor(input.offset ?? 0)), lim = Math.min(5000, Math.max(1, Math.floor(input.limit ?? rows.length)));
      const part = rows.slice(off, off + lim);
      const at = nowIso();
      const insT = db.prepare(`INSERT INTO terminals(serial, kind, model, spec_id, status, warehouse_id, qr_payload, updated_at, vendor, mac, inventory_no, batch_id, received_on) VALUES(?,?,?,?, 'in_stock', ?,?,?,?,?,?,?,?)`);
      let added = 0;
      for (const r of part) {
        const cur = q.terminal(r.serial);
        if (cur) { if (cur.batch_id === batchId) continue; fail('TERMINAL_EXISTS', `${r.serial} оприходован другой операцией, пока шла загрузка. Партия остановлена на строке ${r.n}.`, { serial: r.serial }); }
        insT.run(r.serial, r.type, r.model, r.spec_id, r.warehouse_id, r.type === 'ONT' ? `DALACOM:ONT:${r.serial}` : null, at, r.vendor, r.mac, r.inventory_no, batchId, r.received);
        addHistory(ctx, { serial: r.serial, action: 'received', from_status: null, to_status: 'in_stock', warehouse_id: r.warehouse_id, at, document_ref: `${batchId} · ${r.invoice}`,
          note: `Партия ${batchId}: ${r.vendor} ${r.model}${r.supplier ? `, поставщик ${r.supplier}` : ''}, поступление ${r.received}` });
        added++;
      }
      const postedN = (db.prepare('SELECT count(*) n FROM terminals WHERE batch_id = ?').get(batchId) as { n: number }).n;
      const done = postedN >= rows.length;
      db.prepare(`UPDATE uto_batches SET rows_posted = ?, state = ?, posted_at = ? WHERE id = ?`).run(postedN, done ? 'posted' : 'posting', done ? at : null, batchId);
      if (done && added) logEvent(ctx, { action: 'batch_posted', summary: `Партия ${batchId} оприходована: ${postedN} устройств из файла ${pv!.file_name}.`, data: { batch: batchId, count: postedN, file: pv!.file_name } });
      return { batch_id: batchId, added, posted: postedN, total: rows.length, done, progress: Math.round((postedN / rows.length) * 100) };
    });
  }
  function batches() {
    return (db.prepare('SELECT * FROM uto_batches ORDER BY created_at DESC LIMIT 50').all() as Array<Record<string, unknown>>).map((b) => ({ ...b,
      warehouse_name: b.warehouse_id ? q.warehouse(String(b.warehouse_id))?.name ?? null : null,
      by_model: db.prepare('SELECT model, count(*) n FROM terminals WHERE batch_id = ? GROUP BY model').all(String(b.id)) }));
  }

  /* ── документы передачи ── */
  type MoveKind = 'warehouse_installer' | 'installer_warehouse' | 'installer_installer' | 'warehouse_warehouse' | 'installer_subscriber' | 'subscriber_installer' | 'installer_diagnosis' | 'diagnosis_reissue';
  const MOVE_RU: Record<MoveKind, string> = { warehouse_installer: 'Склад → инсталлятор', installer_warehouse: 'Инсталлятор → склад', installer_installer: 'Инсталлятор → инсталлятор',
    warehouse_warehouse: 'Склад → склад', installer_subscriber: 'Инсталлятор → абонент (установка)', subscriber_installer: 'Абонент → инсталлятор (демонтаж)',
    installer_diagnosis: 'Инсталлятор → диагностика', diagnosis_reissue: 'Диагностика → повторная выдача' };
  function recordMove(ctx: Ctx, m: { kind: MoveKind; from_kind: string; from_id: string | null; to_kind: string; to_id: string | null; basis: string; work_order_id?: string | null; state: 'pending' | 'done' | 'accepted'; serials: string[]; at?: string;
    lines?: Array<{ material_id: string; name: string; unit: string; qty: number }>; from_status?: Record<string, string> }) {
    const n = (db.prepare('SELECT count(*) n FROM uto_moves').get() as { n: number }).n;
    const id = `ДП-${String(n + 1).padStart(5, '0')}`;
    const at = m.at ?? nowIso();
    db.prepare(`INSERT INTO uto_moves(id, kind, from_kind, from_id, to_kind, to_id, basis, work_order_id, state, items, created_at, actor) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, m.kind, m.from_kind, m.from_id, m.to_kind, m.to_id, m.basis, m.work_order_id ?? null, m.state, m.serials.length, at, ctx.actor ?? null);
    const ins = db.prepare('INSERT INTO uto_move_items(move_id, serial, from_status) VALUES(?,?,?)');
    for (const s0 of m.serials) ins.run(id, s0, m.from_status?.[s0] ?? null);
    const lines = m.lines ?? [];
    for (const l of lines) db.prepare('INSERT INTO uto_move_lines(move_id, material_id, qty_sent, qty_accepted) VALUES(?,?,?,?)').run(id, l.material_id, l.qty, m.state === 'pending' ? null : l.qty);
    const mt = lines.map((l) => `${l.name} ${l.qty} ${l.unit}`).join(', ');
    logEvent(ctx, { action: 'stock_moved', summary: `${id} ${MOVE_RU[m.kind]}: ${m.serials.length} шт.${mt ? ` + ${mt}` : ''} (${m.basis})${m.state === 'pending' ? ' — ждёт подтверждения приёма' : ''}.`,
      data: { document: id, kind: m.kind, from: m.from_id, to: m.to_id, count: m.serials.length, state: m.state, work_order: m.work_order_id ?? null, serials: m.serials.slice(0, 200),
        materials: lines.map((l) => ({ material: l.material_id, qty: l.qty, unit: l.unit })) } });
    return id;
  }
  const whoName = (kind: string, id: string | null) => !id ? '—' : kind === 'installer' ? (q.installer(id)?.name ?? id) : kind === 'warehouse' ? (q.warehouse(id)?.name ?? id) : id;
  /** Свободные ONT инсталлятора: на руках, не под заказом и не зарезервированы под наряд */
  const freeOnt = (inst: string) => (db.prepare(`SELECT count(*) n FROM terminals WHERE installer_id = ? AND status = 'issued' AND kind = 'ONT' AND order_id IS NULL AND reserved_wo IS NULL`).get(inst) as { n: number }).n;
  /** Остаток ONT ниже минимума («на N подключений», settings.ts) → заявка на пополнение личного склада; пополнили — заявка выполнена */
  function checkOntReplenish(ctx: Ctx, inst: string) {
    const have = freeOnt(inst), min = Math.max(0, Math.round(SETTINGS.minStockConnections));
    const open = db.prepare(`SELECT id FROM uto_replenishments WHERE installer_id = ? AND kind = 'ONT' AND state = 'open'`).get(inst) as { id: string } | undefined;
    const at = nowIso();
    if (have < min && !open) {
      const n = (db.prepare('SELECT count(*) n FROM uto_replenishments').get() as { n: number }).n;
      const id = `ЗПН-${String(n + 1).padStart(4, '0')}`;
      db.prepare(`INSERT INTO uto_replenishments(id, installer_id, kind, on_hand, minimum, state, created_at) VALUES(?,?, 'ONT', ?,?, 'open', ?)`).run(id, inst, have, min, at);
      logEvent(ctx, { action: 'ont_replenishment', summary: `Заявка ${id}: у ${q.installer(inst)?.name ?? inst} свободных ONT ${have} — меньше минимума ${min}. Нужна выдача со склада.`, data: { id, installer: inst, on_hand: have, minimum: min, state: 'open' } });
    } else if (have >= min && open) {
      db.prepare(`UPDATE uto_replenishments SET state = 'fulfilled', fulfilled_at = ? WHERE id = ?`).run(at, open.id);
      logEvent(ctx, { action: 'ont_replenishment', summary: `Заявка ${open.id} выполнена: у ${q.installer(inst)?.name ?? inst} свободных ONT ${have}.`, data: { id: open.id, installer: inst, on_hand: have, state: 'fulfilled' } });
    }
  }
  /** Массовая выдача со склада инсталлятору: свободно в личный запас или под наряд; одним документом, приём подтверждает инсталлятор. */
  function issueBulk(ctx: Ctx, input: { installer_id: string; warehouse_id: string; spec_id?: string | null; count?: number; kind?: string; serials?: string[]; work_order_id?: string | null; basis?: string | null; materials?: unknown }) {
    return tx(db, () => {
      const inst = q.installer(input.installer_id) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${input.installer_id} не найден.`, { installer_id: input.installer_id });
      const wh = q.warehouse(input.warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.warehouse_id} не найден.`, { warehouse_id: input.warehouse_id });
      const wo = input.work_order_id ? (db.prepare('SELECT id, state FROM wfm_work_orders WHERE id = ?').get(input.work_order_id) as { id: string; state: string } | undefined) ?? fail('VALIDATION_ERROR', `Наряд ${input.work_order_id} не найден.`) : null;
      const lines = matLines(input.materials);
      let rows: TerminalRow[] = [];
      const avail = (st: string) => st === 'in_stock' || st === 'ready_for_reuse';
      const n = Math.floor(Number(input.count ?? 0));
      // 17.12: «выбрать N» — ONT, Wi-Fi роутеры или Mesh (вид оборудования УТО); по серийным номерам выдаётся любое оборудование склада
      const KIND_N_RU: Record<string, string> = { ONT: 'ONT', WIFI_ROUTER: 'Wi-Fi роутеров', MESH: 'Mesh-модулей' };
      const kindN = String(input.kind ?? 'ONT').toUpperCase();
      if (!KIND_N_RU[kindN]) fail('VALIDATION_ERROR', 'Вид оборудования: ONT, WIFI_ROUTER или MESH.', { kind: input.kind });
      if (input.serials?.length) {
        const list = [...new Set(input.serials.map((x) => up(serialFromQr(String(x)))))];
        rows = list.map((x) => q.terminal(x) ?? fail('TERMINAL_NOT_FOUND', `${x} нет в реестре УТО.`, { serial: x }));
        const bad = rows.filter((t) => !avail(t.status) || t.warehouse_id !== wh.id || (input.spec_id && t.spec_id !== input.spec_id));
        if (bad.length) fail('TERMINAL_UNAVAILABLE', `Нельзя выдать с ${wh.name}: ${bad.slice(0, 5).map((t) => `${t.serial} — «${LABEL_RU.terminal[t.status]}»${t.warehouse_id !== wh.id ? ', не на этом складе' : ''}`).join('; ')}${bad.length > 5 ? ` и ещё ${bad.length - 5}` : ''}.`, { serials: bad.map((t) => t.serial) });
      } else if (n >= 1) {
        // «выбрать N доступных»: серийные номера подбирает система (по дате поступления) и записывает в документ; без модели — любые ONT склада
        rows = (input.spec_id
          ? db.prepare(`SELECT * FROM terminals WHERE warehouse_id = ? AND spec_id = ? AND status IN ('in_stock','ready_for_reuse') ORDER BY received_on, serial LIMIT ?`).all(wh.id, input.spec_id, n)
          : db.prepare(`SELECT * FROM terminals WHERE warehouse_id = ? AND kind = ? AND status IN ('in_stock','ready_for_reuse') ORDER BY received_on, serial LIMIT ?`).all(wh.id, kindN, n)) as unknown as TerminalRow[];
        if (rows.length < n) fail('NOT_ENOUGH_STOCK', `На ${wh.name} ${input.spec_id ? `модели ${input.spec_id}` : KIND_N_RU[kindN]} доступно ${rows.length} шт., запрошено ${n}.`, { available: rows.length, requested: n });
      } else if (!lines.length) fail('VALIDATION_ERROR', 'Укажите серийные номера ONT (или количество — система подберёт номера) и/или расходники.');
      // расходники: только из реального остатка склада; выдача списывает остаток сразу (в пути до подтверждения приёма), отказ/недостача — возврат на склад
      const short = lines.filter((l) => whStock(wh.id, l.material_id) < l.qty);
      if (short.length) fail('NOT_ENOUGH_STOCK', `На ${wh.name} не хватает: ${short.map((l) => `${l.name} — есть ${whStock(wh.id, l.material_id)} ${l.unit}, нужно ${l.qty}`).join('; ')}.`, { materials: short.map((l) => ({ material: l.material_id, available: whStock(wh.id, l.material_id), requested: l.qty })) });
      const at = nowIso();
      const basis = input.basis?.trim() || (wo ? `Целевая выдача под наряд ${wo.id}` : 'Свободная выдача в личный запас');
      const kind: MoveKind = rows.length && rows.every((t) => t.status === 'ready_for_reuse') ? 'diagnosis_reissue' : 'warehouse_installer';
      const upd = db.prepare(`UPDATE terminals SET status = 'in_transit', pending_to = ?, reserved_wo = ?, updated_at = ? WHERE serial = ?`);
      for (const t of rows) upd.run(inst.id, wo?.id ?? null, at, t.serial);
      const doc = recordMove(ctx, { kind, from_kind: 'warehouse', from_id: wh.id, to_kind: 'installer', to_id: inst.id, basis, work_order_id: wo?.id ?? null, state: 'pending', serials: rows.map((t) => t.serial), at, lines,
        from_status: Object.fromEntries(rows.map((t) => [t.serial, t.status])) });
      for (const l of lines) addWhStock(ctx, wh.id, l.material_id, -l.qty, doc, `Выдача ${inst.name} — ждёт подтверждения приёма`, at);
      for (const t of rows) addHistory(ctx, { serial: t.serial, action: 'issue_pending', from_status: t.status, to_status: 'in_transit', installer_id: inst.id, warehouse_id: wh.id, at, document_ref: doc,
        note: `${basis}: передан ${inst.name} — ждёт подтверждения приёма` });
      const mt = lines.map((l) => `${l.name} ${l.qty} ${l.unit}`).join(', ');
      return { document: doc, state: 'pending', count: rows.length, installer_id: inst.id, warehouse_id: wh.id, work_order_id: wo?.id ?? null, serials: rows.map((t) => t.serial), materials: lines,
        message: `${doc}: ${rows.length ? `${[...new Set(rows.map((t) => t.kind))].map((k) => ({ ONT: 'ONT', WIFI_ROUTER: 'Wi-Fi роутер', MESH: 'Mesh' } as Record<string, string>)[k] ?? k).join(', ')} ${rows.length} шт.` : ''}${rows.length && mt ? ' + ' : ''}${mt} переданы ${inst.name.replace(/^Инсталлятор\s+/, '')} — ждут подтверждения приёма.` };
    });
  }
  /** Получатель подтверждает приём документа: ответственность переходит к нему. Отказ — устройства возвращаются отправителю. */
  /**
   * Получатель подтверждает приём документа: ответственность переходит к нему. Отказ — устройства возвращаются отправителю.
   * 14.12: частичный приём — accept_serials (что принято; остальное — отказ, возврат отправителю), materials — фактически принятое количество
   * расходников (меньше отправленного — недостача, остаток возвращается на склад до сверки). Любой отказ или недостача → причина обязательна,
   * запись сверки (wfm_exceptions kind = reconcile) видна кладовщику и руководителю полевой службы. Правило «недостача возвращается на склад
   * до сверки» — предложение DALACOM (ТЗ: «Отказ и сверка → На складе»).
   * Возврат инсталлятор → склад (to_kind = warehouse) принимает только склад: снятое при демонтаже → «Ожидает диагностики».
   */
  function acceptMove(ctx: Ctx, input: { document: string; accept: boolean; by_installer?: string | null; reason?: string | null; accept_serials?: string[] | null; materials?: unknown }) {
    return tx(db, () => {
      const m = db.prepare('SELECT * FROM uto_moves WHERE id = ?').get(String(input.document ?? '').trim()) as { id: string; kind: MoveKind; from_kind: string; from_id: string | null; to_kind: string; to_id: string | null; state: string; basis: string; work_order_id: string | null } | undefined;
      if (!m) fail('VALIDATION_ERROR', `Документ ${input.document} не найден.`);
      const mv = m!;
      if (mv.state !== 'pending') return { document: mv.id, state: mv.state, idempotent: true, count: 0, message: `${mv.id} уже ${mv.state === 'accepted' ? 'принят' : mv.state === 'rejected' ? 'отклонён' : 'проведён'} — повтор ничего не изменил.` };
      if (input.by_installer && mv.to_kind === 'installer' && input.by_installer !== mv.to_id) fail('FORBIDDEN', `${mv.id} передан не вам — принять может получатель.`);
      if (input.by_installer && mv.to_kind === 'warehouse') fail('FORBIDDEN', `${mv.id} — возврат на склад: принимает склад.`);
      const items = db.prepare('SELECT serial, from_status FROM uto_move_items WHERE move_id = ?').all(mv.id) as Array<{ serial: string; from_status: string | null }>;
      const serials = items.map((x) => x.serial);
      const lines = db.prepare('SELECT l.material_id, l.qty_sent, m.name, m.unit FROM uto_move_lines l JOIN wfm_materials m ON m.id = l.material_id WHERE l.move_id = ?').all(mv.id) as Array<{ material_id: string; qty_sent: number; name: string; unit: string }>;
      let okSet: Set<string>;
      if (!input.accept) okSet = new Set();
      else if (input.accept_serials) {
        okSet = new Set(input.accept_serials.map((x) => up(serialFromQr(String(x)))).filter(Boolean));
        const foreign = [...okSet].filter((x) => !serials.includes(x));
        if (foreign.length) fail('VALIDATION_ERROR', `Не из документа ${mv.id}: ${foreign.slice(0, 5).join(', ')}.`, { serials: foreign });
      } else okSet = new Set(serials);
      const got = new Map<string, number>();
      const accMats = input.accept && input.materials != null ? matLines(input.materials, true) : null;
      for (const l of lines) {
        const a = !input.accept ? 0 : accMats ? (accMats.find((x) => x.material_id === l.material_id)?.qty ?? l.qty_sent) : l.qty_sent;
        if (a > l.qty_sent) fail('VALIDATION_ERROR', `${l.name}: принято ${a} ${l.unit} — больше отправленного (${l.qty_sent}).`, { material_id: l.material_id });
        got.set(l.material_id, a);
      }
      if (accMats) { const foreign = accMats.filter((x) => !lines.some((l) => l.material_id === x.material_id)); if (foreign.length) fail('VALIDATION_ERROR', `В документе ${mv.id} нет: ${foreign.map((x) => x.name).join(', ')}.`); }
      const rejected = serials.filter((x) => !okSet.has(x));
      const shortages = lines.filter((l) => (got.get(l.material_id) ?? 0) < l.qty_sent).map((l) => ({ material: l.material_id, name: l.name, unit: l.unit, sent: l.qty_sent, accepted: got.get(l.material_id) ?? 0 }));
      const reason = String(input.reason ?? '').trim();
      const discrepancy = rejected.length > 0 || shortages.length > 0;
      if (discrepancy && !reason && (input.by_installer || mv.to_kind === 'installer')) fail('VALIDATION_ERROR', 'Укажите причину отказа или расхождения — склад проведёт сверку.');
      const at = nowIso();
      const fromSt = new Map(items.map((x) => [x.serial, x.from_status]));
      for (const s0 of serials) {
        const t = q.terminal(s0)!;
        if (t.status !== 'in_transit') continue;
        const prev = fromSt.get(s0) ?? null;
        if (okSet.has(s0)) {
          if (mv.to_kind === 'warehouse') {
            const to: TerminalStatus = prev === 'removed' ? 'awaiting_diagnosis' : prev === 'ready_for_reuse' ? 'ready_for_reuse' : 'in_stock';
            // снятый при замене ONT ещё помнит прежний заказ — на складе привязка закрывается (история остаётся), иначе повторная выдача упрётся в заказ
            db.prepare(`UPDATE terminals SET status = ?, warehouse_id = ?, installer_id = NULL, pending_to = NULL, reserved_wo = NULL, order_id = NULL, updated_at = ? WHERE serial = ?`).run(to, mv.to_id, at, s0);
            addHistory(ctx, { serial: s0, action: prev === 'removed' ? 'received_back' : 'returned', from_status: 'in_transit', to_status: to, installer_id: mv.from_id, warehouse_id: mv.to_id, at, document_ref: mv.id, note: `Возврат принят на ${whoName('warehouse', mv.to_id)} от ${whoName('installer', mv.from_id)}${to === 'awaiting_diagnosis' ? ' — ждёт диагностики' : ''}` });
          } else {
            db.prepare(`UPDATE terminals SET status = 'issued', installer_id = ?, warehouse_id = NULL, pending_to = NULL, updated_at = ? WHERE serial = ?`).run(mv.to_id, at, s0);
            addHistory(ctx, { serial: s0, action: 'accepted', from_status: 'in_transit', to_status: 'issued', installer_id: mv.to_id, at, document_ref: mv.id, note: `Принят: ${whoName('installer', mv.to_id)} (${mv.basis})` });
          }
          db.prepare(`UPDATE uto_move_items SET result = 'accepted' WHERE move_id = ? AND serial = ?`).run(mv.id, s0);
        } else {
          const toStock = mv.from_kind === 'warehouse';
          const back: TerminalStatus = toStock ? (prev === 'ready_for_reuse' ? 'ready_for_reuse' : 'in_stock') : ((prev as TerminalStatus | null) ?? 'issued');
          db.prepare(`UPDATE terminals SET status = ?, warehouse_id = ?, installer_id = ?, pending_to = NULL, reserved_wo = CASE WHEN ? THEN NULL ELSE reserved_wo END, updated_at = ? WHERE serial = ?`)
            .run(back, toStock ? mv.from_id : null, toStock ? null : mv.from_id, toStock ? 1 : 0, at, s0);
          addHistory(ctx, { serial: s0, action: 'rejected', from_status: 'in_transit', to_status: back, installer_id: toStock ? null : mv.from_id, warehouse_id: toStock ? mv.from_id : null, at, document_ref: mv.id,
            note: `Приём отклонён${reason ? `: ${reason}` : ''} — возвращён отправителю${discrepancy && mv.to_kind === 'installer' ? ', сверка' : ''}` });
          db.prepare(`UPDATE uto_move_items SET result = 'rejected', reason = ? WHERE move_id = ? AND serial = ?`).run(reason || null, mv.id, s0);
        }
      }
      // расходники: принятое — на руки получателю, недостача / отказ — обратно на склад отправителя (до сверки)
      const accepted = lines.filter((l) => (got.get(l.material_id) ?? 0) > 0).map((l) => ({ material_id: l.material_id, qty: got.get(l.material_id)! }));
      for (const l of lines) db.prepare('UPDATE uto_move_lines SET qty_accepted = ? WHERE move_id = ? AND material_id = ?').run(got.get(l.material_id) ?? 0, mv.id, l.material_id);
      if (accepted.length && mv.to_kind === 'installer' && mv.to_id) wfm.creditMaterials(ctx, mv.to_id, accepted, mv.id);
      if (mv.from_kind === 'warehouse' && mv.from_id) for (const sh of shortages) addWhStock(ctx, mv.from_id, sh.material, sh.sent - sh.accepted, mv.id, `${input.accept ? 'Недостача' : 'Отказ'} при приёме ${mv.id}: возврат на склад до сверки${reason ? ` (${reason})` : ''}`, at);
      const allRejected = !input.accept || (okSet.size === 0 && accepted.length === 0);
      const state = allRejected ? 'rejected' : 'accepted';
      let exception: string | null = null;
      if (discrepancy && mv.to_kind === 'installer') {
        const n = (db.prepare(`SELECT count(*) n FROM wfm_exceptions`).get() as { n: number }).n;
        exception = `EXC-${String(n + 1).padStart(4, '0')}`;
        const text = `${mv.id} (${whoName(mv.from_kind, mv.from_id)} → ${whoName('installer', mv.to_id)}): ${[rejected.length ? `не принято ${rejected.length} шт. (${rejected.slice(0, 5).join(', ')}${rejected.length > 5 ? '…' : ''})` : '', ...shortages.map((s) => `${s.name}: отправлено ${s.sent} ${s.unit}, принято ${s.accepted} ${s.unit}`)].filter(Boolean).join('; ')}. Причина: ${reason || '—'}`;
        db.prepare(`INSERT INTO wfm_exceptions(id, kind, at, installer_id, text, data, state) VALUES(?, 'reconcile', ?, ?, ?, ?, 'open')`)
          .run(exception, at, mv.to_id, text, JSON.stringify({ source: 'uto_move', document: mv.id, warehouse: mv.from_kind === 'warehouse' ? mv.from_id : null, rejected, shortages, reason }));
        logEvent(ctx, { action: 'stock_discrepancy', summary: `Расхождение при приёме ${text} — сверка ${exception}.`, data: { document: mv.id, exception, rejected, shortages, reason, installer: mv.to_id } });
      }
      db.prepare(`UPDATE uto_moves SET state = ?, accepted_at = ?, accepted_by = ?, reason = ?, exception_id = ?, partial = ? WHERE id = ?`)
        .run(state, at, input.by_installer ?? ctx.actor ?? null, reason || null, exception, state === 'accepted' && discrepancy ? 1 : 0, mv.id);
      for (const i of [mv.to_kind === 'installer' ? mv.to_id : null, mv.from_kind === 'installer' ? mv.from_id : null]) if (i) checkOntReplenish(ctx, i);
      const okN = serials.length - rejected.length;
      logEvent(ctx, { action: 'stock_moved', summary: `${mv.id}: ${state === 'rejected' ? 'приём отклонён' : discrepancy ? 'принят частично' : 'приём подтверждён'} (${okN} из ${serials.length} шт.${lines.length ? `, расходники ${accepted.length} из ${lines.length} строк` : ''}).`,
        data: { document: mv.id, state, partial: state === 'accepted' && discrepancy, accepted_serials: [...okSet].slice(0, 200), rejected, shortages, exception, to: mv.to_id, from: mv.from_id } });
      const mt = accepted.map((a) => { const l = lines.find((x) => x.material_id === a.material_id)!; return `${l.name} ${a.qty} ${l.unit}`; }).join(', ');
      return { document: mv.id, state, partial: state === 'accepted' && discrepancy, count: okN, rejected, shortages, exception,
        message: state === 'rejected' ? `${mv.id}: приём отклонён, всё вернулось отправителю${exception ? ` — сверка ${exception}` : ''}.`
          : `${mv.id}: принято ${okN} шт.${mt ? ` + ${mt}` : ''}${discrepancy ? `; расхождение — сверка ${exception ?? ''}`.trimEnd() : ''}.` };
    });
  }
  /** Инсталлятор сдаёт на склад (из приложения): документ «Инсталлятор → склад» ждёт приёма склада; до приёма — «Ожидает приёма». */
  function requestReturn(ctx: Ctx, input: { installer_id: string; warehouse_id: string; serials: string[]; basis?: string | null }) {
    return tx(db, () => {
      const inst = q.installer(input.installer_id) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${input.installer_id} не найден.`);
      const wh = q.warehouse(input.warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.warehouse_id} не найден.`);
      const rows = [...new Set((input.serials ?? []).map((x) => up(serialFromQr(String(x)))).filter(Boolean))].map((x) => q.terminal(x) ?? fail('TERMINAL_NOT_FOUND', `${x} нет в реестре УТО.`));
      if (!rows.length) fail('VALIDATION_ERROR', 'Отсканируйте возвращаемые устройства.');
      const bad = rows.filter((t) => t.installer_id !== inst.id || !['issued', 'removed', 'ready_for_reuse'].includes(t.status) || (t.status === 'issued' && t.order_id));
      if (bad.length) fail('TERMINAL_UNAVAILABLE', `Не возвращаются: ${bad.slice(0, 5).map((t) => `${t.serial} — «${LABEL_RU.terminal[t.status]}»${t.installer_id !== inst.id ? ', не у вас' : t.order_id ? `, под заказом ${t.order_id}` : ''}`).join('; ')}.`, { serials: bad.map((t) => t.serial) });
      const at = nowIso();
      for (const t of rows) db.prepare(`UPDATE terminals SET status = 'in_transit', pending_to = ?, updated_at = ? WHERE serial = ?`).run(wh.id, at, t.serial);
      const doc = recordMove(ctx, { kind: rows.every((t) => t.status === 'removed') ? 'installer_diagnosis' : 'installer_warehouse', from_kind: 'installer', from_id: inst.id, to_kind: 'warehouse', to_id: wh.id,
        basis: input.basis?.trim() || 'Возврат на склад из приложения инсталлятора', state: 'pending', serials: rows.map((t) => t.serial), at, from_status: Object.fromEntries(rows.map((t) => [t.serial, t.status])) });
      for (const t of rows) addHistory(ctx, { serial: t.serial, action: 'return_pending', from_status: t.status, to_status: 'in_transit', installer_id: inst.id, warehouse_id: wh.id, at, document_ref: doc, note: `Сдан на ${wh.name} — ждёт приёма склада` });
      checkOntReplenish(ctx, inst.id);
      return { document: doc, state: 'pending', count: rows.length, message: `${doc}: ${rows.length} шт. сданы на ${wh.name} — склад подтвердит приём.` };
    });
  }
  /** Инсталлятор → другой инсталлятор: из личного запаса, получатель подтверждает приём. */
  function transferToInstaller(ctx: Ctx, input: { from_installer: string; to_installer: string; serials: string[]; basis?: string | null }) {
    return tx(db, () => {
      const from = q.installer(input.from_installer) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${input.from_installer} не найден.`);
      const to = q.installer(input.to_installer) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${input.to_installer} не найден.`);
      if (from.id === to.id) fail('VALIDATION_ERROR', 'Отправитель и получатель — один человек.');
      const rows = [...new Set((input.serials ?? []).map((x) => up(serialFromQr(String(x)))))].map((x) => q.terminal(x) ?? fail('TERMINAL_NOT_FOUND', `${x} нет в реестре УТО.`));
      if (!rows.length) fail('VALIDATION_ERROR', 'Укажите устройства.');
      const bad = rows.filter((t) => t.status !== 'issued' || t.installer_id !== from.id || t.order_id);
      if (bad.length) fail('TERMINAL_UNAVAILABLE', `Передать можно только свободные устройства из своего запаса: ${bad.slice(0, 5).map((t) => `${t.serial} — «${LABEL_RU.terminal[t.status]}»${t.installer_id !== from.id ? ', не у отправителя' : t.order_id ? `, под заказом ${t.order_id}` : ''}`).join('; ')}.`);
      const at = nowIso();
      for (const t of rows) db.prepare(`UPDATE terminals SET status = 'in_transit', pending_to = ?, reserved_wo = NULL, updated_at = ? WHERE serial = ?`).run(to.id, at, t.serial);
      const doc = recordMove(ctx, { kind: 'installer_installer', from_kind: 'installer', from_id: from.id, to_kind: 'installer', to_id: to.id, basis: input.basis?.trim() || 'Передача между инсталляторами', state: 'pending', serials: rows.map((t) => t.serial), at });
      for (const t of rows) addHistory(ctx, { serial: t.serial, action: 'transfer_pending', from_status: 'issued', to_status: 'in_transit', installer_id: from.id, at, document_ref: doc, note: `Передан ${to.name} — ждёт подтверждения приёма` });
      checkOntReplenish(ctx, from.id);
      return { document: doc, state: 'pending', count: rows.length, message: `${doc}: ${rows.length} шт. переданы ${to.name.replace(/^Инсталлятор\s+/, '')} — ждут подтверждения приёма.` };
    });
  }
  /** Инсталлятор → склад: свободные устройства принимает склад по скану (сразу), снятые при демонтаже — на диагностику. */
  function returnToWarehouse(ctx: Ctx, input: { installer_id: string; warehouse_id: string; serials: string[]; basis?: string | null }) {
    return tx(db, () => {
      const inst = q.installer(input.installer_id) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${input.installer_id} не найден.`);
      const wh = q.warehouse(input.warehouse_id) ?? fail('VALIDATION_ERROR', `Склад ${input.warehouse_id} не найден.`);
      const rows = [...new Set((input.serials ?? []).map((x) => up(serialFromQr(String(x)))))].map((x) => q.terminal(x) ?? fail('TERMINAL_NOT_FOUND', `${x} нет в реестре УТО.`));
      if (!rows.length) fail('VALIDATION_ERROR', 'Отсканируйте возвращаемые устройства.');
      const bad = rows.filter((t) => t.installer_id !== inst.id || !['issued', 'removed', 'ready_for_reuse'].includes(t.status) || (t.status === 'issued' && t.order_id));
      if (bad.length) fail('TERMINAL_UNAVAILABLE', `Не возвращаются: ${bad.slice(0, 5).map((t) => `${t.serial} — «${LABEL_RU.terminal[t.status]}»${t.installer_id !== inst.id ? ', не у этого инсталлятора' : t.order_id ? `, под заказом ${t.order_id}` : ''}`).join('; ')}.`);
      const at = nowIso();
      const free = rows.filter((t) => t.status !== 'removed'), dismantled = rows.filter((t) => t.status === 'removed');
      for (const t of free) db.prepare(`UPDATE terminals SET status = ?, warehouse_id = ?, installer_id = NULL, reserved_wo = NULL, updated_at = ? WHERE serial = ?`).run(t.status === 'ready_for_reuse' ? 'ready_for_reuse' : 'in_stock', wh.id, at, t.serial);
      for (const t of dismantled) db.prepare(`UPDATE terminals SET status = 'awaiting_diagnosis', warehouse_id = ?, installer_id = NULL, order_id = NULL, updated_at = ? WHERE serial = ?`).run(wh.id, at, t.serial);
      const docs: string[] = [];
      if (free.length) docs.push(recordMove(ctx, { kind: 'installer_warehouse', from_kind: 'installer', from_id: inst.id, to_kind: 'warehouse', to_id: wh.id, basis: input.basis?.trim() || 'Возврат на склад', state: 'done', serials: free.map((t) => t.serial), at }));
      if (dismantled.length) docs.push(recordMove(ctx, { kind: 'installer_diagnosis', from_kind: 'installer', from_id: inst.id, to_kind: 'warehouse', to_id: wh.id, basis: 'Снятое при демонтаже — на диагностику', state: 'done', serials: dismantled.map((t) => t.serial), at }));
      for (const t of rows) addHistory(ctx, { serial: t.serial, action: t.status === 'removed' ? 'received_back' : 'returned', from_status: t.status, to_status: t.status === 'removed' ? 'awaiting_diagnosis' : t.status === 'ready_for_reuse' ? 'ready_for_reuse' : 'in_stock',
        installer_id: inst.id, warehouse_id: wh.id, at, document_ref: docs.join(', '), note: `Возвращён на ${wh.name} от ${inst.name}` });
      checkOntReplenish(ctx, inst.id);
      return { documents: docs, returned: free.length, to_diagnosis: dismantled.length, message: `Принято на ${wh.name}: ${free.length} шт.${dismantled.length ? `, на диагностику ${dismantled.length} шт.` : ''}.` };
    });
  }
  /** ONT со склада, подходящий к тарифу заказа (максимальная скорость модели TMF634 ≥ целевого профиля) — для выдачи под наряд */
  function compatibleStockOnt(orderId: string) {
    const o = q.order(orderId); const pr = q.profile(targetProfileOf(o?.tariff ?? null)); const need = pr?.down_mbps ?? 0;
    const rows = db.prepare(`SELECT t.serial, s.attrs FROM terminals t LEFT JOIN resource_specs s ON s.id = t.spec_id WHERE t.status = 'in_stock' AND t.kind = 'ONT' ORDER BY t.serial`).all() as Array<{ serial: string; attrs: string | null }>;
    return rows.find((r) => !need || Number(JSON.parse(r.attrs ?? '{}').max_speed_mbps ?? 0) >= need)?.serial ?? null;
  }
  /** Склад → склад одним документом (поверх готового перемещения) */
  function moveWarehouse(ctx: Ctx, input: { serials: string[]; to_warehouse_id: string; basis?: string | null }) {
    const from = q.terminal(up(String(input.serials?.[0] ?? '')))?.warehouse_id ?? null;
    const r = transferTerminals(ctx, { serials: input.serials, to_warehouse_id: input.to_warehouse_id }) as { idempotent: boolean; moved: number; serials?: string[] };
    if (!r.idempotent && r.moved) tx(db, () => recordMove(ctx, { kind: 'warehouse_warehouse', from_kind: 'warehouse', from_id: from, to_kind: 'warehouse', to_id: input.to_warehouse_id, basis: input.basis?.trim() || 'Перемещение между складами', state: 'done', serials: r.serials ?? [] }));
    return r;
  }
  /** Журнал документов передачи. 14.12: фильтры — серийный номер, инсталлятор, склад, вид операции, состояние; строки расходников и результат по каждому номеру. */
  function movesList(filter: { installer_id?: string; warehouse_id?: string; serial?: string; kind?: string; state?: string; direction?: 'to_warehouse' | 'to_installer'; limit?: number } = {}) {
    const where: string[] = [], args: Array<string | number> = [];
    if (filter.installer_id) { where.push(`((from_kind = 'installer' AND from_id = ?) OR (to_kind = 'installer' AND to_id = ?))`); args.push(filter.installer_id, filter.installer_id); }
    if (filter.warehouse_id) { where.push(`((from_kind = 'warehouse' AND from_id = ?) OR (to_kind = 'warehouse' AND to_id = ?))`); args.push(filter.warehouse_id, filter.warehouse_id); }
    if (filter.serial) { where.push(`id IN (SELECT move_id FROM uto_move_items WHERE serial LIKE ?)`); args.push(`%${up(serialFromQr(filter.serial))}%`); }
    if (filter.kind) { if (!MOVE_RU[filter.kind as MoveKind]) fail('VALIDATION_ERROR', `Нет вида операции ${filter.kind}.`); where.push('kind = ?'); args.push(filter.kind); }
    if (filter.state) { where.push('state = ?'); args.push(filter.state); }
    if (filter.direction === 'to_warehouse') where.push(`to_kind = 'warehouse'`);
    if (filter.direction === 'to_installer') where.push(`to_kind = 'installer'`);
    const rows = db.prepare(`SELECT * FROM uto_moves ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...args, Math.min(500, filter.limit ?? (filter.installer_id ? 50 : 100))) as Array<{ id: string; kind: MoveKind; from_kind: string; from_id: string | null; to_kind: string; to_id: string | null } & Record<string, unknown>>;
    return rows.map((m) => moveView(m));
  }
  const moveView = (m: { id: string; kind: MoveKind; from_kind: string; from_id: string | null; to_kind: string; to_id: string | null } & Record<string, unknown>) => {
    const items = db.prepare('SELECT serial, result, reason FROM uto_move_items WHERE move_id = ? ORDER BY serial').all(m.id) as Array<{ serial: string; result: string | null; reason: string | null }>;
    return { ...m, kind_label: MOVE_RU[m.kind], from_name: whoName(m.from_kind, m.from_id), to_name: whoName(m.to_kind, m.to_id),
      serials: items.map((x) => x.serial), rejected: items.filter((x) => x.result === 'rejected').map((x) => x.serial),
      lines: db.prepare('SELECT l.material_id, m.name, m.unit, l.qty_sent, l.qty_accepted FROM uto_move_lines l JOIN wfm_materials m ON m.id = l.material_id WHERE l.move_id = ? ORDER BY l.material_id').all(m.id) as Array<{ material_id: string; name: string; unit: string; qty_sent: number; qty_accepted: number | null }>,
      ont_count: (db.prepare(`SELECT count(*) n FROM uto_move_items i JOIN terminals t ON t.serial = i.serial WHERE i.move_id = ? AND t.kind = 'ONT'`).get(m.id) as { n: number }).n };
  };
  /** Записи сверки по документам склада (отказ, частичный приём, недостача) — для кладовщика; разбирает склад или руководитель полевой службы. */
  function discrepancies(filter: { state?: 'open' | 'resolved' | 'all' } = {}) {
    const st = filter.state ?? 'open';
    return (db.prepare(`SELECT * FROM wfm_exceptions WHERE kind = 'reconcile' ${st === 'all' ? '' : 'AND state = ?'} ORDER BY at DESC LIMIT 200`).all(...(st === 'all' ? [] : [st])) as Array<{ id: string; at: string; installer_id: string | null; text: string; data: string; state: string; resolved_by: string | null; resolved_at: string | null }>)
      .map((r) => { const d = JSON.parse(r.data || '{}'); return { ...r, data: d, source: d.source === 'uto_move' ? 'uto_move' : 'materials_return', installer_name: r.installer_id ? whoName('installer', r.installer_id) : null }; });
  }
  /** Личный склад инсталлятора: на руках по моделям (раскрывается в серийные номера), ожидает приёма, к возврату, история. */
  function personalStock(installerId: string) {
    const inst = q.installer(installerId) ?? fail('INSTALLER_NOT_FOUND', `Инсталлятор ${installerId} не найден.`);
    type G = { spec_id: string | null; model: string; vendor: string | null; kind: string; count: number; items: Array<{ serial: string; mac: string | null; order_id: string | null; reserved_wo: string | null; status: string; status_label: string }> };
    const group = (rows: TerminalRow[]) => {
      const by = new Map<string, G>();
      for (const t of rows) { const k = t.spec_id ?? t.model; const g = by.get(k) ?? { spec_id: t.spec_id, model: t.model, vendor: t.vendor ?? null, kind: t.kind, count: 0, items: [] }; g.count++; g.items.push({ serial: t.serial, mac: t.mac ?? null, order_id: t.order_id, reserved_wo: t.reserved_wo ?? null, status: t.status, status_label: LABEL_RU.terminal[t.status] }); by.set(k, g); }
      return [...by.values()].sort((a, b) => b.count - a.count);
    };
    const onHand = db.prepare(`SELECT * FROM terminals WHERE installer_id = ? AND status = 'issued' ORDER BY serial`).all(inst.id) as unknown as TerminalRow[];
    const pendingDocs = db.prepare(`SELECT * FROM uto_moves WHERE state = 'pending' AND to_kind = 'installer' AND to_id = ? ORDER BY created_at`).all(inst.id) as Array<{ id: string; kind: MoveKind; from_kind: string; from_id: string | null; to_kind: string; to_id: string | null; basis: string; items: number; created_at: string }>;
    const outgoing = db.prepare(`SELECT * FROM uto_moves WHERE state = 'pending' AND from_kind = 'installer' AND from_id = ? ORDER BY created_at`).all(inst.id) as Array<{ id: string; kind: MoveKind; from_kind: string; from_id: string | null; to_kind: string; to_id: string | null }>;
    const toReturn = db.prepare(`SELECT * FROM terminals WHERE installer_id = ? AND status IN ('removed','return_pending','faulty','ready_for_reuse') ORDER BY serial`).all(inst.id) as unknown as TerminalRow[];
    return {
      installer: { id: inst.id, name: inst.name },
      on_hand: { total: onHand.length, free_ont: freeOnt(inst.id), ont: onHand.filter((t) => t.kind === 'ONT').length, reserved: onHand.filter((t) => t.order_id || t.reserved_wo).length, by_model: group(onHand) },
      // 14.12: карточка документа выдачи — склад, дата, ONT N шт., расходники с единицами, серийные номера
      pending: pendingDocs.map((d) => moveView(d)),
      outgoing: outgoing.map((d) => moveView(d)),
      warehouses: db.prepare('SELECT id, name FROM warehouses ORDER BY id').all(),
      to_return: { total: toReturn.length, by_model: group(toReturn) },
      history: movesList({ installer_id: inst.id, limit: 30 }),
      replenishment: db.prepare(`SELECT * FROM uto_replenishments WHERE installer_id = ? AND state = 'open'`).get(inst.id) ?? null, minimum: Math.round(SETTINGS.minStockConnections),
    };
  }
  /** Панель УТО: каждое устройство — ровно в одной корзине (сумма = всего); по корзине открывается список. */
  const BUCKET_SQL = `CASE
    WHEN status = 'written_off' THEN 'written_off'
    WHEN status = 'faulty' THEN 'faulty'
    WHEN status IN ('awaiting_diagnosis','in_repair') THEN 'diagnosis'
    WHEN status IN ('return_pending','removed','awaiting_dismantle') THEN 'return'
    WHEN status = 'installed' THEN 'installed'
    WHEN status = 'in_transit' THEN 'transit'
    WHEN status = 'issued' AND (order_id IS NOT NULL OR reserved_wo IS NOT NULL) THEN 'reserved'
    WHEN status = 'issued' OR (status = 'ready_for_reuse' AND installer_id IS NOT NULL) THEN 'installers'
    ELSE 'warehouses' END`;
  // 14.12: «Ожидают подтверждения выдачи» (in_transit) — отдельная корзина, не «на руках» и не «доступно на складе»
  const BUCKET_RU: Record<string, string> = { warehouses: 'Доступно на складах', transit: 'Ожидают подтверждения', installers: 'На руках у инсталляторов', reserved: 'Закреплено за заказами', installed: 'Установлено у абонентов', return: 'Ожидает возврата', diagnosis: 'На диагностике', faulty: 'Неисправно', written_off: 'Списано' };
  /** то же правило, что BUCKET_SQL, — для одной строки (цвет бейджа в списке) */
  const bucketOf = (t: TerminalRow) => t.status === 'written_off' ? 'written_off' : t.status === 'faulty' ? 'faulty' : ['awaiting_diagnosis', 'in_repair'].includes(t.status) ? 'diagnosis'
    : ['return_pending', 'removed', 'awaiting_dismantle'].includes(t.status) ? 'return' : t.status === 'installed' ? 'installed' : t.status === 'in_transit' ? 'transit'
      : t.status === 'issued' && (t.order_id || t.reserved_wo) ? 'reserved' : t.status === 'issued' || (t.status === 'ready_for_reuse' && t.installer_id) ? 'installers' : 'warehouses';
  /** 14.12 (решение 6): срок отдельного демонтажа — наряд WS-DISMANTLE по этому ONT, requestedCompletionDate (TMF697) и признак просрочки. */
  function dismantleDue(serial: string) {
    const wo = db.prepare(`SELECT w.id, w.state, w.requested_completion_date due FROM wfm_work_orders w JOIN wfm_works k ON k.work_order_id = w.id
      WHERE k.spec_id = 'WS-DISMANTLE' AND w.related_entity LIKE ? ORDER BY w.order_date DESC LIMIT 1`).get(`%"${serial}"%`) as { id: string; state: string; due: string | null } | undefined;
    if (!wo) return null;
    const open = !['completed', 'cancelled', 'failed'].includes(wo.state);
    return { work_order: wo.id, state: wo.state, due: wo.due, overdue: !!(open && wo.due && Date.parse(wo.due) < Date.now()), sla_days: SETTINGS.dismantleSlaDays };
  }
  function utoDashboard() {
    const rows = db.prepare(`SELECT ${BUCKET_SQL} b, count(*) n FROM terminals GROUP BY b`).all() as Array<{ b: string; n: number }>;
    const total = (db.prepare('SELECT count(*) n FROM terminals').get() as { n: number }).n;
    const buckets = Object.keys(BUCKET_RU).map((k) => ({ key: k, label: BUCKET_RU[k], count: rows.find((r) => r.b === k)?.n ?? 0 }));
    // показатели «ONT» считаются только по ONT (kind = 'ONT'); корзины выше — по всему оборудованию
    const ontRows = db.prepare(`SELECT ${BUCKET_SQL} b, count(*) n FROM terminals WHERE kind = 'ONT' GROUP BY b`).all() as Array<{ b: string; n: number }>;
    const on = (k: string) => ontRows.find((r) => r.b === k)?.n ?? 0;
    const ont = { total: ontRows.reduce((a, r) => a + r.n, 0), available: on('warehouses'), pending: on('transit'), installers: on('installers') + on('reserved'), reserved: on('reserved'),
      installed: on('installed'), diagnosis: on('diagnosis'), returns: on('return'), faulty: on('faulty'), written_off: on('written_off') };
    const pendingDocs = (db.prepare(`SELECT count(*) n FROM uto_moves WHERE state = 'pending' AND to_kind = 'installer'`).get() as { n: number }).n;
    const pendingReturns = (db.prepare(`SELECT count(*) n FROM uto_moves WHERE state = 'pending' AND to_kind = 'warehouse'`).get() as { n: number }).n;
    const openDisc = (db.prepare(`SELECT count(*) n FROM wfm_exceptions WHERE kind = 'reconcile' AND state = 'open'`).get() as { n: number }).n;
    const byInstaller = (db.prepare(`SELECT i.id, i.name,
        (SELECT count(*) FROM terminals t WHERE t.installer_id = i.id AND t.status = 'issued') on_hand,
        (SELECT count(*) FROM terminals t WHERE t.installer_id = i.id AND t.status = 'issued' AND t.kind = 'ONT' AND t.order_id IS NULL AND t.reserved_wo IS NULL) free_ont,
        (SELECT count(*) FROM terminals t WHERE t.installer_id = i.id AND t.status = 'issued' AND (t.order_id IS NOT NULL OR t.reserved_wo IS NOT NULL)) reserved,
        (SELECT count(*) FROM terminals t WHERE t.status = 'in_transit' AND t.pending_to = i.id) pending
      FROM installers i ORDER BY i.id`).all() as Array<{ id: string; name: string; on_hand: number; free_ont: number; reserved: number; pending: number }>)
      .map((r) => ({ ...r, can_install: r.free_ont > 0, note: r.free_ont > 0 ? 'Может выполнять подключения' : 'Требуется пополнение для монтажа ONT' }));
    const byWarehouse = db.prepare(`SELECT w.id, w.name, (SELECT count(*) FROM terminals t WHERE t.warehouse_id = w.id AND t.status IN ('in_stock','ready_for_reuse')) n,
      (SELECT count(*) FROM terminals t WHERE t.warehouse_id = w.id AND t.kind = 'ONT' AND t.status IN ('in_stock','ready_for_reuse')) ont FROM warehouses w ORDER BY w.id`).all();
    return { total, buckets, check_sum: buckets.reduce((a, b) => a + b.count, 0) === total, by_installer: byInstaller, by_warehouse: byWarehouse,
      ont, ont_check_sum: Object.entries(ont).filter(([k]) => !['total', 'reserved'].includes(k)).reduce((a, [, v]) => a + v, 0) === ont.total,
      pending_documents: pendingDocs, pending_returns: pendingReturns, open_discrepancies: openDisc,
      materials: warehouseMaterials().totals,
      replenishments: db.prepare(`SELECT * FROM uto_replenishments WHERE state = 'open' ORDER BY created_at`).all() };
  }
  function utoList(input: { bucket?: string; warehouse_id?: string; installer_id?: string; q?: string; kind?: string; status?: string; limit?: number; offset?: number }) {
    const where: string[] = [], args: Array<string | number> = [];
    if (input.bucket) { if (!BUCKET_RU[input.bucket]) fail('VALIDATION_ERROR', `Нет показателя ${input.bucket}.`); where.push(`${BUCKET_SQL} = ?`); args.push(input.bucket); }
    if (input.kind) { where.push('kind = ?'); args.push(input.kind); }
    if (input.status) { const st = input.status.split(',').filter((x) => x in LABEL_RU.terminal); if (st.length) { where.push(`status IN (${st.map(() => '?').join(',')})`); args.push(...st); } }
    if (input.warehouse_id) { where.push('warehouse_id = ?'); args.push(input.warehouse_id); }
    if (input.installer_id) { where.push('(installer_id = ? OR pending_to = ?)'); args.push(input.installer_id, input.installer_id); }
    if (input.q) { where.push('(serial LIKE ? OR mac LIKE ? OR inventory_no LIKE ? OR model LIKE ?)'); const v = `%${String(input.q).toUpperCase()}%`; args.push(v, v, v, `%${input.q}%`); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (db.prepare(`SELECT count(*) n FROM terminals ${w}`).get(...args) as { n: number }).n;
    const items = (db.prepare(`SELECT * FROM terminals ${w} ORDER BY serial LIMIT ? OFFSET ?`).all(...args, Math.min(500, input.limit ?? 100), input.offset ?? 0) as unknown as TerminalRow[])
      .map((t) => ({ serial: t.serial, kind: t.kind, vendor: t.vendor ?? null, model: t.model, mac: t.mac ?? null, inventory_no: t.inventory_no ?? null, status: t.status, status_label: LABEL_RU.terminal[t.status],
        holder: t.installer_id ? whoName('installer', t.installer_id) : t.warehouse_id ? whoName('warehouse', t.warehouse_id) : null,
        pending_to: t.pending_to ? whoName(q.warehouse(t.pending_to) ? 'warehouse' : 'installer', t.pending_to) : null,
        order_id: t.order_id, reserved_wo: t.reserved_wo ?? null, batch_id: t.batch_id ?? null, received_on: t.received_on ?? null, invoice_no: t.invoice_no ?? null,
        condition: t.condition ? RECEIPT_CONDITIONS[t.condition] ?? t.condition : null, responsible: t.responsible ?? null,
        // 14.12: корзина панели (цвет бейджа), четыре измерения, стандартные состояния TMF639 v5, срок демонтажа (WS-DISMANTLE), время изменения
        bucket: bucketOf(t), dimensions: dimensionsOf(t), tmf: tmfStatesOf(t), updated_at: t.updated_at ?? null,
        ...(t.status === 'awaiting_dismantle' ? { dismantle: dismantleDue(t.serial) } : {}) }));
    return { bucket: input.bucket ?? null, label: input.bucket ? BUCKET_RU[input.bucket] : 'Всё оборудование', total, items };
  }

  /* ───────────── TR-069 (CWMP): удалённое управление роутером. Демо — симулятор ACS ───────────── */

  const ACS_URL = 'https://acs.dalacom.demo/cwmp';
  const INFORM_INTERVAL_MIN = 15;
  const RX_WARN_DBM = -27;
  /** Детерминированные «показания» устройства по серийному номеру: одинаковые при каждом показе. */
  const hashOf = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const FIRMWARE: Record<string, string> = { 'ONT-AX3000': 'V5.2.1.SPC120', 'ONT-HG8145': 'V5R020C00S115', 'ONT-HG8245': 'V3R017C10S128' };
  type DeviceRow = { serial: string; online: number; last_inform_at: string | null; boot_at: string | null; note: string | null; updated_at: string; rx_override?: number | null };
  const fmtAgo = (min: number) => (min < 60 ? `${min} мин назад` : min < 48 * 60 ? `${Math.round(min / 60)} ч назад` : `${Math.round(min / 1440)} дн назад`);

  function deviceStatus(serial: string) {
    const t = q.terminal(serial) ?? fail('TERMINAL_NOT_FOUND', `Устройство ${serial} отсутствует в реестре УТО.`, { ont_serial: serial });
    const base = { serial: t.serial, model: t.model, acs_url: ACS_URL, inform_interval_min: INFORM_INTERVAL_MIN, data_model: 'TR-181 (Device:2)' };
    const diagnostics = (db.prepare('SELECT * FROM device_diag WHERE serial = ? ORDER BY id DESC LIMIT 6').all(t.serial) as Array<Record<string, unknown>>)
      .map((d) => ({ ...d, ok: !!d.ok }));
    if (t.status !== 'installed') {
      return { ...base, managed: false, online: false, state: 'not_managed', state_label: 'Не подключён к ACS',
        explain: `Роутер в статусе «${LABEL_RU.terminal[t.status]}» — на связь с ACS выходит только установленный и включённый роутер.`,
        last_inform_at: null, last_inform_ago_min: null, firmware: null, uptime_s: null, boot_at: null, optics: null, wan_ip: null, diagnostics };
    }
    const h = hashOf(t.serial);
    const row = db.prepare('SELECT * FROM device_mgmt WHERE serial = ?').get(t.serial) as DeviceRow | undefined;
    const svc = db.prepare(`SELECT * FROM services WHERE ont_serial = ? AND status <> 'terminated' ORDER BY updated_at DESC LIMIT 1`).get(t.serial) as { status: string; reason: string | null; updated_at: string } | undefined;
    const port = db.prepare('SELECT * FROM box_ports WHERE ont_serial = ?').get(t.serial) as { id: string; box_id: string } | undefined;
    const incident = port ? activeIncidentsFor(port.box_id)[0] : undefined;
    const now = Date.now();
    const fresh = () => new Date(now - ((h % 9) + 1) * 60_000).toISOString();
    let online: boolean; let last: string | null; let why: string;
    if (incident) {
      online = false; last = incident.started_at;
      why = `Авария на ${incident.element_id}: роутер не может достучаться до ACS. Последний Inform — перед аварией.`;
    } else if (row) {
      // Услуга включилась позже, чем ACS отметил роутер пропавшим, — значит, роутер снова в сети
      online = !!row.online || (svc?.status === 'active' && svc.updated_at > row.updated_at);
      last = online ? (Date.parse(row.last_inform_at ?? '') > Date.parse(fresh()) ? row.last_inform_at : fresh()) : row.last_inform_at;
      why = online ? 'Роутер регулярно присылает Inform.' : (row.note ?? 'Роутер не выходит на связь.');
    } else if (svc?.status === 'activation_failed') {
      online = false; last = null; why = svc.reason ?? 'Услуга не включилась — роутер не выходит на связь.';
    } else {
      online = true; last = fresh(); why = 'Роутер регулярно присылает Inform.';
    }
    const bootAt = row?.boot_at ?? new Date(now - ((h % 28) + 2) * 86_400_000 - (h % 23) * 3_600_000).toISOString();
    // 15.12: демо-сценарий «низкий сигнал» задаёт уровень явно (device_mgmt.rx_override), устранение его снимает
    const rx = row?.rx_override != null ? Number(row.rx_override) : t.serial === 'DAL-ONT-013' ? -27.6 : -(17 + (h % 70) / 10);
    const ago = last ? Math.max(0, Math.round((now - Date.parse(last)) / 60_000)) : null;
    const signal = !online ? null : rx <= RX_WARN_DBM ? 'weak' : 'ok';
    return {
      ...base, managed: true, online, state: online ? (signal === 'weak' ? 'weak_signal' : 'online') : last ? 'offline' : 'never',
      state_label: online ? (signal === 'weak' ? 'На связи, слабый сигнал' : 'На связи') : last ? 'Не на связи' : 'Ни разу не выходил на связь',
      explain: online && signal === 'weak' ? `Оптический сигнал ${rx.toFixed(1)} дБм — ниже порога ${RX_WARN_DBM} дБм. Проверить коннектор в ОРК и патч-корд в квартире.` : why,
      last_inform_at: last, last_inform_ago_min: ago,
      firmware: FIRMWARE[t.spec_id ?? ''] ?? 'V1.0.0',
      uptime_s: online ? Math.round((now - Date.parse(bootAt)) / 1000) : null,
      boot_at: online ? bootAt : null,
      optics: online ? { rx_dbm: Math.round(rx * 10) / 10, tx_dbm: Math.round((2 + (h % 15) / 10) * 10) / 10, rx_warn_dbm: RX_WARN_DBM, signal } : null,
      wan_ip: online ? `100.64.${((h >>> 8) % 250) + 1}.${(h % 250) + 2}` : null,
      diagnostics,
    };
  }

  const HOST_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,})$/i;
  const diag = (ctx: Ctx, d: { serial: string; kind: 'ping' | 'reboot' | 'inform'; target?: string | null; sent?: number | null; received?: number | null; avg_ms?: number | null; ok: boolean; result: string; at: string }) =>
    db.prepare('INSERT INTO device_diag(serial, kind, target, sent, received, avg_ms, ok, result, at, actor) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(d.serial, d.kind, d.target ?? null, d.sent ?? null, d.received ?? null, d.avg_ms ?? null, d.ok ? 1 : 0, d.result, d.at, ctx.actor ?? null);
  const managedDevice = (serial: string) => {
    const st = deviceStatus(serial);
    if (!st.managed) fail('DEVICE_NOT_MANAGED', `${st.serial}: ${st.explain}`, { ont_serial: st.serial });
    return st;
  };
  const markOnline = (serial: string, at: string, note: string) =>
    db.prepare(`INSERT INTO device_mgmt(serial, online, last_inform_at, boot_at, note, updated_at) VALUES(?,1,?,?,?,?) ON CONFLICT(serial) DO UPDATE SET online = 1, last_inform_at = excluded.last_inform_at, boot_at = excluded.boot_at, note = excluded.note, updated_at = excluded.updated_at`)
      .run(serial, at, at, note, at);

  /** IP Ping Diagnostics: пинг отправляет сам роутер абонента, результат возвращается в ACS. */
  function runPing(ctx: Ctx, input: { ont_serial: string; host?: string; count?: number }) {
    return tx(db, () => {
      const st = managedDevice(input.ont_serial);
      const host = String(input.host ?? '1.1.1.1').trim();
      if (!HOST_RE.test(host)) fail('VALIDATION_ERROR', `Адрес для пинга «${host}»: нужен IP (1.1.1.1) или домен (dalacom.kz).`, { host });
      const count = input.count ?? 4;
      if (!Number.isInteger(count) || count < 1 || count > 20) fail('VALIDATION_ERROR', 'count: от 1 до 20.', { count });
      const at = nowIso();
      let r: { ok: boolean; received: number; avg_ms: number | null; result: string; delivered: boolean };
      if (!st.online) {
        r = { ok: false, delivered: false, received: 0, avg_ms: null,
          result: `ACS не достучался до роутера: Connection Request без ответа. ${st.last_inform_at ? `Последний Inform ${fmtAgo(st.last_inform_ago_min ?? 0)}` : 'Роутер ни разу не выходил на связь'}.` };
      } else {
        const hh = hashOf(st.serial + host);
        const weak = st.optics?.signal === 'weak';
        const avg = Math.round((6 + (hh % 120) / 10 + (weak ? 35 : 0)) * 10) / 10;
        const lost = weak ? Math.min(count - 1, Math.max(1, Math.round(count / 4))) : 0;
        r = { ok: lost === 0, delivered: true, received: count - lost, avg_ms: avg,
          result: `Отправлено ${count}, получено ${count - lost}${lost ? ` (потери ${Math.round((lost / count) * 100)}%)` : ''}, средняя задержка ${avg} мс.` };
      }
      diag(ctx, { serial: st.serial, kind: 'ping', target: host, sent: count, received: r.received, avg_ms: r.avg_ms, ok: r.ok, result: r.result, at });
      logEvent(ctx, { action: 'device_ping', ont_serial: st.serial, summary: `Пинг с ${st.serial} до ${host}: ${r.result}`, data: { host, sent: count, received: r.received, avg_ms: r.avg_ms, delivered: r.delivered } });
      // Поле ok зарезервировано конвертом MCP-ответа ({ok:true,...}); результат пинга — passed
      return { ont_serial: st.serial, host, sent: count, received: r.received, delivered: r.delivered, avg_ms: r.avg_ms, passed: r.ok, result: r.result,
        parameter: 'Device.IP.Diagnostics.IPPing', message: r.result };
    });
  }

  /** RPC Reboot через ACS. Перезагрузить можно только роутер на связи. */
  function rebootDevice(ctx: Ctx, input: { ont_serial: string }) {
    return tx(db, () => {
      const st = managedDevice(input.ont_serial);
      if (!st.online) fail('DEVICE_OFFLINE', `${st.serial} не на связи — команду перезагрузки доставить нельзя. ${st.explain}`, { ont_serial: st.serial, last_inform_at: st.last_inform_at });
      const at = nowIso();
      markOnline(st.serial, at, 'Перезагружен через ACS');
      const result = 'Роутер перезагрузился и прислал Inform «1 BOOT, M Reboot» — снова на связи.';
      diag(ctx, { serial: st.serial, kind: 'reboot', ok: true, result, at });
      logEvent(ctx, { action: 'device_rebooted', ont_serial: st.serial, summary: `Перезагрузка ${st.serial} через ACS: ${result}`, data: { rpc: 'Reboot' } });
      return { ont_serial: st.serial, rebooted: true, message: result };
    });
  }

  /** Симулятор: роутер вышел на связь (включили питание) и прислал Inform «1 BOOT». */
  function simulateDeviceInform(ctx: Ctx, input: { ont_serial: string; note?: string }) {
    return tx(db, () => {
      const st = managedDevice(input.ont_serial);
      if (st.online) {
        const reset = applyPendingWifi(ctx, st.serial, nowIso());
        return { idempotent: !reset, ont_serial: st.serial, online: true, wifi_reset: reset, message: `${st.serial} уже на связи.${reset ? ' Wi-Fi сброшен на наклейку — ONT свободен для нового жильца.' : ''}` };
      }
      if (st.explain.startsWith('Авария')) fail('DEVICE_OFFLINE', `${st.serial}: ${st.explain} Сначала устраните аварию.`, { ont_serial: st.serial });
      const at = nowIso();
      markOnline(st.serial, at, input.note ?? 'Вышел на связь');
      const result = `Inform «1 BOOT» от ${st.serial}: роутер снова на связи${input.note ? ` (${input.note})` : ''}.`;
      diag(ctx, { serial: st.serial, kind: 'inform', ok: true, result, at });
      logEvent(ctx, { action: 'device_inform', ont_serial: st.serial, source: 'simulator', summary: result, data: { event: '1 BOOT' } });
      const reset = applyPendingWifi(ctx, st.serial, at);
      return { idempotent: false, ont_serial: st.serial, online: true, wifi_reset: reset, message: result + (reset ? ' Wi-Fi сброшен на наклейку — ONT свободен для нового жильца.' : '') };
    });
  }

  /* ───────────── Обследование нового адреса: «Требуется проверка» → «Техническая возможность есть» ───────────── */

  /**
   * Техник обследовал адрес и подтверждает: координаты, число квартир, сплиттер и сколько портов ОРК заводим в линию.
   * Система создаёт цепочку учёта: свободный PON-порт OLT → сплиттер → ОРК дома → порты; подъезд и квартиры в справочнике;
   * привязывает заказы адреса к квартирам. Повтор для уже подтверждённого адреса ничего не создаёт.
   */
  function confirmSurvey(ctx: Ctx, input: { address_id: string; apartments?: number; floors?: number; splitter_ratio?: '1x4' | '1x8' | '1x16'; lit_ports?: number;
    lat?: number; lon?: number; accuracy_m?: number; rka_id?: string | null; note?: string | null }) {
    return tx(db, () => {
      const a = q.address(input.address_id) ?? fail('ADDRESS_NOT_FOUND', `Адрес ${input.address_id} не найден.`, { address_id: input.address_id });
      if (a.feasibility === 'confirmed' && a.serving_box_id) {
        const box = q.box(a.serving_box_id)!;
        return { idempotent: true, address_id: a.id, box_id: box.id, box_name: box.name, feasibility: 'available',
          message: `Адрес ${a.id} уже обследован: обслуживает ${box.name}. Повторное обследование ничего не создало.` };
      }
      // Шкаф известен по исполнительной схеме: обследование подтверждает его, новая сеть не создаётся.
      if (a.serving_box_id) {
        const box = q.box(a.serving_box_id)!;
        const lit = boxCounts(q.ports(box.id)).lit;
        if (!lit) fail('VALIDATION_ERROR', `${box.name}: по схеме нет портов, заведённых в линию, — подтвердить подключение нельзя.`, { address_id: a.id, box_id: box.id });
        if (input.lat != null && (input.lat < 40.5 || input.lat > 55.5 || input.lon == null || input.lon < 46 || input.lon > 87.5)) {
          fail('VALIDATION_ERROR', `Координаты ${input.lat}, ${input.lon} вне Казахстана.`, { lat: input.lat, lon: input.lon });
        }
        const at = nowIso();
        const bld = buildingOf(a.location_id);
        if (bld && input.lat != null) {
          db.prepare(`UPDATE locations SET lat = ?, lon = ?, geo_source = 'gps', geo_accuracy_m = ?, geo_measured_at = ?, geo_status = 'confirmed', updated_at = ? WHERE id = ?`)
            .run(input.lat, input.lon!, input.accuracy_m ?? null, at.slice(0, 10), at, bld.id);
          db.prepare(`INSERT INTO geo_history(object_type, object_id, lat, lon, prev_lat, prev_lon, source, accuracy_m, at, actor) VALUES('building',?,?,?,?,?, 'gps', ?,?,?)`)
            .run(bld.id, input.lat, input.lon!, bld.lat, bld.lon, input.accuracy_m ?? null, at, ctx.actor ?? null);
        }
        db.prepare(`UPDATE addresses SET feasibility = 'confirmed', lat = coalesce(?, lat), lon = coalesce(?, lon), note = ? WHERE id = ?`)
          .run(input.lat ?? null, input.lon ?? null, input.note ?? `Обследован ${at.slice(0, 10)}: подключение от ${box.name} (по исполнительной схеме) подтверждено`, a.id);
        const orders = db.prepare(`SELECT id FROM orders WHERE address_id = ?`).all(a.id) as Array<{ id: string }>;
        logEvent(ctx, { action: 'survey_confirmed',
          summary: `Адрес обследован: ${bld?.full_name ?? a.name}. Подключение от ${box.name} по исполнительной схеме подтверждено, в линии ${lit} портов. Техническая возможность подтверждена.`,
          data: { address: a.id, box: box.id, lit, from_scheme: true, orders: orders.map((o) => o.id) },
          entity: { resource: { id: box.id, '@type': 'Equipment', resourceSpecification: { id: box.spec_id } } } });
        wfm.hooks.surveyed(ctx, a.id);
        return { idempotent: false, address_id: a.id, box_id: box.id, box_name: box.name, lit_ports: lit, from_scheme: true, orders_linked: orders.map((o) => o.id), feasibility: 'available',
          message: `Обследование подтверждено: ${a.name} — подключение от ${box.name} (по исполнительной схеме). Заказы адреса можно подключать.` };
      }
      // ОРК по пакету — 1×8 (README пакета «Что в макете условно»: 18 ОРК 1×8): ОРК на 18 портов и другие сплиттеры обследование не создаёт
      const ratio = input.splitter_ratio ?? '1x8';
      if (ratio !== '1x8') fail('VALIDATION_ERROR', `ОРК — 1×8: сплиттер ${ratio.replace('x', '×')} в ОРК не ставится.`, { splitter_ratio: ratio });
      const outputs = 8;
      const BOX_PORTS = 8;
      const lit = input.lit_ports ?? outputs;
      const apartments = input.apartments ?? 8;
      const floors = input.floors ?? Math.max(1, Math.ceil(apartments / 4));
      if (!Number.isInteger(lit) || lit < 1 || lit > outputs) fail('VALIDATION_ERROR', `lit_ports: от 1 до ${outputs} (ОРК 1×8 — ${BOX_PORTS} портов).`, { lit_ports: lit });
      if (!Number.isInteger(apartments) || apartments < 1 || apartments > 200) fail('VALIDATION_ERROR', 'apartments: от 1 до 200.', { apartments });
      if (input.lat != null && (input.lat < 40.5 || input.lat > 55.5 || input.lon == null || input.lon < 46 || input.lon > 87.5)) {
        fail('VALIDATION_ERROR', `Координаты ${input.lat}, ${input.lon} вне Казахстана.`, { lat: input.lat, lon: input.lon });
      }
      const bld = buildingOf(a.location_id) ?? fail('ADDRESS_NOT_FOUND', `У адреса ${a.id} нет дома в адресном справочнике.`, { address_id: a.id });
      const at = nowIso();
      // Шкафа нет и на схеме: следующий свободный PON-порт OLT, новый сплиттер и ОРК
      const olt = db.prepare('SELECT * FROM olts ORDER BY id LIMIT 1').get() as { id: string; name: string };
      const ponNo = ((db.prepare('SELECT max(number) n FROM olt_ports WHERE olt_id = ?').get(olt.id) as { n: number | null }).n ?? 0) + 1;
      const ponId = `${olt.id}/PON-${String(ponNo).padStart(2, '0')}`;
      const n = (t: string, pre: string) => ((db.prepare(`SELECT max(CAST(substr(id, ${pre.length + 1}) AS INTEGER)) n FROM ${t} WHERE id LIKE ?`).get(`${pre}%`) as { n: number | null }).n ?? 0) + 1;
      const splId = `SPL-${String(n('splitters', 'SPL-')).padStart(2, '0')}`;
      const boxNo = n('boxes', 'ORK-');
      const boxId = `ORK-${String(boxNo).padStart(2, '0')}`;
      const odf = (db.prepare('SELECT id FROM odfs ORDER BY id DESC LIMIT 1').get() as { id: string } | undefined)?.id ?? null;
      const specSpl = `SPL-${ratio}`;
      db.prepare('INSERT INTO olt_ports VALUES(?,?,?,?,?)').run(ponId, olt.id, `PON-${String(ponNo).padStart(2, '0')}`, 1, ponNo);
      const odfPort = odf ? ((db.prepare('SELECT max(odf_port) m FROM splitters WHERE odf_id = ?').get(odf) as { m: number | null }).m ?? 0) + 1 : null;
      db.prepare('INSERT INTO splitters(id, name, ratio, outputs, olt_port_id, odf_id, spec_id, odf_port) VALUES(?,?,?,?,?,?,?,?)').run(splId, splId, ratio, outputs, ponId, odf, q.spec(specSpl) ? specSpl : null, odfPort);
      // Справочник: подъезд и квартиры (из обследования)
      const code = bld.id.replace(/^LOC-B-/, '');
      const entId = `LOC-E-${code}-1`;
      if (!q.loc(entId)) {
        db.prepare(`INSERT INTO locations(id, parent_id, level, name, full_name, rka_id, origin, number, lat, lon, geo_source, geo_accuracy_m, geo_measured_at, geo_status, updated_at)
                    VALUES(?,?, 'entrance', 'Подъезд 1', ?, NULL, 'survey', '1', ?,?,?,?,?,?,?)`)
          .run(entId, bld.id, `${bld.full_name}, подъезд 1`, input.lat ?? bld.lat, input.lon ?? bld.lon, input.lat != null ? 'gps' : bld.geo_source, input.accuracy_m ?? bld.geo_accuracy_m,
            at.slice(0, 10), (input.lat ?? bld.lat) != null ? 'confirmed' : 'unconfirmed', at);
        for (let apt = 1; apt <= apartments; apt++) {
          const floor = Math.min(floors, Math.floor((apt - 1) / Math.ceil(apartments / floors)) + 1);
          db.prepare(`INSERT INTO locations(id, parent_id, level, name, full_name, rka_id, origin, floor, number, lat, lon, geo_source, geo_accuracy_m, geo_measured_at, geo_status, updated_at)
                      VALUES(?,?, 'unit', ?, ?, ?, 'survey', ?, ?, ?,?,?,?,?,?,?)`)
            .run(`LOC-U-${code}-${String(apt).padStart(3, '0')}`, entId, `кв. ${apt}`, `${bld.full_name}, кв. ${apt}`, input.rka_id ? `${input.rka_id}-${String(apt).padStart(3, '0')}` : null,
              floor, String(apt), input.lat ?? bld.lat, input.lon ?? bld.lon, input.lat != null ? 'gps' : bld.geo_source, input.accuracy_m ?? bld.geo_accuracy_m, at.slice(0, 10),
              (input.lat ?? bld.lat) != null ? 'confirmed' : 'unconfirmed', at);
        }
      }
      if (input.lat != null) {
        db.prepare(`UPDATE locations SET lat = ?, lon = ?, geo_source = 'gps', geo_accuracy_m = ?, geo_measured_at = ?, geo_status = 'confirmed', updated_at = ? WHERE id = ?`)
          .run(input.lat, input.lon!, input.accuracy_m ?? null, at.slice(0, 10), at, bld.id);
        db.prepare(`INSERT INTO geo_history(object_type, object_id, lat, lon, prev_lat, prev_lon, source, accuracy_m, at, actor) VALUES('building',?,?,?,?,?, 'gps', ?,?,?)`)
          .run(bld.id, input.lat, input.lon!, bld.lat, bld.lon, input.accuracy_m ?? null, at, ctx.actor ?? null);
      }
      if (input.rka_id) db.prepare('UPDATE locations SET rka_id = ? WHERE id = ? AND rka_id IS NULL').run(input.rka_id, bld.id);
      db.prepare('INSERT INTO boxes(id, name, spec_id, capacity, splitter_id, location_id, location) VALUES(?,?,?,?,?,?,?)')
        .run(boxId, `ОРК-${String(boxNo).padStart(2, '0')}`, 'ORKSPN-1x8', BOX_PORTS, splId, entId, `${bld.full_name} (обследование)`);
      for (let k = 1; k <= BOX_PORTS; k++) {
        db.prepare(`INSERT INTO box_ports(id, box_id, number, splitter_output, condition, state, updated_at) VALUES(?,?,?,?, 'ok', 'free', ?)`)
          .run(`${boxId}-P${String(k).padStart(2, '0')}`, boxId, k, k <= lit ? k : null, at);
      }
      const glat = input.lat ?? bld.lat, glon = input.lon ?? bld.lon;
      if (glat != null && glon != null) {
        db.prepare('INSERT INTO geo_points VALUES(?,?,?,?,?,?,?,?)').run('box', boxId, glat - 0.00012, glon, input.lat != null ? 'gps' : 'survey', input.accuracy_m ?? 10, at, ctx.actor ?? null);
      }
      // Точка обслуживания: подъезд, ОРК, техническая возможность подтверждена; заказы — к квартирам
      db.prepare(`UPDATE addresses SET location_id = ?, entrance = '1', serving_box_id = ?, feasibility = 'confirmed', lat = coalesce(?, lat), lon = coalesce(?, lon), note = ? WHERE id = ?`)
        .run(entId, boxId, glat, glon, input.note ?? `Обследован ${at.slice(0, 10)}: обслуживает ${boxId}`, a.id);
      const orders = db.prepare(`SELECT id, apartment FROM orders WHERE address_id = ? AND unit_id IS NULL`).all(a.id) as Array<{ id: string; apartment: string | null }>;
      for (const o of orders) {
        if (o.apartment && Number(o.apartment) <= apartments) db.prepare('UPDATE orders SET unit_id = ? WHERE id = ?').run(`LOC-U-${code}-${o.apartment.padStart(3, '0')}`, o.id);
      }
      logEvent(ctx, { action: 'survey_confirmed',
        summary: `Адрес обследован: ${bld.full_name}. Заведены ${ponId} → ${splId} (${ratio.replace('x', '×')}) → ${boxId}, в линии ${lit} из ${BOX_PORTS} портов; квартир ${apartments}. Техническая возможность подтверждена.`,
        data: { address: a.id, olt_port: ponId, splitter: splId, box: boxId, lit, apartments, orders: orders.map((o) => o.id) },
        entity: { resource: { id: boxId, '@type': 'Equipment', resourceSpecification: { id: 'ORKSPN-1x8' }, place: [{ id: entId }] } } });
      wfm.hooks.surveyed(ctx, a.id);
      return { idempotent: false, address_id: a.id, olt_port: ponId, splitter_id: splId, box_id: boxId, box_name: `ОРК-${String(boxNo).padStart(2, '0')}`, lit_ports: lit,
        apartments, entrance_id: entId, orders_linked: orders.map((o) => o.id), feasibility: 'available',
        message: `Обследование подтверждено: ${bld.full_name} обслуживает ОРК-${String(boxNo).padStart(2, '0')} (${lit} портов в линии). Заказы адреса можно подключать.` };
    });
  }

  /* ───────────── Снимок для дашборда ───────────── */

  function snapshot() {
    expireDue();                                  // меняет данные — до снимка
    snap = { path: new Map(), node: new Map() };
    try { return readSnapshot(); } finally { snap = null; }
  }
  function readSnapshot() {
    const boxes = (db.prepare('SELECT id FROM boxes ORDER BY id').all() as Array<{ id: string }>).map(({ id }) => {
      const b = q.box(id)!;
      const ports = q.ports(id);
      return {
        id: b.id, name: b.name, capacity: b.capacity, spec_id: b.spec_id, location: b.location, location_id: b.location_id, path: networkPath(id),
        counts: boxCounts(ports),
        ports: ports.map((p) => {
          const unit = q.loc(p.unit_id);
          return { id: p.id, number: p.number, splitter_output: p.splitter_output, condition: p.condition,
            apartment: unit?.number ?? (p.order_id ? (q.order(p.order_id)?.apartment ?? null) : null), unit_id: p.unit_id,
            state: displayState(p), available: bookable(p), blocked_by: (() => { const b = blockedResource(p); return b ? blockText(b) : null; })(), order_id: p.order_id, ont_serial: p.ont_serial, reserved_until: p.reserved_until,
            line_id: lineIdOf(p), updated_at: p.updated_at };
        }),
        incidents: activeIncidentsFor(id),
      };
    });
    const addresses = (db.prepare('SELECT id FROM addresses ORDER BY id').all() as Array<{ id: string }>).map(({ id }) => ({
      ...checkAddress(id), serving_box_id: q.address(id)!.serving_box_id,
    }));
    // 14.12: demo — сохранённый демонстрационный сценарий (фильтр «Все / Рабочие / Демонстрационные»); рабочие — то, что создано на демонстрации
    const orders = (db.prepare('SELECT id FROM orders ORDER BY created_at, id').all() as Array<{ id: string }>).map(({ id }) => ({ ...getOrderStatus(id), demo: isDemoOrder(id) }));
    // 14.12: партии из импорта на складе — облегчённо (без истории): 5 000+ устройств не утяжеляют каждое обновление дашборда
    const terminals = (db.prepare('SELECT * FROM terminals ORDER BY kind, serial').all() as unknown as TerminalRow[]).map((t) => (t.batch_id && ['in_stock', 'ready_for_reuse'].includes(t.status)
      ? { serial: t.serial, kind: t.kind, model: t.model, status: t.status, status_label: LABEL_RU.terminal[t.status], spec: t.spec_id ? { id: t.spec_id, name: t.model, attrs: {} } : null,
          qr_payload: t.qr_payload, ownership: t.ownership, ownership_label: LABEL_RU.ownership[t.ownership], location: locationOf(t), order_id: null, installer: null, address: null, unit: null,
          apartment: null, box: null, port: null, line_id: null, updated_at: t.updated_at, history: [], batch_id: t.batch_id, light: true }
      : getTerminal(t.serial)));
    const events = (db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 80').all() as Array<Record<string, unknown>>)
      .map((e) => ({ ...e, data: e.data ? JSON.parse(String(e.data)) : null }));
    const incidents = db.prepare(`SELECT * FROM incidents ORDER BY started_at DESC`).all();
    const installers = db.prepare('SELECT id, name FROM installers ORDER BY id').all();
    const locations = (db.prepare(`SELECT * FROM locations WHERE level <> 'unit' ORDER BY id`).all() as unknown as LocationRow[]).map(locView)
      .map((l) => ({ ...l, parent_id: q.loc(l.id)!.parent_id }));
    const units = (db.prepare(`SELECT * FROM locations WHERE level = 'unit' ORDER BY parent_id, CAST(number AS INTEGER)`).all() as unknown as LocationRow[])
      .map((u) => ({ id: u.id, parent_id: u.parent_id, number: u.number, floor: u.floor, rka_id: u.rka_id, full_name: u.full_name, line: unitLine(u.id) }));
    return {
      version: stateVersion(db), generated_at: nowIso(), mode: 'simulator' as const, addresses, boxes, orders, terminals, events, incidents, installers,
      oss_counts: {
        faults_open: (db.prepare(`SELECT count(*) n FROM service_problems WHERE status IN ('acknowledged','inProgress','held','pending','resolved')`).get() as { n: number }).n, // как KPI «Активные аварии»: ожидающие подтверждения — тоже в работе диспетчера
        dsc_open: (db.prepare(`SELECT count(*) n FROM discrepancies WHERE state = 'open'`).get() as { n: number }).n,
        limited: (db.prepare(`SELECT count(*) n FROM services WHERE commercial_block = 1 AND status = 'active'`).get() as { n: number }).n,
      },
      work_orders: wfm.listWorkOrders().map((v) => ({ demo: isDemoWorkOrder(v.id) || isDemoOrder(v.order_id), id: v.id, order_id: v.order_id, category: v.category, state: v.state, state_label: v.state_label,
        installer_id: v.assignment?.installer_id ?? null, installer_name: v.assignment?.installer_name ?? null, start: v.assignment?.start ?? null,
        jeopardy: v.jeopardy?.text ?? null, needs_pickup: !!v.characteristic.needs_pickup })),
      locations, units, catalog: getCatalog(), bus: busStats(), map: mapObjects(), stock: { ...stockOverview(), ...installerStock() }, devices: Object.fromEntries((db.prepare("SELECT serial FROM terminals WHERE status = 'installed'").all() as Array<{ serial: string }>).map(({ serial }) => [serial, deviceStatus(serial)])), reservation_ttl_min: reservationTtlMin(),
    };
  }

  // 15.12: «Сеть → Обзор» — агрегатор поверх техучёта, аварий, ACS и УТО (своих данных не хранит)
  const netOverview = createNetOverview(db, {
    blockedResource: (p) => blockedResource(p as unknown as PortRow), networkPath: (b) => networkPath(b) as never, ontFault, deviceStatus: (s) => deviceStatus(s) as never,
    checkAddress: (id) => checkAddress(id) as never, faults: () => assurance.faults() as never, workOrders: () => wfm.listWorkOrders() as never, expireDue,
  });

  // 15.12: конструктор сети — заведение и правка сети через интерфейс техучёта
  const netEdit = createNetEdit(db, { logEvent, tx: <T>(fn: () => T) => tx(db, fn) });
  netEditRef = netEdit;
  // 15.12: «Атлас сети» — карта, карточки, трассировка; те же расчёты, что обзор и техвозможность
  const atlas = createAtlas(db, { ta: assurance.ta as never, net: netOverview as never, checkAddress: (id) => checkAddress(id), deviceStatus: (s) => deviceStatus(s), faults: () => assurance.faults() as never,
    logEvent: (c, e) => logEvent(c, e), tx: <T>(fn: () => T) => tx(db, fn), fibers: (c) => netEdit.fibers(c) });

  return {
    netOverview, atlas, netEdit, checkAddress, connectedAddresses, findLocation, resolveQr, reservePort, releaseReservation, cancelOrder, issueTerminal, confirmInstallation, confirmTerminalReturn,
    submitActivationResult, simulateActivation, registerOrder, getTerminal, getOrderStatus, listTerminals,
    replaceTerminal, simulateNetworkIncident, submitServiceEvent, getCatalog, getEventFeed, busStats, publishOutbox, expireDue,
    tmfGeographicAddress, tmfGeographicLocation, tmfResource, mapObjects,
    tmfService, listTmfServices, createServiceOrder, getServiceOrder, listServiceOrders, processServiceOrders, registerHub, deleteHub, deliverTmf, tmfDeliveryStats, setGeoLocation, confirmSurvey, confirmScheme,
    receiveTerminals, transferTerminals, installerStock, inventoryCount, addOlt, stockOverview,
    deviceStatus, runPing, rebootDevice, simulateDeviceInform, snapshot, wfm, assurance, receiveDismantled, diagnoseTerminal,
    compatibleStockOnt, importTemplate, importPreview, importConfirm, batches, issueBulk, acceptMove, transferToInstaller, returnToWarehouse, moveWarehouse, movesList, personalStock, utoDashboard, utoList, checkOntReplenish,
    checkSerial, receiveStockMaterials, warehouseMaterials, writeOffTerminal, requestReturn, discrepancies, receiptConditions: () => RECEIPT_CONDITIONS, specCharacteristics, dimensionsOf, tmfStatesOf,
    qualify, demandWithoutCoverage, receiveVisitAppointment, visitRequests, runDueTests,
  };
}

export type Service = ReturnType<typeof createService>;
export { DomainError };
