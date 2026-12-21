#!/usr/bin/env node
// Anonymization check: fixture must contain 0 hits for paths, real ids, Cyrillic, emails, token patterns.
// Real ids come from the read-only snapshots in .e2e-scratch/raw (run build-fixture.mjs first) + live task-colors list.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FIXTURE, ICON_SVG, RAW } from "./build-fixture.mjs";

const ID = /\b(?:thr|proj|env|host)_[A-Za-z0-9_]+/g;
const OK_ID = /^(?:thr|proj)_fixture_\d{3}/;
function walk(d) {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
function dumpDb(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const parts = [];
  for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) {
    for (const r of db.prepare(`select * from "${name}"`).all()) parts.push(JSON.stringify({ name, ...r }));
  }
  db.close();
  return parts.join("\n");
}

// --- real identifiers from snapshots ---
const real = new Set();
for (const id of ["bb-sidebar", "desk-control", "handsfree-desk"]) {
  const p = join(RAW, id, "clean.db");
  if (!existsSync(p)) throw new Error(`missing snapshot ${p}; run build-fixture.mjs first`);
  for (const m of dumpDb(p).match(ID) ?? []) real.add(m);
}
try {
  for (const m of execFileSync(process.env.BB_CLI ?? "bb", ["task-colors", "list", "--json"], {
    encoding: "utf8",
  }).match(ID) ?? [])
    real.add(m);
} catch {
  /* best effort */
}

const checks = [
  ["/Users/ path", /\/Users\/|\/home\/[a-z]|C:\\\\Users/],
  ["Cyrillic", /[\u0400-\u04FF]/],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  [
    "openai/anthropic/github/slack token",
    /\b(?:sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/,
  ],
  ["telegram bot token", /\b\d{8,10}:[A-Za-z0-9_-]{30,}/],
  ["uuid", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ["long hex/base64-ish secret (>=32)", /\b(?=[A-Za-z_+/=-]*\d)[A-Za-z0-9_+/=-]{32,}\b/],
  ["user/host name", new RegExp(`\\b(?:${[process.env.USER].filter(Boolean).join("|")})\\b`, "i")],
];

let bad = 0,
  scanned = 0;
const report = (file, what, hit) => {
  bad++;
  console.error(`FAIL ${file.replace(FIXTURE + "/", "")}: ${what}: ${String(hit).slice(0, 60)}`);
};
for (const file of walk(FIXTURE)) {
  scanned++;
  let text = file.endsWith(".db") ? dumpDb(file) : readFileSync(file, "utf8");
  // raw-bytes pass catches freelist/deleted leftovers in the sqlite file itself
  const rawText = readFileSync(file).toString("latin1");
  if (file.endsWith(".db")) {
    // the only base64 allowed is our synthetic icon
    const icon = Buffer.from(ICON_SVG).toString("base64");
    text = text.replaceAll(icon, "ICON");
  }
  for (const [what, re] of checks) {
    const hit =
      re.exec(text) ??
      (file.endsWith(".db") && !what.startsWith("long")
        ? re.exec(rawText.replaceAll(Buffer.from(ICON_SVG).toString("base64"), "ICON"))
        : null);
    if (hit) report(file, what, hit[0]);
  }
  for (const m of (text.match(ID) ?? []).concat(file.endsWith(".db") ? (rawText.match(ID) ?? []) : [])) {
    if (real.has(m)) report(file, "REAL id from live DB", m);
    else if (!OK_ID.test(m)) report(file, "non-synthetic id", m);
  }
}
// no real id of any kind may remain even as substring (e.g. glued to other text)
for (const file of walk(FIXTURE)) {
  const bytes = readFileSync(file).toString("latin1");
  for (const id of real) if (bytes.includes(id)) report(file, "real id substring", id);
}
console.log(`fixture check: ${scanned} files, ${real.size} real ids probed, violations: ${bad}`);
process.exit(bad ? 1 : 0);
