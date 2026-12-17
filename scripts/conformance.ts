/**
 * Probes EVERY operation (method + path) of the official specs (Swagger 2.0 and OpenAPI 3) against a fresh server with demo data,
 * validates responses against the original schemas, and writes:
 *   data/conformance.json   — raw results
 *   TMF_CONFORMANCE.md      — the conformance matrix (sources, operations, schema checks, official CTK results)
 * The CTK section is taken from data/ctk-summary.json (npm run ctk) and the test list from data/test-output.txt (npm test).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { TestServer } from "../tests/helpers.ts";
import { loadSpecs } from "../src/engine/specs.ts";

const ROOT = join(import.meta.dirname, "..");
const sources = JSON.parse(readFileSync(join(ROOT, "specs/sources.json"), "utf8"));
const BASE: Record<string, string> = { TMF666: "/tmf-api/accountManagement/v4", TMF678: "/tmf-api/customerBillManagement/v4", TMF676: "/tmf-api/paymentManagement/v4", TMF654: "/tmf-api/prepayBalanceManagement/v4", TMF620: "/tmf-api/productCatalogManagement/v4", TMF671: "/tmf-api/promotionManagement/v4", TMF637: "/tmf-api/productInventory/v4", TMF622: "/tmf-api/productOrderingManagement/v4", TMF670: "/tmf-api/paymentMethod/v4", TMF681: "/tmf-api/communicationManagement/v4",
  TMF632: "/tmf-api/party/v4", TMF629: "/tmf-api/customerManagement/v4", TMF669: "/tmf-api/partyRoleManagement/v4", TMF673: "/tmf-api/geographicAddressManagement/v4",
  TMF645: "/tmf-api/serviceQualificationManagement/v4", TMF646: "/tmf-api/appointment/v4", TMF697: "/tmf-api/workOrderManagement/v4",
  TMF672: "/tmf-api/rolesAndPermissionsManagement/v5",
  TMF621: "/tmf-api/troubleTicket/v4", TMF651: "/tmf-api/agreementManagement/v4",
  TMF736: "/tmf-api/revenueSharingAlgorithmManagement/v5", TMF737: "/tmf-api/revenueSharingReportManagement/v5", TMF738: "/tmf-api/revenueSharingModelManagement/v5" };

const ajv = new (Ajv as any)({ strict: false, allErrors: true, validateSchema: false });
(addFormats as any)(ajv);
for (const f of ["base64", "int32", "int64", "float", "double"]) ajv.addFormat(f, true);
const specs: Record<string, any> = {};
// OpenAPI 3 (v5) files are read through the server's in-memory view (#/components/schemas → #/definitions; oneOf validated as anyOf)
const views = new Map(loadSpecs().map((x) => [x.id, x.doc]));
const relax = (x: any): any => Array.isArray(x) ? x.map(relax) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k === "oneOf" ? "anyOf" : k, relax(v)])) : x;
for (const a of sources.apis) { specs[a.id] = views.get(a.id); ajv.addSchema({ $id: `spec:${a.id}`, definitions: a.localPath.endsWith(".yaml") ? relax(specs[a.id].definitions) : specs[a.id].definitions }); }
const refName = (schema: any): string | undefined => (schema?.$ref ?? schema?.items?.$ref)?.split("/").pop();

/* ── classification of every collection ── */
type Impl = "business" | "projection" | "generic" | "unsupported";
const IMPL: Record<string, { impl: Impl; note: string; tests: string[] }> = {
  "TMF666 /billingAccount": { impl: "business", note: "Лицевой счёт: создание клиента и счёта, балансы и paymentStatus вычисляются по журналу", tests: ["tmf-schema: TMF666 /billingAccount", "tmf-schema: создание счёта через POST", "postpaid: просрочка и ограничение"] },
  "TMF678 /customerBill": { impl: "business", note: "Счёт: выставляется расчётным циклом; state partiallyPaid/settled вычисляется по оплатам; PATCH — только onHold/validated/sent до оплаты", tests: ["postpaid: все шаги", "proration: ручная сверка", "tmf-schema: TMF678 /customerBill", "tmf-schema: TMF630 ошибки"] },
  "TMF678 /appliedCustomerBillingRate": { impl: "projection", note: "Строки начислений с версией цены, днями и формулой; корректировки — отдельные записи", tests: ["proration: подключение 17.01", "proration: корректировка", "tmf-schema: TMF678 /appliedCustomerBillingRate"] },
  "TMF678 /customerBillOnDemand": { impl: "business", note: "Счёт по требованию: закрытый невыставленный период или внецикловый счёт по корректировкам", tests: ["tmf-schema: customerBillOnDemand"] },
  "TMF676 /payment": { impl: "business", note: "Платёж: идемпотентность (Idempotency-Key / correlatorId), разнесение (paymentItem или FIFO), аванс; непроводимый платёж регистрируется со status=rejected и причиной без движения денег", tests: ["postpaid: оплаты 2 000 и 4 000", "reliability: повтор, конфликт ключа, 20 параллельных"] },
  "TMF676 /refund": { impl: "business", note: "Возврат неразнесённого аванса", tests: ["conformance: probe"] },
  "TMF654 /bucket": { impl: "projection", note: "Денежный баланс предоплатного счёта (remainingValue, reservedValue); POST — расширение для немонетарных бакетов (см. раздел «Расширения»)", tests: ["prepaid: все шаги", "tmf-schema: TMF654 /bucket"] },
  "TMF654 /topupBalance": { impl: "business", note: "Пополнение кошелька; автосписание отклонённого периода", tests: ["prepaid: пополнение 7 500", "reliability: параллельные пополнения"] },
  "TMF654 /adjustBalance": { impl: "business", note: "Списания за период (adjustType=recurring) и ручные корректировки; при нехватке — status=failed с причиной", tests: ["prepaid: отказ при нулевом балансе", "prepaid: ручное списание больше остатка"] },
  "TMF654 /reserveBalance": { impl: "business", note: "Резерв средств: уменьшает доступный остаток; снятие — PATCH status=cancelled или DELETE", tests: ["conformance: probe", "CTK TMF654"] },
  "TMF654 /accumulatedBalance": { impl: "projection", note: "Итоговый баланс лицевого счёта", tests: ["tmf-schema: TMF654 /accumulatedBalance"] },
  "TMF654 /transferBalance": { impl: "unsupported", note: "Не входит в контур: один денежный баланс на лицевой счёт → 501 Not Implemented", tests: ["conformance: probe"] },
  "TMF654 /balanceActionHistory": { impl: "generic", note: "Список по спецификации; история операций ведётся в журнале /dalacom/v1/journal", tests: ["conformance: probe"] },
  "TMF620 /productOffering": { impl: "business", note: "Тарифы; продаваемость (lifecycleStatus, isSellable) проверяется при подключении", tests: ["tmf-schema: TMF620 /productOffering", "tmf-schema: архивный тариф не подключается"] },
  "TMF671 /promotion": { impl: "business", note: "Акции (PROMO-001 «Скидка 50% на Интернет первые 3 месяца»): сегмент, тарифы, срок — pattern.criteriaGroup; скидка — action → POP priceType=discount; новому подключению пишется TMF637 productPriceAlteration, в заказе TMF622 itemPrice.priceAlteration", tests: ["promo: TMF671: акция PROMO-001 в каталоге", "promo: аванс — 3 списания по 50 %, с 4-го месяца полная цена", "promo: постоплата — скидка 50 % отдельной строкой счёта", "promo: действующие абоненты и смена тарифа акцию не получают"] },
  "TMF620 /productOfferingPrice": { impl: "business", note: "Версии цены (version, validFor); формат суммы проверяется", tests: ["proration: новая версия цены не меняет счёт", "tmf-schema: TMF620 /productOfferingPrice"] },
  "TMF622 /productOrder": { impl: "business", note: "Order-to-Activate: заказ с productOffering открывает лицевой счёт (клиент — ссылка на CRM), подписку pendingActive и команду активации; WFM назначает инсталлятора; state=completed по факту активации. Заказ без productOffering хранится по спецификации", tests: ["order-to-cash: заказ из приложения", "order-to-cash: монтаж → completed", "CTK TMF622"] },
  "TMF622 /cancelProductOrder": { impl: "business", note: "Отмена до активации: подписка cancelled, команда активации отозвана, начислений и вознаграждения нет; после активации — terminatedWithError", tests: ["order-to-cash: cancelProductOrder"] },
  "TMF670 /paymentMethod": { impl: "business", note: "Способы оплаты абонента; номер карты и CVV не хранятся (только 4 цифры и токен); один предпочтительный = автоплатёж для предоплаты", tests: ["order-to-cash: TMF670", "order-to-cash: автоплатёж"] },
  "TMF621 /troubleTicket": { impl: "business", note: "Обращение клиента в поддержку из приложения: номер TT-…, статус acknowledged и даты ставит сервер; приложение создаёт обращение только от своего Customer и видит только свои", tests: ["app-security: кабинет по TM Forum", "ui-check: обращение в поддержку"] },
  "TMF651 /agreement": { impl: "business", note: "Договор-оферта: создаётся заказом TMF622 (engagedParty — Customer, documentNumber — заказ, подпись SMS-кодом в agreementAuthorization)", tests: ["app-security: кабинет по TM Forum"] },
  "TMF651 /agreementSpecification": { impl: "business", note: "Шаблон договора AS-OFFER «Договор-оферта DALACOM» (вложение — текст оферты)", tests: ["app-security: кабинет по TM Forum"] },
  "TMF681 /communicationMessage": { impl: "business", note: "Уведомления биллинга: счёт, напоминание до срока, ограничение/восстановление, платёж, низкий баланс, активация, заказ — одно сообщение на факт", tests: ["order-to-cash: TMF681", "CTK TMF681"] },
  "TMF632 /individual": { impl: "business", note: "Физлицо (Party): абонент, штатный инсталлятор; ИИН — individualIdentification, телефон — contactMedium. Биллинг не хранит персональные данные в своих таблицах", tests: ["order-to-cash: TM Forum поток приложения", "CTK TMF632"] },
  "TMF632 /organization": { impl: "business", note: "Организация (Party): юрлицо-абонент, оператор DALACOM, инсталлятор-партнёр", tests: ["CTK TMF632"] },
  "TMF629 /customer": { impl: "business", note: "Роль «Абонент»: engagedParty → Individual/Organization; BillingAccount.relatedParty ссылается на Customer", tests: ["order-to-cash: клиент — TMF629 Customer", "CTK TMF629"] },
  "TMF669 /partyRole": { impl: "business", note: "Роль «Installer» (инсталлятор): engagedParty, рейтинг и тип (employee/partner) — characteristic, счёт выплат — account (SettlementAccount)", tests: ["order-to-cash: наряд TMF697 с инсталлятором-PartyRole", "CTK TMF669"] },
  "TMF673 /geographicAddress": { impl: "projection", note: "Адреса из карты сети Маншук и демо-адреса техучёта (только чтение по спецификации)", tests: ["order-to-cash: карта сети Маншук"] },
  "TMF673 /geographicAddressValidation": { impl: "business", note: "Поиск адреса: validationResult success | partial | fails, validGeographicAddress / alternateGeographicAddress", tests: ["order-to-cash: карта сети Маншук"] },
  "TMF645 /checkServiceQualification": { impl: "business", note: "Можно ли подключить GPON по адресу: статус дома на карте сети (можно подключить / подключён / нет техвозможности), один частный дом — одна подписка; supportingResource — шкаф ОРКСПн; eligibilityUnavailabilityReason", tests: ["order-to-cash: TM Forum поток приложения", "order-to-cash: карта сети Маншук"] },
  "TMF646 /searchTimeSlot": { impl: "business", note: "Свободные интервалы визита: 4 дня × 3 интервала, ёмкость = активные инсталляторы", tests: ["order-to-cash: TM Forum поток приложения"] },
  "TMF646 /appointment": { impl: "business", note: "Бронь визита: initialized → confirmed (заказ) → completed (наряд) | cancelled (отмена заказа)", tests: ["order-to-cash: TM Forum поток приложения", "order-to-cash: cancelProductOrder"] },
  "TMF697 /workOrder": { impl: "business", note: "Наряд на монтаж: создаётся заказом, инсталлятор — workforceEmployeeAssignment и relatedParty Installer; PATCH state=completed → активация в OSS", tests: ["order-to-cash: TMF697 инсталлятор закрыл наряд"] },
  "TMF697 /cancelWorkOrder": { impl: "business", note: "Отмена наряда до выполнения; визит отменяется", tests: ["conformance: probe"] },
  "TMF736 /partyRevSharingAlgorithm": { impl: "business", note: "Ставки вознаграждения: монтаж 5 000 ₸, бонус за день визита 1 000 ₸, надбавка партнёру 500 ₸ (actionVariable / conditionVariable)", tests: ["order-to-cash: Revenue Sharing"] },
  "TMF738 /partyRevSharingModel": { impl: "business", note: "Модель «Вознаграждение инсталляторам GPON»: позиция на каждого инсталлятора (PartyRole, SettlementAccount, алгоритмы)", tests: ["order-to-cash: Revenue Sharing"] },
  "TMF737 /partyRevSharingReport": { impl: "business", note: "Реестр выплат за период: позиции по инсталляторам с детализацией по нарядам; draft → approved (руководитель, не автор) → paid", tests: ["order-to-cash: Revenue Sharing"] },
  "TMF672 /permissionSpecification": { impl: "business", note: "Одно действие биллинга: function (payment, billingRun …) + action write/read", tests: ["access: TMF632 → TMF669 → TMF672"] },
  "TMF672 /permissionSpecificationSet": { impl: "business", note: "Набор прав должности (involvementRole): Администратор, Кассир, Бухгалтер, Оператор абонотдела, Руководитель расчётов, системы", tests: ["access: TMF632 → TMF669 → TMF672"] },
  "TMF672 /permissionSet": { impl: "business", note: "Права пользователя: user.securityPrincipal → PartyRole сотрудника или ResourceRef системы; granter — администратор; сервер проверяет их на каждом изменении, правка действует сразу", tests: ["access: права меняются через TMF672 сразу", "access: кассир / бухгалтер / руководитель"] },
  "TMF672 /checkPermission": { impl: "business", note: "«Можно ли?»: state done, ответ в characteristic permissionGranted (в схеме поля для ответа нет)", tests: ["access: TMF672 CheckPermission"] },
  "TMF637 /product": { impl: "business", note: "Подписка: подключение, смена тарифа с даты (внутренняя операция), статус suspended при ограничении", tests: ["postpaid: статус suspended/active", "proration: смена тарифа", "tmf-schema: POST product"] },
};
const implOf = (api: string, coll: string) => IMPL[`${api} ${coll}`] ?? { impl: coll.startsWith("/hub") || coll.startsWith("/listener") ? "generic" as Impl : "generic" as Impl, note: "Хранение и CRUD по спецификации (TMF630), без финансового эффекта", tests: ["conformance: probe"] };

