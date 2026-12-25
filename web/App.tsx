import { Fragment, useCallback, useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiError, D, T, auth, authChanged, call, can, canSee, d, dt, get, kzt, kztV, month, newKey, onAuth, post, setSession } from "./api.ts";
import { Emblem, Icon, Wordmark } from "./icons.tsx";
import { MapPage } from "./app/mappage.tsx";
import { download, readSheet, writeXlsx } from "./xlsx.ts";
import { Lines as LightLines } from "./app/dayhero.tsx";

/* ═══════════════════════ routing, data, live updates ═══════════════════════ */

type Route = { page: string; id?: string };
const parseHash = (): Route => {
  const [page, id] = location.hash.replace(/^#\/?/, "").split("/");
  return { page: page || "overview", id: id ? decodeURIComponent(id) : undefined };
};
export const go = (page: string, id?: string) => { location.hash = `#/${page}${id ? `/${encodeURIComponent(id)}` : ""}`; };

function useRoute() {
  const [r, setR] = useState(parseHash);
  useEffect(() => { const on = () => { setR(parseHash()); window.scrollTo(0, 0); }; addEventListener("hashchange", on); return () => removeEventListener("hashchange", on); }, []);
  return r;
}

let bump: () => void = () => {};
/** global "data changed" counter: SSE events + local actions */
function useLive() {
  const [tick, setTick] = useState(0);
  const [online, setOnline] = useState(false);
  useEffect(() => {
    bump = () => setTick((t) => t + 1);
    const es = new EventSource(`${D}/stream`);
    let timer: any;
    es.onopen = () => setOnline(true);
    es.onerror = () => setOnline(false);
    es.onmessage = () => { clearTimeout(timer); timer = setTimeout(() => setTick((t) => t + 1), 250); };
    return () => es.close();
  }, []);
  return { tick, online };
}
export const refresh = () => bump();

function useData<X = any>(path: string | null, deps: any[] = []) {
  const [data, setData] = useState<X | undefined>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    if (!path) return;
    get<X>(path).then((x) => { setData(x); setError(undefined); }, (e) => setError(e.message));
  }, [path]);
  useEffect(load, [load, ...deps]);
  return { data, error, reload: load };
}

/* ═══════════════════════ toast ═══════════════════════ */

let pushToast: (t: { text: string; tone?: "ok" | "err" | "info" }) => void = () => {};
export const toast = (text: string, tone: "ok" | "err" | "info" = "ok") => pushToast({ text, tone });
function Toasts() {
  const [items, setItems] = useState<{ id: number; text: string; tone?: string }[]>([]);
  useEffect(() => { pushToast = (t) => { const id = Date.now() + Math.random(); setItems((x) => [...x, { id, ...t }]); setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 6500); }; }, []);
  return <div className="toasts" role="status" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>)}</div>;
}

/* ═══════════════════════ labels ═══════════════════════ */

export const BILL_STATE: Record<string, [string, string]> = {
  new: ["Новый", ""], onHold: ["Отложен", "warn"], validated: ["Проверен", "info"], sent: ["Выставлен", "info"], partiallyPaid: ["Частично оплачен", "warn"], settled: ["Оплачен", "ok"],
};
const PRODUCT_STATUS: Record<string, [string, string]> = {
  active: ["Активна", "ok"], suspended: ["Ограничена", "bad"], pendingActive: ["Ждёт активации", "info"], terminated: ["Закрыта", ""], created: ["Создана", ""], cancelled: ["Отменена", ""],
};
const OUTCOME: Record<string, [string, string]> = {
  billed: ["Счёт выставлен", "ok"], already_billed: ["Уже выставлен — повтор пропущен", ""], no_charges: ["Нет начислений", ""],
  debited: ["Списано с баланса", "ok"], closed: ["Период закрыт", ""], already_debited: ["Уже списано — повтор пропущен", ""], rejected: ["Отказ: недостаточно средств", "bad"], error: ["Ошибка", "bad"],
};
const JOURNAL: Record<string, [string, string, string]> = {
  BILL_ISSUED: ["Счёт", "info", "bill"], PAYMENT: ["Платёж", "ok", "pay"], ALLOCATION: ["Разнесение", "", "check"], CREDIT_NOTE: ["Кредит-нота", "vio", "edit"],
  ADJUSTMENT: ["Корректировка", "vio", "edit"], TOPUP: ["Пополнение кошелька", "ok", "wallet"], PERIOD_DEBIT: ["Списание за услугу", "warn", "wallet"],
  DEBIT_REJECTED: ["Отказ в списании", "bad", "alert"], PAYMENT_REJECTED: ["Платёж не проведён", "bad", "alert"],
  PAYMENT_REVERSED: ["Сторно платежа", "bad", "pay"], ACTIVATION: ["Активация подтверждена", "ok", "check"], OSS_ERROR: ["Ошибка OSS", "bad", "alert"],
  APPROVAL: ["Согласование", "vio", "users"], PERIOD_CLOSE: ["Период закрыт", "info", "lock"], RECONCILIATION: ["Сверка с банком", "info", "docs"], REFUND: ["Возврат", "vio", "pay"], ACCESS_RESTRICT: ["Доступ ограничен", "bad", "lock"],
  ACCESS_RESTORE: ["Доступ восстановлен", "ok", "unlock"], TARIFF_CHANGE: ["Смена тарифа", "info", "catalog"], TARIFF_CONNECT: ["Подключение тарифа", "info", "catalog"],
  PRICE_VERSION: ["Версия цены", "info", "catalog"], ACCOUNT_OPENED: ["Лицевой счёт открыт", "info", "users"], CLOCK: ["Дата симуляции", "", "clock"],
  ORDER: ["Заказ", "info", "order"], INSTALLER_REWARD: ["Вознаграждение инсталлятору", "vio", "users"], PAYOUT: ["Реестр выплат", "vio", "docs"],
  NOTIFICATION: ["Уведомление", "", "bolt"], PAYMENT_METHOD: ["Способ оплаты", "info", "pay"], AUTOPAY: ["Автоплатёж", "ok", "wallet"],
};
const REASON: Record<string, string> = { overdue: "просрочка оплаты", insufficient_funds: "не хватает на месяц" };

/* ═══════════════════════ small components ═══════════════════════ */

export const plural = (n: number, one: string, few: string, many: string) => { const a = Math.abs(n) % 100, b = a % 10; return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many}`; };
/** StatusBadge (14.12): one soft rectangle for every status of the console — no border, dot or icon; the colour follows the meaning.
 *  The page passes the business tone (ok / warn / bad / info / vio / none); the status word refines it where the reference names a colour
 *  of its own (на складе, у инсталлятора, зарезервирован, на диагностике, отменён / закрыт). Status names are never changed. */
const BADGE_TONE: Record<string, string> = { ok: "done", warn: "wait", bad: "err", info: "work", vio: "stock", muted: "closed", "": "closed" };
const BADGE_WORD: [RegExp, string][] = [[/на склад/i, "stock"], [/у инсталлятор/i, "inst"], [/зарезерв|закреплён за/i, "resv"], [/диагност/i, "diag"], [/отмен[её]н|закрыт|списан/i, "closed"]];
const textOf = (n: ReactNode): string => (typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(textOf).join("") : "");
function StatusBadge({ tone = "", children }: { tone?: string; children: ReactNode }) {
  const word = textOf(children);
  const t = BADGE_WORD.find(([re]) => re.test(word))?.[1] ?? BADGE_TONE[tone] ?? "closed";
  return <span className={`pill badge badge--${t}`}>{children}</span>;
}
const Pill = StatusBadge;
const BillState = ({ b }: { b: any }) => <>{b.overdue ? <Pill tone="bad">Просрочен</Pill> : null} <Pill tone={BILL_STATE[b.state]?.[1]}>{BILL_STATE[b.state]?.[0] ?? b.state}</Pill></>;
const ProdStatus = ({ s }: { s: string }) => <Pill tone={PRODUCT_STATUS[s]?.[1]}>{PRODUCT_STATUS[s]?.[0] ?? s}</Pill>;
// before OSS confirmed any activation the line gives nothing: the staff label of the service, never «Полный доступ» (LS-100006, 13.12)
const Access = ({ a }: { a: any }) => a.service && a.service.network === "none"
  ? <Pill tone={a.service.tone === "muted" ? "" : a.service.tone}><Icon name={a.service.tone === "bad" ? "alert" : "clock"} />{a.service.label}</Pill>
  : a.service && a.service.code === "suspended"
  ? <Pill tone="warn"><Icon name="clock" />{a.service.label}</Pill>
  : a.accessFact && a.accessFact !== a.accessState
  ? <Pill tone="warn"><Icon name="clock" />{a.accessState === "restricted" ? "Минимальный доступ запрошен · ждём OSS" : "Возврат полного доступа · ждём OSS"}</Pill>
  : a.accessState === "restricted"
  ? <span title={REASON[a.accessReason] ?? a.accessReason}><Pill tone="bad"><Icon name="lock" />Минимальный доступ</Pill></span>
  : <Pill tone="ok"><Icon name="unlock" />Полный доступ</Pill>;
const PayType = ({ t }: { t: string }) => <Pill tone={t === "prepaid" ? "vio" : "info"}>{t === "prepaid" ? "Предоплата" : "Постоплата"}</Pill>;
const AccLink = ({ id, name }: { id: string; name?: string }) => <a href={`#/accounts/${id}`} className="mono">{id}{name ? <span className="muted"> · {name}</span> : null}</a>;
const BillLink = ({ id }: { id: string }) => <a href={`#/bills/${id}`} className="mono">{id}</a>;
const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
const Tw = ({ children }: { children: ReactNode }) => <div className="tw">{children}</div>;

function Kpi({ label, value, sub, tone, icon }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string; icon?: string }) {
  return <div className={`card kpi ${tone ?? ""}`}><div className="l">{icon && <Icon name={icon} />}{label}</div><div className="v">{value}</div>{sub && <div className="s">{sub}</div>}</div>;
}

/** TM Forum names stay out of the user-facing headings (14.12): «Пополнение баланса · TMF654» → «Пополнение баланса» */
function splitTmf(text: string): [string, string] {
  const tech: string[] = [], plain: string[] = [];
  for (const part of text.split(" · ")) {
    if (!/^TMF\d{3}/.test(part)) { plain.push(part); continue; }
    const [t, ...rest] = part.split(" — ");   // «TMF672 PermissionSet — сервер проверяет…»: the words after the dash are for people
    tech.push(t);
    if (rest.length) plain.push(rest.join(" — "));
  }
  const p = plain.join(" · ");
  return [tech.length ? p.charAt(0).toUpperCase() + p.slice(1) : p, tech.join(" · ")];
}
function Top({ title, sub, back, children }: { title: ReactNode; sub?: ReactNode; back?: [string, string]; children?: ReactNode }) {
  return (
    <div className="top">
      <div className="top__t">
        {back && <a className="back" href={back[0]}><Icon name="back" />{back[1]}</a>}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      <div className="grow" />
      <div className="row">{children}</div>
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  // in <body>: a page container with a transform (the page entrance animation) would otherwise hold the fixed overlay and push the window out of view
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal card" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__h"><h3>{splitTmf(title)[0] || title}</h3><button className="icon-btn" onClick={onClose} aria-label="Закрыть"><Icon name="close" /></button></div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span className="field__l">{label}</span>{children}{hint && <span className="field__h">{hint}</span>}</label>;
}

/** form with an idempotency key that lives as long as the form: a double submit is safe */
function useAction() {
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const run = async <X,>(fn: (key: string) => Promise<X>): Promise<X | undefined> => {
    setBusy(true); setErr(undefined);
    try {
      const r = await fn(key);
      if ((r as any)?.__replayed) toast("Повторная отправка: операция уже была проведена, деньги не списаны и не зачислены второй раз (ключ идемпотентности)", "info");
      refresh();
      return r;
    } catch (e: any) { setErr(e instanceof ApiError ? e.message : String(e.message ?? e)); }
    finally { setBusy(false); }
  };
  return { key, busy, err, run, fail: (m: string) => setErr(m), reset: () => { setKey(newKey()); setErr(undefined); } };
}
const FormError = ({ err }: { err?: string }) => (err ? <div className="form-err" role="alert"><Icon name="alert" />{err}</div> : null);

function useAccounts(type?: string) {
  const { data } = useData<any[]>(`${D}/accounts${type ? `?type=${type}` : ""}`);
  return data ?? [];
}

/* ═══════════════════════ forms ═══════════════════════ */

function PayModal({ accountId, billId, onClose }: { accountId?: string; billId?: string; onClose: () => void }) {
  const accounts = useAccounts("postpaid");
  const [acc, setAcc] = useState(accountId ?? "");
  const [amount, setAmount] = useState("");
  const [bill, setBill] = useState(billId ?? "");
  const [desc, setDesc] = useState("Тестовый платёж");
  const { data: a360 } = useData<any>(acc ? `${D}/accounts/${acc}` : null, [acc]);
  const open = (a360?.bills ?? []).filter((b: any) => b.outstanding > 0);
  const chosen = open.find((b: any) => b.id === bill);
  useEffect(() => { if (!amount && chosen) setAmount(String(chosen.outstanding / 100)); }, [chosen?.id]);
  const act = useAction();
  const [done, setDone] = useState<any>();
  const submit = async (e: any) => {
    e.preventDefault();
    const value = Number(String(amount).replace(",", ".").replace(/\s/g, ""));
    const r = await act.run((key) => post(`${T.payment}/payment`, {
      account: { id: acc, "@referredType": "BillingAccount" }, totalAmount: { unit: "KZT", value },
      paymentMethod: { id: "PM-TEST", name: "Тестовый платёж (режим симуляции)", "@referredType": "PaymentMethod" }, description: desc,
      ...(bill ? { paymentItem: [{ item: { id: bill, "@referredType": "CustomerBill" } }] } : {}),
    }, key));
    if (r && r.status === "rejected") { act.reset(); act.fail(`${r.description} (платёж ${r.id} зарегистрирован со статусом rejected, деньги не проведены)`); return; }
    if (r) setDone(r);
  };
  return (
    <Modal title="Регистрация тестового платежа · TMF676" onClose={onClose}>
      {done ? (
        <div className="stack">
          <div className="ok-box"><Icon name="check" />Платёж <b className="mono">{done.id}</b> на {kztV(done.totalAmount.value)} проведён</div>
          {done.paymentItem?.length ? <div className="small">Разнесён: {done.paymentItem.map((i: any) => <span key={i.id}><BillLink id={i.item.id} /> — {kztV(i.amount.value)}; </span>)}</div> : <div className="small muted">Открытых счетов нет — сумма зачтена как аванс.</div>}
          <div className="row"><button className="btn" onClick={() => { setDone(undefined); act.reset(); setAmount(""); }}>Ещё платёж</button><button className="btn pri" onClick={onClose}>Готово</button></div>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="Лицевой счёт (постоплата)">
            <select value={acc} onChange={(e) => { setAcc(e.target.value); setBill(""); setAmount(""); }} required disabled={!!accountId}>
              <option value="">— выберите —</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.customer.name} · к оплате {kzt(a.balances.outstanding)}</option>)}
            </select>
          </Field>
          <Field label="Счёт" hint="Без выбора — разнесение по старшинству (сначала просроченные)">
            <select value={bill} onChange={(e) => { setBill(e.target.value); setAmount(""); }}>
              <option value="">Автоматически (FIFO)</option>
              {open.map((b: any) => <option key={b.id} value={b.id}>{b.id} · остаток {kzt(b.outstanding)}{b.overdue ? " · просрочен" : ""}</option>)}
            </select>
          </Field>
          <Field label="Сумма, ₸" hint={a360 ? `Задолженность по счёту: ${kzt(a360.balances.outstanding)}, просрочено ${kzt(a360.balances.overdue)}` : undefined}>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="2000" required />
          </Field>
          <Field label="Назначение"><input value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
          <div className="small muted">Ключ идемпотентности: <span className="mono">{act.key.slice(0, 8)}…</span> — повторная отправка формы не проведёт платёж второй раз.</div>
          <FormError err={act.err} />
          <div className="row"><button className="btn pri" disabled={act.busy || !acc}><Icon name="pay" />Провести платёж</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
        </form>
      )}
    </Modal>
  );
}

