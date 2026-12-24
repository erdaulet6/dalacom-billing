/**
 * Verifies the official TM Forum files used by the project against specs/sources.json (SHA-256).
 *   npm run specs:verify          offline: local files
 *   npm run specs:fetch           also downloads each file from GitHub at the pinned commit and compares
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const src = JSON.parse(readFileSync(join(ROOT, "specs/sources.json"), "utf8"));
const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");
const fetchMode = process.argv.includes("--fetch");
let bad = 0;
for (const f of [...src.apis, ...src.ossApis, ...src.oda]) {
  const p = join(ROOT, f.localPath);
  const local = existsSync(p) ? sha(readFileSync(p)) : "missing";
  const ok = local === f.sha256;
  let remote = "";
  if (fetchMode && f.rawUrl) {
    const r = await fetch(f.rawUrl);
    remote = r.ok ? (sha(new Uint8Array(await r.arrayBuffer())) === f.sha256 ? " · GitHub@commit ✔" : " · GitHub@commit ✖ отличается") : ` · GitHub HTTP ${r.status}`;
    if (!remote.includes("✔")) bad++;
  }
  if (!ok) bad++;
  console.log(`${ok ? "✔" : "✖"} ${f.id.padEnd(8)} ${(f.version ?? f.release).padEnd(6)} ${f.localPath}  sha256 ${local.slice(0, 16)}…${remote}`);
  if (f.licenseFile && !existsSync(join(ROOT, f.licenseFile))) { console.log(`  ✖ нет файла лицензии ${f.licenseFile}`); bad++; }
}
for (const c of src.ctk) console.log(`${existsSync(join(ROOT, c.localPath)) ? "✔" : "✖"} CTK ${c.id}  ${c.repo}@${c.commit.slice(0, 12)}`);
console.log(bad ? `${bad} проблем` : "Все официальные файлы совпадают с зафиксированными контрольными суммами");
process.exit(bad ? 1 : 0);
