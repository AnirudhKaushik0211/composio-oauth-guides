export type ProviderErrorKind = "rate" | "auth" | "model-unavailable" | "server" | "bad-request" | "timeout" | "empty";

/** Errors from LLM/search providers. The message never contains upstream bodies, headers or keys. */
export class ProviderError extends Error {
  constructor(
    public kind: ProviderErrorKind,
    message?: string,
  ) {
    super(message ?? `provider error: ${kind}`);
    this.name = "ProviderError";
  }
}

export interface GenerateOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface LlmProvider {
  /** Returns parsed JSON (unknown shape; the caller validates it). */
  generateJson(prompt: string, jsonSchema: object, opts: GenerateOptions): Promise<unknown>;
}
