// Short regex scan of tracked and untracked-but-not-ignored files. Exit 1 on any hit.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Patterns are assembled from fragments so this file does not match itself.
const PATTERNS: [string, RegExp][] = [
  ["google api key", new RegExp("AI" + "za[0-9A-Za-z_-]{35}")],
  ["openai-style key", new RegExp("\\bsk" + "-[A-Za-z0-9]{20,}")],
  ["github token", new RegExp("\\bgh[pousr]" + "_[A-Za-z0-9]{30,}")],
  ["slack token", new RegExp("\\bxox" + "[baprs]-[A-Za-z0-9-]{10,}")],
  ["aws access key", new RegExp("\\bAK" + "IA[0-9A-Z]{16}\\b")],
  ["private key block", new RegExp("-----BEGIN [A-Z ]*PRIVATE" + " KEY-----")],
  ["internal hostname", new RegExp("(\\.corp\\.ama" + "zon\\.com|\\.ama" + "zon\\.dev|\\ba2" + "z\\.com|\\.aws\\.d" + "ev\\b|isengard|midway-auth)", "i")],
  ["personal data", new RegExp("(anik" + "aus|Kiro Pro" + "jects|C:\\\\Users\\\\)", "i")],
  ["hard-coded bearer", new RegExp("[Bb]earer [A-Za-z0-9._-]{30,}")],
];

const files = execFileSync("git", ["-C", ROOT, "ls-files", "-co", "--exclude-standard"], { encoding: "utf8" })
  .split(/\r?\n/)
  .filter((f) => f && f !== "scripts/check-secrets.ts" && !f.endsWith("package-lock.json") && !/\.(png|jpg|ico|woff2?)$/.test(f));

let hits = 0;
for (const f of files) {
  let text: string;
  try {
    text = readFileSync(resolve(ROOT, f), "utf8");
  } catch {
    continue;
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [label, re] of PATTERNS) {
      if (re.test(line)) {
        hits++;
        console.error(`${f}:${i + 1}: ${label}`);
      }
    }
  });
}
if (hits) {
  console.error(`${hits} potential secret(s) found`);
  process.exit(1);
}
console.log(`secret scan clean (${files.length} files)`);