/* ── payload builder from *_Create definitions ── */
function sample(api: string, def: string, depth = 0): any {
  const d = specs[api].definitions[def];
  if (!d || depth > 3) return {};
  const out: any = {};
  for (const k of d.required ?? []) {
    const p = d.properties?.[k] ?? {};
    const r = refName(p);
    if (p.type === "array") out[k] = [r ? sample(api, r, depth + 1) : "conformance"];
    else if (r) out[k] = { id: "x-1", ...sample(api, r, depth + 1) };
    else if (p.enum) out[k] = p.enum[0];
    else if (p.type === "number" || p.type === "integer") out[k] = 1;
    else if (p.type === "boolean") out[k] = true;
    else out[k] = p.format === "date-time" ? "2026-12-01T00:00:00Z" : "conformance";
  }
  return out;
}

const party = [{ id: "CONF-1", name: "Conformance Customer", role: "customer", "@referredType": "Individual" }];
const CREATE: Record<string, (api: string) => any> = {
  "TMF666 /billingAccount": () => ({ name: "Conformance Customer", accountType: "postpaid", relatedParty: party }),
  "TMF666 /partyAccount": () => ({ name: "Conformance party account", relatedParty: party }),
  "TMF666 /settlementAccount": () => ({ name: "Conformance settlement account", relatedParty: party }),
  "TMF666 /financialAccount": () => ({ name: "Conformance financial account", relatedParty: party }),
  "TMF678 /customerBillOnDemand": () => ({ billingAccount: { id: "LS-100006" } }),
  "TMF676 /payment": () => ({ account: { id: "LS-100002" }, paymentMethod: { id: "PM-TEST" }, totalAmount: { unit: "KZT", value: 10 } }),
  "TMF676 /refund": () => ({ account: { id: "LS-100001" }, paymentMethod: { id: "PM-TEST" }, totalAmount: { unit: "KZT", value: 100 } }),
  "TMF654 /topupBalance": () => ({ amount: { amount: 100, units: "KZT" }, usageType: "monetary", bucket: { id: "BKT-LS-100003" }, partyAccount: { id: "LS-100003" } }),
  "TMF654 /adjustBalance": () => ({ amount: { amount: -10, units: "KZT" }, usageType: "monetary", bucket: { id: "BKT-LS-100003" }, reason: "Conformance" }),
  "TMF654 /reserveBalance": () => ({ amount: { amount: 20, units: "KZT" }, usageType: "monetary", bucket: { id: "BKT-LS-100003" }, partyAccount: { id: "LS-100003" } }),
  "TMF654 /transferBalance": (api) => ({ ...sample(api, "TransferBalance_Create"), amount: { amount: 1, units: "KZT" }, usageType: "monetary", bucket: { id: "BKT-LS-100003" }, receiverBucket: { id: "BKT-LS-100004" }, receiverBucketUsageType: "monetary", reason: "Conformance" }),
  "TMF620 /importJob": () => ({ url: "https://catalog.example.kz/import/catalog.json" }),
  "TMF620 /exportJob": () => ({ url: "https://catalog.example.kz/export/", query: "lifecycleStatus=Launched" }),
  "TMF671 /promotion": () => ({ name: "Conformance promotion", lifecycleStatus: "In design", promotionType: "Discount" }),
  "TMF620 /productOfferingPrice": () => ({ name: "Conformance price", priceType: "recurring", price: { unit: "KZT", value: 1000 } }),
  "TMF637 /product": () => ({ status: "created", productOffering: { id: "PO-DAL100" }, billingAccount: { id: "LS-100006" } }),
  "TMF622 /productOrder": () => ({ productOrderItem: [{ id: "1", action: "add" }], relatedParty: party }),
  "TMF632 /individual": () => ({ givenName: "Conformance", familyName: "Individual" }),
  "TMF632 /organization": () => ({ tradingName: "Conformance Organization" }),
  // an Individual without the Customer role (the demo subscribers already have it): the staff party of the cashier
  "TMF629 /customer": () => ({ name: "Conformance Customer", engagedParty: { id: "IND-kassir", "@referredType": "Individual" } }),
  "TMF669 /partyRole": () => ({ name: "Installer", engagedParty: { id: "IND-0001", "@referredType": "Individual" } }),
  "TMF673 /geographicAddressValidation": () => ({ provideAlternative: true, submittedGeographicAddress: { streetName: "Победы", streetNr: "11", city: "Маншук" } }),
  "TMF645 /checkServiceQualification": () => ({ serviceQualificationItem: [{ id: "1", service: { place: [{ id: "ADDR-MNS-077", role: "installationAddress", "@referredType": "GeographicAddress" }] } }] }),
  "TMF646 /searchTimeSlot": () => ({ relatedPlace: { id: "ADDR-MNS-056", role: "installationAddress", "@referredType": "GeographicAddress" } }),
  "TMF646 /appointment": () => ({ validFor: freeSlot, relatedPlace: { id: "ADDR-MNS-056", role: "installationAddress", "@referredType": "GeographicAddress" } }),
  "TMF697 /workOrder": () => ({ category: "installation", workOrderItem: [{ id: "1", action: "add" }] }),
  "TMF697 /cancelWorkOrder": () => ({ workOrder: { id: created["TMF697/workOrder"] }, cancellationReason: "Conformance" }),
  "TMF672 /permissionSpecification": () => ({ "@type": "PermissionSpecification", name: "Conformance", function: "conformance", action: "write" }),
  "TMF672 /permissionSpecificationSet": () => ({ "@type": "PermissionSpecificationSet", name: "Conformance", involvementRole: "Conformance", permissionSpecification: [{ "@type": "PermissionSpecificationRef", id: "PSP-payment-write" }] }),
  "TMF672 /permissionSet": () => ({ "@type": "PermissionSet", user: { "@type": "RelatedSecurityPrincipal", role: "Conformance", securityPrincipal: { "@type": "ResourceRef", id: "SYS-conformance" } }, permission: [{ "@type": "Permission", permissionSpecification: { "@type": "PermissionSpecificationRef", id: "PSP-payment-write" } }] }),
  "TMF672 /checkPermission": () => ({ "@type": "CheckPermission", user: { "@type": "RelatedSecurityPrincipal", role: "Кассир", securityPrincipal: { "@type": "PartyRoleRef", id: "PR-kassir" } }, permissionSpecification: { "@type": "PermissionSpecificationRef", id: "PSP-payment-write" } }),  "TMF736 /partyRevSharingAlgorithm": () => ({ "@type": "PartyRevSharingAlgorithm", name: "Conformance algorithm", actionVariable: [{ id: "amountKZT", value: "1", "@type": "PartyRevSharingPolicyActionVariable" }] }),
  "TMF738 /partyRevSharingModel": () => ({ "@type": "PartyRevSharingModel", name: "Conformance model", relatedParty: [{ role: "Operator", "@type": "RelatedPartyRefOrPartyRoleRef", partyOrPartyRole: { "@type": "PartyRef", id: "ORG-DALACOM", "@referredType": "Organization" } }], partyRevSharingModelItem: [{ id: "1", "@type": "PartyRevSharingModelItem" }] }),
  "TMF737 /partyRevSharingReport": () => ({ "@type": "PartyRevSharingReport", money: { unit: "KZT", value: 0 }, partyRevSharingModel: { id: "RSM-GPON-INSTALLERS", "@type": "PartyRevSharingModelRef" }, partyRevSharingReportItem: [{ "@type": "PartyRevSharingReportItem", billPeriod: { startDateTime: "2027-01-01T00:00:00+05:00" } }] }),   // the demo history (to 16.02.2027) has installs in January outside a report
  "TMF622 /cancelProductOrder": () => ({ productOrder: { id: created["TMF622/productOrder"] }, cancellationReason: "Conformance" }),
  "TMF670 /paymentMethod": () => ({ name: "Conformance card", "@type": "bankCard", account: [{ id: "LS-100001" }] }),
  "TMF621 /troubleTicket": () => ({ description: "Conformance", severity: "minor", ticketType: "Вопрос", relatedParty: [{ id: "CUST-0001", role: "Customer", "@referredType": "Customer" }] }),
  "TMF651 /agreement": () => ({ name: "Conformance agreement", agreementType: "Договор-оферта", engagedParty: [{ id: "CUST-0001", name: "Conformance Customer", "@referredType": "Customer" }], agreementItem: [{ productOffering: [{ id: "PO-DAL100", "@referredType": "ProductOffering" }] }] }),
  "TMF651 /agreementSpecification": () => ({ name: "Conformance specification", attachment: [{ name: "Conformance", url: "/docs/oferta.html", mimeType: "text/html" }] }),
  "TMF681 /communicationMessage": () => ({ content: "Conformance", messageType: "SMS", receiver: [{ id: "CUST-0001", phoneNumber: "+7 700 000 00 00" }], sender: { id: "DALACOM" } }),
};
const PATCH: Record<string, any> = {
  "TMF678 /customerBill": { state: "onHold" },
  "TMF654 /reserveBalance": { status: "cancelled" },
};
/** documented, intentional non-2xx answers */
const EXPECTED: Record<string, { status: number; why: string }> = {
  "TMF654 POST /transferBalance": { status: 501, why: "перевод между балансами не входит в контур" },
  "TMF676 PATCH /payment/{id}": { status: 409, why: "проведённый платёж неизменяем, исправление — возврат (refund)" },
  "TMF676 DELETE /payment/{id}": { status: 409, why: "проведённый платёж не удаляется" },
  "TMF654 DELETE /topupBalance/{id}": { status: 409, why: "проведённая операция не удаляется, исправление — adjustBalance" },
  "TMF654 DELETE /adjustBalance/{id}": { status: 409, why: "проведённая операция не удаляется" },
  "TMF654 PATCH /transferBalance/{id}": { status: 404, why: "ресурсы не создаются (501)" },
  "TMF654 GET /transferBalance/{id}": { status: 404, why: "ресурсы не создаются (501)" },
  "TMF654 DELETE /transferBalance/{id}": { status: 404, why: "ресурсы не создаются (501)" },
  "TMF654 GET /balanceActionHistory/{id}": { status: 404, why: "коллекция пуста: схема v4 описывает историю переводов (receiverLogicalResource обязателен); история операций баланса — /dalacom/v1/journal" },
};

