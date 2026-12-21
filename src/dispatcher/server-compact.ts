import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { COMPACT_COOLDOWN_MINUTES, compactAt } from "./control";
import type { DispatcherStore } from "./store";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

/**
 * Optional compaction of long-running descendants of the dispatcher (off by default: it spends model
 * tokens). Only threads below a dispatcher-lineage thread qualify; the dispatcher and a rotation candidate
 * never do. A cooldown row is written before compacting, because compaction ends with its own idle event.
 */
export function createCompaction(deps: {
  bb: BbPluginApi;
  db: Db;
  store: DispatcherStore;
  isCandidate: (id: string) => boolean;
}) {
  const { bb, db, store, isCandidate } = deps;
  const compacting = new Set<string>();

  const enabled = () => store.thread() !== null && store.control().autoCompactChildren;

  async function compact(threadId: string) {
    if (!enabled() || store.inLineage(threadId) || isCandidate(threadId)) return;
    const rows = await bb.sdk.threads.experimental_listAncestors({ threadIds: [threadId] });
    if (!rows.threads.some((row) => row.ancestorIds.some(store.inLineage))) return;
    const previous = db.prepare(`SELECT at FROM beesk_compaction WHERE thread_id = ?`).get(threadId) as
      | { at: number }
      | undefined;
    if (previous && Date.now() - previous.at < COMPACT_COOLDOWN_MINUTES * 60_000) return;
    const { usage } = await bb.sdk.threads.context({ threadId });
    if (!usage?.modelContextWindow || usage.usedTokens < compactAt(usage.modelContextWindow)) return;
    const current = await bb.sdk.threads.get({ threadId });
    if (current.status !== "idle" || current.archivedAt !== null || current.queuedMessageCount) return;
    db.prepare(`INSERT OR REPLACE INTO beesk_compaction (thread_id, at) VALUES (?, ?)`).run(threadId, Date.now());
    compacting.add(threadId);
    try {
      await bb.sdk.threads.compact({ threadId });
    } catch (error) {
      compacting.delete(threadId);
      throw error;
    }
  }

  return {
    enabled,
    /** True while the thread's own compaction is running or just ended: its idle must not loop or remind. */
    isCompacting: (id: string) => compacting.has(id),
    /** Consume the compaction's idle event. Returns true when this idle belonged to a compaction. */
    finishCompaction: (id: string) => compacting.delete(id),
    forget: (id: string) => compacting.delete(id),
    maybeCompact: (threadId: string) => compact(threadId),
  };
}
