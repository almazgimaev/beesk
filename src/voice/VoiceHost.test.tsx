// @vitest-environment jsdom
import { act, cleanup, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTICE_CHANNEL } from "../notify/notice";
import { useBeeskListPresence } from "../sidebar/lib/list-presence";
import { renderSlot } from "../sidebar/test-slot";
import { VOICE_CALL_CHANNEL, VOICE_REPLY_CHANNEL } from "./channels";
import { callViewListenerCount, resetCallView } from "./lib/call-store";
import { registerVoiceCommands } from "./lib/commands";
import { getVoiceActions, isVoiceEnabled, setVoiceActions, setVoiceEnabled } from "./lib/gate";
import { registerVoice } from "./lib/register";
import { VoiceControls } from "./VoiceControls";
import { VoiceHost } from "./VoiceHost";

const error = vi.fn();
vi.mock("../sidebar/lib/toast", () => ({
  toast: { error: (...args: unknown[]) => error(...args), message: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
  errorDetail: () => undefined,
}));

/** Stands in for the Beesk list: mounting it is what "Beesk is the selected list" means. */
function BeeskList({ children }: { children: ReactNode }) {
  useBeeskListPresence();
  return <>{children}</>;
}

const getUserMedia = vi.fn();
const peer = vi.fn();
const fetchSpy = vi.fn();

beforeEach(() => {
  error.mockReset();
  getUserMedia.mockReset();
  peer.mockReset();
  fetchSpy.mockReset();
  vi.stubGlobal("RTCPeerConnection", peer);
  vi.stubGlobal("fetch", fetchSpy);
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetCallView();
  setVoiceEnabled(false);
  setVoiceActions(null);
});

function Everything({ list = true }: { list?: boolean }) {
  const inner = (
    <>
      <VoiceHost />
      <VoiceControls />
    </>
  );
  return list ? <BeeskList>{inner}</BeeskList> : inner;
}

/** The voice host reads the setting from Beesk's own server, so `voiceEnabled` is answered by an RPC stub. */
const stateRpc = (settings: Record<string, string | number | boolean> | undefined) => ({
  getVoiceSettings: () => ({ enabled: settings?.voiceEnabled === true }),
});
const render = (settings: Record<string, string | number | boolean> | undefined, rpc = {}, list = true) =>
  renderSlot({ component: Everything }, { list }, { rpc: { ...stateRpc(settings), ...rpc } as never });
/** Let the host's one local settings read finish. */
const settle = () => act(async () => {});
const rpcNames = (rendered: { rpcCalls: Array<{ method?: string }> }) => rendered.rpcCalls.map((c) => c.method);

/** Records what an app registers, without drawing it. */
function recordingApp() {
  const calls: string[] = [];
  const commands: Array<Record<string, any>> = [];
  const proxy = (name: string) =>
    new Proxy(
      {},
      {
        get:
          (_t, key) =>
          (...args: unknown[]) =>
            void calls.push(
              `${name}.${String(key)}:${JSON.stringify((args[0] as { id?: string } | undefined)?.id ?? "")}`,
            ),
      },
    );
  const app = {
    slots: proxy("slots"),
    composer: proxy("composer"),
    commands: { register: (command: Record<string, any>) => void commands.push(command) },
  };
  return { app, calls, commands };
}

describe("guard: voice off has no side effects (browser)", () => {
  const off: Array<Record<string, string | number | boolean> | undefined> = [
    undefined,
    { voiceEnabled: false },
    { voiceEnabled: false, openaiApiKey: "ignored" },
  ];

  it.each(off)("no getUserMedia, no RTCPeerConnection, no fetch: %j", async (settings) => {
    const rpc = { voiceBegin: vi.fn() };
    const rendered = render(settings, rpc);
    await rendered.behavior.emitRealtime(VOICE_REPLY_CHANNEL, {});
    await rendered.behavior.emitRealtime(VOICE_CALL_CHANNEL, {});
    const { commands, app } = recordingApp();
    registerVoiceCommands(app.commands as never);
    for (const command of commands) {
      expect(command.isAvailable({ threadId: null })).toBe(false);
      await command.run({ threadId: null });
    }
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(peer).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(rpc.voiceBegin).not.toHaveBeenCalled();
  });

  it("one local settings read on mount and nothing else, even when realtime events or notices arrive", async () => {
    const rendered = render({ voiceEnabled: false });
    await settle();
    for (const channel of [VOICE_REPLY_CHANNEL, VOICE_CALL_CHANNEL, NOTICE_CHANNEL]) {
      await rendered.behavior.emitRealtime(channel, {
        id: "n",
        kind: "offer",
        title: "t",
        body: "b",
        offerFor: "x",
      });
    }
    expect(rpcNames(rendered)).toEqual(["getVoiceSettings"]);
  });

  it("no nav page and no visible content: the slots are registered but render nothing", async () => {
    const { app, calls } = recordingApp();
    registerVoice(app as never);
    expect(calls).toEqual([
      'slots.experimental_appOverlay:"beesk-voice-host"',
      'composer.customize:"beesk-voice-call"',
    ]);
    expect(calls.join(" ")).not.toMatch(/navPanel|sidebarNavigation|settingsSection|threadHeader/);
    for (const settings of off) {
      const rendered = render(settings);
      expect(rendered.container.innerHTML).toBe("");
      rendered.unmount();
    }
    // On, but another thread list is selected: still nothing is drawn.
    const elsewhere = render({ voiceEnabled: true }, {}, false);
    expect(elsewhere.container.innerHTML).toBe("");
  });

  it("no timers and no listeners beyond what an empty component costs", async () => {
    vi.useFakeTimers();
    const cost = async (
      settings: Record<string, string | number | boolean> | undefined,
      component: () => ReactNode,
    ) => {
      const win = vi.spyOn(window, "addEventListener");
      const doc = vi.spyOn(document, "addEventListener");
      const setTimeoutSpy = vi.spyOn(globalThis, "setInterval");
      const rendered = renderSlot({ component }, {}, { rpc: stateRpc(settings) as never });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      const result = {
        window: win.mock.calls.length,
        document: doc.mock.calls.length,
        intervals: setTimeoutSpy.mock.calls.length,
        timers: vi.getTimerCount(),
      };
      rendered.unmount();
      vi.restoreAllMocks();
      return result;
    };
    const baseline = await cost(undefined, () => null);
    const voiceOff = await cost({ voiceEnabled: false }, () => (
      <BeeskList>
        <VoiceHost />
        <VoiceControls />
      </BeeskList>
    ));
    expect(voiceOff).toEqual(baseline);
    expect(callViewListenerCount()).toBe(0);
    expect(isVoiceEnabled()).toBe(false);
    expect(getVoiceActions()).toBeNull();
  });
});

describe("voice on", () => {
  it("draws the call button only while Beesk is the selected list", async () => {
    const on = render({ voiceEnabled: true });
    await settle();
    expect(on.getByRole("button", { name: "Call the dispatcher" })).toBeTruthy();
    expect(isVoiceEnabled()).toBe(true);
    expect(getVoiceActions()).not.toBeNull();
    on.unmount();
    expect(isVoiceEnabled()).toBe(false);
    expect(getVoiceActions()).toBeNull();
    expect(render({ voiceEnabled: true }, {}, false).container.innerHTML).toBe("");
  });

  it("a click shows the server's English reason and never opens the microphone", async () => {
    const voiceBegin = vi.fn(async () => ({ enabled: true, ready: false, message: "Voice needs an OpenAI API key." }));
    const rendered = render({ voiceEnabled: true }, { voiceBegin });
    await settle();
    await act(async () => {
      fireEvent.click(rendered.getByRole("button", { name: "Call the dispatcher" }));
    });
    expect(voiceBegin).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("Voice needs an OpenAI API key.");
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(peer).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the commands act on the same call and are listed only while voice is on and Beesk is selected", async () => {
    const voiceBegin = vi.fn(async () => ({ enabled: true, ready: false, message: "No." }));
    const { app, commands } = recordingApp();
    registerVoiceCommands(app.commands as never);
    const [toggle, mute] = commands as [Record<string, any>, Record<string, any>];
    expect(commands.map((c) => c.id)).toEqual(["beesk-voice-toggle-call", "beesk-voice-toggle-mute"]);
    expect(commands.some((c) => "defaultShortcut" in c)).toBe(false);
    expect(toggle.isAvailable({ threadId: null })).toBe(false);

    const rendered = render({ voiceEnabled: true }, { voiceBegin });
    await settle();
    expect(toggle.isAvailable({ threadId: null })).toBe(true);
    expect(mute.isAvailable({ threadId: null })).toBe(false); // nothing to mute until a call is live
    await act(async () => {
      await toggle.run({ threadId: null });
    });
    expect(voiceBegin).toHaveBeenCalledTimes(1);
    rendered.unmount();
    expect(toggle.isAvailable({ threadId: null })).toBe(false);
  });

  it("a notice arriving without a call does nothing", async () => {
    const rendered = render({ voiceEnabled: true });
    await settle();
    await rendered.behavior.emitRealtime(NOTICE_CHANNEL, {
      id: "n",
      kind: "offer",
      title: "Dispatcher context is large",
      body: "Move the work to a fresh chat?",
      offerFor: "x",
    });
    await rendered.behavior.emitRealtime(VOICE_REPLY_CHANNEL, {});
    expect(rpcNames(rendered)).toEqual(["getVoiceSettings"]);
  });
});
