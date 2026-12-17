import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, Wordmark } from './icons.tsx';
import type { Snap } from './useLive.ts';
import { HandbookSearch } from './hbsearch.tsx';

/* ═══════════════ Вход в систему: один пользователь (admin), сессия — HttpOnly-cookie ═══════════════ */

export type User = { login: string; name: string; role_id: string; role: string; does: string; can: string[]; party_role: string; permission_set: string; since: string };

/* Права вошедшего сотрудника (TMF672 PermissionSet): интерфейс прячет то, что роли нельзя; сервер всё равно проверяет сам. */
let CAN: string[] = [];
export const setPerms = (u: User | null) => { CAN = u?.can ?? []; };
export const canDo = (fn: string) => CAN.includes(fn);

export function LoginScreen({ kk, onLogin, setLang }: { kk: boolean; onLogin: (u: User) => void; setLang: (l: 'kk' | 'ru') => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [err, setErr] = useState('');
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const [accounts, setAccounts] = useState<Array<{ login: string; name: string; role: string; does: string }>>([]);
  useEffect(() => { fetch('/api/auth/accounts').then((r) => r.json()).then((j) => { if (j.ok) setAccounts(j.accounts); }).catch(() => {}); }, []);
  const T = kk
    ? { title: 'Жүйеге кіру', sub: 'Желі мен терминалдық жабдықты техникалық есепке алу', login: 'Логин', pass: 'Құпиясөз', show: 'Көрсету', hide: 'Жасыру', caps: 'Caps Lock қосулы', btn: 'Кіру', wait: 'Тексерілуде…', bad: 'Логин немесе құпиясөз қате', net: 'Сервермен байланыс жоқ' }
    : { title: 'Вход в систему', sub: 'Технический учёт сети и терминального оборудования', login: 'Логин', pass: 'Пароль', show: 'Показать', hide: 'Скрыть', caps: 'Включён Caps Lock', btn: 'Войти', wait: 'Проверяем…', bad: 'Неверный логин или пароль', net: 'Нет связи с сервером' };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!login || !password) return;
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password }) });
      const j = await r.json();
      if (!r.ok || !j.ok) { setErr(T.bad); setShake((n) => n + 1); setPassword(''); return; }
      onLogin(j.user);
    } catch { setErr(T.net); setShake((n) => n + 1); }
    finally { setBusy(false); }
  };
  const capsCheck = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.('CapsLock') ?? false);
  return (
    <div className="lg" data-testid="login-screen">
      <main className="lg-main">
        <div className="lg-lang" role="group" aria-label={kk ? 'Тіл' : 'Язык'}>
          <button type="button" className={kk ? 'is-on' : ''} aria-pressed={kk} onClick={() => setLang('kk')}>ҚАЗ</button>
          <button type="button" className={!kk ? 'is-on' : ''} aria-pressed={!kk} onClick={() => setLang('ru')}>РУС</button>
        </div>
        <form key={shake} className={`lg-card ${shake ? 'is-shake' : ''}`} onSubmit={submit} data-testid="login-form" noValidate>
          <span id="brand-mark" className="lg-card__logo"><Wordmark className="lg-card__wm" /></span>
          <h1>{T.title}</h1>
          <p>{T.sub}</p>
          <label className={`lg-field ${err ? 'is-err' : ''}`}>
            <span>{T.login}</span>
            <div className="lg-input"><Icon name="user" />
              <input value={login} onChange={(e) => { setLogin(e.target.value); setErr(''); }} autoComplete="username" autoFocus name="login" spellCheck={false} autoCapitalize="none" data-testid="login-input" />
            </div>
          </label>
          <label className={`lg-field ${err ? 'is-err' : ''}`}>
            <span>{T.pass}</span>
            <div className="lg-input"><Icon name="lock" />
              <input type={show ? 'text' : 'password'} value={password} onChange={(e) => { setPassword(e.target.value); setErr(''); }} onKeyUp={capsCheck} onKeyDown={capsCheck}
                autoComplete="current-password" name="password" data-testid="password-input" />
              <button type="button" className="lg-eye" onClick={() => setShow((s) => !s)} aria-label={show ? T.hide : T.show} title={show ? T.hide : T.show}><Icon name={show ? 'eyeOff' : 'eye'} /></button>
            </div>
          </label>
          {caps && <div className="lg-hint"><Icon name="alert" />{T.caps}</div>}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <button type="submit" className="lg-btn" disabled={busy || !login || !password}>{busy ? <><i className="lg-spin" />{T.wait}</> : <>{T.btn}<Icon name="arrow" /></>}</button>
        </form>
        {accounts.length > 0 && (
          <section className="lg-demo" aria-label={kk ? 'Демо қызметкерлер' : 'Демо-сотрудники'} data-testid="demo-accounts">
            <h2>{kk ? 'Демо қызметкерлер' : 'Демо-сотрудники'} <small>{kk ? 'құпиясөз: demo, admin үшін — admin' : 'пароль: demo, у admin — admin'}</small></h2>
            <ul>
              {accounts.map((a) => (
                <li key={a.login}>
                  <button type="button" onClick={() => { setLogin(a.login); setPassword(a.login === 'admin' ? 'admin' : 'demo'); setErr(''); }} title={a.does} data-login={a.login}>
                    <b>{a.login}</b><span>{a.role}</span><small>{a.name}</small>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <footer className="lg-foot">{kk ? 'Демо-режим · жабдыққа команда жіберілмейді' : 'Демо-режим · команды на оборудование не отправляются'}</footer>
      </main>
    </div>
  );
}

/* ═══════════════ Профиль + справочник ═══════════════ */

const SECTIONS = [
  ['gpon', '1. GPON'], ['line', '2. Что есть на линии'], ['ports', '3. 18 портов и 2 подключения'], ['roles', '4. Техучёт, УТО и сеть'],
  ['project', '5. Термины проекта'], ['tools', '6. Команды MCP'], ['v2', '7. Архитектура v2'], ['developer', '8. Модель застройщика'], ['flow', '9. Весь процесс'], ['tr069', '10. TR‑069 и пинг'],
] as const;

type Row = [string, string, string];
const Table = ({ head, rows }: { head: [string, string, string]; rows: Row[] }) => (
  <table className="w-table a-table h-table">
    <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r) => <tr key={r[0]}><td><b>{r[0]}</b></td><td>{r[1]}</td><td className="w-muted">{r[2]}</td></tr>)}</tbody>
  </table>
);
const Sec = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section className="a-card h-sec a-rise" id={`h-${id}`} data-section={id}><h3 className="a-h3">{title}</h3>{children}</section>
);

