#!/usr/bin/env node
// node install-plugin.mjs <path-or-source> [--build]   -> installs into the ISOLATED instance only.
import { resolve } from "node:path";
import { bbCli } from "./lib/stand.mjs";

const [, , src, ...flags] = process.argv;
if (!src) {
  console.error("usage: install-plugin.mjs <local-path | git:URL | path:DIR>");
  process.exit(2);
}
const spec = /^(path|git|npm|github):/.test(src) ? src : `path:${resolve(src)}`;
const r = await bbCli(["plugin", "install", spec, "--yes"], { timeoutMs: 600_000 });
console.log(r.stdout.trim());
void flags;
