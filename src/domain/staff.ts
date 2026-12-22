/**
 * Billing staff and system users, strictly as TM Forum models them:
 *   TMF632 Individual (v4)            — the person (IND-kassir)
 *   TMF669 PartyRole (v4)             — the person's job in DALACOM billing (PR-kassir, name "Кассир", engagedParty → IND-kassir)
 *   TMF672 PermissionSpecification    — one action on one function (PSP-payment-write: function "payment", action "write")
 *   TMF672 PermissionSpecificationSet — what a job may do (PSS-cashier, involvementRole "Кассир")
 *   TMF672 PermissionSet              — the rights given to a user (PS-kassir: user.securityPrincipal → PR-kassir, granter → PR-admin)
 *   TMF672 CheckPermission            — "may this user do that?" (answer in characteristic permissionGranted)
 * Systems (OSS, subscriber app, bank, MCP agent) are TMF672 users with a ResourceRef security principal (SYS-oss …).
 * The rights are read from the PermissionSet documents on every request, so a change through TMF672 applies at once.
 * TM Forum does not define passwords or sessions: they are kept here as salted hashes (table credential / session).
 * Call the seed inside tx().
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ACCESS, DB_FILE, OSS } from "../config.ts";
import { clock } from "../clock.ts";
import { all, one, run } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import type { Operator } from "../actor.ts";
import { ref } from "./common.ts";
import { createParty, P, partyRef } from "./parties.ts";

const T672 = "TMF672";
export const R = {
  psp: [T672, "/permissionSpecification"] as const,
  pss: [T672, "/permissionSpecificationSet"] as const,
  ps: [T672, "/permissionSet"] as const,
  check: [T672, "/checkPermission"] as const,
};

/** the functions a billing user can be allowed to change (TMF672 PermissionSpecification.function, action "write") */
export const FUNCTIONS: Record<string, string> = {
  account: "Лицевые счета, подписки, смена тарифа, способы оплаты",
  customer: "Клиенты, обращения и договоры (TMF629 / TMF632 / TMF621 / TMF651)",
  order: "Заказы, адреса, визиты и наряды на монтаж",
  payment: "Регистрация и сторно платежей",
  unidentifiedPayment: "Разбор неопознанных платежей",
  prepayBalance: "Пополнение предоплатного баланса",
  billingRun: "Запуск расчётного цикла",
  bill: "Счета и начисления (TMF678)",
  reconciliation: "Сверка с банковской выпиской",
  periodClose: "Закрытие расчётного периода",
  catalog: "Тарифы и цены: черновик, отправка на согласование",
  catalogApproveFinance: "Тарифы: виза финансов (цена, НДС, экономика)",
  catalogApproveTechnical: "Тарифы: виза техники (профиль OSS, спецификация, сеть)",
  catalogApproveLegal: "Тарифы: виза юриста (тексты RU/KZ, условия, оферта)",
  catalogTestSale: "Тарифы: тестовая продажа (заказ канала TEST)",
  catalogApproveHead: "Тарифы: утверждение и публикация, снятие с продажи, отклонение",
  notification: "Уведомления абонентам",
  installerPayout: "Отчёты о выплатах инсталляторам",
  installerPayoutApprove: "Согласование выплат инсталляторам",
  ossCommand: "Повтор и синхронизация команд OSS",
  ossEvent: "Приём событий OSS (TMF641 / TMF638)",
  appLogin: "Вход абонента в приложение",
  simulation: "Бизнес-дата, демо-данные, сброс",
  access: "Сотрудники и права (TMF669 / TMF672)",
  integration: "Подписки на события (hub)",
};

/**
 * What a billing user can be allowed to SEE (TMF672 PermissionSpecification.function, action "read") — one per console
 * section, plus personalData: full IIN, phone and e-mail (without it they are masked in every answer).
 */
export const READS: Record<string, string> = {
  dashboard: "Обзор, журнал, отчёты",
  account: "Лицевые счета и подписки",
  catalog: "Тарифы и цены",
  bill: "Счета, начисления, расчётные циклы, периоды",
  payment: "Платежи и сверка с банком",
  prepayBalance: "Предоплатный баланс",
  order: "Заказы, монтаж, выплаты инсталляторам",
  notification: "Уведомления абонентам",
  ossCommand: "Команды и события OSS",
  integration: "TMF API и подписки на события",
  access: "Сотрудники и права",
  personalData: "Персональные данные полностью (ИИН, телефон, e-mail)",
  // OSS · техучёт и УТО (модуль dalacom-tech-accounting, в портале — тем же меню; изменения там проверяет сам модуль по своим TMF672)
  techWork: "OSS · Диспетчерская и заказы монтажа",
  techNetwork: "OSS · Атлас сети GPON и карта",
  techEquipment: "УТО · Терминальное оборудование (ONT, роутеры)",
  techLog: "OSS · Журнал техучёта и интеграции",
};
/** the tech-accounting sections (portal pages that open the OSS module) */
export const TECH_READS = ["techWork", "techNetwork", "techEquipment", "techLog"];

