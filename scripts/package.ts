/**
 * Builds DALACOM_BSS_OSS_Billing.zip next to the project folder:
 *  - sources, migrations, scripts, tests, official specs + licenses, CTK kits, docs, package-lock.json
 *  - docs/evidence: the latest actual results (npm test, conformance, CTK, UI screenshots)
 *  - excludes node_modules, dist, data (database), CTK node_modules
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const NAME = "DALACOM_BSS_OSS_Billing";
const EV = join(ROOT, "docs", "evidence");
rmSync(EV, { recursive: true, force: true });
mkdirSync(EV, { recursive: true });
const copy = (from: string, to: string) => { if (existsSync(join(ROOT, from))) cpSync(join(ROOT, from), join(EV, to), { recursive: true }); else console.log(`  (нет ${from})`); };
copy("data/test-output.txt", "npm-test-output.txt");
copy("data/conformance.json", "conformance.json");
copy("data/ctk-summary.json", "ctk-summary.json");
copy("data/integration-check.json", "integration-check.json");
copy("data/ctk-results", "ctk-results");
copy("data/screens", "screens");

const stage = join(dirname(ROOT), `.${NAME}-stage`);
rmSync(stage, { recursive: true, force: true });
const dest = join(stage, NAME);
const skip = [/[\\/]node_modules([\\/]|$)/, /[\\/]dist([\\/]|$)/, /[\\/]data([\\/]|$)/, /[\\/]\.git([\\/]|$)/, /\.zip$/, /[\\/]ctk[\\/][^\\/]+[\\/](htmlResults\.html|jsonResults\.json)$/];
cpSync(ROOT, dest, { recursive: true, filter: (src) => src === ROOT || !skip.some((re) => re.test(src.slice(ROOT.length))) });
const zip = join(dirname(ROOT), `${NAME}.zip`);
rmSync(zip, { force: true });
const r = process.platform === "win32"
  ? spawnSync(join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe"), ["-a", "-c", "-f", zip, "-C", stage, NAME], { stdio: "inherit" })
  : spawnSync("zip", ["-qr", zip, NAME], { cwd: stage, stdio: "inherit" });
rmSync(stage, { recursive: true, force: true });
if (r.status !== 0) { console.error("zip failed"); process.exit(1); }
console.log(`Готово: ${zip}`);
