import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { getDomain, parse as parseHost } from "tldts";

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfterSec?: number,
  ) {
    super(message);
  }
}

export const MAX_BODY_BYTES = 2048;

/** Read a JSON body with a hard byte limit; never trusts Content-Length alone. */
export async function readJsonBody(req: AsyncIterable<Buffer | string> & { headers: IncomingMessage["headers"] }): Promise<unknown> {
  const ct = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct !== "application/json") throw new HttpError(415, "BAD_INPUT", "Content-Type must be application/json");
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new HttpError(413, "BAD_INPUT", "Request body too large");
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    const b = typeof c === "string" ? Buffer.from(c) : c;
    total += b.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, "BAD_INPUT", "Request body too large");
    chunks.push(b);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "BAD_INPUT", "Body must be valid JSON");
  }
}

const COMMON_TLDS = new Set([
  "com", "net", "org", "io", "dev", "app", "ai", "co", "us", "uk", "de", "fr", "in", "jp", "edu", "gov",
  "info", "biz", "xyz", "tech", "cloud", "online", "site", "so", "me", "tv", "sh", "to", "gg", "ly",
]);

function lastLabelIsTld(host: string): boolean {
  const last = host.split(".").pop() ?? "";
  return COMMON_TLDS.has(last) || (/^[a-z]{2}$/.test(last) && parseHost(`x.${last}`).isIcann === true);
}

export type ParsedQuery = { kind: "url"; host: string } | { kind: "name"; name: string };

const NAME_CHARS = /^[\p{L}\p{N} .,&'\-_/:@%]+$/u;
const CONTROL = /[\u0000-\u001f\u007f]/;

function badHost(host: string): boolean {
  return host === "localhost" || /\.(local|internal|localhost)$/.test(host);
}

/** Classify and validate a query. URL form is reduced to its bare host (path, query and fragment are discarded). */
export function parseQuery(raw: unknown): ParsedQuery {
  if (typeof raw !== "string") throw new HttpError(400, "BAD_INPUT", "query must be a string");
  const q = raw.trim();
  if (q.length < 2 || q.length > 200) throw new HttpError(400, "BAD_INPUT", "query must be 2 to 200 characters");
  if (CONTROL.test(q)) throw new HttpError(400, "BAD_INPUT", "query contains control characters");

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(q);
  const bareHostish = !/\s/.test(q) && /^[^/?#]+(?:[/?#].*)?$/.test(q);
  const bareHost = q.split(/[/?#]/)[0]!.toLowerCase();
  const looksLikeUrl = hasScheme || (bareHostish && bareHost.includes(".") && lastLabelIsTld(bareHost) && !bareHost.includes("@"));

  if (looksLikeUrl) {
    let u: URL;
    try {
      u = new URL(hasScheme ? q : `https://${q}`);
    } catch {
      throw new HttpError(400, "BAD_INPUT", "That does not look like a valid website address");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new HttpError(400, "BAD_INPUT", "Only http and https addresses are supported");
    if (u.username || u.password) throw new HttpError(400, "BAD_INPUT", "Addresses with credentials are not supported");
    if (u.port && u.port !== "80" && u.port !== "443") throw new HttpError(422, "BLOCKED_TARGET", "That address can't be fetched");
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    const bare = host.replace(/^\[|\]$/g, "");
    if (isIP(bare) || /^[0-9.]+$/.test(host) || /^0x/i.test(host)) throw new HttpError(422, "BLOCKED_TARGET", "That address can't be fetched");
    if (!host.includes(".") || badHost(host)) throw new HttpError(422, "BLOCKED_TARGET", "That address can't be fetched");
    return { kind: "url", host };
  }

  if (!NAME_CHARS.test(q)) throw new HttpError(400, "BAD_INPUT", "query contains characters that are not allowed in an app name");
  return { kind: "name", name: q };
}

/** Registrable domain via the Public Suffix List including private suffixes (x.vercel.app vs y.vercel.app). */
export function registrableDomain(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: true });
}

/** Origin check: a present Origin header must match the request host. */
export function originAllowed(headers: IncomingMessage["headers"], onVercel: boolean): boolean {
  const origin = headers.origin;
  if (!origin) return true;
  let oh: string;
  try {
    oh = new URL(String(origin)).host.toLowerCase();
  } catch {
    return false;
  }
  const fwd = headers["x-forwarded-host"];
  const reqHost = String((onVercel && fwd ? fwd : headers.host) ?? "").split(",")[0]!.trim().toLowerCase();
  return oh === reqHost;
}
