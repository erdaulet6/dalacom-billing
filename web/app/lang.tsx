/** language picker (first launch, Kazakh first) and the ҚАЗ / РУС switch */
import { useEffect, useState } from "react";
import { Emblem } from "../icons.tsx";
import { lang, langChosen, setLang, type Lang } from "./i18n.ts";

/** first launch: Kazakh first, then Russian; the choice stays on the phone and can be changed in the header */
export function LangPick() {
  const [open, setOpen] = useState(!langChosen());
  if (!open) return null;
  const pick = (l: Lang) => { setLang(l); setOpen(false); };
  return (
    <div className="lang" translate="no" role="dialog" aria-label="Тілді таңдаңыз / Выберите язык">
      <div className="lang__p"><Emblem className="lang__e" /><h2>Тілді таңдаңыз</h2><p>Выберите язык</p>
        <button className="b" onClick={() => pick("kk")}>Қазақша</button>
        <button className="b b--ghost2" onClick={() => pick("ru")}>Русский</button></div>
    </div>
  );
}
/** the current language, re-rendered when it changes in place (setLang no longer reloads the page) */
export function useLang() {
  const [l, setL] = useState<Lang>(lang());
  useEffect(() => { const on = (e: Event) => setL((e as CustomEvent<Lang>).detail); addEventListener("dalacom:lang", on); return () => removeEventListener("dalacom:lang", on); }, []);
  return l;
}
export function LangSwitch({ light }: { light?: boolean }) {
  const l = useLang();
  return <span className={`lsw ${light ? "lsw--light" : ""}`} translate="no" role="group" aria-label="Тіл / Язык">
    <button className={l === "kk" ? "on" : ""} aria-pressed={l === "kk"} onClick={() => l !== "kk" && setLang("kk")}>ҚАЗ</button>
    <button className={l === "ru" ? "on" : ""} aria-pressed={l === "ru"} onClick={() => l !== "ru" && setLang("ru")}>РУС</button></span>;
}

