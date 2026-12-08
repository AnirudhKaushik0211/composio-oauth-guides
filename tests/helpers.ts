import { countEvidence, TIER_LABELS, type Guide } from "../src/shared/guide";

export const unv = (note = "n") => ({ tag: "unverified" as const, note });

/** A small valid generated guide. Tests mutate copies of it. */
export function sampleGuide(over: Partial<Guide> = {}): Guide {
  const g: Guide = {
    schemaVersion: 1,
    kind: "generated",
    slug: "generated",
    app: { name: "Acme", website: "https://acme.com/" },
    generatedAt: "2026-12-08T00:00:00.000Z",
    tier: { level: 2, label: TIER_LABELS[2], rationale: "r" },
    headline: "h",
    timeToFirstToken: { value: { minMinutes: null, maxMinutes: null, text: "Not documented by the provider" }, evidence: unv() },
    approvalWait: { value: { required: "unknown", minDays: null, maxDays: null, text: "Not documented by the provider" }, evidence: unv() },
    needOwnAppBecause: [],
    steps: [1, 2, 3].map((n) => ({ n, title: `t${n}`, detail: "d", actor: "agent" as const, evidence: unv() })),
    requirements: [],
    agentSplit: { agentCanDo: [], youMustDo: [] },
    ifBlocked: [],
    composioStep: { text: "x", link: "https://docs.composio.dev/docs/auth-configuration/custom-auth-configs", evidence: unv() },
    sources: [{ id: "s1", url: "https://acme.com/docs", title: "Docs", fetchedAt: "2026-12-08T00:00:00.000Z", host: "acme.com", official: "app-domain" }],
    probes: [],
    summary: { claims: 0, tested: 0, documented: 0, unverified: 0 },
    disclaimer: "d",
    ...over,
  };
  g.summary = countEvidence(g);
  return g;
}

/** Collect a streaming NDJSON response into events. */
export function parseNdjson(text: string): any[] {
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
