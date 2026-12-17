/**
 * Экраны пакета OSS/WFM, которых раньше не было:
 *   5  Ограничения и белый список   (TMF638 operatingStatus = limited; белый список — LogicalResource TMF639)
 *   6  Загрузки и расхождения учёта  (расширение, аналог importJob TMF634; сверка TAM 7.2)
 *   7  Аварии → карточка проблемы    (TMF656 v5 ServiceProblem, TMF642 v5 Alarm)
 *   10 Обзор для руководителя        (показатели из файла 08; только чтение)
 * Тексты — из макета пакета (i18n.js), ru/kk.
 */
import { useEffect, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Pic3d } from './icons.tsx';
import { canDo, type User } from './handbook.tsx';
import { toHash, type Route, type Snap } from './useLive.ts';
import type { Lang } from './i18n.ts';
import { useJson, post, ReasonDialog } from './wfm.tsx';
import { CatalogPanel, ResourceOrdersPanel, ChangeRequestsPanel } from './techacc.tsx';
import { FaultsDesk } from './faults.tsx';
import './faults.css';

type H = (title: string, sub: ReactNode, right?: ReactNode) => ReactNode;
const MONTHS = { ru: ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'],
  kk: ['Қаңтарда', 'Ақпанда', 'Наурызда', 'Сәуірде', 'Мамырда', 'Маусымда', 'Шілдеде', 'Тамызда', 'Қыркүйекте', 'Қазанда', 'Қарашада', 'Желтоқсанда'] };

