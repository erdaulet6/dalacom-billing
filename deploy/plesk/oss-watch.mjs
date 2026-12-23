/**
 * Присмотр за техучётом OSS. Passenger может держать несколько процессов биллинга, а техучёт на сервере один:
 * его запускает тот процесс, который первым увидел свободный порт, остальные пользуются готовым.
 * Каждый процесс проверяет порт всё время работы, а не только при запуске: если техучёт пропал (упал сам или
 * остановился вместе с процессом, который его запустил), его поднимает любой из оставшихся.
 * Если два процесса запустят его одновременно, порт достанется одному, второй техучёт завершится сам.
 */
import { createConnection } from "node:net";

export const portBusy = (port, timeoutMs = 2000) => new Promise((res) => {
  const s = createConnection({ port: Number(port), host: "127.0.0.1" });
  const done = (v) => { s.destroy(); res(v); };
  s.setTimeout(timeoutMs, () => done(false));
  s.once("connect", () => done(true));
  s.once("error", () => done(false));
});

/** start() запускает техучёт и возвращает ChildProcess. Возвращает { stop } — остановить присмотр и свой техучёт. */
export async function watchOss({ port, start, checkMs = 5000, retryMs = 1000, maxRetryMs = 30_000, stableMs = 60_000, log = console.log }) {
  let child = null, stopped = false, failures = 0, notBefore = 0, foreign = false, checking = false;

  function launch() {
    const startedAt = Date.now();
    let ended = false;
    const own = start();
    child = own;
    const end = (why) => {
      if (ended) return;
      ended = true;
      child = null;
      if (stopped) return;
      if (Date.now() - startedAt >= stableMs) failures = 0;   // работал долго — это новый сбой, пауза снова короткая
      const wait = Math.min(maxRetryMs, retryMs * 2 ** Math.min(failures++, 5));
      notBefore = Date.now() + wait;
      log(`[oss] остановился (${why}) — перезапуск через ${Math.round(wait / 1000)} с`);
      setTimeout(() => { void check(); }, wait).unref();
    };
    own.once("exit", (code, signal) => end(signal ?? code));
    own.once("error", (e) => end(e.message));   // не удалось запустить: биллинг продолжает работать
  }

  async function check() {
    if (stopped || child || checking || Date.now() < notBefore) return;
    checking = true;
    try {
      const busy = await portBusy(port);
      if (stopped || child) return;
      if (busy) {
        if (!foreign) log(`[oss] 127.0.0.1:${port} уже отвечает — используется запущенный техучёт`);
        foreign = true;
        return;
      }
      if (foreign) log(`[oss] 127.0.0.1:${port} больше не отвечает — запускаю техучёт`);
      foreign = false;
      launch();
    } finally { checking = false; }
  }

  await check();
  const timer = setInterval(() => { void check(); }, checkMs);
  timer.unref();
  return { stop() { stopped = true; clearInterval(timer); child?.kill(); } };
}
