/** Коды отказов — стабильный контракт для команд заказов, УТО и сетевого стенда. */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'ADDRESS_NOT_FOUND'
  | 'ORDER_NOT_FOUND'
  | 'INSTALLER_NOT_FOUND'
  | 'TERMINAL_NOT_FOUND'
  | 'PORT_NOT_FOUND'
  | 'ELEMENT_NOT_FOUND'
  | 'REQUIRES_CHECK'
  | 'NO_FREE_PORTS'
  | 'RESOURCE_NOT_AVAILABLE'
  | 'ORDER_CANCELLED'
  | 'ORDER_ADDRESS_MISMATCH'
  | 'ORDER_ALREADY_EXISTS'
  | 'TERMINAL_UNAVAILABLE'
  | 'TERMINAL_KIND_NOT_SUPPORTED'
  | 'ORDER_HAS_OTHER_TERMINAL'
  | 'PORT_NOT_RESERVED_FOR_ORDER'
  | 'TERMINAL_ORDER_MISMATCH'
  | 'INSTALLATION_CONFIRMED'
  | 'INSTALLATION_CONFLICT'
  | 'NO_RESERVATION'
  | 'TERMINAL_INSTALLED'
  | 'RETURN_CONFLICT'
  | 'NOT_INSTALLED'
  | 'ONT_OFFLINE' | 'SERIAL_MISMATCH' | 'BATCH_ALREADY_POSTED' | 'NOT_ENOUGH_STOCK' | 'TERMINAL_NOT_OWNED'
  | 'EVENT_CONFLICT'
  | 'EVENT_BEFORE_INSTALLATION'
  | 'ONT_MISMATCH'
  | 'LINE_ALREADY_INSTALLED'
  | 'UNIT_HAS_LINE'
  | 'UNIT_OCCUPIED'
  | 'WIFI_RESET_PENDING'
  | 'PROFILE_EXCEEDS_ONT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'TERMINAL_EXISTS'
  | 'DEVICE_OFFLINE'
  | 'DEVICE_NOT_MANAGED'
  | 'NO_VISIT_REQUEST'
  | 'VISIT_ALREADY_SCHEDULED'
  | 'SLOT_TAKEN';

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { ok: false, error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export const fail = (code: ErrorCode, message: string, details?: Record<string, unknown>): never => {
  throw new DomainError(code, message, details);
};
