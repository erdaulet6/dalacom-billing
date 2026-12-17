/**
 * Роли и права. Каждая система или сотрудник подключается к MCP своим клиентом со своей ролью
 * (в проде — свой токен; в демо — переменная DALACOM_MCP_ROLE у процесса MCP-сервера).
 * Команды на изменение разрешены только «своей» роли; чтение — всем.
 */
export type RoleId = 'orders' | 'storekeeper' | 'installer' | 'field_lead' | 'engineer' | 'network' | 'billing' | 'noc' | 'viewer' | 'crm_manager' | 'resident' | 'admin';

export const ROLES: Record<RoleId, { name: string; kind: string; does: string; tools: string[] }> = {
  orders: { name: 'Модуль заказов', kind: 'система (CRM)', does: 'принимает заявку, резервирует порт под заказ, отменяет резерв',
    tools: ['register_order', 'reserve_port', 'release_reservation', 'cancel_order'] },
  // Бриф 03 «Кто работает»: склад подтверждает сканом приход партии ONT, выдачу инсталлятору и возврат невыданного ONT; только движение оборудования на складе.
  // Перемещение между складами — место хранения (файл 12, разд. 7.4); выдача материалов и сверка остатка — бриф 14 WFM (выдача со склада, сверка остатка).
  storekeeper: { name: 'Склад УТО', kind: 'сотрудник склада', does: 'подтверждает сканом приход партии ONT, выдачу инсталлятору и возврат невыданного ONT на склад; перемещение между складами, выдача материалов, сверка остатка',
    tools: ['issue_terminal', 'confirm_terminal_return', 'receive_terminals', 'transfer_terminals', 'inventory_count', 'issue_materials'] },
  installer: { name: 'Инсталлятор', kind: 'приложение инсталлятора', does: 'выполняет свои наряды: в пути, на месте, сканы порта и ONT, фото, подпись, материалы; подтверждает монтаж и обследование адреса, меняет сломанный роутер, ставит точку GPS',
    tools: ['wfm_execute', 'confirm_installation', 'confirm_survey', 'replace_terminal', 'set_geo_location'] },
  field_lead: { name: 'Руководитель полевой службы', kind: 'сотрудник, бригадир', does: 'видит доску нарядов, разбирает исключения: угроза срыва, не назначено, отложено; назначает и переназначает инсталляторов',
    tools: ['wfm_dispatch'] },
  // Бриф 03: «Только загрузки, каталог, заказы на ресурс и плановые работы»; записи ресурсов вручную не создаёт. Пинг и перезагрузка ONT — у оператора.
  engineer: { name: 'Инженер сети', kind: 'сотрудник техучёта', does: 'загружает документы (проект, исполнительная, сдача дома, РКА, накладные, выгрузка OLT), ведёт каталог типов оборудования, заказы на ресурс и плановые работы; записи ресурсов вручную не создаёт',
    tools: ['upload_document', 'catalog_manage', 'resource_order_manage', 'change_request_manage'] },
  network: { name: 'Сетевой блок', kind: 'система (OLT/BNG)', does: 'сообщает, включилась ли услуга и об авариях; ACS (TR-069): пинг и перезагрузка роутера',
    tools: ['submit_activation_result', 'simulate_activation', 'simulate_network_incident', 'run_ping', 'reboot_device', 'simulate_device_inform'] },
  billing: { name: 'Биллинг', kind: 'система', does: 'блокирует за долг, снимает блокировку, меняет скорость после оплаты',
    tools: ['submit_service_event'] },
  noc: { name: 'Оператор центра управления', kind: 'сотрудник центра управления OSS', does: 'ведёт заказы услуг, разбирает сбои активации, аварии и расхождения учёта, список «Требует внимания», удалённо управляет ONT (пинг, перезагрузка)',
    tools: ['problem_manage', 'whitelist_manage', 'discrepancy_resolve', 'run_ping', 'reboot_device', 'simulate_activation', 'simulate_network_incident', 'simulate_device_inform'] },
  viewer: { name: 'Руководство', kind: 'только чтение', does: 'видит всё: заказы, услуги, ресурсы, аварии, показатели; ничего не меняет',
    tools: [] },
  crm_manager: { name: 'Менеджер CRM', kind: 'только чтение в OSS', does: 'видит статус заказа услуги и результат проверки возможности; в OSS ничего не меняет',
    tools: [] },
  resident: { name: 'Жилец', kind: 'мобильное приложение', does: 'сканирует QR на роутере, получает события о своей услуге',
    tools: [] },
  admin: { name: 'Администратор', kind: 'полный доступ', does: 'всё (вход admin в дашборд, ИИ-агент в Claude Code)', tools: ['*'] },
};

/** Только чтение — разрешено любой роли. */
export const READ_TOOLS = ['check_address', 'get_order_status', 'get_terminal', 'list_terminals', 'find_location', 'resolve_qr', 'get_catalog', 'get_event_feed', 'installer_stock', 'get_device_status'];

export const isRole = (r: string): r is RoleId => r in ROLES;
export const canUse = (role: RoleId, tool: string) => role === 'admin' || READ_TOOLS.includes(tool) || ROLES[role].tools.includes(tool);
/** Кому команда на изменение принадлежит (для текста отказа). */
export const ownersOf = (tool: string) => (Object.keys(ROLES) as RoleId[]).filter((r) => r !== 'admin' && ROLES[r].tools.includes(tool));

/** Кто «по жизни» вызывает команду (для пульта). Для чтения — типичный читатель. */
const READ_OWNER: Record<string, RoleId> = {
  check_address: 'orders', get_order_status: 'orders', get_terminal: 'storekeeper', list_terminals: 'storekeeper', find_location: 'orders',
  resolve_qr: 'resident', get_catalog: 'orders', get_event_feed: 'resident', installer_stock: 'storekeeper', get_device_status: 'network',
};
const PRIMARY: Record<string, RoleId> = { set_geo_location: 'installer', reserve_port: 'orders', release_reservation: 'orders', run_ping: 'network', reboot_device: 'network' };
export const primaryRole = (tool: string): RoleId => PRIMARY[tool] ?? READ_OWNER[tool] ?? ownersOf(tool)[0] ?? 'admin';

/** Роли шага: чтение выполняет та же роль, что и изменение в этом шаге. */
export function stepRoles(tools: string[]): RoleId[] {
  const writers = [...new Set(tools.filter((t) => !READ_TOOLS.includes(t)).map(primaryRole))];
  return writers.length ? writers : [...new Set(tools.map(primaryRole))].slice(0, 1);
}
export function roleForCall(tool: string, stepTools: string[]): RoleId {
  if (!READ_TOOLS.includes(tool)) return primaryRole(tool);
  return stepRoles(stepTools)[0] ?? primaryRole(tool);
}
