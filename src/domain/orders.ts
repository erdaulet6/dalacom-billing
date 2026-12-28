/**
 * Order-to-Activate (BP-06 → BP-09 → BP-10) on TM Forum resources only.
 * A TMF622 ProductOrder (from the DALACOM app or the orchestrator, TMFC003) with a productOffering becomes, in one transaction:
 *   - the customer: relatedParty → TMF629 Customer (or a TMF632 party that gets the Customer role);
 *   - TMF666 BillingAccount for that customer (or the one given in billingAccount);
 *   - TMF637 Product in pendingActive: place → TMF673 GeographicAddress (checked by TMF645 rules), productOrderItem → this order;
 *   - TMF646 Appointment from productOrderItem.appointment is confirmed;
 *   - TMF697 WorkOrder (installation) with the installer (TMF669 PartyRole) assigned by WFM;
 *   - OSS activation command (the line is activated after the installer completes the work order).
 * The order item becomes completed when OSS confirms the activation — the same fact that starts charging (TMFS005).
 * TMF622 cancelProductOrder before activation: product cancelled, work order cancelled, appointment cancelled, no charges.
 * Orders without a productOffering (e.g. the official CTK payloads) are stored as plain TMF622 resources.
 */
import { clock, isDate, localDateTime } from "../clock.ts";
import { afterCommit, all, one, run, seqId } from "../db.ts";
import { hrefOf, repo, TmfError } from "../engine/repo.ts";
import { fmt, money } from "../money.ts";
import { balances, charOf, connectTariff, dateOf, getAccount, getCustomer, neverPaid, productDoc, productsOf, syncAccount } from "./accounts.ts";
import { monthlyNeed, monthlyOf } from "./cycle.ts";
import { dueDateOf, postCycleOf } from "./billing.ts";
import { addDays } from "../clock.ts";
import { isOption, oneTimePrices, priceOn, productPriceOn, mustOffering, offeringTerms, profileOf, termOf, testSaleScope, trialDaysOf } from "./catalog.ts";
import { isTestChannel } from "./offeringLifecycle.ts";
import { requirePermission } from "../actor.ts";
import { helperQuote, SB_SIM, SB_TV } from "./quote.ts";

import { consumeOtp } from "./otp.ts";
import { C, journal, ref } from "./common.ts";
import { notify } from "./notify.ts";
import { customerRef, installerView, resolveCustomer } from "./parties.ts";
import { addressRef, qualify } from "./places.ts";
import { ontBySerial } from "./coverage.ts";
import { takeoverCompleted, takeoverGate } from "./takeover-gate.ts";
import { AP, appointmentDate, patchAppointment, slotLabel } from "./appointments.ts";
import { cancelWO, createInstallationWO, installerOfWO, isTechMirror, rejectedOf, stageOf, testView, workOrderOfProduct, WO_STAGES } from "./workorders.ts";
import { techCancelOrder, techCancelWorkOrder, techCreateWorkOrder, techRegisterOrder, wfmTech } from "./wfmTech.ts";
export { WO_STAGES };

const unprocessable = (msg: string, code: string) => new TmfError(422, msg, "Unprocessable Entity", code);
/** TMF622 productOrderItemRelationship: an option item (ТВ+, SIM) relies on the internet item of the same order */
const reliesOn = (i: any): string | undefined => { const r = (i.productOrderItemRelationship ?? []).find((x: any) => /^(reliesOn|bundled)$/i.test(String(x.relationshipType ?? ""))); return r ? String(r.id) : undefined; };

/** blueprint №32 for an order: debts of the same ИИН on OTHER accounts block the new contract */
function assertNoDebtByIinExcept(iin: string | null, accountId: string) {
  if (!iin) return;
  const debts = all<any>("SELECT id FROM customer").map((r) => getCustomer(r.id)).filter((c) => c?.iin === iin)
    .flatMap((c) => all<any>("SELECT id FROM account WHERE customer_id=? AND id<>?", c!.id, accountId)).map((a) => ({ id: a.id, debt: balances(a.id).outstanding })).filter((x) => x.debt > 0);
  if (debts.length) throw new TmfError(409, `По ИИН ${iin} есть непогашенный долг (${debts.map((x) => x.id).join(", ")}): договор и подключение — после погашения`, "Conflict", "DEBT_EXISTS");
}

/** demo mirror of the tech-accounting seed: who installed the ONT of these orders (with OSS_MODE=tech it is read from the module's bus) */
export const TECH_ORDER_INSTALLER: Record<string, string> = { "ORD-0901": "INST-02", "ORD-0902": "INST-02", "ORD-0803": "INST-02", "ORD-0703": "INST-01" };

export const linkedProducts = (order: any) => (order?.productOrderItem ?? []).map((i: any) => i.product?.id && repo.get(C.product[0], C.product[1], i.product.id)).filter(Boolean);

