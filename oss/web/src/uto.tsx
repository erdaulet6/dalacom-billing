/**
 * УТО: путь роутера по рукам и действия сотрудников.
 *   Кладовщик принимает партию по накладной → выдаёт инсталлятору под наряд заказа → инсталлятор ставит у абонента (акт монтажа)
 *   → снятый / неустановленный роутер инсталлятор сдаёт, кладовщик принимает (исправен / неисправен).
 * Каждая кнопка видна только тому, у кого есть право (TMF672), а в историю устройства пишется сотрудник, который нажал.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import { canDo } from './handbook.tsx';
import type { Snap } from './useLive.ts';
import { assigneeOfOrder } from './wfm.tsx';
import type { Lang } from './i18n.ts';

type Account = { login: string; name: string; role: string };
let accountsCache: Account[] | null = null;
function useAccounts() {
  const [acc, setAcc] = useState<Account[]>(accountsCache ?? []);
  useEffect(() => {
    if (accountsCache) return;
    fetch('/api/auth/accounts').then((r) => r.json()).then((j) => { if (j.ok) { accountsCache = j.accounts; setAcc(j.accounts); } }).catch(() => {});
  }, []);
  return acc;
}

const L = {
  ru: {
    flow_t: 'Как роутер идёт по рукам', flow_s: 'Каждый шаг делает свой сотрудник, основание — электронный документ системы, без бумаг. Кто нажал — тот и записан в истории устройства.',
    s1: 'Принят от поставщика', s1d: 'Кладовщик принимает партию: сканирует серийные номера, номер прихода присваивает система', s1doc: 'Электронный приход ПРХ-…',
    s2: 'Выдан инсталлятору', s2d: 'Кладовщик выдаёт роутер под конкретный заказ и конкретного инсталлятора', s2doc: 'Наряд WFM (TMF697)',
    s3: 'Установлен у абонента', s3d: 'Инсталлятор ставит роутер дома у абонента и подключает к порту ОРК', s3doc: 'Наряд WFM (TMF697)',
    s4: 'Инсталлятор вернул на склад', s4d: 'Снятый или неустановленный роутер; кладовщик проверяет и принимает обратно', s4doc: 'Заказ или наряд (TMF641 / TMF697)',
    r_store: 'Склад УТО', r_inst: 'Инсталлятор', r_inst_store: 'Инсталлятор → склад УТО',
    n_stock: 'на складе', n_field: 'у инсталляторов', n_inst: 'у абонентов', n_ret: 'на приёмке у кладовщика',
    you: 'Это делаете вы', only_view: 'Вы смотрите — менять может только роль, указанная на шаге.',
    a_receive: 'Принять партию', a_issue: 'Выдать инсталлятору', a_install: 'Подтвердить установку', a_return: 'Принять возврат', a_transfer: 'Переместить',
    wh: 'Склад', model: 'Модель', doc: 'Номер документа', count: 'Количество', serials: 'Серийные номера (по одному в строке)',
    serials_h: 'Пусто — номера присвоятся по порядку', by_count: 'По количеству', by_list: 'Списком серийных номеров',
    device: 'Устройство', order: 'Заказ', installer: 'Инсталлятор', cond: 'Состояние', ok: 'Исправен — снова можно выдавать', faulty: 'Неисправен — не выдаётся',
    to_wh: 'На склад', cancel: 'Отмена', save: 'Записать', close: 'Готово', saving: 'Записываем…',
    no_port: 'порт не зарезервирован', port: 'порт', none: 'Нет подходящих', who_rec: 'Будет записано от вашего имени',
    doc_auto: 'Бумаг не нужно: основание подставит система', basis_wo: 'Основание — наряд WFM по этому заказу (TMF697), система подставит сама. Бумаг не нужно.', basis_rcv: 'Номер прихода присвоит система (ПРХ-…). Бумаг не нужно.', basis_mv: 'Номер перемещения присвоит система (ПМ-…). Бумаг не нужно.', mine: 'выданы вам',
  },
  kk: {
    flow_t: 'Роутер кімнің қолынан өтеді', flow_s: 'Әр қадамды өз қызметкері жасайды, негізі — жүйенің электрондық құжаты, қағазсыз. Кім басса — құрылғы тарихында сол жазылады.',
    s1: 'Жеткізушіден қабылданды', s1d: 'Қоймашы партияны қабылдайды: сериялық нөмірлерді сканерлейді, кіріс нөмірін жүйе береді', s1doc: 'Электрондық кіріс ПРХ-…',
    s2: 'Инсталляторға берілді', s2d: 'Қоймашы роутерді нақты тапсырыс пен нақты инсталляторға береді', s2doc: 'WFM наряды (TMF697)',
    s3: 'Абонентке орнатылды', s3d: 'Инсталлятор роутерді абоненттің үйіне қойып, ОРК портына қосады', s3doc: 'WFM наряды (TMF697)',
    s4: 'Инсталлятор қоймаға қайтарды', s4d: 'Шешілген не орнатылмаған роутер; қоймашы тексеріп, кері қабылдайды', s4doc: 'Тапсырыс не наряд (TMF641 / TMF697)',
    r_store: 'Қоймашы', r_inst: 'Инсталлятор', r_inst_store: 'Инсталлятор → қоймашы',
    n_stock: 'қоймада', n_field: 'инсталляторларда', n_inst: 'абоненттерде', n_ret: 'қоймашының қабылдауында',
    you: 'Мұны сіз жасайсыз', only_view: 'Сіз қарап отырсыз — өзгертуді тек қадамда көрсетілген рөл жасай алады.',
    a_receive: 'Партияны қабылдау', a_issue: 'Инсталляторға беру', a_install: 'Орнатуды растау', a_return: 'Қайтаруды қабылдау', a_transfer: 'Ауыстыру',
    wh: 'Қойма', model: 'Модель', doc: 'Құжат нөмірі', count: 'Саны', serials: 'Сериялық нөмірлер (әр жолға біреу)',
    serials_h: 'Бос болса — нөмірлер ретімен беріледі', by_count: 'Саны бойынша', by_list: 'Сериялық нөмірлер тізімі',
    device: 'Құрылғы', order: 'Тапсырыс', installer: 'Инсталлятор', cond: 'Күйі', ok: 'Жарамды — қайта беруге болады', faulty: 'Ақаулы — берілмейді',
    to_wh: 'Қоймаға', cancel: 'Болдырмау', save: 'Жазу', close: 'Дайын', saving: 'Жазылуда…',
    no_port: 'порт брондалмаған', port: 'порт', none: 'Сәйкес келетін жоқ', who_rec: 'Сіздің атыңыздан жазылады',
    doc_auto: 'Қағаз керек емес: негізді жүйе қояды', basis_wo: 'Негізі — осы тапсырыс бойынша WFM наряды (TMF697), жүйе өзі қояды. Қағаз керек емес.', basis_rcv: 'Кіріс нөмірін жүйе береді (ПРХ-…). Қағаз керек емес.', basis_mv: 'Ауыстыру нөмірін жүйе береді (ПМ-…). Қағаз керек емес.', mine: 'сізге берілген',
  },
};
type Dict = typeof L.ru;
const tx = (lang: Lang): Dict => (lang === 'kk' ? L.kk : L.ru);
/** «1 роутер», «3 роутера», «11 роутеров»; по-казахски без склонения */
const unitWord = (lang: Lang, n: number) => { if (lang === 'kk') return 'роутер'; const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? 'роутер' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'роутера' : 'роутеров'; };
const instName = (n?: string) => (n ?? '').replace(/^Инсталлятор\s+/, '').replace(/\s*\(тест\)$/, '');

/** Кто сделал: «Кладовщик Гүлнара Қасымова (sklad)» → имя крупно, роль и логин мельче. Системные записи — как есть. */
export function ActorChip({ actor }: { actor?: string | null }) {
  if (!actor || actor.startsWith('system:seed')) return null;
  const m = /^(Оператор центра управления|Руководитель полевой службы|Склад УТО|Инженер сети|Руководство|Кладовщик|Инсталлятор|Инженер техучёта|Дежурный инженер ЦУС|Руководитель|Администратор)\s+(.+)\s+\(([\w-]+)\)$/.exec(actor);
  if (m) return <span className="u-actor" title={actor}><Icon name="user" /><b>{m[2]}</b><small>{m[1]} · {m[3]}</small></span>;
  return <code className="u-actor u-actor--sys" title={actor}>{actor}</code>;
}

type Kind = 'receive' | 'issue' | 'install' | 'return' | 'transfer';
const FN: Record<Kind, string> = { receive: 'receive_terminals', issue: 'issue_terminal', install: 'confirm_installation', return: 'confirm_terminal_return', transfer: 'transfer_terminals' };

/* 14.12: схема «как роутер идёт по рукам» и кнопки над реестром свёрнуты в экран «Склад и оборудование» (UtoPanel): действия — в «…». */

/* ── Кнопки в паспорте устройства: только то, что можно сделать с ним сейчас ── */
export function PassportActions({ lang, snap, tt }: { lang: Lang; snap: Snap; tt: any }) {
  const d = tx(lang);
  const [open, setOpen] = useState<Kind | null>(null);
  const acts: Array<{ k: Kind; label: string; icon: string }> = [];
  if ((tt.status === 'in_stock' || tt.status === 'ready_for_reuse') && tt.kind === 'ONT') acts.push({ k: 'issue', label: d.a_issue, icon: 'user' });
  if (tt.status === 'issued') acts.push({ k: 'install', label: d.a_install, icon: 'home' });
  if (tt.status === 'return_pending' || tt.status === 'removed') acts.push({ k: 'return', label: d.a_return, icon: 'back' });
  if (tt.status === 'in_stock' || tt.status === 'faulty') acts.push({ k: 'transfer', label: d.a_transfer, icon: 'route' });
  const allowed = acts.filter((a) => canDo(FN[a.k]));
  // 13.12: снятый ONT после приёмки — диагностика перед повторной установкой
  if (['awaiting_diagnosis', 'in_repair'].includes(tt.status) && canDo('confirm_terminal_return')) return <DiagnoseBox lang={lang} serial={tt.serial} />;
  if (!allowed.length) return null;
  return (
    <>
      {allowed.map((a, i) => (
        <button key={a.k} type="button" className={`a-btn ${i === 0 ? 'a-btn--primary' : 'a-btn--ghost'}`} onClick={() => setOpen(a.k)} data-uto={a.k}>
          <Icon name={a.icon} />{a.label}
        </button>
      ))}
      {open && <UtoDialog kind={open} lang={lang} snap={snap} serial={tt.serial} onClose={() => setOpen(null)} />}
    </>
  );
}

