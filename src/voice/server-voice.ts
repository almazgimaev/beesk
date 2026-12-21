import type { BbPluginApi, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import {
  VOICE_CALL_CHANNEL,
  VOICE_ENABLED_CHANNEL,
  VOICE_REPLY_CHANNEL,
  VOICE_SESSION_ENDED_MESSAGE,
} from "./channels";
import { voiceRpcContract, type VoiceSettingsState } from "./contract";
import { makeCall, matchIntent, spokenReply } from "./relay";
import { exchangeOffer, verifyApiKey } from "./server-exchange";
import { VOICE_SETTING_DEFAULTS, readStoredVoice, voiceLegacyDescriptors } from "./settings";
import { createSecretStore, type SecretStore } from "../secrets/server-secrets";
import { createKvSettings, migrateLegacySettings } from "../settings/kv-settings";

export const VOICE_DISABLED_MESSAGE = "Voice is off. Turn it on in Settings → Beesk → Voice.";
export const VOICE_NO_KEY_MESSAGE = "Voice needs an OpenAI API key. Add it in Settings → Beesk → Voice.";
export const VOICE_NO_DISPATCHER_MESSAGE = "Choose a dispatcher thread first, then start the call.";
export const VOICE_CANCELLED_MESSAGE = "That call was cancelled.";
export const VOICE_ALREADY_CONNECTED_MESSAGE = "This call is already connected.";

/** How many ended session ids are remembered, so a late `begin` for a cancelled call is refused. */
const TOMBSTONES = 64;
const MINUTE_MS = 60_000;
const KV_SETTINGS = "voice.settings";
const KV_MIGRATED = "voice.settings.migrated";

/** What voice needs from the dispatcher module. Narrow on purpose: voice never reaches into its internals. */
export interface VoiceDispatcher {
  /** The chosen dispatcher thread, or null. */
  thread(): string | null;
  /** Hand a message to the dispatcher (held during a handoff). False when dispatcher control is off. */
  deliver(text: string): Promise<boolean>;
  route(): { thread: string; notice: string; phase: string } | null;
  choice(thread: string, action: "transfer" | "later"): Promise<string>;
  cancel(): Promise<string>;
}

/**
 * Voice (handsfree) backend. Off means off: every RPC checks the setting first, `begin` creates nothing while
 * off or unconfigured, no timer exists, and the only network call is the SDP exchange of a started call.
 * The API key is kept in the server-side secret store; it is read here and never leaves the server.
 */
export function createVoiceServer(
  bb: BbPluginApi,
  dispatcher: VoiceDispatcher,
  options: { freshInstall?: boolean; secrets?: SecretStore } = {},
) {
  const secrets = options.secrets ?? createSecretStore(bb, { freshInstall: options.freshInstall });
  const stored = createKvSettings(bb, KV_SETTINGS, readStoredVoice);
  // Builds before the kv store kept these as host settings: copy them once, then forget them.
  const migrated = migrateLegacySettings(
    bb,
    KV_MIGRATED,
    voiceLegacyDescriptors,
    async (old) => {
      await stored.set({
        enabled: old.voiceEnabled,
        model: old.voiceModel,
        voice: old.voiceName,
        language: old.voiceLanguage,
        leadPrefix: old.voiceLeadPrefix,
        maxCallMinutes: old.voiceMaxCallMinutes,
        idleHangupMinutes: old.voiceIdleHangupMinutes,
      });
    },
    options.freshInstall,
  ).catch((error) => bb.log.warn(`Voice settings were not migrated: ${String(error)}`));

  const config = async () => {
    await migrated;
    const [own, apiKey] = await Promise.all([stored.get(), secrets.get("openaiApiKey")]);
    return { ...own, apiKey: apiKey ?? "" };
  };

  const stateOf = (c: Awaited<ReturnType<typeof config>>): VoiceSettingsState => ({
    enabled: c.enabled,
    hasApiKey: c.apiKey !== "",
    model: c.model,
    voice: c.voice,
    language: c.language,
    leadPrefix: c.leadPrefix,
    maxCallMinutes: c.maxCallMinutes,
    idleHangupMinutes: c.idleHangupMinutes,
  });

  type Call = ReturnType<typeof makeCall>;
  let active: { id: string; call: Call; connecting: boolean } | undefined;
  const ended: string[] = [];

  /** End a session explicitly and remember its id: a `begin` that arrives afterwards is refused. */
  const endSession = (id: string) => {
    if (active?.id === id) active = undefined;
    if (!ended.includes(id)) {
      ended.push(id);
      if (ended.length > TOMBSTONES) ended.shift();
    }
  };
  const endActive = () => {
    if (active) endSession(active.id);
  };

  const sessionOf = (id: string) => {
    if (!active || active.id !== id) throw new Error(VOICE_SESSION_ENDED_MESSAGE);
    return active;
  };
  const current = (id: string): Call => sessionOf(id).call;

  /** Queue a passage for the call to read and tell the browser to fetch it. */
  const speak = (text: string) => {
    if (!active || !text.trim()) return false;
    active.call.replies.push(text);
    bb.realtime.publish(VOICE_REPLY_CHANNEL, {});
    return true;
  };

  /** Spoken equivalents of the dispatcher's transfer, later and cancel; anything else goes to the dispatcher. */
  async function relay(text: string) {
    const intent = matchIntent(text);
    const route = dispatcher.route();
    if (intent && route) {
      if (intent !== "cancel" && route.notice === "offered" && route.phase === "ready") {
        speak(await dispatcher.choice(route.thread, intent));
        return;
      }
      if (intent === "cancel" && route.phase !== "ready") {
        speak(await dispatcher.cancel());
        return;
      }
    }
    if (!(await dispatcher.deliver(text))) {
      throw new Error("Dispatcher control is off. Choose a dispatcher first.");
    }
  }

  async function enabledConfig() {
    const c = await config();
    if (!c.enabled) {
      endActive();
      throw new Error(VOICE_DISABLED_MESSAGE);
    }
    return c;
  }

  const handlers: PluginRpcHandlers<typeof voiceRpcContract> = {
    async getVoiceSettings() {
      return stateOf(await config());
    },
    async updateVoiceSettings(input) {
      await migrated;
      if (input.apiKey !== undefined) await secrets.set("openaiApiKey", input.apiKey);
      await stored.set({
        ...(input.enabled !== undefined && { enabled: input.enabled }),
        ...(input.model !== undefined && { model: input.model || VOICE_SETTING_DEFAULTS.model }),
        ...(input.voice !== undefined && { voice: input.voice || VOICE_SETTING_DEFAULTS.voice }),
        ...(input.language !== undefined && { language: input.language }),
        ...(input.leadPrefix !== undefined && { leadPrefix: input.leadPrefix || VOICE_SETTING_DEFAULTS.leadPrefix }),
        ...(input.maxCallMinutes !== undefined && { maxCallMinutes: input.maxCallMinutes }),
        ...(input.idleHangupMinutes !== undefined && { idleHangupMinutes: input.idleHangupMinutes }),
      });
      const next = await config();
      if (!next.enabled) endActive();
      return stateOf(next);
    },
    async voiceVerifyKey() {
      const c = await config();
      if (!c.enabled) return { ok: false, message: VOICE_DISABLED_MESSAGE };
      if (!c.apiKey) return { ok: false, message: VOICE_NO_KEY_MESSAGE };
      return verifyApiKey(c.apiKey);
    },
    async voiceBegin({ sessionId }) {
      const refuse = (enabled: boolean, message: string) => ({
        enabled,
        ready: false,
        message,
        maxCallMs: 0,
        idleHangupMs: 0,
      });
      const c = await config();
      if (!c.enabled) {
        endActive();
        return refuse(false, VOICE_DISABLED_MESSAGE);
      }
      if (ended.includes(sessionId)) return refuse(true, VOICE_CANCELLED_MESSAGE);
      if (!c.apiKey) return refuse(true, VOICE_NO_KEY_MESSAGE);
      if (dispatcher.thread() === null) return refuse(true, VOICE_NO_DISPATCHER_MESSAGE);
      if (active?.id !== sessionId) {
        endActive(); // a new call replaces the old one explicitly
        active = { id: sessionId, call: makeCall(relay), connecting: false };
      }
      bb.realtime.publish(VOICE_CALL_CHANNEL, {});
      return {
        enabled: true,
        ready: true,
        message: "",
        maxCallMs: c.maxCallMinutes * MINUTE_MS,
        idleHangupMs: c.idleHangupMinutes * MINUTE_MS,
      };
    },
    voiceEnd({ sessionId }) {
      endSession(sessionId);
      return { ok: true as const };
    },
    async voiceConnect({ sessionId, offer }) {
      const c = await enabledConfig();
      const session = sessionOf(sessionId);
      if (!c.apiKey) throw new Error(VOICE_NO_KEY_MESSAGE);
      if (session.connecting) throw new Error(VOICE_ALREADY_CONNECTED_MESSAGE);
      session.connecting = true;
      try {
        const answer = await exchangeOffer(offer, {
          apiKey: c.apiKey,
          model: c.model,
          voice: c.voice,
          language: c.language,
        });
        current(sessionId);
        return { answer };
      } catch (error) {
        session.connecting = false; // the exchange failed: the browser may try again
        throw error;
      }
    },
    async voiceDeliver({ sessionId, id, text }) {
      await enabledConfig();
      return { sent: await current(sessionId).deliverOnce(id, text) };
    },
    async voiceReplies({ sessionId, after }) {
      await enabledConfig();
      return { texts: current(sessionId).replies.slice(after) };
    },
  };

  // The dispatcher's own replies are read aloud while a call is live. The SDK cannot remove a thread-event
  // listener, so none is added until voice is first turned on: with voice off from the start there is none.
  // Once added it returns at once unless a call is live.
  let listening = false;
  const listen = () => {
    if (listening) return;
    listening = true;
    bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
      if (!active || thread.id !== dispatcher.thread() || !lastAssistantText?.trim()) return;
      try {
        const c = await config();
        if (!c.enabled) {
          endActive();
          return;
        }
        const text = spokenReply(lastAssistantText, c.leadPrefix);
        if (text) speak(text);
      } catch (error) {
        bb.log.warn(`Voice could not queue a reply: ${String(error)}`);
      }
    });
  };
  stored.onChange((next) => {
    if (next.enabled) listen();
    else endActive();
    bb.realtime.publish(VOICE_ENABLED_CHANNEL, {});
  });
  void config().then(
    (values) => {
      if (values.enabled) listen();
    },
    (error) => bb.log.warn(`Voice could not read its settings: ${String(error)}`),
  );

  return { contract: voiceRpcContract, handlers };
}
