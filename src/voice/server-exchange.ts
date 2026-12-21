/** The only place Beesk talks to OpenAI. Nothing here runs unless a voice call is being connected. */
const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";
const MODELS_URL = "https://api.openai.com/v1/models";
const TIMEOUT_MS = 18_000;
const VERIFY_TIMEOUT_MS = 8_000;
/** Speech-to-text model for what the user says. Fixed: the language and the voice are the settings. */
const TRANSCRIPTION_MODEL = "gpt-realtime-whisper";

interface ExchangeConfig {
  apiKey: string;
  model: string;
  voice: string;
  /** Blank lets the service detect the language. */
  language: string;
}

class VoiceServiceError extends Error {}

/** Session settings sent with the SDP offer. Exported for tests; carries no credential. */
export function sessionConfig(config: Omit<ExchangeConfig, "apiKey">) {
  return {
    type: "realtime",
    model: config.model,
    instructions: "You are a reader. Read only the supplied dispatcher text verbatim in its language.",
    tools: [],
    audio: {
      input: {
        noise_reduction: { type: "near_field" },
        transcription: {
          model: TRANSCRIPTION_MODEL,
          ...(config.language ? { language: config.language } : {}),
        },
        turn_detection: {
          type: "server_vad",
          threshold: 0.75,
          prefix_padding_ms: 500,
          silence_duration_ms: 1800,
          create_response: false,
          interrupt_response: true,
        },
      },
      output: { voice: config.voice },
    },
  };
}

/** POST the browser's SDP offer and return the answer. The API key stays on the server. */
export async function exchangeOffer(offer: string, config: ExchangeConfig): Promise<string> {
  const form = new FormData();
  form.set("sdp", offer);
  form.set("session", JSON.stringify(sessionConfig(config)));
  let response: Response;
  let body: string;
  try {
    response = await fetch(REALTIME_CALLS_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await response.text();
  } catch {
    throw new VoiceServiceError("Could not reach the voice service. Check your connection.");
  }
  if (!response.ok) {
    throw new VoiceServiceError(
      response.status === 401
        ? "The voice service rejected the OpenAI API key. Check it in Settings → Beesk → Voice."
        : `The voice service answered HTTP ${response.status}.`,
    );
  }
  return body;
}

interface KeyCheck {
  ok: boolean;
  message: string;
}

/**
 * One explicit check of the stored key (the Verify button): lists models, which creates nothing and costs
 * nothing. Failures map to fixed messages that never quote the transport error or the key.
 */
export async function verifyApiKey(apiKey: string): Promise<KeyCheck> {
  let status: number;
  try {
    const response = await fetch(MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    status = response.status;
  } catch {
    return { ok: false, message: "Could not reach OpenAI. Check the connection and try again." };
  }
  if (status === 401)
    return { ok: false, message: "OpenAI rejected this API key. Copy it again from your OpenAI account." };
  if (status === 429) return { ok: false, message: "OpenAI is rate limiting this key. Try again in a minute." };
  // A restricted key may be refused the model list yet still work for calls.
  if (status === 403) return { ok: true, message: "Key accepted, but it is restricted. Calls may still work." };
  if (status >= 200 && status < 300) return { ok: true, message: "Key works." };
  return { ok: false, message: `OpenAI answered HTTP ${status}. Try again later.` };
}
