/**
 * «Что происходит внутри» (prompt «демо-стенд для показа руководству», section 2 and 6): the centre column between the
 * subscriber's phone and the installer's phone on a wide screen. Four lanes — CRM, OSS, WFM, Биллинг — with their steps
 * (wait / run / done / bad) and a log «время · кто → кому: что». Everything is read from the real records of the account:
 * TMF622 order, TMF697 work order and its service test, the OSS command, charges and the journal. Nothing is staged here.
 */
import { all, one } from "../db.ts";
import { TmfError } from "../engine/repo.ts";
import { charOf, getAccount, productsOf } from "./accounts.ts";
import { orderTracker, ordersOf } from "./orders.ts";
import { methodsOf } from "./paymethods.ts";
import { checklistOf, rejectedOf, stageOf, testView, workOrderOfProduct } from "./workorders.ts";

type St = "wait" | "run" | "done" | "bad";
type Step = { key: string; title: string; state: St; note?: string };
const s = (done: boolean, run = false): St => (done ? "done" : run ? "run" : "wait");

/** who → whom for a journal line (the systems of the prompt: CRM, OSS, WFM, Биллинг) */
function who(e: any): string {
  if (e.entry === "NOTIFICATION") return "CRM → абонент";
  if (e.entry === "ORDER") return e.ref_type === "WorkOrder" ? "WFM" : "CRM";
  if (e.entry === "TARIFF_CONNECT") return "CRM → Биллинг";
  if (/^(OSS|ACCESS)/.test(e.entry)) return "OSS";
  if (e.entry === "ACTIVATION" || e.entry === "PRODUCT_ACTIVATED") return "OSS → Биллинг";
  return "Биллинг";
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

  const crm: Step[] = [
    { key: "reg", title: "Регистрация", state: "done" },
    { key: "tariff", title: p ? `Тариф: ${p.name}` : "Тариф", state: s(!!p) },
    { key: "order", title: o ? `Заказ ${o.id}` : "Заказ", state: s(!!o) },
    { key: "notify", title: "Уведомление абоненту", state: s(notified) },
  ];
  const testTitle = t && t.state !== "passed" ? `Проверка связи ${Math.min(t.attempts, t.maxAttempts)}/${t.maxAttempts}` : "Проверка связи";
  const oss: Step[] = self ? [
    { key: "qr", title: ont ? `Модем по QR: ${ont}` : "Модем по QR", state: s(!!ont) },
    { key: "line", title: "Тариф на линии", state: act?.status === "confirmed" ? "done" : act?.status === "failed" ? "bad" : act ? "run" : "wait" },
    { key: "wifi", title: "Своя сеть Wi-Fi", state: s(!!charOf(p, "wifiPasswordSet")) },
  ] : [
    { key: "port", title: "Порт на линии", state: s(!!o), note: o ? "подключение возможно" : undefined },
    { key: "inv", title: "Учёт обновлён: ONT, порт", state: s(!!ont || (!!w && checklistOf(w).includes("ontQr"))), note: ont },
    { key: "test", title: testTitle, state: !t ? "wait" : t.state === "running" ? "run" : t.state === "failed" ? "bad" : "done" },
    { key: "line", title: "Тариф на линии", state: act?.status === "confirmed" ? "done" : w?.state === "completed" ? "run" : "wait" },
    { key: "wifi", title: "Своя сеть Wi-Fi", state: s(!!charOf(p, "wifiPasswordSet")) },
  ];
  const wfm: Step[] = self ? [{ key: "none", title: "Без выезда инсталлятора", state: "done" }] : [
    { key: "slot", title: visit ? `Время визита ${visit.slice(8, 10)}.${visit.slice(5, 7)} ${visit.slice(11, 16)}` : "Время визита", state: s(!!visit) },
    { key: "inst", title: trk?.installer ? `Инсталлятор: ${trk.installer.name}` : "Инсталлятор выбран", state: s(!!trk?.installer) },
    ...(swapped ? [{ key: "swap", title: "Переназначение", state: "done" as St }] : []),
    { key: "go", title: "В пути", state: stage === "enRoute" ? "run" : stage === "onSite" || stage === "done" ? "done" : "wait" },
    { key: "site", title: "На месте", state: stage === "onSite" ? "run" : stage === "done" ? "done" : "wait" },
    ...(w?.state === "held" ? [{ key: "held", title: "Ждёт сети: оператор центра управления", state: "bad" as St }] : []),
    { key: "closed", title: "Наряд закрыт", state: s(w?.state === "completed") },
  ];
  const billing: Step[] = [
    { key: "zero", title: "0 ₸ до подключения", state: "done" },
    { key: "charges", title: "Начисления начаты", state: charged ? "done" : active ? "run" : "wait", note: active && !charged ? "ждём оплату первого месяца" : undefined },
    { key: "method", title: "Способ оплаты", state: s(methodsOf(accountId).length > 0) },
  ];
  const log = all<any>("SELECT * FROM journal WHERE account_id=? AND entry NOT IN ('ALLOCATION') ORDER BY id DESC LIMIT 14", accountId)
    .map((e) => ({ id: e.id, time: String(e.sim_time ?? e.time ?? "").slice(11, 16), who: who(e), text: String(e.text ?? "").slice(0, 160) }));
  return { account: accountId, lanes: [{ key: "crm", name: "CRM", steps: crm }, { key: "oss", name: "OSS", steps: oss }, { key: "wfm", name: "WFM", steps: wfm }, { key: "billing", name: "Биллинг", steps: billing }],
    running: [crm, oss, wfm, billing].flat().some((x) => x.state === "run" && x.key === "test"), log };
}
