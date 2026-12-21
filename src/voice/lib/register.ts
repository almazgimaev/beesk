import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { VoiceControls } from "../VoiceControls";
import { VoiceHost } from "../VoiceHost";
import { registerVoiceCommands } from "./commands";

/**
 * Everything voice adds to the app. The slots are registered statically, but each renders nothing while voice
 * is off. There is no nav page: the dispatcher overview is part of the core Beesk tab.
 */
export function registerVoice(app: Pick<PluginAppBuilder, "slots" | "composer" | "commands">) {
  app.slots.experimental_appOverlay({ id: "beesk-voice-host", component: VoiceHost });
  app.composer.customize({
    id: "beesk-voice-call",
    scopes: ["thread", "new-thread"],
    actions: [{ id: "voice", component: VoiceControls }],
  });
  registerVoiceCommands(app.commands);
}
