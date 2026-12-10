/** Re-creates the fictional demo data (wipes business data first). */
import { DB_FILE } from "../src/config.ts";
import { all } from "../src/db.ts";
import { registerHooks } from "../src/domain/hooks.ts";
import { seedDemo, DEMO_TODAY } from "../src/domain/seed.ts";
import { drainOss } from "../src/domain/access.ts";

registerHooks();
const ids = await seedDemo();
await drainOss();
const n = (t: string) => (all<any>(`SELECT COUNT(*) n FROM ${t}`)[0] as any).n;
console.log(`Демо-данные загружены в ${DB_FILE}`);
console.log(`  бизнес-дата: ${DEMO_TODAY} · лицевых счетов: ${n("account")} · счетов: ${n("bill")} · платежей: ${n("payment")} · операций баланса: ${n("wallet_op")} · событий OSS: ${n("oss_event")}`);
console.log(`  счета: ${Object.values(ids).join(", ")}`);
process.exit(0);
