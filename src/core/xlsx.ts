/**
 * Чтение табличного шаблона загрузки из Excel (.xlsx) без сторонних библиотек: xlsx — это ZIP с XML (Office Open XML, ECMA-376).
 * Берётся первый лист книги; ячейки — общие строки (sharedStrings), встроенные строки и числа. Формулы не вычисляются: берётся
 * сохранённое значение <v>. Результат — строки как массивы текста, первая строка — заголовки (как в CSV-шаблоне).
 */
import { inflateRawSync } from 'node:zlib';
import { fail } from './errors.ts';

type Entry = { name: string; method: number; compSize: number; localOffset: number };

function entries(buf: Buffer): Entry[] {
  // End of Central Directory: сигнатура 0x06054b50, ищем с конца (после неё — комментарий до 64 КБ)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) fail('VALIDATION_ERROR', 'Файл не похож на Excel (.xlsx): не найден архив книги.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail('VALIDATION_ERROR', 'Повреждённый файл .xlsx (оглавление архива).');
    const method = buf.readUInt16LE(p + 10), compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    out.push({ name: buf.subarray(p + 46, p + 46 + nameLen).toString('utf8'), method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
function read(buf: Buffer, e: Entry): string {
  const p = e.localOffset;
  if (buf.readUInt32LE(p) !== 0x04034b50) fail('VALIDATION_ERROR', 'Повреждённый файл .xlsx (заголовок части архива).');
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return data.toString('utf8');
  if (e.method === 8) return inflateRawSync(data).toString('utf8');
  return fail('VALIDATION_ERROR', `Сжатие ${e.method} в .xlsx не поддерживается.`);
}
const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join('');
const colIndex = (ref: string) => { const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A'; let n = 0; for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64); return n - 1; };

/** Первый лист книги → строки (массивы текста ячеек). */
export function readXlsx(buf: Buffer): string[][] {
  const list = entries(buf);
  const by = (n: string) => list.find((e) => e.name === n);
  const shared = by('xl/sharedStrings.xml') ? [...read(buf, by('xl/sharedStrings.xml')!).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1])) : [];
  // Первый лист по книге (workbook.xml → rels); если не нашли — первый worksheets/*.xml по имени
  let sheetPath: string | undefined;
  const wb = by('xl/workbook.xml'), rels = by('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(read(buf, wb))?.[1];
    const target = rid ? new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(read(buf, rels))?.[1]
      ?? (rid ? new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(read(buf, rels))?.[1] : undefined) : undefined;
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const sheet = (sheetPath && by(sheetPath)) || list.filter((e) => /^xl\/worksheets\/[^/]+\.xml$/.test(e.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))[0];
  if (!sheet) fail('VALIDATION_ERROR', 'В книге Excel нет листа с данными.');
  const rows: string[][] = [];
  for (const r of read(buf, sheet!).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let val = '';
      if (t === 's') val = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') val = textOf(body);
      else if (t === 'b') val = v === '1' ? '1' : '0';
      else val = v != null ? unescape(v) : '';
      const idx = ref ? colIndex(ref) : cells.length;
      while (cells.length < idx) cells.push('');
      cells[idx] = val.trim();
    }
    if (cells.some((x) => x !== '')) rows.push(cells);
  }
  return rows;
}
