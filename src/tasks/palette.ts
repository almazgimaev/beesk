// Plain values shared by the browser and the server. Kept free of zod so the app bundle stays small.

/** The eight task colours. Ids are stable storage keys (c1..c8); names are for people. */
export const TASK_COLORS = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"] as const;
export type TaskColor = (typeof TASK_COLORS)[number];

export const TASK_COLOR_NAMES: Readonly<Record<TaskColor, string>> = {
  c1: "Sky",
  c2: "Teal",
  c3: "Sage",
  c4: "Mustard",
  c5: "Apricot",
  c6: "Peony",
  c7: "Lavender",
  c8: "Graphite",
};

export const THREAD_ID = /^thr_[a-z0-9]+$/;

/** Invalidated whenever a colour is granted, released or forgotten. */
export const TASKS_TAG = "beesk-tasks";

/** Beesk's own kv keys. The old task-colors plugin used `assignments` and `archive`. */
export const KV_ASSIGNMENTS = "beesk.tasks.assignments";
export const KV_ARCHIVE = "beesk.tasks.archive";

export interface ColorEntry {
  color: TaskColor;
  /** The colour was released; it is kept only to paint old ```task blocks. */
  archived?: boolean;
}
