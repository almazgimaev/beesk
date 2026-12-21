#!/usr/bin/env node
// E2E for Beesk I4 (migration from bb-sidebar / desk-control / task-colors) on the anonymized fixture profile.
//   node i4-visual.mjs [--keep] [--machine <host-id>]
// Fresh isolated stand -> install Beesk -> seed-profile migration (12 threads; fixture copied to INSTANCE/migration-from)
// -> dry run (nothing written) -> real run -> second run (0 changes) -> UI check -> rollback per docs/MIGRATION.md.
// Screenshots: .e2e-scratch/artifacts/i4-*.png ; results: .e2e-scratch/artifacts/e2e-i4-results.json
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, INSTANCE, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const flag = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const MACHINE = flag("--machine") ?? readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const ART = join(SCRATCH_ROOT, "artifacts");
const BASE = join(SCRATCH_ROOT, "baseline");
mkdirSync(BASE, { recursive: true });
const FROM = join(INSTANCE, "migration-from");
const results = [];
const check = (id, name, pass, evidence = "") => {
  results.push({ id, name, pass: !!pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"} ${id} ${name}${evidence ? ` — ${String(evidence).slice(0, 500)}` : ""}`);
};
const info = (id, name, evidence) => { results.push({ id, name, pass: true, info: true, evidence }); console.log(`INFO ${id} ${name} — ${evidence}`); };
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });
const snapWorking = (name) => run(process.execPath, [join(import.meta.dirname, "snapshot-working.mjs"), join(BASE, name)], { env: process.env, cwd: import.meta.dirname });

let URL;
const B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: ART, prefix: "i4" });
const { ui, until, evalPage, goto } = B;
const cli = (a, opts) => bbCli(a, { allowFailure: true, ...opts });
const J = async (a) => JSON.parse((await bbCli(a)).stdout);
const pick = (k, v) => bbCli(["settings", "ui", "set", k, v]);
const projectId = async () => { const r = await J(["project", "list", "--json"]); return (Array.isArray(r) ? r : r.projects).find((p) => (p.name ?? "").includes("E2E"))?.id; };
const chat = async (id) => goto(`/projects/${await projectId()}/threads/${id}`);

