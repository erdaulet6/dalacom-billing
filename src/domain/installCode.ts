/**
 * Подтверждение монтажа абонентом одноразовым SMS-кодом (решение 14.12: вместо рукописной подписи в приложении инсталлятора).
 * Правила DALACOM (из постановки 14.12): код 6 цифр; действует 5 минут; повторная отправка — через 60 секунд; не больше 5 попыток ввода;
 * привязан к наряду (TMF697), заказу (TMF622), лицевому счёту и телефону абонента; после успешного ввода недействителен.
 * Код не показывается инсталлятору, в CRM и в журналах: в базе — только хеш (scrypt с солью); в журнале — факт отправки и подтверждения.
 * Это не код входа в личный кабинет (otp.ts): своя таблица, свои лимиты, своё назначение.
 * Доставка: SMS-шлюз (sms.ts). На демо-стенде (SMS_DEMO=on) текст SMS дополнительно виден ТОЛЬКО в приложении абонента этого лицевого
 * счёта как входящее SMS — держится в памяти сервера до истечения или использования кода, в базу и журнал не пишется.
 * SMS подтверждает выполнение монтажных работ; окончательный результат подключения подтверждает OSS (проверка TMF653 запускается сразу после кода).
 */
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { ACCESS } from "../config.ts";
import { one, run, tx } from "../db.ts";
import { repo, TmfError } from "../engine/repo.ts";
import { bus } from "../engine/events.ts";
import { journal } from "./common.ts";
import { customerView } from "./parties.ts";
import { maskPhone, toE164Kz } from "./phone.ts";
import { smsGateway } from "./sms.ts";
import { installerAct, wfmTech, wfmView } from "./wfmTech.ts";
import { markCustomerSms, ownMissingForCode, startServiceTest } from "./workorders.ts";

const num = (k: string, d: number) => { const v = Number(process.env[k]); return process.env[k] && Number.isFinite(v) && v >= 0 ? v : d; };
export const INSTALL_CODE = { ttlSec: () => num("INSTALL_CODE_TTL_SEC", 300), resendSec: () => num("INSTALL_CODE_RESEND_SEC", 60), maxTries: () => num("INSTALL_CODE_MAX_TRIES", 5) };
const hash = (code: string, salt: string) => scryptSync(code, salt, 32).toString("hex");
const iso = (ms: number) => new Date(ms).toISOString();

/** демо: входящее SMS для приложения абонента (только память процесса; не база, не журнал) */
const demoInbox = new Map<string, { id: string; text: string; at: string; expires: number }>();
export function demoInstallSms(accountId: string) {
  const m = demoInbox.get(accountId);
  if (!m || m.expires < Date.now() || !ACCESS.smsDemo) { if (m) demoInbox.delete(accountId); return null; }
  return { id: m.id, from: "DALACOM", text: m.text, at: m.at };
}
const ping = (accountId: string | null) => bus.emit("event", { api: "TMF681", eventType: "CommunicationMessageStateChangeEvent", eventTime: new Date().toISOString(), event: { message: { id: `install-code:${accountId ?? ""}` } } });

