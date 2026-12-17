# TMF_CONFORMANCE — DALACOM BSS/OSS Billing

Матрица соответствия TM Forum Open API. Документ сгенерирован командой `npm run conformance` 2026-12-17 08:01 UTC по фактическим результатам; разделы проверки схем, официального CTK и сертификации описаны отдельно.

**Итог:** 438/438 операций дали ожидаемый ответ на проверочном прогоне; автотесты: 85 пройдено, 0 не пройдено; официальный CTK: TMF666 1363/1363, TMF678 552/552, TMF676 91/91, TMF654 509/509, TMF620 2051/2051, TMF637 237/237, TMF622 81/81, TMF681 749/749, TMF632 616/616, TMF669 298/298, TMF629 150/150. Сертификация TM Forum не проводилась.

## 1. Источники

| API | Название | Версия | Репозиторий | Commit | Файл | SHA-256 | Лицензия |
|---|---|---|---|---|---|---|---|
| TMF620 | Product Catalog Management | 4.1.0 | https://github.com/tmforum-apis/TMF620_ProductCatalog | `24e69f3026f2` (2026-08-07, тегов нет) | `specs/official/TMF620_ProductCatalog/TMF620-ProductCatalog-v4.1.0.swagger.json` | `10db69222fcdbeb7…` | Apache-2.0 |
| TMF622 | Product Ordering | 4.0.0 | https://github.com/tmforum-apis/TMF622_ProductOrder | `a3825f95248e` (2026-08-07, тегов нет) | `specs/official/TMF622_ProductOrder/TMF622-ProductOrder-v4.0.0.swagger.json` | `b2435fed622d58c9…` | Apache-2.0 |
| TMF629 | Customer Management | 4.0.0 | https://github.com/tmforum-apis/TMF629_CustomerManagement | `f60fa840989b` (2026-08-07, тегов нет) | `specs/official/TMF629_CustomerManagement/TMF629-Customer-v4.0.0.swagger.json` | `108415e583c89be2…` | Apache-2.0 |
| TMF632 | Party Management | 4.0.0 | https://github.com/tmforum-apis/TMF632_PartyManagement | `11c6a0ecf2b9` (2025-11-07, тегов нет) | `specs/official/TMF632_PartyManagement/TMF632-Party-v4.0.0.swagger.json` | `866d72c02e3dc1e4…` | Apache-2.0 |
| TMF637 | Product Inventory | 4.0.0 | https://github.com/tmforum-apis/TMF637_ProductInventory | `f598b4a02186` (2026-08-07, тегов нет) | `specs/official/TMF637_ProductInventory/TMF637-ProductInventory-v4.0.0.swagger.json` | `ab24403bf2b9fa6f…` | Apache-2.0 |
| TMF645 | Service Qualification Management | 4.0.0 | https://github.com/tmforum-apis/TMF645_ServiceQualification | `e568641aefae` (2026-08-07, тегов нет) | `specs/official/TMF645_ServiceQualification/TMF645-ServiceQualification-v4.0.0.swagger.json` | `9d8708bbf883bfd4…` | Apache-2.0 |
| TMF646 | Appointment Management | 4.0.0 | https://github.com/tmforum-apis/TMF646_AppointmentManagement | `2a3db07294a9` (2026-08-07, тегов нет) | `specs/official/TMF646_AppointmentManagement/TMF646-Appointment-v4.0.0.swagger.json` | `9f253597a5b45b5e…` | Apache-2.0 |
| TMF654 | Prepay Balance Management | 4.0.0 | https://github.com/tmforum-apis/TMF654_PrepayBalanceManagement | `562e655d14d7` (2026-08-07, тегов нет) | `specs/official/TMF654_PrepayBalanceManagement/TMF654-PrepayBalance-v4.0.0.swagger.json` | `f397aea173cffeed…` | Apache-2.0 |
| TMF666 | Account Management | 4.0.0 | https://github.com/tmforum-apis/TMF666_AccountManagement | `8b9c4f62cbf8` (2026-08-07, тегов нет) | `specs/official/TMF666_AccountManagement/TMF666-Account-v4.0.0.swagger.json` | `36ea91d1a267a63a…` | Apache-2.0 |
| TMF669 | Party Role Management | 4.0.0 | https://github.com/tmforum-apis/TMF669_PartyRole | `c55514aa2c28` (2026-08-07, тегов нет) | `specs/official/TMF669_PartyRole/TMF669-PartyRole-v4.0.0.swagger.json` | `76de706c1abdb6d8…` | Apache-2.0 |
| TMF670 | Payment Method | 4.0.0 | https://github.com/tmforum-apis/TMF670_PaymentMethods | `dc8dfeb39382` (2026-08-07, тегов нет) | `specs/official/TMF670_PaymentMethods/TMF670-PaymentMethod-v4.0.0.swagger.json` | `437961b3c1b3f0d5…` | Apache-2.0 |
| TMF672 | User Role Permission Management | 5.1.0 | https://github.com/tmforum-apis/TMF672_UserRolesPermissions | `6e6342aa080d` (2026-08-07, tag v5.1.0) | `specs/official/TMF672_UserRolesPermissions/TMF672-User_Role_Permission_Management_API-v5.1.0.oas.yaml` | `7c414020293bc76d…` | Apache-2.0 |
| TMF673 | Geographic Address Management | 4.0.1 | https://github.com/tmforum-apis/TMF673_GeographicAddress | `8fe47326fb61` (2026-08-07, тегов нет) | `specs/official/TMF673_GeographicAddress/TMF673-GeographicAddress-v4.0.1.swagger.json` | `b50dc5bae04d7924…` | Apache-2.0 |
| TMF676 | Payment | 4.0.0 | https://github.com/tmforum-apis/TMF676_PaymentManagement | `1de83fd2dc6d` (2026-08-07, тегов нет) | `specs/official/TMF676_PaymentManagement/TMF676-Payment-v4.0.0.swagger.json` | `a7d048d200716e3b…` | Apache-2.0 |
| TMF678 | API CustomerBill | 4.0.0 | https://github.com/tmforum-apis/TMF678_CustomerBill | `6d1628e7ac15` (2026-08-07, тегов нет) | `specs/official/TMF678_CustomerBill/TMF678-CustomerBill-v4.0.0.swagger.json` | `b51339eb36607466…` | Apache-2.0 |
| TMF681 | Communication Management | 4.0.0 | https://github.com/tmforum-apis/TMF681_Communication | `057a390f6c20` (2026-08-07, тегов нет) | `specs/official/TMF681_Communication/TMF681-Communication-v4.0.0.swagger.json` | `6c97c723110b6cc1…` | Apache-2.0 |
| TMF697 | Work Order Management | 4.0.0 | https://github.com/tmforum-apis/TMF697_Work_Order | `cb36aedeb265` (2026-08-07, тегов нет) | `specs/official/TMF697_Work_Order/TMF697-WorkOrder-v4.0.0.swagger.json` | `07ca44610fc220fd…` | Apache-2.0 |
| TMF736 | Revenue Sharing Algorithm Management | 5.0.0 | https://github.com/tmforum-apis/TMF736_RevenueSharingAlgorithmManagement | `a606cd1e4344` (2026-08-07, тегов нет) | `specs/official/TMF736_RevenueSharingAlgorithmManagement/TMF736-Revenue_Sharing_Algorithm_Management-v5.0.0.oas.yaml` | `5f0d8dd2ff1029a3…` | Apache-2.0 |
| TMF737 | Revenue Sharing Report Management | 5.0.0 | https://github.com/tmforum-apis/TMF737_RevenueSharingReportManagement | `570c589c8d22` (2026-08-07, тегов нет) | `specs/official/TMF737_RevenueSharingReportManagement/TMF737-Revenue_Sharing_Report_Management-v5.0.0.oas.yaml` | `8362b2b0bd069fee…` | Apache-2.0 |
| TMF738 | Revenue Sharing Model Management | 5.0.0 | https://github.com/tmforum-apis/TMF738_RevenueSharingModelManagement | `eaf104ff83f0` (2026-08-07, тегов нет) | `specs/official/TMF738_RevenueSharingModelManagement/TMF738-Revenue_Sharing_Model_Management-v5.0.0.oas.yaml` | `8c2a485c0408e776…` | Apache-2.0 |
| TMF621 | Trouble Ticket | 4.0.0 | https://github.com/tmforum-apis/TMF621_TroubleTicket | `cd24d2357e28` (2026-08-07, тегов нет) | `specs/official/TMF621_TroubleTicket/TMF621-TroubleTicket-v4.0.0.swagger.json` | `84c58dbfb6b98186…` | Apache-2.0 |
| TMF651 | Agreement Management | 4.0.0 | https://github.com/tmforum-apis/TMF651_AgreementManagement | `008dae3a3f92` (2026-08-07, тегов нет) | `specs/official/TMF651_AgreementManagement/TMF651-Agreement-v4.0.0.swagger.json` | `b55f1514d566c7de…` | Apache-2.0 |
| TMF671 | Promotion Management | 4.0.0 | https://github.com/tmforum-apis/TMF671_Promotion | `d3b0eada8257` (2026-08-07, тегов нет) | `specs/official/TMF671_Promotion/TMF671-Promotion-v4.0.0.swagger.json` | `18da9bbe8450daab…` | Apache-2.0 |

Авторитетный каталог: https://www.tmforum.org/oda/open-apis/directory/ . Полные контрольные суммы: `specs/sources.json`, проверка: `npm run specs:verify`.

ODA-компоненты (архитектура): TMFC024 BillingAccountManagement 2.2.1 (commit `6b8ba8520b80`); TMFC031 BillCalculation 3.1.0 (commit `6b8ba8520b80`).

Отличие от опубликованного файла: в TMF676 v4.0.0 указан `basePath: /payment/v4/` (совпадает с TMF672 и расходится с руководством TMF676 и официальным CTK). Сервис отдаёт TMF676 по `/tmf-api/paymentManagement/v4`; сами схемы не изменены.

## 2. Операции

Статусы: «бизнес-логика» — операция проводит деньги/меняет состояние по правилам биллинга; «проекция» — ресурс формируется из финансового журнала; «хранение по спецификации» — CRUD TMF630 без финансового эффекта. Проверка — фактический HTTP-ответ проверочного прогона и проверка тела по схеме оригинальной спецификации.

