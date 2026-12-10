import { GuideSchema, TIER_LABELS, type Guide } from "../shared/guide.js";
import { truncateText } from "./clamp.js";

type Path = (string | number)[];
type Js = any;

const URL_KEYS = new Set(["url", "website", "docsUrl", "link"]);
/** Optional fields that can be dropped without making the guide wrong. */
const OPTIONAL_KEYS = new Set(["website", "docsUrl", "link", "linkedFrom", "excerptHash", "probeId", "logId", "checkedAt", "why", "status", "statusReason", "generation"]);
const SLOT_LISTS = new Set(["needOwnAppBecause", "steps", "requirements", "ifBlocked"]);

function get(root: Js, path: Path): Js {
  let cur = root;
  for (const k of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

/** True when the path names an item or section that owns an `evidence` object (evidence rules report on these). */
function evidenceOwner(root: Js, p: Path): Js | null {
  const top = p[0];
  const ok =
    (p.length === 1 && (top === "timeToFirstToken" || top === "approvalWait" || top === "composioStep")) ||
    (p.length === 2 && typeof top === "string" && SLOT_LISTS.has(top)) ||
    (p.length === 3 && top === "agentSplit");
  if (!ok) return null;
  const o = get(root, p);
  return o && typeof o === "object" && o.evidence && typeof o.evidence === "object" ? o : null;
}

/** Index of the innermost array item on the path, or -1. */
function innermostItem(root: Js, p: Path): number {
  for (let i = p.length - 1; i >= 0; i--) {
    if (typeof p[i] === "number" && Array.isArray(get(root, p.slice(0, i)))) return i;
  }
  return -1;
}

export interface HealOptions {
  /** Code-owned generic steps used to refill the three-step minimum. */
  fillerSteps: () => Js[];
}

/**
 * One round: applies a fix for every reported issue by path. Evidence that fails its rules becomes
 * unverified; over-long text is cut; bad optional fields and bad array items are dropped.
 * Returns whether anything changed.
 */
function healRound(root: Js, issues: { code: string; path: PropertyKey[]; message: string; origin?: string; maximum?: unknown }[], opts: HealOptions): boolean {
  let changed = false;
  const removals = new Map<string, { arr: Path; idx: Set<number> }>();
  const queueRemoval = (p: Path): boolean => {
    const i = innermostItem(root, p);
    if (i < 0) return false;
    const arr = p.slice(0, i);
    const key = JSON.stringify(arr);
    const entry = removals.get(key) ?? { arr, idx: new Set<number>() };
    entry.idx.add(p[i] as number);
    removals.set(key, entry);
    return true;
  };

  for (const issue of issues) {
    const p = issue.path.map((k) => (typeof k === "symbol" ? String(k) : k)) as Path;
    if (p.length === 2 && p[0] === "tier" && p[1] === "label" && root.tier) {
      root.tier.label = TIER_LABELS[root.tier.level as 1 | 2 | 3] ?? "Self-serve plus review";
      changed = true;
      continue;
    }
    if (issue.code === "custom") {
      const owner = evidenceOwner(root, p);
      if (owner) {
        owner.evidence = { tag: "unverified", note: "This claim did not pass the guide's checks, so it is unverified." };
        changed = true;
        continue;
      }
    }
    const val = get(root, p);
    const last = p[p.length - 1];
    if (issue.code === "too_big" && issue.origin === "string" && typeof val === "string" && typeof issue.maximum === "number") {
      if (typeof last === "string" && URL_KEYS.has(last)) {
        // A truncated URL is a wrong URL: drop the optional field, or the whole item.
        const parent = get(root, p.slice(0, -1));
        if (OPTIONAL_KEYS.has(last) && parent) {
          delete parent[last];
          changed = true;
        } else if (queueRemoval(p)) changed = true;
      } else if (issue.maximum >= 1) {
        const parent = get(root, p.slice(0, -1));
        if (parent && last !== undefined) {
          parent[last] = truncateText(val, issue.maximum);
          changed = true;
        }
      }
      continue;
    }
    if (issue.code === "too_big" && issue.origin === "array" && Array.isArray(val) && typeof issue.maximum === "number") {
      val.length = issue.maximum;
      changed = true;
      continue;
    }
    if (issue.code === "too_small" && issue.origin === "array") {
      if (p.length === 1 && p[0] === "steps" && Array.isArray(val)) {
        const filler = opts.fillerSteps();
        while (val.length < 3 && filler.length) val.push(filler.shift());
        changed = true;
      }
      continue;
    }
    // Generic: drop an optional field that exists, otherwise the innermost array item.
    const parent = p.length ? get(root, p.slice(0, -1)) : undefined;
    if (typeof last === "string" && OPTIONAL_KEYS.has(last) && p.length > 1 && parent && typeof parent === "object" && last in parent) {
      delete parent[last];
      changed = true;
    } else if (queueRemoval(p)) changed = true;
  }

  for (const { arr, idx } of removals.values()) {
    const a = get(root, arr) as Js[];
    for (const i of [...idx].sort((x, y) => y - x)) a.splice(i, 1);
  }
  if (Array.isArray(root.steps)) {
    if (root.steps.length < 3) {
      const filler = opts.fillerSteps();
      while (root.steps.length < 3 && filler.length) root.steps.push(filler.shift());
    }
    root.steps.forEach((s: Js, i: number) => { if (s && typeof s === "object") s.n = i + 1; });
  }
  return changed;
}

/** Validate; on failure fix by issue path and validate again, up to maxRounds. Returns null when still invalid. */
export function healDraft(draft: unknown, opts: HealOptions, maxRounds = 5): Guide | null {
  const root = structuredClone(draft) as Js;
  for (let round = 0; round <= maxRounds; round++) {
    const r = GuideSchema.safeParse(root);
    if (r.success) return r.data;
    if (round === maxRounds || !healRound(root, r.error.issues as any, opts)) return null;
  }
  return null;
}
