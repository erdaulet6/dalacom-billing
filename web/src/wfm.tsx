/**
 * Наряды (WFM, TMF697 / TMF713 / TMF646).
 *   Инсталлятор — «Мой день»: текущий наряд, этапы (принял → в пути → на месте → работа), чек-лист закрытия
 *   (скан ONT, фото до/после, материалы, подтверждение абонента SMS-кодом). «Выполнено» доступно, только когда собрано всё.
 *   Руководитель полевой службы — доска: цифры дня, исключения с предложением системы, полосы бригады по часам.
 *   Остальные видят доску и карточки без кнопок.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, MAT_PIC, Pic3d } from './icons.tsx';
import { canDo, type User } from './handbook.tsx';
import { toHash, type Route, type Snap } from './useLive.ts';
import type { Lang } from './i18n.ts';

const D = {
  ru: {
    title_my: 'Мой день', title_board: 'Наряды', sub_my: 'Ваши наряды на сегодня. Закрыть наряд можно, когда собраны все данные.',
    sub_board: 'Доска руководителя полевой службы: назначение автоматическое, вы разбираете только исключения.',
    now: 'Сейчас', next: 'Следующий', later: 'Ещё сегодня', upcoming: 'Ближайшие дни', none_today: 'На сегодня нарядов нет.', all_done: 'Все наряды на сегодня закрыты. Новые появятся здесь сами, как только система их назначит.',
    plan_t: 'Распределитель · теневой режим', plan_hint: 'Наряд получает лучший по баллам инсталлятор; при равных баллах — тот, у кого в этот день уже есть работа рядом (многоэтажки — {r1} м, частный сектор — {r2} м). Накануне в {t} система считает рекомендации по маршрутам на завтра — назначения сама не меняет. Подтверждённые визиты не трогаются. Расстояния — по прямой, это оценка, а не пробег.',
    plan_today: 'Сегодня', plan_tomorrow: 'Завтра', plan_counts: 'предварительно {p} · закреплено {f}', plan_none: 'Оптимизации маршрутов ещё не было.',
    opt_btn: 'Рассчитать рекомендации на завтра', smart_t: 'Умный распределитель (тень, {n} дн.)', smart_sum: 'совпал с действующим назначением в {a} из {t}', smart_none: 'решений пока нет', smart_diff: '{ref} · {tm} · назначен {act}, тень — {sh}', rel_same_entrance: 'тот же подъезд', rel_same_house: 'тот же дом', rel_neighbour: 'соседний дом', rel_same_complex: 'тот же ЖК', rel_within_near: 'до 1 км', smart_cmp: 'Сравнение с базовым WFM №16 ({n} реш.): средний крюк назначенного {a} м, рекомендованного {b} м — по прямой, оценка', rel_same_street: 'та же улица', rel_same_settlement: 'тот же посёлок', rel_none: 'рядом работ нет', detour: 'крюк {m} м по прямой', prop_t: 'Рекомендовано передать', plan_shadow_sum: 'Теневой расчёт на {d}: по прямой сейчас {a} км, по рекомендации {b} км (оценка, не пробег). Назначения не менялись.', prop_none: 'Передавать некого — маршруты уже оптимальны.', firm_btn: 'Закрепить наряды на сегодня', plan_state: 'Назначение', firm_l: 'Закреплено', prelim_l: 'Предварительно',
    materials: 'Материалы на руках', onts: 'ONT на руках', to_return: 'Сдать на склад', low: 'мало', min: 'норма', none: 'нет',
    stats_today: 'Нарядов сегодня', stats_work: 'В работе', stats_na: 'Не назначено', stats_risk: 'Угроза срыва', stats_done: 'Выполнено',
    exceptions: 'Исключения', no_exc: 'Исключений нет: всё назначено и идёт по плану.', crew: 'Инсталляторы сегодня', all: 'Все наряды',
    auto_hint: 'Назначение автоматическое; здесь — только то, что система не решила сама',
    reassign: 'Переназначить', assign_manual: 'Назначить вручную', tomorrow: 'Перенести на завтра', back_auto: 'Вернуть в автоназначение',
    instead: 'вместо {n}', free_at: 'свободен в {t}', km: '{k} км', skill_l: 'навык «{s}», {l}', load_h: 'загрузка за день {h} ч', ont_hand: 'ONT на руках',
    sh_start: 'Начать смену', sh_started: 'Смена начата в {t}', sh_wont: 'Не выйду', sh_cant: 'Не могу продолжить', sh_none: 'Сегодня смены нет',
    sh_wait: 'Заявка «Не выйду» у руководителя: {r}', sh_off: 'Вы сняты с линии: {r}', sh_hint: 'Нажмите в начале смены — без отметки через 15 минут руководитель увидит «Не вышел на смену».',
    sys_wait: 'После «Монтаж готов» система проверит услугу', sys_checking: 'Система проверяет услугу', attempt: 'попытка {n} из 3', sys_ok: 'Услуга работает — система подтвердила',
    sys_fail: 'Услуга не работает: 3 попытки не прошли', sys_cant: 'Ждёт сети: {r}', mount_ready: 'Монтаж готов — проверить услугу',
    mount_hint: 'Сканы уйдут в OSS, система включит услугу и проверит её. Не уходите до подтверждения.', dont_leave: 'Не уходите: «Выполнено» станет доступно после подтверждения системы',
    diag_what: 'Что нарушено', diag_why: 'Вероятная причина', diag_check: 'Что проверить', norm: 'норма', fixed_retry: 'Исправил — повторить тест', cant_fix: 'Не могу исправить',
    can_leave: 'теперь можно уходить', cant_fix_ph: 'Например: на ветке авария, BNG не применил профиль',
    k_no_answer: 'Нет ответа системы', no_answer_t: 'Проверка услуги идёт дольше 10 минут — проверьте с оператором центра управления',
    no_show: 'Не вышел на смену', absent_today: 'Отсутствуют', wont_come: 'Не выйду', shift_from: 'смена с {t}', no_mark: 'Нет отметки «Начать смену» {m} мин.',
    ahead: 'Впереди работ: {n}', if_confirm: 'Если подтвердить', will_reassign: 'система переназначит работы: {n}; время визитов сохранится, если кто-то свободен',
    confirm_ns: 'Подтвердить невыход', late: 'Опаздывает', req_confirm: 'Подтвердить', req_reject: 'Отклонить',
    reassigned: 'Переназначения сегодня', visit_moved: 'визит перенесён', kept: 'время то же', add_abs: 'Внести отсутствие', off_line: 'Снять с линии',
    abs_type: 'Тип', abs_from: 'С', abs_to: 'По', score: 'балл {s}', free: 'свободен', need_skill: 'нужный навык', load_p: 'загрузка {p}%',
    s_no_start: 'Нет «Начать смену» · смена с {t}', s_moved: 'работы переданы', abs_t: { vacation: 'Отпуск', sick: 'Больничный', training: 'Обучение' } as Record<string, string>,
    sk: { ftth_install: 'Подключение FTTH', ftth_repair: 'Ремонт FTTH', fiber_splice: 'Сварка волокна', survey: 'Обследование' } as Record<string, string>,
    lvl: { trainee: 'стажёр', regular: 'специалист', senior: 'старший' } as Record<string, string>,
    nobody: 'Нет свободного инсталлятора с навыком «{s}»', busy: 'занят', until: 'до {d}', wait_crm: 'Новое время визита согласует CRM с абонентом',
    s_onsite: 'На месте', s_enroute: 'В пути', s_free: 'Свободен до {t}', s_off: 'Не в смене', s_free_all: 'Свободен',
    lg: { install: 'Монтаж', repair: 'Ремонт', outage: 'Авария', replace: 'Замена', survey: 'Обследование' } as Record<string, string>,
    k_not_assigned: 'Не назначено', k_held: 'Отложен', k_failed: 'Не выполнен', k_risk: 'Угроза срыва', k_off_zone: 'Отметка вне адреса', k_overuse: 'Перерасход материалов',
    proposal: 'Система предлагает', assign: 'Назначить', manual: 'Вручную', hold: 'Отложить', auto: 'Автоназначение', no_free: 'Свободных с нужным навыком нет',
    absent: { vacation: 'отпуск', sick: 'больничный', training: 'обучение', no_show: 'невыход', off_line: 'снят с линии', business_trip: 'в командировке', day_off: 'выходной' } as Record<string, string>, load: 'загрузка', at_now: 'сейчас',
    st: { accepted: 'Принял', enroute: 'В пути', onsite: 'На месте', started: 'Работа', finished: 'Закрыт' } as Record<string, string>,
    go_accept: 'Принять наряд', go_enroute: 'Выехал — в пути', go_onsite: 'Я на месте', go_start: 'Начать работу',
    complete: 'Выполнено', left: 'Осталось: {n}', no_client: 'Абонента нет', fail: 'Не выполнено', need_info: 'Нужна информация',
    pickup: 'Сначала получите ONT на складе под этот заказ — кладовщик выдаст его на вас.',
    checklist: 'Чек-лист закрытия', scan_ph: 'Отсканируйте QR или введите вручную', save: 'Сохранить', take: 'Сфотографировать', retake: 'Ещё фото',
    note_ph: 'Что найдено: ОРК, свободный порт, особенности', reason: 'Причина',
    reason_ph: 'Например: нет доступа в подъезд', send: 'Отправить', cancel: 'Отмена', close: 'Закрыть', open: 'Открыть',
    visit: 'Визит', order: 'Заказ', address: 'Адрес', customer: 'Абонент', port: 'Порт', ont: 'ONT', assignee: 'Исполнитель', method_auto: 'авто', method_manual: 'вручную',
    tmf: 'TMF697 WorkOrder', back: 'Ко всем нарядам', apt: 'кв.', planned: 'норматив', min_u: 'мин', geo_far: 'вне адреса: {m} м', geo_ok: '{m} м до адреса',
    state_reason: 'Причина', jeo: 'Угроза срыва', pick_inst: 'Инсталлятор', time: 'Время', who: 'Записывается от вашего имени', read_only: 'Просмотр: менять может руководитель полевой службы.',
    issue_mat: 'Выдать материалы', issued: 'Выдано', qty: 'Количество',
    mat_title: 'Материалы', on_hands: 'На руках', low_stock: 'Ниже минимума — заявка на склад создана', get_stock: 'Получить на складе (скан)',
    get_stock_how: 'Подойдите к складу: кладовщик сканирует QR на ONT и выдаёт его на вас под заказ, расходники — по количеству. Выдача сразу появится здесь.',
    nothing_to_pick: 'Под ваши наряды получать ничего не нужно.',
    recv: 'Получил на складе', recv_how: 'Отсканируйте QR на упаковке материала (или введите код) и укажите, сколько получили. Остаток на руках увеличится сразу.',
    ret: 'Сдать на склад', ret_how: 'Отсканируйте каждый сдаваемый материал и укажите, сколько у вас фактически. Если не совпадёт с учётом — руководитель полевой службы увидит расхождение.',
    code: 'Код материала', add_line: 'Добавить', to_send: 'К отправке', recv_go: 'Записать получение', ret_go: 'Сдать',
    ont_by_uto: 'ONT под заказ выдаёт склад УТО со сканом серийного номера — он сразу появится в «ONT на руках».',
    repl: 'Заявки на пополнение', repl_item: '{m}: на руках {q} {u}, минимум {min} {u} (на {n} подключения)', low_req: 'заявка {id}',
    k_reconcile: 'Расхождение при сдаче', resolve: 'Разобрано', jeo_auto: 'Система: {t}', crm_told: 'CRM уведомлена',
    sched: 'График смен', sched_hint: 'Смены и отсутствия на неделю. Новое отсутствие сразу переназначает работы.', day_off: 'выходной',
    catalog: 'Каталог работ и нормы', c_work: 'Вид работы', c_visit: 'Визит', c_norm: 'Норматив', c_skill: 'Навык', c_sla: 'Срок', c_close: 'Обязательно при закрытии',
    c_mat: 'Норма материалов', c_complex: 'сложная', yes: 'да', no: 'нет', h_u: 'ч', abs_kind: 'Тип отсутствия',
  },
  kk: {
    title_my: 'Менің күнім', title_board: 'Нарядтар', sub_my: 'Бүгінгі нарядтарыңыз. Барлық дерек жиналғанда ғана жабуға болады.',
    sub_board: 'Далалық қызмет басшысының тақтасы: тағайындау автоматты, сіз тек ерекшеліктерді шешесіз.',
    now: 'Қазір', next: 'Келесі', later: 'Бүгін тағы', upcoming: 'Жақын күндер', none_today: 'Бүгінге наряд жоқ.', all_done: 'Бүгінгі нарядтардың бәрі жабылды. Жаңалары жүйе тағайындағанда осында өзі шығады.',
    plan_t: 'Бөлгіш · көлеңкелі режим', plan_hint: 'Нарядты ұпайы ең жоғары инсталлятор алады; ұпайлары тең болса — сол күні жанында жұмысы бар инсталлятор (көпқабатты үйлер — {r1} м, жеке сектор — {r2} м). Алдыңғы күні {t}-де жүйе ертеңгі маршруттар бойынша ұсыныстар есептейді — тағайындауды өзі өзгертпейді. Расталған келулерге тиіспейді. Қашықтық — түзу сызықпен, бұл жүріс емес, бағалау.',
    plan_today: 'Бүгін', plan_tomorrow: 'Ертең', plan_counts: 'алдын ала {p} · бекітілген {f}', plan_none: 'Маршруттар әлі оңтайландырылған жоқ.',
    opt_btn: 'Ертеңге ұсыныстарды есептеу', smart_t: 'Ақылды бөлгіш (көлеңке, {n} күн)', smart_sum: 'қолданыстағы тағайындаумен {t} рет ішінде {a} рет сәйкес келді', smart_none: 'әзірге шешім жоқ', smart_diff: '{ref} · {tm} · тағайындалған {act}, көлеңке — {sh}', rel_same_entrance: 'сол кіреберіс', rel_same_house: 'сол үй', rel_neighbour: 'көрші үй', rel_same_complex: 'сол тұрғын кешен', rel_within_near: '1 км дейін', smart_cmp: 'WFM №16 базалық алгоритмімен салыстыру ({n} шешім): тағайындалғанның орташа айналмасы {a} м, ұсынылғанның {b} м — түзу сызықпен, бағалау', rel_same_street: 'сол көше', rel_same_settlement: 'сол ауыл', rel_none: 'жақын жұмыс жоқ', detour: 'түзу сызықпен {m} м айналма', prop_t: 'Беру ұсынылады', plan_shadow_sum: '{d} көлеңкелі есеп: түзу сызықпен қазір {a} км, ұсыныс бойынша {b} км (бағалау, жүріс емес). Тағайындаулар өзгерген жоқ.', prop_none: 'Беретін ешкім жоқ — маршруттар оңтайлы.', firm_btn: 'Бүгінгі нарядтарды бекіту', plan_state: 'Тағайындау', firm_l: 'Бекітілген', prelim_l: 'Алдын ала',
    materials: 'Қолдағы материалдар', onts: 'Қолдағы ONT', to_return: 'Қоймаға тапсыру', low: 'аз', min: 'норма', none: 'жоқ',
    stats_today: 'Бүгінгі нарядтар', stats_work: 'Жұмыста', stats_na: 'Тағайындалмаған', stats_risk: 'Бұзылу қаупі', stats_done: 'Орындалды',
    exceptions: 'Ерекшеліктер', no_exc: 'Ерекшелік жоқ: бәрі тағайындалған, жоспар бойынша.', crew: 'Бүгінгі инсталляторлар', all: 'Барлық нарядтар',
    auto_hint: 'Тағайындау автоматты; мұнда — тек жүйе өзі шешпегені',
    reassign: 'Қайта тағайындау', assign_manual: 'Қолмен тағайындау', tomorrow: 'Ертеңге ауыстыру', back_auto: 'Автотағайындауға қайтару',
    instead: '{n} орнына', free_at: '{t} бос', km: '{k} км', skill_l: '«{s}» дағдысы, {l}', load_h: 'күндік жүктеме {h} сағ', ont_hand: 'ONT қолында',
    sh_start: 'Ауысымды бастау', sh_started: 'Ауысым {t} басталды', sh_wont: 'Шықпаймын', sh_cant: 'Жалғастыра алмаймын', sh_none: 'Бүгін ауысым жоқ',
    sh_wait: '«Шықпаймын» өтінімі басшыда: {r}', sh_off: 'Сіз желіден шығарылдыңыз: {r}', sh_hint: 'Ауысым басында басыңыз — 15 минут белгі болмаса, басшы «Ауысымға шықпады» көреді.',
    sys_wait: '«Монтаж дайын» кейін жүйе қызметті тексереді', sys_checking: 'Жүйе қызметті тексеруде', attempt: '{n}/3 әрекет', sys_ok: 'Қызмет жұмыс істейді — жүйе растады',
    sys_fail: 'Қызмет жұмыс істемейді: 3 әрекет өтпеді', sys_cant: 'Желіні күтуде: {r}', mount_ready: 'Монтаж дайын — қызметті тексеру',
    mount_hint: 'Сканерлер OSS-ке кетеді, жүйе қызметті қосып, тексереді. Растағанға дейін кетпеңіз.', dont_leave: 'Кетпеңіз: «Орындалды» жүйе растағаннан кейін қолжетімді болады',
    diag_what: 'Не бұзылды', diag_why: 'Ықтимал себеп', diag_check: 'Нені тексеру керек', norm: 'норма', fixed_retry: 'Түзеттім — тестті қайталау', cant_fix: 'Түзете алмаймын',
    can_leave: 'енді кетуге болады', cant_fix_ph: 'Мысалы: тармақта апат, BNG профильді қолданбады',
    k_no_answer: 'Жүйеден жауап жоқ', no_answer_t: 'Қызметті тексеру 10 минуттан асты — басқару орталығының операторымен тексеріңіз',
    no_show: 'Ауысымға шықпады', absent_today: 'Жоқ', wont_come: 'Шықпаймын', shift_from: 'ауысым {t}-тен', no_mark: '«Ауысымды бастау» белгісі {m} мин жоқ.',
    ahead: 'Алда жұмыс: {n}', if_confirm: 'Растасаңыз', will_reassign: 'жүйе {n} жұмысты қайта тағайындайды; бос адам болса, келу уақыты сақталады',
    confirm_ns: 'Шықпағанын растау', late: 'Кешігіп жатыр', req_confirm: 'Растау', req_reject: 'Қабылдамау',
    reassigned: 'Бүгінгі қайта тағайындаулар', visit_moved: 'келу ауыстырылды', kept: 'уақыты сол', add_abs: 'Келмеуді енгізу', off_line: 'Желіден шығару',
    abs_type: 'Түрі', abs_from: 'Бастап', abs_to: 'Дейін', score: 'балл {s}', free: 'бос', need_skill: 'дағдысы бар', load_p: 'жүктемесі {p}%',
    s_no_start: '«Ауысымды бастау» жоқ · ауысым {t}-тен', s_moved: 'жұмыстар берілді', abs_t: { vacation: 'Демалыс', sick: 'Ауруханада', training: 'Оқу' } as Record<string, string>,
    sk: { ftth_install: 'FTTH қосу', ftth_repair: 'FTTH жөндеу', fiber_splice: 'Талшықты дәнекерлеу', survey: 'Мекенжайды зерттеу' } as Record<string, string>,
    lvl: { trainee: 'тағылымдамашы', regular: 'маман', senior: 'аға маман' } as Record<string, string>,
    nobody: '«{s}» дағдысы бар бос инсталлятор жоқ', busy: 'бос емес', until: '{d} дейін', wait_crm: 'Келудің жаңа уақытын CRM абонентпен келіседі',
    s_onsite: 'Орнында', s_enroute: 'Жолда', s_free: '{t} дейін бос', s_off: 'Ауысымда емес', s_free_all: 'Бос',
    lg: { install: 'Монтаж', repair: 'Жөндеу', outage: 'Апат', replace: 'Ауыстыру', survey: 'Зерттеу' } as Record<string, string>,
    k_not_assigned: 'Тағайындалмаған', k_held: 'Кейінге қалдырылды', k_failed: 'Орындалмады', k_risk: 'Бұзылу қаупі', k_off_zone: 'Мекенжайдан тыс белгі', k_overuse: 'Материал артық жұмсалды',
    proposal: 'Жүйе ұсынады', assign: 'Тағайындау', manual: 'Қолмен', hold: 'Кейінге қалдыру', auto: 'Автотағайындау', no_free: 'Қажетті дағдысы бар бос маман жоқ',
    absent: { vacation: 'демалыс', sick: 'ауырып жатыр', training: 'оқу', no_show: 'шықпады', off_line: 'желіден шығарылды', business_trip: 'іссапарда', day_off: 'демалыс күні' } as Record<string, string>, load: 'жүктеме', at_now: 'қазір',
    st: { accepted: 'Қабылдады', enroute: 'Жолда', onsite: 'Орнында', started: 'Жұмыс', finished: 'Жабық' } as Record<string, string>,
    go_accept: 'Нарядты қабылдау', go_enroute: 'Шықтым — жолда', go_onsite: 'Мен орнындамын', go_start: 'Жұмысты бастау',
    complete: 'Орындалды', left: 'Қалды: {n}', no_client: 'Абонент жоқ', fail: 'Орындалмады', need_info: 'Ақпарат керек',
    pickup: 'Алдымен осы тапсырысқа ONT-ты қоймадан алыңыз — қоймашы сізге береді.',
    checklist: 'Жабу тізімі', scan_ph: 'QR-ды сканерлеңіз немесе қолмен енгізіңіз', save: 'Сақтау', take: 'Суретке түсіру', retake: 'Тағы сурет',
    note_ph: 'Не табылды: ОРК, бос порт, ерекшеліктер', reason: 'Себеп',
    reason_ph: 'Мысалы: подъезге кіру мүмкін емес', send: 'Жіберу', cancel: 'Бас тарту', close: 'Жабу', open: 'Ашу',
    visit: 'Бару', order: 'Тапсырыс', address: 'Мекенжай', customer: 'Абонент', port: 'Порт', ont: 'ONT', assignee: 'Орындаушы', method_auto: 'авто', method_manual: 'қолмен',
    tmf: 'TMF697 WorkOrder', back: 'Барлық нарядтарға', apt: 'пәт.', planned: 'норматив', min_u: 'мин', geo_far: 'мекенжайдан тыс: {m} м', geo_ok: 'мекенжайға дейін {m} м',
    state_reason: 'Себеп', jeo: 'Бұзылу қаупі', pick_inst: 'Инсталлятор', time: 'Уақыт', who: 'Сіздің атыңыздан жазылады', read_only: 'Қарау: өзгертуді далалық қызмет басшысы жасайды.',
    issue_mat: 'Материал беру', issued: 'Берілді', qty: 'Саны',
    mat_title: 'Материалдар', on_hands: 'Қолда', low_stock: 'Минимумнан төмен — қоймаға өтінім жасалды', get_stock: 'Қоймадан алу (сканерлеу)',
    get_stock_how: 'Қоймаға барыңыз: қоймашы ONT-тағы QR-ды сканерлеп, тапсырысқа сізге береді, шығын материалдары — саны бойынша. Беру осында бірден шығады.',
    nothing_to_pick: 'Нарядтарыңызға ештеңе алу керек емес.',
    recv: 'Қоймадан алдым', recv_how: 'Материал қаптамасындағы QR-ды сканерлеңіз (немесе кодын енгізіңіз) және қанша алғаныңызды көрсетіңіз. Қолдағы қалдық бірден артады.',
    ret: 'Қоймаға тапсыру', ret_how: 'Тапсыратын әр материалды сканерлеп, нақты қаншасы бар екенін көрсетіңіз. Есеппен сәйкес келмесе — далалық қызмет басшысы айырмашылықты көреді.',
    code: 'Материал коды', add_line: 'Қосу', to_send: 'Жіберуге', recv_go: 'Алғанын жазу', ret_go: 'Тапсыру',
    ont_by_uto: 'Тапсырысқа ONT-ты УТО қоймасы сериялық нөмірін сканерлеп береді — ол бірден «Қолдағы ONT» тізімінде шығады.',
    repl: 'Толықтыру өтінімдері', repl_item: '{m}: қолда {q} {u}, минимум {min} {u} ({n} қосылымға)', low_req: '{id} өтінімі',
    k_reconcile: 'Тапсыру кезіндегі айырмашылық', resolve: 'Шешілді', jeo_auto: 'Жүйе: {t}', crm_told: 'CRM хабардар етілді',
    sched: 'Ауысым кестесі', sched_hint: 'Аптаға арналған ауысымдар мен келмеулер. Жаңа келмеу жұмыстарды бірден қайта тағайындайды.', day_off: 'демалыс',
    catalog: 'Жұмыстар каталогы және нормалар', c_work: 'Жұмыс түрі', c_visit: 'Бару', c_norm: 'Норматив', c_skill: 'Дағды', c_sla: 'Мерзім', c_close: 'Жабу үшін міндетті',
    c_mat: 'Материал нормасы', c_complex: 'күрделі', yes: 'иә', no: 'жоқ', h_u: 'сағ', abs_kind: 'Келмеу түрі',
  },
};
type Dict = typeof D.ru;
const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—');
const dm = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }) : '');
const addrShort = (s?: string | null) => String(s ?? '').replace(/^Демо-ауыл,\s*/, '');
const STATE_TONE: Record<string, string> = { acknowledged: 'info', pending: 'warn', held: 'warn', inProgress: 'ok', completed: 'mute', cancelled: 'mute', failed: 'bad', rejected: 'bad', partial: 'warn' };
const STATE_KK: Record<string, string> = { acknowledged: 'Қабылданды', rejected: 'Қабылданбады', pending: 'Күтуде', held: 'Кейінге қалдырылды', inProgress: 'Жұмыста',
  cancelled: 'Бас тартылды', completed: 'Орындалды', failed: 'Орындалмады', partial: 'Ішінара' };