### TMF620 Product Catalog Management v4.1.0 — `/tmf-api/productCatalogManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| catalog | POST | `/catalog` | createCatalog | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ Catalog | conformance: probe |
| category | POST | `/category` | createCategory | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ Category | conformance: probe |
| productOffering | POST | `/productOffering` | createProductOffering | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ ProductOffering | tmf-schema: TMF620 /productOffering; tmf-schema: архивный тариф не подключается |
| productOfferingPrice | POST | `/productOfferingPrice` | createProductOfferingPrice | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ ProductOfferingPrice | proration: новая версия цены не меняет счёт; tmf-schema: TMF620 /productOfferingPrice |
| productSpecification | POST | `/productSpecification` | createProductSpecification | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ ProductSpecification | conformance: probe |
| importJob | POST | `/importJob` | createImportJob | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ ImportJob | conformance: probe |
| exportJob | POST | `/exportJob` | createExportJob | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ ExportJob | conformance: probe |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/catalogCreateEvent` | listenToCatalogCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/catalogAttributeValueChangeEvent` | listenToCatalogAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/catalogStateChangeEvent` | listenToCatalogStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/catalogDeleteEvent` | listenToCatalogDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/catalogBatchEvent` | listenToCatalogBatchEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/categoryCreateEvent` | listenToCategoryCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/categoryAttributeValueChangeEvent` | listenToCategoryAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/categoryStateChangeEvent` | listenToCategoryStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/categoryDeleteEvent` | listenToCategoryDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingCreateEvent` | listenToProductOfferingCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingAttributeValueChangeEvent` | listenToProductOfferingAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingStateChangeEvent` | listenToProductOfferingStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingDeleteEvent` | listenToProductOfferingDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingPriceCreateEvent` | listenToProductOfferingPriceCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingPriceAttributeValueChangeEvent` | listenToProductOfferingPriceAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingPriceStateChangeEvent` | listenToProductOfferingPriceStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOfferingPriceDeleteEvent` | listenToProductOfferingPriceDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productSpecificationCreateEvent` | listenToProductSpecificationCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productSpecificationAttributeValueChangeEvent` | listenToProductSpecificationAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productSpecificationStateChangeEvent` | listenToProductSpecificationStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productSpecificationDeleteEvent` | listenToProductSpecificationDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| catalog | GET | `/catalog` | listCatalog | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ Catalog ×2 | conformance: probe |
| category | GET | `/category` | listCategory | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ Category ×5 | conformance: probe |
| productOffering | GET | `/productOffering` | listProductOffering | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOffering ×37 | tmf-schema: TMF620 /productOffering; tmf-schema: архивный тариф не подключается |
| productOfferingPrice | GET | `/productOfferingPrice` | listProductOfferingPrice | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOfferingPrice ×44 | proration: новая версия цены не меняет счёт; tmf-schema: TMF620 /productOfferingPrice |
| productSpecification | GET | `/productSpecification` | listProductSpecification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ProductSpecification ×13 | conformance: probe |
| importJob | GET | `/importJob` | listImportJob | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ImportJob ×1 | conformance: probe |
| exportJob | GET | `/exportJob` | listExportJob | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ExportJob ×1 | conformance: probe |
| catalog | GET | `/catalog/{id}` | retrieveCatalog | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ Catalog | conformance: probe |
| category | GET | `/category/{id}` | retrieveCategory | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ Category | conformance: probe |
| productOffering | GET | `/productOffering/{id}` | retrieveProductOffering | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOffering | tmf-schema: TMF620 /productOffering; tmf-schema: архивный тариф не подключается |
| productOfferingPrice | GET | `/productOfferingPrice/{id}` | retrieveProductOfferingPrice | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOfferingPrice | proration: новая версия цены не меняет счёт; tmf-schema: TMF620 /productOfferingPrice |
| productSpecification | GET | `/productSpecification/{id}` | retrieveProductSpecification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ProductSpecification | conformance: probe |
| importJob | GET | `/importJob/{id}` | retrieveImportJob | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ImportJob | conformance: probe |
| exportJob | GET | `/exportJob/{id}` | retrieveExportJob | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ExportJob | conformance: probe |
| catalog | PATCH | `/catalog/{id}` | patchCatalog | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ Catalog | conformance: probe |
| category | PATCH | `/category/{id}` | patchCategory | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ Category | conformance: probe |
| productOffering | PATCH | `/productOffering/{id}` | patchProductOffering | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOffering | tmf-schema: TMF620 /productOffering; tmf-schema: архивный тариф не подключается |
| productOfferingPrice | PATCH | `/productOfferingPrice/{id}` | patchProductOfferingPrice | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOfferingPrice | proration: новая версия цены не меняет счёт; tmf-schema: TMF620 /productOfferingPrice |
| productSpecification | PATCH | `/productSpecification/{id}` | patchProductSpecification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ ProductSpecification | conformance: probe |
| catalog | DELETE | `/catalog/{id}` | deleteCatalog | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| category | DELETE | `/category/{id}` | deleteCategory | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| productOffering | DELETE | `/productOffering/{id}` | deleteProductOffering | Реализовано: бизнес-логика | 204 | ✔ 204 | — | tmf-schema: TMF620 /productOffering; tmf-schema: архивный тариф не подключается |
| productOfferingPrice | DELETE | `/productOfferingPrice/{id}` | deleteProductOfferingPrice | Реализовано: бизнес-логика | 204 | ✔ 204 | — | proration: новая версия цены не меняет счёт; tmf-schema: TMF620 /productOfferingPrice |
| productSpecification | DELETE | `/productSpecification/{id}` | deleteProductSpecification | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| importJob | DELETE | `/importJob/{id}` | deleteImportJob | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| exportJob | DELETE | `/exportJob/{id}` | deleteExportJob | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF622 Product Ordering v4.0.0 — `/tmf-api/productOrderingManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| productOrder | POST | `/productOrder` | createProductOrder | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ ProductOrder | order-to-cash: заказ из приложения; order-to-cash: монтаж → completed; CTK TMF622 |
| cancelProductOrder | POST | `/cancelProductOrder` | createCancelProductOrder | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ CancelProductOrder | order-to-cash: cancelProductOrder |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOrderCreateEvent` | listenToProductOrderCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOrderAttributeValueChangeEvent` | listenToProductOrderAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOrderDeleteEvent` | listenToProductOrderDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOrderStateChangeEvent` | listenToProductOrderStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productOrderInformationRequiredEvent` | listenToProductOrderInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/cancelProductOrderCreateEvent` | listenToCancelProductOrderCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/cancelProductOrderStateChangeEvent` | listenToCancelProductOrderStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/cancelProductOrderInformationRequiredEvent` | listenToCancelProductOrderInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| productOrder | GET | `/productOrder` | listProductOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOrder ×3 | order-to-cash: заказ из приложения; order-to-cash: монтаж → completed; CTK TMF622 |
| cancelProductOrder | GET | `/cancelProductOrder` | listCancelProductOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CancelProductOrder ×1 | order-to-cash: cancelProductOrder |
| productOrder | GET | `/productOrder/{id}` | retrieveProductOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOrder | order-to-cash: заказ из приложения; order-to-cash: монтаж → completed; CTK TMF622 |
| cancelProductOrder | GET | `/cancelProductOrder/{id}` | retrieveCancelProductOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CancelProductOrder | order-to-cash: cancelProductOrder |
| productOrder | PATCH | `/productOrder/{id}` | patchProductOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ProductOrder | order-to-cash: заказ из приложения; order-to-cash: монтаж → completed; CTK TMF622 |
| productOrder | DELETE | `/productOrder/{id}` | deleteProductOrder | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: заказ из приложения; order-to-cash: монтаж → completed; CTK TMF622 |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF629 Customer Management v4.0.0 — `/tmf-api/customerManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| customer | POST | `/customer` | createCustomer | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Customer | order-to-cash: клиент — TMF629 Customer; CTK TMF629 |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/customerCreateEvent` | listenToCustomerCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/customerAttributeValueChangeEvent` | listenToCustomerAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/customerStateChangeEvent` | listenToCustomerStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/customerDeleteEvent` | listenToCustomerDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| customer | GET | `/customer` | listCustomer | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Customer ×9 | order-to-cash: клиент — TMF629 Customer; CTK TMF629 |
| customer | GET | `/customer/{id}` | retrieveCustomer | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Customer | order-to-cash: клиент — TMF629 Customer; CTK TMF629 |
| customer | PATCH | `/customer/{id}` | patchCustomer | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Customer | order-to-cash: клиент — TMF629 Customer; CTK TMF629 |
| customer | DELETE | `/customer/{id}` | deleteCustomer | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: клиент — TMF629 Customer; CTK TMF629 |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF632 Party Management v4.0.0 — `/tmf-api/party/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| individual | POST | `/individual` | createIndividual | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Individual | order-to-cash: TM Forum поток приложения; CTK TMF632 |
| organization | POST | `/organization` | createOrganization | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Organization | CTK TMF632 |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/organizationCreateEvent` | listenToOrganizationCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/organizationAttributeValueChangeEvent` | listenToOrganizationAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/organizationStateChangeEvent` | listenToOrganizationStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/organizationDeleteEvent` | listenToOrganizationDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/individualCreateEvent` | listenToIndividualCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/individualAttributeValueChangeEvent` | listenToIndividualAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/individualStateChangeEvent` | listenToIndividualStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/individualDeleteEvent` | listenToIndividualDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| individual | GET | `/individual` | listIndividual | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Individual ×34 | order-to-cash: TM Forum поток приложения; CTK TMF632 |
| organization | GET | `/organization` | listOrganization | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Organization ×4 | CTK TMF632 |
| individual | GET | `/individual/{id}` | retrieveIndividual | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Individual | order-to-cash: TM Forum поток приложения; CTK TMF632 |
| organization | GET | `/organization/{id}` | retrieveOrganization | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Organization | CTK TMF632 |
| individual | PATCH | `/individual/{id}` | patchIndividual | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Individual | order-to-cash: TM Forum поток приложения; CTK TMF632 |
| organization | PATCH | `/organization/{id}` | patchOrganization | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Organization | CTK TMF632 |
| individual | DELETE | `/individual/{id}` | deleteIndividual | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TM Forum поток приложения; CTK TMF632 |
| organization | DELETE | `/organization/{id}` | deleteOrganization | Реализовано: бизнес-логика | 204 | ✔ 204 | — | CTK TMF632 |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF637 Product Inventory v4.0.0 — `/tmf-api/productInventory/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| product | POST | `/product` | createProduct | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Product | postpaid: статус suspended/active; proration: смена тарифа; tmf-schema: POST product |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productCreateEvent` | listenToProductCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productAttributeValueChangeEvent` | listenToProductAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productStateChangeEvent` | listenToProductStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productBatchEvent` | listenToProductBatchEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/productDeleteEvent` | listenToProductDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| product | GET | `/product` | listProduct | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Product ×10 | postpaid: статус suspended/active; proration: смена тарифа; tmf-schema: POST product |
| product | GET | `/product/{id}` | retrieveProduct | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Product | postpaid: статус suspended/active; proration: смена тарифа; tmf-schema: POST product |
| product | PATCH | `/product/{id}` | patchProduct | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Product | postpaid: статус suspended/active; proration: смена тарифа; tmf-schema: POST product |
| product | DELETE | `/product/{id}` | deleteProduct | Реализовано: бизнес-логика | 204 | ✔ 204 | — | postpaid: статус suspended/active; proration: смена тарифа; tmf-schema: POST product |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF645 Service Qualification Management v4.0.0 — `/tmf-api/serviceQualificationManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| checkServiceQualification | POST | `/checkServiceQualification` | createCheckServiceQualification | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ CheckServiceQualification | order-to-cash: TM Forum поток приложения; order-to-cash: карта сети Маншук |
| queryServiceQualification | POST | `/queryServiceQualification` | createQueryServiceQualification | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ CheckServiceQualification | conformance: probe |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkServiceQualificationCreateEvent` | listenToCheckServiceQualificationCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkServiceQualificationAttributeValueChangeEvent` | listenToCheckServiceQualificationAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkServiceQualificationStateChangeEvent` | listenToCheckServiceQualificationStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkServiceQualificationDeleteEvent` | listenToCheckServiceQualificationDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkServiceQualificationInformationRequiredEvent` | listenToCheckServiceQualificationInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/queryServiceQualificationCreateEvent` | listenToQueryServiceQualificationCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/queryServiceQualificationStateChangeEvent` | listenToQueryServiceQualificationStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/queryServiceQualificationDeleteEvent` | listenToQueryServiceQualificationDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| checkServiceQualification | GET | `/checkServiceQualification` | listCheckServiceQualification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CheckServiceQualification ×1 | order-to-cash: TM Forum поток приложения; order-to-cash: карта сети Маншук |
| queryServiceQualification | GET | `/queryServiceQualification` | listQueryServiceQualification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ QueryServiceQualification ×1 | conformance: probe |
| checkServiceQualification | GET | `/checkServiceQualification/{id}` | retrieveCheckServiceQualification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CheckServiceQualification | order-to-cash: TM Forum поток приложения; order-to-cash: карта сети Маншук |
| queryServiceQualification | GET | `/queryServiceQualification/{id}` | retrieveQueryServiceQualification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ QueryServiceQualification | conformance: probe |
| checkServiceQualification | PATCH | `/checkServiceQualification/{id}` | patchCheckServiceQualification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CheckServiceQualification | order-to-cash: TM Forum поток приложения; order-to-cash: карта сети Маншук |
| queryServiceQualification | PATCH | `/queryServiceQualification/{id}` | patchQueryServiceQualification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ QueryServiceQualification | conformance: probe |
| checkServiceQualification | DELETE | `/checkServiceQualification/{id}` | deleteCheckServiceQualification | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TM Forum поток приложения; order-to-cash: карта сети Маншук |
| queryServiceQualification | DELETE | `/queryServiceQualification/{id}` | deleteQueryServiceQualification | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF646 Appointment Management v4.0.0 — `/tmf-api/appointment/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| appointment | POST | `/appointment` | createAppointment | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Appointment | order-to-cash: TM Forum поток приложения; order-to-cash: cancelProductOrder |
| searchTimeSlot | POST | `/searchTimeSlot` | createSearchTimeSlot | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ SearchTimeSlot | order-to-cash: TM Forum поток приложения |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/appointmentCreateEvent` | listenToAppointmentCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/appointmentAttributeValueChangeEvent` | listenToAppointmentAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/appointmentStateChangeEvent` | listenToAppointmentStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/appointmentDeleteEvent` | listenToAppointmentDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/searchTimeSlotCreateEvent` | listenToSearchTimeSlotCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/searchTimeSlotAttributeValueChangeEvent` | listenToSearchTimeSlotAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/searchTimeSlotStateChangeEvent` | listenToSearchTimeSlotStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/searchTimeSlotDeleteEvent` | listenToSearchTimeSlotDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| appointment | GET | `/appointment` | listAppointment | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Appointment ×1 | order-to-cash: TM Forum поток приложения; order-to-cash: cancelProductOrder |
| searchTimeSlot | GET | `/searchTimeSlot` | listSearchTimeSlot | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ SearchTimeSlot ×2 | order-to-cash: TM Forum поток приложения |
| appointment | GET | `/appointment/{id}` | retrieveAppointment | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Appointment | order-to-cash: TM Forum поток приложения; order-to-cash: cancelProductOrder |
| searchTimeSlot | GET | `/searchTimeSlot/{id}` | retrieveSearchTimeSlot | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ SearchTimeSlot | order-to-cash: TM Forum поток приложения |
| appointment | PATCH | `/appointment/{id}` | patchAppointment | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Appointment | order-to-cash: TM Forum поток приложения; order-to-cash: cancelProductOrder |
| searchTimeSlot | PATCH | `/searchTimeSlot/{id}` | patchSearchTimeSlot | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ SearchTimeSlot | order-to-cash: TM Forum поток приложения |
| appointment | DELETE | `/appointment/{id}` | deleteAppointment | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TM Forum поток приложения; order-to-cash: cancelProductOrder |
| searchTimeSlot | DELETE | `/searchTimeSlot/{id}` | deleteSearchTimeSlot | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TM Forum поток приложения |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF654 Prepay Balance Management v4.0.0 — `/tmf-api/prepayBalanceManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| topupBalance | POST | `/topupBalance` | createTopupBalance | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ TopupBalance | prepaid: пополнение 7 500; reliability: параллельные пополнения |
| adjustBalance | POST | `/adjustBalance` | createAdjustBalance | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ AdjustBalance | prepaid: отказ при нулевом балансе; prepaid: ручное списание больше остатка |
| transferBalance | POST | `/transferBalance` | createTransferBalance | Не поддерживается (501) | 501 — перевод между балансами не входит в контур | ✔ 501 | — | conformance: probe |
| reserveBalance | POST | `/reserveBalance` | createReserveBalance | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ ReserveBalance | conformance: probe; CTK TMF654 |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/topupBalanceCreateEvent` | listenToTopupBalanceCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/topupBalanceCancelEvent` | listenToTopupBalanceCancelEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/topupBalanceFailureEvent` | listenToTopupBalanceFailureEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/adjustBalanceCreateEvent` | listenToAdjustBalanceCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/adjustBalanceCancelEvent` | listenToAdjustBalanceCancelEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/adjustBalanceFailureEvent` | listenToAdjustBalanceFailureEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/transferBalanceCreateEvent` | listenToTransferBalanceCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/transferBalanceCancelEvent` | listenToTransferBalanceCancelEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/transferBalanceFailureEvent` | listenToTransferBalanceFailureEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/reserveBalanceCreateEvent` | listenToReserveBalanceCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/reserveBalanceCancelEvent` | listenToReserveBalanceCancelEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/reserveBalanceFailureEvent` | listenToReserveBalanceFailureEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| bucket | GET | `/bucket` | listBucket | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ Bucket ×3 | prepaid: все шаги; tmf-schema: TMF654 /bucket |
| topupBalance | GET | `/topupBalance` | listTopupBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ TopupBalance ×4 | prepaid: пополнение 7 500; reliability: параллельные пополнения |
| adjustBalance | GET | `/adjustBalance` | listAdjustBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ AdjustBalance ×6 | prepaid: отказ при нулевом балансе; prepaid: ручное списание больше остатка |
| transferBalance | GET | `/transferBalance` | listTransferBalance | Не поддерживается (501) | 200 | ✔ 200 | ✔ TransferBalance ×0 | conformance: probe |
| reserveBalance | GET | `/reserveBalance` | listReserveBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ReserveBalance ×1 | conformance: probe; CTK TMF654 |
| accumulatedBalance | GET | `/accumulatedBalance` | listAccumulatedBalance | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ AccumulatedBalance ×3 | tmf-schema: TMF654 /accumulatedBalance |
| balanceActionHistory | GET | `/balanceActionHistory` | listBalanceActionHistory | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BalanceActionHistory ×0 | conformance: probe |
| bucket | GET | `/bucket/{id}` | retrieveBucket | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ Bucket | prepaid: все шаги; tmf-schema: TMF654 /bucket |
| topupBalance | GET | `/topupBalance/{id}` | retrieveTopupBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ TopupBalance | prepaid: пополнение 7 500; reliability: параллельные пополнения |
| adjustBalance | GET | `/adjustBalance/{id}` | retrieveAdjustBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ AdjustBalance | prepaid: отказ при нулевом балансе; prepaid: ручное списание больше остатка |
| transferBalance | GET | `/transferBalance/{id}` | retrieveTransferBalance | Не поддерживается (501) | 404 — ресурсы не создаются (501) | ✔ 404 | — | conformance: probe |
| reserveBalance | GET | `/reserveBalance/{id}` | retrieveReserveBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ReserveBalance | conformance: probe; CTK TMF654 |
| accumulatedBalance | GET | `/accumulatedBalance/{id}` | retrieveAccumulatedBalance | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ AccumulatedBalance | tmf-schema: TMF654 /accumulatedBalance |
| balanceActionHistory | GET | `/balanceActionHistory/{id}` | retrieveBalanceActionHistory | Реализовано: хранение по спецификации | 404 — коллекция пуста: схема v4 описывает историю переводов (receiverLogicalResource обязателен); история операций баланса — /dalacom/v1/journal | ✔ 404 | — | conformance: probe |
| topupBalance | PATCH | `/topupBalance/{id}` | patchTopupBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ TopupBalance | prepaid: пополнение 7 500; reliability: параллельные пополнения |
| adjustBalance | PATCH | `/adjustBalance/{id}` | patchAdjustBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ AdjustBalance | prepaid: отказ при нулевом балансе; prepaid: ручное списание больше остатка |
| transferBalance | PATCH | `/transferBalance/{id}` | patchTransferBalance | Не поддерживается (501) | 404 — ресурсы не создаются (501) | ✔ 404 | — | conformance: probe |
| reserveBalance | PATCH | `/reserveBalance/{id}` | patchReserveBalance | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ ReserveBalance | conformance: probe; CTK TMF654 |
| topupBalance | DELETE | `/topupBalance/{id}` | deleteTopupBalance | Реализовано: бизнес-логика | 409 — проведённая операция не удаляется, исправление — adjustBalance | ✔ 409 | — | prepaid: пополнение 7 500; reliability: параллельные пополнения |
| adjustBalance | DELETE | `/adjustBalance/{id}` | deleteAdjustBalance | Реализовано: бизнес-логика | 409 — проведённая операция не удаляется | ✔ 409 | — | prepaid: отказ при нулевом балансе; prepaid: ручное списание больше остатка |
| transferBalance | DELETE | `/transferBalance/{id}` | deleteTransferBalance | Не поддерживается (501) | 404 — ресурсы не создаются (501) | ✔ 404 | — | conformance: probe |
| reserveBalance | DELETE | `/reserveBalance/{id}` | deleteReserveBalance | Реализовано: бизнес-логика | 204 | ✔ 204 | — | conformance: probe; CTK TMF654 |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF666 Account Management v4.0.0 — `/tmf-api/accountManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| partyAccount | POST | `/partyAccount` | createPartyAccount | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ PartyAccount | conformance: probe |
| billingAccount | POST | `/billingAccount` | createBillingAccount | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ BillingAccount | tmf-schema: TMF666 /billingAccount; tmf-schema: создание счёта через POST; postpaid: просрочка и ограничение |
| settlementAccount | POST | `/settlementAccount` | createSettlementAccount | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ SettlementAccount | conformance: probe |
| financialAccount | POST | `/financialAccount` | createFinancialAccount | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ FinancialAccount | conformance: probe |
| billingCycleSpecification | POST | `/billingCycleSpecification` | createBillingCycleSpecification | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ BillingCycleSpecification | conformance: probe |
| billFormat | POST | `/billFormat` | createBillFormat | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ BillFormat | conformance: probe |
| billPresentationMedia | POST | `/billPresentationMedia` | createBillPresentationMedia | Реализовано: хранение по спецификации | 201 | ✔ 201 | ✔ BillPresentationMedia | conformance: probe |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyAccountAttributeValueChangeEvent` | listenToPartyAccountAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyAccountStateChangeEvent` | listenToPartyAccountStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/billingAccountAttributeValueChangeEvent` | listenToBillingAccountAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/billingAccountStateChangeEvent` | listenToBillingAccountStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/settlementAccountAttributeValueChangeEvent` | listenToSettlementAccountAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/settlementAccountStateChangeEvent` | listenToSettlementAccountStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/financialAccountCreateEvent` | listenToFinancialAccountCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/financialAccountAttributeValueChangeEvent` | listenToFinancialAccountAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/financialAccountStateChangeEvent` | listenToFinancialAccountStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/financialAccountDeleteEvent` | listenToFinancialAccountDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| partyAccount | GET | `/partyAccount` | listPartyAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ PartyAccount ×1 | conformance: probe |
| billingAccount | GET | `/billingAccount` | listBillingAccount | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ BillingAccount ×9 | tmf-schema: TMF666 /billingAccount; tmf-schema: создание счёта через POST; postpaid: просрочка и ограничение |
| settlementAccount | GET | `/settlementAccount` | listSettlementAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ SettlementAccount ×8 | conformance: probe |
| financialAccount | GET | `/financialAccount` | listFinancialAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ FinancialAccount ×1 | conformance: probe |
| billingCycleSpecification | GET | `/billingCycleSpecification` | listBillingCycleSpecification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillingCycleSpecification ×1 | conformance: probe |
| billFormat | GET | `/billFormat` | listBillFormat | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillFormat ×1 | conformance: probe |
| billPresentationMedia | GET | `/billPresentationMedia` | listBillPresentationMedia | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillPresentationMedia ×1 | conformance: probe |
| partyAccount | GET | `/partyAccount/{id}` | retrievePartyAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ PartyAccount | conformance: probe |
| billingAccount | GET | `/billingAccount/{id}` | retrieveBillingAccount | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ BillingAccount | tmf-schema: TMF666 /billingAccount; tmf-schema: создание счёта через POST; postpaid: просрочка и ограничение |
| settlementAccount | GET | `/settlementAccount/{id}` | retrieveSettlementAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ SettlementAccount | conformance: probe |
| financialAccount | GET | `/financialAccount/{id}` | retrieveFinancialAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ FinancialAccount | conformance: probe |
| billingCycleSpecification | GET | `/billingCycleSpecification/{id}` | retrieveBillingCycleSpecification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillingCycleSpecification | conformance: probe |
| billFormat | GET | `/billFormat/{id}` | retrieveBillFormat | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillFormat | conformance: probe |
| billPresentationMedia | GET | `/billPresentationMedia/{id}` | retrieveBillPresentationMedia | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillPresentationMedia | conformance: probe |
| partyAccount | PATCH | `/partyAccount/{id}` | patchPartyAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ PartyAccount | conformance: probe |
| billingAccount | PATCH | `/billingAccount/{id}` | patchBillingAccount | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ BillingAccount | tmf-schema: TMF666 /billingAccount; tmf-schema: создание счёта через POST; postpaid: просрочка и ограничение |
| settlementAccount | PATCH | `/settlementAccount/{id}` | patchSettlementAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ SettlementAccount | conformance: probe |
| financialAccount | PATCH | `/financialAccount/{id}` | patchFinancialAccount | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ FinancialAccount | conformance: probe |
| billingCycleSpecification | PATCH | `/billingCycleSpecification/{id}` | patchBillingCycleSpecification | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillingCycleSpecification | conformance: probe |
| billFormat | PATCH | `/billFormat/{id}` | patchBillFormat | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillFormat | conformance: probe |
| billPresentationMedia | PATCH | `/billPresentationMedia/{id}` | patchBillPresentationMedia | Реализовано: хранение по спецификации | 200 | ✔ 200 | ✔ BillPresentationMedia | conformance: probe |
| partyAccount | DELETE | `/partyAccount/{id}` | deletePartyAccount | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| billingAccount | DELETE | `/billingAccount/{id}` | deleteBillingAccount | Реализовано: бизнес-логика | 204 | ✔ 204 | — | tmf-schema: TMF666 /billingAccount; tmf-schema: создание счёта через POST; postpaid: просрочка и ограничение |
| settlementAccount | DELETE | `/settlementAccount/{id}` | deleteSettlementAccount | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| financialAccount | DELETE | `/financialAccount/{id}` | deleteFinancialAccount | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| billingCycleSpecification | DELETE | `/billingCycleSpecification/{id}` | deleteBillingCycleSpecification | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| billFormat | DELETE | `/billFormat/{id}` | deleteBillFormat | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| billPresentationMedia | DELETE | `/billPresentationMedia/{id}` | deleteBillPresentationMedia | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF669 Party Role Management v4.0.0 — `/tmf-api/partyRoleManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| partyRole | POST | `/partyRole` | createPartyRole | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PartyRole | order-to-cash: наряд TMF697 с инсталлятором-PartyRole; CTK TMF669 |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRoleCreateEvent` | listenToPartyRoleCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRoleAttributeValueChangeEvent` | listenToPartyRoleAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRoleStateChangeEvent` | listenToPartyRoleStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRoleDeleteEvent` | listenToPartyRoleDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| partyRole | GET | `/partyRole` | listPartyRole | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRole ×28 | order-to-cash: наряд TMF697 с инсталлятором-PartyRole; CTK TMF669 |
| partyRole | GET | `/partyRole/{id}` | retrievePartyRole | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRole | order-to-cash: наряд TMF697 с инсталлятором-PartyRole; CTK TMF669 |
| partyRole | PATCH | `/partyRole/{id}` | patchPartyRole | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRole | order-to-cash: наряд TMF697 с инсталлятором-PartyRole; CTK TMF669 |
| partyRole | DELETE | `/partyRole/{id}` | deletePartyRole | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: наряд TMF697 с инсталлятором-PartyRole; CTK TMF669 |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF670 Payment Method v4.0.0 — `/tmf-api/paymentMethod/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| paymentMethod | POST | `/paymentMethod` | createPaymentMethod | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PaymentMethod | order-to-cash: TMF670; order-to-cash: автоплатёж |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentMethodCreateEvent` | listenToPaymentMethodCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentMethodAttributeValueChangeEvent` | listenToPaymentMethodAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentMethodStatusChangeEvent` | listenToPaymentMethodStatusChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentMethodDeleteEvent` | listenToPaymentMethodDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| paymentMethod | GET | `/paymentMethod` | listPaymentMethod | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PaymentMethod ×3 | order-to-cash: TMF670; order-to-cash: автоплатёж |
| paymentMethod | GET | `/paymentMethod/{id}` | retrievePaymentMethod | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PaymentMethod | order-to-cash: TMF670; order-to-cash: автоплатёж |
| paymentMethod | PATCH | `/paymentMethod/{id}` | patchPaymentMethod | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PaymentMethod | order-to-cash: TMF670; order-to-cash: автоплатёж |
| paymentMethod | DELETE | `/paymentMethod/{id}` | deletePaymentMethod | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TMF670; order-to-cash: автоплатёж |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF672 User Role Permission Management v5.1.0 — `/tmf-api/rolesAndPermissionsManagement/v5`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| checkPermission | POST | `/checkPermission` | createCheckPermission | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ CheckPermission | access: TMF672 CheckPermission |
| hub | POST | `/hub` | createHub | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkPermissionCreateEvent` | checkPermissionCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/checkPermissionStateChangeEvent` | checkPermissionStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSetAttributeValueChangeEvent` | permissionSetAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSetCreateEvent` | permissionSetCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSetDeleteEvent` | permissionSetDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSpecificationAttributeValueChangeEvent` | permissionSpecificationAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSpecificationCreateEvent` | permissionSpecificationCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSpecificationDeleteEvent` | permissionSpecificationDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSpecificationSetAttributeValueChangeEvent` | permissionSpecificationSetAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSpecificationSetCreateEvent` | permissionSpecificationSetCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/permissionSpecificationSetDeleteEvent` | permissionSpecificationSetDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| permissionSet | POST | `/permissionSet` | createPermissionSet | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PermissionSet_RES | access: права меняются через TMF672 сразу; access: кассир / бухгалтер / руководитель |
| permissionSpecification | POST | `/permissionSpecification` | createPermissionSpecification | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PermissionSpecification_RES | access: TMF632 → TMF669 → TMF672 |
| permissionSpecificationSet | POST | `/permissionSpecificationSet` | createPermissionSpecificationSet | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PermissionSpecificationSet_RES | access: TMF632 → TMF669 → TMF672 |
| checkPermission | GET | `/checkPermission` | listCheckPermission | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CheckPermission_RES ×1 | access: TMF672 CheckPermission |
| permissionSet | GET | `/permissionSet` | listPermissionSet | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSet_RES ×25 | access: права меняются через TMF672 сразу; access: кассир / бухгалтер / руководитель |
| permissionSpecification | GET | `/permissionSpecification` | listPermissionSpecification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSpecification_RES ×42 | access: TMF632 → TMF669 → TMF672 |
| permissionSpecificationSet | GET | `/permissionSpecificationSet` | listPermissionSpecificationSet | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSpecificationSet_RES ×20 | access: TMF632 → TMF669 → TMF672 |
| checkPermission | GET | `/checkPermission/{id}` | retrieveCheckPermission | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CheckPermission_RES | access: TMF672 CheckPermission |
| hub | GET | `/hub/{id}` | hubGet | Реализовано: хранение по спецификации | 200 | ✔ 200 | — | conformance: probe |
| permissionSet | GET | `/permissionSet/{id}` | retrievePermissionSet | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSet_RES | access: права меняются через TMF672 сразу; access: кассир / бухгалтер / руководитель |
| permissionSpecification | GET | `/permissionSpecification/{id}` | retrievePermissionSpecification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSpecification_RES | access: TMF632 → TMF669 → TMF672 |
| permissionSpecificationSet | GET | `/permissionSpecificationSet/{id}` | retrievePermissionSpecificationSet | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSpecificationSet_RES | access: TMF632 → TMF669 → TMF672 |
| permissionSet | PATCH | `/permissionSet/{id}` | patchPermissionSet | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSet_RES | access: права меняются через TMF672 сразу; access: кассир / бухгалтер / руководитель |
| permissionSpecification | PATCH | `/permissionSpecification/{id}` | patchPermissionSpecification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSpecification_RES | access: TMF632 → TMF669 → TMF672 |
| permissionSpecificationSet | PATCH | `/permissionSpecificationSet/{id}` | patchPermissionSpecificationSet | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PermissionSpecificationSet_RES | access: TMF632 → TMF669 → TMF672 |
| hub | DELETE | `/hub/{id}` | hubDelete | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| permissionSet | DELETE | `/permissionSet/{id}` | deletePermissionSet | Реализовано: бизнес-логика | 204 | ✔ 204 | — | access: права меняются через TMF672 сразу; access: кассир / бухгалтер / руководитель |
| permissionSpecification | DELETE | `/permissionSpecification/{id}` | deletePermissionSpecification | Реализовано: бизнес-логика | 204 | ✔ 204 | — | access: TMF632 → TMF669 → TMF672 |
| permissionSpecificationSet | DELETE | `/permissionSpecificationSet/{id}` | deletePermissionSpecificationSet | Реализовано: бизнес-логика | 204 | ✔ 204 | — | access: TMF632 → TMF669 → TMF672 |

### TMF673 Geographic Address Management v4.0.1 — `/tmf-api/geographicAddressManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| geographicAddressValidation | POST | `/geographicAddressValidation` | createGeographicAddressValidation | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ GeographicAddressValidation | order-to-cash: карта сети Маншук |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/geographicAddressValidationStateChangeEvent` | listenToGeographicAddressValidationStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| geographicAddressValidation | GET | `/geographicAddressValidation` | listGeographicAddressValidation | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ GeographicAddressValidation ×1 | order-to-cash: карта сети Маншук |
| geographicAddress | GET | `/geographicAddress` | listGeographicAddress | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ GeographicAddress ×146 | order-to-cash: карта сети Маншук |
| geographicAddressValidation | GET | `/geographicAddressValidation/{id}` | retrieveGeographicAddressValidation | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ GeographicAddressValidation | order-to-cash: карта сети Маншук |
| geographicAddress | GET | `/geographicAddress/{id}` | retrieveGeographicAddress | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ GeographicAddress | order-to-cash: карта сети Маншук |
| geographicAddress | GET | `/geographicAddress/{geographicAddressId}/geographicSubAddress` | listGeographicSubAddress | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ GeographicSubAddress | order-to-cash: карта сети Маншук |
| geographicAddress | GET | `/geographicAddress/{geographicAddressId}/geographicSubAddress/{id}` | retrieveGeographicSubAddress | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ GeographicSubAddress | order-to-cash: карта сети Маншук |
| geographicAddressValidation | PATCH | `/geographicAddressValidation/{id}` | patchGeographicAddressValidation | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ GeographicAddressValidation | order-to-cash: карта сети Маншук |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF676 Payment v4.0.0 — `/tmf-api/paymentManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| payment | POST | `/payment` | createPayment | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Payment | postpaid: оплаты 2 000 и 4 000; reliability: повтор, конфликт ключа, 20 параллельных |
| refund | POST | `/refund` | createRefund | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Refund | conformance: probe |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentCreateEvent` | listenToPaymentCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentAttributeValueChangeEvent` | listenToPaymentAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentStateChangeEvent` | listenToPaymentStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/paymentDeleteEvent` | listenToPaymentDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/refundCreateEvent` | listenToRefundCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/refundAttributeValueChangeEvent` | listenToRefundAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/refundStateChangeEvent` | listenToRefundStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/refundDeleteEvent` | listenToRefundDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| payment | GET | `/payment` | listPayment | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Payment ×5 | postpaid: оплаты 2 000 и 4 000; reliability: повтор, конфликт ключа, 20 параллельных |
| refund | GET | `/refund` | listRefund | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Refund ×1 | conformance: probe |
| payment | GET | `/payment/{id}` | retrievePayment | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Payment | postpaid: оплаты 2 000 и 4 000; reliability: повтор, конфликт ключа, 20 параллельных |
| refund | GET | `/refund/{id}` | retrieveRefund | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Refund | conformance: probe |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF678 API CustomerBill v4.0.0 — `/tmf-api/customerBillManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| customerBillOnDemand | POST | `/customerBillOnDemand` | createCustomerBillOnDemand | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ CustomerBillOnDemand | tmf-schema: customerBillOnDemand |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| customerBillOnDemand | GET | `/customerBillOnDemand` | listCustomerBillOnDemand | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CustomerBillOnDemand ×1 | tmf-schema: customerBillOnDemand |
| customerBill | GET | `/customerBill` | listCustomerBill | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CustomerBill ×5 | postpaid: все шаги; proration: ручная сверка; tmf-schema: TMF678 /customerBill; tmf-schema: TMF630 ошибки |
| appliedCustomerBillingRate | GET | `/appliedCustomerBillingRate` | listAppliedCustomerBillingRate | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ AppliedCustomerBillingRate ×20 | proration: подключение 17.01; proration: корректировка; tmf-schema: TMF678 /appliedCustomerBillingRate |
| customerBillOnDemand | GET | `/customerBillOnDemand/{id}` | retrieveCustomerBillOnDemand | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CustomerBillOnDemand | tmf-schema: customerBillOnDemand |
| customerBill | GET | `/customerBill/{id}` | retrieveCustomerBill | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CustomerBill | postpaid: все шаги; proration: ручная сверка; tmf-schema: TMF678 /customerBill; tmf-schema: TMF630 ошибки |
| appliedCustomerBillingRate | GET | `/appliedCustomerBillingRate/{id}` | retrieveAppliedCustomerBillingRate | Реализовано: проекция журнала (только чтение) | 200 | ✔ 200 | ✔ AppliedCustomerBillingRate | proration: подключение 17.01; proration: корректировка; tmf-schema: TMF678 /appliedCustomerBillingRate |
| customerBill | PATCH | `/customerBill/{id}` | patchCustomerBill | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CustomerBill | postpaid: все шаги; proration: ручная сверка; tmf-schema: TMF678 /customerBill; tmf-schema: TMF630 ошибки |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF681 Communication Management v4.0.0 — `/tmf-api/communicationManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| communicationMessage | POST | `/communicationMessage` | createCommunicationMessage | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ CommunicationMessage | order-to-cash: TMF681; CTK TMF681 |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| communicationMessage | GET | `/communicationMessage` | listCommunicationMessage | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CommunicationMessage ×32 | order-to-cash: TMF681; CTK TMF681 |
| communicationMessage | GET | `/communicationMessage/{id}` | retrieveCommunicationMessage | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CommunicationMessage | order-to-cash: TMF681; CTK TMF681 |
| communicationMessage | PATCH | `/communicationMessage/{id}` | patchCommunicationMessage | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CommunicationMessage | order-to-cash: TMF681; CTK TMF681 |
| communicationMessage | DELETE | `/communicationMessage/{id}` | deleteCommunicationMessage | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TMF681; CTK TMF681 |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF697 Work Order Management v4.0.0 — `/tmf-api/workOrderManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| workOrder | POST | `/workOrder` | createWorkOrder | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ WorkOrder | order-to-cash: TMF697 инсталлятор закрыл наряд |
| cancelWorkOrder | POST | `/cancelWorkOrder` | createCancelWorkOrder | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ CancelWorkOrder | conformance: probe |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/workOrderCreateEvent` | listenToWorkOrderCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/workOrderAttributeValueChangeEvent` | listenToWorkOrderAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/workOrderDeleteEvent` | listenToWorkOrderDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/workOrderStateChangeEvent` | listenToWorkOrderStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/workOrderInformationRequiredEvent` | listenToWorkOrderInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/cancelWorkOrderCreateEvent` | listenToCancelWorkOrderCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/cancelWorkOrderStateChangeEvent` | listenToCancelWorkOrderStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/cancelWorkOrderInformationRequiredEvent` | listenToCancelWorkOrderInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| workOrder | GET | `/workOrder` | listWorkOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ WorkOrder ×5 | order-to-cash: TMF697 инсталлятор закрыл наряд |
| cancelWorkOrder | GET | `/cancelWorkOrder` | listCancelWorkOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CancelWorkOrder ×1 | conformance: probe |
| workOrder | GET | `/workOrder/{id}` | retrieveWorkOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ WorkOrder | order-to-cash: TMF697 инсталлятор закрыл наряд |
| cancelWorkOrder | GET | `/cancelWorkOrder/{id}` | retrieveCancelWorkOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ CancelWorkOrder | conformance: probe |
| workOrder | PATCH | `/workOrder/{id}` | patchWorkOrder | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ WorkOrder | order-to-cash: TMF697 инсталлятор закрыл наряд |
| workOrder | DELETE | `/workOrder/{id}` | deleteWorkOrder | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: TMF697 инсталлятор закрыл наряд |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF736 Revenue Sharing Algorithm Management v5.0.0 — `/tmf-api/revenueSharingAlgorithmManagement/v5`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| hub | POST | `/hub` | createHub | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingAlgorithmAttributeValueChangeEvent` | partyRevSharingAlgorithmAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingAlgorithmCreateEvent` | partyRevSharingAlgorithmCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingAlgorithmDeleteEvent` | partyRevSharingAlgorithmDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingAlgorithmStateChangeEvent` | partyRevSharingAlgorithmStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| partyRevSharingAlgorithm | POST | `/partyRevSharingAlgorithm` | createPartyRevSharingAlgorithm | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PartyRevSharingAlgorithm | order-to-cash: Revenue Sharing |
| partyRevSharingAlgorithm | GET | `/partyRevSharingAlgorithm` | listPartyRevSharingAlgorithm | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingAlgorithm ×4 | order-to-cash: Revenue Sharing |
| partyRevSharingAlgorithm | GET | `/partyRevSharingAlgorithm/{id}` | retrievePartyRevSharingAlgorithm | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingAlgorithm | order-to-cash: Revenue Sharing |
| partyRevSharingAlgorithm | PATCH | `/partyRevSharingAlgorithm/{id}` | patchPartyRevSharingAlgorithm | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingAlgorithm | order-to-cash: Revenue Sharing |
| hub | DELETE | `/hub/{id}` | hubDelete | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| partyRevSharingAlgorithm | DELETE | `/partyRevSharingAlgorithm/{id}` | deletePartyRevSharingAlgorithm | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: Revenue Sharing |

### TMF737 Revenue Sharing Report Management v5.0.0 — `/tmf-api/revenueSharingReportManagement/v5`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| hub | POST | `/hub` | createHub | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingReportAttributeValueChangeEvent` | partyRevSharingReportAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingReportCreateEvent` | partyRevSharingReportCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingReportDeleteEvent` | partyRevSharingReportDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingReportStateChangeEvent` | partyRevSharingReportStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| partyRevSharingReport | POST | `/partyRevSharingReport` | createPartyRevSharingReport | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PartyRevSharingReport | order-to-cash: Revenue Sharing |
| partyRevSharingReport | GET | `/partyRevSharingReport` | listPartyRevSharingReport | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingReport ×2 | order-to-cash: Revenue Sharing |
| partyRevSharingReport | GET | `/partyRevSharingReport/{id}` | retrievePartyRevSharingReport | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingReport | order-to-cash: Revenue Sharing |
| partyRevSharingReport | PATCH | `/partyRevSharingReport/{id}` | patchPartyRevSharingReport | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingReport | order-to-cash: Revenue Sharing |
| hub | DELETE | `/hub/{id}` | hubDelete | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| partyRevSharingReport | DELETE | `/partyRevSharingReport/{id}` | deletePartyRevSharingReport | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: Revenue Sharing |

### TMF738 Revenue Sharing Model Management v5.0.0 — `/tmf-api/revenueSharingModelManagement/v5`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| hub | POST | `/hub` | createHub | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingModelAttributeValueChangeEvent` | partyRevSharingModelAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingModelCreateEvent` | partyRevSharingModelCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingModelDeleteEvent` | partyRevSharingModelDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/partyRevSharingModelStateChangeEvent` | partyRevSharingModelStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| partyRevSharingModel | POST | `/partyRevSharingModel` | createPartyRevSharingModel | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ PartyRevSharingModel | order-to-cash: Revenue Sharing |
| partyRevSharingModel | GET | `/partyRevSharingModel` | listPartyRevSharingModel | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingModel ×2 | order-to-cash: Revenue Sharing |
| partyRevSharingModel | GET | `/partyRevSharingModel/{id}` | retrievePartyRevSharingModel | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingModel | order-to-cash: Revenue Sharing |
| partyRevSharingModel | PATCH | `/partyRevSharingModel/{id}` | patchPartyRevSharingModel | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ PartyRevSharingModel | order-to-cash: Revenue Sharing |
| hub | DELETE | `/hub/{id}` | hubDelete | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |
| partyRevSharingModel | DELETE | `/partyRevSharingModel/{id}` | deletePartyRevSharingModel | Реализовано: бизнес-логика | 204 | ✔ 204 | — | order-to-cash: Revenue Sharing |

### TMF621 Trouble Ticket v4.0.0 — `/tmf-api/troubleTicket/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| troubleTicket | POST | `/troubleTicket` | createTroubleTicket | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ TroubleTicket | app-security: кабинет по TM Forum; ui-check: обращение в поддержку |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/troubleTicketCreateEvent` | listenToTroubleTicketCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/troubleTicketAttributeValueChangeEvent` | listenToTroubleTicketAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/troubleTicketStatusChangeEvent` | listenToTroubleTicketStatusChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/troubleTicketDeleteEvent` | listenToTroubleTicketDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/troubleTicketResolvedEvent` | listenToTroubleTicketResolvedEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/troubleTicketInformationRequiredEvent` | listenToTroubleTicketInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| troubleTicket | GET | `/troubleTicket` | listTroubleTicket | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ TroubleTicket ×1 | app-security: кабинет по TM Forum; ui-check: обращение в поддержку |
| troubleTicket | GET | `/troubleTicket/{id}` | retrieveTroubleTicket | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ TroubleTicket | app-security: кабинет по TM Forum; ui-check: обращение в поддержку |
| troubleTicket | PATCH | `/troubleTicket/{id}` | patchTroubleTicket | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ TroubleTicket | app-security: кабинет по TM Forum; ui-check: обращение в поддержку |
| troubleTicket | DELETE | `/troubleTicket/{id}` | deleteTroubleTicket | Реализовано: бизнес-логика | 204 | ✔ 204 | — | app-security: кабинет по TM Forum; ui-check: обращение в поддержку |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF651 Agreement Management v4.0.0 — `/tmf-api/agreementManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| agreement | POST | `/agreement` | createAgreement | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Agreement | app-security: кабинет по TM Forum |
| agreementSpecification | POST | `/agreementSpecification` | createAgreementSpecification | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ AgreementSpecification | app-security: кабинет по TM Forum |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementCreateEvent` | listenToAgreementCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementAttributeValueChangeEvent` | listenToAgreementAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementStateChangeEvent` | listenToAgreementStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementDeleteEvent` | listenToAgreementDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementSpecificationCreateEvent` | listenToAgreementSpecificationCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementSpecificationAttributeValueChangeEvent` | listenToAgreementSpecificationAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementSpecificationStateChangeEvent` | listenToAgreementSpecificationStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/agreementSpecificationDeleteEvent` | listenToAgreementSpecificationDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| agreement | GET | `/agreement` | listAgreement | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Agreement ×1 | app-security: кабинет по TM Forum |
| agreementSpecification | GET | `/agreementSpecification` | listAgreementSpecification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ AgreementSpecification ×2 | app-security: кабинет по TM Forum |
| agreement | GET | `/agreement/{id}` | retrieveAgreement | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Agreement | app-security: кабинет по TM Forum |
| agreementSpecification | GET | `/agreementSpecification/{id}` | retrieveAgreementSpecification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ AgreementSpecification | app-security: кабинет по TM Forum |
| agreement | PATCH | `/agreement/{id}` | patchAgreement | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Agreement | app-security: кабинет по TM Forum |
| agreementSpecification | PATCH | `/agreementSpecification/{id}` | patchAgreementSpecification | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ AgreementSpecification | app-security: кабинет по TM Forum |
| agreement | DELETE | `/agreement/{id}` | deleteAgreement | Реализовано: бизнес-логика | 204 | ✔ 204 | — | app-security: кабинет по TM Forum |
| agreementSpecification | DELETE | `/agreementSpecification/{id}` | deleteAgreementSpecification | Реализовано: бизнес-логика | 204 | ✔ 204 | — | app-security: кабинет по TM Forum |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### TMF671 Promotion Management v4.0.0 — `/tmf-api/promotionManagement/v4`

| Ресурс | Метод | Путь | operationId | Статус реализации | Ожидается | Получено | Схема ответа | Подтверждающий тест |
|---|---|---|---|---|---|---|---|---|
| promotion | POST | `/promotion` | createPromotion | Реализовано: бизнес-логика | 201 | ✔ 201 | ✔ Promotion | promo: TMF671: акция PROMO-001 в каталоге; promo: аванс — 3 списания по 50 %, с 4-го месяца полная цена; promo: постоплата — скидка 50 % отдельной строкой счёта; promo: действующие абоненты и смена тарифа акцию не получают |
| hub | POST | `/hub` | registerListener | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/promotionCreateEvent` | listenToPromotionCreateEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/promotionDeleteEvent` | listenToPromotionDeleteEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/promotionAttributeValueChangeEvent` | listenToPromotionAttributeValueChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/promotionStateChangeEvent` | listenToPromotionStateChangeEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| listener | POST | `/listener/promotionInformationRequiredEvent` | listenToPromotionInformationRequiredEvent | Реализовано: хранение по спецификации | 201 | ✔ 201 | — | conformance: probe |
| promotion | GET | `/promotion` | listPromotion | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Promotion ×2 | promo: TMF671: акция PROMO-001 в каталоге; promo: аванс — 3 списания по 50 %, с 4-го месяца полная цена; promo: постоплата — скидка 50 % отдельной строкой счёта; promo: действующие абоненты и смена тарифа акцию не получают |
| promotion | GET | `/promotion/{id}` | retrievePromotion | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Promotion | promo: TMF671: акция PROMO-001 в каталоге; promo: аванс — 3 списания по 50 %, с 4-го месяца полная цена; promo: постоплата — скидка 50 % отдельной строкой счёта; promo: действующие абоненты и смена тарифа акцию не получают |
| promotion | PATCH | `/promotion/{id}` | patchPromotion | Реализовано: бизнес-логика | 200 | ✔ 200 | ✔ Promotion | promo: TMF671: акция PROMO-001 в каталоге; promo: аванс — 3 списания по 50 %, с 4-го месяца полная цена; promo: постоплата — скидка 50 % отдельной строкой счёта; promo: действующие абоненты и смена тарифа акцию не получают |
| promotion | DELETE | `/promotion/{id}` | deletePromotion | Реализовано: бизнес-логика | 204 | ✔ 204 | — | promo: TMF671: акция PROMO-001 в каталоге; promo: аванс — 3 списания по 50 %, с 4-го месяца полная цена; promo: постоплата — скидка 50 % отдельной строкой счёта; promo: действующие абоненты и смена тарифа акцию не получают |
| hub | DELETE | `/hub/{id}` | unregisterListener | Реализовано: хранение по спецификации | 204 | ✔ 204 | — | conformance: probe |

### Расширения сверх опубликованных файлов

| API | Метод | Путь | Получено | Схема ответа | Основание |
|---|---|---|---|---|---|
| TMF669 | атрибут | `PartyRole.roleType` | ✔ 200 | ✔ PartyRole | CTK-TMF669-PartyRole 4.0.0 требует атрибут roleType (объект) в каждом PartyRole (и в ответах списка) и меняет его PATCH-запросом; в TMF669-PartyRole-v4.0.0.swagger.json атрибута нет. Сервер добавляет roleType ({name}) и разрешает его в PATCH; схема спецификации допускает дополнительные свойства. |
| TMF620 | атрибут | `ProductOffering.nameKk, descriptionKk` | ✔ 200 | ✔ ProductOffering | Название и описание тарифа на казахском (решения Q14, D4): name / description остаются русскими. В TMF620-ProductCatalog-v4.1.0.swagger.json второго языка нет; схема допускает дополнительные свойства. |
| TMF620 | атрибут | `ProductOffering.approvalStatus, approval[]` | ✔ 200 | ✔ ProductOffering | Маршрут согласования тарифа (PRODUCT_CATALOG.md 6.3, решения Q1, Q3, E1–E4): approvalStatus отдельно от lifecycleStatus, журнал виз approval[] (role, decision, party — TMF669 PartyRole, date, version, comment, productOrder). В TMF620 v4.1.0 согласования нет, подходящего API в specs/official/ нет; схема допускает дополнительные свойства. |
| TMF620 | атрибут | `ProductOfferingPrice.approvalStatus, approval[]` | ✔ 200 | ✔ ProductOfferingPrice | Новая цена опубликованного тарифа — маршрут «финансы → руководитель коммерческого блока» (решение E3, PRODUCT_CATALOG.md 7.3): версия цены In design со статусом согласования и журналом виз, как у ProductOffering. В TMF620 v4.1.0 согласования нет; схема допускает дополнительные свойства. |
| TMF654 | POST | `/bucket` | ✔ 201 | ✔ Bucket | CTK-TMF654-PrepayBalance 4.0.0 вызывает POST /bucket, в TMF654-PrepayBalance-v4.0.0.swagger.json (и во втором файле v4.0.0 репозитория) операции нет. Создаются только немонетарные бакеты (voice/data/sms/other) без финансового эффекта; денежный бакет создаётся вместе с предоплатным лицевым счётом, POST с usageType=monetary → 409. |

Других операций сверх спецификаций нет; тело ответа расширения валидируется по определению ресурса из оригинального файла.

**Оформление атрибутов-расширений по TMF630 (подклассы).** Документ, в котором есть атрибуты из таблицы выше, — подкласс: `@type` DalacomProductOffering / DalacomProductOfferingPrice / DalacomPartyRole, `@baseType` — базовый тип (ProductOffering / ProductOfferingPrice / PartyRole), `@schemaLocation` — JSON-схема добавленных атрибутов, которую отдаёт сам сервер: `/schema/dalacom/<тип>.schema.json` (файлы в `specs/dalacom/`, схема — allOf из определения закреплённого официального файла и добавленных атрибутов). Документ без этих атрибутов остаётся базовым типом. Подкласс ставит движок при любой записи (`applySubclass` в `src/engine/repo.ts`, реестр `SUBCLASSES` в `src/engine/specs.ts`); `@type`, заданный клиентом как другой подкласс, не меняется. Проверка: `npm run check:tmf-fields` — каждый такой документ проходит по своей опубликованной схеме.

## 3. Проверка по оригинальным схемам

- Запросы: каждый POST/PATCH проверяется сервером по `#/definitions/*_Create` / `*_Update` из оригинального файла (Ajv 8, `oneOf` не используется в v4); при несоответствии — 400 `SCHEMA_VALIDATION` с перечнем полей.
- Ответы: `tests/tmf-schema.test.ts` проверяет все ресурсы 11 коллекций после полного демо-прогона по определениям ресурсов оригинальных файлов, сверяет SHA-256 файлов; проверочный прогон выше дополнительно валидирует ответ каждой операции.
- Демонстрационные суммы: Money.value / Quantity.amount — число с не более чем 2 знаками (тиыны); внутри — целые тиыны.