/** jobs (TMF669 PartyRole name = TMF672 PermissionSpecificationSet.involvementRole): what they may see (reads) and change (functions) */
const ALL_READS = Object.keys(READS);
const SYSTEM_READS = ALL_READS.filter((r) => r !== "access");
export const JOBS: Record<string, { name: string; description: string; reads: string[]; functions: string[] }> = {
  demo: { name: "Демо-доступ", description: "Показ портала: видит и меняет всё — биллинг, OSS и УТО (как администратор)", reads: ALL_READS, functions: Object.keys(FUNCTIONS) },
  admin: { name: "Администратор", description: "Всё, включая сотрудников и права, бизнес-дату и демо-данные", reads: ALL_READS, functions: Object.keys(FUNCTIONS) },
  cashier: { name: "Кассир", description: "Принимает платежи и пополнения, разбирает неопознанные платежи; ИИН скрыт", reads: ["account", "catalog", "bill", "payment", "prepayBalance"], functions: ["payment", "unidentifiedPayment", "prepayBalance"] },
  accountant: { name: "Бухгалтер", description: "Расчётный цикл, счета, сверка с банком, отчёты о выплатах инсталляторам", reads: ["dashboard", "account", "catalog", "bill", "payment", "prepayBalance", "order", "personalData"], functions: ["billingRun", "bill", "reconciliation", "unidentifiedPayment", "installerPayout"] },
  subscriberDesk: { name: "Оператор абонотдела", description: "Лицевые счета, клиенты, заказы, пополнение, уведомления, повтор команд OSS; тестовая продажа нового тарифа", reads: ["account", "catalog", "bill", "payment", "prepayBalance", "order", "notification", "ossCommand", "personalData", "techWork", "techNetwork"], functions: ["account", "customer", "order", "prepayBalance", "notification", "ossCommand", "catalogTestSale"] },
  productManager: { name: "Продакт-менеджер", description: "Готовит тарифы: черновик, цена, отправка на согласование; сам не согласует и не публикует", reads: ["dashboard", "catalog", "order"], functions: ["catalog"] },
  financeController: { name: "Финансовый контролёр", description: "Виза финансов на новый тариф: цена, НДС, экономика", reads: ["dashboard", "catalog", "bill"], functions: ["catalogApproveFinance"] },
  lawyer: { name: "Юрист", description: "Виза юриста на новый тариф: тексты RU/KZ, условия, оферта", reads: ["catalog"], functions: ["catalogApproveLegal"] },
  commercialHead: { name: "Руководитель коммерческого блока", description: "Утверждает и публикует тарифы, снимает с продажи, отклоняет (E4)", reads: ["dashboard", "catalog", "order", "bill"], functions: ["catalogApproveHead"] },
  head: { name: "Руководитель расчётов", description: "Сводка и отчёты; закрывает период и согласует выплаты инсталляторам (не свои); полные ПДн скрыты", reads: ["dashboard", "account", "catalog", "bill", "payment", "prepayBalance", "order", "ossCommand", ...TECH_READS], functions: ["periodClose", "installerPayoutApprove"] },
  techEngineer: { name: "Инженер техучёта", description: "OSS: сеть GPON, порты, заказы монтажа, ONT; в биллинге видит заказы и команды OSS; техническая виза на новый тариф", reads: ["order", "catalog", "ossCommand", ...TECH_READS], functions: ["catalogApproveTechnical"] },
  noc: { name: "Дежурный инженер ЦУС", description: "OSS: аварии и состояние сети, журнал; в биллинге — команды OSS", reads: ["ossCommand", "techWork", "techNetwork", "techEquipment", "techLog"], functions: ["ossCommand"] },
  storekeeper: { name: "Кладовщик", description: "УТО: приём, выдача и возврат ONT и роутеров", reads: ["techEquipment"], functions: [] },
  fieldLead: { name: "Руководитель полевой службы", description: "OSS: доска нарядов — назначает и перераспределяет инсталляторов", reads: ["techWork"], functions: [] },
  installer: { name: "Инсталлятор", description: "OSS: свои наряды на монтаж и выданное оборудование", reads: ["techWork", "techEquipment"], functions: [] },
  sysOss: { name: "OSS DALACOM", description: "Сообщает факты сети: состояние заказов TMF641 и услуг TMF638", reads: SYSTEM_READS, functions: ["ossEvent"] },
  sysApp: { name: "Приложение абонента", description: "Заказ подключения, вход абонента, оплата и пополнение из приложения", reads: SYSTEM_READS, functions: ["customer", "order", "account", "prepayBalance", "payment", "appLogin"] },
  sysBank: { name: "Банк / Kaspi", description: "Проводит платежи абонентов (TMF676)", reads: SYSTEM_READS, functions: ["payment"] },
  sysMcp: { name: "AI-агент (MCP)", description: "Помогает оператору: платежи, пополнения, расчётный цикл, сверка, бизнес-дата", reads: SYSTEM_READS, functions: ["payment", "prepayBalance", "billingRun", "unidentifiedPayment", "reconciliation", "simulation"] },
};

