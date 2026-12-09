import type { SearchSubject } from "../providers/search.js";

export function searchPrompt(subject: SearchSubject): string {
  const who = subject.host ? `the app at ${subject.host}` : `the app named "${(subject.name ?? "").slice(0, 100)}"`;
  return [
    "Find the official developer documentation pages that explain how to register an OAuth 2.0 app (client ID, client secret,",
    `redirect URIs, scopes) and how app review or approval works for ${who}.`,
    "List the most relevant documentation page URLs. Prefer pages hosted by the app's own company.",
  ].join(" ");
}
