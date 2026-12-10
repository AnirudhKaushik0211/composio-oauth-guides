import { allowedUrl } from "./allowed-url.js";
import { PARTIAL_REASON, TIER_LABELS, type Evidence, type Guide } from "./guide.js";

/** Escape text for inline Markdown: link syntax, code, emphasis markers and anything that looks like HTML. */
export function escapeMd(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/[`*_[\]()<>#|~!]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : "\\" + c))
    .replace(/\r?\n/g, " ");
}

function link(text: string, url: string, guide: Guide): string {
  return allowedUrl(url, guide) ? `[${escapeMd(text)}](${url.replace(/[()]/g, (c) => encodeURIComponent(c))})` : escapeMd(text);
}

export function evidenceLabel(e: Evidence, guide: Guide): string {
  const parts: string[] = [e.tag];
  if (e.tag === "documented") {
    for (const r of e.sources ?? []) {
      const s = guide.sources.find((x) => x.id === r.sourceId);
      if (s) parts.push(link(s.host, s.url, guide));
    }
  }
  if (e.tag === "tested" && (e.probeId || e.logId)) parts.push(escapeMd(e.probeId ?? e.logId ?? ""));
  if (e.note) parts.push(escapeMd(e.note));
  return parts.join(", ");
}

export function guideToMarkdown(g: Guide): string {
  const out: string[] = [];
  out.push(`# ${escapeMd(g.app.name)}: OAuth app setup guide`);
  out.push("");
  if (g.status === "partial") {
    out.push(`> **Partial guide.** ${escapeMd(g.statusReason ?? PARTIAL_REASON)}`);
    out.push("");
  }
  out.push(`> ${escapeMd(g.disclaimer)}`);
  out.push("");
  out.push(`**Tier ${g.tier.level}: ${TIER_LABELS[g.tier.level]}.** ${escapeMd(g.headline)}`);
  out.push("");
  out.push(`- Time to first working token: ${escapeMd(g.timeToFirstToken.value.text)} (${evidenceLabel(g.timeToFirstToken.evidence, g)})`);
  out.push(`- Expected approval wait: ${escapeMd(g.approvalWait.value.text)} (${evidenceLabel(g.approvalWait.evidence, g)})`);
  out.push(`- Evidence: ${g.summary.tested} tested, ${g.summary.documented} documented, ${g.summary.unverified} unverified of ${g.summary.claims} claims`);
  if (g.needOwnAppBecause.length) {
    out.push("", "## You need your own app if");
    for (const x of g.needOwnAppBecause) out.push(`- ${escapeMd(x.value)} (${evidenceLabel(x.evidence, g)})`);
  }
  out.push("", "## Steps");
  for (const s of g.steps) {
    out.push(`${s.n}. **${escapeMd(s.title)}** [${s.actor}] ${escapeMd(s.detail)}${s.why ? " Why you: " + escapeMd(s.why) : ""} (${evidenceLabel(s.evidence, g)})`);
  }
  if (g.requirements.length) {
    out.push("", "## Requirements and gotchas");
    for (const r of g.requirements) out.push(`- **${escapeMd(r.title)}** [${r.severity}, ${r.category}] ${escapeMd(r.detail)} (${evidenceLabel(r.evidence, g)})`);
  }
  out.push("", "## What an agent can do");
  for (const a of g.agentSplit.agentCanDo) out.push(`- ${escapeMd(a.item)} (${evidenceLabel(a.evidence, g)})`);
  out.push("", "## Where you take over");
  for (const a of g.agentSplit.youMustDo) out.push(`- ${escapeMd(a.item)} [${a.reason}] (${evidenceLabel(a.evidence, g)})`);
  if (g.ifBlocked.length) {
    out.push("", "## If you are blocked");
    for (const b of g.ifBlocked) {
      out.push(`- **${escapeMd(b.symptom)}**: ${escapeMd(b.action)}${b.link ? " " + link("Link", b.link, g) : ""} (${evidenceLabel(b.evidence, g)})`);
    }
  }
  out.push("", "## Connect it to Composio", `${escapeMd(g.composioStep.text)} ${link("Composio docs", g.composioStep.link, g)} (${evidenceLabel(g.composioStep.evidence, g)})`);
  out.push("", "## Sources");
  for (const s of g.sources) out.push(`- ${s.id}: ${link(s.title || s.host, s.url, g)} (${s.host}, ${s.official}, fetched ${escapeMd(s.fetchedAt)})`);
  if (g.probes.length) {
    out.push("", "## Probes run by the generator");
    for (const p of g.probes) out.push(`- ${p.id} ${p.kind}: ${escapeMd(p.result)}`);
  }
  out.push("", `_Generated ${escapeMd(g.generatedAt)}._`, "");
  return out.join("\n");
}

