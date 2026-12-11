/**
 * Installer availability (TMF669 PartyRole characteristic "availability"): on shift, day off, business trip, sick leave, vacation.
 * The office sets it in the console, the installer in his app — the same field. One rule everywhere (worksOn):
 * only "on shift" works; someone away is back on the day "availableFrom". Nobody at work → no visit windows at all.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const APT = "/tmf-api/appointment/v4";
const place = { id: "ADDR-MNS-019", role: "installationAddress", "@referredType": "GeographicAddress" };
const windows = async () => ((await s.post(`${APT}/searchTimeSlot`, { relatedPlace: place, requestedTimeSlot: [{ validFor: { startDateTime: "2027-01-12T00:00:00+05:00", endDateTime: "2027-01-20T23:59:00+05:00" } }] })).body.availableTimeSlot ?? []) as any[];
const installers = async () => ((await s.get("/dalacom/v1/installers")).body.installers as any[]).filter((i) => i.status === "active");

test("статус инсталлятора: неизвестное значение и прошедшая дата выхода отклоняются", async () => {
  const [i] = await installers();
  assert.equal((await s.post(`/dalacom/v1/installers/${i.id}/availability`, { availability: "party" })).status, 422);
  assert.equal((await s.post(`/dalacom/v1/installers/${i.id}/availability`, { availability: "sickLeave", availableFrom: "2027-01-01" })).status, 422);
});

test("все не на смене → окон визита нет; вернулся с даты выхода → окна снова есть с этого дня", async () => {
  const list = await installers();
  assert.ok(list.length > 1);
  for (const [k, i] of list.entries()) {
    const r = await s.post(`/dalacom/v1/installers/${i.id}/availability`, k === 0 ? { availability: "sickLeave", availableFrom: "2027-01-15" } : { availability: "vacation" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const after = await installers();
  assert.ok(after.every((i) => !i.worksToday), "никто не работает сегодня");
  assert.equal(after.find((i) => i.id === list[0].id).availabilityBy.endsWith("(офис)"), true);
  const w = await windows();
  assert.ok(w.length > 0, "с 15-го один инсталлятор выходит — окна есть");
  assert.ok(w.every((x) => x.validFor.startDateTime >= "2027-01-15"), `до дня выхода окон нет: ${w[0]?.validFor.startDateTime}`);
  // the booking of a day nobody works is refused
  const r = await s.post(`${APT}/appointment`, { validFor: { startDateTime: "2027-01-13T10:00:00+05:00", endDateTime: "2027-01-13T11:00:00+05:00" }, relatedPlace: place });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  // back on shift → windows from tomorrow again
  for (const i of list) await s.post(`/dalacom/v1/installers/${i.id}/availability`, { availability: "onShift" });
  assert.ok((await windows()).some((x) => x.validFor.startDateTime.startsWith("2027-01-12")));
});
