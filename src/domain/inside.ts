/**
 * «Что происходит внутри» (prompt «демо-стенд для показа руководству», section 2 and 6): the centre column between the
 * subscriber's phone and the installer's phone on a wide screen. Four lanes — CRM, OSS, WFM, Биллинг — with their steps
 * (wait / run / done / bad) and a log «время · кто → кому: что». Everything is read from the real records of the account:
 * TMF622 order, TMF697 work order and its service test, the OSS command, charges and the journal. Nothing is staged here.
 */
import { all, one } from "../db.ts";
import { TmfError } from "../engine/repo.ts";
import { balances, charOf, getAccount, getCustomer, productsOf } from "./accounts.ts";
import { orderTracker, ordersOf } from "./orders.ts";
import { monthlyOf } from "./cycle.ts";
import { postCycleOf } from "./billing.ts";
import { clock, addDays } from "../clock.ts";
import { fmt } from "../money.ts";
import { BILLING, OSS } from "../config.ts";
import { checklistOf, rejectedOf, stageOf, testView, workOrderOfProduct } from "./workorders.ts";
import { addressById } from "./coverage.ts";

type St = "pending" | "active" | "completed" | "failed";
type Step = { key: string; title: string; state: St; note?: string };
const s = (done: boolean, run = false): St => (done ? "completed" : run ? "active" : "pending");

/** who → whom for a journal line (the systems of the prompt: CRM, OSS, WFM, Биллинг) */
function who(e: any): string {
  if (e.entry === "NOTIFICATION") return "CRM → абонент";
  if (e.entry === "ORDER") return e.ref_type === "WorkOrder" ? "WFM" : "CRM";
  if (e.entry === "TARIFF_CONNECT") return "CRM → Биллинг";
  if (/^(OSS|ACCESS)/.test(e.entry)) return "OSS";
  if (e.entry === "ACTIVATION" || e.entry === "PRODUCT_ACTIVATED") return "OSS → Биллинг";
  if (e.entry === "TECH_READY") return "OSS → Биллинг";
  if (e.entry === "DISMANTLE") return "WFM → OSS";
  if (e.entry === "TERMINATION") return "CRM → Биллинг";
  if (e.entry === "PREPAY_REQUEST") return "Оплата → абонент";
  if (e.entry === "PREPAY_PAID") return "Оплата → OSS";
  if (e.entry === "TOPUP" || e.entry === "PAYMENT" || e.entry === "AUTOPAY") return "Оплата → Биллинг";
  if (e.entry === "BILL_ISSUED") return "Биллинг → Оплата";
  return "Биллинг";
}

/* ───── the event envelope of the stand (prompt 13.12 §7) ─────
 * One shape for every line: unique id, correlationId (the TMF622 order the event belongs to, else the account), order,
 * customer, account, source system → target, type, previous / new status where the event changes one, the real time and
 * the business time, the result (ok | error | retry) and whether a simulator produced it. Ordered by id; a client that
 * reconnects asks for ?after=<last id> and gets exactly what it missed — no duplicates, no other account's events. */
const STATUS: Record<string, [string, string]> = {
  TECH_READY: ["pendingActive", "techReady"], PREPAY_REQUEST: ["techReady", "awaitingPayment"], PREPAY_PAID: ["awaitingPayment", "paid"],
  ACTIVATION: ["pendingActive", "active"], ACCESS_RESTRICT: ["full", "minimal"], ACCESS_RESTORE: ["minimal", "full"], TERMINATION: ["active", "terminated"],
};
const RESULT = (e: any) => (e.entry === "OSS_ERROR" ? (/Повтор/.test(e.text) ? "retry" : "error") : /REJECTED|REVERSED/.test(e.entry) ? "error" : "ok");
export function envelopeOf(e: any, ctx: { orderId?: string | null; customerId?: string | null }) {
  const w = who(e);
  const [source, target] = w.split("→").map((x) => x.trim());
  const st = STATUS[e.entry];
  return { id: Number(e.id), eventId: `JRN-${e.id}`, correlationId: ctx.orderId ?? e.account_id, orderId: ctx.orderId ?? null, customerId: ctx.customerId ?? null,
    accountId: e.account_id, source, target: target ?? null, who: w, type: e.entry, prevStatus: st?.[0] ?? null, newStatus: st?.[1] ?? null,
    at: e.time ?? null, businessTime: e.sim_time ?? null, time: String(e.sim_time ?? e.time ?? "").slice(11, 16), result: RESULT(e),
    simulated: /симулятор/i.test(String(e.text ?? "")), text: String(e.text ?? "").slice(0, 200) };
}
/** events of one account after a given id (oldest first) — the replay after a reconnect; at most 200 at a time */
export function accountEvents(accountId: string, after = 0) {
  const acc = getAccount(accountId);
  if (!acc) throw new TmfError(404, `Лицевой счёт ${accountId} не найден`, "Not Found", "NOT_FOUND");
  const o = ordersOf(accountId)[0];
  const ctx = { orderId: o?.id ?? null, customerId: acc.customer_id };
  const rows = all<any>("SELECT * FROM journal WHERE account_id=? AND id>? AND entry NOT IN ('ALLOCATION') ORDER BY id LIMIT 200", accountId, after);
  return { accountId, correlationId: ctx.orderId ?? accountId, after, events: rows.map((e) => envelopeOf(e, ctx)) };
}

