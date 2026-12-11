/** /map/ — the public network map of с. Маншук (the ВПТС scheme): web/app/mappage.tsx on a full page, Kazakh or Russian */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/golos-text/400.css";
import "@fontsource/golos-text/600.css";
import "@fontsource/geologica/700.css";
import "../app/app.css";
import { MapPage } from "../app/mappage.tsx";
import { LangSwitch } from "../app/lang.tsx";
import { startI18n } from "../app/i18n.ts";

startI18n();
createRoot(document.getElementById("root")!).render(<StrictMode><MapPage /><div className="mp__lang"><LangSwitch /></div></StrictMode>);