function TopupModal({ accountId, onClose }: { accountId?: string; onClose: () => void }) {
  const accounts = useAccounts("prepaid");
  const [acc, setAcc] = useState(accountId ?? "");
  const [amount, setAmount] = useState("");
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const value = Number(String(amount).replace(",", ".").replace(/\s/g, ""));
    const r = await act.run((key) => post(`${T.prepay}/topupBalance`, {
      amount: { amount: value, units: "KZT" }, usageType: "monetary", bucket: { id: `BKT-${acc}` }, partyAccount: { id: acc }, description: "Пополнение (тестовый платёж)",
    }, key));
    if (r) { toast(`Пополнение ${r.id}: +${kztV(r.amount.amount)} на ${acc}`); onClose(); }
  };
  const cur = accounts.find((a) => a.id === acc);
  return (
    <Modal title="Пополнение предоплатного баланса · TMF654" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Лицевой счёт (предоплата)">
          <select value={acc} onChange={(e) => setAcc(e.target.value)} required disabled={!!accountId}>
            <option value="">— выберите —</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.customer.name} · баланс {kzt(a.balances.wallet)}</option>)}
          </select>
        </Field>
        {cur && <div className="small">Баланс {kzt(cur.balances.wallet)}, доступно {kzt(cur.balances.available)}. {cur.accessState === "restricted" && <b className="bad-t">Минимальный доступ — как только баланса хватит на месяц, абонплата спишется, полный доступ вернётся, расчётный день станет датой пополнения.</b>}</div>}
        <Field label="Сумма, ₸"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="7500" required /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy || !acc}><Icon name="wallet" />Пополнить</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function NewAccountModal({ onClose }: { onClose: () => void }) {
  const { data: tariffs } = useData<any[]>(`${D}/tariffs`);
  const { data: clk } = useData<any>(`${D}/clock`);
  const [f, setF] = useState({ kind: "individual", name: "", iin: "", phone: "", email: "", paymentType: "postpaid", offeringId: "", startDate: "" });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(`${D}/accounts`, { customer: { kind: f.kind, name: f.name, iin: f.iin || undefined, phone: f.phone || undefined, email: f.email || undefined }, paymentType: f.paymentType, offeringId: f.offeringId || undefined, startDate: f.startDate || clk?.today, techOrderId: (f as any).techOrderId || undefined }, key));
    if (r) { toast(`Открыт лицевой счёт ${r.id}`); onClose(); go("accounts", r.id); }
  };
  return (
    <Modal title="Новый лицевой счёт" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="grid g2">
          <Field label="Клиент"><select value={f.kind} onChange={set("kind")}><option value="individual">Физическое лицо</option><option value="organization">Юридическое лицо</option></select></Field>
          <Field label={f.kind === "organization" ? "ИИН/БИН (12 цифр)" : "ИИН (12 цифр)"}><input value={f.iin} onChange={set("iin")} inputMode="numeric" pattern="\d{12}" placeholder="необязательно" /></Field>
        </div>
        <Field label={f.kind === "organization" ? "Наименование" : "ФИО"}><input value={f.name} onChange={set("name")} required minLength={2} /></Field>
        <div className="grid g2">
          <Field label="Телефон"><input value={f.phone} onChange={set("phone")} placeholder="+7 7__ ___ __ __" /></Field>
          <Field label="Email"><input type="email" value={f.email} onChange={set("email")} /></Field>
        </div>
        <div className="grid g2">
          <Field label="Тип расчётов"><select value={f.paymentType} onChange={set("paymentType")}><option value="postpaid">Постоплата — счёт за закрытый месяц</option><option value="prepaid">Предоплата — списание с баланса</option></select></Field>
          <Field label="Тариф"><select value={f.offeringId} onChange={set("offeringId")}><option value="">— без тарифа —</option>{(tariffs ?? []).filter((t) => t.isSellable).map((t) => <option key={t.id} value={t.id}>{t.name} · {kzt(t.versions.find((v: any) => v.current)?.amountMinor)}/мес{t.oneTime?.length ? " + подключение" : ""}{t.discounts?.length ? " · акция" : ""}</option>)}</select></Field>
        </div>
        {f.offeringId && <div className="grid g2">
          <Field label="Плановая дата подключения" hint="Начисление — с даты активации, подтверждённой OSS (TMFS005)"><input type="date" value={f.startDate || clk?.today || ""} onChange={set("startDate")} /></Field>
          <Field label="Заказ в техучёте DALACOM" hint="Необязательно: ORD-… — команды OSS пойдут по этой линии"><input value={(f as any).techOrderId ?? ""} onChange={set("techOrderId")} placeholder="ORD-1001" /></Field>
        </div>}
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}><Icon name="plus" />Открыть счёт</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function ConnectModal({ accountId, onClose }: { accountId?: string; onClose: () => void }) {
  const accounts = useAccounts();
  const { data: tariffs } = useData<any[]>(`${D}/tariffs`);
  const { data: clk } = useData<any>(`${D}/clock`);
  const [acc, setAcc] = useState(accountId ?? "");
  const [off, setOff] = useState("");
  const [date, setDate] = useState("");
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(`${D}/accounts/${acc}/products`, { offeringId: off, startDate: date || clk?.today }, key));
    if (r) { toast(`Подключена подписка ${r.id}`); onClose(); }
  };
  return (
    <Modal title="Подключение тарифа" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Лицевой счёт"><select value={acc} onChange={(e) => setAcc(e.target.value)} required disabled={!!accountId}><option value="">— выберите —</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.id} · {a.customer.name}</option>)}</select></Field>
        <Field label="Тариф"><select value={off} onChange={(e) => setOff(e.target.value)} required><option value="">— выберите —</option>{(tariffs ?? []).map((t) => <option key={t.id} value={t.id} disabled={!t.isSellable}>{t.name}{t.isSellable ? "" : " (не продаётся)"}</option>)}</select></Field>
        <Field label="Дата начала" hint="Первый месяц — пропорционально дням"><input type="date" value={date || clk?.today || ""} onChange={(e) => setDate(e.target.value)} /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>Подключить</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function TariffChangeModal({ product, onClose }: { product: any; onClose: () => void }) {
  const { data: tariffs } = useData<any[]>(`${D}/tariffs`);
  const { data: clk } = useData<any>(`${D}/clock`);
  const [off, setOff] = useState("");
  const minDate = product.lastCharged ? addDay(product.lastCharged) : undefined;
  const [date, setDate] = useState("");
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(`${D}/products/${product.id}/tariff-change`, { offeringId: off, effectiveDate: date }, key));
    if (r) { toast(`Тариф меняется с ${d(date)}: новая подписка ${r.id}`); onClose(); }
  };
  return (
    <Modal title={`Смена тарифа · ${product.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="small muted">Текущая подписка {product.id} с {d(product.startDate)}. {product.lastCharged ? `Уже начислено по ${d(product.lastCharged)} — смена возможна с ${d(minDate)}.` : "Начислений ещё нет."}</div>
        <Field label="Новый тариф"><select value={off} onChange={(e) => setOff(e.target.value)} required><option value="">— выберите —</option>{(tariffs ?? []).filter((t) => t.isSellable && t.id !== product.productOffering?.id).map((t) => <option key={t.id} value={t.id}>{t.name} · {kzt(t.versions.find((v: any) => v.current)?.amountMinor)}/мес</option>)}</select></Field>
        <Field label="Дата вступления в силу" hint="Месяц делится по дням между старым и новым тарифом"><input type="date" value={date} min={minDate} onChange={(e) => setDate(e.target.value)} required placeholder={clk?.today} /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>Сменить тариф</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}
const addDay = (s: string) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

/** a new internet plan (TMF620, D1): one offering with one speed and the list of contract terms the subscriber may pick, one monthly price */
function NewPlanModal({ onClose }: { onClose: () => void }) {
  const { data: opt } = useData<any>(`${D}/tariffs/plan-options`);
  const { data: clk } = useData<any>(`${D}/clock`);
  const [f, setF] = useState({ code: "", name: "", price: "", from: "", description: "" });
  const [terms, setTerms] = useState<Record<number, boolean>>({ 0: true, 12: true, 24: true, 36: true });
  const [speed, setSpeed] = useState("");
  const act = useAction();
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  const gross = Math.round(Number(f.price.replace(/\s/g, "").replace(",", ".")) * 100);
  const net = (() => { if (!(gross > 0)) return null; let n = Math.round(gross / 1.16); while (n + Math.round(n * 0.16) > gross) n--; return n; })();
  const chosen = Object.entries(terms).filter(([, on]) => on).map(([m]) => Number(m));
  const submit = async (e: any) => {
    e.preventDefault();
    if (!chosen.length) return act.fail("Выберите хотя бы один срок договора");
    if (!speed) return act.fail("Укажите скорость тарифа");
    const r = await act.run((key) => post(`${D}/tariffs`, { code: f.code.trim(), name: f.name.trim(), priceWithVat: f.price, validFrom: f.from || undefined, description: f.description.trim() || undefined,
      speed: Number(speed), terms: chosen.map((months) => ({ months })) }, key));
    if (r) { toast(`Черновик тарифа «${r.name}» создан: ${r.speed} Мбит/с, ${kzt(r.priceWithVatMinor)} в месяц с ${d(r.validFrom)}. В продаже — после согласования: финансы, техника, юрист → тестовая продажа → руководитель`); onClose(); }
  };
  return (
    <Modal title="Новый тариф" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="small muted">Интернет GPON (TMF620): одно предложение — одна скорость; абонент выбирает срок договора из отмеченных, срок фиксирует цену. Цена вводится с НДС 16 %, в каталоге хранится без НДС. Скорость — из профилей, которые уже есть в сети. Тариф создаётся черновиком: в продажу он попадает после согласования (финансы, техника, юрист → тестовая продажа → руководитель коммерческого блока).</div>
        <div className="grid g2">
          <Field label="Название" hint="как увидит абонент"><input value={f.name} onChange={set("name")} maxLength={60} required placeholder="Например, Dalacom 300" /></Field>
          <Field label="Код тарифа" hint={f.code ? <>предложение <span className="mono">PO-DAL{f.code.toUpperCase()}</span></> : "латиница и цифры, 2–10 знаков"}><input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10) })} required pattern="[A-Z0-9]{2,10}" placeholder="300" /></Field>
          <Field label="Абонплата в месяц с НДС, ₸" hint={net != null ? `без НДС ${kzt(net)} · НДС ${kzt(gross - net)}` : undefined}><input inputMode="decimal" value={f.price} onChange={set("price")} required placeholder="0,00" /></Field>
          <Field label="Начало продаж" hint="пусто — сегодня"><input type="date" value={f.from} min={clk?.today} onChange={set("from")} /></Field>
        </div>
        <fieldset className="nplan">
          <legend>Скорость и сроки договора</legend>
          <div className="nplan__r on"><span className="nplan__c">Скорость</span>
            <select value={speed} required aria-label="Скорость" onChange={(e) => setSpeed(e.target.value)}>
              <option value="">скорость…</option>{(opt?.profiles ?? []).map((p: any) => <option key={p.id} value={p.speed}>{p.speed} Мбит/с · {p.id}</option>)}</select></div>
          {(opt?.terms ?? []).map((t: any) => <div key={t.months} className={`nplan__r ${terms[t.months] ? "on" : ""}`}>
              <label className="nplan__c"><input type="checkbox" checked={!!terms[t.months]} onChange={(e) => setTerms({ ...terms, [t.months]: e.target.checked })} />{t.label}</label></div>)}
        </fieldset>
        <Field label="Описание" hint="необязательно; пусто — «Интернет GPON N Мбит/с; роутер Wi-Fi (ONT) в комплекте»"><input value={f.description} onChange={set("description")} maxLength={300} /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>{act.busy ? "Сохраняем…" : "Создать черновик"}</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function PriceModal({ tariff, onClose }: { tariff: any; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const [from, setFrom] = useState("");
  const act = useAction();
  const last = tariff.versions[tariff.versions.length - 1];
  // E3: a staff member changing the price of a tariff on sale sends it for approval (finance → head); F1: running subscribers keep theirs
  const routed = !!auth.user && /^(launched|active)$/i.test(tariff.lifecycleStatus ?? "");
  const tomorrow = addDay(new Date().toISOString().slice(0, 10));
  const submit = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(`${D}/tariffs/${tariff.id}/prices`, { amount: Number(amount.replace(",", ".")), validFrom: from }, key));
    if (r) { toast(r.approvalStatus ? `«${tariff.name}»: новая цена v${r.version} с ${d(from)} отправлена на согласование — финансы, затем руководитель` : `«${tariff.name}»: версия цены ${r.version} с ${d(from)}${r.bundles?.length ? ` · пакеты пересчитаны: ${r.bundles.length}` : ""}`); onClose(); }
  };
  return (
    <Modal title={`Новая цена · ${tariff.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="small muted">Действует версия {last?.version}: {kzt(last?.netMinor)} без НДС = {kzt(last?.amountMinor)} к оплате с {d(last?.from)}. Выставленные счета не меняются — в начислениях сохранена версия цены.</div>
        {routed && <div className="hint small" role="note"><b>Новая цена — для новых подключений.</b> Действующие абоненты остаются на своей цене (решение F1). Цена вступит в силу после согласования: финансы, затем руководитель коммерческого блока; вы как автор её не согласуете.</div>}
        <div className="grid g2">
          <Field label="Цена в месяц без НДС, ₸ (НДС 16 % сверху)"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
          <Field label="Действует с"><input type="date" value={from} min={[last ? addDay(last.from) : "", routed ? tomorrow : ""].sort().at(-1) || undefined} onChange={(e) => setFrom(e.target.value)} required /></Field>
        </div>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>{routed ? "Отправить на согласование" : "Сохранить версию"}</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

/* ═══════════════════════ billing run ═══════════════════════ */

function RunResults({ r }: { r: any }) {
  return (
    <div className="stack">
      <div className="small">Цикл <span className="mono">{r.id}</span> · бизнес-дата {d(r.simDate)} · постоплата — месяцы, закончившиеся к этой дате, предоплата за <b>{month(r.prepaidPeriod)}</b></div>
      <Tw><table><thead><tr><th>Лицевой счёт</th><th>Тип</th><th>Период</th><th>Результат</th><th className="n">Сумма</th><th>Документ / причина</th></tr></thead>
        <tbody>{r.results.map((x: any, i: number) => (
          <tr key={i}><td><AccLink id={x.accountId} /></td><td><PayType t={x.type} /></td><td>{month(x.period)}</td><td><Pill tone={OUTCOME[x.outcome]?.[1]}>{OUTCOME[x.outcome]?.[0] ?? x.outcome}</Pill></td>
            <td className="n">{x.amountMinor != null ? kzt(x.amountMinor) : "—"}</td><td className="small">{x.billId ? <BillLink id={x.billId} /> : x.walletOpId ? <span className="mono">{x.walletOpId}</span> : null} {x.reason && <span className="muted">{x.reason}</span>}</td></tr>))}</tbody></table></Tw>
    </div>
  );
}

function RunPanel({ accountId }: { accountId?: string }) {
  const { data: pv } = useData<any>(`${D}/billing-runs/preview`);
  const act = useAction();
  const [res, setRes] = useState<any>();
  const runIt = async () => {
    const r = await act.run((key) => post(`${D}/billing-runs`, accountId ? { accountId } : {}, key));
    if (r) { setRes(r); act.reset(); toast(`Расчётный цикл: выставлено ${r.summary.billed} счетов на ${kzt(r.summary.billedMinor)}, списано ${r.summary.debited} на ${kzt(r.summary.debitedMinor)}, отказов ${r.summary.rejected}`, r.summary.rejected ? "info" : "ok"); }
  };
  return (
    <div className="card">
      <h3><Icon name="play" />Расчётный цикл{accountId ? ` · ${accountId}` : ""}</h3>
      {pv && <p className="small muted">Бизнес-дата {d(pv.today)}. Постоплата: счета за расчётные месяцы, закончившиеся к бизнес-дате (месяц идёт от дня подключения, счёт на следующий день, срок 9 дней). Предоплата: списание абонплаты за текущий период <b>{month(pv.prepaidPeriod)}</b> с баланса. Повторный запуск безопасен: второй счёт и второе списание не создаются.</p>}
      <FormError err={act.err} />
      <div className="row"><button className="btn pri" disabled={act.busy} onClick={runIt}><Icon name="play" />Запустить цикл{accountId ? " по счёту" : " по всем счетам"}</button></div>
      {res && <div style={{ marginTop: 14 }}><RunResults r={res} /></div>}
    </div>
  );
}

/* ═══════════════════════ 1. Обзор ═══════════════════════ */

function JournalList({ rows, showAccount = true }: { rows: any[]; showAccount?: boolean }) {
  if (!rows?.length) return <Empty>Событий пока нет</Empty>;
  return (
    <ul className="feed">
      {rows.map((j) => {
        const [label, tone, icon] = JOURNAL[j.entry] ?? [j.entry, "", "dash"];
        return (
          <li key={j.id} className={`feed__i t-${tone}`}>
            <span className="feed__ic"><Icon name={icon} /></span>
            <div className="feed__b">
              <div className="feed__h"><b>{label}</b>{j.book === "WALLET" && j.amount_minor ? <span className={j.amount_minor > 0 ? "ok-t" : "warn-t"}>{j.amount_minor > 0 ? "+" : ""}{kzt(j.amount_minor)}</span> : null}{showAccount && j.account_id && <AccLink id={j.account_id} />}<span className="muted small">{dt(j.sim_time)}</span></div>
              <div className="small" title={j.text}>{j.text}</div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ═══════════════════════ 1. Дашборд руководителя ═══════════════════════
 * The business on one screen: money (revenue, received, collection), the subscriber base, receivables, tariffs,
 * and — for roles that see them — the network and equipment (OSS / УТО module). Headline KPIs compare the last
 * closed month with the one before; the running month is shown in the charts, marked as incomplete.
 * Chart colours: brand purple начислено, gold получено — validated with the dataviz checker (see SER). */
const SER = { revenue: "#6C44D9", received: "#C08E2A" };   // validated (dataviz validate_palette.js, light): CVD ΔE 10.1, normal 20.7; gold < 3:1 → every bar is direct-labelled
const MON = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const monShort = (p: string) => MON[Number(p.slice(5)) - 1];
const monIns = (p?: string | null) => (p ? ["январём", "февралём", "мартом", "апрелем", "маем", "июнем", "июлем", "августом", "сентябрём", "октябрём", "ноябрём", "декабрём"][Number(p.slice(5)) - 1] : "");
const monGen = (p?: string | null) => (p ? ["январю", "февралю", "марту", "апрелю", "маю", "июню", "июлю", "августу", "сентябрю", "октябрю", "ноябрю", "декабрю"][Number(p.slice(5)) - 1] : "");
/** compact tenge for axes and labels: 79,8 тыс ₸ / 1,2 млн ₸ */
const kztShort = (minor: number) => {
  const v = minor / 100;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1).replace(".", ",")} млн ₸`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1).replace(".", ",")} тыс ₸`;
  return `${Math.round(v)} ₸`;
};
const pct = (x?: number | null) => (x == null ? "—" : `${Math.round(x * 100)} %`);

function Delta({ now, prev, kind = "rel", good = "up", vs }: { now: number | null; prev: number | null; kind?: "rel" | "pp" | "abs"; good?: "up" | "down"; vs?: string | null }) {
  if (now == null || prev == null || (kind === "rel" && !prev)) return <span className="dl dl--na">нет данных для сравнения</span>;
  const diff = kind === "rel" ? (now - prev) / Math.abs(prev) : now - prev;
  const flat = Math.abs(diff) < 0.005;
  const up = diff > 0;
  const tone = flat ? "dl--flat" : (up === (good === "up") ? "dl--good" : "dl--bad");
  const txt = kind === "rel" ? `${Math.abs(Math.round(diff * 100))} %` : kind === "pp" ? `${Math.abs(Math.round(diff * 100))} п.п.` : `${Math.abs(diff)}`;
  return <span className={`dl ${tone}`}><b aria-hidden="true">{flat ? "→" : up ? "▲" : "▼"}</b>{flat ? "без изменений" : `${up ? "+" : "−"}${txt}`}<span className="dl__vs"> к {monGen(vs)}</span></span>;
}

/** grouped bars: начислено vs получено by month — the mockup of the manager. Direct labels over the bars (the gold series is under 3:1 on white,
 *  so every bar carries its value), one axis, a recessive grid. A tap or Enter on a month selects it in the picker; hover/focus — the tooltip. */
/** true while the screen is narrower than the query (phone); follows rotation and resizing */
function useNarrow(q = "(max-width: 640px)") {
  const [on, setOn] = useState(() => typeof matchMedia !== "undefined" && matchMedia(q).matches);
  useEffect(() => { const mq = matchMedia(q); const f = () => setOn(mq.matches); f(); mq.addEventListener("change", f); return () => mq.removeEventListener("change", f); }, [q]);
  return on;
}

function MoneyChart({ months, sel, onPick }: { months: any[]; sel?: string; onPick?: (p: string) => void }) {
  const [hi, setHi] = useState<number | null>(null);
  // on a phone the picture is drawn narrower, so that its labels stay readable instead of shrinking with a 720-wide drawing
  const narrow = useNarrow();
  const W = narrow ? 380 : 720, H = narrow ? 260 : 300, L = narrow ? 64 : 78, R = 8, T = 26, B = 34;
  const max = Math.max(1, ...months.flatMap((m) => [m.revenue, m.received]));
  const step = niceStep(max / 100 / 4) * 100;
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const gw = (W - L - R) / months.length, bw = Math.min(58, gw * 0.34);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const m = hi == null ? null : months[hi];
  const tg = (minor: number) => `${Math.round(minor / 100).toLocaleString("ru-RU").replace(/\s/g, " ")} ₸`;
  const partial = months.find((x) => x.partial);
  return (
    <div className="chart dz-chart">
      <div className="chart__plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Начислено и получено по месяцам" onMouseLeave={() => setHi(null)}>
          {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="gl" /><text x={L - 10} y={y(t) + 4} className="ax" textAnchor="end">{tg(t)}</text></g>)}
          {months.map((mo, i) => {
            const cx = L + gw * i + gw / 2;
            const bar = (v: number, x: number, cls: string, k: number) => v > 0 && <>
              <path d={roundTop(x, y(v), bw, y(0) - y(v), 4)} className={`dz-bar ${cls}`} style={{ animationDelay: `${i * 70 + k * 40}ms` }} />
              <text x={x + bw / 2} y={y(v) - 8} className="dz-val" textAnchor="middle" style={{ animationDelay: `${i * 70 + k * 40 + 260}ms` }}>{tg(v)}</text></>;
            return (
              <g key={mo.period} className={`dz-g ${sel === mo.period ? "is-sel" : ""} ${mo.partial ? "is-part" : ""}`} tabIndex={onPick ? 0 : undefined} role={onPick ? "button" : undefined}
                aria-label={`${month(mo.period)}: начислено ${kzt(mo.revenue)}, получено ${kzt(mo.received)}`} aria-pressed={onPick ? sel === mo.period : undefined}
                onMouseEnter={() => setHi(i)} onFocus={() => setHi(i)} onBlur={() => setHi(null)} onClick={() => onPick?.(mo.period)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick?.(mo.period); } }}>
                <rect x={L + gw * i + 4} y={T - 18} width={gw - 8} height={H - T - B + 18} rx={10} className="dz-band" />
                {bar(mo.revenue, cx - bw - 1, "dz-bar--rev", 0)}
                {bar(mo.received, cx + 1, "dz-bar--rec", 1)}
                <text x={cx} y={H - 10} className="ax dz-mon" textAnchor="middle">{monShort(mo.period)}</text>
              </g>
            );
          })}
          <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="bl" />
        </svg>
        {m && <div className="tip" style={{ left: `${((L + gw * hi! + gw / 2) / W) * 100}%` }}>
          <b>{month(m.period)}{m.partial ? " · месяц идёт" : ""}</b>
          <div><i style={{ background: SER.revenue }} />Начислено <span>{kzt(m.revenue)}</span></div>
          <div><i style={{ background: SER.received }} />Получено <span>{kzt(m.received)}</span></div>
          <div className="tip__m">Собрано из начисленного <span>{pct(m.collectionRate)}</span></div>
          {m.open > 0 && <div className="tip__m">Не оплачено по счетам <span>{kzt(m.open)}</span></div>}
        </div>}
      </div>
      <div className="dz-legend">
        <span><i className="dz-sw dz-sw--rev" />Начислено</span><span><i className="dz-sw dz-sw--rec" />Получено</span>
        {partial && <em>{month(partial.period).split(" ")[0].replace(/^./, (c) => c.toUpperCase())} — неполный месяц</em>}
      </div>
    </div>
  );
}
const niceStep = (raw: number) => { const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1))); const n = raw / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; };
const roundTop = (x: number, y: number, w: number, h: number, r: number) => { const rr = Math.min(r, h, w / 2); return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`; };

/** horizontal bars with direct value labels; one series, one colour (or a sequential ramp for an ordinal scale) */
function HBars({ rows, color, fmt = kzt }: { rows: { label: string; value: number; sub?: string; color?: string }[]; color?: string; fmt?: (v: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="hb">
      {rows.map((r) => (
        <div className="hb__r" key={r.label} title={`${r.label}: ${fmt(r.value)}${r.sub ? ` · ${r.sub}` : ""}`}>
          <span className="hb__l">{r.label}{r.sub && <span className="muted small"> · {r.sub}</span>}</span>
          <span className="hb__t"><i style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? color }} /></span>
          <b className="hb__v">{fmt(r.value)}</b>
        </div>
      ))}
    </div>
  );
}

/** network and equipment from the OSS module (same session as its pages); only for roles that see those sections.
 *  15.12 (макет пользователя): четыре показателя; техучёт не ответил — последние полученные данные с плашкой «могут быть устаревшими» и «Повторить» */
const OSS_CACHE = "dl-oss-snapshot";
function OssBlock() {
  const show = !!auth.user?.oss && (canSee("techWork") || canSee("techNetwork") || canSee("techEquipment"));   // signed-in employees with a tech-accounting login
  const [snap, setSnap] = useState<any>(() => { try { return JSON.parse(localStorage.getItem(OSS_CACHE) ?? "null"); } catch { return null; } });
  const [state, setState] = useState<"wait" | "ok" | "down">("wait");
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!show) return;
    let off = false;
    setState("wait");
    (async () => {
      try {
        // the one shared sign-in of this login (the tech pages frame uses it too): two parallel sign-ins replace each other's session
        const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000));
        if (await Promise.race([ossSignIn(), timeout]) !== "ok") throw new Error("oss");
        const r = await Promise.race([fetch("/api/snapshot"), timeout]);
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        if (!off) { setSnap(j); setState("ok"); try { localStorage.setItem(OSS_CACHE, JSON.stringify({ orders: j.orders, boxes: j.boxes, terminals: j.terminals, oss_counts: j.oss_counts })); } catch { /* full */ } }
      } catch { if (!off) setState("down"); }
    })();
    return () => { off = true; };
  }, [show, n]);
  if (!show) return null;
  const head = <div className="hm3__h"><h3>Сеть и оборудование</h3><span className="grow" />{techRole() === "noc" || techRole() === "admin" ? <a className="hm2__lnk" href="#/oss-main">Диспетчерская<Icon name="arrow" /></a> : techRole() === "viewer" ? <a className="hm2__lnk" href="#/oss-overview">Обзор сети<Icon name="arrow" /></a> : null}</div>;
  const warn = state === "down" && <div className="hm3__warn" role="status"><Icon name="alert" /><span>{snap ? "OSS не отвечает. Данные сети могут быть устаревшими." : "OSS не отвечает — данных сети пока нет."}</span><button className="hm3__retry" onClick={() => setN(n + 1)}><Icon name="reset" />Повторить</button></div>;
  if (!snap) return <div className="card hm3">{head}{warn || <div className="hm3__grid hm3__grid--sk" aria-label="Загружаем данные техучёта">{[0, 1, 2, 3].map((i) => <div key={i}><i /><b /><i /></div>)}</div>}</div>;
  const orders = snap.orders ?? [];
  const attention = orders.filter((o: any) => o.work?.queue === "attention").length;
  const ports = (snap.boxes ?? []).flatMap((b: any) => b.ports ?? []);
  const lit = ports.filter((p: any) => ["occupied", "reserved", "free"].includes(p.state)).length;   // lit ports (not_lit: not spliced yet)
  const busy = ports.filter((p: any) => p.state === "occupied" || p.state === "reserved").length;
  const pct = lit ? Math.round((busy / lit) * 100) : 0;
  const terms = snap.terminals ?? [];
  const tc = (st: string) => terms.filter((t: any) => t.status === st).length;
  const stock = tc("in_stock"), withInst = tc("issued"), installed = tc("installed"), other = terms.length - stock - withInst - installed;
  const faults = snap.oss_counts?.faults_open ?? 0, restricted = snap.oss_counts?.restricted ?? snap.oss_counts?.limited ?? null;
  return (
    <div className="card hm3">
      {head}{warn}
      <div className="hm3__grid">
        {canSee("techWork") && <a className="hm3__i" href="#/oss-orders"><span className="hm3__k">Подключения в работе</span><b className="hm3__v">{orders.filter((o: any) => o.work?.queue !== "done").length}</b>
          {attention ? <em className="hm3__s hm3__s--warn">{plural(attention, "требует внимания", "требуют внимания", "требуют внимания")}</em> : <em className="hm3__s hm3__s--ok">без проблем</em>}</a>}
        {canSee("techNetwork") && <a className="hm3__i" href={techRole() === "engineer" ? "#/oss-network" : "#/oss-faults"}><span className="hm3__k">Открытые аварии</span>
          <b className={`hm3__v ${faults ? "hm3__v--bad" : ""}`}>{faults ? <span className="hm3__alert"><Icon name="alert" /></span> : null}{faults}</b>
          <em className="hm3__s">{restricted != null ? (restricted ? `${plural(restricted, "абонент", "абонента", "абонентов")} с ограничением` : "абонентов с ограничением нет") : faults ? "есть затронутые линии" : "аварий нет"}</em></a>}
        {canSee("techNetwork") && <a className="hm3__i" href="#/oss-network"><span className="hm3__k">Порты ОРК</span><b className="hm3__v">{lit ? `${pct} %` : "—"}</b>
          <span className="hm3__bar"><i style={{ width: `${pct}%` }} /></span><em className="hm3__s">Занято {busy} из {lit}<br />Свободно {lit - busy}</em></a>}
        {canSee("techEquipment") && <a className="hm3__i" href="#/uto"><span className="hm3__k">Оборудование</span><b className="hm3__v">{terms.length}</b>
          <dl className="hm3__dl"><dt>На складе</dt><dd>{stock}</dd><dt>У абонентов</dt><dd>{installed}</dd><dt>У инсталляторов</dt><dd>{withInst}</dd>{other > 0 && <><dt>Прочее</dt><dd>{other}</dd></>}</dl></a>}
      </div>
    </div>
  );
}

/** a money figure that counts to its value: once on load, then from the old value to the new one when the month changes (interruptible —
 *  a new target starts from where the number is now). The final value reserves the width, so nothing around it moves. */
function CountUp({ value, fmt = kzt }: { value: number; fmt?: (v: number) => string }) {
  const [v, setV] = useState(0);
  const cur = useRef(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { cur.current = value; setV(value); return; }
    const from = cur.current, t0 = performance.now(), dur = 900;
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - t, 4);
      cur.current = Math.round(from + (value - from) * e); setV(cur.current);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  const money = (x: number) => { const s = fmt(x); const i = s.lastIndexOf(" ₸"); return i < 0 ? s : <>{s.slice(0, i)}<small> ₸</small></>; };
  return <span className="cu" aria-label={fmt(value)}><span className="cu__g" aria-hidden="true">{money(value)}</span><span className="cu__v" aria-hidden="true">{money(v)}</span></span>;
}

/** «События сети»: TMF656 ServiceProblem of the OSS module (same signed-in session as its pages); only for roles that see the network */
function NetEvents() {
  const show = !!auth.user?.oss && (canSee("techWork") || canSee("techNetwork"));
  const [rows, setRows] = useState<any[] | null>(null);
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!show) return;
    let off = false;
    (async () => {
      try {
        const sso = await post<any>(`${D}/auth/oss`);
        if (!sso.signedIn) throw new Error("oss");
        const r = await fetch("/oss/tmf-api/serviceProblemManagement/v5/serviceProblem");
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json(); if (!off) setRows(Array.isArray(j) ? j : []);
      } catch { if (!off) setDown(true); }
    })();
    return () => { off = true; };
  }, [show]);
  if (!show) return null;
  const open = (s: any) => !["resolved", "closed", "rejected", "cancelled"].includes(s.status);
  const list = (rows ?? []).slice().sort((a, b) => Number(open(b)) - Number(open(a)) || String(b.creationDate).localeCompare(String(a.creationDate))).slice(0, 6);
  return (
    <section className="dz-ev" aria-label="События сети">
      <h2>События сети<span className="grow" />{rows && <a className="small" href="#/oss-faults">Все аварии →</a>}</h2>
      {down ? <Empty>Модуль техучёта (OSS) сейчас не отвечает</Empty> : !rows ? <Empty>Загружаем события сети…</Empty> : !list.length ? <div className="dz-ev__ok"><Icon name="check" />Событий нет, сеть работает штатно</div> : (
        <ul>{list.map((s) => (
          <li key={s.id} className={open(s) ? "is-open" : "is-done"}>
            <span className="mono">{s.id}</span>
            <span className="dz-ev__ic" aria-hidden="true">{open(s) ? <svg viewBox="0 0 24 24"><path d="M3 9l5 5 4-4 4 4 5-5" /></svg> : <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>}</span>
            <span className="dz-ev__t"><b>{s.name}</b>{s.affectedLocation?.[0]?.name ? <small>{s.affectedLocation[0].name}</small> : null}</span>
            <span className="dz-ev__st">{open(s) ? "в работе" : "решено"}{s.resolutionDate && !open(s) ? ` ${d(String(s.resolutionDate).slice(0, 10))}` : ""}</span>
            <span className="dz-ev__p" title="Приоритет TMF656">P{s.priority ?? "—"}</span>
          </li>))}</ul>
      )}
    </section>
  );
}

function Dashboard({ tick }: { tick: number }) {
  const { data: x } = useData<any>(`${D}/dashboard?months=6`, [tick]);
  const [per, setPer] = useState<string>();
  if (!x) return <><Top title="Дашборд" /><div className="page"><Empty>Загрузка…</Empty></div></>;
  const k = x.kpi, dec = x.decisions;
  const first = x.months.findIndex((m: any) => m.revenue || m.received || m.added);
  const months = x.months.slice(Math.max(0, Math.min(first < 0 ? 0 : first, x.months.length - 3)));   // from the first month with data
  const sel = months.find((m: any) => m.period === per) ?? months.find((m: any) => m.period === x.period) ?? months[months.length - 1];
  const prev = x.months[x.months.findIndex((m: any) => m.period === sel.period) - 1];
  const tariffs: any[] = x.tariffsByPeriod?.[sel.period] ?? [];
  const tMax = Math.max(1, ...tariffs.map((t) => t.revenue));
  const mName = month(sel.period).split(" ")[0];
  const arpu = (m: any) => (m?.active ? Math.round(m.revenue / m.active) : null);
  const agingRows = [
    { label: "В срок", value: x.aging.current, color: "#B9C3CC" },
    { label: "1–15 дней просрочки", value: x.aging.d1_15, color: "#F0A08A" },
    { label: "16–30 дней", value: x.aging.d16_30, color: "#D6533A" },
    { label: "Более 30 дней", value: x.aging.d30p, color: "#9E2B1B" },
  ];
  // «Требует решения»: the two of the mockup always, the rest only when there is something to decide
  const todo = [
    { t: "Просрочено", v: k.overdue ? kzt(k.overdue) : "нет", sub: k.overdueAccounts ? plural(k.overdueAccounts, "лицевой счёт", "лицевых счёта", "лицевых счетов") : null, href: "#/accounts", tone: k.overdue ? "bad" : "" },
    { t: "Минимальный доступ", v: k.restricted ? plural(k.restricted, "абонент", "абонента", "абонентов") : "нет", href: "#/accounts", tone: k.restricted ? "warn" : "" },
    dec.payoutsToApprove && { t: "Выплаты инсталляторам на согласовании", v: plural(dec.payoutsToApprove, "реестр", "реестра", "реестров"), href: "#/orders", tone: "warn" },
    dec.unidentifiedPayments && { t: "Неопознанные платежи", v: String(dec.unidentifiedPayments), href: "#/payments", tone: "warn" },
    dec.ossFailed && { t: "Доступ не применён в сети", v: plural(dec.ossFailed, "команда", "команды", "команд"), href: "#/oss", tone: "bad" },
  ].filter(Boolean) as { t: string; v: string; sub?: string | null; href: string; tone: string }[];
  return (
    <>
      <Top title="Дашборд руководителя" sub={<>Бизнес-дата {d(x.today)}</>}>
        <label className="dz-pick">
          <select aria-label="Месяц" value={sel.period} onChange={(e) => setPer(e.target.value)}>
            {months.slice().reverse().map((m: any) => <option key={m.period} value={m.period}>{month(m.period).replace(/^./, (c) => c.toUpperCase())}{m.partial ? " · идёт" : ""}</option>)}
          </select><Icon name="chev" /></label>
      </Top>
      <div className="page dash dz">
        <div className="dz__top">
          <section className="dz__main" aria-label={`Деньги за ${mName}`}>
            <div className="dz__kpi">
              <div className="dz__k"><span className="dz__l">Начислено за {mName}</span><b className="dz__v"><CountUp value={sel.revenue} /></b>
                <Delta now={sel.revenue} prev={prev?.revenue ?? null} vs={prev?.period} /></div>
              <i className="dz__vr" aria-hidden="true" />
              <div className="dz__k dz__k--2"><span className="dz__l">Получено</span><b className="dz__v"><CountUp value={sel.received} /></b>
                <div className="dz__meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((sel.collectionRate ?? 0) * 100)} aria-label="Собрано из начисленного">
                  <i style={{ transform: `scaleX(${Math.min(1, sel.collectionRate ?? 0)})` }} /></div>
                <span className="dz__ms">{sel.collectionRate == null ? "за месяц нет начислений" : `собрано ${pct(sel.collectionRate)} начисленного`}{sel.partial ? " · месяц идёт" : sel.notDue ? " · срок оплаты ещё идёт" : ""}</span></div>
            </div>
            <MoneyChart months={months} sel={sel.period} onPick={setPer} />
            <dl className="dz__mini">
              <div><dt>Собираемость</dt><dd>{pct(sel.collectionRate)}</dd></div>
              <div><dt>ARPU</dt><dd>{arpu(sel) == null ? "—" : kzt(arpu(sel))}</dd></div>
              <div><dt>Абоненты сейчас</dt><dd>{k.subscribers}<small> +{sel.added} за {mName}</small></dd></div>
              <div title="Открытые счета постоплаты на сегодня"><dt>Дебиторская задолженность</dt><dd>{kzt(k.outstanding)}</dd></div>
            </dl>
          </section>
          <aside className="dz__side" key={sel.period}>
            <h2>Требует решения</h2>
            <ul className="dz__rows">{todo.map((t) => <li key={t.t} className={t.tone ? `is-${t.tone}` : ""}><a href={t.href}><span>{t.t}{t.sub ? <small>{t.sub}</small> : null}</span><b>{t.v}</b></a></li>)}</ul>
            <h2>Выручка по тарифам</h2>
            {tariffs.length ? <ul className="dz__rows dz__tar">{tariffs.map((t, i) => (
              <li key={t.name} title={plural(t.products, "подписка", "подписки", "подписок")}><span>{t.name.replace(/^DALACOM\s+/, "")}</span><b>{kzt(t.revenue)}</b>
                <i aria-hidden="true" style={{ transform: `scaleX(${t.revenue / tMax})`, animationDelay: `${200 + i * 60}ms` }} /></li>))}</ul>
              : <p className="dz__none">За {mName} начислений нет</p>}
          </aside>
        </div>
        {/* 15.12 (пользователь): «События сети» с дашборда убраны — аварии в разделе «Сеть → Аварии» */}
        {/* 15.12 (макет пользователя): подключения по месяцам — число за текущий месяц и столбики; задолженность по постоплате — сумма и статус просрочки */}
        <div className="hm2">
          {(() => { const last3 = x.months.slice(-3), cur = last3[last3.length - 1], mx = Math.max(1, ...last3.map((m: any) => m.added));
            const day = Number(String(x.today).slice(8, 10)), gen = MON_GEN[Number(String(cur?.period ?? x.today).slice(5, 7)) - 1];
            return <div className="hm2__c"><h3 className="hm2__h"><Icon name="users" />Подключения по месяцам</h3>
              <div className="hm2__con"><div className="hm2__big"><b>{cur?.added ?? 0}</b><span>{cur?.partial ? `с 1 по ${day} ${gen}` : `за ${month(cur.period).toLowerCase()}`}</span>{cur?.ended ? <em>отключились: {cur.ended}</em> : null}</div>
                <div className="hm2__bars" role="img" aria-label={last3.map((m: any) => `${monShort(m.period)}: ${m.added}`).join(", ")}>{last3.map((m: any) => <div key={m.period} className={`hm2__bar ${m === cur ? "cur" : ""}`}>
                  <i style={{ height: `${Math.max(m.added ? 8 : 2, (m.added / mx) * 100)}%` }} /><b>{m.added}</b><span>{monShort(m.period).replace(/^./, (c: string) => c.toUpperCase())}</span></div>)}</div></div></div>; })()}
          {(() => { const total = agingRows.reduce((a, r) => a + r.value, 0), over = total - x.aging.current;
            return <div className="hm2__c"><h3 className="hm2__h"><Icon name="walletc" />Задолженность по постоплате</h3>
              <div className="hm2__debt"><div className="hm2__big"><b>{kzt(total).replace(/,00(?= ₸)/, "")}</b>
                {over > 0 ? <span className="hm2__st hm2__st--bad"><Icon name="alert" />Просрочено {kzt(over).replace(/,00(?= ₸)/, "")}{k.overdueAccounts ? ` · ${plural(k.overdueAccounts, "лицевой счёт", "лицевых счёта", "лицевых счетов")}` : ""}</span>
                  : <span className="hm2__st hm2__st--ok"><i><Icon name="check" /></i>Просроченных счетов нет</span>}</div>
                <a className="hm2__lnk" href="#/bills">Открыть счета<Icon name="arrow" /></a></div>
              {over > 0 && <div className="hm2__aging">{agingRows.slice(1).filter((r) => r.value).map((r) => <span key={r.label}><i style={{ background: r.color }} />{r.label}: {kzt(r.value).replace(/,00(?= ₸)/, "")}</span>)}</div>}</div>; })()}
        </div>
        <OssBlock />
      </div>
    </>
  );
}

/* ═══════════════════════ 2. Лицевые счета ═══════════════════════ */

function Accounts({ tick }: { tick: number }) {
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [access, setAccess] = useState("");
  const [debt, setDebt] = useState("");
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(type ? { type } : {}), ...(access ? { access } : {}), ...(debt ? { debt } : {}) }).toString();
  const { data } = useData<any[]>(`${D}/accounts${qs ? `?${qs}` : ""}`, [tick, qs]);
  const [modal, setModal] = useState(false);
  return (
    <>
      <Top title="Лицевые счета">
        <button hidden={!can("account")} className="btn pri" onClick={() => setModal(true)}><Icon name="plus" />Новый лицевой счёт</button>
      </Top>
      <div className="page">
        <div className="card">
          <div className="filters">
            <div className="search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ЛС, ФИО/наименование, ИИН/БИН или телефон" aria-label="Поиск" /></div>
            <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Тип расчёта"><option value="">Все типы</option><option value="postpaid">Постоплата</option><option value="prepaid">Предоплата</option></select>
            <select value={access} onChange={(e) => setAccess(e.target.value)} aria-label="Доступ"><option value="">Любой доступ</option><option value="active">Полный</option><option value="restricted">Минимальный</option></select>
            <select value={debt} onChange={(e) => setDebt(e.target.value)} aria-label="Задолженность"><option value="">Любая задолженность</option><option value="open">Есть к оплате</option><option value="overdue">Есть просрочка</option></select>
          </div>
          {!data ? <Empty>Загрузка…</Empty> : !data.length ? <Empty>Ничего не найдено</Empty> : (
            <Tw><table className="rows">
              <thead><tr><th>Лицевой счёт</th><th>Клиент</th><th>Расчёт</th><th>Тариф</th><th className="n">Баланс / к оплате</th><th className="n">Просрочено</th><th>Доступ</th></tr></thead>
              <tbody>{data.map((a) => (
                <tr key={a.id} className="click" onClick={() => go("accounts", a.id)}>
                  <td><a className="mono" href={`#/accounts/${a.id}`}>{a.id}</a></td>
                  <td><b>{a.customer.name}</b><div className="small muted">{a.customer.iin ? <span className="nowrap">ИИН/БИН {a.customer.iin}</span> : null}{a.customer.iin && a.customer.phone ? " · " : ""}<span className="nowrap">{a.customer.phone}</span></div></td>
                  <td><PayType t={a.paymentType} /></td>
                  <td className="small">{a.tariffs.map((t: any) => <div key={t.productId}>{t.name} {t.status !== "active" && <ProdStatus s={t.status} />}</div>)}</td>
                  <td className="n">{a.paymentType === "prepaid" ? <span className="ok-t">{kzt(a.balances.wallet)}</span> : kzt(a.balances.outstanding)}</td>
                  <td className="n">{a.balances.overdue ? <span className="bad-t">{kzt(a.balances.overdue)}</span> : "—"}</td>
                  <td><Access a={a} /></td>
                </tr>))}</tbody>
            </table></Tw>
          )}
        </div>
      </div>
      {modal && <NewAccountModal onClose={() => setModal(false)} />}
    </>
  );
}

/* 15.12 (макет пользователя): карточка лицевого счёта — шапка с действиями, карточка баланса, карточка тарифа со скидкой, вкладки,
 * история операций кошелька по месяцам. Все суммы — с сервера (summary: те же правила, что и списания). */
const MON3 = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const MONTH_FULL = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const MON_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const dLong = (x?: string | null) => (x ? `${Number(x.slice(8, 10))} ${MON_GEN[Number(x.slice(5, 7)) - 1]} ${x.slice(0, 4)}` : "—");
const dShort = (iso?: string | null) => (iso ? `${Number(iso.slice(8, 10))} ${MON3[Number(iso.slice(5, 7)) - 1]}, ${iso.slice(11, 16)}` : "—");

function ActionsMenu({ items }: { items: { label: string; icon: string; on: () => void; hidden?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const k = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; addEventListener("mousedown", k); return () => removeEventListener("mousedown", k); }, [open]);
  const vis = items.filter((x) => !x.hidden);
  if (!vis.length) return null;
  return <div className="acts" ref={ref}><button className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Действия<Icon name="chev" /></button>
    {open && <ul className="acts__m" role="menu">{vis.map((x) => <li key={x.label} role="none"><button role="menuitem" onClick={() => { setOpen(false); x.on(); }}><Icon name={x.icon} />{x.label}</button></li>)}</ul>}</div>;
}

/** «История операций» кошелька аванса: пополнения и списания по месяцам, остаток после операции */
function OpsHistory({ rows, products }: { rows: any[]; products: any[] }) {
  const months = [...new Set(rows.map((w) => String(w.sim_created ?? w.created).slice(0, 7)))].sort().reverse();
  const [m, setM] = useState(months[0] ?? "");
  const [kind, setKind] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const names = new Map(products.map((p: any) => [p.id, p.name]));
  // по времени сверху вниз — как выписка: остаток после каждой операции читается подряд
  const shown = rows.filter((w) => String(w.sim_created ?? w.created).startsWith(m) && (kind === "all" || (kind === "in" ? w.amount_minor > 0 && w.kind !== "period_debit" : w.kind === "period_debit")))
    .slice().sort((x, y) => String(x.created).localeCompare(String(y.created)) || String(x.id).localeCompare(String(y.id)));
  // «SIM-карта 1 / 2»: одинаковые подписки нумеруются по номеру подписки
  const same = new Map<string, string[]>();
  for (const p of products) { const l = same.get(p.name) ?? []; l.push(p.id); same.set(p.name, l.sort()); }
  const label = (w: any) => {
    if (w.kind === "topup") return [/приложени/i.test(w.reason ?? "") ? "Пополнение в приложении" : "Пополнение", "walletc", true];
    if (w.kind === "period_debit") { const n = names.get(w.product_id) ?? "Абонплата", l = same.get(n) ?? [], k = l.length > 1 ? ` ${l.indexOf(w.product_id) + 1}` : "";
      return [/SIM/i.test(n) ? `${n}${k}` : /ТВ/.test(n) ? `${n}${k}` : `Интернет · ${n}`, /SIM/i.test(n) ? "sim" : /ТВ/.test(n) ? "tv" : "wifi", false]; }
    if (w.kind === "refund") return ["Возврат", "reset", true];
    return [w.reason ?? w.kind, "bill", w.amount_minor > 0];
  };
  return (
    <div className="ops">
      <div className="ops__h"><h3>История операций</h3><span className="grow" />
        <select value={m} onChange={(e) => setM(e.target.value)} aria-label="Месяц">{months.map((x) => <option key={x} value={x}>{MONTH_FULL[Number(x.slice(5, 7)) - 1]} {x.slice(0, 4)}</option>)}</select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Какие операции" className="ops__f"><option value="all">Все операции</option><option value="in">Пополнения</option><option value="out">Списания</option></select></div>
      {!shown.length ? <Empty>Операций нет</Empty> : <Tw><table className="rows ops__t"><thead><tr><th>Дата и время</th><th>Операция</th><th>Номер</th><th className="n">Сумма</th><th className="n">Остаток</th><th /></tr></thead>
        <tbody>{shown.map((w) => { const [l, ic, plus] = label(w) as [string, string, boolean]; const amt = w.kind === "period_debit" ? -Math.abs(w.amount_minor) : w.amount_minor;
          return <Fragment key={w.id}><tr className={`click ${w.status === "failed" ? "rejected" : ""}`} onClick={() => setOpen(open === w.id ? null : w.id)}>
            <td>{dShort(w.sim_created ?? w.created)}</td>
            <td><span className="ops__op"><span className={`ops__ic ${plus ? "in" : ""}`}><Icon name={ic} /></span>{l}{w.status === "failed" && <Pill tone="bad">отказ</Pill>}</span></td>
            <td className="mono">{w.id}</td>
            <td className={`n ops__a ${amt > 0 ? "in" : ""}`}>{amt > 0 ? "+" : "−"}{kzt(Math.abs(amt)).replace(/,00(?= ₸)/, "")}</td>
            <td className="n">{w.balance_after_minor != null ? kzt(w.balance_after_minor).replace(/,00(?= ₸)/, "") : "—"}</td>
            <td className="ops__chev"><Icon name="chev" /></td></tr>
            {open === w.id && <tr className="ops__d"><td colSpan={6}>{w.reason}{w.charge_id ? <span className="muted"> · начисление <span className="mono">{w.charge_id}</span></span> : null}{w.correlator_id ? <span className="muted"> · <span className="mono">{w.correlator_id}</span></span> : null}</td></tr>}</Fragment>; })}</tbody></table></Tw>}
    </div>
  );
}

/** 15.12: заказ в карточке счёта — в стиле новой карточки: шапка, ключевые факты, прогресс и шаги по времени */
const ORDER_KIND: Record<string, string> = { technicianVisit: "Подключение с монтажом", selfInstall: "Подключение по QR без выезда", tariffChange: "Смена тарифа" };
function OrderCard({ o }: { o: any }) {
  const steps: any[] = o.steps ?? [];
  const done = steps.filter((x) => x.done).length, cur = steps.findIndex((x) => !x.done);
  const st = ORDER_STATE[o.state] ?? [o.state, ""];
  const first = steps[0]?.at as string | undefined;
  const v = o.appointment?.validFor;
  const monthly = o.orderTotalPrice?.find((x: any) => x.priceType === "recurring")?.price?.taxIncludedAmount?.value;
  const fmt = (minor: number) => kzt(minor).replace(/,00(?= ₸)/, "");
  const facts: [string, ReactNode][] = [
    ...(o.installer ? [["Инсталлятор", <><b>{o.installer.name}</b><span>{[o.installer.rating ? `рейтинг ${o.installer.rating}` : "", o.installer.phone].filter(Boolean).join(" · ")}</span></>] as [string, ReactNode]] : []),
    ...(v ? [["Визит", <><b>{dLong(String(v.startDateTime).slice(0, 10))}</b><span>{String(v.startDateTime).slice(11, 16)}–{String(v.endDateTime ?? "").slice(11, 16)}{o.workOrder ? ` · наряд ${o.workOrder.id}` : ""}</span></>] as [string, ReactNode]] : []),
    ...(o.firstMonthMinor ? [["Первый платёж", <><b>{fmt(o.firstMonthMinor)}</b><span>{o.paymentType === "prepaid" ? "аванс за первый месяц" : "по счёту после месяца"}</span></>] as [string, ReactNode]] : []),
    ...(o.product ? [["Подписка", <><b>{o.product.name}</b><span className="mono">{o.product.id} · {PRODUCT_STATUS[o.product.status]?.[0] ?? o.product.status}</span></>] as [string, ReactNode]] : []),
  ];
  return (
    <article className="ordc">
      <header className="ordc__h">
        <span className="ordc__ic"><Icon name={o.kind === "selfInstall" ? "qr" : "route"} /></span>
        <div className="ordc__t"><b>{ORDER_KIND[o.kind] ?? "Заказ"}{o.product?.name ? ` · ${o.product.name}` : ""}</b>
          <span><span className="mono">{o.id}</span>{first ? ` · создан ${dShort(first)}` : ""}</span></div>
        <div className="ordc__r"><Pill tone={st[1]}>{st[0]}</Pill>{monthly != null && <span className="ordc__m">{fmt(Math.round(Number(monthly) * 100))}<small> / мес</small></span>}</div>
      </header>
      {facts.length > 0 && <div className="ordc__facts">{facts.map(([k, v2]) => <div key={k}><span className="ordc__k">{k}</span>{v2}</div>)}</div>}
      <div className="ordc__p"><div className="ordc__bar"><i style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }} /></div><span>{done === steps.length ? "Все шаги выполнены" : `Шаг ${done + 1} из ${steps.length}`}</span></div>
      <ol className="ordc__tl">{steps.map((x, i) => <li key={x.key} className={x.done ? "done" : i === cur ? "cur" : ""}>
        <i aria-hidden="true">{x.done ? <Icon name="check" /> : null}</i>
        <div><b>{x.title}</b>{x.note ? <span>{x.note}</span> : null}</div>
        {x.at ? <time>{dShort(x.at)}</time> : <time />}</li>)}</ol>
    </article>
  );
}

