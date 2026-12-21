import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import type { DispatcherControlValues, dispatcherRpcContract } from "../dispatcher/contract";
import {
  DEFAULT_CHILD_INSTRUCTIONS,
  DEFAULT_DISPATCHER_INSTRUCTIONS,
  DEFAULT_ROTATION_LIMIT,
  HANDOFF_NOTE_MAX_LENGTH,
  INSTRUCTIONS_MAX_LENGTH,
} from "../dispatcher/control";
import { errorDetail, toast } from "../sidebar/lib/toast";
import { SettingRow, SettingsGroup, SwitchRow } from "../sidebar/settings-ui";

const inputClass =
  "h-8 w-40 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const areaClass =
  "w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-xs leading-5 text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

type Control = DispatcherControlValues;

/** Text and number fields keep a local draft and save on blur; blank means "use the default". */
function TextField({
  label,
  value,
  placeholder,
  onSave,
  numeric = false,
  disabled = false,
}: {
  label: string;
  value: string;
  placeholder?: string;
  numeric?: boolean;
  disabled?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      aria-label={label}
      className={inputClass}
      inputMode={numeric ? "numeric" : undefined}
      disabled={disabled}
      placeholder={placeholder}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && onSave(draft)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

function TextArea({
  label,
  value,
  placeholder,
  maxLength,
  disabled = false,
  onSave,
}: {
  label: string;
  value: string;
  placeholder?: string;
  maxLength: number;
  disabled?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <textarea
      aria-label={label}
      className={areaClass}
      rows={4}
      disabled={disabled}
      maxLength={maxLength}
      placeholder={placeholder}
      spellCheck={false}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && onSave(draft)}
    />
  );
}

type ControlState = { enabled: boolean; settings: Control };

/**
 * Dispatcher control: the handoff to a fresh chat, reminders, auto-compact and the agent text. Everything
 * here acts only once a dispatcher is chosen. One load and one save serve both the Dispatcher section
 * (handoff, workers, instructions) and the Notifications section (reminders).
 */
export function useDispatcherControl() {
  const rpc = useRpc<typeof dispatcherRpcContract>();
  const [state, setState] = useState<ControlState | null>(null);

  useEffect(() => {
    let cancelled = false;
    rpc.call("getDispatcherControl", {}).then(
      (next) => !cancelled && setState(next),
      (error) => toast.error("Could not load dispatcher control settings", { description: errorDetail(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc]);

  const save = (input: Partial<Control>) =>
    rpc.call("updateDispatcherControl", input).then(setState, (error) => {
      toast.error("Could not save dispatcher control settings", { description: errorDetail(error) });
    });
  return { state, save };
}
export type DispatcherControl = ReturnType<typeof useDispatcherControl>;

const blankToNull = (value: string) => value.trim() || null;
const toInt = (value: string): number | null => {
  const parsed = Number.parseInt(value.replace(/[\s,_]/g, ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
};

/** The groups that go inside the Dispatcher section: handoff, worker threads, agent instructions. */
export function DispatcherControlGroups({ control }: { control: DispatcherControl }) {
  const { state, save } = control;
  if (!state) return null;
  const { settings, enabled } = state;
  return (
    <>
      <SettingsGroup title="Control">
        <SettingRow
          title="Status"
          description={
            enabled
              ? "Active for the current dispatcher."
              : "Off until a dispatcher is chosen. Nothing below runs, and no timer is started, without one."
          }
        />
      </SettingsGroup>
      <SettingsGroup title="Handoff to a fresh chat">
        <SwitchRow
          title="Offer a handoff when the dispatcher's context is large"
          description="A popup offers Transfer or Later once per dispatcher. Nothing is sent to a model until you accept (popup button or `bb beesk dispatcher transfer`)."
          checked={settings.rotationEnabled}
          onChange={(checked) => void save({ rotationEnabled: checked })}
        />
        <SettingRow
          title="Context threshold (tokens)"
          description={`Blank uses ${DEFAULT_ROTATION_LIMIT.toLocaleString("en-US")}, or 80% of the model window when the window is not larger.`}
          control={
            <TextField
              label="Context threshold in tokens"
              numeric
              disabled={!settings.rotationEnabled}
              value={settings.rotationThresholdTokens === null ? "" : String(settings.rotationThresholdTokens)}
              placeholder="Default"
              onSave={(value) => void save({ rotationThresholdTokens: value.trim() ? toInt(value) : null })}
            />
          }
        />
        <SettingRow
          title="Provider and model for the new chat"
          description="Blank uses the current dispatcher's. A provider needs a model."
        >
          <div className="flex flex-wrap items-center gap-3">
            <TextField
              label="Rotation provider"
              disabled={!settings.rotationEnabled}
              value={settings.rotationProvider ?? ""}
              placeholder="Provider"
              onSave={(value) => void save({ rotationProvider: blankToNull(value) })}
            />
            <TextField
              label="Rotation model"
              disabled={!settings.rotationEnabled}
              value={settings.rotationModel ?? ""}
              placeholder="Model"
              onSave={(value) => void save({ rotationModel: blankToNull(value) })}
            />
          </div>
        </SettingRow>
        <SettingRow
          title="Handoff note"
          description="Extra text added to the new chat's first prompt, for example which files it should read before it confirms."
        >
          <TextArea
            label="Handoff note"
            disabled={!settings.rotationEnabled}
            value={settings.handoffNote}
            maxLength={HANDOFF_NOTE_MAX_LENGTH}
            onSave={(value) => void save({ handoffNote: value.trim() })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Worker threads">
        <SwitchRow
          title="Auto-compact long-running child threads"
          description="Compacts descendants of the dispatcher when their context is large. Compaction spends model tokens, so this is off by default."
          checked={settings.autoCompactChildren}
          onChange={(checked) => void save({ autoCompactChildren: checked })}
        />
      </SettingsGroup>
      <SettingsGroup title="Agent instructions">
        <SettingRow
          title="Dispatcher instructions"
          description="Given to the dispatcher thread. Blank restores the built-in text (shown as the placeholder)."
        >
          <TextArea
            label="Dispatcher instructions"
            value={settings.dispatcherInstructions ?? ""}
            placeholder={DEFAULT_DISPATCHER_INSTRUCTIONS}
            maxLength={INSTRUCTIONS_MAX_LENGTH}
            onSave={(value) => void save({ dispatcherInstructions: blankToNull(value) })}
          />
        </SettingRow>
        <SettingRow
          title="Child thread instructions"
          description="Given to every thread that has a parent. Blank restores the built-in text."
        >
          <TextArea
            label="Child thread instructions"
            value={settings.childInstructions ?? ""}
            placeholder={DEFAULT_CHILD_INSTRUCTIONS}
            maxLength={INSTRUCTIONS_MAX_LENGTH}
            onSave={(value) => void save({ childInstructions: blankToNull(value) })}
          />
        </SettingRow>
      </SettingsGroup>
    </>
  );
}

/** The in-app reminder rows, shown in the Notifications section next to Telegram. */
export function ReminderGroup({ control }: { control: DispatcherControl }) {
  const { state, save } = control;
  if (!state) return null;
  const { settings } = state;
  return (
    <SettingsGroup title="Reminders">
      <SwitchRow
        title="Remind me about threads that need me"
        description="A thread that asks a question, fails, or finishes with a reply is queued. If it still needs you after the delay, one popup lists them. Blocked and failed threads also pop up at once."
        checked={settings.remindersEnabled}
        onChange={(checked) => void save({ remindersEnabled: checked })}
      />
      <SettingRow
        title="Reminder delay (minutes)"
        control={
          <TextField
            label="Reminder delay in minutes"
            numeric
            disabled={!settings.remindersEnabled}
            value={String(settings.reminderDelayMinutes)}
            onSave={(value) => {
              const minutes = toInt(value);
              if (minutes !== null) void save({ reminderDelayMinutes: minutes });
            }}
          />
        }
      />
      <SwitchRow
        title="Also send desktop notifications"
        description="Uses the bundled push-notifications plugin when it is installed. BB may already notify you about questions and errors, so this is off by default."
        checked={settings.desktopNotifications}
        onChange={(checked) => void save({ desktopNotifications: checked })}
      />
    </SettingsGroup>
  );
}
