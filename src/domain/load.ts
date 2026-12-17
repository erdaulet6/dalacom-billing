/**
 * Demo load: N fictional postpaid subscribers (activated on the 1st of the previous month) to show a mass
 * billing run with progress — one transaction per account. Created in batches; projections without events
 * (a bulk import), so the event log stays readable.
 */
import { clock, periodStart, prevPeriod, periodOf } from "../clock.ts";
import { run, tx, one } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { accountDoc, createCustomer, getAccount, insertAccount, newAccountId, productDoc } from "./accounts.ts";
import { C, journal } from "./common.ts";
import { seqId } from "../db.ts";

const FIRST = ["Айдар", "Алия", "Нурлан", "Динара", "Ержан", "Сауле", "Бахыт", "Камила", "Руслан", "Жанна", "Марат", "Айжан", "Берик", "Асем", "Данияр", "Гаухар"];
const LAST = ["Касымов", "Ахметова", "Бекова", "Жумабаев", "Сериков", "Нурланова", "Оспанов", "Абдрахманова", "Каримов", "Тулегенова", "Исаев", "Муканова"];
const OFFERS = ["PO-DAL100-NONE", "PO-DAL200-12M", "PO-DAL500-24M", "PO-DAL100-36M", "PO-DAL200-NONE"];

export async function generateLoad(count: number) {
  if (!(count >= 1 && count <= 20000)) throw new TmfError(400, "count: 1..20000", "Bad Request", "INVALID_COUNT");
  const start = periodStart(prevPeriod(periodOf(clock.today())));
  const before = Number(one<any>("SELECT COUNT(*) n FROM account")!.n);
  for (let done = 0; done < count; ) {
    const batch = Math.min(250, count - done);
    await tx(() => {
      for (let i = 0; i < batch; i++) {
        const n = before + done + i;
        const name = `${FIRST[n % FIRST.length]} ${LAST[Math.floor(n / FIRST.length) % LAST.length]}${n % 2 ? "" : ""} (нагрузка)`;
        const cust = createCustomer({ name, phone: `+7 700 ${String(100 + (n % 900)).padStart(3, "0")} ${String(n % 100).padStart(2, "0")} ${String((n * 7) % 100).padStart(2, "0")}` }, { silent: true });
        const id = newAccountId();
        run("INSERT INTO account (id, customer_id, payment_type, state, access_state, created) VALUES (?,?,?,?,?,?)", id, cust.id, "postpaid", "active", "active", clock.nowIso());
        repo.upsert(C.account[0], C.account[1], accountDoc(getAccount(id)!), { silent: true });
        const p = productDoc({ id: seqId("PRD"), offeringId: OFFERS[n % OFFERS.length], accountId: id, requestedDate: start, startDate: start, status: "active" });
        repo.upsert(C.product[0], C.product[1], p, { silent: true });
      }
    });
    done += batch;
  }
  void insertAccount;
  await tx(() => journal(null, "ACCOUNT_OPENED", `Нагрузочные данные: добавлено ${count} постоплатных лицевых счетов (активация ${start}) для демонстрации массового расчётного цикла`));
  return { added: count, total: before + count, activation: start };
}