function AccountCard({ id, tick }: { id: string; tick: number }) {
  const { data: a, error } = useData<any>(`${D}/accounts/${id}`, [tick, id]);
  const [tab, setTab] = useState("ops");
  const [more, setMore] = useState(false);
  const [modal, setModal] = useState<ReactNode>(null);
  const close = () => setModal(null);
  if (error) return <><Top title="Лицевой счёт" back={["#/accounts", "Лицевые счета"]} /><div className="page"><div className="form-err">{error}</div></div></>;
  if (!a) return <div className="page"><Empty>Загрузка…</Empty></div>;
  const pre = a.paymentType === "prepaid";
  const b = a.balances, sm = a.summary ?? {};
  const main: [string, string][] = [["ops", "Операции"], ["charges", "Начисления"], ["products", "Услуги"], ["oss", "Доступ и сеть"], ...(a.orders.length ? [["orders", "Заказы"] as [string, string]] : [])];
  const extra: [string, string][] = [...(pre ? [] : [["payments", "Платежи"] as [string, string]]), ["msgs", "Уведомления"], ["journal", "Журнал"], ["methods", "Способы оплаты"], ["tmf", "TMF666"]];
  const cur = [...main, ...extra].some((t) => t[0] === tab) ? tab : "ops";
  const inExtra = extra.find((t) => t[0] === cur);
  const fmt = (v: number) => kzt(v).replace(/,00(?= ₸)/, "");
  return (
    <>
      <Top back={["#/accounts", "Лицевые счета"]} title={<span className="acc__t">{a.customer.name} <Access a={a} /></span>}
        sub={<span className="acc__sub"><span className="mono">{a.id}</span><i>·</i><PayType t={a.paymentType} /><i>·</i><span>{a.customer.kind === "organization" ? "Юр. лицо" : "Физ. лицо"}</span>{a.customer.phone && <><i>·</i><span>{String(a.customer.phone).replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/, "+7 $1 $2 $3 $4")}</span></>}{a.customer.iin && <><i>·</i><span>ИИН/БИН {a.customer.iin}</span></>}</span>}>
        {pre ? <button hidden={!can("prepayBalance")} className="btn pri" onClick={() => setModal(<TopupModal accountId={a.id} onClose={close} />)}><Icon name="wallet" />Пополнить</button>
          : <button hidden={!can("payment")} className="btn pri" onClick={() => setModal(<PayModal accountId={a.id} onClose={close} />)}><Icon name="pay" />Оплатить</button>}
        <ActionsMenu items={[
          { label: "Подключить тариф", icon: "plus", hidden: !can("account"), on: () => setModal(<ConnectModal accountId={a.id} onClose={close} />) },
          { label: "Расчётный цикл по счёту", icon: "play", hidden: !can("billingRun"), on: () => setModal(<Modal title="Расчётный цикл по счёту" onClose={close}><RunPanel accountId={a.id} /></Modal>) },
          { label: "Услуги и опции", icon: "layers", on: () => setTab("products") },
        ]} />
      </Top>
      <div className="page">
        {(a.accessState === "restricted" || a.accessFact === "restricted" || a.ossEvents.some((e: any) => e.action !== "activate")) && <WhyPanel accountId={a.id} tick={tick} />}
        <div className="acc-hero">
          <div className="acc-bal">
            {/* 15.12: тот же живой фон, что в «Мой день» у инсталлятора — бегущие линии света */}
            <LightLines className="acc-bal__lines" />
            <span className="acc-bal__l">{pre ? "Баланс" : "К оплате"}</span>
            <b className="acc-bal__v">{fmt(pre ? b.wallet : b.outstanding)}</b>
            <span className="acc-bal__s">{pre ? (sm.paidUntil ? `Оплачено по ${dLong(sm.paidUntil)}` : `Доступно ${fmt(b.available)}`) : b.overdue ? `Просрочено ${fmt(b.overdue)}` : "Просрочки нет"}</span>
            {pre && b.reserved ? <span className="acc-bal__s2">резерв {fmt(b.reserved)} · доступно {fmt(b.available)}</span> : null}
          </div>
          <div className="acc-tar">
            <div className="acc-tar__h"><b>{sm.title ?? "Нет подключённых услуг"}</b><button className="lnk" onClick={() => setTab("products")}>Подробнее<Icon name="chev" /></button></div>
            <div className="acc-tar__k">
              <div><span>Без скидки</span><b>{fmt(sm.fullMinor ?? 0)}</b></div>
              <div><span>{sm.promoOffMinor ? "Скидка на интернет" : "Скидка"}</span><b className={sm.promoOffMinor ? "acc-tar__off" : ""}>{sm.promoOffMinor ? `−${fmt(sm.promoOffMinor)}` : "—"}</b></div>
              <div><span>{pre ? "Списано за месяц" : "Не выставлено"}</span><b>{fmt(pre ? sm.debitedMinor ?? 0 : b.unbilled)}</b></div>
            </div>
            <div className="acc-tar__f">{sm.contractUntil ? `Договор до ${dLong(sm.contractUntil)}` : "Без срочного договора"}{pre && sm.nextDate ? <span className="muted"> · следующее списание {dLong(sm.nextDate)}</span> : null}</div>
          </div>
        </div>
        <div className="card acc-card">
          <div className="acc-tabs" role="tablist">
            {main.map(([k, l]) => <button key={k} role="tab" aria-selected={cur === k} className={cur === k ? "on" : ""} onClick={() => { setTab(k); setMore(false); }}>{l}</button>)}
            <div className="acc-tabs__more"><button role="tab" aria-selected={!!inExtra} className={inExtra ? "on" : ""} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}>{inExtra ? inExtra[1] : "Ещё"}<Icon name="chev" /></button>
              {more && <ul className="acts__m" role="menu">{extra.map(([k, l]) => <li key={k} role="none"><button role="menuitem" onClick={() => { setTab(k); setMore(false); }}>{l}</button></li>)}</ul>}</div>
          </div>
          {cur === "ops" && (pre ? <OpsHistory rows={a.walletOps} products={a.products} /> : <>{a.bills.length ? <Tw><table className="rows"><thead><tr><th>Счёт</th><th>Период</th><th>Выставлен</th><th>Оплатить до</th><th className="n">Сумма</th><th className="n">Оплачено</th><th className="n">Остаток</th><th>Состояние</th></tr></thead>
            <tbody>{a.bills.map((x: any) => <tr key={x.id} className="click" onClick={() => go("bills", x.id)}><td><BillLink id={x.id} /></td><td>{x.period.startsWith("OD") ? "вне цикла" : month(x.period)}</td><td>{d(x.bill_date)}</td><td>{d(x.due_date)}</td><td className="n">{kzt(x.amount_minor)}</td><td className="n">{kzt(x.paid)}</td><td className="n">{kzt(x.outstanding)}</td><td><BillState b={x} /></td></tr>)}</tbody></table></Tw> : <Empty>Счетов пока нет</Empty>}</>)}
          {cur === "methods" && <div className="row"><PaymentMethods rows={a.paymentMethods} autopay={a.autopay} />{a.rewards.length ? <span className="small muted">· наряд {a.rewards.map((r: any) => `${r.workOrder}: ${r.installer.name}`).join("; ")}</span> : null}</div>}
          {false && cur === "bills" && (a.bills.length ? <Tw><table className="rows"><thead><tr><th>Счёт</th><th>Период</th><th>Выставлен</th><th>Оплатить до</th><th className="n">Сумма</th><th className="n">Оплачено</th><th className="n">Остаток</th><th>Состояние</th></tr></thead>
            <tbody>{a.bills.map((x: any) => <tr key={x.id} className="click" onClick={() => go("bills", x.id)}><td><BillLink id={x.id} /></td><td>{x.period.startsWith("OD") ? "вне цикла" : month(x.period)}</td><td>{d(x.bill_date)}</td><td>{d(x.due_date)}</td><td className="n">{kzt(x.amount_minor)}</td><td className="n">{kzt(x.paid)}</td><td className="n">{kzt(x.outstanding)}</td><td><BillState b={x} /></td></tr>)}</tbody></table></Tw> : <Empty>Счетов ещё нет — они выставляются расчётным циклом за закрытый месяц</Empty>)}
          {cur === "payments" && <PaymentsTable rows={a.payments} showAccount={false} onReverse={(p) => setModal(<ReversalModal payment={p} onClose={close} />)} />}
          {cur === "charges" && <ChargesTable rows={a.charges} />}
          {cur === "wallet" && <WalletOps rows={a.walletOps} showAccount={false} />}
          {cur === "products" && <ProductsTable rows={a.products} onChange={(p) => setModal(<TariffChangeModal product={p} onClose={close} />)} />}
          {cur === "oss" && <OssTable rows={a.ossEvents} showAccount={false} />}
          {cur === "msgs" && <Messages rows={a.messages} />}
          {cur === "orders" && <div className="ordc__list">{a.orders.map((o: any) => <OrderCard key={o.id} o={o} />)}</div>}
          {cur === "journal" && <JournalList rows={a.journal} showAccount={false} />}
          {cur === "tmf" && <><p className="small muted">Представление лицевого счёта в TM Forum TMF666 (GET {T.account}/billingAccount/{a.id}); балансы вычисляются из финансового журнала.</p><pre className="json">{JSON.stringify(a.tmf.billingAccount, null, 2)}</pre>{a.tmf.bucket && <pre className="json">{JSON.stringify(a.tmf.bucket, null, 2)}</pre>}</>}
        </div>
      </div>
      {modal}
    </>
  );
}

function PaymentsTable({ rows, showAccount = true, onReverse }: { rows: any[]; showAccount?: boolean; onReverse?: (p: any) => void }) {
  if (!rows?.length) return <Empty>Платежей нет</Empty>;
  return (
    <Tw><table className="rows"><thead><tr><th>Платёж</th><th>Дата</th>{showAccount && <th>Лицевой счёт</th>}<th className="n">Сумма</th><th>Разнесено на счета</th><th className="n">Аванс</th><th>Банк / назначение</th>{onReverse && <th />}</tr></thead>
      <tbody>{rows.map((p) => {
        if (p.status === "rejected") return <tr key={p.id} className="rejected"><td className="mono">{p.id}</td><td>{dt(p.payment_date)}</td>{showAccount && <td className="mono">{p.account_id ?? "—"}</td>}<td className="n muted">{p.amount_minor != null ? kzt(p.amount_minor) : "—"}</td><td colSpan={2}><Pill tone="bad">Не проведён</Pill></td><td className="small muted">{p.description}</td></tr>;
        if (p.status === "reversed") return <tr key={p.id} className="rejected"><td className="mono">{p.id}</td><td>{dt(p.payment_date)}</td>{showAccount && <td><AccLink id={p.account_id} name={p.customer} /></td>}<td className="n strike">{kzt(p.amount_minor)}</td>
          <td colSpan={2}><Pill tone="bad">Сторнирован {dt(p.reversed_at)}</Pill><div className="small muted">{p.allocations.map((x: any) => x.bill_id).join(", ")} — разнесение отменено</div></td><td className="small muted">{p.reversal_reason}</td>{onReverse && <td />}</tr>;
        const live = p.allocations.filter((x: any) => !x.reversed_at);
        const alloc = live.reduce((s: number, x: any) => s + x.amount_minor, 0) + p.refunds.reduce((s: number, x: any) => s + x.amount_minor, 0);
        return <tr key={p.id}><td className="mono">{p.id}</td><td>{dt(p.payment_date)}</td>{showAccount && <td><AccLink id={p.account_id} name={p.customer} /></td>}<td className="n"><b>{kzt(p.amount_minor)}</b></td>
          <td className="small">{live.length ? live.map((x: any, i: number) => <div key={i}><BillLink id={x.bill_id} /> — {kzt(x.amount_minor)}</div>) : <span className="muted">—</span>}</td>
          <td className="n">{p.amount_minor - alloc ? kzt(p.amount_minor - alloc) : "—"}</td>
          <td className="small muted">{p.correlator_id && <div className="mono">{p.correlator_id}</div>}{p.description}</td>
          {onReverse && <td><button hidden={!can("payment")} className="btn sm danger" onClick={() => onReverse(p)}>Сторно</button></td>}</tr>;
      })}</tbody></table></Tw>
  );
}

function ChargesTable({ rows }: { rows: any[] }) {
  if (!rows?.length) return <Empty>Начислений нет</Empty>;
  return (
    <Tw><table className="rows"><thead><tr><th>Начисление</th><th>Период</th><th>Описание и расчёт</th><th>Версия цены</th><th className="n">Сумма</th><th>Куда</th><th /></tr></thead>
      <tbody>{rows.map((c) => (
        <tr key={c.id} className={c.kind === "adjustment" ? "adj" : ""}>
          <td className="mono">{c.id}</td>
          <td className="small nowrap">{c.cover_start ? <>{d(c.cover_start)} —<br />{d(c.cover_end)}</> : month(c.period)}</td>
          <td className="small">{c.kind === "recurring" ? <><b>Абонплата «{c.offering_name}»</b><div className="muted">{c.formula}</div></> : <><b>Корректировка к {c.adjusts_charge_id}</b><div>Причина: «{c.reason}»</div></>}</td>
          <td className="small">{c.price_version ? <>v{c.price_version} · {kzt(c.unit_price_minor)}/мес</> : "—"}</td>
          <td className={`n ${c.amount_minor < 0 ? "ok-t" : ""}`}><b>{kzt(c.amount_minor)}</b><div className="small muted">без НДС {kzt(c.amount_minor - c.tax_minor)} · НДС {kzt(c.tax_minor)}</div></td>
          <td className="small">{c.bill_id ? <BillLink id={c.bill_id} /> : c.settlement === "wallet" ? "с баланса" : c.settlement === "credit_note" ? "кредит-нота" : <Pill tone="warn">в следующий счёт</Pill>}</td>
          <td />
        </tr>))}</tbody></table></Tw>
  );
}

function WalletOps({ rows, showAccount = true }: { rows: any[]; showAccount?: boolean }) {
  if (!rows?.length) return <Empty>Операций по балансу нет</Empty>;
  const kind = (w: any) => w.kind === "topup" ? ["Пополнение кошелька", "ok", "+"] : w.kind === "period_debit" ? (w.status === "failed" ? ["Отказ в списании", "bad", ""] : ["Списание за услугу", "warn", "−"]) : w.kind === "adjust_credit" ? ["Корректировка (+)", "vio", "+"] : ["Корректировка (−)", "vio", "−"];
  return (
    <Tw><table className="rows"><thead><tr><th>Операция</th><th>Дата</th>{showAccount && <th>Лицевой счёт</th>}<th>Тип</th><th className="n">Сумма</th><th className="n">Баланс после</th><th>Период / причина</th></tr></thead>
      <tbody>{rows.map((w) => { const [l, tone, sign] = kind(w); return (
        <tr key={w.id}><td className="mono">{w.id}</td><td>{dt(w.sim_created)}</td>{showAccount && <td><AccLink id={w.account_id} /></td>}<td><Pill tone={tone}>{l}</Pill></td>
          <td className={`n ${tone === "ok" ? "ok-t" : tone === "bad" ? "muted strike" : ""}`}><b>{sign}{kzt(w.amount_minor)}</b></td><td className="n">{kzt(w.balance_after_minor)}</td>
          <td className="small">{w.period && <span>{month(w.period)} · </span>}{w.reason}</td></tr>); })}</tbody></table></Tw>
  );
}

function ProductsTable({ rows, onChange, showAccount = false }: { rows: any[]; onChange?: (p: any) => void; showAccount?: boolean }) {
  const [add, setAdd] = useState<any>(null);
  // 15.12: while an option is being provided or taken back, the table follows it (the demo simulation takes a few seconds per step)
  const running = (rows ?? []).some((p) => ["activating", "deactivating"].includes(p.productCharacteristic?.find((x: any) => x.name === "activationState")?.value));
  useEffect(() => { if (!running) return; const t = setInterval(() => refresh(), 1500); return () => clearInterval(t); }, [running]);
  if (!rows?.length) return <Empty>Подписок нет</Empty>;
  return (
    <Tw><table className="rows"><thead><tr><th>Подписка</th>{showAccount && <th>Лицевой счёт</th>}<th>Тариф</th><th>Активация</th><th>По</th><th className="n">Цена сейчас</th><th>Начислено по</th><th>Статус</th><th /><th /></tr></thead>
      <tbody>{rows.map((p) => (
        <tr key={p.id}><td className="mono">{p.id}{p.productRelationship?.[0] && <div className="small muted">{p.productRelationship[0].relationshipType === "reliesOn" ? "опция к" : "заменяет"} {p.productRelationship[0].product.id}</div>}</td>
          {showAccount && <td><AccLink id={p.billingAccount?.id} name={p.customer} /></td>}
          <td>{p.name}<div className="small muted">{(() => { const c = (n: string) => p.productCharacteristic?.find((x: any) => x.name === n)?.value; return [c("techOrderId") && `техучёт ${c("techOrderId")}`, c("accessProfile") && `профиль ${c("accessProfile")}`].filter(Boolean).join(" · "); })()}</div></td>
          <td>{p.productCharacteristic?.some((x: any) => x.name === "fulfilLog") ? <>{p.startDate ? d(p.startDate.slice(0, 10)) : null}<OptionFulfil p={p} /></> : p.startDate ? d(p.startDate.slice(0, 10)) : <span className="small"><Pill tone="info"><Icon name="clock" />ждёт OSS</Pill><div className="muted">план {d(p.productCharacteristic?.find((x: any) => x.name === "requestedStartDate")?.value)}</div></span>}</td><td>{p.terminationDate ? d(addDayRev(p.terminationDate.slice(0, 10))) : "—"}</td>
          <td className="n">{p.currentPrice ? <>{kzt(p.currentPrice.amountMinor)}<div className="small muted">v{p.currentPrice.version}</div></> : "—"}</td>
          <td>{p.lastCharged ? d(p.lastCharged) : "—"}</td><td><ProdStatus s={p.status} /></td>
          <td>{(() => { const isOpt = (p.productRelationship ?? []).some((r: any) => r.relationshipType === "reliesOn"), st = p.productCharacteristic?.find((x: any) => x.name === "activationState")?.value;
            const call = async (path: string, ok: string) => { try { await post(`${D}/products/${p.id}/${path}`, {}); toast(ok); refresh(); } catch (e: any) { toast(e.message, "err"); } };
            return isOpt ? <span className="row" style={{ gap: 6 }}>
              {st === "failed" && <button hidden={!can("account")} className="btn sm" onClick={() => call("option-retry", "Подключение запущено снова")}><Icon name="reset" />Повторить</button>}
              {!["terminated", "cancelled"].includes(p.status) && st !== "deactivating" && !p.terminationDate && <button hidden={!can("account")} className="btn sm" onClick={() => confirm(`Отключить «${p.name}»? Начисления прекратятся с завтрашнего дня.`) && call("option-off", `«${p.name}»: отключение запущено`)}>Отключить</button>}
            </span> : p.status === "active" && p.startDate && <button hidden={!can("account")} className="btn sm" onClick={() => setAdd(p)}><Icon name="plus" />Опция</button>; })()}</td>
          <td>{onChange && !["terminated", "cancelled"].includes(p.status) && !p.terminationDate && !(p.productRelationship ?? []).some((r: any) => r.relationshipType === "reliesOn") && <button hidden={!can("account")} className="btn sm" onClick={() => onChange(p)}>Сменить тариф</button>}</td></tr>))}</tbody></table>{add && <AddOptionModal product={add} onClose={() => setAdd(null)} />}</Tw>
  );
}
const addDayRev = (s: string) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

