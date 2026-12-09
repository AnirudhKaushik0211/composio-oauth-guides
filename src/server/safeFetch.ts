// The single choke point for outbound requests to user-influenced URLs.
// Only this module may import undici / http (enforced by eslint no-restricted-imports).
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { isBlockedHostname, isBlockedIp } from "./ipguard.js";

export const MAX_BODY = 1024 * 1024; // 1 MB of decoded bytes
export const MAX_HOPS = 4;
export const TEXT_TYPES = ["text/html", "text/plain", "text/markdown", "application/json", "application/xml", "text/xml"];
export const USER_AGENT = "composio-oauth-guides/0.1 (OAuth setup guide research; read-only)";

export class BlockedTargetError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "BlockedTargetError";
  }
}
export class FetchBudgetError extends Error {}
export class DnsError extends Error {
  constructor(public code: string) {
    super(`DNS failure: ${code}`);
  }
}

export interface FetchResult {
  /** Final URL after validated redirects. */
  url: string;
  status: number;
  contentType: string;
  /** Decoded text, or null when discarded (content type, size, discardBody). */
  text: string | null;
  tooLarge: boolean;
  hops: number;
}
export interface FetchOptions {
  timeoutMs?: number;
  discardBody?: boolean;
  signal?: AbortSignal;
}
export interface Fetcher {
  (url: string, opts?: FetchOptions): Promise<FetchResult>;
  readonly count: number;
}

export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
export type Send = (url: URL, ip: { address: string; family: number }, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;

export interface SafeFetchDeps {
  lookup?: Lookup;
  send?: Send;
  maxFetches?: number;
}

const defaultLookup: Lookup = async (host) => {
  try {
    return await dnsLookup(host, { all: true });
  } catch (e: any) {
    throw new DnsError(String(e?.code ?? "EAI_FAIL"));
  }
};

const defaultSend: Send = async (url, ip, init) => {
  const agent = new Agent({
    connect: {
      // Pin the connection to the address that passed the block check. TLS still validates the original hostname.
      lookup: (_h: string, opts: any, cb: any) => {
        if (opts && opts.all) cb(null, [{ address: ip.address, family: ip.family }]);
        else cb(null, ip.address, ip.family);
      },
    },
  });
  try {
    const res = (await undiciFetch(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: init.headers,
      signal: init.signal,
      dispatcher: agent,
    })) as unknown as Response;
    // Keep the agent alive until the body is consumed; close it afterwards.
    const body = res.body;
    if (body) {
      const reader = body.getReader();
      const stream = new ReadableStream<Uint8Array>({
        async pull(c) {
          const { done, value } = await reader.read();
          if (done) {
            c.close();
            void agent.close();
          } else c.enqueue(value);
        },
        async cancel(r) {
          await reader.cancel(r);
          void agent.close();
        },
      });
      return new Response(stream, { status: res.status, headers: res.headers });
    }
    void agent.close();
    return res;
  } catch (e) {
    void agent.close();
    throw e;
  }
};

/** Validate one hop's URL and DNS; returns the address to pin. */
async function validateHop(u: URL, lookup: Lookup): Promise<{ address: string; family: number }> {
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new BlockedTargetError("scheme");
  if (u.username || u.password) throw new BlockedTargetError("userinfo");
  if (u.port && u.port !== "80" && u.port !== "443") throw new BlockedTargetError("port");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (isBlockedHostname(host)) throw new BlockedTargetError("hostname");
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (isBlockedIp(bare)) throw new BlockedTargetError("address");
    return { address: bare, family: isIP(bare) };
  }
  const addrs = await lookup(host);
  if (addrs.length === 0) throw new DnsError("ENOTFOUND");
  for (const a of addrs) if (isBlockedIp(a.address)) throw new BlockedTargetError("address");
  return addrs[0]!;
}

async function readCapped(res: Response, signal: AbortSignal): Promise<{ text: string | null; tooLarge: boolean }> {
  if (!res.body) return { text: "", tooLarge: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new Error("aborted");
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BODY) {
        await reader.cancel();
        return { text: null, tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  return { text: Buffer.concat(chunks).toString("utf8"), tooLarge: false };
}

export function createSafeFetch(deps: SafeFetchDeps = {}): Fetcher {
  const lookup = deps.lookup ?? defaultLookup;
  const send = deps.send ?? defaultSend;
  const maxFetches = deps.maxFetches ?? 16;
  let count = 0;

  const run = async (startUrl: string, opts: FetchOptions = {}): Promise<FetchResult> => {
    if (count >= maxFetches) throw new FetchBudgetError("fetch cap reached");
    count++;
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 8000);
    const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
    let current: URL;
    try {
      current = new URL(startUrl);
    } catch {
      throw new BlockedTargetError("url");
    }
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const ip = await validateHop(current, lookup);
      const res = await send(current, ip, {
        signal,
        headers: { "user-agent": USER_AGENT, accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.1", "accept-encoding": "gzip, br" },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        void res.body?.cancel();
        if (hop === MAX_HOPS) throw new BlockedTargetError("too many redirects");
        const next = new URL(res.headers.get("location")!, current);
        if (current.protocol === "https:" && next.protocol === "http:") throw new BlockedTargetError("https to http downgrade");
        current = next;
        continue;
      }
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const textual = TEXT_TYPES.includes(contentType);
      if (opts.discardBody || !textual) {
        void res.body?.cancel();
        return { url: current.toString(), status: res.status, contentType, text: null, tooLarge: false, hops: hop };
      }
      const { text, tooLarge } = await readCapped(res, signal);
      return { url: current.toString(), status: res.status, contentType, text, tooLarge, hops: hop };
    }
    throw new BlockedTargetError("too many redirects");
  };

  const fn = ((url: string, opts?: FetchOptions) => run(url, opts)) as Fetcher;
  Object.defineProperty(fn, "count", { get: () => count });
  return fn;
}

/** Resolve DNS and block-check a host without fetching (used before the stream opens). */
export async function checkHostResolvable(host: string, lookup: Lookup = defaultLookup): Promise<void> {
  await validateHop(new URL(`https://${host}/`), lookup);
}