const s = new TestServer();
await s.start();
await s.reset();
{ const due = (await s.acc360("LS-100001")).balances.outstanding / 100; await s.pay("LS-100001", due + 500); } // overpayment → advance of 500 ₸ for the refund probe
const freeSlot = (await s.post("/tmf-api/appointment/v4/searchTimeSlot", { relatedPlace: { id: "ADDR-MNS-056", role: "installationAddress", "@referredType": "GeographicAddress" } })).body.availableTimeSlot[0].validFor;

interface Row { api: string; method: string; path: string; operationId?: string; kind: string; impl: Impl; note: string; status?: number; expected: string; ok: boolean; schema?: string; detail?: string; tests: string[] }
const rows: Row[] = [];
const created: Record<string, string> = {};

for (const a of sources.apis) {
  const spec = specs[a.id];
  const paths = Object.entries<any>(spec.paths);
  const order = (m: string) => ["post", "get", "patch", "put", "delete"].indexOf(m);
  const ops: { path: string; method: string; op: any }[] = [];
  for (const [p, o] of paths) for (const m of Object.keys(o).filter((k) => ["get", "post", "patch", "put", "delete"].includes(k))) ops.push({ path: p, method: m, op: o[m] });
  // collections first (POST creates ids used by item operations), DELETE last
  ops.sort((x, y) => (x.path.includes("{") ? 1 : 0) - (y.path.includes("{") ? 1 : 0) || (x.method === "delete" ? 1 : 0) - (y.method === "delete" ? 1 : 0) || order(x.method) - order(y.method));
  for (const { path, method, op } of ops) {
    const segs = path.split("/").filter(Boolean);
    const coll = "/" + segs.filter((x) => !x.startsWith("{"))[0];
    const isItem = path.includes("{");
    const kind = coll === "/hub" ? `hub-${method}` : coll === "/listener" ? "listener" : `${isItem ? "item" : "coll"}-${method}`;
    const info = implOf(a.id, coll);
    const key = `${a.id} ${method.toUpperCase()} ${path}`;
    const ok2xx = method === "post" ? 201 : method === "delete" ? 204 : 200;
    const exp = EXPECTED[key];
    const row: Row = { api: a.id, method: method.toUpperCase(), path, operationId: op.operationId, kind, impl: info.impl, note: info.note, expected: exp ? `${exp.status} — ${exp.why}` : String(ok2xx), ok: false, tests: info.tests };
    const base = BASE[a.id];
    const okResp = Object.keys(op.responses ?? {}).find((c) => /^20[01]$/.test(c));
    const respDef = okResp ? refName(op.responses[okResp].schema) : undefined;
    let r: any;
    try {
      if (kind === "hub-post") { r = await s.post(`${base}/hub`, { callback: `${s.base}/tmf-api/productInventory/v4/listener`, query: "" }); created[`${a.id}/hub`] = r.body?.id; }
      else if (kind === "hub-delete") r = await s.call("DELETE", `${base}/hub/${created[`${a.id}/hub`]}`);
      else if (kind === "listener") r = await s.post(`${base}${path}`, { eventId: randomUUID(), eventType: path.split("/").pop(), event: {} });
      else if (kind === "coll-get") r = await s.get(`${base}${coll}`);
      else if (kind === "coll-post") {
        const bodyDef = refName((op.parameters ?? []).find((x: any) => x.in === "body")?.schema);
        const body = CREATE[`${a.id} ${coll}`]?.(a.id) ?? (bodyDef ? { name: `Conformance ${coll.slice(1)}`, ...sample(a.id, bodyDef) } : {});
        r = await s.post(`${base}${coll}`, body, { "Idempotency-Key": randomUUID() });
        if (r.status === 201) created[`${a.id}${coll}`] = r.body.id;
      } else {
        let id = created[`${a.id}${coll}`];
        if (!id || (a.id === "TMF678" && coll === "/customerBill")) { const l = await s.get(`${base}${coll}`); id = (l.body?.find((d: any) => d.state === "sent") ?? l.body?.[0])?.id; }
        if (!id && !exp) { row.detail = "нет экземпляров для проверки"; }
        const url = `${base}${coll}/${encodeURIComponent(id ?? "none")}`;
        if (method === "get") r = await s.get(url);
        else if (method === "patch") {
          const upd = refName((op.parameters ?? []).find((x: any) => x.in === "body")?.schema);
          const props = upd ? Object.keys(specs[a.id].definitions[upd]?.properties ?? {}) : [];
          const body = PATCH[`${a.id} ${coll}`] ?? (props.includes("description") ? { description: "Conformance patch" } : props.includes("name") ? { name: "Conformance patch" } : {});
          r = await s.patch(url, body);
        } else if (method === "delete") r = await s.call("DELETE", url);
        else r = await s.call(method.toUpperCase(), url, {});
      }
    } catch (e: any) { row.detail = e.message; }
    row.status = r?.status;
    row.ok = exp ? r?.status === exp.status : r?.status === ok2xx;
    if (row.ok && r?.status < 300 && r?.body && respDef && specs[a.id].definitions[respDef] && !kind.startsWith("hub")) {
      const v = ajv.compile({ $ref: `spec:${a.id}#/definitions/${respDef}` });
      const docs = Array.isArray(r.body) ? r.body : [r.body];
      const bad = docs.filter((d: any) => !v(d));
      row.schema = bad.length ? `✖ ${respDef}: ${ajv.errorsText(v.errors).slice(0, 160)}` : `✔ ${respDef}${Array.isArray(r.body) ? ` ×${docs.length}` : ""}`;
      if (bad.length) row.ok = false;
    }
    if (!row.ok && r?.body?.message) row.detail = `${r.body.code ?? ""} ${String(r.body.message).slice(0, 160)}`;
    rows.push(row);
  }
}
/* operations served in addition to the spec (required by the official CTK of the same version) */
const extRows: any[] = [];
{
  const r = await s.post("/tmf-api/prepayBalanceManagement/v4/bucket", { usageType: "data", partyAccount: { id: "LS-100003" }, remainingValue: { amount: 1024, units: "MB" } });
  const v = ajv.compile({ $ref: "spec:TMF654#/definitions/Bucket" });
  {
    const pr = await s.post("/tmf-api/partyRoleManagement/v4/partyRole", { name: "Conformance role" });
    const pp = pr.status === 201 ? await s.patch(`/tmf-api/partyRoleManagement/v4/partyRole/${pr.body.id}`, { roleType: { name: "Conformance" } }) : pr;
    const vr = ajv.compile({ $ref: "spec:TMF669#/definitions/PartyRole" });
    extRows.push({ api: "TMF669", method: "атрибут", path: "PartyRole.roleType", status: pp.status, ok: pp.status === 200 && pp.body.roleType?.name === "Conformance" && vr(pp.body), schema: vr(pp.body) ? "✔ PartyRole" : `✖ ${ajv.errorsText(vr.errors)}`,
      why: "CTK-TMF669-PartyRole 4.0.0 требует атрибут roleType (объект) в каждом PartyRole (и в ответах списка) и меняет его PATCH-запросом; в TMF669-PartyRole-v4.0.0.swagger.json атрибута нет. Сервер добавляет roleType ({name}) и разрешает его в PATCH; схема спецификации допускает дополнительные свойства." });
  }
  {
    // TMF620 ProductOffering: Kazakh texts and the approval route (docs/PRODUCT_CATALOG.md 5.9, 6.3) — a draft by the author, a visa by finance
    const PC = "/tmf-api/productCatalogManagement/v4", as = (login: string) => ({ "X-Operator": login });
    const pop = await s.post(`${PC}/productOfferingPrice`, { name: "Conformance price", priceType: "recurring", recurringChargePeriodType: "month", price: { unit: "KZT", value: 1000 } }, as("product"));
    const po = await s.post(`${PC}/productOffering`, { name: "Conformance offering", productOfferingPrice: [{ id: pop.body?.id }] }, as("product"));
    const kk = po.status === 201 ? await s.patch(`${PC}/productOffering/${po.body.id}`, { nameKk: "Сәйкестік тарифі", descriptionKk: "Тексеру" }, as("product")) : po;
    const sent = kk.status === 200 ? await s.patch(`${PC}/productOffering/${po.body.id}`, { approvalStatus: "pendingReview" }, as("product")) : kk;
    const fin = sent.status === 200 ? await s.patch(`${PC}/productOffering/${po.body.id}`, { approval: [...sent.body.approval, { role: "finance", decision: "approved" }] }, as("fin")) : sent;
    const vo = ajv.compile({ $ref: "spec:TMF620#/definitions/ProductOffering" });
    const good = (r: any) => r.status === 200 && vo(r.body);
    extRows.push({ api: "TMF620", method: "атрибут", path: "ProductOffering.nameKk, descriptionKk", status: kk.status, ok: good(kk) && kk.body.nameKk === "Сәйкестік тарифі", schema: vo(kk.body) ? "✔ ProductOffering" : `✖ ${ajv.errorsText(vo.errors)}`,
      why: "Название и описание тарифа на казахском (решения Q14, D4): name / description остаются русскими. В TMF620-ProductCatalog-v4.1.0.swagger.json второго языка нет; схема допускает дополнительные свойства." });
    extRows.push({ api: "TMF620", method: "атрибут", path: "ProductOffering.approvalStatus, approval[]", status: fin.status, ok: good(fin) && fin.body.approvalStatus === "pendingReview" && fin.body.approval?.length === 2, schema: vo(fin.body) ? "✔ ProductOffering" : `✖ ${ajv.errorsText(vo.errors)}`,
      why: "Маршрут согласования тарифа (PRODUCT_CATALOG.md 6.3, решения Q1, Q3, E1–E4): approvalStatus отдельно от lifecycleStatus, журнал виз approval[] (role, decision, party — TMF669 PartyRole, date, version, comment, productOrder). В TMF620 v4.1.0 согласования нет, подходящего API в specs/official/ нет; схема допускает дополнительные свойства." });
    // E3: a new price of a tariff on sale — the author proposes it, finance gives the visa (TMF620 PATCH /productOfferingPrice)
    const pr = await s.post("/dalacom/v1/tariffs/PO-DAL100/prices", { amount: 5172.41, validFrom: "2099-01-01" }, as("product"));
    const cur = pr.status === 200 ? await s.get(`${PC}/productOfferingPrice/${pr.body.popId}`) : pr;
    const pv = cur.status === 200 ? await s.patch(`${PC}/productOfferingPrice/${pr.body.popId}`, { approval: [...cur.body.approval, { role: "finance", decision: "approved" }] }, as("fin")) : cur;
    const vp = ajv.compile({ $ref: "spec:TMF620#/definitions/ProductOfferingPrice" });
    extRows.push({ api: "TMF620", method: "атрибут", path: "ProductOfferingPrice.approvalStatus, approval[]", status: pv.status, ok: pv.status === 200 && vp(pv.body) && pv.body.approvalStatus === "pendingFinal" && pv.body.approval?.length === 2, schema: vp(pv.body) ? "✔ ProductOfferingPrice" : `✖ ${ajv.errorsText(vp.errors)}`,
      why: "Новая цена опубликованного тарифа — маршрут «финансы → руководитель коммерческого блока» (решение E3, PRODUCT_CATALOG.md 7.3): версия цены In design со статусом согласования и журналом виз, как у ProductOffering. В TMF620 v4.1.0 согласования нет; схема допускает дополнительные свойства." });
  }
  extRows.push({ api: "TMF654", method: "POST", path: "/bucket", status: r.status, ok: r.status === 201 && v(r.body), schema: r.status === 201 ? (v(r.body) ? "✔ Bucket" : `✖ ${ajv.errorsText(v.errors)}`) : "—",
    why: "CTK-TMF654-PrepayBalance 4.0.0 вызывает POST /bucket, в TMF654-PrepayBalance-v4.0.0.swagger.json (и во втором файле v4.0.0 репозитория) операции нет. Создаются только немонетарные бакеты (voice/data/sms/other) без финансового эффекта; денежный бакет создаётся вместе с предоплатным лицевым счётом, POST с usageType=monetary → 409." });
}
await s.dispose();
writeFileSync(join(ROOT, "data", "conformance.json"), JSON.stringify({ executed: new Date().toISOString(), rows }, null, 2));

