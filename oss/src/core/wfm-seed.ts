/**
 * Демо-данные WFM: каталог видов работ (бриф 14, «Каталог видов работ»), материалы, бригада, смены и наряды на сегодня.
 * Время наряда считается от текущего момента, чтобы доска руководителя и «Мой день» были живыми в любой час.
 */
import type { Db } from './db.ts';
import { SETTINGS } from './settings.ts';

const DEMO_PHOTO = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120"><rect width="160" height="120" fill="#dfe7e2"/><rect x="52" y="20" width="56" height="80" rx="4" fill="#fff" stroke="#06452f" stroke-width="3"/>' +
  '<g fill="#0f8a5f">' + Array.from({ length: 6 }, (_, i) => `<circle cx="${66 + (i % 2) * 28}" cy="${36 + Math.floor(i / 2) * 22}" r="5"/>`).join('') + '</g><text x="80" y="114" font-size="10" text-anchor="middle" fill="#06452f">ОРК до работ (демо)</text></svg>');

type Ins = (sql: string, ...a: Array<string | number | null>) => unknown;

const SPECS: Array<[string, string, string, number, number, string, number, number | null, string[], Record<string, number>]> = [
  // id, название, описание, визит, норматив (мин), навык, приоритет, SLA (ч), обязательно для закрытия, норма материалов
  ['WS-INSTALL-ONT', 'Подключение с монтажом ONT', 'Прокладка дропа от ОРК, установка ONT, проверка сигнала', 1, 120, 'ftth_install', 3, 72,
    ['geo', 'scan_port', 'scan_ont', 'photo_before', 'photo_after', 'materials', 'signature', 'service_ok'], { 'MAT-DROP': 60, 'MAT-CONN': 2, 'MAT-ROSETTE': 1, 'MAT-PATCH': 1, 'MAT-CLAMP': 2 }],
  ['WS-REPAIR', 'Устранение неисправности', 'Нет сигнала / низкий сигнал у абонента', 1, 60, 'ftth_repair', 2, 24, ['geo', 'photo_after', 'note', 'signature'], { 'MAT-CONN': 2, 'MAT-PATCH': 1 }],
  ['WS-OUTAGE', 'Авария на сети', 'Восстановление линии: обрыв, ОРК, сплиттер', 0, 120, 'fiber_splice', 1, 4, ['geo', 'photo_before', 'photo_after', 'note'], { 'MAT-CONN': 4 }],
  ['WS-REPLACE-ONT', 'Замена ONT', 'Замена неисправного терминала', 1, 30, 'ftth_install', 3, 48, ['geo', 'scan_ont', 'signature'], {}],
  ['WS-MOVE', 'Перенос подключения', 'Перенос ONT в другую квартиру / адрес', 1, 120, 'ftth_install', 4, 120, ['geo', 'photo_after', 'materials', 'signature'], { 'MAT-DROP': 60, 'MAT-CONN': 2, 'MAT-ROSETTE': 1 }],
  ['WS-CONNECT-FIX', 'Устранение неисправности при подключении', 'Подключение без выезда не прошло автотест 3 раза: исправить по диагностике OSS', 1, 60, 'ftth_repair', 2, 24,
    ['geo', 'note', 'photo_after', 'service_ok'], { 'MAT-CONN': 2, 'MAT-PATCH': 1 }],
  ['WS-SURVEY', 'Обследование адреса', 'Найти ОРК и свободный порт, подтвердить техвозможность', 0, 60, 'survey', 4, 72, ['geo', 'photo_after', 'note'], {}],
  ['WS-PLANNED', 'Плановые работы', 'Профилактика, ревизия ОРК', 0, 240, 'fiber_splice', 5, null, ['note'], {}],
  // 13.12: после отключения ONT DALACOM, поставленный инсталлятором, снимается. Норматив — как у «Замены ONT», SLA не задан (предложение, ждёт решения DALACOM)
  ['WS-DISMANTLE', 'Демонтаж и возврат оборудования', 'Снять ONT DALACOM после отключения, сверить серийный номер, комплект и состояние, подписать электронный акт', 1, 30, 'ftth_install', 4, null,
    ['geo', 'scan_ont', 'dismantle', 'signature'], {}],
];
const MATERIALS: Array<[string, string, string, number]> = [
  // id, название, ед., минимальный остаток на руках = на 3 подключения
  ['MAT-DROP', 'Дроп-кабель', 'м', 180], ['MAT-CONN', 'Коннектор SC/APC', 'шт', 6], ['MAT-ROSETTE', 'Оптическая розетка', 'шт', 3],
  ['MAT-PATCH', 'Патч-корд SC/APC 1 м', 'шт', 3], ['MAT-CLAMP', 'Анкерный зажим', 'шт', 6],
];

