// Fetches every curated source page and checks that each documented quote is a substring of the page's full extracted text.
// Usage: npm run check:quotes [-- --no-write]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeText } from "../src/server/evidence";
import { extractFullText } from "../src/server/extract";
import { createSafeFetch, type Fetcher } from "../src/server/safeFetch";
import { evidenceList } from "../src/shared/guide";

export interface QuoteReport {
  slug: string;
  missing: { sourceId: string; url?: string; quote: string }[];
  unfetchable: string[];
}

/** Check one curated guide (plain JSON object) against its live source pages. */
export async function checkGuideQuotes(g: any, fetcher: Fetcher): Promise<QuoteReport> {
  const report: QuoteReport = { slug: g.slug, missing: [], unfetchable: [] };
  const texts = new Map<string, string | null>();
  for (const s of g.sources) {
    try {
      const r = await fetcher(s.url, { timeoutMs: 15000 });
      const t = r.status < 400 && r.text !== null ? normalizeText(extractFullText(r.text, r.contentType)) : null;
      texts.set(s.id, t);
      if (t === null) report.unfetchable.push(`${g.slug} ${s.id} ${s.url} (status ${r.status})`);
    } catch (e) {
      texts.set(s.id, null);
      report.unfetchable.push(`${g.slug} ${s.id} ${s.url} (${(e as Error).message})`);
    }
  }
  for (const ev of evidenceList(g)) {
    if (ev.tag !== "documented") continue;
    for (const r of ev.sources ?? []) {
      const text = texts.get(r.sourceId);
      if (!text || !text.includes(normalizeText(r.quote))) {
        report.missing.push({ sourceId: r.sourceId, url: g.sources.find((s: any) => s.id === r.sourceId)?.url, quote: r.quote });
      }
    }
  }
  return report;
}

async function main(): Promise<void> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const write = !process.argv.includes("--no-write");
  const today = new Date().toISOString().slice(0, 10);
  const gdir = join(root, "content", "guides");
  let failures = 0;
  const unfetchable: string[] = [];
  for (const f of readdirSync(gdir).filter((x) => x.endsWith(".json")).sort()) {
    const g = JSON.parse(readFileSync(join(gdir, f), "utf8").replace(/^\uFEFF/, ""));
    const rep = await checkGuideQuotes(g, createSafeFetch({ maxFetches: 40 }));
    unfetchable.push(...rep.unfetchable);
    for (const m of rep.missing) console.error(`MISSING ${g.slug} ${m.sourceId} ${m.url}\n   "${m.quote}"`);
    failures += rep.missing.length;
    if (rep.missing.length === 0 && rep.unfetchable.length === 0) {
      g.checkedAt = today;
      for (const ev of evidenceList(g)) if (ev.tag === "documented") ev.checkedAt = today;
      if (write) writeFileSync(join(gdir, f), JSON.stringify(g, null, 2) + "\n");
      console.log(`ok ${g.slug}: all documented quotes found`);
    }
  }
  if (unfetchable.length) {
    console.warn("\nPages that could not be fetched (not silently accepted):");
    for (const u of unfetchable) console.warn("  " + u);
  }
  if (failures || unfetchable.length) {
    console.error(`\n${failures} quote(s) missing, ${unfetchable.length} page(s) unfetchable`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
