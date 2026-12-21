import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

/**
 * A synthetic copy of the old stack's data dir: `<dir>/plugins/<id>/...` and `<dir>/bb.db`. No personal data: every id and
 * value is made up. Row counts are returned in `EXPECTED` so tests and CI can assert on them.
 *
 * Schemas are the final bb-sidebar 0.3.18 and desk-control 0.2.0 ones, written out by hand on purpose: the
 * old stack's tables must not follow Beesk's own migrations.
 */
export const SYNTH = {
  dispatcher: "thr_syn001",
  earlier: ["thr_syn002", "thr_syn003"],
  children: ["thr_syn010", "thr_syn011", "thr_syn012", "thr_syn013"],
  archived: "thr_syn020",
  /** Threads that bb no longer knows. */
  ghosts: ["thr_ghost1", "thr_ghost2"],
  secret: "SYNTH-SECRET-TOKEN-0000",
  speech: "SYNTH-SPOKEN-TEXT-0000",
  /** Sits in another plugin's `plugin_kv` row in bb.db; the importer must never read it. */
  otherKv: "SYNTH-OTHER-PLUGIN-KV-0000",
} as const;

export const SYNTH_SETTINGS = {
  snoozePresets: "1h, evening@18:00",
  autoSettleInactive: false,
  autoSettleOnMerge: false,
  autoArchiveSettled: true,
  autoArchiveAfterDays: 10,
  childSortField: "updated",
  workingShelf: true,
};

/** The threads a fake bb still has: everything but the ghosts. */
export const SYNTH_THREADS: readonly string[] = [SYNTH.dispatcher, ...SYNTH.earlier, ...SYNTH.children, SYNTH.archived];

/** Rows in the synthetic old tables, and how many of them survive (threads that exist, no bad rows). */
export const EXPECTED = {
  thread_lifecycle: { read: 7, dropped: 1, imported: 6 },
  inbox_order: { read: 4, dropped: 1, imported: 3 },
  auto_archive_state: { read: 3, dropped: 0, imported: 3 },
  auto_archive_rule: { read: 1, dropped: 0, imported: 1 },
  title_recovery_attempts: { read: 3, dropped: 1, imported: 2 },
  project_icon_uploads: { read: 1, dropped: 0, imported: 1 },
  project_colors: { read: 1, dropped: 0, imported: 1 },
  beesk_task_group: { read: 5, dropped: 1, imported: 4 },
  beesk_lineage: { read: 4, dropped: 1, imported: 2 },
  beesk_compaction: { read: 3, dropped: 1, imported: 2 },
  assignments: { read: 5, dropped: 1, imported: 4 },
  archive: { read: 3, dropped: 1, imported: 2 },
} as const;

function open(dir: string, plugin: string, wal: boolean): Database.Database {
  const folder = join(dir, "plugins", plugin);
  mkdirSync(folder, { recursive: true });
  const db = new Database(join(folder, "data.db"));
  if (wal) db.pragma("journal_mode = WAL");
  return db;
}

export interface FixtureOptions {
  /** Leave the databases open in WAL mode with their newest rows only in the `-wal` file. Call `close()` after. */
  wal?: boolean;
  /** Skip a plugin to model one that was never installed. */
  without?: ReadonlyArray<"bb-sidebar" | "desk-control" | "task-colors" | "handsfree-desk">;
  /**
   * Where the task colours are: `bb-db` (default) puts them in `<dir>/bb.db` `plugin_kv`, as bb stores them;
   * `kv-json` writes the manual-export fallback `plugins/task-colors/kv.json` instead.
   */
  colors?: "bb-db" | "kv-json";
}

