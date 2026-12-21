import { AUTO_CREATED_KEY } from "../dispatcher/groups";
import { KV_ARCHIVE_LIMIT, KV_ASSIGNMENT_LIMIT, type Row, type SqlValue, TABLES, type TableSpec } from "./spec";

/** Everything read from the old stack, as plain data. Nothing here is a handle on an old database. */
export interface SourcePack {
  /** Rows by Beesk table name. A table the old plugin does not have is absent. */
  tables: Record<string, Row[]>;
  /** `undefined`: no sidebar_settings table; `null`: the row exists but stores no settings_json. */
  settingsJson: string | null | undefined;
  /** desk-control's dispatcher route; `undefined` when the table is missing. */
  route: { thread: string | null; notice: string | null } | null | undefined;
  /** task-colors kv, as found; `null` when none was found. */
  colors: { assignments: unknown; archive: unknown } | null;
  /** Plugins with no data and tables that were not there, each as one sentence. */
  skipped: string[];
}

/** Beesk's side. Reads are synchronous; `atomically` runs its callback in one SQLite transaction. Writes return the real change count. */
export interface Target {
  keys(spec: TableSpec): Set<string>;
  insert(spec: TableSpec, rows: Row[]): number;
  settingsJson(): string | null;
  setSettingsJson(json: string): number;
  dispatcherThread(): string | null;
  routeNotice(): string | null;
  setRouteNotice(notice: string): number;
  kvGet(key: string): Promise<unknown>;
  atomically(work: () => void): void;
}

type ColorKv = { assignments: unknown; archive: unknown };

export interface ImportPorts {
  target: Target;
  /** Which of `ids` still exist in bb (archived ones do), whether each is archived, and its parent thread. */
  threads(ids: readonly string[]): Promise<Map<string, { archived: boolean; parent: string | null }>>;
  /**
   * Make `threadId` the dispatcher through Beesk's own store, so its in-memory copy and the UI follow. `dependents`
   * writes what choosing a dispatcher resets (its lineage, the route notice); it runs right after the choice,
   * before the dispatcher module reacts to the change.
   */
  applyDispatcher(threadId: string, dependents: () => void): Promise<void>;
  /** Read-merge-write the task colour kv inside the task store's own queue. */
  updateColors(update: (current: ColorKv) => { assignments?: unknown; archive?: unknown }): Promise<void>;
  kv: { assignments: string; archive: string };
}

export interface ReportLine {
  name: string;
  from: string;
  read: number;
  /** Rows whose thread no longer exists. */
  dropped: number;
  /** Rows with a missing required value. */
  malformed: number;
  /** Rows Beesk already has; they are left as they are. */
  existing: number;
  /** Rows written (a dry run: rows that would be written). */
  imported: number;
  note?: string;
}