/** наряд, его заказ, лицевой счёт и телефон абонента — из зеркала TMF697 в биллинге */
function jobOf(woId: string) {
  const w: any = repo.get("TMF697", "/workOrder", woId);
  if (!w) throw new TmfError(404, `Наряд ${woId} не найден`, "Not Found", "NOT_FOUND");
  const cust = customerView((w.relatedParty ?? []).find((p: any) => p.role === "Customer")?.id ?? "");
  const phone = (cust?.phone ? toE164Kz(cust.phone) : null) ?? "";
  if (!phone) throw new TmfError(422, "У абонента нет телефона для SMS — подтверждение монтажа невозможно, сообщите оператору", "Unprocessable Entity", "NO_PHONE");
  return { w, phone, account: w.billingAccount?.id ?? null, order: w.order?.[0]?.id ?? null };
}
/** WFM техучёта: что ещё не собрано (кроме самого SMS и проверки OSS) */
async function readyForCode(woId: string, installerId: string) {
  // own WFM (WFM_MODE=own): the checklist of the billing work order, same rule — everything collected but the SMS
  if (!wfmTech()) {
    const o = ownMissingForCode(woId, installerId);
    if (o.missing.length) throw new TmfError(409, `Сначала соберите: ${o.missing.map((m) => m.toLowerCase()).join(", ")}`, "Conflict", "CHECKLIST_INCOMPLETE");
    return { characteristic: o.confirmed ? { customer_sms: true } : {} } as any;
  }
  const v = await wfmView(woId);
  if (v?.assignment?.installer_id !== installerId) throw new TmfError(409, `Наряд ${woId} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
  const req: Array<{ key: string; label: string; done: boolean }> = v?.required ?? [];
  if (!req.some((r) => r.key === "customer_sms")) throw new TmfError(409, "Для этой работы подтверждение SMS не нужно", "Conflict", "NO_SMS_STEP");
  const miss = req.filter((r) => !r.done && r.key !== "customer_sms" && r.key !== "service_ok");
  if (miss.length) throw new TmfError(409, `Сначала соберите: ${miss.map((m) => m.label.toLowerCase()).join(", ")}`, "Conflict", "CHECKLIST_INCOMPLETE");
  return v;
}

/** «Отправить SMS-код»: ответ инсталлятору — только маска телефона и таймеры, без кода */
export async function sendInstallCode(installerId: string, woId: string) {
  const v = await readyForCode(woId, installerId);
  if (v?.characteristic?.customer_sms) throw new TmfError(409, "Монтаж уже подтверждён абонентом", "Conflict", "ALREADY_CONFIRMED");
  const j = jobOf(woId);
  const now = Date.now();
  const last = one<any>("SELECT created FROM install_code WHERE work_order=? ORDER BY created DESC LIMIT 1", woId);
  const wait = last ? INSTALL_CODE.resendSec() * 1000 - (now - Date.parse(last.created)) : 0;
  if (wait > 0) throw new TmfError(429, `Код уже отправлен. Повторная отправка через ${Math.ceil(wait / 1000)} с`, "Too Many Requests", "CODE_TOO_OFTEN", { resendInSec: Math.ceil(wait / 1000) });
  const id = `IC-${randomBytes(8).toString("base64url")}`, code = String(randomInt(100000, 1000000)), salt = randomBytes(16).toString("hex");
  const text = `DALACOM: код подтверждения монтажных работ — ${code}. Сообщите код инсталлятору после завершения установки оборудования.`;
  tx(() => {
    // прежний неиспользованный код этого наряда больше не действует: верен только последний
    run("UPDATE install_code SET expires=? WHERE work_order=? AND used IS NULL AND expires>?", iso(now), woId, iso(now));
    run("INSERT INTO install_code (id, work_order, order_id, account_id, installer_id, phone, code_hash, salt, created, expires) VALUES (?,?,?,?,?,?,?,?,?,?)",
      id, woId, j.order, j.account, installerId, j.phone, hash(code, salt), salt, iso(now), iso(now + INSTALL_CODE.ttlSec() * 1000));
    smsGateway().send(j.phone, text);
    journal(j.account, "NOTIFICATION", `SMS-код подтверждения монтажа по наряду ${woId} отправлен абоненту на ${maskPhone(j.phone)} (TMF681)`, { refType: "WorkOrder", refId: woId });
  });
  if (ACCESS.smsDemo && j.account) demoInbox.set(j.account, { id, text, at: iso(now), expires: now + INSTALL_CODE.ttlSec() * 1000 });
  ping(j.account);
  return { sent: true, phone: maskPhone(j.phone), expiresInSec: INSTALL_CODE.ttlSec(), resendInSec: INSTALL_CODE.resendSec(), demo: ACCESS.smsDemo ? "SMS показано в приложении абонента (демо)" : undefined };
}

/** «Подтвердить монтаж»: код верный → факт в WFM (без кода) → OSS сразу запускает проверку интернета (TMF653) */
export async function verifyInstallCode(installerId: string, woId: string, codeIn: string) {
  const code = String(codeIn ?? "").replace(/\D/g, "");
  const o = one<any>("SELECT * FROM install_code WHERE work_order=? ORDER BY created DESC LIMIT 1", woId);
  if (!o) throw new TmfError(404, "Код не отправлялся — нажмите «Отправить SMS-код»", "Not Found", "CODE_NOT_SENT");
  if (o.installer_id !== installerId) throw new TmfError(409, `Наряд ${woId} назначен другому инсталлятору`, "Conflict", "NOT_YOUR_JOB");
  if (o.used) throw new TmfError(410, "Код уже использован", "Gone", "CODE_USED");
  if (Date.parse(o.expires) < Date.now()) throw new TmfError(410, "Срок кода истёк (5 минут) — отправьте новый", "Gone", "CODE_EXPIRED");
  if (o.tries >= INSTALL_CODE.maxTries()) throw new TmfError(429, "Слишком много попыток — отправьте новый код", "Too Many Requests", "CODE_LOCKED");
  run("UPDATE install_code SET tries = tries + 1 WHERE id=?", o.id);
  const ok = code.length === 6 && timingSafeEqual(Buffer.from(hash(code, o.salt), "hex"), Buffer.from(o.code_hash, "hex"));
  if (!ok) {
    const left = INSTALL_CODE.maxTries() - o.tries - 1;
    throw new TmfError(422, left > 0 ? `Неверный код. Осталось попыток: ${left}` : "Неверный код. Попытки закончились — отправьте новый код", "Unprocessable Entity", "CODE_WRONG", { triesLeft: Math.max(0, left) });
  }
  const at = iso(Date.now());
  tx(() => {
    run("UPDATE install_code SET used=?, confirmed_by=? WHERE id=? AND used IS NULL", at, installerId, o.id);
    journal(o.account_id, "CUSTOMER_CONFIRM", `Абонент подтвердил выполнение монтажа SMS-кодом · наряд ${woId}${o.order_id ? ` · заказ ${o.order_id}` : ""} · инсталлятор ${installerId}`, { refType: "WorkOrder", refId: woId });
  });
  if (o.account_id) demoInbox.delete(o.account_id);
  let test: any = null;
  if (!wfmTech()) {
    // own WFM: the system marks the point, then the service test starts by itself (no «Монтаж готов» button)
    await tx(() => markCustomerSms(woId, installerId));
    try { test = await tx(() => startServiceTest(woId, installerId)); } catch (e: any) { test = { ok: false, message: e?.message ?? String(e) }; }
  } else {
    await installerAct(installerId, woId, { action: "customer_confirmed", value: o.id });
    // SMS подтверждает монтаж; подключение подтверждает OSS — проверка интернета запускается автоматически
    try { test = await installerAct(installerId, woId, { action: "install_ready" }); } catch (e: any) { test = { ok: false, message: e?.message ?? String(e) }; }
  }
  ping(o.account_id);
  return { confirmed: true, at, test };
}