const T = {
  ru: {
    faults: 'Аварии', faults_sub: 'Принять 15 мин · решить 1 ч (массовая) / 72 ч (единичная)', prTab: 'Проблемы услуг', alTab: 'Алармы', mass: 'Массовая', single: 'Единичная',
    waitConfirm: 'Ждут подтверждения', affected: 'Затронуто услуг', tickets: 'Обращений из CRM', rootCause: 'Первопричина', deadline: 'Срок решения', left: 'осталось', overdue: 'просрочено на',
    min: 'мин', h: 'ч', category: 'Категория', optics: 'Оптика', hw: 'Оборудование', team: 'Бригада', address: 'Адрес', originator: 'Источник',
    pst: { acknowledged: 'Принята', inProgress: 'В работе', resolved: 'Решена, ждёт подтверждения', closed: 'Закрыта', rejected: 'Отклонена', held: 'Отложена', pending: 'Ожидает информации', cancelled: 'Отменена' } as Record<string, string>,
    accept: 'Принять в работу', callOut: 'Заказать выезд', postpone: 'Отложить', markResolved: 'Отметить решённой', close: 'Закрыть', reject: 'Отклонить',
    resolvedNote: '«Решена» — только после успешного теста; «Закрыть» — после подтверждения абонента или теста', mainAlarm: 'Связанные алармы', zone: 'Зона влияния',
    scheme: 'Схема села', schemeSub: 'Где это на сети', ack: 'Квитирован', notAck: 'Не квитирован', doAck: 'Квитировать', opened: 'Открыта', acceptedAt: 'принята в', acceptBy: 'принять до',
    wo: 'Выезд', escalation: 'Эскалация', services: 'Затронутые услуги', cant_resolve: 'Алармы ещё не сняты — тест не пройден', back: 'Все аварии', none: 'Аварий нет.',
    rejectPh: 'Например: ложный аларм', postponePh: 'Например: ждём доступ в подвал',
    limits: 'Ограничения', limitRule: '1 Мбит/с + белый список · услуга активна', limitedNow: 'Под ограничением', liftedWeek: 'Снято за неделю',
    notWelcome: 'Не путать с WELCOME-1M: ONT без договора получает весь интернет на 1 Мбит/с, а ограничение — только 1 Мбит/с и белый список.',
    whitelist: 'Белый список', wlNote: 'Сайты, которые открываются всегда при ограничении. Состав — пример, не утверждён; кто ведёт — не выяснено.',
    wlApplied: 'Версия {v} · применена на BNG ко всем ограниченным услугам · {d}', editList: 'Изменить список', autoLift: 'После оплаты скорость возвращается автоматически',
    since: 'с', days: 'дн.', history: 'История версий', wlEdit: 'Белый список: новая версия', wlHint: 'Один сайт на строку: адрес — назначение', save: 'Применить', cancel: 'Отмена', note: 'Что изменилось',
    noLimited: 'Сейчас ограничений нет.', apt: 'кв.', addresses: 'адресов',
    uploads: 'Загрузки', uploadsFull: 'Загрузки и расхождения', autoNote: 'Учёт строится сам: ручного ввода ресурсов нет. Человек разбирает только расхождения.',
    upTab: 'Загрузки', dscTab: 'Расхождения', dropT: 'Загрузить документ', dropS: 'Проект, исполнительная схема, накладная, выгрузка OLT, сдача дома · Excel или CSV по шаблону',
    up: { parsing: 'Разбирается', done: 'Готово', done_with_discrepancies: 'Готово с расхождениями', error: 'Ошибка', uploaded: 'Загружен' } as Record<string, string>,
    inAcc: 'В учёте', inSrc: 'В источнике', fixAcc: 'Исправить учёт', fixNet: 'Наряд на сеть', acceptAs: 'Принять как есть', dscOpen: 'Открыто', dscDone: 'Решено',
    docType: 'Тип документа', template: 'Шаблон', file: 'Файл CSV', pickFile: 'Выбрать файл', send: 'Загрузить', notYet: 'шаблон ещё не готов', noDsc: 'Расхождений нет.',
    fixAccNo: 'Учёт здесь меняется только на сети: выберите «Наряд на сеть» или «Принять как есть»', errors: 'Ошибки',
    overview: 'Обзор', today: 'Сегодня', readonly: 'Только чтение: роль «Руководство» видит всё, но ничего не меняет', activeSubs: 'Активных абонентов',
    connMonth: 'Подключено в {m}', noVisitShare: 'без выезда', withVisit: 'с монтажом', ontIdle: 'ONT без услуги', ontIdleSub: 'готовы к подключению без выезда', limitedN: 'Под ограничением',
    openFaults: 'Открытые аварии', openFaultsSub: '{n} массовая · {s} услуг', inTime: 'Аварии решены в срок', connWeeks: 'Подключения по неделям', avgConn: 'Среднее время подключения',
    coverage: 'Покрытие адресов', portsLoad: 'Занятость выходов ОРК', of: 'из', outs: 'выходов', boxes: 'ОРК', olts: 'OLT', poles: 'опор', ontWhere: 'ONT по местам',
    flatBusy: 'В квартирах с услугой', flatIdle: 'В квартирах без услуги', stock: 'На складе', holders: 'У инсталляторов', broken: 'Неисправны', probTypes: 'Аварии за месяц по типу', wk: 'н', noData: 'нет данных',
    catTab: 'Каталог', roTab: 'Заказы на ресурс', crTab: 'Плановые работы', fileX: 'Файл Excel или CSV',
    ticketList: 'Обращения абонентов (CRM)', dup: 'дубль, привязан', closeTest: 'Закрыть: оператор подтвердил по тесту', closeHint: 'Или абонент подтвердит в CRM — тогда проблема закроется сама',
    falseAlarm: 'Отменить: ложный аларм', outOfService: 'во время плановых работ', ful: 'Выполнение заказов', inProg: 'Заказы в работе', failHeld: 'Сбой или приостановлен',
    jeop: 'Угроза срыва', degraded: 'Услуги с деградацией', testViol: 'Тесты с нарушением порогов', byKind: 'Заказы в работе по видам',
    kinds: { connect_no_visit: 'Подключение без выезда', connect_visit: 'Подключение с монтажом', limit: 'Ограничение', unlimit: 'Снятие ограничения', suspend: 'Приостановка', disconnect: 'Отключение', move: 'Перенос', tariff: 'Смена тарифа' } as Record<string, string>,
  },
  kk: {
    faults: 'Апаттар', faults_sub: 'Қабылдау 15 мин · шешу 1 сағ (жаппай) / 72 сағ (жеке)', prTab: 'Қызмет мәселелері', alTab: 'Алармдар', mass: 'Жаппай', single: 'Жеке',
    waitConfirm: 'Растауды күтуде', affected: 'Әсер еткен қызмет', tickets: 'CRM-нен өтініш', rootCause: 'Бастапқы себеп', deadline: 'Шешу мерзімі', left: 'қалды', overdue: 'кешікті',
    min: 'мин', h: 'сағ', category: 'Санат', optics: 'Оптика', hw: 'Жабдық', team: 'Бригада', address: 'Мекенжай', originator: 'Дереккөз',
    pst: { acknowledged: 'Қабылданды', inProgress: 'Жұмыста', resolved: 'Шешілді, растауды күтуде', closed: 'Жабылды', rejected: 'Қабылданбады', held: 'Кейінге қалдырылды', pending: 'Ақпарат күтуде', cancelled: 'Бас тартылды' } as Record<string, string>,
    accept: 'Жұмысқа алу', callOut: 'Шығуға тапсырыс беру', postpone: 'Кейінге қалдыру', markResolved: 'Шешілді деп белгілеу', close: 'Жабу', reject: 'Қабылдамау',
    resolvedNote: '«Шешілді» — тек сәтті тесттен кейін; «Жабу» — абонент немесе тест растағаннан кейін', mainAlarm: 'Байланысты алармдар', zone: 'Әсер аймағы',
    scheme: 'Ауыл сызбасы', schemeSub: 'Желіде қай жерде', ack: 'Квиттелген', notAck: 'Квиттелмеген', doAck: 'Квиттеу', opened: 'Ашылды', acceptedAt: 'қабылданды', acceptBy: 'қабылдау мерзімі',
    wo: 'Шығу', escalation: 'Эскалация', services: 'Әсер еткен қызметтер', cant_resolve: 'Алармдар әлі алынбаған — тест өтпеді', back: 'Барлық апаттар', none: 'Апат жоқ.',
    rejectPh: 'Мысалы: жалған аларм', postponePh: 'Мысалы: жертөлеге кіруді күтеміз',
    limits: 'Шектеулер', limitRule: '1 Мбит/с + ақ тізім · қызмет белсенді', limitedNow: 'Шектеуде', liftedWeek: 'Аптада алынды',
    notWelcome: 'WELCOME-1M-мен шатастырмау: шартсыз ONT бүкіл интернетті 1 Мбит/с алады, ал шектеу — тек 1 Мбит/с және ақ тізім.',
    whitelist: 'Ақ тізім', wlNote: 'Шектеу кезінде әрқашан ашылатын сайттар. Құрамы — мысал, бекітілмеген; кім жүргізеді — анықталмаған.',
    wlApplied: '{v}-нұсқа · BNG-де барлық шектелген қызметтерге қолданылды · {d}', editList: 'Тізімді өзгерту', autoLift: 'Төлемнен кейін жылдамдық автоматты түрде қайтады',
    since: 'бастап', days: 'күн', history: 'Нұсқалар тарихы', wlEdit: 'Ақ тізім: жаңа нұсқа', wlHint: 'Әр жолға бір сайт: мекенжай — мақсаты', save: 'Қолдану', cancel: 'Бас тарту', note: 'Не өзгерді',
    noLimited: 'Қазір шектеу жоқ.', apt: 'пәт.', addresses: 'мекенжай',
    uploads: 'Жүктеулер', uploadsFull: 'Жүктеулер мен сәйкессіздіктер', autoNote: 'Есеп өздігінен құрылады: ресурстарды қолмен енгізу жоқ. Адам тек сәйкессіздіктерді талдайды.',
    upTab: 'Жүктеулер', dscTab: 'Сәйкессіздіктер', dropT: 'Құжатты жүктеу', dropS: 'Жоба, атқарушылық сызба, жүкқұжат, OLT түсірілімі, үйді тапсыру · үлгі бойынша Excel не CSV',
    up: { parsing: 'Талдануда', done: 'Дайын', done_with_discrepancies: 'Сәйкессіздіктермен дайын', error: 'Қате', uploaded: 'Жүктелді' } as Record<string, string>,
    inAcc: 'Есепте', inSrc: 'Дереккөзде', fixAcc: 'Есепті түзету', fixNet: 'Желіге наряд', acceptAs: 'Сол күйінде қабылдау', dscOpen: 'Ашық', dscDone: 'Шешілді',
    docType: 'Құжат түрі', template: 'Үлгі', file: 'CSV файлы', pickFile: 'Файл таңдау', send: 'Жүктеу', notYet: 'үлгі әлі дайын емес', noDsc: 'Сәйкессіздік жоқ.',
    fixAccNo: 'Мұнда есеп тек желіде өзгереді: «Желіге наряд» не «Сол күйінде қабылдау» таңдаңыз', errors: 'Қателер',
    overview: 'Шолу', today: 'Бүгін', readonly: 'Тек оқу: «Басшылық» рөлі бәрін көреді, бірақ ештеңені өзгертпейді', activeSubs: 'Белсенді абоненттер',
    connMonth: '{m} қосылды', noVisitShare: 'шығусыз', withVisit: 'монтажбен', ontIdle: 'Қызметсіз ONT', ontIdleSub: 'шығусыз қосуға дайын', limitedN: 'Шектеуде',
    openFaults: 'Ашық апаттар', openFaultsSub: '{n} жаппай · {s} қызмет', inTime: 'Апаттар мерзімінде шешілді', connWeeks: 'Апта бойынша қосылулар', avgConn: 'Қосылудың орташа уақыты',
    coverage: 'Мекенжайларды қамту', portsLoad: 'ОРК шығыстарының бос еместігі', of: '/', outs: 'шығыс', boxes: 'ОРК', olts: 'OLT', poles: 'тірек', ontWhere: 'ONT орналасуы',
    flatBusy: 'Пәтерлерде қызметпен', flatIdle: 'Пәтерлерде қызметсіз', stock: 'Қоймада', holders: 'Инсталляторларда', broken: 'Ақаулы', probTypes: 'Ай бойынша апаттар түрі', wk: 'а', noData: 'дерек жоқ',
    catTab: 'Каталог', roTab: 'Ресурсқа тапсырыстар', crTab: 'Жоспарлы жұмыстар', fileX: 'Excel немесе CSV файлы',
    ticketList: 'Абонент өтініштері (CRM)', dup: 'қайталама, байланыстырылды', closeTest: 'Жабу: оператор тест бойынша растады', closeHint: 'Немесе абонент CRM-де растайды — сонда мәселе өзі жабылады',
    falseAlarm: 'Бас тарту: жалған аларм', outOfService: 'жоспарлы жұмыс кезінде', ful: 'Тапсырыстарды орындау', inProg: 'Жұмыстағы тапсырыстар', failHeld: 'Іркіліс немесе тоқтатылған',
    jeop: 'Мерзім бұзылу қаупі', degraded: 'Сапасы төмендеген қызметтер', testViol: 'Шегі бұзылған тесттер', byKind: 'Жұмыстағы тапсырыстар түрлері бойынша',
    kinds: { connect_no_visit: 'Шығусыз қосу', connect_visit: 'Монтажбен қосу', limit: 'Шектеу', unlimit: 'Шектеуді алу', suspend: 'Тоқтата тұру', disconnect: 'Ажырату', move: 'Көшіру', tariff: 'Тарифті ауыстыру' } as Record<string, string>,
  },
};
type Dict = typeof T.ru;
const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—');
const dmhm = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const dm = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' }) : '—');
const addrShort = (s?: string | null) => String(s ?? '').replace(/^Демо-ауыл,\s*/, '');
const dur = (d: Dict, m: number) => (Math.abs(m) >= 120 ? `${Math.round(m / 60)} ${d.h}` : `${m} ${d.min}`);
const Tmf = ({ children }: { children: ReactNode }) => <p className="os-tmf">{children}</p>;
const Stat = ({ n, l, tone, sub }: { n: ReactNode; l: string; tone?: string; sub?: ReactNode }) => (
  <div role="listitem" className={`wf-stat ${tone ? `is-${tone}` : ''}`}><b>{n}</b><span>{l}</span>{sub && <small>{sub}</small>}</div>
);
function useTick(ms: number) { const [, set] = useState(0); useEffect(() => { const h = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(h); }, [ms]); }
function Msg({ m }: { m: { ok: boolean; text: string } | null }) { return m ? <p className={m.ok ? 'wf-msg' : 'u-err'} role={m.ok ? 'status' : 'alert'}>{m.text}</p> : null; }
const link = (go: (r: Route) => void, r: Route) => ({ href: toHash(r), onClick: (e: MouseEvent) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); go(r); } });

