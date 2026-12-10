/**
 * Renders the brand intro (web/intro/intro.ts, WebGL) frame by frame into two 60 fps H.264 videos:
 *   public/brand/intro/intro-landscape.mp4  1920×1080      public/brand/intro/intro-portrait.mp4  1080×1920
 * Pages play the video (public/brand/intro-boot.js), so the intro is equally smooth on any device.
 *   npm run build && npx tsx scripts/intro-video.ts        (ffmpeg: $FFMPEG, or `pip install imageio-ffmpeg`)
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { TestServer } from "../tests/helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "public", "brand", "intro");
const FPS = 60, SECONDS = 6.35;                 // the logo holds for the last 0.35 s while the page fades in
const ffmpeg = process.env.FFMPEG
  ?? spawnSync("python", ["-c", "import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())"], { encoding: "utf8" }).stdout.trim();
if (!ffmpeg || !existsSync(ffmpeg)) throw new Error("ffmpeg not found: set FFMPEG or pip install imageio-ffmpeg");

const s = new TestServer();
await s.start();
const exe = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((p) => p && existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });

try {
  for (const [name, w, h, dpr] of [["landscape", 1280, 720, 1.5], ["portrait", 540, 960, 2]] as const) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr })).newPage();
    await page.goto(`${s.base}/site/?introT=0`);
    await page.waitForSelector('#dl-intro[data-frame="ready"]', { timeout: 30000 });
    const file = join(OUT, `intro-${name}.mp4`);
    const enc = spawn(ffmpeg, ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-i", "-",
      "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.2",
      "-movflags", "+faststart", "-an", file], { stdio: ["pipe", "inherit", "inherit"] });
    const done = new Promise<void>((ok, bad) => enc.on("close", (c) => (c === 0 ? ok() : bad(new Error(`ffmpeg ${c}`)))));
    const frames = Math.round(SECONDS * FPS);
    const canvas = page.locator("#dl-intro canvas");
    for (let f = 0; f < frames; f++) {
      await page.evaluate((t) => (window as unknown as { __introFrame: (t: number) => void }).__introFrame(t), Math.min(f / FPS, 6.0));
      const png = await canvas.screenshot({ type: "png" });
      if (!enc.stdin.write(png)) await new Promise((ok) => enc.stdin.once("drain", ok));
      if (f % 60 === 0) process.stdout.write(`\r${name}: ${f}/${frames}`);
    }
    enc.stdin.end();
    await done;
    console.log(`\r✓ ${name}: ${frames} frames, ${(statSync(file).size / 1e6).toFixed(2)} MB → ${file}`);
    await page.context().close();
  }
} finally {
  await browser.close();
  await s.stop();
}
