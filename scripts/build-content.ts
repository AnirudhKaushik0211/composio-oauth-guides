// Validates curated guides and the verification log, then emits public/content/*.json for the static frontend.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEvidenceRules } from "../src/server/evidence";
import { classifyUrl } from "../src/server/sources";
import {
  checkVerificationEntry, countEvidence, evidenceList, GuideSchema, resolvePointer, VerificationEntrySchema,
  type Guide, type VerificationEntry,
} from "../src/shared/guide";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface BuildResult {
  guides: Guide[];
  verification: VerificationEntry[];
  errors: string[];
  warnings: string[];
}

const EXAMPLES_REAL = ["Asana", "Linear", "Shopify", "Zoho CRM", "dropbox.com"];
const EXAMPLES_MOCK = ["Zorbly CRM", "hostly.com", "Quillo", "Pellet"];

function readJson(p: string): any {
  return JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
}

/** Pure validation of the content directory. Returns errors instead of throwing so tests can assert on them. */
export function loadContent(root: string = ROOT): BuildResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const guides: Guide[] = [];
  const verification: VerificationEntry[] = [];

  const gdir = join(root, "content", "guides");
  const vdir = join(root, "content", "verification");
  const gfiles = existsSync(gdir) ? readdirSync(gdir).filter((f) => f.endsWith(".json")).sort() : [];

  for (const f of existsSync(vdir) ? readdirSync(vdir).filter((x) => x.endsWith(".json")).sort() : []) {
    const arr = readJson(join(vdir, f));
    if (!Array.isArray(arr)) {
      errors.push(`${f}: verification file must be an array`);
      continue;
    }
    for (const raw of arr) {
      const p = VerificationEntrySchema.safeParse(raw);
      if (!p.success) errors.push(`${f}: ${p.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`);
      else {
        verification.push(p.data);
        errors.push(...checkVerificationEntry(p.data));
      }
    }
  }

  for (const f of gfiles) {
    const raw = readJson(join(gdir, f));
    const slug = f.replace(/\.json$/, "");
    const stored = raw.summary;
    // Authors may omit the summary; the build computes it. A stored summary must not be stale.
    const computed = countEvidence(raw);
    if (stored && JSON.stringify(stored) !== JSON.stringify(computed)) {
      errors.push(`${slug}: stale summary (stored ${JSON.stringify(stored)}, computed ${JSON.stringify(computed)})`);
    }
    raw.summary = computed;
    const p = GuideSchema.safeParse(raw);
    if (!p.success) {
      errors.push(`${slug}: ${p.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`);
      continue;
    }
    const g = p.data;
    if (g.kind !== "curated" || g.slug !== slug) errors.push(`${slug}: kind must be curated and slug must match the file name`);

    // Source class must be what code would compute for this provider.
    for (const s of g.sources) {
      const own = classifyUrl(s.url, { provider: slug, domains: [], typedUrl: false }, null).official;
      const co = classifyUrl(s.url, { provider: "composio", domains: [], typedUrl: false }, null).official;
      const cls = own === "allowlist" || co === "allowlist" ? "allowlist" : own;
      if (cls !== s.official) errors.push(`${slug}: source ${s.id} (${s.url}) is marked ${s.official} but classifies as ${cls}`);
      if (s.official !== "allowlist") errors.push(`${slug}: curated source ${s.id} is not on the official allowlist`);
    }

    // tested evidence must resolve to a setup-attempt for this guide
    for (const e of evidenceList(g)) {
      if (e.tag === "tested") {
        const hit = verification.find((v) => v.id === e.logId);
        if (!hit || hit.kind !== "setup-attempt" || hit.guideSlug !== slug) errors.push(`${slug}: tested evidence logId ${e.logId} does not resolve to a setup-attempt for this guide`);
      }
    }

    // The same relevance and numeric rules the generator uses, applied to the author's quotes.
    const ctxSources = new Map<string, { id: string; official: any; text: string }>();
    for (const s of g.sources) ctxSources.set(s.id, { id: s.id, official: s.official, text: "" });
    for (const e of evidenceList(g)) for (const r of e.sources ?? []) if (ctxSources.has(r.sourceId)) ctxSources.get(r.sourceId)!.text += " " + r.quote;
    const after = applyEvidenceRules(structuredClone(g) as any, { sources: ctxSources, probes: [] }) as unknown as Guide;
    const before = evidenceList(g);
    const out = evidenceList(after);
    before.forEach((e, i) => {
      if (e.tag === "documented" && out[i]!.tag !== "documented") errors.push(`${slug}: documented evidence #${i} fails rules: ${out[i]!.note}`);
    });
    if (JSON.stringify(after.timeToFirstToken.value) !== JSON.stringify(g.timeToFirstToken.value) && g.timeToFirstToken.evidence.tag === "documented") {
      errors.push(`${slug}: timeToFirstToken numbers not supported by quote`);
    }
    guides.push(g);
  }

  // claimRef must resolve in the guide
  for (const v of verification) {
    const g = guides.find((x) => x.slug === v.guideSlug);
    if (!g) {
      errors.push(`${v.id}: guideSlug ${v.guideSlug} has no guide`);
      continue;
    }
    if (v.kind === "claim-check" && v.claimRef && resolvePointer(g, v.claimRef) === undefined) errors.push(`${v.id}: claimRef ${v.claimRef} does not resolve`);
  }

  const checks = verification.filter((v) => v.kind === "claim-check");
  const attempts = verification.filter((v) => v.kind === "setup-attempt");
  const guidesWithChecks = new Set(checks.map((c) => c.guideSlug));
  if (checks.length < 10 || guidesWithChecks.size < 3) warnings.push(`claim-checks: ${checks.length} across ${guidesWithChecks.size} guides (target 10 across 3)`);
  if (attempts.length < 3) warnings.push(`setup attempts: ${attempts.length} (target 3)`);
  return { guides, verification, errors, warnings };
}

function minutesText(g: Guide): number | null {
  return g.timeToFirstToken.value.minMinutes;
}

export function buildContent(root: string = ROOT, mock = process.env.MOCK_LLM === "1"): BuildResult {
  const res = loadContent(root);
  if (res.errors.length) return res;
  const out = join(root, "public", "content");
  mkdirSync(out, { recursive: true });
  for (const g of res.guides) writeFileSync(join(out, `${g.slug}.json`), JSON.stringify(g));
  writeFileSync(
    join(out, "index.json"),
    JSON.stringify({
      mock,
      examples: mock ? EXAMPLES_MOCK : EXAMPLES_REAL,
      guides: res.guides.map((g) => ({
        slug: g.slug, name: g.app.name, tier: g.tier.level, ttft: g.timeToFirstToken.value.text,
        approval: g.approvalWait.value.text, headline: g.headline, minMinutes: minutesText(g),
      })),
    }),
  );
  const totals: Record<string, { confirmed: number; corrected: number; "could-not-verify": number }> = {};
  const names: Record<string, string> = {};
  for (const g of res.guides) {
    totals[g.slug] = { confirmed: 0, corrected: 0, "could-not-verify": 0 };
    names[g.slug] = g.app.name;
  }
  for (const v of res.verification) totals[v.guideSlug]![v.outcome]++;
  writeFileSync(join(out, "verification.json"), JSON.stringify({ entries: res.verification, totals, names }));
  return res;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildContent();
  for (const w of r.warnings) console.warn("warning:", w);
  if (r.errors.length) {
    for (const e of r.errors) console.error("error:", e);
    process.exit(1);
  }
  console.log(`content: ${r.guides.length} guides, ${r.verification.length} verification entries`);
}
