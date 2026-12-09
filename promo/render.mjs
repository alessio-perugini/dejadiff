// Renders index.html frame by frame with headless Chrome and pipes the frames to ffmpeg.
// node render.mjs                -> dejadiff.mp4, with the track music.py makes
// node render.mjs --stills 3,25  -> stills/frame-<t>.png
import puppeteer from "puppeteer-core";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const dir = path.dirname(new URL(import.meta.url).pathname);
const FPS = 30;
const args = process.argv.slice(2);
const stills = args[0] === "--stills" ? args[1].split(",").map(Number) : null;

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--allow-file-access-from-files", "--force-color-profile=srgb", "--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
await page.goto("file://" + path.join(dir, "index.html"));
await page.evaluate(() => window.ready);
const duration = await page.evaluate(() => window.DURATION);

if (stills) {
  mkdirSync(path.join(dir, "stills"), { recursive: true });
  for (const t of stills) {
    await page.evaluate(t => seek(t), t);
    await page.screenshot({ path: path.join(dir, "stills", `frame-${t}.png`) });
  }
} else {
  const music = path.join(dir, "music.wav");
  if (spawnSync("python3", [path.join(dir, "music.py"), music], { stdio: "inherit" }).status !== 0) throw new Error("music.py failed");
  // volume brings the track to about -16 LUFS
  const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", "-i", music,
    "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p",
    "-af", "volume=-0.7dB", "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", path.join(dir, "dejadiff.mp4")],
    { stdio: ["pipe", "inherit", "inherit"] });
  const n = Math.round(duration * FPS);
  for (let f = 0; f < n; f++) {
    await page.evaluate(t => seek(t), f / FPS);
    const buf = await page.screenshot({ type: "jpeg", quality: 95, optimizeForSpeed: true });
    if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once("drain", r));
    if (f % 300 === 0) console.log(`frame ${f}/${n}`);
  }
  ff.stdin.end();
  await new Promise(r => ff.on("close", r));
}
await browser.close();
