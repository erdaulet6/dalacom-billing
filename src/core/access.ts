/**
 * Сотрудники, роли и права — строго по моделям TM Forum (поля только из официальных схем):
 *  - TMF632 Party Management v5.0.0   — Individual: кто человек (givenName, familyName, status).
 *  - TMF669 Party Role Management v5.0.0 — PartyRole: в какой роли он работает в компании (engagedParty → Individual,
 *    partyRoleSpecification → PartyRoleSpecification, status, validFor). PartyRoleSpecification.permissionSpecificationSet —
 *    какой набор прав положен этой роли.
 *  - TMF672 User Role Permission Management v5.1.0:
 *      PermissionSpecification    — одно разрешённое действие: function (функция OSS) + action (read / write);
 *      PermissionSpecificationSet — набор действий роли (involvementRole = название роли);
 *      PermissionSet              — права, выданные конкретному пользователю: user (RelatedSecurityPrincipal), granter, permission[];
 *      CheckPermission            — «можно ли этому пользователю это действие?».
 * Системы (CRM, сеть, биллинг) — тоже пользователи TMF672: securityPrincipal типа ResourceRef (у них токен, а не пароль).
 */
import { ROLES, READ_TOOLS, type RoleId } from './roles.ts';
import { fail } from './errors.ts';

export const TMF_PARTY = '/tmf-api/partyManagement/v5';
export const TMF_PARTY_ROLE = '/tmf-api/partyRoleManagement/v5';
export const TMF_PERM = '/tmf-api/rolesAndPermissionsManagement/v5';
const ISSUED = '2026-01-01T00:00:00.000Z';

/** Функции дашборда, которых нет среди MCP-инструментов. */
const UI_FUNCTIONS: Record<string, string> = { demoConsole: 'Пульт демо: сценарии от имени всех ролей и сброс данных' };
const ADMIN_ONLY = ['demoConsole', 'add_olt'];

/** Демо-сотрудники. Пароль у всех — demo, у администратора — admin (меняется переменными окружения). */
export type Employee = { login: string; role: RoleId; givenName: string; familyName: string; installerId?: string };
export const EMPLOYEES: Employee[] = [
  { login: 'admin', role: 'admin', givenName: 'Айдос', familyName: 'Серікбаев' },
  { login: 'engineer', role: 'engineer', givenName: 'Нұрлан', familyName: 'Ахметов' },
  { login: 'noc', role: 'noc', givenName: 'Асель', familyName: 'Жұмабекова' },
  { login: 'sklad', role: 'storekeeper', givenName: 'Гүлнара', familyName: 'Қасымова' },
  { login: 'montazh', role: 'installer', givenName: 'Тимур', familyName: 'Сапаров', installerId: 'INST-01' },
  { login: 'montazh2', role: 'installer', givenName: 'Данияр', familyName: 'Ахметов', installerId: 'INST-02' },
  { login: 'montazh3', role: 'installer', givenName: 'Арман', familyName: 'Нурланов', installerId: 'INST-03' },
  { login: 'montazh4', role: 'installer', givenName: 'Ержан', familyName: 'Жумабеков', installerId: 'INST-04' },
  { login: 'montazh5', role: 'installer', givenName: 'Мади', familyName: 'Оспанов', installerId: 'INST-05' },
  { login: 'montazh6', role: 'installer', givenName: 'Санжар', familyName: 'Касенов', installerId: 'INST-06' },
  { login: 'brigadir', role: 'field_lead', givenName: 'Бауыржан', familyName: 'Тлеуов' },
  { login: 'boss', role: 'viewer', givenName: 'Ерлан', familyName: 'Омаров' },
  { login: 'crm', role: 'crm_manager', givenName: 'Айгерим', familyName: 'Сейтова' },
];
const SYSTEMS: Array<{ id: string; role: RoleId; name: string }> = [
  { id: 'SYS-orders', role: 'orders', name: 'CRM — модуль заказов' },
  { id: 'SYS-network', role: 'network', name: 'Сетевой блок (OLT/BNG, ACS TR-069)' },
  { id: 'SYS-billing', role: 'billing', name: 'Биллинг DALACOM (BSS)' },
];
const PASSWORDS: Record<string, string> = { admin: process.env.DALACOM_ADMIN_PASSWORD ?? 'admin' };
export const employeeByLogin = (login: string) => EMPLOYEES.find((e) => e.login === login);
export function authenticate(login: string, password: string): Employee | undefined {
  const e = employeeByLogin(login.trim());
  if (!e) return undefined;
  return password === (PASSWORDS[e.login] ?? process.env.DALACOM_DEMO_PASSWORD ?? 'demo') ? e : undefined;
}

