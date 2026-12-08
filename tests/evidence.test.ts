import { describe, expect, it } from "vitest";
import { applyEvidenceRules, numbersFromQuotes, probeFits, type EvSource } from "../src/server/evidence";
import { allowlistProviders, normalizeName, providerForHost, providerForName } from "../src/server/official-hosts";
import { classifyUrl, domainLabel, linkedDomains, subjectDomainsForName, type Subject } from "../src/server/sources";
import { quoteMentionsTopic, TOPIC_KEYWORDS } from "../src/server/topic-keywords";
import { ModelGuideSchema, type ModelGuide, type Probe } from "../src/shared/guide";

const unv = (note = "n") => ({ tag: "unverified" as const, note });
const doc = (quote: string, sourceId = "s1") => ({ tag: "documented" as const, sources: [{ sourceId, quote }] });

function model(over: Partial<ModelGuide> = {}): ModelGuide {
  return ModelGuideSchema.parse({
    tier: { level: 2, rationale: "r" },
    headline: "h",
    timeToFirstToken: { value: { minMinutes: null, maxMinutes: null, text: "Not documented by the provider" }, evidence: unv() },
    approvalWait: { value: { required: "unknown", minDays: null, maxDays: null, text: "Not documented by the provider" }, evidence: unv() },
    needOwnAppBecause: [],
    steps: [1, 2, 3].map((n) => ({ n, title: "t", detail: "d", actor: "agent", evidence: unv() })),
    requirements: [],
    agentSplit: { agentCanDo: [], youMustDo: [] },
    ifBlocked: [],
    sources: [{ id: "s1" }],
    ...over,
  });
}
const src = (text: string, official: EvSource["official"] = "allowlist", id = "s1"): Map<string, EvSource> => new Map([[id, { id, official, text }]]);
const run = (g: ModelGuide, text: string, official: EvSource["official"] = "allowlist", probes: Probe[] = []) =>
  applyEvidenceRules(g, { sources: src(text, official), probes, declared: new Set(["s1"]) });

const req = (category: any, quote: string) => ({ category, title: "t", detail: "d", severity: "minor" as const, evidence: doc(quote) });

describe("quote checking", () => {
  const text = "Apps must be   approved by an admin.\nThe “redirect URI” must match — exactly.";
  it("keeps a verbatim quote, tolerant of whitespace, quote marks and dashes", () => {
    const g = run(model({ requirements: [req("redirect-uri", 'The "redirect URI" must match - exactly.')] }), text);
    expect(g.requirements[0]!.evidence.tag).toBe("documented");
  });
  it("downgrades a quote that is not on the page", () => {
    const g = run(model({ requirements: [req("redirect-uri", "The redirect URI is optional.")] }), text);
    expect(g.requirements[0]!.evidence).toMatchObject({ tag: "unverified", note: "quote not found in a fetched page" });
  });
  it("downgrades claims whose only source class is other", () => {
    const g = run(model({ requirements: [req("redirect-uri", "The “redirect URI” must match")] }), text, "other");
    expect(g.requirements[0]!.evidence).toMatchObject({ tag: "unverified", note: "no official source" });
  });
  it("ignores source ids the model did not declare", () => {
    const m = model({ requirements: [req("redirect-uri", "The “redirect URI” must match")], sources: [] });
    const g = applyEvidenceRules(m, { sources: src(text), probes: [], declared: new Set() });
    expect(g.requirements[0]!.evidence.tag).toBe("unverified");
  });
  it("a documented claim with no quote becomes unverified", () => {
    const g = run(model({ steps: [1, 2, 3].map((n) => ({ n, title: "t", detail: "d", actor: "agent" as const, evidence: { tag: "documented" as const } })) }), text);
    expect(g.steps[0]!.evidence.tag).toBe("unverified");
  });
  it("model-supplied unverified without a note gets one", () => {
    const g = run(model({ steps: [1, 2, 3].map((n) => ({ n, title: "t", detail: "d", actor: "agent" as const, evidence: { tag: "unverified" as const } })) }), text);
    expect(g.steps[0]!.evidence.note).toBeTruthy();
  });
  it("keeps at most 3 sources per claim", () => {
    const sources = new Map<string, EvSource>(["s1", "s2", "s3", "s4"].map((id) => [id, { id, official: "allowlist" as const, text: "redirect q" }]));
    const m = model({
      requirements: [{ category: "redirect-uri", title: "t", detail: "d", severity: "minor", evidence: { tag: "documented", sources: ["s1", "s2", "s3"].map((id) => ({ sourceId: id, quote: "redirect q" })) } }],
      sources: ["s1", "s2", "s3", "s4"].map((id) => ({ id })),
    });
    const g = applyEvidenceRules(m, { sources, probes: [], declared: new Set(["s1", "s2", "s3", "s4"]) });
    expect(g.requirements[0]!.evidence.sources).toHaveLength(3);
  });
});

