/* DALACOM layer for the Manshuk GPON map:
 *  - every house card gets a "DALACOM" block: can this house be connected, and a button that opens the subscriber app
 *    with the address already chosen (/app/?addr=ADDR-MNS-NNN — the house id of the ВПТС scheme);
 *  - houses with DALACOM subscribers are painted (active / waiting for the installer / speed lowered) — no personal data;
 *  - a header badge with live counts; the layer refreshes on billing events (SSE).
 * The original map stays untouched: scripts/import-map.ts adds only the hooks this file listens to. */
(() => {
  // the map inside the phone of the app (?embed=1): every «open the app» link opens it in the same phone, not in a new tab
  const EMBED = /[?&]embed=1/.test(location.search);
  const openApp = (url) => { if (EMBED) window.top.location.href = url; else window.open(url, "_blank", "noopener"); };
  // embed: one compact «Слои» button next to zoom; the layer switches (cables, signal, poles, houses, labels) open from it
  const layersButton = () => {
    const q = document.getElementById("q"); if (q) q.placeholder = "Поиск: адрес, шкаф, опора";
    const ctl = document.getElementById("ctl");
    if (!ctl || document.getElementById("dc-lay")) return;
    const g = document.createElement("div"); g.className = "glass grp";
    g.innerHTML = '<button id="dc-lay" type="button" aria-label="Слои" aria-expanded="false" title="Слои"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="m2 13 10 5 10-5"/></svg></button>';
    ctl.insertBefore(g, ctl.firstChild);
    const b = g.querySelector("button");
    const set = (on) => { document.body.classList.toggle("dc-lay", on); b.setAttribute("aria-expanded", String(on)); };
    b.onclick = (e) => { e.stopPropagation(); set(!document.body.classList.contains("dc-lay")); };
    document.addEventListener("click", (e) => { if (!e.target.closest("#layers") && !e.target.closest("#dc-lay")) set(false); });
  };
  // ?sub=1 — the subscriber's map tab: only houses, roads and village places; no cables, cabinets, poles, outage labels or own
  // search and card (the app draws its own search and house sheet over the map and listens to "map:building")
  const SUB = EMBED && /[?&]sub=1/.test(location.search);
  // ?net=1 — the network map inside a page (the console «Схема села», the atlas, the installer's plan, /map/): cables, cabinets,
  // poles and the OLT stay; the map's own search and card are hidden — the page draws its own; the chosen house gets its outline
  const NET = EMBED && !SUB && /[?&]net=1/.test(location.search);
  const netMode = () => { document.body.classList.add("dc-net"); layersButton(); document.addEventListener("map:building", (e) => window.ManshukMap.mark?.(e.detail?.id)); };
  if (EMBED && /[?&]still=1/.test(location.search)) document.body.classList.add("dc-still"); // a preview: no controls
  if (NET) { if (window.ManshukMap) netMode(); else document.addEventListener("map:ready", netMode); }
  const subMode = () => {
    document.body.classList.add("dc-sub");
    window.ManshukMap.sub?.();
    document.addEventListener("map:building", (e) => window.ManshukMap.mark?.(e.detail?.id));
  };
  // this file is loaded deferred: the map may already be ready (map:ready fired while the page was parsed)
  if (SUB) { if (window.ManshukMap) subMode(); else document.addEventListener("map:ready", subMode); }
  else if (EMBED && !NET) { if (window.ManshukMap) layersButton(); else document.addEventListener("map:ready", layersButton); }
  if (EMBED) document.addEventListener("click", (e) => { const a = e.target.closest && e.target.closest('a[href^="/app/"]'); if (a) { e.preventDefault(); openApp(a.getAttribute("href")); } }, true);
  const API = "/dalacom/v1";
  // TM Forum APIs: TMF645 service qualification for a house, TMF637 products (place = TMF673 address) for the overlay
  const SQ = "/tmf-api/serviceQualificationManagement/v4/checkServiceQualification";
  const PRODUCTS = "/tmf-api/productInventory/v4/product?fields=status,place";
  const STATE_RU = { active: "Абонент DALACOM · интернет работает", pending: "Заявка оформлена · ждёт инсталлятора", restricted: "Абонент DALACOM · скорость снижена" };
  let overlay = null;
  const get = (p) => fetch(API + p).then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function badge() {
    let b = document.getElementById("dc-badge");
    if (!b) {
      const header = document.getElementById("top");
      if (!header) return;
      b = document.createElement("a");
      b.id = "dc-badge"; b.href = "/app/"; b.target = "_blank"; b.rel = "noopener";
      header.insertBefore(b, document.getElementById("searchBox") || null);
    }
    const s = overlay?.summary;
    b.innerHTML = `<b>DALACOM</b>${s ? `<span>${s.active + s.restricted} абон.</span><span>${s.pending} заяв.</span>` : ""}<em>Подключить интернет</em>`;
  }

  function paint() {
    if (!overlay || !window.ManshukMap) return;
    for (const id of window.ManshukMap.buildings()) {
      const el = window.ManshukMap.buildingEl(id);
      if (!el) continue;
      el.classList.remove("dc-active", "dc-pending", "dc-restricted");
      const st = overlay.buildings[id]?.subscriber;
      if (st) el.classList.add("dc-" + st);
    }
    // the roof colour follows the billing: a house with a DALACOM subscription is connected (green; red behind a cut cable)
    if (window.ManshukMap.setStatus) for (const id of window.ManshukMap.buildings()) {
      const st = overlay.buildings[id]?.subscriber;
      window.ManshukMap.setStatus(id, st === "active" || st === "restricted" ? "on" : undefined);
    }
  }

  async function refresh() {
    try {
      const products = await fetch(PRODUCTS).then((r) => r.json());
      const buildings = {};
      for (const p of products) {
        const place = (p.place || []).find((x) => /^ADDR-MNS-\d+/.test(String(x.id || "")));
        if (!place || ["terminated", "cancelled"].includes(p.status)) continue;
        const st = p.status === "suspended" ? "restricted" : p.status === "active" ? "active" : "pending";
        const id = /^ADDR-MNS-\d+/.exec(place.id)[0];   // a flat of a ЖК (ADDR-MNS-146-2) belongs to its block
        if (!buildings[id] || st === "restricted" || (st === "active" && buildings[id].subscriber === "pending")) buildings[id] = { subscriber: st };
      }
      const v = Object.values(buildings);
      overlay = { buildings, summary: { active: v.filter((x) => x.subscriber === "active").length, restricted: v.filter((x) => x.subscriber === "restricted").length, pending: v.filter((x) => x.subscriber === "pending").length } };
    } catch { overlay = null; }
    badge(); paint();
  }

  async function onBuilding(e) {
    const { id, card } = e.detail || {};
    if (!card || SUB) return;
    // the map's own «Подключить интернет» only shows a demo toast — it now opens the DALACOM app for this house
    const own = card.querySelector("#connect");
    if (own) own.onclick = () => openApp(`/app/?addr=${encodeURIComponent(id)}`);
    const box = document.createElement("section");
    box.className = "dc-box";
    box.innerHTML = `<div class="dc-h"><span class="dc-logo"></span>DALACOM · домашний интернет</div><p class="dc-v">Проверяем подключение…</p>`;
    card.appendChild(box);
    try {
      const addrId = id;
      const sq = await fetch(SQ, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ instantSyncQualification: true, provideUnavailabilityReason: true,
        serviceQualificationItem: [{ id: "1", service: { serviceSpecification: { id: "CFS_InternetAccess_GPON", "@referredType": "ServiceSpecification" }, place: [{ id: addrId, role: "installationAddress", "@referredType": "GeographicAddress" }] } }] }) }).then((r) => r.json());
      const it = sq.serviceQualificationItem?.[0] || {};
      const route = it.service?.serviceCharacteristic?.find((c) => c.name === "routeLengthToCabinet")?.value;
      const cab = String(it.service?.supportingResource?.[0]?.id || "").replace(/^.*\((\d)\)\/(\d+)$/, "$1/$2");
      const reason = it.eligibilityUnavailabilityReason?.[0];
      const a = { id: addrId, name: it.service?.place?.[0]?.name || addrId, available: it.qualificationResult === "qualified",
        feasibility: reason?.code === "OUT_OF_COVERAGE" ? "out_of_zone" : "",
        verdict: it.qualificationResult === "qualified" ? `Подключение доступно${route != null ? ` · ${route} м до шкафа ${cab}` : ""}` : (reason?.label || "Подключение недоступно") };
      const st = overlay?.buildings[id]?.subscriber;
      const roof = window.ManshukMap.status?.(id);
      const al = roof === "alarm" ? window.ManshukMap.alarm?.() : null;
      const tone = al ? "bad" : a.available ? "ok" : st ? "info" : "warn";
      // inside the app: one compact card — the address, the settlement, one status from TMF645 / the billing, one action
      if (EMBED) {
        const code = reason?.code || "";
        const title = card.querySelector("h2")?.textContent || a.name.replace(/^Маншук,\s*/, "").replace(/,\s*д\.\s*/, ", ");
        const kind = al ? "bad" : st ? "info" : a.available ? "ok" : code === "SURVEY_REQUIRED" ? "warn" : "bad";
        const text = al ? `Авария ${al.id} · восстановление ${al.eta}` : st ? STATE_RU[st] : a.available ? "Подключение доступно"
          : code === "SURVEY_REQUIRED" ? "Нужно уточнение" : code === "ALREADY_CONNECTED" ? "Дом уже подключён" : "Подключение недоступно";
        const why = !al && !st && !a.available ? (code === "SURVEY_REQUIRED" ? "Инженер проверит дом на месте" : reason?.label || "") : "";
        const href = `/app/?addr=${encodeURIComponent(a.id)}`;
        card.classList.add("dc-compact");
        box.className = "dc-card";
        box.innerHTML = `<h2 class="dc-card__t">${esc(title)}</h2><p class="dc-card__s">с. Маншук</p>
          <p class="dc-card__st dc-st--${kind}"><i aria-hidden="true"></i>${esc(text)}</p>${why ? `<p class="dc-card__why">${esc(why)}</p>` : ""}
          ${a.available && !st ? `<a class="dc-card__go" href="${href}">Подать заявку<span aria-hidden="true">→</span></a>`
            : !st && (code === "SURVEY_REQUIRED" || code === "OUT_OF_COVERAGE" || code === "NO_FREE_PORT") ? `<a class="dc-card__go dc-card__go--ghost" href="${href}">Оставить заявку<span aria-hidden="true">→</span></a>` : ""}`;
        return;
      }
      box.innerHTML = `<div class="dc-h"><span class="dc-logo"></span>DALACOM · домашний интернет</div>
        <p class="dc-v dc-${tone}">${esc(al ? `Обрыв интернета — авария ${al.id}: ${al.cause}. Восстановление ${al.eta}` : st ? STATE_RU[st] : roof === "none" ? `Далеко от оптики — ${a.verdict}` : a.verdict)}</p>
        <p class="dc-addr">${esc(a.name)} · TMF645 ${esc(sq.id || "")}</p>
        ${a.available ? `<a class="dc-btn" href="/app/?addr=${encodeURIComponent(a.id)}" target="_blank" rel="noopener">Подключить этот дом</a>
          <p class="dc-hint">${esc(offerHint())}</p>` : ""}
        ${!a.available && a.feasibility === "out_of_zone" ? `<a class="dc-btn dc-btn--ghost" href="/app/?addr=${encodeURIComponent(a.id)}" target="_blank" rel="noopener">Оставить заявку</a>` : ""}`;
    } catch {
      box.innerHTML = `<div class="dc-h"><span class="dc-logo"></span>DALACOM</div><p class="dc-v dc-warn">Биллинг DALACOM недоступен — откройте карту через сервер биллинга (http://localhost:8787/map/manshuk/).</p>`;
    }
  }

  // the offer line under «Подключить этот дом», from the catalog (TMF620 via /dalacom/v1/tariffs), never typed by hand
  let offer = "";
  fetch("/dalacom/v1/tariffs").then((r) => r.json()).then((list) => {
    const net = list.filter((t) => t.isSellable && t.speed);
    if (!net.length) return;
    const price = (t) => (t.versions.find((v) => v.current) || t.versions[t.versions.length - 1]).amountMinor;
    const fmt = (m) => new Intl.NumberFormat("ru-RU").format(Math.round(m / 100));
    offer = `Интернет до ${Math.max(...net.map((t) => t.speed))} Мбит/с от ${fmt(Math.min(...net.map(price)))} ₸/мес · визит инсталлятора в удобное время · абонплата — с дня подключения`;
  }).catch(() => undefined);
  const offerHint = () => offer || "Визит инсталлятора в удобное время · абонплата — с дня подключения";

  document.addEventListener("map:building", onBuilding);
  const start = async () => {
    await refresh();
    // a house opened by link (#obj=h48) was rendered before this layer loaded
    const sel = window.ManshukMap.selected?.();
    const card = window.ManshukMap.card?.();
    if (sel && card && !card.querySelector(".dc-box")) onBuilding({ detail: { id: sel, card } });
    try {
      const es = new EventSource(API + "/stream");
      let t; es.onmessage = () => { clearTimeout(t); t = setTimeout(refresh, 400); };
    } catch { /* no live updates */ }
  };
  if (window.ManshukMap) start(); else document.addEventListener("map:ready", start, { once: true });
})();
