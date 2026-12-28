import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateUp } from './migrations.ts';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function dbPath(): string {
  return resolve(ROOT, process.env.DALACOM_DB ?? 'data/dalacom.db');
}

export type Db = DatabaseSync;

/** db.prepare разбирает текст запроса каждый раз: один экран — это тысячи одинаковых запросов, разбор занимал большую часть времени.
 *  Разобранный запрос хранится и используется снова; изменение структуры базы (exec) сбрасывает запас. */
export function cacheStatements<T extends DatabaseSync>(db: T, max = 2000): T {
  const kept = new Map<string, StatementSync>(), prepare = db.prepare.bind(db), exec = db.exec.bind(db);
  db.prepare = ((sql: string) => {
    let s = kept.get(sql);
    if (!s) { s = prepare(sql); if (kept.size >= max) kept.clear(); kept.set(sql, s); }
    return s;
  }) as typeof db.prepare;
  db.exec = ((sql: string) => { if (/\b(CREATE|DROP|ALTER|ATTACH|DETACH)\b/i.test(sql)) kept.clear(); return exec(sql); }) as typeof db.exec;
  return db;
}

export const SCHEMA_VERSION = '11';

/** Открывает базу. Все процессы (MCP, API, демо) работают с одним файлом в режиме WAL. */
export function openDb(path = dbPath()): Db {
  mkdirSync(dirname(path), { recursive: true });
  const db = cacheStatements(new DatabaseSync(path));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  upgrade(db);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(readFileSync(resolve(ROOT, 'db/schema.sql'), 'utf8'));
  migrateUp(db);   // миграции с откатом (src/core/migrations.ts, npm run migrate)
  db.prepare(`INSERT INTO meta(key, value) VALUES('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(SCHEMA_VERSION);
  return db;
}

/**
 * Демо-база пересоздаётся при смене версии схемы: структура v1 несовместима с v2 (адресный справочник, услуги, шина событий).
 * После пересоздания база пустая — API и MCP-сервер сами загружают демо-данные (см. ensureSeeded).
 */
function upgrade(db: Db) {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as Array<{ name: string }>).map((t) => t.name);
  if (!tables.length) return;
  const v = tables.includes('meta')
    ? (db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value: string } | undefined)?.value
    : undefined;
  if (v === SCHEMA_VERSION) return;
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of tables) db.exec(`DROP TABLE IF EXISTS "${t}"`);
}

/** Пустая база (первый запуск или новая схема) → заполнить демо-данными. */
export function isEmpty(db: Db): boolean {
  return !(db.prepare('SELECT 1 FROM boxes LIMIT 1').get());
}

/**
 * Пишущая транзакция. BEGIN IMMEDIATE сразу берёт блокировку записи,
 * поэтому две параллельные операции (даже из разных процессов MCP) выполняются строго по очереди:
 * второй резерв последнего порта увидит, что порт уже занят.
 */
const txDepth = new WeakMap<object, number>();
/** Транзакция. Вложенный вызов (операция OSS внутри другой, например бронь порта при выдаче ONT) идёт в транзакции внешнего. */
export function tx<T>(db: Db, fn: () => T): T {
  const depth = txDepth.get(db) ?? 0;
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth.set(db, 1);
  try {
    const result = fn();
    bumpVersion(db);
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  } finally { txDepth.set(db, 0); }
}

function bumpVersion(db: Db) {
  db.prepare(
    `INSERT INTO meta(key, value) VALUES('version', '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
  ).run();
}

export function stateVersion(db: Db): number {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'version'`).get() as { value: string } | undefined;
  return row ? Number(row.value) : 0;
}

export const nowIso = () => new Date().toISOString();
