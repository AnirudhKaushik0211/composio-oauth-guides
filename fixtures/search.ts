import type { SearchResult } from "../src/server/providers/search.js";

/** Mock grounding results, keyed by the normalized app name or the typed domain label. `fail` simulates a provider failure. */
export const FIXTURE_SEARCH: Record<string, { results: SearchResult[] } | { fail: "rate" | "empty" | "auth" }> = {
  zorbly: {
    results: [
      { url: "https://developers.zorbly.com/docs/oauth", title: "Zorbly OAuth" },
      { url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/zorbly1", title: "zorbly.com" },
      { url: "https://zorbly-docs.io/guides/oauth", title: "Zorbly guides" },
      { url: "https://blog.example-seo.net/zorbly-oauth-tips", title: "Zorbly tips" },
    ],
  },
  hostly: { results: [{ url: "https://hostly.com/developers", title: "Hostly developers" }] },
  pellet: {
    results: [
      { url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/pellet1", title: "pellet.com" },
      { url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/pellet2", title: "pellet.com" },
    ],
  },
  quillo: { fail: "rate" },
  nonexistentapp: { fail: "rate" },
  brokeo: { results: [{ url: "https://brokeo.com/docs/oauth", title: "Brokeo OAuth" }] },
  halfly: { results: [{ url: "https://halfly.com/docs/oauth", title: "Halfly OAuth" }] },
  devio: { results: [{ url: "https://devio.com/docs/oauth", title: "Devio OAuth" }] },
  wobbler: { results: [{ url: "https://wobbler.com/docs/oauth", title: "Wobbler OAuth" }] },
  emptyco: { results: [{ url: "https://emptyco.com/docs", title: "Emptyco docs" }] },
};