/* ── Окно действия ── */
function UtoDialog({ kind, lang, snap, serial, onClose }: { kind: Kind; lang: Lang; snap: Snap; serial?: string; onClose: () => void }) {
  const d = tx(lang);
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));

  const warehouses: any[] = snap.stock?.warehouses ?? [];
  const specs: any[] = (snap.catalog?.resource_specifications ?? []).filter((s: any) => s.category === 'ont' || s.category === 'cpe');
  const term = (st: string[], ont = false) => snap.terminals.filter((x: any) => st.includes(x.status) && (!ont || x.kind === 'ONT'));
  const openOrders = useMemo(() => snap.orders.filter((o: any) => !['installed', 'cancelled'].includes(o.order_status) && !o.terminal?.serial)
    .sort((a: any, b: any) => Number(!!b.network?.port_id) - Number(!!a.network?.port_id)), [snap.orders]);

  const title = { receive: d.a_receive, issue: d.a_issue, install: d.a_install, return: d.a_return, transfer: d.a_transfer }[kind];
  const defaults: Record<string, string> = {
    warehouse_id: warehouses.find((w) => w.id === 'WH-TEST')?.id ?? warehouses[0]?.id ?? '', spec_id: specs.find((s) => s.category === 'ont')?.id ?? '',
    mode: 'count', count: '5', ont_serial: serial ?? '', condition: 'ok',
    // Инсталлятор по умолчанию — тот, на кого WFM назначил наряд по этому заказу
    installer_id: assigneeOfOrder(snap, f.order_id ?? openOrders[0]?.order_id ?? '') ?? snap.installers[0]?.id ?? '',
    to_warehouse_id: warehouses[0]?.id ?? '', order_id: openOrders[0]?.order_id ?? '',
  };
  const v = (k: string) => f[k] ?? defaults[k] ?? '';

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('select, input, textarea, button')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, []);

  const pick = (st: string[], ont = false) => {
    const list = term(st, ont);
    const cur = v('ont_serial') || list[0]?.serial || '';
    return { list, cur };
  };
  const dev = kind === 'issue' ? pick(['in_stock', 'ready_for_reuse'], true) : kind === 'install' ? pick(['issued']) : kind === 'return' ? pick(['return_pending', 'removed'])
    : kind === 'transfer' ? pick(['in_stock', 'faulty']) : { list: [], cur: '' };
  const devRow = snap.terminals.find((x: any) => x.serial === dev.cur);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    let body: Record<string, unknown> = {};
    if (kind === 'receive') {
      const serials = v('mode') === 'list' ? v('serials').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean) : [];
      body = { warehouse_id: v('warehouse_id'), spec_id: v('spec_id'), ...(serials.length ? { serials } : { count: Number(v('count')) }) };
    } else if (kind === 'issue') body = { ont_serial: dev.cur, order_id: v('order_id'), installer_id: v('installer_id') };
    else if (kind === 'install') body = { ont_serial: dev.cur, order_id: devRow?.order_id };
    else if (kind === 'return') body = { ont_serial: dev.cur, order_id: devRow?.order_id, condition: v('condition'), warehouse_id: v('warehouse_id') };
    else body = { ont_serial: dev.cur, to_warehouse_id: v('to_warehouse_id') };
    try {
      const r = await fetch(`/api/uto/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok || j.ok === false) setErr(j.error?.message ?? `Ошибка ${r.status}`);
      else setDone(j.message ?? 'OK');
    } catch { setErr(lang === 'kk' ? 'Серверге қосылу жоқ.' : 'Нет связи с сервером.'); }
    setBusy(false);
  }

  const devSelect = (
    <Field label={d.device}>
      {dev.list.length ? (
        <select value={dev.cur} onChange={(e) => set('ont_serial', e.target.value)} disabled={!!serial} name="ont_serial">
          {dev.list.map((x: any) => <option key={x.serial} value={x.serial}>{x.serial} · {x.model}{x.installer?.name ? ` · ${instName(x.installer.name)}` : ''}{x.order_id ? ` · ${x.order_id}` : ''}</option>)}
        </select>
      ) : <p className="w-muted">{d.none}</p>}
    </Field>
  );
  const whSelect = (k: string, label = d.wh) => (
    <Field label={label}>
      <select value={v(k)} onChange={(e) => set(k, e.target.value)} name={k}>
        {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.total})</option>)}
      </select>
    </Field>
  );
  let body: ReactNode = null;
  if (kind === 'receive') body = (<>
    {whSelect('warehouse_id')}
    <Field label={d.model}>
      <select value={v('spec_id')} onChange={(e) => set('spec_id', e.target.value)} name="spec_id">
        {specs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </Field>
    <fieldset className="u-seg">
      <legend className="sr-only">{d.count}</legend>
      <label><input type="radio" name="mode" value="count" checked={v('mode') === 'count'} onChange={() => set('mode', 'count')} />{d.by_count}</label>
      <label><input type="radio" name="mode" value="list" checked={v('mode') === 'list'} onChange={() => set('mode', 'list')} />{d.by_list}</label>
    </fieldset>
    {v('mode') === 'count'
      ? <Field label={d.count}><input name="count" type="number" inputMode="numeric" min={1} max={500} value={v('count')} onChange={(e) => set('count', e.target.value)} required /></Field>
      : <Field label={d.serials} hint={d.serials_h}><textarea name="serials" rows={4} value={v('serials')} onChange={(e) => set('serials', e.target.value)} spellCheck={false} placeholder="DAL-ONT-101…" /></Field>}
    <p className="u-note u-note--basis"><Icon name="check" />{d.basis_rcv}</p>
  </>);
  if (kind === 'issue') body = (<>
    {devSelect}
    <Field label={d.order}>
      {openOrders.length ? (
        <select value={v('order_id')} onChange={(e) => set('order_id', e.target.value)} name="order_id">
          {openOrders.map((o: any) => <option key={o.order_id} value={o.order_id}>{o.order_id} · {String(o.address?.name ?? '').replace(/^Демо-ауыл,\s*/, '')}{o.apartment ? `, кв. ${o.apartment}` : ''} · {o.network?.port_id ? `${d.port} ${o.network.box_name} · ${String(o.network.port_number).padStart(2, '0')}` : d.no_port}</option>)}
        </select>
      ) : <p className="w-muted">{d.none}</p>}
    </Field>
    <Field label={d.installer}>
      <select value={v('installer_id')} onChange={(e) => set('installer_id', e.target.value)} name="installer_id">
        {snap.installers.map((i: any) => <option key={i.id} value={i.id}>{instName(i.name)}</option>)}
      </select>
    </Field>
    <p className="u-note u-note--basis"><Icon name="check" />{d.basis_wo}</p>
  </>);
  if (kind === 'install') body = (<>
    {devSelect}
    {devRow && <p className="u-note">{devRow.order_id} · {String(snap.orders.find((o: any) => o.order_id === devRow.order_id)?.address?.name ?? '').replace(/^Демо-ауыл,\s*/, '')}
      {devRow.apartment ? `, кв. ${devRow.apartment}` : ''}</p>}
    <p className="u-note u-note--basis"><Icon name="check" />{d.basis_wo}</p>
  </>);
  if (kind === 'return') body = (<>
    {devSelect}
    <fieldset className="u-seg u-seg--col">
      <legend>{d.cond}</legend>
      <label><input type="radio" name="condition" value="ok" checked={v('condition') === 'ok'} onChange={() => set('condition', 'ok')} />{d.ok}</label>
      <label><input type="radio" name="condition" value="faulty" checked={v('condition') === 'faulty'} onChange={() => set('condition', 'faulty')} />{d.faulty}</label>
    </fieldset>
    {whSelect('warehouse_id', d.to_wh)}
  </>);
  if (kind === 'transfer') body = (<>{devSelect}{whSelect('to_warehouse_id', d.to_wh)}<p className="u-note u-note--basis"><Icon name="check" />{d.basis_mv}</p></>);

  const canSubmit = kind === 'receive' || (dev.list.length > 0 && (kind !== 'issue' || openOrders.length > 0));
  return createPortal(
    <div className="u-dlg" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="u-dlg__box" role="dialog" aria-modal="true" aria-labelledby="u-dlg-t" ref={ref} data-testid={`uto-dialog-${kind}`}>
        <header className="u-dlg__head">
          <h2 id="u-dlg-t">{title}</h2>
          <button type="button" className="u-dlg__x" onClick={onClose} aria-label={d.cancel}><Icon name="close" /></button>
        </header>
        {done ? (
          <div className="u-dlg__done" role="status">
            <span className="u-dlg__ok"><Icon name="check" /></span>
            <p>{done}</p>
            <button type="button" className="a-btn a-btn--primary" onClick={onClose}>{d.close}</button>
          </div>
        ) : (
          <form onSubmit={submit} className="u-form">
            {body}
            <p className="u-who"><Icon name="lock" />{d.who_rec}</p>
            {err && <p className="u-err" role="alert">{err}</p>}
            <footer className="u-dlg__foot">
              <button type="button" className="a-btn a-btn--ghost" onClick={onClose}>{d.cancel}</button>
              <button type="submit" className="a-btn a-btn--primary" disabled={busy || !canSubmit}>{busy ? d.saving : d.save}</button>
            </footer>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="u-field">
      <span className="u-field__l">{label}</span>
      {children}
      {hint && <small className="u-field__h">{hint}</small>}
    </label>
  );
}

/** Диагностика снятого ONT (13.12): сброс, Wi-Fi, отвязка, тест, комплект → «Готов к повторной установке» / «Неисправен» / «В ремонте» / «Списан» */
function DiagnoseBox({ lang, serial }: { lang: Lang; serial: string }) {
  const kk = lang === 'kk';
  const CH: Array<[string, string, string]> = [['factory_reset', 'Сброс настроек', 'Баптауларды тастау'], ['wifi_reset', 'Сброс Wi-Fi', 'Wi-Fi тастау'], ['unbound', 'Отвязан от прежнего абонента', 'Бұрынғы абоненттен ажыратылды'],
    ['test_ok', 'Тест пройден', 'Тест өтті'], ['kit_complete', 'Комплект полный', 'Жиынтық толық']];
  const [c, setC] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const go = async (result: string) => {
    const r = await fetch('/api/uto/diagnose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ont_serial: serial, result, checks: c }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: `${kk ? 'Нәтиже' : 'Результат'}: ${j.status_label}` } : { ok: false, text: j?.error?.message ?? String(r.status) });
  };
  // 14.12: списание по решению диагностики — причина обязательна, повторное списание сервер отклонит
  const writeOff = async () => {
    const reason = prompt(kk ? 'Есептен шығару себебі' : 'Причина списания') ?? '';
    if (!reason.trim()) return;
    const r = await fetch('/api/uto/write_off', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ont_serial: serial, reason }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: j.message } : { ok: false, text: j?.error?.message ?? String(r.status) });
  };
  return (
    <div className="uto-diag" role="group" aria-label={kk ? 'Диагностика' : 'Диагностика перед повторной установкой'}>
      {CH.map(([k, ru, kz]) => <label key={k} className="uto-diag__c"><input type="checkbox" checked={!!c[k]} onChange={(e) => setC({ ...c, [k]: e.target.checked })} />{kk ? kz : ru}</label>)}
      <div className="uto-diag__b">
        <button type="button" className="a-btn a-btn--primary" onClick={() => go('ok')}><Icon name="check" />{kk ? 'Қайта орнатуға дайын' : 'Готов к повторной установке'}</button>
        <button type="button" className="a-btn a-btn--ghost" onClick={() => go('repair')}>{kk ? 'Жөндеуге' : 'В ремонт'}</button>
        <button type="button" className="a-btn a-btn--ghost" onClick={() => go('faulty')}>{kk ? 'Ақаулы' : 'Неисправен'}</button>
        <button type="button" className="a-btn a-btn--ghost" onClick={writeOff} data-uto="write-off">{kk ? 'Есептен шығару' : 'Списать'}</button>
      </div>
      {msg && <p className={msg.ok ? 'a-ok' : 'a-warn'} role="status">{msg.text}</p>}
    </div>
  );
}

/* ═════ 14.12: склад УТО — обзор, ONT, расходники, поступления, выдача, на руках, возвраты, неисправное, история, массовая загрузка ═════
 * Показатели — из реальных данных (/api/uto/dashboard); «ONT» — только ONT. Склад, ответственность, документы передачи и количество
 * расходников — расширения DALACOM поверх TMF639 (docs/UTO-склад-и-TMF.md). */
async function api(url: string, body?: unknown) {
  const r = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j?.error?.message ?? j?.message ?? `Ошибка ${r.status}`);
  return j;
}
const B64 = (f: File) => new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).replace(/^data:[^,]*,/, '')); fr.onerror = () => rej(fr.error); fr.readAsDataURL(f); });
const nf = (n: number) => Number(n ?? 0).toLocaleString('ru-RU');
const dt = (iso?: string | null) => (iso ? String(iso).slice(0, 16).replace('T', ' ') : '—');
const splitList = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
/** серийный номер из QR наклейки «DALACOM:ONT:<s/n>» или как есть */
const snOf = (raw: string) => { const s = raw.trim().toUpperCase(); const m = /^DALACOM:ONT:(.+)$/.exec(s); return m ? m[1] : s; };
function useApi<T = any>(url: string | null, dep: unknown): [T | null, string, () => void] {
  const [d, setD] = useState<T | null>(null), [e, setE] = useState(''), [n, setN] = useState(0);
  useEffect(() => { if (!url) return; let live = true; api(url).then((j) => { if (live) { setD(j); setE(''); } }, (x) => { if (live) setE(x.message); }); return () => { live = false; }; }, [url, dep, n]);
  return [d, e, () => setN((x) => x + 1)];
}
/** скачать CSV (Excel открывает с BOM и «;») */
function downloadCsv(name: string, rows: Array<Array<string | number>>) {
  const csv = '﻿' + rows.map((r) => r.map((c) => { const v = String(c ?? ''); return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ═══════════════ 14.12: «Склад и оборудование» — один экран по макету (174.png) ═══════════════
 * Заголовок + «Все склады»; «Поступление» · «Выдать инсталлятору» · «…» (остальные действия); одна полоса показателей;
 * вкладки Оборудование · Материалы · Документы · История; жёлтая плашка по каждому неподтверждённому документу выдачи;
 * таблица: серийный номер · тип · статус (бейдж) · где находится · обновлено; страницы по 10. */
type PTab = 'devices' | 'materials' | 'documents' | 'history';
type DTab = 'pending' | 'receipts' | 'issues' | 'returns';
type PDlg = null | 'receive' | 'issue' | 'import' | 'chars' | Kind;
const PAGE = 10;
/** статус в списке: корзина панели → подпись и цвет бейджа (одно правило с показателями) */
const BADGE: Record<string, { ru: string; kk: string; tone: string }> = {
  warehouses: { ru: 'На складе', kk: 'Қоймада', tone: 'stock' }, transit: { ru: 'Ждёт приёмки', kk: 'Қабылдауды күтуде', tone: 'warn' },
  installers: { ru: 'У инсталлятора', kk: 'Инсталлятордың қолында', tone: 'inst' }, reserved: { ru: 'Закреплён за заказом', kk: 'Тапсырысқа бекітілген', tone: 'resv' },
  installed: { ru: 'Установлен', kk: 'Орнатылды', tone: 'ok' }, return: { ru: 'Ожидает возврата', kk: 'Қайтаруды күтуде', tone: 'warn' },
  diagnosis: { ru: 'На диагностике', kk: 'Диагностикада', tone: 'diag' }, faulty: { ru: 'Неисправен', kk: 'Ақаулы', tone: 'bad' }, written_off: { ru: 'Списан', kk: 'Есептен шығарылды', tone: 'mute' },
};
/** фильтр статуса → параметры /api/uto/list; «hands» и «other» — из показателей полосы */
const OTHER_ST = 'in_transit,return_pending,removed,awaiting_dismantle,awaiting_diagnosis,in_repair,faulty,written_off';
const statusQs = (f: string) => !f ? '' : f === 'hands' ? '&status=issued' : f === 'other' ? `&status=${OTHER_ST}` : `&bucket=${f}`;
const KIND_RU: Record<string, [string, string]> = { ONT: ['ONT', 'ONT'], WIFI_ROUTER: ['Wi-Fi роутер', 'Wi-Fi роутер'], MESH: ['Mesh-модуль', 'Mesh-модуль'] };
const stampAt = (iso?: string | null) => { if (!iso) return '—'; const d = new Date(iso); if (Number.isNaN(+d)) return '—';
  const p = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d); return p.replace(',', ''); };
const dayAt = (iso?: string | null) => (iso ? new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', day: '2-digit', month: '2-digit' }).format(new Date(iso)) : '—');

const ClockIco = () => <svg className="uto-pg__clock" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;

function Dlg({ title, onClose, wide, children, testid }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode; testid?: string }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return createPortal(
    <div className="u-dlg" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`u-dlg__box ${wide ? 'u-dlg__box--wide' : ''} uto-pg__dlg`} role="dialog" aria-modal="true" aria-label={title} data-testid={testid}>
        <header className="u-dlg__head"><h2>{title}</h2><button type="button" className="u-dlg__x" onClick={onClose} aria-label="×"><Icon name="close" /></button></header>
        <div className="uto-pg__dlgbody">{children}</div>
      </div>
    </div>, document.body);
}

export function UtoPanel({ lang, snap }: { lang: Lang; snap: Snap }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [tab, setTab] = useState<PTab>('devices');
  const [dtab, setDtab] = useState<DTab>('pending');
  const [focus, setFocus] = useState<string | null>(null);
  const [wh, setWh] = useState('');
  const [dlg, setDlg] = useState<PDlg>(null);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState(''), [kind, setKind] = useState(''), [st, setSt] = useState(''), [page, setPage] = useState(0);
  const [n, setN] = useState(0);
  const reload = () => setN((x) => x + 1);
  const v = `${snap.version}:${n}`;
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!menu) return; const k = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); }; document.addEventListener('mousedown', k); return () => document.removeEventListener('mousedown', k); }, [menu]);
  useEffect(() => { setPage(0); }, [q, kind, st, wh]);
  const [dash] = useApi<any>('/api/uto/dashboard', v);
  const [pend] = useApi<any>('/api/uto/moves?direction=to_installer&state=pending&limit=50', v);
  const listUrl = `/api/uto/list?limit=${PAGE}&offset=${page * PAGE}${kind ? `&kind=${kind}` : ''}${statusQs(st)}${wh ? `&warehouse_id=${encodeURIComponent(wh)}` : ''}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`;
  const [list] = useApi<any>(listUrl, v);
  if (!dash) return null;
  const warehouses: any[] = snap.stock?.warehouses ?? [];
  const b = (k: string) => dash.buckets.find((x: any) => x.key === k)?.count ?? 0;
  const atWh = wh ? (dash.by_warehouse.find((w: any) => w.id === wh)?.n ?? 0) : b('warehouses');
  const hands = b('installers') + b('reserved');
  const other = dash.total - b('warehouses') - hands - b('installed');
  const kpi: Array<[string, number, string]> = [
    [T('Всего устройств', 'Барлық құрылғылар'), dash.total, ''], [wh ? T('На этом складе', 'Осы қоймада') : T('На складах', 'Қоймаларда'), atWh, 'warehouses'],
    [T('У инсталляторов', 'Инсталляторларда'), hands, 'hands'], [T('Установлено', 'Орнатылды'), b('installed'), 'installed'], [T('Другие статусы', 'Басқа күйлер'), other, 'other'],
  ];
  const docsBadge = (dash.pending_documents ?? 0) + (dash.pending_returns ?? 0) + (dash.open_discrepancies ?? 0);
  const tabs: Array<[PTab, string, number]> = [['devices', T('Оборудование', 'Жабдық'), 0], ['materials', T('Материалы', 'Материалдар'), 0], ['documents', T('Документы', 'Құжаттар'), docsBadge], ['history', T('История', 'Тарих'), 0]];
  const pending: any[] = pend?.moves ?? [];
  const openDoc = (id: string, d: DTab = 'issues') => { setTab('documents'); setDtab(d); setFocus(id); };
  const what = (m: any) => m.ont_count ? `${m.ont_count} ONT` : m.items ? `${m.items} ${T('устр.', 'құрылғы')}` : `${T('расходники', 'шығын материалдары')} (${m.lines?.length ?? 0})`;
  const who = (s?: string) => String(s ?? '—').replace(/^Инсталлятор\s+/, '');
  const more: Array<{ k: string; label: string; icon: string; on: () => void; badge?: number; fn: string }> = [
    { k: 'return', label: T('Принять возврат', 'Қайтаруды қабылдау'), icon: 'back', on: () => openDoc('', 'returns'), badge: dash.pending_returns, fn: 'confirm_terminal_return' },
    { k: 'install', label: T('Подтвердить установку', 'Орнатуды растау'), icon: 'home', on: () => setDlg('install'), fn: 'confirm_installation' },
    { k: 'transfer', label: T('Переместить между складами', 'Қоймалар арасында ауыстыру'), icon: 'route', on: () => setDlg('transfer'), fn: 'transfer_terminals' },
    { k: 'writeoff', label: T('Диагностика и списание', 'Диагностика және есептен шығару'), icon: 'alert', on: () => { setTab('devices'); setSt('diagnosis'); }, fn: 'confirm_terminal_return' },
    { k: 'import', label: T('Импорт Excel (массовая загрузка)', 'Excel импорты (жаппай жүктеу)'), icon: 'download', on: () => setDlg('import'), fn: 'receive_terminals' },
    { k: 'chars', label: T('Справочник характеристик', 'Сипаттамалар анықтамалығы'), icon: 'box', on: () => setDlg('chars'), fn: '' },
  ].filter((x) => !x.fn || canDo(x.fn));
  const total = list?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const nums = pages <= 7 ? [...Array(pages).keys()] : [...new Set([0, 1, 2, 3, 4, page - 1, page, page + 1, pages - 1].filter((x) => x >= 0 && x < pages))].sort((a, c) => a - c);
  return (
    <section className="uto-pg a-rise" aria-labelledby="uto-pg-t" data-testid="uto-warehouse">
      <header className="uto-pg__head">
        <h1 id="uto-pg-t" className="uto-pg__title">{T('Склад и оборудование', 'Қойма және жабдық')}</h1>
        <label className="uto-pg__sel"><span className="sr-only">{T('Склад', 'Қойма')}</span>
          <select value={wh} onChange={(e) => setWh(e.target.value)} data-testid="uto-wh"><option value="">{T('Все склады', 'Барлық қоймалар')}</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <div className="uto-pg__acts">
          {canDo('receive_terminals') && <button type="button" className="a-btn uto-pg__outline" onClick={() => setDlg('receive')} data-uto="receive-new"><Icon name="box" />{T('Поступление', 'Кіріс')}</button>}
          {canDo('receive_terminals') && <DemoStockButton lang={lang} wh={wh} onDone={reload} />}
          {canDo('issue_terminal') && <button type="button" className="a-btn a-btn--primary" onClick={openIssuePage} data-uto="issue-new"><Icon name="user" />{T('Выдать инсталлятору', 'Инсталляторға беру')}</button>}
          {more.length > 0 && <div className="uto-pg__more" ref={menuRef}>
            <button type="button" className="uto-pg__dots" aria-haspopup="menu" aria-expanded={menu} aria-label={T('Другие действия', 'Басқа әрекеттер')} onClick={() => setMenu(!menu)} data-uto="more">
              <span aria-hidden="true">…</span>{dash.pending_returns ? <i className="uto-pg__dot" /> : null}</button>
            {menu && <ul className="uto-pg__menu" role="menu">{more.map((x) => <li key={x.k} role="none"><button type="button" role="menuitem" onClick={() => { setMenu(false); x.on(); }} data-uto={`more-${x.k}`}>
              <Icon name={x.icon} /><span>{x.label}</span>{x.badge ? <span className="a-count">{x.badge}</span> : null}</button></li>)}
              <li role="none"><a role="menuitem" href="/api/uto/template.xlsx" download onClick={() => setMenu(false)}><Icon name="download" /><span>{T('Шаблон Excel для поступления', 'Кіріс үшін Excel үлгісі')}</span></a></li></ul>}
          </div>}
        </div>
      </header>
      <div className="uto-pg__kpi" data-testid="uto-kpi">
        {kpi.map(([label, val, f]) => <button key={label} type="button" className={`uto-pg__k ${f && st === f && tab === 'devices' ? 'on' : ''}`} onClick={() => { setTab('devices'); setSt(st === f ? '' : f); }} aria-pressed={!!f && st === f}>
          <span>{label}</span><b>{nf(val)}</b></button>)}
      </div>
      {!(dash.check_sum && dash.ont_check_sum) && <p className="a-warn" role="alert">{T('Сумма показателей не совпала с общим числом — проверьте учёт.', 'Көрсеткіштер қосындысы жалпы санмен сәйкес емес.')}</p>}
      <div className="uto-pg__tabs" role="tablist" aria-label={T('Разделы склада', 'Қойма бөлімдері')}>
        {tabs.map(([k, label, c]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} data-uto-tab={k}>{label}{c ? <span className="a-count">{c}</span> : null}</button>)}
      </div>
      {pending.length > 0 && <div className="uto-pg__banners" data-testid="uto-pending">
        {pending.slice(0, 2).map((m) => <div key={m.id} className="uto-pg__banner" role="status"><ClockIco />
          <span>{who(m.to_name)} {T('ещё не подтвердил получение', 'әлі алғанын растаған жоқ:')} {what(m)}</span>
          <button type="button" className="uto-pg__link" onClick={() => openDoc(m.id)}>{T('Открыть', 'Ашу')} {m.id} →</button></div>)}
        {pending.length > 2 && <div className="uto-pg__banner uto-pg__banner--more"><ClockIco /><span>{T('Ещё не подтверждены', 'Тағы расталмаған')}: {pending.slice(2).map((m) => `${who(m.to_name)} — ${what(m)}`).join(' · ')}</span>
          <button type="button" className="uto-pg__link" onClick={() => { setTab('documents'); setDtab('pending'); setFocus(null); }}>{T('Все документы', 'Барлық құжаттар')} ({pending.length}) →</button></div>}
      </div>}

      {tab === 'devices' && <div className="a-card uto-pg__card">
        <div className="uto-pg__bar">
          <label className="a-search uto-pg__search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={T('Поиск по серийному номеру', 'Сериялық нөмір бойынша іздеу')} aria-label={T('Поиск по серийному номеру', 'Сериялық нөмір бойынша іздеу')} data-testid="serial-search" spellCheck={false} /></label>
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={T('Тип', 'Түрі')} data-testid="uto-kind"><option value="">{T('Все типы', 'Барлық түрлер')}</option>{Object.entries(KIND_RU).map(([k, [ru, kz]]) => <option key={k} value={k}>{kk ? kz : ru}</option>)}</select>
          <select value={st} onChange={(e) => setSt(e.target.value)} aria-label={T('Статус', 'Күйі')} data-testid="uto-status"><option value="">{T('Все статусы', 'Барлық күйлер')}</option>
            {Object.entries(BADGE).map(([k, x]) => <option key={k} value={k}>{kk ? x.kk : x.ru}</option>)}
            <option value="hands">{T('У инсталляторов (все)', 'Инсталляторларда (барлығы)')}</option><option value="other">{T('Другие статусы', 'Басқа күйлер')}</option></select>
        </div>
        <table className="w-table a-table uto-pg__table" data-testid="registry">
          <thead><tr><th>{T('Серийный номер', 'Сериялық нөмір')}</th><th>{T('Тип', 'Түрі')}</th><th>{T('Статус', 'Күйі')}</th><th>{T('Где находится', 'Қайда тұр')}</th><th>{T('Обновлено', 'Жаңартылды')}</th></tr></thead>
          <tbody>{list?.items?.length ? list.items.map((x: any) => {
            const bd = BADGE[x.bucket] ?? { ru: x.status_label, kk: x.status_label, tone: 'mute' };
            const label = ['return', 'diagnosis'].includes(x.bucket) ? x.status_label : kk ? bd.kk : bd.ru;
            const loc = x.dimensions?.location;
            return <tr key={x.serial} data-serial={x.serial} onClick={() => { location.hash = `#/equipment/${encodeURIComponent(x.serial)}`; }}>
              <td><a className="uto-pg__sn" href={`#/equipment/${encodeURIComponent(x.serial)}`} onClick={(e) => e.stopPropagation()}><Icon name="ont" /><span translate="no">{x.serial}</span></a></td>
              <td>{KIND_RU[x.kind]?.[kk ? 1 : 0] ?? x.kind}</td>
              <td><span className={`uto-st uto-st--${bd.tone}`}><i aria-hidden="true" />{label}</span>
                {x.dismantle && <small className={`w-sub ${x.dismantle.overdue ? 'u-err' : ''}`}>{x.dismantle.overdue ? T('Демонтаж просрочен', 'Бөлшектеу мерзімі өтті') : T('Демонтаж до', 'Бөлшектеу мерзімі')} {dayAt(x.dismantle.due)} · {x.dismantle.work_order}</small>}</td>
              <td>{loc ? (loc.kind === 'installer' ? who(loc.name) : loc.name) : (x.holder ?? '—')}{loc?.kind === 'in_transit' && <small className="w-sub">{T('ждёт приёмки', 'қабылдауды күтуде')}</small>}</td>
              <td className="uto-pg__at">{stampAt(x.updated_at)}</td></tr>;
          }) : <tr><td colSpan={5} className="w-empty">{list ? T('Ничего не найдено', 'Ештеңе табылмады') : '…'}</td></tr>}</tbody>
        </table>
        <footer className="uto-pg__foot">
          <span className="w-muted">{total ? `${T('Показано', 'Көрсетілді')} ${page * PAGE + 1}–${Math.min(total, (page + 1) * PAGE)} ${T('из', '/')} ${nf(total)}` : T('Показано 0', 'Көрсетілді 0')}</span>
          {pages > 1 && <nav className="uto-pg__pager" aria-label={T('Страницы', 'Беттер')}>
            <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label={T('Назад', 'Артқа')}>‹</button>
            {nums.map((p, i) => <Fragment key={p}>{i > 0 && p - nums[i - 1] > 1 && <span aria-hidden="true">…</span>}
              <button type="button" className={p === page ? 'on' : ''} aria-current={p === page ? 'page' : undefined} onClick={() => setPage(p)}>{p + 1}</button></Fragment>)}
            <button type="button" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label={T('Вперёд', 'Алға')}>›</button>
          </nav>}
        </footer>
      </div>}

      {tab === 'materials' && <ConsumablesTab lang={lang} snap={snap} v={v} onDone={reload} />}
      {tab === 'documents' && <>
        <div className="wf-ps__tabs uto-tabs" role="tablist" aria-label={T('Документы', 'Құжаттар')}>
          {([['pending', T('Ждут действия', 'Әрекетті күтуде'), docsBadge], ['receipts', T('Поступления', 'Кірістер'), 0], ['issues', T('Выдачи инсталляторам', 'Инсталляторларға беру'), dash.pending_documents], ['returns', T('Возвраты', 'Қайтарулар'), dash.pending_returns]] as Array<[DTab, string, number]>)
            .map(([k, label, c]) => <button key={k} type="button" role="tab" aria-selected={dtab === k} className={dtab === k ? 'on' : ''} onClick={() => { setDtab(k); setFocus(null); }} data-uto-doc={k}>{label}{c ? <span className="a-count">{c}</span> : null}</button>)}
        </div>
        {dtab === 'pending' && <>
          <Discrepancies lang={lang} v={v} onDone={reload} />
          <MoveList lang={lang} v={v} fixed={{ direction: 'to_installer', state: 'pending' }} focus={focus} title={T('Выдачи: ждут подтверждения инсталлятором', 'Беру: инсталлятордың растауын күтуде')} />
          <MoveList lang={lang} v={v} fixed={{ direction: 'to_warehouse', state: 'pending' }} title={T('Возвраты: ждут приёма склада', 'Қайтарулар: қойманың қабылдауын күтуде')} />
        </>}
        {dtab === 'receipts' && <ReceiptsTab lang={lang} v={v} onNew={() => setDlg('receive')} />}
        {dtab === 'issues' && <MoveList lang={lang} v={v} fixed={{ direction: 'to_installer' }} focus={focus} title={T('Документы выдачи инсталляторам', 'Инсталляторларға беру құжаттары')} />}
        {dtab === 'returns' && <ReturnsTab lang={lang} snap={snap} v={v} onDone={reload} />}
      </>}
      {tab === 'history' && <MoveList lang={lang} v={v} filters snap={snap} title={T('История перемещений', 'Жылжыту тарихы')} />}

      {dlg === 'receive' && <ReceiveDialog lang={lang} snap={snap} onClose={() => { setDlg(null); reload(); }} onExcel={() => setDlg('import')} />}
      {dlg === 'issue' && <Dlg title={T('Выдать инсталлятору', 'Инсталляторға беру')} wide onClose={() => { setDlg(null); reload(); }} testid="uto-issue-dlg"><IssueBox lang={lang} snap={snap} v={v} onDone={reload} /></Dlg>}
      {dlg === 'import' && <Dlg title={T('Импорт Excel — массовая загрузка', 'Excel импорты — жаппай жүктеу')} wide onClose={() => { setDlg(null); reload(); }}>
        <div className="uto-p__bar"><a className="a-btn a-btn--ghost" href="/api/uto/template.xlsx" download><Icon name="download" />{T('Скачать шаблон Excel', 'Excel үлгісін жүктеу')}</a></div>
        {canDo('receive_terminals') ? <ImportBox lang={lang} onDone={reload} /> : <p className="w-muted">{T('Загрузка партий — право склада.', 'Партияны жүктеу — қойма құқығы.')}</p>}
        <BatchList lang={lang} v={n} /></Dlg>}
      {dlg === 'chars' && <Dlg title={T('Справочник характеристик оборудования', 'Жабдық сипаттамаларының анықтамалығы')} wide onClose={() => setDlg(null)}><CharsBox lang={lang} /></Dlg>}
      {(dlg === 'install' || dlg === 'transfer' || dlg === 'return') && <UtoDialog kind={dlg} lang={lang} snap={snap} onClose={() => { setDlg(null); reload(); }} />}
    </section>
  );
}

