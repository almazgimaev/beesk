#!/usr/bin/env node
// READ-ONLY: normalized `bb plugin list` of the WORKING instance (name@version status + source; no call counters).
// Usage: node snapshot-working.mjs <outfile>
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const out = execFileSync(process.env.BB_CLI ?? "bb", ["plugin", "list"], { encoding: "utf8" });
const lines = out
  .split("\n")
  .filter((l) => /^\S/.test(l) || /^\s+source:/.test(l))
  .map((l) => l.replace(/\s+\(rpc [^)]*\)/, ""));
const text = lines.join("\n") + "\n";
if (process.argv[2]) writeFileSync(process.argv[2], text);
else process.stdout.write(text);
