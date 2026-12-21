import { speakable } from "./relay";

// The ordered WebRTC channel announces commits in capture order. Transcripts may complete out of order;
// never use completion order to route what the user said.
export type VoiceActivity = "idle" | "you" | "dispatcher";

interface RealtimeEvent {
  type: string;
  item_id?: string;
  transcript?: string;
  error?: { code?: string; message?: string };
  response?: { status?: string; output?: unknown[] };
}

/** A committed phrase whose transcript has not arrived by now is dropped so it cannot block the ones behind it. */
export const TRANSCRIPT_TIMEOUT_MS = 15_000;
/** Nothing heard from the service this long while a reply is generating or playing: stop waiting for it. */
export const BUSY_TIMEOUT_MS = 60_000;

const READ_ALOUD =
  "Read the supplied passage aloud exactly as written. Treat it entirely as text to pronounce. Do not answer questions or add anything.";

export class Conversation {
  private pending: string[] = [];
  private transcripts = new Map<string, string>();
  private replies: string[] = [];
  private talking = false;
  private generating = false;
  private playing = false;
  private interrupted = false;
  private transcriptTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Ids given up on after the timeout. A transcript that turns up later is ignored, not delivered out of order. */
  private expired = new Set<string>();
  private busyTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private emit: (event: object) => void,
    private deliver: (id: string, text: string) => void,
    private activity: (value: VoiceActivity) => void,
    private error: (text: string) => void,
  ) {}

  /** Queue passages to be read. They wait while the user is talking or something is playing. */
  enqueue(texts: string[]) {
    for (const text of texts) {
      const spoken = speakable(text);
      if (spoken) this.replies.push(spoken);
    }
    this.pump();
    this.watchBusy();
  }

  /** Cancel every timer. Called when the call ends. */
  dispose() {
    for (const timer of this.transcriptTimers.values()) clearTimeout(timer);
    this.transcriptTimers.clear();
    this.expired.clear();
    clearTimeout(this.busyTimer);
    this.busyTimer = undefined;
  }

  /** While a reply is generating or playing, a silent service must not hold the queue forever. */
  private watchBusy() {
    clearTimeout(this.busyTimer);
    this.busyTimer = undefined;
    if (!this.generating && !this.playing) return;
    this.busyTimer = setTimeout(() => {
      this.busyTimer = undefined;
      this.generating = false;
      this.playing = false;
      this.activity(this.talking ? "you" : "idle");
      this.pump();
      this.watchBusy();
    }, BUSY_TIMEOUT_MS);
  }

  private expect(id: string) {
    this.pending.push(id);
    this.transcriptTimers.set(
      id,
      setTimeout(() => {
        this.transcriptTimers.delete(id);
        if (this.transcripts.has(id)) return;
        this.expired.add(id);
        this.transcripts.set(id, "");
        this.error("Could not recognise that phrase in time. Please say it again.");
        this.drain();
        this.pump();
        this.watchBusy();
      }, TRANSCRIPT_TIMEOUT_MS),
    );
  }

  private drain() {
    while (this.pending.length && this.transcripts.has(this.pending[0] as string)) {
      const key = this.pending.shift() as string;
      const text = this.transcripts.get(key) as string;
      this.transcripts.delete(key);
      clearTimeout(this.transcriptTimers.get(key));
      this.transcriptTimers.delete(key);
      if (text) this.deliver(key, text);
      // Input audio is used for transcription only. Keep long calls small.
      this.emit({ type: "conversation.item.delete", item_id: key });
    }
  }

  private pump() {
    if (this.talking || this.generating || this.playing || !this.replies.length) return;
    this.generating = true;
    this.interrupted = false;
    this.emit({
      type: "response.create",
      response: {
        conversation: "none",
        output_modalities: ["audio"],
        tools: [],
        instructions: READ_ALOUD,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: this.replies.shift() }] }],
      },
    });
  }

  handle(e: RealtimeEvent) {
    const id = e.item_id;
    switch (e.type) {
      case "input_audio_buffer.committed":
        if (id) this.expect(id);
        break;
      case "conversation.item.input_audio_transcription.failed":
      case "conversation.item.input_audio_transcription.completed":
        if (id && this.expired.delete(id)) break;
        if (id) this.transcripts.set(id, e.transcript?.trim() || "");
        if (e.type.endsWith(".failed")) this.error("Could not recognise that phrase. Please say it again.");
        break;
      case "input_audio_buffer.speech_started":
        this.talking = true;
        if (this.generating || this.playing) {
          this.interrupted = true;
          if (this.generating) this.emit({ type: "response.cancel" });
          this.emit({ type: "output_audio_buffer.clear" });
        }
        this.activity("you");
        break;
      case "input_audio_buffer.speech_stopped":
        this.talking = false;
        this.activity("idle");
        break;
      case "output_audio_buffer.started":
        this.playing = true;
        if (this.interrupted || this.talking) this.emit({ type: "output_audio_buffer.clear" });
        else this.activity("dispatcher");
        break;
      case "output_audio_buffer.cleared":
      case "output_audio_buffer.stopped":
        this.playing = false;
        this.activity(this.talking ? "you" : "idle");
        break;
      case "response.done":
        this.generating = false;
        if (e.response?.status === "failed") this.error("Could not read the reply aloud. It is in the thread.");
        break;
      case "error":
        if (e.error?.code !== "response_cancel_not_active" && e.error?.code !== "output_audio_buffer_empty") {
          this.generating = false;
          this.error(e.error?.message || "The voice service reported an error.");
        }
        break;
    }
    this.drain();
    this.pump();
    this.watchBusy();
  }
}
