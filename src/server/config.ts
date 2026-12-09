// The only module that reads process.env. Secrets (GEMINI_API_KEY, RATE_LIMIT_SALT, Upstash tokens) never leave the server.

export interface Config {
  mockMode: boolean;
  onVercel: boolean;
  vercelEnv: string | undefined;
  geminiKey: string | undefined;
  searchModel: string;
  synthModel: string;
  /** SEARCH_GROUNDING=on enables the google_search tool. Anything else (default) means the no-search path only. */
  searchGrounding: boolean;
  rateLimitSalt: string | undefined;
  upstashUrl: string | undefined;
  upstashToken: string | undefined;
  generatorDisabled: boolean;
  globalDeadlineMs: number;
  allowRetry: boolean;
  retryMinRemainingMs: number;
  generationsPerMin: number;
  limits: {
    perIpPer10Min: number;
    perIpPerDay: number;
    globalPerDay: number;
    maxConcurrent: number;
  };
  maxFetchesPerGeneration: number;
}

function int(v: string | undefined, d: number): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : d;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const globalDeadlineMs = int(env.GLOBAL_DEADLINE_MS, 75000);
  return {
    // Only the exact string "1" enables mock mode.
    mockMode: env.MOCK_LLM === "1",
    onVercel: Boolean(env.VERCEL_ENV),
    vercelEnv: env.VERCEL_ENV || undefined,
    geminiKey: env.GEMINI_API_KEY || undefined,
    searchModel: env.GEMINI_SEARCH_MODEL || "gemini-3.5-flash-lite",
    synthModel: env.GEMINI_SYNTH_MODEL || "gemini-3.5-flash-lite",
    searchGrounding: env.SEARCH_GROUNDING === "on",
    rateLimitSalt: env.RATE_LIMIT_SALT || undefined,
    upstashUrl: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || undefined,
    upstashToken: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || undefined,
    generatorDisabled: env.GENERATOR_DISABLED === "1",
    globalDeadlineMs,
    allowRetry: globalDeadlineMs >= 60000,
    retryMinRemainingMs: int(env.RETRY_MIN_REMAINING_MS, 25000),
    generationsPerMin: int(env.GENERATIONS_PER_MIN, 3),
    limits: { perIpPer10Min: 3, perIpPerDay: 15, globalPerDay: 150, maxConcurrent: 3 },
    maxFetchesPerGeneration: 16,
  };
}
