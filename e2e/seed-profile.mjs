#!/usr/bin/env node
// node seed-profile.mjs <clean|with-bb-sidebar|migration> [--threads N]
// Seeds the ISOLATED instance only (bbCli runs the isolation gate before every call). Run after `start.mjs`.
// Thread seeding approach adapted from yusuf8834/bb-sidebar (MIT): scheduled-send (--send-at 7d) so no model request is made.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { bbCli, INSTANCE, run } from "./lib/stand.mjs";

const profile = process.argv[2];
const idle = process.argv.includes("--idle"); // idle threads (parkable); default = queued scheduled-send threads
const nThreads = Number(process.argv[process.argv.indexOf("--threads") + 1] || 0) || 0;
const SIDEBAR = "git:https://github.com/yusuf8834/bb-sidebar.git";

async function seedProject() {
  const repo = join(INSTANCE, "repo");
  if (!existsSync(repo)) {
    mkdirSync(repo, { recursive: true });
    await run("git", ["init", "--initial-branch=main", repo]);
    await run("git", [
      "-C",
      repo,
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    ]);
  }
  const r = JSON.parse((await bbCli(["project", "create", "--name", "E2E fixture", "--root", repo, "--json"])).stdout);
  return { id: r.id ?? r.project?.id, repo };
}

async function seedThreads(n, titles = []) {
  const { id: project, repo } = await seedProject();
  const ids = [];
  for (let i = 1; i <= n; i++) {
    const r = JSON.parse(
      (
        await bbCli([
          "thread", "spawn", "--project", project, "--title", titles[i - 1] ?? `E2E thread ${i}`,
          "--prompt", idle ? "" : "e2e fixture", "--provider", "codex", "--model", "gpt-5",
          "--environment", repo, ...(idle ? [] : ["--send-at", "7d"]), "--json",
        ])
      ).stdout,
    );
    if (idle) {
      const id = r.id ?? r.thread?.id;
      await bbCli(["thread", "stop", id, "--json"], { allowFailure: true });
      await bbCli(["thread", "wait", id, "--status", "idle", "--timeout", "30s", "--json"]);
    }
    ids.push(r.id ?? r.thread?.id);
    console.log(`thread ${ids.at(-1)}`);
  }
  return { ids, project };
}

// Migration profile: copy the anonymized fixture to <instance>/migration-from (mirrors ~/.bb/plugins/<id>/data.db) and
// rewrite synthetic ids of the first N fixture threads to the real ids of threads spawned in the isolated instance.
// Remaining fixture threads stay as orphans (importer must tolerate rows for unknown threads).
async function seedMigration(n) {
  const fx = join(fileURLToPath(new URL(".", import.meta.url)), "profiles/migration/fixture");
  if (!existsSync(join(fx, "threads.json")))
    throw new Error("fixture missing: run profiles/migration/build-fixture.mjs");
  const { threads } = JSON.parse(readFileSync(join(fx, "threads.json"), "utf8"));
  const picked = threads.slice(0, n);
  const { ids, project } = await seedThreads(
    picked.length,
    picked.map((t) => t.title),
  );
  const dest = join(INSTANCE, "migration-from");
  rmSync(dest, { recursive: true, force: true });
  cpSync(join(fx, "plugins"), join(dest, "plugins"), { recursive: true });
  const map = Object.fromEntries(picked.map((t, i) => [t.id, ids[i]]));
  const cols = {
    "bb-sidebar": {
      thread_lifecycle: "thread_id",
      inbox_order: "thread_id",
      auto_archive_state: "thread_id",
      title_recovery_attempts: "thread_id",
    },
    "desk-control": { compactions: "thread", desk_route: "thread", desk_lineage: "thread", desk_task_group: "thread" },
  };
  for (const [plugin, tables] of Object.entries(cols)) {
    const db = new DatabaseSync(join(dest, "plugins", plugin, "data.db"));
    for (const [table, col] of Object.entries(tables))
      for (const [from, to] of Object.entries(map))
        db.prepare(`update ${table} set ${col}=? where ${col}=?`).run(to, from);
    if (plugin === "bb-sidebar")
      db.prepare("update project_icon_uploads set project_id=? where project_id=?").run(project, "proj_fixture_001");
    db.close();
  }
  const kvPath = join(dest, "plugins/task-colors/kv.json");
  let kv = readFileSync(kvPath, "utf8");
  for (const [from, to] of Object.entries(map)) kv = kv.replaceAll(`"${from}"`, `"${to}"`);
  writeFileSync(kvPath, kv);
  console.log(
    `migration fixture ready: --from-data-dir ${dest}\n  ${picked.length} fixture threads mapped to real ids in the isolated instance (dispatcher = ${map["thr_fixture_001"]})`,
  );
}

switch (profile) {
  case "clean":
    console.log("clean: nothing to seed (use reset.mjs for a fresh profile)");
    break;
  case "with-bb-sidebar":
    console.log((await bbCli(["plugin", "install", SIDEBAR, "--yes"], { timeoutMs: 600_000 })).stdout.trim());
    break;
  case "migration":
    await seedMigration(nThreads || 12);
    process.exit(0);
  default:
    console.error("usage: seed-profile.mjs <clean|with-bb-sidebar|migration> [--threads N]");
    process.exit(2);
}
if (nThreads) await seedThreads(nThreads);
