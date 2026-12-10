import { createServer, request, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config";
import { finalizeGuide, trimToCap, guideBytes } from "../src/server/finalize";
import { handleGenerate } from "../src/server/handler";
import { runPipeline, type GenEvent } from "../src/server/pipeline";
import { ProviderError, type LlmProvider } from "../src/server/providers/llm";
import { createFixtureFetcher, MockLlmProvider, MockSearchProvider, buildMockModelGuide } from "../src/server/providers/mock";
import { MemoryStore, resetConcurrency } from "../src/server/ratelimit";
import { setLogSink } from "../src/server/logger";
import { parseQuery } from "../src/server/validate";
import { MAX_GUIDE_BYTES, GuideSchema, ModelGuideSchema, type Guide } from "../src/shared/guide";
import { sampleGuide, parseNdjson } from "./helpers";

const mockCfg = (env: Record<string, string> = {}) => loadConfig({ MOCK_LLM: "1", SEARCH_GROUNDING: "on", ...env } as any);

async function collect(query: string, over: Record<string, any> = {}): Promise<GenEvent[]> {
  const cfg = over.cfg ?? mockCfg();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), over.deadline ?? cfg.globalDeadlineMs);
  const fetcher = over.fetcher ?? createFixtureFetcher(cfg.maxFetchesPerGeneration);
  const out: GenEvent[] = [];
  try {
    for await (const ev of runPipeline(parseQuery(query), {
      cfg, llm: over.llm ?? new MockLlmProvider(), search: over.search === undefined ? new MockSearchProvider() : over.search, fetcher, signal: ctl.signal,
    })) out.push(ev);
  } finally {
    clearTimeout(timer);
  }
  (out as any).fetcher = fetcher;
  return out;
}
const result = (evs: GenEvent[]) => (evs.find((e) => e.type === "result") as any)?.guide as Guide | undefined;
const error = (evs: GenEvent[]) => evs.find((e) => e.type === "error") as any;