describe("topic keywords (one pass and one fail per table row)", () => {
  const rows: Record<string, [string, string]> = {
    "requirement:redirect-uri": ["The callback URL is registered.", "Pricing is free."],
    "requirement:scopes": ["Request only the scopes you need.", "Pricing is free."],
    "requirement:app-review": ["Your app must pass review.", "Pricing is free."],
    "requirement:business-verification": ["Business verification is required.", "Pricing is free."],
    "requirement:paid-plan": ["A paid plan is required.", "Apps are easy."],
    "requirement:rate-limit": ["The rate limit is 100 per minute.", "Apps are easy."],
    "requirement:token-lifetime": ["Tokens expire after one hour.", "Apps are easy."],
    "requirement:user-cap": ["Limited to 100 users.", "Apps are easy."],
    approvalWait: ["Approval takes days.", "Apps are easy."],
  };
  it.each(Object.entries(rows))("%s", (kind, [pass, fail]) => {
    expect(quoteMentionsTopic(pass, TOPIC_KEYWORDS[kind]!)).toBe(true);
    expect(quoteMentionsTopic(fail, TOPIC_KEYWORDS[kind]!)).toBe(false);
  });
  it("multi-word entries match only as a contiguous phrase", () => {
    expect(quoteMentionsTopic("The app is in testing mode now.", ["testing mode"])).toBe(true);
    expect(quoteMentionsTopic("mode of testing", ["testing mode"])).toBe(false);
    expect(quoteMentionsTopic("testing   mode", ["testing mode"])).toBe(true);
  });
  it("matches the underscore form", () => {
    expect(quoteMentionsTopic("Send a redirect_uri parameter", ["redirect_uri"])).toBe(true);
  });
  it("a real quote about another topic is downgraded for a keyworded kind", () => {
    const g = run(model({ requirements: [req("scopes", "Pricing is free for everyone.")] }), "Pricing is free for everyone.");
    expect(g.requirements[0]!.evidence).toMatchObject({ tag: "unverified", note: "quote does not mention the topic" });
  });
  it("kinds without keywords get no relevance check", () => {
    const g = run(model({ requirements: [req("other", "Pricing is free for everyone.")] }), "Pricing is free for everyone.");
    expect(g.requirements[0]!.evidence.tag).toBe("documented");
  });
});

describe("numeric rule", () => {
  const ttft = (v: any, quote: string) => model({ timeToFirstToken: { value: v, evidence: doc(quote) } });
  const aw = (v: any, quote: string) => model({ approvalWait: { value: v, evidence: doc(quote) } });
  it("30 minutes stays documented", () => {
    const g = run(ttft({ minMinutes: null, maxMinutes: 30, text: "About 30 minutes" }, "about 30 minutes"), "You get a token in about 30 minutes.");
    expect(g.timeToFirstToken.evidence.tag).toBe("documented");
    expect(g.timeToFirstToken.value.maxMinutes).toBe(30);
  });
  it("an hour is 60 minutes and half an hour is 30", () => {
    expect([...numbersFromQuotes(["It takes an hour."]).minutes]).toEqual([60]);
    expect([...numbersFromQuotes(["half an hour"]).minutes]).toEqual([30]);
  });
  it("two weeks supports 14 days", () => {
    const g = run(aw({ required: "yes", minDays: 14, maxDays: 14, text: "Two weeks" }, "Approval takes two weeks"), "Approval takes two weeks.");
    expect(g.approvalWait.evidence.tag).toBe("documented");
    expect(g.approvalWait.value.minDays).toBe(14);
  });
  it("3-5 business days supports 3 and 5", () => {
    const g = run(aw({ required: "yes", minDays: 3, maxDays: 5, text: "3-5 business days" }, "Review takes 3-5 business days"), "Review takes 3-5 business days.");
    expect(g.approvalWait.evidence.tag).toBe("documented");
  });
  it("an invented number is wiped: numbers null, fixed text, unverified", () => {
    const g = run(aw({ required: "yes", minDays: 5, maxDays: 7, text: "5-7 days" }, "review takes time"), "The review takes time.");
    expect(g.approvalWait.value).toMatchObject({ minDays: null, maxDays: null, text: "Not documented by the provider" });
    expect(g.approvalWait.evidence).toMatchObject({ tag: "unverified", note: "number not found in quote" });
  });
  it("the same fail case for time to first token", () => {
    const g = run(ttft({ minMinutes: 5, maxMinutes: 10, text: "5 to 10 minutes" }, "setup is quick"), "setup is quick");
    expect(g.timeToFirstToken.value).toMatchObject({ minMinutes: null, maxMinutes: null, text: "Not documented by the provider" });
    expect(g.timeToFirstToken.evidence.note).toBe("number not found in quote");
  });
  it("an invented digit in text fails even when the fields are null", () => {
    const g = run(ttft({ minMinutes: null, maxMinutes: null, text: "about 45 minutes" }, "about 30 minutes"), "about 30 minutes");
    expect(g.timeToFirstToken.evidence.tag).toBe("unverified");
  });
  it("minute fields cannot be backed by a day quote", () => {
    const g = run(ttft({ minMinutes: 14, maxMinutes: 14, text: "x" }, "two weeks"), "two weeks");
    expect(g.timeToFirstToken.evidence.tag).toBe("unverified");
  });
  it("all-null numbers with no digits only get rules 1 to 5", () => {
    const g = run(aw({ required: "no", minDays: null, maxDays: null, text: "No review needed" }, "No review is needed"), "No review is needed here.");
    expect(g.approvalWait.evidence.tag).toBe("documented");
  });
});

