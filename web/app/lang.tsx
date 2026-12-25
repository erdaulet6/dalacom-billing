/** the ҚАЗ / РУС switch: the app opens in Kazakh at once, without asking (the user, 24.12.2026) */
import { useEffect, useState } from "react";
import { lang, setLang, type Lang } from "./i18n.ts";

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