function OssTable({ rows, showAccount = true }: { rows: any[]; showAccount?: boolean }) {
  if (!rows?.length) return <Empty>Команд OSS нет</Empty>;
  const retry = async (id: string) => { try { await post(`${D}/oss-commands/${id}/retry`); toast(`Команда ${id} отправлена повторно`, "info"); refresh(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <Tw><table className="rows"><thead><tr><th>Команда</th><th>Решение</th>{showAccount && <th>Лицевой счёт</th>}<th>Что сделать в OSS</th><th>Причина и основание</th><th>Факт (ответ OSS)</th></tr></thead>
      <tbody>{rows.map((e) => (
        <tr key={e.id} className={e.status === "failed" ? "rejected" : ""}><td className="mono">{e.id}<div className="small muted">{CHANNEL[e.channel]}</div></td><td className="small">{dt(e.effectiveAt)}</td>{showAccount && <td><AccLink id={e.account} name={e.customer} /></td>}
          <td>{e.action === "restrict" ? <Pill tone="bad"><Icon name="lock" />Ограничение</Pill> : e.action === "restore" ? <Pill tone="ok"><Icon name="unlock" />Восстановление</Pill> : <Pill tone="info"><Icon name="play" />Активация</Pill>}
            <div className="small">{COMMAND[e.command] ?? e.command}{e.profile ? <> → <b className="mono">{e.profile}</b></> : ""}{e.techOrderId ? <span className="muted"> · {e.techOrderId}</span> : ""}</div></td>
          <td className="small"><b>{REASON[e.reasonCode] ?? (e.reasonCode === "new_subscription" ? "новая подписка" : e.reasonCode === "tariff_change" ? "смена тарифа" : e.reasonCode)}</b><div>{e.reason}</div>
            {e.bill && <div>счёт <BillLink id={e.bill} /></div>}{e.payment && <div>платёж <span className="mono">{e.payment}</span></div>}{e.walletOperation && <div>операция <span className="mono">{e.walletOperation}</span></div>}</td>
          <td className="small"><OssState e={e} />{e.confirmedAt && <span className="muted"> {dt(e.confirmedAt)}</span>}<div className="muted">{e.ossResponse ?? e.lastError}</div>
            {e.status === "failed" && <button hidden={!can("ossCommand")} className="btn sm" style={{ marginTop: 4 }} onClick={() => retry(e.id)}><Icon name="reset" />Повторить</button>}</td></tr>))}</tbody></table></Tw>
  );
}

/* ═══════════════════════ 3. Тарифы и подписки ═══════════════════════ */

/** the four tariffs of the grid; everything else (bundles, options, archive) is linked to them */
/** the Dalacom grid (docs/PRODUCT_CATALOG.md R3, R6, D1): Dalacom 100 / 300 / 500 — one offering per speed, the contract term
 *  (без договора / 12 / 24 / 36 мес) is the subscriber's choice in the order and fixes the price */
const TERM_LABEL: Record<number, string> = { 0: "Без договора", 12: "Договор 1 год", 24: "Договор 2 года", 36: "Договор 3 года" };
/** the internet plans of the catalog: Dalacom 100 / 300 / 500 and every plan added from the console (PO-DAL<code>) */
const planCodes = (all: any[]) => [...new Set(all.map((t) => /^PO-DAL([A-Z0-9]+)$/.exec(t.id)?.[1]).filter(Boolean) as string[])]
  .sort((a, b) => (/^\d+$/.test(a) && /^\d+$/.test(b) ? Number(a) - Number(b) : /^\d+$/.test(a) ? -1 : /^\d+$/.test(b) ? 1 : a.localeCompare(b)));
const mainTariffs = (all: any[]) => [...planCodes(all).map((p) => `PO-DAL${p}`), "PO-PILOT-TEST"];

/* ───── approval route of a tariff (PRODUCT_CATALOG.md 6; server rules in src/domain/offeringLifecycle.ts) ───── */
const APPROVAL_LABEL: Record<string, string> = { draft: "Черновик", pendingReview: "На согласовании", testSale: "Тестовая продажа", pendingFinal: "Ждёт руководителя", approved: "Утверждён", rejected: "Отклонён",
  pendingRetire: "Снятие: визы", pendingRetireFinal: "Снятие: ждёт руководителя" };
const APPROVAL_TONE: Record<string, string> = { draft: "", pendingReview: "warn", testSale: "warn", pendingFinal: "warn", approved: "ok", rejected: "bad", pendingRetire: "warn", pendingRetireFinal: "warn" };
/** решение PO 17.12: снятие тарифа с продажи — заявка продакта или руководителя → визы финансов и техники → руководитель */
const RETIRE_STAGES = new Set(["pendingRetire", "pendingRetireFinal"]);
const RETIRE_VISAS = [{ role: "finance", fn: "catalogApproveFinance", label: "Финансы", stage: "pendingRetire" },
  { role: "technical", fn: "catalogApproveTechnical", label: "Техника", stage: "pendingRetire" },
  { role: "head", fn: "catalogApproveHead", label: "Руководитель", stage: "pendingRetireFinal" }];
const VISA_ROLES: { role: string; fn: string; label: string; stage: string }[] = [
  { role: "finance", fn: "catalogApproveFinance", label: "Финансы", stage: "pendingReview" },
  { role: "technical", fn: "catalogApproveTechnical", label: "Техника", stage: "pendingReview" },
  { role: "legal", fn: "catalogApproveLegal", label: "Юрист", stage: "pendingReview" },
  { role: "testSale", fn: "catalogTestSale", label: "Тестовая продажа", stage: "testSale" },
  { role: "head", fn: "catalogApproveHead", label: "Руководитель", stage: "pendingFinal" },
];
const offeringPath = (id: string) => `${T.catalog}/productOffering/${encodeURIComponent(id)}`;
/** the tariff is still on its way to sale (a pill instead of «в продаже») */
const onRoute = (t: any) => t?.approvalStatus && t.approvalStatus !== "approved";

function TestOrderModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: (orderId: string) => void }) {
  const [acc, setAcc] = useState("");
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const from = t.availableFrom && t.availableFrom > new Date().toISOString().slice(0, 10) ? t.availableFrom : undefined;
    const r = await act.run((key) => post<any>("/tmf-api/productOrderingManagement/v4/productOrder", {
      channel: [{ id: "TEST", name: "TEST" }], billingAccount: { id: acc.trim().toUpperCase() }, description: `Тестовая продажа тарифа ${t.id}`,
      ...(from ? { requestedStartDate: `${from}T00:00:00+05:00` } : {}),
      productOrderItem: [{ id: "1", action: "add", productOffering: { id: t.id }, product: { productCharacteristic: [{ name: "contractTermMonths", value: t.termList?.[0] ?? 0 }] } }] }, key));
    if (r?.id) { toast(`Тестовый заказ ${r.id} оформлен (канал TEST)`); onDone(r.id); onClose(); }
  };
  return (
    <Modal title={`Тестовая продажа · ${t.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="small muted">Заказ TMF622 через канал TEST на реальный лицевой счёт посёлка. Тариф «In test» продаётся только так: в приложении и на сайте его нет. Начисление по заказу реальное (E1).</div>
        <Field label="Лицевой счёт" hint="например LS-100001"><input value={acc} onChange={(e) => setAcc(e.target.value)} required pattern="[Ll][Ss]-\d+" /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>Оформить тестовый заказ</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function ApprovalPanel({ t }: { t: any }) {
  const act = useAction();
  const [comment, setComment] = useState("");
  const [order, setOrder] = useState("");
  const [modal, setModal] = useState<ReactNode>(null);
  const st0 = t?.approvalStatus;
  if (!st0) return null;
  const st = RETIRE_STAGES.has(st0) ? "approved" : st0;   // the launch route is done while a retirement request runs
  const me = auth.user?.login;
  const ver = String(t.version ?? "1");
  const visas = (t.approval ?? []).filter((v: any) => String(v.version ?? "1") === ver && v.role !== "author" && v.action !== "retire");
  const visaOf = (role: string) => [...visas].reverse().find((v: any) => v.role === role);
  const authors = new Set([t.author, ...(t.approval ?? []).filter((v: any) => v.role === "author" && v.action !== "retire").map((v: any) => v.party?.login)].filter(Boolean));
  const iAmAuthor = !!me && authors.has(me);
  const iVoted = !!me && visas.some((v: any) => v.party?.login === me);
  const launched = /^(launched|active)$/i.test(t.lifecycleStatus ?? "");
  const patch = (body: any, done: string) => act.run(() => call("PATCH", offeringPath(t.id), body)).then((r) => { if (r) { toast(done); setComment(""); setOrder(""); } });
  const visa = (role: string, label: string, decision: "approved" | "rejected") => {
    if (decision === "rejected" && !comment.trim()) return act.fail("Отказ — с комментарием: что исправить");
    if (role === "testSale" && decision === "approved" && !order.trim()) return act.fail("Укажите тестовый заказ TMF622 (канал TEST)");
    const entry: any = { role, decision, ...(comment.trim() ? { comment: comment.trim() } : {}), ...(role === "testSale" && decision === "approved" ? { productOrder: { id: order.trim() } } : {}) };
    return patch({ approval: [...(t.approval ?? []), entry] }, `«${t.name}»: ${decision === "approved" ? `виза «${label}»` : `отказ — ${label}`}`);
  };
  const mine = VISA_ROLES.filter((r) => r.stage === st && can(r.fn) && !(visaOf(r.role)?.decision === "approved"));
  const showVisas = st !== "approved" || visas.length > 0;
  return (
    <div className="appr">
      {showVisas && <>
        <div className="tlink__row"><span>Согласование · версия {ver}</span><Pill tone={APPROVAL_TONE[st] ?? ""}>{APPROVAL_LABEL[st] ?? st}</Pill></div>
        <ul className="versions appr__v">{VISA_ROLES.map((r) => { const v = visaOf(r.role); return (
          <li key={r.role} className={v?.decision === "approved" ? "cur" : ""}><span>{v?.decision === "approved" ? "✓" : v?.decision === "rejected" ? "✗" : "·"}</span> {r.label}
            {v ? <span className="muted">{v.party?.name} · {dt(v.date)}{v.productOrder ? ` · заказ ${v.productOrder.id}` : ""}{v.comment ? ` · «${v.comment}»` : ""}</span> : <span className="muted">ждёт</span>}</li>); })}</ul>
        {st === "rejected" && t.statusReason && <div className="small" role="note">Причина отказа: {t.statusReason}</div>}
      </>}
      {(st === "draft" || st === "rejected") && can("catalog") && !/^rejected$/i.test(t.lifecycleStatus ?? "") &&
        <div className="row"><button className="btn sm pri" disabled={act.busy} onClick={() => patch({ approvalStatus: "pendingReview" }, `«${t.name}» отправлен на согласование`)}>Отправить на согласование</button></div>}
      {mine.length > 0 && (iAmAuthor || iVoted
        ? <div className="small muted">{iAmAuthor ? "Вы автор тарифа: согласует и публикует другой сотрудник" : "Вы уже поставили визу на эту версию: следующую ставит другой сотрудник (E2)"}</div>
        : <div className="stack appr__a">
            {st === "testSale" && mine.some((r) => r.role === "testSale") && <div className="row">
              <input className="appr__in" value={order} onChange={(e) => setOrder(e.target.value)} placeholder="Заказ TEST, SO-…" aria-label="Тестовый заказ" />
              <button className="btn sm" onClick={() => setModal(<TestOrderModal t={t} onClose={() => setModal(null)} onDone={setOrder} />)}>Тестовый заказ</button></div>}
            <input className="appr__in" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Комментарий (при отказе обязателен)" aria-label="Комментарий к решению" />
            <div className="row">
              {mine.map((r) => <button key={r.role} className="btn sm pri" disabled={act.busy} onClick={() => visa(r.role, r.label, "approved")}>{r.role === "head" ? "Утвердить и опубликовать" : `Одобрить · ${r.label}`}</button>)}
              {mine.length > 0 && <button className="btn sm" disabled={act.busy} onClick={() => visa(mine[0].role, mine[0].label, "rejected")}>Отклонить</button>}
            </div>
          </div>)}
      {launched && <RetireRoute t={t} />}
      <FormError err={act.err} />
      {modal}
    </div>
  );
}

/** решение PO 17.12: снятие тарифа с продажи через согласование (TMF620 PATCH /productOffering, approvalStatus pendingRetire).
 *  Заявку подают продакт или руководитель (дата и причина); визы финансов и техники; руководитель утверждает (своя заявка уже его решение).
 *  Пока заявка идёт, тариф продаётся; отказ оставляет его в продаже. */
function RetireRoute({ t }: { t: any }) {
  const act = useAction();
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState("");
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const st = t.approvalStatus, me = auth.user?.login;
  const all: any[] = t.approval ?? [];
  const start = all.map((x) => x.action === "retire" && x.decision === "submitted").lastIndexOf(true);
  const recs = start < 0 ? [] : all.slice(start).filter((x) => x.action === "retire");
  const req = recs[0];
  const pending = RETIRE_STAGES.has(st);
  const patch = (body: any, done: string) => act.run(() => call("PATCH", offeringPath(t.id), body)).then((r) => { if (r) { toast(done); setOpen(false); setReason(""); setComment(""); setOn(""); } });
  const visaOf = (role: string) => [...recs].reverse().find((v: any) => v.role === role && v.decision !== "submitted");
  const iAsked = !!me && req?.party?.login === me, iVoted = !!me && recs.some((v: any) => v.decision !== "submitted" && v.party?.login === me);
  const mine = RETIRE_VISAS.filter((r) => r.stage === st && can(r.fn) && visaOf(r.role)?.decision !== "approved");
  const visa = (role: string, label: string, decision: "approved" | "rejected") => {
    if (decision === "rejected" && !comment.trim()) return act.fail("Отказ — с комментарием: почему тариф остаётся в продаже");
    return patch({ approval: [...all, { role, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) }] },
      `«${t.name}»: ${decision === "approved" ? `снятие одобрено — ${label}` : `снятие отклонено — ${label}`}`);
  };
  const ask = () => {
    if (!reason.trim()) return act.fail("Укажите причину снятия с продажи");
    return patch({ approvalStatus: "pendingRetire", statusReason: reason.trim(), ...(on ? { validFor: { endDateTime: `${on}T00:00:00+05:00` } } : {}) }, `«${t.name}»: заявка на снятие отправлена на согласование`);
  };
  const lastRejected = !pending && req && recs.some((v: any) => v.decision === "rejected");
  return (
    <div className="appr">
      {(pending || lastRejected) && <>
        <div className="tlink__row"><span>Снятие с продажи{req?.retireOn ? ` с ${d(req.retireOn)}` : ""}</span><Pill tone={pending ? "warn" : "bad"}>{pending ? APPROVAL_LABEL[st] : "Отклонено"}</Pill></div>
        <div className="small muted">Заявка: {req?.party?.name} · {dt(req?.date)}{req?.comment ? ` · «${req.comment}»` : ""}</div>
        <ul className="versions appr__v">{RETIRE_VISAS.map((r) => { const v = visaOf(r.role); const byHead = r.role === "head" && req?.role === "head"; return (
          <li key={r.role} className={v?.decision === "approved" || byHead ? "cur" : ""}><span>{v?.decision === "approved" || byHead ? "✓" : v?.decision === "rejected" ? "✗" : "·"}</span> {r.label}
            {byHead ? <span className="muted">{req.party?.name} — подал заявку</span> : v ? <span className="muted">{v.party?.name} · {dt(v.date)}{v.comment ? ` · «${v.comment}»` : ""}</span> : <span className="muted">ждёт</span>}</li>); })}</ul>
        {pending && <div className="small muted">Пока заявка согласуется, тариф продаётся. Действующие абоненты после снятия остаются на своём тарифе и цене.</div>}
      </>}
      {pending && mine.length > 0 && (iAsked || iVoted
        ? <div className="small muted">{iAsked ? "Заявку подали вы: согласует другой сотрудник" : "Вы уже поставили визу на эту заявку"}</div>
        : <div className="stack appr__a">
            <input className="appr__in" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Комментарий (при отказе обязателен)" aria-label="Комментарий к снятию" />
            <div className="row">
              {mine.map((r) => <button key={r.role} className="btn sm pri" disabled={act.busy} onClick={() => visa(r.role, r.label, "approved")}>{r.role === "head" ? "Утвердить снятие" : `Одобрить снятие · ${r.label}`}</button>)}
              <button className="btn sm" disabled={act.busy} onClick={() => visa(mine[0].role, mine[0].label, "rejected")}>Отклонить</button>
            </div>
          </div>)}
      {!pending && st === "approved" && (can("catalog") || can("catalogApproveHead")) && (open
        ? <div className="stack appr__a">
            <div className="row"><label className="small muted">Снять с</label><input type="date" className="appr__in" value={on} onChange={(e) => setOn(e.target.value)} aria-label="Дата снятия с продажи" /><span className="small muted">пусто — сегодня</span></div>
            <input className="appr__in" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Причина снятия с продажи" aria-label="Причина снятия с продажи" />
            <div className="row"><button className="btn sm pri" disabled={act.busy} onClick={ask}>Отправить заявку на снятие</button><button className="btn sm" onClick={() => setOpen(false)}>Отмена</button></div>
            <div className="small muted">Согласуют финансы и техника, утверждает руководитель коммерческого блока</div>
          </div>
        : <div className="row"><button className="btn sm" onClick={() => setOpen(true)}>Снять с продажи…</button></div>)}
      <FormError err={act.err} />
    </div>
  );
}

/** E3: a new price of a tariff on sale on its approval route — finance, then the head of the commercial unit (TMF620 PATCH /productOfferingPrice) */
const PRICE_LABEL: Record<string, string> = { pendingReview: "Ждёт финансы", pendingFinal: "Ждёт руководителя", approved: "Утверждена", rejected: "Отклонена" };
const PRICE_TONE: Record<string, string> = { pendingReview: "warn", pendingFinal: "warn", approved: "ok", rejected: "bad" };
const PRICE_VISAS = [{ role: "finance", fn: "catalogApproveFinance", label: "Финансы", stage: "pendingReview" }, { role: "head", fn: "catalogApproveHead", label: "Руководитель", stage: "pendingFinal" }];
function PriceProposals({ t }: { t: any }) {
  const act = useAction();
  const [comment, setComment] = useState("");
  const list: any[] = t?.priceProposals ?? [];
  if (!list.length) return null;
  const me = auth.user?.login;
  return <>{list.map((p) => {
    const author = (p.approval ?? []).find((v: any) => v.role === "author")?.party;
    const visaOf = (role: string) => [...(p.approval ?? [])].reverse().find((v: any) => v.role === role);
    const mine = PRICE_VISAS.find((r) => r.stage === p.approvalStatus && can(r.fn));
    const iAmAuthor = !!me && author?.login === me;
    const iVoted = !!me && (p.approval ?? []).some((v: any) => v.role !== "author" && v.party?.login === me);
    const decide = (decision: "approved" | "rejected") => {
      if (!mine) return;
      if (decision === "rejected" && !comment.trim()) return act.fail("Отказ — с комментарием: почему цена не подходит");
      const entry = { role: mine.role, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) };
      return act.run(() => call("PATCH", `${T.catalog}/productOfferingPrice/${encodeURIComponent(p.popId)}`, { approval: [...(p.approval ?? []), entry] }))
        .then((r) => { if (r) { toast(`«${t.name}»: новая цена ${kzt(p.amountMinor)} — ${decision === "approved" ? (mine.role === "head" ? "утверждена" : "виза финансов") : "отклонена"}`); setComment(""); } });
    };
    return (
      <div key={p.popId} className="appr">
        <div className="tlink__row"><span>Новая цена <b>{kzt(p.amountMinor)}</b> с {d(p.from)} · <span className="mono">v{p.version}</span></span><Pill tone={PRICE_TONE[p.approvalStatus] ?? ""}>{PRICE_LABEL[p.approvalStatus] ?? p.approvalStatus}</Pill></div>
        <ul className="versions appr__v">
          {author && <li><span>·</span> Автор <span className="muted">{author.name} · {dt((p.approval ?? [])[0]?.date)}</span></li>}
          {PRICE_VISAS.map((r) => { const v = visaOf(r.role); return (
            <li key={r.role} className={v?.decision === "approved" ? "cur" : ""}><span>{v?.decision === "approved" ? "✓" : v?.decision === "rejected" ? "✗" : "·"}</span> {r.label}
              {v ? <span className="muted">{v.party?.name} · {dt(v.date)}{v.comment ? ` · «${v.comment}»` : ""}</span> : <span className="muted">ждёт</span>}</li>); })}
        </ul>
        {p.approvalStatus === "rejected" && p.statusReason && <div className="small" role="note">Причина отказа: {p.statusReason}. Предложите цену заново кнопкой «Новая цена с даты».</div>}
        {mine && (iAmAuthor || iVoted
          ? <div className="small muted">{iAmAuthor ? "Вы автор новой цены: согласует другой сотрудник" : "Вы уже поставили визу на эту цену: следующую ставит другой сотрудник (E2)"}</div>
          : <div className="stack appr__a">
              <input className="appr__in" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Комментарий (при отказе обязателен)" aria-label="Комментарий к решению по цене" />
              <div className="row">
                <button className="btn sm pri" disabled={act.busy} onClick={() => decide("approved")}>{mine.role === "head" ? "Утвердить цену" : "Одобрить · Финансы"}</button>
                <button className="btn sm" disabled={act.busy} onClick={() => decide("rejected")}>Отклонить</button>
              </div>
            </div>)}
        <FormError err={act.err} />
      </div>
    );
  })}</>;
}

/** H2 (решения PO 15.12 и 21.12): перевод действующих абонентов на новую цену — заказ TMF622 category priceChange.
 *  Продакт выбирает версию цены и абонентов → визы финансов и юриста → руководитель; абонент получает уведомление за срок F2,
 *  цена меняется с его расчётного дня. Договор 12/24/36 до конца не переводится (F1). src/domain/priceChange.ts */
const PC_LABEL: Record<string, string> = { pendingReview: "Ждёт финансы и юриста", pendingFinal: "Ждёт руководителя", approved: "Утверждён", rejected: "Отклонён" };
const PC_STATE: Record<string, string> = { held: "на согласовании", inProgress: "исполняется", completed: "исполнен", partial: "исполнен частично", failed: "не исполнен", rejected: "отклонён", cancelled: "пропущена" };
const PC_TONE: Record<string, string> = { pendingReview: "warn", pendingFinal: "warn", approved: "ok", rejected: "bad" };
const PC_VISAS = [{ role: "finance", fn: "catalogApproveFinance", label: "Финансы", stage: "pendingReview" }, { role: "legal", fn: "catalogApproveLegal", label: "Юрист", stage: "pendingReview" },
  { role: "head", fn: "catalogApproveHead", label: "Руководитель", stage: "pendingFinal" }];
function PriceChanges({ t }: { t: any }) {
  const launched = /^(launched|active)$/i.test(t?.lifecycleStatus ?? "");
  const allowed = can("catalog") || PC_VISAS.some((r) => can(r.fn));
  const { data, reload } = useData<any[]>(launched && allowed && t?.id ? `${D}/tariffs/${encodeURIComponent(t.id)}/price-changes` : null, [t?.versions?.length]);
  const [modal, setModal] = useState<ReactNode>(null);
  if (!launched || !allowed) return null;
  const list = (data ?? []).filter((x, i) => x.state !== "rejected" || i === 0).slice(0, 2);
  const open = (data ?? []).some((x) => ["held", "inProgress"].includes(x.state));
  return (
    <>
      {list.map((x) => <PriceChangeItem key={x.id} t={t} x={x} reload={reload} />)}
      {can("catalog") && (t.versions?.length ?? 0) > 1 && !open && <div className="row">
        <button className="btn sm" onClick={() => setModal(<PriceChangeModal t={t} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />)}>Перевести абонентов на новую цену…</button></div>}
      {modal}
    </>
  );
}
function PriceChangeItem({ t, x, reload }: { t: any; x: any; reload: () => void }) {
  const act = useAction();
  const [comment, setComment] = useState("");
  const [more, setMore] = useState(false);
  const me = auth.user?.login;
  const author = (x.approval ?? []).find((v: any) => v.role === "author")?.party;
  const visaOf = (role: string) => [...(x.approval ?? [])].reverse().find((v: any) => v.role === role);
  const mine = PC_VISAS.filter((r) => r.stage === x.approvalStatus && can(r.fn) && visaOf(r.role)?.decision !== "approved");
  const iAmAuthor = !!me && author?.login === me, iVoted = !!me && (x.approval ?? []).some((v: any) => v.role !== "author" && v.party?.login === me);
  const decide = (r: { role: string; label: string }, decision: "approved" | "rejected") => {
    if (decision === "rejected" && !comment.trim()) return act.fail("Отказ — с комментарием: почему переводить нельзя");
    const entry = { role: r.role, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) };
    return act.run(() => call("PATCH", `/tmf-api/productOrderingManagement/v4/productOrder/${encodeURIComponent(x.id)}`, { approval: [...(x.approval ?? []), entry] }))
      .then((res) => { if (res) { toast(`Перевод ${x.id}: ${decision === "approved" ? (r.role === "head" ? "утверждён, абоненты уведомлены" : `виза «${r.label}»`) : "отклонён"}`); setComment(""); reload(); } });
  };
  const items: any[] = x.items ?? [];
  const by = (s: string) => items.filter((i) => i.state === s).length;
  const dates = [...new Set(items.filter((i) => !["cancelled", "rejected"].includes(i.state)).map((i) => i.date))].sort();
  return (
    <div className="appr">
      <div className="tlink__row"><span>Перевод абонентов на <b>{kzt(x.newMinor)}</b> · <span className="mono">{x.id}</span></span><Pill tone={PC_TONE[x.approvalStatus] ?? ""}>{PC_LABEL[x.approvalStatus] ?? x.approvalStatus}</Pill></div>
      <div className="small muted">{items.length} подписок · {PC_STATE[x.state] ?? x.state}{dates.length ? ` · с ${d(dates[0])}${dates.length > 1 ? ` по ${d(dates[dates.length - 1])}` : ""} (расчётный день каждого)` : ""}
        {x.state !== "held" && x.state !== "rejected" ? ` · переведено ${by("completed")}, ждут ${by("inProgress")}${by("cancelled") ? `, пропущено ${by("cancelled")}` : ""}` : ""}</div>
      <ul className="versions appr__v">
        {author && <li><span>·</span> Автор <span className="muted">{author.name} · {dt((x.approval ?? [])[0]?.date)}</span></li>}
        {PC_VISAS.map((r) => { const v = visaOf(r.role); return (
          <li key={r.role} className={v?.decision === "approved" ? "cur" : ""}><span>{v?.decision === "approved" ? "✓" : v?.decision === "rejected" ? "✗" : "·"}</span> {r.label}
            {v ? <span className="muted">{v.party?.name} · {dt(v.date)}{v.comment ? ` · «${v.comment}»` : ""}</span> : <span className="muted">ждёт</span>}</li>); })}
      </ul>
      <button className="btn sm" onClick={() => setMore(!more)}>{more ? "Скрыть абонентов" : "Абоненты"}</button>
      {more && <ul className="versions">{items.map((i) => <li key={i.productId}><span className="mono">{i.accountId}</span> {i.productId} <span className="muted">{i.was ?? ""} → {kzt(x.newMinor)} с {d(i.date)} · {PC_STATE[i.state] ?? i.state}</span></li>)}
        {(x.note ?? []).filter((n: any) => /пропущена|не исполнена/.test(n.text)).map((n: any, k: number) => <li key={`n${k}`} className="small muted">{n.text}</li>)}</ul>}
      {mine.length > 0 && (iAmAuthor || iVoted
        ? <div className="small muted">{iAmAuthor ? "Вы автор перевода: согласует другой сотрудник" : "Вы уже поставили визу на этот перевод"}</div>
        : <div className="stack appr__a">
            <input className="appr__in" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Комментарий (при отказе обязателен)" aria-label="Комментарий к переводу на новую цену" />
            <div className="row">
              {mine.map((r) => <button key={r.role} className="btn sm pri" disabled={act.busy} onClick={() => decide(r, "approved")}>{r.role === "head" ? "Утвердить перевод" : `Одобрить · ${r.label}`}</button>)}
              <button className="btn sm" disabled={act.busy} onClick={() => decide(mine[0], "rejected")}>Отклонить</button>
            </div>
          </div>)}
      <FormError err={act.err} />
    </div>
  );
}
function PriceChangeModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const versions: any[] = t.versions ?? [];
  const [pop, setPop] = useState<string>(versions[versions.length - 1]?.popId ?? "");
  const [from, setFrom] = useState("");
  const [off, setOff] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const act = useAction();
  const { data: pv, error } = useData<any>(pop ? `${D}/tariffs/${encodeURIComponent(t.id)}/price-change?pop=${encodeURIComponent(pop)}${from ? `&from=${from}` : ""}` : null);
  const rows: any[] = pv?.rows ?? [];
  const picked = rows.filter((r) => r.eligible && !off.has(r.productId));
  const delta = picked.reduce((a, r) => a + (r.newMinor - (r.currentMinor ?? 0)), 0);
  const toggle = (id: string) => setOff((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const submit = async (e: any) => {
    e.preventDefault();
    if (!picked.length) return act.fail("Некого переводить: выберите хотя бы одного абонента");
    const r = await act.run((key) => post<any>(`${D}/tariffs/${encodeURIComponent(t.id)}/price-changes`, { popId: pop, notBefore: pv?.notBefore, productIds: picked.map((x) => x.productId), ...(reason.trim() ? { reason: reason.trim() } : {}) }, key));
    if (r?.id) { toast(`Перевод ${r.id} на ${kzt(pv?.newMinor)}: ${picked.length} подписок отправлен на согласование`); onDone(); }
  };
  return (
    <Modal title={`Перевод на новую цену · ${t.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="small muted">Действующие абоненты остаются на своей цене, пока их не перевели (F1). Перевод согласуют финансы и юрист, утверждает руководитель коммерческого блока.
          Абонент получает уведомление сразу после утверждения; новая цена — с его расчётного дня, не раньше чем через {pv?.noticeDays ?? "…"} дн. (срок задаёт юрист). Договор 12/24/36 мес до конца не переводится.</div>
        <Field label="Новая цена"><select value={pop} onChange={(e) => { setPop(e.target.value); setOff(new Set()); }}>
          {versions.map((v: any) => <option key={v.popId} value={v.popId}>v{v.version} · {kzt(v.amountMinor)} с {d(v.from)}{v.current ? " (действует)" : ""}</option>)}</select></Field>
        <Field label="Не раньше" hint={pv ? `самое раннее ${d(pv.notBefore)}` : undefined}><input type="date" value={from || pv?.notBefore || ""} min={pv?.notBefore} onChange={(e) => setFrom(e.target.value)} /></Field>
        {error && <div className="small" role="alert">{error}</div>}
        {pv && <>
          <div className="small"><b>{picked.length}</b> из {rows.length} подписок · выручка {delta >= 0 ? "+" : "−"}{kzt(Math.abs(delta))}/мес</div>
          <div className="pcm__list"><ul className="versions">{rows.map((r) => (
            <li key={r.productId} className={r.eligible ? "" : "muted"}>
              <label><input type="checkbox" disabled={!r.eligible} checked={r.eligible && !off.has(r.productId)} onChange={() => toggle(r.productId)} /> <span className="mono">{r.accountId}</span> {r.customer ?? ""}</label>
              <span className="muted"> {r.currentMinor == null ? "—" : kzt(r.currentMinor)} → {kzt(r.newMinor)}{r.contractMonths ? ` · договор ${r.contractMonths} мес` : ""}{r.eligible ? ` · с ${d(r.date)}` : ` · ${r.reason}`}</span>
            </li>))}</ul></div>
        </>}
        <Field label="Основание" hint="для согласующих и журнала"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: индексация 2027" /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy || !picked.length}>Отправить на согласование</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

/** one card per plan: the price, the speed and OSS profile, the contract terms on offer */
function PlanCard({ plan, all, onPrice }: { plan: string; all: any[]; onPrice: (t: any) => void }) {
  const base = all.find((x) => x.id === `PO-DAL${plan}`);
  if (!base) return null;
  const v = cur(base);
  return (
    <div className="card tariff tlink">
      <div className="tariff__h"><div><b>{base.name}</b><div className="small muted">Интернет GPON {base.speed} Мбит/с{base.profile ? ` · профиль ${base.profile}` : ""} · срок договора фиксирует цену</div></div>{onRoute(base) ? <Pill tone={APPROVAL_TONE[base.approvalStatus] ?? ""}>{APPROVAL_LABEL[base.approvalStatus] ?? base.approvalStatus}</Pill> : base.availableFrom && !base.versions?.some((x: any) => x.current) ? <Pill tone="info">{`продажи с ${d(base.availableFrom)}`}</Pill> : base.isSellable ? <Pill tone="ok">в продаже</Pill> : <Pill>{base.lifecycleStatus}</Pill>}</div>
      <div className="tariff__p">{kzt(v?.amountMinor)}<span>/мес с НДС 16 % · без НДС {kzt(v?.netMinor)}</span></div>
      {base.promotion && v ? <div className="tlink__row tlink__promo" title={`${base.promotion.id} · ${base.promotion.popId}`}><span>{`Акция ${base.promotion.id}: −${base.promotion.percentage}% первые ${base.promotion.months} мес`}</span>
        <b>{kzt(base.promotion.promoPriceMinor ?? v.amountMinor)}</b></div> : null}
      {(base.discounts ?? []).filter((x: any) => /^POP-PROMO-/.test(x.popId)).length > 1 ? <ul className="versions" aria-label="Версии цены акции">{(base.discounts ?? []).filter((x: any) => /^POP-PROMO-/.test(x.popId)).map((x: any) => <li key={x.popId} className={x.popId === base.promotion?.popId ? "cur" : ""} title={x.popId}><span className="mono">акция v{x.version}</span> <span className="muted">с {d(x.from)}{x.to ? ` по ${d(x.to)}` : ""}</span>{x.popId === base.promotion?.popId && <Pill tone="info">действует</Pill>}</li>)}</ul> : null}
      <div className="tlink__row"><span>Сроки договора</span><span className="small" style={{ textAlign: "right" }}>{(base.termList ?? []).map((m: number) => TERM_LABEL[m] ?? `${m} мес`).join(" · ") || "—"}</span></div>
      <ul className="versions">{base.versions.map((x: any) => <li key={x.popId} className={x.current ? "cur" : ""}><span className="mono">v{x.version}</span> {kzt(x.amountMinor)} <span className="muted">с {d(x.from)}{x.to ? ` по ${d(x.to)}` : ""}</span>{x.current && <Pill tone="info">действует</Pill>}</li>)}</ul>
      <ApprovalPanel t={base} />
      <PriceProposals t={base} /><PriceChanges t={base} />
      <div className="row"><button hidden={!can("catalog")} className="btn sm" onClick={() => onPrice(base)}><Icon name="edit" />Новая цена с даты</button><span className="small muted mono">{base.id}</span></div>
    </div>
  );
}
const cur = (t: any) => t?.versions?.find((v: any) => v.current) ?? t?.versions?.[t.versions.length - 1];

function TariffCard({ t, all, onPrice }: { t: any; all: any[]; onPrice: (t: any) => void }) {
  const v = cur(t);
  const packs = all.filter((b) => b.isSellable && b.bundle?.[0]?.id === t.id);
  const parts = (b: any) => b.bundle.map((x: any) => { const o = all.find((y) => y.id === x.id); return `${(o?.name ?? x.name ?? x.id).replace(/^Dala\s+/, "").replace(/ — .*/, "")} ${kzt(cur(o)?.amountMinor)}`; }).join(" + ");
  return (
    <div className="card tariff tlink">
      <div className="tariff__h"><div><b>{t.id === "PO-PILOT-TEST" ? "Пилотный тариф" : `GPON ${t.profile?.replace(/\D/g, "") ?? ""} Мбит/с`}</b><div className="small muted">{t.name}{t.profile ? ` · профиль ${t.profile}` : ""}</div></div>{t.isSellable ? <Pill tone="ok">в продаже</Pill> : <Pill>{t.lifecycleStatus}</Pill>}</div>
      <div className="tariff__p">{kzt(v?.amountMinor)}<span>/мес с НДС 16 % · без НДС {kzt(v?.netMinor)}</span></div>
      {t.id === "NET-1" ? <div className="small muted">{t.description}</div> : <>
        {t.termList?.length ? <div className="tlink__row"><span>Договор 1–3 года</span><b>{kzt(v?.amountMinor)}</b></div> : <div className="tlink__row"><span>Без срока договора</span><b>{kzt(v?.amountMinor)}</b></div>}
        {t.noContract && <div className="tlink__row"><span>Без договора</span><b>{kzt(t.noContract.amountMinor)}</b></div>}
        {packs.map((b) => <div key={b.id} className="tlink__row tlink__pack" title={`= ${parts(b)}`}><span>{b.category === "Всё в одном" ? "Всё в одном (+ ТВ + SIM)" : "+ ТВ"}<small>= {parts(b)}</small></span><b>{kzt(cur(b)?.amountMinor)}</b></div>)}
      </>}
      <ul className="versions">{t.versions.map((x: any) => <li key={x.popId} className={x.current ? "cur" : ""}><span className="mono">v{x.version}</span> {kzt(x.amountMinor)} <span className="muted">с {d(x.from)}{x.to ? ` по ${d(x.to)}` : ""}</span>{x.current && <Pill tone="info">действует</Pill>}</li>)}</ul>
      <ApprovalPanel t={t} />
      <PriceProposals t={t} /><PriceChanges t={t} />
      <div className="row">{t.id !== "NET-1" && <button hidden={!can("catalog")} className="btn sm" onClick={() => onPrice(t)}><Icon name="edit" />Новая цена с даты</button>}<span className="small muted mono">{t.id}</span></div>
    </div>
  );
}

/** TMF671 Promotion register: who gets it, on which tariffs, the discount, dates, status; 15.12 — new / edit from the console (right «Каталог») */
const PROMO_SEGMENT: Record<string, string> = { newConnection: "Новые подключения" };
/** «Dalacom 100 — все сроки; Dalacom 200 — 24, 36 мес»: the chosen offerings grouped by tariff */
function tariffSummary(ids: string[], offs: any[]) {
  const by = new Map<string, { all: number; on: number[] }>();
  for (const o of offs) { const g = by.get(o.name) ?? { all: 0, on: [] }; g.all++; if (ids.includes(o.id)) g.on.push(o.termMonths); by.set(o.name, g); }
  const parts = [...by].filter(([, g]) => g.on.length).map(([n, g]) => `${n.replace(/^Dalacom\s+/, "Dalacom ")}${g.on.length === g.all ? "" : ` — ${g.on.sort((a, b) => a - b).map((m) => TERM_LABEL[m] ?? `${m} мес`).join(", ")}`}`);
  const unknown = ids.filter((id) => !offs.some((o) => o.id === id)).length;
  return parts.length ? parts.join(" · ") + (unknown ? ` · ещё ${unknown} (сняты с продажи)` : "") : unknown ? `${unknown} (сняты с продажи)` : "—";
}
/** tariffs × contract terms as a grid of ticks: one row per tariff, «все» ticks its terms */
function TariffPicker({ offs, value, onChange }: { offs: any[]; value: string[]; onChange: (v: string[]) => void }) {
  const names = [...new Set(offs.map((o) => o.name))];
  const terms = [...new Set(offs.map((o) => o.termMonths))].sort((a, b) => a - b);
  const set = new Set(value);
  const cols = `minmax(140px, 1.6fr) repeat(${terms.length}, minmax(64px, 1fr)) 72px`;
  const flip = (ids: string[], on: boolean) => { const n = new Set(set); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); onChange([...n]); };
  return (
    <div className="tpick" role="group" aria-label="Тарифы">
      <div className="tpick__r tpick__h" style={{ gridTemplateColumns: cols }}><span>Тариф</span>{terms.map((m) => <span key={m}>{TERM_LABEL[m] ?? `${m} мес`}</span>)}<span /></div>
      {names.map((n) => { const row = offs.filter((o) => o.name === n), all = row.every((o) => set.has(o.id));
        return <div key={n} className="tpick__r" style={{ gridTemplateColumns: cols }}><b>{n}</b>
          {terms.map((m) => { const o = row.find((x) => x.termMonths === m);
            return <span key={m}>{o ? <label className="tpick__c" title={`${n} · ${TERM_LABEL[m] ?? m}${o.speed ? ` · ${o.speed} Мбит/с` : ""}`}><input type="checkbox" checked={set.has(o.id)} onChange={(e) => flip([o.id], e.target.checked)} aria-label={`${n}, ${TERM_LABEL[m] ?? m}`} />{o.speed ? <small>{o.speed}</small> : null}</label> : <span className="muted">—</span>}</span>; })}
          <button type="button" className="btn sm" onClick={() => flip(row.map((o) => o.id), !all)}>{all ? "Снять" : "Все"}</button></div>; })}
      <div className="row small"><button type="button" className="btn sm" onClick={() => onChange(offs.map((o) => o.id))}>Выбрать все тарифы</button><button type="button" className="btn sm" onClick={() => onChange([])}>Снять все</button><span className="muted">выбрано {value.filter((id) => offs.some((o) => o.id === id)).length} из {offs.length}; под галочкой — скорость, Мбит/с</span></div>
    </div>
  );
}

function PromoModal({ promo, onClose }: { promo?: any; onClose: () => void }) {
  const { data: ed } = useData<any>(`${D}/promotions/editor`);
  const p = promo ? ed?.promotions?.find((x: any) => x.id === promo.id) ?? promo : null;
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (ed && !f) setF(p ? { name: p.name, offerings: p.offerings, minTermMonths: p.minTermMonths, lastDay: p.lastDay ?? "" }
    : { name: "", percentage: "", months: "", segment: "newConnection", minTermMonths: 0, from: "", lastDay: "", offerings: [] }); }, [ed]);
  const act = useAction();
  if (!ed || !f) return <Modal title={p ? `Акция ${p.id}` : "Новая акция"} onClose={onClose}><div className="muted">Загружаем каталог…</div></Modal>;
  const up = (k: string, v: any) => setF({ ...f, [k]: v });
  const submit = async (e: any) => {
    e.preventDefault();
    const body = p ? { name: f.name, offerings: f.offerings, minTermMonths: Number(f.minTermMonths), lastDay: f.lastDay || null }
      : { name: f.name, percentage: Number(f.percentage), months: Number(f.months), segment: f.segment, minTermMonths: Number(f.minTermMonths), from: f.from || undefined, lastDay: f.lastDay || null, offerings: f.offerings };
    const r = await act.run((key) => post(p ? `${D}/promotions/${p.id}` : `${D}/promotions`, body, key));
    if (r) { toast(p ? `Акция ${p.id} сохранена` : `Акция ${(r as any).id} создана`); onClose(); }
  };
  return (
    <Modal title={p ? `Акция ${p.id}` : "Новая акция"} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Название"><input value={f.name} onChange={(e) => up("name", e.target.value)} required minLength={3} maxLength={80} placeholder="Как увидит абонент" /></Field>
        {p ? <div className="small muted">Скидка −{p.percentage}% на {p.months} мес. с подключения, с {d(p.from)}. Процент и срок скидки у действующей акции не меняются: для этого создайте новую акцию, а эту завершите датой — подключённые абоненты доработают свою скидку.</div>
          : <div className="grid g3">
            <Field label="Скидка, %"><input inputMode="numeric" value={f.percentage} onChange={(e) => up("percentage", e.target.value.replace(/\D/g, ""))} required /></Field>
            <Field label="Сколько месяцев"><input inputMode="numeric" value={f.months} onChange={(e) => up("months", e.target.value.replace(/\D/g, ""))} required /></Field>
            <Field label="Кому"><select value={f.segment} onChange={(e) => up("segment", e.target.value)}>{Object.entries(ed.segments ?? PROMO_SEGMENT).map(([k, v]) => <option key={k} value={k}>{String(v)}</option>)}</select></Field>
          </div>}
        <div className="grid g3">
          <Field label="Договор от"><select value={f.minTermMonths} onChange={(e) => up("minTermMonths", Number(e.target.value))}><option value={0}>любой срок</option><option value={12}>12 мес</option><option value={24}>24 мес</option><option value={36}>36 мес</option></select></Field>
          {!p && <Field label="Начало"><input type="date" value={f.from} onChange={(e) => up("from", e.target.value)} /></Field>}
          <Field label="Последний день" hint="пусто — без срока"><input type="date" value={f.lastDay} onChange={(e) => up("lastDay", e.target.value)} /></Field>
        </div>
        <Field label="На каких тарифах действует"><TariffPicker offs={ed.offerings} value={f.offerings} onChange={(v) => up("offerings", v)} /></Field>
        {p && <div className="small muted">Убрали тариф — новые подключения на нём акцию не получат; уже подключённые сохраняют свою скидку.</div>}
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy || !f.offerings.length}>{p ? "Сохранить" : "Создать акцию"}</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function OptionTariffsModal({ option, onClose }: { option: any; onClose: () => void }) {
  const { data: ed } = useData<any>(`${D}/promotions/editor`);
  const cur = ed?.options?.find((o: any) => o.id === option.id);
  const [v, setV] = useState<string[] | null>(null);
  useEffect(() => { if (cur && !v) setV(cur.offerings); }, [cur]);
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(`${D}/options/${option.id}/tariffs`, { offerings: v }, key));
    if (r) { toast(`«${option.name}»: тарифы сохранены`); onClose(); }
  };
  return (
    <Modal title={`${option.name} · на каких тарифах`} onClose={onClose}>
      {!ed || !v ? <div className="muted">Загружаем каталог…</div> : <form className="stack" onSubmit={submit}>
        <div className="small muted">Отметьте тарифы, к которым абонент может подключить «{option.name}». Уже подключённые опции не отключаются.{!cur?.custom ? " Сейчас — все тарифы конвергентного пакета." : ""}</div>
        <TariffPicker offs={ed.offerings} value={v} onChange={setV} />
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>Сохранить</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>}
    </Modal>
  );
}

function Promotions({ tick, onModal }: { tick: number; onModal: (m: ReactNode) => void }) {
  const { data } = useData<any[]>("/tmf-api/promotionManagement/v4/promotion", [tick]);
  const { data: tariffs } = useData<any[]>(`${D}/tariffs`, [tick]);
  const offs = (tariffs ?? []).filter((t) => t.category !== "Опции" && !t.isBundle && t.id !== "NET-1" && t.isSellable).map((t) => ({ id: t.id, name: t.name, termMonths: t.termMonths ?? 0 }));
  const close = () => onModal(null);
  const { data: hz } = useData<any>(`${D}/health`, [tick]);
  const today = String(hz?.businessDate ?? new Date().toISOString().slice(0, 10));   // бизнес-дата биллинга (в симуляции сдвинута)
  return (
    <div className="card">
      <h3><Icon name="catalog" />Акции<span className="grow" /><button hidden={!can("catalog")} className="btn sm pri" onClick={() => onModal(<PromoModal onClose={close} />)}><Icon name="plus" />Новая акция</button></h3>
      {!data?.length ? <div className="muted small">Акций нет</div> : <Tw><table className="rows"><thead><tr><th>Акция</th><th>Кому и на каких тарифах</th><th>Скидка</th><th>Действует</th><th>Статус</th><th /></tr></thead><tbody>
        {data.map((x) => { const c = (x.pattern?.[0]?.criteriaGroup ?? []).flatMap((g: any) => g.criteria ?? []); const a = (x.pattern?.[0]?.action ?? []).filter((y: any) => y.actionType === "discount");
          const seg = c.find((y: any) => y.criteriaParameter === "customerSegment")?.criteriaValue, ids = c.filter((y: any) => y.criteriaParameter === "productOffering.id").map((y: any) => String(y.criteriaValue));
          const minTerm = Number(c.find((y: any) => y.criteriaParameter === "productOfferingTerm.months.min")?.criteriaValue ?? 0);
          const end = x.validFor?.endDateTime ? String(x.validFor.endDateTime).slice(0, 10) : null, start = x.validFor?.startDateTime ? String(x.validFor.startDateTime).slice(0, 10) : null;
          const ended = /retired/i.test(x.lifecycleStatus ?? "") || (end && end <= today), planned = start && start > today;
          return <tr key={x.id}>
            <td><b>{x.name}</b><div className="small muted mono">{x.id}</div></td>
            <td>{PROMO_SEGMENT[seg] ?? seg ?? "—"}{minTerm ? ` · договор от ${minTerm} мес` : " · любой срок"}<div className="small muted">{ids.length ? tariffSummary(ids, offs) : "все тарифы"}</div></td>
            <td>{a.length ? `−${a[0].actionValue}%` : "—"}</td>
            <td>{start ? `с ${d(start)}` : "—"}{end ? ` по ${d(new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10))}` : " · без срока"}</td>
            <td>{ended ? <Pill>завершена</Pill> : planned ? <Pill tone="info">запланирована</Pill> : <Pill tone="ok">действует</Pill>}</td>
            <td>{!ended && <button hidden={!can("catalog")} className="btn sm" onClick={() => onModal(<PromoModal promo={{ id: x.id, name: x.name }} onClose={close} />)}><Icon name="edit" />Изменить</button>}</td>
          </tr>; })}
      </tbody></table></Tw>}
    </div>
  );
}

