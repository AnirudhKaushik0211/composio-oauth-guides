# OAuth app guides

**Live site:** https://composio-oauth-guides-two.vercel.app/

**Source:** https://github.com/AnirudhKaushik0211/composio-oauth-guides

Start here: the guide library on the home page, the verification log at `/verification`, and the live generator (type an app name or website).


Guides that tell a developer how hard it is to get a provider OAuth app ready, how long it takes, what can block approval, and what an agent can do versus where you take over. Every material claim carries an evidence tag. A live generator builds the same kind of guide for an app outside the library.

This is a take-home for Composio's "APM Integrations" assignment. It is a focused slice, not 100 guides.

## What a provider OAuth app is, and why this matters

A provider OAuth app is the registration (client ID and secret, redirect URIs, scopes, a consent screen) that GitHub, Google and others require before anyone can ask a user for access. Composio ships managed OAuth apps for many toolkits, so you can start without one. Per [Composio's docs](https://docs.composio.dev/docs/auth-configuration/custom-auth-configs) you want your own for production use with many users and granular scope control, and the docs note that "getting OAuth approvals takes time". These guides cover that gap.

## Run it locally (no key needed)

```
npm install
MOCK_LLM=1 npm run dev        # PowerShell: $env:MOCK_LLM='1'; npm run dev
```

Open http://127.0.0.1:5173. The server binds 127.0.0.1 only. Mock mode (only the exact value `MOCK_LLM=1`) uses fictional fixture sites (try "Zorbly CRM", "hostly.com", "Quillo", "Pellet") so the whole generation flow, UI and tests run offline. Mock mode is refused when `VERCEL_ENV=production`.

Other commands: `npm test`, `npm run lint`, `npm run build`, `npm run check:quotes` (fetches every curated source page and checks each documented quote), `npm run check:secrets`, `npm run smoke:browser` (headless browser check against the mock server; needs Edge or Chrome, or set `BROWSER_PATH`), `npm run research -- <name>` (writes a draft guide to `content/drafts/`).

## Real generation and deployment (Vercel Hobby)

Static frontend plus one serverless function, `api/generate.ts`. Environment variables are set in the Vercel dashboard and read only in `src/server/config.ts`: `GEMINI_API_KEY`, `RATE_LIMIT_SALT` (16+ random bytes), `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, optional `GEMINI_SEARCH_MODEL`, `GEMINI_SYNTH_MODEL` (both default to `gemini-3.5-flash-lite`), `SEARCH_GROUNDING` (`off` by default, or `on`), `GENERATIONS_PER_MIN`, `GLOBAL_DEADLINE_MS`, `GENERATOR_DISABLED=1` (kill switch). See `.env.example` and `docs/provider-notes.md` for the owner checklist. The library works without any of them: set `GENERATOR_DISABLED=1` to ship the library alone.

## Key product decisions

- **Evidence tags are assigned by code, not by the model.** The model proposes a claim with a source id and a verbatim quote. Code keeps `documented` only if the quote exists on a fetched page from an acceptable source, mentions the claim's topic, and any number in a time or wait claim appears in the quote. `tested` needs a recorded probe or a logged setup attempt. Everything else is `unverified`. `documented` proves a quote is present, not that it supports the claim.
- **Honest unknowns.** If a provider does not state a time, the guide says so and the tag is `unverified`. No number is invented. Time to first token is unverified in all six curated guides because no provider documents it and no signed-in attempt was run.
- **Official sources are an exact-host allowlist** bound to the guide's provider (`src/server/official-hosts.ts`). For unfamiliar apps, pages on the app's own domain or linked from its homepage count as sources, but the page then says "we cannot confirm this is the provider's official documentation".
- **Fixed two-call pipeline, not a free tool loop.** Search (optional Gemini grounding when `SEARCH_GROUNDING=on`; otherwise, and on any grounding 429 or 4xx, the app's homepage and common docs paths), SSRF-safe fetch, read-only probes, one synthesis call, code verification. Cheaper on free-tier quota and easier to time-box and secure.
- **Sharing.** Curated guides have stable URLs (`/g/github`). Generated guides are shared as Markdown (copy or download). There are no stored permalinks, so strangers cannot persist text on this domain.
- **Six apps across three tiers:** GitHub and Notion (tier 1), Slack and HubSpot (tier 2), Google and Meta (tier 3).

## Security

Guide pages are public. The generator endpoint is protected by per-IP limits (3 per 10 minutes, 15 per day), a global daily and per-minute budget, a 2 KB body cap, a 75 s deadline, and a friendly "rate limited" message. On Vercel the limiter needs Upstash and fails closed. The key is server-side only, sent in a header, and redacted from logs. All outbound fetches go through `src/server/safeFetch.ts`: http/https on ports 80/443, DNS resolved and checked against private, loopback, link-local and metadata ranges, the connection pinned to the checked address, redirects re-validated, 1 MB cap. ESLint bans importing `undici`/`http` or using global `fetch` elsewhere on the server, and bans `innerHTML` everywhere. Fetched pages are wrapped as untrusted data in the prompt and output renders as text, with links limited to hosts of the guide's own sources. A CSP is set in `vercel.json`.

## How agents were used

Agents did most of the work, and the owner has to be able to defend the scope. In order: an agent investigated the problem and wrote the design; an agent implemented the code and tests; an agent read the providers' official docs through the project's own fetcher, drafted the six guides with verbatim quotes, and then re-read the live pages to record claim checks; `npm run check:quotes` confirms every documented quote exists on its page. The live generator is itself an agent pipeline. What agents did not do: sign in to any provider, create any OAuth app, or pass any review. Those need the owner's personal accounts. The claim checks were done by the same agent session that drafted the guides, not by an independent reviewer, so the owner should spot-check them.

## Verification log

See `/verification` in the app or `content/verification/*.json`. Summary: 19 claim checks across all six guides, including corrections to the draft hypotheses (GitHub accepts up to 10 callback URLs, not one; GitHub tokens expire by default when available and will be mandatory for new apps from 2027-01-05; Notion now documents OAuth integrations beyond the internal/public split; HubSpot no longer allows creating legacy public apps; Google documents a duration only for sensitive-scope verification). Setup attempts by an agent were limited to unauthenticated requests: GitHub and Google redirect to sign-in (tested), and the Google discovery document was read. Creating real apps (GitHub, Slack, Google consent screen) is recorded as `could-not-verify` and left for the owner.

## Limitations
- Live guides can be partial. If the model's JSON still fails validation after one repair attempt (or no time is left for it), the page shows a banner and only evidence-checked pieces: fetched sources, probe results, claims whose quote is verbatim on a fetched page, and a generic unverified checklist. The tolerant reader fixes only shape slips (trim, truncate over-long strings to the cap, enum case, numeric strings, extra keys, lists cut to their max, bad list items dropped) and never touches the evidence rules. Failures are logged as synthesis output invalid with the first 10 issue paths.

- No signed-in setup attempt was made, so no guide has a measured time to first token. The owner still needs to run the GitHub, Slack and Google attempts.
- Docs change quickly. Several pages carry dated notices (2027 deadlines). Re-run `npm run check:quotes` before relying on a guide.
- Keyword relevance only guards some claim kinds. A real but off-topic quote can survive for steps, agent split and "need your own app" items.
- A sentence injected into a fetched page is a genuine quote and can survive as `documented`; the visible host next to each chip, the source labels and the AI-generated banner are the mitigation.
- Client-rendered docs return little text, so their claims come out `unverified`. HubSpot docs are cited through their Markdown versions.
- The fetcher does not honor robots.txt (at most 16 requests per generation, on explicit user request).
- The caveat banner cannot tell a typed URL from a searched name.
- Not built: Tavily, stored permalinks, Zoom and LinkedIn guides, per-guide prerendering.
- Hobby limits are unverified until first deploy: 90 s `maxDuration` needs Fluid compute, otherwise set `GLOBAL_DEADLINE_MS=52000` and `maxDuration` 60. Streaming on Hobby is assumed. A real Gemini grounding run and the unfamiliar-app hit rate are still to be measured by the owner (`docs/provider-notes.md`).

## Pre-submit checklist

`npm test`, `npm run lint`, `npm run check:quotes`, `npm run check:secrets`, `npm run build`, smoke-generate one library app and one unfamiliar app on the deployed site, confirm the rate-limit message, set `GENERATOR_DISABLED=1`, redeploy and confirm the paused message.

## Gemini free tier: measured facts (2026-12-08)
Measured with a brand-new personal Gemini API key (new format, starts with AQ., 53 characters, sent in the x-goog-api-key header):
- gemini-2.5-flash-lite returns HTTP 404: "no longer available to new users", pointing to gemini-3.5-flash-lite.
- gemini-3.5-flash-lite plain generateContent works.
- gemini-3.5-flash-lite with 	ools: [{ google_search: {} }] returns HTTP 429 RESOURCE_EXHAUSTED on the first call. There is no free-tier grounding quota.

Recommended Vercel env: GEMINI_SEARCH_MODEL=gemini-3.5-flash-lite, GEMINI_SYNTH_MODEL=gemini-3.5-flash-lite, SEARCH_GROUNDING=off.

Consequence: with grounding off, guides for unfamiliar apps rely on the app's homepage and the provider's own docs pages, so more claims may be tagged `unverified`. The curated library is unaffected. With SEARCH_GROUNDING=on, a grounding 429 or "grounding not supported" 4xx falls back to the same path for that generation and shows a short progress note; it is not shown as a rate-limit error (that message is reserved for the app's own limiter). A 404 "model not available" is logged server-side and shown to the user only as "Generator is unavailable".
