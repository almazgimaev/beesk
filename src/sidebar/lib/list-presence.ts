import { useEffect, useSyncExternalStore } from "react";

// Beesk's palette commands act through the mounted Beesk list. bb mounts that
// list only while Beesk is the selected thread list, so a mounted list is the
// signal that the commands (and their chords) may be offered. bb asks each
// command's `isAvailable` before listing it and before claiming a keypress,
// so an unselected Beesk claims no chord and adds no palette rows.
let mounted = 0;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function isBeeskListMounted(): boolean {
  return mounted > 0;
}

/** Mark the Beesk list as present for as long as the calling component is mounted. */
export function useBeeskListPresence(): void {
  useEffect(() => {
    mounted += 1;
    notify();
    return () => {
      mounted -= 1;
      notify();
    };
  }, []);
}

/** Reactive form of isBeeskListMounted: re-renders when the Beesk list appears or goes. */
export function useBeeskListMounted(): boolean {
  return useSyncExternalStore(subscribe, isBeeskListMounted, () => false);
}