export interface Report {
  dryRun: boolean;
  lines: ReportLine[];
  skipped: string[];
  droppedThreads: number;
  /** Writes made, or in a dry run the writes a real run would make. 0 = nothing to do. */
  changes: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const COLORS: ReadonlySet<unknown> = new Set(["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"]);

const blank = (name: string, from: string, read = 0): ReportLine => ({
  name,
  from,
  read,
  dropped: 0,
  malformed: 0,
  existing: 0,
  imported: 0,
});

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

function threadIds(pack: SourcePack): Set<string> {
  const ids = new Set<string>();
  for (const spec of TABLES) {
    if (!spec.thread) continue;
    for (const row of pack.tables[spec.to] ?? []) {
      const id = text(row[spec.thread]);
      if (id) ids.add(id);
    }
  }
  const routeThread = text(pack.route?.thread);
  if (routeThread) ids.add(routeThread);
  for (const map of [pack.colors?.assignments, pack.colors?.archive]) {
    if (isRecord(map)) for (const id of Object.keys(map)) ids.add(id);
  }
  return ids;
}

/** Settings are imported only into a Beesk that has none of its own. */
function planSettings(settingsJson: string | null, target: Target): { line: ReportLine; write?: string } {
  const line = blank("sidebar_settings.settings_json", "bb-sidebar sidebar_settings", 1);
  if (settingsJson === null) {
    line.malformed = 1;
    line.note = "the old row has no settings_json; the legacy columns are never imported";
    return { line };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(settingsJson);
  } catch {
    parsed = null;
  }
  if (!isRecord(parsed)) {
    line.malformed = 1;
    line.note = "settings_json is not a JSON object; Beesk keeps its defaults";
    return { line };
  }
  const json = JSON.stringify(parsed);
  const current = target.settingsJson();
  if (current === null) {
    line.imported = 1;
    return { line, write: json };
  }
  line.existing = 1;
  try {
    if (JSON.stringify(JSON.parse(current)) !== json) line.note = "Beesk already has its own settings; kept";
  } catch {
    line.note = "Beesk already has its own settings; kept";
  }
  return { line };
}

interface ColorMerge {
  lines: ReportLine[];
  assignments?: Record<string, unknown>;
  archive?: Record<string, unknown>;
}

/** Merge the old colours into what Beesk has. Beesk's own entries win. Pure: the caller decides when to write. */
function mergeColors(current: ColorKv, colors: ColorKv, alive: ReadonlySet<string>): ColorMerge {
  const assignmentsLine = blank("beesk.tasks.assignments (kv)", "task-colors assignments");
  const archiveLine = blank("beesk.tasks.archive (kv)", "task-colors archive");
  const plan: ColorMerge = { lines: [assignmentsLine, archiveLine] };

  const merged: Record<string, unknown> = isRecord(current.assignments) ? { ...current.assignments } : {};
  let capped = 0;
  const sourceAssignments = isRecord(colors.assignments) ? colors.assignments : {};
  assignmentsLine.read = Object.keys(sourceAssignments).length;
  for (const [id, entry] of Object.entries(sourceAssignments).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isRecord(entry) || !COLORS.has(entry.color)) {
      assignmentsLine.malformed++;
    } else if (!alive.has(id)) {
      assignmentsLine.dropped++;
    } else if (id in merged) {
      assignmentsLine.existing++;
    } else if (Object.keys(merged).length >= KV_ASSIGNMENT_LIMIT) {
      capped++;
    } else {
      merged[id] = { color: entry.color, assignedAt: typeof entry.assignedAt === "string" ? entry.assignedAt : "" };
      assignmentsLine.imported++;
    }
  }
  if (capped > 0) assignmentsLine.note = `${capped} left out: Beesk keeps at most ${KV_ASSIGNMENT_LIMIT} colours`;
  if (assignmentsLine.imported > 0) plan.assignments = merged;

  const mergedArchive: Record<string, unknown> = isRecord(current.archive) ? { ...current.archive } : {};
  let archiveCapped = 0;
  const sourceArchive = isRecord(colors.archive) ? colors.archive : {};
  archiveLine.read = Object.keys(sourceArchive).length;
  for (const [id, color] of Object.entries(sourceArchive).sort(([a], [b]) => a.localeCompare(b))) {
    if (!COLORS.has(color)) {
      archiveLine.malformed++;
    } else if (!alive.has(id)) {
      archiveLine.dropped++;
    } else if (id in mergedArchive) {
      archiveLine.existing++;
    } else if (Object.keys(mergedArchive).length >= KV_ARCHIVE_LIMIT) {
      archiveCapped++;
    } else {
      mergedArchive[id] = color;
      archiveLine.imported++;
    }
  }
  if (archiveCapped > 0) archiveLine.note = `${archiveCapped} left out: Beesk keeps at most ${KV_ARCHIVE_LIMIT}`;
  if (archiveLine.imported > 0) plan.archive = mergedArchive;
  return plan;
}

/**
 * Plan the whole import and, unless `dryRun`, carry it out. Rows Beesk already has are never overwritten,
 * so a second run finds nothing to do. Rows for threads bb no longer knows are dropped and counted.
 */
