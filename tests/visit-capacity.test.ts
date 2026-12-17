/**
 * TMF646 visit windows follow the installers' capacity: a window stays open while fewer installers are taken in it
 * (booked visits / open work orders) than are active (TMF669 PartyRole Installer). When every installer is taken the window
 * disappears from searchTimeSlot (the app shows it grey) and booking it is refused — however many installers there are.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TestServer } from "./helpers.ts";

const s = new TestServer();
before(async () => { await s.start(); await s.reset(); await s.setDate("2027-01-11"); });
after(() => s.dispose());

const APT = "/tmf-api/appointment/v4";
const place = { id: "ADDR-MNS-019", role: "installationAddress", "@referredType": "GeographicAddress" };

test("все инсталляторы заняты в это время → окно закрыто в searchTimeSlot и запись на него отклоняется", async () => {
  const roles = (await s.get("/tmf-api/partyRoleManagement/v4/partyRole")).body as any[];
  const active = roles.filter((r) => r.name === "Installer" && (r.status ?? "active") === "active").length;
  assert.ok(active > 1, `нужно больше одного инсталлятора, есть ${active}`);

  const first = (await s.post(`${APT}/searchTimeSlot`, { relatedPlace: place })).body;
  const win = first.availableTimeSlot[0].validFor;
  for (let i = 0; i < active; i++) {
    const r = await s.post(`${APT}/appointment`, { validFor: win, relatedPlace: place });
    assert.equal(r.status, 201, `визит ${i + 1} из ${active}: ${JSON.stringify(r.body)}`);
    const open = ((await s.post(`${APT}/searchTimeSlot`, { relatedPlace: place })).body.availableTimeSlot as any[]).some((x) => x.validFor.startDateTime === win.startDateTime);
    assert.equal(open, i + 1 < active, `после ${i + 1} визитов из ${active} окно ${open ? "открыто" : "закрыто"}`);
  }
  const extra = await s.post(`${APT}/appointment`, { validFor: win, relatedPlace: place });
  assert.equal(extra.status, 409, JSON.stringify(extra.body));
  // соседнее окно не задето
  const next = first.availableTimeSlot.find((x: any) => x.validFor.startDateTime !== win.startDateTime).validFor.startDateTime;
  assert.ok(((await s.post(`${APT}/searchTimeSlot`, { relatedPlace: place })).body.availableTimeSlot as any[]).some((x) => x.validFor.startDateTime === next));
});
