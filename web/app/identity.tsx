/**
 * Вход и безопасность кабинета (решение 13.12.2026): второй шаг входа на новом устройстве, быстрый вход ключом доступа
 * (Face ID, Touch ID, отпечаток или PIN устройства — биометрия остаётся на телефоне, сервер видит только открытый ключ и подпись),
 * активные сеансы, смена номера, восстановление доступа. Тексты на русском, казахский — словарём i18n.ts.
 */
import { useEffect, useState } from "react";
import { Icon } from "../icons.tsx";
import { SmsBanner } from "./smsbanner.tsx";
import { api, D, dd, fmtPhone } from "./shared.tsx";
import { CodeWait, plain, useCountdown, waitOf } from "./countdown.tsx";
import { EgovCheck } from "./egov.tsx";
import { LoadError, SkeletonBlock, SkeletonCard, SkeletonList } from "./skeleton.tsx";

/* the device token after a second factor and the mark «on this phone there is a passkey». Not "dalacom-…": main.tsx clears those on a new build */
const DEVICE_KEY = "dlc-device", PASSKEY_KEY = "dlc-passkey";
const ls = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } } };
export const deviceToken = () => ls.get(DEVICE_KEY) ?? undefined;
export const rememberDevice = (t?: string) => { if (t) ls.set(DEVICE_KEY, t); };
export const hasLocalPasskey = () => ls.get(PASSKEY_KEY) === "1";

/* ── WebAuthn (no libraries): base64url ⇄ bytes ── */
const toB = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const fromB = (b: ArrayBuffer | null) => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");
export const passkeySupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials && window.isSecureContext;
const deviceLabel = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Mac/.test(u) ? "Mac" : /Windows/.test(u) ? "Windows" : "Устройство"; };

export async function getAssertion(opt: any) {
  const c = (await navigator.credentials.get({ publicKey: { challenge: toB(opt.challenge), rpId: opt.rpId, userVerification: "required", timeout: opt.timeout,
    allowCredentials: (opt.allowCredentials ?? []).map((x: any) => ({ type: "public-key", id: toB(x.id) })) } })) as PublicKeyCredential | null;
  if (!c) throw new Error("Вход отменён");
  const r = c.response as AuthenticatorAssertionResponse;
  return { id: c.id, clientDataJSON: fromB(r.clientDataJSON), authenticatorData: fromB(r.authenticatorData), signature: fromB(r.signature) };
}
/** a new passkey of the signed-in cabinet */
export async function addPasskey() {
  const opt = await api("POST", `${D}/app/identity/passkey/options`, {});
  const c = (await navigator.credentials.create({ publicKey: { challenge: toB(opt.challenge), rp: opt.rp, user: { ...opt.user, id: toB(opt.user.id) },
    pubKeyCredParams: opt.pubKeyCredParams, authenticatorSelection: opt.authenticatorSelection, attestation: "none", timeout: opt.timeout,
    excludeCredentials: (opt.excludeCredentials ?? []).map((x: any) => ({ type: "public-key", id: toB(x.id) })) } })) as PublicKeyCredential | null;
  if (!c) throw new Error("Отменено");
  const r = c.response as AuthenticatorAttestationResponse;
  if (!r.getPublicKey) throw new Error("Этот браузер не поддерживает ключи доступа — обновите его");
  const out = await api("POST", `${D}/app/identity/passkey`, { id: c.id, publicKey: fromB(r.getPublicKey()), algorithm: r.getPublicKeyAlgorithm(), clientDataJSON: fromB(r.clientDataJSON),
    authenticatorData: fromB(r.getAuthenticatorData?.() ?? null), deviceName: deviceLabel() });
  ls.set(PASSKEY_KEY, "1");
  return out;
}
/** quick sign-in without SMS */
export async function passkeyLogin() {
  const opt = await api("POST", `${D}/app/passkey/login-options`, {});
  return api("POST", `${D}/app/passkey/login`, { assertion: await getAssertion(opt), deviceName: deviceLabel() });
}

