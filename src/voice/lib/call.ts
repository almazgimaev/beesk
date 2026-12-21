import { Conversation, type VoiceActivity } from "../conversation";
import { VOICE_SESSION_ENDED_MESSAGE } from "../channels";
import { resetCallView, updateCallView } from "./call-store";

/** The server calls a call needs. The host binds these to RPC methods. */
export interface CallRpc {
  begin(sessionId: string): Promise<{
    enabled: boolean;
    ready: boolean;
    message: string;
    maxCallMs: number;
    idleHangupMs: number;
  }>;
  end(sessionId: string): Promise<unknown>;
  connect(sessionId: string, offer: string): Promise<{ answer: string }>;
  deliver(sessionId: string, id: string, text: string): Promise<{ sent: boolean }>;
  replies(sessionId: string, after: number): Promise<{ texts: string[] }>;
}

interface CallUi {
  error(text: string): void;
  /** A plain notice, for example that the call ended. */
  info(text: string): void;
}

interface Live {
  id: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  audio: HTMLAudioElement;
  stream?: MediaStream;
  timer?: number;
  watchdog?: number;
  guard?: number;
  startedAt: number;
  /** Last speech or reply. The idle hang-up counts from here. */
  lastActive: number;
  maxCallMs: number;
  idleHangupMs: number;
  reader: Conversation;
  sending: Promise<void>;
  cursor: number;
  reading: boolean;
}

const WATCHDOG_MS = 30_000;
const ICE_GATHER_MS = 2_000;
const POLL_MS = 60_000;
/** How often the call caps are checked. */
const GUARD_MS = 10_000;
/** Ending a call waits this long for pending deliveries, then ends the session anyway. */
const SENDING_WAIT_MS = 2_000;
/** The same error text is shown once in this window. */
const ERROR_DEDUPE_MS = 5_000;

const describe = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^HTTP \d+: /, "") || "Voice call failed.";

/**
 * One voice call over WebRTC. Nothing is created until `toggle()` starts a call: no microphone, no peer
 * connection, no timer, no listener. `begin` runs first so a call that cannot start (voice off, no key, no
 * dispatcher) fails with an English message before the microphone is ever requested.
 */