export function registerOrderHooks() {
  repo.on(...C.order, "beforeCreate", async (doc) => {
    const items = (doc.productOrderItem ?? []).filter((i: any) => i.action === "add" && i.productOffering?.id);
    doc.orderDate = clock.nowIso();                                          // TMF622: set by the server on creation
    if (!items.length) return;                                               // plain TMF622 resource (no billing effect)
    // a test sale of a new tariff (channel TEST): only an employee with catalogTestSale; inside it an offering «In test» is sellable
    if ((doc.channel ?? []).some((c: any) => isTestChannel(c))) {
      requirePermission("catalogTestSale", "Тестовая продажа тарифа (канал TEST)");
      testSaleScope.enterWith(true);
    }
    // the monthly sum the customer saw (the app sends the Helper total): the server recomputes it and refuses a different one
    const seen = (doc.orderTotalPrice ?? []).find((p: any) => p.priceType === "recurring")?.price?.taxIncludedAmount?.value;
    if (items.length !== (doc.productOrderItem ?? []).length) throw unprocessable("В заказе с тарифами поддерживается только action=add для productOffering", "UNSUPPORTED_ITEM");
    for (const i of items) {
      const o = mustOffering(String(i.productOffering.id));
      if (isOption(o) && !reliesOn(i)) throw new TmfError(422, `«${o.name}» — опция: подключается к действующему тарифу, отдельно не заказывается`, "Unprocessable Entity", "OPTION_NEEDS_TARIFF");
      if (reliesOn(i)) {
        if (!isOption(o)) throw unprocessable(`«${o.name}» — не опция: productOrderItemRelationship reliesOn только у ТВ+ и SIM`, "UNSUPPORTED_ITEM");
        if (!items.some((m: any) => String(m.id) === reliesOn(i) && !reliesOn(m))) throw unprocessable(`Позиция ${i.id}: нет позиции интернета ${reliesOn(i)} в этом заказе`, "OPTION_NEEDS_TARIFF");
        if (Number(i.quantity ?? 1) !== 1) throw unprocessable("Одна SIM-карта — одна позиция заказа (quantity = 1)", "UNSUPPORTED_ITEM");
      }
      // Wi-Fi of a self-installed ONT: the password goes to the ONT (OSS/ACS), never into BSS — the order keeps only the fact
      const pc = i.product?.productCharacteristic;
      const pw = pc?.find((x: any) => x.name === "wifiPassword");
      if (pw) {
        const v = String(pw.value ?? "");
        if (v.length < 8 || v.length > 63) throw unprocessable("Пароль Wi-Fi: от 8 до 63 символов", "WIFI_PASSWORD");
        i.product.productCharacteristic = [...pc.filter((x: any) => x.name !== "wifiPassword"), { name: "wifiPasswordSet", value: true, valueType: "boolean" }];
      }
    }
    // SMS-confirmed phone (2026 BSS v1: договор подписывается SMS-кодом): the app sends the confirmed code as a note
    const otp = (doc.note ?? []).find((n: any) => /^OTP-/.test(String(n.id ?? "")));
    if (otp) consumeOtp(String(otp.id), String(doc.notificationContact ?? ""), false);

    // place (TMF673) and feasibility (TMF645 rules); appointment (TMF646)
    const options = items.filter((i: any) => reliesOn(i));
    const plan = items.filter((i: any) => !reliesOn(i)).map((i: any) => {
      const place = (i.product?.place ?? []).find((p: any) => !p.role || /install/i.test(p.role)) ?? i.product?.place?.[0];
      if (place?.id) {
        const q = qualify(String(place.id));
        if (q.result !== "qualified") throw new TmfError(q.reason?.code === "ALREADY_CONNECTED" ? 409 : 422, `${q.address?.name ?? place.id}: ${q.reason?.label}`, q.reason?.code === "ALREADY_CONNECTED" ? "Conflict" : "Unprocessable Entity", q.reason?.code ?? "NOT_FEASIBLE");
      }
      const apt = i.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], String(i.appointment.id)) : undefined;
      if (i.appointment?.id && !apt) throw unprocessable(`Визит ${i.appointment.id} не найден (TMF646)`, "APPOINTMENT_NOT_FOUND");
      if (apt && apt.status !== "initialized") throw new TmfError(409, `Визит ${apt.id} уже ${apt.status}`, "Conflict", "APPOINTMENT_TAKEN");
      return { item: i, placeId: place?.id ? String(place.id) : undefined, apt };
    });
    const date = plan[0].apt ? appointmentDate(plan[0].apt) : doc.requestedStartDate ? dateOf(doc.requestedStartDate)! : clock.today();
    if (!isDate(date)) throw new TmfError(400, "requestedStartDate: дата-время RFC 3339", "Bad Request", "INVALID_DATE");
    if (date < clock.today()) throw unprocessable(`Дата подключения ${date} уже прошла`, "INVALID_DATE");
    const chars = Object.fromEntries((items[0].product?.productCharacteristic ?? []).map((c: any) => [c.name, c.value]));

    // customer (TMF629) and billing account (TMF666)
    let accountId = doc.billingAccount?.id ? String(doc.billingAccount.id) : undefined;
    if (accountId && !getAccount(accountId)) throw unprocessable(`Лицевой счёт ${accountId} не найден`, "ACCOUNT_NOT_FOUND");
    if (!accountId) {
      const party = (doc.relatedParty ?? []).find((p: any) => /customer/i.test(p.role ?? "") || p["@referredType"] === "Customer") ?? doc.relatedParty?.[0];
      if (!party) throw unprocessable("Укажите клиента: relatedParty (Customer TMF629 или Individual/Organization TMF632) или billingAccount", "CUSTOMER_REQUIRED");
      const customerId = resolveCustomer(party, { phone: doc.notificationContact }, "order");
      const type = String(chars.paymentType ?? "prepaid");
      if (!["prepaid", "postpaid"].includes(type)) throw unprocessable("paymentType: prepaid | postpaid", "INVALID_ACCOUNT_TYPE");
      const acc = await repo.create(C.account[0], C.account[1], { name: getCustomer(customerId)!.name, accountType: type, description: "Открыт по заказу TMF622", relatedParty: [customerRef(customerId)] });
      accountId = acc.id as string;
    }
    const acc = getAccount(accountId!)!;
    const cust = getCustomer(acc.customer_id)!;
    // TMF629: a customer registered in the app without a connection (Prospective) becomes Approved with the first order
    const cdoc = repo.get("TMF629", "/customer", cust.id);
    if (cdoc?.status === "Prospective") repo.upsert("TMF629", "/customer", { ...cdoc, status: "Approved", statusReason: `Первый заказ ${doc.id ?? ""}`.trim() });
    // blueprint №32: no new contract while the same ИИН has an unpaid debt on another account
    assertNoDebtByIinExcept(cust.iin, acc.id);
    doc.id = seqId("SO");
    const accRef = ref(C.account, acc.id, `${acc.id} · ${cust.name}`, "BillingAccount");
    let recurring = 0, oneTime = 0;
    for (const pl of plan) {
      const { item: i, placeId } = pl;
      let apt = pl.apt;
      const c = Object.fromEntries((i.product?.productCharacteristic ?? []).map((x: any) => [x.name, x.value]));
      // WFM_MODE=tech: the visit goes to WFM of the tech module — first its service order (ORD-…) for the address (TMF641 chain of the
      // package: CRM order → OSS service order → WFM work order), so the subscription is linked to it from the start (techOrderId)
      const tw = wfmTech() && placeId && c.installationType !== "selfInstall"
        ? await techRegisterOrder({ ord: String(c.techOrderId ?? `ORD-${doc.id}`), placeId, flat: c.flat != null ? String(c.flat) : null, customer: cust.name,
          // prepaid first connection (13.12): the line comes up on Welcome 1 Mbit/s; the tariff profile goes to OSS after the payment
          tariff: acc.payment_type === "prepaid" && !productsOf(acc.id).some((x: any) => x.startDate) && (priceOn(String(i.productOffering.id), date)?.amountMinor ?? 0) > 0
            // линия поднимается на Welcome, а совместимость ONT проверяется по целевому профилю тарифа («WELCOME-1M>BB-500», 14.12)
            ? `WELCOME-1M>${profileOf(mustOffering(String(i.productOffering.id))) ?? ""}` : String(i.productOffering.id) }) : undefined;
      const product = connectTariff(acc.id, String(i.productOffering.id), date, tw?.ord ?? (c.techOrderId ? String(c.techOrderId) : undefined));
      const q = placeId ? qualify(placeId) : undefined;
      const cabinet = q?.address?.route?.cabinet;
      // ONT preinstalled by the developer: the subscriber activates it by its QR code — no work order, no installer visit
      const self = c.installationType === "selfInstall";
      // the contract term chosen in the app (0 = без договора, the «без договора» price applies; 12 / 24 / 36 — the contract price)
      let term = c.contractTermMonths == null || c.contractTermMonths === "" ? undefined : Number(c.contractTermMonths);
      // TMF620 productOfferingTerm: an offering with one term fixes it (the order cannot change it); an offering with a choice of
      // terms (Dalacom 100 / 300 / 500, PRODUCT_CATALOG.md D1) takes the subscriber's choice from the list, «без договора» by default
      const ofItem = mustOffering(String(i.productOffering.id));
      const ofTerm = termOf(ofItem), allowed = offeringTerms(ofItem);
      if (ofTerm != null) {
        if (term != null && term !== ofTerm) throw unprocessable(`Срок договора ${term} мес не совпадает со сроком предложения (${ofTerm} мес)`, "CONTRACT_TERM");
        term = ofTerm;
      } else if (allowed.length) {
        if (term == null && allowed.includes(0)) term = 0;
        if (term != null && !allowed.includes(term)) throw unprocessable(`Срок договора ${c.contractTermMonths}: для «${ofItem.name}» допустимо ${allowed.map((m) => (m ? `${m} мес` : "без договора")).join(", ")}`, "CONTRACT_TERM");
      }
      // the phone's location when ordering (optional): «lat,lon» in WGS 84, for the installer's navigator
      const geo = c.geoLocation == null || c.geoLocation === "" ? undefined : /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(c.geoLocation));
      if (c.geoLocation != null && c.geoLocation !== "" && (!geo || Math.abs(Number(geo[1])) > 90 || Math.abs(Number(geo[2])) > 180)) throw unprocessable(`Геопозиция «${c.geoLocation}»: нужно «широта,долгота»`, "INVALID_GEO");
      if (term != null && ![0, 12, 24, 36].includes(term)) throw unprocessable(`Срок договора ${c.contractTermMonths}: допустимо 0, 12, 24 или 36 месяцев`, "CONTRACT_TERM");
      const ont = self ? ontBySerial(String(c.ontSerial ?? "")) : undefined;
      if (self && (!ont || ont.address.id !== placeId)) throw unprocessable(`ONT ${c.ontSerial ?? "(не указан)"} не установлен по адресу ${q?.address?.name ?? placeId ?? "(не указан)"}: отсканируйте QR-код на своём ONT`, "ONT_NOT_FOUND");
      if (self && repo.list(C.product[0], C.product[1], (x) => charOf(x, "ontSerial") === ont!.serial && !["terminated", "cancelled"].includes(x.status)).length) throw new TmfError(409, `ONT ${ont!.serial} уже подключён`, "Conflict", "ONT_TAKEN");
      if (self) takeoverGate(ont!.serial, cust.phone);   // freed by a QR tenant change → only the tenant who asked (doc S5)
      const updated = {
        ...product,
        ...(self ? { productCharacteristic: [...(product.productCharacteristic ?? []).filter((x: any) => !["installationType", "ontSerial", "flat", "wifiSsid", "wifiPasswordSet"].includes(x.name)),
          { name: "installationType", value: "selfInstall", valueType: "string" }, { name: "ontSerial", value: ont!.serial, valueType: "string" }, ...(ont!.flat ? [{ name: "flat", value: ont!.flat, valueType: "string" }] : []),
          ...(c.wifiSsid ? [{ name: "wifiSsid", value: String(c.wifiSsid).slice(0, 32), valueType: "string" }] : []), ...(c.wifiPasswordSet ? [{ name: "wifiPasswordSet", value: true, valueType: "boolean" }] : [])] } : {}),
        ...(placeId ? { place: [addressRef(placeId)] } : {}),
        ...(cabinet ? { realizingResource: [{ id: cabinet, name: q?.address?.route?.cabinetName ?? cabinet, "@referredType": "PhysicalResource" }] } : {}),
        productOrderItem: [{ productOrderId: doc.id, orderItemId: String(i.id), orderItemAction: "add", role: "installation", "@referredType": "ProductOrderItem" }],
      };
      if (geo) (updated as any).productCharacteristic = [...((updated as any).productCharacteristic ?? product.productCharacteristic ?? []).filter((x: any) => !["geoLocation", "geoAccuracyM"].includes(x.name)),
        { name: "geoLocation", value: `${Number(geo[1])},${Number(geo[2])}`, valueType: "string" }, ...(c.geoAccuracyM != null ? [{ name: "geoAccuracyM", value: Math.round(Number(c.geoAccuracyM)) || 0, valueType: "number" }] : [])];
      if (term != null) (updated as any).productCharacteristic = [...((updated as any).productCharacteristic ?? []).filter((x: any) => x.name !== "contractTermMonths"), { name: "contractTermMonths", value: term, valueType: "number" }];
      repo.upsert(C.product[0], C.product[1], updated);
      if (self) takeoverCompleted(ont!.serial, doc.id);
      let woId: string | undefined;
      if (tw && !self) {
        // TMF697 in WFM (auto-assigned by its score) + TMF646 at the chosen time; billing keeps mirrors with the same ids
        const r = await techCreateWorkOrder({ ord: tw.ord, addressId: tw.addressId, product: updated, orderId: doc.id, orderItemId: String(i.id), accountId: acc.id, customerId: cust.id, customerName: cust.name,
          phone: doc.notificationContact ? String(doc.notificationContact) : cust.phone ?? undefined, placeId: placeId!, apt });
        woId = r.workOrder;
        if (r.appointment) apt = r.appointment;
      } else if (!self) woId = createInstallationWO({ product: updated, orderId: doc.id, orderItemId: String(i.id), accountId: acc.id, customerId: cust.id, addressId: placeId, appointmentId: apt?.id, techOrderId: c.techOrderId ? String(c.techOrderId) : undefined });
      journal(acc.id, "ORDER", `Заказ ${doc.id}: «${product.name}» с ${date}${apt ? ` (${slotLabel(apt)})` : ""}${q?.address ? `, ${q.address.name}` : ""}${self ? `${ont!.flat ? `, кв. ${ont!.flat}` : ""}; ONT ${ont!.serial} установлен застройщиком — без выезда инсталлятора, активация после оплаты${c.wifiSsid ? `; Wi-Fi «${c.wifiSsid}»${c.wifiPasswordSet ? ", пароль абонента передан на ONT" : ""}` : ""}${otp ? "; телефон подтверждён SMS-кодом" : ""}` : `; наряд ${woId}${otp ? "; телефон подтверждён SMS-кодом" : ""}`}`, { refType: "ProductOrder", refId: doc.id });
      const price = priceOn(String(i.productOffering.id), date, term)?.amountMinor ?? 0;
      const ot = oneTimePrices(String(i.productOffering.id)).reduce((a, x) => a + x.amountMinor, 0);
      const alt = (updated.productPrice ?? []).filter((x: any) => x.priceType === "recurring").flatMap((x: any) => x.productPriceAlteration ?? []);
      if (alt.length) journal(acc.id, "ORDER", `Заказ ${doc.id}: ${alt.map((a: any) => a.description ?? a.name).join("; ")}`, { refType: "ProductOrder", refId: doc.id });
      recurring += price; oneTime += ot;
      // options of this internet item (ТВ+, SIM): checked by the same calculation as the Helper, each one its own TMF637 product
      const kids = options.filter((k: any) => reliesOn(k) === String(i.id));
      if (kids.length) {
        const sims = kids.filter((k: any) => k.productOffering.id === SB_SIM).length, tvs = kids.filter((k: any) => k.productOffering.id === SB_TV).length;
        if (tvs > 1) throw unprocessable("ТВ+ подключается один раз", "OPTION_LIMIT");
        // 15.12: the other options of the catalog (created in the CRM) — checked by the same quote: on sale, allowed on the tariff, quantity
        const xs = new Map<string, number>();
        for (const k of kids) { const id = String(k.productOffering.id); if (id !== SB_SIM && id !== SB_TV) xs.set(id, (xs.get(id) ?? 0) + 1); }
        const qt = helperQuote({ offeringId: String(i.productOffering.id), sims, tv: tvs > 0, date, termMonths: term, extras: [...xs].map(([offeringId, quantity]) => ({ offeringId, quantity })) });
        for (const k of kids) {
          const kp = productDoc({ id: seqId("PRD"), offeringId: String(k.productOffering.id), accountId: acc.id, requestedDate: date, status: "pendingActive",
            relationship: [{ relationshipType: "reliesOn", product: ref(C.product, product.id, product.name) }] });
          if (placeId) (kp as any).place = [addressRef(placeId)];
          (kp as any).productOrderItem = [{ productOrderId: doc.id, orderItemId: String(k.id), orderItemAction: "add", role: "option", "@referredType": "ProductOrderItem" }];
          repo.upsert(C.product[0], C.product[1], kp);
          const kPrice = priceOn(String(k.productOffering.id), date)?.amountMinor ?? 0;
          recurring += kPrice;
          Object.assign(k, { state: "inProgress", billingAccount: accRef, product: { id: kp.id, href: (kp as any).href, name: kp.name, "@referredType": "Product" },
            itemPrice: [{ name: "Абонентская плата", priceType: "recurring", recurringChargePeriod: "month", price: { taxIncludedAmount: money(kPrice) } }] });
        }
        journal(acc.id, "ORDER", `Заказ ${doc.id}: к «${product.name}» — ${[tvs ? "ТВ+" : "", sims ? `${sims} SIM` : "", ...[...xs].map(([id, n]) => `${repo.get(C.offering[0], C.offering[1], id)?.name ?? id}${n > 1 ? ` × ${n}` : ""}`)].filter(Boolean).join(" и ")}; итого ${fmt(qt.totalMinor)}/мес${qt.trialDays ? `, ТВ+ первые ${qt.trialDays} дней бесплатно` : ""}`, { refType: "ProductOrder", refId: doc.id });
      }
      Object.assign(i, {
        state: "inProgress", billingAccount: accRef,
        product: { id: product.id, href: product.href, name: product.name, ...(placeId ? { place: [addressRef(placeId)] } : {}), "@referredType": "Product" },
        ...(apt ? { appointment: { id: apt.id, href: apt.href, "@referredType": "Appointment" } } : {}),
        itemPrice: [{ name: "Абонентская плата", priceType: "recurring", recurringChargePeriod: "month", price: { taxIncludedAmount: money(price) },
            // TMF671 promotion of a new connection: the same PriceAlteration the TMF637 product carries
            ...(alt.length ? { priceAlteration: alt } : {}) },
          ...(ot ? [{ name: "Подключение", priceType: "oneTime", price: { taxIncludedAmount: money(ot) } }] : [])],
      });
    }
    if (seen != null && Math.round(Number(seen) * 100) !== recurring)
      throw new TmfError(409, `Цена изменилась: сейчас ${fmt(recurring)} в месяц, в приложении было ${fmt(Math.round(Number(seen) * 100))}. Обновите выбор и подтвердите заказ`, "Conflict", "PRICE_CHANGED");
    Object.assign(doc, {
      state: "inProgress", orderDate: clock.nowIso(), requestedStartDate: localDateTime(date), expectedCompletionDate: localDateTime(date),
      billingAccount: accRef, category: doc.category ?? "B2C GPON",
      relatedParty: [customerRef(cust.id), ...(doc.relatedParty ?? []).filter((p: any) => p.role && !/customer/i.test(p.role))],
      orderTotalPrice: [{ name: "Ежемесячно", priceType: "recurring", recurringChargePeriod: "month", price: { taxIncludedAmount: money(recurring) } },
        ...(oneTime ? [{ name: "Единоразово", priceType: "oneTime", price: { taxIncludedAmount: money(oneTime) } }] : [])],
    });
    // TMF651: the public offer the customer accepted with this order (signed by the SMS code in the app), linked to the order and the account
    await repo.create("TMF651", "/agreement", {
      name: `Договор-оферта DALACOM · ${acc.id}`, agreementType: "Договор-оферта", documentNumber: doc.id, version: "1",
      description: `Подключение по заказу ${doc.id}: ${items.filter((i: any) => !(i.productOrderItemRelationship ?? []).length).map((i: any) => i.product?.name ?? i.productOffering.id).join(", ")}`,
      engagedParty: [customerRef(cust.id)],
      agreementItem: [{ productOffering: items.map((i: any) => ({ id: String(i.productOffering.id), href: hrefOf("TMF620", "/productOffering", String(i.productOffering.id)), name: i.product?.name ?? i.productOffering.name, "@referredType": "ProductOffering" })) }],
      agreementPeriod: { startDateTime: localDateTime(date) },
      agreementSpecification: { id: "AS-OFFER", href: hrefOf("TMF651", "/agreementSpecification", "AS-OFFER"), name: "Договор-оферта DALACOM", "@referredType": "AgreementSpecification" },
      agreementAuthorization: [{ date: clock.nowIso(), signatureRepresentation: otp ? "SMS-код в приложении DALACOM" : "Оформлено оператором", state: "approved" }],
      characteristic: [{ name: "billingAccount", value: acc.id }, { name: "productOrder", value: doc.id }],
      statementOfIntent: "Абонент принял условия договора-оферты DALACOM",
    });
    const apt0 = plan[0].apt;
    const selfOrder = items.some((i: any) => (i.product?.productCharacteristic ?? []).some((x: any) => x.name === "installationType" && x.value === "selfInstall"));
    notify(acc.id, "order_accepted", `order:${doc.id}`, `Заказ ${doc.id} принят: ${items.map((i: any) => i.product.name).join(", ")}, ${selfOrder ? (recurring ? "ONT уже установлен — интернет включится сразу после оплаты" : "ONT уже установлен — Welcome · 1 Мбит/с включается сразу и бесплатно, платный тариф можно выбрать в кабинете") : `визит инсталлятора ${date}${apt0 ? ` ${slotLabel(apt0)}` : ""}`}. Лицевой счёт ${acc.id}.`);
    syncAccount(acc.id);
    if (otp) consumeOtp(String(otp.id), String(doc.notificationContact ?? ""));
  });

  repo.on(...C.order, "beforePatch", (next, ctx) => {
    if (ctx.prev?.category === "priceChange") return;                        // H2: the approval route of priceChange.ts decides
    if (!linkedProducts(ctx.prev).length) return;
    const allowed = ["description", "note", "notificationContact", "priority", "externalId", "@type", "@baseType", "@schemaLocation"];
    const bad = Object.keys(ctx.patch ?? {}).filter((k) => !allowed.includes(k));
    if (bad.length) throw unprocessable(`Заказ ${next.id} исполняется биллингом и OSS: состояние меняется по факту активации; отмена — POST /cancelProductOrder (${bad.join(", ")})`, "ORDER_MANAGED");
  });
  repo.on(...C.order, "beforeDelete", (doc) => {
    if (linkedProducts(doc).length) throw new TmfError(409, `Заказ ${doc.id} связан с подписками; используйте cancelProductOrder`, "Conflict", "ORDER_MANAGED");
  });

  repo.on(...C.cancelOrder, "beforeCreate", (doc) => {
    const orderId = String(doc.productOrder?.id ?? "");
    const order = orderId ? repo.get(C.order[0], C.order[1], orderId) : undefined;
    if (!order) throw unprocessable(`Заказ ${orderId} не найден`, "ORDER_NOT_FOUND");
    doc.id = seqId("CSO");
    const prods = linkedProducts(order);
    const now = clock.nowUtc();
    doc.productOrder = { id: order.id, href: order.href, "@referredType": "ProductOrder" };
    if (["cancelled", "completed"].includes(order.state)) { doc.state = "terminatedWithError"; doc.cancellationReason = `${doc.cancellationReason ?? ""} — заказ уже ${order.state === "completed" ? "исполнен" : "отменён"}`.trim(); return; }
    const active = prods.filter((p: any) => p.startDate);
    if (active.length) { doc.state = "terminatedWithError"; doc.cancellationReason = `${doc.cancellationReason ?? "Отмена"}: услуга уже активирована (${active.map((p: any) => p.id).join(", ")}) — расторжение через terminationDate подписки`; return; }
    const why = String(doc.cancellationReason ?? "отмена абонентом");
    for (const p of prods) {
      repo.upsert(C.product[0], C.product[1], { ...p, status: "cancelled", terminationDate: now });
      run("UPDATE oss_event SET status='failed', last_error=?, next_attempt=NULL WHERE product_id=? AND action='activate' AND status='sent'", `Отменено: заказ ${order.id} — ${why}`, p.id);
      const w = workOrderOfProduct(p.id);
      cancelWO(w, `заказ ${order.id} отменён: ${why}`);
      // the OSS order cascades by itself (port, ONT return or ONT stays, WFM work order); without an OSS order — only the WFM work order
      const techOrd = charOf(p, "techOrderId");
      if (techOrd && wfmTech()) afterCommit(() => { void techCancelOrder(String(techOrd), `Заказ ${order.id} отменён в CRM: ${why}`, w && isTechMirror(w) ? w.id : undefined); });
      else if (w && isTechMirror(w)) afterCommit(() => { void techCancelWorkOrder(w.id, `Заказ ${order.id} отменён в CRM: ${why}`); });
      journal(p.billingAccount.id, "ORDER", `Заказ ${order.id} отменён (${why}): подписка ${p.id} не активирована — начислений нет; наряд ${w?.id ?? "—"} и визит отменены`, { refType: "ProductOrder", refId: order.id });
      syncAccount(p.billingAccount.id);
    }
    for (const it of order.productOrderItem ?? []) if (it.appointment?.id) patchAppointment(it.appointment.id, { status: "cancelled" });
    repo.upsert(C.order[0], C.order[1], { ...order, state: "cancelled", cancellationDate: now, cancellationReason: why,
      productOrderItem: order.productOrderItem.map((i: any) => ({ ...i, state: "cancelled" })) });
    Object.assign(doc, { state: "done", effectiveCancellationDate: now });
  });
}

