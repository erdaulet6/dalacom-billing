/**
 * Миграции базы техучёта: статус, применение, откат.
 *   npm run migrate                 — статус (что применено, что ждёт)
 *   npm run migrate -- up           — применить недостающие
 *   npm run migrate -- down <id>    — откатить последнюю применённую (вместе с откатом кода на прежнюю версию;
 *                                     иначе следующий запуск сервера применит её снова)
 * Перед откатом делается копия файла базы рядом: <db>.before-<id>.bak
 * Базу открываем напрямую, без openDb(): он сам применяет миграции.
 */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync } from 'node:fs';
import { dbPath } from '../core/db.ts';
import { MIGRATIONS, applied, migrateDown, migrateUp } from '../core/migrations.ts';

const [cmd = 'status', id] = process.argv.slice(2);
const file = dbPath();
if (!existsSync(file)) { console.error(`База ${file} не найдена.`); process.exit(1); }
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout = 10000;');
try {
  if (cmd === 'status') {
    const done = new Set(applied(db));
    for (const m of MIGRATIONS) console.log(`${done.has(m.id) ? '✔ применена' : '… ожидает '}  ${m.id}  ${m.title}`);
  } else if (cmd === 'up') {
    const r = migrateUp(db);
    console.log(r.length ? `Применены: ${r.join(', ')}` : 'Все миграции уже применены.');
  } else if (cmd === 'down') {
    if (!id) throw new Error('Укажите id миграции: npm run migrate -- down <id>');
    const bak = `${file}.before-${id}.bak`;
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    copyFileSync(file, bak);
    migrateDown(db, id);
    console.log(`Откачена ${id}. Копия базы до отката: ${bak}`);
  } else throw new Error(`Неизвестная команда ${cmd}: status | up | down <id>`);
} catch (e) { console.error((e as Error).message); process.exitCode = 1; }
finally { db.close(); }
