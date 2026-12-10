# Модель данных: заказ, монтаж и вознаграждение — только ресурсы TM Forum

Все сущности сценария «заказ → визит → монтаж → активация → оплата инсталлятору» хранятся как ресурсы TM Forum Open API. Структура каждого документа строго соответствует официальному файлу спецификации: проверку выполняют автотесты `tests/tmf-schema.test.ts` и `npm run conformance`. Собственных таблиц для клиентов, адресов, визитов, нарядов, инсталляторов и выплат нет.

Ресурсы TMF хранятся как документы в одной таблице `res` (api, coll, id, body). TM Forum не публикует схемы баз данных: стандарт задаёт ресурсы, поля и состояния API, а не таблицы. Собственные таблицы остались только у финансового журнала биллинга (раздел 4).

## 1. Кто: участники (SID Party / PartyRole)

| Сущность | Ресурс TM Forum | Поля, которые заполняем |
|---|---|---|
| Абонент-физлицо, штатный инсталлятор | **TMF632 Individual** | `givenName`, `familyName`, `fullName`, `individualIdentification[]` (`identificationType`=IIN, `identificationId`), `contactMedium[]` (`mediumType`=mobile/email, `characteristic.phoneNumber` / `emailAddress`), `status` |
| Абонент-юрлицо, оператор DALACOM, инсталлятор-партнёр | **TMF632 Organization** | `tradingName`, `name`, `isLegalEntity`, `organizationIdentification[]` (BIN), `contactMedium[]`, `status` |
| Роль «абонент» | **TMF629 Customer** | `name`, `engagedParty` (→ Individual/Organization), `contactMedium[]`, `status`, `validFor` |
| Роль «инсталлятор» | **TMF669 PartyRole** `name`=Installer | `engagedParty` (→ Individual для штатного, → Organization для партнёра), `characteristic[]`: `engagement` (employee \| partner), `skill`, `rating`; `account[]` → SettlementAccount; `contactMedium[]`; `roleType`* |
| Счёт для выплат инсталлятору | **TMF666 SettlementAccount** | `name`, `accountType`=settlement, `relatedParty[]` (role Installer) |
| Лицевой счёт абонента | **TMF666 BillingAccount** | `relatedParty[]` = `{ id: Customer.id, role: "Customer", @referredType: "Customer" }` |

\* `roleType` нет в файле TMF669 v4.0.0, но его требует официальный CTK той же версии. Это задокументированное расширение (TMF_CONFORMANCE.md, раздел 2).

## 2. Где: адрес и техническая возможность

| Сущность | Ресурс TM Forum | Поля |
|---|---|---|
| Адрес дома / подъезда | **TMF673 GeographicAddress** (только чтение) | `id` (MNS-b076 — дом карты Маншука; ADDR-01… — адреса техучёта), `name`, `city`, `country`=KZ, `streetName`, `streetNr`, `streetType`, `geographicSubAddress[]` (`buildingName`, `name` = подъезд, `subAddressType`) |
| Поиск адреса по строке | **TMF673 GeographicAddressValidation** | вход `submittedGeographicAddress` (`streetName`, `streetNr`, `city` или `name`), `provideAlternative`; ответ `validationResult` (success \| partial \| fails), `validGeographicAddress`, `alternateGeographicAddress[]`, `state`=done |
| Можно ли подключить | **TMF645 CheckServiceQualification** | вход `serviceQualificationItem[].service.place[]` (→ GeographicAddress); ответ `qualificationResult` (qualified \| unqualified), по позиции `state`, `qualificationResult`, `eligibilityUnavailabilityReason[]` (`code`: OUT_OF_COVERAGE, ALREADY_CONNECTED, NO_FREE_PORT, SURVEY_REQUIRED, OPERATOR_CONNECTION_ONLY; `label`), `service.serviceSpecification` (CFS_InternetAccess_GPON), `service.supportingResource[]` (шкаф ОРКСПн как PhysicalResource), `service.serviceCharacteristic[]` (`routeLengthToCabinet`, `dropPole`) |

Правила проверки взяты из данных карты сети: дом в зоне шкафа (трасса до 350 м, до 8 домов на шкаф), один частный дом — одна подписка. Каким будет ответ проверки, решает оператор. TM Forum задаёт только форму ответа.

## 3. Что и когда: заказ, визит, наряд, подписка

