import * as cheerio from "cheerio";
import { createHash } from "node:crypto";

export const KEYWORD_WINDOWS = [
  "redirect", "scope", "review", "verification", "approval", "business", "rate limit", "callback",
  "client secret", "distribution", "listing",
];

export function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Full readable text of a page (script, style, nav, footer removed). Used by check:quotes and as the base of generator windows. */
export function extractFullText(body: string, contentType: string): string {
  if (!contentType.includes("html")) return collapse(body);
  const $ = cheerio.load(body);
  $("script, style, noscript, nav, footer, svg").remove();
  return collapse($("body").text() || $.root().text());
}

export function extractTitle(body: string, contentType: string): string {
  if (!contentType.includes("html")) return "";
  const $ = cheerio.load(body);
  return collapse($("title").first().text()).slice(0, 200);
}

/** Absolute https links on a page, deduplicated. */
export function extractLinks(body: string, baseUrl: string): string[] {
  const $ = cheerio.load(body);
  const out = new Set<string>();
  $("a[href]").each((_, el) => {
    try {
      const u = new URL($(el).attr("href")!, baseUrl);
      if (u.protocol === "https:" && !u.username && !u.password) {
        u.hash = "";
        out.add(u.toString());
      }
    } catch {
      /* ignore bad hrefs */
    }
  });
  return [...out];
}

/** Keep windows of text around keywords, up to maxChars (generator cost limit). */
export function keywordWindows(text: string, maxChars = 10000, radius = 350): string {
  if (text.length <= maxChars) return text;
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const k of KEYWORD_WINDOWS) {
    let from = 0;
    for (let n = 0; n < 12; n++) {
      const i = lower.indexOf(k, from);
      if (i < 0) break;
      ranges.push([Math.max(0, i - radius), Math.min(text.length, i + k.length + radius)]);
      from = i + k.length + radius;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  let out = "";
  for (const [a, b] of merged) {
    const piece = text.slice(a, b);
    if (out.length + piece.length + 5 > maxChars) {
      out += " ... " + piece.slice(0, Math.max(0, maxChars - out.length - 5));
      break;
    }
    out += (out ? " ... " : "") + piece;
  }
  return out || text.slice(0, maxChars);
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}