/* ═══════════════ 7. Аварии ═══════════════ */
const PST_TONE: Record<string, string> = { acknowledged: 'warn', inProgress: 'info', resolved: 'ok', closed: 'mute', held: 'warn', pending: 'warn', rejected: 'mute', cancelled: 'mute' };
const SEV_TONE: Record<string, string> = { critical: 'bad', major: 'warn', minor: 'info', warning: 'info', indeterminate: 'mute', cleared: 'ok' };

/** 15.12: «Аварии» — рабочее место диспетчера (faults.tsx): список и карточка на одном экране; прежний список и карточка ниже — для справки и отката */
export function FaultsPage({ lang, snap, id, go, header }: { lang: Lang; snap: Snap; id?: string; go: (r: Route) => void; header: H }) {
  return <FaultsDesk lang={lang} snap={snap} id={id} go={go} header={header} />;
}
export function FaultsPageLegacy({ lang, snap, id, go, header }: { lang: Lang; snap: Snap; id?: string; go: (r: Route) => void; header: H }) {
  if (id) return <ProblemPage lang={lang} snap={snap} id={id} go={go} header={header} />;
  return <FaultsList lang={lang} snap={snap} go={go} header={header} />;
}

function FaultsList({ lang, snap, go, header }: { lang: Lang; snap: Snap; go: (r: Route) => void; header: H }) {
  const d = T[lang];
  const [data, err] = useJson<any>('/api/oss/faults', snap.version);
  const [tab, setTab] = useState<'pr' | 'al'>('pr');
  useTick(30_000);
  const head = header(d.faults, <span>{d.faults_sub}</span>);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const s = data.stats;
  return (
    <>
      {head}
      <div className="wf-stats os-stats3" role="list">
        <Stat n={s.mass} l={d.mass} tone={s.mass ? 'bad' : ''} /><Stat n={s.single} l={d.single} tone={s.single ? 'warn' : ''} /><Stat n={s.resolved} l={d.waitConfirm} tone="ok" />
      </div>
      <div className="w-seg os-seg" role="group" aria-label={d.faults}>
        <button type="button" className={tab === 'pr' ? 'is-on' : ''} aria-pressed={tab === 'pr'} onClick={() => setTab('pr')}>{d.prTab}</button>
        <button type="button" className={tab === 'al' ? 'is-on' : ''} aria-pressed={tab === 'al'} onClick={() => setTab('al')}>{d.alTab} · {data.alarms.length}</button>
      </div>
      {tab === 'pr' ? (
        <section className="a-card os-list" data-testid="problems">
          {!data.problems.length && <p className="w-muted">{d.none}</p>}
          <ul>
            {data.problems.map((p: any) => {
              const left = p.left_min != null ? Math.round((Date.parse(p.deadline) - Date.now()) / 60_000) : null;
              return (
                <li key={p.id}>
                  <a className="os-row" {...link(go, { page: 'faults', id: p.id })} data-problem={p.id}>
                    <span className={`os-ico is-${p.mass ? 'bad' : p.status === 'resolved' ? 'ok' : PST_TONE[p.status] === 'mute' ? 'mute' : 'warn'}`}><Icon name={p.mass ? 'alert' : 'signal'} /></span>
                    <span className="os-row__m">
                      <span className="os-row__k"><b className="w-mono">{p.id}</b><small>{p.mass ? d.mass : d.single} · P{p.priority}</small></span>
                      <b className="os-row__t">{p.name}</b>
                      <small>{p.affected_location ? `${addrShort(p.affected_location)} · ` : ''}{d.affected}: {p.affected_number}
                        {left != null && <> · <span className={left < 0 ? 'os-bad' : p.mass ? 'os-bad' : ''}>{left < 0 ? `${d.overdue} ${dur(d, -left)}` : `${d.left} ${dur(d, left)}`}</span></>}</small>
                    </span>
                    <span className={`w-tag w-tag--${PST_TONE[p.status]}`}>{d.pst[p.status]}</span>
                  </a>
                </li>
              );
            })}
          </ul>
          <Tmf>ServiceProblem (TMF656 v5.0.0): priority 1 — массовая, 5 — единичная; affectedNumberOfServices</Tmf>
        </section>
      ) : (
        <section className="a-card os-list" data-testid="alarms">
          <ul>
            {data.alarms.map((a: any) => (
              <li key={a.id} className="os-row">
                <span className={`os-ico is-${SEV_TONE[a.severity]}`}><Icon name="alert" /></span>
                <span className="os-row__m"><b className="os-row__t">{a.problem ?? a.cause} · <span className="w-mono">{a.object}</span></b><small>{a.type} · {a.cause} · {dmhm(a.raised)}{a.problem_id ? ` · ${a.problem_id}` : ''}</small></span>
                <span className="os-row__r"><span className={`w-tag w-tag--${SEV_TONE[a.severity]}`}>{a.severity}</span><small>{a.ack ? d.ack : d.notAck}</small></span>
              </li>
            ))}
          </ul>
          <Tmf>Alarm (TMF642 v5): perceivedSeverity, alarmedObject, ackState; корреляция в одну ServiceProblem</Tmf>
        </section>
      )}
    </>
  );
}

