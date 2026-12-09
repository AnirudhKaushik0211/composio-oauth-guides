// Gemini REST client (no SDK). The key goes only in the x-goog-api-key header, never in the URL, and is never logged.
import { ProviderError, type GenerateOptions, type LlmProvider } from "./llm.js";
import type { SearchProvider, SearchResponse, SearchSubject } from "./search.js";
import { searchPrompt } from "../prompts/search.js";
import { log } from "../logger.js";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

function classify(status: number, model: string): ProviderError {
  if (status === 404) {
    // Server log only. The user sees a generic message and the upstream body is never forwarded.
    log("error", "gemini model not available (404); set GEMINI_SEARCH_MODEL / GEMINI_SYNTH_MODEL to a model the key can use", { model });
    return new ProviderError("model-unavailable");
  }
  if (status === 429) return new ProviderError("rate");
  if (status === 401 || status === 403) return new ProviderError("auth");
  if (status >= 500) return new ProviderError("server");
  return new ProviderError("bad-request", `upstream status ${status}`);
}

async function call(model: string, key: string, body: unknown, opts: GenerateOptions): Promise<any> {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  let res: Response;
  try {
    res = await fetch(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    throw new ProviderError("timeout");
  }
  if (!res.ok) throw classify(res.status, model);
  try {
    return await res.json();
  } catch {
    throw new ProviderError("empty");
  }
}

function textOf(data: any): string {
  const parts = data?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) ? parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("") : "";
}

export class GeminiProvider implements LlmProvider {
  constructor(
    private key: string,
    private model: string,
  ) {}

  async generateJson(prompt: string, jsonSchema: object, opts: GenerateOptions): Promise<unknown> {
    const base = { temperature: 0.2 };
    const attempt = async (generationConfig: object, text: string) => {
      const data = await call(this.model, this.key, { contents: [{ role: "user", parts: [{ text }] }], generationConfig }, opts);
      const out = textOf(data);
      if (!out) throw new ProviderError("empty");
      try {
        return JSON.parse(out) as unknown;
      } catch {
        throw new ProviderError("empty", "model returned non-JSON");
      }
    };
    try {
      return await attempt({ ...base, responseMimeType: "application/json", responseJsonSchema: jsonSchema }, prompt);
    } catch (e) {
      // Second step only: the schema was rejected. Retry with JSON mode and the schema pasted into the prompt.
      if (e instanceof ProviderError && e.kind === "bad-request") {
        return attempt({ ...base, responseMimeType: "application/json" }, `${prompt}\n\nReturn JSON matching this JSON Schema exactly:\n${JSON.stringify(jsonSchema)}`);
      }
      throw e;
    }
  }
}

export class GeminiGroundedSearch implements SearchProvider {
  readonly id = "gemini-grounding" as const;
  constructor(
    private key: string,
    private model: string,
  ) {}

  async search(subject: SearchSubject, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<SearchResponse> {
    const data = await call(
      this.model,
      this.key,
      { contents: [{ role: "user", parts: [{ text: searchPrompt(subject) }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.1 } },
      opts,
    );
    const chunks: any[] = data?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    const results = chunks
      .map((c) => ({ url: String(c?.web?.uri ?? ""), title: String(c?.web?.title ?? "") }))
      .filter((r) => /^https:\/\//.test(r.url));
    if (results.length === 0) throw new ProviderError("empty");
    return { notes: textOf(data).slice(0, 2000), results };
  }
}
