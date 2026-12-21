import { PluginCliError, experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import type { BbPluginApi, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { createNotifier } from "../notify/server-notify";
import { DEFAULT_ROTATION_LIMIT } from "./control";
import { dispatcherRpcContract } from "./contract";
import { registerAgentInstructions } from "./server-agents";
import { createDispatcherCommands } from "./server-cli";
import { createCompaction } from "./server-compact";
import { createOnboarding } from "./server-onboard";
import { createReminders } from "./server-reminders";
import { createRotation, DISABLED_MESSAGE } from "./server-rotation";
import { createTicker } from "./server-ticker";
import { createDispatcherStore, DispatcherInputError } from "./store";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

async function guarded<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DispatcherInputError) throw new PluginCliError(error.message, { code: "invalid_value" });
    throw error;
  }
}

const PAGE = 100;

/**
 * The dispatcher module: dispatcher choice and task groups, rotation into a fresh chat, the reminder queue,
 * optional auto-compact, agent instructions and the `bb beesk dispatcher` commands. Returns the RPC contract,
 * handlers and CLI commands for the plugin to merge; event listeners are attached here.
 *
 * Off means off: with no dispatcher chosen every listener returns at once, no timer exists, and the RPCs
 * report `enabled: false`. A timer is armed only while a handoff, a reminder or a buffered message is pending.
 */
