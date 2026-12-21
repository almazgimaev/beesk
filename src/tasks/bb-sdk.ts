import {
  experimental_resolveThreadStatus,
  experimental_useRpcKeyedQuery,
  experimental_useSidebarThreads,
  experimental_useThread,
  type PluginRpcContract,
  type PluginSidebarThread,
  type StandardSchemaV1,
} from "@get-bb/plugin-sdk/app";
import type { ColorEntry } from "./palette";
import { TASKS_TAG } from "./palette";
import type { ModelThread } from "./model";

export { experimental_useSidebarThreads as useSidebarThreads, experimental_useThread as useThread };

// The browser bundle stays free of zod, so the client contract is hand-written;
// the server validates input and output with the zod contract (contract.ts).
function schema<T>(validate: (value: unknown) => value is T): StandardSchemaV1<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "beesk",
      validate: (value) => (validate(value) ? { value } : { issues: [{ message: "Unexpected value" }] }),
    },
  };
}

const taskReads = {
  getTaskColors: {
    input: schema(
      (value): value is { keys: string[] } =>
        typeof value === "object" &&
        value !== null &&
        Array.isArray((value as { keys?: unknown }).keys) &&
        (value as { keys: unknown[] }).keys.every((key) => typeof key === "string"),
    ),
    output: schema((value): value is Record<string, ColorEntry | null> => typeof value === "object" && value !== null),
    tags: () => [TASKS_TAG],
  },
} satisfies PluginRpcContract;

/** thread id -> colour entry (null: none), one batched read for every row, fence and chip on screen. */
export function useTaskColors(keys: readonly string[]): Record<string, ColorEntry | null> | undefined {
  return experimental_useRpcKeyedQuery({
    contract: taskReads,
    method: "getTaskColors",
    keys,
    enabled: keys.length > 0,
  }).data;
}

/** bb's own "is this thread running" rule. */
export function isWorking(thread: ModelThread): boolean {
  return experimental_resolveThreadStatus({
    thread: thread as unknown as PluginSidebarThread,
    hiddenThreads: [],
    hasUnsubmittedDraft: false,
    rowStatus: null,
  }).isWorking;
}