const orderIdOf = (p: any) => p?.productOrderItem?.[0]?.productOrderId as string | undefined;

/** activation confirmed → the order item is completed; all items completed → the order is completed */
export function syncOrdersForProduct(productId: string) {
  const p = repo.get(C.product[0], C.product[1], productId);
  const orderId = orderIdOf(p);
  const orders = orderId ? [repo.get(C.order[0], C.order[1], orderId)].filter(Boolean) : [];
  for (const o of orders) {
    // SIM and ТВ+ of the same order start together with the internet (activateProduct): every item whose product works is completed,
    // not only the item of the confirmed product — otherwise an order with options never closes
    const works = (i: any) => !!i.product?.id && !!(i.product.id === productId ? p : repo.get(C.product[0], C.product[1], i.product.id))?.startDate;
    const items = o.productOrderItem.map((i: any) => (i.state !== "completed" && works(i) ? { ...i, state: "completed" } : i));
    const done = items.every((i: any) => i.state === "completed"), was = o.state === "completed";
    if (was) continue;
    repo.upsert(C.order[0], C.order[1], { ...o, productOrderItem: items, ...(done ? { state: "completed", completionDate: clock.nowUtc() } : {}) });
    if (done) journal(o.billingAccount?.id ?? null, "ORDER", `Заказ ${o.id} исполнен: услуга активирована, начисление абонплаты запущено`, { refType: "ProductOrder", refId: o.id });
  }
}