function ProblemPage({ lang, snap, id, go, header }: { lang: Lang; snap: Snap; id: string; go: (r: Route) => void; header: H }) {
  const d = T[lang];
  const [data, err, reload] = useJson<any>(`/api/oss/problem/${encodeURIComponent(id)}`, snap.version);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState<'' | 'hold' | 'reject'>('');
  useTick(30_000);
  const back = <a className="a-btn a-btn--onblue a-btn--sm" {...link(go, { page: 'faults' })}><Icon name="back" />{d.back}</a>;
  if (err) return <>{header(id, null, back)}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{header(id, null, back)}<div className="w-loading">…</div></>;
  const p = data.problem;
  const can = canDo('problem_manage');
  const open = ['acknowledged', 'inProgress', 'held', 'pending'].includes(p.status);
  const left = open ? Math.round((Date.parse(p.deadline) - Date.now()) / 60_000) : null;
  const pct = left != null ? Math.max(0, Math.min(100, ((p.total_min - left) / p.total_min) * 100)) : 0;
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action); setMsg(null);
    try { const j = await post(`/api/oss/problem/${p.id}/act`, { action, ...extra }); setMsg({ ok: true, text: j.message }); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const woActive = p.work_order && ['acknowledged', 'pending', 'held', 'inProgress'].includes(p.work_order.state);
  return (
    <>
      {header(p.name, <span className="os-tags"><span className="w-mono">{p.id}</span> · {d.pst[p.status]} · {p.mass ? d.mass : d.single} · P{p.priority}</span>, back)}
      <Msg m={msg} />
      <div className="os-grid">
        <div>
          {left != null && (
            <section className={`a-card os-deadline ${left < 0 || p.mass ? 'is-bad' : ''}`} data-testid="deadline">
              <div className="os-deadline__row">
                <div><span className="os-l">{d.deadline}</span><b className="os-big">{hm(p.deadline)}{Date.parse(p.deadline) - Date.now() > 86_400_000 || new Date(p.deadline).getDate() !== new Date().getDate() ? <small> · {dm(p.deadline)}</small> : null}</b></div>
                <div className="os-deadline__left"><b className={left < 0 || p.mass ? 'os-bad' : ''}>{dur(d, Math.abs(left))}</b><small>{left < 0 ? d.overdue : d.left}</small></div>
              </div>
              <div className="os-meter" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
              <small className="w-muted">{d.opened} {dmhm(p.creation_date)} · {p.accepted_at ? `${d.acceptedAt} ${hm(p.accepted_at)}` : <span className={p.accept_overdue ? 'os-bad' : ''}>{d.acceptBy} {hm(p.accept_by)}</span>}
                {p.escalation > 0 && <> · <span className="os-bad">{d.escalation}: {p.escalation}</span></>}</small>
            </section>
          )}
          <section className="a-card">
            <dl className="os-kv">
              <div><dt>{d.affected}</dt><dd className="os-big">{p.affected_number}</dd></div>
              <div><dt>{d.tickets}</dt><dd className="os-big">{p.tickets}</dd></div>
              <div className="os-kv__full"><dt>{d.rootCause}</dt><dd>{p.root_cause ?? '—'}</dd></div>
              <div><dt>{d.category}</dt><dd>{p.category === 'optics' ? d.optics : d.hw}</dd></div>
              <div><dt>{d.team}</dt><dd>{p.responsible ?? '—'}</dd></div>
              {p.affected_location && <div className="os-kv__full"><dt>{d.address}</dt><dd>{addrShort(p.affected_location)}</dd></div>}
              <div className="os-kv__full"><dt>{d.originator}</dt><dd>{p.originator}{p.status_change_reason ? ` · ${p.status_change_reason}` : ''}</dd></div>
            </dl>
            <Tmf>affectedNumberOfServices · rootCauseResource · troubleTicket (TMF621 в CRM) · responsibleParty</Tmf>
          </section>
        </div>
        <div>
          <section className="a-card os-list">
            <h3 className="a-h3">{d.mainAlarm} <span className="a-count">{p.alarms.length}</span></h3>
            <ul>
              {p.alarms.map((a: any) => (
                <li key={a.id} className="os-row">
                  <span className={`os-ico is-${SEV_TONE[a.severity]}`}><Icon name={a.state === 'cleared' ? 'check' : 'alert'} /></span>
                  <span className="os-row__m"><b className="os-row__t">{a.problem ?? a.cause}{a.root ? ' · root' : ''}</b><small className="w-mono">{a.object} · {hm(a.raised)}{a.cleared ? ` → ${hm(a.cleared)}` : ''}</small>
                    {a.planned_outage === 'OutOfService' && <small className="os-bad">OutOfService · {d.outOfService} {a.change_request}</small>}</span>
                  <span className="os-row__r"><span className={`w-tag w-tag--${SEV_TONE[a.severity]}`}>{a.state === 'cleared' ? 'cleared' : a.severity}</span>
                    {!a.ack && can && a.state !== 'cleared' ? <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy} onClick={() => act('ack_alarm', { alarm_id: a.id })}>{d.doAck}</button> : <small>{a.ack ? d.ack : d.notAck}</small>}</span>
                </li>
              ))}
            </ul>
          </section>
          {(p.mass || p.root_cause_resource) && (
            <section className="a-card os-list">
              <h3 className="a-h3">{d.zone}</h3>
              <ul>
                {p.root_cause_resource && <li><a className="os-row" {...link(go, /^DAL-ONT/.test(p.root_cause_resource) ? { page: 'equipment', id: p.root_cause_resource } : { page: 'network' })}>
                  {/^DAL-ONT/.test(p.root_cause_resource) ? <span className="os-ico os-ico--pic"><Pic3d name="ont" size={30} /></span> : <span className="os-ico is-bad"><Icon name="odf" /></span>}
                  <span className="os-row__m"><b className="os-row__t w-mono">{p.root_cause_resource}</b><small>{p.affected.map((s: any) => s.order_id ?? s.id).filter(Boolean).join(', ')}</small></span><Icon name="arrow" /></a></li>}
                <li><a className="os-row" {...link(go, { page: 'map' })}><span className="os-ico"><Icon name="route" /></span><span className="os-row__m"><b className="os-row__t">{d.scheme}</b><small>{d.schemeSub}</small></span><Icon name="arrow" /></a></li>
              </ul>
            </section>
          )}
          {p.ticket_list?.length > 0 && (
            <section className="a-card os-list" data-testid="tickets">
              <h3 className="a-h3">{d.ticketList} <span className="a-count">{p.ticket_list.length}</span></h3>
              <ul>{p.ticket_list.map((t: any) => <li key={t.ticket_id} className="os-row"><span className="os-row__m"><b className="os-row__t w-mono">{t.ticket_id}</b><small>{t.status}{t.duplicate ? ` · ${d.dup}` : ''} · {dmhm(t.received_at)}</small></span></li>)}</ul>
              <Tmf>ServiceProblem.troubleTicket — TroubleTicket TMF621 ведёт CRM</Tmf>
            </section>
          )}
          {p.work_order && (
            <section className="a-card os-list">
              <a className="os-row" {...link(go, { page: 'work', id: p.work_order.id })}><span className="os-ico"><Icon name="user" /></span>
                <span className="os-row__m"><b className="os-row__t">{d.wo}: <span className="w-mono">{p.work_order.id}</span></b><small>{p.responsible ?? ''}</small></span><span className="w-tag w-tag--info">{p.work_order.state}</span></a>
            </section>
          )}
        </div>
      </div>
      <p className="os-note">{d.resolvedNote}</p>
      {can && (open || p.status === 'resolved') && (
        <div className="os-actions">
          {p.status === 'resolved'
            ? <><button type="button" className="a-btn a-btn--primary" disabled={!!busy} onClick={() => act('close')}>{d.closeTest}</button><small className="w-muted">{d.closeHint}</small></>
            : <>
              {p.status !== 'inProgress' && <button type="button" className="a-btn a-btn--primary" disabled={!!busy} onClick={() => act('accept')}>{d.accept}</button>}
              {!woActive && <button type="button" className={`a-btn ${p.status === 'inProgress' ? 'a-btn--primary' : 'a-btn--ghost'}`} disabled={!!busy} onClick={() => act('call_out')}>{d.callOut}</button>}
              <button type="button" className="a-btn a-btn--ghost" disabled={!!busy || !p.can_resolve} title={p.can_resolve ? undefined : d.cant_resolve} onClick={() => act('resolve')}>{d.markResolved}</button>
              <button type="button" className="a-btn a-btn--ghost" disabled={!!busy} onClick={() => setAsk('hold')}>{d.postpone}</button>
              <button type="button" className="a-btn a-btn--ghost" disabled={!!busy} onClick={() => setAsk('reject')}>{d.reject}</button>
              {p.can_false_alarm && <button type="button" className="a-btn a-btn--ghost" disabled={!!busy} onClick={() => act('false_alarm')}>{d.falseAlarm}</button>}
            </>}
          {!p.can_resolve && open && <small className="w-muted">{d.cant_resolve}</small>}
        </div>
      )}
      {ask && <ReasonDialog lang={lang} title={ask === 'hold' ? d.postpone : d.reject} onClose={() => setAsk('')}
        onSubmit={async (reason) => { await act(ask, { reason }); setAsk(''); }}>
        <p className="w-muted">{ask === 'hold' ? d.postponePh : d.rejectPh}</p>
      </ReasonDialog>}
    </>
  );
}

