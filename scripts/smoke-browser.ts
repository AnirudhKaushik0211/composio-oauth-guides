// Headless browser check of the main pages against the local dev server in mock mode (no key, no network).
// Usage: npm run smoke:browser   (set BROWSER_PATH if Edge or Chrome is not in a default location)
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { buildContent } from "./build-content";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "http://127.0.0.1:5173";
const CANDIDATES = [
  process.env.BROWSER_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean) as string[];

const results: string[] = [];
function check(ok: boolean, what: string): void {
  results.push(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) process.exitCode = 1;
}

const exe = CANDIDATES.find((p) => existsSync(p));
if (!exe) {
  console.error("No Chromium-based browser found. Set BROWSER_PATH.");
  process.exit(2);
}

const built = buildContent(ROOT, true);
if (built.errors.length) {
  console.error(built.errors.join("\n"));
  process.exit(1);
}

const vite = spawn(process.execPath, [join(ROOT, "node_modules", "vite", "bin", "vite.js")], {
  cwd: ROOT,
  env: { ...process.env, MOCK_LLM: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let viteOut = "";
vite.stdout.on("data", (d) => (viteOut += d));
vite.stderr.on("data", (d) => (viteOut += d));

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + "/");
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("dev server did not start:\n" + viteOut);
}

const shots = join(ROOT, ".cache", "shots");
mkdirSync(shots, { recursive: true });

try {
  await waitForServer();
  check(/127\.0\.0\.1:5173/.test(viteOut) && !/0\.0\.0\.0|Network:/.test(viteOut), "dev server listens on 127.0.0.1 only");

  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 900 });
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(String(e)));
  // The 429 resource error is the expected rate-limit response.
  page.on("console", (m) => m.type() === "error" && !/status of 429/.test(m.text()) && problems.push(m.text()));

  // Home
  await page.goto(BASE + "/", { waitUntil: "networkidle0" });
  await page.waitForSelector(".card");
  const cards = await page.$$eval(".card", (els) => els.map((e) => e.textContent ?? ""));
  check(cards.length === 6, `home renders 6 library cards (got ${cards.length})`);
  check(await page.$eval("h1", (e) => /OAuth app approved/.test(e.textContent ?? "")), "home headline");
  check((await page.$$eval(".legend .chip", (e) => e.length)) === 3, "evidence legend shows three tags");
  await page.screenshot({ path: join(shots, "home.png") });

  // Every curated guide
  for (const g of built.guides) {
    await page.goto(`${BASE}/g/${g.slug}`, { waitUntil: "networkidle0" });
    await page.waitForSelector("article.guide h1");
    const info = await page.evaluate(() => ({
      h1: document.querySelector("article.guide h1")?.textContent ?? "",
      tier: document.querySelector(".tier")?.textContent ?? "",
      chips: document.querySelectorAll(".chip").length,
      documented: document.querySelectorAll(".chip-documented").length,
      steps: document.querySelectorAll("ol.steps > li").length,
      title: document.title,
      cols: document.querySelectorAll(".split .col").length,
      curated: !!document.querySelector(".banner-curated"),
    }));
    check(info.h1.length > 3 && info.tier.startsWith("Tier") && info.steps >= 3 && info.documented > 0 && info.cols === 2 && info.curated, `guide /g/${g.slug} renders (${info.h1}, ${info.tier}, ${info.steps} steps, ${info.chips} chips)`);
    check(info.title.includes("OAuth app setup guide"), `guide /g/${g.slug} sets the page title`);
    if (g.slug === "github") await page.screenshot({ path: join(shots, "github.png"), fullPage: true });
  }

  // An evidence chip expands to show the quote and source link
  await page.goto(`${BASE}/g/github`, { waitUntil: "networkidle0" });
  await page.click(".chip-documented");
  const quote = await page.$eval("details[open] blockquote", (e) => e.textContent ?? "");
  check(quote.length > 10, "evidence chip expands to a verbatim quote");

  // Verification log
  await page.goto(`${BASE}/verification`, { waitUntil: "networkidle0" });
  await page.waitForSelector(".verification h1");
  const v = await page.evaluate(() => ({
    corrected: document.querySelectorAll(".verification section:nth-of-type(1) li").length,
    rows: document.querySelectorAll("tbody tr").length,
  }));
  check(v.corrected >= 1 && v.rows === 6, `verification log lists corrections (${v.corrected}) and 6 guides`);
  await page.screenshot({ path: join(shots, "verification.png") });

  // Live generation in mock mode, through the real UI and the real streaming endpoint
  await page.goto(BASE + "/", { waitUntil: "networkidle0" });
  await page.type("#q", "Zorbly CRM");
  await page.click("button[type=submit]");
  await page.waitForSelector(".result article.guide", { timeout: 20000 });
  const gen = await page.evaluate(() => ({
    progress: [...document.querySelectorAll(".progress li")].map((l) => l.textContent ?? ""),
    banner: document.querySelector(".banner-generated")?.textContent ?? "",
    tested: document.querySelectorAll(".result .chip-tested").length,
    documented: document.querySelectorAll(".result .chip-documented").length,
    h1: document.querySelector(".result h1")?.textContent ?? "",
    buttons: [...document.querySelectorAll(".result .tools button")].map((b) => b.textContent),
    probes: document.body.textContent?.includes("Probes the generator ran") ?? false,
  }));
  check(gen.progress.length >= 6 && gen.progress[0]!.includes("MOCK MODE"), `generation streamed ${gen.progress.length} progress lines starting with the mock notice`);
  check(gen.banner.includes("Generated by an AI agent") && gen.h1.includes("Zorbly"), "generated guide renders with the AI-generated banner");
  check(gen.tested > 0 && gen.documented > 0 && gen.probes, `generated guide has tested (${gen.tested}), documented (${gen.documented}) chips and probes`);
  check(gen.buttons.includes("Copy as Markdown") && gen.buttons.includes("Download .md"), "export buttons are offered");
  await page.screenshot({ path: join(shots, "generated.png"), fullPage: true });

  // Rate limit message on the 4th generation (3 per 10 minutes per IP)
  for (const q of ["Emptyco", "Quillo"]) {
    await page.$eval("#q", (e) => ((e as HTMLInputElement).value = ""));
    await page.type("#q", q);
    await page.click("button[type=submit]");
    await page.waitForFunction(() => (document.querySelector("button[type=submit]") as HTMLButtonElement)?.textContent === "Generate guide", { timeout: 20000 });
  }
  await page.$eval("#q", (e) => ((e as HTMLInputElement).value = ""));
  await page.type("#q", "Pellet");
  await page.click("button[type=submit]");
  await page.waitForFunction(() => /Rate limited/.test(document.querySelector(".status")?.textContent ?? ""), { timeout: 20000 });
  const limited = await page.evaluate(() => ({ status: document.querySelector(".status")?.textContent ?? "", disabled: (document.querySelector("button[type=submit]") as HTMLButtonElement).disabled }));
  check(limited.status.includes("Rate limited. Please try again in a minute") && limited.disabled, "4th generation shows the friendly rate-limit message and disables the button");
  const libraryStillWorks = await page.goto(`${BASE}/g/slack`, { waitUntil: "networkidle0" }).then(() => page.$("article.guide h1"));
  check(Boolean(libraryStillWorks), "library stays usable while rate limited");

  check(problems.length === 0, `no page errors or console errors${problems.length ? ": " + problems.join(" | ") : ""}`);
  await browser.close();
} catch (e) {
  results.push(`FAIL ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  vite.kill();
  console.log(results.join("\n"));
}
