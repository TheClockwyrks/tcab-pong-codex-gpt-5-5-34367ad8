import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const proofDir = path.join(root, "proof");
const videoDir = path.join(proofDir, "video-temp");
await fs.mkdir(proofDir, { recursive: true });
await fs.mkdir(videoDir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const shotContext = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
});
const page = await shotContext.newPage();
page.on("console", (msg) => {
  if (msg.type() === "error") console.error(msg.text());
});

await page.goto("http://127.0.0.1:4173/", { waitUntil: "networkidle" });
await page.waitForFunction(() => Boolean(window.__carom));
await page.screenshot({ path: path.join(proofDir, "title.png") });

await page.evaluate(() => {
  window.__carom.reset({ seed: 7 });
  window.__carom.startMatch("versus");
  window.__carom.serve();
  window.__carom.setPaddle("left", { cy: 360, vy: 720 });
  window.__carom.setPaddle("right", { cy: 360, vy: -720 });
  window.__carom.setBall(0, { x: 180, y: 330, vx: 840, vy: 150, spin: 520 });
  window.__carom.step(25);
});
await page.screenshot({ path: path.join(proofDir, "gameplay.png") });

await page.evaluate(() => {
  window.__carom.reset({ seed: 11 });
  window.__carom.startMatch("versus");
  window.__carom.serve();
  window.__carom.setScore(10, 0);
  window.__carom.setBall(0, { x: 1275, y: 360, vx: 700, vy: 0, spin: 0 });
  window.__carom.step(4);
});
await page.screenshot({ path: path.join(proofDir, "game-over.png") });
await shotContext.close();

const videoContext = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
  recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
});
const videoPage = await videoContext.newPage();
await videoPage.goto("http://127.0.0.1:4173/", { waitUntil: "networkidle" });
await videoPage.waitForFunction(() => Boolean(window.__carom));
await videoPage.evaluate(() => {
  window.__carom.reset({ seed: 3 });
  window.__carom.startMatch("versus");
  window.__carom.serve();
  window.__carom.setPaddle("left", { cy: 360, vy: 0 });
  window.__carom.setPaddle("right", { cy: 360, vy: 0 });
  window.__carom.setBall(0, { x: 82, y: 360, vx: -850, vy: 0, spin: 0 });
  window.__carom.setAutoStep(true);
});
await videoPage.waitForTimeout(4300);
await videoContext.close();
await browser.close();

const files = await fs.readdir(videoDir);
const webm = files.find((file) => file.endsWith(".webm"));
if (!webm) throw new Error("Playwright did not produce a WebM recording");
await fs.rename(path.join(videoDir, webm), path.join(proofDir, "rally.webm"));
await fs.rm(videoDir, { recursive: true, force: true });