/** demo staff: login, password, person, job; tech = the employee's login in the tech-accounting module (portal sign-in) */
export const STAFF: { login: string; password: string; givenName: string; familyName: string; job: string; tech?: string }[] = [
  { login: "demo", password: "demo", givenName: "Демо", familyName: "Портал", job: "demo", tech: "admin" },
  { login: "admin", password: "", givenName: "Admin", familyName: "DALACOM", job: "admin", tech: "admin" },   // TMF632 Individual: familyName is mandatory
  { login: "kassir", password: "demo", givenName: "Гульмира", familyName: "Есенова", job: "cashier" },
  { login: "buh", password: "demo", givenName: "Алия", familyName: "Нурова", job: "accountant" },
  { login: "abon", password: "demo", givenName: "Дана", familyName: "Ибраева", job: "subscriberDesk", tech: "boss" },
  { login: "boss-bill", password: "demo", givenName: "Руслан", familyName: "Ахметов", job: "head", tech: "boss" },
  { login: "product", password: "demo", givenName: "Айгерим", familyName: "Садыкова", job: "productManager" },
  { login: "fin", password: "demo", givenName: "Мария", familyName: "Ким", job: "financeController" },
  { login: "lawyer", password: "demo", givenName: "Ерлан", familyName: "Абенов", job: "lawyer" },
  { login: "boss-comm", password: "demo", givenName: "Самал", familyName: "Бекова", job: "commercialHead" },
  { login: "engineer", password: "demo", givenName: "Нұрлан", familyName: "Ахметов", job: "techEngineer", tech: "engineer" },
  { login: "noc", password: "demo", givenName: "Асель", familyName: "Жұмабекова", job: "noc", tech: "noc" },
  { login: "sklad", password: "demo", givenName: "Гүлнара", familyName: "Қасымова", job: "storekeeper", tech: "sklad" },
  { login: "montazh", password: "demo", givenName: "Тимур", familyName: "Сапаров", job: "installer", tech: "montazh" },
  { login: "brigadir", password: "demo", givenName: "Бауыржан", familyName: "Тлеуов", job: "fieldLead", tech: "brigadir" },
  { login: "montazh2", password: "demo", givenName: "Данияр", familyName: "Ахметов", job: "installer", tech: "montazh2" },
  { login: "montazh3", password: "demo", givenName: "Арман", familyName: "Нурланов", job: "installer", tech: "montazh3" },
  { login: "montazh4", password: "demo", givenName: "Ержан", familyName: "Жумабеков", job: "installer", tech: "montazh4" },
  { login: "montazh5", password: "demo", givenName: "Мади", familyName: "Оспанов", job: "installer", tech: "montazh5" },
  { login: "montazh6", password: "demo", givenName: "Санжар", familyName: "Касенов", job: "installer", tech: "montazh6" },
];
/** an employee added from the console signs in to the tech-accounting module as the module user of the same job */
const JOB_TECH: Record<string, string> = { demo: "admin", admin: "admin", subscriberDesk: "boss", head: "boss", techEngineer: "engineer", noc: "noc", storekeeper: "sklad", installer: "montazh", fieldLead: "brigadir" };
/** the tech-accounting login of a billing employee who may see any OSS / УТО section */
export const techLoginOf = (p: { login: string; reads: string[] }) => {
  if (!p.reads.some((r) => TECH_READS.includes(r))) return undefined;
  const m = one<any>("SELECT tech, job FROM staff_member WHERE login=?", p.login);
  return m?.tech ?? STAFF.find((s) => s.login === p.login)?.tech ?? (m ? JOB_TECH[m.job] : undefined);
};
export const SYSTEMS = [
  { id: "SYS-oss", name: "OSS DALACOM (техучёт)", job: "sysOss", token: () => OSS.eventToken },
  { id: "SYS-app", name: "Приложение абонента DALACOM", job: "sysApp", token: () => ACCESS.tokens["SYS-app"] },
  { id: "SYS-bank", name: "Банк / Kaspi", job: "sysBank", token: () => ACCESS.tokens["SYS-bank"] },
  { id: "SYS-mcp", name: "AI-агент (MCP)", job: "sysMcp", token: () => ACCESS.tokens["SYS-mcp"] },
];

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const scrypt = (secret: string, salt: string) => scryptSync(secret, salt, 32).toString("hex");
const pspId = (fn: string, action = "write") => `PSP-${fn}-${action}`;

function upsertCredential(login: string, principalId: string, kind: "staff" | "system", secret: string) {
  const salt = randomBytes(16).toString("hex");
  run(`INSERT INTO credential (login, principal_id, kind, secret_hash, salt, token_lookup) VALUES (?,?,?,?,?,?)
       ON CONFLICT(login) DO UPDATE SET principal_id=excluded.principal_id, kind=excluded.kind, secret_hash=excluded.secret_hash, salt=excluded.salt, token_lookup=excluded.token_lookup`,
    login, principalId, kind, scrypt(secret, salt), salt, kind === "system" ? sha(secret) : null);
}

const SINCE = { startDateTime: "2026-01-01T00:00:00.000Z" };   // fixed: the simulated business date may go back to the demo months
const OPTS = { silent: true };
const permissionsOf = (reads: string[], functions: string[]) => [...reads.map((f) => pspId(f, "read")), ...functions.map((f) => pspId(f))]
  .map((id) => ({ permissionSpecification: { ...ref(R.psp, id, repo.get(...R.psp, id)?.name), "@type": "PermissionSpecificationRef", "@referredType": "PermissionSpecification" }, "@type": "Permission" }));
const granterRef = () => ({ role: JOBS.admin.name, partyOrPartyRole: { id: "PR-admin", href: ref(P.partyRole, "PR-admin").href, name: JOBS.admin.name, partyId: "IND-admin", partyName: "Admin", "@type": "PartyRoleRef", "@referredType": "PartyRole" }, "@type": "RelatedPartyRefOrPartyRoleRef" });
const setRefOf = (key: string) => ({ ...ref(R.pss, `PSS-${key}`, JOBS[key].name), "@type": "PermissionSpecificationSetRef", "@referredType": "PermissionSpecificationSet" });

