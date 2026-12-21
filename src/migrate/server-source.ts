import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type * as SqliteModule from "node:sqlite";
import type { DatabaseSync } from "node:sqlite";
import type { SourcePack } from "./engine";
import type { Row, SourcePlugin, SqlValue } from "./spec";
import { TABLES } from "./spec";

export class SourceError extends Error {}

type Sqlite = typeof SqliteModule;

/** The biggest JSON file the importer will read (a task-colors export or kv.json). */
const MAX_JSON_BYTES = 10 * 1024 * 1024;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

const asValue = (value: unknown): SqlValue =>
  typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? value : null;

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `node:sqlite` is loaded only when a migration runs, so the plugin itself loads on a runtime that lacks it. */
async function loadSqlite(): Promise<Sqlite> {
  try {
    return await import("node:sqlite");
  } catch {
    throw new SourceError("bb beesk migrate needs a newer Node runtime: node:sqlite is not available here");
  }
}

/** `<dir>/plugins/<id>` (a bb data dir) or `<dir>/<id>` (the plugins dir itself). */
function pluginDir(dataDir: string, id: string): string | null {
  for (const candidate of [join(dataDir, "plugins", id), join(dataDir, id)]) {
    try {
      if (statSync(candidate).isDirectory()) return candidate;
    } catch {
      // not there
    }
  }
  return null;
}

/**
 * Open an old database in place, read-only, and read it in one transaction so every table comes from the same
 * snapshot. The old stack may be running (its WAL is live), so the file is neither copied nor opened for
 * writing; a read-only WAL reader may create the `-shm` index file next to the database, nothing else.
 * A failed `PRAGMA quick_check` is reported in `notes`; the read goes on.
 */
function withDatabase<T>(
  sqlite: Sqlite,
  file: string,
  label: string,
  notes: string[],
  read: (db: DatabaseSync) => T,
): T {
  let db: DatabaseSync;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
  } catch (error) {
    throw new SourceError(`Cannot open ${label} read-only (${file}): ${reason(error)}`);
  }
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("BEGIN");
    try {
      const checked = db.prepare("PRAGMA quick_check(1)").all() as Array<Record<string, unknown>>;
      const verdict = String(Object.values(checked[0] ?? {})[0] ?? "no result");
      if (verdict !== "ok") notes.push(`${label}: integrity check failed (${verdict}); rows are read as found`);
      return read(db);
    } finally {
      try {
        db.exec("ROLLBACK");
      } catch {
        // nothing open to end
      }
    }
  } finally {
    db.close();
  }
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function readTable(db: DatabaseSync, from: string, columns: Readonly<Record<string, string>>): Row[] | undefined {
  const have = tableColumns(db, from);
  if (have.size === 0) return undefined;
  const wanted = [...new Set(Object.values(columns))].filter((column) => have.has(column));
  if (wanted.length === 0) return undefined;
  const rows = db.prepare(`SELECT ${wanted.map(quote).join(", ")} FROM ${quote(from)}`).all() as Array<
    Record<string, unknown>
  >;
  return rows.map((row) =>
    Object.fromEntries(Object.entries(columns).map(([target, old]) => [target, asValue(row[old])])),
  );
}

function readJson(file: string): unknown {
  try {
    const { size } = statSync(file);
    if (size > MAX_JSON_BYTES) throw new Error(`file is ${size} bytes, more than the ${MAX_JSON_BYTES} limit`);
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new SourceError(`Cannot read ${file}: ${reason(error)}`);
  }
}

/** A `kv.json` export, `{ assignments, archive }`, or the bare map `bb task-colors list --json` prints. */
function parseColors(raw: unknown): { assignments: unknown; archive: unknown } {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if ("assignments" in record || "archive" in record) {
      return { assignments: record.assignments ?? {}, archive: record.archive ?? {} };
    }
    return { assignments: record, archive: {} };
  }
  throw new SourceError("The task-colors export is not a JSON object");
}

/** The bb database next to the plugins dir: `<data dir>/bb.db`, or one level up when given the plugins dir itself. */
function findBbDb(dataDir: string): string | null {
  const candidates = [join(dataDir, "bb.db")];
  if (basename(dataDir) === "plugins") candidates.push(join(dirname(dataDir), "bb.db"));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** A stored kv value is JSON text; one that is unreadable is reported and treated as absent. */
function parseKv(value: unknown, key: string, skipped: string[]): unknown {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? (JSON.parse(parsed) as unknown) : parsed;
  } catch {
    skipped.push(`task-colors: the "${key}" value in bb.db is not valid JSON, ignored`);
    return undefined;
  }
}

/**
 * task-colors keeps its state in bb's key-value store (`plugin_kv` in bb.db). Only that plugin's two keys are
 * selected; no other plugin's rows are read. Returns `null` when there is nothing to import.
 */
function readColorsFromBbDb(
  sqlite: Sqlite,
  file: string,
  skipped: string[],
): { assignments: unknown; archive: unknown } | null {
  return withDatabase(sqlite, file, "bb.db", skipped, (db) => {
    const has = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugin_kv'`).get();
    if (!has) return null;
    const rows = db
      .prepare(`SELECT key, value FROM plugin_kv WHERE plugin_id = 'task-colors' AND key IN ('assignments', 'archive')`)
      .all() as Array<{ key: string; value: unknown }>;
    if (rows.length === 0) return null;
    const byKey = new Map(rows.map((row) => [row.key, parseKv(row.value, row.key, skipped)]));
    return { assignments: byKey.get("assignments") ?? {}, archive: byKey.get("archive") ?? {} };
  });
}