/* ═══════════════ 5. Ограничения и белый список ═══════════════ */
export function LimitsPage({ lang, snap, go, header }: { lang: Lang; snap: Snap; go: (r: Route) => void; header: H }) {
  const d = T[lang];
  const [data, err, reload] = useJson<any>('/api/oss/limits', snap.version);
  const [edit, setEdit] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const head = header(d.limits, <span>{d.limitRule}</span>);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const w = data.whitelist;
  return (
    <>
      {head}
      <div className="wf-stats os-stats2" role="list"><Stat n={data.limited.length} l={d.limitedNow} tone="warn" /><Stat n={data.lifted_week} l={d.liftedWeek} tone="ok" /></div>
      <p className="a-note os-info"><Icon name="info" />{d.notWelcome}</p>
      <Msg m={msg} />
      <div className="os-grid">
        <section className="a-card os-list" data-testid="whitelist">
          <h3 className="a-h3">{d.whitelist} <span className="a-count">{w.entries.length}</span></h3>
          <ul>{w.entries.map((e: any) => <li key={e.address} className="os-row"><span className="os-ico"><Icon name="signal" /></span><span className="os-row__m"><b className="os-row__t">{e.address}</b><small>{e.purpose}</small></span></li>)}</ul>
          <p className="os-sub">{fmt(d.wlApplied, { v: w.version, d: dm(w.applied_at) })}</p>
          <p className="w-muted os-small">{d.wlNote}</p>
          {canDo('whitelist_manage') && <button type="button" className="a-btn a-btn--ghost" onClick={() => setEdit(true)}>{d.editList}</button>}
          <h4 className="a-h4">{d.history}</h4>
          <ul className="os-hist">{w.history.map((h: any) => <li key={h.version}><b>v{h.version}</b><span>{dm(h.created_at)} · {h.count} {d.addresses}{h.note ? ` · ${h.note}` : ''}</span><small>{/^system:/.test(h.author) ? '' : String(h.author).replace(/\s*\([^)]*\)$/, '')}</small></li>)}</ul>
        </section>
        <section className="a-card os-list" data-testid="limited">
          <h3 className="a-h3">{d.limitedNow} <span className="a-count">{data.limited.length}</span></h3>
          {!data.limited.length && <p className="w-muted">{d.noLimited}</p>}
          <ul>
            {data.limited.map((l: any) => (
              <li key={l.id}><a className="os-row" {...link(go, { page: 'orders', id: l.order_id })}>
                <span className="os-ico is-warn"><Icon name="lock" /></span>
                <span className="os-row__m"><b className="os-row__t">{addrShort(l.addr)}{l.apartment ? `, ${d.apt} ${l.apartment}` : ''}</b>
                  <small><span className="w-mono">{l.id}</span> · {d.since} {dm(l.since)}{l.days != null ? ` · ${l.days} ${d.days}` : ''}</small></span>
                <span className="w-tag w-tag--warn">1 Мбит/с</span></a></li>
            ))}
          </ul>
          <p className="w-muted os-small">{d.autoLift}</p>
        </section>
      </div>
      <Tmf>Service.state = active, operatingStatus = limited (TMF638 v5.0.0); белый список — LogicalResource (TMF639, resourceVersion); применение — на BNG по line-id (TMF702)</Tmf>
      {edit && <WhitelistDialog d={d} entries={w.entries} onClose={() => setEdit(false)} onSave={async (entries, note) => {
        try { const j = await post('/api/oss/whitelist', { entries, note }); setMsg({ ok: true, text: j.message }); setEdit(false); reload(); }
        catch (e: any) { throw e; }
      }} />}
    </>
  );
}

