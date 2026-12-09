/**
 * УТО: путь роутера по рукам и действия сотрудников.
 *   Кладовщик принимает партию по накладной → выдаёт инсталлятору под наряд заказа → инсталлятор ставит у абонента (акт монтажа)
 *   → снятый / неустановленный роутер инсталлятор сдаёт, кладовщик принимает (исправен / неисправен).
 * Каждая кнопка видна только тому, у кого есть право (TMF672), а в историю устройства пишется сотрудник, который нажал.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
    flow_t: 'Как роутер идёт по рукам', flow_s: 'Каждый шаг делает свой сотрудник, по своему документу. Кто нажал — тот и записан в истории устройства.',
    s1: 'Приход на склад', s1d: 'Принимает партию от поставщика, сверяет серийные номера', s1doc: 'Товарная накладная',
    s2: 'Выдача инсталлятору', s2d: 'Выдаёт роутер под конкретный заказ и инсталлятора', s2doc: 'Наряд на подключение',
    s3: 'Установка у абонента', s3d: 'Ставит роутер в квартиру, подключает к порту ОРК', s3doc: 'Акт монтажа',
    s4: 'Возврат на склад', s4d: 'Инсталлятор сдаёт снятый или неустановленный роутер, кладовщик проверяет', s4doc: 'Акт возврата',
    r_store: 'Склад УТО', r_inst: 'Инсталлятор', r_inst_store: 'Инсталлятор → склад УТО',
    n_stock: 'на складе', n_field: 'у инсталляторов', n_inst: 'установлено', n_ret: 'ждут приёмки',
    you: 'Это делаете вы', only_view: 'Вы смотрите — менять может только роль, указанная на шаге.',
    a_receive: 'Принять партию', a_issue: 'Выдать инсталлятору', a_install: 'Подтвердить установку', a_return: 'Принять возврат', a_transfer: 'Переместить',
    wh: 'Склад', model: 'Модель', doc: 'Номер документа', count: 'Количество', serials: 'Серийные номера (по одному в строке)',
    serials_h: 'Пусто — номера присвоятся по порядку', by_count: 'По количеству', by_list: 'Списком серийных номеров',
    device: 'Устройство', order: 'Заказ', installer: 'Инсталлятор', cond: 'Состояние', ok: 'Исправен — снова можно выдавать', faulty: 'Неисправен — не выдаётся',
    to_wh: 'На склад', cancel: 'Отмена', save: 'Записать', close: 'Готово', saving: 'Записываем…',
    no_port: 'порт не зарезервирован', port: 'порт', none: 'Нет подходящих', who_rec: 'Будет записано от вашего имени',
    doc_auto: 'Пусто — номер сформируется сам', mine: 'выданы вам',
  },
  kk: {
    flow_t: 'Роутер кімнің қолынан өтеді', flow_s: 'Әр қадамды өз қызметкері өз құжатымен жасайды. Кім басса — құрылғы тарихында сол жазылады.',
    s1: 'Қоймаға кіріс', s1d: 'Жеткізушіден партияны қабылдайды, сериялық нөмірлерді тексереді', s1doc: 'Тауарлық жүкқұжат',
    s2: 'Монтажшыға беру', s2d: 'Роутерді нақты тапсырыс пен монтажшыға береді', s2doc: 'Қосылу наряды',
    s3: 'Абонентке орнату', s3d: 'Роутерді пәтерге қояды, ОРК портына қосады', s3doc: 'Монтаж актісі',
    s4: 'Қоймаға қайтару', s4d: 'Монтажшы шешілген не орнатылмаған роутерді тапсырады, қоймашы тексереді', s4doc: 'Қайтару актісі',
    r_store: 'Қоймашы', r_inst: 'Монтажшы', r_inst_store: 'Монтажшы → қоймашы',
    n_stock: 'қоймада', n_field: 'монтажшыларда', n_inst: 'орнатылған', n_ret: 'қабылдауды күтуде',
    you: 'Мұны сіз жасайсыз', only_view: 'Сіз қарап отырсыз — өзгертуді тек қадамда көрсетілген рөл жасай алады.',
    a_receive: 'Партияны қабылдау', a_issue: 'Монтажшыға беру', a_install: 'Орнатуды растау', a_return: 'Қайтаруды қабылдау', a_transfer: 'Ауыстыру',
    wh: 'Қойма', model: 'Модель', doc: 'Құжат нөмірі', count: 'Саны', serials: 'Сериялық нөмірлер (әр жолға біреу)',
    serials_h: 'Бос болса — нөмірлер ретімен беріледі', by_count: 'Саны бойынша', by_list: 'Сериялық нөмірлер тізімі',
    device: 'Құрылғы', order: 'Тапсырыс', installer: 'Монтажшы', cond: 'Күйі', ok: 'Жарамды — қайта беруге болады', faulty: 'Ақаулы — берілмейді',
    to_wh: 'Қоймаға', cancel: 'Болдырмау', save: 'Жазу', close: 'Дайын', saving: 'Жазылуда…',
    no_port: 'порт брондалмаған', port: 'порт', none: 'Сәйкес келетін жоқ', who_rec: 'Сіздің атыңыздан жазылады',
    doc_auto: 'Бос болса — нөмір өзі қойылады', mine: 'сізге берілген',
  },
};
type Dict = typeof L.ru;
const tx = (lang: Lang): Dict => (lang === 'kk' ? L.kk : L.ru);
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

/* ── Схема: 4 шага, кто делает, по какому документу, сколько устройств на шаге сейчас ── */
export function UtoFlow({ lang, snap, onPick }: { lang: Lang; snap: Snap; onPick: (grp: string) => void }) {
  const d = tx(lang);
  const acc = useAccounts();
  const people = (role: string) => acc.filter((a) => a.role === role).map((a) => a.name);
  const n = (s: string[]) => snap.terminals.filter((x: any) => s.includes(x.status)).length;
  const steps: Array<{ k: Kind; title: string; desc: string; doc: string; who: string; names: string[]; count: number; unit: string; grp: string; icon: string }> = [
    { k: 'receive', title: d.s1, desc: d.s1d, doc: d.s1doc, who: d.r_store, names: people('Склад УТО'), count: n(['in_stock']), unit: d.n_stock, grp: 'stock', icon: 'box' },
    { k: 'issue', title: d.s2, desc: d.s2d, doc: d.s2doc, who: d.r_store, names: people('Склад УТО'), count: n(['issued']), unit: d.n_field, grp: 'field', icon: 'user' },
    { k: 'install', title: d.s3, desc: d.s3d, doc: d.s3doc, who: d.r_inst, names: snap.installers.map((i: any) => instName(i.name)), count: n(['installed']), unit: d.n_inst, grp: 'installed', icon: 'home' },
    { k: 'return', title: d.s4, desc: d.s4d, doc: d.s4doc, who: d.r_inst_store, names: people('Склад УТО'), count: n(['return_pending', 'removed']), unit: d.n_ret, grp: 'field', icon: 'back' },
  ];
  const any = steps.some((s) => canDo(FN[s.k]));
  return (
    <section className="a-card u-flow a-rise" aria-labelledby="u-flow-t" data-testid="uto-flow">
      <header className="u-flow__head">
        <h2 id="u-flow-t" className="a-h3">{d.flow_t}</h2>
        <p className="w-muted">{d.flow_s}{!any && <> {d.only_view}</>}</p>
      </header>
      <ol className="u-flow__steps">
        {steps.map((s, i) => {
          const mine = canDo(FN[s.k]);
          return (
            <li key={s.k} className={`u-step ${mine ? 'is-mine' : ''}`} data-step={s.k}>
              <span className="u-step__no" aria-hidden="true">{i + 1}</span>
              <div className="u-step__top"><span className="u-step__ico"><Icon name={s.icon} /></span><b>{s.title}</b></div>
              <p className="u-step__desc">{s.desc}</p>
              <dl className="u-step__facts">
                <div><dt>{lang === 'kk' ? 'Кім' : 'Кто'}</dt><dd>{s.who}{s.names.length > 0 && <small>{s.names.join(', ')}</small>}</dd></div>
                <div><dt>{lang === 'kk' ? 'Құжат' : 'Документ'}</dt><dd>{s.doc}</dd></div>
              </dl>
              <button type="button" className="u-step__count" onClick={() => onPick(s.grp)} aria-label={`${s.count} ${s.unit}`}>
                <b>{s.count}</b> {s.unit}
              </button>
              {mine && <span className="u-step__you"><Icon name="check" />{d.you}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ── Кнопки действий на реестре (только разрешённые роли) ── */
export function UtoActions({ lang, snap }: { lang: Lang; snap: Snap }) {
  const d = tx(lang);
  const [open, setOpen] = useState<Kind | null>(null);
  const pending = snap.terminals.filter((x: any) => x.status === 'return_pending' || x.status === 'removed').length;
  const items: Array<{ k: Kind; label: string; icon: string; badge?: number; primary?: boolean }> = [
    { k: 'receive', label: d.a_receive, icon: 'download', primary: true },
    { k: 'issue', label: d.a_issue, icon: 'user' },
    { k: 'install', label: d.a_install, icon: 'home' },
    { k: 'return', label: d.a_return, icon: 'back', badge: pending },
    { k: 'transfer', label: d.a_transfer, icon: 'route' },
  ].filter((x) => canDo(FN[x.k as Kind])) as any;
  if (!items.length) return null;
  return (
    <>
      <div className="u-actions" role="group" aria-label={lang === 'kk' ? 'УТО әрекеттері' : 'Действия УТО'}>
        {items.map((x) => (
          <button key={x.k} type="button" className={`a-btn a-btn--sm ${x.primary ? 'a-btn--primary' : 'a-btn--ghost'}`} onClick={() => setOpen(x.k)} data-uto={x.k}>
            <Icon name={x.icon} />{x.label}{!!x.badge && <span className="u-badge">{x.badge}</span>}
          </button>
        ))}
      </div>
      {open && <UtoDialog kind={open} lang={lang} snap={snap} onClose={() => setOpen(null)} />}
    </>
  );
}

/* ── Кнопки в паспорте устройства: только то, что можно сделать с ним сейчас ── */
export function PassportActions({ lang, snap, tt }: { lang: Lang; snap: Snap; tt: any }) {
  const d = tx(lang);
  const [open, setOpen] = useState<Kind | null>(null);
  const acts: Array<{ k: Kind; label: string; icon: string }> = [];
  if (tt.status === 'in_stock' && tt.kind === 'ONT') acts.push({ k: 'issue', label: d.a_issue, icon: 'user' });
  if (tt.status === 'issued') acts.push({ k: 'install', label: d.a_install, icon: 'home' });
  if (tt.status === 'return_pending' || tt.status === 'removed') acts.push({ k: 'return', label: d.a_return, icon: 'back' });
  if (tt.status === 'in_stock' || tt.status === 'faulty') acts.push({ k: 'transfer', label: d.a_transfer, icon: 'route' });
  const allowed = acts.filter((a) => canDo(FN[a.k]));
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
  const dev = kind === 'issue' ? pick(['in_stock'], true) : kind === 'install' ? pick(['issued']) : kind === 'return' ? pick(['return_pending', 'removed'])
    : kind === 'transfer' ? pick(['in_stock', 'faulty']) : { list: [], cur: '' };
  const devRow = snap.terminals.find((x: any) => x.serial === dev.cur);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    let body: Record<string, unknown> = {};
    if (kind === 'receive') {
      const serials = v('mode') === 'list' ? v('serials').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean) : [];
      body = { warehouse_id: v('warehouse_id'), spec_id: v('spec_id'), document_ref: v('document_ref'), ...(serials.length ? { serials } : { count: Number(v('count')) }) };
    } else if (kind === 'issue') body = { ont_serial: dev.cur, order_id: v('order_id'), installer_id: v('installer_id'), document_ref: v('document_ref') || undefined };
    else if (kind === 'install') body = { ont_serial: dev.cur, order_id: devRow?.order_id, document_ref: v('document_ref') || undefined };
    else if (kind === 'return') body = { ont_serial: dev.cur, order_id: devRow?.order_id, condition: v('condition'), warehouse_id: v('warehouse_id') };
    else body = { ont_serial: dev.cur, to_warehouse_id: v('to_warehouse_id'), document_ref: v('document_ref') || undefined };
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
  const docInput = (required: boolean, placeholder?: string) => (
    <Field label={d.doc} hint={required ? undefined : d.doc_auto}>
      <input name="document_ref" value={v('document_ref')} onChange={(e) => set('document_ref', e.target.value)} required={required} autoComplete="off" spellCheck={false}
        placeholder={placeholder} />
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
    {docInput(true, lang === 'kk' ? 'мыс., ТЖ-2026-0412…' : 'напр., ТН-2026-0412…')}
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
    {docInput(false, `НР-${v('order_id')}`)}
  </>);
  if (kind === 'install') body = (<>
    {devSelect}
    {devRow && <p className="u-note">{devRow.order_id} · {String(snap.orders.find((o: any) => o.order_id === devRow.order_id)?.address?.name ?? '').replace(/^Демо-ауыл,\s*/, '')}
      {devRow.apartment ? `, кв. ${devRow.apartment}` : ''}</p>}
    {docInput(false, `АМ-${devRow?.order_id ?? ''}`)}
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
  if (kind === 'transfer') body = (<>{devSelect}{whSelect('to_warehouse_id', d.to_wh)}{docInput(false, 'ПМ-…')}</>);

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
