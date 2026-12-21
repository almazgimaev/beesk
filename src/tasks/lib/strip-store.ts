import { STORAGE_KEYS } from "../../sidebar/lib/storage-keys";
import { type StorageCodec, readStoredValue, writeStoredValue } from "../../sidebar/lib/storage-codec";
import { DEFAULT_STATE, parseState, type StripState } from "../model";

// Tiny external store shared by the header strip and the palette commands.
// State (section + expanded) persists per device through the shared storage helpers.

const codec: StorageCodec<StripState> = { decode: parseState, encode: (value) => JSON.stringify(value) };

const load = (): StripState => readStoredValue(STORAGE_KEYS.tasksStrip.key, codec) ?? DEFAULT_STATE;

let state: StripState = load();
const listeners = new Set<() => void>();
/** Thread ids whose chat currently shows the strip; the commands are available only there. */
const mounted = new Map<string, number>();

export function getStripState(): StripState {
  return state;
}

export function setStripState(patch: Partial<StripState>): void {
  state = { ...state, ...patch };
  writeStoredValue(STORAGE_KEYS.tasksStrip.key, codec, state); // blocked storage: state stays in memory
  for (const listener of listeners) listener();
}

export function subscribeStripState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markStripMounted(threadId: string): () => void {
  mounted.set(threadId, (mounted.get(threadId) ?? 0) + 1);
  return () => {
    const left = (mounted.get(threadId) ?? 1) - 1;
    if (left <= 0) mounted.delete(threadId);
    else mounted.set(threadId, left);
  };
}

export function isStripMounted(threadId: string | null): boolean {
  return threadId !== null && mounted.has(threadId);
}