Автотесты (`npm test`, последний прогон): **85 пройдено, 0 не пройдено**.

- ✔ A · аванс (расчётный день = дата подключения)
- ✔ B · постоплата (календарный месяц, счёт 1-го, срок до 10-го, мин. доступ через 15 дней)
- ✔ C · платежи, долг по ИИН, корректировки, закрытый период, время
- ✔ инструменты MCP перечислены с описаниями
- ✔ агент: «почему у Арны не работает интернет?» → найти, объяснить, оплатить, проверить
- ✔ агент: пополнение предоплаты возвращает тариф; ошибки — понятным кодом
- ✔ агент: заказ из приложения, вознаграждение монтажнику и уведомления абоненту
- ✔ TMFS005: начисление начинается с подтверждённой даты активации, а не с даты заказа
- ✔ каталог пилота: платы за подключение и акций нет (blueprint, вводные п. 2 и 7)
- ✔ решение биллинга и факт OSS раздельно: сбой OSS, повторы, затем подтверждение
- ✔ сторно платежа банком возвращает долг и снова ограничивает доступ
- ✔ сверка с банком: банк подтвердил N, в биллинге N−1 — потерянный платёж находится и проводится
- ✔ ручных корректировок нет: в API оператора нет операции изменения начислений и баланса (blueprint №28)
- ✔ закрытие периода: только руководитель; закрытый период не пересчитывается
- ✔ льготный период и порог долга (GRACE_DAYS=3, MIN_RESTRICT_DEBT_KZT=1000)
- ✔ предоплата: при нехватке денег — профиль WELCOME-1M (связь не обрывается), после пополнения — профиль тарифа
- ✔ массовый цикл: 400 абонентов, транзакция на каждый счёт, прогресс, повтор без дублей
- ✔ тарифы GPON из концепта приложения: 4 990 / 5 990 / 6 990 ₸ в TMF620; характеристики подписки объявлены в ProductSpecification
- ✔ TM Forum поток приложения: Party → Customer → SQ → визит → заказ; подписка, наряд TMF697 с монтажником-PartyRole, визит подтверждён
- ✔ клиент — TMF629 Customer: повторный заказ того же Customer не создаёт второго клиента; Individual без роли получает роль Customer один раз
- ✔ TMF697: монтажник закрыл наряд → OSS активировала → заказ completed, визит completed, начисление с даты наряда, вознаграждение по TMF736
- ✔ TMF622 cancelProductOrder: до наряда — подписка, наряд и визит отменены, начислений нет; после активации — terminatedWithError
- ✔ Revenue Sharing: модель TMF738 и алгоритмы TMF736; отчёт TMF737 за ноябрь — формирует оператор, согласует руководитель (не автор), затем выплата
- ✔ TMF670: номер карты и CVV не хранятся; автоплатёж только у одного способа
- ✔ карта сети Маншук: TMF673 адреса из карты, TMF645 — дом с абонентом не предлагается, вне зоны — отказ; один дом — одно подключение
- ✔ автоплатёж: в расчётный день не хватает на абонплату — доплачивается ровно недостающее, минимального доступа нет
- ✔ TMF681: счёт, напоминание за 3 дня до срока, минимальный доступ и возврат — по одному сообщению на факт
- ✔ приложение абонента: вход по телефону, кабинет с заказом, нарядом и визитом
- ✔ выставление счёта 6 000 ₸ за закрытый период: 1-го числа, срок оплаты до 10-го
- ✔ после срока — просрочка, но полный доступ; минимальный доступ через 15 дней после срока (25-го)
- ✔ частичная оплата 2 000 ₸ уменьшает долг, минимальный доступ сохраняется
- ✔ оплата 4 000 ₸ закрывает счёт — полный доступ тем же заказом TMF622 modify
- ✔ в счёт за январь входят только дни полного доступа (минимальный доступ 25.01 — день оплаты не начисляется)
- ✔ повторный запуск цикла не создаёт второй счёт
- ✔ подключение с нулевым балансом: списание не прошло, минимальный доступ, долга нет
- ✔ пополнение 7 500 ₸ → списание 6 000 ₸ на месяц вперёд → остаток 1 500 ₸, полный доступ, расчётный день — дата пополнения
- ✔ повторный запуск цикла и тики: второго списания до расчётного дня нет
- ✔ расчётный день 09.02: баланса 1 500 ₸ не хватает — минимальный доступ, ничего не списано
- ✔ обзор отличает пополнение кошелька от списания за услугу
- ✔ ручных корректировок нет: оператор не может изменить баланс (403)
- ✔ подключение 17.01: 6 000 ₸ × 15/31 = 2 903,23 ₸ (ручная сверка)
- ✔ ручной корректировки начисления нет (blueprint №28): операции нет, начисление и счёт не меняются
- ✔ новая версия цены (без НДС) не меняет выставленный счёт
- ✔ смена тарифа с 15.02: февраль делится по дням и версиям цен
- ✔ округление настраивается: правило и шаг в /config
- ✔ подготовка: счёт на 6 000 ₸
- ✔ повтор платежа с тем же ключом не проводит деньги дважды
- ✔ повтор по correlatorId (TMF676) и конфликт ключа с другими данными → 409
- ✔ непроводимый платёж — rejected; неизвестный ЛС — в очередь разбора; платёж на аванс — на баланс (blueprint №13, №5)
- ✔ 20 одновременных платежей и 10 одновременных дублей сохраняют согласованность
- ✔ одновременные пополнения и запуски цикла: одно списание, верный баланс
- ✔ финансовый журнал, события и дата симуляции сохраняются после перезапуска
- ✔ активация приходит из шины техучёта: начисление с даты события, а не с даты заказа
- ✔ просрочка → минимальный доступ: profile_change WELCOME-1M в техучёт с токеном биллинга; оплата → профиль тарифа
- ✔ предоплата: profile_change WELCOME-1M; отказ техучёта (409) — без повторов, с причиной
- ✔ TMF666 /billingAccount: ответы соответствуют #/definitions/BillingAccount оригинальной спецификации
- ✔ TMF678 /customerBill: ответы соответствуют #/definitions/CustomerBill оригинальной спецификации
- ✔ TMF678 /appliedCustomerBillingRate: ответы соответствуют #/definitions/AppliedCustomerBillingRate оригинальной спецификации
- ✔ TMF676 /payment: ответы соответствуют #/definitions/Payment оригинальной спецификации
- ✔ TMF654 /bucket: ответы соответствуют #/definitions/Bucket оригинальной спецификации
- ✔ TMF654 /topupBalance: ответы соответствуют #/definitions/TopupBalance оригинальной спецификации
- ✔ TMF654 /adjustBalance: ответы соответствуют #/definitions/AdjustBalance оригинальной спецификации
- ✔ TMF654 /accumulatedBalance: ответы соответствуют #/definitions/AccumulatedBalance оригинальной спецификации
- ✔ TMF620 /productOffering: ответы соответствуют #/definitions/ProductOffering оригинальной спецификации
- ✔ TMF620 /productOfferingPrice: ответы соответствуют #/definitions/ProductOfferingPrice оригинальной спецификации
- ✔ TMF637 /product: ответы соответствуют #/definitions/Product оригинальной спецификации
- ✔ TMF622 /productOrder: ответы соответствуют #/definitions/ProductOrder оригинальной спецификации
- ✔ TMF670 /paymentMethod: ответы соответствуют #/definitions/PaymentMethod оригинальной спецификации
- ✔ TMF681 /communicationMessage: ответы соответствуют #/definitions/CommunicationMessage оригинальной спецификации
- ✔ TMF632 /individual: ответы соответствуют #/definitions/Individual оригинальной спецификации
- ✔ TMF632 /organization: ответы соответствуют #/definitions/Organization оригинальной спецификации
- ✔ TMF629 /customer: ответы соответствуют #/definitions/Customer оригинальной спецификации
- ✔ TMF669 /partyRole: ответы соответствуют #/definitions/PartyRole оригинальной спецификации
- ✔ TMF673 /geographicAddress: ответы соответствуют #/definitions/GeographicAddress оригинальной спецификации
- ✔ TMF645 /checkServiceQualification: ответы соответствуют #/definitions/CheckServiceQualification оригинальной спецификации
- ✔ TMF646 /appointment: ответы соответствуют #/definitions/Appointment оригинальной спецификации
- ✔ TMF646 /searchTimeSlot: ответы соответствуют #/definitions/SearchTimeSlot оригинальной спецификации
- ✔ TMF697 /workOrder: ответы соответствуют #/definitions/WorkOrder оригинальной спецификации
- ✔ TMF736 /partyRevSharingAlgorithm: ответы соответствуют #/definitions/PartyRevSharingAlgorithm оригинальной спецификации
- ✔ TMF738 /partyRevSharingModel: ответы соответствуют #/definitions/PartyRevSharingModel оригинальной спецификации
- ✔ TMF737 /partyRevSharingReport: ответы соответствуют #/definitions/PartyRevSharingReport оригинальной спецификации
- ✔ TMF630: fields, фильтры, сортировка, пагинация
- ✔ TMF630: ошибки в формате Error, 404, 405 + Allow, непатчабельные атрибуты
- ✔ TMF666/TMF637 через стандартные POST: создание счёта и подписки, проверка по схемам _Create
- ✔ TMF654 POST /bucket (расширение из CTK 4.0.0): немонетарный бакет создаётся, денежный — 409

