import { describe, expect, it } from "vitest";
import { z } from "zod";
import { allowedUrl } from "../src/shared/allowed-url";
import { checkVerificationEntry, countEvidence, GuideSchema, ModelGuideSchema, resolvePointer } from "../src/shared/guide";
import { guideToMarkdown, escapeMd } from "../src/shared/markdown";
import { sampleGuide, unv } from "./helpers";

const doc = (sourceId = "s1", quote = "q") => ({ tag: "documented" as const, sources: [{ sourceId, quote }] });
const parse = (g: unknown) => GuideSchema.safeParse(g);
const msgs = (g: unknown) => {
  const r = parse(g);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("Guide schema", () => {
  it("accepts a valid guide", () => {
    expect(parse(sampleGuide()).success).toBe(true);
  });

  it("documented needs a source that exists", () => {
    const g = sampleGuide();
    g.steps[0]!.evidence = doc("s9");
    expect(msgs(g).join()).toContain("unknown sourceId");
    g.steps[0]!.evidence = { tag: "documented" };
    expect(msgs(g).join()).toContain("at least one source");
    g.steps[0]!.evidence = doc("s1");
    expect(parse(g).success).toBe(true);
  });

  it("unverified needs a note", () => {
    const g = sampleGuide();
    g.steps[0]!.evidence = { tag: "unverified" };
    expect(msgs(g).join()).toContain("needs a note");
  });

  it("tested: generated needs an existing probeId, curated needs a logId, never both", () => {
    const g = sampleGuide();
    g.steps[0]!.evidence = { tag: "tested", probeId: "p1" };
    expect(msgs(g).join()).toContain("existing probeId");
    g.probes = [{ id: "p1", kind: "page-reachable", url: "https://acme.com/docs", result: "status 200", at: "2026-12-08" }];
    expect(parse(g).success).toBe(true);
    g.steps[0]!.evidence = { tag: "tested", probeId: "p1", logId: "v1" };
    expect(msgs(g).join()).toContain("exactly one");
    const c = sampleGuide({ kind: "curated", slug: "acme" });
    c.steps[0]!.evidence = { tag: "tested", probeId: "p1" };
    expect(msgs(c).join()).toContain("needs a logId");
    c.steps[0]!.evidence = { tag: "tested", logId: "v-acme-01" };
    expect(parse(c).success).toBe(true);
  });

  it("an actor 'you' step needs a why", () => {
    const g = sampleGuide();
    g.steps[0]!.actor = "you";
    expect(msgs(g).join()).toContain("need a why");
    g.steps[0]!.why = "login";
    expect(parse(g).success).toBe(true);
  });

  it("tier label must match the level", () => {
    const g = sampleGuide();
    g.tier.label = "Easy self-serve";
    expect(msgs(g).join()).toContain("tier.label");
  });

  it("approval required without numbers is only allowed when unverified", () => {
    const g = sampleGuide();
    g.approvalWait = { value: { required: "yes", minDays: null, maxDays: null, text: "review" }, evidence: doc() };
    expect(msgs(g).join()).toContain("only allowed when unverified");
    g.approvalWait.evidence = unv();
    expect(parse(g).success).toBe(true);
  });

  it("URL fields must satisfy allowedUrl", () => {
    const g = sampleGuide();
    g.ifBlocked = [{ symptom: "s", action: "a", link: "https://evil.example/x", evidence: unv() }];
    expect(msgs(g).join()).toContain("URL not allowed");
    g.ifBlocked[0]!.link = "https://acme.com/other/path";
    expect(parse(g).success).toBe(true);
  });

  it("enforces string, array and step caps", () => {
    const g = sampleGuide();
    g.headline = "x".repeat(201);
    expect(parse(g).success).toBe(false);
    const g2 = sampleGuide();
    g2.steps = g2.steps.slice(0, 2);
    expect(parse(g2).success).toBe(false);
    const g3 = sampleGuide();
    g3.steps[0]!.evidence = { tag: "documented", sources: [1, 2, 3, 4].map(() => ({ sourceId: "s1", quote: "q" })) };
    expect(parse(g3).success).toBe(false);
    const g4 = sampleGuide();
    g4.steps[0]!.evidence = doc("s1", "q".repeat(301));
    expect(parse(g4).success).toBe(false);
  });

  it("source urls must be https without userinfo", () => {
    const g = sampleGuide();
    g.sources[0]!.url = "http://acme.com/docs";
    expect(msgs(g).join()).toContain("https");
  });
});

describe("countEvidence", () => {
  it("counts every location and ignores headline and tier.rationale", () => {
    const g = sampleGuide();
    g.needOwnAppBecause = [{ value: "x", evidence: doc() }];
    g.requirements = [{ category: "other", title: "t", detail: "d", severity: "minor", evidence: doc() }];
    g.agentSplit.agentCanDo = [{ item: "i", evidence: unv() }];
    g.agentSplit.youMustDo = [{ item: "i", reason: "login", evidence: unv() }];
    g.ifBlocked = [{ symptom: "s", action: "a", evidence: unv() }];
    // 2 headline numbers + 1 need + 3 steps + 1 req + 2 split + 1 blocked + composio = 11
    const c = countEvidence(g);
    expect(c.claims).toBe(11);
    expect(c.documented).toBe(2);
    expect(c.tested).toBe(0);
    expect(c.unverified).toBe(9);
  });
});

describe("ModelGuide and the Gemini JSON Schema", () => {
  it("derives a JSON Schema that never mentions code-owned fields", () => {
    const schema = z.toJSONSchema(ModelGuideSchema);
    const text = JSON.stringify(schema);
    expect(text).not.toContain("logId");
    expect(text).not.toContain("checkedAt");
    expect(text).not.toContain("composioStep");
  });
  it("matches the pinned snapshot", () => {
    expect(JSON.stringify(z.toJSONSchema(ModelGuideSchema), null, 1)).toMatchSnapshot();
  });
  it("rejects model-supplied code-owned fields at the top level", () => {
    const g = sampleGuide();
    const base = ModelGuideSchema.parse({ ...g, sources: [{ id: "s1" }] });
    expect("composioStep" in base).toBe(false);
    expect("summary" in base).toBe(false);
  });
});

describe("allowedUrl", () => {
  const g = sampleGuide();
  it("same host with a different path passes", () => expect(allowedUrl("https://acme.com/anything", g)).toBe(true));
  it("always-allowed composio docs passes", () => expect(allowedUrl("https://docs.composio.dev/x", g)).toBe(true));
  it.each(["https://evil.example/", "http://acme.com/", "https://u:p@acme.com/", "javascript:alert(1)", "not a url"])("%s fails", (u) => {
    expect(allowedUrl(u, g)).toBe(false);
  });
});

describe("markdown export", () => {
  it("escapes link syntax, code and HTML-looking text", () => {
    const e = escapeMd("a](http://x) `c` <script>alert(1)</script>");
    expect(e).not.toContain("](");
    expect(e).not.toContain("<script>");
    expect(e).toContain("\\]");
    expect(e).toContain("\\`");
  });
  it("renders only allowed links", () => {
    const g = sampleGuide();
    g.ifBlocked = [{ symptom: "s", action: "a", link: "https://acme.com/x", evidence: unv() }];
    const md = guideToMarkdown(g);
    expect(md).toContain("(https://acme.com/x)");
    g.headline = "[click](https://evil.example)";
    expect(guideToMarkdown(g)).not.toContain("](https://evil.example)");
  });
});

describe("verification helpers", () => {
  it("resolves JSON pointers", () => {
    expect(resolvePointer({ a: [{ b: 1 }] }, "/a/0/b")).toBe(1);
    expect(resolvePointer({ a: 1 }, "/a/1")).toBeUndefined();
  });
  it("applies the corrected and could-not-verify rules", () => {
    const base = { id: "v", guideSlug: "x", kind: "claim-check" as const, date: "2026-12-08", claimRef: "/a" };
    expect(checkVerificationEntry({ ...base, outcome: "corrected" })).toHaveLength(1);
    expect(checkVerificationEntry({ ...base, outcome: "corrected", before: "b", after: "a" })).toHaveLength(0);
    expect(checkVerificationEntry({ ...base, outcome: "could-not-verify" })).toHaveLength(1);
  });
});
