/**
 * Настройки Plesk из файла рядом (deploy/plesk/crm.env, stand.env) — чтобы не вводить два десятка переменных
 * в панели вручную. Переменная, заданная в самой панели Plesk, главнее строки из файла.
 * Файлы с настройками содержат токены и пароли: в git они не попадают (.gitignore).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));

export function loadSettings(name) {
  const file = join(HERE, name);
  if (existsSync(file)) {
    for (const [k, v] of Object.entries(parseEnv(readFileSync(file, "utf8")))) process.env[k] ??= v;
    console.log(`[plesk] настройки из deploy/plesk/${name}`);
  }
  for (const k of ["PUBLIC_URL", "STAND_TARGET"]) {
    const v = process.env[k];
    if (v && /ВАШ-ДОМЕН|example\.kz/i.test(v)) throw new Error(`В deploy/plesk/${name} не вписан домен: ${k}=${v}`);
  }
  // техучёт шлёт события биллингу по его публичному адресу — тем же токеном, что биллинг ждёт (OSS_EVENT_TOKEN)
  if (!process.env.DALACOM_LISTENER_TOKENS && process.env.PUBLIC_URL && process.env.OSS_EVENT_TOKEN)
    process.env.DALACOM_LISTENER_TOKENS = JSON.stringify({ [process.env.PUBLIC_URL.replace(/\/+$/, "")]: process.env.OSS_EVENT_TOKEN });
}
