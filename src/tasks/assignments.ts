import { TASK_COLORS, type TaskColor } from "./palette";

// Pure assignment rules, no storage. A colour, once granted, never moves. A new
// thread takes the least-used colour, which is a free one while any is left; an
// explicit assignment onto a colour another thread holds is refused.

export interface Assignment {
  color: TaskColor;
  assignedAt: string;
}
export type Assignments = Record<string, Assignment>;

/**
 * Colours absent from both the live assignments and the archive come first (an archived colour
 * still paints old task blocks, so a new task should not look like a released one), then the
 * least-used colour overall.
 */
export function pickColor(all: Assignments, archive: Readonly<Record<string, TaskColor>> = {}): TaskColor {
  const live = new Map<TaskColor, number>(TASK_COLORS.map((color) => [color, 0]));
  for (const { color } of Object.values(all)) live.set(color, (live.get(color) ?? 0) + 1);
  const archived = new Set<TaskColor>(Object.values(archive));
  const untouched = TASK_COLORS.find((color) => live.get(color) === 0 && !archived.has(color));
  if (untouched) return untouched;
  const [least] = [...TASK_COLORS].sort((a, b) => (live.get(a) ?? 0) - (live.get(b) ?? 0));
  return least ?? TASK_COLORS[0];
}

/** The other thread holding `color`, if any. */
export function holderOf(all: Assignments, color: TaskColor, except: string): string | undefined {
  return Object.entries(all).find(([id, entry]) => entry.color === color && id !== except)?.[0];
}
