/** Hosts always allowed as link targets in addition to the guide's own sources and website. */
export const ALWAYS_ALLOWED_HOSTS = ["docs.composio.dev"];

interface UrlContext {
  sources: { url: string }[];
  app: { website?: string };
}

function hostOf(u: string): string | null {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return null;
  }
}

/** The single URL rule: https, no userinfo, host equals a source host, the app website host, or an always-allowed host. */
export function allowedUrl(url: string, guide: UrlContext): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.host.toLowerCase();
  if (ALWAYS_ALLOWED_HOSTS.includes(host)) return true;
  if (guide.app.website && hostOf(guide.app.website) === host) return true;
  return guide.sources.some((s) => hostOf(s.url) === host);
}
