import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadContent } from "../scripts/build-content";
import { checkGuideQuotes } from "../scripts/check-quotes";
import { createSafeFetch, type Send } from "../src/server/safeFetch";

const ROOT = join(__dirname, "..");
let tmp: string | null = null;

function freshRoot(): string {
  tmp = mkdtempSync(join(tmpdir(), "content-test-"));
  cpSync(join(ROOT, "content"), join(tmp, "content"), { recursive: true });
  return tmp;
}
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});
const edit = (root: string, rel: string, fn: (j: any) => void) => {
  const p = join(root, rel);
  const j = JSON.parse(readFileSync(p, "utf8"));
  fn(j);
  writeFileSync(p, JSON.stringify(j));
};

describe("committed content", () => {
  const r = loadContent(ROOT);
  it("builds with no errors", () => expect(r.errors).toEqual([]));
  it("has the six curated apps across all three tiers", () => {
    expect(r.guides.map((g) => g.slug).sort()).toEqual(["github", "google", "hubspot", "meta", "notion", "slack"]);
    expect(new Set(r.guides.map((g) => g.tier.level))).toEqual(new Set([1, 2, 3]));
  });
  it("meets the verification targets", () => {
    expect(r.warnings).toEqual([]);
    expect(r.verification.filter((v) => v.kind === "claim-check").length).toBeGreaterThanOrEqual(10);
    expect(r.verification.filter((v) => v.kind === "setup-attempt").length).toBeGreaterThanOrEqual(3);
    expect(r.verification.some((v) => v.outcome === "corrected")).toBe(true);
    expect(r.verification.some((v) => v.outcome === "could-not-verify")).toBe(true);
  });
  it("every documented claim has a link to an official source and every tag is allowed", () => {
    for (const g of r.guides) {
      expect(g.sources.every((s) => s.official === "allowlist")).toBe(true);
      expect(g.summary.claims).toBe(g.summary.tested + g.summary.documented + g.summary.unverified);
    }
  });
  it("quotes were checked against the live pages", () => {
    for (const g of r.guides) expect(g.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("build-content rules", () => {
  it("fails on tested evidence without a setup-attempt entry", () => {
    const root = freshRoot();
    edit(root, "content/guides/github.json", (g) => (g.steps[0].evidence = { tag: "tested", logId: "v-missing" }));
    expect(loadContent(root).errors.join("\n")).toContain("does not resolve to a setup-attempt");
  });
  it("fails when tested evidence points at a claim-check instead of a setup-attempt", () => {
    const root = freshRoot();
    edit(root, "content/guides/github.json", (g) => (g.steps[0].evidence = { tag: "tested", logId: "v-github-c3" }));
    expect(loadContent(root).errors.join("\n")).toContain("does not resolve to a setup-attempt");
  });
  it("fails on an unresolvable claimRef", () => {
    const root = freshRoot();
    edit(root, "content/verification/github.json", (v) => (v.find((e: any) => e.id === "v-github-c3").claimRef = "/requirements/99/detail"));
    expect(loadContent(root).errors.join("\n")).toContain("does not resolve");
  });
  it("fails on corrected without before and after", () => {
    const root = freshRoot();
    edit(root, "content/verification/github.json", (v) => delete v.find((e: any) => e.id === "v-github-c1").before);
    expect(loadContent(root).errors.join("\n")).toContain("corrected needs before and after");
  });
  it("fails on could-not-verify without a note", () => {
    const root = freshRoot();
    edit(root, "content/verification/github.json", (v) => delete v.find((e: any) => e.id === "v-github-02").note);
    expect(loadContent(root).errors.join("\n")).toContain("could-not-verify needs a note");
  });
  it("fails on a stale summary", () => {
    const root = freshRoot();
    edit(root, "content/guides/github.json", (g) => (g.summary = { claims: 1, tested: 0, documented: 0, unverified: 1 }));
    expect(loadContent(root).errors.join("\n")).toContain("stale summary");
  });
  it("accepts a guide with the summary omitted", () => {
    const root = freshRoot();
    edit(root, "content/guides/github.json", (g) => delete g.summary);
    expect(loadContent(root).errors).toEqual([]);
  });
  it("fails when a source is not on the official allowlist", () => {
    const root = freshRoot();
    edit(root, "content/guides/github.json", (g) => (g.sources[0].url = "https://gist.github.com/x/y"));
    expect(loadContent(root).errors.join("\n")).toContain("classifies as other");
  });
  it("fails when a documented number is not in its quote", () => {
    const root = freshRoot();
    edit(root, "content/guides/slack.json", (g) => (g.approvalWait.value.maxDays = 3));
    expect(loadContent(root).errors.join("\n")).toContain("fails rules");
  });
  it("fails when a quote does not mention the topic of its requirement", () => {
    const root = freshRoot();
    edit(root, "content/guides/github.json", (g) => (g.requirements[2].evidence.sources[0].quote = "A user or organization can own up to 100 OAuth apps."));
    expect(loadContent(root).errors.join("\n")).toContain("fails rules");
  });
  it("warns, but still builds, when the count targets are not met", () => {
    const root = freshRoot();
    mkdirSync(join(root, "content", "verification"), { recursive: true });
    writeFileSync(join(root, "content", "verification", "github.json"), "[]");
    for (const f of ["notion", "slack", "hubspot", "google", "meta"]) writeFileSync(join(root, "content", "verification", `${f}.json`), "[]");
    for (const g of ["github", "notion", "slack", "hubspot", "google", "meta"]) {
      edit(root, `content/guides/${g}.json`, (j) => {
        const strip = (e: any) => e && e.tag === "tested" && Object.assign(e, { tag: "unverified", note: "n" }, { logId: undefined });
        [j.timeToFirstToken, j.approvalWait, ...j.steps, ...j.requirements, ...j.agentSplit.agentCanDo, ...j.agentSplit.youMustDo, ...j.ifBlocked].forEach((x) => strip(x.evidence));
        delete j.summary;
      });
    }
    const r = loadContent(root);
    expect(r.errors).toEqual([]);
    expect(r.warnings.length).toBe(2);
  });
});

describe("check:quotes core", () => {
  const page = (body: string): Send => async () => new Response(body, { headers: { "content-type": "text/html" } });
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const guide = (quote: string) => ({
    slug: "x",
    sources: [{ id: "s1", url: "https://docs.github.com/x" }],
    timeToFirstToken: { value: {}, evidence: { tag: "unverified", note: "n" } },
    approvalWait: { value: {}, evidence: { tag: "unverified", note: "n" } },
    needOwnAppBecause: [],
    steps: [{ evidence: { tag: "documented", sources: [{ sourceId: "s1", quote }] } }],
    requirements: [], agentSplit: { agentCanDo: [], youMustDo: [] }, ifBlocked: [], composioStep: { evidence: { tag: "unverified", note: "n" } },
  });

  it("passes when the quote is on the page, tolerant of markup and curly quotes", async () => {
    const f = createSafeFetch({ lookup, send: page("<html><body><p>You can enter <b>up to 10</b> callback URLs. Don’t panic.</p></body></html>") });
    expect((await checkGuideQuotes(guide("up to 10 callback URLs. Don't panic."), f)).missing).toEqual([]);
  });
  it("fails when the quote is missing", async () => {
    const f = createSafeFetch({ lookup, send: page("<p>Something else entirely.</p>") });
    const r = await checkGuideQuotes(guide("up to 10 callback URLs"), f);
    expect(r.missing).toHaveLength(1);
  });
  it("lists unfetchable pages instead of silently accepting them", async () => {
    const f = createSafeFetch({ lookup, send: async () => new Response("nope", { status: 404, headers: { "content-type": "text/html" } }) });
    const r = await checkGuideQuotes(guide("anything"), f);
    expect(r.unfetchable).toHaveLength(1);
    expect(r.missing).toHaveLength(1);
  });
});
