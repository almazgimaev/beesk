// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_SESSION_ENDED_MESSAGE } from "../channels";
import { createCallController, type CallRpc } from "./call";
import { getCallView, resetCallView } from "./call-store";

class FakeChannel {
  readyState: "connecting" | "open" | "closed" = "open";
  sent: Array<Record<string, any>> = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  send = (data: string) => void this.sent.push(JSON.parse(data));
  close = () => {
    this.readyState = "closed";
  };
  emit(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

class FakePeer {
  static all: FakePeer[] = [];
  channel = new FakeChannel();
  iceGatheringState = "complete";
  connectionState = "new";
  localDescription = { sdp: "v=0\r\noffer" };
  remote: unknown;
  closed = false;
  ontrack: unknown;
  onconnectionstatechange: (() => void) | null = null;
  tracks: unknown[] = [];
  constructor() {
    FakePeer.all.push(this);
  }
  createDataChannel = () => this.channel;
  createOffer = async () => ({ type: "offer", sdp: "v=0\r\noffer" });
  setLocalDescription = async () => undefined;
  setRemoteDescription = async (value: unknown) => {
    this.remote = value;
  };
  addTrack = (track: unknown) => void this.tracks.push(track);
  addEventListener = () => undefined;
  removeEventListener = () => undefined;
  close = () => {
    this.closed = true;
  };
}

const track = () => ({ enabled: true, stop: vi.fn() });
let stream: { getTracks: () => unknown[]; getAudioTracks: () => unknown[] };
let tracks: ReturnType<typeof track>[];
let getUserMedia: ReturnType<typeof vi.fn>;

const LIMITS = { maxCallMs: 30 * 60_000, idleHangupMs: 5 * 60_000 };
type Begun = Awaited<ReturnType<CallRpc["begin"]>>;
const uiMock = () => ({ error: vi.fn(), info: vi.fn() });

function rpcMock(over: Partial<CallRpc> = {}) {
  const rpc: CallRpc = {
    begin: vi.fn(async () => ({ enabled: true, ready: true, message: "", ...LIMITS })),
    end: vi.fn(async () => ({ ok: true })),
    connect: vi.fn(async () => ({ answer: "v=0\r\nanswer" })),
    deliver: vi.fn(async () => ({ sent: true })),
    replies: vi.fn(async () => ({ texts: [] as string[] })),
    ...over,
  };
  return rpc;
}
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

beforeEach(() => {
  FakePeer.all = [];
  tracks = [track()];
  stream = { getTracks: () => tracks, getAudioTracks: () => tracks };
  getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("RTCPeerConnection", FakePeer);
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal(
    "Audio",
    class {
      pause = vi.fn();
      remove = vi.fn();
      setAttribute = vi.fn();
      srcObject: unknown = null;
    },
  );
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  vi.spyOn(document.body, "append").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCallView();
});

async function liveCall(rpc = rpcMock()) {
  const ui = uiMock();
  const call = createCallController(rpc, ui);
  call.toggle();
  await flush();
  const peer = FakePeer.all[0] as FakePeer;
  peer.channel.onopen?.();
  await flush();
  return { rpc, ui, call, peer, channel: peer.channel };
}

describe("a call", () => {
  it("asks the server first, then the microphone, then exchanges the offer and goes live", async () => {
    const { rpc, ui, peer } = await liveCall();
    expect(rpc.begin).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(rpc.connect).toHaveBeenCalledWith(expect.any(String), "v=0\r\noffer");
    expect(peer.remote).toEqual({ type: "answer", sdp: "v=0\r\nanswer" });
    expect(getCallView().phase).toBe("live");
    expect(ui.error).not.toHaveBeenCalled();
  });

  it("does not touch the microphone when the server says the call cannot start", async () => {
    const rpc = rpcMock({
      begin: vi.fn(async () => ({
        enabled: true,
        ready: false,
        message: "Voice needs an OpenAI API key.",
        maxCallMs: 0,
        idleHangupMs: 0,
      })),
    });
    const ui = uiMock();
    const call = createCallController(rpc, ui);
    call.toggle();
    await flush();
    expect(ui.error).toHaveBeenCalledWith("Voice needs an OpenAI API key.");
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(FakePeer.all).toHaveLength(0);
    expect(getCallView().phase).toBe("idle");
  });

  it("delivers phrases in capture order and answers to the connection", async () => {
    const { rpc, channel } = await liveCall();
    for (const id of ["a", "b"]) channel.emit({ type: "input_audio_buffer.committed", item_id: id });
    channel.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "b", transcript: "second" });
    channel.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "first" });
    await flush();
    expect((rpc.deliver as ReturnType<typeof vi.fn>).mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["a", "first"],
      ["b", "second"],
    ]);
  });

  it("speaks replies from the server and passages handed to say()", async () => {
    const { rpc, call, channel } = await liveCall(rpcMock({ replies: vi.fn(async () => ({ texts: ["Hello"] })) }));
    expect(rpc.replies).toHaveBeenCalledWith(expect.any(String), 0);
    const spoken = () =>
      channel.sent.filter((e) => e.type === "response.create").map((e) => e.response.input[0].content[0].text);
    expect(spoken()).toEqual(["Hello"]);
    channel.emit({ type: "response.done", response: { status: "completed" } });
    call.say("The dispatcher context is large.");
    expect(spoken()).toEqual(["Hello", "The dispatcher context is large."]);
  });

  it("mutes and unmutes the microphone", async () => {
    const { call } = await liveCall();
    call.mute();
    expect(tracks[0]?.enabled).toBe(false);
    expect(getCallView().muted).toBe(true);
    call.mute();
    expect(tracks[0]?.enabled).toBe(true);
    expect(getCallView().muted).toBe(false);
  });

  it("ends cleanly: tracks, peer, channel released and the session closed", async () => {
    const { rpc, call, peer, channel } = await liveCall();
    call.toggle();
    await flush();
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(peer.closed).toBe(true);
    expect(channel.readyState).toBe("closed");
    expect(rpc.end).toHaveBeenCalledTimes(1);
    expect(getCallView()).toEqual({ phase: "idle", muted: false, activity: "idle" });
    expect(call.isLive()).toBe(false);
  });

  it("tears down with an English message when the connection is lost", async () => {
    const { ui, peer, channel } = await liveCall();
    channel.onclose?.();
    await flush();
    expect(ui.error).toHaveBeenCalledWith("The voice connection was lost.");
    expect(peer.closed).toBe(true);
  });

  it("tears down when the server reports the session over", async () => {
    const { call, peer } = await liveCall(
      rpcMock({
        replies: vi.fn(async () => {
          throw new Error(`HTTP 500: ${VOICE_SESSION_ENDED_MESSAGE}`);
        }),
      }),
    );
    call.refresh();
    await flush();
    expect(peer.closed).toBe(true);
  });

  it("shows a failed exchange and releases the microphone", async () => {
    const rpc = rpcMock({
      connect: vi.fn(async () => {
        throw new Error("HTTP 502: The voice service answered HTTP 503.");
      }),
    });
    const ui = uiMock();
    const call = createCallController(rpc, ui);
    call.toggle();
    await flush();
    expect(ui.error).toHaveBeenCalledWith("The voice service answered HTTP 503.");
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(rpc.end).toHaveBeenCalled();
    expect(getCallView().phase).toBe("idle");
  });

  it("a second press while connecting cancels it", async () => {
    let release: (value: Begun) => void = () => undefined;
    const rpc = rpcMock({
      begin: () => new Promise<Begun>((resolve) => (release = resolve)),
    });
    const call = createCallController(rpc, uiMock());
    call.toggle();
    expect(getCallView().phase).toBe("connecting");
    call.toggle();
    expect(getCallView().phase).toBe("idle");
    release({ enabled: true, ready: true, message: "", ...LIMITS });
    await flush();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(rpc.end).toHaveBeenCalled();
  });

  it("dispose ends a live call", async () => {
    const { call, peer } = await liveCall();
    call.dispose();
    await flush();
    expect(peer.closed).toBe(true);
  });

  it("dispose of a live call says the call ended", async () => {
    const { call, ui } = await liveCall();
    call.dispose();
    await flush();
    expect(ui.info).toHaveBeenCalledWith("Call ended");
  });

  it("ignores a data-channel frame that is not JSON", async () => {
    const { channel, peer } = await liveCall();
    expect(() => channel.onmessage?.({ data: "not json" })).not.toThrow();
    expect(peer.closed).toBe(false);
  });

  it("shows the same error once within five seconds", async () => {
    vi.useFakeTimers();
    try {
      const { ui, channel } = await liveCall();
      const fail = { type: "conversation.item.input_audio_transcription.failed", item_id: "x" };
      channel.emit(fail);
      channel.emit(fail);
      expect(ui.error).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_001);
      channel.emit(fail);
      expect(ui.error).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("caps", () => {
    it("hangs up at the maximum length even while talking", async () => {
      vi.useFakeTimers();
      try {
        const rpc = rpcMock({
          begin: vi.fn(async () => ({
            enabled: true,
            ready: true,
            message: "",
            maxCallMs: 60_000,
            idleHangupMs: 600_000,
          })),
        });
        const { ui, peer, channel } = await liveCall(rpc);
        for (let t = 0; t < 70_000; t += 10_000) {
          channel.emit({ type: "input_audio_buffer.speech_started" });
          await vi.advanceTimersByTimeAsync(10_000);
        }
        expect(ui.info).toHaveBeenCalledWith("Call ended (time limit)");
        expect(peer.closed).toBe(true);
        expect(rpc.end).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("hangs up when idle, but speech keeps the call alive", async () => {
      vi.useFakeTimers();
      try {
        const rpc = rpcMock({
          begin: vi.fn(async () => ({
            enabled: true,
            ready: true,
            message: "",
            maxCallMs: 3_600_000,
            idleHangupMs: 60_000,
          })),
        });
        const { ui, peer, channel } = await liveCall(rpc);
        await vi.advanceTimersByTimeAsync(40_000);
        channel.emit({ type: "input_audio_buffer.speech_started" });
        await vi.advanceTimersByTimeAsync(40_000);
        expect(peer.closed).toBe(false);
        await vi.advanceTimersByTimeAsync(40_000);
        expect(ui.info).toHaveBeenCalledWith("Call ended (time limit)");
        expect(peer.closed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("ends the session even when a delivery never settles", async () => {
    vi.useFakeTimers();
    try {
      const rpc = rpcMock({ deliver: vi.fn(() => new Promise<{ sent: boolean }>(() => undefined)) });
      const { call, channel } = await liveCall(rpc);
      channel.emit({ type: "input_audio_buffer.committed", item_id: "a" });
      channel.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "hi" });
      call.toggle();
      await vi.advanceTimersByTimeAsync(2_100);
      expect(rpc.end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