const stateLabel = (lang: Lang, v: { state: string; state_label: string }) => (lang === 'kk' ? STATE_KK[v.state] ?? v.state_label : v.state_label);
const CLOSE_KK: Record<string, string> = { service_ok: 'Жүйе растады: қызмет жұмыс істейді', scan_ont: 'ONT сериялық нөмірі', photo_before: 'Жұмысқа дейінгі сурет', photo_after: 'Жұмыстан кейінгі сурет',
  customer_sms: 'Абонент монтажды SMS-кодпен растады', materials: 'Материалдарды есептен шығару', geo: 'Мекенжайда «орнындамын» белгісі', note: 'Не табылды (ОРК және бос порт)', dismantle: 'Шешілген ONT жиынтығы мен күйі' };
const MAT_KK: Record<string, string> = { 'MAT-DROP': 'Дроп-кабель', 'MAT-CONN': 'SC/APC коннекторы', 'MAT-ROSETTE': 'Оптикалық розетка', 'MAT-PATCH': 'SC/APC патч-корд 1 м', 'MAT-CLAMP': 'Анкерлік қысқыш' };

/* ── Данные ── */
export function useJson<T>(url: string | null, dep: unknown): [T | null, string, () => void] {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!url) return;
    let off = false;
    fetch(url).then((r) => r.json()).then((j) => { if (off) return; if (j.ok === false) setErr(j.error?.message ?? 'Ошибка'); else { setErr(''); setData(j); } }).catch(() => !off && setErr('Нет связи с сервером.'));
    return () => { off = true; };
  }, [url, dep, n]);
  return [data, err, useCallback(() => setN((x) => x + 1), [])];
}
export async function post(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ ok: false, error: { message: `Ошибка ${r.status}` } }));
  if (!r.ok || j.ok === false) throw new Error(j.error?.message ?? `Ошибка ${r.status}`);
  return j;
}