/** справочник характеристик: определения (TMF634 resourceSpecCharacteristic) и значения моделей — только из каталога */
function CharsBox({ lang }: { lang: Lang }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [c, err] = useApi<any>('/api/uto/characteristics', 0);
  if (err) return <p className="u-err" role="alert">{err}</p>;
  if (!c) return null;
  const defs: any[] = c.definitions.filter((d: any) => d.source === 'catalog');
  const fmtV = (x: any) => x == null ? '—' : typeof x.value === 'boolean' ? (x.value ? T('есть', 'бар') : T('нет', 'жоқ')) : `${x.value}${x.unit ? ` ${x.unit}` : ''}`;
  return <>
    <table className="w-table a-table"><thead><tr><th>{T('Модель', 'Модель')}</th>{defs.map((d) => <th key={d.name}>{kk ? d.label_kk : d.label}</th>)}</tr></thead>
      <tbody>{c.specs.map((s: any) => <tr key={s.spec_id}><td>{s.name}<small className="w-sub w-mono">{s.spec_id}</small></td>{defs.map((d) => <td key={d.name}>{fmtV(s.characteristics.find((x: any) => x.name === d.name))}</td>)}</tr>)}</tbody></table>
    <p className="w-muted">{T('Значения — только из каталога моделей; пусто — в каталоге нет данных. Производитель указывается при поступлении устройства.', 'Мәндер — тек модельдер каталогынан; бос болса — каталогта дерек жоқ. Өндіруші құрылғы түскенде көрсетіледі.')}</p>
  </>;
}

