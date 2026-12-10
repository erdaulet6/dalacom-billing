/**
 * Экран 6 «Загрузки» — разделы инженера сети (бриф 03 «Кто работает»: загрузки, каталог, заказы на ресурс, плановые работы):
 *   Каталог типов (TMF634) и цепочка «подключён к» (TMF639 resourceRelationship), заказы на ресурс (TMF652), плановые работы (TMF655).
 * Оператор и руководство видят разделы, менять может только инженер (права TMF672). Тексты ru / kk.
 */
import { useState, type ReactNode } from 'react';
import { canDo } from './handbook.tsx';
import type { Snap } from './useLive.ts';
import type { Lang } from './i18n.ts';
import { useJson, post } from './wfm.tsx';
import './techacc.css';

const T = {
  ru: {
    catalog: 'Каталог', ro: 'Заказы на ресурс', cr: 'Плановые работы', nodeTypes: 'Типы узла 1-го каскада', allTypes: 'Все типы оборудования',
    catalogNote: 'Тип оборудования заводит инженер сети — единственное ручное действие с данными сети. Новый тип узла — новая запись каталога, модель и экраны не меняются.',
    addType: 'Завести тип', name: 'Название', category: 'Класс (SID)', vendor: 'Производитель', model: 'Модель', part: 'Артикул', sku: 'SKU', ports: 'Портов',
    isNode: 'Тип узла 1-го каскада', badge: 'Метка в атласе', save: 'Сохранить', retire: 'Вывести из употребления', activate: 'Вернуть', retired: 'выведен', seed: 'начальная загрузка', inst: 'экз.',
    chain: 'Цепочка «подключён к»', chainPh: 'Порт, ОРК, сплиттер или ONT: ORKSPN-MNS-1-3-P03', show: 'Показать', node: 'Узел 1-го каскада', cascades: 'каскадов',
    incomplete: 'Цепочка не доходит до OLT', kinds: { olt: 'OLT', olt_port: 'Порт PON', splitter: 'Сплиттер', box: 'ОРК', port: 'Порт ОРК', ont: 'ONT', closure: 'Муфта', odf: 'ОРШ', resource: 'Ресурс', pole: 'Опора', manhole: 'Колодец', site: 'Площадка' } as Record<string, string>,
    in: 'в',
    newRo: 'Новый заказ на ресурс', type: 'Вид', items: 'Позиции (действие ресурс [версия]) — по строке', itemsPh: 'add ORK-NEW-01\ndelete ORK-OLD-01', ref: 'Основание (CR-…, SP-…)', priority: 'Приоритет 0–4',
    create: 'Создать', start: 'Начать', hold: 'Приостановить', resume: 'Возобновить', complete: 'Завершить', fail: 'Сбой', partial: 'Частично', cancel: 'Отменить', reasonPh: 'Причина',
    measure: 'Измерение, дБм', doMeasure: 'Записать', accepted: 'Приёмка', passed: 'пройдено', failedM: 'не пройдено', impact: 'Затронуто услуг', norm: 'Норма {l}…{u} дБм',
    newCr: 'Новые плановые работы', desc: 'Описание', outage: 'Перерыв связи', noOutage: 'Без перерыва', startAt: 'Начало', endAt: 'Окончание', targets: 'Ресурсы под работами (ID через пробел)',
    windowNote: 'С перерывом связи — только 02:00–06:00, уведомление абонентов за 24 часа (отправляет CRM). Без перерыва — в любое время.',
    next: { request_authorization: 'Запросить разрешение', await_approval: 'На согласование', approve: 'Согласовать', schedule: 'Запланировать', start: 'Начать работы', complete: 'Завершить', review: 'Разбор после работ' } as Record<string, string>,
    fallback: 'Откат', reject: 'Отклонить', notice: 'Уведомление в CRM', none: 'Пока пусто.', readOnly: 'Только просмотр: менять может инженер сети.',
  },
  kk: {
    catalog: 'Каталог', ro: 'Ресурсқа тапсырыстар', cr: 'Жоспарлы жұмыстар', nodeTypes: '1-каскад торабының түрлері', allTypes: 'Жабдықтың барлық түрлері',
    catalogNote: 'Жабдық түрін желі инженері енгізеді — желі деректерімен жалғыз қолмен әрекет. Жаңа торап түрі — каталогтағы жаңа жазба, модель мен экрандар өзгермейді.',
    addType: 'Түрді енгізу', name: 'Атауы', category: 'Класс (SID)', vendor: 'Өндіруші', model: 'Модель', part: 'Артикул', sku: 'SKU', ports: 'Порт саны',
    isNode: '1-каскад торабының түрі', badge: 'Атлас белгісі', save: 'Сақтау', retire: 'Қолданыстан шығару', activate: 'Қайтару', retired: 'шығарылған', seed: 'бастапқы жүктеу', inst: 'дана',
    chain: '«Қосылған» тізбегі', chainPh: 'Порт, ОРК, сплиттер немесе ONT: ORKSPN-MNS-1-3-P03', show: 'Көрсету', node: '1-каскад торабы', cascades: 'каскад',
    incomplete: 'Тізбек OLT-ге жетпейді', kinds: { olt: 'OLT', olt_port: 'PON порты', splitter: 'Сплиттер', box: 'ОРК', port: 'ОРК порты', ont: 'ONT', closure: 'Муфта', odf: 'ОРШ', resource: 'Ресурс', pole: 'Тірек', manhole: 'Құдық', site: 'Алаң' } as Record<string, string>,
    in: 'ішінде',
    newRo: 'Ресурсқа жаңа тапсырыс', type: 'Түрі', items: 'Позициялар (әрекет ресурс [нұсқа]) — әр жолға', itemsPh: 'add ORK-NEW-01\ndelete ORK-OLD-01', ref: 'Негіз (CR-…, SP-…)', priority: 'Басымдық 0–4',
    create: 'Құру', start: 'Бастау', hold: 'Тоқтата тұру', resume: 'Жалғастыру', complete: 'Аяқтау', fail: 'Іркіліс', partial: 'Ішінара', cancel: 'Бас тарту', reasonPh: 'Себебі',
    measure: 'Өлшем, дБм', doMeasure: 'Жазу', accepted: 'Қабылдау', passed: 'өтті', failedM: 'өтпеді', impact: 'Әсер еткен қызмет', norm: 'Норма {l}…{u} дБм',
    newCr: 'Жаңа жоспарлы жұмыстар', desc: 'Сипаттама', outage: 'Байланыс үзілісі', noOutage: 'Үзіліссіз', startAt: 'Басталуы', endAt: 'Аяқталуы', targets: 'Жұмыстағы ресурстар (ID бос орын арқылы)',
    windowNote: 'Байланыс үзілісімен — тек 02:00–06:00, абоненттерге 24 сағат бұрын хабарлама (CRM жібереді). Үзіліссіз — кез келген уақытта.',
    next: { request_authorization: 'Рұқсат сұрау', await_approval: 'Келісуге', approve: 'Келісу', schedule: 'Жоспарлау', start: 'Жұмысты бастау', complete: 'Аяқтау', review: 'Жұмыстан кейінгі талдау' } as Record<string, string>,
    fallback: 'Кері қайтару', reject: 'Қабылдамау', notice: 'CRM-ге хабарлама', none: 'Әзірге бос.', readOnly: 'Тек қарау: желі инженері өзгерте алады.',
  },
};
const RO_ST: Record<Lang, Record<string, string>> = {
  ru: { acknowledged: 'Принят', inProgress: 'В работе', completed: 'Выполнен', held: 'Приостановлен', failed: 'Сбой', partial: 'Частично выполнен', cancelled: 'Отменён', pending: 'Ожидает начала', rejected: 'Отклонён' },
  kk: { acknowledged: 'Қабылданды', inProgress: 'Жұмыста', completed: 'Орындалды', held: 'Тоқтатылды', failed: 'Іркіліс', partial: 'Ішінара орындалды', cancelled: 'Бас тартылды', pending: 'Басталуын күтуде', rejected: 'Қабылданбады' },
};
const RO_TYPE: Record<Lang, Record<string, string>> = {
  ru: { commissioning: 'Ввод в эксплуатацию', replacement: 'Замена неисправного', modernization: 'Модернизация', decommissioning: 'Вывод', firmware: 'Обновление прошивки' },
  kk: { commissioning: 'Пайдалануға енгізу', replacement: 'Ақаулыны ауыстыру', modernization: 'Жаңғырту', decommissioning: 'Шығару', firmware: 'Микробағдарламаны жаңарту' },
};
const CR_ST: Record<Lang, Record<string, string>> = {
  ru: { acknowledged: 'Принят', requestForAuthorization: 'Запрошено разрешение', waitForApproval: 'Ожидает согласования', approved: 'Согласовано', scheduled: 'Запланировано', inProgress: 'Выполняется',
    completed: 'Завершено', failed: 'Сбой', fallbackExecution: 'Откат', postImplementationReview: 'Разбор после работ', cancelled: 'Отменено', rejected: 'Отклонено' },
  kk: { acknowledged: 'Қабылданды', requestForAuthorization: 'Рұқсат сұралды', waitForApproval: 'Келісуді күтуде', approved: 'Келісілді', scheduled: 'Жоспарланды', inProgress: 'Орындалуда',
    completed: 'Аяқталды', failed: 'Іркіліс', fallbackExecution: 'Кері қайтару', postImplementationReview: 'Жұмыстан кейінгі талдау', cancelled: 'Бас тартылды', rejected: 'Қабылданбады' },
};
const CR_NEXT: Record<string, string> = { acknowledged: 'request_authorization', requestForAuthorization: 'await_approval', waitForApproval: 'approve', approved: 'schedule', scheduled: 'start', inProgress: 'complete', completed: 'review' };
const TONE: Record<string, string> = { acknowledged: 'warn', inProgress: 'info', completed: 'ok', held: 'warn', failed: 'bad', partial: 'warn', cancelled: 'mute', rejected: 'mute',
  requestForAuthorization: 'warn', waitForApproval: 'warn', approved: 'info', scheduled: 'info', fallbackExecution: 'bad', postImplementationReview: 'mute' };
