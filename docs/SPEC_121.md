# Спецификация биллинга 1.2.1 — соответствие сборки

Источник: `Dalacom_billing_package_v1.2.1.zip` (01_spec_billing.md, 03_billing_blueprint_v2.xlsx, 07_test_run_report.md, 08_reference_model).
Приёмка: `tests/spec121.test.ts`. В нём 28 тест-кейсов, TC27b, сценарии A1–A8, инварианты 1–9 и проверка открытых вопросов. Цифры взяты из 07_test_run_report.md.
Каждый сценарий запускается на пустом биллинге: `POST /dalacom/v1/reset {empty:true, date}`. Тариф — тестовая цена пилота: 3 000 ₸ без НДС, 3 480 ₸ с НДС.

```
npm test                                   # все 155 тестов, из них 39 — приёмка 1.2.1
node --import tsx --test tests/spec121.test.ts
GET /dalacom/v1/spec                       # параметры спецификации, как они настроены
GET /dalacom/v1/spec/invariants            # проверка инвариантов 1–9 на текущих данных
```

## Параметры (§2) — настройки, не константы

| Параметр | Значение | Где | Статус |
|---|---|---|---|
| TARIFF_NET | 300000 тиын | тестовый тариф автотестов `s.tariff.spec` (tests/helpers.ts, создаётся через TMF620) | расчётные примеры спецификации; коммерческий пилот PO-PILOT-TEST — 356897 тиын = 4 140,01 ₸ (R4, `SPEC.tariffNetMinor`) |
| VAT_RATE | 0.16 | `SPEC.vatRate` | решено |
| POSTPAID_DUE_DAY | 10 | `SPEC.postpaidDueDay` | решено |
| POSTPAID_GRACE_DAYS | 15 | env `POSTPAID_GRACE_DAYS` | **OPEN №26** — параметр |
| PREPAID_RECHECK_TIME | 23:59 | `SPEC.prepaidRecheckTime` | D-03 |
| MODE_ORDER_MAX_RETRIES | 5 | `SPEC.modeOrderMaxRetries` = `OSS.maxAttempts` | D-01 |
| MODE_RECHECK_TIME | 00:00 | `SPEC.modeRecheckTime` | решено 07.12 |
| REMINDER_DAYS_BEFORE | 3 | `SPEC.reminderDaysBefore` | решено |
| PRORATION_BASE | net, half-up, НДС сверху | `billing.ts chargeSegments` | D-02 |
| OUTAGE_THRESHOLD_HOURS | — | `SPEC.outageThresholdHours = null` | **OPEN №19** — TMF656 только в лог |
| REFUND_UNUSED_DAYS | false | env `REFUND_UNUSED_DAYS` | **OPEN D-09** — флаг |
| PAYMENT_RELINK / PAYMENT_REVERSAL | false | env, `reconcile.ts assertFlag` → 409 `FEATURE_DISABLED_D05` | **OPEN D-05** — фича-флаги |

## Правила → код → тесты

