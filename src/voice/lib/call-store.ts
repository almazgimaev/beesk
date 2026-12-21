import { useSyncExternalStore } from "react";
import type { VoiceActivity } from "../conversation";

/** What the composer controls show. One call per app window, shared by every control and command. */
interface CallView {
  phase: "idle" | "connecting" | "live";
  muted: boolean;
  activity: VoiceActivity;
}

const IDLE: CallView = { phase: "idle", muted: false, activity: "idle" };
let view: CallView = IDLE;
const listeners = new Set<() => void>();

export const getCallView = () => view;

export function updateCallView(patch: Partial<CallView>) {
  if ((Object.keys(patch) as (keyof CallView)[]).every((key) => view[key] === patch[key])) return;
  view = { ...view, ...patch };
  for (const listener of [...listeners]) listener();
}

export function resetCallView() {
  updateCallView(IDLE);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How many components watch the call. Zero while voice is off: nothing subscribes then. */
export const callViewListenerCount = () => listeners.size;

export function useCallView(): CallView {
  return useSyncExternalStore(subscribe, getCallView, () => IDLE);
}