function WhitelistDialog({ d, entries, onClose, onSave }: { d: Dict; entries: any[]; onClose: () => void; onSave: (e: any[], note: string) => Promise<void> }) {
  const [text, setText] = useState(entries.map((e) => `${e.address} — ${e.purpose}`).join('\n'));
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, []); // eslint-disable-line
  const parse = () => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [a, ...r] = l.split(/\s+[—–-]\s+/); return { address: a.trim(), purpose: r.join(' — ').trim() }; });
  return createPortal(
    <div className="u-dlg" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="u-dlg__box" role="dialog" aria-modal="true" aria-labelledby="os-wl-t">
        <header className="u-dlg__head"><h2 id="os-wl-t">{d.wlEdit}</h2><button type="button" className="u-dlg__x" onClick={onClose} aria-label={d.cancel}><Icon name="close" /></button></header>
        <form className="u-form" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await onSave(parse(), note.trim()); } catch (x: any) { setErr(x.message); } setBusy(false); }}>
          <label className="u-field"><span>{d.wlHint}</span><textarea ref={ref} rows={6} value={text} onChange={(e) => setText(e.target.value)} name="whitelist" spellCheck={false} className="w-mono" /></label>
          <label className="u-field"><span>{d.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} name="note" autoComplete="off" /></label>
          {err && <p className="u-err" role="alert">{err}</p>}
          <footer className="u-dlg__foot">
            <button type="button" className="a-btn a-btn--ghost" onClick={onClose}>{d.cancel}</button>
            <button type="submit" className="a-btn a-btn--primary" disabled={busy}>{busy ? '…' : d.save}</button>
          </footer>
        </form>
      </div>
    </div>, document.body);
}