/* ── Что умеет роль ── */
const ALL_WRITE = [...new Set((Object.keys(ROLES) as RoleId[]).flatMap((r) => ROLES[r].tools.filter((t) => t !== '*'))), ...Object.keys(UI_FUNCTIONS)];
export const writeFunctionsOf = (role: RoleId): string[] => role === 'admin' ? ALL_WRITE : ROLES[role].tools.filter((t) => !ADMIN_ONLY.includes(t));
export const can = (role: RoleId, fn: string) => READ_TOOLS.includes(fn) || writeFunctionsOf(role).includes(fn);
export function requireFunction(role: RoleId, fn: string) {
  if (!can(role, fn)) {
    const owners = (Object.keys(ROLES) as RoleId[]).filter((r) => r !== 'admin' && writeFunctionsOf(r).includes(fn)).map((r) => ROLES[r].name);
    fail('FORBIDDEN', `Роль «${ROLES[role].name}» не может выполнять «${fn}». Это делает: ${owners.join(', ') || 'Администратор'}.`, { role, function: fn, owners });
  }
}

/* ── TMF672: PermissionSpecification ── */
const pspId = (fn: string, action: 'read' | 'write') => `PSP-${fn}-${action}`;
const pspHref = (id: string) => `${TMF_PERM}/permissionSpecification/${id}`;
const describe = (fn: string) => UI_FUNCTIONS[fn] ?? fn;
const allSpecs = () => [
  ...READ_TOOLS.map((fn) => ({ fn, action: 'read' as const })),
  ...ALL_WRITE.map((fn) => ({ fn, action: 'write' as const })),
].map(({ fn, action }) => ({
  id: pspId(fn, action), href: pspHref(pspId(fn, action)), '@type': 'PermissionSpecification',
  name: `${action === 'read' ? 'Просмотр' : 'Изменение'}: ${fn}`, description: describe(fn), function: fn, action,
}));
export const listPermissionSpecifications = () => allSpecs();
export const getPermissionSpecification = (id: string) => allSpecs().find((s) => s.id === id) ?? fail('ELEMENT_NOT_FOUND', `PermissionSpecification ${id} не найдена.`);
const pspRef = (fn: string, action: 'read' | 'write') => ({ id: pspId(fn, action), href: pspHref(pspId(fn, action)), name: `${action}: ${fn}`, '@type': 'PermissionSpecificationRef' });
const specsOf = (role: RoleId) => [...READ_TOOLS.map((fn) => pspRef(fn, 'read')), ...writeFunctionsOf(role).map((fn) => pspRef(fn, 'write'))];

/* ── TMF672: PermissionSpecificationSet (набор прав роли) ── */
const roleIds = () => (Object.keys(ROLES) as RoleId[]).filter((r) => r !== 'resident');
const pssId = (r: RoleId) => `PSS-${r}`;
const pssRef = (r: RoleId) => ({ id: pssId(r), href: `${TMF_PERM}/permissionSpecificationSet/${pssId(r)}`, name: ROLES[r].name, '@type': 'PermissionSpecificationSetRef' });
const pss = (r: RoleId) => ({
  id: pssId(r), href: `${TMF_PERM}/permissionSpecificationSet/${pssId(r)}`, '@type': 'PermissionSpecificationSet',
  name: ROLES[r].name, description: ROLES[r].does, involvementRole: ROLES[r].name, permissionSpecification: specsOf(r),
});
export const listPermissionSpecificationSets = () => roleIds().map(pss);
export const getPermissionSpecificationSet = (id: string) => { const r = roleIds().find((x) => pssId(x) === id) ?? fail('ELEMENT_NOT_FOUND', `PermissionSpecificationSet ${id} не найден.`); return pss(r); };

/* ── TMF632: Individual ── */
const indId = (e: Employee) => `IND-${e.login}`;
const individual = (e: Employee) => ({
  id: indId(e), href: `${TMF_PARTY}/individual/${indId(e)}`, '@type': 'Individual', '@baseType': 'Party',
  givenName: e.givenName, familyName: e.familyName, name: `${e.givenName} ${e.familyName}`, status: 'validated',
});
export const listIndividuals = () => EMPLOYEES.map(individual);
export const getIndividual = (id: string) => { const e = EMPLOYEES.find((x) => indId(x) === id) ?? fail('ELEMENT_NOT_FOUND', `Individual ${id} не найден.`); return individual(e); };

/* ── TMF669: PartyRoleSpecification и PartyRole ── */
const prsId = (r: RoleId) => `PRS-${r}`;
const partyRoleSpecification = (r: RoleId) => ({
  id: prsId(r), href: `${TMF_PARTY_ROLE}/partyRoleSpecification/${prsId(r)}`, '@type': 'PartyRoleSpecification',
  name: ROLES[r].name, description: ROLES[r].does, status: 'active', permissionSpecificationSet: [pssRef(r)],
});
const humanRoles = () => [...new Set(EMPLOYEES.map((e) => e.role))];
export const listPartyRoleSpecifications = () => humanRoles().map(partyRoleSpecification);
export const getPartyRoleSpecification = (id: string) => { const r = humanRoles().find((x) => prsId(x) === id) ?? fail('ELEMENT_NOT_FOUND', `PartyRoleSpecification ${id} не найдена.`); return partyRoleSpecification(r); };
const prId = (e: Employee) => `PR-${e.login}`;
const partyRole = (e: Employee) => ({
  id: prId(e), href: `${TMF_PARTY_ROLE}/partyRole/${prId(e)}`, '@type': 'PartyRole',
  name: ROLES[e.role].name, role: e.role, description: ROLES[e.role].does,
  engagedParty: { id: indId(e), href: `${TMF_PARTY}/individual/${indId(e)}`, name: `${e.givenName} ${e.familyName}`, '@type': 'PartyRef' },
  partyRoleSpecification: { id: prsId(e.role), href: `${TMF_PARTY_ROLE}/partyRoleSpecification/${prsId(e.role)}`, name: ROLES[e.role].name, '@type': 'PartyRoleSpecificationRef' },
  status: 'active', validFor: { startDateTime: ISSUED },
});
export const listPartyRoles = () => EMPLOYEES.map(partyRole);
export const getPartyRole = (id: string) => { const e = EMPLOYEES.find((x) => prId(x) === id) ?? fail('ELEMENT_NOT_FOUND', `PartyRole ${id} не найдена.`); return partyRole(e); };