export function insideView(accountId: string) {
  const acc = getAccount(accountId);
  if (!acc) throw new TmfError(404, `Лицевой счёт ${accountId} не найден`, "Not Found", "NOT_FOUND");
  const o = ordersOf(accountId)[0];
  const trk: any = o ? orderTracker(o.id) : null;
  const prods = productsOf(accountId).filter((p) => p.status !== "cancelled");
  const p = prods.find((x) => !x.productRelationship?.length) ?? prods[0];
  const w = p ? workOrderOfProduct(p.id) : undefined;
  const stage = w ? stageOf(w) : null;
  const t: any = w ? testView(w) : null;
  const act = p ? one<any>("SELECT * FROM oss_event WHERE product_id=? AND action='activate' AND command='activate' ORDER BY created DESC, id DESC LIMIT 1", p.id) : null;
  const notified = (one<any>("SELECT COUNT(*) n FROM notification WHERE account_id=?", accountId)?.n ?? 0) > 0;
  const charged = (one<any>("SELECT COUNT(*) n FROM charge WHERE account_id=? AND amount_minor>0", accountId)?.n ?? 0) > 0;
  const active = p?.status === "active";
  const self = charOf(p, "installationType") === "selfInstall";
  const ont = charOf(p, "ontSerial") as string | undefined;
  const swapped = w ? rejectedOf(w).length > 0 : false;
  const visit = trk?.appointment?.validFor?.startDateTime as string | undefined;

  // 15.12: названия этапов короткие (без переносов по слогам), подробности — в подписи под этапом
  const crm: Step[] = [
    { key: "reg", title: "Регистрация", state: "completed" },
    { key: "tariff", title: "Выбор тарифа", state: s(!!p), note: p?.name },
    { key: "order", title: "Создание заказа", state: s(!!o), note: o?.id },
    { key: "notify", title: "Уведомление абонента", state: s(notified) },
  ];
  // проверка ТВ (TMF645) была до заказа: заказ создаётся только по положительному результату (orders.ts) — здесь факт и обслуживающая ОРК
  const placeId = (p?.place?.[0] as any)?.id as string | undefined;
  const cab = placeId ? addressById(placeId)?.route?.cabinetName : undefined;
  const sqStep: Step = { key: "sq", title: "Проверка ТВ", state: s(!!o), note: o ? (cab ? `доступно · ${cab}` : "подключение доступно") : undefined };
  // ── OSS и WFM (14.12): инсталлятор делает физический монтаж (WFM), OSS — автоматическую проверку и активацию (техническая часть).
  // Состояния: pending (предстоит) · active (идёт сейчас) · completed (подтверждено) · failed (не прошло). Симулятор помечается.
  const sim = OSS.mode !== "tech";
  const simN = (x?: string | null) => (sim ? [x, "симулятор OSS"].filter(Boolean).join(" · ") : x ?? undefined);
  const prepaidP = acc.payment_type === "prepaid";
  const techReady = !!charOf(p, "techReadyAt"), paidAt = charOf(p, "prepayPaidAt") as string | undefined;
  const prof = p ? one<any>("SELECT status, last_error FROM oss_event WHERE product_id=? AND action='activate' AND command='profile_change' ORDER BY created DESC, id DESC LIMIT 1", p.id) : null;
  const running = t?.state === "running", passed = t?.state === "passed", failedT = t?.state === "failed";
  const woDone = w?.state === "completed";
  const scanned = !!ont || (!!w && checklistOf(w).includes("ontQr"));
  const lineReady = techReady || active || (woDone && passed);
  const smsDone = !!w && checklistOf(w).includes("customerSms");
  const codeSent = !!w && !smsDone && !!one<any>("SELECT 1 FROM install_code WHERE work_order=? AND used IS NULL AND expires>? LIMIT 1", w.id, new Date().toISOString());
  const rx = (t?.checks ?? []).find((c: any) => /Rx|оптич/i.test(String(c.name)))?.value as string | undefined;
  const testNote = running ? `идёт проверка · попытка ${t.attempts} из ${t.maxAttempts}` : failedT ? (t.diagnosis?.broken ?? t.title) : passed ? (rx ? `Rx ${rx}` : "сигнал в норме") : undefined;
  const profState: St = active ? "completed" : prof?.status === "failed" ? "failed" : lineReady && (!prepaidP || !techReady || paidAt) ? "active" : lineReady ? "active" : "pending";
  const profNote = active ? undefined : prof?.status === "failed" ? `OSS не подтвердила: ${prof.last_error ?? "ошибка"} — деньги не списаны` : prepaidP && techReady && !paidAt ? "ждёт оплату — до неё 1 Мбит/с" : paidAt ? "оплата поступила — OSS включает профиль" : undefined;
  const oss: Step[] = self ? [
    sqStep,
    { key: "qr", title: "Регистрация ONT", state: s(!!ont), note: ont ? `по QR · ${ont}` : undefined },
    { key: "profile", title: "Активация тарифа", state: profState, note: simN(profNote) },
    { key: "inet", title: "Проверка интернета", state: active ? "completed" : prof?.status === "sent" || (act && act.status === "sent") ? "active" : "pending", note: active ? simN() : undefined },
    { key: "svc", title: "Услуга активна", state: s(active), note: active ? simN(charOf(p, "activationDate")) : undefined },
    { key: "wifi", title: "Своя сеть Wi-Fi", state: s(!!charOf(p, "wifiPasswordSet")), note: charOf(p, "wifiPasswordSet") ? simN("TR-069") : undefined },
  ] : [
    sqStep,
    { key: "port", title: "Бронь порта", state: s(!!o), note: o ? simN(trk?.workOrder ? undefined : "по адресу заказа") : undefined },
    { key: "ont", title: "Регистрация ONT", state: scanned ? "completed" : stage === "onSite" ? "active" : "pending", note: ont ?? undefined },
    { key: "optic", title: "Оптический сигнал", state: running ? "active" : failedT ? "failed" : passed || lineReady ? "completed" : "pending", note: t?.generated ? simN(testNote) : testNote },
    // 14.12: «Готовность линии» убрана. Проверка интернета запускается сама после SMS-подтверждения абонента; до оплаты аванса — на техническом
    // профиле WELCOME-1M (1 Мбит/с), без платного доступа. Итоговая проверка доступа — внутри «Активации тарифа».
    { key: "inet", title: "Проверка интернета", state: running ? "active" : failedT ? "failed" : passed || lineReady ? "completed" : smsDone ? "active" : "pending",
      note: passed || lineReady ? simN(prepaidP && !paidAt && !active ? "технический профиль 1 Мбит/с" : undefined) : smsDone && !t ? "запускается после SMS" : undefined },
    { key: "profile", title: "Активация тарифа", state: lineReady ? profState : "pending", note: lineReady ? simN(profNote) : prepaidP ? "после оплаты" : undefined },
    { key: "svc", title: "Услуга активна", state: s(active), note: active ? simN(charOf(p, "activationDate")) : undefined },
  ];
  const wfm: Step[] = self ? [{ key: "none", title: "Без выезда инсталлятора", state: "completed", note: "ONT уже в квартире" }] : [
    { key: "slot", title: "Время визита", state: s(!!visit), note: visit ? `${visit.slice(8, 10)}.${visit.slice(5, 7)} ${visit.slice(11, 16)}` : undefined },
    { key: "inst", title: "Инсталлятор назначен", state: s(!!trk?.installer), note: trk?.installer?.name },
    ...(swapped ? [{ key: "swap", title: "Переназначение", state: "completed" as St }] : []),
    { key: "go", title: "В пути", state: stage === "enRoute" ? "active" : stage === "onSite" || stage === "done" || woDone ? "completed" : "pending" },
    { key: "site", title: "На месте", state: stage === "onSite" || stage === "done" || woDone ? "completed" : "pending" },
    { key: "mounted", title: "Монтаж выполнен", state: smsDone || codeSent || !!t || woDone ? "completed" : stage === "onSite" ? "active" : "pending", note: stage === "onSite" && !smsDone && !codeSent && !t && !woDone ? "инсталлятор подключает ONT" : undefined },
    // 14.12: подпись заменена SMS-кодом абонента; код не показывается — только факт отправки и подтверждения
    { key: "sms", title: "Подтверждение SMS", state: smsDone || woDone ? "completed" : codeSent ? "active" : "pending", note: smsDone ? "абонент подтвердил монтаж" : codeSent ? "код отправлен абоненту" : undefined },
    { key: "closed", title: "Наряд закрыт", state: w?.state === "held" ? "failed" : woDone ? "completed" : passed ? "active" : "pending",
      note: w?.state === "held" ? "ждёт сети: оператор центра управления" : failedT && !woDone ? "проверка OSS не пройдена — инсталлятор устраняет" : passed && !woDone ? "проверка пройдена — инсталлятор закрывает" : undefined },
  ];
  // Биллинг (13.12): 0 ₸ до подключения → продукт привязан к абоненту (TMF637 + TMF666) → начисления начаты (TMF678, факт).
  // Prepaid: the first debit (charge row) is the start; postpaid: the month runs from the activation day, the bill after it.
  const prepaid = acc.payment_type === "prepaid";
  const dmy = (d?: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "");
  const optCount = new Map<string, number>();
  for (const x of prods) if (x !== p && x.productRelationship?.length) optCount.set(x.name, (optCount.get(x.name) ?? 0) + 1);
  const options = [...optCount].map(([n, k]) => (k > 1 ? `${n} × ${k}` : n));
  const fee = p && active ? prods.filter((x) => x.status === "active").reduce((a, x) => a + monthlyOf(x, clock.today()), 0) : 0;
  const first = one<any>("SELECT MIN(cover_start) d FROM charge WHERE account_id=? AND amount_minor>0", accountId)?.d as string | undefined;
  const actDate = charOf(p, "activationDate") as string | undefined;
  const cyc = !prepaid && active ? postCycleOf(accountId) : null;
  const started = prepaid ? charged : active;
  const startDate = prepaid ? first : actDate;
  const billing: Step[] = [
    { key: "zero", title: "0 ₸ до подключения", state: "completed", note: "до активации ничего не начисляется" },
    { key: "bound", title: "Продукт привязан к абоненту", state: p ? "completed" : "pending",   // привязка — факт (TMF637 у абонента), не процесс
      note: p ? [p.name, options.length ? `опции: ${options.join(", ")}` : null, `ЛС ${accountId}`].filter(Boolean).join(" · ") : undefined },
    { key: "charges", title: "Начисления начаты", state: started ? "completed" : active && prepaid ? "active" : "pending",
      note: started ? [`с ${dmy(startDate)}`, fee ? `${fmt(fee)}/мес` : null, !prepaid && cyc ? `первый счёт ${dmy(addDays(cyc.end, 1))}` : null].filter(Boolean).join(" · ")
        : active && prepaid ? "ждём оплату первого месяца" : undefined },
  ];
  // Оплата (13.12, emerald lane between WFM and Биллинг): выставлен счёт → ожидается оплата → оплата поступила, each with amount and time.
  // Prepaid new connection: the prepay request at technical readiness (access.techReady); postpaid: the first TMF678 bill after the month.
  // any instant (UTC «Z» rows or local ISO with offset) → hh:mm on the billing clock
  const hm = (iso?: string | null) => (iso ? new Intl.DateTimeFormat("en-GB", { timeZone: BILLING.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)) : "");
  const pay: Step[] = (() => {
    if (!p) return [{ key: "invoice", title: "Выставлен счёт", state: "pending" }, { key: "await", title: "Ожидается оплата", state: "pending" }, { key: "paidin", title: "Оплата поступила", state: "pending" }];
    if (prepaid) {
      const reqAt = charOf(p, "prepayRequestedAt") as string | undefined, paidAt = charOf(p, "prepayPaidAt") as string | undefined;
      const need = Number(charOf(p, "prepayNeedMinor") ?? 0);
      if (!reqAt && active) {   // a line connected before the gate: the first debit was the payment
        // what actually left the wallet at the first debit day (TMF654 period debits, the promotion applied), not the gross charge line
        const firstDebit = one<any>(`SELECT SUM(amount_minor) a, MIN(created) c FROM wallet_op WHERE account_id=? AND kind='period_debit' AND status='completed'
          AND period=(SELECT MIN(period) FROM wallet_op WHERE account_id=? AND kind='period_debit' AND status='completed')`, accountId, accountId);
        return [{ key: "invoice", title: "Выставлен счёт", state: "completed", note: "первый месяц при активации" },
          { key: "await", title: "Ожидается оплата", state: "completed" },
          { key: "paidin", title: "Оплата поступила", state: s(!!firstDebit?.a), note: firstDebit?.a ? `${fmt(firstDebit.a)} · ${hm(firstDebit.c)}` : undefined }];
      }
      const short = Math.max(0, need - balances(accountId).available);
      return [
        { key: "invoice", title: "Выставлен счёт", state: s(!!reqAt), note: reqAt ? `${fmt(need)} · ${hm(reqAt)}` : "после технической готовности" },
        { key: "await", title: "Ожидается оплата", state: paidAt || active ? "completed" : reqAt ? "active" : "pending", note: reqAt && !paidAt && !active ? (short ? `не хватает ${fmt(short)}` : "баланс покрывает — проверяем") : undefined },
        { key: "paidin", title: "Оплата поступила", state: s(!!paidAt || active), note: paidAt ? `${fmt(Number(charOf(p, "prepayPaidMinor") ?? need))} · ${hm(paidAt)}` : undefined },
      ];
    }
    const bill = one<any>("SELECT id, amount_minor, bill_date, due_date, created FROM bill WHERE account_id=? ORDER BY bill_date, id LIMIT 1", accountId);
    const paid = bill ? one<any>("SELECT COALESCE(SUM(amount_minor),0) a, MAX(created) c FROM allocation WHERE bill_id=? AND reversed_at IS NULL", bill.id) : null;
    const settled = !!bill && (paid?.a ?? 0) >= bill.amount_minor;
    const billDay = cyc ? addDays(cyc.end, 1) : undefined;
    return [
      { key: "invoice", title: "Выставлен счёт", state: s(!!bill), note: bill ? `${bill.id} · ${fmt(bill.amount_minor)} · ${dmy(bill.bill_date)}` : billDay ? `постоплата: счёт ${dmy(billDay)}` : "постоплата: после расчётного месяца" },
      { key: "await", title: "Ожидается оплата", state: settled ? "completed" : bill ? "active" : "pending", note: bill && !settled ? `оплатить до ${dmy(bill.due_date)}` : undefined },
      { key: "paidin", title: "Оплата поступила", state: s(settled), note: settled ? `${fmt(paid.a)} · ${hm(paid.c)}` : undefined },
    ];
  })();
  // ── отключение (13.12 §6): the forward steps fade out in reverse on the stand, then the disconnection sequence plays ──
  const rel = one<any>("SELECT * FROM oss_event WHERE account_id=? AND action='release' ORDER BY created DESC, id DESC LIMIT 1", accountId);
  const termed = !!rel && (rel.status === "confirmed" || p?.status === "terminated");
  let lanesOut: { key: string; name: string; steps: Step[] }[] = [{ key: "crm", name: "CRM", steps: crm }, { key: "oss", name: "OSS", steps: oss }, { key: "wfm", name: "WFM", steps: wfm }, { key: "pay", name: "Оплата", steps: pay }, { key: "billing", name: "Биллинг", steps: billing }];
  if (rel) {
    const jr = (entry: string, re?: RegExp) => all<any>("SELECT time, text FROM journal WHERE account_id=? AND entry=? ORDER BY id DESC LIMIT 20", accountId, entry).find((x) => !re || re.test(x.text));
    const ok = rel.status === "confirmed";
    const dism = /демонтаж/i.test(String(rel.oss_response ?? ""));
    const dReq = jr("DISMANTLE", /Ожидает демонтажа|демонтаж/), dOff = jr("DISMANTLE", /снят/i), dRecv = jr("DISMANTLE", /принят на склад/), dDiag = jr("DISMANTLE", /диагностика/i);
    const b = balances(accountId);
    lanesOut = [
      { key: "crm", name: "CRM", steps: [
        { key: "x-req", title: "Заявка на отключение", state: "completed", note: `заказ TMF622 delete · ${hm(rel.created)}` },
        { key: "x-chk", title: "Проверки", state: "completed", note: "долг, Hold, оборудование" },
        { key: "x-map", title: "Карта обновлена", state: s(termed), note: termed ? "дом без абонента" : undefined } ] },
      { key: "oss", name: "OSS", steps: [
        { key: "x-stop", title: "Коммерческий доступ остановлен", state: ok ? "completed" : rel.status === "failed" ? "failed" : "active" },
        { key: "x-ont", title: dism ? "ONT DALACOM — к демонтажу" : "ONT: Welcome 1 Мбит/с, Wi-Fi сброшен", state: s(ok), note: ok ? (dism ? "порт освободится после снятия" : "ONT остаётся по адресу") : undefined },
        { key: "x-res", title: "Ресурсы освобождены", state: dism ? s(!!dOff, ok) : s(ok), note: dism ? (dOff ? "порт свободен" : undefined) : ok ? "порт остаётся за адресом" : undefined } ] },
      { key: "wfm", name: "WFM", steps: dism ? [
        { key: "x-wo", title: "Наряд «Демонтаж»", state: s(!!dReq, ok), note: dReq ? hm(dReq.time) : undefined },
        { key: "x-off", title: "Снят инсталлятором", state: s(!!dOff, !!dReq), note: dOff ? hm(dOff.time) : undefined },
        { key: "x-diag", title: dDiag && /Готов к повторной/.test(dDiag.text) ? "Готов к повторной установке" : "Склад и диагностика", state: s(!!dDiag, !!dRecv), note: dDiag ? hm(dDiag.time) : dRecv ? "принят на склад" : undefined } ]
        : [{ key: "x-none", title: "Без выезда — ONT остаётся", state: s(ok) }] },
      { key: "pay", name: "Оплата", steps: [
        { key: "x-final", title: b.outstanding ? `Задолженность ${fmt(b.outstanding)}` : "Без задолженности", state: s(ok), note: ok ? "автоматических штрафов нет" : undefined } ] },
      { key: "billing", name: "Биллинг", steps: [
        { key: "x-charge", title: "Начисления остановлены", state: s(ok) },
        { key: "x-unbind", title: "Продукт отвязан", state: s(termed), note: termed ? "TMF637 terminated · история сохранена" : undefined } ] },
    ];
  }
  const log = all<any>("SELECT * FROM journal WHERE account_id=? AND entry NOT IN ('ALLOCATION') ORDER BY id DESC LIMIT 14", accountId)
    .map((e) => envelopeOf(e, { orderId: o?.id ?? null, customerId: acc.customer_id }));   // at: the real moment (the demo stand)
  // the demo stand (web/stand): who is on the left phone and the service test as the installer sees it (attempts, diagnosis)
  const cust = getCustomer(acc.customer_id);
  const placeName = (p?.place?.[0] as any)?.name ?? (o as any)?.productOrderItem?.[0]?.product?.place?.[0]?.name ?? null;
  const test = t ? { state: t.state, attempts: t.attempts ?? null, max: t.maxAttempts ?? null, title: t.title ?? null, diagnosis: t.diagnosis ?? null, generated: !!t.generated } : null;   // generated — проверку выполнил симулятор
  return { customer: cust?.name ?? null, address: placeName, tariff: p?.name ?? null, self, installer: trk?.installer?.name ?? null, test,
    account: accountId, lanes: lanesOut, disconnected: !!rel,
    running: [crm, oss, wfm, pay, billing].flat().some((x) => x.state === "active" && x.key === "test"), log };
}