interface Member { login: string; given_name: string; family_name: string; job: string; phone: string | null; reads: string | null; functions: string | null; tech: string | null; status: string; created: string }
const member = (login: string) => one<Member>("SELECT * FROM staff_member WHERE login=?", login);
const activeMembers = () => all<Member>("SELECT * FROM staff_member WHERE status='active' ORDER BY created, rowid");
/** the rights of an employee: set by hand (the administrator ticked them) or those of the job */
const rightsOf = (m: Member) => ({
  reads: m.reads ? (JSON.parse(m.reads) as string[]).filter((f) => f in READS) : JOBS[m.job].reads,
  functions: m.functions ? (JSON.parse(m.functions) as string[]).filter((f) => f in FUNCTIONS) : JOBS[m.job].functions,
});

/** TMF632 Individual + TMF669 PartyRole + TMF672 PermissionSet of one employee, from the staff_member row */
function writeMemberDocs(m: Member, granter = granterRef()) {
  const name = `${m.given_name} ${m.family_name}`.trim();
  const job = JOBS[m.job];
  const { reads, functions } = rightsOf(m);
  const party = createParty({ name, phone: m.phone }, { ...OPTS, id: `IND-${m.login}` });
  repo.upsert(...P.individual, { ...repo.get(...P.individual, party.id), givenName: m.given_name, familyName: m.family_name || undefined }, OPTS);
  repo.upsert(...P.partyRole, {
    id: `PR-${m.login}`, name: job.name, roleType: { name: "Employee" }, status: "active", engagedParty: partyRef("Individual", party.id, name),
    characteristic: [{ name: "login", value: m.login, valueType: "string" }], validFor: SINCE, "@type": "PartyRole",
  }, OPTS);
  repo.upsert(...R.ps, {
    id: `PS-${m.login}`, creationDate: repo.get(...R.ps, `PS-${m.login}`)?.creationDate ?? clock.nowUtc(), description: `Права: ${job.name} — ${name}${m.reads || m.functions ? " (права изменены вручную)" : ""}`, validFor: SINCE,
    user: { role: job.name, securityPrincipal: { id: `PR-${m.login}`, href: ref(P.partyRole, `PR-${m.login}`).href, name: job.name, partyId: party.id, partyName: name, "@type": "PartyRoleRef", "@referredType": "PartyRole" }, "@type": "RelatedSecurityPrincipal" },
    granter, permissionSetSpecification: setRefOf(m.job), permission: permissionsOf(reads, functions), "@type": "PermissionSet",
  }, OPTS);
}

/** passwords of the administrator that were ever written in the (public) repository: a database still holding one is moved on at start */
const PUBLIC_ADMIN_SECRETS = ["admin", "auyl2026"];
/**
 * The administrator's first password is never in the code: ADMIN_PASSWORD from the server's environment (at least 8 characters,
 * not a published one), otherwise a generated temporary one (changed at the first sign-in) written next to the database
 * in admin-password.txt and to the server log.
 */
function setAdminSecret() {
  const fromEnv = process.env.ADMIN_PASSWORD ?? "";
  const ok = fromEnv.length >= 8 && !PUBLIC_ADMIN_SECRETS.includes(fromEnv);
  const secret = ok ? fromEnv : tempPassword();
  upsertCredential("admin", "PR-admin", "staff", secret);
  run("UPDATE credential SET must_change=? WHERE login='admin'", ok ? 0 : 1);
  run("DELETE FROM session WHERE login='admin'");
  if (!ok) {
    const file = join(dirname(DB_FILE), "admin-password.txt");
    try { writeFileSync(file, `DALACOM: вход администратора\nЛогин: admin\nВременный пароль: ${secret}\nПри первом входе система попросит придумать свой пароль. После этого файл можно удалить.\n`, "utf8"); } catch { /* read-only disk: the log line below is enough */ }
    console.log(`[staff] временный пароль администратора: ${secret} (записан в ${file}; ADMIN_PASSWORD не задан)`);
  }
}
const checkSecret = (c: any, secret: string) => !!c && timingSafeEqual(Buffer.from(scrypt(secret, c.salt), "hex"), Buffer.from(c.secret_hash, "hex"));