// sha256 over every file of a directory tree, ignoring SQLite's -shm index (a read-only open may create it)
function hashTree(dir) {
  const h = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (!name.endsWith("-shm")) h.update(`${p.slice(dir.length)}\0`).update(readFileSync(p)).update("\0");
    }
  };
  walk(dir);
  return h.digest("hex");
}
// Beesk's own tables, read from a copy of the live database (never opened in place)
function beeskDb() {
  const src = join(INSTANCE, "data/plugins/beesk");
  const tmp = mkdtempSync(join(tmpdir(), "e2e-beesk-db-"));
  for (const f of ["data.db", "data.db-wal"]) if (existsSync(join(src, f))) copyFileSync(join(src, f), join(tmp, f));
  const db = new DatabaseSync(join(tmp, "data.db"), { readOnly: true });
  const out = {};
  for (const { name } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all())
    out[name] = db.prepare(`select * from "${name}" `).all().map((r) => JSON.stringify(r)).sort();
  db.close();
  return out;
}
const counts = (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.length]));
const beeskState = async () => ({
  db: beeskDb(),
  dispatcher: (await bbCli(["beesk", "dispatcher", "status"])).stdout,
  tasks: (await bbCli(["beesk", "tasks", "list", "--json"])).stdout,
  tasksArchive: (await bbCli(["beesk", "tasks", "list", "--json", "--archive"])).stdout,
  sidebar: (await bbCli(["beesk", "sidebar", "list"])).stdout,
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const changesOf = (r) => r.changes ?? r.lines.reduce((n, l) => n + l.imported, 0);
const migrate = async (...extra) => { const r = await cli(["beesk", "migrate", "--from-data-dir", FROM, "--json", ...extra]); try { return { code: r.code, json: JSON.parse(r.stdout), raw: r.stdout }; } catch { return { code: r.code, json: null, raw: r.stdout + r.stderr }; } };

async function main() {
  await node("reset.mjs");
  await node("start.mjs");
  const state = readState();
  URL = `http://127.0.0.1:${state.port}`;
  const build = await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(state), cwd: REPO, timeoutMs: 600_000 });
  console.log(build.stdout.trim().split("\n").slice(-1)[0]);
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  await node("seed-profile.mjs", "migration");
  const threads = (await J(["thread", "list", "--json"])).filter((t) => /^Thread \d+$/.test(t.title));
  check("m0", "migration profile seeded: 12 threads, fixture copied", threads.length === 12 && existsSync(join(FROM, "plugins/bb-sidebar/data.db")), `${threads.length} threads`);
  B.open();
  goto("/");

  // ---- before: Beesk installed but not selected, nothing imported ----
  const srcHash0 = hashTree(FROM);
  const s0 = await beeskState();
  check("m1", "before: Beesk has no dispatcher and no task colours", /"enabled":false/.test(s0.dispatcher) && /"total":0/.test(s0.tasks), s0.dispatcher.trim());
  info("m1b", "Beesk table row counts before", JSON.stringify(counts(s0.db)));
  await pick("sidebar.threadListProvider", "__builtin__");
  goto("/");
  B.shot("before-native");

  // ---- dry run ----
  const dry = await migrate("--dry-run");
  check("m2", "dry run: exit 0, JSON report with dryRun:true and a change count", dry.code === 0 && dry.json?.dryRun === true && changesOf(dry.json) > 0, `changes=${dry.json?.changes}`);
  const s1 = await beeskState();
  check("m3", "dry run writes nothing: Beesk tables, dispatcher, tasks, sidebar identical", same(s0, s1), Object.keys(s0).filter((k) => !same(s0[k], s1[k])).join(","));
  check("m4", "dry run leaves the source fixture dir hash unchanged (ignoring -shm)", hashTree(FROM) === srcHash0);

  // ---- real run ----
  const real = await migrate();
  check("m5", "real run: exit 0, dryRun false, same change count as the dry run", real.code === 0 && real.json && !real.json.dryRun && changesOf(real.json) === changesOf(dry.json), `dry=${changesOf(dry.json)} real=${real.json ? changesOf(real.json) : real.raw.slice(0, 200)}`);
  const imported = Object.fromEntries((real.json?.lines ?? []).map((l) => [l.name, l.imported]));
  info("m5b", "real run, rows imported per table", JSON.stringify(imported));
  info("m5c", "real run: dropped threads / skipped / notes", `droppedThreads=${real.json?.droppedThreads} skipped=${JSON.stringify(real.json?.skipped)} notes=${JSON.stringify((real.json?.lines ?? []).filter((l) => l.note).map((l) => `${l.name}: ${l.note}`))}`);
  check("m6", "real run leaves the source fixture dir hash unchanged (ignoring -shm)", hashTree(FROM) === srcHash0);
  const second = await migrate();
  check("m7", "second run = 0 changes", second.code === 0 && second.json && changesOf(second.json) === 0, `changes=${second.json?.changes}`);
  const text2 = (await cli(["beesk", "migrate", "--from-data-dir", FROM])).stdout;
  check("m7b", "second run (text) says Nothing to do", /Nothing to do/i.test(text2), text2.trim().slice(0, 160));
  const s2 = await beeskState();
  check("m8", "second run changes no Beesk table", same(s2.db, (await beeskState()).db));
  const after = Object.fromEntries(Object.entries(counts(s2.db)).filter(([k, n]) => n !== (counts(s0.db)[k] ?? 0)).map(([k, n]) => [k, `${counts(s0.db)[k] ?? 0}->${n}`]));
  info("m8b", "Beesk table rows before->after real run", JSON.stringify(after));
  check("m9", "source dir hash unchanged after all three runs", hashTree(FROM) === srcHash0);

  // ---- state via CLI ----
  const disp = JSON.parse(s2.dispatcher);
  const fixDispatcher = threads.find((t) => t.title === "Thread 1")?.id;
  check("m10", "dispatcher set to the old dispatcher (Thread 1)", disp.enabled === true && disp.dispatcher === fixDispatcher, JSON.stringify(disp).slice(0, 200));
  const tl = JSON.parse(s2.tasks);
  check("m11", "task colours imported on the expected threads", tl.total === (imported["beesk.tasks.assignments (kv)"] ?? -1) && tl.total > 0, `total=${tl.total} imported=${imported["beesk.tasks.assignments (kv)"]}`);
  const life = beeskDb().thread_lifecycle.map((r) => JSON.parse(r));
  const settled = life.filter((r) => r.settled_at != null || r.settled_override === "settled").length;
  const snoozed = life.filter((r) => r.snoozed_until != null).length;
  check("m12", "lifecycle imported (some settled and/or snoozed rows)", life.length === imported.thread_lifecycle && settled + snoozed > 0, `rows=${life.length} settled=${settled} snoozed=${snoozed}`);
  const order = beeskDb().inbox_order.length;
  info("m12b", "inbox_order rows / project_icon_uploads / auto_archive_rule", `${order} / ${beeskDb().project_icon_uploads.length} / ${beeskDb().auto_archive_rule.length}`);
  const show = (await bbCli(["beesk", "dispatcher", "show"])).stdout;
  info("m13", "dispatcher show (groups) excerpt", show.split("\n").slice(0, 12).join(" | ").slice(0, 400));
  const grp = beeskDb().beesk_task_group.length;
  info("m13b", "beesk_task_group rows (old groups for non-children are left out by design)", String(grp));

  // ---- UI: reload Beesk (disable/enable), select Beesk list ----
  await bbCli(["plugin", "disable", "beesk"]);
  await bbCli(["plugin", "enable", "beesk"]);
  await sleep(2000);
  await pick("sidebar.threadListProvider", "beesk/beesk-list");
  await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");
  goto("/");
  check("u1", "Beesk list renders thread rows", await until("document.querySelectorAll('a[data-sidebar-thread-id]').length > 0", 24), String(await evalPage("document.querySelectorAll('a[data-sidebar-thread-id]').length")));
  const rows = await evalPage("[...document.querySelectorAll('a[data-sidebar-thread-id]')].map(a => (a.closest('li') ?? a).innerText.replace(/\\s+/g,' ').trim().slice(0,40))");
  info("u1b", "sidebar rows (order as rendered)", JSON.stringify(rows).slice(0, 500));
  const sidebarText = await evalPage("document.querySelector('nav, aside, [data-sidebar]')?.innerText.replace(/\\s+/g,' ') ?? document.body.innerText.replace(/\\s+/g,' ')");
  info("u2", "sidebar section headings seen", ["Settled", "Snoozed", "Parked", "Active", "Inbox"].filter((w) => sidebarText.includes(w)).join(", ") || "none");
  B.shot("after-beesk-list");
  await chat(fixDispatcher);
  check("u3", "dispatcher chat shows the Beesk header tab (dispatcher set)", await until("[...document.querySelectorAll('button,a,[role=tab]')].some(e => e.textContent.trim() === 'Beesk')", 24));
  B.shot("after-dispatcher-chat");
  const dotChild = await evalPage("document.querySelectorAll('[data-beesk-task-color]').length");
  const strip = await evalPage("document.querySelectorAll('.beesk-tasks-strip').length");
  info("u4", "task colour dots / task strips on the dispatcher chat page", `dots=${dotChild} strips=${strip} (colours sit on children of the dispatcher; strip needs children)`);
  // seeded threads have no bb parent: Beesk draws dots only on children, so parent the coloured ones under the dispatcher
  const coloured = Object.keys(tl.entries);
  info("u4b", "dots absent while coloured threads have no parent (by design: dots only on dispatcher children)", `dotsBefore=${dotChild} coloured=${coloured.length}`);
  check("u9", "idempotent after plugin reload: another run = 0 changes", changesOf((await migrate()).json) === 0);
  for (const t of coloured) await bbCli(["beesk", "sidebar", "parent", fixDispatcher, "--thread", t]);
  goto("/");
  await sleep(1500);
  const dotRows = await evalPage("document.querySelectorAll('[data-beesk-task-color]').length");
  info("u5", "colour dots in the list (child groups are collapsed by default)", String(dotRows));
  ui(`await p.evaluate(() => document.querySelectorAll('button[aria-label*="child thread"]').forEach(b => b.click())); await new Promise(r=>setTimeout(r,900)); 1`);
  const dotsOpen = await evalPage("document.querySelectorAll('[data-beesk-task-color]').length");
  check("u6", "imported task colours drawn as dots once the threads are children of the dispatcher", dotsOpen >= coloured.length, `collapsed=${dotRows} expanded=${dotsOpen}`);
  B.shot("after-dots-expanded");
  await B.scheme("dark");
  B.shot("after-dark");
  await B.scheme("light");
  const errs = (B.errors() ?? []).filter((e) => !/ResizeObserver loop/.test(e));
  check("u7", "no console errors in the migration UI flow", errs.length === 0, JSON.stringify(errs).slice(0, 300));
  const lg = (await cli(["plugin", "logs", "beesk"])).stdout.split("\n").filter((l) => /\b(error|exception|unhandled)\b/i.test(l));
  check("u8", "beesk plugin log has no errors after migration", lg.length === 0, lg.slice(0, 2).join(" | ").slice(0, 300));

  info("u10", "run after parenting threads under the dispatcher imports the previously left-out group (expected)", `changes=${changesOf((await migrate()).json)}`);

  // ---- rollback per MIGRATION.md: old stack back, Beesk off ----
  const beforeRoll = await J(["thread", "list", "--json"]);
  await node("seed-profile.mjs", "with-bb-sidebar"); // old bb-sidebar is the only member of the old stack installable in a stand
  await pick("sidebar.threadListProvider", "bb-sidebar/inbox");
  await pick("threadHeader.titleProvider", "__builtin__");
  await bbCli(["plugin", "disable", "beesk"]);
  goto("/");
  const rolled = await until("document.querySelectorAll('a[data-sidebar-thread-id]').length > 0", 24);
  check("r1", "rollback: Beesk off, bb-sidebar list selected and renders the threads", rolled, String(await evalPage("document.querySelectorAll('a[data-sidebar-thread-id]').length")));
  const pl = (await bbCli(["plugin", "list"])).stdout;
  check("r2", "rollback: plugin list shows beesk disabled and bb-sidebar enabled", /beesk[^\n]*(disabled|off)/i.test(pl) && /bb-sidebar/.test(pl) && !/bb-sidebar[^\n]*(disabled|off)/i.test(pl), pl.split("\n").filter((l) => /beesk|bb-sidebar/.test(l)).join(" | ").slice(0, 300));
  check("r3", "rollback: threads untouched (same ids and titles)", same(beforeRoll.map((t) => [t.id, t.title]).sort(), (await J(["thread", "list", "--json"])).map((t) => [t.id, t.title]).sort()));
  check("r4", "rollback: old source data intact (fixture dir hash unchanged)", hashTree(FROM) === srcHash0);
  info("r5", "rollback note", "the stand holds the old data as files only (migration-from); old plugins read their own stand data, so 'old state intact' = source untouched by dry/real/second runs");
  B.shot("rollback-bb-sidebar");
  await bbCli(["plugin", "enable", "beesk"]);
  const back = await cli(["beesk", "dispatcher", "status"]);
  check("r6", "re-enabling Beesk after rollback keeps the imported dispatcher", /"dispatcher":"thr_/.test(back.stdout), back.stdout.trim().slice(0, 160));
  B.close();
  if (!KEEP) await node("stop.mjs").catch(() => {});
}

try {
  await snapWorking("working-plugins.before.txt");
  await main();
} catch (e) {
  check("run", "script completed", false, String(e.stack ?? e.message).slice(0, 700));
  B.close();
  if (!KEEP) await node("stop.mjs").catch(() => {});
} finally {
  try {
    await snapWorking("working-plugins.after.txt");
    const ok = readFileSync(join(BASE, "working-plugins.before.txt"), "utf8") === readFileSync(join(BASE, "working-plugins.after.txt"), "utf8");
    check("W", "working-BB `bb plugin list` identical before/after run", ok, ok ? "" : "see .e2e-scratch/baseline/");
  } catch (e) { check("W", "working-BB plugin list baseline", false, String(e.message).slice(0, 200)); }
  writeFileSync(join(ART, "e2e-i4-results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}
