/**
 * The two facts palette commands need outside React: is voice turned on, and which actions the running voice
 * host offers. Both are empty until the host mounts with voice on, so a command can never start anything
 * while voice is off.
 */
interface VoiceActions {
  toggle(): void;
  mute(): void;
}

let enabled = false;
const listeners = new Set<() => void>();
let actions: VoiceActions | null = null;

export const isVoiceEnabled = () => enabled;
export const setVoiceEnabled = (value: boolean) => {
  if (enabled === value) return;
  enabled = value;
  for (const listener of listeners) listener();
};
/** For `useSyncExternalStore`: the composer button follows the host's mirror of the setting. */
export const subscribeVoiceEnabled = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const getVoiceActions = () => actions;
export const setVoiceActions = (next: VoiceActions | null) => {
  actions = next;
};
