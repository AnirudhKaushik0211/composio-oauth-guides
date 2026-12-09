// Guards the Vercel runtime: api/generate.ts must compile and load under plain native Node ESM
// (explicit relative extensions). tsc NodeNext fails on extensionless relative imports.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const out = resolve(".esm-check");
rmSync(out, { recursive: true, force: true });
try {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.esm.json"], { stdio: "inherit" });
  const mod = await import(pathToFileURL(resolve(out, "api/generate.js")).href);
  if (typeof mod.default !== "function") throw new Error("api/generate.js has no default function export");
  console.log("check:esm ok");
} catch (e) {
  console.error("check:esm FAILED: relative imports must be explicit .js paths and the entry must load under native ESM");
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
