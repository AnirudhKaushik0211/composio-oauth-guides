// Reading helper for curated research: fetch a page through the SSRF-safe fetcher and print sentences matching a regex.
// Usage: npm run peek -- <url> [regex] [maxHits]
import { writeFileSync } from "node:fs";
import { extractFullText } from "../src/server/extract";
import { createSafeFetch } from "../src/server/safeFetch";

const [url, pattern, max] = process.argv.slice(2);
if (!url) {
  console.error("usage: peek <url> [regex] [maxHits]");
  process.exit(2);
}
const r = await createSafeFetch()(url, { timeoutMs: 20000 });
console.log(`status ${r.status} ${r.contentType} final ${r.url}`);
if (r.text === null) process.exit(0);
const text = extractFullText(r.text, r.contentType);
if (process.env.PEEK_DUMP) writeFileSync(process.env.PEEK_DUMP, text);
console.log(`text length ${text.length}`);
if (!pattern) {
  console.log(text.slice(0, 1500));
} else {
  const re = new RegExp(pattern, "i");
  const sentences = text.split(/(?<=[.!?])\s+/);
  let n = 0;
  for (const s of sentences) {
    if (re.test(s) && s.length < 500) {
      console.log("- " + s);
      if (++n >= Number(max ?? 15)) break;
    }
  }
}
