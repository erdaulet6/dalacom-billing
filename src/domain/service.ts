/** High-level operations used by the internal API, the seed script and the tests. Call inside tx(). */
import { clock } from "../clock.ts";
import { nextCounter } from "../db.ts";
import { repo } from "../engine/repo.ts";
import { money, quantity, toMinor } from "../money.ts";
import { assertNoDebtByIin, connectTariff, createCustomer } from "./accounts.ts";
import { C } from "./common.ts";
import { bucketId } from "./prepaid.ts";

export async function createAccount(inp: { customer: { kind?: string; name: string; iin?: string; phone?: string; email?: string }; paymentType: string; offeringId?: string; startDate?: string; techOrderId?: string }) {
  assertNoDebtByIin(inp.customer.iin);
  const cust = createCustomer(inp.customer);
  const doc = await repo.create(C.account[0], C.account[1], {
    name: inp.customer.name, accountType: inp.paymentType,
    relatedParty: [{ id: cust.id, name: cust.name, role: "customer", "@referredType": cust.kind === "organization" ? "Organization" : "Individual" }],
  });
  let product: any;
  if (inp.offeringId) product = connectTariff(doc.id, inp.offeringId, inp.startDate ?? clock.today(), inp.techOrderId || undefined);
  return { account: repo.get(C.account[0], C.account[1], doc.id), customer: cust, product };
}

export function topup(accountId: string, amount: number, description = "Пополнение баланса (тестовый платёж)") {
  return repo.create(C.topup[0], C.topup[1], {
    amount: quantity(toMinor(amount)), usageType: "monetary", description,
    bucket: { id: bucketId(accountId) }, partyAccount: { id: accountId },
  }, { external: true });
}

export function pay(accountId: string, amount: number, opts: { billId?: string; correlatorId?: string; description?: string } = {}) {
  opts.correlatorId ??= `KASPI-${clock.today().replace(/-/g, "")}-${String(1000 + nextCounter("BANKREF")).padStart(4, "0")}`;
  return repo.create(C.payment[0], C.payment[1], {
    account: { id: accountId }, totalAmount: money(toMinor(amount)), correlatorId: opts.correlatorId,
    paymentMethod: { id: "PM-TEST", name: "Тестовый платёж (режим симуляции)", "@referredType": "PaymentMethod" },
    description: opts.description ?? "Тестовый платёж",
    ...(opts.billId ? { paymentItem: [{ item: { id: opts.billId, "@referredType": "CustomerBill" } }] } : {}),
  }, { external: true });
}
