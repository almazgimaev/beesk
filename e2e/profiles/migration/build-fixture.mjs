#!/usr/bin/env node
// Rebuild the ANONYMIZED migration fixture from the old stack's live state (READ-ONLY).
//   node build-fixture.mjs [--plugins-dir ~/.bb/plugins] [--task-colors-json <file>]
// Live DB files (db + -wal + -shm) are COPIED to .e2e-scratch/raw/<id>/ and only the copies are opened
// (sqlite3 `.backup` -> clean.db, then node:sqlite read-only). The live files are never opened.
// Output: fixture/plugins/<id>/data.db (mirrors ~/.bb/plugins/<id>/data.db), fixture/plugins/task-colors/kv.json,
//         fixture/threads.json (synthetic thread list used by seed-profile).
// Anonymization: ids -> thr_fixture_NNN / proj_fixture_NNN (stable: numbered by sorted real id), titles -> "Thread N",
// timestamps rebased to 2026-01-01, secrets/reminders/buffer/voice/usage rows dropped (schema kept), icon replaced by a synthetic SVG.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
export const RAW = join(REPO, ".e2e-scratch/raw");
export const FIXTURE = join(HERE, "fixture");
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const PLUGINS = arg("--plugins-dir", join(homedir(), ".bb/plugins"));
const BASE = Date.UTC(2026, 0, 1);
export const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';

/** Read-only snapshot of a live plugin DB into RAW/<id>/clean.db. */
export function snapshot(id, plugins = PLUGINS) {
  const dir = join(RAW, id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of ["data.db", "data.db-wal", "data.db-shm"]) {
    const src = join(plugins, id, f);
    if (existsSync(src)) copyFileSync(src, join(dir, f));
  }
  execFileSync("sqlite3", [join(dir, "data.db"), `.backup ${join(dir, "clean.db")}`]);
  return new DatabaseSync(join(dir, "clean.db"), { readOnly: true });
}

const rows = (db, sql) => db.prepare(sql).all();
const schema = (db) =>
  rows(db, "select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by rowid").map(
    (r) => r.sql,
  );