/** TMF672 documents of the billing roles, the staff (TMF632 + TMF669) and the system users; idempotent */
export function seedStaff() {
  // a working database seeded before new staff or rights were added (e.g. the catalog approvers product, fin, lawyer, boss-comm) gets them on start;
  // a default employee the administrator removed stays removed (staff_member.status)
  const now = clock.nowUtc();
  for (const s of STAFF) run("INSERT OR IGNORE INTO staff_member (login, given_name, family_name, job, tech, created) VALUES (?,?,?,?,?,?)", s.login, s.givenName, s.familyName, s.job, s.tech ?? null, now);
  const adminCred = one<any>("SELECT * FROM credential WHERE login='admin' AND kind='staff'");
  if (adminCred && PUBLIC_ADMIN_SECRETS.some((x) => checkSecret(adminCred, x))) setAdminSecret();
  const hasLogin = (login: string) => !!one("SELECT 1 FROM credential WHERE login=?", login);
  const members = activeMembers();
  const complete = members.every((m) => hasLogin(m.login) && repo.get(...R.ps, `PS-${m.login}`)) && Object.keys(FUNCTIONS).every((fn) => repo.get(...R.psp, pspId(fn)))
    && Object.keys(READS).every((fn) => repo.get(...R.psp, pspId(fn, "read")));
  if (complete && repo.get(...R.pss, "PSS-admin") && repo.get(...P.individual, "IND-admin")?.givenName === "Admin") return false;
  const since = SINCE;
  const opts = OPTS;
  for (const [fn, name] of Object.entries(READS))
    repo.upsert(...R.psp, { id: pspId(fn, "read"), name: `Просмотр: ${name}`, description: fn === "personalData" ? `Видеть ${name.toLowerCase()} — без этого права они маскируются` : `Видеть раздел «${name}»`, function: fn, action: "read", "@type": "PermissionSpecification" }, opts);
  for (const [fn, name] of Object.entries(FUNCTIONS))
    repo.upsert(...R.psp, { id: pspId(fn), name, description: `Изменения: ${name}`, function: fn, action: "write", "@type": "PermissionSpecification" }, opts);
  for (const [key, j] of Object.entries(JOBS))
    repo.upsert(...R.pss, {
      id: `PSS-${key}`, name: j.name, description: j.description, involvementRole: j.name,
      permissionSpecification: [...j.reads.map((f) => pspId(f, "read")), ...j.functions.map((f) => pspId(f))].map((id) => ({ ...ref(R.psp, id, repo.get(...R.psp, id)?.name), "@type": "PermissionSpecificationRef", "@referredType": "PermissionSpecification" })),
      "@type": "PermissionSpecificationSet",
    }, opts);
  const permissions = (key: string) => permissionsOf(JOBS[key].reads, JOBS[key].functions);
  const granter = granterRef();
  const setRef = setRefOf;
  for (const m of members) {
    writeMemberDocs(m, granter);
    const def = STAFF.find((s) => s.login === m.login);
    // an existing employee keeps the password; one added from the console without a credential (impossible normally) gets none here
    if (!hasLogin(m.login) && def) { if (m.login === "admin") setAdminSecret(); else upsertCredential(m.login, `PR-${m.login}`, "staff", def.password); }
  }
  for (const s of SYSTEMS) {
    repo.upsert(...R.ps, {
      id: `PS-${s.id}`, creationDate: now, description: `Права системы: ${s.name}`, validFor: since,
      user: { role: JOBS[s.job].name, securityPrincipal: { id: s.id, name: s.name, "@type": "ResourceRef", "@referredType": "Resource" }, "@type": "RelatedSecurityPrincipal" },
      granter, permissionSetSpecification: setRef(s.job), permission: permissions(s.job), "@type": "PermissionSet",
    }, opts);
    upsertCredential(s.id, s.id, "system", s.token());
  }
  return true;
}

/* ───────────── who is it, and what may they do ───────────── */

export interface Principal extends Operator { login: string; kind: "staff" | "system"; roleName: string; principalId: string; permissionSet: string; functions: string[]; reads: string[]; mustChange?: boolean }

const activeNow = (v: any) => { const now = clock.nowUtc(); return (!v?.startDateTime || v.startDateTime <= now) && (!v?.endDateTime || v.endDateTime > now); };

/** the functions of a TMF672 PermissionSet for one action (references are resolved through the PermissionSpecification documents) */
export function functionsOfSet(ps: any, action: "write" | "read" = "write"): string[] {
  if (!ps || !activeNow(ps.validFor)) return [];
  const out = new Set<string>();
  for (const p of ps.permission ?? []) {
    if (p.validFor && !activeNow(p.validFor)) continue;
    const s = p.permissionSpecification;
    const spec = s?.function ? s : s?.id ? repo.get(...R.psp, s.id) : undefined;
    if (spec?.action === action && spec.function) out.add(spec.function);
  }
  return [...out];
}

export function principalByLogin(login: string): Principal | undefined {
  const c = one<any>("SELECT * FROM credential WHERE login=? OR principal_id=?", login, login);
  if (!c) return undefined;
  const ps = repo.get(...R.ps, `PS-${c.login}`);
  const pr = c.kind === "staff" ? repo.get(...P.partyRole, c.principal_id) : undefined;
  const name = c.kind === "staff" ? (pr?.engagedParty?.name ?? c.login) : (ps?.user?.securityPrincipal?.name ?? c.login);
  return {
    id: c.login, name, role: "operator", login: c.login, kind: c.kind, roleName: ps?.user?.role ?? pr?.name ?? "",
    principalId: c.principal_id, permissionSet: ps?.id ?? "", functions: functionsOfSet(ps), reads: functionsOfSet(ps, "read"), mustChange: !!c.must_change,
  };
}

/** Authorization: Bearer <console session token | system token> */
export function principalByToken(token: string): Principal | undefined {
  const h = sha(token);
  const s = one<any>("SELECT * FROM session WHERE token_hash=? AND expires > ?", h, new Date().toISOString());
  if (s) return principalByLogin(s.login);
  const c = one<any>("SELECT * FROM credential WHERE token_lookup=? AND kind='system'", h);
  if (c && timingSafeEqual(Buffer.from(scrypt(token, c.salt), "hex"), Buffer.from(c.secret_hash, "hex"))) return principalByLogin(c.login);
  return undefined;
}

export function login(loginName: unknown, password: unknown) {
  const l = String(loginName ?? "").trim().toLowerCase();
  const c = one<any>("SELECT * FROM credential WHERE login=? AND kind='staff'", l);
  const ok = !!c && timingSafeEqual(Buffer.from(scrypt(String(password ?? ""), c.salt), "hex"), Buffer.from(c.secret_hash, "hex"));
  if (!ok) throw new TmfError(401, "Неверный логин или пароль", "Unauthorized", "BAD_CREDENTIALS");
  const p = principalByLogin(l)!;
  if (!p.permissionSet) throw new TmfError(403, `У пользователя ${l} нет действующих прав (TMF672 PermissionSet)`, "Forbidden", "NO_PERMISSION_SET");
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  run("INSERT INTO session (token_hash, login, created, expires) VALUES (?,?,?,?)", sha(token), l, now.toISOString(), new Date(now.getTime() + ACCESS.sessionHours * 3600_000).toISOString());
  run("DELETE FROM session WHERE expires <= ?", now.toISOString());
  return { token, user: me(p) };
}
export const logout = (token: string) => { run("DELETE FROM session WHERE token_hash=?", sha(token)); return { ok: true }; };

