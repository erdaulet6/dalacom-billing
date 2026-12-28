/** Reading an unchanged job from the tech WFM again writes nothing: the poll runs every second (event log growth, 25.12.2026). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
after(() => s.dispose());

test("наряд без изменений читается повторно без новых событий; новая причина — одно событие", async () => {
  await s.start(); await s.reset();
  const o = await s.appOrder("Айгуль Сатпаева", "+7 701 900 00 07", "PO-DAL100", "ADDR-MNS-029");
  await s.stop();
  process.env.DB_FILE = s.db;
  const { one, all, tx } = await import("../src/db.ts") as any;
  const { mirror } = await import("../src/domain/wfmTech.ts");
  const { repo } = await import("../src/engine/repo.ts");
  const { C } = await import("../src/domain/common.ts") as any;
  const product = repo.list(C.product[0], C.product[1], (p: any) => p.billingAccount?.id === o.billingAccount.id)[0];
  assert.ok(product);
  const v = { id: "WO-9001", state: "pending", state_reason: "Ждём выдачи ONT", spec: { id: "SPEC", name: "Подключение" }, characteristic: {}, required: [], work: { id: "W-1" } };
  const read = (x: any) => tx(() => mirror(x, { productId: product.id }));
  const events = () => one("SELECT COUNT(*) n FROM event_log WHERE resource_id='WO-9001'").n;
  await read(v); const n = events(); assert.ok(n > 0);
  for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 5)); await read(v); }
  assert.equal(events(), n, "повторное чтение не пишет событий");
  await read({ ...v, state_reason: "Инсталлятор заболел" });
  assert.equal(events(), n + 1);
  assert.equal(all("SELECT body FROM event_log WHERE resource_id='WO-9001' ORDER BY rowid DESC LIMIT 1").length, 1);
});
