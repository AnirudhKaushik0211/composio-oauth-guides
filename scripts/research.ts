// Runs the generator pipeline for an app and writes a DRAFT guide to content/drafts/ (git-ignored).
// A human or reviewing agent then rewrites it from official docs. Usage: npm run research -- "Slack"
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/server/config";
import { providersFor } from "../src/server/handler";
import { runPipeline } from "../src/server/pipeline";
import { parseQuery } from "../src/server/validate";

const arg = process.argv.slice(2).join(" ").trim();
if (!arg) {
  console.error('usage: npm run research -- "<app name or website>"');
  process.exit(2);
}
const cfg = loadConfig();
const providers = providersFor(cfg, {});
if (!providers) {
  console.error("Set GEMINI_API_KEY (or MOCK_LLM=1) first.");
  process.exit(2);
}
const ctl = new AbortController();
setTimeout(() => ctl.abort(), cfg.globalDeadlineMs);
for await (const ev of runPipeline(parseQuery(arg), { cfg, llm: providers.llm, search: providers.search, fetcher: providers.fetcher, signal: ctl.signal })) {
  if (ev.type === "progress") console.log(`- ${ev.message}`);
  if (ev.type === "error") {
    console.error(`${ev.code}: ${ev.message}`);
    process.exit(1);
  }
  if (ev.type === "result") {
    const dir = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "content", "drafts");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${ev.guide.app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`);
    writeFileSync(file, JSON.stringify(ev.guide, null, 2));
    console.log(`draft written: ${file}`);
  }
}
