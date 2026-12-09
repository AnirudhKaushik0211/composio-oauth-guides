import type { Evidence, ModelGuide, Probe, Source } from "../shared/guide.js";
import { normalizeText, quoteMentionsTopic, TOPIC_KEYWORDS } from "./topic-keywords.js";

export { normalizeText };

export interface EvSource {
  id: string;
  official: Source["official"];
  /** Stored page text (keyword windows for generated guides, full text for curated). */
  text: string;
}
export interface EvidenceCtx {
  sources: Map<string, EvSource>;
  probes: Probe[];
  /** Source ids the model declared in ModelGuide.sources. When given, references to other ids are ignored. */
  declared?: Set<string>;
}

type MutEv = Evidence;

// ---------- numeric rule ----------
const WORD_NUMS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, sixty: 60, ninety: 90,
};
const NUM = `(\\d+|${Object.keys(WORD_NUMS).join("|")})`;
const UNIT = "(minutes?|mins?|hours?|hrs?|business days?|days?|weeks?|months?)";
const MINUTE_FACTORS: Record<string, number> = { minute: 1, min: 1, hour: 60, hr: 60 };
const DAY_FACTORS: Record<string, number> = { day: 1, "business day": 1, week: 7, month: 30 };

function toNum(t: string): number {
  return /^\d+$/.test(t) ? Number(t) : WORD_NUMS[t]!;
}
function unitKey(u: string): string {
  return u.replace(/s$/, "");
}

export interface QuotedNumbers {
  minutes: Set<number>;
  days: Set<number>;
  bare: Set<number>;
}

export function numbersFromQuotes(quotes: string[]): QuotedNumbers {
  const out: QuotedNumbers = { minutes: new Set(), days: new Set(), bare: new Set() };
  const add = (n: number, unit: string) => {
    const k = unitKey(unit);
    if (k in MINUTE_FACTORS) out.minutes.add(n * MINUTE_FACTORS[k]!);
    else if (k in DAY_FACTORS) out.days.add(n * DAY_FACTORS[k]!);
  };
  for (const raw of quotes) {
    let q = normalizeText(raw);
    for (const m of q.matchAll(/\d+/g)) out.bare.add(Number(m[0]));
    if (/\bhalf an hour\b/.test(q)) {
      out.minutes.add(30);
      q = q.replace(/\bhalf an hour\b/g, " ");
    }
    if (/\ban hour\b/.test(q)) out.minutes.add(60);
    for (const m of q.matchAll(/\b(a|an) (minute|hour|day|week|month)\b/g)) add(1, m[2]!);
    const range = new RegExp(`\\b${NUM}\\s*(?:-|to)\\s*${NUM}[\\s-]*${UNIT}\\b`, "g");
    for (const m of q.matchAll(range)) {
      add(toNum(m[1]!), m[3]!);
      add(toNum(m[2]!), m[3]!);
    }
    const single = new RegExp(`\\b${NUM}[\\s-]*${UNIT}\\b`, "g");
    for (const m of q.matchAll(single)) add(toNum(m[1]!), m[2]!);
  }
  return out;
}

function numbersSupported(
  fields: { kind: "minutes" | "days"; value: number | null }[],
  text: string,
  quotes: string[],
): boolean {
  const q = numbersFromQuotes(quotes);
  for (const f of fields) {
    if (f.value === null) continue;
    const set = f.kind === "minutes" ? q.minutes : q.days;
    if (!set.has(f.value)) return false;
  }
  for (const m of text.matchAll(/\d+/g)) {
    const n = Number(m[0]);
    if (!q.minutes.has(n) && !q.days.has(n) && !q.bare.has(n)) return false;
  }
  return true;
}

// ---------- probe pairing ----------
type SlotInfo = { kind: string; actor?: string; reason?: string; category?: string };

export function probeFits(slot: SlotInfo, probe: Probe | undefined): boolean {
  if (!probe) return false;
  if (slot.kind === "requirement") {
    if (slot.category === "scopes") return probe.kind === "discovery-doc" && probe.result.includes("scopes_supported");
    if (slot.category === "redirect-uri") return probe.kind === "discovery-doc" && probe.result.includes("authorization_endpoint");
    if (slot.category === "other") return probe.kind === "console-reachable";
    return false;
  }
  if (slot.kind === "step" && slot.actor === "you") return probe.kind === "console-reachable" && probe.result.includes("requires sign-in");
  if (slot.kind === "youMustDo" && slot.reason === "login") return probe.kind === "console-reachable" && probe.result.includes("requires sign-in");
  if (slot.kind === "ifBlocked") return probe.kind === "page-reachable";
  return false;
}

function topicKey(slot: SlotInfo): string | null {
  if (slot.kind === "requirement") return `requirement:${slot.category}`;
  if (slot.kind === "approvalWait") return "approvalWait";
  return null;
}

