import { createRoot } from "react-dom/client";
import "@fontsource/golos-text/400.css";
import "@fontsource/golos-text/500.css";
import "@fontsource/golos-text/600.css";
import "@fontsource/golos-text/700.css";
import "@fontsource/geologica/600.css";
import "@fontsource/geologica/700.css";
import "@fontsource/geologica/800.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import App from "./App.tsx";
import "./styles.css";
import "./billing.css";
import "./ops.css";
import "./theme.css";
import "./redesign.css";

createRoot(document.getElementById("root")!).render(<App />);