| Правило спецификации | Код | Тесты |
|---|---|---|
| §5 Ежедневные задачи 00:00 и 23:59 (UTC+5). Идут по дням с закреплённым бизнес-временем. Сеть отвечает в 00:03 | `domain/jobs.ts` (`runDailyJobs`, `job0000`, `job2359`) | все сценарии |
| §6.1 Расчётный день аванса: хранится 31, в коротком месяце — последний день | `cycle.ts nextAnchored` | TC01, TC02 |
| §6.2 Списание: не хватает в 00:00 → ждём до 23:59, режим не меняется. Платёж днём списывается сразу, расчётный день прежний | `cycle.ts prepaidMidnight`, `prepaidRecheck`, `afterTopup` | TC06, TC23, инвариант 9 |
| §6.3 Возврат FULL: месяц вперёд, новый расчётный день = день оплаты. «Не хватает X ₸» | `cycle.ts afterTopup` | TC05, TC08, A1, A5 |
| §6.4 Постоплата: счёт 1-го числа, срок до 10-го, пропорция от суммы без НДС. Счёт на 0 ₸ не выставляется (D-11) | `billing.ts billPostpaid`, `chargeSegments` | TC03, TC04, TC20, TC26 |
| §6.5 Минимальный доступ: срок + GRACE. Возврат — когда нет просроченных счетов (D-08) | `access.ts postpaidDunning`, `postpaidReturn` | TC07, TC09, TC13, TC28, A4 |
| §4 Режим `accessMode` через TMF622 modify. Меняется только по TMF637 ProductAttributeValueChangeEvent. Один заказ на ЛС, остальные в очереди | `access.ts requestMode`, `onModeConfirmed`, `dequeue` | TC21, инвариант 7 |
| D-01 Серия из 5 попыток → FAILED. Режим не меняется, открывается «Требует внимания». Ночная перепроверка запускает новую серию | `access.ts onModeSeriesFailed`, `jobs.ts` шаг 5 | TC25, A2, A3 |
| §6.6 / D-07 Повтор channel + correlatorId → 409 `DUPLICATE_PAYMENT`, запись в сверку и «Требует внимания» | `payments.ts claimPaymentKey` | TC24, инвариант 8 |
| D-10 Неопознанный платёж: в учёте `paid_at`, режим и расчётный день — от `linked_at` | `hooks.ts queueUnidentified`, `assignUnidentified` | TC11, A6 |
| §6.7 Раскладка выручки аванса по дням | `cycle.ts prepaidRevenue` | TC18, инвариант 5 |
| §6.9 Расторжение: постоплата — финальный счёт; аванс — возврат остатка (TMF676 Refund), ЛС закрыт | `lifecycle.ts terminateAccount` | TC15, A8 |
| D-04 Смена тарифа аванса | `cycle.ts prepaidTariffChange` | TC10 |
| D-06 Смена модели расчётов только при нулевом долге. Постоплата → аванс — через оплату. Неоплаченная заявка снимается 1-го | `lifecycle.ts` | TC27, TC27b |
| Признак долга по ИИН (TMF666) | `lifecycle.ts debtByIin`, `GET /debt-by-iin/:iin` | TC15 |
| Ручных корректировок нет. Закрытый период не меняется | нет операций; `period_close` | TC16, TC17 |
| Платёж в 23:59 по UTC+5 относится к этому дню | `payments.ts paidAtOf` | TC19 |
| TMF656 ServiceProblem — только лог | `lifecycle.ts logServiceProblem` | открытые вопросы |
| §8 Инварианты 1–9; инвариант 6 защищён триггерами БД | `domain/invariants.ts`, `migrations/010_spec_121.sql` | «инварианты 1–9» |

## Что изменилось относительно blueprint v2 (старые тесты обновлены)

- **Аванс.** Нехватка денег больше не ограничивает доступ сразу. Режим меняется в 23:59, дни минимального доступа считаются со следующего дня.
- **Решение и факт.** Режим ЛС меняется только после подтверждения. Пока заказ в работе, режим прежний, а в `modeOrder` виден заказ.
- **Счета постоплаты.** Их выставляет задача 00:00 1-го числа. Ручной запуск цикла возвращает `already_billed`.
- **Пропорция.** Считается от суммы без НДС, НДС добавляется сверху. Пример: подключение 17.01 к тарифу 5 172,41 ₸ без НДС даёт 2 903,22 ₸ (раньше было 2 903,23 ₸).
- **Повтор банковского платежа с тем же correlatorId.** Теперь это 409 и запись в сверку. Повтор того же вызова с `Idempotency-Key` по-прежнему возвращает исходный платёж; так работает MCP-агент.
- **Сторно платежа.** Доступно только за флагом `PAYMENT_REVERSAL`. Минимальный доступ после сторно назначает задача 00:00.
- **Частичная оплата.** Если просроченный остаток не погашен, минимальный доступ сохраняется.

## Не автоматизировано в этой сборке

- 75 сценариев из `04_Dalacom_billing_test_report.xlsx`, лист «Сценарии», не перенесены в автотесты по одному. Их правила покрыты тест-кейсами и сценариями A1–A8 из таблицы выше.
- TC22 (сеть и реальный ONT) проверяется только на стороне биллинга. Сам стык — интеграционный.
- TC17: способ исправления ошибок в закрытом периоде — открытый вопрос №25. Проверено только, что закрытый период изменить нельзя.
