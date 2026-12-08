/**
 * Наряды (WFM, TMF697 / TMF713 / TMF646).
 *   Монтажник — «Мой день»: текущий наряд, этапы (принял → в пути → на месте → работа), чек-лист закрытия
 *   (скан порта и ONT, фото до/после, материалы, подпись абонента). «Выполнено» доступно, только когда собрано всё.
 *   Руководитель полевой службы — доска: цифры дня, исключения с предложением системы, полосы бригады по часам.
 *   Остальные видят доску и карточки без кнопок.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import { canDo, type User } from './handbook.tsx';
import { toHash, type Route, type Snap } from './useLive.ts';
import type { Lang } from './i18n.ts';

const D = {
  ru: {
    title_my: 'Мой день', title_board: 'Наряды', sub_my: 'Ваши наряды на сегодня. Закрыть наряд можно, когда собраны все данные.',
    sub_board: 'Доска руководителя полевой службы: назначение автоматическое, вы разбираете только исключения.',
    now: 'Сейчас', next: 'Следующий', later: 'Ещё сегодня', upcoming: 'Ближайшие дни', none_today: 'На сегодня нарядов нет.', all_done: 'Все наряды на сегодня закрыты. Новые появятся здесь сами, как только система их назначит.',
    materials: 'Материалы на руках', onts: 'ONT на руках', to_return: 'Сдать на склад', low: 'мало', min: 'норма', none: 'нет',
    stats_today: 'Нарядов сегодня', stats_work: 'В работе', stats_na: 'Не назначено', stats_risk: 'Угроза срыва', stats_done: 'Выполнено',
    exceptions: 'Исключения', no_exc: 'Исключений нет: всё назначено и идёт по плану.', crew: 'Монтажники сегодня', all: 'Все наряды',
    auto_hint: 'Назначение автоматическое; здесь — только то, что система не решила сама',
    reassign: 'Переназначить', assign_manual: 'Назначить вручную', tomorrow: 'Перенести на завтра', back_auto: 'Вернуть в автоназначение',
    instead: 'вместо {n}', free_at: 'свободен в {t}', km: '{k} км', skill_l: 'навык «{s}», {l}', load_h: 'загрузка за день {h} ч', ont_hand: 'ONT на руках',
    sk: { ftth_install: 'Подключение FTTH', ftth_repair: 'Ремонт FTTH', fiber_splice: 'Сварка волокна', survey: 'Обследование' } as Record<string, string>,
    lvl: { trainee: 'стажёр', regular: 'специалист', senior: 'старший' } as Record<string, string>,
    nobody: 'Нет свободного монтажника с навыком «{s}»', busy: 'занят', until: 'до {d}', wait_crm: 'Новое время визита согласует CRM с абонентом',
    s_onsite: 'На месте', s_enroute: 'В пути', s_free: 'Свободен до {t}', s_off: 'Не в смене', s_free_all: 'Свободен',
    lg: { install: 'Монтаж', repair: 'Ремонт', outage: 'Авария', replace: 'Замена', survey: 'Обследование' } as Record<string, string>,
    k_not_assigned: 'Не назначено', k_held: 'Отложен', k_failed: 'Не выполнен', k_risk: 'Угроза срыва', k_off_zone: 'Отметка вне адреса', k_overuse: 'Перерасход материалов',
    proposal: 'Система предлагает', assign: 'Назначить', manual: 'Вручную', hold: 'Отложить', auto: 'Автоназначение', no_free: 'Свободных с нужным навыком нет',
    absent: { vacation: 'отпуск', sick: 'больничный', training: 'обучение' } as Record<string, string>, load: 'загрузка', at_now: 'сейчас',
    st: { accepted: 'Принял', enroute: 'В пути', onsite: 'На месте', started: 'Работа', finished: 'Закрыт' } as Record<string, string>,
    go_accept: 'Принять наряд', go_enroute: 'Выехал — в пути', go_onsite: 'Я на месте', go_start: 'Начать работу',
    complete: 'Выполнено', left: 'Осталось: {n}', no_client: 'Абонента нет', fail: 'Не выполнено', need_info: 'Нужна информация',
    pickup: 'Сначала получите ONT на складе под этот заказ — кладовщик выдаст его на вас.',
    checklist: 'Чек-лист закрытия', scan_ph: 'Отсканируйте QR или введите вручную', save: 'Сохранить', take: 'Сфотографировать', retake: 'Ещё фото',
    sign_here: 'Подпись абонента', clear: 'Очистить', note_ph: 'Что найдено: ОРК, свободный порт, особенности', reason: 'Причина',
    reason_ph: 'Например: нет доступа в подъезд', send: 'Отправить', cancel: 'Отмена', close: 'Закрыть', open: 'Открыть',
    visit: 'Визит', order: 'Заказ', address: 'Адрес', customer: 'Абонент', port: 'Порт', ont: 'ONT', assignee: 'Исполнитель', method_auto: 'авто', method_manual: 'вручную',
    tmf: 'TMF697 WorkOrder', back: 'Ко всем нарядам', apt: 'кв.', planned: 'норматив', min_u: 'мин', geo_far: 'вне адреса: {m} м', geo_ok: '{m} м до адреса',
    state_reason: 'Причина', jeo: 'Угроза срыва', pick_inst: 'Монтажник', time: 'Время', who: 'Записывается от вашего имени', read_only: 'Просмотр: менять может руководитель полевой службы.',
    issue_mat: 'Выдать материалы', issued: 'Выдано', qty: 'Количество',
    mat_title: 'Материалы', on_hands: 'На руках', low_stock: 'Ниже минимума — заявка на склад создана', get_stock: 'Получить на складе (скан)',
    get_stock_how: 'Подойдите к складу: кладовщик сканирует QR на ONT и выдаёт его на вас под заказ, расходники — по количеству. Выдача сразу появится здесь.',
    nothing_to_pick: 'Под ваши наряды получать ничего не нужно.',
  },
  kk: {
    title_my: 'Менің күнім', title_board: 'Нарядтар', sub_my: 'Бүгінгі нарядтарыңыз. Барлық дерек жиналғанда ғана жабуға болады.',
    sub_board: 'Далалық қызмет басшысының тақтасы: тағайындау автоматты, сіз тек ерекшеліктерді шешесіз.',
    now: 'Қазір', next: 'Келесі', later: 'Бүгін тағы', upcoming: 'Жақын күндер', none_today: 'Бүгінге наряд жоқ.', all_done: 'Бүгінгі нарядтардың бәрі жабылды. Жаңалары жүйе тағайындағанда осында өзі шығады.',
    materials: 'Қолдағы материалдар', onts: 'Қолдағы ONT', to_return: 'Қоймаға тапсыру', low: 'аз', min: 'норма', none: 'жоқ',
    stats_today: 'Бүгінгі нарядтар', stats_work: 'Жұмыста', stats_na: 'Тағайындалмаған', stats_risk: 'Бұзылу қаупі', stats_done: 'Орындалды',
    exceptions: 'Ерекшеліктер', no_exc: 'Ерекшелік жоқ: бәрі тағайындалған, жоспар бойынша.', crew: 'Бүгінгі монтажшылар', all: 'Барлық нарядтар',
    auto_hint: 'Тағайындау автоматты; мұнда — тек жүйе өзі шешпегені',
    reassign: 'Қайта тағайындау', assign_manual: 'Қолмен тағайындау', tomorrow: 'Ертеңге ауыстыру', back_auto: 'Автотағайындауға қайтару',
    instead: '{n} орнына', free_at: '{t} бос', km: '{k} км', skill_l: '«{s}» дағдысы, {l}', load_h: 'күндік жүктеме {h} сағ', ont_hand: 'ONT қолында',
    sk: { ftth_install: 'FTTH қосу', ftth_repair: 'FTTH жөндеу', fiber_splice: 'Талшықты дәнекерлеу', survey: 'Мекенжайды зерттеу' } as Record<string, string>,
    lvl: { trainee: 'тағылымдамашы', regular: 'маман', senior: 'аға маман' } as Record<string, string>,
    nobody: '«{s}» дағдысы бар бос монтажшы жоқ', busy: 'бос емес', until: '{d} дейін', wait_crm: 'Келудің жаңа уақытын CRM абонентпен келіседі',
    s_onsite: 'Орнында', s_enroute: 'Жолда', s_free: '{t} дейін бос', s_off: 'Ауысымда емес', s_free_all: 'Бос',
    lg: { install: 'Монтаж', repair: 'Жөндеу', outage: 'Апат', replace: 'Ауыстыру', survey: 'Зерттеу' } as Record<string, string>,
    k_not_assigned: 'Тағайындалмаған', k_held: 'Кейінге қалдырылды', k_failed: 'Орындалмады', k_risk: 'Бұзылу қаупі', k_off_zone: 'Мекенжайдан тыс белгі', k_overuse: 'Материал артық жұмсалды',
    proposal: 'Жүйе ұсынады', assign: 'Тағайындау', manual: 'Қолмен', hold: 'Кейінге қалдыру', auto: 'Автотағайындау', no_free: 'Қажетті дағдысы бар бос маман жоқ',
    absent: { vacation: 'демалыс', sick: 'ауырып жатыр', training: 'оқу' } as Record<string, string>, load: 'жүктеме', at_now: 'қазір',
    st: { accepted: 'Қабылдады', enroute: 'Жолда', onsite: 'Орнында', started: 'Жұмыс', finished: 'Жабық' } as Record<string, string>,
    go_accept: 'Нарядты қабылдау', go_enroute: 'Шықтым — жолда', go_onsite: 'Мен орнындамын', go_start: 'Жұмысты бастау',
    complete: 'Орындалды', left: 'Қалды: {n}', no_client: 'Абонент жоқ', fail: 'Орындалмады', need_info: 'Ақпарат керек',
    pickup: 'Алдымен осы тапсырысқа ONT-ты қоймадан алыңыз — қоймашы сізге береді.',
    checklist: 'Жабу тізімі', scan_ph: 'QR-ды сканерлеңіз немесе қолмен енгізіңіз', save: 'Сақтау', take: 'Суретке түсіру', retake: 'Тағы сурет',
    sign_here: 'Абоненттің қолы', clear: 'Тазалау', note_ph: 'Не табылды: ОРК, бос порт, ерекшеліктер', reason: 'Себеп',
    reason_ph: 'Мысалы: подъезге кіру мүмкін емес', send: 'Жіберу', cancel: 'Бас тарту', close: 'Жабу', open: 'Ашу',
    visit: 'Бару', order: 'Тапсырыс', address: 'Мекенжай', customer: 'Абонент', port: 'Порт', ont: 'ONT', assignee: 'Орындаушы', method_auto: 'авто', method_manual: 'қолмен',
    tmf: 'TMF697 WorkOrder', back: 'Барлық нарядтарға', apt: 'пәт.', planned: 'норматив', min_u: 'мин', geo_far: 'мекенжайдан тыс: {m} м', geo_ok: 'мекенжайға дейін {m} м',
    state_reason: 'Себеп', jeo: 'Бұзылу қаупі', pick_inst: 'Монтажшы', time: 'Уақыт', who: 'Сіздің атыңыздан жазылады', read_only: 'Қарау: өзгертуді далалық қызмет басшысы жасайды.',
    issue_mat: 'Материал беру', issued: 'Берілді', qty: 'Саны',
    mat_title: 'Материалдар', on_hands: 'Қолда', low_stock: 'Минимумнан төмен — қоймаға өтінім жасалды', get_stock: 'Қоймадан алу (сканерлеу)',
    get_stock_how: 'Қоймаға барыңыз: қоймашы ONT-тағы QR-ды сканерлеп, тапсырысқа сізге береді, шығын материалдары — саны бойынша. Беру осында бірден шығады.',
    nothing_to_pick: 'Нарядтарыңызға ештеңе алу керек емес.',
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
const CLOSE_KK: Record<string, string> = { scan_port: 'ОРК портының QR-ы', scan_ont: 'ONT сериялық нөмірі', photo_before: 'Жұмысқа дейінгі сурет', photo_after: 'Жұмыстан кейінгі сурет',
  signature: 'Абоненттің қолы', materials: 'Материалдарды есептен шығару', geo: 'Мекенжайда «орнындамын» белгісі', note: 'Не табылды (ОРК және бос порт)' };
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
/** Экраны WFM пакета: 8 «Мой день» и «Материалы» (монтажник), 9 «Наряды» (руководитель полевой службы), карточка наряда. */
export function WorkPage({ lang, snap, user, id, go, header, mode }: { lang: Lang; snap: Snap; user: User; id?: string; go: (r: Route) => void;
  header: (title: string, sub: ReactNode, right?: ReactNode) => ReactNode; mode: 'work' | 'myday' | 'materials' | 'board' }) {
  const d = D[lang];
  if (mode === 'work' && id) return <WoPage lang={lang} snap={snap} id={id} go={go} header={header} backTo={user.role_id === 'installer' ? 'myday' : 'board'} />;
  // Администратор смотрит «Мой день» и «Материалы» за монтажника INST-01
  const inst = user.role_id === 'installer' ? '' : '?installer=INST-01';
  if (mode === 'myday') return <MyDay lang={lang} snap={snap} go={go} q={inst} head={header(d.title_my, <span>{d.sub_my}</span>)} />;
  if (mode === 'materials') return <MaterialsPage lang={lang} snap={snap} q={inst} header={header} />;
  return <Board lang={lang} snap={snap} go={go} head={header(d.title_board, <span>{d.sub_board}</span>)} />;
}

