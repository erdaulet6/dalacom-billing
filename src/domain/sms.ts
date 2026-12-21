/**
 * SMS-шлюз — отдельный адаптер (открытый вопрос №18: провайдер не выбран).
 *  - demo: SMS не уходит наружу; текст пишется в журнал, а в демо-среде (SMS_DEMO=on) код показывается в приложении.
 *  - http: адаптер реального провайдера — POST SMS_PROVIDER_URL с токеном SMS_PROVIDER_TOKEN. Формат запроса провайдера
 *    уточняется после выбора провайдера и договора с ним; до этого адаптер не включается (SMS_PROVIDER=demo).
 * В продакшене (NODE_ENV=production) демо-адаптер не используется: без настроенного провайдера коды не отправляются.
 */
import { afterCommit } from "../db.ts";
import { journal } from "./common.ts";
import { maskPhone } from "./phone.ts";

export interface SmsGateway { name: string; external: boolean; send(phone: string, text: string): void }

const PRODUCTION = process.env.NODE_ENV === "production";

const demoGateway: SmsGateway = {
  name: "demo", external: false,
  send(phone) { journal(null, "NOTIFICATION", `SMS на ${maskPhone(phone)} (демо-адаптер, наружу не отправлено)`); },
};

const httpGateway = (url: string, token: string): SmsGateway => ({
  name: "http", external: true,
  send(phone, text) {
    journal(null, "NOTIFICATION", `SMS на ${maskPhone(phone)} передано провайдеру`);
    // отправка — после фиксации транзакции: откат не должен оставлять отправленный код без записи
    afterCommit(() => {
      fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ to: phone, text }) })
        .then((r) => { if (!r.ok) console.error(`SMS-провайдер ответил ${r.status}`); })
        .catch((e) => console.error("SMS-провайдер недоступен:", (e as Error).message));
    });
  },
});

export function smsGateway(): SmsGateway {
  const kind = process.env.SMS_PROVIDER ?? "demo";
  if (kind === "http" && process.env.SMS_PROVIDER_URL && process.env.SMS_PROVIDER_TOKEN) return httpGateway(process.env.SMS_PROVIDER_URL, process.env.SMS_PROVIDER_TOKEN);
  // SMS_DEMO=on (as in config.ts) keeps the demo adapter even with NODE_ENV=production — a public demo stand (Plesk sets production)
  if (PRODUCTION && process.env.SMS_DEMO !== "on") return { name: "none", external: false, send() { throw new Error("SMS-провайдер не настроен (SMS_PROVIDER=http, SMS_PROVIDER_URL, SMS_PROVIDER_TOKEN)"); } };
  return demoGateway;
}
