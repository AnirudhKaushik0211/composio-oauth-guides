import {
  ProbeSchema, SourceSchema,
  type Evidence, type ModelGuide, type Probe, type Source,
} from "../shared/guide.js";

/**
 * Creation-time clamps for fields the pipeline writes itself, so they cannot violate GuideSchema.
 * Rules: a URL over its cap is dropped (a truncated URL is a wrong URL); text over its cap is cut on a
 * word boundary with an ellipsis; arrays over their max are cut; a quote over its cap is dropped
 * together with its evidence (the claim becomes unverified), because a truncated quote is not verbatim.
 */

/** Cuts on a word boundary and appends an ellipsis. The result is never longer than max. */
export function truncateText(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 1) return max === 1 ? "…" : "";
  let cut = s.slice(0, max - 1);
  const ws = cut.search(/\s\S*$/);
  if (ws >= Math.floor(max / 2)) cut = cut.slice(0, ws);
  return cut.trimEnd() + "…";
}

/** The URL itself when it is a parseable https URL without userinfo and within max; otherwise undefined. Never truncates. */
export function urlWithin(u: string | undefined, max: number): string | undefined {
  if (!u || u.length > max) return undefined;
  try {
    const p = new URL(u);
    if (p.protocol !== "https:" || p.username || p.password) return undefined;
  } catch {
    return undefined;
  }
  return u;
}

/** Sources that individually pass SourceSchema and the https rule. Long text is cut, long URLs and hosts drop the source. */
export function cleanSources(sources: Source[]): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    if (out.length >= 12) break;
    if (!urlWithin(s.url, 500)) continue;
    const cand: Source = { ...s, title: truncateText(s.title ?? "", 200) };
    if (cand.linkedFrom !== undefined && cand.linkedFrom.length > 200) delete cand.linkedFrom;
    if (cand.excerptHash !== undefined && cand.excerptHash.length > 100) delete cand.excerptHash;
    if (seen.has(cand.id) || !SourceSchema.safeParse(cand).success) continue;
    seen.add(cand.id);
    out.push(cand);
  }
  return out;
}

/** Probes that individually pass ProbeSchema. Long URLs drop the probe, long results are cut. */
export function cleanProbes(probes: Probe[]): Probe[] {
  const out: Probe[] = [];
  for (const p of probes) {
    if (out.length >= 10) break;
    if (!urlWithin(p.url, 500)) continue;
    const cand: Probe = { ...p, result: truncateText(p.result, 300) };
    if (ProbeSchema.safeParse(cand).success) out.push(cand);
  }
  return out;
}

function downgrade(e: Evidence, note: string): void {
  e.tag = "unverified";
  e.note = truncateText(note, 200);
  delete e.sources;
  delete e.probeId;
  delete e.logId;
}

/** Clamps one evidence object in place against the sources and probes that will exist in the guide. */
export function clampEvidence(e: Evidence, sourceIds: Set<string>, probeIds: Set<string>): void {
  if (e.note !== undefined) e.note = truncateText(e.note, 200);
  if (e.sources) {
    const kept = e.sources.filter((r) => r.quote.length >= 1 && r.quote.length <= 300 && r.sourceId.length <= 8 && sourceIds.has(r.sourceId)).slice(0, 3);
    if (kept.length) e.sources = kept;
    else delete e.sources;
  }
  if (e.probeId !== undefined && (e.probeId.length > 20 || !probeIds.has(e.probeId))) delete e.probeId;
  if (e.tag === "documented" && !e.sources) downgrade(e, "The supporting quote could not be kept, so this claim is unverified.");
  else if (e.tag === "tested" && !e.probeId) downgrade(e, "The supporting check could not be kept, so this claim is unverified.");
  else if (e.tag === "unverified" && !e.note) e.note = "No source found for this claim.";
}

/** Applies clampEvidence to every evidence slot of a model guide (mutates). */
export function clampModelEvidence(mg: ModelGuide, sourceIds: Set<string>, probeIds: Set<string>): void {
  const all: Evidence[] = [
    mg.timeToFirstToken.evidence,
    mg.approvalWait.evidence,
    ...mg.needOwnAppBecause.map((x) => x.evidence),
    ...mg.steps.map((x) => x.evidence),
    ...mg.requirements.map((x) => x.evidence),
    ...mg.agentSplit.agentCanDo.map((x) => x.evidence),
    ...mg.agentSplit.youMustDo.map((x) => x.evidence),
    ...mg.ifBlocked.map((x) => x.evidence),
  ];
  for (const e of all) clampEvidence(e, sourceIds, probeIds);
}
