import { useEffect, useState } from 'react';
import { Icon } from './icons.tsx';

type Who = { id: string; name: string; kind: string };
type Step = { title: string; hint: string; see: string; view: string; tools: string[]; who: Who[] };
type Role = { id: string; name: string; kind: string; does: string; tools: string[] };
type Opt = { unit: string; apt: string; entrance: string; ok: boolean; why?: string };
type Scenario = { id: string; title: string; pickable: boolean; place: string; goal: string; unit: string; apt: string; steps: Step[]; options: Opt[] };
type LogItem = { at: string; scenario: string; step: string; view: string; lines: Array<{ tool: string; ok: boolean; text: string; role?: string }> };
type State = { scenarios: Scenario[]; progress: Record<string, number>; fresh: Record<string, boolean>; busy: boolean; log: LogItem[]; roles: Role[]; read_tools: string[] };

/** Открыть пульт на нужной квартире из любого места дашборда (например, из карточки квартиры в атласе). */
export const openPultFor = (scenario: 'classic' | 'developer' | 'survey' | 'tr069', unit?: string) => window.dispatchEvent(new CustomEvent('dl-pult', { detail: { scenario, unit } }));

/**
 * Пульт демо (после входа). Кнопка не меняет данные сама: сервер вызывает настоящие MCP-инструменты.
 * Квартиру можно выбрать: шаги пересчитываются под неё (заказ, порт, роутер со склада).
 */
/** inside the DALACOM console (?embed=1 or an iframe) the demo console is not shown: it is for demonstrations in the module's own app,
 *  not for the dispatcher's daily work (the user's decision, 10.12) */
