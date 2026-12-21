import type { PluginAppCommands } from "@get-bb/plugin-sdk/app";
import { SECTIONS } from "./groups-source";
import { isBeeskListMounted } from "../sidebar/lib/list-presence";
import { getStripState, isStripMounted, setStripState } from "./lib/strip-store";

/**
 * Palette commands for the header strip. They are available only in a chat that
 * shows the strip (the dispatcher), and none has a default shortcut: the old
 * task-colors plugin owns Alt+Shift+L and Alt+Shift+S, and a second owner of a
 * chord would be a collision. Titles use the default group names; the strip itself shows the user's labels. Bind them in Settings → Keyboard if you want keys.
 */
export function registerTaskCommands(commands: PluginAppCommands) {
  const inTaskChat = ({ threadId }: { threadId: string | null }) => isBeeskListMounted() && isStripMounted(threadId);
  commands.register({
    id: "beesk-tasks-toggle-list",
    title: "Tasks: toggle full list",
    isAvailable: inTaskChat,
    run: () => setStripState({ expanded: !getStripState().expanded }),
  });
  commands.register({
    id: "beesk-tasks-switch-group",
    title: "Tasks: switch group",
    isAvailable: inTaskChat,
    run: () => setStripState({ section: getStripState().section === "work" ? "personal" : "work" }),
  });
  for (const section of SECTIONS) {
    commands.register({
      id: `beesk-tasks-show-${section}`,
      title: section === "work" ? "Tasks: show the first group (Work)" : "Tasks: show the second group (Personal)",
      isAvailable: inTaskChat,
      run: () => setStripState({ section }),
    });
  }
}
