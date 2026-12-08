import { parseGuide, type Guide } from "../shared/guide";
import { guideToMarkdown } from "../shared/markdown";
import { clear, h } from "./h";
import { readNdjson } from "./ndjson";
import { renderGuide } from "./render";

export interface SubmitHandlers {
  onProgress(message: string): void;
  onResult(guide: Guide): void;
  onError(message: string, retryAfterSec?: number): void;
}

/** POST the query and drive the handlers from the NDJSON stream. Never throws. */
export async function submitQuery(query: string, handlers: SubmitHandlers, fetchImpl: typeof fetch = fetch): Promise<void> {
  let res: Response;
  try {
    res = await fetchImpl("/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }) });
  } catch {
    handlers.onError("Connection lost. Try again.");
    return;
  }
  if (!res.ok || !res.body) {
    let message = "Something went wrong, try again.";
    let retry: number | undefined;
    try {
      const b = (await res.json()) as { error?: { message?: string; retryAfterSec?: number } };
      if (typeof b.error?.message === "string") message = b.error.message;
      retry = b.error?.retryAfterSec;
    } catch {
      /* keep default */
    }
    const header = Number(res.headers.get("retry-after"));
    if (!retry && Number.isFinite(header) && header > 0) retry = header;
    handlers.onError(message, retry);
    return;
  }
  let finished = false;
  try {
    for await (const ev of readNdjson(res.body)) {
      const e = ev as { type?: string; message?: string; guide?: unknown; retryAfterSec?: number };
      if (e.type === "progress" && typeof e.message === "string") handlers.onProgress(e.message);
      else if (e.type === "result") {
        try {
          handlers.onResult(parseGuide(e.guide));
        } catch {
          handlers.onError("The generated guide did not pass validation and was not shown.");
        }
        finished = true;
      } else if (e.type === "error") {
        handlers.onError(typeof e.message === "string" ? e.message : "Something went wrong.", e.retryAfterSec);
        finished = true;
      }
    }
  } catch {
    if (!finished) handlers.onError("Connection lost. Try again.");
    return;
  }
  if (!finished) handlers.onError("Connection lost. Try again.");
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  const a = h("a", { attrs: { href: url, download: name } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createGenerator(examples: string[]): HTMLElement {
  const input = h("input", { attrs: { id: "q", type: "text", maxlength: "200", autocomplete: "off", placeholder: "App name or website, for example Asana or asana.com" } });
  const button = h("button", { text: "Generate guide", attrs: { type: "submit" } });
  const progress = h("ul", { class: "progress", attrs: { "aria-live": "polite" } });
  const status = h("p", { class: "status", attrs: { role: "status" } });
  const result = h("div", { class: "result" });
  let timer: ReturnType<typeof setInterval> | undefined;

  const lock = (sec: number) => {
    let left = Math.ceil(sec);
    button.disabled = true;
    const tick = () => {
      button.textContent = left > 0 ? `Try again in ${left}s` : "Generate guide";
      if (left <= 0) {
        button.disabled = false;
        if (timer) clearInterval(timer);
      }
      left--;
    };
    tick();
    timer = setInterval(tick, 1000);
  };

  const form = h("form", { class: "generator", attrs: { novalidate: "" }, on: {
    submit: (ev) => {
      ev.preventDefault();
      const q = input.value.trim();
      if (q.length < 2) {
        status.textContent = "Enter an app name or website.";
        return;
      }
      clear(progress);
      clear(result);
      status.textContent = "";
      button.disabled = true;
      button.textContent = "Working...";
      void submitQuery(q, {
        onProgress: (m) => progress.append(h("li", { text: m })),
        onResult: (g) => {
          const md = guideToMarkdown(g);
          result.append(renderGuide(g, {
            onCopy: () => void navigator.clipboard?.writeText(md).then(() => (status.textContent = "Markdown copied."), () => (status.textContent = "Could not copy. Use Download instead.")),
            onDownload: () => download(`${g.app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "guide"}-oauth-guide.md`, md),
          }));
          button.disabled = false;
          button.textContent = "Generate guide";
        },
        onError: (m, retry) => {
          status.textContent = m;
          if (retry) lock(retry);
          else {
            button.disabled = false;
            button.textContent = "Generate guide";
          }
        },
      });
    },
  } },
    h("label", { text: "Look up any app", attrs: { for: "q" } }),
    h("div", { class: "row" }, input, button),
    h("div", { class: "examples" }, "Try: ", ...examples.map((x) => h("button", { class: "chip-btn", text: x, attrs: { type: "button" }, on: { click: () => { input.value = x; input.focus(); } } }))),
    h("p", { class: "note", text: "Your query is sent to Google's Gemini API (free tier, which may use content to improve Google products). Do not enter anything confidential. Limit: 3 guides per 10 minutes." }),
  );
  return h("section", { class: "generate" }, h("h2", { text: "Generate a guide for any app" }), form, status, progress, result);
}