const IN_CONSOLE = typeof window !== 'undefined' && (/[?&]embed=1/.test(location.search) || window.top !== window);
export function DemoPult() { return IN_CONSOLE ? null : <DemoPultPanel />; }
function DemoPultPanel() {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<State | null>(null);
  const [cur, setCur] = useState('classic');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [picking, setPicking] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [showRoles, setShowRoles] = useState(false);

  useEffect(() => { document.body.classList.add('has-pult'); return () => document.body.classList.remove('has-pult'); }, []);
  const load = async () => {
    try { const j = await (await fetch('/api/demo')).json(); if (j.ok) setSt(j); } catch { /* сеть */ }
  };
  useEffect(() => { if (open) void load(); }, [open]);
  const post = async (path: string, body: object): Promise<any> => {
    setBusy(true); setErr('');
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!j.ok) { setErr(j.error?.message ?? 'Ошибка'); return null; }
      setSt(j); return j;
    } catch { setErr('Нет связи с сервером'); return null; } finally { setBusy(false); }
  };
  const show = (view: string) => { if (view && location.hash !== view) location.hash = view; };
  const select = async (scenario: string, unit: string) => { const j = await post('/api/demo/select', { scenario, unit }); if (j) setPicking(false); };

  // «Подключить через пульт» из атласа
  useEffect(() => {
    const on = (e: Event) => {
      const { scenario, unit } = (e as CustomEvent).detail ?? {};
      setOpen(true); setCur(scenario); setPicking(false);
      void (async () => { await load(); if (unit) await select(scenario, unit); })();
    };
    window.addEventListener('dl-pult', on);
    return () => window.removeEventListener('dl-pult', on);
  }, []); // eslint-disable-line

  const sc = st?.scenarios.find((s) => s.id === cur);
  const done = st?.progress[cur] ?? 0;
  const next = sc?.steps[done];
  const last = st?.log.find((l) => l.scenario === cur);
  const stale = !!st && done === 0 && st.fresh[cur] === false;
  const finished = !!sc && done >= sc.steps.length;
  const entrances = sc ? [...new Set(sc.options.map((o) => o.entrance))] : [];

  return (
    <>
      <button type="button" className={`p-fab ${open ? 'is-open' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="pult-toggle">
        <Icon name={open ? 'close' : 'mcp'} /><span>{open ? 'Закрыть' : 'Пульт демо'}</span>
      </button>
      {open && (
        <section className="p-panel" role="dialog" aria-label="Пульт демо" data-testid="pult">
          <header className="p-head">
            <b>Пульт демо</b>
            <span>Пульт по очереди играет за всех участников: модуль заказов, кладовщика, инсталлятора, сеть, биллинг. У каждого — своё MCP-подключение и свои права. Пульт сам открывает экран, где видно изменение.</span>
            <button type="button" className={`p-rolesbtn ${showRoles ? 'is-on' : ''}`} onClick={() => setShowRoles((x) => !x)} aria-expanded={showRoles} data-testid="pult-roles-btn">
              {showRoles ? 'Скрыть права' : 'Кто что может?'}
            </button>
          </header>
          {st && showRoles && (
            <div className="p-roles" data-testid="pult-roles">
              <p>Изменять данные может только «своя» роль — чужую команду MCP-сервер отклонит с отказом <code>FORBIDDEN</code>. Смотреть (адрес, заказ, роутер, склад) могут все.</p>
              <table>
                <tbody>
                  {st.roles.filter((r) => r.id !== 'admin').map((r) => (
                    <tr key={r.id}>
                      <th><b>{r.name}</b><small>{r.kind}</small></th>
                      <td>{r.does}{r.tools.length > 0 && <code>{r.tools.join(' · ')}</code>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="p-roles__note">Пульт доступен только администратору (<b>admin</b>): он выполняет шаги от имени нужных ролей. Сотрудники входят своими логинами (engineer, noc, sklad, montazh, boss) и видят только свои кнопки; системам выдан свой токен с ролью.</p>
            </div>
          )}
          {!st ? <div className="p-empty">Загрузка…</div> : (
            <>
              <div className="p-tabs" role="tablist">
                {st.scenarios.map((s) => (
                  <button key={s.id} type="button" role="tab" aria-selected={cur === s.id} className={cur === s.id ? 'is-on' : ''} onClick={() => { setCur(s.id); setPicking(false); }} data-scenario={s.id}>
                    {s.title}<small>{st.progress[s.id]}/{s.steps.length}</small>
                  </button>
                ))}
              </div>

              {sc && (
                <div className="p-place" data-testid="pult-place">
                  <span className="p-place__ico"><Icon name="home" /></span>
                  <div><b>{sc.place}</b><span>{sc.goal}</span></div>
                  {sc.pickable && (
                    <button type="button" className={`p-pickbtn ${picking ? 'is-on' : ''}`} onClick={() => setPicking((x) => !x)} aria-expanded={picking} data-testid="pult-pick">
                      {picking ? 'Свернуть' : 'Сменить квартиру'}
                    </button>
                  )}
                </div>
              )}

              {sc?.pickable && picking && (
                <div className="p-units" data-testid="pult-units">
                  <p>Можно выбрать квартиры, которые ещё не подключены{cur === 'classic' ? ' и где в ОРК подъезда есть свободный порт' : ' и где роутер в сети'}. Серые — нельзя (наведите, чтобы узнать почему).</p>
                  {entrances.map((e) => (
                    <div key={e} className="p-units__ent">
                      <span>Подъезд {e}</span>
                      <div>
                        {sc.options.filter((o) => o.entrance === e).map((o) => (
                          <button key={o.unit} type="button" disabled={!o.ok || busy} title={o.ok ? `Кв. ${o.apt}` : `Кв. ${o.apt}: ${o.why}`}
                            className={`p-unit ${o.unit === sc.unit ? 'is-sel' : ''} ${o.ok ? '' : 'is-off'}`} onClick={() => void select(cur, o.unit)} data-unit={o.unit}>{o.apt}</button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {stale && !picking && (
                <div className="p-warn" role="status" data-testid="pult-stale">
                  <Icon name="alert" />
                  {sc?.pickable
                    ? <div><b>Кв. {sc?.apt} уже подключена или занята.</b> Выберите другую квартиру («Сменить квартиру») или нажмите «Сбросить данные».</div>
                    : <div><b>Этот сценарий уже пройден на текущих данных.</b> Нажмите «Сбросить данные», чтобы показать его снова.</div>}
                </div>
              )}

              <ol className="p-steps">
                {sc?.steps.map((s, i) => (
                  <li key={i} className={i < done ? 'is-done' : i === done ? 'is-next' : ''}>
                    <i>{i < done ? <Icon name="check" /> : i + 1}</i>
                    <div>
                      <b>{s.title}</b>
                      {s.who?.length > 0 && <span className="p-who" data-testid="pult-who">{s.who.map((w) => <em key={w.id} className={`p-who__r r-${w.id}`} title={w.kind}>{w.name}</em>)}</span>}
                      {i === done && <span>{s.hint}</span>}
                      {i === done && <span className="p-see"><Icon name="info" />На экране: {s.see}</span>}
                      <code>{s.tools.join(' · ')}</code>
                    </div>
                    {i < done && s.view && <button type="button" className="p-show" onClick={() => show(s.view)} title="Показать на экране">Показать</button>}
                  </li>
                ))}
              </ol>

              {last && (
                <div className={`p-result ${/не выполнен/.test(last.step) ? 'is-fail' : ''}`} aria-live="polite" data-testid="pult-result">
                  <span className="p-result__t">{/не выполнен/.test(last.step) ? last.step : `Готово: ${last.step}`}</span>
                  {last.lines.map((l, i) => <div key={i} className={l.ok ? '' : 'is-bad'}>{l.role && <em className="p-result__who">{l.role}:</em>} {l.text}</div>)}
                </div>
              )}
              {err && <div className="p-err" role="alert">{err}</div>}
              <div className="p-actions">
                {next
                  ? <button type="button" className="a-btn a-btn--primary p-next" disabled={busy || st.busy || stale}
                      onClick={async () => { const j = await post('/api/demo/next', { scenario: cur }); if (j?.view) show(j.view); }} data-testid="pult-next">
                      {busy ? 'Выполняется…' : <>Шаг {done + 1}: {next.title} →</>}
                    </button>
                  : <span className="p-fin"><Icon name="check" />Кв. {sc?.apt}: сценарий пройден</span>}
                {finished && sc?.pickable && <button type="button" className="a-btn a-btn--ghost p-reset" onClick={() => setPicking(true)} data-testid="pult-another">Подключить другую квартиру</button>}
                {confirmReset
                  ? <button type="button" className="a-btn a-btn--ghost p-reset is-warn" disabled={busy} onClick={() => { setConfirmReset(false); void post('/api/demo/reset', {}); }} data-testid="pult-reset-confirm">Точно сбросить?</button>
                  : <button type="button" className={`a-btn a-btn--ghost p-reset ${stale ? 'is-hl' : ''}`} disabled={busy} onClick={() => { setConfirmReset(true); setTimeout(() => setConfirmReset(false), 4000); }} data-testid="pult-reset">Сбросить данные</button>}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
