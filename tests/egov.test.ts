/** eGov QR (проба, src/domain/egov.ts): свой поддельный релей и вымышленный сертификат — наружу тест не ходит. */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TestServer } from "./helpers.ts";

const D = "/dalacom/v1", bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
/** самоподписанный, сделан для теста: CN=ТЕСТОВ ТЕСТ, serialNumber=IIN000000001234, до 2046 года */
const CERT = "MIIB4DCCAYWgAwIBAgIURqPYXvRsoxWOOMhwXI4uRCf4FHcwCgYIKoZIzj0EAwIwXjELMAkGA1UEBhMCS1oxHjAcBgNVBAMMFdCi0JXQodCi0J7QkiDQotCV0KHQojEVMBMGA1UEBAwM0KLQldCh0KLQntCSMRgwFgYDVQQFEw9JSU4wMDAwMDAwMDEyMzQwHhcNMjYxMjI0MTQxMTI5WhcNNDYxMjE5MTQxMTI5WjBeMQswCQYDVQQGEwJLWjEeMBwGA1UEAwwV0KLQldCh0KLQntCSINCi0JXQodCiMRUwEwYDVQQEDAzQotCV0KHQotCe0JIxGDAWBgNVBAUTD0lJTjAwMDAwMDAwMTIzNDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABDJXqXQDmWEsRJsOAzZz2FKT4tYQZc4QAmT/nVIxBR7bRPqhADd3SPa/DEphbvCOdu69WFvO2XO7G9mcwhksbjajITAfMB0GA1UdDgQWBBT+CRvF3SiB6kLoDRIY+EG8X7mn2jAKBggqhkjOPQQDAgNJADBGAiEApncSx5N2n6Ln/VFtM5wVsPmjo+aBTTK2lZzB+M8LglgCIQChXS4Xfktr2v43wi75g1MgctbmBpEqzaYf/saV8/2pQQ==";
const IIN = "000000001234";
let relay: Server, s: TestServer, plain: TestServer, sent: any, answer: any;
const signed = (xml: string, cert = CERT) => xml.replace("</identity>", `<ds:Signature><ds:SignatureValue>AA==</ds:SignatureValue><ds:X509Certificate>${cert}</ds:X509Certificate></ds:Signature></identity>`);
const done = (xml: string) => ({ status: "completed", signedDocuments: [{ documentXml: xml }] });

async function token(on: TestServer, phone: string) {
  const o = (await on.post(`${D}/app/otp`, { phone })).body;
  return (await on.post(`${D}/app/otp/verify`, { id: o.id, code: String(o.demoSms).match(/\d{4}/)![0] })).body.token as string;
}
const start = async (t: string) => { const r = await s.post(`${D}/app/identity/egov`, {}, bearer(t)); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const status = (t: string, id: string) => s.get(`${D}/app/identity/egov/${id}`, bearer(t));

before(async () => {
  relay = createServer((q, a) => {
    let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
      a.setHeader("content-type", "application/json");
      if (q.method === "POST") { sent = JSON.parse(b); a.statusCode = 201; a.end(JSON.stringify({ session_id: "test-session-1", qr_content: "mobileSign:https://relay.test/x", deeplink: answer?.deeplink ?? "https://m.egov.kz/mobileSign?link=x", expires_at: new Date(Date.now() + 300_000).toISOString() })); }
      else a.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((r) => relay.listen(0, "127.0.0.1", () => r()));
  s = new TestServer({ EGOV_PROVIDER: "kazeds", EGOV_TEST_PHONES: "8 705 700 10 01, +77057001002,+7 705 700 10 03", EGOV_RELAY_URL: `http://127.0.0.1:${(relay.address() as AddressInfo).port}` });
  plain = new TestServer({ EGOV_PROVIDER: "" });
  await Promise.all([s.start(), plain.start()]);
});
after(async () => { await Promise.all([s?.dispose(), plain?.dispose()]); relay?.close(); });

test("eGov: QR → ожидание → имя и 4 цифры ИИН; подпись помечена как непроверенная, ответ читается один раз", async () => {
  const t = await token(s, "+7 705 700 10 01"), a = await start(t);
  assert.match(a.qr, /^mobileSign:/); assert.match(a.deeplink, /^https:\/\/m\.egov\.kz\//); assert.ok(a.expiresInSec > 200);
  const xml = sent.documentsToSign[0].documentXml as string;
  assert.equal(sent.organisation.nameRu, "DALACOM");
  assert.doesNotMatch(JSON.stringify(sent), /705|700\s?10/, "телефон абонента в сервис не уходит");
  answer = { status: "scanned" }; assert.equal((await status(t, a.id)).body.status, "scanned");
  answer = done(signed(xml));
  const r = await status(t, a.id);
  assert.deepEqual(r.body, { status: "completed", result: { name: "ТЕСТОВ ТЕСТ", iinMasked: "•••• 1234", signatureVerified: false } });
  assert.equal((await status(t, a.id)).status, 404, "второй раз ответ не отдаётся");
  assert.ok(!s.log.includes(IIN) && !s.log.includes("ТЕСТОВ"), "ИИН и имя не попадают в журнал сервера");
});

test("eGov: чужой запрос, подменённый nonce, нет ИИН, отказ", async () => {
  const t = await token(s, "+7 705 700 10 02"), other = await token(s, "+7 705 700 10 03");
  let a = await start(t);
  answer = done(signed(sent.documentsToSign[0].documentXml));
  assert.equal((await status(other, a.id)).status, 404, "чужой запрос не виден");
  answer = done(signed(`<identity><nonce>${"0".repeat(32)}</nonce></identity>`));
  assert.equal((await status(t, a.id)).body.code, "EGOV_BAD_ANSWER");
  a = await start(t); answer = done(sent.documentsToSign[0].documentXml);
  assert.equal((await status(t, a.id)).body.code, "EGOV_BAD_ANSWER", "без подписи не принимается");
  a = await start(t); answer = done(signed(sent.documentsToSign[0].documentXml, "AAAA"));
  assert.equal((await status(t, a.id)).body.code, "EGOV_BAD_ANSWER");
  a = await start(t); answer = { status: "rejected" };
  assert.equal((await status(t, a.id)).body.status, "rejected");
  answer = { deeplink: "https://evil.test/" };
  assert.equal((await s.post(`${D}/app/identity/egov`, {}, bearer(t))).status, 502, "ссылка не на m.egov.kz не отдаётся");
});

test("eGov: на сайте проба видна только указанным номерам", async () => {
  const mine = await token(s, "+7 705 700 10 01"), stranger = await token(s, "+7 705 700 10 09");
  assert.equal((await s.get(`${D}/app/identity`, bearer(mine))).body.egov, true);
  assert.equal((await s.get(`${D}/app/identity`, bearer(stranger))).body.egov, false);
  assert.equal((await s.post(`${D}/app/identity/egov`, {}, bearer(stranger))).status, 404);
});

test("eGov: без входа нельзя; по умолчанию выключено", async () => {
  assert.equal((await s.post(`${D}/app/identity/egov`, {})).status, 401);
  const t = await token(plain, "+7 705 700 10 04");
  assert.equal((await plain.get(`${D}/app/identity`, bearer(t))).body.egov, false);
  assert.equal((await plain.post(`${D}/app/identity/egov`, {}, bearer(t))).status, 404);
});
