import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { IDLE_HANGUP_RANGE, MAX_CALL_RANGE, isLanguage, isLeadPrefix, isModelName } from "./settings";

const sessionId = z.string().uuid();
const session = z.object({ sessionId }).strict();
const ok = z.object({ ok: z.literal(true) });

const model = z.string().trim().refine(isModelName, "Use letters, digits and . _ : - only");
const language = z.string().trim().refine(isLanguage, "Use a language code such as en, or leave it blank");
const leadPrefix = z.string().trim().refine(isLeadPrefix, "Use 1 to 40 characters, no colon or line break");

/** What the settings page shows. The API key itself is never returned, only whether one is stored. */
export const voiceSettingsStateSchema = z.object({
  enabled: z.boolean(),
  hasApiKey: z.boolean(),
  model: z.string(),
  voice: z.string(),
  language: z.string(),
  leadPrefix: z.string(),
  maxCallMinutes: z.number(),
  idleHangupMinutes: z.number(),
});
export type VoiceSettingsState = z.infer<typeof voiceSettingsStateSchema>;

const voiceSettingsUpdateSchema = z
  .object({
    enabled: z.boolean(),
    /** A new key, or null to remove the stored one. */
    apiKey: z.string().trim().min(1).max(500).nullable(),
    model,
    voice: model,
    language,
    leadPrefix,
    maxCallMinutes: z.number().int().min(MAX_CALL_RANGE.min).max(MAX_CALL_RANGE.max),
    idleHangupMinutes: z.number().int().min(IDLE_HANGUP_RANGE.min).max(IDLE_HANGUP_RANGE.max),
  })
  .partial()
  .strict();
export type VoiceSettingsUpdate = z.infer<typeof voiceSettingsUpdateSchema>;

export const voiceRpcContract = defineRpcContract({
  getVoiceSettings: { input: z.object({}).nullish(), output: voiceSettingsStateSchema },
  updateVoiceSettings: { input: voiceSettingsUpdateSchema, output: voiceSettingsStateSchema },
  /** Checks the stored key with OpenAI. An explicit click only; answers "off" without a request while voice is off. */
  voiceVerifyKey: {
    input: z.object({}).nullish(),
    output: z.object({ ok: z.boolean(), message: z.string() }),
  },
  /** `ready` is false, with an English reason in `message`, when voice is off or cannot start. Nothing is created then. */
  voiceBegin: {
    input: session,
    output: z.object({
      enabled: z.boolean(),
      ready: z.boolean(),
      message: z.string(),
      /** The call caps the browser enforces, in milliseconds. Zero while the call cannot start. */
      maxCallMs: z.number(),
      idleHangupMs: z.number(),
    }),
  },
  voiceEnd: { input: session, output: ok },
  voiceConnect: {
    input: session.extend({ offer: z.string().startsWith("v=0").max(100_000) }).strict(),
    output: z.object({ answer: z.string() }),
  },
  voiceDeliver: {
    input: session.extend({ id: z.string().min(1).max(200), text: z.string().min(1).max(20_000) }).strict(),
    output: z.object({ sent: z.boolean() }),
  },
  voiceReplies: {
    input: session.extend({ after: z.number().int().nonnegative() }).strict(),
    output: z.object({ texts: z.array(z.string()) }),
  },
});