/* ═══════════════ Материалы (экран 8 пакета) ═══════════════ */
function MaterialsPage({ lang, snap, q, header }: { lang: Lang; snap: Snap; q: string; header: (t: string, s: ReactNode, r?: ReactNode) => ReactNode }) {
  const d = D[lang];
  const [data, err] = useJson<any>(`/api/wfm/my${q}`, snap.version);
  const [pick, setPick] = useState(false);
  const head = header(d.mat_title, <span>{d.on_hands}{data ? ` · ${data.installer.name}` : ''}</span>);
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const low = data.materials.items.some((i: any) => i.low);
  const waiting = data.today.concat(data.upcoming).filter((v: any) => v.characteristic?.needs_pickup && ['acknowledged', 'inProgress', 'pending', 'held'].includes(v.state));
  return (
    <>
      {head}
      <div className="wf-matpage">
        <Materials lang={lang} m={data.materials} />
        {low && <p className="a-note wf-low" role="status"><Icon name="info" />{d.low_stock}</p>}
        <button type="button" className="a-btn a-btn--ghost" aria-expanded={pick} onClick={() => setPick((x) => !x)}><Icon name="ont" />{d.get_stock}</button>
        {pick && (
          <section className="a-card">
            <p className="w-muted">{d.get_stock_how}</p>
            {waiting.length ? <ul className="wf-list">{waiting.map((v: any) => <li key={v.id} className="wf-row wf-row--flat"><span className="wf-row__t">{hm(v.assignment?.start)}</span>
              <span className="wf-row__m"><b>{v.order_id} · {v.id}</b><small>{addrShort(v.address?.name)}{v.apartment ? `, ${d.apt} ${v.apartment}` : ''}</small></span><span className="w-tag w-tag--warn">ONT</span></li>)}</ul>
              : <p className="w-muted">{d.nothing_to_pick}</p>}
          </section>
        )}
        <p className="wf-tmf">ONT — Resource (TMF639) с relatedParty «держатель»; расходники — запас с количеством (расширение)</p>
      </div>
    </>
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
            <span>{lang === 'kk' ? MAT_KK[i.id] ?? i.name : i.name}</span>
            <b>{i.qty} {i.unit}</b>
            {i.low && <span className="w-tag w-tag--warn" title={`${d.min}: ${i.min_on_hand} ${i.unit}`}>{d.low}</span>}
          </li>
        ))}
      </ul>
      <h4 className="a-h4">{d.onts}</h4>
      {m.onts.length ? <ul>{m.onts.map((o: any) => <li key={o.serial}><a href={toHash({ page: 'equipment', id: o.serial })} className="w-mono">{o.serial}</a><small>{o.order_id}</small></li>)}</ul> : <p className="w-muted">{d.none}</p>}
      {m.to_return.length > 0 && <>
        <h4 className="a-h4">{d.to_return}</h4>
        <ul>{m.to_return.map((o: any) => <li key={o.serial}><a href={toHash({ page: 'equipment', id: o.serial })} className="w-mono">{o.serial}</a><small>{o.order_id}</small></li>)}</ul>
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
  const [dlg, setDlg] = useState<null | 'no_client' | 'fail' | 'need_info'>(null);
  const st = v.characteristic.stages ?? {};
  const mine = canDo('wfm_execute');
  const open = ['acknowledged', 'inProgress'].includes(v.state);
  const act = async (body: any, key = body.action) => {
    setBusy(key); setMsg(null);
    try { const j = await post(`/api/wfm/wo/${v.id}/act`, body); setMsg({ ok: true, text: j.message }); onChange(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const geoAct = (action: string) => {
    setBusy(action);
    if (!navigator.geolocation) { act({ action }); return; }
    navigator.geolocation.getCurrentPosition((p) => act({ action, lat: p.coords.latitude, lon: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }),
      () => act({ action }), { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 });
  };
  const nextStage = !st.accepted ? 'accept' : !st.enroute ? 'enroute' : !st.onsite ? 'onsite' : !st.started ? 'start' : null;
  const missing = v.required.filter((r: any) => !r.done);
  const pickup = v.characteristic.needs_pickup && !(v.ont && v.ont.status === 'issued' && v.ont.installer_id === v.assignment?.installer_id);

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
          onClick={() => (nextStage === 'enroute' || nextStage === 'onsite' ? geoAct(nextStage) : act({ action: nextStage }))} data-act={nextStage}>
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
                  {mine && open && st.started && !r.done && r.key !== 'geo' && <CheckInput k={r.key} v={v} lang={lang} busy={busy} act={act} />}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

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
  if (k === 'scan_port' || k === 'scan_ont') return c[k] ? <small className="w-mono">{c[k].value}</small> : null;
  if (k === 'photo_before' || k === 'photo_after') return c[k]?.length ? <span className="wf-thumbs">{c[k].map((p: any, i: number) => <img key={i} src={p.url} alt="" loading="lazy" />)}</span> : null;
  if (k === 'signature') return c.signature ? <span className="wf-thumbs"><img src={c.signature.url} alt="" className="is-sign" /></span> : null;
  if (k === 'materials') return c.materials ? <small>{Object.entries(c.materials.items).map(([m, q]) => `${lang === 'kk' ? MAT_KK[m] ?? m : NAME_RU[m] ?? m} ${q}`).join(', ')}
    {c.materials.overuse?.length ? <b className="a-warn"> · {D[lang].k_overuse.toLowerCase()}</b> : null}</small> : null;
  if (k === 'note') return c.note ? <small>{c.note.text}</small> : null;
  return null;
}
const MAT_RU: Record<string, string> = { 'MAT-DROP': 'Дроп-кабель', 'MAT-CONN': 'Коннектор SC/APC', 'MAT-ROSETTE': 'Оптическая розетка', 'MAT-PATCH': 'Патч-корд SC/APC 1 м', 'MAT-CLAMP': 'Анкерный зажим' };
const NAME_RU: Record<string, string> = { 'MAT-DROP': 'дроп, м', 'MAT-CONN': 'коннекторы', 'MAT-ROSETTE': 'розетка', 'MAT-PATCH': 'патч-корд', 'MAT-CLAMP': 'зажимы' };

function CheckInput({ k, v, lang, busy, act }: { k: string; v: any; lang: Lang; busy: string; act: (b: any, key?: string) => Promise<void> }) {
  const d = D[lang];
  const [val, setVal] = useState('');
  const [mat, setMat] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(v.spec.norm as Record<string, number>).map(([m, q]) => [m, String(q)])));
  if (k === 'scan_port' || k === 'scan_ont') {
    return (
      <form className="wf-in" onSubmit={(e) => { e.preventDefault(); if (val.trim()) act({ action: k, value: val.trim() }); }}>
        <input value={val} onChange={(e) => setVal(e.target.value)} placeholder={k === 'scan_port' ? 'DALACOM:PORT:ORK-…' : 'DALACOM:ONT:…'} aria-label={d.scan_ph}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} name={k} />
        <button type="submit" className="a-btn a-btn--ghost a-btn--sm" disabled={!val.trim() || busy === k}>{busy === k ? '…' : d.save}</button>
      </form>
    );
  }
  if (k === 'photo_before' || k === 'photo_after') return <PhotoInput v={v} k={k} lang={lang} busy={busy === k} act={act} />;
  if (k === 'signature') return <SignPad v={v} lang={lang} busy={busy === k} act={act} />;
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

/** Подпись пальцем на экране. */
function SignPad({ v, lang, busy, act }: { v: any; lang: Lang; busy: boolean; act: (b: any, key?: string) => Promise<void> }) {
  const d = D[lang];
  const ref = useRef<HTMLCanvasElement>(null);
  const [has, setHas] = useState(false);
  const drawing = useRef(false);
  useEffect(() => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    c.width = Math.round(r.width * 2); c.height = Math.round(r.height * 2);
    const g = c.getContext('2d')!;
    g.scale(2, 2); g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0F2629';
  }, []);
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  return (
    <div className="wf-sign">
      <canvas ref={ref} aria-label={d.sign_here} role="img"
        onPointerDown={(e) => { drawing.current = true; ref.current!.setPointerCapture(e.pointerId); const [x, y] = pos(e); const g = ref.current!.getContext('2d')!; g.beginPath(); g.moveTo(x, y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const [x, y] = pos(e); const g = ref.current!.getContext('2d')!; g.lineTo(x, y); g.stroke(); setHas(true); }}
        onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }} />
      <div className="wf-sign__bar">
        <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => { const c = ref.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height); setHas(false); }}>{d.clear}</button>
        <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!has || busy} onClick={async () => {
          const up = await post('/api/wfm/upload', { work_order: v.id, kind: 'signature', data: ref.current!.toDataURL('image/png') });
          await act({ action: 'signature', url: up.url }, 'signature');
        }}>{busy ? '…' : d.save}</button>
      </div>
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
  const lead = canDo('wfm_dispatch');
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="w-loading">…</div></>;
  const run = async (id: string, body: any) => {
    setMsg(null);
    try { const j = await post(`/api/wfm/wo/${id}/lead`, body); setMsg({ ok: true, text: j.message }); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
  };
  const s = data.stats;
  const KIND_OF: Record<string, string> = { 'WS-INSTALL-ONT': 'install', 'WS-MOVE': 'install', 'WS-REPAIR': 'repair', 'WS-OUTAGE': 'outage', 'WS-PLANNED': 'outage', 'WS-REPLACE-ONT': 'replace', 'WS-SURVEY': 'survey' };
  const KIND_TONE: Record<string, string> = { not_assigned: 'warn', held: 'warn', failed: 'bad', risk: 'bad', off_zone: 'warn', overuse: 'warn' };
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
        {[['stats_today', s.today, ''], ['stats_work', s.in_work, 'ok'], ['stats_na', s.not_assigned, s.not_assigned ? 'warn' : ''], ['stats_risk', s.risk, s.risk ? 'bad' : ''], ['stats_done', s.done_today, '']]
          .map(([k, n, tone]) => <div key={k as string} role="listitem" className={`wf-stat ${tone ? `is-${tone}` : ''}`}><b>{n as number}</b><span>{d[k as keyof Dict] as string}</span></div>)}
      </div>
      {msg && <p className={msg.ok ? 'wf-msg' : 'u-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}

      <section className="a-card" data-testid="wfm-exceptions">
        <h3 className="a-h3">{d.exceptions} <span className="a-count">{data.exceptions.length}</span></h3>
        <p className="wf-hint">{d.auto_hint}</p>
        {!data.exceptions.length && <p className="w-muted">{d.no_exc}</p>}
        <ul className="wf-exc">
          {data.exceptions.map((e: any) => {
            const p = e.proposal;
            const why = e.kind === 'risk' ? e.wo.jeopardy?.text : e.kind === 'overuse' ? e.wo.overuse.map((m: string) => (lang === 'kk' ? MAT_KK[m] : MAT_RU[m]) ?? m).join(', ')
              : e.kind === 'not_assigned' && !p ? fmt(d.nobody, { s: d.sk[e.wo.spec.skill] ?? e.skill_name }) + (e.blocked?.length ? ': ' + e.blocked.map((x: any) => `${x.name} — ${x.why === 'busy' ? d.busy : `${d.absent[x.why] ?? x.why}${x.until ? ' ' + fmt(d.until, { d: dm(x.until) }) : ''}`}`).join('; ') : '')
              : e.kind === 'held' ? `${e.wo.state_reason ?? ''}${e.wo.appointment?.status === 'failed' ? ` · ${d.wait_crm}` : ''}` : e.wo.state_reason ?? '';
            const visit = e.kind !== 'risk' && e.wo.appointment && e.wo.appointment.status !== 'cancelled' ? `${d.visit} ${dm(e.wo.appointment.start)} ${hm(e.wo.appointment.start)}` : null;
            return (
              <li key={e.kind + e.wo.id} className={`is-${KIND_TONE[e.kind]}`} data-kind={e.kind}>
                <div className="wf-exc__m">
                  <div className="wf-exc__top"><span className={`w-tag w-tag--${KIND_TONE[e.kind]}`}>{d[`k_${e.kind}` as keyof Dict] as string}</span>
                    <a className="wf-exc__id" href={toHash({ page: 'work', id: e.wo.id })} onClick={(ev) => { ev.preventDefault(); go({ page: 'work', id: e.wo.id }); }}>{e.wo.id}</a></div>
                  <b className="wf-exc__t">{e.wo.category} · {addrShort(e.wo.address?.name)}{e.wo.apartment ? `, ${d.apt} ${e.wo.apartment}` : ''}</b>
                  <small>{[visit, e.wo.assignment?.installer_name].filter(Boolean).join(' · ')}{why ? `${visit || e.wo.assignment ? ' — ' : ''}${why}` : ''}</small>
                </div>
                {p && (
                  <div className="wf-prop" data-testid="wfm-proposal">
                    <Icon name="user" />
                    <div>
                      <b>{d.proposal}: {p.installer_name}</b>
                      <small>{[p.replaces ? fmt(d.instead, { n: p.replaces }) : null, fmt(d.free_at, { t: `${p.same_time ? '' : dm(p.start) + ' '}${hm(p.start)}` }),
                        p.km != null ? fmt(d.km, { k: String(p.km).replace('.', ',') }) : null, fmt(d.skill_l, { s: d.sk[e.wo.spec.skill] ?? p.skill, l: d.lvl[p.level] ?? p.level }),
                        fmt(d.load_h, { h: String(Math.round(p.load_min / 6) / 10).replace('.', ',') }), p.ont_on_hands ? d.ont_hand : null].filter(Boolean).join(' · ')}</small>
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
            : `${d.absent[st.code] ?? st.code}${st.until ? ' ' + fmt(d.until, { d: dm(st.until) }) : ''}`;
          const tone = st.code === 'onsite' || st.code === 'enroute' ? 'ok' : st.code === 'free' ? 'free' : 'mute';
          return (
            <div key={c.id} className={`wf-lane ${c.absent ? 'is-absent' : ''}`}>
              <div className="wf-lane__who">
                <b>{c.name}</b>
                <small><i className={`wf-dot is-${tone}`} aria-hidden="true" />{stText}</small>
                <small className="wf-lane__meta">{c.absent ? '' : `${d.load} ${c.load_pct}%`}{c.materials.items.some((i: any) => i.low) ? <span className="w-tag w-tag--warn">{d.materials}: {d.low}</span> : null}</small>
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

      <section className="a-card a-card--table">
        <div className="a-card__bar"><h3 className="a-h3">{d.all} <span className="a-count">{data.all.length}</span></h3></div>
        <ul className="wf-list wf-list--pad">{data.all.slice().reverse().map((v: any) => <WoRow key={v.id} lang={lang} v={v} go={go} withDate />)}</ul>
      </section>

      {manual && <ManualDialog lang={lang} wo={manual} crew={data.crew} onClose={() => setManual(null)} onSubmit={async (b) => { await run(manual.id, b); setManual(null); }} />}
      {hold && <ReasonDialog lang={lang} title={`${d.hold}: ${hold.id}`} onClose={() => setHold(null)} onSubmit={async (reason) => { await run(hold.id, { action: 'hold', reason }); setHold(null); }} />}
    </>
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

/** Для диалога выдачи ONT: монтажник, на которого назначен наряд по заказу. */
export const assigneeOfOrder = (snap: Snap, orderId: string): string | null =>
  (snap.work_orders ?? []).find((w: any) => w.order_id === orderId && ['acknowledged', 'inProgress', 'pending', 'held'].includes(w.state))?.installer_id ?? null;
