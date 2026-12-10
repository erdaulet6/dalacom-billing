/** Applies pending SQL migrations from /migrations (also done automatically on server start). */
import { DB_FILE } from "../src/config.ts";
import { all } from "../src/db.ts";
console.log(`БД: ${DB_FILE}`);
for (const m of all<any>("SELECT version, applied FROM schema_migrations ORDER BY version")) console.log(`  ✓ ${m.version}  ${m.applied}`);