export async function runImport(pack: SourcePack, ports: ImportPorts, dryRun: boolean): Promise<Report> {
  const { target } = ports;
  const report: Report = { dryRun, lines: [], skipped: [...pack.skipped], droppedThreads: 0, changes: 0 };

  const known = await ports.threads([...threadIds(pack)]);
  const alive: ReadonlySet<string> = new Set(known.keys());

  // 1. Which dispatcher the old stack had and whether Beesk will follow it. Nothing is written yet.
  const route = pack.route;
  const dispatcherLine = blank("beesk_dispatcher.thread_id", "desk-control desk_route", route ? 1 : 0);
  const sourceThread = text(route?.thread);
  let sourceDispatcher: string | null = null;
  let dispatcherSet = false;
  if (route === undefined) {
    dispatcherLine.read = 0;
  } else if (route === null || sourceThread === null) {
    dispatcherLine.note = "the old stack had no dispatcher chosen";
  } else if (!alive.has(sourceThread)) {
    dispatcherLine.dropped = 1;
    dispatcherLine.note = "the old dispatcher thread no longer exists";
  } else {
    sourceDispatcher = sourceThread;
  }
  let finalDispatcher = target.dispatcherThread();
  // The "Beesk" thread Beesk made for a clean install is a placeholder: the old dispatcher replaces it.
  // A dispatcher the user chose is never replaced.
  const autoCreated = finalDispatcher !== null && (await target.kvGet(AUTO_CREATED_KEY)) === finalDispatcher;
  if (sourceDispatcher !== null) {
    if (finalDispatcher === sourceDispatcher) {
      dispatcherLine.existing = 1;
    } else if (finalDispatcher !== null && !autoCreated) {
      dispatcherLine.existing = 1;
      dispatcherLine.note = "Beesk already has a different dispatcher; the old route and lineage are not imported";
    } else if (known.get(sourceDispatcher)?.archived) {
      dispatcherLine.malformed = 1;
      dispatcherLine.note = "the old dispatcher thread is archived; choose a dispatcher in Beesk";
    } else {
      dispatcherLine.imported = 1;
      dispatcherSet = true;
      finalDispatcher = sourceDispatcher;
    }
  }
  if (route !== undefined) report.lines.push(dispatcherLine);
  const matching = sourceDispatcher !== null && finalDispatcher === sourceDispatcher;

  // 2. Tables. A gate keeps desk-control state out of a Beesk that does not follow the old dispatcher.
  const writes: Array<{ spec: TableSpec; rows: Row[]; line: ReportLine }> = [];
  for (const spec of TABLES) {
    const rows = pack.tables[spec.to];
    if (rows === undefined) continue;
    const line = blank(spec.to, `${spec.plugin} ${spec.from}`, rows.length);
    report.lines.push(line);
    if (spec.gate && !matching) {
      line.note =
        sourceDispatcher === null
          ? "not imported: the old stack has no dispatcher thread that still exists"
          : finalDispatcher !== null
            ? "not imported: Beesk follows a different dispatcher"
            : "not imported: the old dispatcher was not chosen";
      continue;
    }
    const have = target.keys(spec);
    // A real run has already let Beesk write this row; a dry run must plan the same result.
    if (spec.implied && dispatcherSet && finalDispatcher !== null) have.add(finalDispatcher);
    const seen = new Set<string>();
    const fresh: Row[] = [];
    let notChildren = 0;
    for (const original of rows) {
      const row = spec.clean ? spec.clean(original) : original;
      if (spec.required.some((column) => row[column] === null || row[column] === undefined)) {
        line.malformed++;
        continue;
      }
      if (spec.thread && !alive.has(String(row[spec.thread]))) {
        line.dropped++;
        continue;
      }
      if (spec.child) {
        // Beesk prunes a group whose thread is not an active child of the dispatcher; importing it would
        // only be undone (and redone by the next run).
        const info = known.get(String(row[spec.thread ?? spec.key]));
        if (info?.archived !== false || info.parent !== finalDispatcher) {
          line.dropped++;
          notChildren++;
          continue;
        }
      }
      const key = String(row[spec.key]);
      if (have.has(key) || seen.has(key)) {
        line.existing++;
        continue;
      }
      seen.add(key);
      fresh.push(row);
    }
    if (notChildren > 0) {
      line.note = `${notChildren} left out: not an active child of the dispatcher, Beesk would remove the group`;
    }
    line.imported = fresh.length;
    if (fresh.length > 0) writes.push({ spec, rows: fresh, line });
  }

  // 3. Sidebar settings.
  const settings = pack.settingsJson === undefined ? null : planSettings(pack.settingsJson, target);
  if (settings) report.lines.push(settings.line);

  // 4. The route's pending notice: when Beesk follows the old dispatcher and has no notice up yet.
  const notice = text(route?.notice);
  const noticeValues: readonly SqlValue[] = ["offered", "later"];
  let noticeWrite: string | null = null;
  let noticeLine: ReportLine | null = null;
  if (matching && notice !== null && noticeValues.includes(notice)) {
    noticeLine = blank("beesk_route.notice", "desk-control desk_route", 1);
    if (dispatcherSet || target.routeNotice() === "none") {
      noticeLine.imported = 1;
      noticeWrite = notice;
    } else {
      noticeLine.existing = 1;
    }
    report.lines.push(noticeLine);
  }

  // 5. Task colours.
  let colorLines: ReportLine[] = [];
  if (pack.colors) {
    const current: ColorKv = {
      assignments: await target.kvGet(ports.kv.assignments),
      archive: await target.kvGet(ports.kv.archive),
    };
    colorLines = mergeColors(current, pack.colors, alive).lines;
    report.lines.push(...colorLines);
  }

  if (!dryRun) {
    // Everything but the dispatcher first, so choosing the dispatcher (which prunes groups) sees the full state.
    const fresh = (entry: { spec: TableSpec }) => !(entry.spec.implied && dispatcherSet);
    target.atomically(() => {
      for (const entry of writes.filter(fresh)) {
        const real = target.insert(entry.spec, entry.rows);
        entry.line.existing += entry.line.imported - real;
        entry.line.imported = real;
      }
      if (settings?.write !== undefined) {
        settings.line.imported = target.setSettingsJson(settings.write);
        settings.line.existing = 1 - settings.line.imported;
      }
      if (noticeWrite !== null && !dispatcherSet && noticeLine) {
        noticeLine.imported = target.setRouteNotice(noticeWrite);
        noticeLine.existing = 1 - noticeLine.imported;
      }
    });

    if (pack.colors) {
      const source = pack.colors;
      await ports.updateColors((now) => {
        const merged = mergeColors(now, source, alive);
        // The merge ran on what the queue read just now: its counts are the real ones.
        colorLines.splice(0, colorLines.length, ...merged.lines);
        return { assignments: merged.assignments, archive: merged.archive };
      });
      report.lines = report.lines.filter((line) => !line.name.endsWith("(kv)")).concat(colorLines);
    }

    if (dispatcherSet && sourceDispatcher !== null) {
      const dependents = writes.filter((entry) => !fresh(entry));
      try {
        await ports.applyDispatcher(sourceDispatcher, () =>
          target.atomically(() => {
            for (const entry of dependents) {
              const real = target.insert(entry.spec, entry.rows);
              entry.line.existing += entry.line.imported - real;
              entry.line.imported = real;
            }
            if (noticeWrite !== null && noticeLine) {
              noticeLine.imported = target.setRouteNotice(noticeWrite);
              noticeLine.existing = 1 - noticeLine.imported;
            }
          }),
        );
      } catch (error) {
        dispatcherLine.imported = 0;
        dispatcherLine.malformed = 1;
        dispatcherLine.note = `Beesk refused the old dispatcher: ${error instanceof Error ? error.message : String(error)}`;
        for (const entry of dependents) entry.line.imported = 0;
        if (noticeLine) noticeLine.imported = 0;
      }
    }
  }

  report.droppedThreads = report.lines.reduce((sum, line) => sum + line.dropped, 0);
  report.changes = report.lines.reduce((sum, line) => sum + line.imported, 0);
  return report;
}
