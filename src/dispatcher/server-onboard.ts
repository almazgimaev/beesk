import { experimental_BbHttpError as BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { AUTO_CREATE_OFF_KEY, AUTO_CREATED_KEY } from "./groups";
import type { DispatcherStore } from "./store";

const AUTO_THREAD_TITLE = "Beesk";
const RECENT_THREADS = 50;
/** bb rejects a thread without a first message, so the new dispatcher gets a short hello turn. */
export const AUTO_THREAD_PROMPT =
  "You are now the Beesk dispatcher. In two or three short sentences, say hello and tell the user what you can do for them: take tasks, start and track child threads, and report back.";

/**
 * First-use setup. With no dispatcher, the Beesk list asks once per session for one. A stored dispatcher whose
 * thread is deleted or archived counts as none. Runs inside the dispatcher queue, so concurrent calls make one
 * thread. Creates nothing when a live dispatcher exists, after an explicit user clear, or with no project.
 * A failed spawn changes no state; the next call retries.
 */
export function createOnboarding(deps: {
  bb: BbPluginApi;
  store: DispatcherStore;
  serial: <T>(fn: () => Promise<T>) => Promise<T>;
  afterChange: () => Promise<void>;
}) {
  const { bb, store } = deps;

  /** The project of the most recently updated visible thread, else the first project; null with no projects. */
  async function pickProject(): Promise<string | null> {
    const projects = await bb.sdk.projects.list();
    if (projects.length === 0) return null;
    const recent = await bb.sdk.threads.list({ archived: false, limit: RECENT_THREADS });
    const latest = recent
      .filter((thread) => projects.some((project) => project.id === thread.projectId))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return latest?.projectId ?? (projects[0] as { id: string }).id;
  }

  /** True when the stored dispatcher is deleted or archived. Any other lookup failure keeps it. */
  async function dispatcherGone(id: string): Promise<boolean> {
    try {
      const found = await bb.sdk.threads.get({ threadId: id });
      return found.archivedAt !== null || (found.deletedAt ?? null) !== null;
    } catch (error) {
      return error instanceof BbHttpError && (error.status === 404 || error.code === "thread_not_found");
    }
  }

  async function ensure(): Promise<{ created: boolean; thread: string | null }> {
    let changed = false;
    const created = await deps.serial(async () => {
      const current = store.thread();
      if (current !== null) {
        if (!(await dispatcherGone(current))) return false;
        store.forgetThread(current); // gone: nothing to unpin
        changed = true;
      }
      if ((await bb.storage.kv.get(AUTO_CREATE_OFF_KEY)) !== undefined) return false;
      const projectId = await pickProject();
      if (projectId === null) return false;
      const thread = await bb.sdk.threads.spawn({
        projectId,
        environment: { type: "project-default" },
        title: AUTO_THREAD_TITLE,
        prompt: AUTO_THREAD_PROMPT,
      });
      await store.setDispatcher(thread.id);
      await bb.storage.kv.set(AUTO_CREATED_KEY, thread.id);
      return true;
    });
    if (created || changed) await deps.afterChange();
    return { created, thread: store.thread() };
  }

  return { ensure };
}
