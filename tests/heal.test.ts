import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { truncateText, urlWithin } from "../src/server/clamp";
import { finalizeGuide, finalizeGuideSafe, notEnoughDocsModel, type FinalizeInput } from "../src/server/finalize";
import { healDraft } from "../src/server/heal";
import { setLogSink } from "../src/server/logger";
import { GuideSchema, type Probe, type Source } from "../src/shared/guide";
import { sampleGuide } from "./helpers";

const NOW = new Date("2026-12-10T00:00:00.000Z");
const at = NOW.toISOString();
const src = (id: string, url: string, over: Partial<Source> = {}): Source => ({
  id, url, title: "Docs", fetchedAt: at, host: new URL(url).hostname, official: "app-domain", ...over,
});
const probe = (id: string, url: string): Probe => ({ id, kind: "page-reachable", url, result: "status 200", status: 200, at });
const longUrl = (host: string) => `https://${host}/${"a".repeat(600)}`;

function input(over: Partial<FinalizeInput> = {}): FinalizeInput {
  return {
    mg: notEnoughDocsModel("Acme"),
    appName: "Acme",
    website: "https://acme.com/",
    sources: [src("s1", "https://acme.com/docs")],
    probes: [],
    searchProvider: "none",
    now: NOW,
    partial: { reason: "partial" },
    ...over,
  };
}
const valid = (g: unknown) => expect(GuideSchema.safeParse(g).success).toBe(true);

describe("clamps", () => {
  it("truncates on a word boundary with an ellipsis, never past the cap", () => {
    const t = truncateText("alpha beta gamma delta", 14);
    expect(t).toBe("alpha beta…");
    expect(t.length).toBeLessThanOrEqual(14);
    expect(truncateText("short", 14)).toBe("short");
  });
  it("drops over-long URLs instead of truncating them", () => {
    expect(urlWithin(longUrl("acme.com"), 500)).toBeUndefined();
    expect(urlWithin("http://acme.com/", 500)).toBeUndefined();
    expect(urlWithin("https://acme.com/x", 500)).toBe("https://acme.com/x");
  });
});

describe("partial guide is always valid", () => {
  let logs: string[] = [];
  beforeEach(() => { logs = []; setLogSink((l) => logs.push(l)); });
  afterEach(() => setLogSink((l) => process.stderr.write(l + "\n")));

  it("an over-long probe URL is dropped at creation, the guide validates strictly", () => {
    const g = finalizeGuide(input({ probes: [probe("p1", "https://acme.com/ok"), probe("p2", longUrl("acme.com"))] }));
    valid(g);
    expect(g.probes.map((p) => p.id)).toEqual(["p1"]);
  });

  it("an over-long source URL drops the source and the claim that quoted it becomes unverified; a long title is cut", () => {
    const mg = notEnoughDocsModel("Acme");
    mg.requirements = [{
      category: "other", title: "Quote", detail: "d", severity: "slow",
      evidence: { tag: "documented", sources: [{ sourceId: "s2", quote: "some verbatim quote" }] },
    }];
    const g = finalizeGuideSafe(input({
      mg,
      sources: [src("s1", "https://acme.com/docs", { title: "word ".repeat(80) }), src("s2", longUrl("acme.com"))],
    }));
    valid(g);
    expect(g.sources.map((s) => s.id)).toEqual(["s1"]);
    expect(g.sources[0]!.title.length).toBeLessThanOrEqual(200);
    expect(g.sources[0]!.title.endsWith("…")).toBe(true);
    expect(g.requirements[0]!.evidence.tag).toBe("unverified");
    expect(JSON.stringify(g)).not.toContain("aaaaaaaaaa");
  });

  it("a quote over 300 characters is dropped with its evidence, never truncated", () => {
    const mg = notEnoughDocsModel("Acme");
    mg.requirements = [{
      category: "other", title: "Quote", detail: "d", severity: "slow",
      evidence: { tag: "documented", sources: [{ sourceId: "s1", quote: "q".repeat(301) }] },
    }];
    const g = finalizeGuideSafe(input({ mg }));
    valid(g);
    expect(g.requirements[0]!.evidence.tag).toBe("unverified");
    expect(JSON.stringify(g)).not.toContain("qqqq");
  });

  it("a salvaged item that violates a cap is healed by path and logged", () => {
    const mg = notEnoughDocsModel("Acme");
    mg.requirements = [{
      category: "other", title: "Long", detail: "word ".repeat(200), severity: "slow",
      evidence: { tag: "unverified", note: "n" },
    }];
    mg.headline = "h ".repeat(200);
    const g = finalizeGuideSafe(input({ mg, appName: "App ".repeat(60) }));
    valid(g);
    expect(g.requirements[0]!.detail.length).toBeLessThanOrEqual(600);
    expect(g.headline.length).toBeLessThanOrEqual(200);
    expect(g.app.name.length).toBeLessThanOrEqual(100);
    expect(g.status).toBe("partial");
  });

  it("a long statusReason-free self-heal logs paths and messages without page text", () => {
    const mg = notEnoughDocsModel("Acme");
    mg.requirements = [{
      category: "other", title: "Long", detail: "SECRETPAGETEXT ".repeat(60), severity: "slow",
      evidence: { tag: "unverified", note: "n" },
    }];
    finalizeGuideSafe(input({ mg }));
    const line = logs.map((l) => JSON.parse(l)).find((l) => l.msg === "guide self-heal");
    expect(line.issues[0]).toHaveProperty("path", "requirements.0.detail");
    expect(line.issues.length).toBeLessThanOrEqual(10);
    expect(logs.join("\n")).not.toContain("SECRETPAGETEXT");
  });

  it("needs more than one self-heal round: a dropped source orphans the quote, which the next round downgrades", () => {
    const base = sampleGuide();
    const draft: any = structuredClone(base);
    draft.sources.push(src("s2", longUrl("acme.com")));
    draft.requirements = [{
      category: "other", title: "Quote", detail: "d", severity: "slow",
      evidence: { tag: "documented", sources: [{ sourceId: "s2", quote: "verbatim" }] },
    }];
    draft.steps[2].actor = "you"; // needs a why: dropped, then refilled to the three-step minimum
    expect(GuideSchema.safeParse(draft).success).toBe(false);
    const g = healDraft(draft, { fillerSteps: () => notEnoughDocsModel("Acme").steps.map((s) => structuredClone(s)) });
    expect(g).not.toBeNull();
    valid(g);
    expect(g!.sources.map((s) => s.id)).toEqual(["s1"]);
    expect(g!.requirements[0]!.evidence.tag).toBe("unverified");
    expect(g!.steps).toHaveLength(3);
  });

  it("when self-heal cannot fix the draft, a minimal guide of code-owned fields is returned", () => {
    const mg = notEnoughDocsModel("Acme");
    (mg.tier as any).level = 5; // unfixable by dropping optional fields or items
    const g = finalizeGuideSafe(input({ mg, sources: [src("s1", "https://acme.com/docs"), src("s2", longUrl("acme.com"))] }));
    valid(g);
    expect(g.status).toBe("partial");
    expect(g.app).toEqual({ name: "Acme", website: "https://acme.com/" });
    expect(g.requirements).toEqual([]);
    expect(g.needOwnAppBecause).toEqual([]);
    expect(g.ifBlocked).toEqual([]);
    expect(g.probes).toEqual([]);
    expect(g.sources.map((s) => s.id)).toEqual(["s1"]);
    expect(g.summary.documented).toBe(0);
    expect(logs.some((l) => JSON.parse(l).msg === "guide self-heal failed, returning minimal guide")).toBe(true);
  });
});
