import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_REPLY_CHANNEL } from "./channels";
import { sessionConfig } from "./server-exchange";
import {
  VOICE_ALREADY_CONNECTED_MESSAGE,
  VOICE_CANCELLED_MESSAGE,
  VOICE_DISABLED_MESSAGE,
  VOICE_NO_DISPATCHER_MESSAGE,
  VOICE_NO_KEY_MESSAGE,
} from "./server-voice";
import { DISPATCHER, ON, voiceFixture, type VoiceFixture } from "./test-voice";

const open: VoiceFixture[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await Promise.all(open.splice(0).map((f) => f.dispose()));
});
async function fixture(...args: Parameters<typeof voiceFixture>) {
  const f = await voiceFixture(...args);
  open.push(f);
  return f;
}
const offer = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n";

describe("guard: off means no side effects (server)", () => {
  it("no api.openai.com call, no timer, no dispatcher call, no signal, no host call: every RPC answers disabled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    const f = await fixture();
    const sessionId = f.session();

    await expect(f.rpc("voiceBegin", { sessionId })).resolves.toEqual({
      enabled: false,
      ready: false,
      message: VOICE_DISABLED_MESSAGE,
      maxCallMs: 0,
      idleHangupMs: 0,
    });
    await expect(f.rpc("voiceConnect", { sessionId, offer })).rejects.toThrow(/off/i);
    await expect(f.rpc("voiceDeliver", { sessionId, id: "a", text: "hello" })).rejects.toThrow(/off/i);
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).rejects.toThrow(/off/i);
    await expect(f.rpc("voiceEnd", { sessionId })).resolves.toEqual({ ok: true });
    await expect(f.rpc("getVoiceSettings", {})).resolves.toMatchObject({ enabled: false, hasApiKey: false });
    await f.idle("A dispatcher reply");

    expect(f.fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.calls).toEqual([]);
    expect(f.signals(VOICE_REPLY_CHANNEL)).toEqual([]);
    expect(f.harness.inspection.realtimeSignals).toEqual([]);
    expect(f.harness.inspection.sdk.calls).toEqual([]);
    expect(f.harness.inspection.registrations.threadEventHandlers["thread.idle"]).toBe(0);
  });

  it("adds its thread listener only once voice is turned on", async () => {
    const off = await fixture();
    expect(off.harness.inspection.registrations.threadEventHandlers["thread.idle"]).toBe(0);
    await off.rpc("updateVoiceSettings", { enabled: true });
    expect(off.harness.inspection.registrations.threadEventHandlers["thread.idle"]).toBe(1);
    await off.rpc("updateVoiceSettings", { apiKey: "sk-x" });
    expect(off.harness.inspection.registrations.threadEventHandlers["thread.idle"]).toBe(1);
    const on = await fixture({ settings: ON });
    expect(on.harness.inspection.registrations.threadEventHandlers["thread.idle"]).toBe(1);
  });

  it("a stored key alone does not turn voice on", async () => {
    const f = await fixture({ settings: { openaiApiKey: "sk-test-key" } });
    await expect(f.rpc("voiceBegin", { sessionId: f.session() })).resolves.toMatchObject({ enabled: false });
    expect(f.fetchMock).not.toHaveBeenCalled();
  });

  it("turning voice off ends a running session", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.rpc("updateVoiceSettings", { enabled: false });
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).rejects.toThrow(/off/i);
    await f.rpc("updateVoiceSettings", { enabled: true });
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).rejects.toThrow(/ended/i);
  });
});