/* ═══════════════ 6. Загрузки и расхождения ═══════════════ */
export function UploadsPage({ lang, snap, user, tab, go, header }: { lang: Lang; snap: Snap; user: User; tab?: string; go: (r: Route) => void; header: H }) {
  const d = T[lang];
  const [data, err, reload] = useJson<any>('/api/oss/uploads', snap.version);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [type, setType] = useState('invoice');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState('');
  const [drag, setDrag] = useState(false);
  const cur = tab === 'dsc' || tab === 'catalog' || tab === 'ro' || tab === 'cr' ? tab : 'up';
  const head = header(user.role_id === 'engineer' ? d.uploads : d.uploadsFull, <span>{d.autoNote}</span>);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const openN = data.discrepancies.filter((x: any) => x.state === 'open').length;
  const canUp = canDo('upload_document'), canDsc = canDo('discrepancy_resolve');
  const send = async () => {
    if (!file) return;
    setBusy('up'); setMsg(null);
    try {
      const xlsx = /\.xlsx$/i.test(file.name);
      const b64 = xlsx ? await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(file); }) : '';
      const j = await post('/api/oss/uploads', { doc_type: type, file_name: file.name, ...(xlsx ? { content_base64: b64 } : { content: await file.text() }) }); setMsg({ ok: true, text: `${j.upload_id}: ${j.message}` }); setFile(null); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const decide = async (id: string, decision: string) => {
    setBusy(id + decision); setMsg(null);
    try { const j = await post(`/api/oss/discrepancy/${id}`, { decision }); setMsg({ ok: true, text: `${id}: ${j.message}` }); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const UP_TONE: Record<string, string> = { parsing: 'info', done: 'ok', done_with_discrepancies: 'warn', error: 'bad', uploaded: 'info' };
  const tpl = data.templates.find((x: any) => x.type === type);
  return (
    <>
      {head}
      <div className="w-seg os-seg" role="group" aria-label={d.uploadsFull}>
        <button type="button" className={cur === 'up' ? 'is-on' : ''} aria-pressed={cur === 'up'} onClick={() => go({ page: 'uploads' })}>{d.upTab}</button>
        <button type="button" className={cur === 'dsc' ? 'is-on' : ''} aria-pressed={cur === 'dsc'} onClick={() => go({ page: 'uploads', id: 'dsc' })}>{d.dscTab} · {openN}</button>
        <button type="button" className={cur === 'catalog' ? 'is-on' : ''} aria-pressed={cur === 'catalog'} onClick={() => go({ page: 'uploads', id: 'catalog' })}>{d.catTab}</button>
        <button type="button" className={cur === 'ro' ? 'is-on' : ''} aria-pressed={cur === 'ro'} onClick={() => go({ page: 'uploads', id: 'ro' })}>{d.roTab}</button>
        <button type="button" className={cur === 'cr' ? 'is-on' : ''} aria-pressed={cur === 'cr'} onClick={() => go({ page: 'uploads', id: 'cr' })}>{d.crTab}</button>
      </div>
      <Msg m={msg} />
      {cur === 'catalog' ? <CatalogPanel lang={lang} snap={snap} /> : cur === 'ro' ? <ResourceOrdersPanel lang={lang} snap={snap} /> : cur === 'cr' ? <ChangeRequestsPanel lang={lang} snap={snap} /> : cur === 'up' ? <>
        {canUp && (
          <section className={`a-card os-drop ${drag ? 'is-drag' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) setFile(f); }} data-testid="drop">
            <div className="os-drop__ico"><Icon name="download" /></div>
            <b className="os-drop__t">{d.dropT}</b>
            <small className="w-muted">{d.dropS}</small>
            <div className="os-drop__form">
              <label className="u-field"><span>{d.docType}</span>
                <select value={type} onChange={(e) => setType(e.target.value)} name="doc_type">
                  {data.types.map((t: any) => <option key={t.type} value={t.type} disabled={!t.supported}>{t.name}{t.supported ? '' : ` — ${d.notYet}`}</option>)}
                </select></label>
              <label className="u-field"><span>{d.fileX}</span>
                <input type="file" accept=".xlsx,.csv,.txt,text/csv" name="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
              <button type="button" className="a-btn a-btn--primary" disabled={!file || !!busy} onClick={send}>{busy === 'up' ? '…' : d.send}</button>
            </div>
            {tpl && <small className="w-muted">{d.template}: <a href={`/api/oss/template/${tpl.type}`} download className="w-mono">{tpl.columns.join(';')}</a> · {tpl.about}</small>}
          </section>
        )}
        <section className="a-card os-list" data-testid="uploads">
          <ul>
            {data.uploads.map((u: any) => (
              <li key={u.id} className="os-row os-row--top">
                <span className="os-ico"><Icon name="log" /></span>
                <span className="os-row__m">
                  <span className="os-row__k"><b className="w-mono">{u.id}</b><span className={`w-tag w-tag--${UP_TONE[u.state]}`}>{d.up[u.state]}</span></span>
                  <b className="os-row__t os-wrap">{u.title}</b>
                  <small>{u.type_name} · <span className="w-mono">{u.file_name}</span></small>
                  {u.state === 'parsing' ? <span className="os-prog"><i /></span> : <span className="os-res">{u.result?.summary}{u.result?.discrepancies?.length ? ` · ${d.dscTab.toLowerCase()}: ${u.result.discrepancies.length}` : ''}{u.result?.errors?.length ? ` · ${d.errors.toLowerCase()}: ${u.result.errors.length}` : ''}</span>}
                  {u.result?.errors?.length > 0 && <small className="os-bad">{u.result.errors.slice(0, 3).join('; ')}</small>}
                  <small className="w-muted">{String(u.author).replace(/\s*\([^)]*\)$/, '')} · {dmhm(u.created_at)}</small>
                </span>
              </li>
            ))}
          </ul>
          <Tmf>Загрузка — расширение (ближайший аналог importJob TMF634); сверка по TAM 7.2: новое — создать, совпало — обновить, расхождение — исключение</Tmf>
        </section>
      </> : <>
        {!data.discrepancies.length && <section className="a-card"><p className="w-muted">{d.noDsc}</p></section>}
        {data.discrepancies.map((x: any) => (
          <section key={x.id} className={`a-card os-dsc ${x.state === 'open' ? 'is-open' : ''}`} data-dsc={x.id}>
            <div className="os-row__k"><b className="w-mono">{x.id}</b><span className={`w-tag w-tag--${x.state === 'open' ? 'bad' : 'ok'}`}>{x.state === 'open' ? d.dscOpen : d.dscDone}</span></div>
            <h3 className="os-dsc__t w-mono">{x.resource_id}</h3>
            <small className="w-muted">{x.source} · {dmhm(x.created_at)}</small>
            <dl className="os-kv os-kv--1">
              <div><dt>{d.inAcc}</dt><dd>{x.in_account}</dd></div>
              <div><dt>{d.inSrc}</dt><dd className={x.state === 'open' ? 'os-bad' : ''}>{x.in_source}</dd></div>
            </dl>
            {x.state === 'open' ? (canDsc && (
              <div className="os-actions">
                <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!!busy || !x.can_fix_account} title={x.can_fix_account ? undefined : d.fixAccNo} onClick={() => decide(x.id, 'fix_account')}>{d.fixAcc}</button>
                <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy} onClick={() => decide(x.id, 'fix_network')}>{d.fixNet}</button>
                <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy} onClick={() => decide(x.id, 'accept')}>{d.acceptAs}</button>
              </div>
            )) : <p className="os-ok">{x.decision_label}{x.work_order_id && <> · <a {...link(go, { page: 'work', id: x.work_order_id })} className="w-mono">{x.work_order_id}</a></>} · {String(x.decided_by ?? '').replace(/\s*\([^)]*\)$/, '')}</p>}
          </section>
        ))}
        <Tmf>Расхождение учёта — расширение («исключение при сверке», TAM 7.2); «наряд на сеть» — WorkOrder TMF697 в WFM</Tmf>
      </>}
    </>
  );
}

/* ═══════════════ 10. Обзор для руководителя ═══════════════ */
export function OverviewPage({ lang, snap, header }: { lang: Lang; snap: Snap; header: H }) {
  const d = T[lang];
  const [data, err] = useJson<any>('/api/oss/overview', snap.version);
  const head = header(d.overview, <span>{d.today}, {new Date().toLocaleDateString(lang === 'kk' ? 'kk-KZ' : 'ru-RU', { day: 'numeric', month: 'long' })}</span>);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const k = data.kpi, c = data.coverage, o = data.ont;
  const mName = MONTHS[lang][new Date().getMonth()];
  const max = Math.max(1, ...data.weeks.map((w: any) => w.no_visit + w.visit));
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
  const avg = (m: number | null) => (m == null ? d.noData : m < 120 ? `${Math.round(m)} ${d.min}` : m < 2880 ? `${(m / 60).toFixed(1).replace('.', ',')} ${d.h}` : `${(m / 1440).toFixed(1).replace('.', ',')} ${lang === 'kk' ? 'күн' : 'дн.'}`);
  const onts: Array<[string, number, string]> = [[d.flatBusy, o.busy, 'var(--a-brand)'], [d.flatIdle, o.idle, 'var(--a-light)'], [d.stock, o.stock, '#5BAFF9'], [d.holders, o.holders, '#E0A042'], [d.broken, o.broken, '#C02626']];
  const ontMax = Math.max(1, ...onts.map((x) => x[1]));
  const probMax = Math.max(1, data.problem_types.optics + data.problem_types.equipment);
  return (
    <>
      {head}
      <p className="a-note os-ro"><Icon name="lock" />{d.readonly}</p>
      <div className="wf-stats os-stats6" role="list">
        <Stat n={k.active} l={d.activeSubs} />
        <Stat n={k.conn_month} l={fmt(d.connMonth, { m: mName })} sub={`${k.no_visit_share}% ${d.noVisitShare}`} />
        <Stat n={k.ont_idle} l={d.ontIdle} sub={d.ontIdleSub} />
        <Stat n={k.limited} l={d.limitedN} tone="warn" />
        <Stat n={k.open_faults} l={d.openFaults} tone={k.open_faults ? 'bad' : ''} sub={k.open_mass ? fmt(d.openFaultsSub, { n: k.open_mass, s: k.open_mass_services }) : undefined} />
        <Stat n={k.in_time_pct == null ? '—' : `${k.in_time_pct}%`} l={d.inTime} tone="ok" />
      </div>
      {data.fulfilment && (
        <section className="a-card" data-testid="fulfilment">
          <h3 className="a-h3">{d.ful}</h3>
          <div className="wf-stats os-stats6" role="list">
            <Stat n={data.fulfilment.in_progress} l={d.inProg} />
            <Stat n={data.fulfilment.failed_held} l={d.failHeld} tone={data.fulfilment.failed_held ? 'bad' : ''} />
            <Stat n={data.fulfilment.jeopardy} l={d.jeop} tone={data.fulfilment.jeopardy ? 'warn' : ''} />
            <Stat n={data.fulfilment.degraded} l={d.degraded} tone={data.fulfilment.degraded ? 'warn' : ''} />
            <Stat n={data.fulfilment.test_violations} l={d.testViol} />
          </div>
          <h3 className="a-h3">{d.byKind}</h3>
          {Object.entries(data.fulfilment.by_kind as Record<string, number>).map(([k, v]) => {
            const mx = Math.max(1, ...Object.values(data.fulfilment.by_kind as Record<string, number>));
            return <Hbar key={k} l={d.kinds[k] ?? k} v={String(v)} w={(v / mx) * 100} color="var(--a-brand)" />;
          })}
          <Tmf>Файл 08, метрики 1, 2, 3, 5, 13, 14: ServiceOrder.state (inProgress, failed, held), action и основание, jeopardyAlert, Service.operatingStatus degraded / failed, ServiceTest.testMeasure.ruleViolation</Tmf>
        </section>
      )}
      <div className="os-grid">
        <section className="a-card" data-testid="weeks">
          <h3 className="a-h3">{d.connWeeks}</h3>
          <div className="os-bars" role="img" aria-label={data.weeks.map((w: any) => `${d.wk}${w.week}: ${w.no_visit} ${d.noVisitShare}, ${w.visit} ${d.withVisit}`).join('; ')}>
            {data.weeks.map((w: any) => (
              <div key={w.week} className="os-bars__c">
                <b>{w.no_visit + w.visit}</b>
                <div className="os-bars__s" style={{ height: `${((w.no_visit + w.visit) / max) * 100}%` }}>
                  <i style={{ flexGrow: w.visit, background: 'var(--a-brand)' }} /><i style={{ flexGrow: w.no_visit, background: '#5BAFF9' }} />
                </div>
                <small>{d.wk}{w.week}</small>
              </div>
            ))}
          </div>
          <div className="os-legend"><span><i style={{ background: '#5BAFF9' }} />{d.noVisitShare}</span><span><i style={{ background: 'var(--a-brand)' }} />{d.withVisit}</span></div>
          <dl className="os-kv">
            <div><dt>{d.avgConn} · {d.noVisitShare}</dt><dd><b>{avg(data.avg_min.no_visit)}</b></dd></div>
            <div><dt>{d.avgConn} · {d.withVisit}</dt><dd><b>{avg(data.avg_min.visit)}</b></dd></div>
          </dl>
        </section>
        <div>
          <section className="a-card">
            <h3 className="a-h3">{d.coverage}</h3>
            <Hbar l={d.coverage} v={`${pct(c.covered, c.addresses)}%`} w={pct(c.covered, c.addresses)} color="var(--a-brand)" />
            <Hbar l={d.portsLoad} v={`${pct(c.busy, c.ports)}%`} w={pct(c.busy, c.ports)} color="#1579E6" />
            <small className="w-muted">{c.covered} {d.of} {c.addresses} {d.addresses} · {c.busy} {d.of} {c.ports} {d.outs} · {d.olts} {c.olts} · {d.boxes} {c.boxes} · {d.poles} {c.poles}</small>
          </section>
          <section className="a-card">
            <h3 className="a-h3">{d.ontWhere}</h3>
            {onts.map(([l, n, col]) => <Hbar key={l} l={l} v={String(n)} w={(n / ontMax) * 100} color={col} />)}
          </section>
          <section className="a-card">
            <h3 className="a-h3">{d.probTypes}</h3>
            <Hbar l={d.optics} v={String(data.problem_types.optics)} w={(data.problem_types.optics / probMax) * 100} color="#C02626" />
            <Hbar l={d.hw} v={String(data.problem_types.equipment)} w={(data.problem_types.equipment / probMax) * 100} color="#E0A042" />
          </section>
        </div>
      </div>
      <Tmf>Метрики — файл 08: TMF641 state/jeopardyAlert, TMF638 operatingStatus, TMF639 usageState/place, TMF645 appointmentRequired, TMF656 status/priority</Tmf>
    </>
  );
}
function Hbar({ l, v, w, color }: { l: string; v: string; w: number; color: string }) {
  return <div className="os-hbar"><span className="os-hbar__l">{l}</span><span className="os-hbar__t"><i style={{ width: `${Math.max(0, Math.min(100, w))}%`, background: color }} /></span><b className="os-hbar__v">{v}</b></div>;
}

/* ═══════════════ «Нет доступа» и «Ещё» (мобильное меню) ═══════════════ */
export function NoAccess({ title, text }: { title: string; text: string }) {
  return <section className="a-card os-noacc" role="alert"><span className="os-ico is-mute"><Icon name="lock" /></span><h2>{title}</h2><p className="w-muted">{text}</p></section>;
}

/* ═══════════════ 3а. Схема села: 3D-макет Маншук (исполнительная схема ВОЛС) и живая схема из учёта ═══════════════ */
export function SchemePage({ lang, header, live, focus }: { lang: Lang; header: H; live: ReactNode; focus?: string }) {
  const kk = lang === 'kk';
  // переход с фокусом (из «Обзора сети»: ОРК или территория) — сразу живая карта из учёта
  const [tab, setTab] = useState<'3d' | 'live'>(() => (focus || localStorage.getItem('dalacom-scheme-tab') === 'live' ? 'live' : '3d'));
  useEffect(() => { if (focus) setTab('live'); }, [focus]);
  const pick = (t: '3d' | 'live') => { setTab(t); localStorage.setItem('dalacom-scheme-tab', t); };
  const seg = (
    <div className="w-seg os-seg--hero" role="group" aria-label={kk ? 'Ауыл сызбасы' : 'Схема села'}>
      <button type="button" className={tab === '3d' ? 'is-on' : ''} aria-pressed={tab === '3d'} onClick={() => pick('3d')}>{kk ? '3D-макет' : '3D-макет'}</button>
      <button type="button" className={tab === 'live' ? 'is-on' : ''} aria-pressed={tab === 'live'} onClick={() => pick('live')}>{kk ? 'Тірі сызба' : 'Живая схема'}</button>
    </div>
  );
  return (
    <>
      {header(kk ? 'Ауыл сызбасы' : 'Схема села',
        <span>{tab === '3d'
          ? (kk ? 'Маншұқ · GPON желісі: шкафтар, тіректер, құдықтар, кабельдер мен үйлер · нысанды басыңыз — OLT-ге дейінгі тізбек жанады'
            : 'Маншук · сеть GPON: шкафы, опоры, колодцы, кабели и дома · нажмите на объект — подсветится цепочка до OLT')
          : (kk ? 'Үйлер, ОРК, OLT және коммутатор — есептен, нүктені картада немесе GPS арқылы қоюға болады' : 'Дома, ОРК, OLT и коммутатор из учёта · точку можно поставить на карте или по GPS')}</span>, seg)}
      {tab === '3d'
        ? <div className="os-scheme"><iframe src="scheme/manshuk.html?nointro=1" title={kk ? 'Маншұқ · GPON желісі, 3D-макет' : 'Маншук · сеть GPON, 3D-макет'} allow="fullscreen" /></div>
        : live}
    </>
  );
}
