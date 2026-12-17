# Расширения DALACOM в УТО (склад и оборудование) — отдельно от стандарта TM Forum

Стандартные сущности — TMF639 Resource Inventory v5.0.0 (API модуля), TMF634 Resource Catalog, TMF697 Work Order v4.0.0.
Всё, что ниже, — **расширения DALACOM**: поле или таблица, почему этого нет в TM Forum, и чьё это решение.
Сверено со схемами tmforum-apis (GitHub): TMF639 v4.0.0 и v5.0.0, TMF634 v4.0.0, TMF687 v4.0.0, TMF697 v4.0.0.

Источники решений: **ТЗ** — пункты 5–6 ТЗ склада УТО; **14.12** — решения пользователя 14.12.2026; **13.12** — ТЗ стенда 13.12;
**предложение** — техническое значение по умолчанию, бизнес его не утверждал.

## Поля и таблицы

| Поле / таблица | Что хранит | Почему не TMF | Источник |
|---|---|---|---|
| `terminals.status` (учётный статус: in_stock, in_transit, issued, installed, awaiting_dismantle, removed, awaiting_diagnosis, in_repair, ready_for_reuse, faulty, written_off) | один учётный статус склада | в TMF639 нет складского жизненного цикла; наружу — стандартные поля состояния (ниже) и `resourceCharacteristic inventoryStatus` | ТЗ, 13.12 |
| `terminals.warehouse_id` / `installer_id` / `pending_to` | материально ответственный и получатель документа до приёма | в TMF639 держатель — `relatedParty` с Party id и `place`; материальной ответственности и «ждёт приёма» в стандарте нет | ТЗ |
| `terminals.condition` | состояние при поступлении: новое / б/у, исправное / восстановленное | нет в TMF639; наружу — `resourceCharacteristic condition` | ТЗ (поле), перечень — **предложение** |
| `terminals.responsible`, `invoice_no`, `received_on`, `vendor`, `mac`, `inventory_no` | реквизиты поступления по накладной | в TMF639 нет реквизитов первичного документа | ТЗ |
| `uto_moves`, `uto_move_items`, `uto_move_lines` (ДП-…) | документ перемещения: отправитель, получатель, состояние, частичный приём, причина по каждому серийному номеру, строки расходников | в TMF639/TMF687 нет документа передачи между материально ответственными | ТЗ; документ при повторной выдаче — **14.12 (п. 1)** |
| `uto_moves.partial`, `reason`, `exception_id`; запись сверки `wfm_exceptions` kind=`reconcile` | частичный приём / отказ и сверка | нет в стандарте | ТЗ; возврат неполученного количества на склад до сверки — **предложение** |
| `uto_material_stock`, `uto_material_moves` (ПРМ-…) | остаток расходников склада количеством и журнал | TMF639 v4/v5 — только штучные ресурсы. Модель близка к TMF687 `ProductStock.productStockLevel` / `adjustProductStock`, но API TMF687 **не публикуется** | ТЗ |
| `uto_batches` | партия импорта: файл, sha256, накладная | нет в стандарте | 14.12 (импорт Excel) |
| `uto_replenishments` (ЗПН-…) | заявка на пополнение ONT у инсталлятора | нет в стандарте (TMF687 `minStockLevel`/`stockLevelAlert` — только как аналог) | ТЗ; минимум «на 3 подключения» — **предложение** (`settings.ts`) |
| `resource_spec_char_defs` | справочник характеристик: имя, подпись RU/KZ, тип значения, единица | определения соответствуют TMF634 `ResourceSpecificationCharacteristic` (`name`, `valueType`, `resourceSpecCharacteristicValue.unitOfMeasure`); отдельная таблица подписей — расширение | **14.12 (п. 5)**; значения только из каталога `resource_specs.attrs` |

## Четыре измерения (решение 14.12, п. 5)

Выводятся из учётного статуса и полей строки (`dimensionsOf` в `src/core/service.ts`) — одного источника правды. Отдаются в `GET /api/uto/list` (`dimensions`).

| Измерение | Значения | Стандартное поле TMF639 v5 | Расширение |
|---|---|---|---|
| Состояние | new / used / refurbished / не указано | — | `resourceCharacteristic condition` |
| Работоспособность | ok / faulty / diagnosis / unchecked | `operationalState` (enabled/disabled), `availabilityStatus` (failed, inTest), `alarmStatus` (underRepair), `unknownStatus` | `resourceCharacteristic health` |
| Использование | free / reserved / installed / pending_removal / returning / out_of_use / written_off | `usageState` (idle/active), `lifecycleState` (installed/pendingRemoval), `administrativeState` (locked/unlocked) | `resourceCharacteristic usage` |
| Местонахождение | warehouse / installer / address / in_transit | `place` (installationAddress — GeographicAddress, storage — GeographicSite) | `resourceCharacteristic locationKind`; инсталлятор-держатель — `relatedParty` не выдаётся (нужен Party id) |

Соответствие учётного статуса стандартным полям (`tmfStatesOf`) — **правило DALACOM**:

| Статус | administrativeState | operationalState | usageState | lifecycleState | availabilityStatus | прочее |
|---|---|---|---|---|---|---|
| на складе, у инсталлятора, ждёт приёма, готов к повторной установке | unlocked | enabled | idle | — | notInstalled | — |
| установлен | unlocked | enabled | active | installed | — | — |
| ожидает демонтажа | unlocked | enabled | active | pendingRemoval | — | — |
| снят, ожидает возврата | unlocked | enabled | idle | — | notInstalled | unknownStatus = true |
| ожидает диагностики | locked | enabled | idle | — | inTest | — |
| в ремонте | locked | enabled | idle | — | inTest | alarmStatus = [underRepair] |
| неисправен | locked | disabled | idle | — | failed | — |
| списан | locked | disabled | idle | — | notInstalled | — |

`resourceStatus` — поле TMF639 **v4** (standby, alarm, available, reserved, unknown, suspended); в v5 его нет, API модуля — v5. В событиях шины `resourceStatus` остался
для совместимости потребителей (исторически), новые события (диагностика) — полями v5.

## Настройки

| Настройка | По умолчанию | Смысл | Источник |
|---|---|---|---|
| `DALACOM_ONT_DIRECT_REUSE` | **1 (вкл.)** | исправный ONT после диагностики — через мобильный склад инсталлятора, только документом ДП, который инсталлятор принимает; `0` — только через склад | **14.12 (п. 1)** |
| `DALACOM_DISMANTLE_SLA_DAYS` | **3** календарных дня | срок отдельного демонтажа ONT DALACOM → `requestedCompletionDate` наряда WS-DISMANTLE (TMF697 — стандартное поле); просрочка — `jeopardy overdue` в WFM и `dismantle.overdue` в УТО | **14.12 (п. 6), предварительно** |
| `DALACOM_MIN_STOCK_CONNECTIONS` | 3 | минимум свободных ONT у инсталлятора | **предложение** |

## Что убрано (решение 14.12, п. 4)

Самостоятельная отметка инсталлятора «Получил на складе» без складского документа: кнопка в техучёте («Материалы»), карточка в приложении инсталлятора
биллинга; маршруты отвечают 403 (`FORBIDDEN` / `RECEIVE_BY_DOCUMENT_ONLY`). Получение — только приёмкой документа выдачи ДП (`/api/uto/accept`,
из биллинга — `/dalacom/v1/app/installers/:id/uto/accept`).

## Не затронуто

Обычное отключение (книга №15, `service_terminate` для ONT застройщика и абонента): ONT остаётся по адресу, линия — Welcome 1 Мбит/с. Срок демонтажа к нему не относится.
