import type { PluginAppCommands } from "@get-bb/plugin-sdk/app";
import { isBeeskListMounted } from "../../sidebar/lib/list-presence";
import { getCallView } from "./call-store";
import { getVoiceActions, isVoiceEnabled } from "./gate";

/**
 * Palette commands for the voice call. Real bb commands: listed only while voice is on and the Beesk list is
 * selected, so an unselected or disabled Beesk claims no chord. None has a default shortcut (the earlier
 * handsfree plugins owned Mod+Shift+H and Mod+Shift+U); bind them in Settings → Keyboard.
 */
const voiceAvailable = () => isVoiceEnabled() && isBeeskListMounted();

export function registerVoiceCommands(commands: PluginAppCommands) {
  commands.register({
    id: "beesk-voice-toggle-call",
    title: "Voice: start or end the dispatcher call",
    isAvailable: voiceAvailable,
    run: () => getVoiceActions()?.toggle(),
  });
  commands.register({
    id: "beesk-voice-toggle-mute",
    title: "Voice: mute or unmute the microphone",
    isAvailable: () => voiceAvailable() && getCallView().phase === "live",
    run: () => getVoiceActions()?.mute(),
  });
}