/* ── matrix document ── */
const ctk = existsSync(join(ROOT, "data/ctk-summary.json")) ? JSON.parse(readFileSync(join(ROOT, "data/ctk-summary.json"), "utf8")) : null;
const testsOut = existsSync(join(ROOT, "data/test-output.txt")) ? readFileSync(join(ROOT, "data/test-output.txt"), "utf8") : "";
const passed = [...testsOut.matchAll(/^✔ (.+?) \([\d.]+ms\)$/gm)].map((m) => m[1]);
const failed = [...testsOut.matchAll(/^✖ (.+?) \([\d.]+ms\)$/gm)].map((m) => m[1]);
const IMPL_RU: Record<Impl, string> = { business: "Реализовано: бизнес-логика", projection: "Реализовано: проекция журнала (только чтение)", generic: "Реализовано: хранение по спецификации", unsupported: "Не поддерживается (501)" };
const md: string[] = [];
const okCount = rows.filter((r) => r.ok).length;
md.push(`# TMF_CONFORMANCE — DALACOM BSS/OSS Billing`, "",
  `Матрица соответствия TM Forum Open API. Документ сгенерирован командой \`npm run conformance\` ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC по фактическим результатам; разделы проверки схем, официального CTK и сертификации описаны отдельно.`, "",
  `**Итог:** ${okCount}/${rows.length} операций дали ожидаемый ответ на проверочном прогоне; автотесты: ${passed.length} пройдено, ${failed.length} не пройдено; официальный CTK: ${ctk ? ctk.kits.map((k: any) => `${k.api} ${k.assertions?.passed ?? 0}/${k.assertions?.total ?? 0}`).join(", ") : "не запускался"}. Сертификация TM Forum не проводилась.`, "");
