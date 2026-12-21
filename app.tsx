// Beesk: a shelved thread list, a dispatcher tab in the thread header, task colours, and a settings page.
// Every surface draws only while Beesk is the picked provider of its exclusive slot.
import type { ComponentProps } from "react";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import "./src/sidebar/theme.css";
import "./src/tasks/tasks.css";
import { DispatcherTab } from "./src/dispatcher/DispatcherTab";
import { registerDispatcherCommands } from "./src/dispatcher/commands";
import { GoToBeesk } from "./src/dispatcher/GoToBeesk";
import { NoticeOverlay } from "./src/notify/NoticeOverlay";
import { SidebarSettings } from "./src/settings/SidebarSettings";
import { useBeeskListPresence } from "./src/sidebar/lib/list-presence";
import { registerSnoozeCommands } from "./src/sidebar/lib/snooze-commands";
import { ThreadInbox } from "./src/sidebar/ThreadInbox";
import { registerTaskCommands } from "./src/tasks/commands";
import { TaskBlock } from "./src/tasks/TaskBlock";
import { TaskStrip } from "./src/tasks/TaskStrip";
import { registerVoice } from "./src/voice/lib/register";

/** The thread list slot: mounted only while Beesk is the selected list. */
function BeeskList(props: ComponentProps<typeof ThreadInbox>) {
  useBeeskListPresence();
  return (
    <>
      <GoToBeesk />
      <ThreadInbox {...props} />
    </>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "beesk-settings", component: SidebarSettings });

  // In-app popups for reminders, errors and transfer offers. Draws nothing until the server sends a notice,
  // and the server sends none while no dispatcher is chosen.
  app.slots.experimental_appOverlay({ id: "beesk-notices", component: NoticeOverlay });

  app.slots.experimental_threadHeaderTitle({ id: "beesk-dispatcher-tab", component: DispatcherTab });

  app.slots.experimental_threadList({
    id: "beesk-list",
    title: "Beesk",
    description: "Shelves, project filtering, manual ordering, and the dispatcher's Work and Personal groups.",
    component: BeeskList,
  });

  // Task colours: ```task blocks, and the Work/Personal strip under the dispatcher's header. The row dot is drawn by Beesk's own rows (no native row-metadata slot: bb draws that only when Beesk is not the selected list).
  app.slots.experimental_codeFenceRenderer({ id: "beesk-task-block", languages: ["task"], component: TaskBlock });
  app.slots.experimental_threadHeaderRow({ id: "beesk-task-strip", order: 0, component: TaskStrip });

  // Palette commands act on the thread in view, so a thread can be snoozed or
  // made the dispatcher without finding its row.
  registerSnoozeCommands(app.commands);
  registerDispatcherCommands(app.commands);
  registerTaskCommands(app.commands);

  // Voice (handsfree) is opt-in: its slots render nothing and its commands are hidden until it is enabled.
  registerVoice(app);
});