/** progress the installer reports in his app (TMF697 note ids, in order) */
const STAGE_NOTE: Record<string, string | undefined> = { assigned: "заявка у инсталлятора", accepted: "инсталлятор принял заявку", enRoute: "инсталлятор в пути", onSite: "инсталлятор на месте, подключает ONT" };
/** on site: the service test the installer started (step 3 of the prompt) — «идёт подключение» for the subscriber */
function visitNote(w: any, stage: string) {
  const t = w && stage === "onSite" ? testView(w) : null;
  if (!t) return STAGE_NOTE[stage];
  if (w.state === "held") return "на линии причина на стороне сети — разбирает оператор центра управления";
  return t.state === "running" ? `идёт подключение: система проверяет связь (попытка ${t.attempts} из ${t.maxAttempts})`
    : t.state === "failed" ? "Инсталлятор завершает настройку подключения. Мы сообщим, когда интернет будет готов." : "связь проверена — инсталлятор закрывает наряд";
}

/** order tracker (subscriber app, console): built from TMF622 + TMF697 + TMF646 + TMF637 */
/** what the first prepaid debit of an order will take: every product of the order at today's price, minus the promotion; ТВ+ in its trial — 0 */
export function firstPaymentOf(o: any) {
  return linkedProducts(o).reduce((a: number, x: any) => a + (x.productOffering?.id === SB_TV && trialDaysOf(SB_TV) >= 30 ? 0 : monthlyOf(x, clock.today())), 0);
}
/** prepaid new connection (13.12): техготовность → счёт на предоплату → ожидается оплата / оплата поступила → тариф в OSS → начисления.
 *  Read from the product (TMF637 characteristics written by access.techReady / tryPrepayActivation), the OSS command and the charges. */
