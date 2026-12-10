import { z } from "zod";
import { ModelGuideSchema, type ModelGuide } from "../shared/guide.js";

/**
 * Tolerant reading of model output. The model is asked for JSON matching ModelGuideSchema, but
 * small models often ignore length caps, enum case, numeric types and unknown keys. This module
 * repairs only shape problems that cannot change meaning: trim, truncate over-long strings,
 * match enums case-insensitively, coerce numeric strings, cut lists to their max, drop unknown keys.
 * Evidence rules (verbatim quotes, probe pairing, number checks) are NOT touched here.
 */

type Js = any;

export interface Issue {
  path: string;
  message: string;
}

/** What survives of a model answer: whole sections that validate, and list items that validate one by one. */
export type Candidate = Partial<Pick<ModelGuide, "timeToFirstToken" | "approvalWait" | "needOwnAppBecause" | "steps" | "requirements" | "ifBlocked">> & {
  agentSplit?: Partial<ModelGuide["agentSplit"]>;
};

export interface TolerantResult {
  /** Set only when the normalized output passes the strict ModelGuideSchema. */
  mg: ModelGuide | null;
  candidate: Candidate | null;
  issues: Issue[];
  /** List items removed because they did not validate on their own. */
  dropped: number;
}

export function summarizeIssues(issues: { path: PropertyKey[]; message: string }[], max = 10): Issue[] {
  return issues.slice(0, max).map((i) => ({ path: i.path.map(String).join("."), message: i.message.slice(0, 160) }));
}

function norm(v: unknown, s: Js): unknown {
  if (!s || typeof s !== "object") return v;
  if (s.anyOf) {
    const branches: Js[] = s.anyOf;
    const nullable = branches.some((b) => b?.type === "null");
    if (v === null) return null;
    if (nullable && typeof v === "string" && v.trim().toLowerCase() === "null") return null;
    for (const b of branches) {
      if (b?.type === "null") continue;
      const r = norm(v, b);
      if (fits(r, b)) return r;
    }
    return v;
  }
  if (s.const !== undefined) {
    if (typeof v === "string" && v.trim() !== "" && Number(v) === s.const) return s.const;
    return v;
  }
  switch (s.type) {
    case "string": {
      if (typeof v !== "string") return v;
      let t = v.trim();
      if (Array.isArray(s.enum)) {
        const key = (x: string) => x.toLowerCase().replace(/[\s_]+/g, "-");
        const hit = (s.enum as string[]).find((e) => key(e) === key(t));
        return hit ?? t;
      }
      if (typeof s.maxLength === "number" && t.length > s.maxLength) t = t.slice(0, s.maxLength).trimEnd();
      return t;
    }
    case "integer":
    case "number": {
      let n = v;
      if (typeof n === "string" && n.trim() !== "" && Number.isFinite(Number(n))) n = Number(n);
      if (typeof n === "number" && s.type === "integer" && !Number.isInteger(n)) n = Math.round(n);
      return n;
    }
    case "array": {
      if (!Array.isArray(v)) return v;
      const cut = typeof s.maxItems === "number" ? v.slice(0, s.maxItems) : v;
      return cut.map((x) => norm(x, s.items));
    }
    case "object": {
      if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
      const props: Record<string, Js> = s.properties ?? {};
      const required: string[] = s.required ?? [];
      const out: Record<string, unknown> = {};
      for (const [k, ps] of Object.entries(props)) {
        if (!(k in (v as object))) continue;
        const val = (v as Record<string, unknown>)[k];
        if (val === null && !required.includes(k) && !(ps?.anyOf ?? []).some((b: Js) => b?.type === "null")) continue;
        out[k] = norm(val, ps);
      }
      return out;
    }
    default:
      return v;
  }
}

function fits(v: unknown, b: Js): boolean {
  if (b.const !== undefined) return v === b.const;
  if (b.type === "integer") return typeof v === "number" && Number.isInteger(v);
  if (b.type === "number") return typeof v === "number";
  if (b.type === "string") return typeof v === "string";
  return true;
}

const shape = ModelGuideSchema.shape;

export function tolerantParse(raw: unknown, jsonSchema: object, sourceIds: string[]): TolerantResult {
  const fail = (): TolerantResult => {
    const r = ModelGuideSchema.safeParse(raw);
    return { mg: null, candidate: null, issues: r.success ? [{ path: "", message: "unexpected" }] : summarizeIssues(r.error.issues), dropped: 0 };
  };
  const n = norm(raw, jsonSchema) as Js;
  if (n === null || typeof n !== "object" || Array.isArray(n)) return fail();

  let dropped = 0;
  const keep = <T>(arr: unknown, el: z.ZodType<T>, pre?: (x: unknown, i: number) => unknown): T[] => {
    if (!Array.isArray(arr)) return [];
    const out: T[] = [];
    arr.forEach((x, i) => {
      const r = el.safeParse(pre ? pre(x, i) : x);
      if (r.success) out.push(r.data);
      else dropped++;
    });
    return out;
  };
  const sec = <T>(v: unknown, sch: z.ZodType<T>): T | undefined => {
    const r = sch.safeParse(v);
    return r.success ? r.data : undefined;
  };

  const agent = n.agentSplit && typeof n.agentSplit === "object" ? n.agentSplit : {};
  const candidate: Candidate = {
    timeToFirstToken: sec(n.timeToFirstToken, shape.timeToFirstToken),
    approvalWait: sec(n.approvalWait, shape.approvalWait),
    needOwnAppBecause: keep(n.needOwnAppBecause, shape.needOwnAppBecause.element),
    // A step the page says "you" must do needs a reason; without one the final guide would be rejected, so the step is dropped.
    steps: keep(n.steps, shape.steps.element, (x, i) => (x && typeof x === "object" && !("n" in x) ? { ...x, n: i + 1 } : x)).filter((s) => s.actor !== "you" || Boolean(s.why)),
    requirements: keep(n.requirements, shape.requirements.element),
    ifBlocked: keep(n.ifBlocked, shape.ifBlocked.element),
    agentSplit: { agentCanDo: keep(agent.agentCanDo, shape.agentSplit.shape.agentCanDo.element), youMustDo: keep(agent.youMustDo, shape.agentSplit.shape.youMustDo.element) },
  };

  const assembled = {
    tier: n.tier,
    headline: n.headline,
    timeToFirstToken: candidate.timeToFirstToken,
    approvalWait: candidate.approvalWait,
    needOwnAppBecause: candidate.needOwnAppBecause,
    steps: candidate.steps,
    requirements: candidate.requirements,
    agentSplit: candidate.agentSplit,
    ifBlocked: candidate.ifBlocked,
    // Code-owned: every fetched source is available to quote from.
    sources: sourceIds.map((id) => ({ id })),
  };
  const strict = ModelGuideSchema.safeParse(assembled);
  if (strict.success) return { mg: strict.data, candidate, issues: [], dropped };
  return { mg: null, candidate, issues: summarizeIssues(strict.error.issues), dropped };
}