| Сущность | Ресурс TM Forum | Поля и состояния |
|---|---|---|
| Заказ | **TMF622 ProductOrder** | `relatedParty[]` (Customer), `notificationContact`, `channel[]`, `billingAccount`, `orderDate`, `requestedStartDate`, `expectedCompletionDate`, `completionDate`, `orderTotalPrice[]`, `state`: acknowledged → inProgress → completed \| cancelled; позиция: `action`=add, `productOffering`, `appointment` (→ Appointment), `product.place[]` (→ GeographicAddress), `itemPrice[]`, `state` |
| Отмена заказа | **TMF622 CancelProductOrder** | `productOrder`, `cancellationReason`, `effectiveCancellationDate`, `state`: done \| terminatedWithError |
| Свободное время | **TMF646 SearchTimeSlot** | вход `relatedPlace`, `requestedTimeSlot[]`; ответ `availableTimeSlot[]` (`validFor`), `searchResult`, `status`=done |
| Визит инсталлятора | **TMF646 Appointment** | `validFor` (интервал), `relatedPlace`, `category`=installation, `relatedParty[]` (Customer, Installer), `relatedEntity[]` (ProductOrder, WorkOrder), `status`: initialized → confirmed → completed \| cancelled |
| Наряд на монтаж | **TMF697 WorkOrder** | `category`=installation, `order[]` (→ ProductOrder), `billingAccount`, `place`, `appointment`, `relatedParty[]` (Customer, Installer-PartyRole), `requestedStartDate`, `completionDate`, `externalId` (номер заказа техучёта), `state`: inProgress → completed \| cancelled; позиция `orderItem[]`, `relatedEntity[]` (→ Product, role installedProduct), `work` (`workType`=installation, `deliveryTimeSlot`, `workforceEmployeeAssignment[]`: `workforceEmployee` → PartyRole, `skillType`, `timeSlot[]`, `state`) |
| Отмена наряда | **TMF697 CancelWorkOrder** | `workOrder`, `cancellationReason`, `state` |
| Подписка | **TMF637 Product** | `place[]` (→ GeographicAddress), `realizingResource[]` (шкаф ОРКСПн), `productOrderItem[]` (`productOrderId`, `orderItemId`, `orderItemAction`), `billingAccount`, `relatedParty[]` (Customer), `startDate` = дата активации, `status`: pendingActive → active \| suspended \| cancelled; `productCharacteristic[]` — только объявленные в спецификации продукта |
| Характеристики подписки | **TMF620 ProductSpecification.productSpecCharacteristic[]** | tariffCode, paymentType, bandwidthProfile, requestedStartDate, activationState, activationDate, techOrderId, accessProfile (`name`, `valueType`, `description`, `configurable`) |

Инсталлятор, адрес и время визита **не являются** характеристиками подписки. Они хранятся в наряде, в `product.place` и в визите соответственно.

## 4. Сколько: вознаграждение инсталлятору (Revenue Sharing, Open API v5)

| Сущность | Ресурс TM Forum | Поля |
|---|---|---|
| Ставки | **TMF736 PartyRevSharingAlgorithm** | RSA-GPON-INSTALL (5 000 ₸), RSA-GPON-ON-TIME (1 000 ₸), RSA-GPON-PARTNER (500 ₸): `name`, `description`, `policy[]` (→ Policy), `conditionVariable[]` (`id`: workOrderState / completedOnAppointmentDay / installerEngagement, `value`), `actionVariable[]` (`id`=amountKZT, `value`) |
| Модель | **TMF738 PartyRevSharingModel** RSM-GPON-INSTALLERS | `relatedParty[]` (оператор DALACOM, Organization), `productSpecification[]` (PS-GPON), `partyRevSharingModelItem[]` — по одной позиции на инсталлятора: `relatedParty.partyOrPartyRole` (PartyRoleRef), `partyAccount` (SettlementAccount), `sharingModelItemInvolvement[].productOffering[]`, `offeringPrice[].partyRevSharingAlgorithm[]` |
| Реестр выплат за месяц | **TMF737 PartyRevSharingReport** | `partyRevSharingModel`, `money`, `createDate`, `partyRevSharingReportItem[]` — по инсталлятору: `partyRevSharingModelItem` (`revenueSharingModelId`, `itemId`), `relatedParty`, `partyAccount`, `billPeriod`, `money`, `status`: draft → approved → paid (\| rejected), `sharingReportItemIDetail[]` — по каждому выполненному наряду: `id` = WorkOrder.id, `product[]`, `productOffering`, `partyRevSharingAlgorithm[]`, `money`, `status` |

**Правила:**
- **Начисление.** Сумма считается по выполненным нарядам TMF697 (`state=completed`). Применяются алгоритмы из позиции модели этого инсталлятора. Каждый наряд попадает в отчёт один раз.
- **Согласование.** Отчёт формирует оператор (POST). Позиции согласует руководитель расчётов, но не автор отчёта (PATCH `status=approved`). После этого отмечается выплата (`paid`). Суммы через PATCH не меняются.

**Допущения:**
- TMF736–738 опубликованы только в версии v5. Базовый путь взят по шаблону TMF630: `/tmf-api/{apiName}/v5`.
- Revenue Sharing в TM Forum предназначен для расчётов с партнёрами. Штатным инсталляторам вознаграждение считается по той же модели. Это решение заказчика: для зарплаты TM Forum отсылает к ERP, вне Open API.

## 5. Что осталось своим и почему

| Что | Почему не ресурс TM Forum |
|---|---|
| Таблицы финансового журнала (`account`, `charge`, `bill`, `payment`, `allocation`, `wallet_op`, `journal`…) | Это внутренняя бухгалтерия. Наружу она отдаётся ресурсами TMF666/678/676/654. |
| Таблица `customer` | Содержит только связь «лицевой счёт → TMF629 Customer → TMF632 Party». Персональных данных в ней нет. |
| `operator` (Алия, Руслан, ИИ-агент) | Это доступ к консоли. По TM Forum это TMF672 User Roles & Permissions, который в объём не входил. |
| `oss_event` | Очередь команд в OSS (решение биллинга против факта OSS) по контракту модуля техучёта DALACOM. |
| Внутренние `/dalacom/v1/...` | Расчётный цикл, симуляция даты, кабинет, а также **представления только для чтения** для консоли (`/orders`, `/installers`, `/installer-rewards`). Представления собираются из ресурсов TMF, а все изменения проходят через API TM Forum. |
