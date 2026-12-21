// Plain values shared by the browser and the server. Kept free of zod so the app bundle stays small.

/** The two groups under the dispatcher. Their display labels are user-defined. */
export const TASK_GROUPS = ["work", "personal"] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

export const DEFAULT_GROUP_LABELS: Readonly<Record<TaskGroup, string>> = { work: "Work", personal: "Personal" };
export const GROUP_LABEL_MAX_LENGTH = 40;

/** Invalidated whenever the dispatcher, its groups or its labels change. */
export const DISPATCHER_TAG = "beesk-dispatcher";

/** kv key holding the id of the "Beesk" thread Beesk created last. Only the migration reads it, to replace that placeholder. */
export const AUTO_CREATED_KEY = "dispatcherAutoCreated";

/** kv key set only by an explicit user clear of the dispatcher; while set, nothing is auto-created. Choosing a dispatcher removes it. */
export const AUTO_CREATE_OFF_KEY = "dispatcherAutoCreateOff";
