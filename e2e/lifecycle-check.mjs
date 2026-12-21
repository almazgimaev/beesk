#!/usr/bin/env node
// Investigation: do migrated settled/snoozed rows show on their shelves? Compares idle vs queued seeded threads.
//   node lifecycle-check.mjs   (prints evidence; screenshots .e2e-scratch/artifacts/lc-*.png)
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, INSTANCE, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const MACHINE = readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });
const lifeRows = () => {
  const tmp = mkdtempSync(join(tmpdir(), "lc-"));
  const src = join(INSTANCE, "data/plugins/beesk");
  for (const f of ["data.db", "data.db-wal"]) try { copyFileSync(join(src, f), join(tmp, f)); } catch { /* no wal */ }
  const db = new DatabaseSync(join(tmp, "data.db"), { readOnly: true });
  const rows = db.prepare("select thread_id, settled_at, settled_override, snoozed_until, parked_at from thread_lifecycle").all();
  db.close();
  return rows;
};
const mix = (txt) => { const c = {}; for (const l of txt.split("\n").filter(Boolean)) { const k = l.split("\t")[1]?.split(" until")[0] ?? "?"; c[k] = (c[k] ?? 0) + 1; } return c; };

async function variant(name, idle) {
  console.log(`\n=== ${name} ===`);
  await node("reset.mjs"); await node("start.mjs");
  const st = readState();
  const URL = `http://127.0.0.1:${st.port}`;
  await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(st), cwd: REPO, timeoutMs: 600_000 });
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  await node("seed-profile.mjs", "migration", ...(idle ? ["--idle"] : []));
  const from = join(INSTANCE, "migration-from");
  const threads = JSON.parse((await bbCli(["thread", "list", "--json"])).stdout).filter((t) => /^Thread \d+$/.test(t.title));
  console.log("thread status mix:", JSON.stringify(threads.reduce((c, t) => ((c[t.status] = (c[t.status] ?? 0) + 1), c), {})));
  await bbCli(["beesk", "migrate", "--from-data-dir", from, "--json"]);
  const rows = lifeRows();
  console.log("imported lifecycle rows:", rows.length, "settled_at set:", rows.filter((r) => r.settled_at != null).length, "override=settled:", rows.filter((r) => r.settled_override === "settled").length, "override=active:", rows.filter((r) => r.settled_override === "active").length, "snoozed:", rows.filter((r) => r.snoozed_until != null).length, "parked:", rows.filter((r) => r.parked_at != null).length);
  console.log("sidebar list right after import:", JSON.stringify(mix((await bbCli(["beesk", "sidebar", "list"])).stdout)));
  await bbCli(["settings", "ui", "set", "sidebar.threadListProvider", "beesk/beesk-list"]);
  const B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: join(SCRATCH_ROOT, "artifacts"), prefix: "lc" });
  B.open(); B.goto("/"); await sleep(8000);
  console.log("sidebar list after list render + auto-settle pass:", JSON.stringify(mix((await bbCli(["beesk", "sidebar", "list"])).stdout)));
  const after = lifeRows();
  console.log("lifecycle rows after render: settled_at set:", after.filter((r) => r.settled_at != null).length, "override=settled:", after.filter((r) => r.settled_override === "settled").length);
  console.log("shelf headers in UI:", await B.evalPage("[...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /^(Pinned|Active|Snoozed|Settled|Parked)( \\\\(\\\\d+\\\\))?$/.test(e.textContent.trim())).map(e => e.textContent.trim())"));
  B.shot(name.replace(/\W+/g, "-"));
  const log = (await bbCli(["plugin", "logs", "beesk", "-n", "60"], { allowFailure: true })).stdout.split("\n").filter((l) => /settle|lifecycle/i.test(l)).slice(-5);
  console.log("beesk log (settle lines):", log.join(" | ").slice(0, 400));
  B.close();
  await node("stop.mjs");
}
try {
  await variant("migrated, idle threads", true);
  await variant("migrated, queued threads", false);
} catch (e) { console.error(e.stack ?? e); await node("stop.mjs").catch(() => {}); process.exitCode = 1; }