describe("tested evidence and the probe table", () => {
  const probes: Probe[] = [
    { id: "p1", kind: "discovery-doc", url: "https://a.com/x", result: "found; fields present: authorization_endpoint, token_endpoint", at: "t" },
    { id: "p2", kind: "discovery-doc", url: "https://a.com/y", result: "found; fields present: scopes_supported", at: "t" },
    { id: "p3", kind: "console-reachable", url: "https://a.com/apps", result: "requires sign-in (status 200)", at: "t" },
    { id: "p4", kind: "console-reachable", url: "https://a.com/apps2", result: "status 200", at: "t" },
    { id: "p5", kind: "page-reachable", url: "https://a.com/docs", result: "status 200", at: "t" },
  ];
  const t = (probeId: string) => ({ tag: "tested" as const, probeId });
  const pass: [string, any][] = [
    ["redirect-uri requirement with authorization_endpoint", { requirements: [{ category: "redirect-uri", title: "t", detail: "d", severity: "minor", evidence: t("p1") }] }],
    ["scopes requirement with scopes_supported", { requirements: [{ category: "scopes", title: "t", detail: "d", severity: "minor", evidence: t("p2") }] }],
    ["other requirement with console probe", { requirements: [{ category: "other", title: "t", detail: "d", severity: "minor", evidence: t("p4") }] }],
    ["you step with requires sign-in", { steps: [1, 2, 3].map((n) => ({ n, title: "t", detail: "d", actor: "you" as const, why: "login", evidence: t("p3") })) }],
    ["youMustDo login with requires sign-in", { agentSplit: { agentCanDo: [], youMustDo: [{ item: "i", reason: "login", evidence: t("p3") }] } }],
    ["ifBlocked with page-reachable", { ifBlocked: [{ symptom: "s", action: "a", evidence: t("p5") }] }],
  ];
  it.each(pass)("allows %s", (_n, over) => {
    const g = run(model(over), "x", "allowlist", probes);
    const all = [...g.requirements, ...g.steps, ...g.ifBlocked].map((x: any) => x.evidence).concat(g.agentSplit.youMustDo.map((x) => x.evidence));
    expect(all.some((e) => e.tag === "tested")).toBe(true);
  });
  const fail: [string, any][] = [
    ["page-reachable on a scopes requirement", { requirements: [{ category: "scopes", title: "t", detail: "d", severity: "minor", evidence: t("p5") }] }],
    ["scopes requirement with a probe lacking scopes_supported", { requirements: [{ category: "scopes", title: "t", detail: "d", severity: "minor", evidence: t("p1") }] }],
    ["you step without requires sign-in", { steps: [1, 2, 3].map((n) => ({ n, title: "t", detail: "d", actor: "you" as const, why: "login", evidence: t("p4") })) }],
    ["unknown probe id", { requirements: [{ category: "other", title: "t", detail: "d", severity: "minor", evidence: t("p99") }] }],
    ["agent step", { steps: [1, 2, 3].map((n) => ({ n, title: "t", detail: "d", actor: "agent" as const, evidence: t("p3") })) }],
  ];
  it.each(fail)("downgrades %s", (_n, over) => {
    const g = run(model(over), "x", "allowlist", probes);
    const all = [...g.requirements, ...g.steps].map((x: any) => x.evidence);
    expect(all.some((e) => e.tag === "tested")).toBe(false);
    expect(all.some((e) => e.note === "probe kind does not fit claim")).toBe(true);
  });
  it("probeFits mirrors the table", () => {
    expect(probeFits({ kind: "ifBlocked" }, probes[4])).toBe(true);
    expect(probeFits({ kind: "ifBlocked" }, probes[0])).toBe(false);
  });
});

