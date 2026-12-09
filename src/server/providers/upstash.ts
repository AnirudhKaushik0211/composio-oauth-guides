// Upstash Redis REST client. Calls only the fixed host from UPSTASH_REDIS_REST_URL (server env), never a user-supplied URL.
import type { RateStore } from "../ratelimit.js";

export class UpstashStore implements RateStore {
  constructor(
    private url: string,
    private token: string,
    private timeoutMs = 2000,
  ) {}

  async incrMany(items: { key: string; ttlSec: number }[]): Promise<number[]> {
    const commands = items.flatMap((i) => [
      ["INCR", i.key],
      ["EXPIRE", i.key, String(i.ttlSec), "NX"],
    ]);
    const res = await fetch(`${this.url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`upstash status ${res.status}`);
    const data = (await res.json()) as { result?: unknown; error?: string }[];
    if (!Array.isArray(data) || data.length !== commands.length) throw new Error("upstash bad response");
    return items.map((_, i) => {
      const r = data[i * 2];
      if (!r || r.error || typeof r.result !== "number") throw new Error("upstash command failed");
      return r.result;
    });
  }
}
