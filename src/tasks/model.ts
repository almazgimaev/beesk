// Pure model for the Tasks row under a dispatcher chat: which child tasks belong
// to the Work or Personal section, their live state, and display order.
// No React, no SDK runtime: unit-tested in model.test.ts.
import type { Section, TaskGroupsSource } from "./groups-source";

export type TaskState = "input" | "running" | "error" | "idle";

/** The thread fields the model reads (a subset of PluginSidebarThread). */
export interface ModelThread {
  id: string;
  parentThreadId: string | null;
  displayTitle: string;
  isHidden: boolean;
  isArchived: boolean;
  updatedAt: number;
  hasPendingInteraction: boolean;
  indicator: string;
  indicatorLabel: string | null;
}

export interface ModelContext {
  groups: Pick<TaskGroupsSource, "categories" | "defaultGroup">;
  /** bb's own "is running" rule per thread (resolveThreadStatus.isWorking). */
  isWorking: (thread: ModelThread) => boolean;
}

export interface TaskNode {
  thread: ModelThread;
  depth: number;
  /** Own state; a parent with a running descendant reports "running". */
  state: TaskState;
  children: TaskNode[];
}

export interface SectionView {
  section: Section;
  tasks: TaskNode[]; // direct children, sorted
  running: number; // tasks (any depth) working
  input: number; // tasks (any depth) waiting for the user
  total: number; // direct children
}

const RANK: Record<TaskState, number> = { input: 0, running: 1, error: 2, idle: 3 };

function ownState(thread: ModelThread, isWorking: (t: ModelThread) => boolean): TaskState {
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return "input";
  if (isWorking(thread)) return "running";
  if (thread.indicator === "unread-error" || thread.indicator === "queued-failed") return "error";
  return "idle";
}

/** Explicit group first, else the "auto" rule: the default group. */
function sectionOf(thread: ModelThread, groups: ModelContext["groups"]): Section {
  return groups.categories[thread.id] ?? groups.defaultGroup;
}

function visible(t: ModelThread): boolean {
  return !t.isHidden && !t.isArchived;
}

function sortNodes(nodes: TaskNode[]): TaskNode[] {
  return nodes.sort((a, b) => RANK[a.state] - RANK[b.state] || b.thread.updatedAt - a.thread.updatedAt);
}

/** Builds both sections for the children of `rootId`, at every depth. */
export function buildSections(
  threads: readonly ModelThread[],
  rootId: string,
  ctx: ModelContext,
): Record<Section, SectionView> {
  const byParent = new Map<string, ModelThread[]>();
  for (const t of threads) {
    if (!t.parentThreadId || !visible(t)) continue;
    const list = byParent.get(t.parentThreadId) ?? [];
    list.push(t);
    byParent.set(t.parentThreadId, list);
  }
  const counts = { work: { running: 0, input: 0 }, personal: { running: 0, input: 0 } };
  const seen = new Set<string>([rootId]); // cycle guard
  function node(t: ModelThread, depth: number, section: Section): TaskNode {
    seen.add(t.id);
    const kids = (byParent.get(t.id) ?? []).filter((k) => !seen.has(k.id)).map((k) => node(k, depth + 1, section));
    const own = ownState(t, ctx.isWorking);
    if (own === "running") counts[section].running++;
    if (own === "input") counts[section].input++;
    let state = own;
    if (kids.some((k) => k.state === "input") && RANK[state] > RANK.input) state = "input";
    else if (kids.some((k) => k.state === "running") && RANK[state] > RANK.running) state = "running";
    return { thread: t, depth, state, children: sortNodes(kids) };
  }
  const out: Record<Section, TaskNode[]> = { work: [], personal: [] };
  for (const t of byParent.get(rootId) ?? []) {
    if (seen.has(t.id)) continue;
    const section = sectionOf(t, ctx.groups);
    out[section].push(node(t, 1, section));
  }
  const view = (section: Section): SectionView => ({
    section,
    tasks: sortNodes(out[section]),
    running: counts[section].running,
    input: counts[section].input,
    total: out[section].length,
  });
  return { work: view("work"), personal: view("personal") };
}

/** Depth-first list for the expanded view. */
export function flatten(nodes: readonly TaskNode[]): TaskNode[] {
  const out: TaskNode[] = [];
  const walk = (list: readonly TaskNode[]) => {
    for (const n of list) {
      out.push(n);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

// ── Persisted UI state ───────────────────────────────────────────────────────
export interface StripState {
  section: Section;
  expanded: boolean;
}
export const DEFAULT_STATE: StripState = { section: "work", expanded: false };

export function parseState(raw: string | null): StripState {
  if (!raw) return DEFAULT_STATE;
  try {
    const v = JSON.parse(raw) as Partial<StripState> | null;
    return { section: v?.section === "personal" ? "personal" : "work", expanded: v?.expanded === true };
  } catch {
    return DEFAULT_STATE;
  }
}
