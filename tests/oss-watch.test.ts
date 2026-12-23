// Присмотр за техучётом на Plesk (deploy/plesk/oss-watch.mjs): техучёт один на несколько процессов биллинга и поднимается сам.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
// @ts-ignore — обычный модуль JS без описания типов
import { portBusy, watchOss } from "../deploy/plesk/oss-watch.mjs";

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => res(p)); }); });
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 15_000) => {
  for (const t = Date.now(); Date.now() - t < ms;) { if (await ok()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`не дождались: ${what}`);
};
/** Замена техучёта: занимает порт, а если он занят — завершается, как настоящий. */
const FAKE = `require("net").createServer().on("error",()=>process.exit(0)).listen(+process.argv[1],"127.0.0.1")`;

async function billing(port: number, extra: Record<string, unknown> = {}) {
  const children: ChildProcess[] = [], lines: string[] = [];
  const w = await watchOss({ port, checkMs: 100, retryMs: 50, maxRetryMs: 200, log: (l: string) => lines.push(l),
    start: () => { const c = spawn(process.execPath, ["-e", FAKE, String(port)], { stdio: "ignore" }); children.push(c); return c; }, ...extra });
  return { children, lines, stop: () => w.stop() as void };
}

test("Техучёт упал — свой процесс биллинга поднимает его снова", async () => {
  const port = await freePort(), a = await billing(port);
  try {
    await until("первый запуск", () => portBusy(port));
    a.children[0].kill();
    await until("второй запуск", () => a.children.length === 2);
    await until("порт снова отвечает", () => portBusy(port));
  } finally { a.stop(); }
  await until("после остановки техучёта нет", async () => !(await portBusy(port)));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(a.children.length, 2, "после остановки биллинга техучёт не запускается заново");
});

test("Процесс биллинга, запустивший техучёт, остановлен — техучёт поднимает второй процесс", async () => {
  const port = await freePort(), a = await billing(port);
  await until("запуск", () => portBusy(port));
  const b = await billing(port);
  try {
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(b.children.length, 0, "пока техучёт отвечает, второй не запускается");
    assert.equal(b.lines.length, 1, "в лог пишется один раз, а не при каждой проверке");
    a.stop();
    await until("второй процесс запустил техучёт", () => b.children.length > 0);
    await until("порт снова отвечает", () => portBusy(port));
  } finally { a.stop(); b.stop(); }
});

test("Два процесса стартуют одновременно — работает один техучёт", async () => {
  const port = await freePort(), [a, b] = await Promise.all([billing(port), billing(port)]);
  const alive = () => [...a.children, ...b.children].filter((c) => c.exitCode === null && c.signalCode === null).length;
  try {
    await until("порт отвечает", () => portBusy(port));
    await until("остался один", () => alive() === 1);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(alive(), 1);
  } finally { a.stop(); b.stop(); }
});

test("Техучёт не удалось запустить — биллинг работает и пробует снова", async () => {
  const port = await freePort(); let tries = 0;
  const a = await billing(port, { start: () => { tries++; return spawn("no-such-program-dalacom", { stdio: "ignore" }); } });
  try { await until("повторные попытки", () => tries >= 3); } finally { a.stop(); }
});