export function makeFixture(dir: string, options: FixtureOptions = {}) {
  const open_: Database.Database[] = [];
  const skip = new Set(options.without ?? []);
  const wal = options.wal === true;

  if (!skip.has("bb-sidebar")) {
    const db = open(dir, "bb-sidebar", wal);
    open_.push(db);
    db.exec(`
      CREATE TABLE _bb_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER, statement_hash TEXT);
      CREATE TABLE thread_lifecycle (thread_id TEXT PRIMARY KEY, settled_at INTEGER, snoozed_until INTEGER, snoozed_at INTEGER,
        settled_override TEXT, parked_at INTEGER);
      CREATE TABLE inbox_order (thread_id TEXT PRIMARY KEY, sort_index INTEGER NOT NULL);
      CREATE TABLE auto_archive_state (thread_id TEXT PRIMARY KEY, settled_at INTEGER NOT NULL, clock_start INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER, archived_at INTEGER);
      CREATE TABLE auto_archive_rule (id INTEGER PRIMARY KEY CHECK (id = 1), enabled_at INTEGER NOT NULL);
      CREATE TABLE sidebar_settings (id INTEGER PRIMARY KEY CHECK (id = 1), snooze_presets TEXT NOT NULL,
        inactive_threads_enabled INTEGER NOT NULL, inactive_after_hours INTEGER NOT NULL, auto_settle_inactive INTEGER NOT NULL,
        auto_settle_after_days INTEGER NOT NULL, auto_settle_on_merge INTEGER NOT NULL, settings_json TEXT);
      CREATE TABLE project_icons (project_id TEXT PRIMARY KEY, path TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE project_icon_uploads (project_id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime_type TEXT NOT NULL,
        content_base64 TEXT NOT NULL, size_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE project_colors (project_id TEXT PRIMARY KEY, color TEXT NOT NULL);
      CREATE TABLE title_recovery_attempts (thread_id TEXT PRIMARY KEY);
      CREATE TABLE lifecycle_backfills (name TEXT PRIMARY KEY);
      CREATE TABLE install_defaults (name TEXT PRIMARY KEY);
    `);
    const [d, e1, e2, c0, c1, c2, c3, a] = [SYNTH.dispatcher, ...SYNTH.earlier, ...SYNTH.children, SYNTH.archived];
    const lifecycle = db.prepare(`INSERT INTO thread_lifecycle VALUES (?, ?, ?, ?, ?, ?)`);
    lifecycle.run(c0, 1000, null, null, "settled", null);
    lifecycle.run(c1, null, 9000, 8000, null, null);
    lifecycle.run(c2, null, null, null, null, 7000);
    lifecycle.run(c3, 1100, null, null, "active", null);
    lifecycle.run(a, 1200, null, null, "settled", null);
    lifecycle.run(e1, null, null, null, "unexpected", null);
    lifecycle.run(SYNTH.ghosts[0], 1300, null, null, "settled", null);
    const order = db.prepare(`INSERT INTO inbox_order VALUES (?, ?)`);
    [d, c0, c1].forEach((id, index) => order.run(id, index));
    order.run(SYNTH.ghosts[0], 3);
    const archive = db.prepare(`INSERT INTO auto_archive_state VALUES (?, ?, ?, ?, ?, ?)`);
    archive.run(a, 1200, 1200, 1, null, 5000);
    archive.run(c0, 1000, 1000, 0, null, null);
    archive.run(c3, 1100, 1100, 2, 6000, null);
    db.prepare(`INSERT INTO auto_archive_rule VALUES (1, 4000)`).run();
    // The legacy columns say "on"; only settings_json is authoritative and only it is imported.
    db.prepare(`INSERT INTO sidebar_settings VALUES (1, 'legacy', 1, 6, 1, 3, 1, ?)`).run(
      JSON.stringify(SYNTH_SETTINGS),
    );
    db.prepare(
      `INSERT INTO project_icon_uploads VALUES ('proj_syn1', 'icon.svg', 'image/svg+xml', 'PHN2Zy8+', 6, 2000)`,
    ).run();
    db.prepare(`INSERT INTO project_colors VALUES ('proj_syn1', 'blue')`).run();
    db.prepare(`INSERT INTO title_recovery_attempts VALUES (?)`).run(c0);
    db.prepare(`INSERT INTO title_recovery_attempts VALUES (?)`).run(SYNTH.ghosts[1]);
    db.prepare(`INSERT INTO lifecycle_backfills VALUES ('settled-child-rows-v2')`).run();
    db.prepare(`INSERT INTO install_defaults VALUES ('auto-settle')`).run();
    db.prepare(`INSERT INTO title_recovery_attempts VALUES (?)`).run(e2);
  }

  if (!skip.has("desk-control")) {
    const db = open(dir, "desk-control", wal);
    open_.push(db);
    db.exec(`
      CREATE TABLE reminders (id TEXT PRIMARY KEY, thread TEXT UNIQUE, kind TEXT, created INTEGER, due INTEGER);
      CREATE TABLE compactions (thread TEXT PRIMARY KEY, at INTEGER);
      CREATE TABLE desk_route (id INTEGER PRIMARY KEY CHECK (id = 1), thread TEXT, notice TEXT, phase TEXT, ticket TEXT,
        candidate TEXT, sourceSeq INTEGER, started INTEGER);
      CREATE TABLE desk_target (ticket TEXT PRIMARY KEY, provider TEXT, model TEXT);
      CREATE TABLE desk_lineage (thread TEXT PRIMARY KEY);
      CREATE TABLE desk_task_group (thread TEXT PRIMARY KEY, category TEXT);
      CREATE TABLE desk_buffer (id INTEGER PRIMARY KEY, text TEXT, sending INTEGER);
    `);
    db.prepare(`INSERT INTO desk_route VALUES (1, ?, 'offered', 'moving', 'ticket-syn', ?, 4, 123)`).run(
      SYNTH.dispatcher,
      SYNTH.earlier[0],
    );
    db.prepare(`INSERT INTO desk_target VALUES ('ticket-syn', 'provider-syn', 'model-syn')`).run();
    const lineage = db.prepare(`INSERT INTO desk_lineage VALUES (?)`);
    [SYNTH.dispatcher, ...SYNTH.earlier, SYNTH.ghosts[0]].forEach((id) => lineage.run(id));
    const group = db.prepare(`INSERT INTO desk_task_group VALUES (?, ?)`);
    SYNTH.children.forEach((id, index) => group.run(id, index % 2 ? "personal" : "work"));
    group.run(SYNTH.ghosts[0], "work");
    const compaction = db.prepare(`INSERT INTO compactions VALUES (?, ?)`);
    compaction.run(SYNTH.children[0], 500);
    compaction.run(SYNTH.children[1], 600);
    compaction.run(SYNTH.ghosts[1], 700);
    const reminder = db.prepare(`INSERT INTO reminders VALUES (?, ?, 'finished', 1, 2)`);
    reminder.run("rem-1", SYNTH.children[0]);
    reminder.run("rem-2", SYNTH.children[1]);
    db.prepare(`INSERT INTO desk_buffer VALUES (1, ?, 0)`).run(SYNTH.speech);
  }

  if (!skip.has("handsfree-desk")) {
    const db = open(dir, "handsfree-desk", wal);
    open_.push(db);
    db.exec(
      `CREATE TABLE usage_events (id INTEGER PRIMARY KEY, payload TEXT); CREATE TABLE session_events (id INTEGER PRIMARY KEY, payload TEXT)`,
    );
    db.prepare(`INSERT INTO usage_events VALUES (1, ?)`).run(SYNTH.speech);
    db.prepare(`INSERT INTO session_events VALUES (1, ?)`).run(SYNTH.speech);
    const secrets = join(dir, "plugins", "handsfree-desk", "secrets");
    mkdirSync(secrets, { recursive: true });
    writeFileSync(join(secrets, "openaiApiKey"), SYNTH.secret);
  }
  // bb's own database: every plugin's key-value rows live in one table. Rows of other plugins are decoys.
  const bb = new Database(join(dir, "bb.db"));
  open_.push(bb);
  bb.exec(`CREATE TABLE plugin_kv (plugin_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    updated_at INTEGER NOT NULL, PRIMARY KEY (plugin_id, key))`);
  const kv = bb.prepare(`INSERT INTO plugin_kv VALUES (?, ?, ?, 1)`);
  kv.run("other-plugin", "assignments", JSON.stringify({ [SYNTH.children[0]]: { color: "c8", note: SYNTH.otherKv } }));
  kv.run("other-plugin", "state", JSON.stringify({ token: SYNTH.otherKv }));
  kv.run("task-colors-lookalike", "archive", JSON.stringify({ [SYNTH.children[1]]: "c8", note: SYNTH.otherKv }));

  if (!skip.has("task-colors")) {
    const assignment = (color: string, day: number) => ({
      color,
      assignedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    });
    const colors = {
      assignments: {
        [SYNTH.children[0]]: assignment("c1", 1),
        [SYNTH.children[1]]: assignment("c2", 2),
        [SYNTH.children[2]]: assignment("c1", 3),
        [SYNTH.children[3]]: assignment("c3", 4),
        [SYNTH.ghosts[0]]: assignment("c4", 5),
      },
      archive: { [SYNTH.archived]: "c5", [SYNTH.earlier[0]]: "c6", [SYNTH.ghosts[1]]: "c7" },
    };
    if (options.colors === "kv-json") {
      const folder = join(dir, "plugins", "task-colors");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "kv.json"), JSON.stringify(colors));
    } else {
      kv.run("task-colors", "assignments", JSON.stringify(colors.assignments));
      kv.run("task-colors", "archive", JSON.stringify(colors.archive));
    }
  }

  return {
    dir,
    /** Close the open databases (WAL mode: this checkpoints the log). */
    close() {
      for (const db of open_.splice(0)) db.close();
    },
  };
}
