import { useState } from 'react';
import { Icon } from './icons.tsx';
import { canDo } from './handbook.tsx';

/** «Сколько назад» простыми словами. */
export const agoText = (min: number | null | undefined) => {
  if (min == null) return 'ни разу';
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  if (min < 48 * 60) return `${Math.round(min / 60)} ч назад`;
  return `${Math.round(min / 1440)} дн назад`;
};
const uptimeText = (s: number | null) => {
  if (s == null) return '—';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} дн ${h} ч` : h ? `${h} ч ${m} мин` : `${m} мин`;
};
const tone = (state: string) => (state === 'online' ? 'ok' : state === 'weak_signal' ? 'warn' : state === 'not_managed' ? 'mute' : 'bad');
const KIND: Record<string, string> = { ping: 'Пинг', reboot: 'Перезагрузка', inform: 'Inform' };

/**
 * Удалённое управление роутером по TR-069 (демо: симулятор ACS).
 * Кнопки не пишут в базу сами — сервер вызывает MCP-команды run_ping / reboot_device от имени инженера техучёта.
 */
export function DeviceMgmt({ dev }: { dev: any }) {
  const [host, setHost] = useState('1.1.1.1');
  const [busy, setBusy] = useState<'' | 'ping' | 'reboot'>('');
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  if (!dev) return null;

  const act = async (action: 'ping' | 'reboot') => {
    setBusy(action); setRes(null); setConfirm(false);
    try {
      const r = await fetch(`/api/device/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ont_serial: dev.serial, host }) });
      const j = await r.json();
      setRes(j.ok ? { ok: action === 'reboot' || !!j.passed, text: j.message } : { ok: false, text: j.error?.message ?? 'Ошибка' });
    } catch { setRes({ ok: false, text: 'Нет связи с сервером' }); } finally { setBusy(''); }
  };

  const tn = tone(dev.state);
  const rx = dev.optics?.rx_dbm;
  return (
    <section className="a-card a-dev a-rise" data-testid="device-mgmt" data-state={dev.state}>
      <div className="a-dev__head">
        <h3 className="a-h3">Удалённое управление <small>TR‑069 · ACS</small></h3>
        <span className={`a-dev__state is-${tn}`} data-testid="device-state"><i />{dev.state_label}</span>
      </div>
      <p className="a-dev__explain">
        {dev.managed && <b>Последний Inform: {agoText(dev.last_inform_ago_min)}. </b>}
        {dev.explain}
      </p>
      {dev.managed && (
        <dl className="a-dev__facts">
          <div><dt>Прошивка</dt><dd className="w-mono">{dev.firmware ?? '—'}</dd></div>
          <div><dt>Без перезагрузки</dt><dd>{uptimeText(dev.uptime_s)}</dd></div>
          <div><dt>Оптический сигнал Rx</dt><dd className={rx == null ? '' : rx <= dev.optics.rx_warn_dbm ? 'a-bad' : 'a-ok'}>{rx == null ? '—' : `${rx.toFixed(1)} дБм`}{rx != null && <small> · норма выше {dev.optics.rx_warn_dbm}</small>}</dd></div>
          <div><dt>Tx</dt><dd>{dev.optics ? `${dev.optics.tx_dbm.toFixed(1)} дБм` : '—'}</dd></div>
          <div><dt>WAN IP</dt><dd className="w-mono">{dev.wan_ip ?? '—'}</dd></div>
          <div><dt>Сервер ACS</dt><dd className="w-mono" title={`Inform каждые ${dev.inform_interval_min} мин, модель данных ${dev.data_model}`}>{dev.acs_url}</dd></div>
        </dl>
      )}
      {dev.managed && (canDo('run_ping') || canDo('reboot_device')) && (
        <div className="a-dev__act">
          <label className="a-dev__host">
            <span>Пинг с роутера до</span>
            <input value={host} onChange={(e) => setHost(e.target.value)} spellCheck={false} aria-label="Адрес для пинга" data-testid="device-host" />
          </label>
          {canDo('run_ping') && <button type="button" className="a-btn a-btn--primary" disabled={!!busy} onClick={() => void act('ping')} data-testid="device-ping">
            {busy === 'ping' ? 'Роутер пингует…' : 'Пинг с роутера'}
          </button>}
          {canDo('reboot_device') && (confirm
            ? <button type="button" className="a-btn a-btn--ghost is-warn" disabled={!!busy} onClick={() => void act('reboot')} data-testid="device-reboot-confirm">Точно перезагрузить?</button>
            : <button type="button" className="a-btn a-btn--ghost" disabled={!!busy || !dev.online} title={dev.online ? 'Интернет у абонента пропадёт примерно на минуту' : 'Роутер не на связи — команду не доставить'}
                onClick={() => { setConfirm(true); setTimeout(() => setConfirm(false), 4000); }} data-testid="device-reboot">{busy === 'reboot' ? 'Перезагрузка…' : 'Перезагрузить'}</button>)}
        </div>
      )}
      {res && <div className={`a-dev__res ${res.ok ? 'is-ok' : 'is-bad'}`} role="status" data-testid="device-result"><Icon name={res.ok ? 'check' : 'alert'} />{res.text}</div>}
      {dev.diagnostics?.length > 0 && (
        <ul className="a-dev__log" aria-label="Последние диагностики">
          {dev.diagnostics.map((d: any) => (
            <li key={d.id} className={d.ok ? '' : 'is-bad'}>
              <time className="w-mono">{new Date(d.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</time>
              <b>{KIND[d.kind] ?? d.kind}{d.target ? ` ${d.target}` : ''}</b>
              <span>{d.result}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="a-dev__note">Демо: отвечает симулятор ACS. С настоящим ACS DALACOM меняется только источник данных — экран и MCP-команды те же.</p>
    </section>
  );
}

/** Одна строка для «Почему красное»: что видит ACS. */
export function deviceLine(dev: any): string | null {
  if (!dev?.managed) return null;
  if (dev.state === 'never') return 'TR‑069: роутер ни разу не выходил на связь с ACS — проблема регистрации на OLT, а не питания.';
  if (dev.state === 'offline') return `TR‑069: последний Inform ${agoText(dev.last_inform_ago_min)} — роутер был на связи и пропал. Чаще всего это питание в квартире.`;
  if (dev.state === 'weak_signal') return `TR‑069: на связи, но сигнал ${dev.optics.rx_dbm} дБм — слабый.`;
  return `TR‑069: на связи, последний Inform ${agoText(dev.last_inform_ago_min)} — роутер жив, проблема не в квартире.`;
}
