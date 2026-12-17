/**
 * Экраны, вкладки и доступ — строго по пакету OSS/WFM (00_README.md «Роли и вкладки», «Матрица доступа экран → роли»;
 * макет 01_makety: SCR, TABS, MORE). Приложение одно для всех, набор вкладок и экранов решает роль;
 * экран без доступа показывает «Нет доступа».
 *
 * Роли пакета → роли техучёта: Оператор центра управления = noc, Инженер сети = engineer, Склад УТО = storekeeper,
 * Инсталлятор = installer, Руководитель полевой службы = field_lead, Руководство (только чтение) = viewer.
 * Администратор платформы видит всё и служебные разделы (журнал, интеграция), которых в пакете нет.
 */
import type { Page } from './useLive.ts';
import type { Lang } from './i18n.ts';

type R = 'noc' | 'engineer' | 'storekeeper' | 'installer' | 'field_lead' | 'viewer' | 'crm_manager';

/** № экрана в пакете и кто его видит (✔ работа, 👁 только чтение — чтение решают права TMF672). */
export const SCREEN_ROLES: Record<Page, R[]> = {
  main: ['noc'],                                                        // 1 Диспетчерская (пульт)
  orders: ['noc', 'viewer', 'crm_manager'],                             // 2 Заказы → карточка заказа (менеджер CRM — только чтение, бриф 03 «Кто работает»)
  network: ['noc', 'engineer', 'viewer'],                               // 3 Атлас сети
  map: ['noc', 'engineer', 'installer', 'field_lead', 'viewer'],        // 3а Схема села
  equipment: ['noc', 'storekeeper'],
  issue: ['noc', 'storekeeper'],                                        // 17.12 «Выдать инсталлятору» — отдельная страница склада (выдаёт кладовщик; сервер проверяет право issue_terminal)                                    // 4 УТО → паспорт ONT
  limits: ['noc', 'viewer'],                                            // 5 Ограничения и белый список
  uploads: ['noc', 'engineer'],                                         // 6 Загрузки и расхождения учёта
  faults: ['noc', 'viewer', 'engineer', 'crm_manager'],                 // 7 Аварии → карточка проблемы (15.12: инженер — диагностика и проверка, контакт-центр — просмотр)
  myday: ['installer'],                                                 // 8 Мой день → наряд
  materials: ['installer'],                                             // 8 Материалы
  work: ['installer', 'field_lead'],                                    // карточка наряда
  board: ['field_lead'],                                                // 9 Доска нарядов
  netedit: ['engineer', 'noc', 'viewer'],                               // 15.12 «Конструктор сети»: правит инженер (сервер проверяет), остальные смотрят
  atlas: ['noc', 'engineer', 'viewer'],                                 // 15.12 «Атлас сети» — карта сети, карточки, трассировка
  overview: ['viewer', 'engineer', 'noc'],                               // 10 «Сеть → Обзор» (15.12): руководство, инженер сети, диспетчер
  profile: ['noc', 'engineer', 'storekeeper', 'installer', 'field_lead', 'viewer', 'crm_manager'],
  log: [], integration: [], login: ['noc', 'engineer', 'storekeeper', 'installer', 'field_lead', 'viewer', 'crm_manager'],
};
export const canSee = (role: string | undefined, page: Page) => role === 'admin' || (SCREEN_ROLES[page] ?? []).includes(role as R);

type Item = { p: Page; label: [string, string]; icon: string };
const I = {
  disp: { p: 'main', label: ['Диспетчерская', 'Диспетчерлік'], icon: 'order' },
  orders: { p: 'orders', label: ['Заказы', 'Тапсырыстар'], icon: 'box' },
  net: { p: 'network', label: ['Сеть', 'Желі'], icon: 'route' },
  atlas: { p: 'atlas', label: ['Атлас сети', 'Желі атласы'], icon: 'map' },
  netedit: { p: 'netedit', label: ['Конструктор сети', 'Желі конструкторы'], icon: 'wrench' },
  scheme: { p: 'map', label: ['Схема села', 'Ауыл сызбасы'], icon: 'home' },
  faults: { p: 'faults', label: ['Аварии', 'Апаттар'], icon: 'alert' },
  uto: { p: 'equipment', label: ['УТО', 'ТЖЕ'], icon: 'ont' },
  issue: { p: 'issue', label: ['Выдать инсталлятору', 'Инсталляторға беру'], icon: 'user' },
  limits: { p: 'limits', label: ['Ограничения', 'Шектеулер'], icon: 'lock' },
  uploads: { p: 'uploads', label: ['Загрузки', 'Жүктеулер'], icon: 'download' },
  myday: { p: 'myday', label: ['Мой день', 'Менің күнім'], icon: 'user' },
  mat: { p: 'materials', label: ['Материалы', 'Материалдар'], icon: 'box' },
  board: { p: 'board', label: ['Наряды', 'Нарядтар'], icon: 'user' },
  overview: { p: 'overview', label: ['Обзор', 'Шолу'], icon: 'signal' },
  log: { p: 'log', label: ['Журнал', 'Журнал'], icon: 'log' },
  integ: { p: 'integration', label: ['Интеграция', 'Интеграция'], icon: 'plug' },
} satisfies Record<string, Item>;

/** Вкладки (TABS) и «Ещё» (MORE) роли — в том же порядке, что в макете. Профиль — внизу меню у всех. */
export const NAV: Record<string, { tabs: Item[]; more: Item[] }> = {
  noc: { tabs: [I.disp, I.orders, I.net, I.atlas, I.faults], more: [I.overview, I.uto, I.limits, I.uploads] },
  engineer: { tabs: [I.overview, I.atlas, I.netedit, I.uploads, I.net, I.faults], more: [] },
  storekeeper: { tabs: [I.uto, I.issue], more: [] },
  installer: { tabs: [I.myday, I.mat], more: [] },
  field_lead: { tabs: [I.board], more: [] },
  viewer: { tabs: [I.overview, I.orders, I.faults], more: [I.atlas, I.limits] },
  crm_manager: { tabs: [I.orders], more: [] },
  admin: { tabs: [I.disp, I.orders, I.net, I.faults, I.uto, I.issue, I.limits, I.uploads], more: [I.board, I.overview, I.atlas, I.netedit, I.scheme, I.log, I.integ] },   // 15.12: «Мой день» инсталлятора — в его приложении, не в меню администратора
};
export const navOf = (role?: string) => NAV[role ?? ''] ?? NAV.viewer;
/** Первая вкладка роли — стартовый экран. */
export const homeOf = (role?: string): Page => navOf(role).tabs[0].p;
export const navLabel = (it: Item, lang: Lang) => it.label[lang === 'kk' ? 1 : 0];
export const MORE_LABEL: [string, string] = ['Ещё', 'Тағы'];
export const NO_ACCESS = {
  t: ['Нет доступа', 'Қолжетімділік жоқ'] as [string, string],
  s: ['Этот раздел не входит в права вашей роли. Приложение одно для всех — что видно, решает роль.',
    'Бұл бөлім рөліңіздің құқықтарына кірмейді. Қосымша барлығына бір — не көрінетінін рөл шешеді.'] as [string, string],
};
