/**
 * «Ваше подключение» (the user, 15.12): the subscriber's short view of a connection with an installer visit — instead of the
 * long technical list of tracker steps. Prepaid: заявка → визит инсталлятора → оплата первого месяца → подключение интернета; the
 * «Оплатить» button appears only after the line passed the check (technical readiness), the activation starts after the payment.
 * Postpaid: заявка → визит инсталлятора → подключение интернета, and the first bill comes after the billing month.
 * Everything is read from the TMF622 tracker of the order (orders.ts orderTracker) — no state is invented here; the wording
 * for the subscriber has no technical terms (no OSS, ONT checks or profiles).
 */
import { useState } from "react";
import { Icon } from "../icons.tsx";
import { useLang } from "./lang.tsx";
import { initials, tgm } from "./shared.tsx";

const RU_M = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const KK_M = ["қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан", "қараша", "желтоқсан"];
type Row = { key: string; state: "done" | "cur" | "wait" | "warn" | "bad"; title: string; sub?: React.ReactNode };

export function ConnectionCard({ o, onPay, compact }: { o: any; onPay?: () => void; compact?: boolean }) {
  const kz = useLang() === "kk";
  const T = (ru: string, k: string) => (kz ? k : ru);
  const [move, setMove] = useState(false);
  if (!o || o.kind !== "technicianVisit") return null;
  const step = (k: string) => o.steps?.find((s: any) => s.key === k);
  const prepaid = o.paymentType === "prepaid";
  const stage = o.stage as string | undefined, test = o.test as any;
  const visitDone = o.workOrder?.state === "completed";
  const ready = !!step("ready")?.done || visitDone;
  const paid = !!step("paid")?.done;
  const act = step("activated");
  const live = !!act?.done;
  const held = o.workOrder?.state === "held";
  const v = o.appointment?.validFor;
  const when = v ? `${Number(v.startDateTime.slice(8, 10))} ${(kz ? KK_M : RU_M)[Number(v.startDateTime.slice(5, 7)) - 1]}, ${v.startDateTime.slice(11, 16)}–${String(v.endDateTime ?? "").slice(11, 16)}` : "";
  const inst = o.installer;
  const amount = tgm(o.firstMonthMinor);
  const canMove = !visitDone && !["enRoute", "onSite"].includes(String(stage));

  const visitSub = <>
    {when && <span className="cn__when" translate="no">{when}</span>}
    {o.address && <span className="cn__addr"><Icon name="pin" /><span className="sr-only">{T("Адрес", "Мекенжай")}: </span><span translate="no">{kz ? String(o.address).replace(/кв\. ?(\S+)/, "$1-пәтер") : o.address}</span></span>}
    {stage === "enRoute" && <span className="cn__msg">{T("Инсталлятор в пути", "Инсталлятор жолда")}</span>}
    {stage === "onSite" && !test && <span className="cn__msg">{T("Инсталлятор на месте — подключает оборудование", "Инсталлятор орнында — жабдықты қосып жатыр")}</span>}
    {stage === "onSite" && test?.state === "running" && <span className="cn__msg">{T("Проверяем подключение…", "Қосылымды тексеріп жатырмыз…")}</span>}
    {stage === "onSite" && test?.state === "failed" && <span className="cn__msg cn__msg--warn">{held ? T("Подключение задерживается на стороне сети. Мы сообщим, когда интернет будет готов.", "Қосылым желі жағында кешігіп жатыр. Интернет дайын болғанда хабарлаймыз.") : T("Инсталлятор завершает настройку подключения. Мы сообщим, когда интернет будет готов.", "Инсталлятор қосылымды баптауды аяқтап жатыр. Интернет дайын болғанда хабарлаймыз.")}</span>}
    {!visitDone && /не сможет приехать/.test(String(step("assigned")?.note ?? "")) && <span className="cn__msg cn__msg--warn">{String(step("assigned")?.note).replace(" — система сразу назначила замену", "")}. {T("Назначен другой инсталлятор на то же время.", "Сол уақытқа басқа инсталлятор тағайындалды.")}</span>}
    {inst && !visitDone && <div className="cn__inst">
      <span className="ava" translate="no">{initials(inst.name)}</span>
      <div className="grow"><b translate="no">{inst.name}</b><span className="muted small"><Icon name="star" /> <span translate="no">{String(inst.rating ?? "").replace(".", ",")}</span> · {inst.kind === "partner" ? T("Сертифицированный партнёр", "Сертификатталған серіктес") : T("Инсталлятор DALACOM", "DALACOM инсталляторы")}</span></div>
    </div>}
    {inst && !visitDone && !compact && <div className="cn__acts">
      {inst.phone && <a className="cn__b" href={`tel:${inst.phone.replace(/\s/g, "")}`}><Icon name="phone" />{T("Позвонить", "Қоңырау шалу")}</a>}
      {canMove && <button type="button" className="cn__b" onClick={() => setMove(!move)} aria-expanded={move}><Icon name="calendar" />{T("Перенести визит", "Келуді ауыстыру")}</button>}
    </div>}
    {move && canMove && <div className="cn__move" role="note">{T("Перенос визита сейчас — по звонку: инсталлятору или в поддержку", "Келуді ауыстыру қазір — қоңырау арқылы: инсталляторға немесе қолдау қызметіне")} <a href="tel:7799" translate="no">7799</a>.</div>}
  </>;

  const rows: Row[] = [
    { key: "acc", state: "done", title: T("Заявка принята", "Өтінім қабылданды") },
    { key: "visit", state: visitDone ? "done" : stage === "onSite" && test?.state === "failed" ? "warn" : "cur", title: visitDone ? T("Инсталлятор выполнил подключение", "Инсталлятор қосуды орындады") : T("Визит инсталлятора", "Инсталлятордың келуі"), sub: visitSub },
    ...(prepaid ? [{ key: "pay", state: paid || live ? "done" : ready ? "cur" : "wait", title: T("Оплата первого месяца", "Бірінші айдың төлемі"),
      sub: <>{Number(o.firstMonthMinor) > 0 && <span className="cn__sum" translate="no">{amount}</span>}
        {!ready && <span className="cn__hint">{T("Кнопка оплаты появится после проверки оборудования", "Төлем батырмасы жабдық тексерілгеннен кейін шығады")}</span>}
        {ready && !paid && !live && onPay && <button type="button" className="b cn__pay" onClick={onPay}>{T("Оплатить", "Төлеу")} <span translate="no">{amount}</span></button>}
        {paid && !live && <span className="cn__msg">{T("Оплата поступила — включаем интернет", "Төлем түсті — интернетті қосып жатырмыз")}</span>}</> } as Row] : []),
    { key: "net", state: live ? "done" : act?.bad ? "warn" : (prepaid ? paid : visitDone) ? "cur" : "wait", title: live ? T("Интернет работает!", "Интернет жұмыс істейді!") : T("Подключение интернета", "Интернетті қосу"),
      sub: act?.bad ? <span className="cn__msg cn__msg--warn">{T("Подключение задерживается — повторяем автоматически, деньги не списаны", "Қосылым кешігіп жатыр — автоматты түрде қайталаймыз, ақша алынбады")}</span>
        : !live && (prepaid ? paid : visitDone) ? <span className="cn__msg">{T("Включаем интернет — несколько секунд", "Интернетті қосып жатырмыз — бірнеше секунд")}</span> : undefined },
  ];
  return <div className="card cn">
    <div className="card__t"><Icon name="order" />{T("Ваше подключение", "Сіздің қосылымыңыз")}</div>
    <ol className="cn__l">{rows.map((r, i) => <li key={r.key} className={`cn__i cn__i--${r.state}`}>
      <i aria-hidden="true">{r.state === "done" ? <Icon name="check" /> : r.state === "warn" ? "!" : i + 1}</i>
      <div className="cn__c"><b>{r.title}</b>{r.sub}</div>
    </li>)}</ol>
    {!prepaid && <p className="cn__note">{T("Первый счёт вы получите после расчётного месяца.", "Алғашқы шотты есеп айынан кейін аласыз.")}</p>}
  </div>;
}