/* ═══ 15.12: опции — единый каталог продуктов (TMF620): новая опция, способ предоставления, профиль активации, публикация ═══ */
const OPT_STATE: Record<string, [string, string]> = { "In design": ["черновик", ""], Launched: ["в продаже", "ok"], Retired: ["снята с продажи", ""] };
function OptionsCard({ tick, tariffs, onModal, onPrice }: { tick: number; tariffs: any[]; onModal: (m: ReactNode) => void; onPrice: (o: any) => void }) {
  const { data: cat } = useData<any>(can("catalog") ? `${D}/options/catalog` : null, [tick]);
  const close = () => onModal(null);
  const offs = tariffs.filter((t) => t.category !== "Опции" && !t.isBundle && t.id !== "NET-1" && t.isSellable).map((t) => ({ id: t.id, name: t.name, termMonths: t.termMonths ?? 0 }));
  const list = (cat?.options ?? tariffs.filter((t) => t.category === "Опции" && t.isSellable).map((t) => ({ id: t.id, name: t.name, lifecycleStatus: "Launched", mode: t.fulfilment ?? "none" }))) as any[];
  const pub = async (o: any, on: boolean) => { try { await post(`${D}/options/${o.id}/publish`, { on }); toast(on ? `«${o.name}» опубликована` : `«${o.name}» снята с продажи`); refresh(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <div className="card">
      <h3><Icon name="plus" />Опции<span className="grow" />
        <button hidden={!can("catalog")} className="btn sm" onClick={() => onModal(<ProfilesModal onClose={close} />)}><Icon name="layers" />Профили активации</button>
        <button hidden={!can("catalog")} className="btn sm pri" onClick={() => onModal(<OptionModal onClose={close} />)}><Icon name="plus" />Новая опция</button></h3>
      <div className="small muted" style={{ marginBottom: 10 }}>Подключаются к интернету Dalacom; итог = сумма. Опция с технической активацией начисляется только после подтверждения, что услуга предоставлена.</div>
      <div className="grid g3">{list.map((x) => { const t = tariffs.find((y) => y.id === x.id) ?? {}; const st = OPT_STATE[x.lifecycleStatus] ?? [x.lifecycleStatus, ""];
        return <div key={x.id} className="tlink__opt optc"><div>
          <div className="optc__h"><b>{x.name}</b><Pill tone={st[1]}>{st[0]}</Pill></div>
          <div className="small muted">{t.description ?? x.description}</div>
          <div className="small"><span className="muted">Предоставление: </span>{cat?.modes?.[x.mode] ?? (x.mode === "none" ? "без технической активации" : x.mode)}{x.profile ? <span className="mono"> · {x.profile}</span> : null}</div>
          <div className="small"><span className="muted">Доступна на: </span>{t.addOnFor?.length ? tariffSummary(t.addOnFor, offs) : "ни одном тарифе"}</div>
          {x.blocker && <div className="small optc__warn"><Icon name="alert" />{x.blocker}</div>}<PriceProposals t={t} /><PriceChanges t={t} /></div>
          <div className="tlink__optp"><b>{t.versions ? kzt(cur(t)?.amountMinor) : "—"}</b><span className="small muted">/мес{x.maxQuantity > 1 ? ` · до ${x.maxQuantity} шт.` : ""}{x.trialDays ? ` · ${x.trialDays} дн. бесплатно` : ""}</span>
            {t.versions && <button hidden={!can("catalog")} className="btn sm" onClick={() => onPrice(t)}><Icon name="edit" />Цена</button>}
            <button hidden={!can("catalog")} className="btn sm" onClick={() => onModal(<OptionTariffsModal option={x} onClose={close} />)}><Icon name="layers" />Тарифы</button>
            {cat && !x.builtIn && <button hidden={!can("catalog")} className="btn sm" onClick={() => onModal(<OptionModal option={x} onClose={close} />)}><Icon name="edit" />Изменить</button>}
            {cat && !x.builtIn && (x.lifecycleStatus === "Launched"
              ? <button hidden={!can("catalog")} className="btn sm" onClick={() => pub(x, false)}>Снять с продажи</button>
              : <button hidden={!can("catalog")} className="btn sm pri" disabled={!!x.blocker} title={x.blocker ?? ""} onClick={() => pub(x, true)}>Опубликовать</button>)}
          </div></div>; })}</div>
    </div>
  );
}

function OptionModal({ option, onClose }: { option?: any; onClose: () => void }) {
  const { data: cat } = useData<any>(`${D}/options/catalog`);
  const [f, setF] = useState<any>(() => option ? { name: option.name, description: option.description, mode: option.mode, profile: option.profile ?? "", maxQuantity: option.maxQuantity, trialDays: option.trialDays }
    : { name: "", description: "", priceWithVat: "", validFrom: "", mode: "none", profile: "", maxQuantity: 1, trialDays: 0, offerings: [] as string[] });
  const act = useAction();
  const up = (k: string, v: any) => setF({ ...f, [k]: v });
  const profs = (cat?.profiles ?? []).filter((p: any) => p.mode === f.mode);
  const submit = async (e: any) => {
    e.preventDefault();
    const body = { ...f, maxQuantity: Number(f.maxQuantity), trialDays: Number(f.trialDays), profile: f.mode === "none" ? null : f.profile || null };
    const r = await act.run((key) => post(option ? `${D}/options/${option.id}` : `${D}/options`, body, key));
    if (r) { toast(option ? `«${f.name}» сохранена` : `Опция «${f.name}» создана как черновик — опубликуйте её, когда всё готово`); onClose(); }
  };
  return (
    <Modal title={option ? `Опция · ${option.name}` : "Новая опция"} onClose={onClose}>
      {!cat ? <div className="muted">Загружаем каталог…</div> : <form className="stack" onSubmit={submit}>
        <div className="grid g2">
          <Field label="Название"><input value={f.name} onChange={(e) => up("name", e.target.value)} required minLength={2} maxLength={60} /></Field>
          {!option && <Field label="Абонплата в месяц с НДС, ₸"><input inputMode="decimal" value={f.priceWithVat} onChange={(e) => up("priceWithVat", e.target.value)} required /></Field>}
        </div>
        <Field label="Описание для абонента"><input value={f.description} onChange={(e) => up("description", e.target.value)} maxLength={300} /></Field>
        <div className="grid g3">
          {!option && <Field label="Начало продаж" hint="пусто — сегодня"><input type="date" value={f.validFrom} onChange={(e) => up("validFrom", e.target.value)} /></Field>}
          <Field label="Сколько штук на лицевой счёт"><input inputMode="numeric" value={f.maxQuantity} onChange={(e) => up("maxQuantity", e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Пробный период, дней" hint="0 — без пробного периода"><input inputMode="numeric" value={f.trialDays} onChange={(e) => up("trialDays", e.target.value.replace(/\D/g, ""))} /></Field>
        </div>
        <Field label="Как предоставляется услуга">
          <div className="optm">{Object.entries(cat.modes).map(([k, v]) => <label key={k} className={`optm__i ${f.mode === k ? "on" : ""}`}><input type="radio" name="mode" checked={f.mode === k} onChange={() => setF({ ...f, mode: k, profile: "" })} /><span>{String(v)}</span></label>)}</div>
        </Field>
        {f.mode !== "none" && <Field label="Профиль активации" hint={profs.length ? "начисление — только после подтверждения предоставления" : "подходящего профиля нет: опцию можно сохранить черновиком, опубликовать — после настройки профиля"}>
          <select value={f.profile} onChange={(e) => up("profile", e.target.value)}><option value="">— не выбран —</option>{profs.map((p: any) => <option key={p.id} value={p.id}>{p.id} · {p.name}</option>)}</select></Field>}
        {!option && <Field label="На каких тарифах доступна"><TariffPicker offs={cat.offerings} value={f.offerings} onChange={(v) => up("offerings", v)} /></Field>}
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>{option ? "Сохранить" : "Создать черновик"}</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>}
    </Modal>
  );
}

function ProfilesModal({ onClose }: { onClose: () => void }) {
  const { data, reload } = useData<any>(`${D}/activation-profiles`);
  const [edit, setEdit] = useState<any>(null);
  const act = useAction();
  const blank = { name: "", mode: "oss", params: {}, simulate: { result: "success", stepSec: 2, failReason: "" } };
  const save = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(edit.id ? `${D}/activation-profiles/${edit.id}` : `${D}/activation-profiles`, edit, key));
    if (r) { toast(`Профиль ${(r as any).id} сохранён`); setEdit(null); act.reset(); reload(); }
  };
  return (
    <Modal title="Профили активации" onClose={onClose}>
      {!data ? <div className="muted">Загружаем…</div> : !edit ? <div className="stack">
        <div className="small muted">Профиль говорит, как предоставить техническую опцию: код услуги в OSS, оборудование и вид работ, внешний сервис или оператор. На демо-стенде предоставление — симуляция: шаги со статусами и исход «успех» или «ошибка» по профилю; команды во внешние системы не отправляются.</div>
        {data.profiles.length ? <Tw><table className="rows"><thead><tr><th>Профиль</th><th>Способ</th><th>Параметры</th><th>Симуляция</th><th /></tr></thead><tbody>
          {data.profiles.map((p: any) => <tr key={p.id}><td><b>{p.name}</b><div className="small muted mono">{p.id}</div></td><td>{data.modes[p.mode]}</td>
            <td className="small">{(data.fields[p.mode] ?? []).map(([k, l]: any) => p.params[k] ? <div key={k}><span className="muted">{l}: </span>{p.params[k]}</div> : null)}</td>
            <td className="small">{p.simulate.result === "success" ? <Pill tone="ok">успех</Pill> : <Pill tone="bad">ошибка</Pill>}<div className="muted">шаг {p.simulate.stepSec} с</div></td>
            <td><button className="btn sm" onClick={() => setEdit(JSON.parse(JSON.stringify(p)))}><Icon name="edit" />Изменить</button></td></tr>)}</tbody></table></Tw> : <Empty>Профилей пока нет</Empty>}
        <div className="row"><button className="btn pri" onClick={() => setEdit(blank)}><Icon name="plus" />Новый профиль</button><button className="btn" onClick={onClose}>Закрыть</button></div>
      </div> : <form className="stack" onSubmit={save}>
        <div className="grid g2">
          <Field label="Название"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required minLength={3} /></Field>
          <Field label="Способ предоставления"><select value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value, params: {} })}>{Object.entries(data.modes).filter(([k]) => k !== "none").map(([k, v]) => <option key={k} value={k}>{String(v)}</option>)}</select></Field>
        </div>
        <div className="grid g2">{(data.fields[edit.mode] ?? []).map(([k, l]: any) => <Field key={k} label={l}><input value={edit.params[k] ?? ""} onChange={(e) => setEdit({ ...edit, params: { ...edit.params, [k]: e.target.value } })} /></Field>)}</div>
        <div className="grid g3">
          <Field label="Симуляция: исход"><select value={edit.simulate.result} onChange={(e) => setEdit({ ...edit, simulate: { ...edit.simulate, result: e.target.value } })}><option value="success">успех</option><option value="fail">ошибка</option></select></Field>
          <Field label="Шаг, секунд"><input inputMode="numeric" value={edit.simulate.stepSec} onChange={(e) => setEdit({ ...edit, simulate: { ...edit.simulate, stepSec: e.target.value.replace(/\D/g, "") } })} /></Field>
          {edit.simulate.result === "fail" && <Field label="Текст ошибки"><input value={edit.simulate.failReason} onChange={(e) => setEdit({ ...edit, simulate: { ...edit.simulate, failReason: e.target.value } })} /></Field>}
        </div>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy}>Сохранить профиль</button><button type="button" className="btn" onClick={() => { setEdit(null); act.reset(); }}>Назад</button></div>
      </form>}
    </Modal>
  );
}

function AddOptionModal({ product, onClose }: { product: any; onClose: () => void }) {
  const { data: tariffs } = useData<any[]>(`${D}/tariffs`);
  const opts = (tariffs ?? []).filter((t) => t.category === "Опции" && t.isSellable && (!t.addOnFor || t.addOnFor.includes(product.productOffering?.id)));
  const [id, setId] = useState(""), [n, setN] = useState("1");
  const act = useAction();
  const submit = async (e: any) => { e.preventDefault(); const r = await act.run((key) => post(`${D}/products/${product.id}/options`, { offeringId: id, quantity: Number(n) }, key)); if (r) { toast("Опция подключается"); onClose(); } };
  return (
    <Modal title={`Подключить опцию · ${product.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Опция"><select value={id} onChange={(e) => setId(e.target.value)} required><option value="">— выберите —</option>{opts.map((o) => <option key={o.id} value={o.id}>{o.name} · {kzt(cur(o)?.amountMinor)}/мес{o.fulfilment && o.fulfilment !== "none" ? " · техническая активация" : ""}</option>)}</select></Field>
        <Field label="Количество"><input inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} /></Field>
        <div className="small muted">Опция с технической активацией начнёт начисляться только после подтверждения, что услуга предоставлена.</div>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri" disabled={act.busy || !id}>Подключить</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}
/** the state of providing an option (TMF637 characteristics written by fulfilment.ts) */
function OptionFulfil({ p }: { p: any }) {
  const c = (n: string) => p.productCharacteristic?.find((x: any) => x.name === n)?.value;
  const st = c("activationState"), log: any[] = (() => { try { return JSON.parse(c("fulfilLog") ?? "[]"); } catch { return []; } })();
  if (!log.length) return null;
  const label = st === "activating" ? <Pill tone="info"><Icon name="clock" />подключается</Pill> : st === "failed" ? <Pill tone="bad">ошибка подключения</Pill>
    : st === "deactivating" ? <Pill tone="info"><Icon name="clock" />отключается</Pill> : st === "active" ? <Pill tone="ok">предоставлена</Pill> : st === "terminated" ? <Pill>отключена</Pill> : st === "cancelled" ? <Pill>отменена</Pill> : null;
  return <details className="optlog"><summary>{label} <span className="small muted">{log[log.length - 1]?.text}</span></summary>
    <ol>{log.map((x, i) => <li key={i} className={x.ok === false ? "bad" : ""}><span className="muted">{String(x.at).slice(11, 19)}</span> {x.text}</li>)}</ol></details>;
}

function Tariffs({ tick }: { tick: number }) {
  const { data: tariffs } = useData<any[]>(`${D}/tariffs`, [tick]);
  const { data: subs } = useData<any[]>(`${D}/subscriptions`, [tick]);
  const [modal, setModal] = useState<ReactNode>(null);
  const close = () => setModal(null);
  const [q, setQ] = useState("");
  const list = (subs ?? []).filter((p) => !q || `${p.id} ${p.name} ${p.billingAccount?.id} ${p.customer}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <Top title="Тарифы и подписки">
        <button hidden={!can("catalog")} className="btn" onClick={() => setModal(<NewPlanModal onClose={close} />)}><Icon name="layers" />Новый тариф</button>
        <button hidden={!can("account")} className="btn pri" onClick={() => setModal(<ConnectModal onClose={close} />)}><Icon name="plus" />Подключить тариф</button>
      </Top>
      <div className="page">
        <div className="hint card tlink__note"><Icon name="info" /><span>Линейка с 09.12.2026: <b>Dalacom 100 / 300 / 500</b> — 5 799 / 7 999 / 9 999 ₸ с НДС. Срок договора (без договора, 1, 2 или 3 года) абонент выбирает при заказе: он фиксирует цену и не меняет скорость. <b>SIM</b> (0–9 на лицевой счёт) и <b>ТВ+</b> (первые 30 дней бесплатно) — отдельные опции, каждая своя подписка; пакетной скидки нет, итог = сумма. Цена действующего договора фиксирована на его срок. С 09.12.2026 — <b>акция PROMO-001</b>: новым подключениям −50 % на интернет первые 3 месяца (TMF671).</span></div>
        <div className="grid g4">
          {planCodes(tariffs ?? []).map((pl) => <PlanCard key={pl} plan={pl} all={tariffs ?? []} onPrice={(x) => setModal(<PriceModal tariff={x} onClose={close} />)} />)}
          {(tariffs ?? []).filter((t) => t.id === "PO-PILOT-TEST").map((t: any) => <TariffCard key={t.id} t={t} all={tariffs ?? []} onPrice={(x) => setModal(<PriceModal tariff={x} onClose={close} />)} />)}
        </div>
        <Promotions tick={tick} onModal={setModal} />
        <OptionsCard tick={tick} tariffs={tariffs ?? []} onModal={setModal} onPrice={(o) => setModal(<PriceModal tariff={o} onClose={close} />)} />
        <details className="card tlink__arch">
          <summary><b>Пакеты, архив и прочие предложения каталога</b> <span className="small muted">({(tariffs ?? []).filter((t) => !mainTariffs(tariffs ?? []).includes(t.id) && t.category !== "Опции").length}) — пакеты считаются от тарифов выше, архивные остаются для старых подписок</span></summary>
          <div className="grid g3">
            {(tariffs ?? []).filter((t) => !mainTariffs(tariffs ?? []).includes(t.id) && t.category !== "Опции").map((t) => (
              <div key={t.id} className={`card tariff ${t.isSellable ? "" : "off"}`}>
                <div className="tariff__h"><div><b>{t.name}</b><div className="small muted">{t.description} · {t.category}</div></div>{t.isSellable ? <Pill tone="ok">в продаже</Pill> : <Pill>{t.lifecycleStatus}</Pill>}</div>
                <div className="tariff__p">{kzt(cur(t)?.amountMinor)}<span>/мес с НДС 16 %{t.noContract ? ` · без договора ${kzt(t.noContract.amountMinor)}` : ""}{t.bundle?.length ? ` · = ${t.bundle.map((x: any) => x.name?.replace(/^Dala\s+/, "")).join(" + ")}` : ""}</span></div>
                <ul className="versions">{t.versions.map((v: any) => <li key={v.popId} className={v.current ? "cur" : ""}><span className="mono">v{v.version}</span> {kzt(v.amountMinor)} <span className="muted">с {d(v.from)}{v.to ? ` по ${d(v.to)}` : ""}</span>{v.current && <Pill tone="info">действует</Pill>}</li>)}</ul>
                {onRoute(t) && <ApprovalPanel t={t} />}
                <PriceProposals t={t} /><PriceChanges t={t} />
                <div className="row">{!t.bundle?.length && t.isSellable && <button hidden={!can("catalog")} className="btn sm" onClick={() => setModal(<PriceModal tariff={t} onClose={close} />)}><Icon name="edit" />Новая цена с даты</button>}<span className="small muted mono">{t.id}</span></div>
              </div>
            ))}
          </div>
        </details>
        <div className="card">
          <h3><Icon name="route" />Подписки<span className="grow" /></h3>
          <div className="filters"><div className="search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Подписка, тариф, лицевой счёт, клиент" aria-label="Поиск подписок" /></div></div>
          <ProductsTable rows={list} showAccount onChange={(p) => setModal(<TariffChangeModal product={p} onClose={close} />)} />
        </div>
      </div>
      {modal}
    </>
  );
}

/* ═══════════════════════ 4. Счета и начисления ═══════════════════════ */

function Bills({ tick }: { tick: number }) {
  const [q, setQ] = useState("");
  const [state, setState] = useState("");
  const [overdue, setOverdue] = useState(false);
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(state ? { state } : {}), ...(overdue ? { overdue: "true" } : {}) }).toString();
  const { data } = useData<any[]>(`${D}/bills${qs ? `?${qs}` : ""}`, [tick, qs]);
  const total = (data ?? []).reduce((s, b) => s + b.outstanding, 0);
  return (
    <>
      <Top title="Счета и начисления" />
      <div className="page">
        <MassRunPanel tick={tick} />
        <div className="grid g21"><UnidentifiedCard tick={tick} /><PeriodsCard tick={tick} /></div>
        <div className="card">
          <h3><Icon name="bill" />Выставленные счета<span className="grow" /><span className="small muted">остаток по выборке {kzt(total)}</span></h3>
          <div className="filters">
            <div className="search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Номер счёта, лицевой счёт или клиент" aria-label="Поиск счетов" /></div>
            <select value={state} onChange={(e) => setState(e.target.value)} aria-label="Состояние"><option value="">Все состояния</option>{Object.entries(BILL_STATE).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
            <label className="check"><input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />Только просроченные</label>
          </div>
          {!data ? <Empty>Загрузка…</Empty> : !data.length ? <Empty>Счетов не найдено</Empty> : (
            <Tw><table className="rows"><thead><tr><th>Счёт</th><th>Клиент</th><th>Период</th><th>Выставлен</th><th>Оплатить до</th><th className="n">Сумма</th><th className="n">Остаток</th><th>Состояние</th></tr></thead>
              <tbody>{data.map((b) => <tr key={b.id} className="click" onClick={() => go("bills", b.id)}><td><BillLink id={b.id} /></td><td><AccLink id={b.account_id} name={b.customer} /></td><td>{b.period.startsWith("OD") ? "вне цикла" : month(b.period)}</td><td>{d(b.bill_date)}</td><td>{d(b.due_date)}</td><td className="n">{kzt(b.amount_minor)}</td><td className="n"><b>{kzt(b.outstanding)}</b></td><td><BillState b={b} /></td></tr>)}</tbody></table></Tw>
          )}
        </div>
      </div>
    </>
  );
}

function BillCard({ id, tick }: { id: string; tick: number }) {
  const { data: v, error } = useData<any>(`${D}/bills/${id}`, [tick, id]);
  const [modal, setModal] = useState<ReactNode>(null);
  const close = () => setModal(null);
  if (error) return <><Top title={`Счёт ${id}`} back={["#/bills", "Счета"]} /><div className="page"><div className="form-err">{error}</div></div></>;
  if (!v) return <div className="page"><Empty>Загрузка…</Empty></div>;
  const b = v.bill;
  const paidPct = b.amount_minor ? Math.min(100, (b.paid / b.amount_minor) * 100) : 100;
  return (
    <>
      <Top back={[`#/accounts/${v.account.id}`, `${v.account.id} · ${v.account.customer.name}`]} title={<>Счёт <span className="mono">{b.id}</span></>}
        sub={<><BillState b={b} /> <span className="small muted">за {b.period.startsWith("OD") ? `${d(b.period_start)} (вне цикла)` : month(b.period)} · выставлен {d(b.bill_date)} · оплатить до {d(b.due_date)} 23:59</span></>}>
        {b.outstanding > 0 && v.account.paymentType === "postpaid" && <button hidden={!can("payment")} className="btn pri" onClick={() => setModal(<PayModal accountId={v.account.id} billId={b.id} onClose={close} />)}><Icon name="pay" />Оплатить счёт</button>}
        <a className="btn" href={`${D}/bills/${b.id}/document`} target="_blank" rel="noreferrer"><Icon name="docs" />Документ</a>
      </Top>
      <div className="page">
        <div className="steps">
          <a href={`#/accounts/${v.account.id}`} className="step"><Icon name="users" /><span>Лицевой счёт<b>{v.account.id}</b></span></a><span className="step__a">→</span>
          <span className="step on"><Icon name="bill" /><span>Счёт<b>{kzt(b.amount_minor)}</b></span></span><span className="step__a">→</span>
          <span className="step"><Icon name="catalog" /><span>Строки начислений<b>{v.lines.length}{v.adjustments.length ? ` + ${v.adjustments.length} корр.` : ""}</b></span></span><span className="step__a">→</span>
          <span className="step"><Icon name="pay" /><span>Оплаты<b>{kzt(b.paid)}</b></span></span><span className="step__a">→</span>
          <span className={`step ${b.outstanding ? (b.overdue ? "bad" : "warn") : "ok"}`}><Icon name={b.outstanding ? "alert" : "check"} /><span>Остаток<b>{kzt(b.outstanding)}</b></span></span>
        </div>
        <div className="stack">
          <div className="card">
            <h3><Icon name="catalog" />За что начислено</h3>
            <ChargesTable rows={v.lines} />
            <div className="totals">
              <div><span>Без НДС</span><b>{kzt(b.amount_minor - b.tax_minor)}</b></div>
              <div><span>НДС {v.vat.rateBp / 100}%{v.vat.demo ? " (демо-ставка)" : ""}</span><b>{kzt(b.tax_minor)}</b></div>
              <div className="big"><span>Итого по счёту</span><b>{kzt(b.amount_minor)}</b></div>
            </div>
            {v.adjustments.length > 0 && <>
              <h3 style={{ marginTop: 18 }}><Icon name="edit" />Корректировки после выставления</h3>
              <p className="small muted">Счёт не изменён: корректировки — отдельные записи со ссылкой на исходное начисление.</p>
              <ChargesTable rows={v.adjustments} />
            </>}
          </div>
          <div className="grid g2">
            <div className="card">
              <h3><Icon name="pay" />Сколько оплачено</h3>
              <div className="bar big"><i className="ok" style={{ width: `${paidPct}%` }} /></div>
              <div className="flow__r small"><span>Оплачено {kzt(b.paid)}</span><span>Остаток {kzt(b.outstanding)}</span></div>
              {v.allocations.length ? <ul className="feed">{v.allocations.map((a: any) => (
                <li key={a.id} className="feed__i t-ok"><span className="feed__ic"><Icon name={a.source_type === "payment" ? "pay" : "edit"} /></span><div className="feed__b">
                  <div className="feed__h"><b>{kzt(a.amount_minor)}</b><span className="mono">{a.source_id}</span><span className="muted small">{dt(a.sim_created)}</span></div>
                  <div className="small muted">{a.source_type === "payment" ? `Платёж: ${a.payment?.description ?? ""}` : `Кредит-нота: «${a.creditNote?.reason}»`}</div></div></li>))}</ul> : <Empty>Оплат по счёту нет</Empty>}
            </div>
            <div className="card">
              <h3><Icon name={v.account.accessState === "restricted" ? "lock" : "unlock"} />Доступ к услугам</h3>
              <Access a={v.account} />
              <p className="small muted">{b.overdue ? `Счёт просрочен: срок оплаты ${d(b.due_date)} 23:59 прошёл. Через 15 дней после срока — минимальный доступ (1 Мбит/с + белый список) до полного погашения просрочки.` : b.outstanding ? `Срок оплаты ${d(b.due_date)} 23:59. Если не оплатить, через 15 дней после срока включится минимальный доступ.` : "Счёт оплачен полностью."}</p>
              <a className="small" href={`#/accounts/${v.account.id}`}>История доступа в карточке счёта →</a>
            </div>
          </div>
          <details className="card"><summary className="small">TMF678 CustomerBill (JSON)</summary><pre className="json">{JSON.stringify(v.tmf, null, 2)}</pre></details>
        </div>
      </div>
      {modal}
    </>
  );
}

/* ═══════════════════════ 5. Платежи ═══════════════════════ */

function Payments({ tick }: { tick: number }) {
  const [q, setQ] = useState("");
  const { data } = useData<any[]>(`${D}/payments${q ? `?q=${encodeURIComponent(q)}` : ""}`, [tick, q]);
  const [modal, setModal] = useState<ReactNode | boolean>(false);
  const [tab, setTab] = useState("history");
  return (
    <>
      <Top title="Платежи">
        <button hidden={!can("payment")} className="btn pri" onClick={() => setModal(true)}><Icon name="pay" />Зарегистрировать платёж</button>
      </Top>
      <div className="page">
        <div className="seg" role="tablist">{[["history", "История платежей"], ["recon", "Сверка с банком"]].map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
        {tab === "history" ? <div className="card">
          <div className="filters"><div className="search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Платёж, лицевой счёт, клиент или номер банковской транзакции" aria-label="Поиск платежей" /></div></div>
          {data ? <PaymentsTable rows={data} onReverse={(p) => setModal(<ReversalModal payment={p} onClose={() => setModal(false)} />)} /> : <Empty>Загрузка…</Empty>}
        </div> : <Reconciliation tick={tick} />}
      </div>
      {modal === true ? <PayModal onClose={() => setModal(false)} /> : modal || null}
    </>
  );
}

/* ═══════════════════════ 6. Предоплатный баланс ═══════════════════════ */

function Prepaid({ tick }: { tick: number }) {
  const { data } = useData<any>(`${D}/prepaid`, [tick]);
  const [modal, setModal] = useState<ReactNode>(null);
  const close = () => setModal(null);
  const [kind, setKind] = useState("");
  const ops = (data?.operations ?? []).filter((w: any) => !kind || (kind === "topup" ? w.kind === "topup" : kind === "debit" ? w.kind === "period_debit" && w.status === "completed" : w.status === "failed"));
  return (
    <>
      <Top title="Предоплатный баланс">
        <button hidden={!can("prepayBalance")} className="btn pri" onClick={() => setModal(<TopupModal onClose={close} />)}><Icon name="wallet" />Пополнить</button>
      </Top>
      <div className="page">
        <div className="grid g3">
          {(data?.accounts ?? []).map((a: any) => (
            <div key={a.id} className={`card wallet ${a.accessState === "restricted" ? "restricted" : ""}`}>
              <div className="tariff__h"><div><AccLink id={a.id} /><div><b>{a.customer.name}</b></div><div className="small muted">{a.tariffs.map((t: any) => t.name).join(", ")}</div></div><Access a={a} /></div>
              <div className="tariff__p">{kzt(a.balances.wallet)}<span>месяц {kzt(a.monthlyNeed)}{a.billingDay ? (a.accessState === "restricted" ? ` · не хватает ${kzt(Math.max(0, a.monthlyNeed - a.balances.wallet))} до полного доступа` : ` · расчётный день ${a.billingDay.anchorDay}-е, следующее списание ${d(a.billingDay.nextDate)}`) : ""}</span></div>
              <div className="row">
                <button hidden={!can("prepayBalance")} className="btn sm pri" onClick={() => setModal(<TopupModal accountId={a.id} onClose={close} />)}>Пополнить</button>
                              </div>
            </div>
          ))}
        </div>
        <div className="card">
          <h3><Icon name="wallet" />Операции по балансам</h3>
          <div className="filters">
            <div className="seg" role="group" aria-label="Тип операции">{[["", "Все"], ["topup", "Пополнения"], ["debit", "Списания"], ["rejected", "Не хватило на месяц"]].map(([k, l]) => <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{l}</button>)}</div>
          </div>
          <WalletOps rows={ops} />
        </div>
        <RevenueCard tick={tick} />
      </div>
      {modal}
    </>
  );
}

/* ═══════════════════════ 7. События OSS ═══════════════════════ */

function Oss({ tick }: { tick: number }) {
  const { data } = useData<any[]>(`${D}/oss-events`, [tick]);
  const [act, setAct] = useState("");
  const rows = (data ?? []).filter((e) => !act || e.action === act);
  return (
    <>
      <Top title="События OSS" />
      <div className="page">
        <OssControls tick={tick} />
        <div className="card">
          <div className="filters"><div className="seg" role="group" aria-label="Действие">{[["", "Все"], ["activate", "Активации"], ["restrict", "Ограничения"], ["restore", "Восстановления"]].map(([k, l]) => <button key={k} className={act === k ? "on" : ""} onClick={() => setAct(k)}>{l}</button>)}</div></div>
          {data ? <OssTable rows={rows} /> : <Empty>Загрузка…</Empty>}
        </div>
      </div>
    </>
  );
}

/* ═══════════════════════ TMF API ═══════════════════════ */

function Tmf() {
  const { data } = useData<any>(`${D}/apis`);
  const { data: conf } = useData<any>(`${D}/conformance`);
  const ctk = conf?.ctk;
  return (
    <>
      <Top title="TMF API и соответствие">
        <a className="btn pri" href="/api-docs.html" target="_blank" rel="noreferrer"><Icon name="docs" />Swagger</a>
      </Top>
      <div className="page">
        <div className="card">
          <h3><Icon name="api" />Open API</h3>
          <Tw><table className="rows"><thead><tr><th>API</th><th>Версия</th><th>Путь</th><th className="n">Операций</th><th>Источник (commit, SHA-256)</th><th>CTK</th></tr></thead>
            <tbody>{(data?.apis ?? []).map((a: any) => { const k = ctk?.kits.find((x: any) => x.api === a.id); return (
              <tr key={a.id}><td><b>{a.id}</b><div className="small muted">{a.title}</div></td><td>{a.version}</td><td className="mono small">{a.basePath}{a.specBasePath !== a.basePath && <div className="muted">в файле: {a.specBasePath}</div>}</td><td className="n">{a.operations}</td>
                <td className="small"><a href={a.repo} target="_blank" rel="noreferrer">{a.repo.replace("https://github.com/", "")}</a><div className="mono muted">{a.commit.slice(0, 12)} · {a.sha256.slice(0, 12)}…</div></td>
                <td>{k ? <Pill tone={k.assertions?.failed ? "warn" : "ok"}>{k.assertions?.passed}/{k.assertions?.total}</Pill> : <span className="muted small">не запускался</span>}</td></tr>); })}</tbody></table></Tw>
        </div>
        <div className="grid g2">
          <div className="card"><h3><Icon name="route" />ODA-компоненты</h3>{(data?.oda ?? []).map((o: any) => <div key={o.id} className="li"><b>{o.id}</b> {o.name} <span className="muted small">release {o.release}</span></div>)}
            <p className="small muted">TMFC024 BillingAccountManagement → TMF666; TMFC031 BillCalculation → TMF678 (зависит от TMF666, TMF637, TMF620).</p></div>
          <div className="card"><h3><Icon name="check" />Проверка</h3>
            {conf?.conformance ? <p className="small">Проверочный прогон всех операций: <b>{conf.conformance.rows.filter((r: any) => r.ok).length}/{conf.conformance.rows.length}</b> с ожидаемым ответом ({dt(conf.conformance.executed)}).</p> : <p className="small muted">npm run conformance</p>}
            {ctk && <p className="small">Официальный CTK TM Forum ({dt(ctk.executed)}): {ctk.kits.map((k: any) => `${k.api} ${k.assertions?.passed}/${k.assertions?.total}`).join(" · ")}.</p>}
            <p className="small muted">Подробности и причины расхождений — TMF_CONFORMANCE.md. Сертификация TM Forum не проводилась.</p></div>
        </div>
        <Tmfs005 />
        <McpCard />
      </div>
    </>
  );
}

/* ═══════════════════════ operations: why-no-access, OSS, mass run, approvals, periods, reconciliation ═══════════════════════ */

const STEP_ICON: Record<string, [string, string]> = { ok: ["check", "Да"], wait: ["clock", "Ждём"], fail: ["close", "Нет"], none: ["dash", "—"] };

/** "I paid — why doesn't it work?": three separate facts + verdict */
function WhyPanel({ accountId, tick }: { accountId: string; tick: number }) {
  const { data: w } = useData<any>(`${D}/accounts/${accountId}/access`, [tick, accountId]);
  if (!w) return null;
  const tone = w.steps.some((s: any) => s.state === "fail") ? "bad" : w.steps.some((s: any) => s.state === "wait") ? "warn" : "ok";
  return (
    <div className={`why card why--${tone}`}>
      <div className="why__h">
        <h3><Icon name={tone === "ok" ? "unlock" : "lock"} />Почему {tone === "ok" ? "доступ открыт" : "нет доступа"}?<span className="grow" /></h3>
        <div className="row small">
          <span className="muted">Решение биллинга:</span><Pill tone={w.decision.state === "restricted" ? "bad" : "ok"}>{w.decision.state === "restricted" ? `ограничить · ${REASON[w.decision.reason] ?? w.decision.reason}` : "доступ разрешён"}</Pill>
          <span className="muted">Факт в OSS:</span><Pill tone={w.fact.state === "restricted" ? "bad" : "ok"}>{w.fact.state === "restricted" ? "ограничено" : "открыто"}{w.fact.confirmedAt ? ` · ${dt(w.fact.confirmedAt)}` : ""}</Pill>
        </div>
      </div>
      <ol className="why__steps">
        {w.steps.map((s: any, i: number) => (
          <li key={s.key} className={`why__s st-${s.state}`}>
            <span className="why__n">{i + 1}</span>
            <div><div className="why__t"><b>{s.title}</b><span className={`why__b st-${s.state}`}><Icon name={STEP_ICON[s.state][0]} />{STEP_ICON[s.state][1]}</span></div><div className="small">{s.text}</div>
              {s.key === "oss" && w.lastCommand?.status === "failed" && <button hidden={!can("ossCommand")} className="btn sm" style={{ marginTop: 6 }} onClick={async () => { await post(`${D}/oss-commands/${w.lastCommand.id}/retry`); toast("Команда отправлена повторно", "info"); refresh(); }}><Icon name="reset" />Повторить</button>}
            </div>
          </li>
        ))}
      </ol>
      <div className="why__v"><Icon name="info" />{w.verdict}</div>
    </div>
  );
}

const CHANNEL: Record<string, string> = { tech: "Техучёт DALACOM", simulator: "Симулятор OSS" };
const COMMAND: Record<string, string> = { commercial_block: "Коммерческая блокировка", commercial_unblock: "Снятие блокировки", profile_change: "Смена профиля скорости", activate: "Активация услуги" };

function OssState({ e }: { e: any }) {
  if (e.status === "confirmed") return <Pill tone="ok"><Icon name="check" />подтверждено</Pill>;
  if (e.status === "failed") return <Pill tone="bad"><Icon name="alert" />ошибка OSS</Pill>;
  return <Pill tone="warn"><Icon name="clock" />{e.action === "activate" ? "ждём активации" : "отправлено"}{e.attempts ? ` · попытка ${e.attempts + 1}` : ""}</Pill>;
}

function OssControls({ tick }: { tick: number }) {
  const { data: st, reload } = useData<any>(`${D}/oss/status`, [tick]);
  // the presenter's switch of the demo (prompt «демо-стенд», step 3): the first service test of an installation fails 3 times
  const { data: dt, reload: reloadDt } = useData<any>(`${D}/oss/demo-test`, [tick]);
  const setDt = async (on: boolean) => { await post(`${D}/oss/demo-test`, { failsFirst: on }); toast(on ? "Первая проверка услуги после монтажа не пройдёт: 3 попытки и диагностика" : "Проверка услуги после монтажа проходит с первой попытки"); reloadDt(); };
  const fail = async (n: number) => { await post(`${D}/oss/simulator`, { failNext: n }); toast(n ? `Следующие ${n} команды OSS завершатся сбоем — посмотрите повторы` : "Сбои отключены", "info"); reload(); };
  if (!st) return null;
  return (
    <div className="grid g2">
      <div className="card">
        <h3><Icon name="route" />Канал OSS</h3>
        {st.mode === "tech" ? (
          <div className="stack small">
            <div><Pill tone={st.tech.online ? "ok" : "bad"}>{st.tech.online ? "Техучёт DALACOM на связи" : "Техучёт недоступен"}</Pill> <span className="mono muted">{st.tech.url}</span></div>
            <div className="muted">Команды ограничения за неуплату (commercial_block ↔ commercial_unblock: 1 Мбит/с + белый список) и смены профиля (тариф, Hold — WELCOME-1M) уходят в техучёт (POST /api/integration/service-events, токен биллинга). Активация читается из его шины dalacom.service.inventory (группа billing). Получено событий: {st.tech.received}, применено активаций: {st.tech.applied}.</div>
            {st.tech.lastError && <div className="bad-t">{st.tech.lastError}</div>}
          </div>
        ) : (
          <div className="stack small">
            <div><Pill tone="info">Локальный симулятор OSS</Pill></div>
            <div className="muted">Чтобы команды шли в модуль техучёта DALACOM: <span className="mono">OSS_MODE=tech TECH_URL=http://localhost:4000</span>. Подписки связаны с заказами техучёта (ORD-…).</div>
          </div>
        )}
      </div>
      <div className="card">
        <h3><Icon name="alert" />Проверка отказоустойчивости</h3>
        <p className="small muted">Сымитируйте сбой OSS: команды не потеряются — повторы с нарастающей паузой, после {"5"} неудачных попыток — статус «ошибка» и ручной повтор. Решение биллинга и факт показываются отдельно.</p>
        <div className="row"><button hidden={!can("ossCommand")} className="btn sm" onClick={() => fail(2)}>Следующие 2 команды — сбой</button><button hidden={!can("ossCommand")} className="btn sm" onClick={() => fail(0)}>Без сбоев</button>
          {dt && <label className="row small" style={{ gap: 8, alignItems: "center" }}><input type="checkbox" disabled={!can("ossCommand")} checked={!!dt.failsFirst} onChange={(e) => setDt(e.target.checked)} />Проверка не пройдёт — первая проверка услуги после монтажа: 3 неудачные попытки и диагностика у инсталлятора</label>}
          <span className="small muted">В очереди: {st.pending} · ошибок: {st.failed}{st.simulator.failNext ? ` · ожидается сбоев: ${st.simulator.failNext}` : ""}</span></div>
      </div>
    </div>
  );
}

/* ═══════════════════════ staff: sign-in, "my rights", staff page (TMF632 · TMF669 · TMF672) ═══════════════════════ */

/** a password field with the eye: shows what was typed (22.12) */
function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  return (
    <span className="pw">
      <input {...props} type={shown ? "text" : "password"} />
      <button type="button" className="pw__eye" onClick={() => setShown((x) => !x)} aria-label={shown ? "Скрыть пароль" : "Показать пароль"} title={shown ? "Скрыть пароль" : "Показать пароль"} aria-pressed={shown}><Icon name={shown ? "eyeoff" : "eye"} /></button>
    </span>
  );
}

