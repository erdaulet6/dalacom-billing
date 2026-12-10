/**
 * TMF670 Payment Method: the subscriber's saved ways to pay (Kaspi wallet, bank card) used by the DALACOM app.
 *  - card data: only the last four digits and the expiry are kept; a full card number or CVV is never stored (PCI DSS) —
 *    the card is tokenized by the acquirer, billing keeps the token reference (authorizationCode).
 *  - autopay: an active preferred method on a PREPAID account tops up exactly the missing amount when the monthly
 *    debit would fail, so the speed is not lowered (the top-up is a normal TMF654 topupBalance with its own journal entry).
 */
import { clock } from "../clock.ts";
import { seqId } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { fmt, quantity } from "../money.ts";
import { getAccount } from "./accounts.ts";
import { C, journal, ref } from "./common.ts";
import { notify } from "./notify.ts";
import { bucketId, postTopup } from "./prepaid.ts";

const AUTOPAY_TYPES = ["bankCard", "tokenizedCard", "digitalWallet", "bankAccountDebit", "directDebit"];
const unprocessable = (msg: string, code: string) => new TmfError(422, msg, "Unprocessable Entity", code);

const accountsOf = (pm: any): string[] => (pm.account ?? []).map((a: any) => String(a.id ?? "")).filter(Boolean);

export function methodsOf(accountId: string) {
  return repo.list(C.paymentMethod[0], C.paymentMethod[1], (m) => accountsOf(m).includes(accountId));
}
export function autopayMethod(accountId: string) {
  return methodsOf(accountId).find((m) => m.isPreferred === true && (m.status ?? "active") === "active" && AUTOPAY_TYPES.includes(m["@type"]));
}

function sanitize(doc: any) {
  if (doc.cardNumber !== undefined || doc.cvv !== undefined) {
    const digits = String(doc.cardNumber ?? "").replace(/\D/g, "");
    if (digits.length >= 4) doc.lastFourDigits = digits.slice(-4);
    delete doc.cardNumber;
    delete doc.cvv;
    doc.description = `${doc.description ? doc.description + ". " : ""}Номер карты и CVV не хранятся: только последние 4 цифры и токен эквайера`;
  }
  if (doc.lastFourDigits !== undefined && !/^\d{4}$/.test(String(doc.lastFourDigits))) throw unprocessable("lastFourDigits: 4 цифры", "INVALID_CARD");
}

/** only one preferred (autopay) method per account */
function demoteOthers(doc: any) {
  if (doc.isPreferred !== true) return;
  for (const acc of accountsOf(doc)) for (const m of methodsOf(acc)) if (m.id !== doc.id && m.isPreferred) repo.upsert(C.paymentMethod[0], C.paymentMethod[1], { ...m, isPreferred: false });
}

export function registerPaymentMethodHooks() {
  repo.on(...C.paymentMethod, "beforeCreate", (doc) => {
    sanitize(doc);
    doc.id = seqId("PM");
    for (const id of accountsOf(doc)) if (/^LS-/i.test(id) && !getAccount(id)) throw unprocessable(`Лицевой счёт ${id} не найден`, "ACCOUNT_NOT_FOUND");
    doc.account = (doc.account ?? []).map((a: any) => (getAccount(String(a.id)) ? { ...a, ...ref(C.account, String(a.id), a.name ?? String(a.id), "BillingAccount") } : a));
    doc.status ??= "active";
    doc.statusDate ??= clock.nowUtc();
    doc.validFor ??= { startDateTime: clock.nowUtc() };
  });
  repo.on(...C.paymentMethod, "afterCreate", (doc) => {
    demoteOthers(doc);
    for (const id of accountsOf(doc)) if (getAccount(id))
      journal(id, "PAYMENT_METHOD", `Способ оплаты ${doc.id} сохранён: ${doc.name}${doc.lastFourDigits ? ` ·${doc.lastFourDigits}` : ""}${doc.isPreferred ? " — автоплатёж включён" : ""}`, { refType: "PaymentMethod", refId: doc.id });
  });
  repo.on(...C.paymentMethod, "beforePatch", (next) => { sanitize(next); if (next.status !== undefined) next.statusDate = clock.nowUtc(); });
  repo.on(...C.paymentMethod, "afterPatch", (doc, ctx) => {
    demoteOthers(doc);
    if (ctx.patch?.isPreferred !== undefined || ctx.patch?.status !== undefined)
      for (const id of accountsOf(doc)) if (getAccount(id))
        journal(id, "PAYMENT_METHOD", `Способ оплаты ${doc.id}: ${doc.isPreferred && doc.status === "active" ? "автоплатёж включён" : "автоплатёж выключен"} (${doc.status})`, { refType: "PaymentMethod", refId: doc.id });
  });
}

/** prepaid monthly debit is short by `missing`: top up from the autopay method (call inside tx) */
export function tryAutopay(accountId: string, missing: number, period: string): string | undefined {
  const pm = autopayMethod(accountId);
  if (!pm || missing <= 0) return;
  const doc: any = {
    amount: quantity(missing), usageType: "monetary", bucket: { id: bucketId(accountId) }, partyAccount: { id: accountId },
    description: `Автоплатёж «${pm.name}»${pm.lastFourDigits ? ` ·${pm.lastFourDigits}` : ""}: недостающая сумма для абонплаты за ${period}`,
  };
  postTopup(doc);
  repo.upsert(C.topup[0], C.topup[1], doc);
  journal(accountId, "AUTOPAY", `Автоплатёж ${doc.id} со способа ${pm.id} (${pm.name}): +${fmt(missing)} — ровно недостающая сумма за ${period}`, { refType: "TopupBalance", refId: doc.id });
  notify(accountId, "autopay", `autopay:${accountId}:${period}`, `Автоплатёж: списано ${fmt(missing)} с «${pm.name}» для абонплаты за ${period}. Скорость сохранена.`);
  return doc.id;
}