md.push(`## 1. Источники`, "", `| API | Название | Версия | Репозиторий | Commit | Файл | SHA-256 | Лицензия |`, `|---|---|---|---|---|---|---|---|`);
for (const a of sources.apis) md.push(`| ${a.id} | ${a.name} | ${a.version} | ${a.repo} | \`${a.commit.slice(0, 12)}\` (${a.commitDate.slice(0, 10)}${a.tag ? `, tag ${a.tag}` : ", тегов нет"}) | \`${a.localPath}\` | \`${a.sha256.slice(0, 16)}…\` | ${a.license} |`);
md.push("", `Авторитетный каталог: https://www.tmforum.org/oda/open-apis/directory/ . Полные контрольные суммы: \`specs/sources.json\`, проверка: \`npm run specs:verify\`.`, "",
  `ODA-компоненты (архитектура): ${sources.oda.map((o: any) => `${o.id} ${o.name} ${o.release} (commit \`${o.commit.slice(0, 12)}\`)`).join("; ")}.`, "",
  `Отличие от опубликованного файла: в TMF676 v4.0.0 указан \`basePath: /payment/v4/\` (совпадает с TMF672 и расходится с руководством TMF676 и официальным CTK). Сервис отдаёт TMF676 по \`/tmf-api/paymentManagement/v4\`; сами схемы не изменены.`, "");
