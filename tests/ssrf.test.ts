import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { isBlockedIp, isBlockedHostname } from "../src/server/ipguard";
import { BlockedTargetError, createSafeFetch, DnsError, FetchBudgetError, MAX_BODY, type Lookup, type Send } from "../src/server/safeFetch";

describe("blocked address matrix", () => {
  const blocked = [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1",
    "192.168.1.1", "198.18.0.1", "198.51.100.5", "203.0.113.9", "224.0.0.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::2", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "2001:db8::1", "64:ff9b:1::1", "2002:c000:0204::1", "2001:0:4136:e378::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a00:1", "64:ff9b::7f00:1",
  ];
  it.each(blocked)("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  const allowed = ["8.8.8.8", "93.184.216.34", "1.1.1.1", "172.32.0.1", "100.63.255.255", "2606:4700:4700::1111", "2a00:1450:4001:81a::200e", "::ffff:8.8.8.8", "64:ff9b::808:808"];
  it.each(allowed)("allows %s", (ip) => expect(isBlockedIp(ip)).toBe(false));

  it("blocks unparseable input and metadata host names", () => {
    expect(isBlockedIp("not-an-ip")).toBe(true);
    expect(isBlockedHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedHostname("metadata")).toBe(true);
    expect(isBlockedHostname("printer.local")).toBe(true);
    expect(isBlockedHostname("docs.github.com")).toBe(false);
  });

  it("decimal, octal and hex host forms are normalized by URL and then blocked", async () => {
    const f = createSafeFetch({ lookup: async () => [{ address: "93.184.216.34", family: 4 }], send: async () => new Response("x") });
    for (const u of ["http://2130706433/", "http://0x7f.0.0.1/", "http://0177.0.0.1/", "http://[::ffff:7f00:1]/"]) {
      await expect(f(u)).rejects.toBeInstanceOf(BlockedTargetError);
    }
  });
});

const pub: Lookup = async () => [{ address: "93.184.216.34", family: 4 }];
const html = (body: string, type = "text/html") => new Response(body, { headers: { "content-type": type } });

describe("safeFetch", () => {
  it("rejects when DNS returns one public and one private address", async () => {
    const f = createSafeFetch({ lookup: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }], send: async () => html("x") });
    await expect(f("https://example.com/")).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it("rejects a redirect to a private address", async () => {
    const lookup: Lookup = async (h) => (h === "evil.example" ? [{ address: "10.0.0.5", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]);
    const send: Send = async () => new Response(null, { status: 302, headers: { location: "https://evil.example/x" } });
    await expect(createSafeFetch({ lookup, send })("https://example.com/")).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it("rejects a redirect straight to the metadata address", async () => {
    const send: Send = async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    await expect(createSafeFetch({ lookup: pub, send })("https://example.com/")).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it("refuses an https to http downgrade", async () => {
    const send: Send = async () => new Response(null, { status: 301, headers: { location: "http://example.com/" } });
    await expect(createSafeFetch({ lookup: pub, send })("https://example.com/")).rejects.toThrow(/downgrade/);
  });

  it("stops redirect loops at the hop cap", async () => {
    let n = 0;
    const send: Send = async () => new Response(null, { status: 302, headers: { location: `https://example.com/${n++}` } });
    await expect(createSafeFetch({ lookup: pub, send })("https://example.com/")).rejects.toThrow(/redirects/);
    expect(n).toBe(5);
  });

  it("follows a validated redirect and returns the final url", async () => {
    let n = 0;
    const send: Send = async () => (n++ === 0 ? new Response(null, { status: 302, headers: { location: "/docs" } }) : html("<p>hi</p>"));
    const r = await createSafeFetch({ lookup: pub, send })("https://example.com/");
    expect(r.url).toBe("https://example.com/docs");
    expect(r.text).toContain("hi");
    expect(r.hops).toBe(1);
  });

  it("aborts bodies above 1 MB of decoded bytes", async () => {
    const big = new Uint8Array(MAX_BODY + 10).fill(97);
    const r = await createSafeFetch({ lookup: pub, send: async () => html(big as any) })("https://example.com/");
    expect(r.tooLarge).toBe(true);
    expect(r.text).toBeNull();
  });

  it("discards non-text content types", async () => {
    const r = await createSafeFetch({ lookup: pub, send: async () => html("%PDF", "application/pdf") })("https://example.com/");
    expect(r.text).toBeNull();
  });

  it("rejects other schemes, ports and userinfo", async () => {
    const f = createSafeFetch({ lookup: pub, send: async () => html("x") });
    for (const u of ["ftp://example.com/", "file:///etc/passwd", "https://example.com:8443/", "https://user:pw@example.com/", "https://localhost/", "https://metadata.google.internal/"]) {
      await expect(f(u)).rejects.toBeInstanceOf(BlockedTargetError);
    }
  });

  it("times out", async () => {
    const send: Send = (_u, _ip, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    await expect(createSafeFetch({ lookup: pub, send })("https://example.com/", { timeoutMs: 50 })).rejects.toThrow();
  });

  it("enforces the per-generation fetch cap", async () => {
    const f = createSafeFetch({ lookup: pub, send: async () => html("x"), maxFetches: 16 });
    for (let i = 0; i < 16; i++) await f(`https://example.com/${i}`);
    await expect(f("https://example.com/17")).rejects.toBeInstanceOf(FetchBudgetError);
    expect(f.count).toBe(16);
  });

  it("surfaces DNS failures", async () => {
    const lookup: Lookup = async () => {
      throw new DnsError("ENOTFOUND");
    };
    await expect(createSafeFetch({ lookup })("https://nope.example/")).rejects.toBeInstanceOf(DnsError);
  });

  it("refuses a real server on 127.0.0.1", async () => {
    const server = createServer((_q, res) => res.end("secret"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    try {
      await expect(createSafeFetch()(`http://127.0.0.1:${port}/`)).rejects.toBeInstanceOf(BlockedTargetError);
      await expect(createSafeFetch()(`http://localhost:${port}/`)).rejects.toBeInstanceOf(BlockedTargetError);
    } finally {
      server.close();
    }
  });
});
