// Live tariffs: the list is built from the DALACOM billing catalogue (TMF620 via /dalacom/v1/tariffs) — every internet tariff
// on sale, slowest first (Dalacom 100/300/500 and any tariff that passed the approval route), then the options on sale (SIM, TV+ …),
// and the TMF671 promotion of new connections. The page ships with the same values in its markup, so it reads right when the API
// is not reachable; with no promotion running the promo lines hide. A tariff withdrawn from sale disappears from the page.
const num = (minor) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(minor / 100).replace(/\s/g, ' ');
const tg = (minor) => num(Math.round(minor / 100) * 100);   // whole tenge, as in the app (tgp)
const priceOf = (t) => { const v = t && (t.versions.find((x) => x.current) ?? t.versions[t.versions.length - 1]); return v ? v.amountMinor : null; };
const onSale = (t) => t.isSellable && !t.saleEnds && (priceOf(t) ?? 0) > 0;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function row(t, known) {
  const li = known ?? el('li');
  li.dataset.offering = t.id;
  if (!known) {
    li.append(el('span', 'rows__name', t.name), el('p', null, t.speed ? `До ${t.speed} Мбит/с${t.description && !/Мбит/.test(t.description) ? `, ${t.description}` : ''}` : (t.description ?? '')));
    const v = el('span', 'rows__value'); v.append(el('span', null)); v.lastChild.dataset.price = '';
    if (t.speed) { const p = el('small', 'rows__promo'); p.dataset.promoPrice = ''; p.hidden = true; v.append(p); }
    li.append(v);
  } else li.querySelector('.rows__name').textContent = t.name;
  return li;
}

fetch('/dalacom/v1/tariffs').then((r) => (r.ok ? r.json() : null)).then((list) => {
  const ul = document.querySelector('[data-tariffs]');
  if (!Array.isArray(list) || !ul) return;
  const internet = list.filter((t) => onSale(t) && t.category === 'Интернет' && t.speed && !t.isBundle)
    .sort((a, b) => a.speed - b.speed || priceOf(a) - priceOf(b));
  const options = list.filter((t) => onSale(t) && t.category === 'Опции');
  if (!internet.length) return;   // the catalogue answered without a tariff on sale: keep the markup rather than an empty list
  const known = new Map([...ul.querySelectorAll('[data-offering]')].map((li) => [li.dataset.offering, li]));
  let promo = null;
  const rows = [...internet, ...options].map((t) => {
    const li = row(t, known.get(t.id)), full = priceOf(t);
    li.querySelector('[data-price]').textContent = `${tg(full)} ₸ в месяц`;
    const pp = li.querySelector('[data-promo-price]');
    if (pp) {
      const pr = t.promotion;
      if (pr) { promo = pr; pp.textContent = `${tg(pr.promoPriceMinor ?? full)} ₸ первые ${pr.months} мес`; }   // the server price (whole tenge, rule 13.12.2026)
      pp.hidden = !pr;
    }
    return li;
  });
  ul.replaceChildren(...rows);
  const box = document.querySelector('[data-promo]');
  if (box) box.hidden = !promo;
  // the hero line: the fastest tariff and the lowest monthly price on sale
  const top = document.querySelector('[data-hero-speed]'), low = document.querySelector('[data-hero-price]');
  if (top) top.textContent = String(Math.max(...internet.map((t) => t.speed)));
  if (low) low.textContent = tg(Math.min(...internet.map(priceOf)));
}).catch(() => {});