describe("starting a call", () => {
  it("says what is missing and creates nothing", async () => {
    const noKey = await fixture({ settings: { voiceEnabled: true } });
    await expect(noKey.rpc("voiceBegin", { sessionId: noKey.session() })).resolves.toEqual({
      enabled: true,
      ready: false,
      message: VOICE_NO_KEY_MESSAGE,
      maxCallMs: 0,
      idleHangupMs: 0,
    });
    const noDispatcher = await fixture({ settings: ON, dispatcher: { thread: () => null } });
    await expect(noDispatcher.rpc("voiceBegin", { sessionId: noDispatcher.session() })).resolves.toEqual({
      enabled: true,
      ready: false,
      message: VOICE_NO_DISPATCHER_MESSAGE,
      maxCallMs: 0,
      idleHangupMs: 0,
    });
    await expect(noDispatcher.rpc("voiceReplies", { sessionId: noDispatcher.session(), after: 0 })).rejects.toThrow(
      /ended/i,
    );
    expect(noKey.fetchMock).not.toHaveBeenCalled();
  });

  it("posts the offer to OpenAI from the server with the configured model, voice and language", async () => {
    const f = await fixture({
      settings: { ...ON, voiceModel: "gpt-realtime-2.1-mini", voiceName: "cedar", voiceLanguage: "de" },
    });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    const result = (await f.rpc("voiceConnect", { sessionId, offer })) as { answer: string };

    expect(result).toEqual({ answer: "v=0\r\nanswer" });
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = f.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/realtime/calls");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test-key");
    const form = init.body as FormData;
    expect(form.get("sdp")).toBe(offer);
    const session = JSON.parse(String(form.get("session")));
    expect(session.model).toBe("gpt-realtime-2.1-mini");
    expect(session.audio.output.voice).toBe("cedar");
    expect(session.audio.input.transcription).toEqual({ model: "gpt-realtime-whisper", language: "de" });
    expect(JSON.stringify(result)).not.toContain("sk-test-key");
  });

  it("defaults to English and omits the language when it is blank", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.rpc("voiceConnect", { sessionId, offer });
    const first = JSON.parse(
      String(((f.fetchMock.mock.calls[0] as [string, RequestInit])[1].body as FormData).get("session")),
    );
    expect(first.model).toBe("gpt-realtime-2.1");
    expect(first.audio.output.voice).toBe("marin");
    expect(first.audio.input.transcription.language).toBe("en");
    expect(sessionConfig({ model: "m", voice: "v", language: "" }).audio.input.transcription).toEqual({
      model: "gpt-realtime-whisper",
    });
  });

  it("explains a rejected key or a failing service without echoing the key", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    f.fetchMock.mockResolvedValueOnce(new Response("no", { status: 401 }));
    const rejected = await f.rpc("voiceConnect", { sessionId, offer }).catch((error: Error) => error.message);
    expect(rejected).toMatch(/rejected the OpenAI API key/);
    f.fetchMock.mockResolvedValueOnce(new Response("no", { status: 503 }));
    await expect(f.rpc("voiceConnect", { sessionId, offer })).rejects.toThrow("HTTP 503");
    f.fetchMock.mockRejectedValueOnce(new Error("socket hang up sk-test-key"));
    const offline = await f.rpc("voiceConnect", { sessionId, offer }).catch((error: Error) => error.message);
    expect(offline).toMatch(/Could not reach/);
    expect(offline).not.toContain("sk-test-key");
  });

  it("refuses a connect for an unknown or finished session", async () => {
    const f = await fixture({ settings: ON });
    await expect(f.rpc("voiceConnect", { sessionId: f.session(), offer })).rejects.toThrow(/ended/i);
    expect(f.fetchMock).not.toHaveBeenCalled();
  });
});

describe("what the user says", () => {
  it("reaches the dispatcher in capture order, at most once per id", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    const phrases = ["Check the task", "  Remember   this idea ", "No, only tomorrow"];
    const requests = phrases.map((text, i) => ({ sessionId, id: `id-${i}`, text }));
    const results = await Promise.all([...requests, requests[1]].map((r) => f.rpc("voiceDeliver", r)));
    expect(results).toEqual(Array(4).fill({ sent: true }));
    expect(f.calls).toEqual([
      ["deliver", "Check the task"],
      ["deliver", "Remember this idea"],
      ["deliver", "No, only tomorrow"],
    ]);
  });

  it("maps whole-utterance transfer, later and cancel to the dispatcher's own actions", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    f.route.notice = "offered";
    await f.rpc("voiceDeliver", { sessionId, id: "1", text: "Transfer." });
    await f.rpc("voiceDeliver", { sessionId, id: "2", text: "Not now" });
    f.route.notice = "none";
    f.route.phase = "requested";
    await f.rpc("voiceDeliver", { sessionId, id: "3", text: "Cancel the transfer!" });
    expect(f.calls).toEqual([["choice", DISPATCHER, "transfer"], ["choice", DISPATCHER, "later"], ["cancel"]]);
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).resolves.toEqual({
      texts: ["Transfer requested.", "Staying in this chat.", "Transfer cancelled."],
    });
  });

  it("sends the same words to the dispatcher as text when no offer or transfer is open, or inside a sentence", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.rpc("voiceDeliver", { sessionId, id: "1", text: "later" });
    await f.rpc("voiceDeliver", { sessionId, id: "2", text: "cancel" });
    f.route.notice = "offered";
    await f.rpc("voiceDeliver", { sessionId, id: "3", text: "Remind me later today" });
    expect(f.calls).toEqual([
      ["deliver", "later"],
      ["deliver", "cancel"],
      ["deliver", "Remind me later today"],
    ]);
  });

  it("reports a delivery the dispatcher module refused", async () => {
    const f = await fixture({ settings: ON, dispatcher: { deliver: async () => false } });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await expect(f.rpc("voiceDeliver", { sessionId, id: "1", text: "Hello" })).rejects.toThrow(
      /Dispatcher control is off/,
    );
  });
});