const dm = (iso?: string) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)} ${iso.slice(11, 16)}` : "");   // clock.nowIso — local time with offset
function prepaidSteps(p: any, need: number) {
  const accountId = p.billingAccount.id;
  const ready = charOf(p, "techReadyAt") as string | undefined, reqAt = charOf(p, "prepayRequestedAt") as string | undefined, paidAt = charOf(p, "prepayPaidAt") as string | undefined;
  const activated = !!p.startDate, charged = activated && !neverPaid(p.id);
  const amount = Number(charOf(p, "prepayNeedMinor") ?? need);
  const cmd = one<any>("SELECT status, last_error FROM oss_event WHERE product_id=? AND action='activate' AND command='profile_change' ORDER BY created DESC, id DESC LIMIT 1", p.id);
  const failed = !activated && cmd?.status === "failed";
  const short = Math.max(0, amount - balances(accountId).available);
  return [
    { key: "ready", title: "Техническая готовность", done: !!ready || activated, at: ready, note: ready ? `ONT на линии · ${dm(ready)} · до оплаты 1 Мбит/с` : undefined },
    { key: "invoice", title: `Счёт на предоплату ${fmt(amount)}`, done: !!reqAt || activated, at: reqAt, note: reqAt ? `за первый месяц · ${dm(reqAt)}` : undefined },
    { key: "paid", title: paidAt || activated ? "Оплата поступила" : "Ожидается оплата", done: !!paidAt || activated, at: paidAt,
      note: paidAt ? `${fmt(Number(charOf(p, "prepayPaidMinor") ?? amount))} · ${dm(paidAt)}` : ready ? (short ? `пополните баланс на ${fmt(short)} — тариф включится сразу` : "проверяем баланс") : undefined },
    { key: "activated", title: activated ? `Тариф включён в OSS ${charOf(p, "activationDate")}` : failed ? "Ошибка активации — устраняем" : "Активация тарифа в OSS", done: activated, bad: failed || undefined,
      note: failed ? "OSS не подтвердила — повторяем автоматически, деньги не списаны" : paidAt && !activated ? "OSS включает профиль тарифа — несколько секунд" : undefined },
    { key: "charges", title: "Начисления начаты", done: charged, note: charged ? `с ${charOf(p, "activationDate")} · ${fmt(amount)} за месяц` : undefined },
  ];
}
/** postpaid (13.12): подключение → начисления с дня подключения → конец расчётного месяца → счёт TMF678 → оплата (TMF676) */
function postpaidSteps(p: any) {
  const accountId = p.billingAccount.id, activated = !!p.startDate, act = charOf(p, "activationDate") as string | undefined;
  const d = (x?: string) => (x ? x.split("-").reverse().join(".") : "");
  const cyc = activated ? postCycleOf(accountId) : null;
  const bill = one<any>("SELECT id, amount_minor, bill_date, due_date, period_end FROM bill WHERE account_id=? ORDER BY bill_date, id LIMIT 1", accountId);
  const paid = bill ? one<any>("SELECT COALESCE(SUM(amount_minor),0) a FROM allocation WHERE bill_id=? AND reversed_at IS NULL", bill.id)?.a ?? 0 : 0;
  const end = bill?.period_end ?? cyc?.end;
  const billDate = bill?.bill_date ?? (end ? addDays(end, 1) : undefined);
  const due = bill?.due_date ?? (billDate ? dueDateOf(billDate) : undefined);
  return [
    { key: "activated", title: activated ? `Интернет подключён ${act}` : "Активация в сети", done: activated, note: !activated ? "OSS включает порт — несколько секунд" : undefined },
    { key: "charges", title: "Начисления начаты", done: activated, note: activated ? `с ${d(act)} · постоплата, до счёта платить не нужно` : undefined },
    { key: "period", title: end ? `Расчётный месяц до ${d(end)}` : "Расчётный месяц", done: !!end && clock.today() > end },
    { key: "bill", title: bill ? `Счёт ${bill.id} · ${fmt(bill.amount_minor)}` : billDate ? `Счёт ${d(billDate)}` : "Счёт после расчётного месяца", done: !!bill },
    { key: "paidpost", title: bill && paid >= bill.amount_minor ? "Оплата поступила" : "Оплата счёта", done: !!bill && paid >= bill.amount_minor, note: due ? `оплатить до ${d(due)}` : undefined },
  ];
}
/** where the installer goes: the house of the subscription (the name of the address list) and the flat of a ЖК */
function visitAddress(p: any, w: any, apt: any): string | undefined {
  const pl = p?.place?.[0] ?? w?.place ?? apt?.relatedPlace;
  const name = (pl?.id ? repo.get("TMF673", "/geographicAddress", pl.id)?.name : undefined) ?? pl?.name, flat = p ? charOf(p, "flat") : undefined;
  return name ? `${name}${flat && !/кв\./.test(name) ? `, кв. ${flat}` : ""}` : undefined;
}
export function orderTracker(orderId: string) {
  const o = repo.get(C.order[0], C.order[1], orderId);
  if (!o) throw new TmfError(404, `Заказ ${orderId} не найден`, "Not Found", "NOT_FOUND");
  const p = linkedProducts(o)[0];
  const w = p ? workOrderOfProduct(p.id) ?? repo.list("TMF697", "/workOrder", (x) => x.workOrderItem?.[0]?.relatedEntity?.some((e: any) => e.id === p.id))[0] : undefined;
  const inst = w ? installerView(installerOfWO(w) ?? "") : undefined;
  const apt = o.productOrderItem?.[0]?.appointment?.id ? repo.get(AP.appointment[0], AP.appointment[1], o.productOrderItem[0].appointment.id) : undefined;
  const activated = !!p?.startDate;
  if (charOf(p, "installationType") === "selfInstall") {
    const price = p?.productOffering?.id ? productPriceOn(p, p.productOffering.id, clock.today())?.amountMinor ?? 0 : 0;
    const prepaidSI = o.billingAccount?.id ? getAccount(o.billingAccount.id)?.payment_type === "prepaid" : false;
    const paid = activated || (o.billingAccount?.id ? balances(o.billingAccount.id).wallet >= price : false);
    // postpaid (кредит): nothing is paid before the connection — the month runs from the connection day, the bill on the next day (10.12)
    const cyc = !prepaidSI && activated && o.billingAccount?.id ? postCycleOf(o.billingAccount.id) : null;
    const billDate = cyc ? addDays(cyc.end, 1) : undefined;
    const payStep = !price ? { key: "paid", title: "Welcome · 1 Мбит/с — без оплаты", done: true, note: "бесплатно и без срока, пока ONT дома" }
      : prepaidSI ? { key: "paid", title: "Оплата первого месяца", done: paid, note: paid ? "аванс за месяц поступил" : `пополните баланс на ${fmt(price)} — тариф включится после оплаты` }
      : { key: "postpaid", title: "Постоплата: оплата после расчётного месяца", done: activated, note: billDate ? `первый счёт ${billDate.split("-").reverse().join(".")}, оплатить до ${dueDateOf(billDate).split("-").reverse().join(".")}` : "расчётный месяц начнётся со дня подключения" };
    // prepaid paid tariff: the 13.12 sequence (QR skips the visit); an old line activated before the gate keeps the short form
    const gatedSI = prepaidSI && price > 0 && (!!charOf(p, "techReadyAt") || !activated);
    const steps = [
      { key: "accepted", title: "Заказ принят", done: true, at: o.orderDate },
      { key: "ont", title: `ONT ${charOf(p, "ontSerial")} найден по QR-коду`, done: true, note: `${charOf(p, "flat") ? `кв. ${charOf(p, "flat")} · установлен застройщиком` : "установлен в доме заранее"}, инсталлятор не нужен` },
      ...(gatedSI ? prepaidSteps(p, firstPaymentOf(o)) : !prepaidSI && price > 0 ? postpaidSteps(p) : [payStep,
        { key: "activated", title: activated ? `Интернет подключён ${charOf(p, "activationDate")}` : "Активация в сети", done: activated, note: (paid || !prepaidSI) && !activated ? "OSS включает порт — несколько секунд" : undefined }]),
      ...(charOf(p, "wifiSsid") ? [{ key: "wifi", title: `Wi-Fi «${charOf(p, "wifiSsid")}»`, done: true, note: charOf(p, "wifiPasswordSet") ? "свой пароль передан на ONT" : "пароль — с наклейки ONT" }] : []),
    ];
    return { id: o.id, state: o.state, account: o.billingAccount?.id, kind: "selfInstall", paymentType: prepaidSI ? "prepaid" : "postpaid", product: p ? { id: p.id, name: p.name, status: p.status } : undefined, ontSerial: charOf(p, "ontSerial"), orderTotalPrice: o.orderTotalPrice, steps };
  }
  const stage = stageOf(w);
  const prepaid = o.billingAccount?.id ? getAccount(o.billingAccount.id)?.payment_type === "prepaid" : false;
  const paidOnce = !!p && !neverPaid(p.id);
  // the first payment = ALL subscriptions of the order (internet + SIM + ТВ+) with the running promotion and the ТВ+ trial —
  // the same server rule as the debit (cycle.monthlyOf); before 13.12 it took the internet alone at the full price (7 999 instead of 9 779)
  const month = o.billingAccount?.id && prepaid ? (paidOnce ? monthlyNeed(o.billingAccount.id) : firstPaymentOf(o)) : 0;
  const swap = rejectedOf(w).at(-1);
  const steps = [
    { key: "accepted", title: "Заказ принят", done: true, at: o.orderDate },
    { key: "assigned", title: inst ? `Инсталлятор назначен: ${inst.name}` : "Назначение инсталлятора", done: !!inst, note: inst ? (swap ? `${swap.description} — система сразу назначила замену` : `наряд ${w.id} · рейтинг ${inst.rating} · ${inst.phone ?? ""}`) : undefined },
    { key: "visit", title: `Визит ${apt ? `${appointmentDate(apt)}, ${slotLabel(apt)}` : charOf(p, "requestedStartDate") ?? ""}`, done: w?.state === "completed", note: w?.state === "completed" ? `монтаж выполнен ${String(w.completionDate ?? "").slice(0, 10)}` : visitNote(w, stage) },
    // prepaid (аванс), 13.12: монтаж → техготовность → счёт → оплата → тариф в OSS → начисления (no commercial profile before the payment);
    // a line activated before the gate existed keeps the 10.12 form
    ...(prepaid && month > 0 && p && (!!charOf(p, "techReadyAt") || !activated) ? prepaidSteps(p, month)
      : !prepaid && p ? postpaidSteps(p)
      : [...(prepaid ? [{ key: "paid", title: "Оплата за интернет", done: paidOnce, note: paidOnce ? "первый месяц оплачен" : `${fmt(month)} за первый месяц` }] : []),
        { key: "activated", title: activated && (!prepaid || paidOnce) ? `Интернет подключён ${charOf(p, "activationDate")}` : "Активация услуги", done: activated && (!prepaid || paidOnce) }]),
  ];
  return { id: o.id, state: o.state, account: o.billingAccount?.id, product: p ? { id: p.id, name: p.name, status: p.status } : undefined,
    address: visitAddress(p, w, apt), orderDay: dateOf(o.orderDate), kind: "technicianVisit", paymentType: prepaid ? "prepaid" : "postpaid", firstMonthMinor: prepaid ? month : undefined, stage, installer: inst ? { id: inst.id, name: inst.name, phone: inst.phone, rating: inst.rating, kind: inst.kind } : undefined,
    workOrder: w ? { id: w.id, state: w.state } : undefined, test: w && stage === "onSite" ? testView(w) : null, appointment: apt ? { id: apt.id, status: apt.status, validFor: apt.validFor } : undefined, orderTotalPrice: o.orderTotalPrice, steps };
}

export const ordersOf = (accountId: string) => repo.listByAccount(C.order[0], C.order[1], accountId).reverse();
