import type { ExperimentalThreadRowMetadataProps } from "@get-bb/plugin-sdk/app";
import { TASK_COLOR_NAMES, type ColorEntry } from "./palette";

type TaskDotData = Record<string, ColorEntry | null> | undefined;

/** A coloured dot under the title of a task thread. Threads without a colour (or with a released one) get nothing. */
export function TaskDot({
  thread,
  data,
  inline = false,
}: ExperimentalThreadRowMetadataProps<TaskDotData> & { inline?: boolean }) {
  const entry = data?.[thread.id];
  if (!entry || entry.archived) return null;
  const name = TASK_COLOR_NAMES[entry.color];
  return (
    <span
      className={inline ? "beesk-task-dot-wrap beesk-task-dot-inline" : "beesk-task-dot-wrap"}
      data-beesk-task-color={entry.color}
      title={`Task · ${name}`}
      role="img"
      aria-label={`Task colour: ${name}`}
    >
      <span className="beesk-task-dot" />
    </span>
  );
}