export function seedWfm(db: Db, ins: Ins, actor: string) {
  const now = Date.now();
  const H = 3_600_000, M = 60_000;
  const iso = (t: number) => new Date(t).toISOString();
  const T0 = Math.floor(now / (30 * M)) * 30 * M;              // «сейчас», округлено до получаса
  const day0 = new Date(now); day0.setHours(0, 0, 0, 0);
  const at = (d: number, h: number) => day0.getTime() + d * 24 * H + h * H;

  // «Сложная работа» (бриф 14, разд. 1): авария на сети и плановые работы со сваркой — при выборе учитывается уровень навыка.
  const COMPLEX = new Set(['WS-OUTAGE', 'WS-PLANNED']);
  for (const [id, name, desc, appt, dur, skill, prio, sla, req, norm] of SPECS) {
    ins(`INSERT INTO wfm_work_specs(id, name, description, is_appointment_required, standard_duration_min, skill, priority, sla_hours, required_close, material_norm, complex)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`, id, name, desc, appt, dur, skill, prio, sla, JSON.stringify(req), JSON.stringify(norm), COMPLEX.has(id) ? 1 : 0);
  }
  for (const [id, name, unit, min] of MATERIALS) ins('INSERT INTO wfm_materials VALUES(?,?,?,?)', id, name, unit, min);

  // Бригада: 6 инсталляторов (INST-01/02 — из справочника, остальные — здесь). У каждого свой вход (access.ts, montazh…montazh6).
  for (const [id, name] of [['INST-03', 'Арман Нурланов'], ['INST-04', 'Ержан Жумабеков'], ['INST-05', 'Мади Оспанов'], ['INST-06', 'Санжар Касенов']]) {
    ins('INSERT INTO installers VALUES(?,?,?)', id, `Инсталлятор ${name}`, `+7 700 000 00 0${id.slice(-1)}`);
  }
  const SK: Record<string, string> = { ftth_install: 'Подключение FTTH', ftth_repair: 'Ремонт FTTH', fiber_splice: 'Сварка волокна', survey: 'Обследование' };
  const skills: Array<[string, string, string]> = [
    ['INST-01', 'ftth_install', 'senior'], ['INST-01', 'ftth_repair', 'regular'],
    ['INST-02', 'ftth_install', 'regular'], ['INST-02', 'ftth_repair', 'regular'],
    ['INST-03', 'ftth_install', 'trainee'], ['INST-03', 'ftth_repair', 'senior'], ['INST-03', 'fiber_splice', 'senior'],
    ['INST-04', 'survey', 'senior'], ['INST-04', 'ftth_install', 'regular'],
    ['INST-05', 'ftth_install', 'senior'], ['INST-05', 'ftth_repair', 'regular'],
    ['INST-06', 'ftth_install', 'regular'], ['INST-06', 'fiber_splice', 'regular'],
  ];
  for (const [i, c, l] of skills) ins('INSERT INTO wfm_skills VALUES(?,?,?,?)', i, c, SK[c], l);

  // Смены 09:00–18:00 на два месяца вперёд (абонент может записаться и на следующий месяц); сегодняшняя растянута вокруг текущего часа, чтобы демо работало в любое время.
  for (const inst of ['INST-01', 'INST-02', 'INST-03', 'INST-05', 'INST-06']) {
    for (let d = -1; d <= 62; d++) {
      const s = d === 0 ? Math.min(at(0, 9), T0 - 4 * H) : at(d, 9);
      const e = d === 0 ? Math.max(at(0, 18), T0 + 7 * H) : at(d, 18);
      ins('INSERT INTO wfm_shifts(installer_id, start_at, end_at, type) VALUES(?,?,?,?)', inst, iso(s), iso(e), 'shift');
    }
  }
  ins('INSERT INTO wfm_shifts(installer_id, start_at, end_at, type, source, reason) VALUES(?,?,?,?,?,?)', 'INST-04', iso(at(-2, 0)), iso(at(8, 0)), 'vacation', 'lead', 'Ежегодный отпуск');

  // Точка выезда в начале смены (профиль инсталлятора): склад или дом — от неё считается близость к первой работе дня.
  const pts = db.prepare('SELECT lat, lon FROM addresses WHERE lat IS NOT NULL').all() as Array<{ lat: number; lon: number }>;
  const c0 = pts.length ? { lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length, lon: pts.reduce((a, p) => a + p.lon, 0) / pts.length } : { lat: 50.743, lon: 70.845 };
  const bases: Array<[string, string, number, number]> = [
    ['INST-01', 'Склад DALACOM', 0.004, -0.006], ['INST-02', 'Склад DALACOM', 0.004, -0.006], ['INST-03', 'Дом', -0.012, 0.018],
    ['INST-04', 'Дом', 0.02, 0.01], ['INST-05', 'Дом', -0.03, -0.04], ['INST-06', 'Дом', 0.05, 0.06],
  ];
  for (const [i, n, dLat, dLon] of bases) ins('INSERT INTO wfm_profiles VALUES(?,?,?,?)', i, n, c0.lat + dLat, c0.lon + dLon);

  // «Начать смену» сегодня отметили все в смене, кроме Санжара Касенова — у руководителя исключение «Не вышел на смену».
  const today = new Date(now); const dayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  for (const inst of ['INST-01', 'INST-02', 'INST-03', 'INST-05']) {
    ins('INSERT INTO wfm_shift_marks(installer_id, day, kind, at, actor) VALUES(?,?,?,?,?)', inst, dayKey, 'started', iso(Math.min(at(0, 9), T0 - 4 * H) + 5 * M), 'montazh');
  }

  // Материалы на руках: у Сапарова дропа меньше нормы на 3 подключения — подсветится «мало».
  const stock: Record<string, Record<string, number>> = {
    'INST-01': { 'MAT-DROP': 150, 'MAT-CONN': 10, 'MAT-ROSETTE': 4, 'MAT-PATCH': 4, 'MAT-CLAMP': 8 },
    'INST-02': { 'MAT-DROP': 240, 'MAT-CONN': 12, 'MAT-ROSETTE': 5, 'MAT-PATCH': 5, 'MAT-CLAMP': 10 },
    'INST-03': { 'MAT-DROP': 90, 'MAT-CONN': 20, 'MAT-ROSETTE': 2, 'MAT-PATCH': 6, 'MAT-CLAMP': 6 },
    'INST-04': { 'MAT-DROP': 200, 'MAT-CONN': 8, 'MAT-ROSETTE': 3, 'MAT-PATCH': 3, 'MAT-CLAMP': 6 },
    'INST-05': { 'MAT-DROP': 300, 'MAT-CONN': 14, 'MAT-ROSETTE': 6, 'MAT-PATCH': 6, 'MAT-CLAMP': 12 },
    'INST-06': { 'MAT-DROP': 220, 'MAT-CONN': 16, 'MAT-ROSETTE': 4, 'MAT-PATCH': 4, 'MAT-CLAMP': 8 },
  };
  for (const [i, m] of Object.entries(stock)) for (const [k, v] of Object.entries(m)) {
    ins('INSERT INTO wfm_material_stock VALUES(?,?,?)', i, k, v);
    ins('INSERT INTO wfm_material_moves(at, installer_id, material_id, delta, actor) VALUES(?,?,?,?,?)', iso(at(-1, 8.5)), i, k, v, actor);
  }
  // Остаток меньше чем на N подключений (правило 40) — заявка на пополнение уже ушла на склад.
  const installNorm = SPECS.find((s) => s[0] === 'WS-INSTALL-ONT')![9];
  let rpl = 0;
  for (const [i, m] of Object.entries(stock)) for (const [k, v] of Object.entries(m)) {
    const min = (installNorm[k] ?? 0) * SETTINGS.minStockConnections;
    if (v < min) ins(`INSERT INTO wfm_replenishments(id, installer_id, material_id, on_hand, minimum, state, created_at) VALUES(?,?,?,?,?, 'open', ?)`,
      `RPL-${String(++rpl).padStart(4, '0')}`, i, k, v, min, iso(at(-1, 18)));
  }

  const addr = (id: string) => db.prepare('SELECT lat, lon FROM addresses WHERE id = ?').get(id) as { lat: number | null; lon: number | null } | undefined;
  type W = { id: string; spec: string; state: string; order?: string; addr: string; customer: string; apt?: string; inst?: string; start?: number; created: number;
    ch?: object; reason?: string; aptStatus?: string; asgState?: string; method?: 'auto' | 'manual'; done?: number; cancel?: string };
  const list: W[] = [
    { id: 'WO-0401', spec: 'WS-REPAIR', state: 'completed', addr: 'ADDR-MNS-027', customer: 'Абонент А. (тест)', inst: 'INST-01', start: T0 - 4 * H, created: T0 - 26 * H, done: T0 - 3 * H,
      ch: { stages: { accepted: { at: iso(T0 - 5 * H) }, enroute: { at: iso(T0 - 4.5 * H) }, onsite: { at: iso(T0 - 4 * H), distance_m: 18, in_zone: true }, started: { at: iso(T0 - 4 * H) }, finished: { at: iso(T0 - 3 * H) } },
        note: { text: 'Перебит патч-корд в квартире, заменён. Сигнал −21 дБм.', at: iso(T0 - 3.2 * H) } }, aptStatus: 'completed', asgState: 'completed' },
    { id: 'WO-0402', spec: 'WS-INSTALL-ONT', state: 'cancelled', order: 'ORD-0807', addr: 'ADDR-MNS-117', customer: 'Абонент К. (тест)', inst: 'INST-02', start: at(1, 10), created: T0 - 50 * H,
      cancel: 'Заказ отменён до монтажа: абонент отказался', aptStatus: 'cancelled', asgState: 'cancelled' },
    { id: 'WO-0403', spec: 'WS-REPAIR', state: 'completed', addr: 'ADDR-MNS-146-1', customer: 'Абонент Р. (тест)', apt: '3', inst: 'INST-03', start: T0 - 3 * H, created: T0 - 20 * H, done: T0 - 2 * H,
      ch: { stages: { accepted: { at: iso(T0 - 3.6 * H) }, enroute: { at: iso(T0 - 3.4 * H) }, onsite: { at: iso(T0 - 3 * H), distance_m: 26, in_zone: true }, started: { at: iso(T0 - 3 * H) }, finished: { at: iso(T0 - 2 * H) } },
        note: { text: 'Грязный коннектор в ОРК, почищен.', at: iso(T0 - 2.1 * H) }, materials: { items: { 'MAT-CONN': 6 }, at: iso(T0 - 2.1 * H), overuse: ['MAT-CONN'] } }, aptStatus: 'completed', asgState: 'completed' },
    { id: 'WO-0404', spec: 'WS-INSTALL-ONT', state: 'inProgress', order: 'ORD-0804', addr: 'ADDR-MNS-110', customer: 'Абонент Ж. (тест)', inst: 'INST-02', start: T0 - 60 * M, created: T0 - 30 * H,
      ch: { stages: { accepted: { at: iso(T0 - 100 * M) }, enroute: { at: iso(T0 - 80 * M) }, onsite: { at: iso(T0 - 55 * M), distance_m: 34, in_zone: true }, started: { at: iso(T0 - 50 * M) } },
        scan_port: { value: '', at: iso(T0 - 40 * M) }, photo_before: [{ url: DEMO_PHOTO, at: iso(T0 - 45 * M) }] }, aptStatus: 'confirmed', asgState: 'inProgress' },
    { id: 'WO-0405', spec: 'WS-INSTALL-ONT', state: 'acknowledged', order: 'ORD-0805', addr: 'ADDR-MNS-111', customer: 'Абонент З. (тест)', inst: 'INST-01', start: T0 + 2 * H, created: T0 - 22 * H,
      ch: { needs_pickup: true }, aptStatus: 'confirmed', asgState: 'acknowledged' },
    { id: 'WO-0406', spec: 'WS-REPAIR', state: 'acknowledged', addr: 'ADDR-MNS-146-3', customer: 'Абонент Т. (тест)', apt: '17', inst: 'INST-03', start: T0 + 20 * M, created: T0 - 5 * H,
      ch: { stages: { accepted: { at: iso(T0 - 2 * H) } } }, aptStatus: 'confirmed', asgState: 'acknowledged' },
    { id: 'WO-0407', spec: 'WS-SURVEY', state: 'pending', order: 'ORD-1004', addr: 'ADDR-MNS-001', customer: 'Абонент Л. (тест)', created: T0 - 28 * H,
      reason: 'Назначить некого: инсталлятор с навыком «survey» в отпуске' },
    { id: 'WO-0409', spec: 'WS-REPLACE-ONT', state: 'acknowledged', addr: 'ADDR-MNS-019', customer: 'Абонент М. (тест)', inst: 'INST-06', start: T0 + 3 * H, created: T0 - 20 * H,
      aptStatus: 'confirmed', asgState: 'acknowledged' },
    { id: 'WO-0410', spec: 'WS-INSTALL-ONT', state: 'acknowledged', addr: 'ADDR-MNS-023', customer: 'Абонент П. (тест)', inst: 'INST-06', start: T0 + 5 * H, created: T0 - 18 * H,
      ch: { needs_pickup: true }, aptStatus: 'confirmed', asgState: 'acknowledged' },
    { id: 'WO-0408', spec: 'WS-REPAIR', state: 'held', addr: 'ADDR-MNS-020', customer: 'Абонент Н. (тест)', inst: 'INST-03', start: T0 - 6 * H, created: T0 - 24 * H,
      reason: 'Абонента нет дома, телефон не отвечает', ch: { stages: { accepted: { at: iso(T0 - 6.5 * H) }, enroute: { at: iso(T0 - 6.3 * H) }, onsite: { at: iso(T0 - 6 * H), distance_m: 22, in_zone: true } } },
      aptStatus: 'failed', asgState: 'held' },
  ];
  const spec = (id: string) => SPECS.find((s) => s[0] === id)!;
  for (const w of list) {
    const s = spec(w.spec);
    const dur = s[4];
    const end = w.start != null ? w.start + dur * M : null;
    const ch: any = w.ch ?? {};
    if (w.id === 'WO-0404') {
      const p = db.prepare('SELECT id FROM box_ports WHERE order_id = ?').get('ORD-0804') as { id: string } | undefined;
      if (p) ch.scan_port.value = p.id; else delete ch.scan_port;
    }
    const a = addr(w.addr);
    if (a?.lat != null && ch.stages?.onsite) Object.assign(ch.stages.onsite, { lat: a.lat + 0.0002, lon: a.lon! + 0.0002 });
    const terminal = ['completed', 'cancelled', 'failed'].includes(w.state);
    ins(`INSERT INTO wfm_work_orders(id, category, description, state, priority, order_date, requested_start_date, requested_completion_date, expected_completion_date, start_date,
        completion_date, state_change_date, cancellation_date, cancellation_reason, address_id, order_id, related_entity, customer, contact, note, state_reason)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      w.id, s[1], w.apt ? `${s[1]}, кв. ${w.apt}` : s[1], w.state, s[6], iso(w.created), w.start != null ? iso(w.start) : null, s[7] ? iso(w.created + s[7] * H) : null,
      end != null ? iso(end) : null, ch.stages?.accepted ? ch.stages.accepted.at : null, w.done ? iso(w.done) : null,
      iso(w.done ?? (w.state === 'cancelled' ? w.created + 20 * H : w.state === 'held' ? T0 - 5.8 * H : w.created)), w.cancel ? iso(w.created + 20 * H) : null, w.cancel ?? null,
      w.addr, w.order ?? null, JSON.stringify(w.order ? [{ id: w.order, '@referredType': 'ServiceOrder', role: 'origin' }] : []), w.customer, '+7 700 000 10 ' + w.id.slice(-2), '[]',
      w.reason ?? w.cancel ?? null);
    const workId = `WRK-${w.id.slice(3)}-1`;
    const req = s[8];
    const doneCnt = req.filter((k) => (k === 'geo' ? ch.stages?.onsite : Array.isArray(ch[k]) ? ch[k].length : ch[k])).length;
    ins(`INSERT INTO wfm_works(id, work_order_id, spec_id, state, planned_duration, actual_duration, percentage_complete, characteristic) VALUES(?,?,?,?,?,?,?,?)`,
      workId, w.id, w.spec, w.state, dur, w.done && w.start ? Math.round((w.done - w.start) / M) : null, w.state === 'completed' ? 100 : Math.round((doneCnt / req.length) * 90), JSON.stringify(ch));
    if (w.inst && w.start != null) {
      ins(`INSERT INTO wfm_assignments(id, work_id, installer_id, skill_type, description, start_at, end_at, state, method, reason, score, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        `ASG-${w.id.slice(3)}-1`, workId, w.inst, s[5], `${s[1]}`, iso(w.start), iso(end!), w.asgState ?? 'acknowledged', w.method ?? 'auto', null, null, iso(w.created + 2 * M));
    }
    if (s[3] && w.start != null) {
      ins(`INSERT INTO wfm_appointments(id, work_order_id, category, start_at, end_at, status, contact, note, creation_date, last_update) VALUES(?,?,?,?,?,?,?,?,?,?)`,
        `APT-${w.id.slice(3)}`, w.id, s[1], iso(w.start), iso(end!), w.aptStatus ?? 'confirmed', '+7 700 000 10 ' + w.id.slice(-2),
        w.aptStatus === 'failed' ? w.reason ?? null : 'Подтверждён абонентом через CRM (демо)', iso(w.created + 3 * M), iso(w.done ?? w.created + 3 * M));
    }
    if (ch.stages?.onsite && w.inst) {
      ins(`INSERT INTO wfm_geo_marks(installer_id, at, lat, lon, accuracy_m, event, work_id, distance_m, in_zone) VALUES(?,?,?,?,?,?,?,?,?)`,
        w.inst, ch.stages.onsite.at, ch.stages.onsite.lat ?? null, ch.stages.onsite.lon ?? null, 8, 'onsite', workId, ch.stages.onsite.distance_m ?? null, 1);
    }
    if (w.state === 'completed' && ch.materials) {
      for (const [k, v] of Object.entries(ch.materials.items as Record<string, number>)) {
        ins('INSERT INTO wfm_material_moves(at, installer_id, material_id, delta, work_id, actor) VALUES(?,?,?,?,?,?)', iso(w.done!), w.inst!, k, -v, workId, actor);
      }
    }
  }

  // Переназначения сегодня: Ержан Жумабеков ушёл в отпуск — его визит WO-0405 передан Тимуру Сапарову с тем же временем.
  const w5 = list.find((w) => w.id === 'WO-0405')!;
  ins(`INSERT INTO wfm_assignments(id, work_id, installer_id, skill_type, description, start_at, end_at, state, method, reason, score, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    'ASG-0405-0', 'WRK-0405-1', 'INST-04', 'ftth_install', 'Подключение с монтажом ONT', iso(w5.start!), iso(w5.start! + 120 * M), 'cancelled', 'auto', 'отсутствие', null, iso(w5.created + M));
  ins('INSERT INTO wfm_reassignments(id, at, installer_id, reason_code, reason_text, actor, items) VALUES(?,?,?,?,?,?,?)', 'RSG-0001', iso(at(0, 7.8)), 'INST-04', 'absence',
    'Отпуск · внёс Бауыржан Тлеуов', 'brigadir', JSON.stringify([{ wo: 'WO-0405', what: 'Подключение с монтажом ONT', start: iso(w5.start!), to: 'INST-01', to_name: 'Тимур Сапаров', score: 78, kept_time: true }]));
}
