import { isIPv4, isIPv6 } from "node:net";

function v4ToInt(ip: string): number {
  const p = ip.split(".").map(Number);
  return ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
}

// [network, prefix length]
const BLOCKED_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

export function isBlockedIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return true;
  const n = v4ToInt(ip);
  return BLOCKED_V4.some(([net, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (v4ToInt(net) & mask);
  });
}

/** Expand an IPv6 literal into 8 16-bit groups. Returns null if it cannot be parsed. */
export function expandIPv6(input: string): number[] | null {
  let ip = input.replace(/^\[|\]$/g, "").split("%")[0]!;
  if (!isIPv6(ip)) return null;
  // Embedded dotted IPv4 tail -> two hex groups
  const m = ip.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const n = v4ToInt(m[2]!);
    ip = m[1]! + ((n >>> 16) & 0xffff).toString(16) + ":" + (n & 0xffff).toString(16);
  }
  const [head, tail] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = ip.includes("::") ? 8 - h.length - t.length : 0;
  if (fill < 0 || (!ip.includes("::") && h.length !== 8)) return null;
  const groups = [...h, ...Array(fill).fill("0"), ...t].map((x) => parseInt(x, 16));
  return groups.length === 8 && groups.every((g) => Number.isFinite(g)) ? groups : null;
}

function embeddedV4(g: number[]): string {
  return `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
}

export function isBlockedIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return true;
  const firstSixZero = g.slice(0, 6).every((x) => x === 0);
  if (firstSixZero) return true; // ::, ::1 and ::/96 (IPv4-compatible)
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedIPv4(embeddedV4(g)); // IPv4-mapped
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    if (g[2] === 1) return true; // 64:ff9b:1::/48
    if (g.slice(2, 6).every((x) => x === 0)) return isBlockedIPv4(embeddedV4(g)); // NAT64 64:ff9b::/96
  }
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10
  if ((g[0]! & 0xff00) === 0xff00) return true; // ff00::/8
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32
  if (g[0] === 0x2002) return true; // 6to4, blocked outright
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo 2001::/32
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "");
  if (isIPv4(bare)) return isBlockedIPv4(bare);
  if (isIPv6(bare)) return isBlockedIPv6(bare);
  return true;
}

const BLOCKED_HOSTNAMES = new Set(["metadata.google.internal", "metadata", "localhost"]);
export function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return BLOCKED_HOSTNAMES.has(h) || /\.(local|internal|localhost)$/.test(h);
}