/** Схема линии GPON на примере DALACOM: OLT → ОРШ (сплиттер 1×4) → ОРК → порт 3 → ONT. */
function GponScheme() {
  const box = (x: number, w: number, t: string, s: string, hot = false) => (
    <g>
      <rect x={x} y={30} width={w} height={64} rx={14} className={hot ? 'h-sch__box is-hot' : 'h-sch__box'} />
      <text x={x + w / 2} y={57} className="h-sch__t">{t}</text>
      <text x={x + w / 2} y={77} className="h-sch__s">{s}</text>
    </g>
  );
  return (
    <svg className="h-sch" viewBox="0 0 1010 150" role="img" aria-label="OLT50 → ОМСп №1 (1-й каскад) → ОРКСПн со сплиттером 1×8 → порт 3 → ONT в доме">
      <defs><marker id="h-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z" className="h-sch__arrow" /></marker></defs>
      {box(10, 150, 'OLT', 'АТС50 · с. Маншук')}
      {box(220, 170, 'ОМСп №1', '1-й каскад, ККС')}
      {box(450, 170, 'ОРКСПн 50/001(1)/3', 'на опоре · 8 портов')}
      {box(760, 190, 'ONT', 'в доме · DAL-ONT-003', true)}
      <line x1={160} y1={62} x2={216} y2={62} className="h-sch__fiber" markerEnd="url(#h-arr)" />
      <line x1={390} y1={62} x2={446} y2={62} className="h-sch__fiber" markerEnd="url(#h-arr)" />
      <line x1={620} y1={62} x2={756} y2={62} className="h-sch__fiber is-hot" markerEnd="url(#h-arr)" />
      <text x={688} y={50} className="h-sch__lbl">порт 3</text>
      <path d="M620 80 C 660 80 660 120 700 120 L 756 120" className="h-sch__fiber is-dash" />
      <text x={760} y={124} className="h-sch__lbl h-sch__lbl--l">порт 4 → следующий абонент</text>
      <text x={188} y={22} className="h-sch__lbl">оптоволокно</text>
      <text x={305} y={118} className="h-sch__lbl">пассивный участок: без электропитания</text>
    </svg>
  );
}

