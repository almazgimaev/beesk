import { experimental_BbHttpError as BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { DEFAULT_CONTROL, type DispatcherControl } from "./control";
import { dispatcherControlSchema, type DispatcherGroups } from "./contract";
import { AUTO_CREATE_OFF_KEY, DEFAULT_GROUP_LABELS, DISPATCHER_TAG, type TaskGroup } from "./groups";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

/**
 * Beesk's dispatcher state, kept in its plugin database: which thread the user chose as dispatcher, the
 * explicit Work/Personal group of each child task, the group labels, the dispatcher-control settings, the
 * rotation route, the dispatcher lineage, the reminder queue and the auto-compact cooldowns. Nothing is
 * seeded; a fresh install has no dispatcher and every dispatcher feature is off.
 *
 * Table names replace desk-control's: desk_route -> beesk_route, desk_target -> beesk_route_target,
 * desk_lineage -> beesk_lineage, desk_task_group -> beesk_task_group, desk_buffer -> beesk_buffer,
 * reminders -> beesk_reminder, compactions -> beesk_compaction.
 *
 * APPEND-ONLY. `bb.storage.migrate` records each statement's index and hash in `_bb_migrations` and applies
 * it exactly once; it rejects a changed or reordered statement. Never edit or reorder a shipped entry:
 * add a new one at the end.
 */
export const DISPATCHER_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS beesk_dispatcher (
     id              INTEGER PRIMARY KEY CHECK (id = 1),
     thread_id       TEXT,
     work_label      TEXT NOT NULL DEFAULT 'Work',
     personal_label  TEXT NOT NULL DEFAULT 'Personal',
     default_group   TEXT NOT NULL DEFAULT 'work' CHECK (default_group IN ('work', 'personal'))
   )`,
  `INSERT OR IGNORE INTO beesk_dispatcher (id) VALUES (1)`,
  `CREATE TABLE IF NOT EXISTS beesk_task_group (
     thread_id  TEXT PRIMARY KEY,
     category   TEXT NOT NULL CHECK (category IN ('work', 'personal'))
   )`,
  `ALTER TABLE beesk_dispatcher ADD COLUMN control_json TEXT`,
  `CREATE TABLE IF NOT EXISTS beesk_route (
     id          INTEGER PRIMARY KEY CHECK (id = 1),
     notice      TEXT NOT NULL DEFAULT 'none' CHECK (notice IN ('none', 'offered', 'later')),
     phase       TEXT NOT NULL DEFAULT 'ready'
                 CHECK (phase IN ('ready', 'requested', 'creating', 'checking', 'moving')),
     ticket      TEXT,
     candidate   TEXT,
     source_seq  INTEGER,
     started     INTEGER NOT NULL DEFAULT 0
   )`,
  `INSERT OR IGNORE INTO beesk_route (id) VALUES (1)`,
  `CREATE TABLE IF NOT EXISTS beesk_route_target (
     ticket    TEXT PRIMARY KEY,
     provider  TEXT NOT NULL,
     model     TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS beesk_lineage (thread_id TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS beesk_reminder (
     id         TEXT PRIMARY KEY,
     thread_id  TEXT UNIQUE NOT NULL,
     kind       TEXT NOT NULL,
     created    INTEGER NOT NULL,
     due        INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS beesk_compaction (thread_id TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS beesk_buffer (
     id       INTEGER PRIMARY KEY,
     text     TEXT NOT NULL,
     sending  INTEGER NOT NULL DEFAULT 0
   )`,
];

interface DispatcherRow {
  thread_id: string | null;
  work_label: string;
  personal_label: string;
  default_group: TaskGroup;
  control_json: string | null;
}

export class DispatcherInputError extends Error {}

export function createDispatcherStore(bb: BbPluginApi, db: Db) {
  const invalidate = () => bb.rpc.experimental_invalidate([DISPATCHER_TAG]);

  const row = () =>
    db
      .prepare(
        `SELECT thread_id, work_label, personal_label, default_group, control_json FROM beesk_dispatcher WHERE id = 1`,
      )
      .get() as DispatcherRow | undefined;

  const parseControl = (json: string | null | undefined): DispatcherControl => {
    if (!json) return { ...DEFAULT_CONTROL };
    try {
      return { ...DEFAULT_CONTROL, ...dispatcherControlSchema.partial().parse(JSON.parse(json)) };
    } catch {
      return { ...DEFAULT_CONTROL };
    }
  };

  // The dispatcher thread and the control settings are read on every event, so they live in memory.
  const initial = row();
  let thread: string | null = initial?.thread_id ?? null;
  let control = parseControl(initial?.control_json);

  const read = (): DispatcherGroups => {
    const current = row();
    const categories: Record<string, TaskGroup> = {};
    for (const entry of db.prepare(`SELECT thread_id, category FROM beesk_task_group`).all() as Array<{
      thread_id: string;
      category: TaskGroup;
    }>) {
      categories[entry.thread_id] = entry.category;
    }
    return {
      thread: current?.thread_id ?? null,
      categories,
      labels: {
        work: current?.work_label ?? DEFAULT_GROUP_LABELS.work,
        personal: current?.personal_label ?? DEFAULT_GROUP_LABELS.personal,
      },
      defaultGroup: current?.default_group ?? "work",
    };
  };

  const requireThread = async (threadId: string) => {
    try {
      return await bb.sdk.threads.get({ threadId });
    } catch (error) {
      // Only a missing thread is the caller's mistake; a failed lookup is not.
      if (error instanceof BbHttpError && (error.status === 404 || error.code === "thread_not_found")) {
        throw new DispatcherInputError(`Thread ${threadId} does not exist`);
      }
      throw error;
    }
  };

  /** The dispatcher changed or was removed: nothing queued for the old one may reach the new one. */
  const clearRoute = () => {
    db.prepare(
      `UPDATE beesk_route SET notice = 'none', phase = 'ready', ticket = NULL, candidate = NULL WHERE id = 1`,
    ).run();
    db.prepare(`DELETE FROM beesk_route_target`).run();
    db.prepare(`DELETE FROM beesk_buffer`).run();
    db.prepare(`DELETE FROM beesk_reminder`).run();
  };

  return {
    read,
    /** The chosen dispatcher thread, or null. In memory. */
    thread: () => thread,
    control: (): DispatcherControl => control,

    async setDispatcher(threadId: string | null): Promise<DispatcherGroups> {
      let unpinned = false;
      if (threadId !== null) {
        const found = await requireThread(threadId);
        if (found.archivedAt !== null) throw new DispatcherInputError(`Thread ${threadId} is archived`);
        unpinned = found.pinnedAt == null;
      }
      if (threadId !== thread) {
        db.transaction(() => {
          db.prepare(`UPDATE beesk_dispatcher SET thread_id = ? WHERE id = 1`).run(threadId);
          // A newly chosen dispatcher starts a new lineage and a clean route; it never inherits the old one.
          db.prepare(`DELETE FROM beesk_lineage`).run();
          if (threadId !== null) db.prepare(`INSERT OR IGNORE INTO beesk_lineage (thread_id) VALUES (?)`).run(threadId);
          clearRoute();
        })();
        thread = threadId;
      }
      // The dispatcher lives in the Pinned shelf. A pin failure must not undo the choice; clearing never unpins.
      if (threadId !== null && unpinned) {
        try {
          await bb.sdk.threads.pin({ threadId });
        } catch (error) {
          bb.log.warn(`Could not pin the dispatcher ${threadId}: ${String(error)}`);
        }
      }
      // Only the user's own clear switches first-use creation off; choosing a dispatcher switches it back on.
      if (threadId === null) await bb.storage.kv.set(AUTO_CREATE_OFF_KEY, true);
      else await bb.storage.kv.delete(AUTO_CREATE_OFF_KEY);
      invalidate();
      return read();
    },

    /** Rotation finished: `next` is the dispatcher now. Groups stay; the old chat stays in the lineage. */
    rotateTo(next: string): void {
      db.transaction(() => {
        db.prepare(`UPDATE beesk_dispatcher SET thread_id = ? WHERE id = 1`).run(next);
        db.prepare(`INSERT OR IGNORE INTO beesk_lineage (thread_id) VALUES (?)`).run(next);
      })();
      thread = next;
      invalidate();
    },

    inLineage: (threadId: string): boolean =>
      db.prepare(`SELECT 1 FROM beesk_lineage WHERE thread_id = ?`).get(threadId) !== undefined,

    /** Only direct, non-archived children of the current dispatcher have a group. */
    async setTaskGroup(threadId: string, group: TaskGroup | null): Promise<DispatcherGroups> {
      const dispatcher = thread;
      if (dispatcher === null) throw new DispatcherInputError("No dispatcher is set");
      const found = await requireThread(threadId);
      if (found.parentThreadId !== dispatcher || found.archivedAt !== null) {
        throw new DispatcherInputError(`Thread ${threadId} is not an active child of the dispatcher`);
      }
      if (group === null) db.prepare(`DELETE FROM beesk_task_group WHERE thread_id = ?`).run(threadId);
      else {
        db.prepare(
          `INSERT INTO beesk_task_group (thread_id, category) VALUES (?, ?)
           ON CONFLICT(thread_id) DO UPDATE SET category = excluded.category`,
        ).run(threadId, group);
      }
      invalidate();
      return read();
    },

    updateSettings(input: { labels?: { work: string; personal: string }; defaultGroup?: TaskGroup }): DispatcherGroups {
      if (input.labels) {
        const work = input.labels.work.trim();
        const personal = input.labels.personal.trim();
        if (!work || !personal) throw new DispatcherInputError("Group names cannot be empty");
        if (work.toLowerCase() === personal.toLowerCase()) {
          throw new DispatcherInputError("The two group names must differ (ignoring case)");
        }
        db.prepare(`UPDATE beesk_dispatcher SET work_label = ?, personal_label = ? WHERE id = 1`).run(work, personal);
      }
      if (input.defaultGroup) {
        db.prepare(`UPDATE beesk_dispatcher SET default_group = ? WHERE id = 1`).run(input.defaultGroup);
      }
      invalidate();
      return read();
    },

    updateControl(input: Partial<DispatcherControl>): DispatcherControl {
      const next = { ...control, ...input };
      // A provider without a model has nothing to start; a model alone uses the dispatcher's provider.
      if (next.rotationProvider !== null && next.rotationModel === null) {
        throw new DispatcherInputError("Set a model together with a rotation provider");
      }
      db.prepare(`UPDATE beesk_dispatcher SET control_json = ? WHERE id = 1`).run(JSON.stringify(next));
      control = next;
      return control;
    },

    /** Ids with an explicit group that are not in `children` (the current child list). Candidates only. */
    staleTaskGroups(children: ReadonlySet<string>): string[] {
      return (db.prepare(`SELECT thread_id FROM beesk_task_group`).all() as Array<{ thread_id: string }>)
        .map((entry) => entry.thread_id)
        .filter((id) => !children.has(id));
    },

    /** Delete the explicit groups of threads the caller confirmed are no longer active children. */
    pruneTaskGroups(ids: readonly string[]): number {
      let removed = 0;
      for (const id of ids) removed += db.prepare(`DELETE FROM beesk_task_group WHERE thread_id = ?`).run(id).changes;
      if (removed > 0) invalidate();
      return removed;
    },

    forgetTaskGroup(threadId: string): void {
      if (db.prepare(`DELETE FROM beesk_task_group WHERE thread_id = ?`).run(threadId).changes > 0) invalidate();
    },

    /** A deleted thread leaves no group row, and a deleted dispatcher leaves no dispatcher. */
    forgetThread(threadId: string): void {
      const removed = db.prepare(`DELETE FROM beesk_task_group WHERE thread_id = ?`).run(threadId).changes;
      db.prepare(`DELETE FROM beesk_compaction WHERE thread_id = ?`).run(threadId);
      let cleared = 0;
      if (thread === threadId) {
        cleared = db.prepare(`UPDATE beesk_dispatcher SET thread_id = NULL WHERE id = 1`).run().changes;
        db.prepare(`DELETE FROM beesk_lineage`).run();
        clearRoute();
        thread = null;
      }
      if (removed + cleared > 0) invalidate();
    },
  };
}

export type DispatcherStore = ReturnType<typeof createDispatcherStore>;
