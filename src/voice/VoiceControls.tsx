import { useSyncExternalStore } from "react";
import { useBeeskListMounted } from "../sidebar/lib/list-presence";
import { MicIcon, StopIcon, WaveformIcon } from "./icons";
import { useCallView } from "./lib/call-store";
import { getVoiceActions, isVoiceEnabled, subscribeVoiceEnabled } from "./lib/gate";
import "./voice.css";

function CallControls() {
  const { phase, muted, activity } = useCallView();
  const mic = muted ? "Unmute microphone" : "Mute microphone";
  const status =
    activity === "dispatcher"
      ? "The dispatcher is speaking"
      : activity === "you"
        ? "Listening"
        : muted
          ? "Microphone is muted"
          : "Connected";
  const label = phase === "connecting" ? "Cancel connecting" : "Call the dispatcher";

  if (phase !== "live") {
    return (
      <span className="beesk-voice">
        <button type="button" onClick={() => getVoiceActions()?.toggle()} aria-label={label} title={label}>
          <WaveformIcon />
        </button>
      </span>
    );
  }
  return (
    <span className="beesk-voice live">
      <button type="button" onClick={() => getVoiceActions()?.mute()} aria-pressed={muted} aria-label={mic} title={mic}>
        <MicIcon slashed={muted} />
      </button>
      <span className={`beesk-voice-wave ${activity}`} title={status} aria-label={status}>
        <WaveformIcon />
      </span>
      <button type="button" onClick={() => getVoiceActions()?.toggle()} aria-label="End call" title="End call">
        <StopIcon />
      </button>
    </span>
  );
}

/** Only mounted with the Beesk list selected: another list, or a look at it elsewhere, draws nothing. */
function WithList() {
  return useBeeskListMounted() ? <CallControls /> : null;
}

/**
 * The composer's call button. With voice off it renders nothing: it only follows the flag the voice host
 * mirrors from the setting.
 */
export function VoiceControls() {
  const enabled = useSyncExternalStore(subscribeVoiceEnabled, isVoiceEnabled, () => false);
  return enabled ? <WithList /> : null;
}