const dmhm = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const Tmf = ({ children }: { children: ReactNode }) => <p className="os-tmf">{children}</p>;
function useAct(reload: () => void) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const run = async (key: string, url: string, body: object, after?: () => void) => {
    setBusy(key); setMsg(null);
    try { const j = await post(url, body); setMsg({ ok: true, text: j.message ?? 'OK' }); after?.(); reload(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const view = msg ? <p className={msg.ok ? 'wf-msg' : 'u-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p> : null;
  return { run, busy, view };
}

/* ═══════════════ Каталог (TMF634) и цепочка ═══════════════ */
export function CatalogPanel({ lang, snap }: { lang: Lang; snap: Snap }) {
  const d = T[lang];
  const [data, err, reload] = useJson<any>('/api/ops/catalog', snap.version);
  const { run, busy, view } = useAct(reload);
  const [f, setF] = useState<Record<string, any>>({ category: 'EquipmentHolder', node_role: false });
  const [q, setQ] = useState('');
  const [chain, setChain] = useState<any>(null);
  const [cErr, setCErr] = useState('');
  const can = canDo('catalog_manage');
  if (err) return <p className="u-err" role="alert">{err}</p>;
  if (!data) return <div className="w-loading">…</div>;
  const look = async () => {
    setCErr(''); setChain(null);
    try { const r = await fetch(`/api/ops/chain/${encodeURIComponent(q.trim())}`, { credentials: 'same-origin' }); const j = await r.json(); if (!j.ok) throw new Error(j.error?.message ?? 'Ошибка'); setChain(j.chain); }
    catch (e: any) { setCErr(e.message); }
  };
  const inp = (k: string, label: string, type = 'text') => <label className="u-field"><span>{label}</span><input type={type} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} name={k} /></label>;
  return (
    <>
      {view}
      <section className="a-card os-list" data-testid="node-types">
        <h3 className="a-h3">{d.nodeTypes}</h3>
        <p className="w-muted">{d.catalogNote}</p>
        <ul>
          {data.node_types.map((s: any) => (
            <li key={s.id} className="os-row">
              <span className="w-tag w-tag--info">{s.badge}</span>
              <span className="os-row__m"><b className="os-row__t">{s.name}</b><small>{s.description ?? ''} · <span className="w-mono">{s.id}</span>{s.lifecycle_status === 'retired' ? ` · ${d.retired}` : ''}</small></span>
              {can && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy} onClick={() => run(s.id, `/api/ops/catalog/${s.id}/lifecycle`, { status: s.lifecycle_status === 'retired' ? 'active' : 'retired' })}>{s.lifecycle_status === 'retired' ? d.activate : d.retire}</button>}
            </li>
          ))}
          <li className="os-row"><span className="w-tag w-tag--mute">—</span><span className="os-row__m"><b className="os-row__t">{lang === 'kk' ? 'Торапсыз' : 'Без узла'}</b><small>{lang === 'kk' ? 'ОРК тікелей OLT-ден қоректенеді' : 'ОРК питается прямо от OLT'}</small></span></li>
        </ul>
      </section>
      <section className="a-card" data-testid="chain">
        <h3 className="a-h3">{d.chain}</h3>
        <div className="os-drop__form">
          <label className="u-field"><span>ID</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={d.chainPh} name="chain" onKeyDown={(e) => { if (e.key === 'Enter') look(); }} /></label>
          <button type="button" className="a-btn a-btn--primary" disabled={!q.trim()} onClick={look}>{d.show}</button>
        </div>
        {cErr && <p className="u-err" role="alert">{cErr}</p>}
        {chain && <>
          <p><b>{d.node}: </b><span className={`w-tag w-tag--${chain.node.kind === 'node' ? 'info' : 'mute'}`}>{chain.node.kind === 'none' ? (lang === 'kk' ? 'торапсыз' : 'без узла') : chain.node.label}</span>
            {chain.node.name ? ` ${chain.node.name}` : ''} · {chain.cascades} {d.cascades}{!chain.complete && <span className="os-bad"> · {d.incomplete}</span>}</p>
          <ol className="os-chain">
            {chain.items.map((x: any) => (
              <li key={x.id}><small>{d.kinds[x.kind] ?? x.kind}</small> <b>{x.name}</b> <span className="w-mono w-muted">{x.id}</span>
                {x.holder && <small> · {d.in} {x.holder.node_type ? <span className="w-tag w-tag--info">{x.holder.node_type.badge}</span> : null} {x.holder.name}</small>}</li>
            ))}
          </ol>
        </>}
        <Tmf>TMF639 resourceRelationship: connectedTo / isContainedIn — число каскадов не ограничено, тип узла из каталога TMF634</Tmf>
      </section>
      {can && (
        <section className="a-card" data-testid="add-type">
          <h3 className="a-h3">{d.addType}</h3>
          <div className="os-form">
            {inp('name', d.name)}
            <label className="u-field"><span>{d.category}</span><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} name="category">{data.categories.map((c: string) => <option key={c}>{c}</option>)}</select></label>
            {inp('vendor', d.vendor)}{inp('model', d.model)}{inp('part', d.part)}{inp('sku', d.sku)}{inp('port_count', d.ports, 'number')}
            <label className="u-check"><input type="checkbox" checked={!!f.node_role} onChange={(e) => setF({ ...f, node_role: e.target.checked })} /> {d.isNode}</label>
            {f.node_role && inp('badge', d.badge)}
          </div>
          <button type="button" className="a-btn a-btn--primary" disabled={!!busy || !String(f.name ?? '').trim()} onClick={() => run('spec', '/api/ops/catalog', f, () => setF({ category: 'EquipmentHolder', node_role: false }))}>{d.save}</button>
        </section>
      )}
      <section className="a-card os-list" data-testid="catalog">
        <h3 className="a-h3">{d.allTypes} <span className="a-count">{data.specs.length}</span></h3>
        <ul>
          {data.specs.map((s: any) => (
            <li key={s.id} className="os-row">
              <span className="os-row__m"><b className="os-row__t">{s.name}</b>
                <small><span className="w-mono">{s.id}</span> · {s.category}{s.port_count != null ? ` · ${d.ports} ${s.port_count}` : ''}{s.vendor ? ` · ${s.vendor}` : ''}{s.model ? ` ${s.model}` : ''}{s.source === 'seed' ? ` · ${d.seed}` : ''}{s.instances ? ` · ${s.instances} ${d.inst}` : ''}</small></span>
              {s.lifecycle_status === 'retired' && <span className="w-tag w-tag--mute">{d.retired}</span>}
            </li>
          ))}
        </ul>
        <Tmf>ResourceSpecification (TMF634 v5.0.0): name, category, vendor, model, part, sku, lifecycleStatus</Tmf>
      </section>
    </>
  );
}

