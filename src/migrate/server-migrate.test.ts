import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server";
import { createFakePluginHost, disposers } from "../sidebar/test-server";
import { KV_ARCHIVE, KV_ASSIGNMENTS } from "../tasks/palette";
import {
  EXPECTED,
  SYNTH,
  SYNTH_SETTINGS,
  SYNTH_THREADS,
  type FixtureOptions,
  makeFixture,
} from "./test-fixtures/make-fixture";

const cleanups: Array<() => void> = [];
afterEach(async () => {
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
  for (const cleanup of cleanups.splice(0)) cleanup();
});

interface Setup extends FixtureOptions {
  /** Thread ids bb still has. */
  alive?: readonly string[];
  archived?: readonly string[];
}

async function load(options: Setup = {}) {
  const dir = mkdtempSync(join(tmpdir(), "beesk-mig-test-"));
  const fixture = makeFixture(dir, options);
  cleanups.push(() => {
    fixture.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const alive = new Set(options.alive ?? SYNTH_THREADS);
  const archived = new Set(options.archived ?? [SYNTH.archived]);
  const parentOf = (id: string) => (SYNTH.children.some((child) => child === id) ? SYNTH.dispatcher : null);
  const row = (id: string) =>
    makeThreadResponse({ id, archivedAt: archived.has(id) ? 5 : null, parentThreadId: parentOf(id) });
  const { bb, harness } = createFakePluginHost({
    pluginId: "beesk",
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => row(threadId),
        list: async (args: { threadIds?: string[]; archived?: boolean; parentThreadId?: string }) =>
          (args.threadIds ?? [...alive])
            .filter((id) => alive.has(id) && (args.archived === undefined || args.archived === archived.has(id)))
            .filter((id) => args.parentThreadId === undefined || parentOf(id) === args.parentThreadId)
            .map(row),
      } as never,
    },
  });
  await plugin(bb);
  disposers.push(() => harness.lifecycle.dispose());
  const migrate = (...argv: string[]) => harness.behavior.runCli(["migrate", "--from-data-dir", dir, ...argv]);
  const json = async (...argv: string[]) => {
    const result = await migrate("--json", ...argv);
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.stdout ?? "") as {
      changes: number;
      droppedThreads: number;
      skipped: string[];
      lines: Array<{
        name: string;
        read: number;
        dropped: number;
        malformed: number;
        existing: number;
        imported: number;
        note?: string;
      }>;
    };
  };
  const db = bb.storage.database();
  /** Every Beesk table and the two task kv values, as one comparable value. */
  const snapshot = async () => {
    const tables = (
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>
    )
      .map((table) => table.name)
      .filter((name) => name !== "_bb_migrations");
    return {
      tables: Object.fromEntries(tables.map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all()])),
      kv: [await bb.storage.kv.get(KV_ASSIGNMENTS), await bb.storage.kv.get(KV_ARCHIVE)],
    };
  };
  const rows = (sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;
  return { bb, harness, dir, fixture, migrate, json, db, snapshot, rows };
}

const line = (report: { lines: Array<{ name: string }> }, name: string) => {
  const found = report.lines.find((entry) => entry.name === name);
  if (!found) throw new Error(`no report line ${name}`);
  return found as ReturnType<typeof Object.assign> & {
    read: number;
    dropped: number;
    existing: number;
    imported: number;
    malformed: number;
    note?: string;
  };
};

/**
 * Hash of every file under the old data dir, to prove the importer neither changed nor added anything. A
 * read-only reader of a WAL database may create the `-shm` index file; it holds no data, so it is left out.
 */
function fingerprint(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    if (name.endsWith("-shm")) continue;
    try {
      out[name] = createHash("sha256")
        .update(readFileSync(join(dir, name)))
        .digest("hex");
    } catch {
      out[name] = "dir";
    }
  }
  return out;
}

