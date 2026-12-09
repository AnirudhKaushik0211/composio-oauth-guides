import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig, type Config } from "./config.js";
import { log } from "./logger.js";
import { runPipeline, type GenEvent } from "./pipeline.js";
import { GeminiGroundedSearch, GeminiProvider } from "./providers/gemini.js";
import type { LlmProvider } from "./providers/llm.js";
import { createFixtureFetcher, MockLlmProvider, MockSearchProvider, mockLookup } from "./providers/mock.js";
import type { SearchProvider } from "./providers/search.js";
import { admit, MemoryStore, type RateStore } from "./ratelimit.js";
import { BlockedTargetError, checkHostResolvable, createSafeFetch, DnsError, type Fetcher, type Lookup } from "./safeFetch.js";
import { HttpError, originAllowed, parseQuery, readJsonBody, type ParsedQuery } from "./validate.js";

export interface HandlerDeps {
  cfg?: Config;
  llm?: LlmProvider;
  search?: SearchProvider | null;
  fetcher?: Fetcher;
  lookup?: Lookup;
  memory?: RateStore;
  now?: () => Date;
}

const defaultMemory = new MemoryStore();

function sendError(res: ServerResponse, status: number, code: string, message: string, retryAfterSec?: number): void {
  if (res.headersSent) return;
  const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
  if (retryAfterSec) headers["retry-after"] = String(retryAfterSec);
  res.writeHead(status, headers);
  res.end(JSON.stringify({ error: { code, message, ...(retryAfterSec ? { retryAfterSec } : {}) } }));
}

export function providersFor(cfg: Config, deps: HandlerDeps): { llm: LlmProvider; search: SearchProvider | null; fetcher: Fetcher; lookup?: Lookup } | null {
  if (cfg.mockMode) {
    return {
      llm: deps.llm ?? new MockLlmProvider(),
      search: deps.search !== undefined ? deps.search : new MockSearchProvider(),
      fetcher: deps.fetcher ?? createFixtureFetcher(cfg.maxFetchesPerGeneration),
      lookup: deps.lookup ?? mockLookup(),
    };
  }
  if (deps.llm) {
    return { llm: deps.llm, search: deps.search ?? null, fetcher: deps.fetcher ?? createSafeFetch({ maxFetches: cfg.maxFetchesPerGeneration }), lookup: deps.lookup };
  }
  if (!cfg.geminiKey) return null;
  return {
    llm: new GeminiProvider(cfg.geminiKey, cfg.synthModel),
    search: deps.search !== undefined ? deps.search : new GeminiGroundedSearch(cfg.geminiKey, cfg.searchModel),
    fetcher: deps.fetcher ?? createSafeFetch({ maxFetches: cfg.maxFetchesPerGeneration }),
    lookup: deps.lookup,
  };
}

export async function handleGenerate(req: IncomingMessage, res: ServerResponse, deps: HandlerDeps = {}): Promise<void> {
  const cfg = deps.cfg ?? loadConfig();
  let admission: { release(): void } | null = null;
  try {
    // Kill switch and unsafe-config checks come before any other work.
    if (cfg.generatorDisabled) throw new HttpError(503, "BUSY", "The generator is paused");
    if (cfg.mockMode && cfg.vercelEnv === "production") {
      log("error", "MOCK_LLM is enabled in production; refusing");
      throw new HttpError(500, "INTERNAL", "Server configuration error");
    }
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      throw new HttpError(405, "BAD_INPUT", "Use POST");
    }
    if (!originAllowed(req.headers, cfg.onVercel)) throw new HttpError(403, "FORBIDDEN", "Cross-origin requests are not allowed");

    const body = (await readJsonBody(req)) as { query?: unknown } | null;
    let q: ParsedQuery = parseQuery(body && typeof body === "object" ? body.query : undefined);

    admission = await admit(req, cfg, deps.memory ?? defaultMemory, deps.now ? () => deps.now!().getTime() : Date.now);

    const providers = providersFor(cfg, deps);
    if (!providers) {
      log("error", "GEMINI_API_KEY is not configured");
      throw new HttpError(503, "UPSTREAM", "Generator is unavailable");
    }

    // Typed URL host: SSRF check with DNS before the stream opens.
    // One consistent contract for names and hosts that do not resolve: treat the text as an app name; if that cannot be
    // resolved either, the stream ends with NEEDS_WEBSITE.
    if (q.kind === "url") {
      try {
        await checkHostResolvable(q.host, providers.lookup);
      } catch (e) {
        if (e instanceof BlockedTargetError) {
          log("warn", "blocked target", { host: q.host });
          throw new HttpError(422, "BLOCKED_TARGET", "That address can't be fetched");
        }
        if (e instanceof DnsError) q = { kind: "name", name: q.host };
        else throw e;
      }
    }

    log("info", "generate", { form: q.kind, length: q.kind === "url" ? q.host.length : q.name.length, host: q.kind === "url" ? q.host : undefined });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.globalDeadlineMs);
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });

    res.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    });
    res.flushHeaders?.();
    const write = (ev: GenEvent) => {
      if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + "\n");
    };
    try {
      if (cfg.mockMode) write({ type: "progress", step: "resolve", message: "MOCK MODE: fixture data, not a real investigation" });
      for await (const ev of runPipeline(q, { cfg, llm: providers.llm, search: providers.search, fetcher: providers.fetcher, signal: controller.signal, now: deps.now })) {
        write(ev);
      }
    } finally {
      clearTimeout(timer);
      res.end();
    }
  } catch (e) {
    if (e instanceof HttpError) sendError(res, e.status, e.code, e.message, e.retryAfterSec);
    else {
      log("error", "handler failure", { err: (e as Error)?.message });
      sendError(res, 500, "INTERNAL", "Something went wrong, try again");
    }
  } finally {
    admission?.release();
  }
}
