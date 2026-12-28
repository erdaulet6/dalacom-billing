/**
 * Настраиваемые значения, которые пакет OSS/WFM помечает «предложение» (README пакета, «Пока предложение, надо согласовать»;
 * бриф OSS, разд. 5, 10, 11 и «Что происходит с записью»; бриф WFM, разд. 8; таблица правил, листы OSS и WFM).
 * Одно место для всех модулей: значения по умолчанию — из пакета, переопределяются переменными окружения.
 *
 * Читаются при каждом обращении (геттеры): проверка и демо могут поменять окружение без перезапуска.
 */

const num = (name: string, def: number, min = 0) => {
  const raw = process.env[name];
  if (raw == null || raw === '') return def;
  const v = Number(raw);
  return Number.isFinite(v) && v >= min ? v : def;
};

export const SETTINGS = {
  /* ── Автотест при подключении (бриф OSS, разд. 10; правило OSS 17) ── */
  /** Попыток активации и теста подряд — 3. */
  get testAttempts() { return Math.round(num('DALACOM_TEST_ATTEMPTS', 3, 1)); },
  /** Пауза между попытками — 2 минуты (предложение). */
  get testPauseMin() { return num('DALACOM_TEST_PAUSE_MIN', 2); },
  /**
   * Пауза между попытками в миллисекундах. Для показа её можно сжать: DALACOM_TEST_STEP_MS (демо, проверки).
   * Без переменной — значение пакета (2 мин).
   */
  get testPauseMs() { return process.env.DALACOM_TEST_STEP_MS ? num('DALACOM_TEST_STEP_MS', 0) : this.testPauseMin * 60_000; },
  /** Через сколько симулятор сети отвечает на активацию (демо-режим): не дольше паузы между попытками. */
  get simAnswerMs() { return Math.min(num('DALACOM_SIM_ANSWER_MS', 700), this.simPauseMs); },
  /** Демо: пауза между попытками, когда отвечает симулятор сети (не реальная сеть) — 1,5 с, ответ симулятора 0,7 с (по просьбе 14.12: демо-проверка быстрее).
   *  Реальная сеть и стенд ждут testPauseMs (2 мин). Переопределяет DALACOM_SIM_PAUSE_MS или общий DALACOM_TEST_STEP_MS. */
  get simPauseMs() { return process.env.DALACOM_TEST_STEP_MS ? this.testPauseMs : num('DALACOM_SIM_PAUSE_MS', 1500, 0); },
  /** Симулятор: первая проверка монтажа нарочно не проходит (показ диагностики, автотесты). По умолчанию — нет. */
  get simFirstFail() { return process.env.DALACOM_SIM_FIRST_FAIL === '1'; },
  /** Нет ответа системы дольше 10 минут (предложение) — исключение руководителю полевой службы и оператору. */
  get testAnswerMin() { return num('DALACOM_TEST_ANSWER_MIN', 10); },

  /* ── Бронь ресурсов (TMF716; правила OSS 7 и 8) ── */
  /** Ветка «ONT нет» (монтаж): reservationPeriod — 7 дней. Ветка «ONT есть» — на время выполнения заказа (без срока). */
  get reservationDaysInstall() { return num('DALACOM_RESERVATION_DAYS', 7, 0.0007); },
  /** Бронь времени визита (TMF646 Appointment initialized) от выбора времени в CRM до оформления заказа. ТЕХНИЧЕСКОЕ значение по умолчанию —
   *  30 минут; утверждённого правила нет (вопрос руководству). После срока время снова свободно, заказ назначается обычным автоназначением. */
  get slotHoldMin() { return num('DALACOM_SLOT_HOLD_MIN', 30, 1); },

  /* ── Автоназначение инсталлятора (бриф WFM, разд. 8.2; README пакета «Что изменилось 08.12» п. 1) ── */
  /** Веса баллов: сложная работа 50/30/20, обычная 60/40 (навык не учитывается). */
  get scoreWeights() {
    return {
      complex: { proximity: num('DALACOM_W_COMPLEX_PROXIMITY', 0.5), load: num('DALACOM_W_COMPLEX_LOAD', 0.3), skill: num('DALACOM_W_COMPLEX_SKILL', 0.2) },
      normal: { proximity: num('DALACOM_W_NORMAL_PROXIMITY', 0.6), load: num('DALACOM_W_NORMAL_LOAD', 0.4), skill: 0 },
    };
  },
  /** Шкала близости: 0 км = 100 баллов, от 30 км = 0. */
  get scoreMaxKm() { return num('DALACOM_SCORE_MAX_KM', 30, 1); },
  /** Нет отметки «Начать смену» через 15 минут — исключение «Не вышел на смену». */
  get noShowMin() { return num('DALACOM_NO_SHOW_MIN', 15); },
  /* ── WFM: остальные пороги брифа WFM («Расширения сверх стандарта», «Не выяснено»; правила WFM 8, 16, 25, 30, 39, 40) — предложение ── */
  /** Уровень навыка (evaluatedLevel): стажёр 0, инсталлятор 50, старший 100. */
  get skillLevelScore(): Record<string, number> { return { trainee: num('DALACOM_LEVEL_TRAINEE', 0), regular: num('DALACOM_LEVEL_REGULAR', 50), senior: num('DALACOM_LEVEL_SENIOR', 100) }; },
  /** Запас на дорогу между работами — 30 минут. */
  get travelMin() { return num('DALACOM_TRAVEL_MIN', 30); },
  /** График смен заведён не меньше чем на столько дней вперёд — система продлевает его сама. Дата биллинга может идти впереди реальной, поэтому с запасом. */
  get shiftHorizonDays() { return num('DALACOM_SHIFT_HORIZON_DAYS', 180); },
  /** Угроза срыва: не «в пути» за 30 минут до визита. */
  get enrouteBeforeMin() { return num('DALACOM_ENROUTE_BEFORE_MIN', 30); },
  /** «На месте» — не дальше 200 м от адреса, иначе пометка «вне адреса». */
  get geoZoneM() { return num('DALACOM_GEO_ZONE_M', 200, 1); },
  /** Перерасход: расход больше нормы вида работы более чем на 20 %. */
  get overusePct() { return num('DALACOM_OVERUSE_PCT', 20); },
  /** Минимальный остаток на руках — на 3 подключения; ниже — заявка на пополнение. */
  get minStockConnections() { return num('DALACOM_MIN_STOCK_CONNECTIONS', 3); },
  /** Повторная выдача исправного ONT после диагностики через мобильный склад инсталлятора (решение пользователя 14.12): штатный путь,
   *  только с электронным документом перемещения ДП (инсталлятор принимает его как обычную выдачу). DALACOM_ONT_DIRECT_REUSE=0 — только через склад. */
  get ontDirectReuse() { return num('DALACOM_ONT_DIRECT_REUSE', 1) === 1; },
  /** Срок отдельного демонтажа ONT DALACOM (наряд WS-DISMANTLE) — 3 календарных дня от создания наряда: ПРЕДВАРИТЕЛЬНО, решение 14.12.
   *  Обычное отключение (книга №15) не трогает ONT — срок к нему не относится. */
  get dismantleSlaDays() { return num('DALACOM_DISMANTLE_SLA_DAYS', 3, 0.0007); },

  /* ── Распределитель по зоне на день (заказчик, 12.12: «привязка инсталлятора к территории на конкретный день»; «предлагаю начать с таких настроек») ── */
  /** Приоритетный радиус поиска соседних заявок: многоэтажные дома (адрес с подъездом) — 300 м. */
  get zoneRadiusMkdM() { return num('DALACOM_ZONE_MKD_M', 300, 1); },
  /** Частный сектор — 700 м. */
  get zoneRadiusPrivateM() { return num('DALACOM_ZONE_PRIVATE_M', 700, 1); },
  /** Сельская местность — 2 км (режим rural). */
  get zoneRadiusRuralM() { return num('DALACOM_ZONE_RURAL_M', 2000, 1); },
  /** Режим зоны: building — по типу дома (МКД / частный сектор); rural — 2 км; village — небольшое село, всё село одна зона. */
  /** Соседство в теневом распределителе (решение руководства 13.12): «соседний дом» — до 300 м, «близко» — до 1 км по прямой.
   *  Значения по умолчанию; для каждого населённого пункта свои — таблица wfm_zone_radius (PUT /api/wfm/zone-radius). */
  get neighbourRadiusM() { return num('DALACOM_NEIGHBOUR_M', 300, 1); },
  get nearRadiusM() { return num('DALACOM_NEAR_M', 1000, 1); },
  get zoneMode(): 'building' | 'rural' | 'village' { const v = process.env.DALACOM_ZONE_MODE; return v === 'rural' || v === 'village' ? v : 'building'; },
  /** Накануне выезда, например в 20:00, — оптимизация всех маршрутов на завтра (ЧЧ:ММ, местное время). */
  /** Shadow Mode распределителя (ТЗ 13.12): оптимизация маршрутов только считает рекомендации руководителю, назначения не меняет.
   *  Выключение (DALACOM_DISPATCH_SHADOW=0) разрешает руководителю вручную применить рекомендации; автоматического применения нет. */
  get dispatchShadow() { return process.env.DALACOM_DISPATCH_SHADOW !== '0'; },
  get routesOptimizeAt() { const v = process.env.DALACOM_ROUTES_OPTIMIZE_AT ?? '20:00'; return /^\d{2}:\d{2}$/.test(v) ? v : '20:00'; },

  /** Группа для WFM (wfm.ts): срез тех же значений одним объектом. */
  get wfm() {
    const s = SETTINGS;
    return {
      weights: s.scoreWeights, maxKm: s.scoreMaxKm, noShowMin: s.noShowMin, levelScore: s.skillLevelScore,
      testAttempts: s.testAttempts, testPauseMin: s.testPauseMin, testAnswerMin: s.testAnswerMin,
      travelMin: s.travelMin, enrouteBeforeMin: s.enrouteBeforeMin, geoZoneM: s.geoZoneM, overusePct: s.overusePct, minStockConnections: s.minStockConnections,
    };
  },

  /* ── Аварии (бриф OSS, разд. 11): priority ServiceProblem — массовая 1, единичная 5 (стандарт задаёт только шкалу 1–10) ── */
  get problemPriorityMass() { return Math.round(num('DALACOM_PROBLEM_PRIORITY_MASS', 1, 1)); },
  get problemPrioritySingle() { return Math.round(num('DALACOM_PROBLEM_PRIORITY_SINGLE', 5, 1)); },
};

export type Settings = typeof SETTINGS;

/** Значения для показа (API, справка): что действует сейчас и что из них — «предложение» пакета. */
export function settingsView() {
  const s = SETTINGS;
  return {
    test_attempts: s.testAttempts, test_pause_min: s.testPauseMin, test_pause_ms: s.testPauseMs, test_answer_min: s.testAnswerMin,
    reservation_days_install: s.reservationDaysInstall, reservation_ont_in_flat: 'на время выполнения заказа',
    score_weights: s.scoreWeights, score_max_km: s.scoreMaxKm, no_show_min: s.noShowMin,
    problem_priority: { mass: s.problemPriorityMass, single: s.problemPrioritySingle },
    proposal: ['score_weights', 'score_max_km', 'no_show_min', 'test_pause_min', 'test_answer_min', 'reservation_days_install', 'problem_priority'],
  };
}
