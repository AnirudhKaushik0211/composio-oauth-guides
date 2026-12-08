/** Claim kind -> keywords (any one must appear in the quote). Kinds not listed get no relevance check. */
export const TOPIC_KEYWORDS: Record<string, string[]> = {
  "requirement:redirect-uri": ["redirect", "callback", "redirect_uri"],
  "requirement:scopes": ["scope", "scopes", "permission", "permissions"],
  "requirement:app-review": ["review", "verification", "verified", "approval", "approve", "submit"],
  "requirement:business-verification": ["business", "verification", "verify", "organization", "legal"],
  "requirement:paid-plan": ["plan", "paid", "pricing", "subscription", "premium", "tier", "fee"],
  "requirement:rate-limit": ["rate", "limit", "limits", "quota", "throttle"],
  "requirement:token-lifetime": ["expire", "expires", "expiration", "expiry", "lifetime", "refresh", "ttl"],
  "requirement:user-cap": ["users", "user limit", "cap", "limited to", "testing mode", "unverified"],
  approvalWait: ["review", "approval", "approve", "days", "weeks", "business days", "verification"],
};

export function normalizeText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the quote mentions at least one keyword. Single words match whole words; multi-word entries match as a phrase. */
export function quoteMentionsTopic(quote: string, keywords: string[]): boolean {
  const text = normalizeText(quote);
  const words = new Set(text.split(/[^a-z0-9_]+/).filter(Boolean));
  for (const w of [...words]) if (w.includes("_")) for (const part of w.split("_")) if (part) words.add(part);
  for (const k of keywords) {
    const kk = normalizeText(k);
    if (kk.includes(" ")) {
      const esc = kk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|[^a-z0-9_])${esc}($|[^a-z0-9_])`).test(text)) return true;
    } else if (words.has(kk)) return true;
  }
  return false;
}
