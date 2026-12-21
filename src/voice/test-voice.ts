import { randomUUID } from "node:crypto";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { vi } from "vitest";
import { createFakePluginHost } from "../sidebar/test-server";
import { seedSecrets } from "../secrets/test-secrets";
import { createVoiceServer, type VoiceDispatcher } from "./server-voice";

export const DISPATCHER = "dispatcher-thread";

interface VoiceFixtureOptions {
  settings?: Record<string, string | number | boolean>;
  /** Keep every setting as an old host setting, to exercise the one-time migration. */
  legacy?: boolean;
  dispatcher?: Partial<VoiceDispatcher>;
}

/** The voice server on a fake host, with a recording stand-in for the dispatcher module. */
export async function voiceFixture(options: VoiceFixtureOptions = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const route = { thread: DISPATCHER, notice: "none", phase: "ready" };
  const dispatcher: VoiceDispatcher = {
    thread: () => DISPATCHER,
    deliver: async (text) => {
      calls.push(["deliver", text]);
      return true;
    },
    route: () => route,
    choice: async (thread, action) => {
      calls.push(["choice", thread, action]);
      return action === "transfer" ? "Transfer requested." : "Staying in this chat.";
    },
    cancel: async () => {
      calls.push(["cancel"]);
      return "Transfer cancelled.";
    },
    ...options.dispatcher,
  };
  // The API key is in the secret store and the rest is kv state, as the card writes it. `legacy: true` leaves the
  // old host-setting keys in place for the one-time migration.
  const { openaiApiKey, ...plain } = options.settings ?? {};
  const { bb, harness } = createFakePluginHost({
    pluginId: "beesk",
    settings: options.legacy ? options.settings : {},
  });
  if (!options.legacy) {
    await seedSecrets(bb, openaiApiKey === undefined ? {} : { openaiApiKey: String(openaiApiKey) });
    await bb.storage.kv.set("voice.settings", {
      ...(plain.voiceEnabled !== undefined && { enabled: plain.voiceEnabled }),
      ...(plain.voiceModel !== undefined && { model: plain.voiceModel }),
      ...(plain.voiceName !== undefined && { voice: plain.voiceName }),
      ...(plain.voiceLanguage !== undefined && { language: plain.voiceLanguage }),
      ...(plain.voiceLeadPrefix !== undefined && { leadPrefix: plain.voiceLeadPrefix }),
      ...(plain.voiceMaxCallMinutes !== undefined && { maxCallMinutes: plain.voiceMaxCallMinutes }),
      ...(plain.voiceIdleHangupMinutes !== undefined && { idleHangupMinutes: plain.voiceIdleHangupMinutes }),
    });
    await bb.storage.kv.set("voice.settings.migrated", true);
  }
  const voice = createVoiceServer(bb, dispatcher);
  bb.rpc.register(voice.contract, voice.handlers as never);
  await voice.handlers.getVoiceSettings({}); // settle the start-up read and migration

  const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response("v=0\r\nanswer"));
  vi.stubGlobal("fetch", fetchMock);

  return {
    bb,
    harness,
    calls,
    route,
    fetchMock,
    rpc: (method: string, input?: unknown) => harness.behavior.callRpc(method, input),
    session: () => randomUUID(),
    signals: (channel: string) => harness.inspection.realtimeSignals.filter((signal) => signal.channel === channel),
    idle: (text: string | null, id = DISPATCHER) =>
      harness.behavior.emitThreadEvent("thread.idle", {
        thread: makeThreadResponse({ id, status: "idle" }),
        lastAssistantText: text,
      }),
    dispose: () => harness.lifecycle.dispose(),
  };
}

export type VoiceFixture = Awaited<ReturnType<typeof voiceFixture>>;

export const ON = { voiceEnabled: true, openaiApiKey: "sk-test-key" } as const;