/* ═══════════════ Раздел ═══════════════ */
/** Экраны WFM пакета: 8 «Мой день» и «Материалы» (инсталлятор), 9 «Наряды» (руководитель полевой службы), карточка наряда. */
export function WorkPage({ lang, snap, user, id, go, header, mode }: { lang: Lang; snap: Snap; user: User; id?: string; go: (r: Route) => void;
  header: (title: string, sub: ReactNode, right?: ReactNode) => ReactNode; mode: 'work' | 'myday' | 'materials' | 'board' }) {
  const d = D[lang];
  if (mode === 'work' && id) return <WoPage lang={lang} snap={snap} id={id} go={go} header={header} backTo={user.role_id === 'installer' ? 'myday' : 'board'} />;
  // Администратор смотрит «Мой день» и «Материалы» за инсталлятора INST-01
  const inst = user.role_id === 'installer' ? '' : '?installer=INST-01';
  if (mode === 'myday') return <MyDay lang={lang} snap={snap} go={go} q={inst} head={header(d.title_my, <span>{d.sub_my}</span>)} />;
  if (mode === 'materials') return <MaterialsPage lang={lang} snap={snap} q={inst} header={header} />;
  return <Board lang={lang} snap={snap} go={go} head={header(d.title_board, <span>{d.sub_board}</span>)} />;
}

/* ═══════════════ Материалы (экран 8 пакета) ═══════════════ */
function MaterialsPage({ lang, snap, q, header }: { lang: Lang; snap: Snap; q: string; header: (t: string, s: ReactNode, r?: ReactNode) => ReactNode }) {
  const d = D[lang];
  const [data, err, reload] = useJson<any>(`/api/wfm/my${q}`, snap.version);
  const [mode, setMode] = useState<null | 'receive' | 'return'>(null);
  const head = header(d.mat_title, <span>{d.on_hands}{data ? ` · ${data.installer.name}` : ''}</span>);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const m = data.materials;
  const low = m.items.filter((i: any) => i.low);
  const waiting = data.today.concat(data.upcoming).filter((v: any) => v.characteristic?.needs_pickup && ['acknowledged', 'inProgress', 'pending', 'held'].includes(v.state));
  const inst = q ? data.installer.id : undefined;
  return (
    <>
      {head}
      <div className="wf-matpage">
        <PersonalStock lang={lang} installerId={data.installer.id} version={snap.version} m={m} />
        {low.length > 0 && (
          <section className="a-card" data-testid="wfm-replenish">
            <h3 className="a-h3">{d.repl} <span className="a-count">{low.length}</span></h3>
            <ul className="wf-list">{low.map((i: any) => <li key={i.id} className="wf-row wf-row--flat">
              <span className="wf-row__m"><b>{fmt(d.repl_item, { m: lang === 'kk' ? MAT_KK[i.id] ?? i.name : i.name, q: i.qty, u: i.unit, min: i.min_on_hand, n: m.min_connections ?? 3 })}</b>
                {i.request && <small>{fmt(d.low_req, { id: i.request })}</small>}</span><span className="w-tag w-tag--warn">{d.low}</span></li>)}</ul>
          </section>
        )}
        <div className="wf-actions__sec">
          {/* 14.12 (решение 4): «Получил на складе» без документа склада убран — получение только приёмкой документа ДП в «Мой склад» */}
          <button type="button" className="a-btn a-btn--ghost" aria-expanded={mode === 'return'} onClick={() => setMode((x) => (x === 'return' ? null : 'return'))} data-act="mat_return">{d.ret}</button>
        </div>
        {mode && <ScanMaterials key={mode} lang={lang} mode={mode} installer={inst} onDone={reload} />}
        {waiting.length > 0 && (
          <section className="a-card">
            <h3 className="a-h3">{d.get_stock}</h3>
            <p className="w-muted">{d.ont_by_uto}</p>
            <ul className="wf-list">{waiting.map((v: any) => <li key={v.id} className="wf-row wf-row--flat"><span className="wf-row__t">{hm(v.assignment?.start)}</span>
              <span className="wf-row__m"><b>{v.order_id} · {v.id}</b><small>{addrShort(v.address?.name)}{v.apartment ? `, ${d.apt} ${v.apartment}` : ''}</small></span><span className="w-tag w-tag--warn">ONT</span></li>)}</ul>
          </section>
        )}
        <p className="wf-tmf">ONT — Resource (TMF639) с relatedParty «держатель»; расходники — запас с количеством (расширение)</p>
      </div>
    </>
  );
}