/* ═══════════════ Заказы на ресурс (TMF652) ═══════════════ */
export function ResourceOrdersPanel({ lang, snap }: { lang: Lang; snap: Snap }) {
  const d = T[lang];
  const [data, err, reload] = useJson<any>('/api/ops/resource-orders', snap.version);
  const { run, busy, view } = useAct(reload);
  const [f, setF] = useState<Record<string, string>>({ order_type: 'commissioning', items: '', ref: '', priority: '', description: '' });
  const [why, setWhy] = useState<Record<string, string>>({});
  const [val, setVal] = useState<Record<string, string>>({});
  const can = canDo('resource_order_manage');
  if (err) return <p className="u-err" role="alert">{err}</p>;
  if (!data) return <div className="w-loading">…</div>;
  const items = f.items.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [action, resource_id, version] = l.split(/\s+/); return { action, resource_id, ...(version ? { version } : {}) }; });
  const act = (o: any, action: string) => run(o.id + action, `/api/ops/resource-orders/${o.id}/act`, { action, reason: why[o.id] ?? '' });
  return (
    <>
      {view}
      {!can && <p className="a-note">{d.readOnly}</p>}
      {can && (
        <section className="a-card" data-testid="new-ro">
          <h3 className="a-h3">{d.newRo}</h3>
          <div className="os-form">
            <label className="u-field"><span>{d.type}</span><select value={f.order_type} onChange={(e) => setF({ ...f, order_type: e.target.value })} name="order_type">
              {Object.keys(data.types).map((k) => <option key={k} value={k}>{RO_TYPE[lang][k]} · {data.types[k].actions.join('/')}</option>)}</select></label>
            <label className="u-field"><span>{d.ref}</span><input value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} name="ref" /></label>
            <label className="u-field"><span>{d.priority}</span><input type="number" min={0} max={4} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} name="priority" /></label>
            <label className="u-field"><span>{d.desc}</span><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} name="description" /></label>
            <label className="u-field os-form__wide"><span>{d.items}</span><textarea rows={3} value={f.items} placeholder={d.itemsPh} onChange={(e) => setF({ ...f, items: e.target.value })} name="items" /></label>
          </div>
          <button type="button" className="a-btn a-btn--primary" disabled={!!busy || !items.length} onClick={() => run('new', '/api/ops/resource-orders',
            { order_type: f.order_type, items, external_reference: f.ref, priority: f.priority, description: f.description }, () => setF({ ...f, items: '', ref: '', description: '' }))}>{d.create}</button>
        </section>
      )}
      {!data.orders.length && <section className="a-card"><p className="w-muted">{d.none}</p></section>}
      {data.orders.map((o: any) => (
        <section key={o.id} className="a-card" data-ro={o.id}>
          <div className="os-row__k"><b className="w-mono">{o.id}</b><span className={`w-tag w-tag--${TONE[o.state]}`}>{RO_ST[lang][o.state]}</span><small>{RO_TYPE[lang][o.order_type]}{o.priority != null ? ` · P${o.priority}` : ''}</small></div>
          <p className="os-wrap">{o.description}{o.state_reason ? <small className="w-muted"> · {o.state_reason}</small> : null}</p>
          <small className="w-muted">{dmhm(o.order_date)}{o.external_reference.length ? ` · ${o.external_reference.map((r: any) => r.id).join(', ')}` : ''}{o.impact ? ` · ${d.impact}: ${o.impact}` : ''}</small>
          <ul className="os-list">
            {o.items.map((i: any) => (
              <li key={i.id} className="os-row">
                <span className="w-tag w-tag--mute">{i.action}</span>
                <span className="os-row__m"><b className="os-row__t">{i.resource.name}</b><small className="w-mono">{i.resource.id} · {i.resource_state.administrativeState}/{i.resource_state.resourceStatus}{i.version ? ` · ПО ${i.version}` : ''}{i.resource_state.resourceVersion ? ` (${i.resource_state.resourceVersion})` : ''}</small>
                  {i.acceptance && <small>{d.accepted}: {String(i.acceptance.value).replace('.', ',')} дБм — <span className={i.acceptance.result === 'passed' ? 'os-ok' : 'os-bad'}>{i.acceptance.result === 'passed' ? d.passed : d.failedM}</span></small>}</span>
                {can && i.action === 'add' && ['acknowledged', 'inProgress'].includes(o.state) && i.resource_state.administrativeState === 'locked' && (
                  <span className="os-row__r">
                    <input className="os-num" aria-label={d.measure} placeholder={d.measure} value={val[i.resource.id] ?? ''} onChange={(e) => setVal({ ...val, [i.resource.id]: e.target.value })} />
                    <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !val[i.resource.id]} title={d.norm.replace('{l}', String(data.acceptance_rule.lower)).replace('{u}', String(data.acceptance_rule.upper))}
                      onClick={() => run('m' + i.resource.id, `/api/ops/resource/${encodeURIComponent(i.resource.id)}/measure`, { value: val[i.resource.id] })}>{d.doMeasure}</button>
                  </span>)}
              </li>
            ))}
          </ul>
          {can && ['acknowledged', 'pending', 'inProgress', 'held'].includes(o.state) && (
            <div className="os-actions">
              {['acknowledged', 'pending'].includes(o.state) && <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!!busy} onClick={() => act(o, 'start')}>{d.start}</button>}
              {o.state === 'inProgress' && <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!!busy} onClick={() => act(o, 'complete')}>{d.complete}</button>}
              {o.state === 'held' && <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!!busy} onClick={() => act(o, 'resume')}>{d.resume}</button>}
              <input className="os-reason" placeholder={d.reasonPh} aria-label={d.reasonPh} value={why[o.id] ?? ''} onChange={(e) => setWhy({ ...why, [o.id]: e.target.value })} />
              {o.state !== 'held' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[o.id]} onClick={() => act(o, 'hold')}>{d.hold}</button>}
              {['inProgress', 'held'].includes(o.state) && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[o.id]} onClick={() => act(o, 'fail')}>{d.fail}</button>}
              {o.state === 'inProgress' && o.order_type === 'modernization' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[o.id]} onClick={() => act(o, 'partial')}>{d.partial}</button>}
              <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[o.id]} onClick={() => act(o, 'cancel')}>{d.cancel}</button>
            </div>
          )}
        </section>
      ))}
      <Tmf>ResourceOrder (TMF652 v4.0.0): orderType, state, priority 0–4, orderItem.action add / modify / no_change / delete; ввод: locked/standby → измерения (TMF653) → unlocked/available; вывод: shutdown → endOperatingDate</Tmf>
    </>
  );
}

