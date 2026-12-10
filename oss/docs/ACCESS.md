# Сотрудники, роли и права (TM Forum)

Код: `src/core/access.ts` (модели) и `src/core/roles.ts` (что умеет роль). Поля — только из официальных схем:
TMF632 Party Management v5.0.0, TMF669 Party Role Management v5.0.0, TMF672 User Role Permission Management v5.1.0.

## Как это устроено по TM Forum

| Что | Сущность TMF | Пример |
|---|---|---|
| Человек | TMF632 `Individual` (givenName, familyName, status) | `IND-montazh` — Тимур Сапаров |
| Его должность в компании | TMF669 `PartyRole` (engagedParty → Individual, partyRoleSpecification, status, validFor) | `PR-montazh` — Инсталлятор |
| Описание должности | TMF669 `PartyRoleSpecification` (permissionSpecificationSet) | `PRS-installer` |
| Одно действие | TMF672 `PermissionSpecification` (function + action read/write) | `PSP-confirm_installation-write` |
| Набор действий роли | TMF672 `PermissionSpecificationSet` (involvementRole, permissionSpecification[]) | `PSS-installer` |
| Права, выданные пользователю | TMF672 `PermissionSet` (user, granter, permission[], validFor) | `PS-montazh`, выдал `PR-admin` |
| «Можно ли?» | TMF672 `CheckPermission` (state, user, permissionSpecification) | ответ в `characteristic` `permissionGranted` |

Системы (CRM, сетевой блок, биллинг) — тоже пользователи TMF672: `securityPrincipal` типа `ResourceRef` (`SYS-billing` …), вход по токену.

## Демо-учётки

| Логин | Пароль | Роль | Может менять |
|---|---|---|---|
| admin | admin | Администратор | всё, пульт демо, заведение OLT |
| engineer | demo | Инженер техучёта | обследование адреса, точки на карте, резерв/снятие порта, пинг и перезагрузка ONT |
| noc | demo | Дежурный инженер ЦУС | пинг, перезагрузка, повторная проверка включения, авария и её устранение |
| sklad | demo | Кладовщик | выдача ONT инсталлятору, приём возврата, приход, перемещение, инвентаризация |
| montazh | demo | Инсталлятор | подтверждение монтажа, замена ONT, точка GPS |
| boss | demo | Руководитель | ничего — только просмотр |

Смотреть (карта, дома, порты, заказы, журнал) может любой вошедший. Запрет проверяет сервер (403 FORBIDDEN с подсказкой, кто это делает), интерфейс просто не показывает чужие кнопки.

## REST

```
GET  /tmf-api/partyManagement/v5/individual[/{id}]
GET  /tmf-api/partyRoleManagement/v5/partyRole[/{id}]
GET  /tmf-api/partyRoleManagement/v5/partyRoleSpecification[/{id}]
GET  /tmf-api/rolesAndPermissionsManagement/v5/permissionSpecification[/{id}]
GET  /tmf-api/rolesAndPermissionsManagement/v5/permissionSpecificationSet[/{id}]
GET  /tmf-api/rolesAndPermissionsManagement/v5/permissionSet[/{id}]   ?user.securityPrincipal.id=PR-montazh
POST /tmf-api/rolesAndPermissionsManagement/v5/checkPermission
GET  /tmf-api/rolesAndPermissionsManagement/v5/checkPermission/{id}
```
Доступ: сессия сотрудника или токен системы. Пароли не отдаются нигде.

## Биллинг (http://localhost:8787) — та же модель TMF672

Сделано в проекте Биллинга (его `docs/ACCESS.md`). Логины: admin/admin — всё; kassir — платежи, сторно, неопознанные, пополнение;
buh — расчётный цикл, счета, сверка с банком, отчёты о выплатах инсталляторам; abon — лицевые счета, подписки, клиенты, заказы и наряды;
boss-bill — смотрит всё, закрывает период и согласует выплаты (принцип четырёх глаз). Пароль — demo.
Системы в Биллинге: SYS-oss (наш токен demo-oss-token — события OSS), SYS-app, SYS-bank, SYS-mcp.
В OSS Биллинг — система SYS-billing (demo-billing-token).
