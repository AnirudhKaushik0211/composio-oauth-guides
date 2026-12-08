import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config";
import { admit, clientIp, hashIp, MemoryStore, resetConcurrency } from "../src/server/ratelimit";

const req = (headers: Record<string, string> = {}, addr = "203.0.113.7") => ({ headers, socket: { remoteAddress: addr } }) as any;
const local = loadConfig({} as any);

afterEach(() => {
  resetConcurrency();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("per-IP limits", () => {
  it("allows 3 per 10 minutes and returns the friendly 429 on the 4th", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 3; i++) (await admit(req(), { ...local, generationsPerMin: 99 }, store)).release();
    const e: any = await admit(req(), { ...local, generationsPerMin: 99 }, store).catch((x) => x);
    expect(e.status).toBe(429);
    expect(e.message).toContain("Rate limited. Please try again in a minute");
    expect(e.retryAfterSec).toBeGreaterThan(0);
  });

  it("counts different IPs separately", async () => {
    const store = new MemoryStore();
    const cfg = { ...local, generationsPerMin: 99 };
    for (let i = 0; i < 3; i++) (await admit(req({}, "198.51.100.1"), cfg, store)).release();
    (await admit(req({}, "198.51.100.2"), cfg, store)).release();
  });

  it("the window resets after 10 minutes", async () => {
    let t = 1_000_000_000_000;
    const store = new MemoryStore(() => t);
    const cfg = { ...local, generationsPerMin: 99 };
    for (let i = 0; i < 3; i++) (await admit(req(), cfg, store, () => t)).release();
    await expect(admit(req(), cfg, store, () => t)).rejects.toMatchObject({ status: 429 });
    t += 11 * 60 * 1000;
    (await admit(req(), cfg, store, () => t)).release();
  });

  it("daily per-IP limit", async () => {
    const t = 1_000_000_000_000;
    const store = new MemoryStore(() => t);
    const cfg = { ...local, generationsPerMin: 99, limits: { ...local.limits, perIpPer10Min: 99, perIpPerDay: 2 } };
    for (let i = 0; i < 2; i++) (await admit(req(), cfg, store, () => t)).release();
    await expect(admit(req(), cfg, store, () => t)).rejects.toMatchObject({ status: 429 });
  });
});

describe("global budget and concurrency", () => {
  it("GENERATIONS_PER_MIN makes the next generation take the BUSY path", async () => {
    const store = new MemoryStore();
    const cfg = { ...local, generationsPerMin: 2, limits: { ...local.limits, perIpPer10Min: 99 } };
    (await admit(req({}, "198.51.100.1"), cfg, store)).release();
    (await admit(req({}, "198.51.100.2"), cfg, store)).release();
    await expect(admit(req({}, "198.51.100.3"), cfg, store)).rejects.toMatchObject({ status: 503, code: "BUSY" });
  });

  it("max 3 concurrent per instance", async () => {
    const store = new MemoryStore();
    const cfg = { ...local, generationsPerMin: 99, limits: { ...local.limits, perIpPer10Min: 99 } };
    const held = [];
    for (let i = 0; i < 3; i++) held.push(await admit(req({}, `198.51.100.${i}`), cfg, store));
    await expect(admit(req({}, "198.51.100.9"), cfg, store)).rejects.toMatchObject({ status: 503 });
    held[0]!.release();
    (await admit(req({}, "198.51.100.9"), cfg, store)).release();
  });
});