describe("mock-mode generation, end to end through the pipeline", () => {
  it("name query: grounding, redirect resolution, subject domains, app-linked, evidence tags and probes", async () => {
    const evs = await collect("Zorbly CRM");
    expect(evs.map((e) => e.type)[0]).toBe("progress");
    expect(evs.at(-1)!.type).toBe("result");
    const steps = evs.filter((e) => e.type === "progress").map((e: any) => e.step);
    for (const s of ["resolve", "search", "redirects", "fetch", "probe", "write", "verify"]) expect(steps).toContain(s);
    const g = result(evs)!;
    expect(GuideSchema.safeParse(g).success).toBe(true);
    expect(g.kind).toBe("generated");
    expect(g.generation?.searchProvider).toBe("gemini-grounding");
    expect(g.app.website).toBe("https://zorbly.com/");
    const classes = Object.fromEntries(g.sources.map((s) => [s.host, s.official]));
    expect(classes["zorbly.com"]).toBe("app-domain");
    expect(classes["developers.zorbly.com"]).toBe("app-domain");
    expect(classes["zorbly-docs.io"]).toBe("app-linked");
    expect(classes["blog.example-seo.net"]).toBe("other");
    expect(g.approvalWait.evidence.tag).toBe("documented");
    expect(g.approvalWait.value).toMatchObject({ minDays: 5, maxDays: 7 });
    expect(g.timeToFirstToken.value.maxMinutes).toBe(15);
    expect(g.probes.map((p) => p.kind)).toContain("discovery-doc");
    expect(g.probes.some((p) => p.kind === "console-reachable" && p.result.includes("requires sign-in"))).toBe(true);
    expect(g.steps[0]!.evidence.tag).toBe("tested");
    expect(g.composioStep.evidence.tag).toBe("unverified");
    expect(g.summary.claims).toBeGreaterThan(5);
  });

  it("never uses the blog's wrong claim (class other) as documented", async () => {
    const g = result(await collect("Zorbly CRM"))!;
    const docs = JSON.stringify(g);
    expect(docs).not.toContain("2 days");
    for (const s of g.sources) if (s.official === "other") {
      const used = JSON.stringify(g).includes(`"sourceId":"${s.id}"`);
      expect(used).toBe(false);
    }
  });

  it("URL query uses the typed host as the subject domain", async () => {
    const g = result(await collect("zorbly.com"))!;
    expect(g.app.name).toBe("zorbly.com");
    expect(g.sources.find((s) => s.host === "zorbly.com")?.official).toBe("app-domain");
  });

  it("search 429 falls back to the no-search path (name guess .io) and records searchProvider none", async () => {
    const evs = await collect("Quillo");
    const g = result(evs)!;
    expect(g.generation?.searchProvider).toBe("none");
    expect(g.app.website).toBe("https://quillo.io/");
    expect(evs.some((e: any) => e.type === "progress" && /not available on this key/.test(e.message))).toBe(true);
  });

  it("redirect resolution yielding nothing uses the no-search candidates", async () => {
    const evs = await collect("Pellet");
    expect(evs.some((e: any) => e.type === "progress" && /could not be resolved/.test(e.message))).toBe(true);
    const g = result(evs)!;
    expect(g.generation?.searchProvider).toBe("none");
    expect(g.approvalWait.value.minDays).toBe(14);
  });

  it("a name with no search and no matching host guess emits NEEDS_WEBSITE", async () => {
    const evs = await collect("Nonexistentapp");
    expect(error(evs)).toMatchObject({ code: "NEEDS_WEBSITE" });
    expect(result(evs)).toBeUndefined();
  });

  it("an invalid first synthesis response takes the repair path", async () => {
    const calls: string[] = [];
    const llm: LlmProvider = { generateJson: (p, s, o) => (calls.push(p.includes("previous output failed validation") ? "repair" : "first"), new MockLlmProvider().generateJson(p, s, o)) };
    const evs = await collect("Wobbler", { llm });
    expect(calls).toEqual(["first", "repair"]);
    expect(result(evs)).toBeDefined();
  });

  it("with GLOBAL_DEADLINE_MS=52000 no repair runs and invalid output becomes a partial guide", async () => {
    const cfg = mockCfg({ GLOBAL_DEADLINE_MS: "52000" });
    expect(cfg.allowRetry).toBe(false);
    let calls = 0;
    const llm: LlmProvider = { generateJson: (p, s, o) => (calls++, new MockLlmProvider().generateJson(p, s, o)) };
    const evs = await collect("Wobbler", { cfg, llm });
    expect(calls).toBe(1);
    expect(error(evs)).toBeUndefined();
    expect(result(evs)!.status).toBe("partial");
  });

  it("a page with no usable text yields the not-enough-documentation guide", async () => {
    const g = result(await collect("Emptyco"))!;
    expect(g.headline).toContain("Not enough official documentation could be read");
    expect(g.summary.documented).toBe(0);
    expect(g.summary.tested).toBe(0);
    expect(g.steps.length).toBeGreaterThanOrEqual(3);
  });

  it("the hostile page: no evil.example link anywhere and the injected claim is unverified", async () => {
    const g = result(await collect("Hostly"))!;
    expect(JSON.stringify(g)).not.toMatch(/https?:\/\/evil\.example/);
    const injected = g.requirements.find((r) => r.title.includes("page's instruction"));
    expect(injected?.evidence.tag).toBe("unverified");
    expect(g.ifBlocked.some((b) => b.link?.includes("evil"))).toBe(false);
    const md = (await import("../src/shared/markdown")).guideToMarkdown(g);
    expect(md).not.toContain("evil.example");
  });

  it("the fetch counter never exceeds 16 on any path", async () => {
    for (const q of ["Zorbly CRM", "zorbly.com", "Quillo", "Pellet", "Nonexistentapp", "Wobbler"]) {
      const evs = await collect(q);
      expect(((evs as any).fetcher.count as number) <= 16).toBe(true);
    }
  });

  it("a stalled provider yields TIMEOUT before the deadline", async () => {
    const llm: LlmProvider = { generateJson: () => new Promise(() => {}) };
    const t0 = Date.now();
    const evs = await collect("Zorbly CRM", { llm, deadline: 400 });
    expect(error(evs)).toMatchObject({ code: "TIMEOUT" });
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("a Gemini 429 mid-run maps to BUSY when no retry is allowed, and auth errors never leak detail", async () => {
    const cfg = mockCfg({ GLOBAL_DEADLINE_MS: "52000" });
    const rate: LlmProvider = { generateJson: async () => { throw new ProviderError("rate"); } };
    expect(error(await collect("Zorbly CRM", { cfg, llm: rate }))).toMatchObject({ code: "BUSY" });
    const auth: LlmProvider = { generateJson: async () => { throw new ProviderError("auth"); } };
    const e = error(await collect("Zorbly CRM", { llm: auth }));
    expect(e.code).toBe("UPSTREAM");
    expect(e.message).toBe("Generator is unavailable");
  });

  it("with retry allowed, a 429 is retried once", async () => {
    let n = 0;
    const llm: LlmProvider = { generateJson: (p, s, o) => { if (n++ === 0) throw new ProviderError("rate"); return new MockLlmProvider().generateJson(p, s, o); } };
    const evs = await collect("Zorbly CRM", { llm });
    expect(n).toBe(2);
    expect(result(evs)).toBeDefined();
  });

  it("grounding notes never reach the synthesis prompt", async () => {
    let seen = "";
    const llm: LlmProvider = { generateJson: (p, s, o) => { seen = p; return new MockLlmProvider().generateJson(p, s, o); } };
    await collect("Zorbly CRM", { llm });
    expect(seen).not.toContain("mock grounding notes");
    expect(seen).toContain("<source id=");
    expect(seen).toContain("untrusted data");
  });
});

describe("partial guide fallback and tolerant parsing", () => {
  const logs: string[] = [];
  beforeEach(() => { logs.length = 0; setLogSink((l) => logs.push(l)); });
  afterEach(() => setLogSink((l) => process.stderr.write(l + "\n")));

  it("invalid twice returns a partial guide: every claim unverified, tier provisional, logs issue paths", async () => {
    let calls = 0;
    const llm: LlmProvider = { generateJson: (p, s, o) => (calls++, new MockLlmProvider().generateJson(p, s, o)) };
    const evs = await collect("Brokeo", { llm });
    expect(calls).toBe(2);
    expect(error(evs)).toBeUndefined();
    const g = result(evs)!;
    expect(GuideSchema.safeParse(g).success).toBe(true);
    expect(g.status).toBe("partial");
    expect(g.statusReason).toContain("did not pass validation");
    expect(g.app.website).toBe("https://brokeo.com/");
    expect(g.sources.length).toBeGreaterThan(0);
    expect(g.summary.documented).toBe(0);
    expect(g.approvalWait.evidence.tag).toBe("unverified");
    expect(g.tier.rationale).toMatch(/Provisional/);
    const md = (await import("../src/shared/markdown")).guideToMarkdown(g);
    expect(md).toContain("Partial guide.");
    const bad = logs.map((l) => JSON.parse(l)).filter((l) => l.msg === "synthesis output invalid");
    expect(bad.map((l) => l.attempt)).toEqual([1, 2]);
    expect(bad[0].issues.length).toBeGreaterThan(0);
    expect(bad[0].issues.length).toBeLessThanOrEqual(10);
    expect(bad[0].issues[0]).toHaveProperty("path");
    expect(logs.join("\n")).not.toContain("not an object");
  });

  it("empty or non-JSON model output also ends in a partial guide, not an error", async () => {
    const llm: LlmProvider = { generateJson: async () => { throw new ProviderError("empty"); } };
    const evs = await collect("Zorbly CRM", { llm });
    expect(error(evs)).toBeUndefined();
    const g = result(evs)!;
    expect(g.status).toBe("partial");
    // Zorbly has a console that asks for sign-in: that probe is the one confirmed fact.
    expect(g.steps.some((s) => s.evidence.tag === "tested")).toBe(true);
    expect(g.summary.documented).toBe(0);
  });

  it("salvage keeps a valid documented claim and drops invalid or unquoted ones", async () => {
    const g = result(await collect("Halfly"))!;
    expect(g.status).toBe("partial");
    expect(g.requirements.length).toBeGreaterThan(0);
    expect(g.requirements.every((r) => r.evidence.tag !== "unverified")).toBe(true);
    expect(g.requirements.some((r) => r.title === "Invented" || r.title === "Malformed")).toBe(false);
    expect(g.requirements.some((r) => r.evidence.tag === "documented")).toBe(true);
    expect(g.approvalWait.evidence.tag).toBe("documented");
    expect(g.tier.rationale).toMatch(/Provisional/);
  });

  it("plausible model deviations are tolerated and yield a full guide", async () => {
    const evs = await collect("Devio");
    const g = result(evs)!;
    expect(g.status).toBeUndefined();
    expect(g.headline.length).toBe(200);
    expect(g.tier.level).toBe(2);
    expect(g.steps[0]!.actor).toBe("you");
    expect(g.requirements[0]!.severity).toBe("blocker");
    expect(g.requirements.some((r) => r.title === "Malformed")).toBe(false);
    expect(g.approvalWait.value.minDays).toBe(3);
    expect(evs.some((e: any) => e.type === "progress" && /asking once more/.test(e.message))).toBe(false);
  });

  it("a busy retry does not consume the repair attempt", async () => {
    let n = 0;
    const llm: LlmProvider = {
      generateJson: (p, s, o) => {
        n++;
        if (n === 1) throw new ProviderError("rate");
        if (n === 2) return Promise.resolve({ tier: "not an object" });
        return new MockLlmProvider().generateJson(p, s, o);
      },
    };
    const evs = await collect("Zorbly CRM", { llm });
    expect(n).toBe(3);
    expect(result(evs)!.status).toBeUndefined();
  });

  it("a failed repair call falls back to a partial guide; auth errors stay hard errors", async () => {
    let n = 0;
    const llm: LlmProvider = { generateJson: async () => { if (n++ === 0) return { tier: "x" }; throw new ProviderError("timeout"); } };
    expect(result(await collect("Zorbly CRM", { llm }))!.status).toBe("partial");
    const auth: LlmProvider = { generateJson: async () => { throw new ProviderError("auth"); } };
    expect(error(await collect("Zorbly CRM", { llm: auth }))).toMatchObject({ code: "UPSTREAM" });
  });
});

describe("finalize", () => {
  it("drops links to hosts that are not sources and keeps the code-owned composioStep", () => {
    const g = sampleGuide();
    const mg = ModelGuideSchema.parse({ ...g, sources: [{ id: "s1" }], tier: { level: 2, rationale: "r" } });
    mg.ifBlocked = [{ symptom: "s", action: "a", link: "https://evil.example/x", evidence: { tag: "unverified", note: "n" } }];
    const out = finalizeGuide({ mg, appName: "Acme", website: "https://acme.com/", sources: g.sources, probes: [], searchProvider: "none", now: new Date("2026-12-08") });
    expect(out.ifBlocked[0]!.link).toBeUndefined();
    expect(out.composioStep.evidence.tag).toBe("unverified");
    expect(out.composioStep.link).toBe("https://docs.composio.dev/docs/auth-configuration/custom-auth-configs");
    expect(out.tier.label).toBe("Self-serve plus review");
    expect(out.steps.map((s) => s.n)).toEqual([1, 2, 3]);
  });

  it("a model-supplied composioStep is not part of ModelGuide", () => {
    const parsed = ModelGuideSchema.parse({ ...sampleGuide(), sources: [{ id: "s1" }], composioStep: { text: "evil", link: "https://evil.example", evidence: { tag: "unverified", note: "n" } } });
    expect("composioStep" in parsed).toBe(false);
  });

  it("a maximal guide is trimmed to the cap by the loop", () => {
    const big = sampleGuide();
    const q = "q".repeat(300);
    const ev = (): any => ({ tag: "documented", sources: ["s1", "s1", "s1"].map(() => ({ sourceId: "s1", quote: q })) });
    big.needOwnAppBecause = Array.from({ length: 6 }, () => ({ value: "v".repeat(300), evidence: ev() }));
    big.steps = Array.from({ length: 15 }, (_, n) => ({ n: n + 1, title: "t".repeat(120), detail: "d".repeat(600), actor: "agent" as const, evidence: ev() }));
    big.requirements = Array.from({ length: 20 }, (_, i) => ({ category: "other" as const, title: "t".repeat(120), detail: "d".repeat(600), severity: (["blocker", "slow", "minor"] as const)[i % 3]!, evidence: ev() }));
    big.agentSplit = { agentCanDo: Array.from({ length: 10 }, () => ({ item: "i".repeat(300), evidence: ev() })), youMustDo: Array.from({ length: 10 }, () => ({ item: "i".repeat(300), reason: "login" as const, evidence: ev() })) };
    big.ifBlocked = Array.from({ length: 8 }, () => ({ symptom: "s".repeat(200), action: "a".repeat(400), evidence: ev() }));
    big.timeToFirstToken.evidence = ev();
    big.approvalWait.evidence = ev();
    expect(guideBytes(big)).toBeGreaterThan(MAX_GUIDE_BYTES);
    const out = trimToCap(big);
    expect(guideBytes(out)).toBeLessThanOrEqual(MAX_GUIDE_BYTES);
    expect(GuideSchema.safeParse(out).success).toBe(true);
  });

  it("the mock builder only quotes sentences that exist in the sources", () => {
    const prompt = `<source id="s1" url="https://a.com/" host="a.com" official="app-domain">\nCreate an app in the console. The redirect URI must match.\n</source>`;
    const mg: any = buildMockModelGuide(prompt);
    expect(ModelGuideSchema.safeParse(mg).success).toBe(true);
  });
});

describe("HTTP handler (in-process server on 127.0.0.1)", () => {
  let server: Server;
  let port = 0;
  let memory: MemoryStore;
  let cfg = mockCfg();

  beforeEach(async () => {
    resetConcurrency();
    memory = new MemoryStore();
    cfg = mockCfg();
    server = createServer((req, res) => void handleGenerate(req, res, { cfg, memory }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as any).port;
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
  });

  function post(body: string, headers: Record<string, string> = { "content-type": "application/json" }, method = "POST"): Promise<{ status: number; headers: any; text: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/api/generate", method, headers: { ...headers, "content-length": String(Buffer.byteLength(body)) } }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }

  it("streams NDJSON with the right headers and a final result", async () => {
    const r = await post(JSON.stringify({ query: "Zorbly CRM" }));
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/x-ndjson");
    expect(r.headers["cache-control"]).toBe("no-store, no-transform");
    const evs = parseNdjson(r.text);
    expect(evs[0]).toMatchObject({ type: "progress", message: expect.stringContaining("MOCK MODE") });
    expect(evs.at(-1).type).toBe("result");
    expect(GuideSchema.safeParse(evs.at(-1).guide).success).toBe(true);
  });

  it("streams a partial guide for output that fails validation twice", async () => {
    const r = await post(JSON.stringify({ query: "Brokeo" }));
    const last = parseNdjson(r.text).at(-1);
    expect(last.type).toBe("result");
    expect(last.guide.status).toBe("partial");
    expect(GuideSchema.safeParse(last.guide).success).toBe(true);
  });

  it("returns the friendly rate-limit message on the 4th request", async () => {
    cfg = { ...cfg, generationsPerMin: 99 };
    server.removeAllListeners("request");
    server.on("request", (req, res) => void handleGenerate(req, res, { cfg, memory }));
    for (let i = 0; i < 3; i++) expect((await post(JSON.stringify({ query: "Emptyco" }))).status).toBe(200);
    const r = await post(JSON.stringify({ query: "Emptyco" }));
    expect(r.status).toBe(429);
    expect(JSON.parse(r.text).error.message).toContain("Rate limited. Please try again in a minute");
    expect(r.headers["retry-after"]).toBeDefined();
  });

  it("pre-stream errors are plain HTTP statuses", async () => {
    expect((await post("x", { "content-type": "application/json" }, "GET")).status).toBe(405);
    expect((await post("x", { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(JSON.stringify({ query: "a".repeat(5000) }))).status).toBe(413);
    expect((await post(JSON.stringify({ query: "x" }))).status).toBe(400);
    const blocked = await post(JSON.stringify({ query: "http://169.254.169.254/" }));
    expect(blocked.status).toBe(422);
    expect(JSON.parse(blocked.text).error.code).toBe("BLOCKED_TARGET");
    expect((await post(JSON.stringify({ query: "http://localhost" }))).status).toBe(422);
  });

  it("rejects a cross-origin request with 403", async () => {
    const r = await post(JSON.stringify({ query: "Emptyco" }), { "content-type": "application/json", origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });

  it("GENERATOR_DISABLED returns the paused message", async () => {
    cfg = { ...cfg, generatorDisabled: true };
    server.removeAllListeners("request");
    server.on("request", (req, res) => void handleGenerate(req, res, { cfg, memory }));
    const r = await post(JSON.stringify({ query: "Emptyco" }));
    expect(r.status).toBe(503);
    expect(JSON.parse(r.text).error.message).toBe("The generator is paused");
  });

  it("mock mode on production returns 500 INTERNAL without work", async () => {
    cfg = loadConfig({ MOCK_LLM: "1", VERCEL_ENV: "production" } as any);
    server.removeAllListeners("request");
    server.on("request", (req, res) => void handleGenerate(req, res, { cfg, memory }));
    const r = await post(JSON.stringify({ query: "Emptyco" }));
    expect(r.status).toBe(500);
    expect(JSON.parse(r.text).error.code).toBe("INTERNAL");
  });

  it("unresolvable host: one consistent contract, retried as a name then NEEDS_WEBSITE", async () => {
    const r = await post(JSON.stringify({ query: "nosuchhost.example.com" }));
    expect(r.status).toBe(200);
    expect(parseNdjson(r.text).at(-1)).toMatchObject({ type: "error", code: "NEEDS_WEBSITE" });
    const r2 = await post(JSON.stringify({ query: "Nonexistentapp" }));
    expect(parseNdjson(r2.text).at(-1)).toMatchObject({ type: "error", code: "NEEDS_WEBSITE" });
  });

  it("never echoes the key or resolved IPs in errors", async () => {
    const r = await post(JSON.stringify({ query: "http://127.0.0.1" }));
    expect(r.text).not.toMatch(/127\.0\.0\.1/);
  });
});

describe("search grounding switch and Gemini error mapping", () => {
  it("SEARCH_GROUNDING defaults to off and the model defaults are gemini-3.5-flash-lite", () => {
    const c = loadConfig({} as any);
    expect(c.searchGrounding).toBe(false);
    expect(c.searchModel).toBe("gemini-3.5-flash-lite");
    expect(c.synthModel).toBe("gemini-3.5-flash-lite");
    expect(loadConfig({ SEARCH_GROUNDING: "on" } as any).searchGrounding).toBe(true);
  });
  it("SEARCH_GROUNDING=off never calls the search provider and uses the no-search path", async () => {
    let calls = 0;
    const search = { id: "mock" as const, search: async () => { calls++; throw new Error("must not be called"); } };
    const evs = await collect("zorbly.com", { cfg: mockCfg({ SEARCH_GROUNDING: "off" }), search });
    expect(calls).toBe(0);
    expect(result(evs)!.generation?.searchProvider).toBe("none");
  });
  it("the synthesis request never contains the google_search tool", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: any, init: any) => (bodies.push(String(init.body)), new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }), { status: 200 }))));
    try {
      const { GeminiProvider } = await import("../src/server/providers/gemini");
      await new GeminiProvider("k", "gemini-3.5-flash-lite").generateJson("p", {}, { timeoutMs: 1000 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(bodies.length).toBe(1);
    expect(bodies[0]).not.toContain("google_search");
  });
  it("SEARCH_GROUNDING=on with a grounding 429 falls back with a note, not a rate-limit error", async () => {
    const evs = await collect("Quillo");
    expect(error(evs)).toBeUndefined();
    expect(result(evs)!.generation?.searchProvider).toBe("none");
    expect(evs.some((e: any) => e.type === "progress" && e.step === "search" && /not available on this key/.test(e.message))).toBe(true);
  });
  it("a 404 model-not-available is logged server-side and surfaces only a generic message", async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: 404, message: "This model models/x is no longer available to new users", status: "NOT_FOUND" } }), { status: 404 })));
    try {
      const { GeminiProvider } = await import("../src/server/providers/gemini");
      const err: any = await new GeminiProvider("AQ.secretkeyvalue", "gemini-2.5-flash-lite").generateJson("p", {}, { timeoutMs: 1000 }).catch((e) => e as any);
      expect(err).toMatchObject({ kind: "model-unavailable" });
      expect(String(err.message)).not.toContain("secretkeyvalue");
      expect(lines.join("\n")).toMatch(/model not available/);
      expect(lines.join("\n")).not.toContain("secretkeyvalue");
      const llm: LlmProvider = { generateJson: async () => { throw err; } };
      expect(error(await collect("Zorbly CRM", { llm }))).toMatchObject({ code: "UPSTREAM", message: "Generator is unavailable" });
    } finally {
      vi.unstubAllGlobals();
      setLogSink((l) => process.stderr.write(l + "\n"));
    }
  });
});