function downgrade(e: MutEv, note: string): void {
  e.tag = "unverified";
  e.note = note.slice(0, 200);
  delete e.sources;
  delete e.probeId;
}

/** Apply the evidence rules to one Evidence in place. Returns true when it still carries a documented claim. */
function checkOne(e: MutEv, slot: SlotInfo, ctx: EvidenceCtx): void {
  if (e.tag === "tested") {
    const probe = e.probeId ? ctx.probes.find((p) => p.id === e.probeId) : undefined;
    if (!probeFits(slot, probe)) return downgrade(e, "probe kind does not fit claim");
    delete e.sources;
    return;
  }
  if (e.tag === "unverified") {
    if (!e.note) e.note = "No source found for this claim.";
    delete e.sources;
    delete e.probeId;
    return;
  }
  // documented
  delete e.probeId;
  if (!e.sources || e.sources.length === 0) return downgrade(e, "no quote given");
  let reason = "quote not found in a fetched page";
  const kept: NonNullable<Evidence["sources"]> = [];
  const keywords = TOPIC_KEYWORDS[topicKey(slot) ?? ""];
  for (const ref of e.sources.slice(0, 3)) {
    const src = ctx.sources.get(ref.sourceId);
    if (!src || (ctx.declared && !ctx.declared.has(ref.sourceId))) continue;
    if (!normalizeText(src.text).includes(normalizeText(ref.quote))) continue;
    if (src.official === "other") {
      reason = "no official source";
      continue;
    }
    if (keywords && !quoteMentionsTopic(ref.quote, keywords)) {
      reason = "quote does not mention the topic";
      continue;
    }
    kept.push(ref);
  }
  if (kept.length === 0) return downgrade(e, reason);
  e.sources = kept;
}

const NOT_DOCUMENTED = "Not documented by the provider";

/** Apply all evidence rules to a model guide (returns a modified deep copy). */
export function applyEvidenceRules(input: ModelGuide, ctx: EvidenceCtx): ModelGuide {
  const g = structuredClone(input);

  g.needOwnAppBecause.forEach((x) => checkOne(x.evidence, { kind: "need" }, ctx));
  g.steps.forEach((x) => checkOne(x.evidence, { kind: "step", actor: x.actor }, ctx));
  g.requirements.forEach((x) => checkOne(x.evidence, { kind: "requirement", category: x.category }, ctx));
  g.agentSplit.agentCanDo.forEach((x) => checkOne(x.evidence, { kind: "agent" }, ctx));
  g.agentSplit.youMustDo.forEach((x) => checkOne(x.evidence, { kind: "youMustDo", reason: x.reason }, ctx));
  g.ifBlocked.forEach((x) => checkOne(x.evidence, { kind: "ifBlocked" }, ctx));

  // Numeric claims: rules 1 to 5 first, then the number rule.
  const ttft = g.timeToFirstToken;
  checkOne(ttft.evidence, { kind: "timeToFirstToken" }, ctx);
  const aw = g.approvalWait;
  checkOne(aw.evidence, { kind: "approvalWait" }, ctx);

  const quotesOf = (e: Evidence) => (e.tag === "documented" ? (e.sources ?? []).map((s) => s.quote) : []);
  const ttftHasNumbers = ttft.value.minMinutes !== null || ttft.value.maxMinutes !== null || /\d/.test(ttft.value.text);
  if (ttftHasNumbers) {
    const ok =
      ttft.evidence.tag === "documented" &&
      numbersSupported(
        [{ kind: "minutes", value: ttft.value.minMinutes }, { kind: "minutes", value: ttft.value.maxMinutes }],
        ttft.value.text,
        quotesOf(ttft.evidence),
      );
    if (!ok) {
      ttft.value = { minMinutes: null, maxMinutes: null, text: NOT_DOCUMENTED };
      ttft.evidence = { tag: "unverified", note: "number not found in quote" };
    }
  }
  const awHasNumbers = aw.value.minDays !== null || aw.value.maxDays !== null || /\d/.test(aw.value.text);
  if (awHasNumbers) {
    const ok =
      aw.evidence.tag === "documented" &&
      numbersSupported(
        [{ kind: "days", value: aw.value.minDays }, { kind: "days", value: aw.value.maxDays }],
        aw.value.text,
        quotesOf(aw.evidence),
      );
    if (!ok) {
      aw.value = { ...aw.value, minDays: null, maxDays: null, text: NOT_DOCUMENTED };
      aw.evidence = { tag: "unverified", note: "number not found in quote" };
    }
  }
  // A fully unverified headline number never keeps a stray text: keep text honest.
  if (ttft.evidence.tag === "unverified" && ttft.value.text !== NOT_DOCUMENTED && /\d/.test(ttft.value.text)) {
    ttft.value.text = NOT_DOCUMENTED;
    ttft.value.minMinutes = null;
    ttft.value.maxMinutes = null;
  }
  return g;
}
