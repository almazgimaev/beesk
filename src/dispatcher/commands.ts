import type { PluginAppCommands } from "@get-bb/plugin-sdk/app";
import { toast } from "../sidebar/lib/toast";
import { BROWSER_EVENTS } from "../sidebar/lib/browser-events";
import { isBeeskListMounted } from "../sidebar/lib/list-presence";

/**
 * Go to Beesk has the only default chord. Mod+Shift+B (Cmd+Shift+B on macOS)
 * types no character, unlike Alt+B, which writes "∫" on a Mac keyboard, and
 * collides with no bb built-in binding, bb-sidebar, task-colors (Alt+Shift+L/S)
 * or handsfree (Mod+Shift+H/U). Users can rebind it in Settings → Keyboard.
 *
 * Every command here is available only while the Beesk list is mounted (it is
 * the selected thread list). bb checks `isAvailable` before it claims a
 * keypress and only then calls preventDefault, so with another list selected
 * Beesk owns no chord.
 */
const GO_TO_BEESK_SHORTCUT = { key: "b", mod: true, shift: true } as const;

/** Hand a request to the mounted Beesk list, which owns the dispatcher data. A request nobody handles gets a hint. */
function request(name: string, detail?: unknown) {
  const event = new CustomEvent(name, { detail, cancelable: true });
  if (window.dispatchEvent(event)) toast.error("Select Beesk as the thread list in Settings → Appearance first");
}

export function registerDispatcherCommands(commands: PluginAppCommands) {
  commands.register({
    id: "beesk-go-to-beesk",
    title: "Go to Beesk",
    defaultShortcut: GO_TO_BEESK_SHORTCUT,
    isAvailable: () => isBeeskListMounted(),
    run: () => request(BROWSER_EVENTS.goToBeesk),
  });
  commands.register({
    id: "beesk-set-dispatcher",
    title: "Set this thread as the dispatcher",
    isAvailable: ({ threadId }) => isBeeskListMounted() && threadId !== null,
    run: ({ threadId }) => {
      if (threadId !== null) request(BROWSER_EVENTS.setDispatcher, { threadId });
    },
  });
}
