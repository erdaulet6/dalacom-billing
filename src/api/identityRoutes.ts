/**
 * Учётная запись абонента (TMF720 DigitalIdentity по форме ресурса) — маршруты приложения и консоли.
 * Решение руководства 13.12.2026 (правила DALACOM, не требования TM Forum): один подтверждённый номер — один кабинет — несколько счетов;
 * второй фактор на новом устройстве у номера с подключениями; смена номера с подтверждением старого и нового; восстановление
 * без старого номера — только после проверки документа в офисе (eGov — после интеграции); перевыпущенный номер — проверка.
 */
import type { Request, Response, Router } from "express";
import { actor } from "../actor.ts";
import { all, run, tx } from "../db.ts";
import { TmfError } from "../engine/repo.ts";
import { type AppSession, endSessionById, openAppSession, sessionsOf } from "../appAuth.ts";
import { consumeOtp, otpRow, sendOtp, verifyOtp } from "../domain/otp.ts";
import { maskPhone, mustLoginPhone, nationalOf } from "../domain/phone.ts";
import { smsGateway } from "../domain/sms.ts";
import { egovOn, egovStatus, startEgov } from "../domain/egov.ts";
import { journal } from "../domain/common.ts";
import {
  accountsOfIdentity, changeLoginPhone, checkKnowledge, decideReview, deviceTrusted, endSessions, ensureIdentity, history, identityById,
  identityByPhone, identityReport, identityView, issueDevice, migrateIdentities, openReview, reviewList, setStatus, stepUpMethods, type Identity,
} from "../domain/identity.ts";
import { assertionOptions, registerPasskey, registrationOptions, revokePasskey, rpOf, verifyAssertion } from "../domain/passkey.ts";
import { partyDoc, partyName } from "../domain/parties.ts";

type H = (fn: (req: Request, res: Response) => any) => any;
const clientOf = (req: Request) => String(req.ip ?? req.socket?.remoteAddress ?? "").slice(0, 64) || undefined;
const deviceName = (req: Request) => String(req.body?.deviceName ?? req.header("user-agent") ?? "").slice(0, 80) || undefined;
/** второй фактор на новом устройстве (решение 13.12; IDENTITY_STEP_UP=off выключает — только для отладки) */
export const stepUpOn = () => (process.env.IDENTITY_STEP_UP ?? "on") !== "off";
const ctxOf = (o: { context: string | null } | undefined) => { try { return JSON.parse(o?.context ?? "{}") ?? {}; } catch { return {}; } };
const setCtx = (id: string, ctx: any) => run("UPDATE otp_code SET context=? WHERE id=?", JSON.stringify(ctx), id);
const STEP_TRIES = 3;

function mustActive(di: Identity | undefined) {
  if (!di) throw new TmfError(404, "Учётная запись не найдена", "Not Found", "NOT_FOUND");
  if (di.status !== "active") throw new TmfError(403, di.status === "locked" ? "Вход заблокирован — обратитесь в офис DALACOM с удостоверением личности" : "Учётная запись приостановлена — обратитесь в офис DALACOM", "Forbidden", "IDENTITY_INACTIVE");
  return di;
}

/** after the SMS code: the identity of this number and whether the device needs a second factor. Returns a session token or a step-up */
export function signInByOtp(req: Request, otpId: string, code: string) {
  const out = verifyOtp(otpId, code);
  const o = otpRow(out.id)!;
  if (o.purpose !== "login") return { ...out };
  const di = mustActive(ensureIdentity(o.phone));
  const ctx = ctxOf(o);
  const need = stepUpOn() && accountsOfIdentity(di.id).size > 0 && !deviceTrusted(di.id, req.body?.device) && ctx.stepUp !== "passed";
  if (need) {
    setCtx(o.id, { ...ctx, identityId: di.id, stepUp: "required", fails: ctx.fails ?? 0 });
    return { ...out, stepUp: { methods: stepUpMethods(di), text: "Это устройство входит впервые. Подтвердите, что кабинет ваш: номер лицевого счёта, последние 4 цифры ИИН или ключ доступа (Face ID / Touch ID)." } };
  }
  setCtx(o.id, { ...ctx, identityId: di.id, stepUp: "passed" });
  return { ...out, identity: { id: di.id }, token: openAppSession("phone", nationalOf(o.phone), di.id, deviceName(req)) };
}

