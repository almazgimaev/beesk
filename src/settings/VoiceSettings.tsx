import { useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { errorDetail, toast } from "../sidebar/lib/toast";
import { SettingRow, SettingsGroup, SettingsSection, SwitchRow, secondaryButtonClass } from "../sidebar/settings-ui";
import { Field, ResultNote, SecretInput } from "./CardField";
import type { VoiceSettingsState, VoiceSettingsUpdate, voiceRpcContract } from "../voice/contract";
import { VOICE_SETTING_DEFAULTS } from "../voice/settings";

/**
 * One guided card: switch, API key with Verify, call options, status. The key goes to the server and is stored
 * as a secret setting; this page only learns whether one is stored. Off means no microphone and no network;
 * Verify is the only request this card makes, and only when pressed.
 */
export function VoiceSettings() {
  const rpc = useRpc<typeof voiceRpcContract>();
  const [state, setState] = useState<VoiceSettingsState | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [keyResult, setKeyResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    rpc.call("getVoiceSettings", {}).then(
      (next) => !cancelled && setState(next),
      (error) => toast.error("Could not load voice settings", { description: errorDetail(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc]);

  const save = (input: VoiceSettingsUpdate) =>
    rpc.call("updateVoiceSettings", input).then(
      (next) => {
        setState(next);
        return true;
      },
      (error) => {
        toast.error("Could not save voice settings", { description: errorDetail(error) });
        return false;
      },
    );

  if (!state) return null;
  const off = !state.enabled;

  /** Saves a pasted key first, then checks the stored one. The only request this card ever makes. */
  const verify = async () => {
    setBusy(true);
    try {
      const draft = keyDraft.trim();
      if (draft) {
        if (!(await save({ apiKey: draft }))) return;
        setKeyDraft("");
      }
      setKeyResult(await rpc.call("voiceVerifyKey", {}));
    } catch (error) {
      setKeyResult({ ok: false, message: errorDetail(error) ?? "Request failed." });
    } finally {
      setBusy(false);
    }
  };

  const status = off
    ? "Off. No microphone, no network, nothing runs."
    : !state.hasApiKey
      ? "On, but there is no API key yet. Add one above."
      : "Ready. Start a call from the composer or the command palette.";

  return (
    <SettingsSection title="Voice">
      <SwitchRow
        title="Enable voice"
        description="Adds a call button to the composer and two commands (Settings → Keyboard) to talk to the dispatcher."
        checked={state.enabled}
        onChange={(checked) => {
          void save({ enabled: checked });
          if (!checked) setKeyResult(null);
        }}
      />
      <SettingRow
        title="OpenAI API key"
        description={
          state.hasApiKey
            ? "A key is stored on this machine and never shown again. Paste a new one to replace it."
            : "Required for calls. Press Verify to save and check it."
        }
        control={
          <div className="flex items-center gap-2">
            <SecretInput
              label="OpenAI API key"
              stored={state.hasApiKey}
              disabled={off || busy}
              placeholder="sk-…"
              draft={keyDraft}
              onDraft={setKeyDraft}
              onSubmit={() => void verify()}
            />
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={off || busy || (!state.hasApiKey && !keyDraft.trim())}
              onClick={() => void verify()}
            >
              Verify
            </button>
            {state.hasApiKey ? (
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={off || busy}
                onClick={() => {
                  setKeyResult(null);
                  void save({ apiKey: null });
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
        }
      >
        <ResultNote result={keyResult} />
      </SettingRow>
      <SettingsGroup title="Call options">
        <SettingRow
          title="Realtime model"
          control={
            <Field
              label="Realtime model"
              value={state.model}
              disabled={off}
              placeholder={VOICE_SETTING_DEFAULTS.model}
              onSave={(value) => void save({ model: value.trim() })}
            />
          }
        />
        <SettingRow
          title="Voice"
          control={
            <Field
              label="Voice"
              value={state.voice}
              disabled={off}
              placeholder={VOICE_SETTING_DEFAULTS.voice}
              onSave={(value) => void save({ voice: value.trim() })}
            />
          }
        />
        <SettingRow
          title="Transcription language"
          description="A language code such as en or de. Blank detects it."
          control={
            <Field
              label="Transcription language"
              value={state.language}
              disabled={off}
              placeholder="auto"
              onSave={(value) => void save({ language: value.trim() })}
            />
          }
        />
        <SettingRow
          title="Spoken lead prefix"
          description="A reply line such as “Voice: Done.” is read aloud alone. Without one, the first paragraph is read."
          control={
            <Field
              label="Spoken lead prefix"
              value={state.leadPrefix}
              disabled={off}
              placeholder={VOICE_SETTING_DEFAULTS.leadPrefix}
              onSave={(value) => void save({ leadPrefix: value.trim() })}
            />
          }
        />
        <SettingRow
          title="Maximum call length (minutes)"
          description="A call ends after this long. 1 to 240, default 60."
          control={
            <Field
              label="Maximum call length"
              value={String(state.maxCallMinutes)}
              disabled={off}
              short
              onSave={(value) => void save({ maxCallMinutes: Number(value.trim()) })}
            />
          }
        />
        <SettingRow
          title="Hang up when idle (minutes)"
          description="A call with no speech and no replies for this long ends. 1 to 60."
          control={
            <Field
              label="Idle hang-up"
              value={String(state.idleHangupMinutes)}
              disabled={off}
              short
              onSave={(value) => void save({ idleHangupMinutes: Number(value.trim()) })}
            />
          }
        />
      </SettingsGroup>
      <SettingRow title="Status" description={status} />
    </SettingsSection>
  );
}