function emptyDb(path, ddl) {
  rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  for (const s of ddl) db.exec(s);
  return db;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sb = snapshot("bb-sidebar");
  const dc = snapshot("desk-control");
  const hf = snapshot("handsfree-desk");
  let colors = { assignments: {}, archive: {} };
  const colorsFile = arg("--task-colors-json");
  if (colorsFile) colors.assignments = JSON.parse(readFileSync(colorsFile, "utf8"));
  else {
    try {
      colors.assignments = JSON.parse(
        execFileSync(process.env.BB_CLI ?? "bb", ["task-colors", "list", "--json"], { encoding: "utf8" }),
      );
    } catch {
      console.warn("task-colors list unavailable; kv fixture will be empty");
    }
  }

  // ---- id universe ----
  const threadIds = new Set();
  const grab = (db, sql) => rows(db, sql).forEach((r) => threadIds.add(r.t));
  grab(sb, "select thread_id t from thread_lifecycle");
  grab(sb, "select thread_id t from inbox_order");
  grab(sb, "select thread_id t from auto_archive_state");
  grab(sb, "select thread_id t from title_recovery_attempts");
  grab(dc, "select thread t from compactions");
  grab(dc, "select thread t from desk_route");
  grab(dc, "select thread t from desk_lineage");
  grab(dc, "select thread t from desk_task_group");
  Object.keys(colors.assignments).forEach((t) => threadIds.add(t));
  const dispatcher = rows(dc, "select thread t from desk_route")[0]?.t;
  const sorted = [...threadIds].filter((t) => t !== dispatcher).sort();
  const T = new Map();
  if (dispatcher) T.set(dispatcher, "thr_fixture_001");
  sorted.forEach((t, i) => T.set(t, `thr_fixture_${String(i + 1 + (dispatcher ? 1 : 0)).padStart(3, "0")}`));
  const projects = rows(
    sb,
    "select project_id p from project_icon_uploads union select project_id from project_icons union select project_id from project_colors",
  )
    .map((r) => r.p)
    .sort();
  const P = new Map(projects.map((p, i) => [p, `proj_fixture_${String(i + 1).padStart(3, "0")}`]));
  const tid = (t) =>
    T.get(t) ??
    (() => {
      throw new Error("unmapped thread id");
    })();

  // ---- timestamp rebase (ms epoch) ----
  const all = [];
  const collect = (db, sql) => rows(db, sql).forEach((r) => Object.values(r).forEach((v) => v != null && all.push(v)));
  collect(sb, "select settled_at,snoozed_until,snoozed_at,parked_at from thread_lifecycle");
  collect(sb, "select settled_at,clock_start,retry_at,archived_at from auto_archive_state");
  collect(sb, "select enabled_at from auto_archive_rule");
  collect(sb, "select updated_at from project_icon_uploads");
  collect(dc, "select at from compactions");
  Object.values(colors.assignments).forEach((a) => all.push(Date.parse(a.assignedAt)));
  const min = Math.min(...all);
  const ts = (v) => (v == null ? null : BASE + (v - min));

  const out = join(FIXTURE, "plugins");
  rmSync(FIXTURE, { recursive: true, force: true });
  const ins = (db, table, cols, rowsData) => {
    const st = db.prepare(`insert into ${table} (${cols.join(",")}) values (${cols.map(() => "?").join(",")})`);
    for (const r of rowsData) st.run(...cols.map((c) => r[c] ?? null));
  };

  // ---- bb-sidebar ----
  const o = emptyDb(join(out, "bb-sidebar/data.db"), schema(sb));
  ins(
    o,
    "_bb_migrations",
    ["id", "applied_at", "statement_hash"],
    rows(sb, "select * from _bb_migrations").map((r) => ({
      id: r.id,
      applied_at: ts(r.applied_at) ?? BASE,
      statement_hash: null,
    })),
  );
  ins(
    o,
    "thread_lifecycle",
    ["thread_id", "settled_at", "snoozed_until", "snoozed_at", "settled_override", "parked_at"],
    rows(sb, "select * from thread_lifecycle").map((r) => ({
      ...r,
      thread_id: tid(r.thread_id),
      settled_at: ts(r.settled_at),
      snoozed_until: ts(r.snoozed_until),
      snoozed_at: ts(r.snoozed_at),
      parked_at: ts(r.parked_at),
    })),
  );
  ins(
    o,
    "inbox_order",
    ["thread_id", "sort_index"],
    rows(sb, "select * from inbox_order").map((r) => ({ ...r, thread_id: tid(r.thread_id) })),
  );
  ins(
    o,
    "auto_archive_state",
    ["thread_id", "settled_at", "clock_start", "attempts", "retry_at", "archived_at"],
    rows(sb, "select * from auto_archive_state").map((r) => ({
      ...r,
      thread_id: tid(r.thread_id),
      settled_at: ts(r.settled_at),
      clock_start: ts(r.clock_start),
      retry_at: ts(r.retry_at),
      archived_at: ts(r.archived_at),
    })),
  );
  ins(
    o,
    "auto_archive_rule",
    ["id", "enabled_at"],
    rows(sb, "select * from auto_archive_rule").map((r) => ({ ...r, enabled_at: ts(r.enabled_at) })),
  );
  ins(
    o,
    "title_recovery_attempts",
    ["thread_id"],
    rows(sb, "select * from title_recovery_attempts").map((r) => ({ thread_id: tid(r.thread_id) })),
  );
  ins(o, "lifecycle_backfills", ["name"], rows(sb, "select * from lifecycle_backfills"));
  // settings: structure/values verbatim; only user-authored free text (snooze preset labels) is genericised.
  const SAFE_PRESETS = "1h, 5h, evening@18:00, tomorrow@09:00, next-week@09:00";
  for (const r of rows(sb, "select * from sidebar_settings")) {
    const json = JSON.parse(r.settings_json);
    json.snoozePresets = SAFE_PRESETS;
    const cols = Object.keys(r);
    o.prepare(`insert into sidebar_settings (${cols.join(",")}) values (${cols.map(() => "?").join(",")})`).run(
      ...cols.map((c) => (c === "settings_json" ? JSON.stringify(json) : c === "snooze_presets" ? SAFE_PRESETS : r[c])),
    );
  }
  const b64 = Buffer.from(ICON_SVG).toString("base64");
  ins(
    o,
    "project_icon_uploads",
    ["project_id", "filename", "mime_type", "content_base64", "size_bytes", "updated_at"],
    rows(sb, "select * from project_icon_uploads").map((r) => ({
      project_id: P.get(r.project_id),
      filename: "icon.svg",
      mime_type: "image/svg+xml",
      content_base64: b64,
      size_bytes: ICON_SVG.length,
      updated_at: ts(r.updated_at),
    })),
  );
  o.exec("vacuum");
  o.close();

  // ---- desk-control (reminders/buffer/target intentionally empty) ----
  const d = emptyDb(join(out, "desk-control/data.db"), schema(dc));
  ins(
    d,
    "compactions",
    ["thread", "at"],
    rows(dc, "select * from compactions").map((r) => ({ thread: tid(r.thread), at: ts(r.at) })),
  );
  ins(
    d,
    "desk_route",
    ["id", "thread", "notice", "phase", "ticket", "candidate", "sourceSeq", "started"],
    rows(dc, "select * from desk_route").map((r) => ({
      id: 1,
      thread: tid(r.thread),
      notice: r.notice,
      phase: "ready",
      ticket: null,
      candidate: null,
      sourceSeq: null,
      started: 0,
    })),
  );
  ins(
    d,
    "desk_lineage",
    ["thread"],
    rows(dc, "select * from desk_lineage").map((r) => ({ thread: tid(r.thread) })),
  );
  ins(
    d,
    "desk_task_group",
    ["thread", "category"],
    rows(dc, "select * from desk_task_group").map((r) => ({ thread: tid(r.thread), category: r.category })),
  );
  d.exec("vacuum");
  d.close();

  // ---- handsfree-desk: legacy tables emptied (payloads are personal); schema only ----
  emptyDb(join(out, "handsfree-desk/data.db"), schema(hf)).close();

  // ---- task-colors kv ----
  const assignments = Object.fromEntries(
    Object.entries(colors.assignments).map(([t, a]) => [
      tid(t),
      { color: a.color, assignedAt: new Date(ts(Date.parse(a.assignedAt))).toISOString() },
    ]),
  );
  mkdirSync(join(out, "task-colors"), { recursive: true });
  writeFileSync(join(out, "task-colors/kv.json"), JSON.stringify({ assignments, archive: {} }, null, 2) + "\n");

  // ---- synthetic thread list for seeding (titles generic) ----
  const settled = new Set(
    rows(sb, "select thread_id t from thread_lifecycle where settled_at is not null").map((r) => tid(r.t)),
  );
  const list = [...T.values()]
    .sort()
    .map((id, i) => ({ id, title: `Thread ${i + 1}`, project: "proj_fixture_001", settled: settled.has(id) }));
  writeFileSync(
    join(FIXTURE, "threads.json"),
    JSON.stringify({ dispatcher: dispatcher ? "thr_fixture_001" : null, threads: list }, null, 2) + "\n",
  );
  console.log(`fixture written: ${FIXTURE}; threads ${list.length}; projects ${P.size}`);
}