/** the second step of a sign-in on a new device: the billing account number, the last 4 digits of the ИИН or the passkey */
export function StepUp({ otp, methods, onDone }: { otp: string; methods: string[]; onDone: (r: { token: string; device?: string }) => void }) {
  const [m, setM] = useState(methods.includes("account") ? "account" : methods[0]);
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<string>();
  const [help, setHelp] = useState(false);
  const go = async (body: any) => {
    setBusy(true); setErr(undefined);
    try { const r = await api("POST", `${D}/app/otp/step-up`, { id: otp, ...body, deviceName: deviceLabel() }); rememberDevice(r.device); onDone(r); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const viaKey = async () => { try { setBusy(true); const opt = await api("POST", `${D}/app/otp/step-up/options`, { id: otp }); setBusy(false); await go({ method: "passkey", assertion: await getAssertion(opt) }); } catch (e: any) { setBusy(false); setErr(e.message); } };
  const recycled = async () => { setBusy(true); setErr(undefined); try { const r = await api("POST", `${D}/app/identity/recycled`, { id: otp }); setDone(r.text); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  if (done) return <div className="login-intro"><span className="login-intro__ic"><Icon name="check" /></span><div><b>Заявка принята</b><p>{done}</p></div></div>;
  const ok = m === "iin4" ? /^\d{4}$/.test(v) : v.replace(/\D/g, "").length >= 6;
  return (
    <div className="lg__f">
      <h1 className="lg__h">Подтвердите, что кабинет ваш</h1>
      <p className="lg__p">Это устройство входит впервые. Для номера с подключениями одного SMS недостаточно.</p>
      {methods.includes("passkey") && passkeySupported() && <button type="button" className="b lg__go" disabled={busy} onClick={viaKey}>Войти по Face ID / Touch ID</button>}
      {methods.filter((x) => x !== "passkey").length > 1 && <div className="pm__seg" role="group" aria-label="Способ проверки">
        {methods.includes("account") && <button type="button" className={m === "account" ? "on" : ""} aria-pressed={m === "account"} onClick={() => { setM("account"); setV(""); }}>Лицевой счёт</button>}
        {methods.includes("iin4") && <button type="button" className={m === "iin4" ? "on" : ""} aria-pressed={m === "iin4"} onClick={() => { setM("iin4"); setV(""); }}>4 цифры ИИН</button>}
      </div>}
      <form onSubmit={(e) => { e.preventDefault(); if (ok) go({ method: m, value: v }); }}>
        <label className="lbl" htmlFor="su-v">{m === "iin4" ? "Последние 4 цифры ИИН владельца договора" : "Номер лицевого счёта (есть в договоре и в квитанции)"}</label>
        <input id="su-v" className="in" inputMode="numeric" autoComplete="off" maxLength={m === "iin4" ? 4 : 12} placeholder={m === "iin4" ? "• • • •" : "100001"} value={v} onChange={(e) => setV(e.target.value.replace(/[^\dA-Za-z-]/g, ""))} />
        {err && <div className="err">{err}</div>}
        <button className="b lg__go" disabled={!ok || busy}>{busy ? "Проверяем…" : "Подтвердить"}</button>
      </form>
      <button type="button" className="lg__link lg__link--sm" aria-expanded={help} onClick={() => setHelp(!help)}>Это не мой кабинет</button>
      {help && <div className="muted small">
        <p>Если номер недавно стал вашим (оператор выдал его заново), прежний владелец сохраняет свои договоры и счета. Мы проверим, что номер теперь ваш, и освободим его.</p>
        <button type="button" className="b b--soft b--sm" disabled={busy} onClick={recycled}>Это мой новый номер</button>
      </div>}
    </div>
  );
}

/** «Вход и безопасность»: quick sign-in, the sign-in number and its change, active sessions, history */
export function Security({ onPhoneChanged }: { onPhoneChanged?: () => void }) {
  const [me, setMe] = useState<any>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [chg, setChg] = useState<{ newPhone: string; start?: any; oldCode: string; newCode: string } | null>(null);
  const load = () => api("GET", `${D}/app/identity`).then(setMe, (e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const [wait, setWait] = useCountdown();
  const run = async (fn: () => Promise<any>) => { setBusy(true); setErr(undefined); try { await fn(); await load(); } catch (e: any) { const w = waitOf(e); if (w) setWait(w); else setErr(plain(e)); } finally { setBusy(false); } };
  if (!me) return err ? <LoadError onRetry={() => { setErr(undefined); load(); }} />
    : <SkeletonBlock label="Загружаем настройки входа"><SkeletonCard lines={2} action /><SkeletonList count={2} lines={1} /></SkeletonBlock>;
  const keys = (me.credential ?? []).filter((c: any) => c.tokenType === "webauthn-public-key" && c.state === "active");
  const phone = me.contactMedium?.[0]?.characteristic?.phoneNumber;
  return (
    <div className="secp">
      <h3 className="pm-h">Быстрый вход</h3>
      <p className="muted small">Face ID, Touch ID или PIN телефона. Биометрия остаётся на устройстве — DALACOM её не получает и не хранит.</p>
      {keys.length > 0 && <ul className="pm-list">{keys.map((k: any) => <li key={k.id}><div className="pm-list__h"><b>{k.name}</b>
        <button className="lg__link lg__link--sm" disabled={busy} onClick={() => run(() => api("DELETE", `${D}/app/identity/passkey/${k.id}`))}>Удалить</button></div>
        <div className="muted small">добавлен {dd(String(k.creationDate).slice(0, 10))}</div></li>)}</ul>}
      {passkeySupported() ? <button className="b b--soft" disabled={busy} onClick={() => run(addPasskey)}>{keys.length ? "Добавить ещё устройство" : "Включить вход по Face ID / Touch ID"}</button>
        : <p className="muted small">На этом устройстве ключи доступа недоступны.</p>}

      {me.egov && <EgovCheck />}

      <h3 className="pm-h">Номер для входа</h3>
      <div className="pm-list__h"><b translate="no">{phone ? fmtPhone(phone) : ""}</b>{!chg && <button className="lg__link lg__link--sm" onClick={() => setChg({ newPhone: "+7 ", oldCode: "", newCode: "" })}>Сменить номер</button>}</div>
      {chg && <div className="lg__f">
        {!chg.start ? <form onSubmit={(e) => { e.preventDefault(); run(async () => setChg({ ...chg, start: await api("POST", `${D}/app/identity/phone/start`, { newPhone: chg.newPhone }) })); }}>
          <label className="lbl" htmlFor="sec-new">Новый номер</label>
          <input id="sec-new" className="in" inputMode="tel" autoComplete="tel" value={chg.newPhone} onChange={(e) => setChg({ ...chg, newPhone: e.target.value })} />
          <p className="muted small">Коды придут на оба номера: старый подтверждает, что это вы, новый — что он ваш.</p>
          {wait > 0 && <CodeWait left={wait} />}
          <button className="b" disabled={busy || wait > 0 || chg.newPhone.replace(/\D/g, "").length < 11}>Получить коды</button>
          <button type="button" className="lg__link lg__link--sm" onClick={() => setChg(null)}>Отмена</button>
        </form> : <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api("POST", `${D}/app/identity/phone/confirm`, { oldId: chg.start.old.id, oldCode: chg.oldCode, newId: chg.start.new.id, newCode: chg.newCode }); setChg(null); onPhoneChanged?.(); }); }}>
          {chg.start.old.demoSms && <SmsBanner text={chg.start.old.demoSms} onCode={(c) => setChg({ ...chg, oldCode: c })} />}
          <label className="lbl" htmlFor="sec-oc">Код со старого номера {chg.start.old.to}</label>
          <input id="sec-oc" className="in" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={chg.oldCode} onChange={(e) => setChg({ ...chg, oldCode: e.target.value.replace(/\D/g, "") })} />
          {chg.start.new.demoSms && <SmsBanner text={chg.start.new.demoSms} onCode={(c) => setChg({ ...chg, newCode: c })} />}
          <label className="lbl" htmlFor="sec-nc">Код с нового номера {chg.start.new.to}</label>
          <input id="sec-nc" className="in" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={chg.newCode} onChange={(e) => setChg({ ...chg, newCode: e.target.value.replace(/\D/g, "") })} />
          <button className="b" disabled={busy || chg.oldCode.length !== 4 || chg.newCode.length !== 4}>Сменить номер</button>
          <button type="button" className="lg__link lg__link--sm" onClick={() => setChg(null)}>Отмена</button>
        </form>}
      </div>}
      <p className="muted small">Нет доступа к старому номеру? Приходите в офис DALACOM с удостоверением личности — сотрудник проверит документ и переведёт кабинет на новый номер.</p>

      <h3 className="pm-h">Активные сеансы</h3>
      <ul className="pm-list">{(me.sessions ?? []).map((x: any) => <li key={x.id}><div className="pm-list__h"><b>{x.device}</b>
        {x.current ? <span className="pm-chip pm-chip--ok">это устройство</span> : <button className="lg__link lg__link--sm" disabled={busy} onClick={() => run(() => api("POST", `${D}/app/identity/sessions/${x.id}/end`, {}))}>Завершить</button>}</div>
        <div className="muted small">вход {dd(String(x.created).slice(0, 10))}</div></li>)}</ul>
      {(me.sessions ?? []).length > 1 && <button className="b b--soft" disabled={busy} onClick={() => run(() => api("POST", `${D}/app/identity/sessions/end-others`, {}))}>Завершить все другие сеансы</button>}
      {err && <div className="err">{err}</div>}
    </div>
  );
}

/** «Не сейчас» is kept until the next sign-in by SMS; the settings («Вход и безопасность») always have the switch */
const LATER_KEY = "dlc-passkey-later";
export const askQuickLogin = () => ls.set(LATER_KEY, null);
/** on entering the cabinet (the user, 24.12): offer the quick sign-in */
export function QuickLoginOffer() {
  const [st, setSt] = useState<"idle" | "busy" | "on" | "skip">(hasLocalPasskey() || !passkeySupported() || ls.get(LATER_KEY) ? "skip" : "idle");
  const [err, setErr] = useState<string>();
  if (st === "skip") return null;
  if (st === "on") return <div className="login-intro"><span className="login-intro__ic"><Icon name="check" /></span><div><b>Быстрый вход включён</b><p>В следующий раз войдёте по Face ID / Touch ID без SMS.</p></div></div>;
  return (
    <div className="login-intro"><span className="login-intro__ic"><Icon name="lock" /></span><div>
      <b>Входить по Face ID / Touch ID?</b>
      <p>Без кода из SMS. Биометрия остаётся на телефоне — DALACOM её не получает.</p>
      {err && <div className="err">{err}</div>}
      <div className="login-intro__a"><button type="button" className="b b--sm" disabled={st === "busy"} onClick={async () => { setSt("busy"); setErr(undefined); try { await addPasskey(); setSt("on"); } catch (e: any) { setErr(e.message); setSt("idle"); } }}>Включить</button>
      <button type="button" className="lg__link lg__link--sm" onClick={() => { ls.set(LATER_KEY, "1"); setSt("skip"); }}>Не сейчас</button></div>
    </div></div>
  );
}
