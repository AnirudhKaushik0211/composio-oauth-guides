import type { Evidence, ModelGuide, Probe } from "../shared/guide.js";
import { applyEvidenceRules, probeFits, type EvSource } from "./evidence.js";
import { notEnoughDocsModel } from "./finalize.js";
import type { Candidate } from "./tolerant.js";

/**
 * Builds the minimal "partial" model guide: code-owned placeholders plus whatever parts of the
 * invalid model answer survive both their own sub-schema and the code-enforced evidence rules
 * (verbatim quote on a fetched page, probe pairing, number checks). Nothing is invented: every
 * other claim is unverified with a note, or absent.
 */
export function buildPartialModel(
  appName: string,
  cand: Candidate | null,
  probes: Probe[],
  evSources: Map<string, EvSource>,
): { mg: ModelGuide; salvaged: number } {
  const base = notEnoughDocsModel(appName, {
    why: "The model's answer for this item did not pass validation, so it could not be checked.",
    tierRationale: "Provisional. The model's answer did not pass validation, so the difficulty tier is a placeholder, not a finding.",
    headline: `Partial guide for ${appName}. The model's answer did not pass validation, so this page shows only what the agent could confirm, plus a generic checklist.`,
  });

  // Probe-backed facts are tested: reachability only, and the note says so.
  const consoleProbe = probes.find((p) => probeFits({ kind: "step", actor: "you" }, p));
  if (consoleProbe) {
    const ev: Evidence = { tag: "tested", probeId: consoleProbe.id, note: "Reachability only: the console asked for sign-in." };
    base.steps[1]!.evidence = { ...ev };
    base.agentSplit.youMustDo[0]!.evidence = { ...ev };
  }

  if (!cand) return { mg: base, salvaged: 0 };

  const draft: ModelGuide = {
    ...base,
    timeToFirstToken: cand.timeToFirstToken ?? base.timeToFirstToken,
    approvalWait: cand.approvalWait ?? base.approvalWait,
    needOwnAppBecause: cand.needOwnAppBecause ?? [],
    steps: cand.steps ?? [],
    requirements: cand.requirements ?? [],
    ifBlocked: cand.ifBlocked ?? [],
  };
  const checked = applyEvidenceRules(draft, { sources: evSources, probes });
  const solid = (e: Evidence) => e.tag !== "unverified";

  let salvaged = 0;
  const out: ModelGuide = { ...base };
  if (cand.timeToFirstToken && solid(checked.timeToFirstToken.evidence)) {
    out.timeToFirstToken = checked.timeToFirstToken;
    salvaged++;
  }
  if (cand.approvalWait && solid(checked.approvalWait.evidence)) {
    out.approvalWait = checked.approvalWait;
    salvaged++;
  }
  out.needOwnAppBecause = checked.needOwnAppBecause.filter((x) => solid(x.evidence));
  out.requirements = checked.requirements.filter((x) => solid(x.evidence));
  out.ifBlocked = checked.ifBlocked.filter((x) => solid(x.evidence));
  const steps = checked.steps.filter((x) => solid(x.evidence));
  salvaged += out.needOwnAppBecause.length + out.requirements.length + out.ifBlocked.length + steps.length;
  // The schema needs at least three steps; the generic checklist (all unverified, code-owned) fills the gap.
  out.steps = [...steps, ...base.steps.slice(0, Math.max(0, 3 - steps.length))].map((s, i) => ({ ...s, n: i + 1 }));
  return { mg: out, salvaged };
}
