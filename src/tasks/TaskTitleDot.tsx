import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useTaskColors } from "./bb-sdk";
import { TaskDot } from "./TaskDot";

/**
 * The task dot for Beesk's own rows. bb draws `experimental_threadRowMetadata` only in its native
 * list, so the Beesk list draws the same dot itself, in front of the title. Top-level threads
 * never have a colour and ask for nothing.
 */
export function TaskTitleDot({ thread }: { thread: PluginSidebarThread }) {
  const data = useTaskColors(thread.parentThreadId ? [thread.id] : []);
  return <TaskDot thread={thread} data={data} inline />;
}
