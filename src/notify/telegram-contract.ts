import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { parseClock } from "./telegram-format";

/** Result of a setup step. `disabled` is true while Telegram is switched off: nothing was sent anywhere. */
const step = z.object({ ok: z.boolean(), message: z.string(), disabled: z.boolean().optional() });

const chat = z.object({ id: z.string(), title: z.string(), type: z.string() });

export const telegramStatusSchema = z.object({
  enabled: z.boolean(),
  tokenSet: z.boolean(),
  chatId: z.string(),
  quietStart: z.string(),
  quietEnd: z.string(),
  /** True when the quiet window is valid and now is inside it. */
  quietNow: z.boolean(),
  /** Only one quiet bound is set, or a bound is not HH:MM: quiet hours are ignored until fixed. */
  quietInvalid: z.boolean(),
  /** A chat id is saved but is not a valid id: nothing is sent until it is fixed. */
  chatIdInvalid: z.boolean(),
  /** True when messages can actually be sent: on, token, chat id. */
  ready: z.boolean(),
});
export type TelegramStatus = z.infer<typeof telegramStatusSchema>;

const quietClock = z
  .string()
  .trim()
  .refine((value) => value === "" || parseClock(value) !== null, "Use HH:MM, for example 22:00");

/**
 * What the settings card can change. `token` is write-only (null removes it): it goes straight into the secret
 * setting and is never returned. `clearChat` forgets the chosen chat.
 */
const telegramUpdateSchema = z
  .object({
    enabled: z.boolean(),
    token: z.string().trim().min(1).max(200).nullable(),
    clearChat: z.literal(true),
    quietStart: quietClock,
    quietEnd: quietClock,
  })
  .partial()
  .strict();
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

/** The token is never part of any input or output here: it is entered only through the secret setting. */
export const telegramRpcContract = defineRpcContract({
  getTelegramStatus: { input: z.object({}).nullish(), output: telegramStatusSchema },
  updateTelegramSettings: { input: telegramUpdateSchema, output: telegramStatusSchema },
  telegramVerify: {
    input: z.object({}).nullish(),
    output: step.extend({ botUsername: z.string().optional() }),
  },
  telegramFindChats: { input: z.object({}).nullish(), output: step.extend({ chats: z.array(chat) }) },
  telegramUseChat: { input: z.object({ chatId: z.string().trim().min(1).max(64) }).strict(), output: step },
  telegramSendTest: { input: z.object({}).nullish(), output: step },
});