describe("official hosts and source classes", () => {
  it.each([
    "https://gist.github.com/x/y", "https://github.com/someuser/somerepo", "https://sites.google.com/site/x", "https://docs.google.com/document/d/1",
    "https://learn.microsoft.com/answers/questions/1", "https://support.google.com/a/thread/1", "https://someone.github.io/docs", "http://docs.github.com/en",
  ])("%s is never on the allowlist", (u) => expect(allowlistProviders(u)).toEqual([]));

  it("matches exact hosts and path prefixes", () => {
    expect(allowlistProviders("https://docs.github.com/en/apps")).toEqual(["github"]);
    expect(allowlistProviders("https://github.com/login/oauth/authorize")).toEqual(["github"]);
    expect(allowlistProviders("https://support.google.com/cloud/answer/13463073")).toEqual(["google"]);
    expect(allowlistProviders("https://learn.microsoft.com/en-us/entra/identity")).toEqual(["microsoft"]);
    expect(allowlistProviders("https://learn.microsoft.com/en-us/linkedin/x")).toEqual(["linkedin"]);
  });

  const github: Subject = { provider: "github", domains: ["github.com"], typedUrl: false };
  const other: Subject = { provider: null, domains: ["acme.com"], typedUrl: false };
  it("allowlist is bound to the subject provider", () => {
    expect(classifyUrl("https://docs.github.com/en/x", github, null).official).toBe("allowlist");
    expect(classifyUrl("https://docs.github.com/en/x", other, null).official).toBe("other");
    expect(classifyUrl("https://docs.github.com/en/x", { ...other, provider: "slack" }, null).official).toBe("other");
  });

  it("a page on an attacker host carrying a real quote never yields allowlist", () => {
    expect(classifyUrl("https://evil.example/docs.github.com", github, null).official).toBe("other");
    expect(classifyUrl("https://docs.github.com.evil.example/x", github, null).official).toBe("other");
  });

  it("N() and name matching", () => {
    expect(normalizeName("Zoho CRM")).toBe("zoho");
    expect(normalizeName("Zoho")).toBe("zoho");
    expect(normalizeName("Node API")).toBe("node");
    expect(normalizeName("A CRM")).toBe("acrm");
    expect(domainLabel("zoho.com")).toBe("zoho");
    expect(subjectDomainsForName("Zoho CRM", ["https://www.zoho.com/crm/", "https://zoho-fans.com/x"])).toEqual(["zoho.com"]);
    expect(subjectDomainsForName("Shopify", ["https://shopify.dev/docs", "https://shopify.com/", "https://help.shopify.com/"].reverse()).sort()).toEqual(["shopify.com", "shopify.dev"]);
    expect(subjectDomainsForName("slack", ["https://slack-docs.xyz/", "https://slackdocs.com/"])).toEqual([]);
    expect(subjectDomainsForName("slack", ["https://api.slack.com/x"])).toEqual(["slack.com"]);
  });

  it("alias tables", () => {
    expect(providerForName("Gmail")).toBe("google");
    expect(providerForName("GitHub OAuth")).toBe("github");
    expect(providerForName("Zorbly")).toBeNull();
    expect(providerForHost("docs.github.com")).toBe("github");
    expect(providerForHost("example.com")).toBeNull();
  });

  it("app-domain, app-linked and deny list", () => {
    const home = "https://acme.com/";
    const linked = linkedDomains(home, ["https://developers.acme.io/x", "https://github.com/acme", "https://acme.com/y", "http://insecure.io/"], ["acme.com"]);
    expect([...linked.keys()]).toEqual(["acme.io"]);
    const s: Subject = { provider: null, domains: ["acme.com"], typedUrl: false };
    expect(classifyUrl("https://developers.acme.com/oauth", s, linked).official).toBe("app-domain");
    expect(classifyUrl("https://developers.acme.io/oauth", s, linked)).toEqual({ official: "app-linked", linkedFrom: "acme.com" });
    expect(classifyUrl("https://developers.acme.io/oauth", s, null).official).toBe("other");
    expect(classifyUrl("https://github.com/acme", s, linked).official).toBe("other");
  });

  it("at most 10 linked domains", () => {
    const links = Array.from({ length: 15 }, (_, i) => `https://d${i}.example${i}.com/`);
    expect(linkedDomains("https://acme.com/", links, ["acme.com"]).size).toBe(10);
  });
});
