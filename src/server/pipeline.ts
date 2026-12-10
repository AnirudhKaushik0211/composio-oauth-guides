import { z } from "zod";
import type { Guide, Probe, Source } from "../shared/guide.js";
import { ModelGuideSchema, PARTIAL_REASON } from "../shared/guide.js";
import { buildPartialModel } from "./partial.js";
import { truncateText } from "./clamp.js";
import { summarizeIssues, tolerantParse, type Candidate, type Issue } from "./tolerant.js";
import type { Config } from "./config.js";
import { applyEvidenceRules, type EvSource } from "./evidence.js";
import { extractFullText, extractLinks, extractTitle, keywordWindows, sha256 } from "./extract.js";
import { finalizeGuide, finalizeGuideSafe, notEnoughDocsModel } from "./finalize.js";
import { allowlistProviders, normalizeName, providerForHost, providerForName } from "./official-hosts.js";
import { CONSOLE_RE, runProbes } from "./probes.js";
import { ProviderError, type LlmProvider } from "./providers/llm.js";
import type { SearchProvider, SearchResult } from "./providers/search.js";
import { synthesizePrompt, sanitizeForPrompt } from "./prompts/synthesize.js";
import { FetchBudgetError, type FetchResult, type Fetcher } from "./safeFetch.js";
import { classifyUrl, linkedDomains, subjectDomainsForName, type Subject } from "./sources.js";
import { registrableDomain, type ParsedQuery } from "./validate.js";
import { log } from "./logger.js";

export type GenEvent =
  | { type: "progress"; step: "resolve" | "search" | "redirects" | "fetch" | "probe" | "write" | "verify"; message: string }
  | { type: "result"; guide: Guide }
  | { type: "error"; code: "BUSY" | "TIMEOUT" | "UPSTREAM" | "NEEDS_WEBSITE" | "INTERNAL"; message: string; retryAfterSec?: number };

export interface PipelineDeps {
  cfg: Config;
  llm: LlmProvider;
  /** null = no search provider configured (no-search path only). */
  search: SearchProvider | null;
  fetcher: Fetcher;
  signal: AbortSignal;
  now?: () => Date;
}

class DeadlineError extends Error {}

const SOCIAL = new Set(["x.com", "twitter.com", "linkedin.com", "facebook.com", "instagram.com", "youtube.com", "medium.com", "reddit.com", "stackoverflow.com", "quora.com", "pinterest.com"]);
const VERTEX_HOST = "vertexaisearch.cloud.google.com";
const CANDIDATE_PATHS = ["/developers", "/developer", "/docs", "/api"];
const MAX_PAGES = 6;
const PAGE_CHARS = 10000;
const TOTAL_CHARS = 40000;
const USABLE_MIN_CHARS = 200;

interface Page {
  url: string;
  status: number;
  contentType: string;
  html: string;
  full: string;
}

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>): Promise<void> {
  const q = [...items];
  await Promise.all(
    Array.from({ length: Math.min(size, q.length) }, async () => {
      while (q.length) await fn(q.shift()!);
    }),
  );
}

