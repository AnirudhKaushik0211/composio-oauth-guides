# Provider notes (owner checklist)

Nothing here contains a key. Fill in after creating a Gemini key in Google AI Studio with a personal account.

## Step 0: Gemini free tier (owner, about 15 minutes)

- [ ] Text models available on the free tier: ______
- [ ] Which show free Google Search grounding on the pricing page, and RPD: ______ (the design read Flash-Lite as 500 RPD; measured on 2026-12-08: no free grounding quota, see below)
- [ ] RPM per model (AI Studio rate-limit view): ______. Set `GENERATIONS_PER_MIN` so 3 x value <= RPM.
- [ ] One real grounded call resolves its `vertexaisearch.cloud.google.com` links to real pages: ______
- [ ] Free-tier content may be used to improve Google products (stated in the UI).
- [ ] Upstash free-tier command and storage limits: ______

Measured 2026-12-08 (new personal key, `AQ.` format, `x-goog-api-key` header): `gemini-2.5-flash-lite` returns 404 "no longer available to new users"; `gemini-3.5-flash-lite` plain calls work; `gemini-3.5-flash-lite` with `google_search` returns 429 `RESOURCE_EXHAUSTED` on the first call (no free-tier grounding quota). Models available to the key include `gemini-flash-lite-latest`, `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`.
Recommended Vercel env: `GEMINI_SEARCH_MODEL=gemini-3.5-flash-lite`, `GEMINI_SYNTH_MODEL=gemini-3.5-flash-lite`, `SEARCH_GROUNDING=off`. Consequence: unfamiliar-app guides rely on the provider's own pages, so more claims may be `unverified`.
`SEARCH_GROUNDING=off` (default) never sends the `google_search` tool. With `on`, a grounding 429 or 4xx falls back to the no-search path with a progress note. The no-search path is the default: URL queries work fully, name-only queries try `<name>.com/.io/.dev` and otherwise ask for the website.

## First deploy

- [ ] Fluid compute enabled and `maxDuration` 90 accepted on Hobby. If not: `GLOBAL_DEADLINE_MS=52000` and `maxDuration` 60 in `vercel.json`. Outcome: ______
- [ ] Streaming arrives incrementally on a preview deployment: ______
- [ ] Response headers include the CSP; no key in page source or network tab.

## Owner setup attempts (personal free accounts, delete test apps afterwards)

GitHub OAuth App with a localhost callback and one authorize flow; Slack app from a manifest in a free workspace; Google consent screen in Testing mode (stop before anything needing a business or payment). Record each as a `setup-attempt` in `content/verification/` and upgrade the matching claims to `tested`.

## Unfamiliar-app hit rate

Generate guides for Asana, Linear, Shopify, Zoho CRM and Dropbox and record, per app, the class of its main developer-docs page (allowlist, app-domain, app-linked, other) and the number of documented claims. Hit rate = docs pages not classed `other`. Result: ______
