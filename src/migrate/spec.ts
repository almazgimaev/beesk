/**
 * What the importer carries over, table by table. Everything not listed here is deliberately not imported:
 * reminders, the buffered-speech queue, the in-flight transfer target, voice logs and every secret.
 */
export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;
export type SourcePlugin = "bb-sidebar" | "desk-control";

export interface TableSpec {
  plugin: SourcePlugin;
  /** Table in the old plugin database. */
  from: string;
  /** Table in Beesk's own database. */
  to: string;
  /** Beesk column -> old column. An old column that does not exist reads as NULL. */
  columns: Readonly<Record<string, string>>;
  /** Beesk primary-key column. Rows Beesk already has are never overwritten. */
  key: string;
  /** Beesk columns that must not be NULL; a row with a NULL there is counted as malformed. */
  required: readonly string[];
  /** Beesk column holding a thread id. Rows for threads that no longer exist are dropped. */
  thread?: string;
  /**
   * `dispatcher`: only imported while Beesk's dispatcher is compatible with the old one.
   * `route`: only imported when Beesk's dispatcher is the old dispatcher.
   */
  gate?: "dispatcher" | "route";
  /** Only for a thread that is an active child of the dispatcher (the rest would be pruned at once). */
  child?: boolean;
  /** Choosing the dispatcher creates this row for the dispatcher itself (the lineage). */
  implied?: boolean;
  /** Repair a value the Beesk table would refuse (CHECK constraints). */
  clean?: (row: Row) => Row;
}

const same = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, name]));

const OVERRIDES = ["active", "settled"] as const;
const CATEGORIES = ["work", "personal"] as const;

export const TABLES: readonly TableSpec[] = [
  {
    plugin: "bb-sidebar",
    from: "thread_lifecycle",
    to: "thread_lifecycle",
    columns: same("thread_id", "settled_at", "snoozed_until", "snoozed_at", "settled_override", "parked_at"),
    key: "thread_id",
    required: ["thread_id"],
    thread: "thread_id",
    clean: (row) => ({
      ...row,
      settled_override: OVERRIDES.some((value) => value === row.settled_override) ? row.settled_override : null,
    }),
  },
  {
    plugin: "bb-sidebar",
    from: "inbox_order",
    to: "inbox_order",
    columns: same("thread_id", "sort_index"),
    key: "thread_id",
    required: ["thread_id", "sort_index"],
    thread: "thread_id",
  },
  {
    plugin: "bb-sidebar",
    from: "auto_archive_state",
    to: "auto_archive_state",
    columns: same("thread_id", "settled_at", "clock_start", "attempts", "retry_at", "archived_at"),
    key: "thread_id",
    required: ["thread_id", "settled_at", "clock_start"],
    thread: "thread_id",
    clean: (row) => ({ ...row, attempts: row.attempts ?? 0 }),
  },
  {
    plugin: "bb-sidebar",
    from: "auto_archive_rule",
    to: "auto_archive_rule",
    columns: same("id", "enabled_at"),
    key: "id",
    required: ["id", "enabled_at"],
    // The table holds one row, id = 1; anything else would violate its CHECK.
    clean: (row) => (row.id === 1 ? row : { ...row, enabled_at: null }),
  },
  {
    plugin: "bb-sidebar",
    from: "title_recovery_attempts",
    to: "title_recovery_attempts",
    columns: same("thread_id"),
    key: "thread_id",
    required: ["thread_id"],
    thread: "thread_id",
  },
  {
    plugin: "bb-sidebar",
    from: "project_icons",
    to: "project_icons",
    columns: same("project_id", "path", "updated_at"),
    key: "project_id",
    required: ["project_id", "path", "updated_at"],
  },
  {
    plugin: "bb-sidebar",
    from: "project_icon_uploads",
    to: "project_icon_uploads",
    columns: same("project_id", "filename", "mime_type", "content_base64", "size_bytes", "updated_at"),
    key: "project_id",
    required: ["project_id", "filename", "mime_type", "content_base64", "size_bytes", "updated_at"],
  },
  {
    plugin: "bb-sidebar",
    from: "project_colors",
    to: "project_colors",
    columns: same("project_id", "color"),
    key: "project_id",
    required: ["project_id", "color"],
  },
  {
    plugin: "desk-control",
    from: "desk_task_group",
    to: "beesk_task_group",
    columns: { thread_id: "thread", category: "category" },
    key: "thread_id",
    required: ["thread_id", "category"],
    thread: "thread_id",
    gate: "dispatcher",
    child: true,
    clean: (row) => (CATEGORIES.some((value) => value === row.category) ? row : { ...row, category: null }),
  },
  {
    plugin: "desk-control",
    from: "desk_lineage",
    to: "beesk_lineage",
    columns: { thread_id: "thread" },
    key: "thread_id",
    required: ["thread_id"],
    thread: "thread_id",
    gate: "route",
    implied: true,
  },
  {
    plugin: "desk-control",
    from: "compactions",
    to: "beesk_compaction",
    columns: { thread_id: "thread", at: "at" },
    key: "thread_id",
    required: ["thread_id", "at"],
    thread: "thread_id",
  },
];

/** What is left out on purpose. The importer never opens these tables or files. */
export const NEVER_IMPORTED: readonly string[] = [
  "desk-control reminders and desk_buffer (queued reminders, buffered speech)",
  "desk-control desk_target (an unfinished transfer)",
  "handsfree-desk data, including voice logs",
  "every secret (Telegram bot token, OpenAI key)",
];

export const KV_ASSIGNMENT_LIMIT = 2000;
export const KV_ARCHIVE_LIMIT = 4000;
