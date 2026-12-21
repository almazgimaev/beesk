/**
 * Voice (handsfree) settings. Everything defaults to off. The API key is not stored here: it lives in the server-side secret store.
 */
export const VOICE_SETTING_DEFAULTS = {
  model: "gpt-realtime-2.1",
  voice: "marin",
  language: "en",
  leadPrefix: "Voice",
  maxCallMinutes: 30,
  idleHangupMinutes: 5,
} as const;

/** Allowed range of the call caps, in minutes. The server clamps stored values into it. */
export const MAX_CALL_RANGE = { min: 1, max: 240 } as const;
export const IDLE_HANGUP_RANGE = { min: 1, max: 60 } as const;

/** Builds before the kv store kept these as host settings; copied once by the migration, then forgotten. */
export const voiceLegacyDescriptors = {
  voiceEnabled: { type: "boolean", label: "Enable voice (handsfree)", default: false },
  voiceModel: { type: "string", label: "Realtime model", default: VOICE_SETTING_DEFAULTS.model },
  voiceName: { type: "string", label: "Voice", default: VOICE_SETTING_DEFAULTS.voice },
  voiceLanguage: { type: "string", label: "Transcription language", default: VOICE_SETTING_DEFAULTS.language },
  voiceLeadPrefix: { type: "string", label: "Spoken lead prefix", default: VOICE_SETTING_DEFAULTS.leadPrefix },
  voiceMaxCallMinutes: { type: "number", label: "Maximum call length", default: VOICE_SETTING_DEFAULTS.maxCallMinutes },
  voiceIdleHangupMinutes: {
    type: "number",
    label: "Hang up when idle",
    default: VOICE_SETTING_DEFAULTS.idleHangupMinutes,
  },
} as const;

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export const isModelName = (value: string) => MODEL_NAME.test(value);
/** Blank is allowed: the service then detects the language. */
export const isLanguage = (value: string) => value === "" || LANGUAGE.test(value);
export const isLeadPrefix = (value: string) => value.length >= 1 && value.length <= 40 && !/[\r\n:]/.test(value);

/** A stored minutes value clamped into its range; anything that is not a number falls back to the default. */
function clampMinutes(value: unknown, range: { min: number; max: number }, fallback: number) {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(range.max, Math.max(range.min, n));
}

interface StoredVoice {
  enabled: boolean;
  model: string;
  voice: string;
  language: string;
  leadPrefix: string;
  maxCallMinutes: number;
  idleHangupMinutes: number;
}

/** Whatever kv holds (nothing, an older shape, a damaged value) becomes a complete, valid value. */
export function readStoredVoice(raw: unknown): StoredVoice {
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const pick = (value: unknown, valid: (text: string) => boolean, fallback: string) =>
    typeof value === "string" && valid(value.trim()) && value.trim() !== "" ? value.trim() : fallback;
  const d = VOICE_SETTING_DEFAULTS;
  return {
    enabled: o.enabled === true,
    model: pick(o.model, isModelName, d.model),
    voice: pick(o.voice, isModelName, d.voice),
    language: typeof o.language === "string" && isLanguage(o.language.trim()) ? o.language.trim() : d.language,
    leadPrefix: pick(o.leadPrefix, isLeadPrefix, d.leadPrefix),
    maxCallMinutes: clampMinutes(o.maxCallMinutes, MAX_CALL_RANGE, d.maxCallMinutes),
    idleHangupMinutes: clampMinutes(o.idleHangupMinutes, IDLE_HANGUP_RANGE, d.idleHangupMinutes),
  };
}