/** the signed-in user as the console shows it ("мои права") */
export function me(p: Principal) {
  return {
    login: p.login, name: p.name, kind: p.kind, role: p.roleName, principal: p.principalId, permissionSet: p.permissionSet,
    can: p.functions, reads: p.reads, oss: techLoginOf(p) ?? null, temporaryCredential: !!p.mustChange,
    permissions: p.functions.map((f) => ({ function: f, action: "write", name: FUNCTIONS[f] ?? f, permissionSpecification: pspId(f) })),
    readPermissions: p.reads.map((f) => ({ function: f, action: "read", name: READS[f] ?? f, permissionSpecification: pspId(f, "read") })),
  };
}

/** the rights matrix of the billing jobs (staff only): per function — "write" (changes), "read" (view only) or none */
export function rightsMatrix() {
  const jobs = Object.entries(JOBS).filter(([k]) => !k.startsWith("sys") && k !== "demo").map(([k, j]) => ({ id: k, name: j.name, description: j.description, permissionSpecificationSet: `PSS-${k}` }));
  const rows = [
    ...Object.entries(READS).map(([fn, name]) => ({ function: fn, name, kind: "section" as const })),
    ...Object.entries(FUNCTIONS).filter(([fn]) => !["ossEvent", "appLogin", "integration"].includes(fn)).map(([fn, name]) => ({ function: fn, name, kind: "change" as const })),
  ];
  return {
    jobs,
    rows: rows.map((r) => ({ ...r, permissionSpecification: pspId(r.function, r.kind === "section" ? "read" : "write"),
      access: Object.fromEntries(jobs.map((j) => [j.id, r.kind === "section" ? (JOBS[j.id].reads.includes(r.function) ? "read" : "none") : (JOBS[j.id].functions.includes(r.function) ? "write" : "none")])) })),
  };
}

/** who may do a function (for the 403 hint): the job names whose set holds it */
export const whoCan = (fn: string, action: "write" | "read" = "write") => Object.values(JOBS).filter((j) => (action === "read" ? j.reads : j.functions).includes(fn) && !/^(OSS|Приложение|Банк|AI|Демо)/.test(j.name)).map((j) => j.name);

/** TMF672 CheckPermission: the answer goes into characteristic permissionGranted (the schema has no field for it) */
export function checkPermission(doc: any, current?: Principal) {
  const pid = doc.user?.securityPrincipal?.id;
  const who = pid ? principalByLogin(String(pid).replace(/^PR-/, "")) ?? principalByLogin(String(pid)) : current;
  const s = doc.permissionSpecification;
  const spec = s?.function ? s : s?.id ? repo.get(...R.psp, s.id) : undefined;
  if (!spec) throw new TmfError(422, "Укажите permissionSpecification (id из TMF672 /permissionSpecification или function + action)", "Unprocessable Entity", "PERMISSION_SPECIFICATION_REQUIRED");
  const granted = !!who && (spec.action === "read" ? who.reads.includes(spec.function) : who.functions.includes(spec.function));
  doc.state = "done";
  doc.user ??= who ? { role: who.roleName, securityPrincipal: who.kind === "staff" ? { id: who.principalId, name: who.roleName, partyName: who.name, "@type": "PartyRoleRef" } : { id: who.principalId, name: who.name, "@type": "ResourceRef" }, "@type": "RelatedSecurityPrincipal" } : doc.user;
  doc.characteristic = [
    ...(doc.characteristic ?? []).filter((c: any) => c.name !== "permissionGranted"),
    { name: "permissionGranted", valueType: "boolean", value: granted, "@type": "BooleanCharacteristic" },
  ];
  return doc;
}

/** the console's staff page: every employee and system user with its job and rights (read from TMF669 / TMF672) */
export function staffList() {
  const members = new Map(activeMembers().map((m) => [m.login, m]));
  return [...members.keys(), ...SYSTEMS.map((s) => s.id)].map((l) => principalByLogin(l)).filter(Boolean).map((p) => {
    const m = members.get(p!.login);
    return {
      ...me(p!), partyRole: p!.kind === "staff" ? p!.principalId : null, individual: p!.kind === "staff" ? `IND-${p!.login}` : null,
      ...(m ? { job: m.job, givenName: m.given_name, familyName: m.family_name, phone: m.phone, customRights: !!(m.reads || m.functions), created: m.created } : {}),
    };
  });
}

/* ───────────── the administrator manages the staff (right «access»): add, remove, temporary password, job and rights, Excel ───────────── */

/** the jobs an employee can be given (no demo, no systems) and every right, for the console forms */
export function staffOptions() {
  return {
    jobs: Object.entries(JOBS).filter(([k]) => !k.startsWith("sys") && k !== "demo").map(([id, j]) => ({ id, name: j.name, description: j.description, reads: j.reads, functions: j.functions })),
    reads: Object.entries(READS).map(([id, name]) => ({ id, name })),
    functions: Object.entries(FUNCTIONS).filter(([fn]) => !["ossEvent", "appLogin"].includes(fn)).map(([id, name]) => ({ id, name })),
  };
}

const TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", ә: "a", ғ: "g", қ: "k", ң: "n", ө: "o", ұ: "u", ү: "u", һ: "h", і: "i",
};
const latin = (s: string) => [...s.toLowerCase()].map((ch) => TRANSLIT[ch] ?? ch).join("").replace(/[^a-z0-9]/g, "");
const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const loginTaken = (l: string) => !!one("SELECT 1 FROM credential WHERE login=?", l) || !!one("SELECT 1 FROM staff_member WHERE login=? AND status='active'", l);
/** a login from the name: esenova.g, then esenova.g2 … */
function makeLogin(givenName: string, familyName: string) {
  const base = (latin(familyName) || "user").slice(0, 24) + (latin(givenName).slice(0, 1) ? `.${latin(givenName).slice(0, 1)}` : "");
  for (let i = 1; ; i++) { const l = i === 1 ? base : `${base}${i}`; if (!loginTaken(l)) return l; }
}
/** a temporary password: 10 characters without look-alikes (0/o, 1/l/i) */
function tempPassword() {
  const A = "abcdefghjkmnpqrstuvwxyz23456789";
  for (;;) { const p = [...randomBytes(10)].map((b) => A[b % A.length]).join(""); if (/\d/.test(p) && /[a-z]/.test(p)) return p; }
}
const bad = (msg: string, code: string) => new TmfError(422, msg, "Unprocessable Entity", code);
const jobKey = (v: unknown) => {
  const s = String(v ?? "").trim().toLowerCase();
  const hit = Object.entries(JOBS).find(([k, j]) => !k.startsWith("sys") && k !== "demo" && (k.toLowerCase() === s || j.name.toLowerCase() === s));
  return hit?.[0];
};
const normPhone = (v: unknown) => {
  const d = String(v ?? "").replace(/\D/g, "");
  if (!d) return null;
  const n = d.length === 11 && /^[78]/.test(d) ? d.slice(1) : d.length === 10 ? d : "";
  if (!n) throw bad(`Телефон «${v}»: нужно 10 цифр после +7`, "INVALID_PHONE");
  return `+7${n}`;
};
/** the employees who may manage the staff: at least one must stay */
const admins = () => activeMembers().filter((m) => rightsOf(m).functions.includes("access")).map((m) => m.login);

export interface NewStaff { givenName?: unknown; familyName?: unknown; job?: unknown; login?: unknown; phone?: unknown }
/** add an employee: TMF632 + TMF669 + TMF672 and a temporary password (changed at the first sign-in) */
export function createStaff(input: NewStaff, by?: string) {
  const givenName = String(input.givenName ?? "").trim(), familyName = String(input.familyName ?? "").trim();
  if (!givenName || !familyName) throw bad("Укажите фамилию и имя сотрудника", "NAME_REQUIRED");
  const job = jobKey(input.job);
  if (!job) throw bad(`Должность «${input.job ?? ""}» не найдена. Есть: ${staffOptions().jobs.map((j) => j.name).join(", ")}`, "UNKNOWN_JOB");
  const phone = normPhone(input.phone);
  let login = String(input.login ?? "").trim().toLowerCase();
  if (login) {
    if (!LOGIN_RE.test(login)) throw bad(`Логин «${login}»: латинские буквы, цифры, точка, дефис; от 2 до 32 символов`, "INVALID_LOGIN");
    if (loginTaken(login)) throw new TmfError(409, `Логин «${login}» уже занят`, "Conflict", "LOGIN_TAKEN");
  } else login = makeLogin(givenName, familyName);
  const now = clock.nowUtc();
  run(`INSERT INTO staff_member (login, given_name, family_name, job, phone, created, created_by) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(login) DO UPDATE SET given_name=excluded.given_name, family_name=excluded.family_name, job=excluded.job, phone=excluded.phone,
         reads=NULL, functions=NULL, tech=NULL, status='active', created=excluded.created, created_by=excluded.created_by, removed=NULL, removed_by=NULL`,
    login, givenName, familyName, job, phone, now, by ?? null);
  writeMemberDocs(member(login)!);
  const password = tempPassword();
  upsertCredential(login, `PR-${login}`, "staff", password);
  run("UPDATE credential SET must_change=1 WHERE login=?", login);
  return { login, name: `${givenName} ${familyName}`, role: JOBS[job].name, job, phone, tempPassword: password };
}

/** many employees at once (rows of an Excel sheet): each row on its own — a bad row does not stop the others */
export function importStaff(rows: unknown, by?: string) {
  if (!Array.isArray(rows) || !rows.length) throw bad("Нет строк для загрузки", "NO_ROWS");
  if (rows.length > 500) throw bad("Не больше 500 сотрудников за раз", "TOO_MANY_ROWS");
  return rows.map((r: any, i) => {
    try { return { row: i + 1, ok: true, ...createStaff(r ?? {}, by) }; }
    catch (e: any) { return { row: i + 1, ok: false, name: `${r?.familyName ?? ""} ${r?.givenName ?? ""}`.trim(), error: e.message }; }
  });
}

const activeMember = (login: string) => {
  const m = member(String(login ?? "").toLowerCase());
  if (!m || m.status !== "active") throw new TmfError(404, `Сотрудник «${login}» не найден`, "Not Found", "STAFF_NOT_FOUND");
  return m;
};

/** a new temporary password (forgotten or first issue): every open session of the employee ends */
export function resetStaffPassword(login: string) {
  const m = activeMember(login);
  const password = tempPassword();
  run("DELETE FROM session WHERE login=?", m.login);
  upsertCredential(m.login, `PR-${m.login}`, "staff", password);
  run("UPDATE credential SET must_change=1 WHERE login=?", m.login);
  return { login: m.login, name: `${m.given_name} ${m.family_name}`, role: JOBS[m.job].name, tempPassword: password };
}