describe("bb beesk migrate", () => {
  it("imports every table with the expected counts and drops rows for missing threads", async () => {
    const h = await load();
    const report = await h.json();
    for (const [table, expected] of Object.entries(EXPECTED)) {
      const name =
        table === "assignments"
          ? "beesk.tasks.assignments (kv)"
          : table === "archive"
            ? "beesk.tasks.archive (kv)"
            : table;
      const entry = line(report, name);
      expect({ read: entry.read, dropped: entry.dropped, imported: entry.imported }, table).toEqual(expected);
    }
    expect(report.droppedThreads).toBe(Object.values(EXPECTED).reduce((sum, entry) => sum + entry.dropped, 0));

    // Spot-check values, not just counts.
    expect(h.rows(`SELECT * FROM thread_lifecycle WHERE thread_id = '${SYNTH.children[1]}'`)).toEqual([
      expect.objectContaining({ snoozed_until: 9000, snoozed_at: 8000, settled_override: null }),
    ]);
    // A value the Beesk table would refuse is repaired, not fatal.
    expect(h.rows(`SELECT settled_override FROM thread_lifecycle WHERE thread_id = '${SYNTH.earlier[0]}'`)).toEqual([
      { settled_override: null },
    ]);
    expect(h.rows(`SELECT parked_at FROM thread_lifecycle WHERE thread_id = '${SYNTH.children[2]}'`)).toEqual([
      { parked_at: 7000 },
    ]);
    expect(h.rows(`SELECT archived_at FROM auto_archive_state WHERE thread_id = '${SYNTH.archived}'`)).toEqual([
      { archived_at: 5000 },
    ]);
    expect(h.rows(`SELECT enabled_at FROM auto_archive_rule`)).toEqual([{ enabled_at: 4000 }]);
    expect(h.rows(`SELECT category FROM beesk_task_group ORDER BY thread_id`).map((r) => r.category)).toEqual([
      "work",
      "personal",
      "work",
      "personal",
    ]);
    expect(await h.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({ thread: SYNTH.dispatcher });
    expect(h.rows(`SELECT notice, phase, ticket FROM beesk_route`)).toEqual([
      { notice: "offered", phase: "ready", ticket: null },
    ]);
    expect(h.rows(`SELECT thread_id FROM beesk_lineage ORDER BY thread_id`).map((r) => r.thread_id)).toEqual([
      SYNTH.dispatcher,
      ...SYNTH.earlier,
    ]);
    expect(await h.bb.storage.kv.get(KV_ASSIGNMENTS)).toEqual({
      [SYNTH.children[0]]: { color: "c1", assignedAt: "2026-01-01T00:00:00.000Z" },
      [SYNTH.children[1]]: { color: "c2", assignedAt: "2026-01-02T00:00:00.000Z" },
      [SYNTH.children[2]]: { color: "c1", assignedAt: "2026-01-03T00:00:00.000Z" },
      [SYNTH.children[3]]: { color: "c3", assignedAt: "2026-01-04T00:00:00.000Z" },
    });
    expect(await h.bb.storage.kv.get(KV_ARCHIVE)).toEqual({ [SYNTH.archived]: "c5", [SYNTH.earlier[0]]: "c6" });
  });

  it("writes the old settings_json explicitly and ignores the legacy columns", async () => {
    const h = await load();
    await h.json();
    const [stored] = h.rows(`SELECT settings_json FROM sidebar_settings WHERE id = 1`);
    expect(JSON.parse(String(stored?.settings_json))).toEqual(SYNTH_SETTINGS);
    const settings = (await h.harness.behavior.callRpc("getSidebarSettings", {})) as Record<string, unknown>;
    expect(settings).toMatchObject({ autoArchiveSettled: true, autoArchiveAfterDays: 10, workingShelf: true });
    // The old legacy columns said "on"; auto-settle stays off because the imported JSON says off.
    expect(settings).toMatchObject({ autoSettleInactive: false, autoSettleOnMerge: false });
  });

  it("keeps auto-settle off when the old row has no settings_json", async () => {
    const h = await load();
    const old = new (await import("better-sqlite3")).default(join(h.dir, "plugins/bb-sidebar/data.db"));
    old.prepare(`UPDATE sidebar_settings SET settings_json = NULL`).run();
    old.close();
    const report = await h.json();
    expect(line(report, "sidebar_settings.settings_json")).toMatchObject({ malformed: 1, imported: 0 });
    expect(await h.harness.behavior.callRpc("getSidebarSettings", {})).toMatchObject({
      autoSettleInactive: false,
      autoSettleOnMerge: false,
      autoArchiveSettled: false,
    });
  });

  it("a dry run prints the same plan as the real run and writes nothing", async () => {
    const h = await load();
    const before = await h.snapshot();
    const files = fingerprint(h.dir);
    const dry = await h.json("--dry-run");
    expect(await h.snapshot()).toEqual(before);
    expect(dry.changes).toBeGreaterThan(0);
    const text = (await h.migrate("--dry-run")).stdout ?? "";
    expect(text).toContain("dry run, nothing is written");
    expect(text).toContain("would import");
    const real = await h.json();
    expect(real.lines).toEqual(dry.lines);
    expect(real.changes).toBe(dry.changes);
    expect(fingerprint(h.dir)).toEqual(files);
  });

  it("is idempotent: the second run changes nothing and says so", async () => {
    const h = await load();
    const first = await h.json();
    expect(first.changes).toBeGreaterThan(0);
    const after = await h.snapshot();
    const second = await h.json();
    expect(second.changes).toBe(0);
    expect(second.lines.every((entry) => entry.imported === 0)).toBe(true);
    expect(await h.snapshot()).toEqual(after);
    expect((await h.migrate()).stdout).toContain("Nothing to do");
    expect((await h.json("--dry-run")).changes).toBe(0);
  });

  it("never imports reminders, buffered speech, transfers, voice logs or secrets", async () => {
    const h = await load();
    await h.json();
    expect(h.rows(`SELECT * FROM beesk_reminder`)).toEqual([]);
    expect(h.rows(`SELECT * FROM beesk_buffer`)).toEqual([]);
    expect(h.rows(`SELECT * FROM beesk_route_target`)).toEqual([]);
    const everything = JSON.stringify(await h.snapshot());
    expect(everything).not.toContain(SYNTH.speech);
    expect(everything).not.toContain(SYNTH.secret);
    expect(everything).not.toContain(SYNTH.otherKv);
    expect(everything).not.toContain("provider-syn");
    const text = (await h.migrate()).stdout ?? "";
    expect(text).toContain("No secret was copied");
    expect(text).toContain("enter the bot token and the OpenAI key again");
  });

  it("leaves the old data dir exactly as it was and copies no database anywhere", async () => {
    const h = await load();
    const before = fingerprint(h.dir);
    const scratch = () => readdirSync(tmpdir()).filter((name) => name.startsWith("beesk-migrate-"));
    const leftovers = scratch().length;
    await h.json();
    await h.json();
    expect(fingerprint(h.dir)).toEqual(before);
    expect(scratch()).toHaveLength(leftovers);
  });

  it("reads databases that are not writable (it never writes to them)", async () => {
    const h = await load();
    const locked = ["plugins/bb-sidebar", "plugins/desk-control", "plugins"].map((name) => join(h.dir, name));
    const files = ["bb.db", "plugins/bb-sidebar/data.db", "plugins/desk-control/data.db"].map((name) =>
      join(h.dir, name),
    );
    for (const file of files) chmodSync(file, 0o444);
    for (const dir of [...locked, h.dir]) chmodSync(dir, 0o555);
    cleanups.unshift(() => {
      for (const dir of [h.dir, ...locked.reverse()]) chmodSync(dir, 0o755);
    });
    const report = await h.json();
    expect(report.changes).toBeGreaterThan(0);
  });

  it("accepts the plugins dir itself as the data dir", async () => {
    const h = await load();
    const result = await h.harness.behavior.runCli(["migrate", "--from-data-dir", join(h.dir, "plugins"), "--json"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout ?? "").changes).toBeGreaterThan(0);
  });

  it("reads rows that only exist in the old write-ahead log", async () => {
    const h = await load({ wal: true });
    expect(readdirSync(join(h.dir, "plugins/desk-control")).some((name) => name.endsWith("-wal"))).toBe(true);
    const report = await h.json();
    expect(line(report, "beesk_compaction")).toMatchObject({ read: 3, imported: 2 });
    expect(line(report, "thread_lifecycle")).toMatchObject({ read: 7, imported: 6 });
  });

  it("skips a plugin that has no data and still imports the rest", async () => {
    const h = await load({ without: ["desk-control", "task-colors", "handsfree-desk"] });
    const report = await h.json();
    expect(report.skipped).toEqual(
      expect.arrayContaining([expect.stringContaining("desk-control"), expect.stringContaining("task-colors")]),
    );
    expect(report.lines.some((entry) => entry.name === "beesk_task_group")).toBe(false);
    expect(line(report, "thread_lifecycle").imported).toBe(6);
    expect(await h.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({ thread: null });
  });

  it("with nothing to read it still exits 0, and a wrong path or a relative path is an error", async () => {
    const h = await load({ without: ["bb-sidebar", "desk-control", "task-colors", "handsfree-desk"] });
    const report = await h.json();
    expect(report.changes).toBe(0);
    expect(report.skipped).toHaveLength(3);
    const missing = await h.harness.behavior.runCli(["migrate", "--from-data-dir", join(h.dir, "nope")]);
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr).toContain("not a directory");
    const relative = await h.harness.behavior.runCli(["migrate", "--from-data-dir", "old-data"]);
    expect(relative.exitCode).not.toBe(0);
    expect(relative.stderr).toContain("absolute path");
    const noOption = await h.harness.behavior.runCli(["migrate"]);
    expect(noOption.exitCode).not.toBe(0);
  });

  it("replaces the auto-created Beesk dispatcher with the old one, but never one the user chose", async () => {
    const auto = await load();
    await auto.harness.behavior.callRpc("setDispatcher", { threadId: SYNTH.earlier[1] });
    await auto.bb.storage.kv.set("dispatcherAutoCreated", SYNTH.earlier[1]);
    const replaced = await auto.json();
    expect(await auto.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({ thread: SYNTH.dispatcher });
    expect(line(replaced, "beesk_dispatcher.thread_id")).toMatchObject({ imported: 1 });

    const chosen = await load();
    await chosen.harness.behavior.callRpc("setDispatcher", { threadId: SYNTH.earlier[1] });
    await chosen.bb.storage.kv.set("dispatcherAutoCreated", "thr_other");
    await chosen.json();
    expect(await chosen.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({
      thread: SYNTH.earlier[1],
    });
  });

  it("never overwrites what Beesk already has", async () => {
    const h = await load();
    // Beesk's own state: another dispatcher, its own settings and a row for a thread the old stack knows.
    await h.harness.behavior.callRpc("setDispatcher", { threadId: SYNTH.earlier[1] });
    await h.harness.behavior.callRpc("updateSidebarSettings", { workingShelf: false, childSortField: "created" });
    h.db.prepare(`INSERT INTO thread_lifecycle (thread_id, settled_at) VALUES (?, 77)`).run(SYNTH.children[0]);
    const report = await h.json();
    expect(h.rows(`SELECT settled_at FROM thread_lifecycle WHERE thread_id = '${SYNTH.children[0]}'`)).toEqual([
      { settled_at: 77 },
    ]);
    expect(line(report, "thread_lifecycle")).toMatchObject({ existing: 1, imported: 5 });
    expect(line(report, "sidebar_settings.settings_json")).toMatchObject({ existing: 1, imported: 0 });
    expect(line(report, "sidebar_settings.settings_json").note).toContain("kept");
    expect(await h.harness.behavior.callRpc("getSidebarSettings", {})).toMatchObject({ workingShelf: false });
    // The old dispatcher and everything that hangs on it stay out of a Beesk that follows another one.
    expect(await h.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({ thread: SYNTH.earlier[1] });
    expect(line(report, "beesk_dispatcher.thread_id").note).toContain("different dispatcher");
    expect(line(report, "beesk_task_group")).toMatchObject({ imported: 0 });
    expect(line(report, "beesk_lineage")).toMatchObject({ imported: 0 });
    expect(h.rows(`SELECT notice FROM beesk_route`)).toEqual([{ notice: "none" }]);
    // Task colours Beesk already gave a thread win; the rest are added.
    await h.bb.storage.kv.set(KV_ASSIGNMENTS, { [SYNTH.children[0]]: { color: "c8", assignedAt: "x" } });
    const again = await h.json();
    expect(line(again, "beesk.tasks.assignments (kv)")).toMatchObject({ existing: 1, imported: 3 });
    expect((await h.bb.storage.kv.get(KV_ASSIGNMENTS)) as Record<string, { color: string }>).toMatchObject({
      [SYNTH.children[0]]: { color: "c8" },
      [SYNTH.children[1]]: { color: "c2" },
    });
  });

  it("does not choose an archived thread as the dispatcher", async () => {
    const h = await load({ archived: [SYNTH.dispatcher, SYNTH.archived] });
    const report = await h.json();
    expect(line(report, "beesk_dispatcher.thread_id")).toMatchObject({ imported: 0, malformed: 1 });
    expect(line(report, "beesk_lineage")).toMatchObject({ imported: 0 });
    expect(await h.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({ thread: null });
  });

  it("drops the dispatcher when its thread no longer exists", async () => {
    const h = await load({ alive: SYNTH_THREADS.filter((id) => id !== SYNTH.dispatcher) });
    const report = await h.json();
    expect(line(report, "beesk_dispatcher.thread_id")).toMatchObject({ dropped: 1, imported: 0 });
    expect(await h.harness.behavior.callRpc("getDispatcherGroups", {})).toMatchObject({ thread: null });
  });

  it("takes a task-colors export from --task-colors, including the bare `list --json` map", async () => {
    const h = await load({ without: ["task-colors"] });
    const file = join(h.dir, "..", `colors-${Date.now()}.json`);
    writeFileSync(
      file,
      JSON.stringify({ [SYNTH.children[0]]: { color: "c4", assignedAt: "2026-02-01T00:00:00.000Z" } }),
    );
    cleanups.push(() => rmSync(file, { force: true }));
    const report = await h.json("--task-colors", file);
    expect(line(report, "beesk.tasks.assignments (kv)")).toMatchObject({ read: 1, imported: 1 });
    expect(await h.bb.storage.kv.get(KV_ASSIGNMENTS)).toEqual({
      [SYNTH.children[0]]: { color: "c4", assignedAt: "2026-02-01T00:00:00.000Z" },
    });
    const missing = await h.migrate("--task-colors", join(h.dir, "..", "missing-colors.json"));
    expect(missing.exitCode).not.toBe(0);
  });

  it("ignores malformed colours instead of failing", async () => {
    const h = await load();
    const old = new (await import("better-sqlite3")).default(join(h.dir, "bb.db"));
    const set = old.prepare(`UPDATE plugin_kv SET value = ? WHERE plugin_id = 'task-colors' AND key = ?`);
    set.run(JSON.stringify({ [SYNTH.children[0]]: { color: "red" }, [SYNTH.children[1]]: 4 }), "assignments");
    set.run(JSON.stringify({ [SYNTH.archived]: "c99" }), "archive");
    old.close();
    const report = await h.json();
    expect(line(report, "beesk.tasks.assignments (kv)")).toMatchObject({ read: 2, malformed: 2, imported: 0 });
    expect(line(report, "beesk.tasks.archive (kv)")).toMatchObject({ malformed: 1, imported: 0 });
  });

  it("reads task colours from bb.db and never touches another plugin's plugin_kv rows", async () => {
    const h = await load();
    const report = await h.json();
    expect(line(report, "beesk.tasks.assignments (kv)")).toMatchObject({ read: 5, imported: 4 });
    expect(line(report, "beesk.tasks.archive (kv)")).toMatchObject({ read: 3, imported: 2 });
    expect(report.skipped.join("\n")).not.toContain("task-colors");
    const stored = JSON.stringify(await h.snapshot());
    expect(stored).not.toContain(SYNTH.otherKv);
    // The decoys are keyed like task-colors but belong to other plugins: their colours must not appear.
    expect(JSON.stringify(await h.bb.storage.kv.get(KV_ARCHIVE))).not.toContain("c8");
    expect(await h.bb.storage.kv.get(KV_ASSIGNMENTS)).toMatchObject({ [SYNTH.children[0]]: { color: "c1" } });
  });

  it("accepts the plugins dir as the data dir when bb.db is one level up", async () => {
    const h = await load();
    const result = await h.harness.behavior.runCli(["migrate", "--from-data-dir", join(h.dir, "plugins"), "--json"]);
    const report = JSON.parse(result.stdout ?? "") as { lines: Array<{ name: string; imported: number }> };
    expect(report.lines.find((entry) => entry.name === "beesk.tasks.assignments (kv)")?.imported).toBe(4);
  });

  it("falls back to a kv.json export when there is no bb.db row, and bb.db wins when both exist", async () => {
    const h = await load({ colors: "kv-json" });
    const report = await h.json();
    expect(line(report, "beesk.tasks.assignments (kv)")).toMatchObject({ read: 5, imported: 4 });
    expect(report.skipped.join("\n")).not.toContain("task-colors");
  });

  it("--task-colors overrides bb.db", async () => {
    const h = await load();
    const file = join(h.dir, "..", `override-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify({ assignments: { [SYNTH.children[0]]: { color: "c7", assignedAt: "x" } } }));
    cleanups.push(() => rmSync(file, { force: true }));
    const report = await h.json("--task-colors", file);
    expect(line(report, "beesk.tasks.assignments (kv)")).toMatchObject({ read: 1, imported: 1 });
    expect(await h.bb.storage.kv.get(KV_ASSIGNMENTS)).toEqual({
      [SYNTH.children[0]]: { color: "c7", assignedAt: "x" },
    });
  });

  it("reports an unreadable colour value in bb.db and carries on", async () => {
    const h = await load();
    const old = new (await import("better-sqlite3")).default(join(h.dir, "bb.db"));
    old.prepare(`UPDATE plugin_kv SET value = '{not json' WHERE plugin_id = 'task-colors' AND key = 'archive'`).run();
    old.close();
    const report = await h.json();
    expect(report.skipped.join("\n")).toContain("not valid JSON");
    expect(line(report, "beesk.tasks.assignments (kv)").imported).toBe(4);
  });

  it("notes a source that fails its integrity check and still reads it", async () => {
    const h = await load();
    const file = join(h.dir, "plugins/desk-control/data.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE pad (a); CREATE INDEX pad_a ON pad (a)");
    for (let i = 0; i < 300; i++) old.prepare("INSERT INTO pad VALUES (?)").run(`${"x".repeat(20)}${i}`);
    old.exec(
      "PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'pad_a'; PRAGMA writable_schema = OFF",
    );
    old.close();
    const report = await h.json();
    expect(report.skipped.join("\n")).toContain("integrity check failed");
    expect(line(report, "beesk_compaction").imported).toBe(2);
  });

  it("fails clearly on a plugin database it cannot read, and notes an unreadable bb.db", async () => {
    const h = await load({ colors: "kv-json" });
    writeFileSync(join(h.dir, "bb.db"), "this is not a database");
    const report = await h.json();
    expect(report.skipped.join("\n")).toContain("bb.db could not be read");
    expect(line(report, "beesk.tasks.assignments (kv)").imported).toBe(4);

    writeFileSync(join(h.dir, "plugins/desk-control/data.db"), "this is not a database");
    const failed = await h.migrate();
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stderr).toContain("desk-control");
  });

  it("refuses a JSON export larger than 10 MB", async () => {
    const h = await load();
    const file = join(h.dir, "..", `big-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify({ pad: "x".repeat(11 * 1024 * 1024) }));
    cleanups.push(() => rmSync(file, { force: true }));
    const result = await h.migrate("--task-colors", file);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("limit");
  });

  it("leaves out a group for a thread that is not an active child, so a re-run still finds nothing", async () => {
    const h = await load();
    const old = new DatabaseSync(join(h.dir, "plugins/desk-control/data.db"));
    old.prepare("INSERT INTO desk_task_group VALUES (?, 'work')").run(SYNTH.earlier[1]);
    old.close();
    const first = await h.json();
    expect(line(first, "beesk_task_group")).toMatchObject({ read: 6, dropped: 2, imported: 4 });
    expect(line(first, "beesk_task_group").note).toContain("not an active child");
    expect((await h.json()).changes).toBe(0);
  });

  it("offers the old transfer notice to a Beesk that already follows the same dispatcher", async () => {
    const h = await load();
    await h.harness.behavior.callRpc("setDispatcher", { threadId: SYNTH.dispatcher });
    expect(h.rows("SELECT notice FROM beesk_route")).toEqual([{ notice: "none" }]);
    const first = await h.json();
    expect(line(first, "beesk_route.notice")).toMatchObject({ imported: 1 });
    expect(h.rows("SELECT notice FROM beesk_route")).toEqual([{ notice: "offered" }]);
    const second = await h.json();
    expect(second.changes).toBe(0);
    expect(line(second, "beesk_route.notice")).toMatchObject({ existing: 1, imported: 0 });
  });

  it("keeps a colour claimed while the import runs", async () => {
    const h = await load();
    const [report, claimed] = await Promise.all([
      h.json(),
      h.harness.behavior.callRpc("claimTaskColor", { threadId: "thr_claimed1" }),
    ]);
    expect(report.changes).toBeGreaterThan(0);
    expect(claimed).toMatchObject({ color: expect.stringMatching(/^c[1-8]$/) });
    const stored = (await h.bb.storage.kv.get(KV_ASSIGNMENTS)) as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual(expect.arrayContaining(["thr_claimed1", SYNTH.children[0]]));
  });
});
