/**
 * «Аварии» — рабочее место диспетчера (15.12, задание пользователя). Одна сущность — авария (ServiceProblem), сигналы сети — отдельно.
 * Что произошло, где, когда, сколько абонентов, кто отвечает, сколько осталось до нарушения SLA и какой следующий шаг.
 * Слева список (≈55%), справа карточка выбранной аварии; одна основная кнопка по этапу, редкие действия — в меню «Ещё».
 * Все действия — реальные операции сервера (/api/oss/problem/:id/desk): диагностика OSS, наряд WFM, удалённое устранение, проверка OSS.
 * Технические обозначения стандартов и API в интерфейсе не показываются (они в документации и диагностике).
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from './icons.tsx';
import { canDo } from './handbook.tsx';
import { toHash, type Route, type Snap } from './useLive.ts';
import type { Lang } from './i18n.ts';
import { useJson, post } from './wfm.tsx';

type H = (title: string, sub: ReactNode, right?: ReactNode) => ReactNode;
type Kpi = 'active' | 'mass' | 'affected' | 'overdue' | 'awaiting';

const STAGE_TONE: Record<string, string> = { new: 'warn', accepted: 'info', reopened: 'warn', diagnosis: 'info', dispatched: 'info', fixing: 'info', verifying: 'vio', awaiting: 'ok', closed: 'mute', cancelled: 'mute', held: 'warn' };
const SEV_RU: Record<string, string> = { critical: 'Критичный', major: 'Высокий', minor: 'Средний', warning: 'Предупреждение', indeterminate: 'Неопределён', cleared: 'Снят' };
const SEV_TONE: Record<string, string> = { critical: 'bad', major: 'warn', minor: 'info', warning: 'info', indeterminate: 'mute', cleared: 'ok' };
const TYPE_RU: Record<string, string> = { communicationsAlarm: 'Потеря связи', qualityOfServiceAlarm: 'Качество сигнала', equipmentAlarm: 'Оборудование', processingErrorAlarm: 'Ошибка обработки', environmentalAlarm: 'Среда' };
const fmtMin = (m: number) => (m >= 1440 ? `${Math.floor(m / 1440)} д ${Math.floor((m % 1440) / 60)} ч` : m >= 60 ? `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ''}` : `${Math.max(0, m)} мин`);
const hm = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—');
const dmhm = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const addrShort = (a?: string | null) => (a ? a.replace(/^с\.\s*Маншук,\s*/, '').replace(/^ул\.\s*/, '') : '');
const leftOf = (p: any) => (p.sla?.deadline && p.active && p.stage !== 'awaiting' ? Math.round((Date.parse(p.sla.deadline) - Date.now()) / 60_000) : null);