describe("what is read aloud", () => {
  it("queues the lead line of a dispatcher reply, in order, and tells the browser", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.idle("Voice: Answer needed by **Friday**.\n\nMore details below.");
    await f.idle("Saved.");
    await f.idle("Not the dispatcher", "other-thread");
    await f.idle(null);
    await f.idle("   ");
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).resolves.toEqual({
      texts: ["Answer needed by Friday.", "Saved."],
    });
    await expect(f.rpc("voiceReplies", { sessionId, after: 1 })).resolves.toEqual({ texts: ["Saved."] });
    expect(f.signals(VOICE_REPLY_CHANNEL)).toHaveLength(2);
    await f.rpc("voiceEnd", { sessionId });
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).rejects.toThrow(/ended/i);
  });

  it("follows the configured lead prefix and ignores replies when no call is live", async () => {
    const f = await fixture({ settings: { ...ON, voiceLeadPrefix: "Say" } });
    await f.idle("Say: Nobody is listening.");
    expect(f.signals(VOICE_REPLY_CHANNEL)).toEqual([]);
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.idle("Say: Hello there.\nDetails");
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).resolves.toEqual({ texts: ["Hello there."] });
  });
});

describe("settings", () => {
  it("stores the key as a secret, reports only that one exists, and removes it on request", async () => {
    const f = await fixture();
    const saved = await f.rpc("updateVoiceSettings", { enabled: true, apiKey: "  sk-new-key  ", language: "fr" });
    expect(saved).toEqual({
      enabled: true,
      hasApiKey: true,
      model: "gpt-realtime-2.1",
      voice: "marin",
      language: "fr",
      leadPrefix: "Voice",
      maxCallMinutes: 30,
      idleHangupMinutes: 5,
    });
    expect(JSON.stringify(saved)).not.toContain("sk-new-key");
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.rpc("voiceConnect", { sessionId, offer });
    expect(
      ((f.fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>).Authorization,
    ).toBe("Bearer sk-new-key");
    await expect(f.rpc("updateVoiceSettings", { apiKey: null })).resolves.toMatchObject({ hasApiKey: false });
  });

  it("rejects values that are not a model name, a language code or a lead prefix", async () => {
    const f = await fixture();
    await expect(f.rpc("updateVoiceSettings", { model: "not a model!" })).rejects.toThrow();
    await expect(f.rpc("updateVoiceSettings", { language: "english" })).rejects.toThrow();
    await expect(f.rpc("updateVoiceSettings", { leadPrefix: "a:b" })).rejects.toThrow();
    await expect(f.rpc("updateVoiceSettings", { language: "" })).resolves.toMatchObject({ language: "" });
    await expect(f.rpc("updateVoiceSettings", { enabled: true, extra: 1 })).rejects.toThrow();
  });

  it("stores and clamps the call caps, and tells the browser in milliseconds", async () => {
    const f = await fixture({ settings: ON });
    await expect(f.rpc("updateVoiceSettings", { maxCallMinutes: 0 })).rejects.toThrow();
    await expect(f.rpc("updateVoiceSettings", { idleHangupMinutes: 61 })).rejects.toThrow();
    await f.rpc("updateVoiceSettings", { maxCallMinutes: 12, idleHangupMinutes: 2 });
    await expect(f.rpc("voiceBegin", { sessionId: f.session() })).resolves.toMatchObject({
      ready: true,
      maxCallMs: 12 * 60_000,
      idleHangupMs: 2 * 60_000,
    });
    await f.bb.storage.kv.set("voice.settings", { maxCallMinutes: 100_000 });
    await expect(f.rpc("getVoiceSettings", {})).resolves.toMatchObject({ maxCallMinutes: 240 });
  });

  it("declares no host setting and starts with every default off or English", async () => {
    const f = await fixture();
    expect(f.harness.inspection.registrations.settingsDescriptors).toEqual({});
    await expect(f.rpc("getVoiceSettings", {})).resolves.toMatchObject({
      enabled: false,
      language: "en",
      hasApiKey: false,
    });
  });

  it("copies the old host settings into kv and forgets the old fields", async () => {
    const f = await fixture({
      legacy: true,
      settings: { ...ON, voiceModel: "gpt-realtime-2.1-mini", voiceLanguage: "de", voiceMaxCallMinutes: 12 },
    });
    await expect(f.rpc("getVoiceSettings", {})).resolves.toMatchObject({
      enabled: true,
      hasApiKey: true,
      model: "gpt-realtime-2.1-mini",
      language: "de",
      maxCallMinutes: 12,
    });
    expect(await f.bb.storage.kv.get("voice.settings.migrated")).toBe(true);
    expect(await f.bb.storage.kv.get("secrets.migrated")).toBe(true);
    expect(JSON.stringify(await f.bb.storage.kv.get("voice.settings"))).not.toContain("sk-test-key");
  });

  it("repairs a damaged stored value with the defaults", async () => {
    const f = await fixture();
    await f.bb.storage.kv.set("voice.settings", {
      enabled: 1,
      model: "bad model!",
      language: "toolong123",
      maxCallMinutes: "x",
    } as never);
    await expect(f.rpc("getVoiceSettings", {})).resolves.toMatchObject({
      enabled: false,
      model: "gpt-realtime-2.1",
      language: "en",
      maxCallMinutes: 30,
    });
  });
});

describe("session lifecycle", () => {
  it("refuses a second connect for the same session, but allows a retry after a failed exchange", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    f.fetchMock.mockImplementationOnce(async () => new Response("no", { status: 503 }));
    await expect(f.rpc("voiceConnect", { sessionId, offer })).rejects.toThrow(/503/);
    await expect(f.rpc("voiceConnect", { sessionId, offer })).resolves.toMatchObject({ answer: expect.any(String) });
    await expect(f.rpc("voiceConnect", { sessionId, offer })).rejects.toThrow(VOICE_ALREADY_CONNECTED_MESSAGE);
    expect(f.fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a new session id ends the old one", async () => {
    const f = await fixture({ settings: ON });
    const first = f.session();
    const second = f.session();
    await f.rpc("voiceBegin", { sessionId: first });
    await f.rpc("voiceBegin", { sessionId: second });
    await expect(f.rpc("voiceReplies", { sessionId: first, after: 0 })).rejects.toThrow(/ended/i);
    await expect(f.rpc("voiceReplies", { sessionId: second, after: 0 })).resolves.toEqual({ texts: [] });
    await expect(f.rpc("voiceBegin", { sessionId: first })).resolves.toMatchObject({
      ready: false,
      message: VOICE_CANCELLED_MESSAGE,
    });
  });

  it("a begin that arrives after its end is refused and creates nothing", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceEnd", { sessionId });
    await expect(f.rpc("voiceBegin", { sessionId })).resolves.toMatchObject({
      enabled: true,
      ready: false,
      message: VOICE_CANCELLED_MESSAGE,
    });
    expect(f.signals("beesk-voice-call")).toEqual([]);
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).rejects.toThrow(/ended/i);
  });
});