interface SourceOptions {
  dataDir: string;
  /** An explicit task-colors export; it wins over bb.db and over `<plugin dir>/kv.json`. */
  taskColorsFile?: string;
}

/**
 * Where the task colours come from, first match wins: `--task-colors <file>` (an explicit override), then the
 * old stack's `plugin_kv` rows in bb.db, then a `<plugins>/task-colors/kv.json` export. A bb.db that cannot be
 * read is a note, not an error, so the export can still be used.
 */
function readColors(
  sqlite: Sqlite,
  options: SourceOptions,
  skipped: string[],
): { assignments: unknown; archive: unknown } | null {
  if (options.taskColorsFile) {
    if (!existsSync(options.taskColorsFile)) throw new SourceError(`${options.taskColorsFile} does not exist`);
    return parseColors(readJson(options.taskColorsFile));
  }
  const bbDb = findBbDb(options.dataDir);
  if (bbDb) {
    try {
      const colors = readColorsFromBbDb(sqlite, bbDb, skipped);
      if (colors) return colors;
    } catch (error) {
      skipped.push(`task-colors: bb.db could not be read (${reason(error)})`);
    }
  }
  const dir = pluginDir(options.dataDir, "task-colors");
  const exported = dir ? join(dir, "kv.json") : null;
  if (exported && existsSync(exported)) return parseColors(readJson(exported));
  skipped.push(
    bbDb
      ? "task-colors: no task-colors rows in bb.db and no kv.json export, skipped"
      : "task-colors: no bb.db and no kv.json export found, skipped (see docs/MIGRATION.md)",
  );
  return null;
}

/**
 * Read the old stack's state, read-only and in place, into plain data. A plugin with no data is skipped with a
 * note. The old databases are only ever opened with SQLite's read-only flag.
 */
export async function readSources(options: SourceOptions): Promise<SourcePack> {
  if (!isAbsolute(options.dataDir)) throw new SourceError(`Use an absolute path: ${options.dataDir}`);
  if (options.taskColorsFile !== undefined && !isAbsolute(options.taskColorsFile)) {
    throw new SourceError(`Use an absolute path: ${options.taskColorsFile}`);
  }
  const resolved: SourceOptions = {
    dataDir: resolve(options.dataDir),
    taskColorsFile: options.taskColorsFile === undefined ? undefined : resolve(options.taskColorsFile),
  };

  let isDirectory = false;
  try {
    isDirectory = statSync(resolved.dataDir).isDirectory();
  } catch {
    // reported below
  }
  if (!isDirectory) throw new SourceError(`${resolved.dataDir} is not a directory`);

  const sqlite = await loadSqlite();
  const pack: SourcePack = { tables: {}, settingsJson: undefined, route: undefined, colors: null, skipped: [] };

  const databases: Array<{ plugin: SourcePlugin; read: (db: DatabaseSync) => void }> = [
    {
      plugin: "bb-sidebar",
      read: (db) => {
        const settings = db.prepare(`SELECT name FROM sqlite_master WHERE name = 'sidebar_settings'`).get();
        if (settings) {
          const columns = tableColumns(db, "sidebar_settings");
          const row = columns.has("settings_json")
            ? (db.prepare(`SELECT settings_json FROM sidebar_settings WHERE id = 1`).get() as
                | { settings_json: unknown }
                | undefined)
            : undefined;
          pack.settingsJson = row === undefined ? undefined : (asValue(row.settings_json) as string | null);
          if (row === undefined) pack.skipped.push("bb-sidebar: sidebar_settings has no settings_json row");
        }
      },
    },
    {
      plugin: "desk-control",
      read: (db) => {
        const have = tableColumns(db, "desk_route");
        if (have.has("thread")) {
          const row = db
            .prepare(`SELECT thread, ${have.has("notice") ? "notice" : "NULL AS notice"} FROM desk_route WHERE id = 1`)
            .get() as { thread: unknown; notice: unknown } | undefined;
          pack.route = row
            ? { thread: asValue(row.thread) as string | null, notice: asValue(row.notice) as string | null }
            : null;
        }
      },
    },
  ];

  for (const { plugin, read } of databases) {
    const dir = pluginDir(resolved.dataDir, plugin);
    const file = dir ? join(dir, "data.db") : null;
    if (!file || !existsSync(file)) {
      pack.skipped.push(`${plugin}: no data.db found, skipped`);
      continue;
    }
    try {
      withDatabase(sqlite, file, `${plugin} database`, pack.skipped, (db) => {
        read(db);
        for (const spec of TABLES.filter((table) => table.plugin === plugin)) {
          const rows = readTable(db, spec.from, spec.columns);
          if (rows === undefined) pack.skipped.push(`${plugin}: table ${spec.from} not found, skipped`);
          else pack.tables[spec.to] = rows;
        }
      });
    } catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(`Cannot read the ${plugin} database: ${reason(error)}`);
    }
  }

  pack.colors = readColors(sqlite, resolved, pack.skipped);
  return pack;
}
