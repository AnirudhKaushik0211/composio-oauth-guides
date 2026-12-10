import { z } from "zod";
import { allowedUrl } from "./allowed-url.js";

// ---------- Evidence ----------
export const TAGS = ["tested", "documented", "unverified"] as const;
export type Tag = (typeof TAGS)[number];

export const PARTIAL_REASON = "The model's answer did not pass validation; showing only what the agent could confirm.";

export const TIER_LABELS = { 1: "Easy self-serve", 2: "Self-serve plus review", 3: "Heavily gated" } as const;

const SourceRef = z.object({ sourceId: z.string().min(1).max(8), quote: z.string().min(1).max(300) });

// What the model may produce: no checkedAt, no logId (code-owned).
export const ModelEvidenceSchema = z.object({
  tag: z.enum(TAGS),
  sources: z.array(SourceRef).max(3).optional(),
  probeId: z.string().max(20).optional(),
  note: z.string().max(200).optional(),
});
export const EvidenceSchema = ModelEvidenceSchema.extend({
  logId: z.string().max(60).optional(),
  checkedAt: z.string().max(40).optional(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

const SEVERITIES = ["blocker", "slow", "minor"] as const;
const CATEGORIES = [
  "redirect-uri", "scopes", "app-review", "business-verification", "paid-plan",
  "rate-limit", "token-lifetime", "user-cap", "other",
] as const;
const YOU_REASONS = ["login", "2fa", "payment", "identity", "legal", "human-review", "other"] as const;

// Shared field schemas, built per evidence schema, so ModelGuideSchema is written out rather than derived with omit().
function fields<E extends z.ZodType>(E: E) {
  const ev = <T extends z.ZodType>(value: T) => z.object({ value, evidence: E });
  return {
    timeToFirstToken: ev(
      z.object({
        minMinutes: z.number().int().min(0).max(100000).nullable(),
        maxMinutes: z.number().int().min(0).max(100000).nullable(),
        text: z.string().max(200),
      }),
    ),
    approvalWait: ev(
      z.object({
        required: z.enum(["no", "for-public-distribution", "yes", "unknown"]),
        minDays: z.number().int().min(0).max(3650).nullable(),
        maxDays: z.number().int().min(0).max(3650).nullable(),
        text: z.string().max(200),
      }),
    ),
    needOwnAppBecause: z.array(ev(z.string().max(300))).max(6),
    steps: z
      .array(
        z.object({
          n: z.number().int().min(1).max(99),
          title: z.string().min(1).max(120),
          detail: z.string().max(600),
          actor: z.enum(["agent", "you", "either"]),
          why: z.string().max(300).optional(),
          evidence: E,
        }),
      )
      .min(3)
      .max(15),
    requirements: z
      .array(
        z.object({
          category: z.enum(CATEGORIES),
          title: z.string().min(1).max(120),
          detail: z.string().max(600),
          severity: z.enum(SEVERITIES),
          evidence: E,
        }),
      )
      .max(20),
    agentSplit: z.object({
      agentCanDo: z.array(z.object({ item: z.string().min(1).max(300), evidence: E })).max(10),
      youMustDo: z
        .array(z.object({ item: z.string().min(1).max(300), reason: z.enum(YOU_REASONS), evidence: E }))
        .max(10),
    }),
    ifBlocked: z
      .array(
        z.object({
          symptom: z.string().min(1).max(200),
          action: z.string().min(1).max(400),
          link: z.string().url().max(500).optional(),
          evidence: E,
        }),
      )
      .max(8),
  };
}

const Level = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const tierModel = z.object({ level: Level, rationale: z.string().max(400) });
const tierGuide = z.object({ level: Level, label: z.string(), rationale: z.string().max(400) });

// ---------- Model-facing guide ----------
const mf = fields(ModelEvidenceSchema);
export const ModelGuideSchema = z.object({
  tier: tierModel,
  headline: z.string().max(200),
  timeToFirstToken: mf.timeToFirstToken,
  approvalWait: mf.approvalWait,
  needOwnAppBecause: mf.needOwnAppBecause,
  steps: mf.steps,
  requirements: mf.requirements,
  agentSplit: mf.agentSplit,
  ifBlocked: mf.ifBlocked,
  sources: z.array(z.object({ id: z.string().min(1).max(8) })).max(12),
});
export type ModelGuide = z.infer<typeof ModelGuideSchema>;

// ---------- Stored / rendered guide ----------
export const SourceSchema = z.object({
  id: z.string().min(1).max(8),
  url: z.string().url().max(500),
  title: z.string().max(200),
  fetchedAt: z.string().max(40),
  excerptHash: z.string().max(100).optional(),
  host: z.string().max(200),
  official: z.enum(["allowlist", "app-domain", "app-linked", "other"]),
  linkedFrom: z.string().max(200).optional(),
});
export type Source = z.infer<typeof SourceSchema>;

export const ProbeSchema = z.object({
  id: z.string().max(20),
  kind: z.enum(["discovery-doc", "page-reachable", "console-reachable"]),
  url: z.string().url().max(500),
  result: z.string().max(300),
  status: z.number().int().optional(),
  at: z.string().max(40),
});
export type Probe = z.infer<typeof ProbeSchema>;

const gf = fields(EvidenceSchema);
export const GuideBaseShape = z.object({
  schemaVersion: z.literal(1),
  kind: z.enum(["curated", "generated"]),
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  app: z.object({
    name: z.string().min(1).max(100),
    website: z.string().url().max(300).optional(),
    docsUrl: z.string().url().max(500).optional(),
  }),
  generatedAt: z.string().max(40),
  tier: tierGuide,
  headline: z.string().max(200),
  ...gf,
  composioStep: z.object({ text: z.string().max(500), link: z.string().url().max(500), evidence: EvidenceSchema }),
  sources: z.array(SourceSchema).max(12),
  probes: z.array(ProbeSchema).max(10).default([]),
  summary: z.object({
    claims: z.number().int(), tested: z.number().int(), documented: z.number().int(), unverified: z.number().int(),
  }),
  generation: z.object({ searchProvider: z.enum(["gemini-grounding", "none"]) }).optional(),
  disclaimer: z.string().max(600),
  checkedAt: z.string().max(40).optional(),
  /** Set only by the live generator when the model output could not be fully validated. */
  status: z.literal("partial").optional(),
  statusReason: z.string().max(300).optional(),
});

export type Guide = z.infer<typeof GuideBaseShape>;

/** Every Evidence object counted in the summary (headline and tier.rationale are excluded). */
export function evidenceList(g: Pick<Guide, "timeToFirstToken" | "approvalWait" | "needOwnAppBecause" | "steps" | "requirements" | "agentSplit" | "ifBlocked" | "composioStep">): Evidence[] {
  return [
    g.timeToFirstToken.evidence,
    g.approvalWait.evidence,
    ...g.needOwnAppBecause.map((x) => x.evidence),
    ...g.steps.map((x) => x.evidence),
    ...g.requirements.map((x) => x.evidence),
    ...g.agentSplit.agentCanDo.map((x) => x.evidence),
    ...g.agentSplit.youMustDo.map((x) => x.evidence),
    ...g.ifBlocked.map((x) => x.evidence),
    g.composioStep.evidence,
  ];
}

export function countEvidence(g: Parameters<typeof evidenceList>[0]): Guide["summary"] {
  const list = evidenceList(g);
  const out = { claims: list.length, tested: 0, documented: 0, unverified: 0 };
  for (const e of list) out[e.tag]++;
  return out;
}

export const MAX_GUIDE_BYTES = 60000;

export const GuideSchema = GuideBaseShape.superRefine((g, ctx) => {
  const add = (message: string, path: (string | number)[]) => ctx.addIssue({ code: "custom", message, path });
  const sourceIds = new Set(g.sources.map((s) => s.id));
  const probeIds = new Set(g.probes.map((p) => p.id));

  const checkEv = (e: Evidence, path: (string | number)[]) => {
    if (e.tag === "documented") {
      if (!e.sources || e.sources.length < 1) add("documented evidence needs at least one source", path);
      for (const s of e.sources ?? []) if (!sourceIds.has(s.sourceId)) add(`unknown sourceId ${s.sourceId}`, path);
    }
    if (e.tag === "unverified" && !(e.note && e.note.length >= 1)) add("unverified evidence needs a note", path);
    if (e.tag === "tested") {
      const has = [e.probeId, e.logId].filter(Boolean).length;
      if (has !== 1) add("tested evidence needs exactly one of probeId or logId", path);
      if (g.kind === "generated") {
        if (!e.probeId || !probeIds.has(e.probeId)) add("generated tested evidence needs an existing probeId", path);
      } else if (!e.logId) add("curated tested evidence needs a logId", path);
    }
  };

  const slots: [Evidence, (string | number)[]][] = [
    [g.timeToFirstToken.evidence, ["timeToFirstToken"]],
    [g.approvalWait.evidence, ["approvalWait"]],
    ...g.needOwnAppBecause.map((x, i): [Evidence, (string | number)[]] => [x.evidence, ["needOwnAppBecause", i]]),
    ...g.steps.map((x, i): [Evidence, (string | number)[]] => [x.evidence, ["steps", i]]),
    ...g.requirements.map((x, i): [Evidence, (string | number)[]] => [x.evidence, ["requirements", i]]),
    ...g.agentSplit.agentCanDo.map((x, i): [Evidence, (string | number)[]] => [x.evidence, ["agentSplit", "agentCanDo", i]]),
    ...g.agentSplit.youMustDo.map((x, i): [Evidence, (string | number)[]] => [x.evidence, ["agentSplit", "youMustDo", i]]),
    ...g.ifBlocked.map((x, i): [Evidence, (string | number)[]] => [x.evidence, ["ifBlocked", i]]),
    [g.composioStep.evidence, ["composioStep"]],
  ];
  for (const [e, p] of slots) checkEv(e, p);

  g.steps.forEach((s, i) => {
    if (s.actor === "you" && !s.why) add("steps with actor 'you' need a why", ["steps", i, "why"]);
  });
  if (g.tier.label !== TIER_LABELS[g.tier.level]) add("tier.label must match tier.level", ["tier", "label"]);

  const aw = g.approvalWait;
  if (
    (aw.value.required === "for-public-distribution" || aw.value.required === "yes") &&
    aw.value.minDays === null && aw.value.maxDays === null && aw.evidence.tag !== "unverified"
  ) add("approval required without day numbers is only allowed when unverified", ["approvalWait"]);

  // URL rule
  const urlFields: [string | undefined, (string | number)[]][] = [
    [g.app.website, ["app", "website"]],
    [g.app.docsUrl, ["app", "docsUrl"]],
    [g.composioStep.link, ["composioStep", "link"]],
    ...g.ifBlocked.map((x, i): [string | undefined, (string | number)[]] => [x.link, ["ifBlocked", i, "link"]]),
  ];
  for (const [u, p] of urlFields) if (u !== undefined && !allowedUrl(u, g)) add(`URL not allowed: ${u}`, p);
  g.sources.forEach((s, i) => {
    try {
      const u = new URL(s.url);
      if (u.protocol !== "https:" || u.username || u.password) add("source url must be https without userinfo", ["sources", i, "url"]);
    } catch {
      add("bad source url", ["sources", i, "url"]);
    }
  });
});

export type SummaryCounts = Guide["summary"];

export function parseGuide(data: unknown): Guide {
  return GuideSchema.parse(data);
}

// ---------- Verification log ----------
export const VerificationEntrySchema = z.object({
  id: z.string().min(1).max(40),
  guideSlug: z.string().min(1).max(40),
  kind: z.enum(["setup-attempt", "claim-check"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  action: z.string().max(600).optional(),
  observed: z.string().max(800).optional(),
  claimRef: z.string().max(200).optional(),
  outcome: z.enum(["confirmed", "corrected", "could-not-verify"]),
  before: z.string().max(800).optional(),
  after: z.string().max(800).optional(),
  sourceUrl: z.string().url().optional(),
  note: z.string().max(800).optional(),
});
export type VerificationEntry = z.infer<typeof VerificationEntrySchema>;

/** Resolve an RFC 6901 JSON Pointer; returns undefined when it does not exist. */
export function resolvePointer(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  if (!pointer.startsWith("/")) return undefined;
  let cur: any = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object" || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

export function checkVerificationEntry(e: VerificationEntry): string[] {
  const errs: string[] = [];
  if (e.outcome === "corrected" && !(e.before && e.after)) errs.push(`${e.id}: corrected needs before and after`);
  if (e.outcome === "could-not-verify" && !e.note) errs.push(`${e.id}: could-not-verify needs a note`);
  if (e.kind === "claim-check" && !e.claimRef) errs.push(`${e.id}: claim-check needs claimRef`);
  if (e.kind === "setup-attempt" && !(e.action && e.observed)) errs.push(`${e.id}: setup-attempt needs action and observed`);
  return errs;
}