## 4. Официальный CTK TM Forum

Запуск 2026-12-09 22:19 UTC. Репозитории `github.com/tmforum-rand/CTK-*` скопированы без изменений в `ctk/`; заполнен только `config.json` (URL и POST-примеры с существующими демо-сущностями), как предписывает README CTK. Отчёты: `data/ctk-results/*.html|json` (в архиве — `docs/evidence/ctk-results`).

Профили соответствия опубликованы в тех же репозиториях (`ctk/*/…/conformance/TMF6xx_*_conformance.pdf|docx`); CTK проверяет обязательные атрибуты из этих профилей (например, для TMF637 Product: billingAccount, productCharacteristic, productOffering, productPrice, relatedParty, status). Примеры запросов CTK (`config.json`) проверены нашими схемами; не настраиваемые встроенные примеры разобраны ниже.

| CTK | Commit | Запросы | Проверки (assertions) | Результат |
|---|---|---|---|---|
| CTK-TMF666-Account | `92049122e565` | 98/98 | 1363/1363 | ✔ все проверки пройдены |
| CTK-TMF678-CustomerBill | `025196976b0b` | 20/20 | 552/552 | ✔ все проверки пройдены |
| CTK-TMF676_Payment | `3999f5f3111b` | 12/12 | 91/91 | ✔ все проверки пройдены |
| CTK-TMF654-PrepayBalance | `ace219778399` | 40/40 | 509/509 | ✔ все проверки пройдены |
| CTK-TMF620-ProductCatalog | `27f996339e83` | 47/47 | 2051/2051 | ✔ все проверки пройдены |
| CTK-TMF637-ProductInventory | `b8fc2dd9ef02` | 8/8 | 237/237 | ✔ все проверки пройдены |
| CTK-TMF622-ProductOrdering | `65be22e5a213` | 9/9 | 81/81 | ✔ все проверки пройдены |
| CTK-TMF681-Communication | `c4e8925c9e01` | 13/13 | 749/749 | ✔ все проверки пройдены |
| CTK-TMF632-Party | `6b2d28fb33b4` | 29/29 | 616/616 | ✔ все проверки пройдены |
| CTK-TMF669-PartyRole | `de464f02d948` | 15/15 | 298/298 | ✔ все проверки пройдены |
| CTK-TMF629-Customer | `5936ce61ae3a` | 10/10 | 150/150 | ✔ все проверки пройдены |

