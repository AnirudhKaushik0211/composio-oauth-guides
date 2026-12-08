import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config";
import { redact } from "../src/server/logger";
import { HttpError, originAllowed, parseQuery, readJsonBody, registrableDomain } from "../src/server/validate";

const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as HttpError;
  }
  return null;
};

function body(text: string, headers: Record<string, string> = { "content-type": "application/json" }) {
  const r: any = Readable.from([Buffer.from(text)]);
  r.headers = headers;
  return r;
}

describe("parseQuery", () => {
  it("classifies names and URLs", () => {
    expect(parseQuery("Asana")).toEqual({ kind: "name", name: "Asana" });
    expect(parseQuery("Zoho CRM")).toEqual({ kind: "name", name: "Zoho CRM" });
    expect(parseQuery("node.js")).toEqual({ kind: "name", name: "node.js" });
    expect(parseQuery("asp.net")).toEqual({ kind: "url", host: "asp.net" });
    expect(parseQuery("https://x.dev")).toEqual({ kind: "url", host: "x.dev" });
    expect(parseQuery("asana.com")).toEqual({ kind: "url", host: "asana.com" });
  });

  it("reduces a pasted URL with path, query and fragment to its host", () => {
    expect(parseQuery("https://www.Example.com/a/b?token=1#frag")).toEqual({ kind: "url", host: "www.example.com" });
    expect(parseQuery("http://example.com:80/x")).toEqual({ kind: "url", host: "example.com" });
  });

  it.each([
    ["x", 400], ["a".repeat(201), 400], ["bad\u0000name", 400], ["name <script>", 400], [42 as any, 400],
    ["ftp://example.com", 400], ["https://user:pw@example.com/", 400],
  ])("rejects %j with %i", (q, status) => {
    expect(err(() => parseQuery(q))?.status).toBe(status);
  });

  it.each(["http://169.254.169.254/", "http://127.0.0.1", "https://[::1]/", "http://localhost", "https://printer.local/", "https://x.internal/", "http://2130706433/", "https://example.com:8443/", "http://10.0.0.1"])(
    "blocks %s before the stream opens (422)",
    (q) => {
      const e = err(() => parseQuery(q));
      expect(e?.status).toBe(422);
      expect(e?.code).toBe("BLOCKED_TARGET");
    },
  );

  it("treats x.vercel.app and y.vercel.app as different registrable domains", () => {
    expect(registrableDomain("x.vercel.app")).toBe("x.vercel.app");
    expect(registrableDomain("y.vercel.app")).toBe("y.vercel.app");
    expect(registrableDomain("docs.github.com")).toBe("github.com");
  });
});

describe("readJsonBody", () => {
  it("parses JSON", async () => expect(await readJsonBody(body('{"query":"a"}'))).toEqual({ query: "a" }));
  it("rejects other content types with 415", async () => {
    await expect(readJsonBody(body("x", { "content-type": "text/plain" }))).rejects.toMatchObject({ status: 415 });
  });
  it("rejects bodies over 2 KB with 413 even without a content-length", async () => {
    await expect(readJsonBody(body(JSON.stringify({ query: "a".repeat(3000) })))).rejects.toMatchObject({ status: 413 });
  });
  it("rejects a lying small content-length is irrelevant, a large declared length is refused early", async () => {
    await expect(readJsonBody(body("{}", { "content-type": "application/json", "content-length": "99999" }))).rejects.toMatchObject({ status: 413 });
  });
  it("rejects invalid JSON with 400", async () => {
    await expect(readJsonBody(body("{nope"))).rejects.toMatchObject({ status: 400 });
  });
});

describe("origin check", () => {
  it("passes when absent or equal to the host", () => {
    expect(originAllowed({}, false)).toBe(true);
    expect(originAllowed({ origin: "https://a.example", host: "a.example" }, false)).toBe(true);
  });
  it("uses x-forwarded-host on Vercel", () => {
    expect(originAllowed({ origin: "https://site.example", host: "internal", "x-forwarded-host": "site.example" }, true)).toBe(true);
  });
  it("rejects a different host", () => {
    expect(originAllowed({ origin: "https://evil.example", host: "a.example" }, false)).toBe(false);
    expect(originAllowed({ origin: "garbage", host: "a.example" }, false)).toBe(false);
  });
});

describe("config", () => {
  it("only the exact string 1 enables mock mode", () => {
    for (const v of ["0", "", "true", "yes", " 1"]) expect(loadConfig({ MOCK_LLM: v } as any).mockMode).toBe(false);
    expect(loadConfig({ MOCK_LLM: "1" } as any).mockMode).toBe(true);
    expect(loadConfig({} as any).mockMode).toBe(false);
  });
  it("ALLOW_RETRY follows the deadline", () => {
    expect(loadConfig({ GLOBAL_DEADLINE_MS: "75000" } as any).allowRetry).toBe(true);
    expect(loadConfig({ GLOBAL_DEADLINE_MS: "52000" } as any).allowRetry).toBe(false);
    expect(loadConfig({} as any).allowRetry).toBe(true);
  });
});

describe("logger redaction", () => {
  it("redacts key-shaped strings and secret fields", () => {
    const key = "AI" + "za" + "A".repeat(30);
    const out = JSON.stringify(redact({ msg: `failed with ${key}`, headers: { "x-goog-api-key": key, accept: "x" }, err: new Error(key) }));
    expect(out).not.toContain(key);
    expect(out).toContain("[redacted]");
  });
});