/** 15.12, временно для демо (накладных пока нет): обычный приход 100 ONT на склад — электронная операция «ДЕМО-ПРИХОД-…»,
 *  серийные номера и история по каждому, как у любого прихода. Склад — выбранный или центральный. Убрать, когда пойдут накладные. */
function DemoStockButton({ lang, wh, onDone }: { lang: Lang; wh: string; onDone: () => void }) {
  const kk = lang === 'kk';
  const [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setNote(null);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    try {
      const j = await api('/api/uto/receive', { warehouse_id: wh || 'WH-CENTRAL', spec_id: 'ONT-HG8245', count: 100, document_ref: `ДЕМО-ПРИХОД-${stamp}` });
      setNote(kk ? `+${j.received ?? 100} ONT` : `+${j.received ?? 100} ONT на складе`); onDone();
    } catch (e: any) { setNote(e.message); }
    finally { setBusy(false); setTimeout(() => setNote(null), 5000); }
  };
  return <button type="button" className="a-btn uto-pg__outline" disabled={busy} onClick={go} title={kk ? 'Демо: накладнойсыз 100 ONT кіріске алу' : 'Демо: приход 100 ONT без накладной'} data-uto="demo-stock">
    <Icon name="plus" />{busy ? (kk ? 'Қосып жатырмыз…' : 'Добавляем…') : note ?? (kk ? 'Демо: +100 ONT' : 'Демо: +100 ONT')}</button>;
}