function useAuth() {
  const [, set] = useState(0);
  useEffect(() => onAuth(() => set((x) => x + 1)), []);
  return auth;
}
async function loadMe() {
  try { const r = await get<any>(`${D}/auth/me`); auth.user = r.user; auth.enforced = r.enforced; }
  catch { auth.user = null; }
  auth.ready = true;
  authChanged();
}
/** leave an embedded OSS / УТО page first: its frame must not call the module after its session is closed */
/** before the tech session is closed: stop the persistent tech frame (TechHost), it polls the module and would get 401 in the gap.
 *  The page stays where it is: jumping to the overview here would start its own tech requests right before the logout. */
async function leaveTech() {
  document.querySelectorAll<HTMLIFrameElement>(".tech--host iframe").forEach((f) => { f.src = "about:blank"; });
  await new Promise((r) => setTimeout(r, 50));
}
async function signOut() {
  await leaveTech();
  try { await post(`${D}/auth/logout`); } catch { /* the session may be gone already */ }
  forgetOss();
  setSession(""); auth.user = null; authChanged();
  if (/^#\/(oss-|uto)/.test(location.hash)) location.hash = "#/";   // signed out: the next sign-in starts on the overview
}

/** sign in (the server also opens the tech-accounting session for OSS / УТО — one portal, one sign-in) */
async function signIn(l: string, p: string) {
  forgetOss();   // a new sign-in opens a new tech session: the cached answer of the previous one is stale
  const r = await post<any>(`${D}/auth/login`, { login: l, password: p });
  setSession(r.token); auth.user = r.user; authChanged(); refresh();
  void playIntro();
  return r;
}

/** the brand intro after sign-in (public/brand/dalacom-intro.js): the logo flies into the side menu's wordmark; never blocks sign-in */
async function playIntro() {
  try {
    const w = window as any;
    if (!w.dalacomIntro) await new Promise<void>((ok, fail) => { const s = document.createElement("script"); s.src = "/brand/dalacom-intro.js"; s.onload = () => ok(); s.onerror = fail; document.head.appendChild(s); });
    let el: Element | null = null;
    for (let i = 0; i < 60 && !(el = document.querySelector(".sb__brand .brand__wm")); i++) await new Promise((r) => requestAnimationFrame(r));
    if (el) await w.dalacomIntro?.(el);
  } catch { /* no intro — the console works without it */ }
}

function Login() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const enter = async (l = login, p = password) => {
    setBusy(true); setErr(undefined);
    try { await signIn(l, p); }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  return (
    <div className="login">
      <div className="login__box">
        <span className="brand__mark login__brand"><Wordmark className="brand__wm" /></span>
        <form className="login__form" aria-label="Вход в DALACOM" onSubmit={(e) => { e.preventDefault(); void enter(); }}>
          <label>Логин<input name="login" autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} autoFocus /></label>
          <label>Пароль<PasswordInput name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {err && <div className="login__err" role="alert">{err}</div>}
          <button className="btn pri" disabled={busy || !login || !password}>Войти</button>
        </form>
      </div>
    </div>
  );
}

/** the avatar in the header opens «Личный кабинет» — a page of its own, not a popup (user's request 24.12.2026) */
function UserMenu() {
  const a = useAuth();
  const here = useRoute().page === "profile";
  const u = a.user;
  if (!u) return <span className="opsw" title="ACCESS_CONTROL=off: изменения без входа (разработка)"><span className="opsw__ava">С</span>Система · без входа</span>;
  return (
    <div className="umenu">
      <a className="opsw" href="#/profile" aria-label="Личный кабинет" aria-current={here ? "page" : undefined} title="Личный кабинет">
        <span className="opsw__ava">{u.name.slice(0, 1)}</span><span className="umenu__n"><b>{u.name}</b><span className="muted small">{u.role}</span></span>
      </a>
    </div>
  );
}

/** «Личный кабинет»: who I am, my password, what I see and what I may change (TMF672 rights of the signed-in staff member) */
function Profile() {
  const a = useAuth();
  const [pw, setPw] = useState(false);
  const u = a.user;
  if (!u) return null;
  const sees = u.readPermissions.filter((p) => p.function !== "personalData");
  return (
    <>
      <Top title="Личный кабинет" sub="Данные вашей учётной записи" />
      <div className="page prof">
        {pw && <Modal title="Сменить пароль" onClose={() => setPw(false)}><PasswordForm onDone={() => { setPw(false); toast("Пароль изменён"); }} /></Modal>}
        <div className="card prof__card">
          <div className="prof__who"><span className="opsw__ava prof__ava" aria-hidden="true">{u.name.slice(0, 1)}</span><div><h3>{u.name}</h3><div className="muted">{u.role}</div></div></div>
          <dl className="prof__dl">
            <dt>Логин</dt><dd>{u.login}</dd>
            <dt>Должность</dt><dd>{u.role}</dd>
            <dt>Доступ</dt><dd>{u.permissions.length ? `меняет: ${u.permissions.length} ${u.permissions.length === 1 ? "раздел" : u.permissions.length < 5 ? "раздела" : "разделов"}` : "только просмотр"}</dd>
          </dl>
          <div className="row prof__acts">
            <button type="button" className="btn pri" onClick={() => setPw(true)}><Icon name="lock" />Сменить пароль</button>
            {canSee("access") && <a className="btn" href="#/staff"><Icon name="shieldu" />Сотрудники и права</a>}
            <button type="button" className="btn" onClick={() => void signOut()}><Icon name="logout" />Выйти</button>
          </div>
        </div>
        <div className="card prof__card">
          <h3>Вижу</h3>
          <ul className="prof__l">
            {sees.map((p) => <li key={p.function}>{p.name}</li>)}
            <li className={u.reads.includes("personalData") ? "" : "muted"}>{u.reads.includes("personalData") ? "Персональные данные полностью" : "ИИН, телефон и e-mail — скрыты"}</li>
          </ul>
        </div>
        <div className="card prof__card">
          <h3>Меняю</h3>
          <ul className="prof__l">
            {u.permissions.map((p) => <li key={p.function}>{p.name}</li>)}
            {!u.permissions.length && <li className="muted">Изменений нет — только просмотр</li>}
          </ul>
        </div>
      </div>
    </>
  );
}

/** the console page -> page of the tech-accounting module (dalacom-tech-accounting, hash routes) */
const TECH_PAGE: Record<string, string> = Object.fromEntries(
  ["main", "overview", "myday", "board", "orders", "uploads", "network", "faults", "limits", "scheme", "log", "integration", "equipment", "materials", "atlas", "netedit", "issue"].map((h) => [h === "equipment" ? "uto" : h === "atlas" ? "atlas" : `oss-${h}`, h === "main" ? "" : h]));
// 15.12: «Атлас сети» — страница техучёта (карта, карточки, трассировка на данных учёта); прежний атлас консоли (web/atlas.tsx, часть данных из макета) больше не показывается

/** «Схема села»: the network map of Маншук from the ВПТС as-built scheme (web/app/mappage.tsx, the same map as /map/ and the app):
 *  houses coloured by the billing (green — connected, yellow — can be connected, grey — far from the fibre), cabinets, poles,
 *  cable routes. The tech-accounting module's own live scheme stays one click away. */
function VillageMap() {
  const [tab, setTab] = useState<"map" | "live">("map");
  return (
    <div className="tech">
      <div className="vmap__bar">
        <div><b>Схема села Маншук</b><span className="small muted"> · исполнительная схема ВПТС: дома, шкафы, опоры, трассы кабеля</span></div>
        <div className="vmap__tabs"><button className={tab === "map" ? "on" : ""} onClick={() => setTab("map")}>Карта сети</button><button className={tab === "live" ? "on" : ""} onClick={() => setTab("live")}>Живая схема техучёта</button>
          <a className="btn sm" href="/map/" target="_blank" rel="noopener"><Icon name="route" />Открыть отдельно</a></div>
      </div>
      {tab === "map" ? <div style={{ padding: "0 18px 18px" }}><MapPage embedded loadCard={canSee("account") ? (id) => get(`${D}/houses/${encodeURIComponent(id)}/card`) : undefined} /></div> : <TechFrame page="scheme" title="Живая схема техучёта" />}
    </div>
  );
}

/** the module session (SSO through billing) is checked once per sign-in, not on every tech page */
let ossCheck: Promise<"ok" | "down" | "denied"> | null = null, ossFor: string | undefined;
const forgetOss = () => { ossFor = undefined; ossCheck = null; };
const ossSignIn = () => { if (ossFor !== auth.user?.login) { ossFor = auth.user?.login; ossCheck = null; } return ossCheck ??= post<any>(`${D}/auth/oss`)
  .then((r) => { const s = (r.signedIn ? "ok" : auth.user?.oss ? "down" : "denied") as "ok" | "down" | "denied"; if (s === "down") ossCheck = null; return s; })
  .catch(() => { ossCheck = null; return "down" as const; }); };
/** 15.12: the module frame lost its session (the module restarted, the session expired) and asks for a new sign-in: the console signs in
 *  again (its own sign-in, no password) and reloads the frame. At most once per 5 s, so a refused sign-in never loops. */
let reauthAt = 0;
function useTechReauth(frame: () => HTMLIFrameElement | null, setState: (s: "wait" | "ok" | "down" | "denied") => void) {
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.data?.type !== "dalacom-tech-reauth" || e.source !== frame()?.contentWindow) return;
      if (Date.now() - reauthAt < 5000) return;
      reauthAt = Date.now(); ossCheck = null;
      ossSignIn().then((st) => { setState(st); if (st === "ok") try { frame()?.contentWindow?.location.reload(); } catch { /* gone */ } });
    };
    addEventListener("message", on);
    return () => removeEventListener("message", on);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
}
const techHash = (page: string, id?: string) => `#/${page}${id ? `/${encodeURIComponent(id)}` : ""}`;

function TechGate({ state }: { state: "wait" | "ok" | "down" | "denied" }) {
  return <>
    {state === "wait" && <Empty>Подключаемся к техучёту…</Empty>}
    {state === "down" && <Empty>Модуль техучёта (OSS/УТО) сейчас не отвечает — проверяем каждые 4 секунды, страница откроется сама. Запуск: npm run start:all в папке проекта (техучёт на порту 4000).</Empty>}
    {state === "denied" && <Empty>У вашей учётной записи нет доступа к техучёту.</Empty>}
  </>;
}

/** OSS / УТО inside the portal: the module's own screens (same brand), without its header and menu, from the same origin (/oss → :4000).
 *  Used once, on its own (the «Живая схема» tab of «Схема села»). */
function TechFrame({ page, id, title }: { page: string; id?: string; title: string }) {
  const [state, setState] = useState<"wait" | "ok" | "down" | "denied">("wait");
  const fref = useRef<HTMLIFrameElement>(null);
  useTechReauth(() => fref.current, setState);
  const [src] = useState(() => `/oss/?embed=1&lang=ru${techHash(page, id)}`);
  useEffect(() => { let off = false, k: any; const look = () => ossSignIn().then((s) => { if (off) return; setState(s); if (s === "down") k = setTimeout(look, 4000); }); look(); return () => { off = true; clearTimeout(k); }; }, []);
  return <div className="tech"><TechGate state={state} />{state === "ok" && <iframe ref={fref} className="tech__f" src={src} title={title} />}</div>;
}

/** All tech pages share ONE module frame for the whole session: it loads in the background right after sign-in,
 *  stays loaded (hidden) on billing pages, and a menu click only changes its hash — no reload, no «Загрузка…». */
function TechHost({ page, id, title }: { page: string | null; id?: string; title: string }) {
  const [state, setState] = useState<"wait" | "ok" | "down" | "denied">("wait");
  const ref = useRef<HTMLIFrameElement>(null);
  const want = useRef(techHash(page ?? "", id));
  want.current = page === null ? want.current : techHash(page, id);
  const [src] = useState(() => `/oss/?embed=1&lang=ru${want.current}`);
  const sync = useCallback(() => {
    try { const w = ref.current?.contentWindow; if (w && w.location.pathname.startsWith("/oss") && w.location.hash !== want.current) w.location.replace(w.location.pathname + w.location.search + want.current); } catch { /* not loaded yet */ }   // replace, not push: the browser «Back» walks the console pages, not the frame
  }, []);
  useEffect(() => { let off = false, k: any; const look = () => ossSignIn().then((s) => { if (off) return; setState(s); if (s === "down") k = setTimeout(look, 4000); }); look(); return () => { off = true; clearTimeout(k); }; }, []);
  useTechReauth(() => ref.current, setState);
  useEffect(() => { if (page !== null) sync(); }, [page, id, state, sync]);
  // a click on the menu item of the page already open brings the module back to that page (after a click inside it went elsewhere)
  useEffect(() => {
    const on = (e: MouseEvent) => { const a = (e.target as Element | null)?.closest?.("a[href^='#/']"); if (a && a.getAttribute("href") === location.hash) setTimeout(sync, 0); };
    document.addEventListener("click", on);
    return () => document.removeEventListener("click", on);
  }, [sync]);
  const off = page === null;
  return (
    <div className={`tech tech--host${off ? " is-off" : ""}`} aria-hidden={off || undefined} inert={off || undefined}>
      {!off && <TechGate state={state} />}
      {state === "ok" && <iframe ref={ref} className="tech__f" src={src} title={title} onLoad={sync} tabIndex={off ? -1 : undefined} />}
    </div>
  );
}

/* ───────── own password: the temporary one (issued by the administrator) is changed at the first sign-in ───────── */

function PasswordForm({ onDone, forced }: { onDone: () => void; forced?: boolean }) {
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (pw !== pw2) { setErr("Пароли не совпадают"); return; }
    setBusy(true); setErr(undefined);
    try { const r = await post<any>(`${D}/auth/password`, { current: cur, password: pw }); auth.user = r.user; authChanged(); refresh(); onDone(); }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  return (
    <form className="login__form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>{forced ? "Временный пароль" : "Текущий пароль"}<PasswordInput autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus /></label>
      <label>Новый пароль<PasswordInput autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      <label>Новый пароль ещё раз<PasswordInput autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      <div className="small muted">Не короче 8 символов. Пароль знаете только вы — администратор его не видит.</div>
      {err && <div className="login__err" role="alert">{err}</div>}
      <button className="btn pri" disabled={busy || !cur || !pw || !pw2}>Сохранить пароль</button>
    </form>
  );
}

function PasswordScreen() {
  const a = useAuth();
  return (
    <div className="login">
      <div className="login__box">
        <span className="brand__mark login__brand"><Wordmark className="brand__wm" /></span>
        <div><b>{a.user?.name}</b>, придумайте свой пароль</div>
        <div className="small muted">Вы вошли по временному паролю. Консоль откроется после смены пароля.</div>
        <PasswordForm forced onDone={() => { toast("Пароль сохранён"); void playIntro(); }} />
        <button type="button" className="btn sm" onClick={() => void signOut()}>Выйти</button>
      </div>
    </div>
  );
}

/* ───────── «Сотрудники и права»: the administrator adds and removes employees, issues temporary passwords, changes rights, loads Excel ───────── */

type StaffOpts = { jobs: { id: string; name: string; description: string; reads: string[]; functions: string[] }[]; reads: { id: string; name: string }[]; functions: { id: string; name: string }[] };
type Cred = { login: string; name: string; role: string; tempPassword: string };

const siteUrl = () => `${location.origin}/`;
/** login, temporary password and the site link — one text to paste into WhatsApp / Telegram / e-mail */
const credText = (list: Cred[]) => [
  "DALACOM — вход в консоль сотрудника",
  `Сайт: ${siteUrl()}`,
  ...list.map((c) => `\n${c.name} (${c.role})\nЛогин: ${c.login}\nВременный пароль: ${c.tempPassword}`),
  "\nПри первом входе система попросит придумать свой пароль.",
].join("\n");

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement("textarea");
    t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
  }
  toast("Скопировано: логин, пароль и ссылка на сайт");
}

function CredsModal({ items, errors = [], onClose }: { items: Cred[]; errors?: { row: number; name: string; error: string }[]; onClose: () => void }) {
  const text = credText(items);
  const xlsx = () => download(writeXlsx([{ name: "Доступы", widths: [30, 26, 18, 16, 36], rows: [["Сотрудник", "Должность", "Логин", "Временный пароль", "Сайт"], ...items.map((c) => [c.name, c.role, c.login, c.tempPassword, siteUrl()])] }]), `dalacom-dostupy-${new Date().toISOString().slice(0, 10)}.xlsx`);
  return (
    <Modal title={items.length === 1 ? "Доступ сотрудника" : `Доступы: ${items.length}`} onClose={onClose}>
      <div className="stack">
        {!!items.length && <>
          <pre className="staff__creds">{text}</pre>
          <div className="row">
            <button type="button" className="btn pri" onClick={() => void copyText(text)} autoFocus><Icon name="docs" />{items.length === 1 ? "Скопировать" : "Скопировать всё"}</button>
            {items.length > 1 && <button type="button" className="btn" onClick={xlsx}><Icon name="upload" />Скачать Excel</button>}
          </div>
          <div className="small muted">Пароль показывается один раз — сохраните или сразу отправьте сотруднику. Забыл — выдайте новый временный пароль.</div>
        </>}
        {!!errors.length && <div className="card"><b>Не добавлены: {errors.length}</b>
          <ul className="small">{errors.map((e) => <li key={e.row}>Строка {e.row + 1}{e.name ? ` · ${e.name}` : ""}: {e.error}</li>)}</ul></div>}
        <div className="row"><button type="button" className="btn" onClick={onClose}>Готово</button></div>
      </div>
    </Modal>
  );
}