export function FaultsDesk({ snap, id, go, header }: { lang: Lang; snap: Snap; id?: string; go: (r: Route) => void; header: H }) {
  const [data, err, reload] = useJson<any>('/api/oss/faults', snap.version);
  const [me] = useJson<any>('/api/auth/me', 0);
  const role = me?.user?.role_id ?? '';
  const [tab, setTab] = useState<'pr' | 'al'>('pr');
  // 15.12: переход из «Обзора сети» с фильтром — #/faults/kpi:overdue
  const kpiFromId = (x?: string) => (x && /^kpi:(active|mass|affected|overdue|awaiting)$/.test(x) ? x.slice(4) as Kpi : null);
  const [kpi, setKpi] = useState<Kpi>(kpiFromId(id) ?? 'active');
  const [archive, setArchive] = useState(false);
  const [q, setQ] = useState('');
  const [f, setF] = useState({ status: '', scale: '', resp: '', period: '', terr: '' });
  const [filters, setFilters] = useState(false);
  const [sel, setSel] = useState<string | null>(kpiFromId(id) ? null : id ?? null);
  const [dlg, setDlg] = useState<null | 'create' | 'simulate' | 'settings'>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 30_000); return () => clearInterval(t); }, []);
  // идёт демо-симуляция или проверка — список следит за изменениями чаще
  useEffect(() => { const t = setInterval(() => reload(), 6000); return () => clearInterval(t); }, [reload]);
  useEffect(() => { const k = kpiFromId(id); if (k) { setKpi(k); setArchive(false); setTab('pr'); } else if (id) setSel(id); }, [id]);
  const problems: any[] = data?.problems ?? [];
  const list = useMemo(() => {
    const now = Date.now(), qq = q.trim().toLowerCase();
    const period = { d1: 864e5, d7: 7 * 864e5, d30: 30 * 864e5 }[f.period as 'd1'] ?? 0;
    return problems.filter((p) => (archive ? !p.active : p.active))
      .filter((p) => archive || kpi === 'active' || kpi === 'affected' || (kpi === 'mass' ? p.mass : kpi === 'overdue' ? p.sla?.overdue || p.sla?.accept_overdue : kpi === 'awaiting' ? p.stage === 'awaiting' : true))
      .filter((p) => !f.status || p.stage === f.status).filter((p) => !f.scale || (f.scale === 'mass' ? p.mass : !p.mass))
      .filter((p) => !f.resp || p.responsible === f.resp).filter((p) => !f.terr || p.territory === f.terr)
      .filter((p) => !period || now - Date.parse(p.creation_date) <= period)
      .filter((p) => !qq || [p.id, p.name, p.affected_location, p.root_cause_resource, p.root_name, p.responsible, ...(p.affected_onts ?? []), ...p.affected.map((x: any) => x.order_id)]
        .filter(Boolean).some((s: string) => String(s).toLowerCase().includes(qq)));
  }, [problems, q, f, kpi, archive, tick]);
  const cur = problems.find((p) => p.id === sel) ?? list[0] ?? null;
  const head = header('Аварии', null, (
    <span className="fd-actions">
      {(data?.territories?.length ?? 0) > 0 && <select className="fd-select" value={f.terr} onChange={(e) => setF({ ...f, terr: e.target.value })} aria-label="Территория">
        <option value="">Все территории</option>{data.territories.map((t: string) => <option key={t} value={t}>{t}</option>)}</select>}
      {role === 'admin' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('settings')}><Icon name="clock" />Сроки SLA</button>}
      {role === 'admin' && canDo('demoConsole') && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setDlg('simulate')}><Icon name="bolt" />Симулировать аварию</button>}
      {(role === 'admin' || role === 'noc') && <button type="button" className="a-btn a-btn--primary a-btn--sm" onClick={() => setDlg('create')}><Icon name="plus" />Создать аварию</button>}
    </span>));
  if (err) return <>{head}<p className="u-err" role="alert">{err}</p></>;
  if (!data) return <>{head}<div className="fd-sk" aria-label="Загружаем аварии"><i /><i /><i /></div></>;
  const k = data.kpi;
  const KPIS: [Kpi, string, number, string][] = [['active', 'Активные аварии', k.active, ''], ['mass', 'Массовые', k.mass, k.mass ? 'bad' : ''], ['affected', 'Затронуто абонентов', k.affected, ''],
    ['overdue', 'Просрочено SLA', k.overdue, k.overdue ? 'bad' : ''], ['awaiting', 'Ожидают подтверждения', k.awaiting, k.awaiting ? 'ok' : '']];
  const closedN = problems.filter((p) => !p.active).length;
  return (
    <div className="fd">
      {head}
      <div className="fd-kpi" role="group" aria-label="Показатели">
        {KPIS.map(([key, label, n, tone]) => <button key={key} type="button" className={`fd-kpi__i ${kpi === key && !archive ? 'on' : ''} ${tone ? `is-${tone}` : ''}`} aria-pressed={kpi === key && !archive}
          onClick={() => { setKpi(key); setArchive(false); setTab('pr'); }}><span>{label}</span><b>{n}</b></button>)}
      </div>
      <div className="fd-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'pr'} className={tab === 'pr' ? 'on' : ''} onClick={() => setTab('pr')}>Аварии · {k.active}</button>
        <button type="button" role="tab" aria-selected={tab === 'al'} className={tab === 'al' ? 'on' : ''} onClick={() => setTab('al')}>Сигналы сети · {data.alarms.filter((a: any) => a.state !== 'cleared').length}</button>
      </div>
      {tab === 'al' ? <Signals alarms={data.alarms} onOpen={(pid) => { setSel(pid); setTab('pr'); setArchive(!problems.find((p) => p.id === pid)?.active); }} /> : (
        <div className="fd-work">
          <section className="fd-list" aria-label="Список аварий">
            <div className="fd-search">
              <label className="fd-q"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Номер, адрес, ONT, заказ, объект сети" aria-label="Поиск аварий" /></label>
              <button type="button" className={`fd-ico ${filters ? 'on' : ''}`} aria-expanded={filters} aria-label="Фильтры" onClick={() => setFilters(!filters)}><Icon name="filter" /></button>
            </div>
            {filters && <div className="fd-filters">
              <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Статус"><option value="">Любой статус</option>
                {[['new', 'Новая'], ['accepted', 'Принята в работу'], ['diagnosis', 'Диагностика'], ['dispatched', 'Назначен выезд'], ['fixing', 'Устранение'], ['verifying', 'Проверка восстановления'], ['awaiting', 'Ожидает подтверждения'], ['reopened', 'Повторно открыта'], ['held', 'Приостановлена'], ['closed', 'Закрыта'], ['cancelled', 'Отменена']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              <select value={f.scale} onChange={(e) => setF({ ...f, scale: e.target.value })} aria-label="Приоритет"><option value="">Любой приоритет</option><option value="mass">Массовые</option><option value="single">Единичные</option></select>
              <select value={f.resp} onChange={(e) => setF({ ...f, resp: e.target.value })} aria-label="Ответственный"><option value="">Любой ответственный</option>{(data.responsibles ?? []).map((r: string) => <option key={r} value={r}>{r}</option>)}</select>
              <select value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} aria-label="Период"><option value="">За всё время</option><option value="d1">За сутки</option><option value="d7">За 7 дней</option><option value="d30">За 30 дней</option></select>
            </div>}
            <ul className="fd-rows">
              {list.map((p) => { const left = leftOf(p);
                return <li key={p.id}><button type="button" className={`fd-row ${cur?.id === p.id ? 'on' : ''}`} onClick={() => { setSel(p.id); go({ page: 'faults', id: p.id }); }} aria-current={cur?.id === p.id}>
                  <span className="fd-row__k"><b className="fd-id">{p.id}</b><i>·</i>{p.mass ? <span className="fd-mass">Массовая</span> : 'Единичная'}<i>·</i>P{p.priority}{p.demo && <><i>·</i><span className="fd-demo">демо</span></>}</span>
                  <span className={`fd-pill fd-pill--${STAGE_TONE[p.stage] ?? 'mute'}`}>{p.stage_label}</span>
                  <b className="fd-row__t">{p.name}</b>
                  <span className="fd-row__a">{addrShort(p.affected_location) || p.root_name || '—'}</span>
                  <span className="fd-row__m"><span><Icon name="users" />{p.affected_number}</span>
                    {left != null && <span className={left < 0 ? 'is-bad' : p.sla.warn ? 'is-warn' : ''}><Icon name="clock" />{left < 0 ? `Просрочено на ${fmtMin(-left)}` : `Осталось ${fmtMin(left)}`}</span>}
                    {p.sla?.accept_overdue && <span className="is-bad">Не принята в срок</span>}
                    <span className="fd-row__r"><Icon name="user" />{p.responsible ?? 'не назначен'}</span></span>
                </button></li>; })}
              {!list.length && <li className="fd-empty">{archive ? 'Закрытых аварий нет' : 'Активных аварий нет'}</li>}
            </ul>
            <button type="button" className="fd-arch" aria-expanded={archive} onClick={() => { setArchive(!archive); setKpi('active'); }}><Icon name="chev" />{archive ? 'Вернуться к активным' : `Закрытые · ${closedN}`}</button>
          </section>
          {cur ? <Card key={cur.id} p={cur} role={role} go={go} onDone={reload} /> : <section className="fd-card fd-card--empty">Выберите аварию в списке</section>}
        </div>)}
      {dlg === 'create' && <CreateDialog onClose={() => setDlg(null)} onDone={(pid) => { setDlg(null); reload(); if (pid) setSel(pid); }} />}
      {dlg === 'simulate' && <SimulateDialog onClose={() => setDlg(null)} onDone={(pid) => { setDlg(null); reload(); if (pid) { setSel(pid); setArchive(false); setKpi('active'); setTab('pr'); } }} />}
      {dlg === 'settings' && <SettingsDialog settings={data.settings} proposal={data.proposal ?? []} onClose={() => setDlg(null)} onDone={() => { setDlg(null); reload(); }} />}
    </div>
  );
}

