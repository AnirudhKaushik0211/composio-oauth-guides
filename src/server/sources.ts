import { parse as parseHost } from "tldts";
import { allowlistProviders, normalizeName } from "./official-hosts.js";
import type { Source } from "../shared/guide.js";
import { registrableDomain } from "./validate.js";

export const LINK_DENY = new Set([
  "github.com", "gitlab.com", "x.com", "twitter.com", "linkedin.com", "facebook.com", "instagram.com",
  "youtube.com", "medium.com", "reddit.com", "stackoverflow.com", "apple.com", "google.com",
]);
export const MAX_LINKED_DOMAINS = 10;

export interface Subject {
  /** Provider id from the alias table, or null for an unfamiliar app. */
  provider: string | null;
  /** Registrable domains that count as the app's own. */
  domains: string[];
  /** True when the user typed the URL (so sources are self-supplied). */
  typedUrl: boolean;
  /** Typed host, when the query was a URL. */
  typedHost?: string;
}

/** Label of a registrable domain without its public suffix: zoho.com -> zoho. */
export function domainLabel(domain: string): string {
  return parseHost(domain, { allowPrivateDomains: true }).domainWithoutSuffix ?? "";
}

/** Name query: every registrable domain among the results whose label equals N(name). */
export function subjectDomainsForName(name: string, resultUrls: string[]): string[] {
  const n = normalizeName(name);
  const out = new Set<string>();
  for (const u of resultUrls) {
    let host: string;
    try {
      host = new URL(u).hostname;
    } catch {
      continue;
    }
    const d = registrableDomain(host);
    if (d && domainLabel(d) === n) out.add(d);
  }
  return [...out];
}

/** Map of linked registrable domain -> homepage host it was linked from. */
export function linkedDomains(homepageUrl: string, links: string[], subjectDomains: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const homeHost = new URL(homepageUrl).hostname;
  for (const l of links) {
    let h: string;
    try {
      const u = new URL(l);
      if (u.protocol !== "https:") continue;
      h = u.hostname;
    } catch {
      continue;
    }
    const d = registrableDomain(h);
    if (!d || subjectDomains.includes(d) || LINK_DENY.has(d) || out.has(d)) continue;
    if (out.size >= MAX_LINKED_DOMAINS) break;
    out.set(d, homeHost);
  }
  return out;
}

export function classifyUrl(
  url: string,
  subject: Subject,
  linked: Map<string, string> | null,
): { official: Source["official"]; linkedFrom?: string } {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { official: "other" };
  }
  if (subject.provider && allowlistProviders(url).includes(subject.provider)) return { official: "allowlist" };
  const d = registrableDomain(host);
  if (d && subject.domains.includes(d)) return { official: "app-domain" };
  if (d && linked && linked.has(d)) return { official: "app-linked", linkedFrom: linked.get(d) };
  return { official: "other" };
}