/* ═══════════════ Плановые работы (TMF655) ═══════════════ */
export function ChangeRequestsPanel({ lang, snap }: { lang: Lang; snap: Snap }) {
  const d = T[lang];
  const [data, err, reload] = useJson<any>('/api/ops/change-requests', snap.version);
  const { run, busy, view } = useAct(reload);
  const [f, setF] = useState<Record<string, string>>({ description: '', impact: 'outage', start: '', end: '', targets: '' });
  const [why, setWhy] = useState<Record<string, string>>({});
  const can = canDo('change_request_manage');
  if (err) return <p className="u-err" role="alert">{err}</p>;
  if (!data) return <div className="w-loading">…</div>;
  const act = (c: any, action: string) => run(c.id + action, `/api/ops/change-requests/${c.id}/act`, { action, reason: why[c.id] ?? '' });
  return (
    <>
      {view}
      <p className="a-note">{d.windowNote}</p>
      {!can && <p className="a-note">{d.readOnly}</p>}
      {can && (
        <section className="a-card" data-testid="new-cr">
          <h3 className="a-h3">{d.newCr}</h3>
          <div className="os-form">
            <label className="u-field os-form__wide"><span>{d.desc}</span><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} name="description" /></label>
            <label className="u-field"><span>impact</span><select value={f.impact} onChange={(e) => setF({ ...f, impact: e.target.value })} name="impact"><option value="outage">{d.outage}</option><option value="noOutage">{d.noOutage}</option></select></label>
            <label className="u-field"><span>{d.startAt}</span><input type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} name="start" /></label>
            <label className="u-field"><span>{d.endAt}</span><input type="datetime-local" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} name="end" /></label>
            <label className="u-field os-form__wide"><span>{d.targets}</span><input value={f.targets} onChange={(e) => setF({ ...f, targets: e.target.value })} name="targets" /></label>
          </div>
          <button type="button" className="a-btn a-btn--primary" disabled={!!busy || !f.description || !f.start || !f.end || !f.targets} onClick={() => run('new', '/api/ops/change-requests',
            { description: f.description, impact: f.impact, planned_start: new Date(f.start).toISOString(), planned_end: new Date(f.end).toISOString(), targets: f.targets },
            () => setF({ description: '', impact: 'outage', start: '', end: '', targets: '' }))}>{d.create}</button>
        </section>
      )}
      {!data.change_requests.length && <section className="a-card"><p className="w-muted">{d.none}</p></section>}
      {data.change_requests.map((c: any) => {
        const next = CR_NEXT[c.status];
        return (
          <section key={c.id} className="a-card" data-cr={c.id}>
            <div className="os-row__k"><b className="w-mono">{c.id}</b><span className={`w-tag w-tag--${TONE[c.status]}`}>{CR_ST[lang][c.status]}</span><small>{c.impact === 'outage' ? d.outage : d.noOutage}</small></div>
            <p className="os-wrap">{c.description}{c.status_change_reason ? <small className="w-muted"> · {c.status_change_reason}</small> : null}</p>
            <small className="w-muted">{dmhm(c.planned_start)} – {dmhm(c.planned_end)} · {c.targets.map((t: any) => t.name).join(', ')} · {d.impact}: {c.impact_entity.length}
              {c.notice_at ? ` · ${d.notice}: ${dmhm(c.notice_at)}` : ''}</small>
            {can && (next || ['inProgress', 'fallbackExecution', 'requestForAuthorization', 'waitForApproval', 'approved', 'scheduled', 'acknowledged'].includes(c.status)) && (
              <div className="os-actions">
                {next && <button type="button" className="a-btn a-btn--primary a-btn--sm" disabled={!!busy} onClick={() => act(c, next)}>{d.next[next]}</button>}
                <input className="os-reason" placeholder={d.reasonPh} aria-label={d.reasonPh} value={why[c.id] ?? ''} onChange={(e) => setWhy({ ...why, [c.id]: e.target.value })} />
                {c.status === 'inProgress' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[c.id]} onClick={() => act(c, 'fallback')}>{d.fallback}</button>}
                {['inProgress', 'fallbackExecution'].includes(c.status) && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[c.id]} onClick={() => act(c, 'fail')}>{d.fail}</button>}
                {c.status === 'fallbackExecution' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy} onClick={() => act(c, 'review')}>{d.next.review}</button>}
                {['requestForAuthorization', 'waitForApproval'].includes(c.status) && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[c.id]} onClick={() => act(c, 'reject')}>{d.reject}</button>}
                {['acknowledged', 'requestForAuthorization', 'waitForApproval', 'approved', 'scheduled'].includes(c.status) && <button type="button" className="a-btn a-btn--ghost a-btn--sm" disabled={!!busy || !why[c.id]} onClick={() => act(c, 'cancel')}>{d.cancel}</button>}
              </div>
            )}
          </section>
        );
      })}
      <Tmf>ChangeRequest (TMF655 v4.0.0): targetEntity, impact, plannedStartTime / plannedEndTime; acknowledged → … → approved → scheduled → inProgress → completed; алармы во время работ — plannedOutageIndicator = OutOfService</Tmf>
    </>
  );
}

/** «Требует внимания» (правило OSS 35, макет DSC-017): открытые расхождения учёта строками диспетчерской — разбирает Сетевой блок. */
export function useDscAlerts(snap: Snap, enabled: boolean): any[] {
  const [data] = useJson<any>(enabled ? '/api/oss/attention' : null, snap?.version);
  return (data?.discrepancies ?? []).map((x: any) => ({
    dsc: true, key: x.id, order_id: '', apartment: null, address: { id: '', name: x.where, entrance: null },
    work: { queue: 'attention', reason: 'discrepancy', owner: 'network', next_step: 'resolve_discrepancy' },
    service: { status: '', reason: x.why, overlays: [] }, terminal: { serial: x.id }, network: { port_id: null }, last_change_at: x.created_at,
  }));
}
