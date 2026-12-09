import { createHmac } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Config } from "./config.js";
import { log } from "./logger.js";
import { UpstashStore } from "./providers/upstash.js";
import { HttpError } from "./validate.js";

export interface RateStore {
  /** Increment fixed-window counters (creating them with a TTL) and return the new values. */
  incrMany(items: { key: string; ttlSec: number }[]): Promise<number[]>;
}

/** In-process store for local dev and tests only. Never selected when VERCEL_ENV is set. */
export class MemoryStore implements RateStore {
  private m = new Map<string, { n: number; exp: number }>();
  constructor(private now: () => number = Date.now) {}
  async incrMany(items: { key: string; ttlSec: number }[]): Promise<number[]> {
    const t = this.now();
    return items.map(({ key, ttlSec }) => {
      const cur = this.m.get(key);
      if (!cur || cur.exp <= t) {
        this.m.set(key, { n: 1, exp: t + ttlSec * 1000 });
        return 1;
      }
      cur.n++;
      return cur.n;
    });
  }
}

export function hashIp(ip: string, salt: string): string {
  return createHmac("sha256", salt).update(ip).digest("hex").slice(0, 16);
}

/** Client IP. On Vercel only x-vercel-forwarded-for counts; elsewhere (local dev) fall back to x-forwarded-for / the socket. */
export function clientIp(req: Pick<IncomingMessage, "headers" | "socket">, cfg: Config): string {
  if (cfg.onVercel) {
    const v = req.headers["x-vercel-forwarded-for"];
    const ip = (Array.isArray(v) ? v[0] : v)?.split(",")[0]?.trim();
    if (!ip) throw new HttpError(400, "BAD_INPUT", "Missing client address");
    return ip;
  }
  const xff = req.headers["x-forwarded-for"];
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim();
  return first || req.socket?.remoteAddress || "local";
}

let concurrent = 0;
export function resetConcurrency(): void {
  concurrent = 0;
}

const FRIENDLY_LIMIT = "Rate limited. Please try again in a minute (limit: 3 guides per 10 minutes).";

let lastWarn = 0;
function warnOncePerMinute(msg: string): void {
  if (Date.now() - lastWarn > 60000) {
    lastWarn = Date.now();
    log("warn", msg);
  }
}

export interface Admission {
  release(): void;
}

/**
 * All checks that must pass before the response stream opens. Throws HttpError.
 * Order: kill switch, config, per-IP limits, global budget, concurrency.
 */
export async function admit(
  req: Pick<IncomingMessage, "headers" | "socket">,
  cfg: Config,
  memory: RateStore,
  now: () => number = Date.now,
): Promise<Admission> {
  if (cfg.generatorDisabled) throw new HttpError(503, "BUSY", "The generator is paused");
  if (cfg.mockMode && cfg.vercelEnv === "production") throw new HttpError(500, "INTERNAL", "Server configuration error");
  if (cfg.onVercel && !cfg.rateLimitSalt) throw new HttpError(500, "INTERNAL", "Server configuration error");

  let store: RateStore;
  if (cfg.onVercel) {
    if (!cfg.upstashUrl || !cfg.upstashToken) {
      warnOncePerMinute("Upstash variables missing; failing closed");
      throw new HttpError(503, "BUSY", "Busy, try again in a minute");
    }
    store = new UpstashStore(cfg.upstashUrl, cfg.upstashToken);
  } else {
    store = memory;
  }

  const ip = clientIp(req, cfg);
  const k = hashIp(ip, cfg.rateLimitSalt ?? "local-dev-salt");
  const t = Math.floor(now() / 1000);
  const w10 = Math.floor(t / 600);
  const wDay = Math.floor(t / 86400);
  const wMin = Math.floor(t / 60);

  let counts: number[];
  try {
    counts = await store.incrMany([
      { key: `rl:ip10:${k}:${w10}`, ttlSec: 600 },
      { key: `rl:ipday:${k}:${wDay}`, ttlSec: 86400 },
    ]);
  } catch (e) {
    warnOncePerMinute("rate-limit store error; failing closed: " + String((e as Error).message));
    throw new HttpError(503, "BUSY", "Busy, try again in a minute");
  }
  if (counts[0]! > cfg.limits.perIpPer10Min) {
    throw new HttpError(429, "RATE_LIMITED", FRIENDLY_LIMIT, Math.max(1, (w10 + 1) * 600 - t));
  }
  if (counts[1]! > cfg.limits.perIpPerDay) {
    throw new HttpError(429, "RATE_LIMITED", "Rate limited. Please try again tomorrow (daily limit reached).", Math.max(1, (wDay + 1) * 86400 - t));
  }

  let g: number[];
  try {
    g = await store.incrMany([
      { key: `rl:gday:${wDay}`, ttlSec: 86400 },
      { key: `rl:gmin:${wMin}`, ttlSec: 60 },
    ]);
  } catch (e) {
    warnOncePerMinute("rate-limit store error; failing closed: " + String((e as Error).message));
    throw new HttpError(503, "BUSY", "Busy, try again in a minute");
  }
  if (g[0]! > cfg.limits.globalPerDay || g[1]! > cfg.generationsPerMin) {
    throw new HttpError(503, "BUSY", "Busy, try again in a minute", 60);
  }

  if (concurrent >= cfg.limits.maxConcurrent) throw new HttpError(503, "BUSY", "Busy, try again in a minute", 30);
  concurrent++;
  let released = false;
  return {
    release() {
      if (!released) {
        released = true;
        concurrent--;
      }
    },
  };
}
