import type { Probe } from "../shared/guide.js";
import { BlockedTargetError, DnsError, type Fetcher } from "./safeFetch.js";

export const CONSOLE_RE = /\/(console|dashboard|my-?apps|developer-settings|apps)(\/|$|\?)/i;
const SIGNIN_RE = /(login|log-in|signin|sign-in|sso|accounts\.|\/auth)/i;
const DISCOVERY_PATHS = ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"];

function failure(e: unknown): string {
  if (e instanceof BlockedTargetError) return "failed: blocked address";
  if (e instanceof DnsError) return "failed: host not found";
  if ((e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError") return "failed: timeout";
  return "failed: request error";
}

export interface ProbeInput {
  fetcher: Fetcher;
  /** Host of the subject domain's homepage, for discovery documents. */
  discoveryHost?: string;
  /** Console-looking URLs found on fetched pages, already restricted to subject / allowlisted hosts. */
  consoleUrls: string[];
  /** Pages already fetched: used for page-reachable probes without new requests. */
  pages: { url: string; status: number }[];
  signal?: AbortSignal;
  now: Date;
}

/** Deterministic probes. No logins, no form posts, no authorization requests. Result strings come from fixed templates. */
export async function runProbes(inp: ProbeInput): Promise<Probe[]> {
  const out: Probe[] = [];
  const at = inp.now.toISOString();
  let n = 0;
  const push = (kind: Probe["kind"], url: string, result: string, status?: number) => {
    if (url.length > 500) return; // ProbeSchema caps url at 500; long console redirects would fail the whole guide
    if (out.length < 10) out.push({ id: `p${++n}`, kind, url, result, ...(status !== undefined ? { status } : {}), at });
  };

  const jobs: Promise<void>[] = [];
  if (inp.discoveryHost) {
    for (const p of DISCOVERY_PATHS) {
      const url = `https://${inp.discoveryHost}${p}`;
      jobs.push(
        inp.fetcher(url, { timeoutMs: 6000, signal: inp.signal }).then(
          (r) => {
            let fields: string[] = [];
            if (r.status === 200 && r.text) {
              try {
                const j = JSON.parse(r.text);
                fields = ["authorization_endpoint", "token_endpoint", "scopes_supported"].filter((f) => j && typeof j === "object" && f in j);
              } catch {
                /* not JSON */
              }
            }
            const found = r.status === 200 && fields.length > 0;
            push("discovery-doc", url, found ? `found; fields present: ${fields.join(", ")}` : `not found (status ${r.status})`, r.status);
          },
          (e) => push("discovery-doc", url, failure(e)),
        ),
      );
    }
  }
  for (const url of inp.consoleUrls.slice(0, 2)) {
    jobs.push(
      inp.fetcher(url, { timeoutMs: 6000, discardBody: true, signal: inp.signal }).then(
        (r) => {
          const redirected = r.url !== url;
          const signin = r.status === 401 || r.status === 403 || (redirected && SIGNIN_RE.test(r.url)) || SIGNIN_RE.test(new URL(r.url).pathname);
          push("console-reachable", url, signin ? `requires sign-in (status ${r.status})` : `status ${r.status}`, r.status);
        },
        (e) => push("console-reachable", url, failure(e)),
      ),
    );
  }
  await Promise.allSettled(jobs);
  // Re-number deterministically after concurrent completion: discovery, then console.
  const order = { "discovery-doc": 0, "console-reachable": 1, "page-reachable": 2 } as const;
  out.sort((a, b) => order[a.kind] - order[b.kind] || a.url.localeCompare(b.url));
  out.forEach((p, i) => (p.id = `p${i + 1}`));
  for (const pg of inp.pages.slice(0, 2)) {
    if (out.length < 10 && pg.url.length <= 500) out.push({ id: `p${out.length + 1}`, kind: "page-reachable", url: pg.url, result: `status ${pg.status}`, status: pg.status, at });
  }
  return out;
}