/** change the job and/or the rights (reads / functions — a list ticked by hand; null — those of the job) */
export function updateStaff(login: string, patch: { job?: unknown; reads?: unknown; functions?: unknown; givenName?: unknown; familyName?: unknown; phone?: unknown }, by?: string) {
  const m = activeMember(login);
  const next: Member = { ...m };
  if (patch.job !== undefined) {
    const job = jobKey(patch.job);
    if (!job) throw bad(`Должность «${patch.job}» не найдена`, "UNKNOWN_JOB");
    if (job !== m.job) { next.job = job; next.reads = null; next.functions = null; next.tech = STAFF.find((s) => s.login === m.login && s.job === job)?.tech ?? null; }
  }
  const list = (v: unknown, known: Record<string, string>, what: string) => {
    if (!Array.isArray(v)) throw bad(`${what}: нужен список`, "INVALID_RIGHTS");
    const unknown = v.filter((x) => !(String(x) in known));
    if (unknown.length) throw bad(`${what}: неизвестные права ${unknown.join(", ")}`, "INVALID_RIGHTS");
    return [...new Set(v.map(String))];
  };
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  if (patch.reads !== undefined) next.reads = patch.reads === null ? null : (() => { const r = list(patch.reads, READS, "Просмотр"); return same(r, JOBS[next.job].reads) ? null : JSON.stringify(r); })();
  if (patch.functions !== undefined) next.functions = patch.functions === null ? null : (() => { const f = list(patch.functions, FUNCTIONS, "Изменения"); return same(f, JOBS[next.job].functions) ? null : JSON.stringify(f); })();
  if (patch.givenName !== undefined) next.given_name = String(patch.givenName).trim() || m.given_name;
  if (patch.familyName !== undefined) next.family_name = String(patch.familyName).trim() || m.family_name;
  if (patch.phone !== undefined) next.phone = normPhone(patch.phone);
  if (admins().includes(m.login) && !rightsOf(next).functions.includes("access") && admins().length <= 1)
    throw new TmfError(409, "Это последний сотрудник с правом «Сотрудники и права» — без него управлять доступом будет некому", "Conflict", "LAST_ADMIN");
  if (by === m.login && !rightsOf(next).functions.includes("access"))
    throw new TmfError(409, "Нельзя снять с себя право «Сотрудники и права» — это сделает другой администратор", "Conflict", "OWN_ACCESS");
  run("UPDATE staff_member SET job=?, reads=?, functions=?, given_name=?, family_name=?, phone=?, tech=? WHERE login=?", next.job, next.reads, next.functions, next.given_name, next.family_name, next.phone, next.tech, m.login);
  writeMemberDocs(member(m.login)!);
  return staffList().find((p) => p.login === m.login);
}

/** remove an employee: sign-in closed at once, the TMF documents stay for history (PartyRole inactive, PermissionSet ended) */
export function removeStaff(login: string, by?: string) {
  const m = activeMember(login);
  if (by === m.login) throw new TmfError(409, "Нельзя удалить самого себя", "Conflict", "OWN_ACCOUNT");
  if (admins().includes(m.login) && admins().length <= 1) throw new TmfError(409, "Это последний сотрудник с правом «Сотрудники и права»", "Conflict", "LAST_ADMIN");
  const now = clock.nowUtc();
  run("DELETE FROM session WHERE login=?", m.login);
  run("DELETE FROM credential WHERE login=?", m.login);
  run("UPDATE staff_member SET status='removed', removed=?, removed_by=? WHERE login=?", now, by ?? null, m.login);
  const pr = repo.get(...P.partyRole, `PR-${m.login}`);
  if (pr) repo.upsert(...P.partyRole, { ...pr, status: "inactive", validFor: { ...pr.validFor, endDateTime: now } }, OPTS);
  const ps = repo.get(...R.ps, `PS-${m.login}`);
  if (ps) repo.upsert(...R.ps, { ...ps, validFor: { ...ps.validFor, endDateTime: now } }, OPTS);
  return { login: m.login, removed: true };
}

/** the employee changes the own password (a temporary one must be changed before anything else) */
export function changePassword(p: Principal | undefined, current: unknown, next: unknown) {
  if (!p || p.kind !== "staff") throw new TmfError(401, "Войдите в консоль", "Unauthorized", "AUTH_REQUIRED");
  const c = one<any>("SELECT * FROM credential WHERE login=? AND kind='staff'", p.login);
  if (!checkSecret(c, String(current ?? ""))) throw new TmfError(422, "Текущий пароль неверный", "Unprocessable Entity", "BAD_CURRENT_PASSWORD");
  const n = String(next ?? "");
  if (n.length < 8) throw bad("Новый пароль — не короче 8 символов", "WEAK_PASSWORD");
  if (n === String(current)) throw bad("Новый пароль должен отличаться от текущего", "SAME_PASSWORD");
  if (n.toLowerCase() === p.login.toLowerCase()) throw bad("Пароль не должен совпадать с логином", "WEAK_PASSWORD");
  // passwords that were published in the open repository (admin, auyl2026, demo): anyone can read them
  if ([...PUBLIC_ADMIN_SECRETS, "demo"].includes(n.toLowerCase())) throw bad("Этот пароль опубликован — придумайте другой", "WEAK_PASSWORD");
  upsertCredential(p.login, c.principal_id, "staff", n);
  run("UPDATE credential SET must_change=0 WHERE login=?", p.login);
  return { ok: true, user: me(principalByLogin(p.login)!) };
}