export function Profile({ snap, user, onLogout, section, header }: { snap: Snap; user: User; onLogout: () => void; section?: string; header: ReactNode }) {
  const ork = snap.boxes.find((b: any) => b.id === 'ORKSPN-MNS-1-3');
  const o1001 = snap.orders.find((o: any) => o.order_id === 'ORD-1001');
  const portRows = ork ? ([
    ['Заняты', ork.ports.filter((p: any) => p.state === 'occupied').map((p: any) => p.number).join(', ') || '—', 'К ним уже подключены абоненты.'],
    ['Зарезервированы', ork.ports.filter((p: any) => p.state === 'reserved').map((p: any) => p.number).join(', ') || '—', 'Порт обещан заказу, монтаж ещё не выполнен.'],
    ['Свободны и заведены в линию', ork.ports.filter((p: any) => p.state === 'free').map((p: any) => p.number).join(', ') || '—', 'Их можно использовать для новых подключений.'],
    ['Не заведены в линию', `${ork.counts.not_lit} шт. (${ork.ports.filter((p: any) => p.state === 'not_lit').map((p: any) => p.number).slice(0, 1)}–${ork.capacity})`, 'Разъёмы физически есть, но оптический сигнал к ним не подведён.'],
  ] as Row[]) : [];
  const [active, setActive] = useState<string | undefined>(section);
  const go = (id: string) => { setActive(id); document.getElementById(`h-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const since = new Date(user.since).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return (
    <>
      {header}
      <section className="a-card h-user a-rise" data-testid="profile-card">
        <span className="h-user__ava" aria-hidden="true">{user.login.slice(0, 1).toUpperCase()}</span>
        <div className="h-user__txt"><b>{user.name} · {user.login}</b><span>{user.role} · вход {since}</span></div>
        <button type="button" className="a-btn a-btn--ghost" onClick={onLogout} data-testid="logout"><Icon name="back" />Выйти</button>
      </section>
      <section className="a-card h-perms a-rise" data-testid="profile-perms">
        <h2>Мои права</h2>
        <p>{user.does}</p>
        <p className="h-perms__can">{user.role_id === 'admin' ? 'Полный доступ: все изменения, пульт демо.' : user.can.length ? <>Может менять: {user.can.map((c) => <code key={c}>{c}</code>)}</> : 'Только просмотр: ничего не меняет.'}</p>
        <p className="h-perms__tmf">TM Forum: роль <code>{user.party_role}</code> (TMF669 PartyRole) · права <code>{user.permission_set}</code> (TMF672 PermissionSet) · смотреть всё остальное может каждый сотрудник.</p>
      </section>

      <HandbookSearch snap={snap} />

      <nav className="h-toc" aria-label="Разделы справочника">
        {SECTIONS.map(([id, label]) => <button key={id} type="button" className={active === id ? 'is-on' : ''} aria-current={active === id ? 'true' : undefined} onClick={() => go(id)}>{label}</button>)}
      </nav>

      <Sec id="gpon" title="1. GPON — как интернет доходит до дома">
        <p className="h-lead">Пример: клиент хочет интернет DALACOM в частном доме на ул. Атамекен, 12 (с. Маншук). <b>GPON</b> — технология, по которой оператор проводит оптоволокно до квартиры, дома или офиса. Главное: один оптический порт на оборудовании оператора обслуживает несколько абонентов, для этого на линии ставят оптический разветвитель (сплиттер).</p>
        <div className="h-def"><b>GPON</b> = Gigabit-capable Passive Optical Network — пассивная оптическая сеть гигабитного класса.</div>
        <ul className="h-list">
          <li><b>Оптическая</b> — данные идут световыми сигналами по оптоволокну.</li>
          <li><b>Пассивная</b> — кабель, соединения и сплиттер между оператором и абонентом работают без электропитания. Питаются только устройства на концах линии: OLT и ONT.</li>
          <li><b>Гигабитного класса</b> — характеристика технологии. Скорость конкретного абонента зависит от тарифа и условий сети.</li>
        </ul>
        <GponScheme />
        <p className="a-note">В проекте сплиттер может стоять в ОРШ или в ОРК. На схеме он в шкафу (ОРШ).</p>
      </Sec>

      <Sec id="line" title="2. Что есть на этой линии">
        <Table head={['Термин', 'Простыми словами', 'Где и когда используется']} rows={[
          ['OLT — Optical Line Terminal', 'Оборудование оператора, от которого начинается оптическая сеть абонентов.', 'Стоит на узле DALACOM. В техучёте записываем, от какого OLT и какого порта идёт участок.'],
          ['PON-порт на OLT', 'Оптический разъём, от которого начинается одна ветка сети.', 'От одного PON-порта OLT50 через сплиттеры подключаются несколько ONT.'],
          ['Оптоволокно', 'Тонкое стеклянное волокно в кабеле, по нему идёт световой сигнал.', 'Ведёт линию от узла до дома, затем до терминала в квартире.'],
          ['ОРШ — оптический распределительный шкаф', 'Шкаф, где соединяются и распределяются волокна.', 'Стоит на участке сети; внутри соединения кабелей и сплиттеры.'],
          ['Сплиттер 1×4', 'Оптический разветвитель: один вход, четыре выхода.', 'По одному волокну приходит сигнал — от четырёх выходов можно развести четыре линии.'],
          ['ОРК — оптическая распределительная коробка', 'Коробка с точками подключения абонентов.', 'Стоит, например, в подъезде. От её порта инсталлятор ведёт кабель в квартиру.'],
          ['Порт ОРК', 'Номерной разъём для кабеля конкретного абонента.', 'Под заказ резервируется, например, порт 3 шкафа ОРКСПн 50/001(1)/3.'],
          ['ONT — Optical Network Terminal', 'Оптический терминал у клиента, в него приходит кабель из подъезда.', 'Инсталлятор ставит ONT в квартире, через него клиент получает интернет.'],
          ['PON / OPTICAL на ONT', 'Разъём для оптоволокна на устройстве клиента.', 'Сюда вставляют кабель, пришедший от ОРК.'],
          ['LAN на ONT', 'Разъём для обычного сетевого кабеля Ethernet.', 'Подключить компьютер или отдельный Wi-Fi-роутер.'],
          ['Wi-Fi / Mesh', 'Wi-Fi раздаёт интернет в помещении; Mesh — несколько точек для разных комнат.', 'Mesh помогает, если в дальней комнате слабый Wi-Fi.'],
          ['ONU', 'То же, что ONT, — абонентский оптический терминал (термин ITU для узла сети).', 'На доске брейншторма написано «ONT/ONU» — это одно и то же устройство в квартире.'],
        ]} />
        <div className="h-warn"><Icon name="alert" /><div><b>Три порта, которые легко перепутать.</b> PON-порт на OLT обслуживает ветку сети. Порт 3 в шкафу ОРКСПн — точка подключения конкретного дома. PON на ONT — куда это волокно входит в квартире.</div></div>
      </Sec>

      <Sec id="ports" title="3. Почему в ОРК 18 портов, а подключить можно двоих">
        <p className="h-lead">По условию проекта в ОРК максимум 18 физических портов. В демо-коробке ОРК-01 сплиттер 1×4 подключён только к четырём. Цифры ниже — <b>живые</b>, из текущей базы.</p>
        {ork && <Table head={['Порты ОРК-01', 'Номера', 'Что это значит']} rows={portRows} />}
        {ork && <p className="a-note">Сейчас система отвечает по шкафу ОРКСПн 50/001(1)/3: <b>доступно подключений — {ork.counts.available}</b>. Как только порт зарезервируют за заказом, другому заказу можно предложить только оставшийся.</p>}
      </Sec>

      <Sec id="roles" title="4. Что делают техучёт, УТО и сетевая команда">
        <Table head={['Термин', 'Что означает', 'Пример DALACOM']} rows={[
          ['Адресный регистр', 'Справочник адресов, домов, подъездов и квартир.', 'Находим дом на ул. Атамекен, 12 и его связь со шкафом ОРКСПн 50/001(1)/3.'],
          ['Техническая возможность', 'Ответ: можем ли подключить этот адрес.', 'ОРК обслуживает подъезд, в линии есть свободный порт.'],
          ['Техучёт сети', 'Где находятся сетевые ресурсы, как соединены и какие свободны.', 'Порт 3 в ОРКСПн 50/001(1)/3, линия идёт через сплиттеры 2-го и 1-го каскада к PON-порту OLT50.'],
          ['Заявка', 'Клиент сообщил, что хочет подключиться.', '«Хочу интернет в доме № 25».'],
          ['Заказ', 'Оформленная работа, за которой закрепляют порт и оборудование.', 'Заказ ORD-1001 на подключение клиента.'],
          ['Резерв порта', 'Временное закрепление порта за заказом (в v2 — со сроком 72 ч).', 'Порт 3 обещан ORD-1001, монтаж ещё не выполнен.'],
          ['УТО — учёт терминального оборудования', 'Учёт конкретного устройства по серийному номеру.', 'DAL-ONT-003: склад → инсталлятор → дом.'],
          ['Монтаж', 'Физическая работа с кабелем и устройством.', 'Кабель от порта 3 проведён в квартиру, ONT установлен.'],
          ['Provisioning', 'Настройка услуги на сети сетевой командой.', 'После установки ONT сетевой блок применяет настройки и возвращает результат.'],
          ['Активация', 'Подтверждение от сетевого блока, что услуга включена.', 'В карточке заказа появляется «Услуга активна».'],
        ]} />
        <h4 className="a-h4">Главная карточка проекта — три раздельных статуса{o1001 ? ` (живой ORD-1001)` : ''}</h4>
        <div className="h-three">
          <div><span>Порт</span><b>{o1001?.network?.port_id ? `${o1001.network.box_name} № ${o1001.network.port_number} — ${o1001.network.port_state_label}` : 'ОРК-01 № 3 — Занят'}</b></div>
          <div><span>ONT</span><b>{o1001?.terminal?.serial ? `${o1001.terminal.serial} — ${o1001.terminal.status_label}` : 'DAL-ONT-003 — Установлен'}</b></div>
          <div><span>Услуга</span><b>{o1001?.service?.status_label ?? 'Ожидает активации'}</b></div>
        </div>
        <p className="a-note">Если активация завершилась ошибкой, меняется только статус услуги. Кабель уже подключён, поэтому порт остаётся занятым, а ONT — установленным. По трём строкам сразу видно, где остановился процесс.</p>
      </Sec>

      <Sec id="project" title="5. Термины из программы и хакатона">
        <Table head={['Термин', 'Простыми словами', 'Как применяется у нас']} rows={[
          ['MVP — Minimum Viable Product', 'Минимальная рабочая версия.', 'Один участок GPON и одно подключение от заявки до активации.'],
          ['P0 / P1 / P2', 'Порядок выполнения задач.', 'P0 — подключение и дашборд; P1 — замена ONT и авария; P2 — карта трасс.'],
          ['ИИ-агент', 'Помощник, который понимает запрос и вызывает действие в программе.', '«Проверь дом № 25» → агент запрашивает доступность порта.'],
          ['MCP — Model Context Protocol', 'Способ подключить ИИ к инструментам программы.', 'Агент вызывает check_address, программа отвечает «доступно 2 порта».'],
          ['MCP-first', 'Основные действия проектируются под вызов агентом.', 'Проверка адреса, резерв, выдача ONT — инструменты MCP.'],
          ['Дашборд', 'Рабочий экран со схемой, счётчиками и карточками.', 'Руководитель видит порт 3, серийный номер ONT и статус услуги.'],
          ['Dashboard-only', 'На экране смотрим, ищем и открываем карточки.', 'Резерв и выдачу делает агент через MCP, экран показывает результат.'],
          ['CRUD — Create, Read, Update, Delete', 'Создать, посмотреть, изменить, удалить запись.', 'Обычная админка с кнопками. В нашем демо дашборд — только для просмотра.'],
          ['Стенд', 'Настоящее оборудование для проверки.', 'Если утвердят интерфейс — тестовая активация реального ONT.'],
          ['Симулятор', 'Программа, которая изображает ответ оборудования.', 'Возвращает «активация успешна» или «ошибка активации».'],
          ['Сквозной сценарий', 'Одна операция проходит через все части проекта.', 'Адрес → заказ → порт → ONT → активация → результат на экране.'],
          ['Критерий приёмки', 'Проверяемое условие готовности.', '«Два заказа одновременно запросили последний порт — резерв получил один».'],
          ['Идемпотентность', 'Повтор того же запроса не создаёт дубль.', 'Второй reserve_port по ORD-1001 вернёт тот же порт, а не займёт ещё один.'],
          ['TM Forum', 'Отраслевая организация: общие модели процессов, данных и интеграций операторов.', 'Помогает договориться, где хранятся заказы, услуги, адреса и ресурсы сети.'],
        ]} />
      </Sec>

      <Sec id="tools" title="6. Команды MCP обычными словами">
        <Table head={['Команда', 'Что делает', 'Когда']} rows={[
          ['check_address', '«Проверь адрес и скажи, сколько подключений доступно». Принимает и код РКА.', 'Первый шаг любого подключения'],
          ['reserve_port', '«Закрепи свободный порт за заказом» — на 72 часа.', 'После проверки адреса'],
          ['get_terminal', '«Найди ONT по серийному номеру и покажи историю».', 'Поддержка, склад'],
          ['issue_terminal', '«Выдай ONT со склада инсталлятору под заказ».', 'Перед выездом'],
          ['confirm_installation', '«Подтверди, что ONT установлен на зарезервированном порту».', 'После монтажа'],
          ['release_reservation', '«Отмени резерв — монтаж ещё не выполнен».', 'Отказ клиента'],
          ['confirm_terminal_return', '«Подтверди, что инсталлятор физически вернул ONT на склад».', 'После отмены или замены'],
          ['get_order_status', '«На каком этапе заказ: порт, ONT, услуга, кто отвечает».', 'В любой момент'],
          ['submit_activation_result / simulate_activation', '«Сеть сообщила результат включения» / демо-ответ симулятора.', 'После монтажа'],
          ['register_order', '«Модуль заказов передал новый заказ». В доме застройщика сразу закрепляет готовую линию.', 'Создание заказа'],
          ['replace_terminal', '«Замени ONT, линию сохрани».', 'Поломка роутера'],
          ['simulate_network_incident', '«Изобрази аварию и покажи, кого она задела».', 'Демо «Simulate a year»'],
          ['submit_service_event', '«Биллинг: блокировка, разблокировка, смена скорости».', 'Оплата, долг'],
          ['find_location', '«Найди адрес: по тексту, ID или коду РКА».', 'Приём заявки'],
          ['resolve_qr', '«Что за роутер на этом QR и можно ли оформить абонента».', 'Житель сканирует наклейку'],
          ['get_catalog', '«Какие бывают ОРК, ONT и профили скорости».', 'Справка'],
          ['get_event_feed', '«Дай новые события из шины с моего места (offset)».', 'Соседние системы'],
          ['list_terminals', '«Покажи реестр устройств с фильтром».', 'Склад'],
        ]} />
      </Sec>

      <Sec id="v2" title="7. Архитектура версии 2 (по материалам брейншторма)">
        <Table head={['Термин', 'Простыми словами', 'У нас']} rows={[
          ['TM Forum ODA', 'Open Digital Architecture — эталонная «карта» систем оператора и их связей.', 'Модуль — это компоненты Location, Resource Inventory и Service Inventory.'],
          ['TMF639, TMF673 …', 'Номера стандартных API TM Forum.', 'TMF673 адреса, TMF634 каталог, TMF639 ресурсы, TMF685 резерв, TMF645 техвозможность, TMF638 услуги, TMF642 аварии.'],
          ['OSS / BSS', 'OSS — техника и сеть; BSS — клиенты, продажи, биллинг.', 'Мы — OSS. Биллинг и CRM — BSS, связаны с нами событиями.'],
          ['РКА', 'Регистрационный код адреса в государственном адресном регистре.', 'Хранится как атрибут; у подъезда кода может не быть. Коды в демо вымышленные.'],
          ['Эталонный адресный справочник', 'Свои неизменяемые ID и иерархия регион → квартира, маппинг с РКА по коду, а не по названию.', 'Раздел «Интеграция → Адреса».'],
          ['Геоданные', 'Координаты с источником (2GIS, OSM), точностью и датой.', 'Видны в атласе у каждого дома.'],
          ['Product / Service / Resource', 'Что продаём / что предоставляем / за счёт чего работает.', 'Тариф «Prepaid 300» → услуга 300 Мбит/с → порт ОРК-04-P12 и ONT.'],
          ['Каталог ресурсов', 'Описание типов оборудования с характеристиками.', 'ORK-FTTH-18, ONT-AX3000 до 1000 Мбит/с; скорость тарифа сверяется с ONT.'],
          ['TTL резерва', 'Срок жизни резерва; потом порт освобождается сам.', '72 часа, если ONT не выдан.'],
          ['Синхронно / асинхронно', 'Синхронно — спросил и ждёшь ответа. Асинхронно — отправил событие и не ждёшь.', 'Мы публикуем события; падение биллинга не останавливает техучёт.'],
          ['Kafka / шина событий', 'Система «почтовых ящиков» для событий между программами.', 'Раздел «Интеграция → Шина событий».'],
          ['Transactional outbox', 'Событие пишется в той же транзакции, что и изменение, — не потеряется и не задвоится.', 'Таблица outbox, затем публикация в топик.'],
          ['Топик', 'Отдельный «ящик» для одного вида событий.', 'reservation, inventory, service, alarm.'],
          ['Offset', 'Номер письма в ящике по порядку.', 'Подписчик помнит, до какого номера дочитал.'],
          ['Consumer group', 'Система-подписчик со своим местом чтения.', 'billing, crm, self-care-app, noc.'],
          ['Отставание (lag)', 'Сколько писем подписчик ещё не прочитал.', 'Если биллинг упал, письма ждут его — отставание растёт.'],
          ['SSE', 'Server-Sent Events: сервер сам толкает обновления в браузер.', 'Дашборд меняется без перезагрузки.'],
          ['Токен интеграции', 'Пароль системы для отправки событий.', 'Без токена 401, чужая система 403.'],
        ]} />
      </Sec>

      <Sec id="developer" title="8. Модель застройщика (доска «Dalacom + BI Group»)">
        <Table head={['Термин', 'Простыми словами', 'У нас']} rows={[
          ['CJM — Customer Journey Map', 'Карта пути клиента: шаги от интереса до пользования услугой.', 'Доска «Dana 2. CJM».'],
          ['ONT в квартире «как счётчики»', 'Роутер ставят при строительстве в каждую квартиру.', 'ЖК ул. Целинная, 2 (18 квартир) и ул. Атамекен, 8а (6 квартир): ONT в каждой.'],
          ['QR серийный', 'Наклейка на роутере с серийным номером.', 'Скан → resolve_qr → оформление без выезда.'],
          ['Free Internet 1 Мбит', 'Бесплатный медленный интернет до оплаты.', 'Профиль WELCOME-1M; бирюзовые квартиры в атласе.'],
          ['Prepaid / Postpaid', 'Оплата вперёд / оплата по факту.', 'Кв. 3 — prepaid 300; кв. 17 — postpaid 500.'],
          ['Автоплатёж', 'Деньги списываются автоматически.', 'Зона биллинга; мы получаем только смену профиля.'],
          ['Рассрочка 12 мес.', 'Роутер оплачивается частями.', 'У ONT кв. 17 собственность «рассрочка».'],
          ['Профиль скорости', 'Ограничение скорости на сети для абонента.', 'WELCOME-1M, BB-100, BB-300, BB-500.'],
          ['Без выезда (no truck roll)', 'Подключение без визита инсталлятора.', 'Метка «Без выезда» в карточке заказа.'],
          ['BNG', 'Broadband Network Gateway — сервер, который пускает абонента в интернет и режет скорость.', 'На доске — у Beeline.'],
          ['line-id / idport', 'Идентификатор линии абонента для BNG (Option 82 / PPPoE).', 'Формат: OLT xpon 0/слот/PON:выход сплиттера. Номера PON-портов на схеме Маншука не указаны — line-id не формируется.'],
          ['VAS', 'Value Added Services — доп. сервисы (ТВ, антивирус, облако).', 'На доске FullDigital; не наша зона.'],
        ]} />
      </Sec>

      <Sec id="flow" title="9. Весь процесс на одном примере">
        <ol className="h-steps">
          <li><b>Заявка.</b> Клиент хочет интернет в частном доме на ул. Атамекен, 12 (с. Маншук).</li>
          <li><b>Техвозможность.</b> Техучёт находит шкаф ОРКСПн 50/001(1)/3 и показывает свободные порты.</li>
          <li><b>Резерв.</b> Агент резервирует порт 3 под ORD-1001 на 72 часа.</li>
          <li><b>Выдача.</b> По УТО инсталлятору выдают ONT DAL-ONT-003 (наряд записан в истории).</li>
          <li><b>Монтаж.</b> Инсталлятор проводит волокно от шкафа до дома, ставит ONT и подтверждает монтаж.</li>
          <li><b>Активация.</b> Сетевой блок настраивает услугу и присылает результат.</li>
          <li><b>Итог.</b> Дашборд: «порт занят», «ONT установлен», «интернет активен». Биллинг узнаёт об этом из шины событий.</li>
        </ol>
        <h4 className="a-h4">А в ЖК (ул. Целинная, 2 — 18 квартир), где ONT уже в каждой квартире, — три шага</h4>
        <ol className="h-steps">
          <li><b>Скан QR</b> на роутере в квартире 12 — интернет уже работает на 1 Мбит/с.</li>
          <li><b>Договор</b> — заказ сразу закрепляется за готовой линией, инсталлятор не нужен.</li>
          <li><b>Оплата</b> — биллинг переключает профиль, и через секунду 300 Мбит/с.</li>
        </ol>
        <p className="a-note">Это и есть часть DALACOM: от физической линии GPON до записи о том, какой терминал стоит у абонента, через какой порт он подключён и какая у него скорость.</p>
      </Sec>
      <Sec id="tr069" title="10. TR‑069: удалённое управление роутером и пинг">
        <p>
          <b>TR‑069</b> (он же <b>CWMP</b>) — протокол, по которому оператор удалённо управляет роутерами и ONT: узнаёт модель и прошивку, проверяет настройки,
          запускает диагностику, перезагружает. Сервер управления называется <b>ACS</b>. Роутер сам подключается к своему ACS и присылает сообщение <b>Inform</b> —
          при включении («1 BOOT») и регулярно. По времени последнего Inform видно, когда устройство выходило на связь.
        </p>
        <Table head={['Что видно в ACS', 'Что это значит', 'Что делать']} rows={[
          ['На связи', 'Inform приходит регулярно', 'Роутер жив. Если интернета нет — проблема не в квартире: сеть, профиль, биллинг'],
          ['Был на связи и пропал', 'Последний Inform давно, раньше приходил', 'Чаще всего питание: роутер выключили из розетки. Позвонить абоненту'],
          ['Ни разу не выходил', 'Inform не было никогда', 'Роутер не зарегистрирован на OLT: проверить серийный номер в профиле OLT'],
          ['Слабый сигнал', 'Оптический сигнал Rx ниже −27 дБм', 'Грязный коннектор в ОРК или перегнутый патч-корд — нужен выезд'],
        ]} />
        <h4 className="a-h4">Как пинговать</h4>
        <Table head={['Что проверяешь', 'Что сделать', 'Где в системе']} rows={[
          ['Ноутбук → домашний роутер', 'Windows: cmd → ipconfig, найти «Основной шлюз» (например, 192.168.1.1) → ping 192.168.1.1. Если ONT и Wi‑Fi-роутер — два устройства, шлюзом может быть роутер', 'Ручная проверка у абонента'],
          ['Компьютер → сервер ACS', 'Взять домен и порт из ACS URL. Для https://acs.example.com/cwmp — PowerShell: Test-NetConnection acs.example.com -Port 443. TcpTestSucceeded : True — порт доступен', 'Ручная проверка специалиста'],
          ['Роутер → интернет', 'Из ACS запустить IP Ping Diagnostics (TR‑181: Device.IP.Diagnostics.IPPing) до 1.1.1.1 — пинг отправляет сам роутер абонента, результат возвращается в ACS', 'Паспорт роутера → «Пинг с роутера»; MCP run_ping'],
        ]} />
        <p className="a-note">В демо отвечает симулятор ACS: сценарий «Нет интернета (TR‑069)» в пульте показывает кв. 10 ЖК ул. Целинная, 2 — от «не на связи 5 дней» до «пинг 4 из 4». Команды: get_device_status (смотреть — все), run_ping и reboot_device (инженер техучёта, сетевой блок).</p>
      </Sec>
    </>
  );
}