export async function* runPipeline(q: ParsedQuery, deps: PipelineDeps): AsyncGenerator<GenEvent> {
  const { cfg, fetcher, signal } = deps;
  const now = deps.now ?? (() => new Date());
  const started = Date.now();
  const remaining = () => cfg.globalDeadlineMs - (Date.now() - started);

  const guard = <T>(p: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(new DeadlineError());
      const onAbort = () => reject(new DeadlineError());
      signal.addEventListener("abort", onAbort, { once: true });
      p.then(
        (v) => {
          signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });

  try {
    // ---------------- 1. resolve ----------------
    const typedHost = q.kind === "url" ? q.host : undefined;
    const name = q.kind === "name" ? q.name : undefined;
    const appLabel = name ?? typedHost!;
    const provider = name ? providerForName(name) : providerForHost(typedHost!);
    let domains: string[] = typedHost ? [registrableDomain(typedHost) ?? typedHost] : [];
    yield { type: "progress", step: "resolve", message: `Looking into ${appLabel}` };

    // ---------------- 2. search ----------------
    let results: SearchResult[] = [];
    let usedGrounding = false;
    const searchProvider0 = cfg.searchGrounding ? deps.search : null;
    if (searchProvider0) {
      try {
        const r = await guard(searchProvider0.search({ name, host: typedHost }, { timeoutMs: Math.min(12000, remaining()), signal }));
        results = r.results;
        usedGrounding = true;
        yield { type: "progress", step: "search", message: `Search found ${results.length} candidate pages` };
      } catch (e) {
        if (e instanceof DeadlineError) throw e;
        if (e instanceof ProviderError && (e.kind === "auth" || e.kind === "model-unavailable")) {
          log("error", "search provider rejected credentials");
          yield { type: "error", code: "UPSTREAM", message: "Generator is unavailable" };
          return;
        }
        log("warn", "search unavailable", { kind: e instanceof ProviderError ? e.kind : "error" });
        // A grounding failure (quota 429, or a 4xx saying grounding is unsupported) is not the app's own rate limiter and is not shown as a rate-limit error.
        const quota = e instanceof ProviderError && (e.kind === "rate" || e.kind === "bad-request");
        yield {
          type: "progress",
          step: "search",
          message: quota
            ? "Web search grounding is not available on this key, using the app's own homepage and docs pages (some claims may stay unverified)"
            : "Search is unavailable, falling back to the app's own homepage and docs addresses",
        };
      }
    } else {
      yield { type: "progress", step: "search", message: cfg.searchGrounding ? "No search provider configured, using the app's own homepage and docs addresses" : "Web search is off, using the app's own homepage and docs addresses" };
    }

    // ---------------- 3. redirect resolution ----------------
    let candidateUrls: string[] = [];
    if (usedGrounding) {
      const vertex = results.filter((r) => new URL(r.url).hostname === VERTEX_HOST).slice(0, 4);
      const direct = results.filter((r) => new URL(r.url).hostname !== VERTEX_HOST).map((r) => r.url);
      const resolved: string[] = [];
      if (vertex.length) {
        yield { type: "progress", step: "redirects", message: `Resolving ${vertex.length} search links` };
        const stepSignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
        await guard(
          Promise.allSettled(
            vertex.map((r) =>
              fetcher(r.url, { timeoutMs: 4000, discardBody: true, signal: stepSignal }).then((f) => {
                if (f.status < 400 && new URL(f.url).hostname !== VERTEX_HOST) resolved.push(f.url);
              }),
            ),
          ),
        );
      }
      candidateUrls = [...new Set([...direct, ...resolved])].filter((u) => {
        const d = registrableDomain(new URL(u).hostname) ?? "";
        return !SOCIAL.has(d) || (provider !== null && allowlistProviders(u).includes(provider));
      });
      if (candidateUrls.length === 0) {
        usedGrounding = false;
        yield { type: "progress", step: "redirects", message: "Search links could not be resolved, falling back to the app's own homepage and docs addresses" };
      }
    }

    // ---------------- 4. subject domains, homepage, pages ----------------
    const pages: Page[] = [];
    const fetchedUrls = new Set<string>();
    const tryFetch = async (url: string, timeoutMs = 6000, sig?: AbortSignal): Promise<FetchResult | null> => {
      try {
        return await fetcher(url, { timeoutMs, signal: sig ?? signal });
      } catch (e) {
        if (e instanceof FetchBudgetError) log("warn", "fetch cap reached");
        else log("debug", "fetch failed", { host: safeHost(url) });
        return null;
      }
    };
    const toPage = (r: FetchResult): Page | null => {
      if (r.status >= 400 || r.text === null) return null;
      return { url: r.url, status: r.status, contentType: r.contentType, html: r.text, full: extractFullText(r.text, r.contentType) };
    };

    let homepage: Page | null = null;
    let homepageHost: string | undefined;
    let nameGuessHome: FetchResult | null = null;

    if (name) {
      if (usedGrounding) {
        domains = subjectDomainsForName(name, candidateUrls);
      } else {
        // No search: try a few host guesses and accept one whose title or text names the app.
        const n = normalizeName(name);
        const needle = name.trim().toLowerCase();
        for (const tld of ["com", "io", "dev"]) {
          const guess = `${n}.${tld}`;
          const r = await guard(tryFetch(`https://${guess}/`));
          if (r && r.status < 400 && r.text !== null) {
            const hay = (extractTitle(r.text, r.contentType) + " " + extractFullText(r.text, r.contentType)).toLowerCase();
            if (hay.includes(needle) || hay.includes(n)) {
              nameGuessHome = r;
              domains = [registrableDomain(guess) ?? guess];
              break;
            }
          }
        }
        if (!nameGuessHome) {
          yield { type: "error", code: "NEEDS_WEBSITE", message: "Enter the app's website instead" };
          return;
        }
      }
    }

    const subject: Subject = { provider, domains, typedUrl: Boolean(typedHost), typedHost };
    yield { type: "progress", step: "fetch", message: domains.length ? `Reading pages from ${domains[0]}` : "Reading the search results" };

    let linked: Map<string, string> | null = null;
    if (domains.length) {
      const hostForHome = typedHost ?? new URL(nameGuessHome ? nameGuessHome.url : `https://${domains[0]}/`).hostname;
      const r = nameGuessHome ?? (await guard(tryFetch(`https://${hostForHome}/`)));
      homepage = r ? toPage(r) : null;
      if (homepage && new URL(homepage.url).protocol !== "https:") homepage = null;
      homepageHost = homepage ? new URL(homepage.url).hostname : undefined;
      if (homepage) {
        fetchedUrls.add(homepage.url);
        linked = linkedDomains(homepage.url, extractLinks(homepage.html, homepage.url), domains);
      } else {
        yield { type: "progress", step: "fetch", message: "Site not reachable over https" };
      }
    }

    // Candidate list for the remaining pages.
    let candidates: string[];
    if (usedGrounding) {
      candidates = candidateUrls;
    } else {
      const baseHost = homepageHost ?? typedHost ?? domains[0];
      candidates = baseHost
        ? [...CANDIDATE_PATHS.map((p) => `https://${baseHost}${p}`), `https://developers.${registrableDomain(baseHost) ?? baseHost}/`]
        : [];
    }
    const rank = (u: string) => ["allowlist", "app-domain", "app-linked", "other"].indexOf(classifyUrl(u, subject, linked).official);
    candidates = [...new Set(candidates)].filter((u) => !fetchedUrls.has(u)).sort((a, b) => rank(a) - rank(b)).slice(0, MAX_PAGES - 1);

    const stepSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    const got: Page[] = [];
    const work = pool(candidates, 4, async (u) => {
      const r = await tryFetch(u, 6000, stepSignal);
      const p = r ? toPage(r) : null;
      if (p && new URL(p.url).protocol === "https:" && !fetchedUrls.has(p.url)) {
        fetchedUrls.add(p.url);
        got.push(p);
      }
    });
    const aborted = new Promise<void>((res) => stepSignal.addEventListener("abort", () => res(), { once: true }));
    await guard(Promise.race([work, aborted]));
    // Keep candidate order for stable source ids.
    got.sort((a, b) => candidates.indexOf(a.url) - candidates.indexOf(b.url));
    if (homepage) pages.push(homepage);
    pages.push(...got.slice(0, MAX_PAGES - pages.length));

    // Build sources with stored text (this is what quotes are checked against).
    const sources: Source[] = [];
    const evSources = new Map<string, EvSource>();
    const promptSources: { id: string; url: string; host: string; official: string; text: string }[] = [];
    let total = 0;
    pages.forEach((p, i) => {
      const id = `s${i + 1}`;
      const cls = classifyUrl(p.url, subject, linked);
      const host = new URL(p.url).hostname;
      let text = sanitizeForPrompt(keywordWindows(p.full, PAGE_CHARS));
      if (total + text.length > TOTAL_CHARS) text = text.slice(0, Math.max(0, TOTAL_CHARS - total));
      total += text.length;
      sources.push({
        id, url: p.url, title: truncateText(extractTitle(p.html, p.contentType) || host, 200), fetchedAt: now().toISOString(),
        excerptHash: sha256(text), host, official: cls.official, ...(cls.linkedFrom ? { linkedFrom: cls.linkedFrom } : {}),
      });
      evSources.set(id, { id, official: cls.official, text });
      promptSources.push({ id, url: p.url, host, official: cls.official, text });
    });

    const website = homepage ? `https://${new URL(homepage.url).hostname}/` : undefined;
    const docsSource = sources.find((s) => s.official === "allowlist" && s.url !== homepage?.url) ?? sources.find((s) => s.url !== homepage?.url && /doc|develop|oauth|api/i.test(s.url));
    const searchProvider = usedGrounding ? ("gemini-grounding" as const) : ("none" as const);
    yield { type: "progress", step: "fetch", message: `Read ${pages.length} page${pages.length === 1 ? "" : "s"}` };

    // No usable text: the honest fallback guide.
    if (!promptSources.some((s) => s.text.length >= USABLE_MIN_CHARS)) {
      yield { type: "progress", step: "verify", message: "Not enough documentation could be read" };
      const guide = finalizeGuideSafe({ mg: notEnoughDocsModel(name ?? typedHost!), appName: appLabel, website, sources, probes: [], searchProvider, now: now() });
      yield { type: "result", guide };
      return;
    }

    // ---------------- 5. probes ----------------
    yield { type: "progress", step: "probe", message: "Running read-only checks (discovery documents, console reachability)" };
    const consoleUrls: string[] = [];
    for (const p of pages) {
      for (const l of extractLinks(p.html, p.url)) {
        const u = new URL(l);
        if (CONSOLE_RE.test(u.pathname) && classifyUrl(l, subject, linked).official !== "other" && !consoleUrls.includes(l)) consoleUrls.push(l);
      }
    }
    const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const probes: Probe[] = await guard(
      runProbes({ fetcher, discoveryHost: homepageHost, consoleUrls, pages: pages.map((p) => ({ url: p.url, status: p.status })), signal: probeSignal, now: now() }),
    );

    // ---------------- 6. write ----------------
    yield { type: "progress", step: "write", message: "Writing the guide" };
    const schema = z.toJSONSchema(ModelGuideSchema);
    let prompt = synthesizePrompt({ appLabel, sources: promptSources, probes });
    // Busy retries and schema repair are independent, one each, so a run makes at most 3 model calls.
    let busyRetried = false;
    let repairUsed = false;
    let first = true;
    let attempt = 0;
    let invalidAttempts = 0;
    let parsed: z.infer<typeof ModelGuideSchema> | null = null;
    let cand: Candidate | null = null;
    const sourceIds = sources.map((s) => s.id);
    const canAskAgain = () => cfg.allowRetry && remaining() >= cfg.retryMinRemainingMs;
    for (;;) {
      const timeoutMs = Math.max(1000, Math.min(30000, remaining() - (first ? 4000 : 5000)));
      first = false;
      attempt++;
      let raw: unknown = null;
      try {
        raw = await guard(deps.llm.generateJson(prompt, schema, { timeoutMs, signal }));
      } catch (e) {
        if (e instanceof DeadlineError) throw e;
        if (!(e instanceof ProviderError)) throw e;
        if ((e.kind === "rate" || e.kind === "server") && !busyRetried && canAskAgain()) {
          busyRetried = true;
          yield { type: "progress", step: "write", message: "The model is busy, retrying once" };
          await guard(new Promise((r) => setTimeout(r, 2000)));
          continue;
        }
        if (e.kind === "empty") {
          raw = null; // unusable JSON: handled like an invalid answer below
        } else if (invalidAttempts > 0 && e.kind !== "auth" && e.kind !== "model-unavailable") {
          log("warn", "repair call failed, using partial guide", { kind: e.kind, attempt });
          break;
        } else {
          if (e.kind === "rate") {
            yield { type: "error", code: "BUSY", message: "Busy, try again in a minute", retryAfterSec: 60 };
            return;
          }
          if (e.kind === "timeout") {
            yield { type: "error", code: "TIMEOUT", message: "Took too long, try again" };
            return;
          }
          log("warn", "synthesis failed", { kind: e.kind });
          yield { type: "error", code: "UPSTREAM", message: (e.kind === "auth" || e.kind === "model-unavailable") ? "Generator is unavailable" : "Could not produce a valid guide, try again" };
          return;
        }
      }
      const t = tolerantParse(raw, schema, sourceIds);
      if (t.mg) {
        parsed = t.mg;
        cand = t.candidate;
        if (t.dropped) log("info", "dropped invalid list items", { attempt, dropped: t.dropped });
        break;
      }
      invalidAttempts++;
      cand = t.candidate ?? cand;
      logInvalid(t.issues, attempt, "schema", t.dropped);
      if (!repairUsed && canAskAgain()) {
        repairUsed = true;
        yield { type: "progress", step: "write", message: "Output did not match the schema, asking once more" };
        prompt = synthesizePrompt({ appLabel, sources: promptSources, probes, repairError: t.issues.map((i) => `${i.path || "(root)"}: ${i.message}`).join("; ") });
        continue;
      }
      break;
    }

    // ---------------- 7. verify and finalize ----------------
    yield { type: "progress", step: "verify", message: "Checking every quote against the fetched pages" };
    let guide: Guide | null = null;
    if (parsed) {
      const checked = applyEvidenceRules(parsed, { sources: evSources, probes, declared: new Set(sourceIds) });
      try {
        guide = finalizeGuide({ mg: checked, appName: appLabel, website, docsUrl: docsSource?.url, sources, probes, searchProvider, now: now() });
      } catch (e) {
        if (!(e instanceof z.ZodError)) throw e;
        logInvalid(summarizeIssues(e.issues), attempt, "finalize", 0);
        cand = checked;
      }
    }
    if (!guide) {
      yield { type: "progress", step: "verify", message: "Building a partial guide from what could be confirmed" };
      const { mg, salvaged } = buildPartialModel(appLabel, cand, probes, evSources);
      log("warn", "partial guide returned", { attempt, salvaged });
      guide = finalizeGuideSafe({ mg, appName: appLabel, website, docsUrl: docsSource?.url, sources, probes, searchProvider, now: now(), partial: { reason: PARTIAL_REASON } });
    }
    yield { type: "result", guide };
  } catch (e) {
    if (e instanceof DeadlineError || signal.aborted) {
      yield { type: "error", code: "TIMEOUT", message: "Took too long, try again" };
      return;
    }
    if (e instanceof z.ZodError) {
      log("warn", "final guide failed validation", { issueCount: e.issues.length, issues: summarizeIssues(e.issues) });
      yield { type: "error", code: "UPSTREAM", message: "Could not produce a valid guide, try again" };
      return;
    }
    log("error", "pipeline failure", { err: (e as Error)?.message });
    yield { type: "error", code: "INTERNAL", message: "Something went wrong, try again" };
  }
}

/** Structured, key-free diagnostics: issue paths and messages only, never page text or model output. */
function logInvalid(issues: Issue[], attempt: number, stage: "schema" | "finalize", dropped: number): void {
  log("warn", "synthesis output invalid", { attempt, stage, dropped, issueCount: issues.length, issues: issues.slice(0, 10) });
}

function safeHost(u: string): string {
  try {
    return new URL(u).hostname;
  } catch {
    return "";
  }
}
