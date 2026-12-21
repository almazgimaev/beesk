// Plain values for dispatcher control (rotation, reminders, auto-compact, agent text).
// Free of zod and Node so the settings page and the server share them.

/** Default rotation threshold: this many tokens, or 80% of the window when the window is not larger. */
export const DEFAULT_ROTATION_LIMIT = 400_000;
/** Worker threads are auto-compacted (when enabled) at min(this, 72% of their window). */
export const WORKER_COMPACT_TOKENS = 200_000;
const WORKER_COMPACT_RATIO = 0.72;
export const COMPACT_COOLDOWN_MINUTES = 30;
export const REMINDER_RETRY_MINUTES = 15;
export const REMINDER_CLAIM_MINUTES = 24 * 60;
const DEFAULT_REMINDER_DELAY_MINUTES = 5;
export const HANDOFF_TIMEOUT_MINUTES = 5;
export const INSTRUCTIONS_MAX_LENGTH = 4000;
export const HANDOFF_NOTE_MAX_LENGTH = 1000;

export interface DispatcherControl {
  /** Offer to move the dispatcher into a fresh chat when its context gets large. */
  rotationEnabled: boolean;
  /** Token threshold for the offer; null means the default rule. */
  rotationThresholdTokens: number | null;
  /** Provider and model of the fresh chat; null means the current dispatcher's. */
  rotationProvider: string | null;
  rotationModel: string | null;
  /** Extra text appended to the handoff prompt, e.g. which notes the new chat must read first. */
  handoffNote: string;
  /** Compact long-running descendants of the dispatcher. Spends model tokens, so it is off by default. */
  autoCompactChildren: boolean;
  /** Remember threads that need the user and remind about them after a delay. */
  remindersEnabled: boolean;
  reminderDelayMinutes: number;
  /** Also send notices through the bundled push-notifications plugin, when it is present. */
  desktopNotifications: boolean;
  /** Replace the built-in agent text for the dispatcher; null keeps the default. */
  dispatcherInstructions: string | null;
  /** Replace the built-in agent text for child threads; null keeps the default. */
  childInstructions: string | null;
}

export const DEFAULT_CONTROL: Readonly<DispatcherControl> = {
  rotationEnabled: true,
  rotationThresholdTokens: null,
  rotationProvider: null,
  rotationModel: null,
  handoffNote: "",
  autoCompactChildren: false,
  remindersEnabled: true,
  reminderDelayMinutes: DEFAULT_REMINDER_DELAY_MINUTES,
  desktopNotifications: false,
  dispatcherInstructions: null,
  childInstructions: null,
};

export const DEFAULT_DISPATCHER_INSTRUCTIONS = [
  "You are the dispatcher for this workspace. You coordinate work and hand it to child threads instead of doing every task yourself.",
  "Keep a short written log of open tasks and decisions in the workspace, so that a fresh chat can pick the work up after a handoff.",
  "Delegate each task to a child thread and track it by that thread's id. For status questions use brief BB data (the thread list, `bb thread context`), not long searches.",
  "When you create a direct child task, put it in a group with `bb beesk dispatcher task-group <thread-id> work|personal|auto`. The group names are set in Beesk settings; `auto` removes the explicit group.",
  "To show a child task in your reply, use a fenced block with the language `task` whose first line is `<thread-id> <short name>`.",
  "If the context gets large, Beesk may offer a handoff to a fresh chat. Accept it only on the user's explicit request, with `bb beesk dispatcher transfer`; `bb beesk dispatcher later` declines the offer.",
].join(" ");

export const DEFAULT_CHILD_INSTRUCTIONS = [
  "Keep your context compact.",
  "Before a large read, check your usage with `bb thread context --self`.",
  "Before a handoff or compaction, write the goal, decisions, result and next step to a file in your workspace.",
  "Reply with a short summary and links to the material.",
].join(" ");

/** The rotation offer threshold in tokens for a model window. */
export function rotationThreshold(window: number | null, limit: number | null = null): number {
  const cap = limit ?? DEFAULT_ROTATION_LIMIT;
  return window && window <= cap ? Math.floor(window * 0.8) : cap;
}

/** Used tokens at which a worker thread is compacted. */
export function compactAt(window: number): number {
  return Math.min(WORKER_COMPACT_TOKENS, Math.floor(window * WORKER_COMPACT_RATIO));
}
