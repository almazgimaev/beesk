#!/usr/bin/env node
// Seeds the running isolated stand with neutral English demo data for the README screenshots.
//   node demo-seed.mjs     (stand must be running with Beesk installed; see README)
// Writes .e2e-scratch/demo.json with the created ids. No provider account, no model request: threads are spawned and stopped.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INSTANCE, SCRATCH_ROOT, bbCli, run } from "./lib/stand.mjs";

const J = async (a) => JSON.parse((await bbCli(a)).stdout);
const PROJECTS = {
  "Acme web": ["Fix flaky checkout test", "Migrate billing cron to queue", "Review onboarding copy", "Investigate slow search query", "Plan holiday release checklist"],
  "Docs site": ["Write API rate-limit notes", "Refactor settings page", "Update dependency audit"],
  "Mobile app": ["Prototype dark mode tokens", "Clean up feature flags", "Summarize customer interviews", "Prepare demo environment"],
};
const out = { projects: {}, threads: {} };
for (const [name, titles] of Object.entries(PROJECTS)) {
  const repo = join(INSTANCE, "demo", name.toLowerCase().replace(/\s+/g, "-"));
  mkdirSync(repo, { recursive: true });
  await run("git", ["init", "--initial-branch=main", repo]);
  await run("git", ["-C", repo, "-c", "user.name=Demo", "-c", "user.email=demo@example.invalid", "commit", "--allow-empty", "-m", "init"]);
  const proj = await J(["project", "create", "--name", name, "--root", repo, "--json"]);
  const pid = proj.id ?? proj.project?.id;
  out.projects[name] = { id: pid, repo };
  const all = name === "Acme web" ? ["Beesk", ...titles] : titles;
  for (const title of all) {
    const r = await J(["thread", "spawn", "--project", pid, "--title", title, "--prompt", "", "--provider", "codex", "--model", "gpt-5", "--environment", repo, "--json"]);
    const id = r.id ?? r.thread?.id;
    await bbCli(["thread", "stop", id, "--json"], { allowFailure: true });
    await bbCli(["thread", "wait", id, "--status", "idle", "--timeout", "30s", "--json"], { allowFailure: true });
    out.threads[title] = id;
  }
}
const T = out.threads;
const th = (t) => ["--thread", T[t]];
await bbCli(["settings", "ui", "set", "sidebar.threadListProvider", "beesk/beesk-list"]);
await bbCli(["settings", "ui", "set", "threadHeader.titleProvider", "beesk/beesk-dispatcher-tab"]);
await bbCli(["beesk", "dispatcher", "set", T.Beesk]);
for (const c of PROJECTS["Acme web"].slice(0, 4)) await bbCli(["beesk", "sidebar", "parent", T.Beesk, ...th(c)]);
for (const [t, c] of [["Fix flaky checkout test", "c1"], ["Migrate billing cron to queue", "c3"], ["Review onboarding copy", "c5"], ["Investigate slow search query", "c2"]]) await bbCli(["beesk", "tasks", "assign", T[t], c]);
for (const t of ["Plan holiday release checklist", "Write API rate-limit notes"]) await bbCli(["beesk", "sidebar", "pin", ...th(t)]);
for (const t of ["Refactor settings page", "Clean up feature flags"]) await bbCli(["beesk", "sidebar", "snooze", "tomorrow", ...th(t)]);
await bbCli(["beesk", "sidebar", "park", ...th("Summarize customer interviews")]);
for (const t of ["Update dependency audit", "Prepare demo environment"]) await bbCli(["beesk", "sidebar", "settle", ...th(t)]);
writeFileSync(join(SCRATCH_ROOT, "demo.json"), JSON.stringify(out, null, 2));
console.log((await bbCli(["beesk", "sidebar", "list"])).stdout);