/** карточка выбранной аварии */
function Card({ p, role, go, onDone }: { p: any; role: string; go: (r: Route) => void; onDone: () => void }) {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ask, setAsk] = useState<null | 'dispatch' | 'hold' | 'cancel' | 'reopen' | 'assign' | 'eta'>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<null | 'history' | 'subs' | 'diag'>(null);
  const [hist] = useJson<any>(open === 'history' ? `/api/oss/problem/${p.id}/history` : null, p.last_update ?? p.stage);
  const dispatcher = role === 'admin' || role === 'noc';
  const tech = dispatcher || role === 'engineer';
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action); setMsg(null);
    try { const j = await post(`/api/oss/problem/${p.id}/desk`, { action, ...extra }); setMsg({ ok: j.ok !== false, text: j.message }); setAsk(null); onDone(); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy('');
  };
  const left = leftOf(p);
  const nx = p.next;
  const TECH_ACTS = ['diagnose', 'remote_fix', 'to_verify', 'verify', 'to_verify_direct'];
  const canNext = nx && (nx.action === 'history' || nx.action === 'open_work_order' || (TECH_ACTS.includes(nx.action) ? tech : dispatcher));
  const runNext = () => {
    if (!nx) return;
    if (nx.action === 'history') return setOpen('history');
    if (nx.action === 'open_work_order' && p.work) return go({ page: 'work', id: p.work.id });
    if (nx.action === 'dispatch') return setAsk('dispatch');
    if (nx.action === 'to_verify_direct') return act('verify');
    act(nx.action);
  };
  const alt = p.stage === 'diagnosis' ? (nx?.action === 'dispatch' ? ['remote_fix', 'или устранить удалённо'] : ['dispatch', 'или назначить выезд']) : null;
  return (
    <section className="fd-card" aria-label={`Авария ${p.id}`}>
      <header className="fd-card__h">
        <span className="fd-card__id">{p.id}{p.demo && <span className="fd-demo">демо</span>}</span>
        <h2>{p.name}</h2>
        <div className="fd-card__tags"><span className={`fd-pill fd-pill--${STAGE_TONE[p.stage] ?? 'mute'}`}>{p.stage_label}</span><span className="fd-tag">{p.mass ? 'Массовая' : 'Единичная'} · P{p.priority}</span>
          {dispatcher && p.active && <span className="fd-more"><button type="button" className="fd-ico" aria-label="Ещё действия" aria-expanded={more} onClick={() => setMore(!more)}><Icon name="more" /></button>
            {more && <ul className="fd-menu" role="menu" onMouseLeave={() => setMore(false)}>
              <li><button role="menuitem" onClick={() => { setMore(false); setAsk('assign'); }}>Назначить ответственного</button></li>
              {p.stage !== 'awaiting' && <li><button role="menuitem" onClick={() => { setMore(false); setAsk('eta'); }}>Расчётное время восстановления</button></li>}
              {p.stage !== 'held' && p.stage !== 'awaiting' && <li><button role="menuitem" onClick={() => { setMore(false); setAsk('hold'); }}>Приостановить</button></li>}
              {p.stage !== 'awaiting' && <li><button role="menuitem" className="bad" onClick={() => { setMore(false); setAsk('cancel'); }}>Отменить аварию</button></li>}
              {p.stage === 'awaiting' && <li><button role="menuitem" onClick={() => { setMore(false); setAsk('reopen'); }}>Открыть повторно</button></li>}
            </ul>}</span>}
          {dispatcher && p.stage === 'closed' && <button type="button" className="a-btn a-btn--ghost a-btn--sm" onClick={() => setAsk('reopen')}>Открыть повторно</button>}
        </div>
      </header>
      {p.active && p.stage !== 'awaiting' && (p.sla.overdue || p.sla.accept_overdue || p.sla.warn) && <div className={`fd-sla ${p.sla.overdue || p.sla.accept_overdue ? 'is-bad' : 'is-warn'}`}><Icon name="clock" />
        {p.sla.overdue ? `Срок устранения превышен на ${fmtMin(p.sla.overdue_min)}` : p.sla.accept_overdue ? `Не принята в работу за ${Math.round((Date.parse(p.sla.accept_by) - Date.parse(p.creation_date)) / 60000)} мин` : `До нарушения срока — ${fmtMin(left ?? 0)}`}</div>}
      <ol className="fd-steps" aria-label="Этапы">
        {p.steps.map((s: any, i: number) => <li key={s.key} className={`is-${s.state}`}><i aria-hidden="true">{s.state === 'done' ? <Icon name="check" /> : s.state === 'error' ? '!' : i + 1}</i><span>{s.label}</span></li>)}
      </ol>
      {nx && <div className="fd-next">
        <b>Следующий шаг</b><p>{p.next_text}</p>
        {canNext ? <button type="button" className="a-btn a-btn--primary fd-next__go" disabled={!!busy} onClick={runNext}>{busy === nx.action ? 'Выполняем…' : nx.label}<Icon name="arrow" /></button>
          : <p className="fd-muted">Действие выполняет {TECH_ACTS.includes(nx.action) ? 'диспетчер или инженер сети' : 'диспетчер'}.</p>}
        {alt && (TECH_ACTS.includes(alt[0]) ? tech : dispatcher) && <button type="button" className="fd-link" disabled={!!busy} onClick={() => (alt[0] === 'dispatch' ? setAsk('dispatch') : act(alt[0]))}>{alt[1]}</button>}
        {p.suspected && dispatcher && <button type="button" className="fd-link" disabled={!!busy} onClick={() => act('confirm_cause')}>Подтвердить предполагаемую причину</button>}
      </div>}
      {msg && <p className={msg.ok ? 'fd-ok' : 'fd-err'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
      <dl className="fd-facts">
        <div><dt>Источник</dt><dd>{p.originator}</dd></div>
        <div><dt>Обнаружена</dt><dd>{dmhm(p.creation_date)} · идёт {fmtMin(p.duration_min)}</dd></div>
        <div><dt>Адрес</dt><dd>{p.affected_location ?? '—'}{p.coords ? <small> · {p.coords.lat.toFixed(5)}, {p.coords.lon.toFixed(5)}</small> : null}</dd></div>
        {p.root_name && <div><dt>Объект сети</dt><dd>{p.root_name}</dd></div>}
        <div><dt>Причина</dt><dd>{p.root_cause ?? p.reason}{p.suspected && <span className="fd-tag fd-tag--warn">предполагаемая</span>}</dd></div>
        <div><dt>Затронуто абонентов</dt><dd><button type="button" className="fd-link" onClick={() => setOpen(open === 'subs' ? null : 'subs')}>{p.affected_number}</button></dd></div>
        <div><dt>Ответственный</dt><dd>{p.responsible ?? <span className="fd-muted">не назначен</span>}{p.executor_label ? <small> · {p.executor_label}</small> : null}</dd></div>
        {p.work && <div><dt>Наряд</dt><dd><a href={toHash({ page: 'work', id: p.work.id })}>{p.work.id}</a> · {p.work.state_label}{p.work.installer ? ` · ${p.work.installer}` : ''}</dd></div>}
        <div><dt>Принять до</dt><dd>{hm(p.sla.accept_by)}{p.sla.accepted_at ? <small> · принята {hm(p.sla.accepted_at)} (реакция {fmtMin(p.sla.reaction_min)})</small> : null}</dd></div>
        <div><dt>Устранить до</dt><dd className={p.active && p.sla.overdue ? 'is-bad' : p.active && p.sla.warn ? 'is-warn' : ''}>{dmhm(p.sla.deadline)} · норматив {fmtMin(p.sla.total_min)}
          {p.active && left != null ? <small> · {left < 0 ? `просрочено на ${fmtMin(-left)}` : `осталось ${fmtMin(left)}`}</small> : null}
          {p.sla.resolution_min != null ? <small> · устранено за {fmtMin(p.sla.resolution_min)}</small> : null}</dd></div>
        {p.eta && <div><dt>Расчётное восстановление</dt><dd>{dmhm(p.eta)}</dd></div>}
      </dl>
      {(p.diagnosis || p.verification) && <div className="fd-res">
        <button type="button" className="fd-link" aria-expanded={open === 'diag'} onClick={() => setOpen(open === 'diag' ? null : 'diag')}>Результаты {p.verification ? 'проверки' : 'диагностики'} OSS<Icon name="chev" /></button>
        {open === 'diag' && <>{[['Проверка восстановления', p.verification], ['Диагностика', p.diagnosis]].filter(([, x]) => x).map(([t, x]: any) =>
          <div key={t} className="fd-res__b"><b>{t} · {hm(x.at)}</b><span className={x.result === 'passed' ? 'fd-ok' : x.result === 'failed' || x.result === 'unavailable' ? 'fd-err' : ''}>{x.summary}</span>
            <ul>{(x.items ?? []).map((it: any, i: number) => <li key={i} className={it.ok === false ? 'bad' : it.ok ? 'ok' : ''}><Icon name={it.ok === false ? 'close' : it.ok ? 'check' : 'info'} />{it.check}: {it.value}</li>)}</ul></div>)}</>}
      </div>}
      {open === 'subs' && <ul className="fd-subs">{p.affected.map((x: any) => <li key={x.id}><span className="w-mono">{x.order_id ?? x.id}</span>{x.ont ? <small> · ONT {x.ont}</small> : null}</li>)}</ul>}
      <nav className="fd-links" aria-label="Переходы">
        <a href={toHash({ page: 'map' })}><Icon name="map" />На карте</a>
        {p.root_cause_resource && /^ORK|^ORKSPN/.test(p.root_cause_resource) && <a href={toHash({ page: 'network' })}><Icon name="splitter" />Объект сети</a>}
        <button type="button" onClick={() => setOpen(open === 'subs' ? null : 'subs')}><Icon name="users" />Абоненты · {p.affected_number}</button>
        {p.work && <a href={toHash({ page: 'work', id: p.work.id })}><Icon name="wrench" />Наряд</a>}
        <button type="button" aria-expanded={open === 'history'} onClick={() => setOpen(open === 'history' ? null : 'history')}><Icon name="history" />История</button>
      </nav>
      {open === 'history' && <ol className="fd-hist">{(hist?.history ?? []).map((h: any, i: number) => <li key={i}><time>{dmhm(h.at)}</time><span><b>{h.actor}</b> {h.text}</span></li>)}
        {hist && !hist.history?.length && <li className="fd-muted">Записей нет</li>}{!hist && <li className="fd-sk fd-sk--sm" aria-label="Загружаем историю"><i /><i /></li>}</ol>}
      {ask && <ActionDialog kind={ask} p={p} busy={!!busy} onClose={() => setAsk(null)} onSubmit={(extra) => act(ask === 'dispatch' ? 'dispatch' : ask === 'eta' ? 'set_eta' : ask, extra)} />}
    </section>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  return <div className="fd-ov" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="fd-dlg" role="dialog" aria-modal="true" aria-label={title}>
    <header><h3>{title}</h3><button type="button" className="fd-ico" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button></header>{children}</div></div>;
}

function ActionDialog({ kind, p, busy, onClose, onSubmit }: { kind: string; p: any; busy: boolean; onClose: () => void; onSubmit: (extra: Record<string, unknown>) => void }) {
  const [v, setV] = useState(kind === 'dispatch' ? (p.trunk ? 'crew' : 'installer') : '');
  const T: Record<string, string> = { dispatch: 'Назначить выезд', hold: 'Приостановить аварию', cancel: 'Отменить аварию', reopen: 'Открыть повторно', assign: 'Назначить ответственного', eta: 'Расчётное время восстановления' };
  const send = () => onSubmit(kind === 'dispatch' ? { executor: v } : kind === 'assign' ? { responsible: v } : kind === 'eta' ? { eta: v ? new Date(v).toISOString() : null } : { reason: v });
  return <Modal title={T[kind]} onClose={onClose}>
    {kind === 'dispatch' ? <div className="fd-opts">
      {[['installer', 'Абонентский инсталлятор', 'Ремонт у абонента: ONT, кабель в квартире или доме'], ['crew', 'Аварийная бригада', 'Линия, ОРК, сплиттер: сварка волокна'], ['engineer', 'Сетевой инженер', 'Работы на узле связи — без наряда']].map(([k, l, s]) =>
        <label key={k} className={`fd-opt ${v === k ? 'on' : ''} ${k === 'installer' && p.trunk ? 'off' : ''}`}><input type="radio" name="ex" checked={v === k} disabled={k === 'installer' && p.trunk} onChange={() => setV(k)} />
          <span><b>{l}</b><small>{k === 'installer' && p.trunk ? 'Массовая авария на участке сети — нужна аварийная бригада или инженер' : s}</small></span></label>)}
      <p className="fd-muted">В наряд уйдут номер аварии, адрес, координаты, описание, объект сети, приоритет и срок по SLA.</p></div>
      : kind === 'eta' ? <label className="fd-field"><span>Ориентировочно восстановим к</span><input type="datetime-local" value={v} onChange={(e) => setV(e.target.value)} /><small>Абоненты получат время в приложении. Без подтверждённого времени не задавайте.</small></label>
      : <label className="fd-field"><span>{kind === 'assign' ? 'Ответственный' : 'Основание'}</span>{kind === 'assign' ? <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Фамилия Имя или подразделение" />
        : <textarea rows={3} value={v} onChange={(e) => setV(e.target.value)} placeholder={kind === 'reopen' ? 'Например: абонент сообщил, что проблема сохраняется' : 'Обязательно укажите причину'} />}</label>}
    <footer><button type="button" className="a-btn a-btn--ghost" onClick={onClose}>Отмена</button><button type="button" className={`a-btn ${kind === 'cancel' ? 'a-btn--danger' : 'a-btn--primary'}`} disabled={busy || (kind !== 'eta' && !v.trim())} onClick={send}>{busy ? 'Выполняем…' : T[kind]}</button></footer>
  </Modal>;
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: (id?: string) => void }) {
  const [t] = useJson<any>('/api/oss/problem-targets', 0);
  const [f, setF] = useState({ by: 'element', element_id: '', address_id: '', ont_serial: '', type: 'no_link', description: '', source: 'staff', priority: '', unit: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const send = async () => { setBusy(true); setErr('');
    try { const j = await post('/api/oss/problems', { element_id: f.by === 'element' ? f.element_id : null, address_id: f.by === 'address' ? f.address_id : null, ont_serial: f.by === 'ont' ? f.ont_serial : null,
      type: f.type, description: f.description, source: f.source, priority: f.priority ? Number(f.priority) : undefined, unit: f.unit || null }); onDone(j.problem_id); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return <Modal title="Создать аварию" onClose={onClose}>
    {!t ? <div className="fd-sk fd-sk--sm" aria-label="Загружаем справочники"><i /><i /><i /></div> : <div className="fd-form">
      <div className="fd-seg">{[['element', 'Объект сети'], ['address', 'Адрес'], ['ont', 'ONT абонента']].map(([k, l]) => <button key={k} type="button" className={f.by === k ? 'on' : ''} onClick={() => setF({ ...f, by: k })}>{l}</button>)}</div>
      {f.by === 'element' && <label className="fd-field"><span>Объект сети</span><select value={f.element_id} onChange={(e) => setF({ ...f, element_id: e.target.value })}><option value="">— выберите —</option>
        {t.elements.map((e: any) => <option key={e.id} value={e.id}>{e.kind}: {e.name} · абонентов {e.onts}</option>)}</select></label>}
      {f.by === 'address' && <label className="fd-field"><span>Адрес</span><select value={f.address_id} onChange={(e) => setF({ ...f, address_id: e.target.value })}><option value="">— выберите —</option>{t.addresses.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
      {f.by === 'ont' && <label className="fd-field"><span>ONT абонента</span><select value={f.ont_serial} onChange={(e) => setF({ ...f, ont_serial: e.target.value })}><option value="">— выберите —</option>{t.onts.map((o: any) => <option key={o.serial} value={o.serial}>{o.address} · {o.serial}</option>)}</select></label>}
      <div className="fd-2">
        <label className="fd-field"><span>Тип проблемы</span><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{t.types.map((x: any) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
        <label className="fd-field"><span>Источник</span><select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}><option value="staff">Сотрудник</option><option value="call_center">Контакт-центр</option><option value="field">Сообщение бригады</option><option value="monitoring">Мониторинг сети</option></select></label>
        <label className="fd-field"><span>Приоритет</span><select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="">По правилу (массовая — 1, единичная — 5)</option>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>P{n}</option>)}</select></label>
        <label className="fd-field"><span>Ответственное подразделение</span><input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder="Необязательно" /></label>
      </div>
      <label className="fd-field"><span>Описание</span><textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Что произошло" /></label>
      <p className="fd-muted">Номер присвоится автоматически. Если по этому объекту уже есть авария — новая не создастся.</p>
      {err && <p className="fd-err" role="alert">{err}</p>}
    </div>}
    <footer><button type="button" className="a-btn a-btn--ghost" onClick={onClose}>Отмена</button><button type="button" className="a-btn a-btn--primary" disabled={busy || !t} onClick={send}>{busy ? 'Создаём…' : 'Создать аварию'}</button></footer>
  </Modal>;
}

function SimulateDialog({ onClose, onDone }: { onClose: () => void; onDone: (id?: string) => void }) {
  const [t] = useJson<any>('/api/oss/problem-targets', 0);
  const [sc, setSc] = useState('low_signal'); const [target, setTarget] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const scen = t?.scenarios?.find((x: any) => x.id === sc);
  const els = (t?.elements ?? []).filter((e: any) => (sc === 'pon' ? e.kind === 'PON-порт' : sc === 'olt' ? e.kind === 'OLT' : sc === 'distribution' ? e.kind === 'ОРК' || e.kind === 'Сплиттер' : e.kind === 'ОРК' || e.kind === 'Сплиттер') && e.onts > 0);
  const send = async () => { setBusy(true); setErr(''); try { const j = await post('/api/oss/problems/simulate', { scenario: sc, target }); onDone(j.problem_id ?? undefined); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return <Modal title="Симулировать аварию" onClose={onClose}>
    {!t ? <div className="fd-sk fd-sk--sm" aria-label="Загружаем сценарии"><i /><i /><i /></div> : <div className="fd-form">
      <p className="fd-muted">Демо-стенд: сценарий идёт через ту же логику — сигнал сети, авария, наряд, приложение инсталлятора и абонента, проверка OSS. Реальное оборудование не затрагивается.</p>
      <label className="fd-field"><span>Сценарий</span><select value={sc} onChange={(e) => { setSc(e.target.value); setTarget(''); }}>{t.scenarios.map((x: any) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
      {scen?.target === 'ont' ? <label className="fd-field"><span>Абонент (ONT)</span><select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">— выберите —</option>{t.onts.map((o: any) => <option key={o.serial} value={o.serial}>{o.address} · {o.serial}</option>)}</select></label>
        : <label className="fd-field"><span>Объект сети</span><select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">— выберите —</option>{els.map((e: any) => <option key={e.id} value={e.id}>{e.kind}: {e.name} · абонентов {e.onts}</option>)}</select></label>}
      {sc === 'fail_restore' && <p className="fd-muted">После работ первая проверка OSS не пройдёт — авария вернётся на диагностику; повторное устранение её восстановит.</p>}
      {err && <p className="fd-err" role="alert">{err}</p>}
    </div>}
    <footer><button type="button" className="a-btn a-btn--ghost" onClick={onClose}>Отмена</button><button type="button" className="a-btn a-btn--primary" disabled={busy || !target} onClick={send}>{busy ? 'Запускаем…' : 'Запустить сценарий'}</button></footer>
  </Modal>;
}

function SettingsDialog({ settings, proposal, onClose, onDone }: { settings: any; proposal: string[]; onClose: () => void; onDone: () => void }) {
  const [s, setS] = useState({ ...settings, singleH: settings.singleMin / 60 });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const row = (k: string, label: string, unit: string, val: number, set: (n: number) => void) => <label className="fd-field fd-field--row"><span>{label}{proposal.includes(k) && <em className="fd-prop">предложение</em>}</span>
    <span className="fd-num"><input inputMode="numeric" value={val} onChange={(e) => set(Number(e.target.value.replace(/\D/g, '')) || 0)} /><small>{unit}</small></span></label>;
  const send = async () => { setBusy(true); setErr(''); try { await post('/api/oss/problem-settings', { acceptMin: s.acceptMin, massMin: s.massMin, singleMin: Math.round(s.singleH * 60), warnPct: s.warnPct, massThreshold: s.massThreshold, corrWindowMin: s.corrWindowMin, verifyAvailable: s.verifyAvailable }); onDone(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  return <Modal title="Сроки SLA и корреляция" onClose={onClose}>
    <div className="fd-form">
      {row('acceptMin', 'Принять в работу', 'мин', s.acceptMin, (n) => setS({ ...s, acceptMin: n }))}
      {row('massMin', 'Устранить массовую', 'мин', s.massMin, (n) => setS({ ...s, massMin: n }))}
      {row('singleMin', 'Устранить единичную', 'ч', s.singleH, (n) => setS({ ...s, singleH: n }))}
      {row('warnPct', 'Оранжевый, когда осталось', '% срока', s.warnPct, (n) => setS({ ...s, warnPct: n }))}
      {row('massThreshold', 'Массовая: ONT на одном участке', 'шт', s.massThreshold, (n) => setS({ ...s, massThreshold: n }))}
      {row('corrWindowMin', 'Окно корреляции сигналов', 'мин', s.corrWindowMin, (n) => setS({ ...s, corrWindowMin: n }))}
      <label className="fd-check"><input type="checkbox" checked={!s.verifyAvailable} onChange={(e) => setS({ ...s, verifyAvailable: !e.target.checked })} /><span>Демо: OSS недоступна для проверки восстановления</span></label>
      <p className="fd-muted">Принять 15 мин, массовая 1 ч, единичная 72 ч — нормативы проекта (бриф OSS). Отмеченные «предложение» не утверждены DALACOM. Таймер не останавливается ни на одном этапе — правила остановки не утверждены.</p>
      {err && <p className="fd-err" role="alert">{err}</p>}
    </div>
    <footer><button type="button" className="a-btn a-btn--ghost" onClick={onClose}>Отмена</button><button type="button" className="a-btn a-btn--primary" disabled={busy} onClick={send}>{busy ? 'Сохраняем…' : 'Сохранить'}</button></footer>
  </Modal>;
}

/** вкладка «Сигналы сети»: события оборудования и мониторинга; авария — связанная проблема */
function Signals({ alarms, onOpen }: { alarms: any[]; onOpen: (pid: string) => void }) {
  const [all, setAll] = useState(false);
  const rows = alarms.filter((a) => all || a.state !== 'cleared');
  return <section className="fd-sig">
    <div className="fd-sig__h"><span className="fd-muted">Сигнал — событие от оборудования или мониторинга. Авария — проблема услуги, которую нужно устранить; несколько сигналов одного участка объединяются в одну аварию.</span>
      <label className="fd-check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /><span>Показать снятые</span></label></div>
    <div className="fd-tw"><table className="fd-t"><thead><tr><th>Время</th><th>Источник</th><th>Объект</th><th>Событие</th><th>Критичность</th><th>Состояние</th><th>Авария</th><th>Восстановлен</th></tr></thead>
      <tbody>{rows.map((a) => <Fragment key={a.id}><tr>
        <td>{dmhm(a.raised)}</td><td>{a.source}</td><td>{a.object_name}</td><td>{a.problem ?? TYPE_RU[a.type] ?? a.type}<small className="fd-muted"> · {TYPE_RU[a.type] ?? a.type}</small></td>
        <td><span className={`fd-pill fd-pill--${SEV_TONE[a.severity] ?? 'mute'}`}>{SEV_RU[a.severity] ?? a.severity}</span></td>
        <td>{a.state === 'cleared' ? 'Снят' : a.planned ? 'Плановые работы' : 'Активен'}</td>
        <td>{a.problem_id ? <button type="button" className="fd-link" onClick={() => onOpen(a.problem_id)}>{a.problem_id}</button> : <span className="fd-muted">не привязан</span>}</td>
        <td>{a.cleared ? dmhm(a.cleared) : '—'}</td></tr></Fragment>)}
        {!rows.length && <tr><td colSpan={8} className="fd-empty">Активных сигналов нет</td></tr>}</tbody></table></div>
  </section>;
}
