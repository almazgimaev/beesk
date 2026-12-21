import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { DEFAULT_CHILD_INSTRUCTIONS, DEFAULT_DISPATCHER_INSTRUCTIONS } from "./control";
import type { DispatcherStore } from "./store";

/** The plugin skill that documents the dispatcher commands; it is offered to the dispatcher only. */
const DISPATCHER_SKILL = "beesk";

/**
 * Agent instructions. The dispatcher (and a rotation candidate, which is about to become it) gets the
 * dispatcher text; a direct child of the dispatcher or of an earlier dispatcher chat gets the "keep your context compact"
 * text; everything else gets nothing. With no dispatcher chosen nothing is injected at all. Both texts are editable in settings.
 */
export function registerAgentInstructions(bb: BbPluginApi, store: DispatcherStore, candidate: () => string | null) {
  bb.agents.configure(({ thread }) => {
    const dispatcher = store.thread();
    if (dispatcher === null) return { tools: [], skills: [] };
    const control = store.control();
    if (thread.id === dispatcher || thread.id === candidate()) {
      return {
        tools: [],
        skills: [DISPATCHER_SKILL],
        instructions: control.dispatcherInstructions ?? DEFAULT_DISPATCHER_INSTRUCTIONS,
      };
    }
    // Only direct children of the dispatcher (or of an earlier dispatcher chat) are workers it manages.
    const parent = thread.parentThreadId;
    if (parent && (parent === dispatcher || store.inLineage(parent))) {
      return { tools: [], skills: [], instructions: control.childInstructions ?? DEFAULT_CHILD_INSTRUCTIONS };
    }
    return { tools: [], skills: [] };
  });
}