export function createDispatcherServer(bb: BbPluginApi, db: Db) {
  const store = createDispatcherStore(bb, db);
  const notifier = createNotifier(bb, () => store.control().desktopNotifications);

  // The ticker needs rotation and reminders; they need the ticker's `kick`. Tie the knot with a late binding.
  let kick = () => {};
  const rotation = createRotation({ bb, db, store, notifier, kick: () => kick() });
  const reminders = createReminders({ bb, db, store, notifier, kick: () => kick() });
  const compaction = createCompaction({
    bb,
    db,
    store,
    isCandidate: (id) => rotation.route()?.candidate === id,
  });

  const ticker = createTicker(bb, {
    wanted: () =>
      store.thread() !== null &&
      (rotation.busy() || rotation.buffered() > 0 || (reminders.active() && reminders.count() > 0)),
    run: async () => {
      await rotation.tick().catch((error) => bb.log.warn(`Dispatcher recovery: ${String(error)}`));
      await reminders.sweep();
    },
  });
  kick = ticker.kick;

  /**
   * Drop groups of threads that are no longer active children of the dispatcher. Skipped mid-handoff. A thread
   * missing from the child list is looked up directly before its group goes: a stale or partial list must not
   * delete a live child's group.
   */
  async function pruneGroups() {
    const dispatcher = store.thread();
    if (dispatcher === null || rotation.busy()) return;
    const children = new Set<string>();
    try {
      for (let offset = 0; ; offset += PAGE) {
        const page = await bb.sdk.threads.list({
          parentThreadId: dispatcher,
          archived: false,
          includeHidden: true,
          limit: PAGE,
          offset,
        });
        for (const child of page) children.add(child.id);
        if (page.length < PAGE) break;
      }
    } catch (error) {
      bb.log.warn(`Could not refresh task groups: ${String(error)}`);
      return; // an incomplete list must not delete anything
    }
    const confirmed: string[] = [];
    for (const id of store.staleTaskGroups(children)) {
      try {
        const found = await bb.sdk.threads.get({ threadId: id });
        if (found.archivedAt !== null || found.parentThreadId !== dispatcher) confirmed.push(id);
      } catch (error) {
        // Only a missing thread is confirmed gone; any other failure keeps the group for the next pass.
        if (error instanceof BbHttpError && (error.status === 404 || error.code === "thread_not_found")) {
          confirmed.push(id);
        }
      }
    }
    if (store.thread() === dispatcher && !rotation.busy()) store.pruneTaskGroups(confirmed);
  }

  const afterDispatcherChange = async () => {
    kick();
    await pruneGroups().catch(() => undefined);
  };

  /** Change or clear the dispatcher in the rotation's queue, so no handoff step interleaves with it. */
  const changeDispatcher = async (threadId: string | null) => {
    const state = await rotation.serial(() => store.setDispatcher(threadId));
    await afterDispatcherChange();
    return state;
  };

  /**
   * Choose the dispatcher for the migration importer. `dependents` runs in the same queue step, right after
   * the choice cleared the lineage and the route, so it can write them; the ticker and the group prune run
   * after it, on the finished state.
   */
  const importDispatcher = async (threadId: string, dependents: () => void) => {
    await rotation.serial(async () => {
      await store.setDispatcher(threadId);
      dependents();
    });
    await afterDispatcherChange();
  };

  const onboarding = createOnboarding({
    bb,
    store,
    serial: rotation.serial,
    afterChange: afterDispatcherChange,
  });

  const controlState = () => ({ enabled: store.thread() !== null, settings: store.control() });

  const handlers: PluginRpcHandlers<typeof dispatcherRpcContract> = {
    getDispatcherGroups: () => store.read(),
    ensureDispatcher: () => onboarding.ensure(),
    setDispatcher: ({ threadId }) => guarded(() => changeDispatcher(threadId)),
    setTaskGroup: ({ threadId, group }) => guarded(() => store.setTaskGroup(threadId, group)),
    updateDispatcherSettings: (input) => guarded(() => store.updateSettings(input)),
    getDispatcherControl: () => controlState(),
    updateDispatcherControl: (input) =>
      guarded(async () => {
        store.updateControl(input);
        // Turning rotation off mid-handoff winds the handoff down (a move already under way finishes).
        if (input.rotationEnabled === false && rotation.busy()) await rotation.tick();
        kick();
        return controlState();
      }),
    dispatcherRoute() {
      const route = rotation.route();
      const enabled = rotation.enabled();
      return {
        enabled,
        thread: route?.thread ?? null,
        offered: enabled && route?.notice === "offered" && route.phase === "ready",
      };
    },
    async dispatcherOverview() {
      const route = rotation.route();
      const limit = store.control().rotationThresholdTokens ?? DEFAULT_ROTATION_LIMIT;
      if (!route || !rotation.enabled()) {
        return {
          enabled: false,
          thread: route?.thread ?? null,
          phase: "ready",
          notice: "none",
          pending: 0,
          usedTokens: null,
          limit,
        };
      }
      const { usage } = await bb.sdk.threads.context({ threadId: route.thread }).catch(() => ({ usage: null }));
      return {
        enabled: true,
        thread: route.thread,
        phase: route.phase,
        notice: route.notice,
        pending: reminders.count(),
        usedTokens: usage?.usedTokens ?? null,
        limit,
      };
    },
    async dispatcherChoice({ thread, action }) {
      const enabled = rotation.enabled();
      const message = await rotation.choice(thread, action);
      return { enabled, message: enabled ? message : DISABLED_MESSAGE };
    },
  };

  const cliCommands = createDispatcherCommands({ bb, store, rotation, reminders, changeDispatcher });

  registerAgentInstructions(bb, store, () => rotation.route()?.candidate ?? null);

  bb.events.on("interaction.pending", ({ thread }) => {
    if (store.thread() === null) return;
    return reminders.alert(thread, "blocked");
  });
  bb.events.on("thread.failed", async ({ thread, error }) => {
    const dispatcher = store.thread();
    if (dispatcher === null) return;
    compaction.forget(thread.id);
    await rotation.failed(thread.id);
    if (thread.id === dispatcher) {
      reminders.remember(thread, "error");
      await notifier
        .publish({
          kind: "error",
          title: "Dispatcher error",
          body: error || "Check the dispatcher thread.",
          threadId: thread.id,
        })
        .catch(() => undefined);
      return;
    }
    await reminders.alert(thread, "error");
  });
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    if (store.thread() === null) return;
    await rotation
      .idle(thread.id, lastAssistantText)
      .catch((error) => bb.log.warn(`Dispatcher idle: ${String(error)}`));
    if (compaction.finishCompaction(thread.id)) return;
    // The dispatcher, its successor and earlier dispatcher chats are not tasks waiting for the user.
    const dispatcherChat = thread.id === store.thread() || thread.id === rotation.route()?.candidate;
    if (lastAssistantText?.trim() && !dispatcherChat && !store.inLineage(thread.id)) {
      reminders.remember(thread, "finished");
    }
    await compaction.maybeCompact(thread.id).catch(() => bb.log.warn(`Could not compact ${thread.id}`));
  });
  bb.events.on("thread.active", ({ thread }) => {
    if (store.thread() === null) return;
    if (!compaction.isCompacting(thread.id)) reminders.drop(thread.id);
  });
  bb.events.on("thread.archived", async ({ thread }) => {
    if (store.thread() === null) return;
    reminders.drop(thread.id);
    store.forgetTaskGroup(thread.id);
    await rotation.failed(thread.id);
  });
  // Other modules (tasks, ...) register a callback to drop their own state for a deleted thread. Each runs in
  // isolation: one failing callback must not stop the others or the dispatcher's own cleanup.
  const forgotten: Array<(threadId: string) => void | Promise<void>> = [];
  const onThreadForgotten = (callback: (threadId: string) => void | Promise<void>) => {
    forgotten.push(callback);
    return () => {
      const at = forgotten.indexOf(callback);
      if (at >= 0) forgotten.splice(at, 1);
    };
  };
  bb.events.on("thread.deleted", async ({ thread }) => {
    try {
      if (store.thread() !== null) {
        reminders.drop(thread.id);
        await rotation.failed(thread.id);
      }
      store.forgetThread(thread.id);
    } catch (error) {
      bb.log.warn(`Dispatcher cleanup for a deleted thread failed: ${String(error)}`);
    }
    for (const callback of [...forgotten]) {
      try {
        await callback(thread.id);
      } catch (error) {
        bb.log.warn(`A thread-forgotten callback failed: ${String(error)}`);
      }
    }
  });
  bb.events.on("experimental_thread.parentChanged", ({ thread }) => {
    const dispatcher = store.thread();
    // While children move to a new dispatcher, their groups must survive; the handoff finishes first.
    if (dispatcher === null || rotation.busy() || thread.parentThreadId === dispatcher) return;
    store.forgetTaskGroup(thread.id);
  });

  // Reconcile once at startup: events that happened while the plugin was unloaded are not replayed.
  if (store.thread() !== null) {
    ticker.kick();
    void pruneGroups().catch(() => undefined);
  }

  return {
    contract: dispatcherRpcContract,
    handlers,
    cliCommands,
    /** Internal surface for later increments (voice, Telegram). */
    store,
    rotation,
    notifier,
    ticker,
    reminders,
    pruneGroups,
    importDispatcher,
    /** Register a callback run for every deleted thread, whether or not a dispatcher is chosen. */
    onThreadForgotten,
  };
}
