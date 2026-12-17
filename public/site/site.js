// Live prices: the Dalacom tariff line straight from the DALACOM billing catalogue (TMF620 via /dalacom/v1/tariffs),
// the contract-term speed (Speed Boost) and the TMF671 promotion of new connections (PROMO-001). The page ships with the
// same values in its markup, so it reads right when the API is not reachable; with no promotion running the promo lines hide.
const num = (minor) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(minor / 100).replace(/\s/g, ' ');
const priceOf = (t) => { const v = t && (t.versions.find((x) => x.current) ?? t.versions[t.versions.length - 1]); return v ? v.amountMinor : null; };
fetch('/dalacom/v1/tariffs').then((r) => (r.ok ? r.json() : null)).then((list) => {
  if (!Array.isArray(list)) return;
  let promo = null;
  for (const li of document.querySelectorAll('[data-tariffs] [data-offering]')) {
    const t = list.find((x) => x.id === li.dataset.offering), full = priceOf(t);
    if (full == null) continue;
    li.querySelector('[data-price]').textContent = `${num(full)} ₸ в месяц`;
    const boost = li.dataset.boost && list.find((x) => x.id === li.dataset.boost);
    if (boost && boost.speed) li.querySelector('[data-speed]').textContent = boost.speed;
    const pp = li.querySelector('[data-promo-price]');
    if (!pp) continue;
    const pr = t.promotion;
    if (pr) { promo = pr; pp.textContent = `${num(pr.promoPriceMinor ?? full)} ₸ первые ${pr.months} мес`; }   // the server price (whole tenge, rule 13.12.2026)
    pp.hidden = !pr;
  }
  const box = document.querySelector('[data-promo]');
  if (box) box.hidden = !promo;
}).catch(() => {});
