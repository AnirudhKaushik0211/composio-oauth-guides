import { registrableDomain } from "./validate.js";

export interface AllowlistEntry {
  host: string;
  pathPrefix?: string[];
  provider: string;
}

/**
 * Exact hosts only, no registrable-domain wildcards. Never add: docs.google.com, sites.google.com, groups.google.com,
 * gists, any github.com path outside /login/oauth, *.github.io, or community / Q&A paths.
 * docs.composio.dev is handled separately (ALWAYS_ALLOWED_HOSTS in allowed-url.ts).
 */
export const OFFICIAL_HOSTS: AllowlistEntry[] = [
  { host: "docs.github.com", provider: "github" },
  { host: "github.com", pathPrefix: ["/login/oauth"], provider: "github" },
  { host: "api.slack.com", provider: "slack" },
  { host: "docs.slack.dev", provider: "slack" },
  { host: "developers.notion.com", provider: "notion" },
  { host: "developers.hubspot.com", provider: "hubspot" },
  { host: "developers.google.com", provider: "google" },
  { host: "support.google.com", pathPrefix: ["/cloud/answer/"], provider: "google" },
  { host: "developers.facebook.com", provider: "meta" },
  { host: "developers.zoom.us", provider: "zoom" },
  { host: "learn.microsoft.com", pathPrefix: ["/en-us/entra/", "/entra/", "/en-us/graph/", "/graph/"], provider: "microsoft" },
  { host: "learn.microsoft.com", pathPrefix: ["/en-us/linkedin/"], provider: "linkedin" },
  // Composio docs: used by curated guides for the "Connect it to Composio" step only.
  { host: "docs.composio.dev", provider: "composio" },
];

interface Alias {
  names: string[]; // normalized with normalizeName()
  domains: string[]; // registrable domains
}

export const PROVIDER_ALIASES: Record<string, Alias> = {
  github: { names: ["github", "githuboauth"], domains: ["github.com"] },
  slack: { names: ["slack"], domains: ["slack.com"] },
  notion: { names: ["notion"], domains: ["notion.so", "notion.com"] },
  hubspot: { names: ["hubspot"], domains: ["hubspot.com"] },
  google: { names: ["google", "gmail", "googledrive", "googleworkspace", "googlecloud", "googlecalendar"], domains: ["google.com", "gmail.com"] },
  meta: { names: ["meta", "facebook", "instagram", "facebooklogin"], domains: ["facebook.com", "instagram.com", "meta.com"] },
  zoom: { names: ["zoom"], domains: ["zoom.us", "zoom.com"] },
  microsoft: { names: ["microsoft", "azuread", "entra", "outlook", "microsoftgraph"], domains: ["microsoft.com", "office.com", "live.com"] },
  linkedin: { names: ["linkedin"], domains: ["linkedin.com"] },
};

const TRAILING = new Set(["api", "crm", "app", "cloud", "suite", "workspace"]);

/** Name normalization N: NFKC, lowercase, drop one trailing generic word (if >= 3 chars remain), keep only [a-z0-9]. */
export function normalizeName(name: string): string {
  const tokens = name.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && TRAILING.has(tokens[tokens.length - 1]!)) {
    const rest = tokens.slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
    if (rest.length >= 3) return rest;
  }
  return tokens.join("").replace(/[^a-z0-9]/g, "");
}

export function providerForName(name: string): string | null {
  const n = normalizeName(name);
  for (const [id, a] of Object.entries(PROVIDER_ALIASES)) if (a.names.includes(n)) return id;
  return null;
}

export function providerForHost(host: string): string | null {
  const d = registrableDomain(host);
  if (!d) return null;
  for (const [id, a] of Object.entries(PROVIDER_ALIASES)) if (a.domains.includes(d)) return id;
  return null;
}

/** Provider id of the allowlist entry that matches this URL, or null. */
export function allowlistProviders(url: string): string[] {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  if (u.protocol !== "https:") return [];
  const host = u.hostname.toLowerCase();
  return OFFICIAL_HOSTS.filter(
    (e) =>
      e.host === host &&
      (!e.pathPrefix ||
        e.pathPrefix.some((p) => {
          const base = p.replace(/\/$/, "");
          return u.pathname === base || u.pathname.startsWith(base + "/");
        })),
  ).map((e) => e.provider);
}
