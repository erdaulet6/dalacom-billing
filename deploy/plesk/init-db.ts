/**
 * Чистые базы для нового сервера (Plesk): запускать один раз, при остановленном приложении.
 *   npm run plesk:init            — стенд: каталог (Dalacom 100/300/500), оператор, адреса Маншука, инсталляторы, без абонентов
 *   npm run plesk:init -- demo    — демо: то же + демо-абоненты и история
 * Техучёт (oss/) готовит своя команда: npm --prefix oss run reset (сеть Маншука по схеме).
 * Существующую базу не перезаписывает: если файл уже есть, нужно явно указать --force.
 */
import { existsSync, statSync } from "node:fs";
import { DB_FILE } from "../../src/config.ts";

const mode = process.argv.includes("demo") ? "demo" : "stand";
const force = process.argv.includes("--force");
if (existsSync(DB_FILE) && statSync(DB_FILE).size > 0 && !force) {
  console.error(`База ${DB_FILE} уже есть. Чтобы создать заново (старые данные будут потеряны), запустите с --force.`);
  process.exit(1);
}
const seed = await import("../../src/domain/seed.ts");
const out = mode === "demo" ? await seed.seedDemo() : await seed.seedStand();
console.log(`Биллинг: база ${DB_FILE} создана (${mode === "demo" ? "демо с абонентами" : "стенд без абонентов"}).`, JSON.stringify(out));
process.exit(0);