export function identityRoutes(r: Router, h: H, appSessionOf: (req: Request) => AppSession | undefined) {
  const mine = (req: Request) => {
    const s = appSessionOf(req);
    if (!s || s.kind !== "phone" || !s.identityId) throw new TmfError(401, "Войдите по номеру телефона", "Unauthorized", "AUTH_REQUIRED");
    return { s, di: mustActive(identityById(s.identityId)) };
  };

  /* ── second factor for a new device ── */
  const stepOtp = (id: unknown) => {
    const o = otpRow(String(id ?? ""));
    const ctx = ctxOf(o);
    if (!o || !o.verified || o.used || Date.parse(o.expires) < Date.now() || ctx.stepUp !== "required") throw new TmfError(410, "Код устарел — войдите заново", "Gone", "OTP_EXPIRED");
    return { o, ctx, di: mustActive(identityById(ctx.identityId)) };
  };
  r.post("/app/otp/step-up/options", h((req) => { const { o, di } = stepOtp(req.body?.id); return assertionOptions(di.id, rpOf(req), o.id); }));
  r.post("/app/otp/step-up", h((req) => tx(() => {
    const { o, ctx, di } = stepOtp(req.body?.id);
    const method = String(req.body?.method ?? "");
    let ok = false;
    if (method === "passkey") ok = !!verifyAssertion(req.body?.assertion, rpOf(req), { identityId: di.id, otpId: o.id });
    else if (stepUpMethods(di).includes(method)) ok = checkKnowledge(di, method, req.body?.value);
    if (!ok) {
      const fails = (ctx.fails ?? 0) + 1;
      setCtx(o.id, { ...ctx, fails });
      if (fails >= STEP_TRIES) { run("UPDATE otp_code SET used=? WHERE id=?", new Date().toISOString(), o.id); history(di.id, "step_up_failed", null, null, `${fails} неверные попытки второго фактора`, "app"); }
      throw new TmfError(422, fails >= STEP_TRIES ? "Слишком много попыток. Если номер раньше принадлежал другому человеку — выберите «Это мой новый номер»." : `Не совпало. Осталось попыток: ${STEP_TRIES - fails}`, "Unprocessable Entity", "STEP_UP_FAILED");
    }
    setCtx(o.id, { ...ctx, stepUp: "passed" });
    history(di.id, "device_trusted", null, deviceName(req) ?? null, `второй фактор: ${method === "passkey" ? "ключ доступа" : method === "account" ? "номер лицевого счёта" : "4 цифры ИИН"}`, "app");
    return { id: o.id, verified: true, identity: { id: di.id }, device: issueDevice(di.id, deviceName(req)), token: openAppSession("phone", nationalOf(o.phone), di.id, deviceName(req)) };
  })));

  /* ── quick sign-in with a passkey (Face ID / Touch ID / PIN of the device; biometrics never leave the device) ── */
  r.post("/app/passkey/login-options", h((req) => assertionOptions(null, rpOf(req))));
  r.post("/app/passkey/login", h((req) => tx(() => {
    const { identityId } = verifyAssertion(req.body?.assertion, rpOf(req));
    const di = mustActive(identityById(identityId));
    history(di.id, "login_passkey", null, null, deviceName(req) ?? "ключ доступа", "app");
    return { identity: { id: di.id }, phone: di.login_phone, token: openAppSession("phone", nationalOf(di.login_phone), di.id, deviceName(req)) };
  })));

  /* ── the number belonged to someone else (recycled by the operator) ── */
  r.post("/app/identity/recycled", h((req) => tx(() => {
    const { o, di } = stepOtp(req.body?.id);
    run("UPDATE otp_code SET used=? WHERE id=?", new Date().toISOString(), o.id);
    const id = openReview("recycled_number", { identityId: di.id, phone: o.phone, partyIds: di.party_id ? [di.party_id] : [],
      details: { name: String(req.body?.name ?? "").slice(0, 80) || null, why: "Новый владелец номера: SMS получил, второй фактор не прошёл. Договоры, счета и баланс прежнего владельца сохраняются" } });
    return { reviewId: id, text: "Заявка принята. Мы проверим, что номер теперь ваш (по данным оператора связи или в офисе с удостоверением), и освободим его. Доступ к чужим счетам по SMS не выдаётся." };
  })));
  /* ── recovery without the old number: a request; access only after the identity check in the office (or eGov after integration) ── */
  r.post("/app/identity/recovery", h((req) => tx(() => {
    const o = consumeOtp(String(req.body?.otp ?? ""), String(req.body?.newPhone ?? ""), true);
    const newPhone = mustLoginPhone(o.phone);
    const owner = identityByPhone(newPhone);
    if (owner?.party_id) throw new TmfError(409, "На этот номер уже есть личный кабинет — войдите им", "Conflict", "PHONE_TAKEN");
    const name = String(req.body?.name ?? "").trim().slice(0, 80);
    if (name.length < 2) throw new TmfError(422, "Укажите ФИО владельца договора", "Unprocessable Entity", "NAME_REQUIRED");
    const id = openReview("recovery", { phone: newPhone, details: { newPhone, name, account: String(req.body?.account ?? "").slice(0, 20) || null,
      iin4: /^\d{12}$/.test(String(req.body?.iin ?? "")) ? String(req.body.iin).slice(-4) : null, comment: String(req.body?.comment ?? "").slice(0, 300) || null,
      why: "Нет доступа к старому номеру. Одного ИИН, ФИО или SMS на новый номер недостаточно — личность подтверждается удостоверением в офисе (eGov — после интеграции)" } });
    return { reviewId: id, text: "Заявка на восстановление принята. Приходите в офис DALACOM с удостоверением личности — сотрудник проверит документ и переведёт кабинет на новый номер. Все договоры, счета и история сохранятся." };
  })));

  /* ── own cabinet ── */
  r.get("/app/identity", h((req) => {
    const { s, di } = mine(req);
    return { ...identityView(di), sessions: sessionsOf(di.id, s.tokenHash),
      history: all<any>("SELECT at, action, old_value, new_value, reason FROM di_history WHERE identity_id=? ORDER BY id DESC LIMIT 30", di.id)
        .map((x) => ({ ...x, old_value: x.action.startsWith("phone") || x.action.startsWith("contact") ? (x.old_value ? maskPhone(x.old_value) : null) : x.old_value, new_value: x.action.startsWith("phone") || x.action.startsWith("contact") ? (x.new_value ? maskPhone(x.new_value) : null) : x.new_value })),
      stepUp: stepUpOn(), egov: egovOn(di.login_phone) };
  }));
  /* ── eGov QR (проба, egov.ts): имя и ИИН из ЭЦП владельца кабинета; ничего не сохраняет и прав не даёт ── */
  r.post("/app/identity/egov", h((req) => { const { di } = mine(req); return startEgov(di.id, di.login_phone); }));
  r.get("/app/identity/egov/:id", h((req) => { const { di } = mine(req); return egovStatus(di.id, di.login_phone, String(req.params.id)); }));
  r.post("/app/identity/sessions/:sid/end", h((req) => tx(() => { const { di } = mine(req); const out = endSessionById(di.id, String(req.params.sid)); history(di.id, "session_ended", String(req.params.sid), null, "владелец завершил сеанс"); return out; })));
  r.post("/app/identity/sessions/end-others", h((req) => tx(() => { const { s, di } = mine(req); return { ended: endSessions(di.id, s.tokenHash, "владелец завершил другие сеансы") }; })));
  r.post("/app/identity/passkey/options", h((req) => { const { di } = mine(req); const pd = di.party_id && di.party_type ? partyDoc(di.party_type, di.party_id) : undefined; return registrationOptions(di.id, di.login_phone, partyName(pd), rpOf(req)); }));
  r.post("/app/identity/passkey", h((req) => tx(() => { const { di } = mine(req); return registerPasskey(di.id, req.body ?? {}, rpOf(req)); })));
  r.delete("/app/identity/passkey/:id", h((req) => tx(() => { const { di } = mine(req); return revokePasskey(di.id, String(req.params.id)); })));

  /* ── phone change with access: SMS to the old number (re-authentication) and to the new one, uniqueness, notice, other sessions end ── */
  r.post("/app/identity/phone/start", h((req) => tx(() => {
    const { di } = mine(req);
    const newPhone = mustLoginPhone(req.body?.newPhone);
    if (newPhone === di.login_phone) throw new TmfError(422, "Это текущий номер входа", "Unprocessable Entity", "SAME_PHONE");
    if (identityByPhone(newPhone)?.party_id) throw new TmfError(409, "Этот номер уже используется для входа в другой личный кабинет", "Conflict", "PHONE_TAKEN");
    const ctx = { identityId: di.id, newPhone };
    const old = sendOtp(di.login_phone, { purpose: "phone_change_old", client: clientOf(req), context: ctx });
    const nw = sendOtp(newPhone, { purpose: "phone_change_new", client: clientOf(req), context: ctx });
    return { old: { id: old.id, to: maskPhone(di.login_phone), ...(old.demoSms ? { demoSms: old.demoSms } : {}) }, new: { id: nw.id, to: maskPhone(newPhone), ...(nw.demoSms ? { demoSms: nw.demoSms } : {}) }, expiresInSec: old.expiresInSec };
  })));
  r.post("/app/identity/phone/confirm", h((req) => tx(() => {
    const { s, di } = mine(req);
    verifyOtp(String(req.body?.oldId ?? ""), String(req.body?.oldCode ?? ""));
    verifyOtp(String(req.body?.newId ?? ""), String(req.body?.newCode ?? ""));
    const a = otpRow(String(req.body.oldId))!, b = otpRow(String(req.body.newId))!;
    const ca = ctxOf(a), cb = ctxOf(b);
    if (ca.identityId !== di.id || cb.identityId !== di.id || ca.newPhone !== cb.newPhone) throw new TmfError(422, "Коды относятся к другой смене номера", "Unprocessable Entity", "OTP_PURPOSE");
    consumeOtp(a.id, di.login_phone, true, "phone_change_old");
    consumeOtp(b.id, cb.newPhone, true, "phone_change_new");
    const oldPhone = di.login_phone;
    const out = changeLoginPhone(di.id, cb.newPhone, "смена номера владельцем: подтверждены старый и новый номер", { keepSessionHash: s.tokenHash });
    run("UPDATE app_session SET subject=? WHERE token_hash=?", nationalOf(cb.newPhone), s.tokenHash);
    smsGateway().send(oldPhone, `DALACOM: номер входа в личный кабинет изменён на ${maskPhone(cb.newPhone)}. Если это были не вы — позвоните 7799.`);
    journal(null, "NOTIFICATION", `Номер входа кабинета ${di.id} изменён: ${maskPhone(oldPhone)} → ${maskPhone(cb.newPhone)}; уведомление на старый номер, другие сеансы завершены (${out.endedSessions})`, { refType: "DigitalIdentity", refId: di.id });
    return { ...identityView(out.identity), endedSessions: out.endedSessions };
  })));

  /* ── console: reviews, identities, migration report (TMF672 functions: account / access) ── */
  r.get("/identity/reviews", h((req) => reviewList(req.query.status ? String(req.query.status) : undefined)));
  r.post("/identity/reviews/:id/decision", h((req) => tx(() => decideReview(String(req.params.id), req.body ?? {}))));
  r.get("/identities", h((req) => {
    const q = String(req.query.phone ?? "").trim();
    if (!q) return all<any>("SELECT * FROM digital_identity ORDER BY created DESC LIMIT 200").map((d) => identityView(d));
    const di = identityByPhone(mustLoginPhone(q));
    return di ? [identityView(di)] : [];
  }));
  r.get("/identities/:id", h((req) => {
    const di = identityById(String(req.params.id));
    if (!di) throw new TmfError(404, "Учётная запись не найдена", "Not Found", "NOT_FOUND");
    return { ...identityView(di), accounts: [...accountsOfIdentity(di.id)], sessions: sessionsOf(di.id),
      history: all<any>("SELECT * FROM di_history WHERE identity_id=? ORDER BY id DESC LIMIT 100", di.id) };
  }));
  r.post("/identities/:id/status", h((req) => tx(() => {
    const st = String(req.body?.status ?? "");
    if (!["active", "suspended", "locked"].includes(st)) throw new TmfError(422, "status: active | suspended | locked", "Unprocessable Entity", "INVALID_STATUS");
    return identityView(setStatus(String(req.params.id), st as any, String(req.body?.reason ?? "")));
  })));
  r.get("/identity/report", h(() => identityReport()));
  r.post("/identity/migrate", h(() => tx(() => { const out = migrateIdentities(); journal(null, "SETTING", `Перенос учётных записей: создано ${out.created}, на проверку ${out.reviews} (${actor().name})`); return out; })));
}