describe("fail closed and config checks", () => {
  it("GENERATOR_DISABLED returns BUSY before any work", async () => {
    const store = new MemoryStore();
    const spy = vi.spyOn(store, "incrMany");
    await expect(admit(req(), { ...local, generatorDisabled: true }, store)).rejects.toMatchObject({ status: 503, message: "The generator is paused" });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each(["production", "preview", "development"])("missing Upstash variables with VERCEL_ENV=%s returns BUSY", async (vercelEnv) => {
    const cfg = loadConfig({ VERCEL_ENV: vercelEnv, RATE_LIMIT_SALT: "s".repeat(24) } as any);
    await expect(admit(req({ "x-vercel-forwarded-for": "203.0.113.1" }), cfg, new MemoryStore())).rejects.toMatchObject({ status: 503, code: "BUSY" });
  });

  it("an Upstash outage fails closed with BUSY and never falls back to memory", async () => {
    const cfg = loadConfig({ VERCEL_ENV: "production", RATE_LIMIT_SALT: "s".repeat(24), UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "t" } as any);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const mem = new MemoryStore();
    const spy = vi.spyOn(mem, "incrMany");
    await expect(admit(req({ "x-vercel-forwarded-for": "203.0.113.1" }), cfg, mem)).rejects.toMatchObject({ status: 503, code: "BUSY" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("uses Upstash on Vercel and the pipeline response shape works", async () => {
    const cfg = loadConfig({ VERCEL_ENV: "production", RATE_LIMIT_SALT: "s".repeat(24), UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "t", GENERATIONS_PER_MIN: "5" } as any);
    const f = vi.fn().mockImplementation(async (_u: string, init: any) => {
      const cmds = JSON.parse(init.body) as string[][];
      return new Response(JSON.stringify(cmds.map((c) => ({ result: c[0] === "INCR" ? 1 : 1 }))), { status: 200 });
    });
    vi.stubGlobal("fetch", f);
    (await admit(req({ "x-vercel-forwarded-for": "203.0.113.1" }), cfg, new MemoryStore())).release();
    expect(f).toHaveBeenCalled();
    expect(String(f.mock.calls[0]![0])).toBe("https://redis.example/pipeline");
    // The raw IP must never be a key.
    expect(JSON.stringify(f.mock.calls.map((c) => c[1].body))).not.toContain("203.0.113.1");
  });

  it("MOCK_LLM on production returns 500 INTERNAL without work", async () => {
    const cfg = loadConfig({ VERCEL_ENV: "production", MOCK_LLM: "1", RATE_LIMIT_SALT: "s".repeat(24) } as any);
    await expect(admit(req(), cfg, new MemoryStore())).rejects.toMatchObject({ status: 500, code: "INTERNAL" });
  });

  it("missing salt on Vercel is a 500", async () => {
    const cfg = loadConfig({ VERCEL_ENV: "preview", UPSTASH_REDIS_REST_URL: "https://r.example", UPSTASH_REDIS_REST_TOKEN: "t" } as any);
    await expect(admit(req({ "x-vercel-forwarded-for": "1.2.3.4" }), cfg, new MemoryStore())).rejects.toMatchObject({ status: 500 });
  });
});

describe("client identity", () => {
  it("on Vercel only x-vercel-forwarded-for counts; a spoofed x-forwarded-for is ignored", () => {
    const cfg = loadConfig({ VERCEL_ENV: "production" } as any);
    expect(clientIp(req({ "x-vercel-forwarded-for": "203.0.113.5", "x-forwarded-for": "9.9.9.9" }), cfg)).toBe("203.0.113.5");
  });
  it("on Vercel a missing header is a 400", () => {
    const cfg = loadConfig({ VERCEL_ENV: "production" } as any);
    expect(() => clientIp(req({ "x-forwarded-for": "9.9.9.9" }), cfg)).toThrow(expect.objectContaining({ status: 400 }));
  });
  it("in local dev the fallbacks apply", () => {
    expect(clientIp(req({ "x-forwarded-for": "9.9.9.9, 8.8.8.8" }), local)).toBe("9.9.9.9");
    expect(clientIp(req({}, "127.0.0.1"), local)).toBe("127.0.0.1");
  });
  it("keys are HMAC hashes, never the raw IP", () => {
    const h = hashIp("203.0.113.5", "salt-salt-salt-salt");
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(h).not.toContain("203");
    expect(hashIp("203.0.113.5", "other-salt-other-salt")).not.toBe(h);
  });
});
