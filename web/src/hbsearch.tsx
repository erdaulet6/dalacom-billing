import { useEffect, useMemo, useState } from 'react';
import { Icon } from './icons.tsx';
import type { Snap } from './useLive.ts';

/** Нормализация запроса: регистр, ё, латинские ORK/ONT → кириллица там, где термины записаны по-русски. */
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/\bork/g, 'орк').replace(/\borsh/g, 'орш').replace(/\s+/g, ' ').trim();
const hit = (text: string, q: string) => norm(text).includes(q);

type TermHit = { section: string; title: string; text: string; el: HTMLElement };
type LiveHit = { kind: string; title: string; sub: string; extra?: string; href: string };

/**
 * Поиск по справочнику: «что это» — строки таблиц справочника; «где он у нас» — живые объекты из базы
 * (ОРК с местом и свободными портами, роутеры, заказы, квартиры по РКА, точки обслуживания).
 */
export function HandbookSearch({ snap }: { snap: Snap }) {
  const [raw, setRaw] = useState('');
  const q = norm(raw);
  const [terms, setTerms] = useState<TermHit[]>([]);

  // Термины ищем по уже отрисованным таблицам справочника — один источник текста, без дублирования.
  useEffect(() => {
    if (q.length < 2) { setTerms([]); return; }
    const out: TermHit[] = [];
    document.querySelectorAll<HTMLElement>('.h-sec').forEach((sec) => {
      const section = sec.querySelector('.a-h3')?.textContent ?? '';
      sec.querySelectorAll<HTMLElement>('tbody tr, .h-list li, .h-steps li, .h-def').forEach((row) => {
        const t = row.textContent ?? '';
        if (hit(t, q)) {
          const first = row.querySelector('td b, b')?.textContent ?? t.slice(0, 60);
          // Ячейки таблицы — через тире, иначе textContent склеивает их без пробела
          const cells = row.tagName === 'TR' ? [...row.children].slice(1).map((c) => (c.textContent ?? '').trim()).filter(Boolean).join(' — ') : t.replace(first, '').trim();
          out.push({ section, title: first, text: cells.slice(0, 180), el: row });
        }
      });
    });
    setTerms(out.slice(0, 12));
  }, [q]);

  const live = useMemo<LiveHit[]>(() => {
    if (q.length < 2) return [];
    const r: LiveHit[] = [];
    for (const b of snap.boxes) {
      const text = `${b.id} ${b.name} ${b.location ?? ''} ${b.path?.text ?? ''} ${b.spec_id ?? ''}`;
      if (hit(text, q)) r.push({ kind: 'ОРК', title: b.name, sub: b.location ?? '—',
        extra: `Свободно ${b.counts.available} из ${b.counts.lit} портов в линии (всего ${b.counts.physical}) · ${b.path?.text ?? ''}`,
        href: `#/port/${encodeURIComponent(b.ports[0]?.id ?? '')}` });
    }
    for (const o of (snap.map?.objects ?? []).filter((x: any) => x.type === 'switch' || x.type === 'olt')) {
      const facts = (o.facts as string[][]).map(([k, v]) => `${k} ${v}`).join(' ');
      if (hit(`${o.id} ${o.name} ${o.sub} коммутатор switch узел ${facts}`, q)) r.push({ kind: o.type === 'switch' ? 'Коммутатор' : 'OLT', title: o.name,
        sub: o.sub, extra: (o.facts as string[][]).filter(([k]) => /Портов|Шкаф|Замков|PON/.test(k)).map(([k, v]) => `${k}: ${v}`).join(' · '), href: '#/map' });
    }
    for (const t of snap.terminals) {
      if (hit(`${t.serial} ${t.model} ${t.qr_payload ?? ''}`, q)) r.push({ kind: t.kind === 'ONT' ? 'Роутер' : t.kind, title: t.serial,
        sub: `${t.status_label} · ${t.location?.text ?? ''}`, extra: t.order_id ? `Заказ ${t.order_id}` : undefined, href: `#/ont/${encodeURIComponent(t.serial)}` });
    }
    for (const o of snap.orders) {
      if (hit(`${o.order_id} ${o.address.name} ${o.apartment ? `кв ${o.apartment} кв. ${o.apartment}` : ''} ${o.customer ?? ''}`, q)) r.push({ kind: 'Заказ', title: o.order_id,
        sub: `${String(o.address.name).replace(/^Демо-ауыл,\s*/, '')}${o.apartment ? `, кв. ${o.apartment}` : ''}`, extra: o.service?.status_label, href: `#/order/${encodeURIComponent(o.order_id)}` });
    }
    for (const u of snap.units) {
      if (q.length > 4 && hit(`${u.rka_id ?? ''} ${u.id}`, q)) r.push({ kind: 'Квартира', title: u.full_name, sub: `РКА ${u.rka_id ?? '—'}`,
        extra: u.line?.ont_serial ? `Роутер ${u.line.ont_serial} · ${u.line.profile?.name ?? ''}` : undefined, href: u.line?.port_id ? `#/port/${u.line.port_id}` : '#/network' });
    }
    for (const a of snap.addresses) {
      if (hit(`${a.address.id} ${a.address.name}`, q) && !r.some((x) => x.kind === 'Адрес' && x.title === a.address.name)) r.push({ kind: 'Адрес', title: String(a.address.name).replace(/^Демо-ауыл,\s*/, ''),
        sub: a.label, extra: a.box ? `Обслуживает ${a.box.name}` : a.reason, href: a.serving_box_id ? `#/port/${a.serving_box_id}-P01` : '#/network' });
    }
    return r.slice(0, 12);
  }, [q, snap]);

  const jump = (el: HTMLElement) => {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('h-flash'); void el.offsetWidth; el.classList.add('h-flash');
  };

  return (
    <section className="h-search" data-testid="handbook-search">
      <label className="h-search__box">
        <Icon name="search" />
        <input value={raw} onChange={(e) => setRaw(e.target.value)} placeholder="Поиск: термин, ОРК-01, серийный номер, заказ, код РКА…" aria-label="Поиск по справочнику и сети" data-testid="handbook-search-input" />
        {raw && <button type="button" onClick={() => setRaw('')} aria-label="Очистить"><Icon name="close" /></button>}
      </label>
      {q.length >= 2 && (
        <div className="h-search__res">
          {!terms.length && !live.length && <p className="w-muted">Ничего не найдено. Попробуйте «ОРК», «сплиттер», «DAL-ONT-003», «ORD-1001».</p>}
          {live.length > 0 && (
            <div className="h-search__col" data-testid="hs-live">
              <span className="a-kicker">Где он у нас — {live.length}</span>
              <ul>{live.map((x, i) => (
                <li key={i}><a href={x.href} className="h-hit h-hit--live">
                  <em>{x.kind}</em><b>{x.title}</b><span>{x.sub}</span>{x.extra && <small>{x.extra}</small>}<Icon name="arrow" />
                </a></li>
              ))}</ul>
            </div>
          )}
          {terms.length > 0 && (
            <div className="h-search__col" data-testid="hs-terms">
              <span className="a-kicker">Что это — {terms.length}</span>
              <ul>{terms.map((x, i) => (
                <li key={i}><button type="button" className="h-hit" onClick={() => jump(x.el)}>
                  <em>{x.section.replace(/^\d+\.\s*/, '')}</em><b>{x.title}</b><span>{x.text}</span>
                </button></li>
              ))}</ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