/* ── TMF672: PermissionSet (права пользователя) ── */
const admin = EMPLOYEES[0];
const granter = { role: 'Администратор', partyOrPartyRole: { id: prId(admin), href: `${TMF_PARTY_ROLE}/partyRole/${prId(admin)}`, name: ROLES.admin.name, partyId: indId(admin), partyName: `${admin.givenName} ${admin.familyName}`, '@type': 'PartyRoleRef' } };
const permissionSet = (id: string, role: RoleId, user: object) => ({
  id, href: `${TMF_PERM}/permissionSet/${id}`, '@type': 'PermissionSet',
  description: `Права роли «${ROLES[role].name}»`, creationDate: ISSUED, validFor: { startDateTime: ISSUED },
  user, granter, permissionSetSpecification: pssRef(role),
  permission: specsOf(role).map((ref) => ({ '@type': 'Permission', permissionSpecification: ref })),
});
const employeeSet = (e: Employee) => permissionSet(`PS-${e.login}`, e.role, {
  role: ROLES[e.role].name,
  securityPrincipal: { id: prId(e), href: `${TMF_PARTY_ROLE}/partyRole/${prId(e)}`, name: e.login, partyId: indId(e), partyName: `${e.givenName} ${e.familyName}`, '@type': 'PartyRoleRef' },
});
const systemSet = (s: (typeof SYSTEMS)[number]) => permissionSet(`PS-${s.id}`, s.role, { role: ROLES[s.role].name, securityPrincipal: { id: s.id, name: s.name, '@type': 'ResourceRef' } });
const allSets = () => [...EMPLOYEES.map(employeeSet), ...SYSTEMS.map(systemSet)];
export const listPermissionSets = (q: { principal?: string } = {}) => allSets().filter((s) => !q.principal || (s.user as any).securityPrincipal.id === q.principal);
export const getPermissionSet = (id: string) => allSets().find((s) => s.id === id) ?? fail('ELEMENT_NOT_FOUND', `PermissionSet ${id} не найден.`);

/* ── TMF672: CheckPermission ── */
const checks = new Map<string, object>();
let checkSeq = 0;
export function checkPermission(body: any) {
  const principalId = String(body?.user?.securityPrincipal?.id ?? '');
  const specId = String(body?.permissionSpecification?.id ?? '');
  if (!principalId || !specId) fail('VALIDATION_ERROR', 'CheckPermission: обязательны user.securityPrincipal.id и permissionSpecification.id (TMF672 CheckPermission_FVO).');
  const set = allSets().find((s) => (s.user as any).securityPrincipal.id === principalId);
  const spec = allSpecs().find((s) => s.id === specId) ?? fail('ELEMENT_NOT_FOUND', `PermissionSpecification ${specId} не найдена.`);
  const granted = !!set?.permission.some((p) => p.permissionSpecification.id === specId);
  const id = `CHK-${String(++checkSeq).padStart(6, '0')}`;
  const res = {
    id, href: `${TMF_PERM}/checkPermission/${id}`, '@type': 'CheckPermission', state: 'done',
    user: set ? set.user : body.user, permissionSpecification: pspRef(spec.function, spec.action),
    characteristic: [{ name: 'permissionGranted', valueType: 'boolean', value: granted, '@type': 'BooleanCharacteristic' }],
  };
  checks.set(id, res);
  return res;
}
export const getCheckPermission = (id: string) => checks.get(id) ?? fail('ELEMENT_NOT_FOUND', `CheckPermission ${id} не найден.`);

/** Пользователь для дашборда: кто он и какие изменения ему доступны. */
export const userView = (e: Employee) => ({
  login: e.login, name: `${e.givenName} ${e.familyName}`, role_id: e.role, role: ROLES[e.role].name, does: ROLES[e.role].does,
  can: writeFunctionsOf(e.role), party_role: prId(e), permission_set: `PS-${e.login}`,
});
/** Для экрана входа: демо-учётки (без паролей). */
export const demoAccounts = () => EMPLOYEES.map((e) => ({ login: e.login, name: `${e.givenName} ${e.familyName}`, role: ROLES[e.role].name, does: ROLES[e.role].does }));