export function createCallController(rpc: CallRpc, rawUi: CallUi) {
  let current: Live | null = null;
  let starting: string | null = null;
  const shown = new Map<string, number>();
  const ui: CallUi = {
    info: (text) => rawUi.info(text),
    error: (text) => {
      const now = Date.now();
      const last = shown.get(text);
      if (last !== undefined && now - last < ERROR_DEDUPE_MS) return;
      shown.set(text, now);
      for (const [key, at] of shown) if (now - at >= ERROR_DEDUPE_MS) shown.delete(key);
      rawUi.error(text);
    },
  };

  async function stop(c: Live) {
    if (current !== c) return;
    current = null;
    window.clearInterval(c.timer);
    window.clearTimeout(c.watchdog);
    window.clearInterval(c.guard);
    c.reader.dispose();
    for (const track of c.stream?.getTracks() ?? []) track.stop();
    c.dc.close();
    c.pc.close();
    c.audio.pause();
    c.audio.srcObject = null;
    c.audio.remove();
    resetCallView();
    // A stuck delivery must not keep the session alive: wait a moment for it, then end the session anyway.
    let giveUp: number | undefined;
    await Promise.race([
      c.sending,
      new Promise<void>((resolve) => {
        giveUp = window.setTimeout(resolve, SENDING_WAIT_MS);
      }),
    ]);
    window.clearTimeout(giveUp);
    await rpc.end(c.id).catch(() => undefined);
  }

  /** Hang up a call that has run too long or sat idle. */
  function checkCaps(c: Live) {
    if (current !== c) return;
    const now = Date.now();
    const overTime = c.maxCallMs > 0 && now - c.startedAt >= c.maxCallMs;
    const idle = c.idleHangupMs > 0 && now - c.lastActive >= c.idleHangupMs;
    if (!overTime && !idle) return;
    ui.info("Call ended (time limit)");
    void stop(c);
  }

  async function read(c: Live) {
    if (current !== c || c.reading || c.dc.readyState !== "open") return;
    c.reading = true;
    try {
      const { texts } = await rpc.replies(c.id, c.cursor);
      if (current !== c) return;
      c.cursor += texts.length;
      if (texts.length) c.lastActive = Date.now();
      c.reader.enqueue(texts);
    } catch (error) {
      if (current === c && describe(error).includes(VOICE_SESSION_ENDED_MESSAGE)) void stop(c);
    } finally {
      c.reading = false;
    }
  }

  async function start() {
    if (current || starting) return;
    const id = crypto.randomUUID();
    starting = id;
    updateCallView({ phase: "connecting" });
    let limits = { maxCallMs: 0, idleHangupMs: 0 };
    try {
      const begun = await rpc.begin(id);
      if (starting !== id) return; // cancelled while waiting: cancel() already ended the session
      if (!begun.ready) {
        starting = null;
        resetCallView();
        ui.error(begun.message);
        return;
      }
      limits = { maxCallMs: begun.maxCallMs, idleHangupMs: begun.idleHangupMs };
    } catch (error) {
      if (starting === id) {
        starting = null;
        resetCallView();
        ui.error(describe(error));
      }
      return;
    }

    const pc = new RTCPeerConnection();
    const dc = pc.createDataChannel("oai-events");
    const audio = new Audio();
    audio.autoplay = true;
    audio.hidden = true;
    audio.setAttribute("playsinline", "");
    document.body.append(audio);
    const reader = new Conversation(
      (event) => {
        if (dc.readyState === "open") dc.send(JSON.stringify(event));
      },
      (itemId, text) => {
        c.sending = c.sending
          .then(async () => {
            const result = await rpc.deliver(c.id, itemId, text);
            if (!result.sent) throw new Error("not sent");
          })
          .catch(() => ui.error("Delivery of that phrase was not confirmed. Check the dispatcher thread."));
      },
      (activity: VoiceActivity) => {
        c.lastActive = Date.now();
        updateCallView({ activity });
      },
      (text) => ui.error(text),
    );
    const startedAt = Date.now();
    const c: Live = {
      id,
      pc,
      dc,
      audio,
      reader,
      cursor: 0,
      reading: false,
      sending: Promise.resolve(),
      startedAt,
      lastActive: startedAt,
      ...limits,
    };
    starting = null;
    current = c;

    const disconnected = () => {
      if (current !== c) return;
      ui.error("The voice connection was lost.");
      void stop(c);
    };
    try {
      c.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (current !== c) {
        for (const track of c.stream.getTracks()) track.stop();
        return;
      }
      c.watchdog = window.setTimeout(disconnected, WATCHDOG_MS);
      for (const track of c.stream.getAudioTracks()) pc.addTrack(track, c.stream);
      pc.ontrack = (event) => {
        audio.srcObject = event.streams[0] || new MediaStream([event.track]);
        void audio.play().catch(() => {
          if (current === c) ui.error("Could not turn on the speaker.");
        });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") disconnected();
      };
      dc.onclose = disconnected;
      dc.onopen = () => {
        if (current !== c) return;
        window.clearTimeout(c.watchdog);
        updateCallView({ phase: "live" });
        c.lastActive = Date.now();
        c.timer = window.setInterval(() => void read(c), POLL_MS);
        c.guard = window.setInterval(() => checkCaps(c), GUARD_MS);
        void read(c);
      };
      dc.onmessage = (event) => {
        if (current !== c) return;
        let frame: unknown;
        try {
          frame = JSON.parse(String(event.data));
        } catch {
          return; // not a JSON event: ignore the frame, keep the call
        }
        if (frame && typeof frame === "object") reader.handle(frame as Parameters<Conversation["handle"]>[0]);
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== "complete") {
        await new Promise<void>((resolve) => {
          const done = () => {
            window.clearTimeout(timer);
            pc.removeEventListener("icegatheringstatechange", check);
            resolve();
          };
          const check = () => {
            if (pc.iceGatheringState === "complete") done();
          };
          const timer = window.setTimeout(done, ICE_GATHER_MS);
          pc.addEventListener("icegatheringstatechange", check);
        });
      }
      if (current !== c) return;
      const { answer } = await rpc.connect(id, pc.localDescription?.sdp ?? "");
      if (current === c) await pc.setRemoteDescription({ type: "answer", sdp: answer });
    } catch (error) {
      if (current === c) {
        ui.error(describe(error));
        await stop(c);
      }
    }
  }

  return {
    /** Start a call, or end the live or connecting one. */
    toggle() {
      if (current) return void stop(current);
      if (starting) {
        const id = starting;
        starting = null;
        resetCallView();
        void rpc.end(id).catch(() => undefined);
        return;
      }
      void start();
    },
    mute() {
      const tracks = current?.stream?.getAudioTracks();
      if (!tracks?.length) return;
      const enabled = !tracks[0]?.enabled;
      for (const track of tracks) track.enabled = enabled;
      updateCallView({ muted: !enabled });
    },
    /** Fetch replies waiting on the server. Called when the server says one is ready. */
    refresh() {
      if (current) void read(current);
    },
    /** Read a passage aloud now (or when the floor is free). Ignored unless a call is live. */
    say(text: string) {
      if (current?.dc.readyState === "open" && text.trim()) current.reader.enqueue([text]);
    },
    isLive: () => current !== null,
    /** End whatever is going on. Called when the host unmounts. */
    dispose() {
      if (current) {
        ui.info("Call ended");
        void stop(current);
      } else if (starting) {
        const id = starting;
        starting = null;
        resetCallView();
        void rpc.end(id).catch(() => undefined);
      }
    },
  };
}