describe("exchange", () => {
  it("a body that fails to read is reported as unreachable", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    f.fetchMock.mockImplementationOnce(
      async () => ({ ok: true, status: 200, text: () => Promise.reject(new Error("reset")) }) as unknown as Response,
    );
    await expect(f.rpc("voiceConnect", { sessionId, offer })).rejects.toThrow(/Could not reach/);
  });
});

describe("spoken replies are filtered", () => {
  it("drops code, links and paths from a dispatcher reply", async () => {
    const f = await fixture({ settings: ON });
    const sessionId = f.session();
    await f.rpc("voiceBegin", { sessionId });
    await f.idle("Voice: Merged, see https://example.com/pr/1 and /srv/app/y.ts.");
    await expect(f.rpc("voiceReplies", { sessionId, after: 0 })).resolves.toEqual({ texts: ["Merged, see and"] });
  });
});

describe("verifying the key", () => {
  it("makes no request while voice is off or the key is missing", async () => {
    const off = await fixture({ settings: { openaiApiKey: "sk-test-key" } });
    await expect(off.rpc("voiceVerifyKey")).resolves.toEqual({ ok: false, message: VOICE_DISABLED_MESSAGE });
    const noKey = await fixture({ settings: { voiceEnabled: true } });
    await expect(noKey.rpc("voiceVerifyKey")).resolves.toEqual({ ok: false, message: VOICE_NO_KEY_MESSAGE });
    expect(off.fetchMock).not.toHaveBeenCalled();
    expect(noKey.fetchMock).not.toHaveBeenCalled();
  });

  it("lists models with the key and maps each failure to a fixed message", async () => {
    const f = await fixture({ settings: ON });
    f.fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    await expect(f.rpc("voiceVerifyKey")).resolves.toEqual({ ok: true, message: "Key works." });
    const [url, init] = f.fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://api.openai.com/v1/models");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-test-key");

    f.fetchMock.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    await expect(f.rpc("voiceVerifyKey")).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("rejected"),
    });
    f.fetchMock.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    await expect(f.rpc("voiceVerifyKey")).resolves.toMatchObject({
      ok: true,
      message: expect.stringContaining("restricted"),
    });
    f.fetchMock.mockRejectedValueOnce(new Error("connect ECONNREFUSED sk-test-key"));
    const network = await f.rpc("voiceVerifyKey");
    expect(network).toMatchObject({ ok: false, message: expect.stringContaining("Could not reach OpenAI") });
    expect(JSON.stringify(network)).not.toContain("sk-test-key");
  });
});