/* ── «+ Оприходовать оборудование»: вручную · сканирование по одному · Excel ── */
function ReceiveDialog({ lang, snap, onClose, onExcel }: { lang: Lang; snap: Snap; onClose: () => void; onExcel: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const warehouses: any[] = snap.stock?.warehouses ?? [];
  const specs: any[] = (snap.catalog?.resource_specifications ?? []).filter((s: any) => s.category === 'ont' || s.category === 'cpe');
  const kindOf = (s: any) => (s?.category === 'ont' ? 'ONT' : /MESH/.test(s?.id ?? '') ? 'MESH' : 'WIFI_ROUTER');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date());
  const [mode, setMode] = useState<'manual' | 'scan'>('manual');
  const [f, setF] = useState<Record<string, string>>({ warehouse_id: warehouses.find((w) => w.id === 'WH-CENTRAL')?.id ?? warehouses[0]?.id ?? '', kind: 'ONT', spec_id: '', vendor: '', serial: '', mac: '', invoice_no: '', received_on: today, condition: 'new', responsible: '' });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const [conds, setConds] = useState<Record<string, string>>({ new: 'Новое', used: 'Б/у, исправное', refurbished: 'Восстановленное' });
  useEffect(() => { api('/api/uto/conditions').then((j) => setConds(j.conditions), () => {}); }, []);
  const models = specs.filter((s) => kindOf(s) === f.kind);
  const [check, setCheck] = useState<any>(null);
  const [scanned, setScanned] = useState<Array<{ serial: string; ok: boolean; note: string }>>([]);
  const [scanIn, setScanIn] = useState('');
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [done, setDone] = useState('');
  const [cam, setCam] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hasDetector = typeof (window as any).BarcodeDetector === 'function';
  // живая проверка серийного номера (дубль в учёте)
  useEffect(() => {
    const s0 = snOf(f.serial);
    if (s0.length < 4) { setCheck(null); return; }
    const k = setTimeout(() => api(`/api/uto/check-serial?serial=${encodeURIComponent(s0)}`).then(setCheck, () => setCheck(null)), 250);
    return () => clearTimeout(k);
  }, [f.serial]);
  const addScan = async (raw: string) => {
    const s0 = snOf(raw);
    if (!s0) return;
    if (scanned.some((x) => x.serial === s0)) { setScanned((l) => [{ serial: s0, ok: false, note: T('уже в этом списке', 'бұл тізімде бар') }, ...l.filter((x) => x.serial !== s0)]); return; }
    try { const c = await api(`/api/uto/check-serial?serial=${encodeURIComponent(s0)}`); setScanned((l) => [{ serial: c.serial, ok: c.valid && !c.exists, note: c.message }, ...l]); }
    catch (e: any) { setScanned((l) => [{ serial: s0, ok: false, note: e.message }, ...l]); }
  };
  // камера: только если браузер умеет BarcodeDetector; иначе — сканер-клавиатура (USB/Bluetooth) в поле ввода
  useEffect(() => {
    if (!cam || !hasDetector) return;
    let stop = false; let stream: MediaStream | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream; await videoRef.current.play();
        const det = new (window as any).BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13', 'data_matrix'] });
        const seen = new Set<string>();
        while (!stop) {
          const codes = await det.detect(videoRef.current).catch(() => []);
          for (const c of codes) { const v = String(c.rawValue ?? ''); if (v && !seen.has(v)) { seen.add(v); await addScan(v); } }
          await new Promise((r) => setTimeout(r, 400));
        }
      } catch { setErr(T('Камера недоступна — используйте сканер или ввод вручную.', 'Камера қолжетімсіз — сканерді не қолмен енгізуді қолданыңыз.')); setCam(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [cam]);
  const base = { warehouse_id: f.warehouse_id, spec_id: f.spec_id, kind: f.kind, vendor: f.vendor, invoice_no: f.invoice_no, received_on: f.received_on, condition: f.condition, responsible: f.responsible };
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      const serials = mode === 'manual' ? [snOf(f.serial)] : scanned.filter((x) => x.ok).map((x) => x.serial);
      const j = await api('/api/uto/receive', { ...base, serials, mac: mode === 'manual' ? f.mac : '' });
      setDone(j.message);
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const okScan = scanned.filter((x) => x.ok).length;
  const ready = !!f.warehouse_id && !!f.spec_id && !!f.invoice_no.trim() && !!f.received_on && !!f.responsible.trim() && (mode === 'manual' ? !!f.serial.trim() && !(check?.exists) && check?.valid !== false : okScan > 0);
  return createPortal(
    <div className="u-dlg" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="u-dlg__box u-dlg__box--wide" role="dialog" aria-modal="true" aria-labelledby="u-rcv-t" data-testid="uto-receive">
        <header className="u-dlg__head"><h2 id="u-rcv-t">{T('Оприходовать оборудование', 'Жабдықты кіріске алу')}</h2><button type="button" className="u-dlg__x" onClick={onClose} aria-label={T('Закрыть', 'Жабу')}><Icon name="close" /></button></header>
        {done ? <div className="u-dlg__done" role="status"><span className="u-dlg__ok"><Icon name="check" /></span><p>{done}</p><button type="button" className="a-btn a-btn--primary" onClick={onClose}>{T('Готово', 'Дайын')}</button></div> : <div className="u-form">
          <div className="wf-ps__tabs" role="tablist" aria-label={T('Способ', 'Тәсіл')}>
            <button type="button" role="tab" aria-selected={mode === 'manual'} className={mode === 'manual' ? 'on' : ''} onClick={() => setMode('manual')}>{T('Вручную', 'Қолмен')}</button>
            <button type="button" role="tab" aria-selected={mode === 'scan'} className={mode === 'scan' ? 'on' : ''} onClick={() => setMode('scan')}>{T('Сканировать QR / SN', 'QR / SN сканерлеу')}</button>
            <button type="button" role="tab" aria-selected={false} onClick={onExcel}>{T('Excel / CSV', 'Excel / CSV')}</button>
          </div>
          <div className="uto-iss__g">
            <Field label={T('Склад', 'Қойма')}><select value={f.warehouse_id} onChange={(e) => set('warehouse_id', e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
            <Field label={T('Тип оборудования', 'Жабдық түрі')}><select value={f.kind} onChange={(e) => { set('kind', e.target.value); set('spec_id', ''); }}><option value="ONT">ONT</option><option value="WIFI_ROUTER">{T('Wi-Fi роутер', 'Wi-Fi роутер')}</option><option value="MESH">Mesh</option></select></Field>
            <Field label={T('Модель', 'Модель')}><select value={f.spec_id} onChange={(e) => set('spec_id', e.target.value)}><option value="">—</option>{models.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.id}</option>)}</select></Field>
            <Field label={T('Производитель', 'Өндіруші')}><input value={f.vendor} onChange={(e) => set('vendor', e.target.value)} placeholder="Huawei" /></Field>
            <Field label={T('Номер накладной', 'Жүкқұжат нөмірі')}><input value={f.invoice_no} onChange={(e) => set('invoice_no', e.target.value)} placeholder="НК-2026-001" /></Field>
            <Field label={T('Дата поступления', 'Түскен күні')}><input type="date" max={today} value={f.received_on} onChange={(e) => set('received_on', e.target.value)} /></Field>
            <Field label={T('Состояние', 'Күйі')}><select value={f.condition} onChange={(e) => set('condition', e.target.value)}>{Object.entries(conds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label={T('Ответственный', 'Жауапты')}><input value={f.responsible} onChange={(e) => set('responsible', e.target.value)} placeholder={T('ФИО кладовщика', 'Қоймашының аты-жөні')} /></Field>
          </div>
          {mode === 'manual' ? <div className="uto-iss__g">
            <Field label={T('Серийный номер', 'Сериялық нөмір')} hint={check ? check.message : T('уникальный; проверяется сразу', 'бірегей; бірден тексеріледі')}>
              <input value={f.serial} onChange={(e) => set('serial', e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={!!check?.exists || check?.valid === false} placeholder="HWTC00000001" /></Field>
            <Field label={T('MAC (необязательно)', 'MAC (міндетті емес)')}><input value={f.mac} onChange={(e) => set('mac', e.target.value)} spellCheck={false} placeholder="00:11:22:33:44:55" /></Field>
          </div> : <div className="uto-scan">
            <Field label={T('Сканер или ввод: серийный номер / QR, Enter — следующий', 'Сканер не енгізу: сериялық нөмір / QR, Enter — келесі')}>
              <input autoFocus value={scanIn} onChange={(e) => setScanIn(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addScan(scanIn); setScanIn(''); } }} spellCheck={false} autoComplete="off" placeholder="DALACOM:ONT:… / HWTC…" data-testid="uto-scan-input" /></Field>
            {hasDetector ? <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setCam(!cam)}>{cam ? T('Выключить камеру', 'Камераны өшіру') : T('Сканировать камерой', 'Камерамен сканерлеу')}</button>
              : <p className="w-muted">{T('Камера в этом браузере не читает коды — используйте сканер штрихкодов или ввод вручную.', 'Бұл браузерде камера кодты оқымайды — штрихкод сканерін не қолмен енгізуді қолданыңыз.')}</p>}
            {cam && <video ref={videoRef} className="uto-scan__v" muted playsInline />}
            <p className="w-muted">{T('Отсканировано', 'Сканерленді')}: <b>{scanned.length}</b> · {T('к поступлению', 'кіріске')}: <b>{okScan}</b></p>
            <ul className="uto-scan__l">{scanned.map((x) => <li key={x.serial} className={x.ok ? 'ok' : 'bad'}><span className="w-mono">{x.serial}</span><small>{x.note}</small>
              <button type="button" className="u-dlg__x" aria-label={T('Убрать', 'Алып тастау')} onClick={() => setScanned((l) => l.filter((y) => y.serial !== x.serial))}><Icon name="close" /></button></li>)}</ul>
          </div>}
          <p className="u-who"><Icon name="lock" />{T('Будет записано от вашего имени; источник поступления, склад, ответственный и история — по каждому серийному номеру.', 'Сіздің атыңыздан жазылады; кіріс көзі, қойма, жауапты және тарих — әр сериялық нөмір бойынша.')}</p>
          {err && <p className="u-err" role="alert">{err}</p>}
          <footer className="u-dlg__foot"><button type="button" className="a-btn a-btn--ghost" onClick={onClose}>{T('Отмена', 'Болдырмау')}</button>
            <button type="button" className="a-btn a-btn--primary" disabled={busy || !ready} onClick={submit}>{busy ? '…' : mode === 'scan' ? `${T('Оприходовать', 'Кіріске алу')} · ${okScan}` : T('Оприходовать', 'Кіріске алу')}</button></footer>
        </div>}
      </div>
    </div>, document.body);
}

/* ── расходники: остаток склада, поступление, журнал ── */
function ConsumablesTab({ lang, snap, v, onDone }: { lang: Lang; snap: Snap; v: unknown; onDone: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [m, err, reload] = useApi<any>('/api/uto/materials', v);
  const warehouses: any[] = snap.stock?.warehouses ?? [];
  const [wh, setWh] = useState(warehouses.find((w) => w.id === 'WH-CENTRAL')?.id ?? warehouses[0]?.id ?? '');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [inv, setInv] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (err) return <p className="u-err" role="alert">{err}</p>;
  if (!m) return null;
  const items = Object.entries(qty).filter(([, q]) => Number(q) > 0).map(([material_id, q]) => ({ material_id, qty: Number(q) }));
  const go = async () => { setMsg(null); try { const j = await api('/api/uto/materials/receive', { warehouse_id: wh, items, invoice_no: inv }); setMsg({ ok: true, text: j.message }); setQty({}); setInv(''); reload(); onDone(); } catch (e: any) { setMsg({ ok: false, text: e.message }); } };
  return <>
    <div className="a-card a-card--table">
      <h3 className="a-h3">{T('Остаток расходников', 'Шығын материалдарының қалдығы')}</h3>
      <table className="w-table a-table"><thead><tr><th>{T('Материал', 'Материал')}</th>{m.warehouses.map((w: any) => <th key={w.id} className="w-num">{w.name}</th>)}<th className="w-num">{T('В пути', 'Жолда')}</th><th className="w-num">{T('У инсталляторов', 'Инсталляторларда')}</th></tr></thead>
        <tbody>{m.totals.map((t: any) => <tr key={t.id}><td>{t.name} <small className="w-muted">{t.id}</small></td>{m.warehouses.map((w: any) => <td key={w.id} className="w-num">{nf(w.items.find((i: any) => i.id === t.id)?.qty ?? 0)} {t.unit}</td>)}<td className="w-num">{nf(t.pending)} {t.unit}</td><td className="w-num">{nf(t.installers)} {t.unit}</td></tr>)}</tbody></table>
    </div>
    {canDo('receive_terminals') && <div className="a-card">
      <h3 className="a-h3">{T('Поступление расходников на склад', 'Шығын материалдарының қоймаға түсуі')}</h3>
      <div className="uto-iss__g">
        <Field label={T('Склад', 'Қойма')}><select value={wh} onChange={(e) => setWh(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
        <Field label={T('Номер накладной', 'Жүкқұжат нөмірі')} hint={T('пусто — номер ПРМ-… присвоит система', 'бос болса — ПРМ-… нөмірін жүйе береді')}><input value={inv} onChange={(e) => setInv(e.target.value)} /></Field>
        {m.catalog.map((c: any) => <Field key={c.id} label={`${c.name}, ${c.unit}`}><input type="number" min={0} inputMode="decimal" value={qty[c.id] ?? ''} onChange={(e) => setQty({ ...qty, [c.id]: e.target.value })} /></Field>)}
      </div>
      <div className="uto-p__bar"><button type="button" className="a-btn a-btn--primary" disabled={!wh || !items.length} onClick={go}>{T('Оприходовать расходники', 'Шығын материалдарын кіріске алу')}</button></div>
      {msg && <p className={msg.ok ? 'a-ok' : 'u-err'} role="status">{msg.text}</p>}
    </div>}
    <div className="a-card a-card--table">
      <h3 className="a-h3">{T('Движение расходников', 'Шығын материалдарының қозғалысы')}</h3>
      <table className="w-table a-table"><thead><tr><th>{T('Время', 'Уақыт')}</th><th>{T('Склад', 'Қойма')}</th><th>{T('Материал', 'Материал')}</th><th className="w-num">±</th><th>{T('Документ', 'Құжат')}</th><th>{T('Основание', 'Негіз')}</th><th>{T('Кто', 'Кім')}</th></tr></thead>
        <tbody>{m.moves.length ? m.moves.map((x: any) => <tr key={x.id}><td>{dt(x.at)}</td><td>{x.warehouse_name}</td><td>{x.name}</td><td className="w-num">{x.delta > 0 ? '+' : ''}{nf(x.delta)} {x.unit}</td><td className="w-mono">{x.document ?? '—'}</td><td>{x.note}</td><td><ActorChip actor={x.actor} /></td></tr>)
          : <tr><td colSpan={7} className="w-empty">{T('Движений пока нет — оприходуйте расходники по накладной.', 'Әзірге қозғалыс жоқ.')}</td></tr>}</tbody></table>
    </div>
  </>;
}

function ReceiptsTab({ lang, v, onNew }: { lang: Lang; v: unknown; onNew: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [r] = useApi<any>('/api/uto/receipts', v);
  return <>
    {canDo('receive_terminals') && <div className="uto-p__bar"><button type="button" className="a-btn a-btn--primary" onClick={onNew}><Icon name="box" />{T('+ Оприходовать оборудование', '+ Жабдықты кіріске алу')}</button></div>}
    <div className="a-card a-card--table">
      <h3 className="a-h3">{T('Поступления (накладные и электронные приходы)', 'Кірістер (жүкқұжаттар мен электрондық кірістер)')}</h3>
      <table className="w-table a-table"><thead><tr><th>{T('Документ', 'Құжат')}</th><th>{T('Склад', 'Қойма')}</th><th className="w-num">{T('Шт.', 'Дана')}</th><th>{T('Когда', 'Қашан')}</th><th>{T('Кто', 'Кім')}</th></tr></thead>
        <tbody>{r?.receipts?.length ? r.receipts.map((x: any) => <tr key={`${x.doc}|${x.wh}`}><td className="w-mono">{x.doc}</td><td>{x.warehouse_name}</td><td className="w-num">{nf(x.n)}</td><td>{dt(x.at)}</td><td><ActorChip actor={x.actor} /></td></tr>) : <tr><td colSpan={5} className="w-empty">{T('Поступлений нет', 'Кіріс жоқ')}</td></tr>}</tbody></table>
    </div>
  </>;
}

/** 17.12: выдача — отдельная страница «Склад → Выдать инсталлятору»; внутри консоли портала — страница консоли (меню подсвечивает пункт) */
function openIssuePage() {
  try { if (window.top && window.top !== window && window.top.location.origin === location.origin && /^#\/(uto|oss-)/.test(window.top.location.hash)) { window.top.location.hash = '#/oss-issue'; return; } } catch { /* другой источник */ }
  location.hash = '#/issue';
}
/** 17.12: страница «Выдать инсталлятору»: выдача (оборудование + расходники) и документы выдачи — ждут подтверждения и последние */
export function IssuePage({ lang, snap, header }: { lang: Lang; snap: Snap; header: (title: string, sub: ReactNode, right?: ReactNode) => ReactNode }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [n, setN] = useState(0);
  const v = `${snap.version}:${n}`;
  return <>
    {header(T('Выдать инсталлятору', 'Инсталляторға беру'), T('ONT, Wi-Fi роутеры, Mesh и расходники — документом ДП; инсталлятор подтверждает приём в приложении. Где и у кого что находится — «Склад → Оборудование».', 'ONT, Wi-Fi роутерлер, Mesh және шығын материалдары — ДП құжатымен; инсталлятор қосымшада растайды.'))}
    {canDo('issue_terminal') ? <div className="uto-issuepage"><IssueBox lang={lang} snap={snap} v={v} onDone={() => setN((x) => x + 1)} /></div>
      : <p className="a-note">{T('Выдачу оформляет кладовщик (право «Выдача инсталлятору»).', 'Беруді қоймашы рәсімдейді.')}</p>}
    <MoveList lang={lang} v={v} fixed={{ direction: 'to_installer', state: 'pending' }} title={T('Выдачи: ждут подтверждения инсталлятором', 'Беру: инсталлятордың растауын күтуде')} />
    <MoveList lang={lang} v={v} fixed={{ direction: 'to_installer' }} title={T('Последние выдачи', 'Соңғы берулер')} />
  </>;
}

/* ── выдача инсталлятору: ONT (серийные номера или «выбрать N») + расходники → «Отправить на подтверждение» ── */
function IssueBox({ lang, snap, v, onDone }: { lang: Lang; snap: Snap; v: unknown; onDone: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const warehouses: any[] = snap.stock?.warehouses ?? [];
  const [inst, setInst] = useState(''), [wh, setWh] = useState(warehouses.find((w) => w.id === 'WH-CENTRAL')?.id ?? warehouses[0]?.id ?? ''), [spec, setSpec] = useState(''), [count, setCount] = useState(''), [kind, setKind] = useState('ONT');
  const [scan, setScan] = useState(''), [one, setOne] = useState('');
  // 17.12: каждый отсканированный номер проверяется сразу — есть ли в учёте, ONT ли это, лежит ли на выбранном складе и свободен ли
  const [checks, setChecks] = useState<Record<string, { ok: boolean; text: string; kind?: string } | 'wait'>>({});
  const [paste, setPaste] = useState(false), [pasteText, setPasteText] = useState('');
  const scanRef = useRef<HTMLInputElement>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const [m] = useApi<any>(`/api/uto/materials?warehouse_id=${encodeURIComponent(wh)}`, v);
  const [avail] = useApi<any>(wh ? `/api/uto/list?bucket=warehouses&kind=${kind}&warehouse_id=${encodeURIComponent(wh)}&limit=1` : null, v);
  const KINDS: Array<[string, string, string]> = [['ONT', 'ONT', 'ONT'], ['WIFI_ROUTER', 'Wi-Fi роутер', 'Wi-Fi роутер'], ['MESH', 'Mesh-модуль', 'Mesh-модуль']];
  const kindRu = (k: string) => KINDS.find((x) => x[0] === k)?.[kk ? 2 : 1] ?? k;
  const specs: any[] = (snap.catalog?.resource_specifications ?? []).filter((s: any) => (kind === 'ONT' ? s.category === 'ont' : s.category === 'cpe' && (kind === 'MESH' ? /mesh/i.test(`${s.id} ${s.name}`) : !/mesh/i.test(`${s.id} ${s.name}`))));
  const serials = splitList(scan).map(snOf);
  const verdict = (j: any): { ok: boolean; text: string; kind?: string } => {
    if (!j.valid) return { ok: false, text: T('неверный формат номера', 'нөмір пішімі қате') };
    if (!j.exists) return { ok: false, text: T('нет в учёте — сначала оприходовать', 'есепте жоқ — алдымен кіріске алу') };
    if (!['ONT', 'WIFI_ROUTER', 'MESH'].includes(j.kind)) return { ok: false, text: T(`не выдаётся инсталлятору (${j.kind})`, `инсталляторға берілмейді (${j.kind})`) };
    if (j.pending) return { ok: false, text: T('уже передан, ждёт подтверждения', 'берілген, растауды күтуде') };
    if (j.reserved_wo) return { ok: false, text: T(`зарезервирован под наряд ${j.reserved_wo}`, `${j.reserved_wo} нарядына брондалған`) };
    if (!['in_stock', 'ready_for_reuse'].includes(j.status)) return { ok: false, text: `${j.status_label}${j.holder ? ` · ${j.holder}` : ''}` };
    if (j.warehouse_id !== wh) return { ok: false, text: T(`на другом складе: ${j.holder ?? j.warehouse_id}`, `басқа қоймада: ${j.holder ?? j.warehouse_id}`) };
    return { ok: true, text: `${kindRu(j.kind)} · ${j.model ?? ''} · ${T('на этом складе', 'осы қоймада')}`, kind: j.kind };
  };
  const checkOne = (sn: string) => {
    setChecks((c) => ({ ...c, [sn]: 'wait' }));
    fetch(`/api/uto/check-serial?serial=${encodeURIComponent(sn)}`).then((r) => r.json()).then((j) => setChecks((c) => ({ ...c, [sn]: j.ok === false ? { ok: false, text: j.error?.message ?? 'Ошибка' } : verdict(j) })))
      .catch(() => setChecks((c) => ({ ...c, [sn]: { ok: false, text: T('нет связи с сервером', 'сервермен байланыс жоқ') } })));
  };
  useEffect(() => { for (const sn of serials) checkOne(sn); }, [wh]);   // склад сменили — перепроверить весь список
  const addSerials = (raw: string) => {
    const add = splitList(raw).map(snOf).filter((x) => x && !serials.includes(x));
    const uniq = [...new Set(add)];
    if (!uniq.length) return;
    setScan((p) => [p, ...uniq].filter(Boolean).join('\n'));
    for (const sn of uniq) checkOne(sn);
  };
  const removeSerial = (sn: string) => setScan(serials.filter((x) => x !== sn).join('\n'));
  const bad = serials.filter((sn) => { const c = checks[sn]; return c && c !== 'wait' && !c.ok; });
  const waiting = serials.some((sn) => checks[sn] === 'wait');
  const mats = Object.entries(qty).filter(([, q]) => Number(q) > 0).map(([material_id, q]) => ({ material_id, qty: Number(q) }));
  const onHand = (id: string) => m?.warehouses?.[0]?.items?.find((i: any) => i.id === id)?.qty ?? 0;
  const go = async () => {
    setBusy(true); setMsg(null);
    try {
      const j = await api('/api/uto/issue_bulk', { installer_id: inst, warehouse_id: wh, spec_id: spec || null, ...(serials.length ? { serials } : count ? { count: Number(count), kind } : {}), materials: mats });
      setMsg({ ok: true, text: j.message }); setScan(''); setChecks({}); setCount(''); setQty({}); onDone();
    } catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  return (
    <div className="a-card uto-iss" data-testid="uto-issue">
      <div className="uto-iss__g">
        <Field label={T('Инсталлятор', 'Инсталлятор')}><select value={inst} onChange={(e) => setInst(e.target.value)}><option value="">—</option>{(snap.installers as any[]).map((i) => <option key={i.id} value={i.id}>{i.name.replace(/^Инсталлятор\s+/, '')}</option>)}</select></Field>
        <Field label={T('Склад', 'Қойма')} hint={avail ? `${kindRu(kind)} ${T('доступно', 'қолжетімді')}: ${nf(avail.total)}` : undefined}><select value={wh} onChange={(e) => setWh(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
        <Field label={T('Оборудование (для «выбрать N»)', 'Жабдық («N таңдау» үшін)')}><select value={kind} onChange={(e) => { setKind(e.target.value); setSpec(''); }} data-uto="issue-kind">{KINDS.map(([k, ru, kz]) => <option key={k} value={k}>{kk ? kz : ru}</option>)}</select></Field>
        <Field label={T('Модель (для «выбрать N»)', 'Моделі («N таңдау» үшін)')}><select value={spec} onChange={(e) => setSpec(e.target.value)}><option value="">{T('любая', 'кез келген')}</option>{specs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label={T('или выбрать N доступных', 'немесе N қолжетімдіні таңдау')} hint={T('серийные номера подберёт система и запишет в документ', 'сериялық нөмірлерді жүйе таңдап, құжатқа жазады')}><input type="number" min={1} value={count} onChange={(e) => setCount(e.target.value)} disabled={serials.length > 0} /></Field>
      </div>
      <Field label={T('Оборудование по серийному номеру (ONT, Wi-Fi роутер, Mesh)', 'Жабдық сериялық нөмір бойынша (ONT, Wi-Fi роутер, Mesh)')}
        hint={T('Поставьте курсор в поле и отсканируйте наклейку устройства (QR или штрихкод) — сканер сам введёт номер и нажмёт Enter. Без сканера: наберите номер и нажмите Enter или «Добавить». Каждый номер сразу проверяется и появляется в списке ниже.',
          'Курсорды өріске қойып, ONT жапсырмасын сканерлеңіз — сканер нөмірді өзі енгізіп, Enter басады. Сканерсіз: нөмірді теріп, Enter немесе «Қосу» басыңыз. Әр нөмір бірден тексеріледі.')}>
        <span className="uto-scan">
          <input ref={scanRef} value={one} onChange={(e) => setOne(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSerials(one); setOne(''); } }} spellCheck={false} autoComplete="off" placeholder={T('Отсканируйте или введите серийный номер', 'Сканерлеңіз немесе сериялық нөмірді енгізіңіз')} data-uto="issue-scan" aria-label={T('Серийный номер ONT', 'ONT сериялық нөмірі')} />
          <button type="button" className="a-btn a-btn--ghost" disabled={!one.trim()} onClick={() => { addSerials(one); setOne(''); scanRef.current?.focus(); }}>{T('Добавить', 'Қосу')}</button>
        </span></Field>
      {serials.length > 0 ? <ul className="uto-scanlist" data-testid="uto-scan-list" aria-live="polite">
        {serials.map((sn, i) => { const c = checks[sn]; return <li key={sn} className={c === 'wait' || !c ? '' : c.ok ? 'is-ok' : 'is-bad'}>
          <span className="uto-scanlist__n">{i + 1}</span><b className="w-mono">{sn}</b>
          <span className="uto-scanlist__s">{c === 'wait' || !c ? T('проверяем…', 'тексерілуде…') : c.text}</span>
          <button type="button" className="uto-scanlist__x" aria-label={`${T('Убрать', 'Алып тастау')} ${sn}`} onClick={() => removeSerial(sn)}><Icon name="close" /></button></li>; })}
      </ul> : <p className="uto-scanempty">{T('Список пуст. Отсканируйте устройство — номер появится здесь. Либо укажите количество в поле «выбрать N доступных» — номера подберёт система.', 'Тізім бос. Құрылғыны сканерлеңіз — нөмір осында шығады. Немесе «N қолжетімдіні таңдау» өрісінде санын көрсетіңіз.')}</p>}
      {serials.length > 0 && <p className={bad.length ? 'u-err' : 'w-muted'}>{T('В списке', 'Тізімде')}: {serials.length}{(() => { const by: Record<string, number> = {}; for (const sn of serials) { const c = checks[sn]; if (c && c !== 'wait' && c.ok && (c as any).kind) by[(c as any).kind] = (by[(c as any).kind] ?? 0) + 1; } const t = Object.entries(by).map(([k, n]) => `${kindRu(k)} ${n}`).join(', '); return t ? ` (${t})` : ''; })()}{bad.length ? ` · ${T('с ошибкой', 'қатемен')} ${bad.length} — ${T('уберите их, иначе выдача не пройдёт', 'оларды алып тастаңыз')}` : ''}</p>}
      {serials.length > 1 && <button type="button" className="uto-pastebtn" onClick={() => { if (confirm(T(`Очистить список (${serials.length})?`, `Тізімді тазалау (${serials.length})?`))) { setScan(''); setChecks({}); } }}>{T('Очистить список', 'Тізімді тазалау')}</button>}
      <button type="button" className="uto-pastebtn" aria-expanded={paste} onClick={() => setPaste(!paste)}>{paste ? T('Скрыть вставку списком', 'Тізіммен қоюды жасыру') : T('Вставить несколько номеров списком', 'Бірнеше нөмірді тізіммен қою')}</button>
      {paste && <div className="uto-paste"><textarea rows={3} value={pasteText} onChange={(e) => setPasteText(e.target.value)} spellCheck={false} placeholder={T('Номера через пробел, запятую или с новой строки', 'Нөмірлер бос орын, үтір немесе жаңа жол арқылы')} aria-label={T('Список серийных номеров', 'Сериялық нөмірлер тізімі')} />
        <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!pasteText.trim()} onClick={() => { addSerials(pasteText); setPasteText(''); setPaste(false); }}>{T('Добавить в список', 'Тізімге қосу')}</button></div>}
      <h4 className="uto-h4">{T('Расходные материалы', 'Шығын материалдары')}</h4>
      <div className="uto-iss__g">
        {(m?.catalog ?? []).map((c: any) => <Field key={c.id} label={`${c.name}, ${c.unit}`} hint={`${T('на складе', 'қоймада')}: ${nf(onHand(c.id))} ${c.unit}`}><input type="number" min={0} inputMode="decimal" value={qty[c.id] ?? ''} onChange={(e) => setQty({ ...qty, [c.id]: e.target.value })} /></Field>)}
      </div>
      <div className="uto-p__bar"><button type="button" className="a-btn a-btn--primary" disabled={busy || !inst || !wh || bad.length > 0 || waiting || (!serials.length && !(Number(count) >= 1) && !mats.length)} onClick={go} data-uto="issue-send">
        {T('Отправить на подтверждение', 'Растауға жіберу')}{serials.length ? ` · ${T('устройств', 'құрылғы')} ${serials.length}` : count ? ` · ${kindRu(kind)} ${count}` : ''}{mats.length ? ` · ${T('расходники', 'шығын')} ${mats.length}` : ''}</button></div>
      <p className="w-muted">{T('Документ ДП-… уйдёт инсталлятору в приложение («Материалы»). До подтверждения устройства — «Ожидает получения» и не входят в доступный остаток. Выдача не привязана к адресу, заказу или наряду.', 'ДП-… құжаты инсталляторға қосымшаға жіберіледі. Растағанша құрылғылар «Алуды күтуде» және қолжетімді қалдыққа кірмейді. Беру мекенжайға, тапсырысқа не нарядқа байланбайды.')}</p>
      {msg && <p className={msg.ok ? 'a-ok' : 'u-err'} role="status">{msg.text}</p>}
    </div>
  );
}

/* ── записи сверки: отказ, частичный приём, недостача ── */
function Discrepancies({ lang, v, onDone }: { lang: Lang; v: unknown; onDone: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [d, , reload] = useApi<any>('/api/uto/discrepancies', v);
  const [note, setNote] = useState<Record<string, string>>({});
  const list: any[] = d?.discrepancies ?? [];
  if (!list.length) return null;
  const resolve = async (id: string) => { try { await api(`/api/uto/discrepancies/${encodeURIComponent(id)}/resolve`, { note: note[id] ?? '' }); reload(); onDone(); } catch (e: any) { alert(e.message); } };
  return (
    <div className="a-card a-card--table" data-testid="uto-discrepancies">
      <h3 className="a-h3"><Icon name="alert" />{T('Сверка: расхождения при приёме и сдаче', 'Салыстыру: қабылдау мен тапсырудағы айырмашылықтар')} <span className="a-count">{list.length}</span></h3>
      <table className="w-table a-table"><thead><tr><th>{T('Запись', 'Жазба')}</th><th>{T('Когда', 'Қашан')}</th><th>{T('Инсталлятор', 'Инсталлятор')}</th><th>{T('Что не сошлось', 'Не сәйкес келмеді')}</th><th /></tr></thead>
        <tbody>{list.map((x) => <tr key={x.id}><td className="w-mono">{x.id}{x.data?.document ? <small className="w-sub">{x.data.document}</small> : null}</td><td>{dt(x.at)}</td><td>{(x.installer_name ?? '—').replace(/^Инсталлятор\s+/, '')}</td><td>{x.text}</td>
          <td>{(canDo('confirm_terminal_return') || canDo('issue_terminal') || canDo('wfm_dispatch')) && <span className="uto-row-act"><input placeholder={T('Итог сверки', 'Салыстыру қорытындысы')} value={note[x.id] ?? ''} onChange={(e) => setNote({ ...note, [x.id]: e.target.value })} aria-label={T('Итог сверки', 'Салыстыру қорытындысы')} />
            <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => resolve(x.id)}>{T('Разобрано', 'Шешілді')}</button></span>}</td></tr>)}</tbody></table>
    </div>
  );
}

/* ── возвраты: сданные из приложения (принять / отклонить) и приёмка пачкой по скану ── */
function ReturnsTab({ lang, snap, v, onDone }: { lang: Lang; snap: Snap; v: unknown; onDone: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [p, , reload] = useApi<any>('/api/uto/moves?direction=to_warehouse&state=pending&limit=100', v);
  const warehouses: any[] = snap.stock?.warehouses ?? [];
  const [inst, setInst] = useState(''), [wh, setWh] = useState(warehouses.find((w) => w.id === 'WH-CENTRAL')?.id ?? warehouses[0]?.id ?? ''), [scan, setScan] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const decide = async (doc: string, accept: boolean) => {
    const reason = accept ? '' : (prompt(T('Причина отказа', 'Бас тарту себебі')) ?? '');
    if (!accept && !reason.trim()) return;
    try { const j = await api('/api/uto/accept_return', { document: doc, accept, reason }); setMsg({ ok: true, text: j.message }); reload(); onDone(); } catch (e: any) { setMsg({ ok: false, text: e.message }); }
  };
  const bulk = async () => { try { const j = await api('/api/uto/return_stock', { installer_id: inst, warehouse_id: wh, serials: splitList(scan).map(snOf) }); setMsg({ ok: true, text: j.message }); setScan(''); reload(); onDone(); } catch (e: any) { setMsg({ ok: false, text: e.message }); } };
  const docs: any[] = p?.moves ?? [];
  return <>
    {msg && <p className={msg.ok ? 'a-ok' : 'u-err'} role="status">{msg.text}</p>}
    <div className="a-card a-card--table">
      <h3 className="a-h3">{T('Сданы инсталляторами — ждут приёма склада', 'Инсталляторлар тапсырды — қойманың қабылдауын күтуде')} <span className="a-count">{docs.length}</span></h3>
      <table className="w-table a-table"><thead><tr><th>{T('Документ', 'Құжат')}</th><th>{T('От кого', 'Кімнен')}</th><th>{T('Склад', 'Қойма')}</th><th>{T('Серийные номера', 'Сериялық нөмірлер')}</th><th>{T('Когда', 'Қашан')}</th><th /></tr></thead>
        <tbody>{docs.length ? docs.map((d) => <tr key={d.id}><td className="w-mono">{d.id}<small className="w-sub">{d.kind_label}</small></td><td>{String(d.from_name).replace(/^Инсталлятор\s+/, '')}</td><td>{d.to_name}</td><td className="w-mono"><small>{d.serials.join(', ')}</small></td><td>{dt(d.created_at)}</td>
          <td>{canDo('confirm_terminal_return') && <span className="uto-row-act"><button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => decide(d.id, true)}>{T('Принять', 'Қабылдау')}</button><button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => decide(d.id, false)}>{T('Отклонить', 'Бас тарту')}</button></span>}</td></tr>)
          : <tr><td colSpan={6} className="w-empty">{T('Сданных возвратов нет', 'Тапсырылған қайтару жоқ')}</td></tr>}</tbody></table>
      <p className="w-muted">{T('Снятое при демонтаже и замене после приёма уходит на диагностику; свободное — в доступный остаток.', 'Бөлшектеуде шешілгені қабылдағаннан кейін диагностикаға; босы — қолжетімді қалдыққа.')}</p>
    </div>
    {canDo('confirm_terminal_return') && <div className="a-card">
      <h3 className="a-h3">{T('Принять возврат пачкой (скан у окна склада)', 'Қайтаруды топтап қабылдау (қойма терезесінде сканерлеу)')}</h3>
      <div className="uto-iss__g">
        <Field label={T('Инсталлятор', 'Инсталлятор')}><select value={inst} onChange={(e) => setInst(e.target.value)}><option value="">—</option>{(snap.installers as any[]).map((i) => <option key={i.id} value={i.id}>{i.name.replace(/^Инсталлятор\s+/, '')}</option>)}</select></Field>
        <Field label={T('На склад', 'Қоймаға')}><select value={wh} onChange={(e) => setWh(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
      </div>
      <Field label={T('Серийные номера (по одному в строке)', 'Сериялық нөмірлер (әр жолға біреу)')} hint={scan ? `${splitList(scan).length}` : undefined}><textarea rows={3} value={scan} onChange={(e) => setScan(e.target.value)} spellCheck={false} /></Field>
      <div className="uto-p__bar"><button type="button" className="a-btn a-btn--primary" disabled={!inst || !wh || !splitList(scan).length} onClick={bulk}>{T('Принять на склад', 'Қоймаға қабылдау')} · {splitList(scan).length}</button></div>
    </div>}
  </>;
}

function ImportBox({ lang, onDone }: { lang: Lang; onDone: () => void }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [pv, setPv] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<number | null>(null);
  const [done, setDone] = useState<string>('');
  const pick = async (f?: File | null) => {
    if (!f) return;
    setErr(''); setPv(null); setDone(''); setBusy(true);
    try { setPv(await api('/api/uto/import/preview', { file_name: f.name, content_base64: await B64(f) })); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const post = async (onlyValid: boolean) => {
    setBusy(true); setErr(''); setProg(0);
    try {
      let r: any; const step = 500;
      for (let off = 0; off < pv.rows_ok; off += step) { r = await api('/api/uto/import/confirm', { preview_id: pv.preview_id, offset: off, limit: step, only_valid: onlyValid }); setProg(r.progress); }
      setDone(`${T('Партия', 'Партия')} ${r.batch_id}: ${T('оприходовано', 'кіріске алынды')} ${nf(r.posted)} ${T('шт.', 'дана')}`); setPv(null); onDone();
    } catch (e: any) { setErr(e.message); }
    setBusy(false); setProg(null);
  };
  return (
    <div className="a-card uto-imp" data-testid="uto-import">
      <label className="uto-imp__drop"><input type="file" accept=".xlsx,.csv" onChange={(e) => pick(e.target.files?.[0])} disabled={busy} />
        <b>{T('Выберите файл Excel (.xlsx) или CSV', 'Excel (.xlsx) немесе CSV файлын таңдаңыз')}</b><small>{T('от 1 до 5 000 устройств и более, по шаблону; модель — из каталога', '1-ден 5 000-ға дейін және одан көп, үлгі бойынша; модель — каталогтан')}</small></label>
      {busy && prog === null && <p className="w-muted">{T('Проверяем файл…', 'Файлды тексеріп жатырмыз…')}</p>}
      {err && <p className="u-err" role="alert">{err}</p>}
      {done && <p className="a-ok" role="status">{done}</p>}
      {prog !== null && busy && <div className="uto-imp__bar" role="progressbar" aria-valuenow={prog} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${prog}%` }} /><span>{prog} %</span></div>}
      {pv && <>
        <p><b>{pv.message}</b></p>
        {pv.summary.length > 0 && <table className="w-table a-table"><thead><tr><th>{T('Модель', 'Модель')}</th><th>{T('Склад', 'Қойма')}</th><th>{T('Накладная', 'Жүкқұжат')}</th><th className="w-num">{T('Шт.', 'Дана')}</th></tr></thead>
          <tbody>{pv.summary.map((g: any, i: number) => <tr key={i}><td>{g.model}</td><td>{g.warehouse}</td><td>{g.invoice}</td><td className="w-num">{nf(g.count)}</td></tr>)}</tbody></table>}
        {pv.errors.length > 0 && <details open className="uto-imp__err"><summary>{T('Ошибки по строкам', 'Жолдар бойынша қателер')} · {pv.errors.length}</summary>
          <div className="uto-p__bar"><button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => downloadCsv(`Ошибки импорта — ${pv.file_name}.csv`, [['Строка', 'Поле', 'Что не так'], ...pv.errors.map((e: any) => [e.row, e.field, e.message])])}><Icon name="download" />{T('Скачать отчёт об ошибках (CSV)', 'Қателер есебін жүктеу (CSV)')}</button></div>
          <table className="w-table a-table"><thead><tr><th className="w-num">{T('Строка', 'Жол')}</th><th>{T('Поле', 'Өріс')}</th><th>{T('Что не так', 'Не дұрыс емес')}</th></tr></thead>
            <tbody>{pv.errors.slice(0, 300).map((e: any, i: number) => <tr key={i}><td className="w-num">{e.row}</td><td>{e.field}</td><td>{e.message}</td></tr>)}</tbody></table>
          {pv.errors.length > 300 && <p className="w-muted">{T('…и ещё', '…тағы')} {pv.errors.length - 300}</p>}</details>}
        {pv.sample.length > 0 && <details className="uto-imp__s"><summary>{T('Предварительный просмотр', 'Алдын ала қарау')} · {Math.min(20, pv.rows_ok)} {T('из', '/')} {nf(pv.rows_ok)}</summary>
          <table className="w-table a-table"><thead><tr><th>{T('Серийный номер', 'Сериялық нөмір')}</th><th>{T('Производитель', 'Өндіруші')}</th><th>{T('Модель', 'Модель')}</th><th>MAC</th><th>{T('Инв. №', 'Инв. №')}</th><th>{T('Дата', 'Күні')}</th></tr></thead>
            <tbody>{pv.sample.map((r: any) => <tr key={r.serial}><td className="w-mono">{r.serial}</td><td>{r.vendor}</td><td>{r.model}</td><td className="w-mono">{r.mac ?? '—'}</td><td>{r.inventory_no ?? '—'}</td><td>{r.received}</td></tr>)}</tbody></table></details>}
        <div className="uto-p__bar">
          <button type="button" className="a-btn a-btn--primary" disabled={busy || !pv.can_post} onClick={() => post(false)}>{T('Подтвердить импорт', 'Импортты растау')} · {nf(pv.rows_ok)}</button>
          {!pv.can_post && pv.can_post_valid && <button type="button" className="a-btn a-btn--ghost" disabled={busy} onClick={() => post(true)}>{T('Оприходовать только готовые строки', 'Тек дайын жолдарды кіріске алу')}</button>}
        </div>
      </>}
    </div>
  );
}

function BatchList({ lang, v }: { lang: Lang; v: number }) {
  const kk = lang === 'kk';
  const [b, setB] = useState<any[] | null>(null);
  useEffect(() => { api('/api/uto/batches').then((j) => setB(j.batches), () => setB([])); }, [v]);
  if (!b) return null;
  return <div className="a-card a-card--table"><h3 className="a-h3">{kk ? 'Партиялар тарихы' : 'История партий'}</h3><table className="w-table a-table"><thead><tr><th>{kk ? 'Партия' : 'Партия'}</th><th>{kk ? 'Файл' : 'Файл'}</th><th>{kk ? 'Жүкқұжат' : 'Накладная'}</th><th>{kk ? 'Жеткізуші' : 'Поставщик'}</th><th>{kk ? 'Қойма' : 'Склад'}</th><th className="w-num">{kk ? 'Дана' : 'Шт.'}</th><th>{kk ? 'Күйі' : 'Состояние'}</th><th>{kk ? 'Кім' : 'Кто'}</th></tr></thead>
    <tbody>{b.length ? b.map((x) => <tr key={x.id}><td className="w-mono">{x.id}</td><td>{x.file_name}</td><td>{x.invoice_no}</td><td>{x.supplier ?? '—'}</td><td>{x.warehouse_name ?? '—'}</td><td className="w-num">{nf(x.rows_posted)} / {nf(x.rows_total)}</td>
      <td>{x.state === 'posted' ? (kk ? 'өткізілді' : 'проведена') : (kk ? 'жүктелуде' : 'загружается')}</td><td><ActorChip actor={x.actor} /></td></tr>) : <tr><td colSpan={8} className="w-muted">{kk ? 'Партиялар жоқ' : 'Партий пока нет'}</td></tr>}</tbody></table></div>;
}

const MOVE_KINDS: Array<[string, string, string]> = [['warehouse_installer', 'Склад → инсталлятор', 'Қойма → инсталлятор'], ['installer_warehouse', 'Инсталлятор → склад', 'Инсталлятор → қойма'], ['installer_installer', 'Инсталлятор → инсталлятор', 'Инсталлятор → инсталлятор'],
  ['warehouse_warehouse', 'Склад → склад', 'Қойма → қойма'], ['installer_subscriber', 'Установка у абонента', 'Абонентке орнату'], ['installer_diagnosis', 'На диагностику', 'Диагностикаға'], ['diagnosis_reissue', 'Повторная выдача', 'Қайта беру']];
function MoveList({ lang, v, fixed, filters, snap, title, focus }: { lang: Lang; v: unknown; fixed?: Record<string, string>; filters?: boolean; snap?: Snap; title?: string; focus?: string | null }) {
  const kk = lang === 'kk';
  const T = (ru: string, kz: string) => (kk ? kz : ru);
  const [f, setF] = useState<Record<string, string>>({});
  const all = { ...f, ...(fixed ?? {}) };
  const qs = Object.entries(all).filter(([, x]) => x).map(([k, x]) => `${k}=${encodeURIComponent(x)}`).join('&');
  const [m] = useApi<any>(`/api/uto/moves?limit=200${qs ? `&${qs}` : ''}`, v);
  const [open, setOpen] = useState<string | null>(focus ?? null);
  useEffect(() => { if (focus) { setOpen(focus); setTimeout(() => document.querySelector(`[data-doc="${focus}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60); } }, [focus, m]);
  const moves: any[] = m?.moves ?? [];
  const stateLabel = (x: any) => x.state === 'pending' ? T('ждёт приёма', 'қабылдауды күтуде') : x.state === 'rejected' ? T('отклонён', 'қабылданбады') : x.partial ? T('принят частично', 'ішінара қабылданды') : T('проведён', 'өткізілді');
  return <div className="a-card a-card--table" data-testid="uto-moves">
    {title && <h3 className="a-h3">{title} <span className="a-count">{moves.length}</span></h3>}
    {filters && <div className="uto-iss__g">
      <Field label={T('Серийный номер', 'Сериялық нөмір')}><input value={f.serial ?? ''} onChange={(e) => setF({ ...f, serial: e.target.value })} spellCheck={false} /></Field>
      <Field label={T('Инсталлятор', 'Инсталлятор')}><select value={f.installer_id ?? ''} onChange={(e) => setF({ ...f, installer_id: e.target.value })}><option value="">{T('все', 'барлығы')}</option>{((snap?.installers ?? []) as any[]).map((i) => <option key={i.id} value={i.id}>{i.name.replace(/^Инсталлятор\s+/, '')}</option>)}</select></Field>
      <Field label={T('Склад', 'Қойма')}><select value={f.warehouse_id ?? ''} onChange={(e) => setF({ ...f, warehouse_id: e.target.value })}><option value="">{T('все', 'барлығы')}</option>{((snap?.stock?.warehouses ?? []) as any[]).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
      <Field label={T('Вид операции', 'Операция түрі')}><select value={f.kind ?? ''} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="">{T('все', 'барлығы')}</option>{MOVE_KINDS.map(([k, ru, kz]) => <option key={k} value={k}>{kk ? kz : ru}</option>)}</select></Field>
    </div>}
    <table className="w-table a-table"><thead><tr><th>{T('Документ', 'Құжат')}</th><th>{T('Операция', 'Операция')}</th><th>{T('Отправитель', 'Жіберуші')}</th><th>{T('Получатель', 'Алушы')}</th><th>{T('Состав', 'Құрамы')}</th><th>{T('Основание', 'Негіз')}</th><th>{T('Время', 'Уақыт')}</th><th>{T('Состояние', 'Күйі')}</th></tr></thead>
      <tbody>{moves.length ? moves.map((x) => <Fragment key={x.id}>
        <tr onClick={() => setOpen(open === x.id ? null : x.id)} style={{ cursor: 'pointer' }} data-doc={x.id} className={focus === x.id ? 'uto-pg__focus' : undefined}><td className="w-mono">{x.id}</td><td>{x.kind_label}</td><td>{x.from_name}</td><td>{x.to_name}</td>
          <td>{x.items ? `${x.ont_count === x.items ? 'ONT' : T('устройств', 'құрылғы')} ${x.items} ${T('шт.', 'дана')}` : ''}{x.lines?.length ? <small className="w-sub">{x.lines.map((l: any) => `${l.name} ${l.qty_accepted != null && l.qty_accepted !== l.qty_sent ? `${l.qty_accepted}/` : ''}${l.qty_sent} ${l.unit}`).join(', ')}</small> : null}</td>
          <td>{x.basis}{x.reason ? <small className="w-sub">{T('Причина', 'Себебі')}: {x.reason}</small> : null}</td><td>{dt(x.created_at)}</td>
          <td><span className={`w-tag w-tag--${x.state === 'pending' ? 'warn' : x.state === 'rejected' || x.partial ? 'bad' : 'ok'}`}>{stateLabel(x)}</span>{x.exception_id ? <small className="w-sub">{x.exception_id}</small> : null}</td></tr>
        {open === x.id && <tr key={`${x.id}-sn`}><td colSpan={8} className="w-mono"><small>{x.serials.map((s: string) => x.rejected?.includes(s) ? `✕ ${s}` : s).join(', ') || '—'}</small></td></tr>}
      </Fragment>) : <tr><td colSpan={8} className="w-muted">{T('Документов нет', 'Құжат жоқ')}</td></tr>}</tbody></table>
  </div>;
}