md.push(`## 2. Операции`, "", `Статусы: «бизнес-логика» — операция проводит деньги/меняет состояние по правилам биллинга; «проекция» — ресурс формируется из финансового журнала; «хранение по спецификации» — CRUD TMF630 без финансового эффекта. Проверка — фактический HTTP-ответ проверочного прогона и проверка тела по схеме оригинальной спецификации.`, "");
for (const a of sources.apis) {
  md.push(`### ${a.id} ${a.name} v${a.version} — \`${BASE[a.id]}\``, "", `| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |`, `|---|---|---|---|---|---|---|---|---|`);
  for (const r of rows.filter((x) => x.api === a.id)) {
    const res = r.path.split("/").filter(Boolean).filter((x) => !x.startsWith("{"))[0];
    md.push(`| ${res} | ${r.method} | \`${r.path}\` | ${r.operationId ?? ""} | ${IMPL_RU[r.impl]} | ${r.expected} | ${r.ok ? "✔" : "✖"} ${r.status ?? "—"}${!r.ok && r.detail ? ` (${r.detail.replace(/\|/g, "/")})` : ""} | ${r.schema ?? "—"} | ${r.tests.join("; ")} |`);
  }
  md.push("");
}
md.push(`### Расширения сверх опубликованных файлов`, "", `| API | Метод | Путь | Получено | Схема ответа | Основание |`, `|---|---|---|---|---|---|`,
  ...extRows.map((r) => `| ${r.api} | ${r.method} | \`${r.path}\` | ${r.ok ? "✔" : "✖"} ${r.status} | ${r.schema} | ${r.why} |`), "",
  "Других операций сверх спецификаций нет; тело ответа расширения валидируется по определению ресурса из оригинального файла.", "",
  "**Оформление атрибутов-расширений по TMF630 (подклассы).** Документ, в котором есть атрибуты из таблицы выше, — подкласс: `@type` DalacomProductOffering / DalacomProductOfferingPrice / DalacomPartyRole, `@baseType` — базовый тип (ProductOffering / ProductOfferingPrice / PartyRole), `@schemaLocation` — JSON-схема добавленных атрибутов, которую отдаёт сам сервер: `/schema/dalacom/<тип>.schema.json` (файлы в `specs/dalacom/`, схема — allOf из определения закреплённого официального файла и добавленных атрибутов). Документ без этих атрибутов остаётся базовым типом. Подкласс ставит движок при любой записи (`applySubclass` в `src/engine/repo.ts`, реестр `SUBCLASSES` в `src/engine/specs.ts`); `@type`, заданный клиентом как другой подкласс, не меняется. Проверка: `npm run check:tmf-fields` — каждый такой документ проходит по своей опубликованной схеме.", "");
