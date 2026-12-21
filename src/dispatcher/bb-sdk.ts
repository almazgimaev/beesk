import { experimental_useRpcQuery, type PluginRpcContract, type StandardSchemaV1 } from "@get-bb/plugin-sdk/app";
import type { DispatcherGroups } from "./contract";
import { DISPATCHER_TAG } from "./groups";

// The browser bundle stays free of zod, so the client contract is a hand-written
// Standard Schema; the server validates input and output with the zod contract.
function schema<T>(validate: (value: unknown) => value is T): StandardSchemaV1<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "beesk",
      validate: (value) => (validate(value) ? { value } : { issues: [{ message: "Unexpected value" }] }),
    },
  };
}

const dispatcherReads = {
  getDispatcherGroups: {
    input: schema(
      (value): value is Record<string, never> =>
        typeof value === "object" && value !== null && Object.keys(value).length === 0,
    ),
    output: schema((value): value is DispatcherGroups => typeof value === "object" && value !== null),
    tags: () => [DISPATCHER_TAG],
  },
} satisfies PluginRpcContract;

/** The chosen dispatcher, task groups and labels from Beesk's own server. Refreshes when they change. */
export function useDispatcherGroupsData(enabled: boolean) {
  return experimental_useRpcQuery({
    contract: dispatcherReads,
    method: "getDispatcherGroups",
    input: {},
    enabled,
  }).data;
}
