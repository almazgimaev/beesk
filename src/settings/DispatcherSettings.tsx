import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, type ReactNode } from "react";
import type { DispatcherGroups } from "../dispatcher/contract";
import { GROUP_LABEL_MAX_LENGTH, type TaskGroup } from "../dispatcher/groups";
import type { dispatcherRpcContract } from "../dispatcher/contract";
import { errorDetail, toast } from "../sidebar/lib/toast";
import { SettingRow, SettingsSection, SettingsSelect, secondaryButtonClass } from "../sidebar/settings-ui";

const inputClass =
  "h-8 w-40 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring";

/**
 * The dispatcher section: which thread the Beesk tab opens, what the two task groups
 * under it are called, and where a child without an explicit group goes.
 * The dispatcher is chosen with the "Set this thread as the dispatcher"
 * command or `bb beesk dispatcher set <thread-id>`; it is never preset.
 */
export function DispatcherSettings({ children }: { children?: ReactNode }) {
  const rpc = useRpc<typeof dispatcherRpcContract>();
  const [state, setState] = useState<DispatcherGroups | null>(null);
  const [labels, setLabels] = useState({ work: "", personal: "" });

  const apply = (next: DispatcherGroups) => {
    setState(next);
    setLabels(next.labels);
  };
  useEffect(() => {
    let cancelled = false;
    rpc.call("getDispatcherGroups", {}).then(
      (next) => {
        if (!cancelled) apply(next);
      },
      (error) => toast.error("Could not load dispatcher settings", { description: errorDetail(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc]);

  const save = (input: { labels?: DispatcherGroups["labels"]; defaultGroup?: TaskGroup }) =>
    rpc.call("updateDispatcherSettings", input).then(apply, (error) => {
      toast.error("Could not save dispatcher settings", { description: errorDetail(error) });
      if (state) setLabels(state.labels);
    });

  const saveLabels = () => {
    const next = { work: labels.work.trim(), personal: labels.personal.trim() };
    if (!state || !next.work || !next.personal) {
      if (state) setLabels(state.labels);
      return;
    }
    if (next.work !== state.labels.work || next.personal !== state.labels.personal) void save({ labels: next });
  };

  if (!state) return null;
  return (
    <SettingsSection title="Dispatcher">
      <SettingRow
        title="Current dispatcher"
        description="The Beesk tab and Go to Beesk open this thread. Choose it with the command “Set this thread as the dispatcher” or `bb beesk dispatcher set <thread-id>`."
        control={
          state.thread ? (
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() =>
                void rpc
                  .call("setDispatcher", { threadId: null })
                  .then(apply, (error) =>
                    toast.error("Could not clear the dispatcher", { description: errorDetail(error) }),
                  )
              }
            >
              Clear
            </button>
          ) : (
            <span className="text-xs text-muted-foreground">None</span>
          )
        }
      >
        {state.thread ? <code className="text-xs text-muted-foreground">{state.thread}</code> : null}
      </SettingRow>
      <SettingRow
        title="Group names"
        description="The two groups shown under the dispatcher. Assign a child with `bb beesk dispatcher task-group <thread-id> work|personal|auto`."
      >
        <div className="flex flex-wrap items-center gap-3">
          {(["work", "personal"] as const).map((group) => (
            <input
              key={group}
              aria-label={group === "work" ? "First group name" : "Second group name"}
              className={inputClass}
              maxLength={GROUP_LABEL_MAX_LENGTH}
              value={labels[group]}
              onChange={(event) => setLabels((current) => ({ ...current, [group]: event.target.value }))}
              onBlur={saveLabels}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          ))}
        </div>
      </SettingRow>
      <SettingRow
        title="Group for tasks without one"
        description="Children of the dispatcher that have no explicit group go here."
        control={
          <SettingsSelect
            aria-label="Group for tasks without one"
            value={state.defaultGroup}
            onChange={(event) => void save({ defaultGroup: event.target.value as TaskGroup })}
          >
            <option value="work">{state.labels.work}</option>
            <option value="personal">{state.labels.personal}</option>
          </SettingsSelect>
        }
      />
      {children}
    </SettingsSection>
  );
}