md.push(`## 3. Проверка по оригинальным схемам`, "",
  `- Запросы: каждый POST/PATCH проверяется сервером по \`#/definitions/*_Create\` / \`*_Update\` из оригинального файла (Ajv 8, \`oneOf\` не используется в v4); при несоответствии — 400 \`SCHEMA_VALIDATION\` с перечнем полей.`,
  `- Ответы: \`tests/tmf-schema.test.ts\` проверяет все ресурсы 11 коллекций после полного демо-прогона по определениям ресурсов оригинальных файлов, сверяет SHA-256 файлов; проверочный прогон выше дополнительно валидирует ответ каждой операции.`,
  `- Демонстрационные суммы: Money.value / Quantity.amount — число с не более чем 2 знаками (тиыны); внутри — целые тиыны.`, "",
  `Автотесты (\`npm test\`, последний прогон): **${passed.length} пройдено, ${failed.length} не пройдено**.`, "", ...passed.map((t) => `- ✔ ${t}`), ...failed.map((t) => `- ✖ ${t}`), "");
md.push(`## 4. Официальный CTK TM Forum`, "");
if (!ctk) md.push("CTK не запускался (`npm run ctk`).", "");
else {
  md.push(`Запуск ${ctk.executed.slice(0, 16).replace("T", " ")} UTC. Репозитории \`github.com/tmforum-rand/CTK-*\` скопированы без изменений в \`ctk/\`; заполнен только \`config.json\` (URL и POST-примеры с существующими демо-сущностями), как предписывает README CTK. Отчёты: \`data/ctk-results/*.html|json\` (в архиве — \`docs/evidence/ctk-results\`).`, "",
    `Профили соответствия опубликованы в тех же репозиториях (\`ctk/*/…/conformance/TMF6xx_*_conformance.pdf|docx\`); CTK проверяет обязательные атрибуты из этих профилей (например, для TMF637 Product: billingAccount, productCharacteristic, productOffering, productPrice, relatedParty, status). Примеры запросов CTK (\`config.json\`) проверены нашими схемами; не настраиваемые встроенные примеры разобраны ниже.`, "",
    `| CTK | Commit | Запросы | Проверки (assertions) | Результат |`, `|---|---|---|---|---|`);
  for (const k of ctk.kits) {
    const src = sources.ctk.find((c: any) => c.id === k.api);
    md.push(`| ${k.ctk} | \`${src?.commit.slice(0, 12) ?? ""}\` | ${k.requests ? `${k.requests.total - k.requests.failed}/${k.requests.total}` : "—"} | ${k.assertions ? `${k.assertions.passed}/${k.assertions.total}` : "—"} | ${k.error ? "✖ не выполнен" : k.assertions.failed ? `✖ ${k.assertions.failed} проверок не пройдено` : "✔ все проверки пройдены"} |`);
  }
  md.push("", ctk.kits.some((x: any) => x.assertions?.failed) ? "Непройденные проверки и причины:" : "**Все проверки всех шести CTK пройдены.**", "");
  for (const k of ctk.kits.filter((x: any) => x.assertions?.failed)) {
    md.push(`**${k.ctk}**`, "");
    for (const it of k.items.filter((i: any) => i.failed)) md.push(`- ${it.method} ${it.name} → ${it.status ?? "нет ответа"}: ${it.errors[0]?.replace(/\|/g, "/") ?? ""}`);
    if (k.api === "TMF676") md.push("", "> Причина: второй POST /payment в наборе CTK использует встроенный пример (`totalAmount: {}`, счёт `15463151`), который не настраивается через config.json (index.js подставляет payload только в первый запрос). Платёж без суммы на несуществующий лицевой счёт система отклоняет 400 — это сознательное правило биллинга; два зависимых GET проверяют id этого платежа.");
    if (k.api === "TMF654") md.push("", "> Причина: CTK 4.0.0 вызывает POST /bucket, а в опубликованной спецификации TMF654 v4.0.0 (оба файла v4.0.0 в репозитории) операции POST /bucket нет — сервер отвечает 405 с Allow: GET по спецификации. Три GET-проверки фильтруют по id несозданного бакета. Это расхождение CTK и спецификации; бакеты создаются вместе с предоплатным лицевым счётом.");
    md.push("");
  }
  md.push("Правила, благодаря которым проходят TMF676 и TMF654: (1) TMF676 — платёж, который нельзя провести (нет суммы, неизвестный или предоплатный счёт, неверная валюта, больше 2 знаков), регистрируется как ресурс Payment со `status=rejected` и причиной в `description`; деньги не движутся, событие пишется в журнал (PAYMENT_REJECTED); нарушение схемы `Payment_Create` по-прежнему даёт 400. (2) TMF654 — POST /bucket реализован как расширение (см. раздел 2).", "");
}
for (const m of sources.ctkMissing ?? []) md.push("", `> **${m.id}:** ${m.note}.`);
md.push("", "> **Версии.** TMF736, TMF737, TMF738 опубликованы TM Forum только как Open API v5 (OpenAPI 3, YAML); остальные API — v4 (Swagger 2.0). Файлы v5 подключены без изменений: сервер строит в памяти то же представление маршрутов и схем, что для v4 (`#/components/schemas` → `#/definitions`, requestBody → body); базовый путь v5 в файлах не указан (`https://serverRoot`), используется шаблон TMF630 `/tmf-api/{apiName}/v5`.");
md.push("", "> **Допущение по вознаграждению инсталляторам.** Revenue Sharing в TM Forum предназначен для расчётов с партнёрами. По решению заказчика по той же модели считаются и штатные инсталляторы (для зарплаты TM Forum отсылает к ERP вне Open API).");
md.push("");
md.push(`## 5. Сертификация`, "", `Сертификация TM Forum (Open API Conformance Certification) **не проводилась**. Прохождение CTK на локальном стенде не является сертификацией: её выдаёт TM Forum по заявке участника. Отчёты CTK из \`data/ctk-results/\` могут быть приложены к такой заявке.`, "");
md.push(`## 6. Внутренние операции (не TMF)`, "", "Операции проекта вынесены под `/dalacom/v1` и не выдаются за TMF: расчётный цикл (`POST /billing-runs`), представления для консоли только для чтения (`GET /orders`, `/installers`, `/installer-rewards` — собираются из TMF622/697/669/736–738), вход в приложение по телефону и кабинет (`/app/...`), смена тарифа с даты (`POST /products/{id}/tariff-change`), версия цены (`POST /tariffs/{id}/prices`), корректировка начисления (`POST /charges/{id}/adjustments`), симуляция даты (`POST /clock`), обзор, карточка лицевого счёта, журнал, события OSS. Все POST принимают `Idempotency-Key`.", "");
writeFileSync(join(ROOT, "TMF_CONFORMANCE.md"), md.join("\n"));
const bad = rows.filter((r) => !r.ok);
console.log(`Операций: ${rows.length}, ожидаемый ответ: ${okCount}; расширения: ${extRows.filter((r) => r.ok).length}/${extRows.length}`);
for (const r of extRows.filter((x) => !x.ok)) { console.log(`  ✖ расширение ${r.api} ${r.method} ${r.path} → ${r.status}`); bad.push(r); }
for (const r of bad) console.log(`  ✖ ${r.api} ${r.method} ${r.path} → ${r.status} (ожидалось ${r.expected}) ${r.detail ?? ""} ${r.schema ?? ""}`);
console.log("TMF_CONFORMANCE.md обновлён");
process.exit(bad.length ? 1 : 0);
