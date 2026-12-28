/** An outage reaches a person who is only connecting: at the chosen house before the order, and by a message while the order is on the way (25.12.2026). */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { TestServer } from "./helpers.ts";

let problems: any[] = [], down = false, stub: Server, s: TestServer;
const HOUSE = "ADDR-MNS-029", OTHER = "ADDR-MNS-030";
const sp = (id: string, places: string[], eta?: string) => ({ id, status: "inProgress", creationDate: new Date().toISOString(),
  affectedLocation: places.map((x) => ({ id: x, name: x })), affectedService: [], characteristic: eta ? [{ name: "estimatedRestoration", value: eta }] : [] });
before(async () => {
  stub = createServer((req, rsp) => {
    const ok = req.url?.startsWith("/tmf-api/serviceProblemManagement/v5/serviceProblem?status=") && !down;
    rsp.writeHead(ok ? 200 : 503, { "content-type": "application/json" }); rsp.end(JSON.stringify(ok ? problems : {}));
  });
  await new Promise<void>((r) => stub.listen(0, () => r()));
  s = new TestServer({ OSS_MODE: "tech", TECH_URL: `http://127.0.0.1:${(stub.address() as any).port}`, WFM_MODE: "own", OUTAGE_POLL_MS: "80", TECH_POLL_MS: "60000" });
  await s.start(); await s.reset();
});
after(async () => { await s.dispose(); stub.close(); });

const at = async (id: string) => (await fetch(`${s.base}/dalacom/v1/app/addresses/${id}/outage`)).json() as any;   // no sign-in: the house is only being chosen
const until = async (what: string, fn: () => Promise<boolean>) => { for (let i = 0; i < 75; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 80)); } assert.fail(what); };
const news = async (acc: string) => (await s.get(`/dalacom/v1/app/accounts/${acc}`)).body.messages.filter((m: any) => ["outage", "outage_over"].includes(m.characteristic.find((c: any) => c.name === "notificationKind")?.value)).reverse();
const banner = async (acc: string) => (await s.get(`/dalacom/v1/app/accounts/${acc}/outage`)).body;
let acc = "", far = "";

test("авария видна у выбранного дома ещё до заявки, у соседней ветки — нет", async () => {
  assert.equal((await at(HOUSE)).active, false);
  problems = [sp("SP-0101", [HOUSE])];
  await until("нет аварии у дома", async () => (await at(HOUSE)).active);
  const o = await at(HOUSE);
  assert.match(o.text, /Заявку можно оформить/);
  assert.equal((await at(OTHER)).active, false);
});

test("заявка во время аварии: абонент получает одно сообщение, что подключение может задержаться; сосед — ничего", async () => {
  acc = (await s.appOrder("Айгуль Сатпаева", "+7 701 900 00 07", "PO-DAL100", HOUSE)).billingAccount.id;
  far = (await s.appOrder("Берик Сериков", "+7 701 900 00 08", "PO-DAL100", OTHER, 1)).billingAccount.id;
  await until("нет сообщения", async () => (await news(acc)).length > 0);
  await new Promise((r) => setTimeout(r, 400));
  const n = await news(acc);
  assert.equal(n.length, 1, "повторный опрос не шлёт сообщение снова");
  assert.match(n[0].content, /Ваша заявка в силе/);
  const b = await banner(acc);
  assert.equal(b.active, true); assert.equal(b.connecting, true); assert.equal(b.since, problems[0].creationDate, "начало аварии — из техучёта, а не из часов биллинга"); assert.match(b.text, /заявка в силе/i);
  assert.equal((await news(far)).length, 0); assert.equal((await banner(far)).active, false);
});

test("подтверждённое время восстановления — новое сообщение; связь вернулась — «устранена», баннер уходит", async () => {
  problems = [sp("SP-0101", [HOUSE], "2026-12-25T13:00:00.000Z")];
  await until("нет сообщения со временем", async () => (await news(acc)).length === 2);
  assert.match((await news(acc))[1].content, /Ориентировочное время восстановления — .*18:00/);
  assert.equal((await banner(acc)).eta, "2026-12-25T13:00:00.000Z");
  down = true; problems = [];
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await news(acc)).length, 2, "техучёт не отвечает — «восстановлено» не выдумываем");
  down = false;
  await until("нет сообщения о восстановлении", async () => (await news(acc)).length === 3);
  assert.match((await news(acc))[2].content, /устранена/);
  assert.equal((await banner(acc)).active, false); assert.equal((await at(HOUSE)).active, false);
});

test("та же авария открыта повторно — абонент узнаёт снова", async () => {
  problems = [sp("SP-0101", [HOUSE])];
  await until("нет повторного сообщения", async () => (await news(acc)).length === 4);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await news(acc)).length, 4); assert.equal((await banner(acc)).active, true);
});