function AddStaffModal({ opts, onClose, onDone }: { opts: StaffOpts; onClose: () => void; onDone: (c: Cred) => void }) {
  const [f, setF] = useState({ familyName: "", givenName: "", job: opts.jobs[0]?.id ?? "", login: "", phone: "" });
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { onDone(await post<Cred>(`${D}/staff`, f)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const job = opts.jobs.find((j) => j.id === f.job);
  return (
    <Modal title="Новый сотрудник" onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid2">
          <Field label="Фамилия"><input value={f.familyName} onChange={set("familyName")} autoFocus /></Field>
          <Field label="Имя"><input value={f.givenName} onChange={set("givenName")} /></Field>
        </div>
        <Field label="Должность" hint={job?.description}><select value={f.job} onChange={set("job")}>{opts.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></Field>
        <div className="grid2">
          <Field label="Логин" hint="Пусто — придумаем из фамилии"><input value={f.login} onChange={set("login")} placeholder="esenova.g" autoComplete="off" /></Field>
          <Field label="Телефон" hint="Необязательно"><input value={f.phone} onChange={set("phone")} placeholder="+7 700 000 00 00" inputMode="tel" /></Field>
        </div>
        <FormError err={err} />
        <div className="row"><button className="btn pri" disabled={busy || !f.familyName.trim() || !f.givenName.trim()}><Icon name="plus" />Добавить и выдать пароль</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

function RightsModal({ person, opts, onClose }: { person: any; opts: StaffOpts; onClose: () => void }) {
  const [job, setJob] = useState<string>(person.job);
  const [reads, setReads] = useState<string[]>(person.reads);
  const [fns, setFns] = useState<string[]>(person.can);
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const def = opts.jobs.find((j) => j.id === job);
  const pickJob = (id: string) => { setJob(id); const j = opts.jobs.find((x) => x.id === id); if (j) { setReads(j.reads); setFns(j.functions); } };
  const toggle = (list: string[], set: (x: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const custom = !!def && (reads.length !== def.reads.length || reads.some((r) => !def.reads.includes(r)) || fns.length !== def.functions.length || fns.some((r) => !def.functions.includes(r)));
  const save = async () => {
    setBusy(true); setErr(undefined);
    try { await call("PATCH", `${D}/staff/${encodeURIComponent(person.login)}`, { job, reads, functions: fns }); toast(`Права сохранены: ${person.name}`); refresh(); onClose(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Права: ${person.name}`} onClose={onClose}>
      <div className="stack">
        <Field label="Должность" hint={def?.description}><select value={job} onChange={(e) => pickJob(e.target.value)}>{opts.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></Field>
        <div className="row small">{custom ? <Pill tone="warn">Права изменены вручную</Pill> : <span className="muted">Права — как у должности «{def?.name}»</span>}
          {custom && def && <button type="button" className="btn sm" onClick={() => pickJob(job)}>Вернуть как у должности</button>}</div>
        <div className="staff__rights">
          <fieldset><legend>Видит разделы</legend>{opts.reads.map((r) => <label key={r.id}><input type="checkbox" checked={reads.includes(r.id)} onChange={() => toggle(reads, setReads, r.id)} />{r.name}</label>)}</fieldset>
          <fieldset><legend>Может менять</legend>{opts.functions.map((r) => <label key={r.id}><input type="checkbox" checked={fns.includes(r.id)} onChange={() => toggle(fns, setFns, r.id)} />{r.name}</label>)}</fieldset>
        </div>
        <FormError err={err} />
        <div className="row"><button type="button" className="btn pri" disabled={busy} onClick={save}>Сохранить</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </div>
    </Modal>
  );
}

/** columns of the staff sheet: found by the header (any order); without a header — in the template's order */
const STAFF_COLS: [string, RegExp][] = [["familyName", /фамил/i], ["givenName", /имя|^name/i], ["job", /должн|роль|role|job/i], ["login", /логин|login/i], ["phone", /телеф|phone|номер/i], ["fio", /фио|ф\.и\.о/i]];
function sheetToStaff(rows: string[][]) {
  const head = rows[0] ?? [];
  const map: Record<string, number> = {};
  head.forEach((h, i) => { const hit = STAFF_COLS.find(([k, re]) => re.test(h) && map[k] === undefined); if (hit) map[hit[0]] = i; });
  const hasHead = Object.keys(map).length >= 2;
  const idx = hasHead ? map : { familyName: 0, givenName: 1, job: 2, login: 3, phone: 4 } as Record<string, number>;
  return (hasHead ? rows.slice(1) : rows).map((r) => {
    const v = (k: string) => (idx[k] !== undefined ? String(r[idx[k]] ?? "").trim() : "");
    let familyName = v("familyName"), givenName = v("givenName");
    if (!familyName && v("fio")) { const p = v("fio").split(/\s+/); familyName = p[0] ?? ""; givenName ||= p[1] ?? ""; }
    return { familyName, givenName, job: v("job"), login: v("login"), phone: v("phone") };
  }).filter((x) => x.familyName || x.givenName || x.job);
}

function ImportStaffModal({ opts, onClose, onDone }: { opts: StaffOpts; onClose: () => void; onDone: (items: Cred[], errors: any[]) => void }) {
  const [rows, setRows] = useState<ReturnType<typeof sheetToStaff>>();
  const [file, setFile] = useState("");
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const jobOf = (s: string) => opts.jobs.find((j) => j.id.toLowerCase() === s.toLowerCase() || j.name.toLowerCase() === s.toLowerCase());
  const problem = (r: any) => !r.familyName || !r.givenName ? "нет фамилии или имени" : !jobOf(r.job) ? `должность «${r.job}» не найдена` : "";
  const pick = async (f?: File) => {
    if (!f) return;
    setErr(undefined); setFile(f.name);
    try { const list = sheetToStaff(await readSheet(f)); if (!list.length) throw new Error("В файле нет сотрудников"); setRows(list); }
    catch (e: any) { setRows(undefined); setErr(e.message); }
  };
  const good = (rows ?? []).filter((r) => !problem(r));
  const send = async () => {
    setBusy(true); setErr(undefined);
    try {
      const res = await post<any[]>(`${D}/staff/import`, { rows: good });
      refresh();
      onDone(res.filter((x) => x.ok), [...res.filter((x) => !x.ok).map((x) => ({ ...x, row: (rows ?? []).indexOf(good[x.row - 1]) + 1 })),
        ...(rows ?? []).map((r, i) => ({ r, i })).filter(({ r }) => problem(r)).map(({ r, i }) => ({ row: i + 1, name: `${r.familyName} ${r.givenName}`.trim(), error: problem(r) }))]);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const template = () => download(writeXlsx([
    { name: "Сотрудники", widths: [20, 16, 30, 16, 18], rows: [["Фамилия", "Имя", "Должность", "Логин", "Телефон"]] },
    { name: "Должности", widths: [34, 90], rows: [["Должность", "Что делает"], ...opts.jobs.map((j) => [j.name, j.description])] },
  ]), "dalacom-sotrudniki-shablon.xlsx");
  return (
    <Modal title="Сотрудники из Excel" onClose={onClose}>
      <div className="stack">
        <div className="small muted">Столбцы: <b>Фамилия, Имя, Должность</b>, по желанию Логин и Телефон. Должность — как в листе «Должности» шаблона. Логин пустой — придумаем из фамилии. Каждый получит временный пароль.</div>
        <div className="row">
          <button type="button" className="btn" onClick={template}><Icon name="docs" />Скачать шаблон</button>
          <label className="btn pri"><Icon name="upload" />Выбрать файл<input type="file" accept=".xlsx,.csv" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label>
          {file && <span className="small muted">{file}</span>}
        </div>
        <FormError err={err} />
        {rows && <>
          <Tw><table><thead><tr><th>#</th><th>Фамилия</th><th>Имя</th><th>Должность</th><th>Логин</th><th>Телефон</th><th></th></tr></thead>
            <tbody>{rows.map((r, i) => { const p = problem(r); return (
              <tr key={i}><td className="muted">{i + 1}</td><td>{r.familyName}</td><td>{r.givenName}</td><td>{jobOf(r.job)?.name ?? r.job}</td><td className="mono">{r.login || <span className="muted">авто</span>}</td><td>{r.phone}</td>
                <td>{p ? <span className="bad-t small">{p}</span> : <Pill tone="ok">ок</Pill>}</td></tr>); })}</tbody></table></Tw>
          <div className="row"><button type="button" className="btn pri" disabled={busy || !good.length} onClick={send}><Icon name="plus" />Добавить {good.length} {good.length === 1 ? "сотрудника" : "сотрудников"}</button>
            {good.length < rows.length && <span className="small muted">строки с ошибками пропустим: {rows.length - good.length}</span>}</div>
        </>}
      </div>
    </Modal>
  );
}

/** a long list of rights: the first few, the rest by «ещё N» */
function Short({ items, pills, empty = "—", max = 4 }: { items: string[]; pills?: boolean; empty?: string; max?: number }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <span className="muted">{empty}</span>;
  const shown = all ? items : items.slice(0, max);
  return <>{pills ? shown.map((x) => <Pill key={x}>{x}</Pill>) : shown.join(" · ")}
    {items.length > max && <button type="button" className="linkbtn small" onClick={() => setAll(!all)}>{all ? " свернуть" : ` и ещё ${items.length - max}`}</button>}</>;
}

function Staff({ tick }: { tick: number }) {
  const { data } = useData<any[]>(`${D}/staff`, [tick]);
  const { data: opts } = useData<StaffOpts>(`${D}/staff/options`);
  const [modal, setModal] = useState<ReactNode>(null);
  const [q, setQ] = useState("");
  const [check, setCheck] = useState<{ user: string; fn: string; res?: any }>({ user: "PR-kassir", fn: "PSP-billingRun-write" });
  const close = () => setModal(null);
  const manage = can("access");
  const me = auth.user?.login;
  const run = async () => {
    try { const r = await post<any>("/tmf-api/rolesAndPermissionsManagement/v5/checkPermission", { "@type": "CheckPermission", user: { "@type": "RelatedSecurityPrincipal", role: (data ?? []).find((p) => p.principal === check.user)?.role ?? "", securityPrincipal: { "@type": /^PR-/.test(check.user) ? "PartyRoleRef" : "ResourceRef", id: check.user } }, permissionSpecification: { "@type": "PermissionSpecificationRef", id: check.fn } }); setCheck({ ...check, res: r }); }
    catch (e: any) { toast(e.message, "err"); }
  };
  const showCreds = (items: Cred[], errors: any[] = []) => setModal(<CredsModal items={items} errors={errors} onClose={close} />);
  const reset = async (p: any) => {
    if (!confirm(`Выдать новый временный пароль сотруднику ${p.name}? Старый пароль перестанет работать, открытые сеансы закроются.`)) return;
    try { showCreds([await post<Cred>(`${D}/staff/${encodeURIComponent(p.login)}/password`)]); } catch (e: any) { toast(e.message, "err"); }
  };
  const remove = async (p: any) => {
    if (!confirm(`Удалить сотрудника ${p.name} (${p.login})? Вход закроется сразу; история действий сохранится.`)) return;
    try { await call("DELETE", `${D}/staff/${encodeURIComponent(p.login)}`); toast(`Удалён: ${p.name}`); refresh(); } catch (e: any) { toast(e.message, "err"); }
  };
  const granted = check.res?.characteristic?.find((c: any) => c.name === "permissionGranted")?.value;
  const people = (data ?? []).filter((p) => p.kind === "staff");
  const systems = (data ?? []).filter((p) => p.kind === "system");
  const ql = q.trim().toLowerCase();
  const shown = ql ? people.filter((p) => `${p.name} ${p.login} ${p.role} ${p.phone ?? ""}`.toLowerCase().includes(ql)) : people;
  const fns = [...new Set((data ?? []).flatMap((p) => p.permissions.map((x: any) => x.function)))];
  const fnName = (f: string) => (data ?? []).flatMap((p) => p.permissions).find((x: any) => x.function === f)?.name ?? f;
  return (
    <>
      <Top title="Сотрудники и права" />
      <div className="page">
        {modal}
        <div className="card">
          <h3><Icon name="users" />Сотрудники{data && <span className="muted"> · {people.length}</span>}<span className="grow" />
            {manage && opts && <>
              <button className="btn sm" onClick={() => setModal(<ImportStaffModal opts={opts} onClose={close} onDone={(items, errors) => showCreds(items, errors)} />)}><Icon name="upload" />Загрузить из Excel</button>
              <button className="btn sm pri" onClick={() => setModal(<AddStaffModal opts={opts} onClose={close} onDone={(c) => { refresh(); showCreds([c]); }} />)}><Icon name="plus" />Сотрудник</button>
            </>}</h3>
          <div className="row"><input className="staff__q" type="search" placeholder="Поиск: имя, логин, должность" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск сотрудника" /></div>
          {!data ? <Empty>Загрузка…</Empty> : (
            <Tw><table><thead><tr><th>Сотрудник</th><th>Должность</th><th>Может менять / видит</th>{manage && <th></th>}</tr></thead>
              <tbody>{shown.map((p) => (
                <tr key={p.login}>
                  <td className="staff__who"><b>{p.name}</b><div className="small muted">логин <span className="mono">{p.login}</span>{p.phone ? ` · ${p.phone}` : ""}</div><div className="small muted mono" title="TMF669 PartyRole · TMF672 PermissionSet">{p.partyRole} · {p.permissionSet}</div></td>
                  <td>{p.role}{p.customRights && <div><Pill tone="warn">права изменены</Pill></div>}{p.temporaryCredential && <div><Pill tone="info">временный пароль</Pill></div>}</td>
                  <td><Short items={p.permissions.map((x: any) => x.name)} pills empty="только просмотр" /><div className="small muted" style={{ marginTop: 4 }}>видит: <Short items={p.readPermissions.map((x: any) => x.name)} /></div></td>
                  {manage && <td><div className="staff__act">
                    {opts && <button className="btn sm" onClick={() => setModal(<RightsModal person={p} opts={opts} onClose={close} />)}><Icon name="shieldu" />Права</button>}
                    <button className="btn sm" onClick={() => void reset(p)}><Icon name="lock" />Временный пароль</button>
                    {p.login !== me && <button className="btn sm" onClick={() => void remove(p)}><Icon name="close" />Удалить</button>}
                  </div></td>}
                </tr>
              ))}</tbody></table></Tw>
          )}
        </div>
        <RightsMatrix />
        <div className="card"><h3>Системы</h3>{!data ? <Empty>Загрузка…</Empty> : (
          <Tw><table><thead><tr><th>Система</th><th>Роль</th><th>TM Forum</th><th>Может менять</th></tr></thead>
            <tbody>{systems.map((p) => (
              <tr key={p.login}><td><b>{p.name}</b><div className="small muted">токен системы</div></td><td>{p.role}</td><td className="small mono">ResourceRef {p.principal}<br />TMF672 {p.permissionSet}</td>
                <td>{p.permissions.map((x: any) => <Pill key={x.function}>{x.name}</Pill>)}</td></tr>))}</tbody></table></Tw>)}</div>
        <div className="card">
          <h3>Проверить право</h3>
          <div className="row staff__check">
            <select value={check.user} onChange={(e) => setCheck({ ...check, user: e.target.value, res: undefined })} aria-label="Кто">
              {(data ?? []).map((p) => <option key={p.principal} value={p.principal}>{p.name} · {p.role}</option>)}
            </select>
            <select value={check.fn} onChange={(e) => setCheck({ ...check, fn: e.target.value, res: undefined })} aria-label="Что">
              {fns.map((f) => <option key={f} value={`PSP-${f}-write`}>{fnName(f)}</option>)}
            </select>
            <button type="button" className="btn pri" onClick={run}>Проверить</button>
            {check.res && <Pill tone={granted ? "ok" : "bad"}>{granted ? "можно" : "нельзя"} · {check.res.id}</Pill>}
          </div>
        </div>
      </div>
    </>
  );
}

/** the rights matrix of the jobs, read from TMF672 PermissionSpecificationSet: ✔ changes · просмотр · — */
function RightsMatrix() {
  const { data } = useData<any>(`${D}/staff/matrix`);
  if (!data) return <div className="card"><h3>Матрица прав</h3><Empty>Загрузка…</Empty></div>;
  const cell = (v: string, kind: string) => v === "write" ? <b className="matrix__w">✔ меняет</b> : v === "read" ? (kind === "section" ? <span className="matrix__r">✔</span> : <span>просмотр</span>) : <span className="muted">—</span>;
  const part = (kind: string, title: string) => (
    <><tr><th colSpan={data.jobs.length + 1} className="matrix__g">{title}</th></tr>
      {data.rows.filter((r: any) => r.kind === kind).map((r: any) => (
        <tr key={r.permissionSpecification}><td>{r.name}<div className="small muted mono">{r.permissionSpecification}</div></td>
          {data.jobs.map((j: any) => <td key={j.id} className="matrix__c">{cell(r.access[j.id], kind)}</td>)}</tr>))}</>
  );
  return (
    <div className="card">
      <h3>Матрица прав</h3>
      <p className="small muted">Разделы — права на просмотр (action read): чего нет в матрице, того нет в меню, и сервер отвечает 403. Без права «Персональные данные» ИИН, телефон и e-mail маскируются в каждом ответе. Изменения — права action write.</p>
      <Tw><table className="matrix"><thead><tr><th>Функция</th>{data.jobs.map((j: any) => <th key={j.id} title={j.description}>{j.name}</th>)}</tr></thead>
        <tbody>{part("section", "Видит разделы")}{part("change", "Меняет")}</tbody></table></Tw>
    </div>
  );
}

/** mass billing run: one transaction per account, live progress */
function MassRunPanel({ tick }: { tick: number }) {
  const { data: pv } = useData<any>(`${D}/billing-runs/preview`, [tick]);
  const [run, setRun] = useState<any>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  useEffect(() => {
    if (!run || run.status !== "running") return;
    const t = setInterval(async () => {
      let v: any;
      try { v = await get(`${D}/billing-runs/${run.id}`); } catch { return; }   // a lost poll is retried on the next tick
      setRun(v);
      if (v.status !== "running") { clearInterval(t); refresh(); toast(`Цикл ${v.id}: выставлено ${v.summary.billed} счетов на ${kzt(v.summary.billedMinor)}, списано ${v.summary.debited}, отказов ${v.summary.rejected}`, v.summary.rejected ? "info" : "ok"); }
    }, 300);
    return () => clearInterval(t);
  }, [run?.id, run?.status]);
  const start = async () => {
    setBusy(true); setErr(undefined);
    try { setRun(await post(`${D}/billing-runs`, { async: true }, newKey())); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const load = async (n: number) => {
    setBusy(true);
    try { const r = await post(`${D}/demo/load`, { count: n }); toast(`Добавлено ${r.added} абонентов (всего ${r.total}). Запустите цикл — увидите прогресс`, "info"); refresh(); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const pct = run ? Math.round((run.processed / Math.max(1, run.total)) * 100) : 0;
  return (
    <div className="card">
      <h3><Icon name="play" />Расчётный цикл<span className="grow" /><span className="small muted">транзакция на каждый лицевой счёт · повтор безопасен</span></h3>
      {pv && <p className="small muted">Бизнес-дата {d(pv.today)}. Постоплата — счета за расчётные месяцы, закончившиеся к бизнес-дате (от дня подключения); предоплата — абонплата за <b>{month(pv.prepaidPeriod)}</b> с баланса. Начисление идёт с подтверждённой даты активации (TMFS005); разовые платы и скидки — отдельными строками.</p>}
      <FormError err={err} />
      <div className="row">
        <button hidden={!can("billingRun")} className="btn pri" disabled={busy || run?.status === "running"} onClick={start}><Icon name="play" />Запустить цикл по всем счетам</button>
        <button hidden={!can("simulation")} className="btn" disabled={busy || run?.status === "running"} onClick={() => load(2000)} title="Вымышленные постоплатные абоненты для показа массового цикла"><Icon name="users" />+2 000 абонентов (нагрузка)</button>
      </div>
      {run && (
        <div className="massrun">
          <div className="flow__r small"><span><b>{run.id}</b> · {run.status === "running" ? "идёт расчёт…" : run.status === "done" ? "готово" : run.status}</span><span className="mono">{run.processed.toLocaleString("ru-RU")} / {run.total.toLocaleString("ru-RU")} лицевых счетов · {pct}%</span></div>
          <div className="bar big"><i className={run.status === "done" ? "ok" : "run"} style={{ width: `${pct}%` }} /></div>
          {run.status === "done" && <>
            <div className="row" style={{ marginTop: 8 }}>{Object.entries({ billed: "выставлено", alreadyBilled: "уже было", debited: "списано", alreadyDebited: "уже списано", rejected: "отказ", noCharges: "нет начислений", closed: "период закрыт", errors: "ошибки" })
              .filter(([k]) => run.summary[k]).map(([k, l]) => <Pill key={k} tone={k === "rejected" || k === "errors" ? "bad" : k === "billed" || k === "debited" ? "ok" : ""}>{l}: {run.summary[k].toLocaleString("ru-RU")}</Pill>)}
              <Pill tone="info">на сумму {kzt(run.summary.billedMinor + run.summary.debitedMinor)}</Pill></div>
            {run.results.length > 0 && <div style={{ marginTop: 10 }}><RunResults r={{ ...run, results: run.results.slice(0, 50) }} /></div>}
          </>}
        </div>
      )}
    </div>
  );
}

function UnidentifiedCard({ tick }: { tick: number }) {
  const { data } = useData<any[]>(`${D}/payments/unidentified`, [tick]);
  const [to, setTo] = useState<Record<string, string>>({});
  const queued = (data ?? []).filter((r) => r.status === "queued");
  const assign = async (id: string) => {
    try { const r = await post(`${D}/payments/${id}/assign`, { accountId: (to[id] ?? "").trim().toUpperCase() }, newKey()); toast(`Платёж ${id} привязан к ${r.account} и проведён как ${r.posted}`); refresh(); }
    catch (e: any) { toast(e.message, "err"); }
  };
  return (
    <div className="card">
      <h3><Icon name="pay" />Неопознанные платежи<span className="grow" />{queued.length > 0 && <Pill tone="warn">в очереди: {queued.length}</Pill>}</h3>
      <p className="small muted">Платёж с неизвестным лицевым счётом не теряется и не проводится сам: он ждёт ручного разбора. Оператор находит плательщика и привязывает платёж — постоплата гасит счета, аванс идёт на баланс.</p>
      {!data?.length ? <Empty>Очередь пуста</Empty> : (
        <Tw><table className="rows"><thead><tr><th>Платёж</th><th className="n">Сумма</th><th>Указанный ЛС</th><th>Поступил</th><th>Разбор</th></tr></thead>
          <tbody>{data.slice(0, 12).map((r) => (
            <tr key={r.id}><td className="mono">{r.id}<div className="small muted">{r.channel ?? ""}{r.correlator_id ? ` · ${r.correlator_id}` : ""}</div></td><td className="n"><b>{kzt(r.amount_minor)}</b></td><td className="mono">{r.account_ref ?? "—"}</td><td className="small">{dt(r.received)}</td>
              <td>{r.status === "queued" ? <div className="row"><input className="sm" style={{ width: 110 }} placeholder="LS-…" aria-label={`Лицевой счёт для ${r.id}`} value={to[r.id] ?? ""} onChange={(e) => setTo({ ...to, [r.id]: e.target.value })} /><button hidden={!can("unidentifiedPayment")} className="btn sm pri" disabled={!to[r.id]} onClick={() => assign(r.id)}>Привязать</button></div>
                : <><Pill tone="ok">привязан</Pill><div className="small"><AccLink id={r.assigned_account} /> · <span className="mono muted">{r.assigned_payment}</span></div></>}</td></tr>))}</tbody></table></Tw>
      )}
    </div>
  );
}

function RevenueCard({ tick }: { tick: number }) {
  const { data: clk } = useData<any>(`${D}/clock`, [tick]);
  const [picked, setPeriod] = useState("");
  const period = picked || String(clk?.today ?? "").slice(0, 7);
  const { data } = useData<any>(period ? `${D}/reports/prepaid-revenue?period=${period}` : null, [tick, period]);
  return (
    <div className="card">
      <h3><Icon name="dash" />Выручка аванса по месяцам<span className="grow" /><input type="month" className="sm" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Месяц" /></h3>
      <p className="small muted">Месяц аванса делится между календарными месяцами по дням (без НДС): списание 15.11 за 15.11–14.12 — часть в ноябрь, часть в декабрь.</p>
      <div className="tariff__p">{kzt(data?.revenueMinor ?? 0)}<span>выручка {month(period)} без НДС</span></div>
      {data?.lines?.length ? <Tw><table className="rows"><thead><tr><th>Лицевой счёт</th><th>Покрытие</th><th className="n">Месяц без НДС</th><th className="n">Дней</th><th className="n">В {month(period)}</th></tr></thead>
        <tbody>{data.lines.slice(0, 15).map((l: any) => <tr key={l.charge}><td><AccLink id={l.account} /></td><td className="small">{l.cover}</td><td className="n">{kzt(l.netMinor)}</td><td className="n">{l.days} / {l.totalDays}</td><td className="n"><b>{kzt(l.revenueMinor)}</b></td></tr>)}</tbody></table></Tw> : <Empty>Нет списаний аванса, покрывающих этот месяц</Empty>}
    </div>
  );
}

function PeriodsCard({ tick }: { tick: number }) {
  const { data } = useData<any[]>(`${D}/periods`, [tick]);
  const close = async (p: string) => {
    try { const r = await post(`${D}/periods/${p}/close`, { note: "Период закрыт для бухгалтерии" }, newKey()); toast(`Период ${month(r.period)} закрыт: ${r.bills} счетов на ${kzt(r.amountMinor)}`); refresh(); }
    catch (e: any) { toast(e.message, "err"); }
  };
  return (
    <div className="card">
      <h3><Icon name="lock" />Закрытие периода</h3>
      <p className="small muted">Закрытый месяц не пересчитывается: новые счета и изменения с датой внутри периода запрещены, корректировки проводятся отдельными записями в открытом периоде. Закрывает руководитель.</p>
      <div className="periods">{(data ?? []).map((p) => (
        <div key={p.period} className={`period ${p.closed ? "closed" : ""}`}>
          <b>{month(p.period)}</b><span className="small muted">{p.bills} счетов · {kzt(p.amountMinor)}</span>
          {p.closed ? <Pill tone="ok"><Icon name="lock" />закрыт</Pill> : p.canClose ? <button hidden={!can("periodClose")} className="btn sm" onClick={() => close(p.period)}>Закрыть</button> : <Pill>открыт</Pill>}
        </div>))}</div>
    </div>
  );
}

function ReversalModal({ payment, onClose }: { payment: any; onClose: () => void }) {
  const [reason, setReason] = useState("Возврат банком: операция оспорена держателем карты");
  const act = useAction();
  const submit = async (e: any) => {
    e.preventDefault();
    const r = await act.run((key) => post(`${D}/payments/${payment.id}/reversal`, { reason }, key));
    if (r) { toast(`Платёж ${payment.id} сторнирован: долг восстановлен${r.reopened.length ? ` по ${r.reopened.map((x: any) => x.bill).join(", ")}` : ""}`, "info"); onClose(); }
  };
  return (
    <Modal title={`Сторно платежа ${payment.id}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="small">Банк отменил платёж на <b>{kzt(payment.amount_minor)}</b>. Платёж не удаляется: он получает статус «сторнирован», разнесение по счетам отменяется, долг открывается снова, правило просрочки проверяется заново.</div>
        <Field label="Причина (обязательно)"><input value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} required /></Field>
        <FormError err={act.err} />
        <div className="row"><button className="btn pri danger-bg" disabled={act.busy}>Сторнировать</button><button type="button" className="btn" onClick={onClose}>Отмена</button></div>
      </form>
    </Modal>
  );
}

const LINE_STATUS: Record<string, [string, string]> = { matched: ["совпало", "ok"], posted_now: ["проведён при сверке", "ok"], missing_in_billing: ["нет в биллинге", "bad"], amount_mismatch: ["расхождение суммы", "warn"] };

function Reconciliation({ tick }: { tick: number }) {
  const { data: list } = useData<any[]>(`${D}/reconciliations`, [tick]);
  const [cur, setCur] = useState<any>();
  const v = cur ? (list ?? []).find((x) => x.statement.id === cur) ?? list?.[0] : list?.[0];
  const [busy, setBusy] = useState(false);
  const runDemo = async () => { setBusy(true); try { const r = await post(`${D}/reconciliations`, { demo: true }, newKey()); setCur(r.statement.id); refresh(); } catch (e: any) { toast(e.message, "err"); } setBusy(false); };
  const postLine = async (l: any) => { try { await post(`${D}/reconciliations/${l.statement_id}/lines/${l.id}/post`); toast(`Платёж ${l.bank_ref} проведён на ${l.account_id}`); refresh(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <div className="stack">
      <div className="card">
        <h3><Icon name="docs" />Сверка с банком<span className="grow" /><button hidden={!can("reconciliation")} className="btn pri sm" disabled={busy} onClick={runDemo}><Icon name="play" />Загрузить выписку Kaspi (демо)</button></h3>
        {!v ? <Empty>Выписок ещё нет — загрузите демо-выписку</Empty> : <>
          <div className="recon">
            <div><span>Строк в выписке</span><b>{v.summary.lines}</b><small>{kzt(v.summary.amountMinor)}</small></div>
            <div className="ok"><span>Совпало</span><b>{v.summary.matched}</b></div>
            <div className={v.summary.missingInBilling ? "bad" : ""}><span>Нет в биллинге</span><b>{v.summary.missingInBilling}</b></div>
            <div className={v.summary.mismatch ? "warn" : ""}><span>Расхождение суммы</span><b>{v.summary.mismatch}</b></div>
            <div className={v.summary.missingInBank ? "warn" : ""}><span>Нет в банке</span><b>{v.summary.missingInBank}</b></div>
          </div>
          <Tw><table className="rows"><thead><tr><th>Транзакция банка</th><th>Дата</th><th>Плательщик</th><th className="n">Сумма</th><th>Результат</th><th /></tr></thead>
            <tbody>{[...v.lines].sort((a: any, b: any) => (a.status === "matched" ? 1 : 0) - (b.status === "matched" ? 1 : 0)).map((l: any) => (
              <tr key={l.id} className={l.status === "missing_in_billing" ? "rejected" : ""}><td className="mono">{l.bank_ref}</td><td>{d(l.bank_date)}</td><td className="small">{l.account_id ? <AccLink id={l.account_id} name={l.payer} /> : l.payer}</td>
                <td className="n">{kzt(l.amount_minor)}</td><td><Pill tone={LINE_STATUS[l.status][1]}>{LINE_STATUS[l.status][0]}</Pill>{l.payment_id && <div className="small mono muted">{l.payment_id}</div>}{l.note && l.status !== "matched" && <div className="small muted">{l.note}</div>}</td>
                <td>{l.status === "missing_in_billing" && <button hidden={!can("reconciliation")} className="btn sm pri" onClick={() => postLine(l)}>Провести</button>}</td></tr>))}</tbody></table></Tw>
        </>}
      </div>
    </div>
  );
}

/** TMFS005 «Billing — Fiber Contract» v2.2.0 (GA, TM Forum Approved): what is implemented, by item */
const TMFS005: [string, "ok" | "part" | "no", string][] = [
  ["Начисление с даты, когда продукт стал активным", "ok", "Подписка ждёт подтверждения активации от OSS/техучёта; startDate = подтверждённая дата"],
  ["Первый счёт включает пропорциональную часть с даты активации", "ok", "Догоняющий расчёт всех периодов с месяца активации; формула дни/месяц в строке"],
  ["Абонплата, разовые платежи, скидки — отдельные строки AppliedCustomerBillingRate", "ok", "recurring / onetime / discount; скидка пропорциональна дням, −N% на M месяцев"],
  ["Налоги как applied tax rate", "ok", "Цена каталога без НДС, НДС 16 % сверху (POP price + tax; в строке dutyFree/taxIncluded)"],
  ["Жизненный цикл счёта New → OnHold → Validated → Sent", "ok", "Состояния TMF678 + partiallyPaid/settled по оплатам"],
  ["Цикл задаёт срок оплаты, напоминания и даты ограничений", "ok", "Месяц от дня подключения, счёт на следующий день, срок 9 дней, напоминание за 3 дня (TMF681), минимальный доступ через 15 дней после срока (GRACE_DAYS), закрытие через 90 дней без оплаты"],
  ["Счёт запускается календарным событием цикла", "ok", "Расчётный цикл: транзакция на каждый счёт, прогресс, безопасный повтор"],
  ["Абонплата авансом (recurring in advance)", "part", "Предоплата — авансом; постоплата — за закрытый период по ТЗ DALACOM (TMFS005 допускает иной выбор CSP)"],
  ["Расчёт строк по событию ProductStateChangeEvent (TMF637)", "part", "Строки создаются при расчёте цикла; события TMF637/TMF688 публикуются, но предрасчёт по событию не делается"],
  ["Возврат предоплаченной абонплаты при расторжении", "part", "Постоплата: начисление останавливается с даты окончания; предоплата: ручных корректировок нет — открытый вопрос блюпринта"],
  ["Тарификация потребления (TMF635/TMF767)", "no", "Вне объёма: домашний интернет с фиксированной абонплатой"],
  ["Обмен событиями: TMF688 централизованно или point-to-point", "ok", "Point-to-point: /hub и /listener каждого API; события доступа — во внутренней шине"],
];

function Tmfs005() {
  const tone = { ok: ["ok", "реализовано"], part: ["warn", "частично"], no: ["", "вне объёма"] } as const;
  return (
    <div className="card">
      <h3><Icon name="check" />Официальный use case TM Forum: TMFS005 «Billing — Fiber Contract» v2.2.0<span className="grow" /><Pill tone="ok">GA · TM Forum Approved</Pill></h3>
      <p className="small muted">Источник — база знаний TM Forum для ИИ-агентов github.com/tmforum-oda/oda-agent-skills-marketplace (use case из IG1228). Сверка поведения DALACOM с каждым положением use case:</p>
      <Tw><table className="rows"><thead><tr><th>Положение TMFS005</th><th>Статус</th><th>Как сделано в DALACOM</th></tr></thead>
        <tbody>{TMFS005.map(([k, st, how]) => <tr key={k}><td>{k}</td><td><Pill tone={tone[st][0]}>{tone[st][1]}</Pill></td><td className="small">{how}</td></tr>)}</tbody></table></Tw>
    </div>
  );
}

function McpCard() {
  const tools = ["find_account", "get_account", "why_no_access", "explain_bill", "explain_charge", "run_billing_cycle", "register_test_payment", "topup_balance", "unidentified_payments", "get_overview", "set_business_date", "reconcile_bank_statement", "order_status", "installer_rewards", "customer_notifications"];
  return (
    <div className="card">
      <h3><Icon name="api" />MCP-сервер для ИИ-агентов<span className="grow" /><span className="small mono muted">npm run mcp</span></h3>
      <p className="small muted">Как модуль техучёта DALACOM: stdio, ответы {"{ok, error:{code,message}}"}, деньги идемпотентны по номеру банковской транзакции. Агент работает как оператор «ИИ-агент (MCP)» — каждое его действие видно в журнале.</p>
      <div className="row">{tools.map((t) => <span key={t} className="apichip">{t}</span>)}</div>
      <pre className="json" style={{ marginTop: 12 }}>{`{
  "mcpServers": {
    "dalacom-billing": {
      "command": "node",
      "args": ["<папка>/node_modules/tsx/dist/cli.mjs",
               "<папка>/src/mcp/server.ts"],
      "env": { "BILLING_URL": "http://localhost:8787" }
    }
  }
}`}</pre>
    </div>
  );
}

/* ═══════════════════════ Заказы и монтаж (TMF622 · BP-13 · TMF681) ═══════════════════════ */

const ORDER_STATE: Record<string, [string, string]> = {
  acknowledged: ["Принят", ""], inProgress: ["В работе", "info"], completed: ["Исполнен", "ok"], cancelled: ["Отменён", ""], failed: ["Ошибка", "bad"], held: ["Приостановлен", "warn"],
};
const REWARD_STATE: Record<string, [string, string]> = { accrued: ["Начислено", "info"], draft: ["В отчёте", "warn"], approved: ["Согласовано", "info"], paid: ["Выплачено", "ok"], rejected: ["Отклонено", ""] };
const PAYOUT_STATE: Record<string, [string, string]> = { draft: ["Ждёт согласования", "warn"], approved: ["Согласован", "info"], paid: ["Выплачен", "ok"], rejected: ["Отклонён", ""] };
const MSG_KIND: Record<string, string> = {
  order_accepted: "Заказ принят", activated: "Подключение", bill_issued: "Новый счёт", due_reminder: "Напоминание", restricted: "Ограничение",
  restored: "Восстановление", payment_received: "Платёж", topup: "Пополнение", low_balance: "Низкий баланс", autopay: "Автоплатёж",
};
const kindOf = (m: any) => m.characteristic?.find((c: any) => c.name === "notificationKind")?.value;

function Tracker({ steps }: { steps: any[] }) {
  const cur = steps.findIndex((x) => !x.done);
  return <ol className="trk">{steps.map((s, i) => <li key={s.key} className={s.done ? "done" : cur === i ? "cur" : ""}><i>{s.done ? <Icon name="check" /> : i + 1}</i><span>{s.title}{s.note ? <em>{s.note}</em> : null}</span></li>)}</ol>;
}

function Messages({ rows }: { rows: any[] }) {
  if (!rows?.length) return <Empty>Уведомлений нет</Empty>;
  const tone = (k: string) => (k === "restricted" || k === "due_reminder" || k === "low_balance" ? "warn" : k === "activated" || k === "restored" || k === "autopay" ? "ok" : "info");
  return <ul className="msgs">{rows.map((m) => <li key={m.id}>
    <div className="msgs__h"><Pill tone={tone(kindOf(m))}>{MSG_KIND[kindOf(m)] ?? m.subject}</Pill>
      <span className="small muted">{dt(m.sendTime)} · {m.messageType} {m.receiver?.[0]?.phoneNumber ?? m.receiver?.[0]?.email ?? ""}</span><span className="grow" />
      {m.receiver?.[0]?.appUserId && <a className="mono small" href={`#/accounts/${m.receiver[0].appUserId}`}>{m.receiver[0].appUserId}</a>}<span className="mono small muted">{m.id}</span></div>
    <div>{m.content}</div></li>)}</ul>;
}

function PaymentMethods({ rows, autopay }: { rows: any[]; autopay: string | null }) {
  if (!rows?.length) return <span className="small muted">нет сохранённых</span>;
  return <>{rows.map((m) => <span key={m.id} className={`pm ${m.id === autopay ? "pm--auto" : ""}`}><Icon name={m["@type"] === "bankCard" ? "pay" : "wallet"} />{m.name}{m.lastFourDigits ? ` ·${m.lastFourDigits}` : ""}{m.id === autopay ? <b>автоплатёж</b> : null}</span>)}</>;
}

function Orders({ tick }: { tick: number }) {
  const { data: orders } = useData<any[]>(`${D}/orders`, [tick]);
  const { data: inst } = useData<any>(`${D}/installers`, [tick]);
  const { data: shares } = useData<any[]>(`${D}/installer-rewards`, [tick]);
  const act = useAction();
  const [period, setPeriod] = useState("");
  const [open, setOpen] = useState<string>();
  const [woAsc, setWoAsc] = useState(false);
  const doIt = async (fn: () => Promise<any>, msg: (r: any) => string) => { const r = await act.run(fn); if (r) toast(msg(r)); };
  const openPeriods = [...new Set((shares ?? []).filter((r) => r.status === "accrued").map((r) => String(r.completed).slice(0, 7)))].sort();
  const per = period && openPeriods.includes(period) ? period : openPeriods[0] ?? "";
  const total = (pred: (s: any) => boolean) => (shares ?? []).filter(pred).reduce((a, r) => a + r.amount, 0);
  const instName = (id: string) => (inst?.installers ?? []).find((i: any) => i.id === id)?.name ?? id;
  const RS = "/tmf-api/revenueSharingReportManagement/v5/partyRevSharingReport";
  const setItems = (r: any, status: string) => call("PATCH", `${RS}/${r.id}`, { partyRevSharingReportItem: r.partyRevSharingReportItem.map((i: any) => ({ id: i.id, status: i.status === "rejected" ? i.status : status })) });
  const itemsStatus = (r: any) => [...new Set((r.partyRevSharingReportItem ?? []).map((i: any) => i.status))].join(", ");
  return (
    <>
      <Top title="Заказы и монтаж">
        <a className="btn pri" href="/app/" target="_blank" rel="noreferrer"><Icon name="arrow" />Приложение абонента</a>
      </Top>
      <div className="page">
        <div className="grid g4">
          <Kpi icon="order" label="Заказы в работе" value={(orders ?? []).filter((o) => o.state === "inProgress").length} sub={`исполнено ${(orders ?? []).filter((o) => o.state === "completed").length} · отменено ${(orders ?? []).filter((o) => o.state === "cancelled").length}`} />
          <Kpi icon="users" label="Инсталляторы" value={inst?.installers?.length ?? "—"} sub={`штатных ${(inst?.installers ?? []).filter((i: any) => i.kind === "staff").length} · партнёров ${(inst?.installers ?? []).filter((i: any) => i.kind === "partner").length}`} />
          <Kpi icon="wallet" label="Начислено, не в отчёте" value={kztV(total((s) => s.status === "accrued"))} sub={`в отчётах ${kztV(total((s) => ["draft", "approved"].includes(s.status)))}`} />
          <Kpi icon="check" label="Выплачено инсталляторам" value={kztV(total((s) => s.status === "paid"))} sub={plural((shares ?? []).filter((r) => r.status === "paid").length, "наряд", "наряда", "нарядов")} />
        </div>
        <OrdersSplit orders={orders} act={act} doIt={doIt} instName={instName} tick={tick} />
        <div className="grid g21">
          <div className="card">
            <h3><Icon name="users" />Инсталляторы и вознаграждение</h3>
            <p className="small muted">{(inst?.algorithms ?? []).map((a: any) => `${a.name} — ${kztV(a.amount)}`).join("; ")}. Начисляется один раз за выполненный наряд.</p>
            <Tw><table className="rows"><thead><tr><th>Инсталлятор (PartyRole)</th><th>Тип</th><th>Статус</th><th className="n">Рейтинг</th><th className="n">Нарядов в работе</th><th className="n">Выполнено</th><th className="n">В день визита</th><th className="n">К выплате</th><th className="n">Выплачено</th></tr></thead>
              <tbody>{(inst?.installers ?? []).map((i: any) => <tr key={i.id}><td><b>{i.name}</b><div className="small muted mono">{i.id} · {i.partyType} {i.partyId} · {i.phone}</div></td><td><Pill tone={i.kind === "partner" ? "vio" : "info"}>{i.kind === "partner" ? "Партнёр" : "Штатный"}</Pill></td>
                <td><InstAvail i={i} all={inst?.availabilities ?? {}} act={act} doIt={doIt} /></td>
                <td className="n">★ {i.rating}</td><td className="n">{i.openJobs}</td><td className="n">{i.completed}</td><td className="n">{i.onTime}</td><td className="n">{kztV(i.accrued + i.inReport)}</td><td className="n ok-t">{kztV(i.paid)}</td></tr>)}</tbody></table></Tw>
            <div className="row" style={{ margin: "18px 0 8px" }}><h4 style={{ margin: 0 }}>Выполненные наряды и расчёт</h4><span className="grow" /><SortDate asc={woAsc} onChange={setWoAsc} /></div>
            <Tw><table className="rows"><thead><tr><th>Наряд</th><th>Инсталлятор</th><th>Подключение</th><th>Алгоритмы</th><th className="n">Сумма</th><th>Статус</th></tr></thead>
              <tbody>{[...(shares ?? [])].sort((a, b) => (woAsc ? 1 : -1) * String(a.completed ?? "").localeCompare(String(b.completed ?? ""))).slice(0, 30).map((r) => <tr key={r.workOrder}><td className="mono small">{r.workOrder}<div className="muted">{d(r.completed)}{r.appointmentDate ? ` · визит ${d(r.appointmentDate)}` : ""}</div></td><td className="small">{r.installer.name}</td><td className="small"><AccLink id={r.account} /><div className="muted mono">{r.order ?? r.techOrderId}</div></td><td className="small muted">{r.algorithms.map((a: any) => `${a.name} ${kztV(a.amount)}`).join(" + ")}</td><td className="n">{kztV(r.amount)}</td><td><Pill tone={REWARD_STATE[r.status]?.[1]}>{REWARD_STATE[r.status]?.[0] ?? r.status}</Pill>{r.report ? <div className="small muted mono">{r.report}</div> : null}</td></tr>)}</tbody></table></Tw>
          </div>
          <div className="card">
            <h3><Icon name="docs" />Реестры выплат</h3>
            <p className="small muted">Формирует оператор (POST partyRevSharingReport), согласует руководитель — не автор отчёта (PATCH позиций: approved), затем выплата (paid).</p>
            <div className="row">
              <select value={per} onChange={(e) => setPeriod(e.target.value)} aria-label="Период">{openPeriods.length ? openPeriods.map((p) => <option key={p} value={p}>{month(p)}</option>) : <option value="">нет начислений вне отчётов</option>}</select>
              <button hidden={!can("installerPayout")} className="btn pri sm" disabled={!per || act.busy} onClick={() => doIt(() => post(RS, { "@type": "PartyRevSharingReport", money: { unit: "KZT", value: 0 }, partyRevSharingModel: { id: inst?.model, "@type": "PartyRevSharingModelRef" }, partyRevSharingReportItem: [{ "@type": "PartyRevSharingReportItem", billPeriod: { startDateTime: `${per}-01T00:00:00+05:00` } }] }, newKey()), (r) => `Отчёт ${r.id}: ${kztV(r.money?.value)} — ждёт согласования руководителя`)}><Icon name="plus" />Сформировать отчёт</button>
            </div>
            <ul className="payouts">{(inst?.reports ?? []).map((r: any) => {
              const st = itemsStatus(r);
              return <li key={r.id}>
                <div className="row"><b className="mono">{r.id}</b><span>{month(String(r.partyRevSharingReportItem?.[0]?.billPeriod?.startDateTime ?? "").slice(0, 7))}</span><span className="grow" /><Pill tone={PAYOUT_STATE[st]?.[1] ?? "info"}>{PAYOUT_STATE[st]?.[0] ?? st}</Pill></div>
                <div className="small">{plural((r.partyRevSharingReportItem ?? []).reduce((a: number, i: any) => a + (i.sharingReportItemIDetail?.length ?? 0), 0), "наряд", "наряда", "нарядов")} · <b>{kztV(r.money?.value)}</b></div>
                <div className="small muted">{(r.partyRevSharingReportItem ?? []).map((i: any) => `${i.relatedParty?.partyOrPartyRole?.partyName}: ${kztV(i.money?.value)} (${i.status})`).join("; ")}</div>
                {st === "draft" && <button hidden={!can("installerPayoutApprove")} className="btn sm" disabled={act.busy} onClick={() => doIt(() => setItems(r, "approved"), () => `Отчёт ${r.id} согласован`)}><Icon name="check" />Согласовать</button>}
                {st === "approved" && <button hidden={!can("installerPayout")} className="btn sm pri" disabled={act.busy} onClick={() => doIt(() => setItems(r, "paid"), () => `Отчёт ${r.id} выплачен`)}><Icon name="pay" />Отметить выплату</button>}
              </li>;
            })}</ul>
          </div>
        </div>
      </div>
    </>
  );
}

/** who works: the office changes an installer's status (TMF669 PartyRole characteristic "availability" — the same field the installer
 *  sets in his app). Away with a return day — WFM counts him from that day; otherwise he gets no jobs and takes no visit windows. */
function InstAvail({ i, all, act, doIt }: { i: any; all: Record<string, string>; act: ReturnType<typeof useAction>; doIt: (fn: () => Promise<any>, msg: (r: any) => string) => void }) {
  const set = (availability: string, availableFrom?: string) => doIt(() => post(`${D}/installers/${i.id}/availability`, { availability, availableFrom: availableFrom || null }), (r) => `${r.name}: ${all[r.availability] ?? r.availability}${r.availableFrom ? ` до ${d(r.availableFrom)}` : ""}`);
  const on = i.availability === "onShift";
  return (
    <div className={`iav ${on ? "iav--on" : ""}`}>
      <label className="iav__s"><i aria-hidden="true" /><select value={i.availability} disabled={act.busy || !can("order")} aria-label={`Статус: ${i.name}`} onChange={(e) => set(e.target.value)}>
        {Object.entries(all).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {!on && <label className="iav__d"><span>выйдет</span><input type="date" value={i.availableFrom ?? ""} disabled={act.busy || !can("order")} onChange={(e) => set(i.availability, e.target.value)} aria-label={`День выхода: ${i.name}`} /></label>}
      {i.availabilityBy && <span className="iav__by">{i.availabilityBy}</span>}
    </div>
  );
}

/** the order registry on the left, the selected work order on the right (address, visit, installer, progress, the next allowed action);
 *  on a narrow screen the details open on their own and «К списку» returns to the same filters and scroll position */
function OrdersSplit({ orders, act, doIt, instName, tick }: { orders?: any[]; act: ReturnType<typeof useAction>; doIt: (fn: () => Promise<any>, msg: (r: any) => string) => void; instName: (id: string) => string; tick: number }) {
  const [q, setQ] = useState("");
  const [st, setSt] = useState("");
  const [sel, setSel] = useState<string>();
  const [narrowOpen, setNarrowOpen] = useState(false);
  const scrollY = useRef(0);
  const [asc, setAsc] = useState(false);   // by the order date (TMF622 orderDate): newest first unless asked otherwise
  const list = (orders ?? []).filter((o) => (!st || o.state === st) && (!q || `${o.id} ${o.customer} ${o.account} ${o.product?.address} ${o.product?.workOrder?.id}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (asc ? 1 : -1) * (String(a.orderDate ?? "").localeCompare(String(b.orderDate ?? "")) || a.id.localeCompare(b.id, "en", { numeric: true })));
  const cur = list.find((o) => o.id === sel) ?? (orders ?? []).find((o) => o.id === sel) ?? list.find((o) => o.state === "inProgress") ?? list[0];
  const pick = (id: string) => { setSel(id); if (matchMedia("(max-width: 1100px)").matches) { scrollY.current = scrollY.current || window.scrollY; setNarrowOpen(true); window.scrollTo(0, 0); } };
  const back = () => { setNarrowOpen(false); requestAnimationFrame(() => window.scrollTo(0, scrollY.current)); scrollY.current = 0; };
  const wo = cur?.product?.workOrder;
  const visit = cur?.product?.appointment;
  return (
    <div className={`osplit ${narrowOpen ? "osplit--detail" : ""}`}>
      <div className="card osplit__list">
        <h3><Icon name="order" />Реестр заказов</h3>
        <div className="filters">
          <div className="search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Заказ, адрес или абонент" aria-label="Поиск заказов" /></div>
          <SortDate asc={asc} onChange={setAsc} />
          <select value={st} onChange={(e) => setSt(e.target.value)} aria-label="Состояние"><option value="">Все состояния</option>{Object.entries(ORDER_STATE).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
        {!orders ? <Empty>Загрузка…</Empty> : !list.length ? <Empty>{orders.length ? "По фильтру заказов нет" : "Заказов нет — оформите в приложении абонента"}</Empty> : (
          <Tw><table className="rows"><thead><tr><th>Заказ</th><th>Адрес</th><th>Визит</th><th>Состояние</th></tr></thead>
            <tbody>{list.map((o) => <tr key={o.id} className={`click ${cur?.id === o.id ? "is-sel" : ""}`} aria-selected={cur?.id === o.id} onClick={() => pick(o.id)}>
              <td><b className="mono">{o.id}</b><div className="small muted">{o.customer}</div><div className="small muted num">{dt(o.orderDate)}</div></td>
              <td className="small">{o.product?.address ?? "—"}</td>
              <td className="small">{o.product?.appointment ? `${d(o.product.appointment.date)}, ${o.product.appointment.slot}` : d(o.requestedStartDate?.slice(0, 10))}</td>
              <td><Pill tone={ORDER_STATE[o.state]?.[1]}>{ORDER_STATE[o.state]?.[0] ?? o.state}</Pill></td></tr>)}</tbody></table></Tw>)}
      </div>
      {cur && <div key={cur.id} className="card osplit__det" aria-live="polite">
        <button className="btn sm osplit__back" onClick={back}><Icon name="back" />К списку</button>
        <h3>{wo ? <>Наряд <span className="mono">{wo.id}</span></> : <>Заказ <span className="mono">{cur.id}</span></>}<span className="grow" /><Pill tone={ORDER_STATE[wo?.state ?? cur.state]?.[1]}>{ORDER_STATE[wo?.state ?? cur.state]?.[0] ?? wo?.state ?? cur.state}</Pill></h3>
        <dl className="kv">
          <dt>Заказ</dt><dd className="mono">{cur.id} <span className="muted">· {dt(cur.orderDate)}</span></dd>
          <dt>Клиент</dt><dd>{cur.customer}{cur.account ? <> · <AccLink id={cur.account} /></> : null}</dd>
          <dt>Адрес</dt><dd>{cur.product?.address ?? "—"}</dd>
          <dt>Визит</dt><dd>{visit ? `${d(visit.date)}, ${visit.slot}` : d(cur.requestedStartDate?.slice(0, 10))}</dd>
          <dt>Инсталлятор</dt><dd>{wo?.installerId ? <b>{instName(wo.installerId)}</b> : <span className="muted">не нужен или ещё не назначен</span>}</dd>
          <dt>Услуга</dt><dd>{cur.product?.name ?? <span className="muted">без тарифа</span>}</dd>
          <dt>В месяц</dt><dd className="num">{kztV(cur.orderTotalPrice?.find((p: any) => p.priceType === "recurring")?.price?.taxIncludedAmount?.value)}</dd>
        </dl>
        <h4 className="osplit__h4">Ход работ</h4>
        <OrderTrack id={cur.id} tick={tick} />
        <ServiceTest id={cur.id} tick={tick} />
        {wo?.state === "inProgress" && <button hidden={!can("order")} className="btn pri osplit__go" disabled={act.busy} onClick={() => doIt(() => call("PATCH", `/tmf-api/workOrderManagement/v4/workOrder/${wo.id}`, { state: "completed" }), () => `${wo.id}: наряд выполнен — OSS активирует услугу`)}><Icon name="check" />Завершить наряд</button>}
        <FormError err={act.err} />
      </div>}
    </div>
  );
}

/** sort by date: newest first ↔ oldest first */
function SortDate({ asc, onChange }: { asc: boolean; onChange: (asc: boolean) => void }) {
  return <button type="button" className="btn sm sortd" onClick={() => onChange(!asc)} aria-label={`Сортировка по дате: ${asc ? "сначала старые" : "сначала новые"}. Изменить`}>
    <Icon name="calendar" />{asc ? "Сначала старые" : "Сначала новые"}<span className={`sortd__a ${asc ? "is-up" : ""}`} aria-hidden="true">↓</span></button>;
}

/** «Подтверждение системы» (handoff OSS/WFM 08.12, change 3): the work order is done only when OSS confirms «услуга работает» —
 *  the autotest at connection (TMF653): ONT on the OLT, optical level −27…−8 dBm, speed ≥ 90 % of the tariff */
const TEST_TONE: Record<string, [string, string]> = { passed: ["ok", "Услуга работает"], failed: ["bad", "Не прошла"], checking: ["info", "Проверка идёт"], waiting: ["", "Ждёт монтажа"], none: ["", "Нет данных"] };
function ServiceTest({ id, tick }: { id: string; tick: number }) {
  const { data: t } = useData<any>(`${D}/orders/${id}/service-test`, [tick, id]);
  if (!t) return null;
  return (
    <div className={`stest stest--${t.state}`}>
      <div className="stest__h"><Icon name={t.state === "passed" ? "check" : t.state === "failed" ? "alert" : "clock"} /><b>Подтверждение системы</b><span className="grow" /><Pill tone={TEST_TONE[t.state]?.[0]}>{TEST_TONE[t.state]?.[1] ?? t.state}</Pill></div>
      <p className="small">{t.state === "passed" ? <>{t.title}{t.at ? <span className="muted"> · {dt(t.at)}</span> : null}</> : t.state === "waiting" ? "После монтажа OSS включит услугу и проверит её: ONT на OLT, оптический уровень, скорость. Наряд закрывается только после подтверждения." : t.state === "checking" ? <>OSS включает и проверяет услугу{t.attempts ? ` · попыток: ${t.attempts}` : ""}{t.error ? <> · <span className="bad-t">{t.error}</span></> : null}</> : t.state === "failed" ? <span className="bad-t">{t.error ?? "Проверка не прошла"}</span> : "Команды активации нет"}</p>
      {t.checks?.length > 0 && <ul className="stest__l">{t.checks.map((c: any) => <li key={c.name} className={c.ok ? "ok" : "bad"}><i aria-hidden="true">{c.ok ? "✓" : "✕"}</i><span>{c.name}</span><b className="num">{c.value}</b><small>норма: {c.norm}</small></li>)}</ul>}
      {t.sourceLabel && <div className="small muted">Источник: {t.sourceLabel}{t.generated ? " — значения сформированы симулятором, оборудование не опрашивалось" : ""}</div>}
    </div>
  );
}

function OrderTrack({ id, tick }: { id: string; tick: number }) {
  const { data } = useData<any>(`${D}/orders/${id}`, [tick, id]);
  if (!data) return <Empty>Загрузка…</Empty>;
  return <div className="small"><Tracker steps={data.steps} /></div>;
}

function Notifications({ tick }: { tick: number }) {
  const { data } = useData<any[]>(`${D}/messages?limit=200`, [tick]);
  return (
    <>
      <Top title="Уведомления абонентам" />
      <div className="page"><div className="card">{!data ? <Empty>Загрузка…</Empty> : <Messages rows={data} />}</div></div>
    </>
  );
}

/* ═══════════════════════ Обращения (TMF621 TroubleTicket) ═══════════════════════ */

const TT = "/tmf-api/troubleTicket/v4/troubleTicket";
const TT_STATE: Record<string, [string, string]> = {
  acknowledged: ["Новое", "warn"], inProgress: ["В работе", "info"], pending: ["Ждём клиента", "info"], held: ["Отложено", ""],
  resolved: ["Решено", "ok"], closed: ["Закрыто", ""], rejected: ["Отклонено", "bad"], cancelled: ["Отменено", ""],
};
const TT_FILTER: [string, string, (s: string) => boolean][] = [
  ["new", "Новые", (s) => s === "acknowledged"], ["work", "В работе", (s) => ["inProgress", "pending", "held"].includes(s)],
  ["done", "Решённые", (s) => ["resolved", "closed", "rejected", "cancelled"].includes(s)], ["all", "Все", () => true],
];
const ttCustomer = (t: any) => (t.relatedParty ?? []).find((p: any) => p.role === "Customer")?.id as string | undefined;

/** requests customers send from the app (TMF621): the operator answers (note) and moves the status; the customer sees the answer in the app */
function Tickets({ tick }: { tick: number }) {
  const { data } = useData<any[]>(TT, [tick]);
  const { data: customers } = useData<any[]>("/tmf-api/customerManagement/v4/customer", [tick]);
  const { data: accounts } = useData<any[]>(`${D}/accounts`, [tick]);
  const [f, setF] = useState("new");
  const [open, setOpen] = useState<string | null>(null);
  const who = (id?: string) => {
    const c = (customers ?? []).find((x) => x.id === id);
    const phone = (c?.contactMedium ?? []).find((m: any) => m.characteristic?.phoneNumber)?.characteristic?.phoneNumber;
    const acc = (accounts ?? []).filter((a) => a.customer?.id === id).at(-1)?.id as string | undefined;
    return { name: c?.name ?? id ?? "—", phone, status: c?.status as string | undefined, acc };
  };
  const rows = (data ?? []).slice().sort((a, b) => String(b.creationDate).localeCompare(String(a.creationDate)));
  const count = (k: string) => rows.filter((t) => TT_FILTER.find((x) => x[0] === k)![2](t.status)).length;
  const list = rows.filter((t) => TT_FILTER.find((x) => x[0] === f)![2](t.status));
  const cur = rows.find((t) => t.id === open);
  return (
    <>
      <Top title="Обращения клиентов" />
      <div className="page">
        <div className="card">
          <div className="seg" role="tablist" aria-label="Состояние обращений">{TT_FILTER.map(([k, l]) => <button key={k} role="tab" aria-selected={f === k} className={f === k ? "on" : ""} onClick={() => setF(k)}>{l} <span className="muted">{count(k)}</span></button>)}</div>
          {!data ? <Empty>Загрузка…</Empty> : !list.length ? <Empty>{f === "new" ? "Новых обращений нет" : "Обращений нет"}</Empty> : (
            <Tw><table className="rows"><thead><tr><th>Обращение</th><th>Клиент</th><th>Тема</th><th>Сообщение</th><th>Создано</th><th>Ответов</th><th>Состояние</th></tr></thead>
              <tbody>{list.map((t) => { const c = who(ttCustomer(t)); return (
                <tr key={t.id} className="click" onClick={() => setOpen(t.id)}><td className="mono">{t.id}</td>
                  <td>{c.name}{c.phone ? <div className="small muted">{c.phone}</div> : null}</td><td>{t.name ?? t.ticketType}</td>
                  <td className="small">{String(t.description ?? "").slice(0, 90)}{String(t.description ?? "").length > 90 ? "…" : ""}</td>
                  <td>{dt(t.creationDate)}</td><td className="n">{(t.note ?? []).length || "—"}</td><td><Pill tone={TT_STATE[t.status]?.[1]}>{TT_STATE[t.status]?.[0] ?? t.status}</Pill></td></tr>); })}</tbody></table></Tw>
          )}
        </div>
      </div>
      {cur && <TicketModal t={cur} who={who(ttCustomer(cur))} onClose={() => setOpen(null)} />}
    </>
  );
}

function TicketModal({ t, who, onClose }: { t: any; who: { name: string; phone?: string; status?: string; acc?: string }; onClose: () => void }) {
  const [text, setText] = useState("");
  const act = useAction();
  const history = [
    { date: t.creationDate, who: who.name, text: t.description, kind: "client" },
    ...(t.note ?? []).map((n: any) => ({ date: n.date, who: n.author ?? "Поддержка DALACOM", text: n.text, kind: "op" })),
    ...(t.statusChange ?? []).map((c: any) => ({ date: c.changeDate, who: "", text: `Статус: ${TT_STATE[c.status]?.[0] ?? c.status}`, kind: "sys" })),
  ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const send = async (status?: string) => {
    const body: any = {};
    if (text.trim()) body.note = [...(t.note ?? []), { author: auth.user?.name ?? "Поддержка DALACOM", date: new Date().toISOString(), text: text.trim() }];
    if (status && status !== t.status) body.status = status;
    if (!Object.keys(body).length) return;
    const r = await act.run(() => call("PATCH", `${TT}/${t.id}`, body));
    if (r) { toast(`${t.id}: ${body.note ? "ответ отправлен клиенту" : "статус изменён"}${body.status ? ` · ${TT_STATE[body.status]?.[0]}` : ""}`); setText(""); if (body.status === "resolved") onClose(); }
  };
  const closed = ["resolved", "closed", "rejected", "cancelled"].includes(t.status);
  return (
    <Modal title={`${t.id} · ${t.name ?? t.ticketType}`} onClose={onClose}>
      <div className="stack">
        <div className="row"><Pill tone={TT_STATE[t.status]?.[1]}>{TT_STATE[t.status]?.[0] ?? t.status}</Pill><span className="small muted">{t.channel?.name ?? "приложение"} · создано {dt(t.creationDate)}</span></div>
        <div className="small"><b>{who.name}</b>{who.phone ? ` · ${who.phone}` : ""}{who.acc ? <> · <AccLink id={who.acc} /></> : <span className="muted"> · без подключения</span>}</div>
        <ul className="tt-hist">{history.map((h, i) => <li key={i} className={`tt-hist__${h.kind}`}>{h.kind !== "sys" && <b>{h.who}</b>}<span>{h.text}</span><time className="muted small">{dt(h.date)}</time></li>)}</ul>
        <Field label="Ответ клиенту" hint={who.acc ? "клиент увидит ответ в приложении и получит уведомление" : "клиент увидит ответ в приложении: Кабинет → Написать в поддержку"}>
          <textarea className="tt-reply" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Напишите ответ" aria-label="Ответ клиенту" />
        </Field>
        {act.err && <div className="err">{act.err}</div>}
        <div className="row" hidden={!can("customer")}>
          <button className="btn pri" disabled={act.busy || !text.trim()} onClick={() => send(t.status === "acknowledged" ? "inProgress" : undefined)}><Icon name="chat" />Ответить</button>
          <button className="btn" disabled={act.busy || closed} onClick={() => send("resolved")}><Icon name="check" />{text.trim() ? "Ответить и решить" : "Отметить решённым"}</button>
          {t.status === "acknowledged" && !text.trim() && <button className="btn" disabled={act.busy} onClick={() => send("inProgress")}>Взять в работу</button>}
          {closed && <button className="btn" disabled={act.busy} onClick={() => send("inProgress")}>Открыть снова</button>}
        </div>
      </div>
    </Modal>
  );
}

/* ═══════════════════════ shell ═══════════════════════ */

/** console sections; area = TMF672 PermissionSpecification.function (action "read") a user needs to see it */
/** the tech-accounting role of a portal user (by the module login billing signs them in with) */
const TECH_ROLE: Record<string, string> = { admin: "admin", boss: "viewer", engineer: "engineer", noc: "noc", sklad: "storekeeper", montazh: "installer", brigadir: "field_lead" };
const techRole = () => TECH_ROLE[auth.user?.oss ?? ""] ?? (auth.user ? "" : auth.enforced ? "" : "admin");
/** the module's menu exactly as in the handoff package: per role, its tabs, then «Ещё» (labels and order verbatim) */
type TechItem = [hash: string, label: string];
const TECH_MENU: Record<string, { tabs: TechItem[]; more: TechItem[] }> = {
  noc: { tabs: [["main", "Диспетчерская"], ["orders", "Заказы"], ["network", "Сеть"], ["faults", "Аварии"]], more: [["overview", "Обзор"], ["equipment", "УТО"], ["limits", "Ограничения"], ["uploads", "Загрузки"]] },   // 15.12: «Сеть → Обзор» — диспетчер и инженер
  engineer: { tabs: [["overview", "Обзор"], ["uploads", "Загрузки"], ["network", "Сеть"], ["faults", "Аварии"], ["netedit", "Конструктор сети"]], more: [] },
  storekeeper: { tabs: [["equipment", "УТО"], ["issue", "Выдать инсталлятору"]], more: [] },
  // 15.12 (пользователь): «Мой день» и «Материалы» инсталлятора — только в приложении инсталлятора, не в консоли
  installer: { tabs: [], more: [] },
  field_lead: { tabs: [["board", "Наряды"]], more: [] },
  viewer: { tabs: [["overview", "Обзор"], ["orders", "Заказы"], ["faults", "Аварии"]], more: [["limits", "Ограничения"]] },   // «Атлас сети» — the console page (atlas.tsx)
  admin: {
    tabs: [["main", "Диспетчерская"], ["overview", "Обзор"], ["orders", "Заказы"], ["network", "Сеть"], ["faults", "Аварии"], ["board", "Наряды"]],
    more: [["equipment", "УТО"], ["issue", "Выдать инсталлятору"], ["limits", "Ограничения"], ["uploads", "Загрузки"], ["log", "Журнал"], ["integration", "Интеграция"], ["scheme", "Схема села"], ["netedit", "Конструктор сети"]],
  },
};
const TECH_AREA: Record<string, string> = { issue: "techEquipment", netedit: "techNetwork", main: "techWork", overview: "techWork", orders: "techWork", limits: "techWork", myday: "techWork", board: "techWork", network: "techNetwork", faults: "techNetwork", uploads: "techNetwork", scheme: "techNetwork", equipment: "techEquipment", materials: "techEquipment", log: "techLog", integration: "techLog" };
const TECH_ICON: Record<string, string> = { issue: "user", netedit: "network", main: "bolt", overview: "gauge", orders: "bill", network: "network", faults: "warn", limits: "lock", uploads: "upload", myday: "clock", materials: "box", board: "clipcheck", equipment: "router", log: "log", integration: "link", scheme: "mappin" };
const techId = (hash: string) => (hash === "equipment" ? "uto" : `oss-${hash}`);
function techNav(): typeof NAV {
  const m = TECH_MENU[techRole()];
  if (!m) return [];
  const item = (group: string) => ([hash, label]: TechItem) => ({ id: techId(hash), label, ic: TECH_ICON[hash] ?? "dash", group, area: TECH_AREA[hash] });
  return [...m.tabs.map(item("Эксплуатация")), ...m.more.map(item("Эксплуатация · ещё"))];
}
const NAV: { id: string; label: string; ic: string; group: string; area: string}[] = [
  { id: "overview", label: "Дашборд", ic: "trend", group: "Биллинг", area: "dashboard" },
  { id: "accounts", label: "Лицевые счета", ic: "users", group: "Биллинг", area: "account" },
  { id: "tariffs", label: "Тарифы и подписки", ic: "layers", group: "Биллинг", area: "catalog" },
  { id: "bills", label: "Счета и начисления", ic: "bill", group: "Биллинг", area: "bill" },
  { id: "payments", label: "Платежи", ic: "pay", group: "Биллинг", area: "payment" },
  { id: "prepaid", label: "Предоплатный баланс", ic: "wallet", group: "Биллинг", area: "prepayBalance" },
  // OSS / УТО items come from TECH_MENU (the module's own menu for the user's role), inserted here
  { id: "orders", label: "Заказы и монтаж", ic: "wrench", group: "Управление", area: "order" },
  { id: "notifications", label: "Уведомления", ic: "bell", group: "Управление", area: "notification" },
  { id: "tickets", label: "Обращения", ic: "chat", group: "Управление", area: "account" },
  { id: "oss", label: "Команды OSS из биллинга", ic: "terminal", group: "Интеграция", area: "ossCommand" },
  { id: "tmf", label: "TMF API", ic: "api", group: "Интеграция", area: "integration" },
  { id: "staff", label: "Сотрудники и права", ic: "shieldu", group: "Интеграция", area: "access" },
];

/** the side menu of the console (redesign 14.12, the user's reference): eight sections, each a group of the existing pages.
 *  Every page and route stays; a section shows only the pages the role may read (TMF672) and disappears when none is left. */
const SECTIONS: { id: string; label: string; ic: string }[] = [
  { id: "home", label: "Главная", ic: "lc-house" },
  { id: "subs", label: "Абоненты", ic: "lc-users" },
  { id: "orders", label: "Заказы", ic: "lc-clipboard" },
  { id: "billing", label: "Биллинг", ic: "lc-card" },
  { id: "network", label: "Сеть", ic: "lc-network" },
  { id: "field", label: "Выезды", ic: "lc-truck" },
  { id: "stock", label: "Склад", ic: "lc-package" },
  { id: "settings", label: "Настройки", ic: "lc-settings" },
];
/** page → [section, label in the menu]; the order here is the order inside a section */
const PLACE: Record<string, [string, string]> = {
  overview: ["home", "Дашборд"],
  profile: ["profile", "Личный кабинет"],   // the avatar in the header; not a menu item
  accounts: ["subs", "Лицевые счета"], tickets: ["subs", "Обращения"], notifications: ["subs", "Уведомления"],
  orders: ["orders", "Заказы и монтаж"], "oss-orders": ["orders", "Подключения"],
  tariffs: ["billing", "Тарифы и подписки"], bills: ["billing", "Счета и начисления"], payments: ["billing", "Платежи"], prepaid: ["billing", "Предоплатный баланс"],
  "oss-overview": ["network", "Обзор"], atlas: ["network", "Атлас сети"], "oss-network": ["network", "Технический учёт"], "oss-faults": ["network", "Аварии"], "oss-netedit": ["network", "Конструктор сети"], "oss-scheme": ["network", "Схема села"],
  "oss-main": ["field", "Диспетчерская"], "oss-board": ["field", "Наряды"],
  uto: ["stock", "Оборудование"], "oss-issue": ["stock", "Выдать инсталлятору"],   // 17.12: учёт и выдача — отдельные пункты склада
  staff: ["settings", "Пользователи и роли"], "oss-limits": ["settings", "Ограничения"], "oss-uploads": ["settings", "Загрузки"], "oss-integration": ["settings", "Интеграции"],
  oss: ["settings", "Команды OSS"], tmf: ["settings", "TMF API"], "oss-log": ["settings", "Журнал событий"],
};
const PLACE_ORDER = Object.keys(PLACE);
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

type NavItem = (typeof NAV)[number];
function SideNav({ nav, page }: { nav: NavItem[]; page: string }) {
  const [col, setCol] = useState(() => localStorage.getItem("dl-nav-col") === "1");
  const [mob, setMob] = useState(false);   // a phone: the menu slides in from the left over the page (as on the site)
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => setMob(false), [page]);
  // the open menu on a phone: the page under it does not scroll, Escape closes it
  useEffect(() => {
    if (!mob) return;
    const h = document.documentElement, prev = h.style.overflow;
    h.style.overflow = "hidden";
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setMob(false); };
    addEventListener("keydown", key);
    return () => { h.style.overflow = prev; removeEventListener("keydown", key); };
  }, [mob]);
  const items = useMemo(() => nav.map((n) => ({ ...n, sec: PLACE[n.id]?.[0] ?? "settings", label: PLACE[n.id]?.[1] ?? n.label }))
    .sort((a, b) => PLACE_ORDER.indexOf(a.id) - PLACE_ORDER.indexOf(b.id)), [nav]);
  const curSec = items.find((n) => n.id === page)?.sec;
  const [open, setOpen] = useState<Set<string>>(() => new Set(curSec ? [curSec] : []));
  useEffect(() => { if (curSec) setOpen(new Set([curSec])); }, [curSec]);   // a new section: only it stays open (the reference); others open by click
  useEffect(() => { localStorage.setItem("dl-nav-col", col ? "1" : "0"); document.documentElement.classList.toggle("nav-col", col); }, [col]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCol(false); setTimeout(() => search.current?.focus(), 0); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const needle = q.trim().toLowerCase();
  const hit = (n: { label: string }, s: { label: string }) => !needle || n.label.toLowerCase().includes(needle) || s.label.toLowerCase().includes(needle);
  const groups = SECTIONS.map((s) => ({ ...s, items: items.filter((n) => n.sec === s.id && hit(n, s)) })).filter((s) => s.items.length);
  const first = groups[0]?.items[0];
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const section = (s: (typeof groups)[number]) => {
    const on = s.items.some((n) => n.id === page);
    if (s.items.length === 1 && s.id === "home") {   // a section of one page is the page itself
      const n = s.items[0];
      return <li key={s.id} className="sb__s"><a href={`#/${n.id}`} className={`sb__h${on ? " is-on" : ""}`} aria-current={on ? "page" : undefined} data-tip={s.label}><Icon name={s.ic} /><span className="sb__l">{s.label}</span></a></li>;
    }
    const exp = !!needle || open.has(s.id);
    return (
      <li key={s.id} className={`sb__s${on ? " has-on" : ""}${exp ? " is-open" : ""}`}>
        <button type="button" className="sb__h" aria-expanded={exp} aria-controls={`sb-${s.id}`} onClick={() => (col ? (location.hash = `#/${s.items[0].id}`) : toggle(s.id))} data-tip={s.label}>
          <Icon name={s.ic} /><span className="sb__l">{s.label}</span><span className="sb__chev"><Icon name="lc-chev" /></span>
        </button>
        <div className="sb__sub" id={`sb-${s.id}`}>
          <ul>
            <li className="sb__fly" aria-hidden="true">{s.label}</li>
            {s.items.map((n) => <li key={n.id}><a href={`#/${n.id}`} className={n.id === page ? "is-on" : ""} aria-current={n.id === page ? "page" : undefined} tabIndex={exp || col ? undefined : -1}>{n.label}</a></li>)}
          </ul>
        </div>
      </li>
    );
  };
  return (
    <>
    <nav className={`w-nav sb${col ? " is-col" : ""}${mob ? " is-mob" : ""}`} aria-label="Разделы">
      <div className="sb__top">
        <a className="brand sb__brand" href="#/" aria-label="DALACOM">
          <span id="brand-mark" className="brand__mark"><Wordmark className="brand__wm" /><Emblem className="brand__em" /></span>
        </a>
        <button type="button" className="sb__col" onClick={() => (matchMedia("(max-width: 900px)").matches ? setMob(!mob) : setCol(!col))} aria-label={col ? "Развернуть меню" : "Свернуть меню"} aria-pressed={col} title={col ? "Развернуть меню" : "Свернуть меню"}><Icon name="lc-collapse" /><span className="sb__burger" aria-hidden="true"><Icon name={mob ? "lc-x" : "lc-menu"} /></span></button>
      </div>
      <label className="sb__q">
        <Icon name="lc-search" />
        <input ref={search} type="search" value={q} placeholder="Поиск" aria-label="Поиск по разделам" aria-keyshortcuts={IS_MAC ? "Meta+K" : "Control+K"}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && first) { location.hash = `#/${first.id}`; setQ(""); search.current?.blur(); } if (e.key === "Escape") { setQ(""); search.current?.blur(); } }} />
        <kbd>{IS_MAC ? "⌘K" : "Ctrl K"}</kbd>
      </label>
      <ul className="sb__list">{groups.filter((s) => s.id !== "settings").map(section)}</ul>
      {!groups.length && <p className="sb__none">Ничего не найдено</p>}
      {groups.some((s) => s.id === "settings") ? <ul className="sb__list sb__bottom">{groups.filter((s) => s.id === "settings").map(section)}</ul> : <div className="sb__spacer" />}
    </nav>
    {mob && <div className="sb__scrim" onClick={() => setMob(false)} aria-hidden="true" />}
    </>
  );
}

function SimClock({ tick }: { tick: number }) {
  const { data: c, reload } = useData<any>(`${D}/clock`, [tick]);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [err, setErr] = useState<string>();
  const move = async (body: any) => {
    setErr(undefined);
    try { const r = await call("POST", `${D}/clock`, body); toast(`Бизнес-дата: ${d(r.today)}. Проверены сроки оплаты и статусы доступа.`, "info"); reload(); refresh(); setOpen(false); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="sim">
      <button className="sim__b" onClick={() => setOpen(!open)} aria-expanded={open} title="Режим симуляции: управление бизнес-датой">
        <Icon name="clock" /><span className="sim__l">Симуляция</span><b>{d(c?.today)}</b>
      </button>
      {open && (
        <div className="sim__p card" role="dialog" aria-label="Бизнес-дата">
          <div className="small"><b>Режим симуляции.</b> Платежи тестовые, OSS — локальный симулятор. Дату можно переводить вперёд, чтобы наступил срок оплаты или новый период.</div>
          <div className="small muted">Сейчас: {dt(c?.now)} ({c?.timeZone})</div>
          <div className="row"><button hidden={!can("simulation")} className="btn sm" onClick={() => move({ advanceDays: 1 })}>+1 день</button><button hidden={!can("simulation")} className="btn sm" onClick={() => move({ advanceDays: 15 })}>+15 дней</button><button hidden={!can("simulation")} className="btn sm" onClick={() => move({ advanceDays: 30 })}>+30 дней</button></div>
          <div className="row"><input hidden={!can("simulation")} type="date" value={date} min={c?.today} onChange={(e) => setDate(e.target.value)} aria-label="Перейти к дате" /><button hidden={!can("simulation")} className="btn sm pri" disabled={!date} onClick={() => move({ date })}>Перейти</button></div>
          <FormError err={err} />
        </div>
      )}
    </div>
  );
}

export default function App() {
  const a = useAuth();
  useEffect(() => { void loadMe(); }, []);
  if (!a.ready) return <div className="login"><div className="login__box"><Empty>Загрузка…</Empty></div></div>;
  if (a.enforced && !a.user) return <><Login /><Toasts /></>;
  if (a.user?.temporaryCredential) return <><PasswordScreen /><Toasts /></>;
  return <Console />;
}

function Console() {
  const route = useRoute();
  const live = useLive();
  const a = useAuth();
  // each role sees only the sections of its TMF672 PermissionSet (action "read"); the server checks the same
  const nav = useMemo(() => {
    const all = [...NAV];
    all.splice(NAV.findIndex((n) => n.id === "orders"), 0, ...techNav());    // the groups of the manager's mockup: Биллинг → Эксплуатация (the OSS module's menu) → Управление → Интеграция
    // «Атлас сети» (screen 3 of the OSS/WFM mockup) — a console page of its own, right after «Сеть» of the module (or at the end of «Эксплуатация»)
    const ATLAS = { id: "atlas", label: "Атлас сети", ic: "globe", group: "Эксплуатация", area: "techNetwork" };
    const net = all.findIndex((n) => n.id === "oss-network");
    const lastOps = all.map((n) => n.group).lastIndexOf("Эксплуатация");
    all.splice(net >= 0 ? net + 1 : lastOps >= 0 ? lastOps + 1 : all.findIndex((n) => n.id === "orders"), 0, ATLAS);
    return all.filter((n) => canSee(n.area));
  }, [a.user]);
  const page = route.page === "profile" && a.user ? "profile" : nav.some((n) => n.id === route.page) ? route.page : nav[0]?.id ?? "none";
  const isTech = page in TECH_PAGE && page !== "oss-scheme";
  useEffect(() => { document.title = `${PLACE[page]?.[1] ?? nav.find((n) => n.id === page)?.label ?? "Нет разделов"} · DALACOM BSS/OSS`; }, [page]);
  const place = PLACE[page];
  const crumb = place ? SECTIONS.find((x) => x.id === place[0])?.label : undefined;
  return (
    <div className="app">
      <div className="shell">
        <SideNav nav={nav} page={page} />
        <div className="app__col">
        <header className="header">
          <div className="header__inner">
            <div className="header__title"><h1 id="module-title" tabIndex={-1} className="crumbs">{crumb && crumb !== place?.[1] && <span className="crumbs__s">{crumb}</span>}<span className="crumbs__p">{place?.[1] ?? nav.find((n) => n.id === page)?.label ?? "DALACOM"}</span></h1></div>
            <SimClock tick={live.tick} />
            <div className="header__status">
              <span className={`live ${live.online ? "is-on" : ""}`} title="Поток событий TMF (SSE)"><i />{live.online ? "Онлайн" : "Нет связи"}</span>
            </div>
            <UserMenu />
          </div>
        </header>
        <main className={`main${page in TECH_PAGE ? " main--tech" : ""}`} id="main">
          {/* «Схема села» has its own map; every other tech page is the one shared module frame */}
          {page === "overview" && <Dashboard tick={live.tick} />}
          {page === "accounts" && (route.id ? <AccountCard id={route.id} tick={live.tick} /> : <Accounts tick={live.tick} />)}
          {page === "tariffs" && <Tariffs tick={live.tick} />}
          {page === "bills" && (route.id ? <BillCard id={route.id} tick={live.tick} /> : <Bills tick={live.tick} />)}
          {page === "payments" && <Payments tick={live.tick} />}
          {page === "prepaid" && <Prepaid tick={live.tick} />}
          {page === "oss" && <Oss tick={live.tick} />}
          {page === "orders" && <Orders tick={live.tick} />}
          {page === "notifications" && <Notifications tick={live.tick} />}
          {page === "tickets" && <Tickets tick={live.tick} />}
          {page === "tmf" && <Tmf />}
          {page === "staff" && <Staff tick={live.tick} />}
          {page === "profile" && <Profile />}
          {page === "oss-scheme" && <VillageMap />}
          {(isTech || techRole()) && <TechHost key={auth.user?.login ?? "-"} page={isTech ? TECH_PAGE[page] : null} id={route.id} title={place?.[1] ?? nav.find((n) => n.id === page)?.label ?? "Техучёт"} />}
          {page === "none" && <div className="page"><Empty>У вашей роли нет разделов для просмотра — обратитесь к администратору</Empty></div>}
        </main>
        </div>
      </div>
      <Toasts />
    </div>
  );
}