/** Скан материалов на складе: получение (правило 37) или сдача со сверкой (правило 41). */
function ScanMaterials({ lang, mode, installer, onDone }: { lang: Lang; mode: 'receive' | 'return'; installer?: string; onDone: () => void }) {
  const d = D[lang];
  const [code, setCode] = useState('');
  const [qty, setQty] = useState('');
  const [lines, setLines] = useState<Array<{ code: string; qty: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const add = () => {
    const c = code.trim(); const n = Number(qty);
    if (!c || !Number.isFinite(n) || n < 0) return;
    setLines((l) => [...l, { code: c, qty: n }]); setCode(''); setQty('');
  };
  const send = async () => {
    setBusy(true); setMsg(null);
    try { const j = await post(`/api/wfm/materials/${mode}`, { items: lines, ...(installer ? { installer_id: installer } : {}) }); setMsg({ ok: true, text: j.message }); setLines([]); onDone(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  const name = (c: string) => { const id = c.toUpperCase().replace(/^DALACOM:MAT:/, ''); return (lang === 'kk' ? MAT_KK[id] : MAT_RU[id]) ?? id; };
  return (
    <section className="a-card" data-testid={`wfm-mat-${mode}`}>
      <h3 className="a-h3">{mode === 'receive' ? d.recv : d.ret}</h3>
      <p className="w-muted">{mode === 'receive' ? d.recv_how : d.ret_how}</p>
      <form className="wf-in" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="DALACOM:MAT:MAT-DROP" aria-label={d.code} name="code" autoComplete="off" autoCapitalize="characters" spellCheck={false} list="wf-mat-codes" />
        <input value={qty} onChange={(e) => setQty(e.target.value)} type="number" inputMode="decimal" min={0} step="any" placeholder={d.qty} aria-label={d.qty} name="qty" />
        <button type="submit" className="a-btn a-btn--ghost a-btn--sm" disabled={!code.trim() || qty === ''}>{d.add_line}</button>
        <datalist id="wf-mat-codes">{Object.keys(MAT_RU).map((k) => <option key={k} value={k}>{MAT_RU[k]}</option>)}</datalist>
      </form>
      {lines.length > 0 && <ul className="wf-list">{lines.map((l, i) => <li key={i} className="wf-row wf-row--flat"><span className="wf-row__m"><b>{name(l.code)}</b><small className="w-mono">{l.code}</small></span><b>{l.qty}</b></li>)}</ul>}
      <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!lines.length || busy} onClick={send}>{busy ? '…' : mode === 'receive' ? d.recv_go : d.ret_go}</button>
      {msg && <p className={msg.ok ? 'wf-msg' : 'u-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </section>
  );
}

/* ═══════════════ Мой день ═══════════════ */
function MyDay({ lang, snap, go, head, q }: { lang: Lang; snap: Snap; go: (r: Route) => void; head: ReactNode; q: string }) {
  const d = D[lang];
  const [data, err, reload] = useJson<any>(`/api/wfm/my${q}`, snap.version);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const active = data.today.filter((v: any) => ['acknowledged', 'inProgress', 'held', 'pending'].includes(v.state));
  const cur = active.find((v: any) => v.state === 'inProgress') ?? active.find((v: any) => v.state === 'acknowledged');
  const rest = data.today.filter((v: any) => v !== cur);
  return (
    <>
      {head}
      <div className="wf-my wf-my--one">
        <div className="wf-my__main">
          <ShiftBar lang={lang} sh={data.shift} onChange={reload} />
          {cur ? <WoWork lang={lang} v={cur} onChange={reload} label={cur.state === 'inProgress' ? d.now : d.next} />
            : <section className="a-card"><p className="w-muted">{data.today.some((v: any) => v.state === 'completed') ? d.all_done : d.none_today}</p></section>}
          {rest.length > 0 && (
            <section className="a-card">
              <h3 className="a-h3">{d.later}</h3>
              <ul className="wf-list">{rest.map((v: any) => <WoRow key={v.id} lang={lang} v={v} go={go} />)}</ul>
            </section>
          )}
          {data.upcoming.length > 0 && (
            <section className="a-card">
              <h3 className="a-h3">{d.upcoming}</h3>
              <ul className="wf-list">{data.upcoming.map((v: any) => <WoRow key={v.id} lang={lang} v={v} go={go} withDate />)}</ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

/** Смена инсталлятора: «Начать смену» (с геоотметкой), «Не выйду», «Не могу продолжить» (бриф 14, кнопки инсталлятора). */
function ShiftBar({ lang, sh, onChange }: { lang: Lang; sh: any; onChange: () => void }) {
  const d = D[lang];
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<null | 'wont_come' | 'cant_continue'>(null);
  const [absType, setAbsType] = useState('sick');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!sh || !canDo('wfm_execute')) return null;
  const send = async (body: any) => {
    setBusy(true); setMsg(null);
    try { const j = await post('/api/wfm/my/shift', body); setMsg({ ok: true, text: j.message }); onChange(); } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  const start = () => {
    setBusy(true);
    if (!navigator.geolocation) { send({ action: 'start' }); return; }
    navigator.geolocation.getCurrentPosition((p) => send({ action: 'start', lat: p.coords.latitude, lon: p.coords.longitude }), () => send({ action: 'start' }), { timeout: 6000, maximumAge: 60000 });
  };
  const pending = sh.request?.state === 'pending';
  return (
    <section className="a-card wf-shiftbar" data-testid="wfm-shift">
      <div className="wf-shiftbar__m">
        <b>{sh.off ? fmt(d.sh_off, { r: d.absent[sh.off.type] ?? sh.off.type }) : sh.started ? fmt(d.sh_started, { t: hm(sh.started) }) : sh.start ? `${d.shift_from.replace('{t}', hm(sh.start))}` : d.sh_none}</b>
        {pending && <small>{fmt(d.sh_wait, { r: `${sh.request.type ? `${d.abs_t[sh.request.type] ?? sh.request.type}: ` : ''}${sh.request.reason}` })}</small>}
        {!sh.started && !sh.off && sh.start && <small>{d.sh_hint}</small>}
      </div>
      {!sh.off && sh.start && (
        <div className="wf-shiftbar__a">
          {!sh.started && <button type="button" className="a-btn a-btn--primary" disabled={busy} onClick={start} data-act="shift_start">{d.sh_start}</button>}
          {!sh.started && !pending && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('wont_come')}>{d.sh_wont}</button>}
          {sh.started && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('cant_continue')}>{d.sh_cant}</button>}
        </div>
      )}
      {msg && <p className={msg.ok ? 'wf-msg' : 'u-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
      {dlg && <ReasonDialog lang={lang} title={dlg === 'wont_come' ? d.sh_wont : d.sh_cant} onClose={() => setDlg(null)}
        onSubmit={async (reason) => { await send(dlg === 'wont_come' ? { action: dlg, reason, type: absType } : { action: dlg, reason }); setDlg(null); }}>
        {dlg === 'wont_come' && <label className="u-field"><span>{d.abs_kind}</span>
          <select value={absType} onChange={(e) => setAbsType(e.target.value)} name="type">{['sick', 'vacation', 'training'].map((k) => <option key={k} value={k}>{d.abs_t[k]}</option>)}</select></label>}
      </ReasonDialog>}
    </section>
  );
}

/** Проверка услуги после «Монтаж готов»: попытки, диагностика, «Исправил — повторить тест» / «Не могу исправить» (бриф 14, «Подтверждение системы перед уходом»). */
function ServiceCheck({ lang, v, mine, busy, act, ready, onCantFix }: { lang: Lang; v: any; mine: boolean; busy: string; act: (b: any, key?: string) => Promise<void>; ready: boolean; onCantFix: () => void }) {
  const d = D[lang];
  const c = v.characteristic.service_check;
  const ok = v.characteristic.service_ok;
  if (ok) return <div className="wf-sys is-ok" role="status"><Icon name="check" /><div><b>{d.sys_ok}</b><small>{ok.measures ? `${ok.measures} · ` : ''}{d.can_leave}</small></div></div>;
  if (!c) return mine && ready ? (
    <div className="wf-sys-go">
      <button type="button" className="a-btn a-btn--primary wf-big" disabled={!!busy} onClick={() => act({ action: 'install_ready' })} data-act="install_ready"><Icon name="check" />{busy === 'install_ready' ? '…' : d.mount_ready}</button>
      <small>{d.mount_hint}</small>
    </div>) : null;
  if (c.state === 'checking') return (
    <div className="wf-sys is-checking" role="status" aria-live="polite"><Icon name="info" /><div><b>{d.sys_checking} · {fmt(d.attempt, { n: c.attempt })}</b><small>{d.dont_leave}</small><i className="wf-prog" aria-hidden="true" /></div></div>);
  if (c.state === 'cant_fix') return <div className="wf-sys is-warn"><Icon name="alert" /><div><b>{fmt(d.sys_cant, { r: c.reason ?? '' })}</b></div></div>;
  const g = c.diagnosis ?? {};
  return (
    <div className="wf-sys is-fail" data-testid="wfm-diagnosis">
      <span className="w-tag w-tag--bad">{d.sys_fail}</span>
      <dl className="wf-facts wf-facts--col">
        <div><dt>{d.diag_what}</dt><dd><b className="a-bad">{g.metric}{g.value && g.value !== g.metric ? `: ${g.value}` : ''}</b>{g.norm && g.norm !== '—' ? <small> · {d.norm} {g.norm}</small> : null}</dd></div>
        <div><dt>{d.diag_why}</dt><dd>{g.cause}</dd></div>
        <div><dt>{d.diag_check}</dt><dd>{g.check}</dd></div>
      </dl>
      {mine && (
        <div className="wf-actions__sec">
          {!g.network && <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!!busy} onClick={() => act({ action: 'retest' })} data-act="retest">{busy === 'retest' ? '…' : d.fixed_retry}</button>}
          <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={onCantFix}>{d.cant_fix}</button>
        </div>
      )}
    </div>
  );
}

function WoRow({ lang, v, go, withDate }: { lang: Lang; v: any; go: (r: Route) => void; withDate?: boolean }) {
  const d = D[lang];
  return (
    <li>
      <a className="wf-row" href={toHash({ page: 'work', id: v.id })} onClick={(e) => { e.preventDefault(); go({ page: 'work', id: v.id }); }}>
        <span className="wf-row__t">{withDate && <small>{dm(v.assignment?.start ?? v.requested_start_date)}</small>}{hm(v.assignment?.start ?? v.requested_start_date)}</span>
        <span className="wf-row__m"><b>{v.category}</b><small>{addrShort(v.address?.name)}{v.apartment ? `, ${d.apt} ${v.apartment}` : ''} · {v.id}</small></span>
        <span className={`w-tag w-tag--${STATE_TONE[v.state]}`}>{stateLabel(lang, v)}</span>
      </a>
    </li>
  );
}

function Materials({ lang, m }: { lang: Lang; m: any }) {
  const d = D[lang];
  return (
    <section className="a-card wf-mat">
      <h3 className="a-h3">{d.materials}</h3>
      <ul>
        {m.items.map((i: any) => (
          <li key={i.id} className={i.low ? 'is-low' : ''}>
            <span className="wf-mat__pic"><Pic3d name={MAT_PIC[i.id] ?? 'box'} size={32} /></span>
            <span>{lang === 'kk' ? MAT_KK[i.id] ?? i.name : i.name}</span>
            <b>{i.qty} {i.unit}</b>
            {i.low && <span className="w-tag w-tag--warn" title={`${d.min}: ${i.min_on_hand} ${i.unit}`}>{d.low}</span>}
          </li>
        ))}
      </ul>
      <h4 className="a-h4">{d.onts}</h4>
      {m.onts.length ? <ul>{m.onts.map((o: any) => <li key={o.serial}><span className="wf-mat__pic"><Pic3d name="ont" size={32} /></span><a href={toHash({ page: 'equipment', id: o.serial })} className="w-mono">{o.serial}</a><small>{o.order_id}</small></li>)}</ul> : <p className="w-muted">{d.none}</p>}
      {m.to_return.length > 0 && <>
        <h4 className="a-h4">{d.to_return}</h4>
        <ul>{m.to_return.map((o: any) => <li key={o.serial}><span className="wf-mat__pic"><Pic3d name="ont" size={32} /></span><a href={toHash({ page: 'equipment', id: o.serial })} className="w-mono">{o.serial}</a><small>{o.order_id}</small></li>)}</ul>
      </>}
    </section>
  );
}

/* ── Карточка наряда в работе: этапы, чек-лист, закрытие ── */
const STAGES = ['accepted', 'enroute', 'onsite', 'started', 'finished'] as const;
function WoWork({ lang, v, onChange, label }: { lang: Lang; v: any; onChange: () => void; label?: string }) {
  const d = D[lang];
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dlg, setDlg] = useState<null | 'no_client' | 'fail' | 'need_info' | 'cant_fix'>(null);
  // Пока система проверяет услугу — обновлять наряд (попытки приходят событиями OSS)
  const checking = v.characteristic.service_check?.state === 'checking';
  useEffect(() => { if (!checking) return; const t = setInterval(onChange, 1500); return () => clearInterval(t); }, [checking, onChange]);
  const st = v.characteristic.stages ?? {};
  const mine = canDo('wfm_execute');
  const open = ['acknowledged', 'inProgress'].includes(v.state);
  const act = async (body: any, key = body.action) => {
    setBusy(key); setMsg(null);
    try { const j = await post(`/api/wfm/wo/${v.id}/act`, body); setMsg({ ok: j.ok !== false, text: j.message }); onChange(); }   // ok:false — исключение записано (напр. серийный не совпал)
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const geoAct = (action: string) => {
    setBusy(action);
    if (!navigator.geolocation) { act({ action }); return; }
    navigator.geolocation.getCurrentPosition((p) => act({ action, lat: p.coords.latitude, lon: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }),
      () => act({ action }), { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 });
  };
  // назначение автоматическое: «Принять» и «На месте» не нужны — «Выехал», затем «Начать работу» (с геоотметкой у адреса)
  const nextStage = !st.enroute && !st.onsite ? 'enroute' : !st.started ? 'start' : null;
  const missing = v.required.filter((r: any) => !r.done);
  const needsSys = v.required.some((r: any) => r.key === 'service_ok');
  const readyForSys = needsSys && missing.every((r: any) => r.key === 'service_ok');
  const pickup = v.characteristic.needs_pickup && !v.characteristic.scans_sent && !(v.ont && (v.ont.status === 'installed' || (v.ont.status === 'issued' && v.ont.installer_id === v.assignment?.installer_id)));

  return (
    <section className={`a-card wf-cur ${v.jeopardy ? 'is-risk' : ''}`} data-wo={v.id}>
      <div className="wf-cur__top">
        <span className="wf-cur__time">{label && <small>{label}</small>}{hm(v.appointment?.start ?? v.assignment?.start)}<i>–{hm(v.appointment?.end ?? v.assignment?.end)}</i></span>
        <div className="wf-cur__ttl">
          <h3>{v.category}</h3>
          <p>{addrShort(v.address?.name)}{v.apartment ? `, ${d.apt} ${v.apartment}` : ''}</p>
        </div>
        <span className={`w-tag w-tag--big w-tag--${STATE_TONE[v.state]}`}>{stateLabel(lang, v)}</span>
      </div>
      {v.jeopardy && <p className="a-alert a-alert--bad wf-alert"><Icon name="alert" />{d.jeo}: {v.jeopardy.text}</p>}
      <dl className="wf-facts">
        <div><dt>{d.customer}</dt><dd>{v.customer ?? '—'}{v.contact && <> · <a href={`tel:${v.contact.replace(/\s/g, '')}`}>{v.contact}</a></>}</dd></div>
        {v.port && <div><dt>{d.port}</dt><dd className="w-mono">{v.port.box} · {String(v.port.number).padStart(2, '0')}</dd></div>}
        {v.order_id && <div><dt>{d.order}</dt><dd><a href={toHash({ page: 'orders', id: v.order_id })}>{v.order_id}</a></dd></div>}
        <div><dt>{d.ont}</dt><dd>{v.ont ? <a className="w-mono" href={toHash({ page: 'equipment', id: v.ont.serial })}>{v.ont.serial}</a> : '—'}</dd></div>
      </dl>
      {pickup && open && <p className="a-note wf-pickup"><Icon name="ont" />{d.pickup}</p>}

      <ol className="wf-stages" aria-label="Этапы">
        {STAGES.map((k) => {
          const m = st[k];
          return (
            <li key={k} className={m ? 'is-done' : ''}>
              <i aria-hidden="true">{m ? <Icon name="check" /> : null}</i>
              <span>{d.st[k]}</span>
              <small>{m ? hm(m.at) : ''}{k === 'onsite' && m?.distance_m != null ? ` · ${fmt(m.in_zone ? d.geo_ok : d.geo_far, { m: m.distance_m })}` : ''}</small>
            </li>
          );
        })}
      </ol>

      {mine && open && nextStage && (
        <button type="button" className="a-btn a-btn--primary wf-big" disabled={!!busy || (nextStage === 'enroute' && pickup)}
          onClick={() => geoAct(nextStage)} data-act={nextStage}>
          {busy === nextStage ? '…' : d[`go_${nextStage}` as keyof Dict] as string}
        </button>
      )}

      {(st.started || !mine || !open) && (
        <div className="wf-check">
          <h4 className="a-h4">{d.checklist} <span className="a-count">{v.required.length - missing.length}/{v.required.length}</span></h4>
          <ul>
            {v.required.map((r: any) => (
              <li key={r.key} className={r.done ? 'is-done' : ''} data-item={r.key}>
                <i aria-hidden="true">{r.done ? <Icon name="check" /> : null}</i>
                <div>
                  <b>{lang === 'kk' ? CLOSE_KK[r.key] ?? r.label : r.label}</b>
                  <CheckValue v={v} k={r.key} lang={lang} />
                  {r.key === 'service_ok' && !r.done && <small>{v.characteristic.service_check ? '' : d.sys_wait}</small>}
                  {mine && open && st.started && !r.done && r.key !== 'geo' && r.key !== 'service_ok' && <CheckInput k={r.key} v={v} lang={lang} busy={busy} act={act} />}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {needsSys && (st.started || v.characteristic.service_check) && <ServiceCheck lang={lang} v={v} mine={mine && open} busy={busy} act={act} ready={readyForSys} onCantFix={() => setDlg('cant_fix')} />}

      {msg && <p className={msg.ok ? 'wf-msg' : 'u-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}

      {mine && ['acknowledged', 'inProgress', 'held'].includes(v.state) && (
        <div className="wf-actions">
          {st.started && (
            <button type="button" className="a-btn a-btn--primary wf-big" disabled={!!missing.length || !!busy} onClick={() => act({ action: 'complete' })} data-act="complete">
              <Icon name="check" />{busy === 'complete' ? '…' : missing.length ? fmt(d.left, { n: missing.length }) : d.complete}
            </button>
          )}
          <div className="wf-actions__sec">
            {st.enroute && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('no_client')}>{d.no_client}</button>}
            {st.accepted && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('need_info')}>{d.need_info}</button>}
            {st.onsite && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('fail')}>{d.fail}</button>}
          </div>
        </div>
      )}
      {dlg && <ReasonDialog lang={lang} title={d[dlg] as string} onClose={() => setDlg(null)} onSubmit={async (reason) => { await act({ action: dlg, reason }); setDlg(null); }} />}
    </section>
  );
}

function CheckValue({ v, k, lang }: { v: any; k: string; lang: Lang }) {
  const c = v.characteristic;
  if (k === 'geo') { const m = c.stages?.onsite; return m ? <small>{hm(m.at)}{m.distance_m != null ? ` · ${fmt(m.in_zone ? D[lang].geo_ok : D[lang].geo_far, { m: m.distance_m })}` : ''}</small> : null; }
  if (k === 'scan_ont') return c[k] ? <small className="w-mono">{c[k].value}</small> : null;
  // подтверждение абонента: только факт и время — код нигде не показывается (14.12)
  if (k === 'customer_sms') return c.customer_sms ? <small>{hm(c.customer_sms.at)} · SMS</small> : null;
  if (k === 'photo_before' || k === 'photo_after') return c[k]?.length ? <span className="wf-thumbs">{c[k].map((p: any, i: number) => <img key={i} src={p.url} alt="" loading="lazy" />)}</span> : null;
  if (k === 'materials') return c.materials ? <small>{Object.entries(c.materials.items).map(([m, q]) => `${lang === 'kk' ? MAT_KK[m] ?? m : NAME_RU[m] ?? m} ${q}`).join(', ')}
    {c.materials.overuse?.length ? <b className="a-warn"> · {D[lang].k_overuse.toLowerCase()}</b> : null}</small> : null;
  if (k === 'note') return c.note ? <small>{c.note.text}</small> : null;
  if (k === 'dismantle') return c.dismantle ? <small>{c.dismantle.kit_label} · {c.dismantle.condition_label}{c.exceptions?.length ? <b className="a-warn"> · {c.exceptions.map((x: any) => x.label).join(', ')}</b> : null}</small> : null;
  return null;
}
const MAT_RU: Record<string, string> = { 'MAT-DROP': 'Дроп-кабель', 'MAT-CONN': 'Коннектор SC/APC', 'MAT-ROSETTE': 'Оптическая розетка', 'MAT-PATCH': 'Патч-корд SC/APC 1 м', 'MAT-CLAMP': 'Анкерный зажим' };
const NAME_RU: Record<string, string> = { 'MAT-DROP': 'дроп, м', 'MAT-CONN': 'коннекторы', 'MAT-ROSETTE': 'розетка', 'MAT-PATCH': 'патч-корд', 'MAT-CLAMP': 'зажимы' };

function CheckInput({ k, v, lang, busy, act }: { k: string; v: any; lang: Lang; busy: string; act: (b: any, key?: string) => Promise<void> }) {
  const d = D[lang];
  const [val, setVal] = useState('');
  const [mat, setMat] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(v.spec.norm as Record<string, number>).map(([m, q]) => [m, String(q)])));
  if (k === 'scan_ont') {
    return (
      <form className="wf-in" onSubmit={(e) => { e.preventDefault(); if (val.trim()) act({ action: k, value: val.trim() }); }}>
        <input value={val} onChange={(e) => setVal(e.target.value)} placeholder="DALACOM:ONT:…" aria-label={d.scan_ph}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} name={k} />
        <button type="submit" className="a-btn a-btn--ghost a-btn--sm" disabled={!val.trim() || busy === k}>{busy === k ? '…' : d.save}</button>
      </form>
    );
  }
  if (k === 'photo_before' || k === 'photo_after') return <PhotoInput v={v} k={k} lang={lang} busy={busy === k} act={act} />;
  if (k === 'dismantle') return <DismantleInput lang={lang} busy={busy === 'dismantle_check'} act={act} />;
  if (k === 'note') {
    return (
      <form className="wf-in wf-in--col" onSubmit={(e) => { e.preventDefault(); if (val.trim()) act({ action: 'note', value: val.trim() }); }}>
        <textarea rows={3} value={val} onChange={(e) => setVal(e.target.value)} placeholder={d.note_ph} name="note" />
        <button type="submit" className="a-btn a-btn--ghost a-btn--sm" disabled={!val.trim() || busy === 'note'}>{d.save}</button>
      </form>
    );
  }
  if (k === 'materials') {
    return (
      <form className="wf-in wf-in--col" onSubmit={(e) => { e.preventDefault(); act({ action: 'materials', items: Object.fromEntries(Object.entries(mat).map(([m, q]) => [m, Number(q)])) }); }}>
        <div className="wf-matin">
          {Object.keys(mat).map((m) => (
            <label key={m}><span>{lang === 'kk' ? MAT_KK[m] ?? m : NAME_RU[m] ?? m}</span>
              <input type="number" inputMode="decimal" min={0} step="any" value={mat[m]} onChange={(e) => setMat((p) => ({ ...p, [m]: e.target.value }))} name={m} /></label>
          ))}
        </div>
        <button type="submit" className="a-btn a-btn--ghost a-btn--sm" disabled={busy === 'materials'}>{d.save}</button>
      </form>
    );
  }
  return null;
}

/** Фото с камеры телефона: сжимается до 1600 px JPEG и уходит в наряд. */
function PhotoInput({ v, k, lang, busy, act }: { v: any; k: string; lang: Lang; busy: boolean; act: (b: any, key?: string) => Promise<void> }) {
  const d = D[lang];
  const ref = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState('');
  const onFile = async (f?: File) => {
    if (!f) return;
    setErr('');
    try {
      const img = await createImageBitmap(f);
      const s = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      const up = await post('/api/wfm/upload', { work_order: v.id, kind: k, data: c.toDataURL('image/jpeg', 0.82) });
      await act({ action: k, url: up.url }, k);
    } catch (e: any) { setErr(e.message ?? 'Ошибка'); }
    if (ref.current) ref.current.value = '';
  };
  return (
    <div className="wf-in">
      <input ref={ref} type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} id={`ph-${k}`} name={k} />
      <label htmlFor={`ph-${k}`} className="a-btn a-btn--ghost a-btn--sm" aria-disabled={busy}>{busy ? '…' : d.take}</label>
      {err && <span className="u-err">{err}</span>}
    </div>
  );
}

export function ReasonDialog({ lang, title, onClose, onSubmit, children }: { lang: Lang; title: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> | void; children?: ReactNode }) {
  const d = D[lang];
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return createPortal(
    <div className="u-dlg" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="u-dlg__box" role="dialog" aria-modal="true" aria-labelledby="wf-dlg-t">
        <header className="u-dlg__head"><h2 id="wf-dlg-t">{title}</h2><button type="button" className="u-dlg__x" onClick={onClose} aria-label={d.cancel}><Icon name="close" /></button></header>
        <form className="u-form" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSubmit(val.trim()); setBusy(false); }}>
          {children}
          <label className="u-field"><span>{d.reason}</span><textarea ref={ref} rows={3} value={val} onChange={(e) => setVal(e.target.value)} placeholder={d.reason_ph} name="reason" required /></label>
          <p className="u-who"><Icon name="lock" />{d.who}</p>
          <footer className="u-dlg__foot">
            <button type="button" className="a-btn a-btn--ghost" onClick={onClose}>{d.cancel}</button>
            <button type="submit" className="a-btn a-btn--primary" disabled={busy || !val.trim()}>{busy ? '…' : d.send}</button>
          </footer>
        </form>
      </div>
    </div>, document.body);
}

/* ═══════════════ Доска руководителя полевой службы ═══════════════ */
function Board({ lang, snap, go, head }: { lang: Lang; snap: Snap; go: (r: Route) => void; head: ReactNode }) {
  const d = D[lang];
  const [data, err, reload] = useJson<any>('/api/wfm/board', snap.version);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [manual, setManual] = useState<any>(null);
  const [hold, setHold] = useState<any>(null);
  const [absence, setAbsence] = useState<any>(null);
  const [offLine, setOffLine] = useState<any>(null);
  const lead = canDo('wfm_dispatch');
  const crew = async (id: string, body: any) => {
    setMsg(null);
    try { const j = await post(`/api/wfm/crew/${id}`, body); setMsg({ ok: true, text: j.message }); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
  };
  const planAct = async (k: 'optimize' | 'firm') => {
    setMsg(null);
    try { const j = await post(`/api/wfm/routes/${k}`, {}); setMsg({ ok: true, text: j.message }); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
  };
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const run = async (id: string, body: any) => {
    setMsg(null);
    try { const j = await post(`/api/wfm/wo/${id}/lead`, body); setMsg({ ok: true, text: j.message }); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
  };
  const s = data.stats;
  const KIND_OF: Record<string, string> = { 'WS-INSTALL-ONT': 'install', 'WS-MOVE': 'install', 'WS-REPAIR': 'repair', 'WS-OUTAGE': 'outage', 'WS-PLANNED': 'outage', 'WS-REPLACE-ONT': 'replace', 'WS-SURVEY': 'survey' };
  const KIND_TONE: Record<string, string> = { no_answer: 'warn', not_assigned: 'warn', held: 'warn', failed: 'bad', risk: 'bad', off_zone: 'warn', overuse: 'warn' };
  // Шкала дня: с 8 до 20 или шире, если смены шире
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const H = 3_600_000;
  const shiftHours = data.crew.flatMap((c: any) => c.shifts.filter((x: any) => x.type === 'shift').flatMap((x: any) => [(Date.parse(x.start_at) - day0.getTime()) / H, (Date.parse(x.end_at) - day0.getTime()) / H]));
  const h0 = Math.max(0, Math.floor(Math.min(8, ...shiftHours))), h1 = Math.min(24, Math.ceil(Math.max(20, ...shiftHours)));
  const pct = (iso: string) => Math.max(0, Math.min(100, (((Date.parse(iso) - day0.getTime()) / H - h0) / (h1 - h0)) * 100));
  const nowPct = pct(new Date().toISOString());

  return (
    <>
      {head}
      <div className="wf-stats" role="list">
        {[['stats_today', s.today, ''], ['stats_work', s.in_work, 'ok'], ['stats_na', s.not_assigned, s.not_assigned ? 'warn' : ''], ['stats_risk', s.risk, s.risk ? 'bad' : ''],
          ['no_show', s.no_show, s.no_show ? 'bad' : ''], ['absent_today', s.absent, ''], ['stats_done', s.done_today, '']]
          .map(([k, n, tone]) => <div key={k as string} role="listitem" className={`wf-stat ${tone ? `is-${tone}` : ''}`}><b>{n as number}</b><span>{d[k as keyof Dict] as string}</span></div>)}
      </div>
      {msg && <p className={msg.ok ? 'wf-msg' : 'u-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}

      {data.plan && <section className="a-card wf-plan" data-testid="wfm-plan">
        <h3 className="a-h3">{d.plan_t}</h3>
        <p className="wf-hint">{fmt(d.plan_hint, { r1: data.plan.radius.mkd_m, r2: data.plan.radius.private_m, t: data.plan.optimize_at })}</p>
        <div className="wf-plan__days">{([['plan_today', data.plan.today], ['plan_tomorrow', data.plan.tomorrow]] as const).map(([k, x]: any) =>
          <div key={k} className="wf-plan__day"><b>{d[k as keyof Dict] as string}</b><span>{fmt(d.plan_counts, { p: x.pre ?? 0, f: x.firm ?? 0 })}</span></div>)}</div>
        {data.plan.last ? <p className="wf-plan__last"><Icon name="route" />{data.plan.last.shadow && data.plan.last.day
          ? fmt(d.plan_shadow_sum, { d: `${String(data.plan.last.day).slice(8, 10)}.${String(data.plan.last.day).slice(5, 7)}`, a: String(data.plan.last.before_km).replace('.', ','), b: String(data.plan.last.after_km).replace('.', ',') })
          : data.plan.last.summary}</p> : <p className="w-muted">{d.plan_none}</p>}
        {data.plan.last?.shadow && <div className="wf-plan__props" data-testid="wfm-proposals"><b>{d.prop_t}</b>{(data.plan.last.moved ?? []).length
          ? <ul>{(data.plan.last.moved as any[]).slice(0, 6).map((m) => <li key={m.wo}>{m.wo} · {new Date(m.start).toLocaleTimeString(lang === 'kk' ? 'kk-KZ' : 'ru-RU', { hour: '2-digit', minute: '2-digit' })} · {m.from_name} → {m.to_name}</li>)}</ul>
          : <span className="w-muted">{d.prop_none}</span>}</div>}
        {data.plan.smart && <div className="wf-plan__props" data-testid="wfm-smart"><b>{fmt(d.smart_t, { n: data.plan.smart.days })}</b>
          <span className={data.plan.smart.total ? '' : 'w-muted'}>{data.plan.smart.total ? fmt(d.smart_sum, { a: data.plan.smart.agree, t: data.plan.smart.total }) : d.smart_none}</span>
          {(data.plan.smart.diff ?? []).length > 0 && <ul>{(data.plan.smart.diff as any[]).map((x) => <li key={x.ref + x.start}>{fmt(d.smart_diff, { ref: x.ref, tm: new Date(x.start).toLocaleString(lang === 'kk' ? 'kk-KZ' : 'ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }), act: x.actual ?? '—', sh: x.shadow ?? '—' })}
            {x.rel ? ` (${d[('rel_' + x.rel) as keyof Dict] as string}${x.detour_m != null ? ', ' + fmt(d.detour, { m: x.detour_m }) : ''})` : ''}</li>)}</ul>}
          {data.plan.smart.compare?.decisions > 0 && <span className="w-muted" data-testid="wfm-smart-compare">{fmt(d.smart_cmp, { n: data.plan.smart.compare.decisions, a: data.plan.smart.compare.avg_detour_actual_m, b: data.plan.smart.compare.avg_detour_shadow_m })}</span>}</div>}
        {lead && <div className="wf-actions__sec"><button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => planAct('optimize')} data-act="routes_optimize">{d.opt_btn}</button>
          <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => planAct('firm')} data-act="routes_firm">{d.firm_btn}</button></div>}
      </section>}

      <section className="a-card" data-testid="wfm-exceptions">
        <h3 className="a-h3">{d.exceptions} <span className="a-count">{data.exceptions.length + data.people.length + (data.records?.length ?? 0)}</span></h3>
        <p className="wf-hint">{d.auto_hint}</p>
        {!data.exceptions.length && !data.people.length && !data.records?.length && <p className="w-muted">{d.no_exc}</p>}
        <ul className="wf-exc">
          {data.people.map((p: any) => (
            <li key={p.kind + p.installer_id} className="is-bad" data-kind={p.kind}>
              <div className="wf-exc__m">
                <div className="wf-exc__top"><span className="w-tag w-tag--bad">{p.kind === 'no_show' ? d.no_show : d.wont_come}</span></div>
                <b className="wf-exc__t">{p.name}{p.shift_start ? ` · ${fmt(d.shift_from, { t: hm(p.shift_start) })}` : ''}</b>
                <small>{p.kind === 'no_show' ? fmt(d.no_mark, { m: p.minutes }) + ' ' : `${p.from ? `${p.from.slice(8, 10)}.${p.from.slice(5, 7)}${p.to && p.to !== p.from ? `–${p.to.slice(8, 10)}.${p.to.slice(5, 7)}` : ''} · ` : ''}${p.type ? `${d.abs_t[p.type] ?? p.type}: ` : ''}${p.reason}. `}{fmt(d.ahead, { n: p.works.length })}{p.works.length ? ` — ${p.works.map((w: any) => `${w.category} ${hm(w.start)}`).join(', ')}` : ''}</small>
              </div>
              {p.works.length > 0 && <div className="wf-prop"><Icon name="user" /><div><b>{d.if_confirm}</b><small>{fmt(d.will_reassign, { n: p.works.length })}</small></div></div>}
              {lead && (
                <div className="wf-exc__a">
                  {p.kind === 'no_show'
                    ? <><button type="button" className="a-btn a-btn--danger a-btn--sm" onClick={() => crew(p.installer_id, { action: 'confirm_no_show' })}>{d.confirm_ns}</button>
                        <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => crew(p.installer_id, { action: 'late' })}>{d.late}</button></>
                    : <><button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => crew(p.installer_id, { action: 'request_confirm' })}>{d.req_confirm}</button>
                        <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => crew(p.installer_id, { action: 'request_reject' })}>{d.req_reject}</button></>}
                </div>
              )}
            </li>
          ))}
          {data.exceptions.map((e: any) => {
            const p = e.proposal;
            const why = e.kind === 'risk' ? e.wo.jeopardy?.text : e.kind === 'overuse' ? e.wo.overuse.map((m: string) => (lang === 'kk' ? MAT_KK[m] : MAT_RU[m]) ?? m).join(', ')
              : e.kind === 'not_assigned' && !p ? fmt(d.nobody, { s: d.sk[e.wo.spec.skill] ?? e.skill_name }) + (e.blocked?.length ? ': ' + e.blocked.map((x: any) => `${x.name} — ${x.why === 'busy' ? d.busy : `${d.absent[x.why] ?? x.why}${x.until ? ' ' + fmt(d.until, { d: dm(x.until) }) : ''}`}`).join('; ') : '')
              : e.kind === 'no_answer' ? d.no_answer_t
              : e.kind === 'held' ? `${e.wo.state_reason ?? ''}${e.wo.appointment?.status === 'failed' ? ` · ${d.wait_crm}` : ''}` : e.wo.state_reason ?? '';
            const visit = e.kind !== 'risk' && e.wo.appointment && e.wo.appointment.status !== 'cancelled' ? `${d.visit} ${dm(e.wo.appointment.start)} ${hm(e.wo.appointment.start)}` : null;
            return (
              <li key={e.kind + e.wo.id} className={`is-${KIND_TONE[e.kind]}`} data-kind={e.kind}>
                <div className="wf-exc__m">
                  <div className="wf-exc__top"><span className={`w-tag w-tag--${KIND_TONE[e.kind]}`}>{d[`k_${e.kind}` as keyof Dict] as string}</span>
                    <a className="wf-exc__id" href={toHash({ page: 'work', id: e.wo.id })} onClick={(ev) => { ev.preventDefault(); go({ page: 'work', id: e.wo.id }); }}>{e.wo.id}</a></div>
                  <b className="wf-exc__t">{e.wo.category} · {addrShort(e.wo.address?.name)}{e.wo.apartment ? `, ${d.apt} ${e.wo.apartment}` : ''}</b>
                  <small>{[visit, e.wo.assignment?.installer_name].filter(Boolean).join(' · ')}{why ? `${visit || e.wo.assignment ? ' — ' : ''}${why}` : ''}</small>
                  {e.auto && <small data-testid="wfm-jeo-auto"><b>{fmt(d.jeo_auto, { t: e.auto.to_name ? `${d.reassign.toLowerCase()} → ${e.auto.to_name}` : d.no_free.toLowerCase() })}</b> · {d.crm_told} · {hm(e.auto.at)}</small>}
                </div>
                {p && (
                  <div className="wf-prop" data-testid="wfm-proposal">
                    <Icon name="user" />
                    <div>
                      <b>{d.proposal}: {p.installer_name}</b>
                      <small>{fmt(d.score, { s: p.score })}: {[p.same_time ? d.free : fmt(d.free_at, { t: `${dm(p.start)} ${hm(p.start)}` }),
                        p.km != null ? fmt(d.km, { k: String(p.km).replace('.', ',') }) : null, fmt(d.load_p, { p: p.load_pct }),
                        `${d.need_skill} (${d.lvl[p.level] ?? p.level})`, p.ont_on_hands ? d.ont_hand : null].filter(Boolean).join(', ')}{p.replaces ? ` · ${fmt(d.instead, { n: p.replaces })}` : ''}</small>
                    </div>
                  </div>
                )}
                {lead && ['not_assigned', 'risk', 'held'].includes(e.kind) && (
                  <div className="wf-exc__a">
                    {p && <button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => run(e.wo.id, { action: 'assign', installer_id: p.installer_id, start: p.start, reason: d[`k_${e.kind}` as keyof Dict] })}>
                      {e.wo.assignment ? d.reassign : d.assign}: {p.installer_name}</button>}
                    {e.kind === 'held' && <button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => run(e.wo.id, { action: 'auto' })}>{d.back_auto}</button>}
                    <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setManual(e.wo)}>{d.assign_manual}</button>
                    {e.kind === 'not_assigned' && !e.wo.appointment && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => run(e.wo.id, { action: 'tomorrow' })}>{d.tomorrow}</button>}
                    {e.kind === 'risk' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setHold(e.wo)}>{d.hold}</button>}
                  </div>
                )}
              </li>
            );
          })}
          {(data.records ?? []).map((r: any) => (
            <li key={r.id} className="is-warn" data-kind={r.kind}>
              <div className="wf-exc__m">
                <div className="wf-exc__top"><span className="w-tag w-tag--warn">{d[`k_${r.kind}` as keyof Dict] as string ?? r.kind}</span><span className="wf-exc__id">{r.id}</span></div>
                <b className="wf-exc__t">{r.name} · {dm(r.at)} {hm(r.at)}</b>
                <small>{r.text}</small>
              </div>
              {lead && <div className="wf-exc__a"><button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={async () => {
                setMsg(null);
                try { const j = await post(`/api/wfm/exceptions/${r.id}/resolve`, {}); setMsg({ ok: true, text: j.message }); reload(); } catch (er: any) { setMsg({ ok: false, text: er.message }); }
              }}>{d.resolve}</button></div>}
            </li>
          ))}
        </ul>
        {!lead && <p className="a-note">{d.read_only}</p>}
      </section>

      <section className="a-card wf-crew" data-testid="wfm-crew">
        <h3 className="a-h3">{d.crew} <span className="a-count">{data.crew.length}</span></h3>
        <div className="wf-scale" aria-hidden="true">{Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i).filter((h) => h % 2 === 0).map((h) => <span key={h} style={{ left: `${((h - h0) / (h1 - h0)) * 100}%` }}>{String(h).padStart(2, '0')}</span>)}</div>
        {data.crew.map((c: any) => {
          const st = c.status ?? { code: 'off_shift' };
          const stText = st.code === 'onsite' ? `${d.s_onsite} · ${addrShort(st.address)}` : st.code === 'enroute' ? `${d.s_enroute} · ${st.wo}`
            : st.code === 'free' ? (st.until ? fmt(d.s_free, { t: hm(st.until) }) : d.s_free_all) : st.code === 'off_shift' ? d.s_off
            : st.code === 'no_start' ? fmt(d.s_no_start, { t: hm(st.until) })
            : `${d.absent[st.code] ?? st.code}${st.until ? ' ' + fmt(d.until, { d: dm(st.until) }) : ''}`;
          const tone = st.code === 'onsite' || st.code === 'enroute' ? 'ok' : st.code === 'free' ? 'free' : st.code === 'no_start' ? 'bad' : 'mute';
          return (
            <div key={c.id} className={`wf-lane ${c.absent ? 'is-absent' : ''}`}>
              <div className="wf-lane__who">
                <b>{c.name}</b>
                <small><i className={`wf-dot is-${tone}`} aria-hidden="true" />{stText}</small>
                <small className="wf-lane__meta">{c.absent ? '' : `${d.load} ${c.load_pct}%`}{c.materials.items.some((i: any) => i.low) ? <span className="w-tag w-tag--warn">{d.materials}: {d.low}</span> : null}
                  {lead && !c.absent && ['onsite', 'enroute', 'free'].includes(st.code) && <button type="button" className="wf-link" onClick={() => setOffLine(c)}>{d.off_line}</button>}</small>
              </div>
              <div className="wf-lane__track">
                {c.shifts.filter((x: any) => x.type === 'shift').map((x: any, i: number) => <i key={i} className="wf-shift" style={{ left: `${pct(x.start_at)}%`, width: `${pct(x.end_at) - pct(x.start_at)}%` }} />)}
                <i className="wf-now" style={{ left: `${nowPct}%` }} />
                {c.blocks.map((b: any) => (
                  <a key={b.id} className={`wf-blk wf-blk--${KIND_OF[b.spec] ?? 'install'} is-${b.state}`} style={{ left: `${pct(b.start)}%`, width: `${Math.max(2.5, pct(b.end) - pct(b.start))}%` }}
                    href={toHash({ page: 'work', id: b.id })} onClick={(ev) => { ev.preventDefault(); go({ page: 'work', id: b.id }); }} title={`${b.id} · ${b.name} · ${hm(b.start)}–${hm(b.end)}`}>
                    <span>{b.id.slice(3)}</span>
                  </a>
                ))}
              </div>
            </div>
          );
        })}
        <div className="wf-legend">{['install', 'repair', 'outage', 'replace', 'survey'].map((k) => <span key={k}><i className={`wf-blk--${k}`} />{d.lg[k]}</span>)}</div>
      </section>

      <section className="a-card" data-testid="wfm-reassigned">
        <div className="a-card__bar"><h3 className="a-h3">{d.reassigned} <span className="a-count">{data.reassigned.reduce((a: number, r: any) => a + r.items.length, 0)}</span></h3>
          {lead && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setAbsence({})}>{d.add_abs}</button>}</div>
        {!data.reassigned.length && <p className="w-muted">—</p>}
        <ul className="wf-rsg">
          {data.reassigned.map((r: any) => (
            <li key={r.id}>
              <div className="wf-rsg__who"><Icon name="user" /><b>{r.name}</b><small>{hm(r.at)} · {r.reason_text}</small></div>
              <ul>{r.items.map((i: any) => (
                <li key={i.wo}>
                  <a className="wf-exc__id" href={toHash({ page: 'work', id: i.wo })} onClick={(ev) => { ev.preventDefault(); go({ page: 'work', id: i.wo }); }}>{i.wo}</a>
                  <span>{i.what} · {hm(i.start)}</span>
                  {i.to_name ? <span className="w-tag w-tag--ok">→ {i.to_name}</span> : <span className="w-tag w-tag--warn">{i.kept_time === false && i.result ? d.visit_moved : d.k_not_assigned}</span>}
                  <small>{[i.kept_time && i.to_name ? d.kept : i.result, i.score != null ? fmt(d.score, { s: i.score }) : null].filter(Boolean).join(' · ')}</small>
                </li>))}</ul>
            </li>
          ))}
        </ul>
      </section>

      {data.schedule && (
        <section className="a-card a-card--table" data-testid="wfm-schedule">
          <div className="a-card__bar"><h3 className="a-h3">{d.sched}</h3>
            {lead && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setAbsence({})}>{d.add_abs}</button>}</div>
          <p className="wf-hint">{d.sched_hint}</p>
          <div className="wf-tablewrap">
            <table className="wf-table">
              <thead><tr><th scope="col">{d.pick_inst}</th>{data.schedule.days.map((k: string) => <th key={k} scope="col">{dm(`${k}T12:00:00`)}</th>)}</tr></thead>
              <tbody>{data.schedule.rows.map((r: any) => (
                <tr key={r.id}><th scope="row">{r.name}</th>{r.cells.map((c: any) => (
                  <td key={c.day} className={c.off.length ? 'is-off' : c.work.length ? '' : 'is-free'}>
                    {c.off.length ? <span className="w-tag w-tag--warn">{d.absent[c.off[0].type] ?? c.off[0].type}</span>
                      : c.work.length ? c.work.map((x: any, i: number) => <span key={i}>{hm(x.start)}–{hm(x.end)}</span>) : <small className="w-muted">{d.day_off}</small>}
                  </td>))}</tr>))}</tbody>
            </table>
          </div>
        </section>
      )}

      <section className="a-card a-card--table" data-testid="wfm-catalog">
        <div className="a-card__bar"><h3 className="a-h3">{d.catalog} <span className="a-count">{data.specs.length}</span></h3></div>
        <div className="wf-tablewrap">
          <table className="wf-table">
            <thead><tr><th scope="col">{d.c_work}</th><th scope="col">{d.c_visit}</th><th scope="col">{d.c_norm}</th><th scope="col">{d.c_skill}</th><th scope="col">{d.c_sla}</th><th scope="col">{d.c_close}</th><th scope="col">{d.c_mat}</th></tr></thead>
            <tbody>{data.specs.map((sp: any) => (
              <tr key={sp.id}>
                <th scope="row">{sp.name}{sp.complex && <> <span className="w-tag w-tag--info">{d.c_complex}</span></>}<small className="w-mono"> {sp.id}</small></th>
                <td>{sp.appointment ? d.yes : d.no}</td>
                <td>{sp.duration_min >= 60 && sp.duration_min % 60 === 0 ? `${sp.duration_min / 60} ${d.h_u}` : `${sp.duration_min} ${d.min_u}`}</td>
                <td>{d.sk[sp.skill] ?? sp.skill}</td>
                <td>{sp.sla_hours ? `${sp.sla_hours} ${d.h_u}` : '—'}</td>
                <td><small>{sp.required.join(', ')}</small></td>
                <td><small>{Object.keys(sp.norm).length ? Object.entries(sp.norm).map(([m, q]) => `${(lang === 'kk' ? MAT_KK[m] : MAT_RU[m]) ?? m} ${q}`).join(', ') : '—'}</small></td>
              </tr>))}</tbody>
          </table>
        </div>
      </section>

      <section className="a-card a-card--table">
        <div className="a-card__bar"><h3 className="a-h3">{d.all} <span className="a-count">{data.all.length}</span></h3></div>
        <ul className="wf-list wf-list--pad">{data.all.slice().reverse().map((v: any) => <WoRow key={v.id} lang={lang} v={v} go={go} withDate />)}</ul>
      </section>

      {manual && <ManualDialog lang={lang} wo={manual} crew={data.crew} onClose={() => setManual(null)} onSubmit={async (b) => { await run(manual.id, b); setManual(null); }} />}
      {absence && <AbsenceDialog lang={lang} crew={data.crew} onClose={() => setAbsence(null)} onSubmit={async (b) => { await crew(b.installer_id, { action: 'absence', ...b }); setAbsence(null); }} />}
      {offLine && <ReasonDialog lang={lang} title={`${d.off_line}: ${offLine.name}`} onClose={() => setOffLine(null)} onSubmit={async (reason) => { await crew(offLine.id, { action: 'off_line', reason }); setOffLine(null); }} />}
      {hold && <ReasonDialog lang={lang} title={`${d.hold}: ${hold.id}`} onClose={() => setHold(null)} onSubmit={async (reason) => { await run(hold.id, { action: 'hold', reason }); setHold(null); }} />}
    </>
  );
}

/** «Внести отсутствие»: отпуск, больничный, обучение — работы на этот период сразу переназначаются. */
function AbsenceDialog({ lang, crew, onClose, onSubmit }: { lang: Lang; crew: any[]; onClose: () => void; onSubmit: (b: any) => Promise<void> }) {
  const d = D[lang];
  const today = new Date(); const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const [inst, setInst] = useState(crew.find((c) => !c.absent)?.id ?? '');
  const [type, setType] = useState('sick');
  const [from, setFrom] = useState(iso(today));
  const [to, setTo] = useState(iso(today));
  return (
    <ReasonDialog lang={lang} title={d.add_abs} onClose={onClose}
      onSubmit={(reason) => onSubmit({ installer_id: inst, type, reason, from: new Date(`${from}T00:00`) < new Date() && from === iso(today) ? new Date().toISOString() : new Date(`${from}T00:00`).toISOString(), to: new Date(new Date(`${to}T00:00`).getTime() + 86_400_000).toISOString() })}>
      <label className="u-field"><span>{d.pick_inst}</span>
        <select value={inst} onChange={(e) => setInst(e.target.value)}>{crew.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="u-field"><span>{d.abs_type}</span>
        <select value={type} onChange={(e) => setType(e.target.value)}>{['sick', 'vacation', 'training'].map((k) => <option key={k} value={k}>{d.abs_t[k]}</option>)}</select></label>
      <div className="wf-2col">
        <label className="u-field"><span>{d.abs_from}</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="u-field"><span>{d.abs_to}</span><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
    </ReasonDialog>
  );
}

function ManualDialog({ lang, wo, crew, onClose, onSubmit }: { lang: Lang; wo: any; crew: any[]; onClose: () => void; onSubmit: (b: any) => Promise<void> }) {
  const d = D[lang];
  const able = crew.filter((c) => !c.absent && c.skills.some((s: any) => s.skill_code === wo.spec.skill));
  const [inst, setInst] = useState(able.find((c) => c.id !== wo.assignment?.installer_id)?.id ?? able[0]?.id ?? '');
  return (
    <ReasonDialog lang={lang} title={`${d.assign_manual}: ${wo.id}`} onClose={onClose} onSubmit={(reason) => onSubmit({ action: 'assign', installer_id: inst, reason })}>
      <label className="u-field"><span>{d.pick_inst}</span>
        <select value={inst} onChange={(e) => setInst(e.target.value)} name="installer_id">
          {able.map((c) => <option key={c.id} value={c.id}>{c.name} · {d.load} {c.load_pct}%</option>)}
        </select>
      </label>
      {wo.appointment && <p className="u-note">{d.visit}: {dm(wo.appointment.start)} {hm(wo.appointment.start)}</p>}
    </ReasonDialog>
  );
}

/* ═══════════════ Карточка наряда ═══════════════ */
function WoPage({ lang, snap, id, go, header, backTo }: { lang: Lang; snap: Snap; id: string; go: (r: Route) => void; header: (t: string, s: ReactNode, r?: ReactNode) => ReactNode; backTo: 'myday' | 'board' }) {
  const d = D[lang];
  const [data, err, reload] = useJson<any>(`/api/wfm/wo/${encodeURIComponent(id)}`, snap.version);
  const back = <button type="button" className="a-btn a-btn--onblue a-btn--sm" onClick={() => go({ page: backTo })}><Icon name="back" />{backTo === 'myday' ? d.title_my : d.back}</button>;
  if (err) return <>{header(id, null, back)}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{header(id, null, back)}<div className="w-loading">…</div></>;
  const v = data.work_order;
  return (
    <>
      {header(`${v.id} · ${v.category}`, <span>{addrShort(v.address?.name)}{v.apartment ? `, ${d.apt} ${v.apartment}` : ''}</span>, back)}
      <div className="wf-my">
        <div className="wf-my__main"><WoWork lang={lang} v={v} onChange={reload} /></div>
        <aside className="wf-my__side">
          <section className="a-card">
            <h3 className="a-h3">{d.assignee}</h3>
            <dl className="wf-facts wf-facts--col">
              <div><dt>{d.assignee}</dt><dd>{v.assignment ? `${v.assignment.installer_name} (${v.assignment.method === 'auto' ? d.method_auto : d.method_manual})` : '—'}</dd></div>
              {v.assignment && <div><dt>{d.plan_state}</dt><dd><span className={`w-tag ${v.assignment.firm ? 'w-tag--ok' : ''}`}>{v.assignment.firm ? d.firm_l : d.prelim_l}</span>{v.assignment.zone_reason ? <small className="wf-why">{v.assignment.zone_reason}</small> : null}</dd></div>}
              {v.appointment && <div><dt>{d.visit} · TMF646</dt><dd>{dm(v.appointment.start)} {hm(v.appointment.start)}–{hm(v.appointment.end)} · {v.appointment.status_label}</dd></div>}
              <div><dt>{d.planned}</dt><dd>{v.spec.duration_min} {d.min_u}{v.work.actual_duration ? ` · факт ${v.work.actual_duration} ${d.min_u}` : ''}</dd></div>
              {v.state_reason && <div><dt>{d.state_reason}</dt><dd>{v.state_reason}</dd></div>}
              {v.cancellation_reason && <div><dt>{d.state_reason}</dt><dd>{v.cancellation_reason}</dd></div>}
            </dl>
            <p className="a-note"><a href={`/tmf-api/workOrderManagement/v4/workOrder/${v.id}`} target="_blank" rel="noreferrer">{d.tmf} ↗</a>
              {v.appointment && <> · <a href={`/tmf-api/appointment/v4/appointment/${v.appointment.id}`} target="_blank" rel="noreferrer">TMF646 Appointment ↗</a></>}</p>
          </section>
        </aside>
      </div>
    </>
  );
}

/** Для диалога выдачи ONT: инсталлятор, на которого назначен наряд по заказу. */
export const assigneeOfOrder = (snap: Snap, orderId: string): string | null =>
  (snap.work_orders ?? []).find((w: any) => w.order_id === orderId && ['acknowledged', 'inProgress', 'pending', 'held'].includes(w.state))?.installer_id ?? null;

/** Демонтаж (13.12): комплект и состояние снятого ONT — без автоматических штрафов, исключения видит руководитель */
function DismantleInput({ lang, busy, act }: { lang: Lang; busy: boolean; act: (b: any, key?: string) => Promise<void> }) {
  const kk = lang === 'kk';
  const [kit, setKit] = useState('full'), [cond, setCond] = useState('ok');
  const KIT: Array<[string, string, string]> = [['full', 'Полный: ONT, блок питания, патч-корд', 'Толық: ONT, қуат блогы, патч-корд'], ['no_psu', 'Нет блока питания', 'Қуат блогы жоқ'], ['no_patch', 'Нет патч-корда', 'Патч-корд жоқ'], ['ont_only', 'Только ONT', 'Тек ONT']];
  const COND: Array<[string, string, string]> = [['ok', 'Исправен, без повреждений', 'Ақаусыз, зақымы жоқ'], ['damaged', 'Есть повреждения', 'Зақымы бар'], ['unknown', 'Не проверен', 'Тексерілмеген']];
  return (
    <form className="wf-in wf-in--col" onSubmit={(e) => { e.preventDefault(); act({ action: 'dismantle_check', kit, condition: cond }, 'dismantle_check'); }}>
      <label className="u-field"><span>{kk ? 'Жиынтық' : 'Комплект'}</span><select value={kit} onChange={(e) => setKit(e.target.value)} name="kit">{KIT.map(([k, ru, kz]) => <option key={k} value={k}>{kk ? kz : ru}</option>)}</select></label>
      <label className="u-field"><span>{kk ? 'Күйі' : 'Состояние'}</span><select value={cond} onChange={(e) => setCond(e.target.value)} name="condition">{COND.map(([k, ru, kz]) => <option key={k} value={k}>{kk ? kz : ru}</option>)}</select></label>
      <button type="submit" className="a-btn a-btn--ghost a-btn--sm" disabled={busy}>{busy ? '…' : kk ? 'Сақтау' : 'Сохранить'}</button>
    </form>
  );
}

/* ── 14.12: личный склад инсталлятора — оборудование на руках по моделям, расходники, ожидает приёма, к возврату, история ── */
type StockTab = 'equip' | 'cons' | 'pending' | 'return' | 'history';
function PersonalStock({ lang, installerId, version, m }: { lang: Lang; installerId: string; version: unknown; m: any }) {
  const kk = lang === 'kk';
  const L = (ru: string, kz: string) => (kk ? kz : ru);
  const [tab, setTab] = useState<StockTab>('equip');
  const [s, err, reload] = useJson<any>(`/api/uto/stock/${encodeURIComponent(installerId)}`, version);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  if (err) return <p className="u-err" role="alert">{err}</p>;
  if (!s) return <div className="w-loading">…</div>;
  const decide = async (doc: string, accept: boolean) => {
    setBusy(doc); setMsg(null);
    // 14.12: отказ — с причиной (склад проведёт сверку)
    const reason = accept ? '' : (prompt(L('Причина отказа или расхождения', 'Бас тарту не айырмашылық себебі')) ?? '');
    if (!accept && !reason.trim()) { setBusy(''); return; }
    try { const j = await post('/api/uto/accept', { document: doc, accept, reason }); setMsg({ ok: true, text: j.message }); reload(); } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const tabs: Array<[StockTab, string, number | null]> = [['equip', L('Оборудование на руках', 'Қолдағы жабдық'), s.on_hand.total], ['cons', L('Расходные материалы', 'Шығын материалдары'), null],
    ['pending', L('Ожидает приёма', 'Қабылдауды күтуде'), s.pending.reduce((a: number, d: any) => a + d.items, 0)], ['return', L('К возврату', 'Қайтаруға'), s.to_return.total], ['history', L('История операций', 'Операциялар тарихы'), null]];
  const Groups = ({ groups }: { groups: any[] }) => groups.length ? <ul className="wf-stock">{groups.map((g: any) => {
    const k = `${tab}:${g.spec_id ?? g.model}`;
    return <li key={k}><button type="button" className="wf-stock__g" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>
      <Pic3d name="ont" size={28} /><span><b>{g.kind === 'ONT' ? 'ONT ' : ''}{g.vendor ? `${g.vendor} ` : ''}{g.model}</b></span><b className="wf-stock__n">{g.count} {L('шт.', 'дана')}</b><i className={`wf-stock__chev${open === k ? ' on' : ''}`} aria-hidden="true">›</i></button>
      {open === k && <ul className="wf-stock__sn">{g.items.map((it: any) => <li key={it.serial}><a className="w-mono" href={toHash({ page: 'equipment', id: it.serial })}>{it.serial}</a>
        {it.order_id ? <small>{L('под заказ', 'тапсырысқа')} {it.order_id}</small> : it.reserved_wo ? <small>{L('резерв под наряд', 'нарядқа резерв')} {it.reserved_wo}</small> : <small>{tab === 'equip' ? L('свободен', 'бос') : it.status_label}</small>}</li>)}</ul>}
    </li>; })}</ul> : <p className="w-muted">{L('Нет', 'Жоқ')}</p>;
  return (
    <section className="a-card wf-ps" data-testid="personal-stock">
      <div className="wf-ps__tabs" role="tablist" aria-label={L('Мой склад', 'Менің қоймам')}>
        {tabs.map(([k, label, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}{n ? <span className="a-count">{n}</span> : null}</button>)}
      </div>
      {msg && <p className={msg.ok ? 'a-ok' : 'u-err'} role="status">{msg.text}</p>}
      {tab === 'equip' && <>
        <p className="w-muted">{L('Свободных ONT', 'Бос ONT')}: <b>{s.on_hand.free_ont}</b> · {L('под заказы и наряды', 'тапсырыстар мен нарядтарға')}: <b>{s.on_hand.reserved}</b>{s.replenishment ? <> · <span className="w-tag w-tag--warn">{L('заявка на пополнение', 'толықтыру өтінімі')} {s.replenishment.id}</span></> : null}</p>
        <Groups groups={s.on_hand.by_model} />
      </>}
      {tab === 'cons' && <Materials lang={lang} m={{ ...m, onts: [], to_return: [] }} />}
      {tab === 'pending' && (s.pending.length ? <ul className="wf-list">{s.pending.map((d: any) => <li key={d.id} className="wf-row wf-row--flat wf-ps__doc">
        <span className="wf-row__m"><b>{d.id} · {d.items} {L('шт.', 'дана')}</b><small>{d.kind_label} · {d.from_name} · {d.basis}</small>{d.lines?.length ? <small>{d.lines.map((l: any) => `${l.name} ${l.qty_sent} ${l.unit}`).join(', ')}</small> : null}<small className="w-mono">{d.serials.slice(0, 6).join(', ')}{d.serials.length > 6 ? ` … +${d.serials.length - 6}` : ''}</small></span>
        <span className="wf-ps__btns"><button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={busy === d.id} onClick={() => decide(d.id, true)}>{L('Принять', 'Қабылдау')}</button>
          <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={busy === d.id} onClick={() => decide(d.id, false)}>{L('Отклонить', 'Бас тарту')}</button></span></li>)}</ul>
        : <p className="w-muted">{L('Нет передач, ожидающих приёма.', 'Қабылдауды күтетін беру жоқ.')}</p>)}
      {tab === 'return' && <><p className="w-muted">{L('Сдайте на склад: снятые при демонтаже, неисправные, ожидающие возврата.', 'Қоймаға тапсырыңыз: бөлшектеуде шешілген, ақаулы, қайтаруды күтетін.')}</p><Groups groups={s.to_return.by_model} /></>}
      {tab === 'history' && (s.history.length ? <ul className="wf-list">{s.history.map((h: any) => <li key={h.id} className="wf-row wf-row--flat"><span className="wf-row__t">{hm(h.created_at)}</span>
        <span className="wf-row__m"><b>{h.id} · {h.kind_label}</b><small>{h.from_name} → {h.to_name} · {h.items} {L('шт.', 'дана')} · {h.basis}</small></span>
        <span className={`w-tag w-tag--${h.state === 'pending' ? 'warn' : h.state === 'rejected' ? 'bad' : 'ok'}`}>{h.state === 'pending' ? L('ждёт приёма', 'қабылдауды күтуде') : h.state === 'rejected' ? L('отклонён', 'қабылданбады') : L('проведён', 'өткізілді')}</span></li>)}</ul>
        : <p className="w-muted">{L('Операций пока нет.', 'Әзірге операция жоқ.')}</p>)}
      <p className="wf-tmf">{L('Каждое устройство — ресурс TMF639 с постоянным серийным номером; склад, ответственность и документы передачи — расширения DALACOM', 'Әр құрылғы — TMF639 ресурсы; қойма, жауапкершілік және беру құжаттары — DALACOM кеңейтімдері')}</p>
    </section>
  );
}