**Все проверки всех шести CTK пройдены.**

Правила, благодаря которым проходят TMF676 и TMF654: (1) TMF676 — платёж, который нельзя провести (нет суммы, неизвестный или предоплатный счёт, неверная валюта, больше 2 знаков), регистрируется как ресурс Payment со `status=rejected` и причиной в `description`; деньги не движутся, событие пишется в журнал (PAYMENT_REJECTED); нарушение схемы `Payment_Create` по-прежнему даёт 400. (2) TMF654 — POST /bucket реализован как расширение (см. раздел 2).


> **TMF670:** Официального CTK TMF670 v4 в открытом GitHub tmforum-rand нет (проверено 2026-12-02); проверка — схемы спецификации и npm run conformance.

> **TMF645:** В tmforum-rand опубликованы CTK только для Service Qualification R18 (v3: CTK-TMF645-ServiceQualification, -R18-0); для v4.0.0 CTK нет.

> **TMF697, TMF646, TMF673:** Официальных CTK v4 в открытом GitHub tmforum-rand нет; проверка — схемы спецификации и npm run conformance.

> **TMF736, TMF737, TMF738:** Опубликованы только как Open API v5 (OpenAPI 3); официальных CTK нет; проверка — схемы спецификации и npm run conformance.

> **Версии.** TMF736, TMF737, TMF738 опубликованы TM Forum только как Open API v5 (OpenAPI 3, YAML); остальные API — v4 (Swagger 2.0). Файлы v5 подключены без изменений: сервер строит в памяти то же представление маршрутов и схем, что для v4 (`#/components/schemas` → `#/definitions`, requestBody → body); базовый путь v5 в файлах не указан (`https://serverRoot`), используется шаблон TMF630 `/tmf-api/{apiName}/v5`.

> **Допущение по вознаграждению инсталляторам.** Revenue Sharing в TM Forum предназначен для расчётов с партнёрами. По решению заказчика по той же модели считаются и штатные инсталляторы (для зарплаты TM Forum отсылает к ERP вне Open API).

## 5. Сертификация

Сертификация TM Forum (Open API Conformance Certification) **не проводилась**. Прохождение CTK на локальном стенде не является сертификацией: её выдаёт TM Forum по заявке участника. Отчёты CTK из `data/ctk-results/` могут быть приложены к такой заявке.

## 6. Внутренние операции (не TMF)

Операции проекта вынесены под `/dalacom/v1` и не выдаются за TMF: расчётный цикл (`POST /billing-runs`), представления для консоли только для чтения (`GET /orders`, `/installers`, `/installer-rewards` — собираются из TMF622/697/669/736–738), вход в приложение по телефону и кабинет (`/app/...`), смена тарифа с даты (`POST /products/{id}/tariff-change`), версия цены (`POST /tariffs/{id}/prices`), корректировка начисления (`POST /charges/{id}/adjustments`), симуляция даты (`POST /clock`), обзор, карточка лицевого счёта, журнал, события OSS. Все POST принимают `Idempotency-Key`.
