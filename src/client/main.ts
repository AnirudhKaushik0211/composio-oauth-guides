import "./styles.css";
import { parseGuide } from "../shared/guide";
import { guideToMarkdown } from "../shared/markdown";
import { createGenerator } from "./generator";
import { clear, h } from "./h";
import { evidenceLegend, renderGuide, renderVerification, type ContentIndex, type VerificationData } from "./render";
import { startRouter, type Route } from "./router";

const app = document.getElementById("app")!;

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as T;
}

function nav(): HTMLElement {
  return h("header", { class: "site" },
    h("a", { class: "brand", text: "OAuth app guides", attrs: { href: "/", "data-link": "" } }),
    h("nav", {}, h("a", { text: "Library", attrs: { href: "/", "data-link": "" } }), h("a", { text: "Verification log", attrs: { href: "/verification", "data-link": "" } })),
  );
}

async function renderHome(): Promise<HTMLElement> {
  const index = await getJson<ContentIndex>("/content/index.json");
  const sorted = [...index.guides].sort((a, b) => a.tier - b.tier || (a.minMinutes ?? 1e9) - (b.minMinutes ?? 1e9));
  return h("main", {},
    h("section", { class: "hero" },
      h("h1", { text: "How hard is it to get an OAuth app approved?" }),
      h("p", { text: "A provider OAuth app is the registration (client ID, secret, redirect URIs, scopes, a consent screen) that a provider such as GitHub or Google requires before anyone can ask a user for access. Composio ships managed OAuth apps for many toolkits, so you can start without one. You need your own for a white-labelled consent screen, dedicated rate limits, custom scopes, or toolkits with no managed app. Getting one approved can take an hour or weeks. These guides say which, and how we know." }),
      h("p", {}, h("a", { text: "Composio: custom auth configs", attrs: { href: "https://docs.composio.dev/docs/auth-configuration/custom-auth-configs", rel: "noopener noreferrer", target: "_blank" } })),
    ),
    createGenerator(index.examples),
    h("section", { class: "library" }, h("h2", { text: "Library" }),
      h("div", { class: "grid" }, ...sorted.map((g) =>
        h("a", { class: `card tier-card-${g.tier}`, attrs: { href: `/g/${g.slug}`, "data-link": "" } },
          h("span", { class: `tier tier-${g.tier}`, text: `Tier ${g.tier}` }),
          h("strong", { text: g.name }),
          h("span", { text: `First token: ${g.ttft}` }),
          h("span", { text: `Approval: ${g.approval}` }),
          h("span", { class: "note", text: g.headline }))))),
    h("section", { class: "tiers" }, h("h2", { text: "Tiers" }), h("ul", { class: "plain" },
      h("li", { text: "Tier 1, easy self-serve: a working token in under 30 minutes, no review for any user." }),
      h("li", { text: "Tier 2, self-serve plus review: a working token on your own, but a review or listing step gates public distribution (days to weeks)." }),
      h("li", { text: "Tier 3, heavily gated: review plus business or security requirements that can take weeks and cost money or paperwork." }))),
    evidenceLegend(),
  );
}

async function renderGuidePage(slug: string): Promise<HTMLElement> {
  const g = parseGuide(await getJson(`/content/${slug}.json`));
  document.title = `${g.app.name} OAuth app setup guide`;
  const md = guideToMarkdown(g);
  return h("main", {}, h("p", {}, h("a", { text: "Back to library", attrs: { href: "/", "data-link": "" } })),
    renderGuide(g, {
      onCopy: () => void navigator.clipboard?.writeText(md),
      onDownload: () => {
        const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
        const a = h("a", { attrs: { href: url, download: `${slug}-oauth-guide.md` } });
        document.body.append(a);
        a.click();
        a.remove();
      },
    }), evidenceLegend());
}

async function show(route: Route): Promise<void> {
  clear(app);
  app.append(nav());
  document.title = "OAuth app setup guides";
  try {
    if (route.name === "home") app.append(await renderHome());
    else if (route.name === "guide") app.append(await renderGuidePage(route.slug));
    else if (route.name === "verification") {
      document.title = "Verification log";
      app.append(h("main", {}, renderVerification(await getJson<VerificationData>("/content/verification.json"))));
    } else app.append(h("main", {}, h("h1", { text: "Page not found" }), h("a", { text: "Back to library", attrs: { href: "/", "data-link": "" } })));
  } catch {
    app.append(h("main", {}, h("h1", { text: "Could not load this page" }), h("a", { text: "Back to library", attrs: { href: "/", "data-link": "" } })));
  }
}

startRouter((r) => void show(r));
