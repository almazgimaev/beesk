import { useSyncExternalStore } from "react";
import type { StripState } from "./model";
import { getStripState, subscribeStripState } from "./lib/strip-store";

export function useStripState(): StripState {
  return useSyncExternalStore(subscribeStripState, getStripState, getStripState);
}
