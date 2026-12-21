import { describe, expect, it, vi } from "vitest";
import { BUSY_TIMEOUT_MS, Conversation, TRANSCRIPT_TIMEOUT_MS } from "./conversation";

const noop = () => undefined;

describe("Conversation", () => {
  it("delivers every committed utterance in capture order, without asking the service to answer", () => {
    const sent: Array<[string, string]> = [];
    const events: Array<{ type: string }> = [];
    const call = new Conversation(
      (e) => events.push(e as { type: string }),
      (id, text) => sent.push([id, text]),
      noop,
      () => {
        throw new Error("unexpected error");
      },
    );
    for (const id of ["a", "b"]) call.handle({ type: "input_audio_buffer.committed", item_id: id });
    for (const [id, transcript] of [
      ["b", "Cancel"],
      ["a", "Remember this idea"],
    ] as const) {
      call.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: id, transcript });
    }
    expect(sent).toEqual([
      ["a", "Remember this idea"],
      ["b", "Cancel"],
    ]);
    expect(events.filter((e) => e.type === "response.create")).toHaveLength(0);
    expect(events.filter((e) => e.type === "conversation.item.delete")).toHaveLength(2);
  });

  it("starts audio only for supplied replies; speech interrupts it and queued text waits for the floor", () => {
    const events: Array<Record<string, any>> = [];
    const call = new Conversation((e) => events.push(e as Record<string, any>), vi.fn(), noop, vi.fn());
    call.handle({ type: "input_audio_buffer.speech_started" });
    call.enqueue(["First reply", "Next reply"]);
    expect(events).toHaveLength(0);
    call.handle({ type: "input_audio_buffer.speech_stopped" });
    const response = events[0]?.response;
    expect(response.conversation).toBe("none");
    expect(response.input[0].content[0].text).toBe("First reply");
    expect(response.instructions).toMatch(/Read the supplied passage aloud/);
    call.handle({ type: "output_audio_buffer.started" });
    call.handle({ type: "input_audio_buffer.speech_started" });
    expect(events.slice(1).map((e) => e.type)).toEqual(["response.cancel", "output_audio_buffer.clear"]);
    call.handle({ type: "response.done", response: { status: "cancelled" } });
    call.handle({ type: "output_audio_buffer.cleared" });
    expect(events).toHaveLength(3);
    call.handle({ type: "input_audio_buffer.speech_stopped" });
    expect(events[3]?.response.input[0].content[0].text).toBe("Next reply");
  });

  it("reports failures in English and reflects who is speaking", () => {
    const errors: string[] = [];
    const activity: string[] = [];
    const call = new Conversation(
      noop,
      noop,
      (v) => activity.push(v),
      (text) => errors.push(text),
    );
    call.handle({ type: "conversation.item.input_audio_transcription.failed", item_id: "x" });
    call.handle({ type: "response.done", response: { status: "failed" } });
    call.handle({ type: "error", error: { code: "response_cancel_not_active" } });
    call.handle({ type: "error", error: { message: "Boom" } });
    call.handle({ type: "input_audio_buffer.speech_started" });
    call.handle({ type: "input_audio_buffer.speech_stopped" });
    expect(errors).toEqual([
      "Could not recognise that phrase. Please say it again.",
      "Could not read the reply aloud. It is in the thread.",
      "Boom",
    ]);
    expect(activity).toEqual(["you", "idle"]);
  });

  it("drops a phrase whose transcript never arrives so later phrases are not held back", () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const errors: string[] = [];
      const call = new Conversation(
        noop,
        (_id, text) => sent.push(text),
        noop,
        (text) => errors.push(text),
      );
      for (const id of ["a", "b"]) call.handle({ type: "input_audio_buffer.committed", item_id: id });
      call.handle({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "b",
        transcript: "second",
      });
      expect(sent).toEqual([]);
      vi.advanceTimersByTime(TRANSCRIPT_TIMEOUT_MS + 1);
      expect(errors).toHaveLength(1);
      expect(sent).toEqual(["second"]);
      // A transcript for the dropped id that turns up late is ignored.
      call.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "late" });
      expect(sent).toEqual(["second"]);
      call.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets a stuck playing state so queued replies are read again", () => {
    vi.useFakeTimers();
    try {
      const events: Array<Record<string, any>> = [];
      const call = new Conversation((e) => events.push(e as Record<string, any>), noop, noop, noop);
      const created = () => events.filter((e) => e.type === "response.create").length;
      call.enqueue(["one"]);
      call.handle({ type: "response.done", response: { status: "completed" } });
      call.handle({ type: "output_audio_buffer.started" });
      call.enqueue(["two"]);
      expect(created()).toBe(1);
      vi.advanceTimersByTime(BUSY_TIMEOUT_MS + 1);
      expect(created()).toBe(2);
      call.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters code, links and paths out of what it reads aloud", () => {
    const events: Array<Record<string, any>> = [];
    const call = new Conversation((e) => events.push(e as Record<string, any>), noop, noop, noop);
    call.enqueue(["Done, see https://example.com/x and /etc/hosts `rm -rf`."]);
    expect(events[0]?.response.input[0].content[0].text).toBe("Done, see and.");
    call.dispose();
  });
});
