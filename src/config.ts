import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
const env = process.env;

export const PORT = Number(env.PORT ?? 8787);
export const PUBLIC_URL = (env.PUBLIC_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
export const DB_FILE = env.DB_FILE ?? join(ROOT, "data", "dalacom.db");
export const SPECS_DIR = join(ROOT, "specs");

/** ── Billing rules (all configurable through environment variables) ── */
export const BILLING = {
  /** ISO 4217 currency; minor unit = 1/100 (tiyn). All amounts are stored as integers in minor units. */
  currency: env.CURRENCY ?? "KZT",
  minorPerMajor: 100,
  /** Billing time zone: period boundaries, bill dates and due dates are local dates in this zone. */
  timeZone: env.BILLING_TZ ?? "Asia/Almaty",
  /** Postpaid: the month runs from the connection day (user, 10.12.2026: 13.12 → 13.12–12.01), the bill is issued the day after
   *  the month and is payable within this many days, 23:59 local (bill 13.01 → due 22.01 — the 9 days of the former 1st → 10th). */
  dueAfterDays: Number(env.POSTPAID_DUE_AFTER_DAYS ?? 9),
  /** Rounding of prorated amounts and taxes: half-up | half-even | down | up */
  roundingMode: (env.ROUNDING_MODE ?? "half-up") as "half-up" | "half-even" | "down" | "up",
  /** Rounding step in minor units: 1 = to the tiyn, 100 = to the whole tenge */
  roundingUnitMinor: Number(env.ROUNDING_UNIT_MINOR ?? 1),
  /** VAT 16 % (Tax Code of the RK from 01.01.2026). Catalog prices are WITHOUT VAT; VAT is added and shown separately (blueprint №26). */
  vatRateBp: Number(env.VAT_RATE_BP ?? 1600),
  vatIsDemo: false,
  /** Prepaid: retry a rejected period debit automatically after a top-up */
  autoDebitOnTopup: (env.AUTO_DEBIT_ON_TOPUP ?? "true") === "true",
};

/** ── Dunning (TMFS005: the bill cycle defines the dates of usage limitation measures) ── */
export const DUNNING = {
  /** postpaid: minimal access N days after the due date (blueprint: 15; 0 = the day after the due date) */
  graceDays: Number(env.POSTPAID_GRACE_DAYS ?? env.GRACE_DAYS ?? 15),
  /** overdue amount (KZT) below which access is not restricted */
  minRestrictDebtMinor: Math.round(Number(env.MIN_RESTRICT_DEBT_KZT ?? 0) * 100),
};

/**
 * ── Billing specification v1.2.1, §2 «Параметры» (Dalacom_billing_package_v1.2.1, 07.12.2026) ──
 * Every rule parameter is a setting, not a constant in code. OPEN questions are parameters or stubs, never decided here.
 */
const flag = (v: string | undefined, d: boolean) => (v === undefined ? d : /^(1|true|on|yes)$/i.test(v));
export const SPEC = {
  version: "1.2.1",
  /** TARIFF_NET: 356897 tiyn = 3 568,97 ₸ without VAT → 4 140,01 ₸ with VAT 16 % — the pilot price PO-PILOT-TEST (PO decision R4, 15.12.2026) */
  tariffNetMinor: Number(env.TARIFF_NET ?? 356897),
  /** VAT_RATE 0.16 (Tax Code of the RK from 01.01.2026) */
  vatRate: Number(env.VAT_RATE ?? 0.16),
  /** POSTPAID_CLOSE_AFTER_MIN_DAYS: 45 (doc «Hold 45 дней», FR-X-05: Financial Hold ends on day 46) — a postpaid contract on minimal access for this many days with the debt unpaid is closed
   *  (TMF622 delete, terminationReason NON_PAYMENT), the debt stays on the account for collection (user, 10.12.2026; Hold doc S3/FR-X-05) */
  postpaidCloseAfterMinDays: Number(env.POSTPAID_CLOSE_AFTER_MIN_DAYS ?? 45),
  /** POSTPAID_AUTO_CLOSE: on | off (default off — business decision 13.12.2026: no automatic termination for debt until the rule is
   *  confirmed). Off: on day 46 billing opens an exception NONPAYMENT_REVIEW for a responsible employee, who confirms the
   *  disconnection or keeps the contract. The console setting postpaid_auto_close (admin, with basis and approval number) overrides */
  postpaidAutoClose: String(env.POSTPAID_AUTO_CLOSE ?? "off") === "on",
  /** POSTPAID_GRACE_DAYS: 15 — OPEN (question №26: 15 days or 0) */
  postpaidGraceDays: Number(env.POSTPAID_GRACE_DAYS ?? env.GRACE_DAYS ?? 15),
  /** PREPAID_RECHECK_TIME: 23:59 (D-03) */
  prepaidRecheckTime: env.PREPAID_RECHECK_TIME ?? "23:59",
  /** MODE_ORDER_MAX_RETRIES: attempts in one series (D-01) */
  modeOrderMaxRetries: Number(env.MODE_ORDER_MAX_RETRIES ?? 5),
  /** MODE_RECHECK_TIME: 00:00 — nightly recheck of access modes, a new series of orders (decided 07.12) */
  modeRecheckTime: env.MODE_RECHECK_TIME ?? "00:00",
  /** MIN_ACCESS_SPEED_MBPS: 1 Mbit/s to the whole internet, the whitelist at full speed; profile and list are kept by OSS */
  minAccessSpeedMbps: Number(env.MIN_ACCESS_SPEED_MBPS ?? 1),
  /** MIN_ACCESS_PAID: false — minimal access is free */
  minAccessPaid: flag(env.MIN_ACCESS_PAID, false),
  /** REMINDER_DAYS_BEFORE: 3 (assumption) */
  reminderDaysBefore: Number(env.REMINDER_DAYS_BEFORE ?? 3),
  /** TIMEZONE: UTC+5 (assumption) */
  timezone: "UTC+5",
  /** PRORATION_BASE: net — proration from the price without VAT, half-up to the tiyn, VAT on top (D-02) */
  prorationBase: "net" as const,
  /** OUTAGE_THRESHOLD_HOURS — OPEN (question №19): TMF656 events are only logged */
  outageThresholdHours: env.OUTAGE_THRESHOLD_HOURS ? Number(env.OUTAGE_THRESHOLD_HOURS) : null,
  /** ISSUE_ZERO_INVOICE: false — a 0 ₸ invoice is not issued, the period is shown in the statement (D-11) */
  issueZeroInvoice: flag(env.ISSUE_ZERO_INVOICE, false),
  /** REFUND_UNUSED_DAYS — OPEN (D-09): refund the unused days of a prepaid month on termination */
  refundUnusedDays: flag(env.REFUND_UNUSED_DAYS, false),
  /** PAYMENT_RELINK / PAYMENT_REVERSAL — OPEN (D-05): behind feature flags, off by default; a reason is mandatory, AuditLog */
  paymentRelink: flag(env.PAYMENT_RELINK, false),
  paymentReversal: flag(env.PAYMENT_REVERSAL, false),
  /** the daily jobs run day by day (00:00 and 23:59) when the business clock moves */
  jobs: flag(env.DAILY_JOBS, true),
};

/** Adjustments with |amount| above this value (KZT) need a supervisor's approval (four-eyes). */
export const ADJUSTMENT_APPROVAL_MINOR = Math.round(Number(env.ADJUSTMENT_APPROVAL_KZT ?? 5000) * 100);

/**
 * OSS integration.
 *  simulator — local simulator confirms commands (default)
 *  tech      — DALACOM tech-accounting module (TELCO IN A DAY): POST /api/integration/service-events with the billing token;
 *              activation results are read from its bus topic dalacom.service.inventory (consumer group "billing").
 *              Products without a linked tech order (characteristic techOrderId) still use the simulator.
 *  tmf       — the same module over TM Forum only: TMF641 ServiceOrder (modify accessMode / speedProfile) to its
 *              /tmf-api/serviceOrdering/v4; facts from TMF641 ServiceOrderStateChangeEvent and TMF638
 *              ServiceOperatingStatusChangeEvent on billing's listener (src/domain/tmfoss.ts). Products are linked to
 *              OSS services by TMF637 Product.realizingService; unlinked products still use the simulator.
 */
export const OSS = {
  mode: (env.OSS_MODE ?? "simulator") as "simulator" | "tech" | "tmf",
  techUrl: (env.TECH_URL ?? "http://localhost:4000").replace(/\/$/, ""),
  techToken: env.TECH_TOKEN ?? "demo-billing-token",
  /** OSS_MODE=tmf: the token OSS must send on its TMF641/TMF638 event callbacks to billing */
  eventToken: env.OSS_EVENT_TOKEN ?? "demo-oss-token",
  /** which OSS service (TMF638 Service.id) realizes the product of a tech order: "ORD-0901=SVC-ORD-0901,…" */
  serviceMap: Object.fromEntries((env.OSS_SERVICE_MAP ?? "ORD-0901=SVC-ORD-0901,ORD-0902=SVC-ORD-0902,ORD-2101=SVC-LINE-MNS146-003,ORD-2102=SVC-LINE-MNS146-008,ORD-2103=SVC-LINE-MNS146-017,ORD-0803=SVC-ORD-0801,ORD-0703=SVC-ORD-0701")
    .split(",").map((s) => s.trim().split("=").map((x) => x.trim().toUpperCase())).filter((kv) => kv.length === 2 && kv[0] && kv[1])) as Record<string, string>,
  retryBaseMs: Number(env.OSS_RETRY_BASE_MS ?? 3000),
  /** attempts of one access-mode series = MODE_ORDER_MAX_RETRIES (spec v1.2.1, D-01) */
  maxAttempts: Number(env.MODE_ORDER_MAX_RETRIES ?? env.OSS_MAX_ATTEMPTS ?? 5),
  pollMs: Number(env.TECH_POLL_MS ?? 1000),
  /** prepaid without money: speed is lowered to this profile, the line is not cut (agreed in the tech module contract) */
  welcomeProfile: env.WELCOME_PROFILE ?? "WELCOME-1M",
  /** restriction for non-payment (handoff2, OSS brief «Профили»): the service stays active, operatingStatus = limited —
   *  1 Мбит/с + the always-open whitelist; NOT the WELCOME-1M profile (that one is a flat without a contract / after disconnection).
   *  Sent to OSS as commercial_block / commercial_unblock. */
  limitedProfile: "limited",
};

/**
 * WFM (who and when does the field work). Business package «пакет OSS/WFM», WFM brief §«Связь с другими доменами»:
 * CRM takes the visit time and the assignment from WFM over TMF646 and gets the work orders over TMF697.
 *  own  — billing's own hourly slots and installer pick (appointments.ts, workorders.ts) — the demo without the tech module
 *  tech — the WFM of the DALACOM tech module: searchTimeSlot / workOrder / appointment there; billing keeps TMF697 / TMF646
 *         mirrors with the same ids; the installer app acts through /api/integration/wfm/… (src/domain/wfmTech.ts)
 */
export const WFM = {
  mode: (env.WFM_MODE ?? (env.OSS_MODE === "tech" ? "tech" : "own")) as "own" | "tech",
  /** the tech module accepts new service orders (ORD-…) from the order module only (its token «orders») */
  ordersToken: env.TECH_ORDERS_TOKEN ?? "demo-orders-token",
  /** the work specification of a connection with an ONT installation (TMF713 catalog of the tech module) */
  installSpec: env.WFM_INSTALL_SPEC ?? "WS-INSTALL-ONT",
  /** the visit after a failed remote autotest (OSS brief §10 «Без выезда») */
  fixSpec: env.WFM_FIX_SPEC ?? "WS-CONNECT-FIX",
  /** billing and the tech module share the ВПТС addresses (ADDR-MNS-…, 11.12): this is only for an old billing id of the illustrated
   *  map (MNS-h…) that the start-up migration could not move: "MNS-h65=ADDR-MNS-029,…". Nothing is guessed. */
  addressMap: Object.fromEntries((env.TECH_ADDRESS_MAP ?? "").split(",").map((s) => s.trim().split("=").map((x) => x.trim())).filter((kv) => kv.length === 2 && kv[0] && kv[1])) as Record<string, string>,
  pollMs: Number(env.WFM_POLL_MS ?? env.TECH_POLL_MS ?? 1000),
  /** 14.12 (решение 3): срок брони времени визита до заказа, мин — как DALACOM_SLOT_HOLD_MIN техучёта (30 по решению руководства 13.12);
   *  после срока бронь отменяется синхронно в WFM, CRM и биллинге */
  holdMin: Number(env.VISIT_HOLD_MIN ?? 30),
};

/**
 * Staff and system users (TMF632 Individual + TMF669 PartyRole + TMF672 PermissionSet, src/domain/staff.ts).
 *  ACCESS_CONTROL=on  — every change needs a signed-in employee (console session) or a system token; rights from TMF672.
 *  ACCESS_CONTROL=off — development and the automatic checks: a request without credentials acts as the system,
 *                       X-Operator: <login> picks an employee (and then that employee's rights apply).
 * System tokens (Authorization: Bearer …): the OSS sends events, the subscriber app and the public map place orders,
 * the bank posts payments, the MCP agent works for an operator.
 */
/** NODE_ENV=production: demo defaults are refused at start (server.ts), demo helpers are off */
export const PRODUCTION = env.NODE_ENV === "production";
export const ACCESS = {
  enforced: (env.ACCESS_CONTROL ?? "on") !== "off",
  sessionHours: Number(env.SESSION_HOURS ?? 12),
  /** demo logins are listed on the sign-in screen (admin/admin, the rest …/demo) */
  demoLogins: (env.DEMO_LOGINS ?? (PRODUCTION ? "off" : "on")) !== "off",
  /** SMS_DEMO=on: no SMS gateway yet (open question №18) — the code is shown in the app; off in production: the code only goes by SMS */
  smsDemo: (env.SMS_DEMO ?? (PRODUCTION ? "off" : "on")) !== "off",
  /** test payments and top-ups from the app (the money really comes from the payment channels, TMF676 by SYS-bank) */
  demoPayments: (env.DEMO_PAYMENTS ?? (PRODUCTION ? "off" : "on")) !== "off",
  /** sites allowed to call the API from a browser (CORS); default: this host and localhost / 127.0.0.1 on any port */
  corsOrigins: (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  tokens: {
    "SYS-app": env.APP_TOKEN ?? "demo-app-token",
    "SYS-bank": env.BANK_TOKEN ?? "demo-bank-token",
    "SYS-mcp": env.MCP_TOKEN ?? "demo-mcp-token",
  } as Record<string, string>,
};

/** Delay of the local OSS simulator before it confirms an access command (ms). */
export const OSS_SIM_DELAY_MS = Number(env.OSS_SIM_DELAY_MS ?? 400);
/** Background dunning / product status tick (ms). 0 disables it (tests call the tick explicitly through the clock API). */
export const TICK_MS = Number(env.TICK_MS ?? 30000);

/**
 * TMF676 v4.0.0 as published declares basePath "/payment/v4/" (the same as TMF672 and different from the
 * TMF676 user guide and the official CTK, which use /tmf-api/paymentManagement/v4). We serve the documented path.
 */
export const BASE_PATH_FIX: Record<string, string> = {
  TMF676: "/tmf-api/paymentManagement/v4",
  // Open API v5 files declare only the placeholder server "https://serverRoot"; the path follows the TMF630 v5 pattern /tmf-api/{apiName}/v5
  TMF672: "/tmf-api/rolesAndPermissionsManagement/v5",
  TMF736: "/tmf-api/revenueSharingAlgorithmManagement/v5",
  TMF737: "/tmf-api/revenueSharingReportManagement/v5",
  TMF738: "/tmf-api/revenueSharingModelManagement/v5",
};

/** Internal (non-TMF) project operations live under this prefix. */
export const INTERNAL_BASE = "/dalacom/v1";
