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
  get simAnswerMs() { return Math.min(num('DALACOM_SIM_ANSWER_MS', 2500), this.testPauseMs); },
  /** Нет ответа системы дольше 10 минут (предложение) — исключение руководителю полевой службы и оператору. */
  get testAnswerMin() { return num('DALACOM_TEST_ANSWER_MIN', 10); },

  /* ── Бронь ресурсов (TMF716; правила OSS 7 и 8) ── */
  /** Ветка «ONT нет» (монтаж): reservationPeriod — 7 дней. Ветка «ONT есть» — на время выполнения заказа (без срока). */
  get reservationDaysInstall() { return num('DALACOM_RESERVATION_DAYS', 7, 0.0007); },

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
  /** Угроза срыва: не «в пути» за 30 минут до визита. */
  get enrouteBeforeMin() { return num('DALACOM_ENROUTE_BEFORE_MIN', 30); },
  /** «На месте» — не дальше 200 м от адреса, иначе пометка «вне адреса». */
  get geoZoneM() { return num('DALACOM_GEO_ZONE_M', 200, 1); },
  /** Перерасход: расход больше нормы вида работы более чем на 20 %. */
  get overusePct() { return num('DALACOM_OVERUSE_PCT', 20); },
  /** Минимальный остаток на руках — на 3 подключения; ниже — заявка на пополнение. */
  get minStockConnections() { return num('DALACOM_MIN_STOCK_CONNECTIONS', 3); },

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
